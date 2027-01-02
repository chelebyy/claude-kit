'use strict';
// İstek kaydının başka bir aileye verilecek biçimi (3b, faz 3; kural README'si, "Başka bir ailenin doğrulaması" ve "Kayıt,
// adayın yazdığı metni taşır"). Kayıt satırları adayın yazdığı metni taşır: yol ve sorgu, başlık adları ve değerleri,
// gövde alanlarının adları ve gözlenen değerler, isteği yapan ikilinin yolu, ret ayrıntısı, yanıttaki model adları.
// Bu araç satırları, o metni bir modele talimat olarak okutmadan verilebilecek bir biçime çevirir.
//
// Kullanım: node claude/models/eval/record-handoff.cjs --guard-record-dir <kayıt-klasörü> --guard-rules <kural-dosyası>
//           --model <model> --effort <efor> --box <kutu-kimliği>=<kutu-adı> [--box ...] [--guard-record-owner <kimlik>]
// Çıktı tek satırlık, anahtarları sıralı (kurallı) JSON'dur: aynı kayıtların iki okuması bayt bayt karşılaştırılabilir.
// Yerel yol taşımaz. Hiçbir dosya yazılmaz; ağ, alt süreç ve model çağrısı yoktur.
//
// Kural (yapısıyla, süzmeyle değil): çıktıdaki her metin, nesne anahtarları dahil, şunlardan biridir: doldurulmuş kural
// dosyasının kendi listelerindeki bir ad ya da sabit değer (yol kimliği, makine, yöntem, yol, sorgu, başlık adı, başlık
// sabiti, gövde yolu, gövde sabiti; düz metin eşitliğiyle, kural motoruyla değil), bu dosyadaki sabit bir kod listesinin
// üyesi, 64 haneli bir özet, biçimi denetlenmiş bir zaman ya da kutu adı, ya da bu aracın verdiği sıra numarası. Öteki her
// değer { opaque: sha256, len } olur (nesne anahtarıysa '~' + sha256); bilinmeyen anahtar yalnızca özetiyle listelenir.
// Sayılar ve doğru/yanlış değerleri olduğu gibi geçer. İstek kimlikleri kutu başına sıra numarasına çevrilir.
//
// Kurala bağ: ad ve sabit listeleri yalnızca satırın rule_digest'i, verilen kural dosyasının --model ve --effort ile
// doldurulmuş halinin özetine (loadRules specDigest) eşitse kullanılır. Özet yoksa (2a'dan önceki kayıtlar), başka bir
// özetse ya da satır uygulanmamış bir kuralın özetini taşıyorsa (config_digest) satırdaki her metin özetlenir ve satır
// rule: 'missing' ya da 'other' taşır.
//
// Tarama: çözülen her satırın bütün metinleri (anahtarlar dahil) özetlenmeden önce kimlik bilgisi ve kişisel veri
// biçimleri için taranır; bir eşleşme varsa o kutunun satırları verilmez (withheld: 'scan', yalnızca eşleşen biçimlerin
// adları). Kısa bir sır özetinden bulunabilir; uzun bir metnin özeti bulunamaz: SCAN_MAX karakterden uzun metin bu
// yüzden taranmaz (sayısı scan_skipped olarak yazılır), çözülemeyen satır da taranmaz (içeriği ne özetiyle ne metniyle
// çıktıya girer). Desenlerin tekrarları sınırlıdır: aday, taramayı karesel süreye sokan bir metin yazamasın. Çıktı da
// aynı taramadan geçer; eşleşirse araç hata verir.
//
// Sınırlar: (1) Bu araç hiçbir şeye izin vermez: kayıtların başka bir modele verilmesi ayrıca kullanıcının onayını ister
// ve sözleşmenin 0.12 şartının sağlanıp sağlanmadığına bu araç karar vermez. (2) Kayıt klasörü yöneten oturumun
// yazabildiği yerde durduğu sürece (3b: servis kullanıcının hesabında) çıktı, kayıtların gerçek olduğunu göstermez.
// (3) Tarama bilinen biçimleri arar; her sırrı bulmaz. Kurala sabit olarak yazılmış bir değer ve adayın o değeri taşıyan
// isteği olduğu gibi geçer: kuralı yazan, kimlik bilgisi taşıyabilecek bir yolu sabitlemez (README, "Özet gözlenen yol
// sır taşımamalıdır"). (4) Yanıttaki sayılar (kullanım) sağlayıcının bildirdiğidir; araç onları doğrulamaz. (5) Özetler
// anahtarsızdır (iki okuma bayt bayt karşılaştırılabilsin): kısa ve tahmin edilebilir bir değer (ör. bir araç adı ya da
// bir kişi adı) özetinden denenerek bulunabilir. Özet adayın metnini talimat olarak taşıyamaz; uzun ve rastgele bir sır
// özetinden bulunamaz; tarama yalnızca adı bilinen biçimleri yakalar.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const guardAttach = require('./guard-attach.cjs');
const { safeText } = require('./guard/rules.cjs');
const { BOX_NAME_RE } = require('./record-attribution.cjs');

