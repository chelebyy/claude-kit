'use strict';
// Denetim servisinin kural motoru. Saf işlevlerdir: ağ, dosya ve gRPC yoktur, bu yüzden testleri kurulum adımı
// olmadan çalışır (node --test claude/models/eval/guard/rules.test.cjs).
//
// Kural bir izin listesidir ve veridir: sandbox politikasındaki denetim girdisinin `config` alanından gelir. Listede
// olmayan her şey reddedilir (yol, sorgu, başlık adı, gövde alanı). Hangi başlıkların ve hangi iç içe değerlerin
// sınanacağı da listenin verisidir; listede hiç başlık kuralı yoksa başlıklar sınanmaz.
//
// Biçim (version 1):
//   { version: 1, mode: 'enforce' | 'record', routes: [ROUTE, ...] }
//   ROUTE = { id, host, method, path, kind: 'model' | 'side',
//             query: 'any' | [tam sorgu metni, ...]   (yoksa yalnızca boş sorgu),
//             headers: { allow: [ad], pins: { ad: [değer] }, tokens: { ad: [parça] }, require: [ad] }   (isteğe bağlı),
//             body: 'none' | 'any'                      (side; yoksa 'none'),
//             body: { opaque: [yol], paths: [yol], pins: { yol: [değer] }, require: [yol], observe: [yol] }   (model),
//             response: 'anthropic' | 'openai-responses' (model; yanıttan alan okuma biçimi),
//             response_headers: [ad, ...] }             (kayda değeri yazılacak yanıt başlıkları)
//   Başlık kuralı: yalnızca allow, pins, tokens ve require'da adı geçen başlıklar gönderilebilir; pins tam değeri,
//   tokens virgülle ayrılmış parçaları sınar; require'daki her başlık bulunmalıdır.
//   Gövde yolu: nesne anahtarları '.' ile, dizi elemanları '[]' ile yazılır (ör. 'tools[].name'). Bir dizinin skaler
//   elemanları ancak 'yol[]' listedeyse (paths ya da pins) geçer.
//   opaque: içine bakılmayan alt ağaçlar (mesaj içeriği gibi serbest metin). paths: bunların dışında izinli anahtar
//   yolları. pins: o yoldaki her değer listedeki bir skaler olmalı. require: en az bir kez bulunmalı.
//
// mode 'record': hiçbir istek reddedilmez; kuralın ne karar vereceği kayda "would_deny" diye yazılır. İzin listesi
// böyle bir gözlem koşusundan çıkarılır.

const LIMITS = { specBytes: 60000, routes: 64, list: 512, text: 256, depth: 64, observedPaths: 1000, observedValues: 64, value: 160 };
const REASON = /^[a-z][a-z0-9_]{0,63}$/;
const ROUTE_KEYS = ['id', 'host', 'method', 'path', 'kind', 'query', 'headers', 'body', 'response', 'response_headers'];
const BODY_KEYS = ['opaque', 'paths', 'pins', 'require', 'observe'];
const HEADER_KEYS = ['allow', 'pins', 'tokens', 'require'];
const RESPONSE_KINDS = ['anthropic', 'openai-responses'];
const BAD_KEY = /[.[\]]/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = v => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const strList = (v, max = LIMITS.list) => Array.isArray(v) && v.length <= max && v.every(s => typeof s === 'string' && s.length > 0 && s.length <= LIMITS.text);
const onlyKeys = (o, keys) => Object.keys(o).every(k => keys.includes(k));

// Kayda ve günlüğe giden her metin buradan geçer: adayın denetleyebildiği bir değer kayda satır, denetim karakteri ya
// da uzun metin sokamasın.
function safeText(v, max = LIMITS.value) {
  return String(v).replace(/[^\x20-\x7e]/g, '?').slice(0, max);
}

function pinsProblem(pins, what) {
  if (!isObj(pins) || Object.keys(pins).length > LIMITS.list) return what + ' must be an object';
  for (const [k, list] of Object.entries(pins)) {
    if (!k || k.length > LIMITS.text) return what + ' has an invalid name';
    if (!Array.isArray(list) || list.length > LIMITS.list || !list.every(isScalar)) return what + '.' + safeText(k, 60) + ' must be a list of scalars';
  }
  return null;
}

