'use strict';
// Denetim servisini (eval/guard/) aday sandbox'ına bağlayan parçalar: kural dosyasını okur ve koşunun modeliyle
// doldurur, politikadaki bağlama girdisini kurar, gateway'in geri bildirdiği girdiyi istenenle karşılaştırır ve koşudan
// sonra o sandbox'ın istek kaydını sayar. Servisi başlatmaz, durdurmaz ve gateway'e kaydetmez: bunlar kurulumun işidir
// (claude/models/README.md, "Denetim servisi"). Burada gRPC yoktur; yalnızca guard/rules.cjs yüklenir, bu yüzden
// çalıştırıcı ve testleri paket kurulumu istemez.
//
// Kayıt hiçbir sonucu değiştirmez: sayılar denemenin sonucuna olduğu gibi yazılır, yorumlanmaz (eksik kaydın ölçümde
// nasıl sayılacağı ölçüm kurallarının konusudur).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { specProblem, safeText } = require('./guard/rules.cjs');

// Politikadaki girdinin anahtarı ve kayıtlı servis adının biçimi ("openshell/" ile başlayan yerleşik adlar olamaz).
const ENTRY = 'model-eval-guard';
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HOST_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
const RULES_FILE_MAX = 256 * 1024;
// Kayıt dosyası servisin sınırını (64 MiB) aşamaz; pay, sınırdaki son satır içindir.
const RECORD_MAX = 65 * 1024 * 1024;
const DROPPED_MAX = 128 * 1024;
const SCAN_MAX_FILES = 20000;
const FIRST_LINE_MAX = 300 * 1024;
const PLACEHOLDER = /^\$\{([^}]*)\}$/;
const USAGE_KEYS = ['input_tokens', 'output_tokens', 'total_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const canon = v => JSON.stringify(v === undefined ? null : v, (k, x) => (isObj(x)
  ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x));

// Kural dosyasını okur. Gövde sabitlerindeki '${model}' ve '${effort}' değerleri koşunun değerleriyle doldurulur; başka
// bir '${…}' değeri hatadır (yanlış yazılmış bir yer tutucu, hiçbir isteğin taşımadığı bir değeri sabitlerdi). Kural
// açıkken ('enforce') her model yolunda model sabitlenmiş ve zorunlu olmalıdır: sabit '${model}' ile yazılmamışsa
// çalıştırıcı, ölçülen modelden başka bir modele sabitlenmiş bir kuralla (her istek reddedilir, deneme başarısız
// sayılır) hiçbir sandbox açmadan durur. Hata iletileri dosyanın içeriğini taşımaz.
// Dönüş: { spec (doldurulmuş), mode, digest (dosyanın özeti), modelRoutes (model yollarının kimlikleri), hosts }.
function loadRules(file, { model, effort }) {
  let raw;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > RULES_FILE_MAX) throw new Error('not a regular file of at most ' + RULES_FILE_MAX + ' bytes');
    raw = fs.readFileSync(file);
  } catch (e) { throw new Error('the rule file could not be read (' + (e.code || e.message) + ')'); }
  let spec;
  try { spec = JSON.parse(raw.toString('utf8')); } catch { throw new Error('the rule file is not valid JSON'); }
  if (!isObj(spec) || !Array.isArray(spec.routes)) throw new Error('the rule file must be an object with a routes list');
  const values = { model, effort };
  const modelRoutes = [];
  for (const r of spec.routes) {
    if (!isObj(r) || r.kind !== 'model') continue;
    if (typeof r.id === 'string') modelRoutes.push(r.id);
    const pins = isObj(r.body) && isObj(r.body.pins) ? r.body.pins : {};
    let modelPinned = false;
    for (const [key, list] of Object.entries(pins)) {
      if (!Array.isArray(list)) continue;
      const before = canon(list);
      for (let i = 0; i < list.length; i++) {
        const m = typeof list[i] === 'string' ? PLACEHOLDER.exec(list[i]) : null;
        if (!m) continue;
        if (!Object.prototype.hasOwnProperty.call(values, m[1])) throw new Error('route ' + safeText(r.id, 40) + ': unknown placeholder in body.pins.' + safeText(key, 60) + ' (only ${model} and ${effort})');
        if (typeof values[m[1]] !== 'string' || !values[m[1]]) throw new Error('route ' + safeText(r.id, 40) + ': this run has no value for ${' + m[1] + '}');
        list[i] = values[m[1]];
      }
      if (before === canon(['${model}']) && Array.isArray(r.body.require) && r.body.require.includes(key)) modelPinned = true;
    }
    if (spec.mode === 'enforce' && !modelPinned) throw new Error('route ' + safeText(r.id, 40) + ': an enforcing model route must pin one required body path to exactly ["${model}"]');
  }
  const problem = specProblem(spec);
  if (problem) throw new Error('the rule file is not a valid rule: ' + problem);
  const hosts = [...new Set(spec.routes.map(r => r.host))].sort();
  return { spec, mode: spec.mode, digest: sha256(raw), modelRoutes, hosts };
}

