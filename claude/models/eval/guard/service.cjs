'use strict';
// Denetim servisi: OpenShell ağ geçidine kayıtlı bir "supervisor middleware" servisidir (OpenShell 0.1.10, HTTP hooks).
// Aday sandbox'ından sağlayıcıya giden her isteği kimlik bilgisi eklenmeden önce, her yanıtı adaya ulaşmadan önce
// görür. İki iş yapar: izin listesini uygular (rules.cjs) ve çıkarılmış alanlarla istek kaydını tutar (record.cjs).
// Kimlik bilgisini hiçbir zaman görmez; gövdeleri ve yanıt içeriğini kayda yazmaz.
//
// Çalıştırma:
//   node service.cjs --listen 127.0.0.1:<port> --record-dir <mutlak klasör> --rules-dir <mutlak klasör> \
//     --tls-cert <pem> --tls-key <pem> --jwt-public-key <pem> --gateway-id <ad> --audience <aud> [--jwt-kid <kid>]
//   node service.cjs --listen 127.0.0.1:<port> --record-dir <mutlak klasör> [--rules-dir <mutlak klasör>] --insecure-local
// --rules-dir: sabitlenmiş kuralların klasörü (pins.cjs). Verilince politikadan gelen kural yalnızca özeti oradaki bir
// dosyanınkiyse kabul edilir; öteki her kural reddedilir (rule_not_pinned). Kimlik doğrulamalı kipte zorunludur.
// Kuralı uygulanan her kayıt satırı o kuralın özetini taşır (rule_digest; rules.cjs specDigest); uygulanmayan kuralın
// özeti config_digest olarak yazılır.
// --insecure-local kimlik doğrulamasız düz bağlantıdır: aynı makinedeki her süreç servise istek uydurabilir. Yalnızca
// test ve yerel deneme içindir; ölçüm turunda kullanılmaz (claude/models/README.md, "Denetim servisi").
//
// Bilinen sınırlar README'dedir. Kısaca: yalnızca politikanın servise bağladığı makinelere giden istekleri görür;
// 4 MiB'tan büyük bir model isteği reddedilir; WebSocket bağlantısı sunulmaz (ilan edilmez).
const fs = require('node:fs');
const path = require('node:path');
const { compile, specProblem, specDigest, requestHead, requestBody, headerObserved, responseRoute, safeText, REASON } = require('./rules.cjs');
const { loadPins } = require('./pins.cjs');
const { reader } = require('./response.cjs');
const { openRecord } = require('./record.cjs');
const { verifier, bearer } = require('./jwt.cjs');

const VERSION = '0.1.0';
const NAME = 'model-eval-guard';
const MAX_PAYLOAD = 4 * 1024 * 1024;
const CAP_CONTRACT = 'openshell.supervisor-middleware.contract';
const CAP_HOOKS = 'openshell.supervisor-middleware.http-hooks';
const PROTO_DIR = path.join(__dirname, 'proto');
const MODE = { HTTP_BODY_MODE_WHOLE_BODY: 'whole', HTTP_BODY_MODE_DUPLEX: 'duplex' };

// google.protobuf.Struct -> düz JSON değeri. Derinlik sınırlıdır; aşılırsa hata fırlatır (çağıran yakalar).
const STRUCT_DEPTH = 32;
function unval(v, depth) {
  if (depth > STRUCT_DEPTH) throw new Error('config is nested too deeply');
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('numberValue' in v) { if (!Number.isFinite(v.numberValue)) throw new Error('config has a number that is not finite'); return v.numberValue; }
  if ('boolValue' in v) return v.boolValue;
  if (v.listValue) return (v.listValue.values || []).map(x => unval(x, depth + 1));
  if (v.structValue) return unstruct(v.structValue, depth + 1);
  return null;
}
function unstruct(st, depth = 0) {
  return Object.fromEntries(Object.entries((st && st.fields) || {}).map(([k, v]) => [k, unval(v, depth + 1)]));
}

