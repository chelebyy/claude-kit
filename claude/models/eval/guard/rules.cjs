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
//             headers: { allow: [ad], pins: { ad: [değer] }, tokens: { ad: [parça] }, require: [ad], observe: [ad] }   (isteğe bağlı),
//             body: 'none' | 'any'                      (side; yoksa 'none'),
//             body: { opaque: [yol], paths: [yol], pins: { yol: [değer] }, require: [yol], observe: [yol] }   (model),
//             response: 'anthropic' | 'openai-responses' (model; yanıttan alan okuma biçimi),
//             response_headers: [ad, ...] }             (kayda değeri yazılacak yanıt başlıkları)
//   Başlık kuralı: yalnızca allow, pins, tokens ve require'da adı geçen başlıklar gönderilebilir; pins tam değeri,
//   tokens virgülle ayrılmış parçaları sınar; require'daki her başlık bulunmalıdır. observe: değeri kayda yazılacak
//   başlıklar (özellik açan başlıkların değerleri gözlem koşusunda buradan okunur); izin vermez, yalnızca izinli bir
//   başlık gözlenebilir ve adı kimlik bilgisi taşıyabileceğini düşündüren bir başlık (authorization, cookie, key,
//   token...) gözlenemez. Bu ad denetimi bir emniyet payıdır, güvence değildir: hangi başlığın gözleneceğine kuralı
//   yazan karar verir.
//   Gövde yolu: nesne anahtarları '.' ile, dizi elemanları '[]' ile yazılır (ör. 'tools[].name'). Bir dizinin skaler
//   elemanları ancak 'yol[]' listedeyse (paths ya da pins) geçer.
//   opaque: içine bakılmayan alt ağaçlar (mesaj içeriği gibi serbest metin). paths: bunların dışında izinli anahtar
//   yolları. pins: o yoldaki her değer listedeki bir skaler olmalı. require: en az bir kez bulunmalı.
//   Yolun biçimi değerin biçimini de belirler: altında '.x' yazılı bir yol nesne, altında '[]' yazılı bir yol dizi,
//   altında bir şey yazılmamış yol skaler olmalıdır ('tools[].name' yazılıysa 'tools' dizi, 'tools[]' nesnedir; ayrıca
//   yazmak gerekmez). Böylece sabitlenen 'betas[]' değeri, 'betas' alanına dizi yerine skaler yazılarak atlatılamaz.
//   Nesne ya da dizi beklenen yerde null yok sayılır (alan hiç gönderilmemiş gibi; require'ı karşılamaz).
//
// mode 'record': hiçbir istek reddedilmez; kuralın ne karar vereceği kayda "would_deny" diye yazılır. İzin listesi
// böyle bir gözlem koşusundan çıkarılır.

const LIMITS = { specBytes: 60000, routes: 64, list: 512, text: 256, observedPaths: 1000, observedValues: 64, value: 160,
  // Kayıt satırına girecek metnin bütçeleri (bayt): görülen yollar ve gözlenen değerler. Satır sınırının (256 KiB) altında kalır.
  // pathText (bir yolun kayda yazılan en uzun hali) `text` ile aynıdır: bir kuralın listeleyebildiği her yol (en çok
  // `text` karakter) kayda kesilmeden girer ve içine inilen en uzun kap yolu da odur. Daha kısa bir sınır, gerçek bir
  // araç şemasındaki 121 karakterlik yolu kesiyor ve gözlemi eksik bırakıyordu (2026-12-28). Satırın boyutunu bu değil,
  // pathsBytes sınırlar. detail: ret nedeninin ayrıntısı (kısa bir ipucu; kesilmesi işaretlenmez).
  pathText: 256, detail: 120, pathsBytes: 96 * 1024, observedBytes: 32 * 1024,
  // OpenShell isteğin başını 128 satır ve kodlanmış 64 KiB ile sınırlar; sınıra dayanan bir baş eksik olabilir. Bayt
  // sınırı kodlama payı için düşük tutulur.
  headerLines: 128, headerBytes: 48 * 1024,
  // Gözlenen istek başlıkları: başlık başına ayrı değer sayısı, bir değerin uzunluğu ve kayıt satırına girecek toplam
  // metin (bayt). Değer sınırı gövde alanlarınınkinden (value) geniştir: özellik seçen bir başlık virgülle ayrılmış uzun
  // bir liste taşır (ör. anthropic-beta) ve listenin sonu görülmeyen bir gözlemden izin listesi yazılamaz.
  headerObservedValues: 8, headerObservedValue: 1024, headerObservedBytes: 8 * 1024 };