const FORMAT = 'record-handoff/1';
const MAX_BOXES = 64;
const ARG_RE = /^[A-Za-z0-9._-]{1,64}$/;
const BOX_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const KINDS = ['request', 'response', 'request_end'];
// Servisin ve kural motorunun yazdığı kodlar (guard/service.cjs, guard/rules.cjs). Listede olmayan kod özetlenir.
const CODES = ['body_not_allowed', 'body_not_json', 'body_too_deep', 'body_too_large', 'body_unreadable', 'caller_mismatch',
  'cancelled', 'complete', 'config_invalid', 'denied', 'digest_not_allowed', 'element_field_missing', 'element_not_allowed',
  'field_missing', 'field_not_allowed', 'guard_error', 'header_missing', 'header_not_allowed', 'header_value_not_allowed',
  'not_inspected', 'number_not_exact', 'protocol_error', 'query_not_allowed', 'record_failed', 'route_not_allowed',
  'rule_not_pinned', 'stream_cancelled', 'stream_closed', 'stream_end', 'stream_error', 'too_many_headers',
  'trailers_not_allowed', 'unauthenticated', 'value_not_allowed'];
const BODY_MODES = ['whole', 'duplex', 'none'];
const CONTENT_TYPES = ['sse', 'json', 'other'];
const ENCODINGS = ['identity', 'gzip', 'deflate', 'br', 'zstd', 'other'];
const FORMATS = ['sse', 'json', 'unread'];
const TIERS = ['auto', 'default', 'flex', 'priority', 'scale'];
const STATUSES = ['completed', 'failed', 'incomplete', 'in_progress', 'queued', 'cancelled'];
const USAGE_KEYS = ['input_tokens', 'output_tokens', 'total_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens',
  'cached_tokens', 'reasoning_tokens'];