const lower = s => String(s || '').replace(/^HTTP_BODY_UNAVAILABLE_REASON_/, '').replace(/^MIDDLEWARE_SESSION_END_REASON_/, '').toLowerCase();
const headerOf = (headers, name) => { const h = (headers || []).find(x => x && x.name === name); return h ? String(h.value || '') : ''; };
// Kuralda adı yazılmamış başlıkların değeri kayda girmez (istekte headers.observe, yanıtta response_headers adı
// yazar); bu iki başlığın yalnızca sınıfı yazılır.
const ENCODINGS = ['identity', 'gzip', 'deflate', 'br', 'zstd'];
const encodingClass = v => { const t = v.trim().toLowerCase(); return !t ? undefined : ENCODINGS.includes(t) ? t : 'other'; };
const typeClass = v => { const t = v.trim().toLowerCase(); return !t ? undefined : t.startsWith('text/event-stream') ? 'sse' : t.startsWith('application/json') ? 'json' : 'other'; };

// grpc: @grpc/grpc-js modülü. record: openRecord sonucu. verify: jwt.verifier sonucu ya da null (kimlik doğrulamasız).
// pins: loadPins sonucu (özet -> { spec, rules }) ya da null (sabitleme yok). log: tek satırlık tanı iletisi alan
// işlev (stderr). Dönen: gRPC'ye verilecek işleyiciler.
function handlers({ grpc, record, verify, pins = null, audience = '', log = () => {} }) {
  const cache = new Map();
  // Politikadan gelen kuralın özeti; çözülemeyen kuralda { problem }.
  const digestOf = config => {
    try { const spec = unstruct(config); return { spec, digest: specDigest(spec) }; }
    catch (e) { return { problem: safeText(e && e.message, 120) || 'config could not be read' }; }
  };
  // Politikadan gelen kural her istekle birlikte gelir. Sabitleme varken yalnızca özeti sabitlenmiş bir kural kabul edilir
  // ve gelen kural hiç derlenmez: açılışta derlenmiş hali kullanılır. Sabitleme yoksa derlenmiş hali özetine göre saklanır.
  const rulesFor = got => {
    if (pins) {
      const p = pins.get(got.digest);
      if (!p) { const e = new Error('the rule is not pinned'); e.code = 'NOT_PINNED'; throw e; }
      return p.rules;
    }
    let r = cache.get(got.digest);
    if (!r) { r = compile(got.spec); if (cache.size >= 32) cache.clear(); cache.set(got.digest, r); }
    return r;
  };
  // Geçerli belirteçte claims, kimlik doğrulamasız kipte {} döner; geçersizde null.
  const authorize = (call, kinds) => {
    if (!verify) return {};
    try { return verify(bearer((call.metadata.get('authorization') || [])[0]), kinds); }
    catch (e) { log('rejected call: ' + safeText(e.message, 80)); return null; }
  };
  const unauthenticated = () => ({ code: grpc.status.UNAUTHENTICATED, details: 'unauthenticated' });
  // Satır sınırı aşılırsa ayrıntı alanları atılır ve satır yine yazılır: sığmayan ayrıntı isteği kayıtsız bırakmaz.
  const put = (id, out) => {
    const tooLarge = e => { if (!e || e.code !== 'LINE_TOO_LARGE') throw e; };
    try { record.write(id, out); return; } catch (e) { tooLarge(e); }
    // Yanıt satırında önce yalnızca başlık adları atılır: sağlayıcının gönderdiği adlar, kuralda adı yazılı yanıt
    // başlıklarının değerlerini (ör. kullanım sınırı durumu) satırdan düşürmesin.
    if (out.kind === 'response' && out.header_names) {
      const { header_names: names, ...keep } = out;
      try { record.write(id, { ...keep, line_truncated: true }); return; } catch (e) { tooLarge(e); }
    }
    const { paths, observed, header_names, header_values, trailer_names, ancestors, headers, detail, ...rest } = out;
    try { record.write(id, { ...rest, line_truncated: true }); return; } catch (e) { tooLarge(e); }
    // Yanıt satırının sınırı daha sıkıdır: son çare olarak yanıttan okunan alanlar da atılır.
    const { fields, unavailable, ...small } = rest;
    record.write(id, { ...small, line_truncated: true });
  };

  // Yazılamayan satır için kalıcı işaret bırakılır; o da yazılamazsa yalnızca günlüğe düşer.
  const lost = (id, what, e) => {
    log('record write failed: ' + safeText(e && e.message, 120));
    try { if (record.noteDropped) record.noteDropped(id, what); } catch (e2) { log('record marker failed: ' + safeText(e2 && e2.message, 120)); }
  };

  function describe(call, cb) {
    if (!authorize(call, ['gateway', 'supervisor'])) return cb(unauthenticated());
    // Karşı taraf bir protokol sürümü ya da zorunlu yetenek bildirdiyse ve bu servis onu karşılamıyorsa trafik kabul
    // edilmez (protokol: "Middleware must reject unmet requirements before accepting traffic").
    const peer = call.request && call.request.gateway;
    if (peer) {
      const unmet = (peer.required_capabilities || []).filter(c => c !== CAP_CONTRACT && c !== CAP_HOOKS);
      if ((peer.protocol_version && Number(peer.protocol_version.major) !== 1) || unmet.length) {
        log('describe refused: unsupported protocol version or capability');
        return cb({ code: grpc.status.FAILED_PRECONDITION, details: 'unsupported protocol version or required capability' });
      }
    }
    cb(null, {
      name: NAME, service_version: VERSION,
      bindings: [
        { operation: 'SUPERVISOR_MIDDLEWARE_OPERATION_HTTP_REQUEST', phase: 'SUPERVISOR_MIDDLEWARE_PHASE_PRE_CREDENTIALS', max_payload_bytes: String(MAX_PAYLOAD) },
        { operation: 'SUPERVISOR_MIDDLEWARE_OPERATION_HTTP_RESPONSE', phase: 'SUPERVISOR_MIDDLEWARE_PHASE_PRE_RETURN', max_payload_bytes: String(MAX_PAYLOAD) },
      ],
      expected_audience: verify ? audience : '',
      extension: { protocol_version: { major: 1, minor: 0 }, implementation_name: NAME, implementation_version: VERSION,
        supported_capabilities: [CAP_CONTRACT, CAP_HOOKS], required_capabilities: [CAP_HOOKS] },
    });
  }

  function validateConfig(call, cb) {
    if (!authorize(call, ['gateway', 'supervisor'])) return cb(unauthenticated());
    const got = digestOf(call.request && call.request.config);
    let problem = got.problem;
    if (!problem && pins && !pins.has(got.digest)) problem = 'the rule is not pinned';
    if (!problem) { try { problem = specProblem(got.spec); } catch (e) { problem = safeText(e && e.message, 120) || 'config could not be read'; } }
    cb(null, { valid: !problem, reason: problem || '' });
  }

  // Bir akışın ortak başlangıcı: kimlik, sandbox, kural. Hata durumunda { deny } döner.
  function open(claims, p) {
    const ctx = p.context || {};
    const proc = ctx.originating_process || {};
    // Uygulanan kuralın özeti (rule_digest) yalnızca kural uygulandığında satıra girer: kaydı okuyan, kuralın turun
    // beklediği kural olup olmadığını satırdan görür. Uygulanmayan (sabitlenmemiş, derlenemeyen ya da sandbox uyuşmazlığı
    // yüzünden bakılmayan) kuralın özeti config_digest olarak yazılır: reddedilen bir istek, beklenen kuralı göndermiş olsa
    // da o kuralın uygulandığını göstermesin. Çözülemeyen kuralın satırı özet taşımaz.
    const got = digestOf(p.config);
    const sent = got.digest ? { config_digest: got.digest } : {};
    // Kayıt, belirteçteki sandbox kimliğine yazılır; bağlamdaki kimlik onunla aynı olmalıdır.
    if (claims.sandbox_id !== undefined && claims.sandbox_id !== ctx.sandbox_id) return { sandboxId: claims.sandbox_id, base: sent, deny: 'caller_mismatch' };
    const base = { request_id: safeText(ctx.request_id || '', 80), sandbox: safeText(ctx.sandbox || '', 80),
      binary: safeText(proc.binary || '', 200), ancestors: (proc.ancestors || []).slice(0, 8).map(a => safeText(a, 200)) };
    if (got.problem) return { sandboxId: ctx.sandbox_id, base, deny: 'config_invalid', detail: got.problem };
    let rules;
    try { rules = rulesFor(got); } catch (e) { return { sandboxId: ctx.sandbox_id, base: { ...base, ...sent }, deny: e.code === 'NOT_PINNED' ? 'rule_not_pinned' : 'config_invalid', detail: e.message }; }
    return { sandboxId: ctx.sandbox_id, base: { ...base, rule_digest: got.digest }, rules };
  }

  function requestHook(stream) {
    const claims = authorize(stream, ['supervisor']);
    if (!claims) { stream.emit('error', unauthenticated()); return; }
    let s = null;          // open() sonucu
    let pending = null;    // gövde beklenen karar (requestHead sonucu)
    let line = null;       // kayda yazılacak istek satırı
    let ended = false;
    let decided = false;   // istek satırı yazıldı
    let endNoted = false;  // istek sonu satırı yazıldı
    const finish = () => { if (!ended) { ended = true; stream.end(); } };
    // Karar verilmeden biten istek (aday bağlantıyı kesti, politika reddetti, akış kapandı...): tek bir istek sonu satırı
    // bırakır. Satır isteğin başında görülenleri de taşır (hedef, başlık adları, isteği yapan ikili, kural yolu): istek
    // satırı hiç yazılmadığı için başka yerde görünmezler. Gövdesi beklenirken biten istek baş şartına takılmışsa
    // (record kipi) o neden de satırda kalır. Kararı verilmiş istekte ve hiç istek görmemiş akışta bir şey yazılmaz.
    const noteEnd = reason => {
      if (endNoted || decided || !s || s.sandboxId === undefined) return;
      endNoted = true;
      const end = { kind: 'request_end', ...(s.base || {}), ...(line || {}), reason };
      const head = pending && pending.head;
      if (head) { end.would_deny = REASON.test(head.reason) ? head.reason : 'denied'; if (head.detail) end.detail = safeText(head.detail, 160); }
      try { put(s.sandboxId, end); }
      catch (e) { lost(s.sandboxId, 'request_end', e); }
    };
    // Karar: reason null ise geçer. record kipinde reddedilmez; neden "would_deny" olarak kayda girer (force: kipten
    // bağımsız ret). Kayıt yazılamazsa istek geçmez (kip ne olursa olsun): kayıtsız geçen istek olmaz.
    const decide = (reason, detail, pass, force) => {
      decided = true;
      const recordOnly = !force && s.rules && s.rules.mode === 'record';
      const code = reason && REASON.test(reason) ? reason : reason ? 'denied' : null;
      const out = { kind: 'request', ...s.base, ...line, decision: code && !recordOnly ? 'deny' : 'allow' };
      if (code) { out[recordOnly ? 'would_deny' : 'reason'] = code; if (detail) out.detail = safeText(detail, 160); }
      // Yazılamayan istek satırı için de kalıcı işaret bırakılır: reddedilen bu isteğin kayıtta satırı olmaz, kaydın
      // eksik olduğu yalnızca işaretten anlaşılır.
      try { put(s.sandboxId, out); } catch (e) {
        lost(s.sandboxId, 'request', e);
        stream.write({ deny: { diagnostics: { reason_code: 'record_failed' } } }); finish(); return;
      }
      if (code && !recordOnly) { stream.write({ deny: { diagnostics: { reason_code: code } } }); finish(); } else pass();
    };
    const onEvent = ev => {
      if (ev.preflight) {
        // Bir akışta tek bir preflight olur; ikincisi kuralı, sandbox'ı ya da kayıt satırını değiştiremez.
        if (s) { if (!decided) decide('protocol_error', 'second preflight', () => {}, true); return; }
        const p = ev.preflight;
        s = open(claims, p);
        const head = p.request || {};
        const target = head.target || {};
        const headers = head.headers || [];
        const modes = (p.permitted_body_modes || []).map(m => MODE[m]).filter(Boolean);
        const unavailable = (p.unavailable_body_modes || []).map(u => lower(u.reason));
        line = { host: safeText(target.host || '', 120), port: Number(target.port) || undefined, method: safeText(target.method || '', 16), path: safeText(target.path || '', 200),
          query: safeText(target.query || '', 80), header_names: [...new Set(headers.slice(0, 128).map(h => safeText(h.name || '', 60)))].sort(),
          content_encoding: encodingClass(headerOf(headers, 'content-encoding')),
          declared_bytes: p.declared_body_bytes === undefined || p.declared_body_bytes === null ? undefined : Number(p.declared_body_bytes) };
        if (s.deny) { s.base = s.base || {}; decide(s.deny, s.detail, () => {}, true); return; }
        const h = requestHead(s.rules, { host: target.host, method: target.method, path: target.path, query: target.query, headers,
          declared: p.declared_body_bytes, modes, unavailable });
        line.route = h.route ? h.route.id : undefined;
        // Kuralın gözlenecek diye adını yazdığı başlıkların değerleri (headers.observe); karardan bağımsızdır.
        const seenHeaders = headerObserved(h.route, headers);
        if (Object.keys(seenHeaders.observed).length) line.header_values = seenHeaders.observed;
        if (seenHeaders.truncated) line.header_values_truncated = true;
        const cont = () => { stream.write({ preflight_result: { continue_without_body: {} } }); finish(); };
        const limit = Math.min(MAX_PAYLOAD, Number((p.limits && p.limits.max_whole_body_bytes) || 0));
        const inspect = () => { stream.write({ preflight_result: { inspect: { whole_body: { max_body_bytes: String(limit) } } } }); };
        if (h.next === 'deny') {
          // record kipi bir gözlemdir: bilinen bir model yolunda istek sorgu ya da başlık şartına takılsa da gövdesi
          // okunur, yoksa o isteğin gövde alanları ve gözlenen değerleri kayda girmez. Kuralın kararı olarak ilk takılan
          // neden (head) kalır. Gövde sunulmuyorsa okunamaz; enforce kipinde istek gövdesi beklenmeden reddedilir.
          if (s.rules.mode === 'record' && h.route && h.route.kind === 'model' && modes.includes('whole') && limit > 0) {
            pending = { next: 'whole', route: h.route, limit, head: { reason: h.reason, detail: h.detail } };
            inspect();
            return;
          }
          decide(h.reason, h.detail, cont); return;
        }
        if (h.next === 'continue') { decide(null, '', cont); return; }
        if (!(limit > 0)) { decide('body_unreadable', 'no whole-body limit offered', cont); return; }
        pending = { ...h, limit };
        inspect();
        return;
      }
      if (ev.whole_body && pending) {
        const data = ev.whole_body.data || Buffer.alloc(0);
        const h = pending;
        pending = null;
        line.body_bytes = data.length;
        // Gövdeden sonra gelen başlıklar (trailer) kuralda yer almaz: varsa istek reddedilir.
        const trailers = ev.whole_body.trailers || [];
        if (trailers.length) line.trailer_names = [...new Set(trailers.slice(0, 32).map(x => safeText((x && x.name) || '', 60)))].sort();
        const unchanged = () => { stream.write({ whole_body_result: { unchanged: {} } }); finish(); };
        if (h.next === 'empty') { decide(data.length ? 'body_not_allowed' : trailers.length ? 'trailers_not_allowed' : null, '', unchanged); return; }
        const r = requestBody(s.rules, h.route, data);
        if (Object.keys(r.observed).length) line.observed = r.observed;
        if (r.observedTruncated) line.observed_truncated = true;
        if (r.paths) { line.paths = r.paths; if (r.pathsTruncated) line.paths_truncated = true; }
        // Kuralın özetini istediği değerler (observe_digests) ve dize biçiminin görüldüğü yollar (string_or).
        if (r.digests && Object.keys(r.digests).length) line.digests = r.digests;
        if (r.digestsTruncated) line.digests_truncated = true;
        if (r.stringForms) line.string_forms = r.stringForms;
        // Baş şartına takılmış istek (yalnızca record kipinde buraya gelir): gövdenin kendi kararı yazılmaz.
        if (h.head) { decide(h.head.reason, h.head.detail, unchanged); return; }
        // Yeniden yazılan gövde özgün gövdeden uzun olabilir (ör. 1e15 -> 1000000000000000); sınırı aşarsa reddedilir.
        if (!r.reason && r.replacement && r.replacement.length > h.limit) { r.reason = 'body_too_large'; r.replacement = null; }
        if (!r.reason && trailers.length) { r.reason = 'trailers_not_allowed'; r.replacement = null; }
        decide(r.reason, r.detail, () => {
          if (r.replacement) stream.write({ whole_body_result: { replacement: r.replacement } }); else stream.write({ whole_body_result: { unchanged: {} } });
          finish();
        });
        return;
      }
      // Karar verilmeden gelen oturum sonu (aday bağlantıyı kesti, politika reddetti...): nedeni kayda girer. Karardan
      // sonra akış kapalıdır ve bu olay işlenmez.
      if (ev.session_end) { noteEnd(lower(ev.session_end.reason)); finish(); }
    };
    stream.on('data', ev => {
      if (ended) return;
      try { onEvent(ev); } catch (e) {
        // Beklenmeyen bir hata isteği geçirmez; ret kayda da yazılır.
        log('request hook failed: ' + safeText(e && e.message, 160));
        if (!decided && s && line) {
          decided = true;
          try { put(s.sandboxId, { kind: 'request', ...(s.base || {}), ...line, decision: 'deny', reason: 'guard_error' }); }
          catch (e2) { lost(s.sandboxId, 'request', e2); }
        }
        if (!ended) { try { stream.write({ deny: { diagnostics: { reason_code: 'guard_error' } } }); } catch { /* akış kapanmış */ } finish(); }
      }
    });
    // Oturum sonu olayı en iyi çabayla gönderilir: gelmeden kapanan akışta da bekleyen istek kayıtsız kalmaz.
    stream.on('end', () => { noteEnd('stream_end'); finish(); });
    stream.on('error', () => { noteEnd('stream_error'); ended = true; });
    stream.on('cancelled', () => { noteEnd('stream_cancelled'); ended = true; });
  }

  function responseHook(stream) {
    const claims = authorize(stream, ['supervisor']);
    if (!claims) { stream.emit('error', unauthenticated()); return; }
    let s = null;
    let line = null;
    let rd = null;
    let mode = 'none';
    let bytes = 0;
    let ended = false;
    let written = false;
    let waiting = false;
    const finish = () => { if (!ended) { ended = true; stream.end(); } };
    // Çıkış kuyruğu dolduysa (yanıtı okuyan taraf yavaşsa) boşalana kadar yeni girdi alınmaz: kuyruk sınırsız büyümez.
    const relay = msg => {
      if (stream.write(msg) || waiting) return;
      waiting = true;
      stream.pause();
      stream.once('drain', () => { waiting = false; stream.resume(); });
    };
    // Yanıt satırı akış kapanırken bir kez yazılır; nasıl bittiği (end) alanındadır.
    const close = how => {
      if (written || !s || !line) return;
      written = true;
      const out = { kind: 'response', ...s.base, ...line, body: mode, bytes, end: how };
      if (rd) { try { rd.end(); } catch { /* okuyucu hatası kayda reader_failed olarak girer */ } out.fields = rd.fields(); }
      try { put(s.sandboxId, out); } catch (e) { lost(s.sandboxId, 'response', e); }
    };
    const onEvent = ev => {
      if (ev.preflight) {
        if (s) return;   // bir akışta tek bir preflight olur
        const p = ev.preflight;
        s = open(claims, p);
        const head = p.response || {};
        const target = head.target || {};
        const headers = head.headers || [];
        const modes = (p.permitted_body_modes || []).map(m => MODE[m]).filter(Boolean);
        line = { host: safeText(target.host || '', 120), method: safeText(target.method || '', 16), path: safeText(target.path || '', 200),
          status: Number(head.status_code) || 0, content_type: typeClass(headerOf(headers, 'content-type')),
          // Yalnızca adlar (istek satırındaki gibi): sağlayıcının hangi başlıkları gönderdiği kayıttan okunabilsin.
          header_names: [...new Set(headers.slice(0, 128).map(h => safeText((h && h.name) || '', 60)))].sort() };
        const unavailable = (p.unavailable_body_modes || []).map(u => lower(u.reason));
        if (unavailable.length) line.unavailable = [...new Set(unavailable)].slice(0, 8).map(u => safeText(u, 40));
        const route = s.rules ? responseRoute(s.rules, target) : null;
        if (s.deny) line.problem = s.deny;
        if (route) {
          line.route = route.id;
          const kept = {};
          for (const h of headers) if (h && route.responseHeaders.has(h.name)) kept[h.name] = safeText(h.value || '', 160);
          if (Object.keys(kept).length) line.headers = kept;
        }
        // Yanıt hiçbir zaman engellenmez: istek sağlayıcıya ulaşmıştır, engellemek onu geri almaz.
        if (route && route.kind === 'model' && modes.includes('duplex')) {
          mode = 'duplex'; rd = reader(route.response, headerOf(headers, 'content-type'));
          stream.write({ preflight_result: { inspect: { duplex: {} } } });
        } else if (route && route.kind === 'model' && modes.includes('whole') && Number((p.limits && p.limits.max_whole_body_bytes) || 0) > 0) {
          mode = 'whole'; rd = reader(route.response, headerOf(headers, 'content-type'));
          stream.write({ preflight_result: { inspect: { whole_body: { max_body_bytes: String(Math.min(MAX_PAYLOAD, Number(p.limits.max_whole_body_bytes))) } } } });
        } else { stream.write({ preflight_result: { continue_without_body: {} } }); close('not_inspected'); finish(); }
        return;
      }
      if (ev.begin) { if (mode === 'duplex') stream.write({ output_start: {} }); return; }
      if (ev.input_chunk && mode === 'duplex') {
        const data = ev.input_chunk.data || Buffer.alloc(0);
        bytes += data.length;
        rd.push(data);
        relay({ output_chunk: { data } });
        return;
      }
      if (ev.input_end && mode === 'duplex') { stream.write({ finish: {} }); line.complete_body = true; close('complete'); finish(); return; }
      if (ev.whole_body && mode === 'whole') {
        const data = ev.whole_body.data || Buffer.alloc(0);
        bytes = data.length;
        rd.push(data);
        line.complete_body = true;
        stream.write({ whole_body_result: { unchanged: {} } });
        close('complete'); finish();
        return;
      }
      // Gövde bitmeden gelen oturum sonu: yanıtın neden yarıda kaldığını söyler (aday bağlantıyı kesti, sağlayıcı
      // koptu...). Gövde bittikten sonra akış zaten kapalıdır ve bu olay beklenmez.
      if (ev.session_end) { close(lower(ev.session_end.reason)); finish(); }
    };
    stream.on('data', ev => {
      if (ended) return;
      try { onEvent(ev); } catch (e) {
        // Yanıt aşamasındaki bir hata akışı bozar; OpenShell bunu aşama arızası sayar ve yanıtı adaya vermez.
        log('response hook failed: ' + safeText(e && e.message, 160));
        close('guard_error');
        if (!ended) { ended = true; stream.emit('error', { code: grpc.status.INTERNAL, details: 'guard error' }); }
      }
    });
    stream.on('end', () => { close('stream_closed'); finish(); });
    stream.on('error', () => { ended = true; close('stream_error'); });
    stream.on('cancelled', () => { ended = true; close('cancelled'); });
  }

  return { describe, validateConfig, requestHook, responseHook };
}