const PATH = /^[^.[\]]+(\[\])*(\.[^.[\]]+(\[\])*)*$/;
const REASON = /^[a-z][a-z0-9_]{0,63}$/;
const ROUTE_KEYS = ['id', 'host', 'method', 'path', 'kind', 'query', 'headers', 'body', 'response', 'response_headers'];
const BODY_KEYS = ['opaque', 'paths', 'pins', 'require', 'observe'];
const HEADER_KEYS = ['allow', 'pins', 'tokens', 'require', 'observe'];
// Adı bunlardan birini içeren başlığın değeri kayda yazdırılamaz (headers.observe).
const CREDENTIAL_NAME = /authorization|cookie|key|token|secret|password|credential/;
const RESPONSE_KINDS = ['anthropic', 'openai-responses'];
const BAD_KEY = /[.[\]]/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = v => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const strList = (v, max = LIMITS.list) => Array.isArray(v) && v.length <= max && v.every(s => typeof s === 'string' && s.length > 0 && s.length <= LIMITS.text);
const onlyKeys = (o, keys) => Object.keys(o).every(k => keys.includes(k));

// Kayda ve günlüğe giden her metin buradan geçer: adayın denetleyebildiği bir değer kayda satır, denetim karakteri ya
// da uzun metin sokamasın.
// Çıkan metin yazdırılabilir ASCII'dir ve çift tırnak ile ters bölü içermez: JSON'a yazılırken uzamaz, bu yüzden
// bayt bütçeleri karakter sayısıyla tutulabilir. Önce kesilir, sonra temizlenir (çok uzun bir girdi taranmaz).
function safeText(v, max = LIMITS.value) {
  return String(v).slice(0, max).replace(/[^\x20\x21\x23-\x5b\x5d-\x7e]/g, '?');
}

// Bir yolun üst kapları: 'tools[].name' -> [['tools', 'array'], ['tools[]', 'object']].
function containers(path) {
  const out = [];
  for (let i = 0; i < path.length; i++) {
    if (path[i] === '.') out.push([path.slice(0, i), 'object']);
    else if (path[i] === '[') { out.push([path.slice(0, i), 'array']); i++; }
  }
  return out;
}