const INTS = ['n', 'port', 'status', 'bytes', 'body_bytes', 'declared_bytes'];
const FLAGS = ['complete_body', 'line_truncated', 'paths_truncated', 'digests_truncated', 'observed_truncated', 'header_values_truncated'];
// Adları bilinen kimlik bilgisi ve kişisel veri biçimleri. Ad çıktıya girer, eşleşen metin girmez. Her desen sabit bir
// başla başlar ya da tekrarı sınırlıdır; eşleşme için biçimin başı yeter (sırrın tamamı gerekmez).
const SCAN_MAX = 8192;
const PCT = /%[0-9A-Fa-f]{2}/;
const DECODE_MAX = 8;
const DEPTH_MAX = 16;
// Bütün kutular için toplam bütçe: ham kayıt baytları ve çıktı baytları. Aday, kısa ve listelenmemiş adlar yazarak çıktıyı
// kayıttan kat kat büyütebilir; bütçe aşılınca o kutunun satırları verilmez (withheld: 'budget').
const TOTAL_RAW_MAX = 8 * 1024 * 1024;
const TOTAL_OUT_MAX = 32 * 1024 * 1024;
const SCAN = [
  ['private_key', /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/],
  ['openai_key', /(?<![A-Za-z0-9])sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20}/],
  ['github_token', /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{30}|github_pat_[A-Za-z0-9_]{30})/],
  ['aws_key', /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/],
  ['slack_token', /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10}/],
  ['google_key', /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/],
  ['jwt', /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,256}\.eyJ/],
  // Sorgu biçiminde boşluk '+' olarak gelir.
  ['bearer', /(?<![A-Za-z0-9])Bearer[\s+]{1,8}[A-Za-z0-9._~+/=-]{20}/i],
  // .test() için yerel kısmın tek karakteri yeter; uzun bir yerel kısım her konumda geri izleme yaptırırdı.
  ['email', /[A-Za-z0-9._%+-]@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/],
];

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const textOf = v => (typeof v === 'string' ? v : guardAttach.canon(v));
const opaque = v => { const t = textOf(v); return { opaque: sha(t), len: t.length }; };
const opaqueKey = k => '~' + sha(String(k));
const isCount = v => Number.isSafeInteger(v) && v >= 0;
// Çıktı nesnesine kendi alanı olarak yazar: '__proto__' gibi bir ad (servis bu adları Object.fromEntries ile kendi alanı
// olarak yazar) prototipi değiştirip kaybolmasın.
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
const scanHits = text => SCAN.filter(([, re]) => re.test(text)).map(([name]) => name);
// Çözülmüş bir satırın bütün metinleri: anahtarlar ve değerler, iç içe. Dönen: { hits (ad kümesi), skipped }.
function scanValue(v, acc, depth = 0) {
  if (typeof v === 'string') {
    if (v.length > SCAN_MAX) { acc.skipped++; return acc; }
    for (const h of scanHits(v)) acc.hits.add(h);
    // Yüzdeyle kodlanmış biçim (yol ve sorgu böyle gelir) kararlı hale gelene kadar çözülerek de taranır; DECODE_MAX
    // katmandan sonra hâlâ çözülebiliyorsa kutu verilmez (deep_encoding).
    let d = v;
    for (let i = 0; PCT.test(d); i++) {
      if (i === DECODE_MAX) { acc.hits.add('deep_encoding'); break; }
      let n;
      try { n = decodeURIComponent(d); } catch { n = d.replace(/%([0-9A-Fa-f]{2})/g, (m, x) => String.fromCharCode(parseInt(x, 16))); }
      if (n === d) break;
      d = n;
      for (const h of scanHits(d)) acc.hits.add(h);
    }
  } else if (Array.isArray(v) || isObj(v)) {
    // Servis bu kadar derin satır yazmaz: daha derin bir satır taranmaz ve çözülemeyen satır gibi verilir.
    if (depth >= DEPTH_MAX) { acc.deep = true; return acc; }
    if (Array.isArray(v)) for (const x of v) scanValue(x, acc, depth + 1);
    else for (const [k, x] of Object.entries(v)) { scanValue(k, acc, depth + 1); scanValue(x, acc, depth + 1); }
  }
  return acc;
}