function loadPackage(grpc, loader) {
  const def = loader.loadSync(path.join(PROTO_DIR, 'supervisor_middleware.proto'),
    { includeDirs: [PROTO_DIR], keepCase: true, longs: String, enums: String, defaults: false, oneofs: true });
  return grpc.loadPackageDefinition(def).openshell.middleware.v1;
}

// Sunucuyu kurar (dinlemeye başlamaz). İlan edilmeyen çağrılar (eski tek adımlı kanca, WebSocket) UNIMPLEMENTED döner.
function buildServer({ grpc, loader, record, verify, pins = null, audience, log }) {
  const pkg = loadPackage(grpc, loader);
  const h = handlers({ grpc, record, verify, pins, audience, log });
  const server = new grpc.Server({ 'grpc.max_receive_message_length': 2 * MAX_PAYLOAD, 'grpc.max_send_message_length': 2 * MAX_PAYLOAD });
  const no = name => (call, cb) => { const e = { code: grpc.status.UNIMPLEMENTED, details: name + ' is not served' }; if (typeof cb === 'function') cb(e); else call.emit('error', e); };
  server.addService(pkg.SupervisorMiddleware.service, { Describe: h.describe, ValidateConfig: h.validateConfig,
    EvaluateHttpRequest: no('EvaluateHttpRequest'), EvaluateWebSocketSession: no('EvaluateWebSocketSession') });
  server.addService(pkg.HttpHooks.service, { EvaluateHttpRequestHook: h.requestHook, EvaluateHttpResponseHook: h.responseHook });
  return { server, pkg };
}