// Sağlayıcı profilinin açtığı makineler (openshell profile export … -o json çıktısından). Denetim girdisi bunların
// hepsine bağlanır: profilin açtığı ama servise bağlanmayan bir makineye giden istek hiç denetlenmezdi. Joker ya da
// beklenmeyen biçimde bir makine adı hatadır.
function profileHosts(profile) {
  const eps = profile && Array.isArray(profile.endpoints) ? profile.endpoints : [];
  const hosts = [...new Set(eps.map(e => (e && typeof e.host === 'string' ? e.host : '')))].sort();
  if (!hosts.length || !hosts.every(h => HOST_RE.test(h))) throw new Error('the provider profile lists no endpoint hosts or a host that is not a plain lowercase name');
  return hosts;
}

// Aday politikasına eklenen bölüm. on_error açıkça fail_closed: servis yanıt vermezse istek geçmez.
function policyEntry({ name, spec, hosts }) {
  if (!NAME_RE.test(String(name))) throw new Error('the guard name must be a registered service name (lowercase letters, digits, "-" and "_")');
  return { [ENTRY]: { middleware: name, order: 10, on_error: 'fail_closed', config: spec, endpoints: { include: [...hosts] } } };
}

// Gateway'in geri bildirdiği network_middlewares bölümü istenenle aynı şeyi söylüyor mu? Biçim 0.1.10'da canlı
// görülmedi; bu yüzden alan alan ve kapalı okunur: bilinmeyen bir anahtar, başka bir servis, başka bir kural, eksik ya da
// fazla makine, bir dışlama listesi ya da fail_closed dışında bir hata davranışı uyuşmazlıktır. Uyuşuyorsa null döner.
function attachedProblem(readBack, want) {
  if (!isObj(readBack)) return 'the sandbox policy has no network_middlewares section';
  const keys = Object.keys(readBack);
  if (keys.length !== 1 || keys[0] !== ENTRY) return 'the sandbox policy does not carry exactly the one guard entry';
  const got = readBack[ENTRY];
  const w = want[ENTRY];
  if (!isObj(got) || !Object.keys(got).every(k => ['middleware', 'order', 'on_error', 'config', 'endpoints'].includes(k))) return 'the guard entry has an unexpected field';
  if (got.middleware !== w.middleware) return 'the guard entry names another service';
  if (got.on_error !== undefined && got.on_error !== 'fail_closed') return 'the guard entry does not fail closed';
  if (canon(got.config) !== canon(w.config)) return 'the guard entry carries another rule';
  const ep = got.endpoints;
  if (!isObj(ep) || !Object.keys(ep).every(k => k === 'include' || k === 'exclude')) return 'the guard entry has unexpected endpoint fields';
  if (ep.exclude !== undefined && !(Array.isArray(ep.exclude) && ep.exclude.length === 0)) return 'the guard entry excludes endpoints';
  if (!Array.isArray(ep.include) || canon([...ep.include].sort()) !== canon([...w.endpoints.include].sort())) return 'the guard entry is bound to other hosts';
  return null;
}

// Kayıt klasörü servisin yazdığı klasördür: mutlak, var olan, bu kullanıcıya ait ve başkasına kapalı (POSIX).
function recordDirProblem(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return 'must be an absolute path';
  let st;
  try { st = fs.lstatSync(dir); } catch { return 'does not exist'; }
  if (!st.isDirectory()) return 'is not a directory';
  if (process.platform !== 'win32' && (st.uid !== process.getuid() || (st.mode & 0o077))) return 'must belong to this user and be closed to group and others (chmod 700)';
  return null;
}

// Bağlantıyı izlemeden, normal ve sınırı aşmayan bir dosyayı okur; okunamazsa null.
function readPlain(file, max, onlyHead) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    if (!onlyHead && st.size > max) return { tooLarge: st.size };
    const buf = Buffer.alloc(Math.min(st.size, max));
    let k = 0, n;
    while (k < buf.length && (n = fs.readSync(fd, buf, k, buf.length - k, k)) > 0) k += n;
    return { buf: buf.subarray(0, k) };
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

const parseLine = text => { try { const j = JSON.parse(text); return isObj(j) ? j : null; } catch { return null; } };