// Gövde kuralının yol tablosu: kinds (kap yolları ve biçimleri) ve allowed (izinli yollar: paths, pins ve kaplar).
// Çelişki varsa { problem } döner.
function bodyShape(b) {
  const pinKeys = Object.keys(b.pins || {});
  const opaque = b.opaque || [];
  const kinds = new Map();
  for (const path of [...b.paths, ...pinKeys, ...opaque]) {
    for (const [prefix, kind] of containers(path)) {
      if (kinds.has(prefix) && kinds.get(prefix) !== kind) return { problem: safeText(prefix, 80) + ' is used both as an object and as an array' };
      kinds.set(prefix, kind);
    }
  }
  return { kinds, allowed: new Set([...b.paths, ...pinKeys, ...kinds.keys()]) };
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
      for (const k of ['allow', 'require', 'observe']) if (h[k] !== undefined && !strList(h[k])) return at + ': headers.' + k + ' must be a list of names';
      for (const k of ['pins', 'tokens']) {
        if (h[k] === undefined) continue;
        const p = pinsProblem(h[k], 'headers.' + k);
        if (p) return at + ': ' + p;
        if (!Object.values(h[k]).every(l => l.every(x => typeof x === 'string'))) return at + ': headers.' + k + ' values must be strings';
      }
      const names = [...(h.allow || []), ...(h.require || []), ...Object.keys(h.pins || {}), ...Object.keys(h.tokens || {})];
      if (![...names, ...(h.observe || [])].every(n => /^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(n))) return at + ': header names must be lowercase tokens';
      // Gözlemek izin vermez: gözlenen başlık ayrıca izinli yazılmış olmalıdır.
      for (const n of h.observe || []) {
        if (!names.includes(n)) return at + ': header ' + safeText(n, 60) + ' is observed but not allowed';
        if (CREDENTIAL_NAME.test(n)) return at + ': header ' + safeText(n, 60) + ' may carry a credential and cannot be observed';
      }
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
    const pinKeys = Object.keys(b.pins || {});
    const lists = [...b.paths, ...pinKeys, ...(b.opaque || []), ...(b.require || []), ...(b.observe || [])];
    const badPath = lists.find(x => !PATH.test(x));
    if (badPath !== undefined) return at + ': ' + safeText(badPath, 80) + ' is not a valid body path';
    const shape = bodyShape(b);
    if (shape.problem) return at + ': ' + shape.problem;
    // Belirsiz kural reddedilir: yanlış yazılmış bir kural sessizce gevşemesin.
    for (const o of b.opaque || []) {
      if (shape.kinds.has(o)) return at + ': a path lies inside the opaque subtree ' + safeText(o, 80);
      if (o.endsWith('[]')) return at + ': ' + safeText(o, 80) + ' cannot be opaque; list the array itself as opaque';
      if (pinKeys.includes(o) || (b.observe || []).includes(o) || b.paths.includes(o)) return at + ': ' + safeText(o, 80) + ' is opaque and cannot also be listed, pinned or observed';
    }
    for (const k of pinKeys) if (shape.kinds.has(k)) return at + ': ' + safeText(k, 80) + ' is pinned but has child paths; pin the leaf paths';
    const opaqueSet = new Set(b.opaque || []);
    for (const k of b.require || []) if (!shape.allowed.has(k) && !opaqueSet.has(k)) return at + ': ' + safeText(k, 80) + ' is required but not in body.paths';
    for (const k of b.observe || []) if (!shape.allowed.has(k) || shape.kinds.has(k)) return at + ': ' + safeText(k, 80) + ' is observed but is not a listed scalar path';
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
        tokens: new Map(Object.entries(h.tokens || {}).map(([k, v]) => [k, new Set(v)])), observe: new Set(h.observe || []) } : null,
      responseHeaders: new Set(r.response_headers || []), response: r.response || null };
    if (r.kind === 'side') c.body = r.body || 'none';
    else {
      const b = r.body;
      // Sabitlenen yollar ve kap yolları izinlidir: 'include[]' sabitlendiyse 'include' ve 'include[]' ayrıca yazılmaz.
      const shape = bodyShape(b);
      c.body = { opaque: new Set(b.opaque || []), allowed: shape.allowed, kinds: shape.kinds, require: b.require || [], observe: new Set(b.observe || []),
        pins: new Map(Object.entries(b.pins || {}).map(([k, v]) => [k, v])) };
    }
    return c;
  });
  return { mode: spec.mode, routes, byTarget: new Map(routes.map(r => [r.host + ' ' + r.method + ' ' + r.path, r])) };
}

const routeFor = (rules, target) => rules.byTarget.get(String(target.host || '').toLowerCase() + ' ' + String(target.method || '').toUpperCase() + ' ' + String(target.path || '')) || null;

// HTTP'nin isteğe bağlı boşluğu yalnızca boşluk ve sekmedir; başka boşluk karakteri değerin parçasıdır.
// Düzenli ifade yerine döngü: ortasında uzun bir boşluk dizisi olan değer taramayı karesel yapmasın.
const isOws = c => c === 32 || c === 9;
function ows(s) {
  let a = 0;
  let b = s.length;
  while (a < b && isOws(s.charCodeAt(a))) a++;
  while (b > a && isOws(s.charCodeAt(b - 1))) b--;
  return s.slice(a, b);
}

// İsteğin başı OpenShell'in sınırına dayanmış mı (kesilmiş olabilir: görülmeyen satır sınanamaz ve gözlenemez). Dönen:
// null ya da hangi sınır ('lines' | 'bytes'). Bayt sınırı kodlanmış bayt cinsindendir: UTF-8 uzunluğu ve satır başına
// kodlama payı sayılır.
function headFull(headers) {
  if (headers.length >= LIMITS.headerLines) return 'lines';
  let bytes = 0;
  for (const x of headers) bytes += Buffer.byteLength(String((x && x.name) || ''), 'utf8') + Buffer.byteLength(String((x && x.value) || ''), 'utf8') + 16;
  return bytes >= LIMITS.headerBytes ? 'bytes' : null;
}