// Doldurulmuş kuraldan ad ve sabit listeleri. Kayıttaki değerler safeText'ten geçtiği için kural değerleri de aynı
// yazımla karşılaştırılır. Başlık adları küçük harflidir (servis adları küçük harfle karşılaştırır).
function allowFromRule(spec) {
  const a = { routes: new Set(), hosts: new Set(), methods: new Set(), paths: new Set(), queries: new Set(['']),
    headerNames: new Set(), headerValues: new Map(), headerTokens: new Map(), responseHeaders: new Set(),
    bodyPaths: new Set(), bodyValues: new Map(), toolTypes: new Set() };
  const addAll = (set, list) => { for (const x of Array.isArray(list) ? list : []) if (typeof x === 'string') set.add(x); };
  const addValues = (map, key, list) => {
    const set = map.get(key) || new Set();
    for (const x of Array.isArray(list) ? list : []) if (typeof x === 'string') set.add(safeText(x));
    map.set(key, set);
  };
  for (const r of spec.routes) {
    if (!isObj(r)) continue;
    for (const [set, v] of [[a.routes, r.id], [a.hosts, r.host], [a.methods, r.method], [a.paths, r.path]]) if (typeof v === 'string') set.add(safeText(v));
    if (Array.isArray(r.query)) for (const q of r.query) if (typeof q === 'string') a.queries.add(safeText(q, 80));
    addAll(a.responseHeaders, r.response_headers);
    const h = isObj(r.headers) ? r.headers : {};
    for (const k of ['allow', 'require', 'observe']) addAll(a.headerNames, h[k]);
    for (const [k, list] of Object.entries(isObj(h.pins) ? h.pins : {})) { a.headerNames.add(k); addValues(a.headerValues, k, list); }
    for (const [k, list] of Object.entries(isObj(h.tokens) ? h.tokens : {})) { a.headerNames.add(k); addValues(a.headerTokens, k, list); }
    const b = isObj(r.body) ? r.body : {};
    for (const k of ['paths', 'require', 'observe', 'observe_digests', 'string_or', 'opaque']) addAll(a.bodyPaths, b[k]);
    for (const k of Object.keys(isObj(b.digests) ? b.digests : {})) a.bodyPaths.add(k);
    for (const k of Object.keys(isObj(b.elements) ? b.elements : {})) a.bodyPaths.add(k);
    for (const [k, list] of Object.entries(isObj(b.pins) ? b.pins : {})) {
      a.bodyPaths.add(k); addValues(a.bodyValues, k, list);
      if (/(^|\.)tools\[\]\.type$/.test(k)) for (const x of Array.isArray(list) ? list : []) if (typeof x === 'string') a.toolTypes.add(safeText(x));
    }
  }
  return a;
}

const EMPTY = allowFromRule({ routes: [] });

// Bir başlık değeri: sabitlenmiş tam değerlerden biriyse olduğu gibi geçer. Virgülle ayrılmış her parçası o başlığın parça
// listesindeyse adayın yazdığı bileşik metin değil, parçaların sıralanmış ve tekilleştirilmiş listesi ile parça sayısı
// geçer: aday izinli parçaları dizerek bir cümle kuramasın (sıra, tekrar ve boşluklar onundur).
function headerValue(a, name, v) {
  if (typeof v !== 'string') return opaque(v);
  if ((a.headerValues.get(name) || new Set()).has(v)) return v;
  const tokens = a.headerTokens.get(name);
  const parts = v.split(',').map(t => t.trim());
  if (tokens && parts.every(t => tokens.has(t))) return { tokens: [...new Set(parts)].sort(), parts: parts.length };
  return opaque(v);
}

// Kayıttaki bir değer, kuraldaki izinli kümedeyse olduğu gibi, değilse özetiyle.
const inSet = (set, v) => (typeof v === 'string' && set.has(v) ? v : opaque(v));
const inList = (list, v) => (typeof v === 'string' && list.includes(v) ? v : opaque(v));
const names = (set, v) => (Array.isArray(v) ? v.map(x => inSet(set, x)) : opaque(v));
const keyIn = (set, k) => (set.has(k) ? k : opaqueKey(k));