// O sandbox'ın kayıt dosyası: önce kimliğinden türeyen ad (<kimlik>.jsonl). Bulunamazsa ilk satırındaki sandbox adı
// bu kutunun adı olan tek dosya aranır (servisin dosya adında kullandığı kimliğin gateway'in bildirdiğiyle aynı olduğu
// canlı görülmedi). Kutu adları koşuya özgü ve rastgeledir.
function locate(dir, { id, name }) {
  if (typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) {
    const f = path.join(dir, id + '.jsonl');
    try { if (fs.lstatSync(f).isFile()) return { file: f, by: 'id' }; } catch { /* aşağıda adla aranır */ }
  }
  let names;
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')); } catch { return { problem: 'unreadable' }; }
  if (names.length > SCAN_MAX_FILES) return { problem: 'too_many_files' };
  const hits = [];
  for (const n of names) {
    const head = readPlain(path.join(dir, n), FIRST_LINE_MAX, true);
    if (!head || !head.buf) continue;
    const text = head.buf.toString('utf8');
    const j = parseLine(text.slice(0, text.indexOf('\n') < 0 ? text.length : text.indexOf('\n')));
    if (j && j.sandbox === name) hits.push(n);
  }
  if (hits.length === 1) return { file: path.join(dir, hits[0]), by: 'name' };
  return { problem: hits.length ? 'ambiguous' : 'not_found' };
}

// Sayaç anahtarı kayıttan gelen bir metindir: kısaltılır, sayısı sınırlıdır ve nesnenin kendi alanı olarak tutulur.
const bump = (map, key, cap = 32) => {
  let k = safeText(key === undefined ? '' : key, 64) || '(none)';
  if (k === '__proto__') k = '(invalid)';
  if (Object.hasOwn(map, k) || Object.keys(map).length < cap) map[k] = (Object.hasOwn(map, k) ? map[k] : 0) + 1;
};

// Bir sandbox'ın istek kaydından sayılar. modelRoutes: kuraldaki model yollarının kimlikleri. Dönen nesne yerel yol
// taşımaz. found false ise problem alanı nedenini söyler (not_found, ambiguous, unreadable, too_large, too_many_files).
function readRecord(dir, { id, name, modelRoutes = [] }) {
  const at = locate(dir, { id, name });
  if (at.problem) return { found: false, problem: at.problem };
  const got = readPlain(at.file, RECORD_MAX, false);
  if (!got) return { found: false, problem: 'unreadable' };
  if (got.tooLarge) return { found: false, problem: 'too_large' };
  const models = new Set(modelRoutes);
  const out = { found: true, locatedBy: at.by, bytes: got.buf.length, digest: sha256(got.buf), lines: 0, unparsed: 0, otherSandbox: 0,
    requests: { total: 0, allowed: 0, denied: 0, wouldDeny: 0, reasons: {} },
    modelRequests: { admitted: 0, unanswered: 0 },
    responses: { total: 0, completeBody: 0, providerComplete: 0, byEnd: {}, models: [], usage: {} },
    requestEnds: 0, dropped: { present: false, lines: 0 } };
  const admitted = new Set();
  const answered = new Set();
  const text = got.buf.toString('utf8');
  for (let from = 0; from < text.length;) {
    let to = text.indexOf('\n', from);
    if (to < 0) to = text.length;
    const lineText = text.slice(from, to);
    from = to + 1;
    if (!lineText) continue;
    out.lines++;
    const j = parseLine(lineText);
    if (!j) { out.unparsed++; continue; }
    if (j.sandbox !== undefined && j.sandbox !== name) out.otherSandbox++;
    if (j.kind === 'request') {
      const q = out.requests;
      q.total++;
      if (j.decision === 'allow') q.allowed++; else q.denied++;
      if (j.would_deny !== undefined) q.wouldDeny++;
      if (j.reason !== undefined || j.would_deny !== undefined) bump(q.reasons, j.reason !== undefined ? j.reason : j.would_deny);
      if (j.decision === 'allow' && models.has(j.route) && typeof j.request_id === 'string') admitted.add(j.request_id);
    } else if (j.kind === 'response') {
      const p = out.responses;
      p.total++;
      if (j.complete_body === true) p.completeBody++;
      bump(p.byEnd, j.end);
      if (typeof j.request_id === 'string') answered.add(j.request_id);
      const f = isObj(j.fields) ? j.fields : {};
      if (f.complete === true) p.providerComplete++;
      for (const m of Array.isArray(f.models) ? f.models : []) {
        const shown = typeof m === 'string' ? safeText(m, 80) : '';
        if (shown && !p.models.includes(shown) && p.models.length < 16) p.models.push(shown);
      }
      for (const k of USAGE_KEYS) if (isObj(f.usage) && Number.isSafeInteger(f.usage[k]) && f.usage[k] >= 0) p.usage[k] = (p.usage[k] || 0) + f.usage[k];
    } else if (j.kind === 'request_end') out.requestEnds++;
  }
  out.responses.models.sort();
  out.modelRequests.admitted = admitted.size;
  out.modelRequests.unanswered = [...admitted].filter(x => !answered.has(x)).length;
  const mark = readPlain(at.file.replace(/\.jsonl$/, '.dropped'), DROPPED_MAX, true);
  if (mark && mark.buf) { out.dropped.present = true; out.dropped.lines = mark.buf.toString('utf8').split('\n').filter(Boolean).length; }
  return out;
}

module.exports = { ENTRY, NAME_RE, loadRules, profileHosts, policyEntry, attachedProblem, recordDirProblem, readRecord, canon };