// Geçerliyse null, değilse İngilizce kısa bir neden döner. Bilinmeyen anahtar hatadır: yanlış yazılmış bir alan
// kuralı sessizce gevşetmesin.
function specProblem(spec) {
  if (!isObj(spec)) return 'config must be an object';
  let size;
  try { size = Buffer.byteLength(JSON.stringify(spec)); } catch { return 'config is not serializable'; }
  if (size > LIMITS.specBytes) return 'config is too large';
  if (!onlyKeys(spec, ['version', 'mode', 'routes'])) return 'config has an unknown key';
  if (spec.version !== 1) return 'config.version must be 1';
  if (spec.mode !== 'enforce' && spec.mode !== 'record') return 'config.mode must be "enforce" or "record"';
  if (!Array.isArray(spec.routes) || !spec.routes.length || spec.routes.length > LIMITS.routes) return 'config.routes must be a non-empty list';
  const ids = new Set();
  const targets = new Set();
  for (const r of spec.routes) {
    if (!isObj(r) || !onlyKeys(r, ROUTE_KEYS)) return 'a route has an unknown key';
    if (typeof r.id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(r.id) || ids.has(r.id)) return 'route ids must be unique short names';
    ids.add(r.id);
    const at = 'route ' + r.id;
    if (typeof r.host !== 'string' || !/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(r.host)) return at + ': host must be a lowercase host name';
    if (typeof r.method !== 'string' || !/^[A-Z]{3,10}$/.test(r.method)) return at + ': method must be an uppercase HTTP method';
    if (typeof r.path !== 'string' || !/^\/[\x21-\x7e]{0,255}$/.test(r.path) || /[?#]/.test(r.path)) return at + ': path must be an absolute path without a query';
    const target = r.host + ' ' + r.method + ' ' + r.path;
    if (targets.has(target)) return at + ': the same host, method and path appears twice';
    targets.add(target);
    if (r.kind !== 'model' && r.kind !== 'side') return at + ': kind must be "model" or "side"';
    if (r.query !== undefined && r.query !== 'any' && !(Array.isArray(r.query) && r.query.length <= LIMITS.list && r.query.every(q => typeof q === 'string' && q.length <= LIMITS.text))) return at + ': query must be "any" or a list of query strings';
    if (r.headers !== undefined) {
      const h = r.headers;
      if (!isObj(h) || !onlyKeys(h, HEADER_KEYS)) return at + ': headers has an unknown key';
      for (const k of ['allow', 'require']) if (h[k] !== undefined && !strList(h[k])) return at + ': headers.' + k + ' must be a list of names';
      for (const k of ['pins', 'tokens']) {
        if (h[k] === undefined) continue;
        const p = pinsProblem(h[k], 'headers.' + k);
        if (p) return at + ': ' + p;
        if (!Object.values(h[k]).every(l => l.every(x => typeof x === 'string'))) return at + ': headers.' + k + ' values must be strings';
      }
      const names = [...(h.allow || []), ...(h.require || []), ...Object.keys(h.pins || {}), ...Object.keys(h.tokens || {})];
      if (!names.every(n => /^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(n))) return at + ': header names must be lowercase tokens';
    }
    if (r.response_headers !== undefined && !(strList(r.response_headers, 64) && r.response_headers.every(n => /^[a-z0-9-]+$/.test(n)))) return at + ': response_headers must be a list of lowercase names';
    if (r.kind === 'side') {
      if (r.body !== undefined && r.body !== 'none' && r.body !== 'any') return at + ': a side route body must be "none" or "any"';
      if (r.response !== undefined) return at + ': a side route has no response reader';
      continue;
    }
    if (!RESPONSE_KINDS.includes(r.response)) return at + ': response must be one of ' + RESPONSE_KINDS.join(', ');
    const b = r.body;
    if (!isObj(b) || !onlyKeys(b, BODY_KEYS)) return at + ': a model route needs a body rule';
    for (const k of ['opaque', 'paths', 'require', 'observe']) if (b[k] !== undefined && !strList(b[k])) return at + ': body.' + k + ' must be a list of paths';
    if (!b.paths || !b.paths.length) return at + ': body.paths must not be empty';
    if (b.pins !== undefined) { const p = pinsProblem(b.pins, 'body.pins'); if (p) return at + ': ' + p; }
    // Kural açıkken model ve en az bir zorunlu alan olmadan bir model yolu anlamsızdır: neyin ölçüldüğü sınanmaz.
    if (spec.mode === 'enforce' && !(b.require && b.require.length && b.pins && Object.keys(b.pins).length)) return at + ': an enforcing model route needs body.require and body.pins';
    const known = new Set([...b.paths, ...(b.opaque || [])]);
    const parentOf = p => p.replace(/\[\]$/, '');
    for (const k of [...Object.keys(b.pins || {}), ...(b.require || [])]) {
      if (!known.has(parentOf(k))) return at + ': ' + safeText(k, 80) + ' is pinned or required but not in body.paths';
    }
    for (const o of b.opaque || []) {
      if ([...Object.keys(b.pins || {}), ...(b.require || []), ...b.paths].some(p => p !== o && (p.startsWith(o + '.') || p.startsWith(o + '[]')))) return at + ': a path lies inside the opaque subtree ' + safeText(o, 80);
    }
  }
  return null;
}

// Doğrulanmış kuralı arama yapılarına çevirir.
function compile(spec) {
  const problem = specProblem(spec);
  if (problem) throw new Error(problem);
  const routes = spec.routes.map(r => {
    const h = r.headers;
    const c = { id: r.id, host: r.host, method: r.method, path: r.path, kind: r.kind,
      query: r.query === 'any' ? null : new Set(r.query || ['']),
      headers: h ? { allow: new Set([...(h.allow || []), ...(h.require || []), ...Object.keys(h.pins || {}), ...Object.keys(h.tokens || {})]), require: h.require || [],
        pins: new Map(Object.entries(h.pins || {}).map(([k, v]) => [k, new Set(v)])),
        tokens: new Map(Object.entries(h.tokens || {}).map(([k, v]) => [k, new Set(v)])) } : null,
      responseHeaders: new Set(r.response_headers || []), response: r.response || null };
    if (r.kind === 'side') c.body = r.body || 'none';
    else {
      const b = r.body;
      // Sabitlenen bir yol izinlidir: 'include[]' sabitlendiyse ayrıca paths'e yazmak gerekmez.
      c.body = { opaque: new Set(b.opaque || []), paths: new Set([...b.paths, ...Object.keys(b.pins || {})]), require: b.require || [], observe: new Set(b.observe || []),
        pins: new Map(Object.entries(b.pins || {}).map(([k, v]) => [k, v])) };
    }
    return c;
  });
  return { mode: spec.mode, routes, byTarget: new Map(routes.map(r => [r.host + ' ' + r.method + ' ' + r.path, r])) };
}

const routeFor = (rules, target) => rules.byTarget.get(String(target.host || '').toLowerCase() + ' ' + String(target.method || '').toUpperCase() + ' ' + String(target.path || '')) || null;

function headerVerdict(route, headers) {
  const h = route.headers;
  if (!h) return null;
  const seen = new Set();
  for (const { name, value } of headers) {
    const n = String(name || '').toLowerCase();
    if (!h.allow.has(n)) return { reason: 'header_not_allowed', detail: n };
    seen.add(n);
    const v = String(value === undefined || value === null ? '' : value);
    if (h.pins.has(n) && !h.pins.get(n).has(v)) return { reason: 'header_value_not_allowed', detail: n };
    if (h.tokens.has(n) && !v.split(',').map(s => s.trim()).filter(Boolean).every(t => h.tokens.get(n).has(t))) return { reason: 'header_value_not_allowed', detail: n };
  }
  for (const n of h.require) if (!seen.has(n)) return { reason: 'header_missing', detail: n };
  return null;
}

// İsteğin başına bakar (gövde gelmeden). Dönen `next`:
//   'deny'      -> reddet (record modunda: geçir, kayda would_deny yaz)
//   'continue'  -> gövdeye bakmadan geçir
//   'whole'     -> gövdenin tamamını iste, sonra requestBody ile karar ver
//   'empty'     -> gövdenin tamamını iste ve boş olmasını şart koş (gövdesiz yan yol)
// modes: OpenShell'in bu istek için sunduğu gövde biçimleri ('whole', 'duplex'); unavailable: sunulmayanların nedeni.
function requestHead(rules, head) {
  const route = routeFor(rules, head);
  if (!route) return { next: 'deny', reason: 'route_not_allowed', route: null };
  if (route.query && !route.query.has(String(head.query || ''))) return { next: 'deny', reason: 'query_not_allowed', route };
  const hv = headerVerdict(route, head.headers || []);
  if (hv) return { next: 'deny', route, ...hv };
  const whole = (head.modes || []).includes('whole');
  if (route.kind === 'side') {
    if (route.body === 'any') return { next: 'continue', route };
    if (Number(head.declared || 0) > 0) return { next: 'deny', reason: 'body_not_allowed', route };
    if (whole) return { next: 'empty', route };
    // Gövde biçimi sunulmadı: sıkıştırılmış ya da sınırı aşan bir gövde olabilir, o zaman reddedilir.
    if ((head.unavailable || []).some(u => u === 'encoded' || u === 'over_limit')) return { next: 'deny', reason: 'body_not_allowed', route };
    return { next: 'continue', route };
  }
  if (!whole) return { next: 'deny', reason: 'body_unreadable', route, detail: (head.unavailable || []).join(',') };
  return { next: 'whole', route };
}

function sameScalar(list, v) { return list.some(x => x === v); }

// Model isteğinin gövdesine bakar. Dönen: { reason, detail } (ret) ya da { reason: null, replacement } (geçer).
// Her durumda `observed` (observe yollarındaki değerler) ve record modunda `paths` (görülen anahtar yolları) döner.
//
// Geçen gövde yeniden yazılarak iletilir (replacement): sağlayıcının ayrıştırıcısı bizimkinden farklı okuyabileceği
// bir metni (yinelenen anahtar, geçersiz UTF-8, sondaki artık) görmez; sınanan şey ile giden şey aynıdır.
function requestBody(rules, route, buf) {
  const b = route.body;
  const out = { reason: null, detail: '', observed: {}, replacement: null };
  const record = rules.mode === 'record';
  const seen = record ? new Set() : null;
  let truncated = false;
  const fail = (reason, detail) => { if (!out.reason) { out.reason = reason; out.detail = safeText(detail || '', 120); } };

  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { fail('body_not_utf8'); return out; }
  let inexact = false;
  let root;
  try {
    root = JSON.parse(text, (k, v) => { if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) inexact = true; return v; });
  } catch { fail('body_not_json'); return out; }
  if (!isObj(root)) { fail('body_not_json'); return out; }
  // Yeniden yazmada değeri değişecek bir sayı (çok büyük tamsayı) varsa gövde reddedilir.
  if (inexact) fail('number_not_exact');

  const present = new Set();
  const observe = (p, v) => {
    if (!b.observe.has(p) || !isScalar(v)) return;
    const list = out.observed[p] || (out.observed[p] = []);
    const s = typeof v === 'string' ? safeText(v) : v;
    if (list.length < LIMITS.observedValues && !list.includes(s)) list.push(s);
  };
  const check = (p, v) => {
    present.add(p);
    observe(p, v);
    const pin = b.pins.get(p);
    if (pin && !(isScalar(v) && sameScalar(pin, v))) fail('value_not_allowed', p);
  };
  // Özyinelemesiz yürüyüş: derin bir gövde yığını taşırmasın.
  const stack = [[root, '', 0]];
  while (stack.length) {
    const [node, p, depth] = stack.pop();
    if (depth > LIMITS.depth) { fail('body_too_deep', p); break; }
    if (Array.isArray(node)) {
      const q = p + '[]';
      const listed = b.paths.has(q);
      for (const x of node) {
        if (isObj(x) || Array.isArray(x)) {
          // Sabitlenen eleman yolunda nesne ya da iç içe dizi olamaz; iç içe dizinin elemanları 'yol[][]' diye aranır.
          if (b.pins.has(q)) fail('value_not_allowed', q);
          stack.push([x, q, depth + 1]);
          continue;
        }
        if (seen) { if (seen.size < LIMITS.observedPaths) seen.add(safeText(q, 120)); else truncated = true; }
        if (!listed) fail('field_not_allowed', q);
        check(q, x);
      }
      continue;
    }
    for (const [k, x] of Object.entries(node)) {
      const q = p ? p + '.' + k : k;
      if (BAD_KEY.test(k)) { fail('field_not_allowed', q); continue; }
      if (seen) { if (seen.size < LIMITS.observedPaths) seen.add(safeText(q, 120)); else truncated = true; }
      if (b.opaque.has(q)) { present.add(q); continue; }
      if (!b.paths.has(q)) { fail('field_not_allowed', q); if (!record) continue; }
      if (isObj(x) || Array.isArray(x)) {
        // Sabitlenen bir yolda nesne ya da dizi olamaz (dizinin elemanları 'yol[]' ile sabitlenir).
        if (b.pins.has(q)) fail('value_not_allowed', q);
        present.add(q);
        stack.push([x, q, depth + 1]);
      } else check(q, x);
    }
  }
  for (const r of b.require) if (!present.has(r)) fail('field_missing', r);
  // Yürüyüş sırası anlam taşımaz: kayıt aynı gövde için hep aynı çıksın diye değerler sıralanır.
  for (const list of Object.values(out.observed)) list.sort((x, y) => (String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0));
  if (seen) { out.paths = [...seen].sort(); out.pathsTruncated = truncated; }
  if (!out.reason && !record) out.replacement = Buffer.from(JSON.stringify(root), 'utf8');
  return out;
}

// Yanıtın hangi kurala ait olduğunu bulur. Yanıt başında sorgu gizlenmiş gelir; eşleşme makine, yöntem ve yolladır.
const responseRoute = (rules, target) => routeFor(rules, target);

module.exports = { LIMITS, REASON, specProblem, compile, requestHead, requestBody, responseRoute, safeText };