function headerVerdict(route, headers) {
  const h = route.headers;
  if (!h) return null;
  const full = headFull(headers);
  if (full) return { reason: 'too_many_headers', detail: full === 'lines' ? String(headers.length) : 'bytes' };
  const seen = new Set();
  const pinned = new Set();
  for (const { name, value } of headers.map(x => x || {})) {
    const n = String(name || '').toLowerCase();
    if (!h.allow.has(n)) return { reason: 'header_not_allowed', detail: n };
    const v = String(value === undefined || value === null ? '' : value);
    if (h.pins.has(n)) {
      // Sabitlenen başlık bir kez gelir: iki satır karşı tarafta birleştirilip listede olmayan bir değere dönüşebilir.
      if (pinned.has(n) || !h.pins.get(n).has(v)) return { reason: 'header_value_not_allowed', detail: n };
      pinned.add(n);
    }
    let filled = ows(v) !== '';
    if (h.tokens.has(n)) {
      const parts = v.split(',').map(ows).filter(Boolean);
      if (!parts.every(t => h.tokens.get(n).has(t))) return { reason: 'header_value_not_allowed', detail: n };
      filled = parts.length > 0;
    }
    // Boş değerli (ya da hiç parçası olmayan) başlık zorunlu başlığı karşılamaz.
    if (filled) seen.add(n);
  }
  for (const n of h.require) if (!seen.has(n)) return { reason: 'header_missing', detail: n };
  return null;
}