function fieldsOf(f, { model, effort, a }) {
  if (!isObj(f)) return opaque(f);
  const out = {};
  const unknown = [];
  for (const [k, v] of Object.entries(f)) {
    if (k === 'complete' || k === 'json_oversized' || k === 'reader_failed') out[k] = typeof v === 'boolean' ? v : opaque(v);
    else if (k === 'oversized_events' || k === 'events') out[k] = isCount(v) ? v : opaque(v);
    else if (k === 'effort') out[k] = v === effort ? v : opaque(v);
    else if (k === 'service_tier') out[k] = inList(TIERS, v);
    else if (k === 'status') out[k] = inList(STATUSES, v);
    else if (k === 'tool_types') out[k] = Array.isArray(v) ? v.map(x => inSet(a.toolTypes, x)) : opaque(v);
    else if (k === 'access_programs') {
      if (!isObj(v)) { out[k] = opaque(v); continue; }
      out[k] = {};
      for (const [u, x] of Object.entries(v)) {
        const at = 'access_programs.' + u;
        if (a.bodyPaths.has(at)) put(out[k], u, (a.bodyValues.get(at) || new Set()).has(x) ? x : opaque(x));
        else put(out[k], opaqueKey(u), opaque(x));
      }
    }
    else if (k === 'format') out[k] = inList(FORMATS, v);
    else if (k === 'format_from') out[k] = inList(['body'], v);
    else if (k === 'models') out[k] = Array.isArray(v) ? v.map(m => (m === model ? m : opaque(m))) : opaque(v);
    else if (k === 'usage') {
      if (!isObj(v)) { out[k] = opaque(v); continue; }
      out[k] = {};
      for (const [u, n] of Object.entries(v)) put(out[k], USAGE_KEYS.includes(u) ? u : opaqueKey(u), isCount(n) ? n : opaque(n));
    } else if (k === 'tool_usage') {
      if (!isObj(v)) { out[k] = opaque(v); continue; }
      out[k] = {};
      for (const [u, n] of Object.entries(v)) put(out[k], opaqueKey(u), isCount(n) ? n : opaque(n));
    } else if (k === 'error_type' || k === 'stop_reason') out[k] = opaque(v);
    else unknown.push({ key: opaqueKey(k), value: opaque(v) });
  }
  if (unknown.length) out.unknown_keys = unknown.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  return out;
}

// Tek bir kayıt satırı. ids: kutunun istek kimliği -> sıra numarası eşlemi. name: kutunun adı.
function lineOf(j, { allow, ruleDigest, model, effort, name, ids }) {
  const out = {};
  const unknown = [];
  const bound = typeof ruleDigest === 'string' && HEX64.test(ruleDigest) && j.rule_digest === ruleDigest;
  if (!bound) out.rule = typeof j.rule_digest === 'string' || typeof j.config_digest === 'string' ? 'other' : 'missing';
  const a = bound ? allow : EMPTY;
  for (const [k, v] of Object.entries(j)) {
    if (k === 'kind') out[k] = inList(KINDS, v);
    else if (k === 't') out[k] = typeof v === 'string' && TIME_RE.test(v) ? v : opaque(v);
    else if (INTS.includes(k)) out[k] = isCount(v) ? v : opaque(v);
    else if (FLAGS.includes(k)) out[k] = typeof v === 'boolean' ? v : opaque(v);
    else if (k === 'decision') out[k] = inList(['allow', 'deny'], v);
    else if (k === 'reason' || k === 'would_deny' || k === 'end' || k === 'problem') out[k] = inList(CODES, v);
    else if (k === 'body') out[k] = inList(BODY_MODES, v);
    else if (k === 'content_type') out[k] = inList(CONTENT_TYPES, v);
    else if (k === 'content_encoding') out[k] = inList(ENCODINGS, v);
    else if (k === 'rule_digest' || k === 'config_digest') out[k] = typeof v === 'string' && HEX64.test(v) ? v : opaque(v);
    else if (k === 'sandbox') out[k] = v === name ? v : opaque(v);
    else if (k === 'request_id') {
      if (typeof v !== 'string' || !v) { out[k] = opaque(v); continue; }
      if (!ids.has(v)) ids.set(v, 'q' + (ids.size + 1));
      out[k] = ids.get(v);
    } else if (k === 'route') out[k] = inSet(a.routes, v);
    else if (k === 'host') out[k] = inSet(a.hosts, v);
    else if (k === 'method') out[k] = inSet(a.methods, v);
    else if (k === 'path') out[k] = inSet(a.paths, v);
    else if (k === 'query') out[k] = inSet(a.queries, v);
    else if (k === 'header_names' || k === 'trailer_names') out[k] = names(a.headerNames, v);
    else if (k === 'paths' || k === 'string_forms') out[k] = names(a.bodyPaths, v);
    else if (k === 'binary' || k === 'detail' || k === 'unavailable') out[k] = opaque(v);
    else if (k === 'ancestors') out[k] = Array.isArray(v) ? v.map(opaque) : opaque(v);
    else if (k === 'header_values') {
      if (!isObj(v)) { out[k] = opaque(v); continue; }
      out[k] = {};
      // Servis başlık başına gözlenen değerlerin listesini yazar (rules.cjs headerObserved).
      for (const [h, x] of Object.entries(v)) {
        const one = y => (a.headerNames.has(h) ? headerValue(a, h, y) : opaque(y));
        put(out[k], keyIn(a.headerNames, h), Array.isArray(x) ? x.map(one) : one(x));
      }
    } else if (k === 'headers') {
      if (!isObj(v)) { out[k] = opaque(v); continue; }
      out[k] = {};
      for (const [h, x] of Object.entries(v)) put(out[k], keyIn(a.responseHeaders, h), opaque(x));
    } else if (k === 'observed') {
      if (!isObj(v)) { out[k] = opaque(v); continue; }
      out[k] = {};
      for (const [p, list] of Object.entries(v)) {
        const known = a.bodyPaths.has(p);
        const values = known ? a.bodyValues.get(p) || new Set() : new Set();
        const one = x => (typeof x === 'string' ? (values.has(x) ? x : opaque(x))
          : (x === null || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))) ? x : opaque(x));
        put(out[k], keyIn(a.bodyPaths, p), Array.isArray(list) ? list.map(one) : opaque(list));
      }
    } else if (k === 'digests') {
      if (!isObj(v)) { out[k] = opaque(v); continue; }
      out[k] = {};
      for (const [p, list] of Object.entries(v)) {
        put(out[k], keyIn(a.bodyPaths, p), Array.isArray(list) ? list.map(x => (typeof x === 'string' && HEX64.test(x) ? x : opaque(x))) : opaque(list));
      }
    } else if (k === 'fields') out[k] = fieldsOf(v, bound ? { model, effort, a } : { a });
    else unknown.push({ key: opaqueKey(k), value: opaque(v) });
  }
  if (unknown.length) out.unknown_keys = unknown.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  return sortLists(out, undefined, 'root');
}