function parseArgs(argv) {
  const a = { insecure: false };
  const names = { '--listen': 'listen', '--record-dir': 'recordDir', '--rules-dir': 'rulesDir', '--tls-cert': 'tlsCert', '--tls-key': 'tlsKey',
    '--jwt-public-key': 'jwtKey', '--gateway-id': 'gatewayId', '--audience': 'audience', '--jwt-kid': 'kid', '--record-group': 'recordGroup' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--insecure-local') { a.insecure = true; continue; }
    const k = names[argv[i]];
    if (!k || argv[i + 1] === undefined) throw new Error('unknown or incomplete argument: ' + argv[i]);
    a[k] = argv[++i];
  }
  const m = /^(127\.0\.0\.1|\[::1\]):(\d{1,5})$/.exec(a.listen || '');
  if (!m || Number(m[2]) > 65535) throw new Error('--listen must be 127.0.0.1:<port> or [::1]:<port>');
  if (!a.recordDir) throw new Error('--record-dir is required');
  // Boş bir --rules-dir (ör. tanımsız bir kabuk değişkeni) sabitlemeyi sessizce kapatmasın.
  if (a.rulesDir !== undefined && !a.rulesDir) throw new Error('--rules-dir must not be empty');
  const auth = ['tlsCert', 'tlsKey', 'jwtKey', 'gatewayId', 'audience'];
  if (a.insecure) { if (auth.some(k => a[k]) || a.kid) throw new Error('--insecure-local cannot be combined with TLS or token options'); }
  else if (!auth.every(k => a[k])) throw new Error('TLS and token options are all required (or pass --insecure-local for a local trial)');
  else if (!a.rulesDir) throw new Error('--rules-dir is required with TLS and token options (the pinned rules)');
  // Okuma grubu: kaydı yöneten hesap bu grubun üyesi olarak okur (record.cjs readGroup). Ayrı hesapta (TLS kipi) zorunlu.
  if (a.recordGroup !== undefined) {
    if (!/^[1-9][0-9]{0,9}$/.test(a.recordGroup)) throw new Error('--record-group must be a numeric group id above 0');
    a.recordGroup = Number(a.recordGroup);
  } else if (!a.insecure) throw new Error('--record-group is required with TLS and token options (the record read group)');
  return a;
}