// Kuralın headers.observe listesindeki başlıkların istekteki değerleri (kayıt için). Karardan bağımsızdır: kuralın
// reddedeceği istekte de döner. Değerler safeText'ten geçer; başlık başına ayrı değer sayısı ve toplam metin
// sınırlıdır. Sığmayan, kısaltılan ya da karakteri değiştirilen değer `truncated` ile işaretlenir; başı OpenShell'in
// sınırına (satır ya da bayt) dayanan istekte de işaretlenir (görülmeyen satır olabilir). Bu, kuralın kararından
// bağımsızdır: sorgu şartına takılan istekte başlık kuralı hiç sınanmaz, işaret yine konur.
function headerObserved(route, headers) {
  const h = route && route.headers;
  const out = { observed: {}, truncated: false };
  if (!h || !h.observe.size) return out;
  const list = headers || [];
  if (headFull(list)) out.truncated = true;
  const seen = new Map();
  let bytes = 0;
  for (const x of list.slice(0, LIMITS.headerLines)) {
    const n = String((x && x.name) || '').toLowerCase();
    if (!h.observe.has(n)) continue;
    const raw = String(x.value === undefined || x.value === null ? '' : x.value);
    const v = safeText(raw, LIMITS.headerObservedValue);
    if (v !== raw) out.truncated = true;
    const values = seen.get(n) || [];
    if (values.includes(v)) continue;
    const cost = v.length + n.length + 8;
    if (values.length >= LIMITS.headerObservedValues || bytes + cost > LIMITS.headerObservedBytes) { out.truncated = true; continue; }
    values.push(v); bytes += cost;
    seen.set(n, values);
  }
  // Map'ten kurulur: '__proto__' gibi bir ad da nesnenin kendi alanı olur.
  out.observed = Object.fromEntries(seen);
  return out;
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
    // Gövde biçimi sunulmadı. İstek ancak gövdesiz olduğu biliniyorsa geçer: OpenShell bunu "bodyless" nedeniyle ya da
    // sıfır olarak bildirilen uzunlukla söyler. Başka her neden (sıkıştırılmış, sınırı aşan, bilinmeyen) ret demektir.
    const un = head.unavailable || [];
    const declaredZero = head.declared !== undefined && head.declared !== null && Number(head.declared) === 0;
    if (declaredZero || (un.length > 0 && un.every(u => u === 'bodyless'))) return { next: 'continue', route };
    return { next: 'deny', reason: 'body_not_allowed', route, detail: un.join(',') };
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
  const fail = (reason, detail) => { if (!out.reason) { out.reason = reason; out.detail = safeText(detail || '', LIMITS.detail); } };

  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { fail('body_not_utf8'); return out; }
  let root;
  try { root = JSON.parse(text); } catch { fail('body_not_json'); return out; }
  if (!isObj(root)) { fail('body_not_json'); return out; }
  // Yeniden yazmada değeri değişecek bir sayı (güvenli aralık dışındaki tamsayı, sonsuz) varsa gövde reddedilir.
  // Opak alt ağaçlar da iletilen metnin parçasıdır, bu yüzden ağacın tamamına bakılır.
  if (inexactNumber(root)) fail('number_not_exact');

  // record kipinde görülen yollar (izin listesi bu gözlemden yazılır); sayı ve bayt bütçesi vardır.
  const seen = record ? new Set() : null;
  let seenBytes = 0;
  let lastNoted = null;
  const note = q => {
    if (!seen || q === lastNoted) return;
    lastNoted = q;
    const s = safeText(q, LIMITS.pathText);
    // Kısaltılan ya da karakteri değiştirilen yol başka bir yolla aynı görünebilir: liste aslına sadık değildir.
    if (s !== q) out.pathsTruncated = true;
    if (seen.has(s)) return;
    if (seen.size >= LIMITS.observedPaths || seenBytes + s.length + 3 > LIMITS.pathsBytes) { out.pathsTruncated = true; return; }
    seen.add(s); seenBytes += s.length + 3;
  };
  const present = new Set();
  let observedBytes = 0;
  const observe = (p, v) => {
    if (!b.observe.has(p)) return;
    const list = out.observed[p] || (out.observed[p] = []);
    const s = typeof v === 'string' ? safeText(v) : v;
    if (s !== v) out.observedTruncated = true;
    if (list.includes(s)) return;
    const cost = (typeof s === 'string' ? s.length : 8) + 3;
    // Sığmayan değer sessizce düşmez: kayıt eksik olduğunu söyler.
    if (list.length >= LIMITS.observedValues || observedBytes + cost > LIMITS.observedBytes) { out.observedTruncated = true; return; }
    list.push(s); observedBytes += cost;
  };
  // Özyinelemesiz yürüyüş: derin bir gövde yığını taşırmaz.
  const stack = [[root, '']];
  const visit = (q, x) => {
    note(q);
    if (b.opaque.has(q)) { present.add(q); return; }
    const container = x !== null && typeof x === 'object';
    // record kipinde listede olmayan alt ağacın yolları da toplanır; çok uzun bir yolun altına inilmez.
    const descend = () => { if (q.length <= LIMITS.text) stack.push([x, q]); else out.pathsTruncated = true; };
    if (!b.allowed.has(q)) { fail('field_not_allowed', q); if (record && container) descend(); return; }
    const kind = b.kinds.get(q);
    if (container) {
      if (kind !== (Array.isArray(x) ? 'array' : 'object')) { fail('value_not_allowed', q); if (record) descend(); return; }
      present.add(q);
      stack.push([x, q]);
      return;
    }
    if (kind) { if (x !== null) fail('value_not_allowed', q); return; }
    present.add(q);
    observe(q, x);
    const pin = b.pins.get(q);
    if (pin && !sameScalar(pin, x)) fail('value_not_allowed', q);
  };
  while (stack.length) {
    const [node, p] = stack.pop();
    if (Array.isArray(node)) {
      const q = p + '[]';
      for (const x of node) visit(q, x);
      continue;
    }
    for (const [k, x] of Object.entries(node)) {
      // Yol ayırıcı taşıyan ya da boş bir anahtar başka bir yolun yerine geçebilirdi.
      // Böyle bir anahtar görülen yollar listesine de girmez: liste eksiktir ve bunu söyler.
      if (k === '' || BAD_KEY.test(k)) { fail('field_not_allowed', (p ? p + '.' : '') + k.slice(0, LIMITS.detail)); if (seen) out.pathsTruncated = true; continue; }
      visit(p ? p + '.' + k : k, x);
    }
  }
  for (const r of b.require) if (!present.has(r)) fail('field_missing', r);
  // Yürüyüş sırası anlam taşımaz: kayıt aynı gövde için hep aynı çıksın diye değerler sıralanır.
  for (const list of Object.values(out.observed)) list.sort((x, y) => (String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0));
  if (seen) { out.paths = [...seen].sort(); out.pathsTruncated = Boolean(out.pathsTruncated); }
  // Çok derin bir gövde yeniden yazılamaz (JSON.stringify özyinelemelidir): beklenen bir ret nedenidir, hata değil.
  if (!out.reason && !record) { try { out.replacement = Buffer.from(JSON.stringify(root), 'utf8'); } catch { fail('body_too_deep'); } }
  return out;
}

// Ağaçta JSON'a yeniden yazıldığında değeri değişecek bir sayı var mı? (Özyinelemesiz; opak alt ağaçlar dahil.)
function inexactNumber(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    for (const k in node) {
      const v = node[k];
      if (typeof v === 'number') { if (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v))) return true; }
      else if (v !== null && typeof v === 'object') stack.push(v);
    }
  }
  return false;
}

// Yanıtın hangi kurala ait olduğunu bulur. Yanıt başında sorgu gizlenmiş gelir; eşleşme makine, yöntem ve yolladır.
const responseRoute = (rules, target) => routeFor(rules, target);

module.exports = { LIMITS, REASON, specProblem, compile, requestHead, requestBody, headerObserved, responseRoute, safeText };