// Satırdaki listelerin sırası adayındır (başlık ve gövde alanlarının, gözlenen değerlerin geliş sırası): her öğe tek bir
// kural adı ya da sabiti olsa da aday sırayla bir cümle kurabilir. Bu yüzden her liste kurallı biçimine göre sıralanır;
// tekrarlar kalır. Yalnızca satırın kendi ancestors alanı sırasını korur (her öğesi özettir, metin taşımaz); iç içe bir
// nesnedeki aynı adlı alan (ör. ancestors adlı bir başlık) sıralanır.
function sortLists(v, key, top = false) {
  if (Array.isArray(v)) {
    const items = v.map(x => sortLists(x));
    if (top && key === 'ancestors') return items;
    return items.map(x => [guardAttach.canon(x), x]).sort((p, q) => (p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : 0)).map(p => p[1]);
  }
  if (isObj(v)) { for (const k of Object.keys(v)) put(v, k, sortLists(v[k], k, top === 'root')); }
  return v;
}

// Bir kutunun kaydı. dir: recordDirState sonucu; listed: listRecords sonucu.
function boxOf(state, listed, box, ctx) {
  const out = { id: box.id, name: box.name };
  // İşaretler (eski biçimli kutu başına işaret ve ortak işaret dosyası) readRecord'un kendi okumasıyla alınır: iki okuyucu
  // eksikliği aynı kurala göre görsün. readRecord işaretleri okumadan dönerse (klasör değişti, kayıt okunamadı ya da çok
  // büyük) eksiklik bilinmiyor diye yazılır. readRecord'un okuduğu dosya bu okumayla aynı değilse kutu okunmaz.
  const unknownDrops = { present: false, lines: 0, unknown: true };
  const at = guardAttach.locate(state.path, box, listed, { owner: state.owner });
  if (at.problem) {
    const f = guardAttach.readRecord(state.path, { id: box.id, name: box.name, dirState: state, listed });
    out.dropped = f.problem === 'folder_changed' ? unknownDrops : f.dropped || { present: false, lines: 0 };
    out.record = { found: false, problem: f.problem === 'folder_changed' ? f.problem : at.problem };
    return out;
  }
  // Bütçe okumadan önce dosya boyutuyla denetlenir: aşılacaksa kayıt hiç okunmaz.
  let size0 = null;
  try { size0 = fs.lstatSync(at.file).size; } catch { size0 = null; }
  if (size0 === null) { out.dropped = unknownDrops; out.record = { found: false, problem: 'unreadable' }; return out; }
  if (ctx.budget.raw + size0 > TOTAL_RAW_MAX) { out.dropped = unknownDrops; out.record = { found: true, located_by: at.by, bytes: size0 }; out.withheld = 'budget'; return out; }
  const facts = guardAttach.readRecord(state.path, { id: box.id, name: box.name, dirState: state, listed });
  out.dropped = facts.found ? facts.dropped : unknownDrops;
  if (!facts.found) { out.record = { found: false, problem: facts.problem || 'unreadable' }; return out; }
  const got = guardAttach.readPlain(at.file, guardAttach.RECORD_MAX, false, state.owner);
  if (!got) { out.record = { found: false, problem: 'unreadable' }; return out; }
  if (got.tooLarge) { out.record = { found: false, problem: 'too_large' }; return out; }
  ctx.budget.raw += got.buf.length;
  const text = got.buf.toString('utf8');
  out.record = { found: true, located_by: at.by, bytes: got.buf.length,
    sha256: crypto.createHash('sha256').update(got.buf).digest('hex') };
  if (!facts.found || facts.digest !== out.record.sha256) { out.record = { found: false, problem: 'changed_while_read' }; return out; }
  if (ctx.budget.raw > TOTAL_RAW_MAX) { out.withheld = 'budget'; return out; }
  const parsed = [];
  const acc = { hits: new Set(), skipped: 0, deep: false };
  let deep = 0;
  for (const lineText of text.split('\n')) {
    if (!lineText) continue;
    const j = guardAttach.parseLine(lineText);
    if (j) { acc.deep = false; scanValue(j, acc); }
    if (j && acc.deep) deep++;
    parsed.push(j && !acc.deep ? { j } : { len: lineText.length });
  }
  out.record.lines = parsed.length;
  out.record.unparsed = parsed.filter(p => !p.j).length;
  out.record.too_deep = deep;
  out.record.scan_skipped = acc.skipped;
  if (acc.hits.size) { out.withheld = 'scan'; out.scan = [...SCAN.map(([name]) => name), 'deep_encoding'].filter(n => acc.hits.has(n)); return out; }
  const ids = new Map();
  const lines = [];
  let size = 0;
  for (const p of parsed) {
    const l = p.j ? lineOf(p.j, { ...ctx, name: box.name, ids }) : { unparsed: true, len: p.len };
    size += guardAttach.canon(l).length + 1;
    if (ctx.budget.out + size > TOTAL_OUT_MAX) { out.withheld = 'budget'; return out; }
    lines.push(l);
  }
  ctx.budget.out += size;
  out.lines = lines;
  return out;
}