function privateFile(file) {
  const st = fs.statSync(file);
  if (process.platform !== 'win32' && (st.uid !== process.getuid() || (st.mode & 0o077))) throw new Error(file + ' must belong to this user with mode 600');
  return fs.readFileSync(file);
}

function main(argv) {
  const a = parseArgs(argv);
  const grpc = require('@grpc/grpc-js');
  const loader = require('@grpc/proto-loader');
  const log = msg => console.error(new Date().toISOString() + ' ' + NAME + ': ' + msg);
  // Kurallar kayıttan önce okunur: sabitlenmiş kuralı okunamayan servis kayıt klasörüne hiçbir şey yazmaz.
  const pins = a.rulesDir !== undefined ? loadPins(a.rulesDir) : null;
  const record = openRecord(a.recordDir, { readGroup: a.recordGroup });
  if (a.recordGroup !== undefined) log('record read group: ' + a.recordGroup);
  let verify = null;
  let creds;
  if (a.insecure) {
    creds = grpc.ServerCredentials.createInsecure();
    log('WARNING: --insecure-local: no TLS and no caller authentication; not for measurement rounds');
  } else {
    verify = verifier({ publicKeyPem: fs.readFileSync(a.jwtKey), gatewayId: a.gatewayId, audience: a.audience, kid: a.kid });
    // İstemci sertifikası istenmez: çağıranı belirteç doğrular (OpenShell mTLS sunmaz).
    creds = grpc.ServerCredentials.createSsl(null, [{ private_key: privateFile(a.tlsKey), cert_chain: fs.readFileSync(a.tlsCert) }], false);
  }
  if (pins) log('pinned rules: ' + [...pins.keys()].map(d => d.slice(0, 12)).join(', '));
  else log('WARNING: no --rules-dir: any valid rule in the policy is applied; not for measurement rounds');
  const { server } = buildServer({ grpc, loader, record, verify, pins, audience: a.audience, log });
  server.bindAsync(a.listen, creds, (err, port) => {
    if (err) { log('bind failed: ' + err.message); process.exitCode = 1; return; }
    log('listening on ' + a.listen.replace(/:\d+$/, ':' + port) + (verify ? ' (TLS, token required)' : ' (insecure-local)'));
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.tryShutdown(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(NAME + ': ' + e.message); process.exitCode = 2; }
}

module.exports = { handlers, buildServer, loadPackage, parseArgs, NAME, VERSION, MAX_PAYLOAD, PROTO_DIR };