// Klasör listesi (adla bulma için) her kayıt dosyasının başını (en çok FIRST_LINE_MAX bayt) okur: yalnızca kimliğiyle
// bulunamayan bir kutu varsa çıkarılır. Bütçe dosya başına en kötü okumayla sayılır ve listeye dosya sayısı sınırı olarak
// verilir: dosyalar okunurken büyüse ya da klasöre dosya eklense de okuma bütçeyi aşamaz; sığmazsa liste çıkarılmaz
// (adla aranan kutular 'budget' ile bulunmaz).
function listingFor(state, boxes, budget) {
  const byId = b => { try { return fs.lstatSync(path.join(state.path, guardAttach.recordBase(b.id) + '.jsonl')).isFile(); } catch { return false; } };
  if (boxes.every(byId)) return { files: [] };
  const maxFiles = Math.floor((TOTAL_RAW_MAX - budget.raw) / guardAttach.FIRST_LINE_MAX);
  const listed = guardAttach.listRecords(state.path, { owner: state.owner, maxFiles });
  if (listed.problem === 'too_many_files' && maxFiles < guardAttach.SCAN_MAX_FILES) return { problem: 'budget' };
  if (listed.files) budget.raw += listed.files.length * guardAttach.FIRST_LINE_MAX;
  return listed;
}

// Dönen: kurallı JSON metni. Hata iletileri kaydın içeriğini taşımaz.
function handoff({ recordDir, rulesFile, model, effort, boxes, owner }) {
  if (!ARG_RE.test(model || '') || !ARG_RE.test(effort || '')) throw new Error('--model and --effort must be plain names');
  if (!Array.isArray(boxes) || !boxes.length || boxes.length > MAX_BOXES) throw new Error('give 1 to ' + MAX_BOXES + ' --box values');
  for (const b of boxes) if (!BOX_ID_RE.test(b.id) || !BOX_NAME_RE.test(b.name)) throw new Error('--box must be <sandbox id>=<mev-… sandbox name>');
  if (new Set(boxes.map(b => b.id)).size !== boxes.length || new Set(boxes.map(b => b.name)).size !== boxes.length) throw new Error('each --box must be given once');
  const rules = guardAttach.loadRules(rulesFile, { model, effort });
  const state = guardAttach.recordDirState(recordDir, { owner });
  if (state.problem) throw new Error('--guard-record-dir: ' + state.problem);
  const ctx = { allow: allowFromRule(rules.spec), ruleDigest: rules.specDigest, model, effort, budget: { raw: 0, out: 0 } };
  const listed = listingFor(state, boxes, ctx.budget);
  const out = { format: FORMAT, rule: { spec_digest: rules.specDigest, file_sha256: rules.digest, mode: inList(['record', 'enforce'], rules.mode), model, effort },
    boxes: [...boxes].sort((x, y) => (x.name < y.name ? -1 : 1)).map(b => boxOf(state, listed, b, ctx)) };
  const json = guardAttach.canon(out);
  const leaked = scanHits(json);
  if (leaked.length) throw new Error('the output matched the scan (' + leaked.join(', ') + '); nothing is printed');
  return json;
}

function main(argv) {
  const usage = 'kullanım: record-handoff.cjs --guard-record-dir <kayıt-klasörü> --guard-rules <kural-dosyası> --model <model> --effort <efor> --box <kimlik>=<ad> [--box ...] [--guard-record-owner <kimlik>]';
  const o = { boxes: [] };
  let ownerText;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!['--guard-record-dir', '--guard-rules', '--model', '--effort', '--box', '--guard-record-owner'].includes(a)) throw new Error(usage);
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) throw new Error(usage);
    if (a === '--box') { const m = /^([^=]+)=(.+)$/.exec(v); if (!m) throw new Error(usage); o.boxes.push({ id: m[1], name: m[2] }); continue; }
    const key = { '--guard-record-dir': 'recordDir', '--guard-rules': 'rulesFile', '--model': 'model', '--effort': 'effort' }[a];
    if (a === '--guard-record-owner') { if (ownerText !== undefined) throw new Error(usage); ownerText = v; continue; }
    if (o[key] !== undefined) throw new Error(usage);
    o[key] = v;
  }
  if (!o.recordDir || !o.rulesFile) throw new Error(usage);
  if (ownerText !== undefined && !/^[1-9][0-9]{0,9}$/.test(ownerText)) throw new Error('--guard-record-owner must be a user id above 0');
  return handoff({ ...o, owner: ownerText === undefined ? undefined : Number(ownerText) });
}

if (require.main === module) {
  try { process.stdout.write(main(process.argv.slice(2)) + '\n'); } catch (e) { process.stderr.write('record-handoff: ' + e.message + '\n'); process.exit(1); }
}

module.exports = { FORMAT, CODES, SCAN, allowFromRule, lineOf, handoff, main };
