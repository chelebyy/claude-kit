'use strict';
// Denetim servisini (eval/guard/) aday sandbox'ına bağlayan parçalar: kural dosyasını okur ve koşunun modeliyle
// doldurur, politikadaki bağlama girdisini kurar, gateway'in geri bildirdiği girdiyi istenenle karşılaştırır ve koşudan
// sonra o sandbox'ın istek kaydını sayar. Servisi başlatmaz, durdurmaz ve gateway'e kaydetmez: bunlar kurulumun işidir
// (claude/models/README.md, "Denetim servisi"). Burada gRPC yoktur; yalnızca guard/rules.cjs ve guard/pins.cjs
// (üst klasör denetimi; o da yalnızca rules.cjs'i yükler) yüklenir, bu yüzden çalıştırıcı ve testleri paket kurulumu istemez.
//
// Kayıt hiçbir sonucu değiştirmez: sayılar denemenin sonucuna olduğu gibi yazılır, yorumlanmaz (eksik kaydın ölçümde
// nasıl sayılacağı ölçüm kurallarının konusudur).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { specProblem, safeText, specDigest, canonJson } = require('./guard/rules.cjs');
const { untrustedPath } = require('./guard/pins.cjs');

// Politikadaki girdinin anahtarı ve kayıtlı servis adının biçimi ("openshell/" ile başlayan yerleşik adlar olamaz).
const ENTRY = 'model-eval-guard';
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HOST_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
const RULES_FILE_MAX = 256 * 1024;
// Kayıt dosyası servisin sınırını (64 MiB) aşamaz; pay, sınırdaki son satır içindir.
const RECORD_MAX = 65 * 1024 * 1024;
const DROPPED_MAX = 128 * 1024;
// Servisin ortak işaret dosyası (guard/record.cjs, MARKER_FILE) ve sınırı (servisinkiyle aynı: MARKER_BYTES, 1 MiB).
// Sınırı aşan dosyayı servis yazmaz; böyle bir dosya taşma sayılır.
const MARKER_FILE = 'dropped.log';
const MARKER_MAX = 1024 * 1024;
const SCAN_MAX_FILES = 20000;
const FIRST_LINE_MAX = 300 * 1024;
const PLACEHOLDER = /^\$\{([^}]*)\}$/;
const HEADER_PLACEHOLDER = /\$\{([^${}]*)\}/g;
const HEADER_FILL = /^[A-Za-z0-9._-]{1,128}$/;
const MODELS_MAX = 16;
const USAGE_KEYS = ['input_tokens', 'output_tokens', 'total_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const canon = v => JSON.stringify(v === undefined ? null : v, (k, x) => (isObj(x)
  ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x));

// Kural dosyasını okur. Gövde sabitlerindeki '${model}' ve '${effort}' değerleri koşunun değerleriyle doldurulur; başka
// bir '${…}' değeri hatadır (yanlış yazılmış bir yer tutucu, hiçbir isteğin taşımadığı bir değeri sabitlerdi).
// Başlık sabitlerinde (headers.pins, her yolda) yer tutucu değerin içinde de geçebilir ('model=${model}'): bir başlık
// modeli başka bir metnin parçası olarak taşıyabilir. Orada doldurulan değer yalnızca harf, rakam, '.', '_' ve '-'
// taşıyabilir: ayırıcı taşıyan bir değer başlığa ikinci bir ayar (ör. ';tier=…') ekleyemesin. Başlığın parça listesinde
// (headers.tokens) yer tutucu doldurulmaz ve orada '${' hatadır. Kural
// açıkken ('enforce') en az bir model yolu olmalı ve her model yolunda gövdenin 'model' alanı tam olarak ["${model}"]
// değerine sabitlenmiş ve zorunlu olmalıdır (iki sağlayıcının model isteğinde de model bu alandadır): başka bir modele
// ya da başka bir alana sabitlenmiş, ya da hiç model yolu olmayan bir kuralla hiçbir sandbox açılmaz. Kural açıkken
// gövdesi serbest bir yan yol da ('side' ve body 'any') hatadır: gövde taşıyan yan istek reddedilir (kullanıcı kararı,
// 2026-12-28) ve böyle bir yol adaya servisin içine bakmadığı bir çıkış verirdi (ör. modele başka bir adresten
// ulaşmak). Kayıt kipinde yüklenir: orada hiçbir istek reddedilmez. Aynı şartı servisin kural doğrulaması da uygular
// (guard/rules.cjs, specProblem): bu okuyucudan geçmeyen bir kuralı servis de yüklemez. Model sabiti denetimi yalnızca
// bu okuyucudan geçen dosyaları kapsar. Hata iletileri dosyanın içeriğini taşımaz.
// Dönüş: { spec (doldurulmuş), mode, digest (dosyanın özeti), specDigest (doldurulmuş kuralın özeti: servisin kayıt
// satırlarına yazdığı ve sabitlenmiş kural dosyasının adı olan özet; guard/rules.cjs specDigest), modelRoutes (model
// yollarının kimlikleri), hosts }.
function loadRules(file, { model, effort }) {
  // Yol bir dizgedir: bir URL nesnesi ya da Buffer, aşağıdaki ad denetiminin gördüğü addan başka bir dosyayı okutabilir.
  if (typeof file !== 'string') throw new Error('the rule file path must be a string');
  let raw;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > RULES_FILE_MAX) throw new Error('not a regular file of at most ' + RULES_FILE_MAX + ' bytes');
    raw = fs.readFileSync(file);
  } catch (e) { throw new Error('the rule file could not be read (' + (e.code || e.message) + ')'); }
  let spec;
  try { spec = JSON.parse(raw.toString('utf8')); } catch { throw new Error('the rule file is not valid JSON'); }
  if (!isObj(spec) || !Array.isArray(spec.routes)) throw new Error('the rule file must be an object with a routes list');
  // Gözlem taslağı (adı -gozlem.json ile biten dosya) ölçüm kuralı olarak yüklenemez: kipi değiştirilmiş bir taslak,
  // gözlem için yazılmış listeleriyle reddeden bir kural gibi kullanılmasın. Denetim dosyanın adına bakar; başka bir
  // adla kopyalanan dosyayı kapsamaz.
  // Adı -kayit.json ile biten dosya kayıt kipinde tutulan bir kural dosyasıdır (ör. reddetme kipine henüz geçirilemeyen
  // bir kural adayı: canlıda, hiçbir isteği reddetmeden doğrulanır); o da yalnızca kayıt kipinde yüklenir.
  if (/-gozlem\.json$/i.test(path.basename(file)) && spec.mode !== 'record') throw new Error('a rule file named *-gozlem.json is an observation draft and must be in record mode');
  if (/-kayit\.json$/i.test(path.basename(file)) && spec.mode !== 'record') throw new Error('a rule file named *-kayit.json is a record-mode rule file and must be in record mode');
  const values = { model, effort };
  const modelRoutes = [];
  for (const r of spec.routes) {
    if (!isObj(r)) continue;
    fillHeaderPins(r, values);
    if (r.kind !== 'model') continue;
    if (typeof r.id === 'string') modelRoutes.push(r.id);
    const pins = isObj(r.body) && isObj(r.body.pins) ? r.body.pins : {};
    const modelPinned = Object.hasOwn(pins, 'model') && canon(pins.model) === canon(['${model}']) &&
      Array.isArray(r.body.require) && r.body.require.includes('model');
    for (const [key, list] of Object.entries(pins)) {
      if (!Array.isArray(list)) continue;
      for (let i = 0; i < list.length; i++) {
        const m = typeof list[i] === 'string' ? PLACEHOLDER.exec(list[i]) : null;
        if (!m) continue;
        if (!Object.prototype.hasOwnProperty.call(values, m[1])) throw new Error('route ' + safeText(r.id, 40) + ': unknown placeholder in body.pins.' + safeText(key, 60) + ' (only ${model} and ${effort})');
        if (typeof values[m[1]] !== 'string' || !values[m[1]]) throw new Error('route ' + safeText(r.id, 40) + ': this run has no value for ${' + m[1] + '}');
        list[i] = values[m[1]];
      }
    }
    if (spec.mode === 'enforce' && !modelPinned) throw new Error('route ' + safeText(r.id, 40) + ': an enforcing model route must pin the body path "model" to exactly ["${model}"] and require it');
  }
  if (spec.mode === 'enforce' && !spec.routes.some(r => isObj(r) && r.kind === 'model')) throw new Error('an enforcing rule needs at least one model route');
  const problem = specProblem(spec);
  if (problem) throw new Error('the rule file is not a valid rule: ' + problem);
  const freeBody = spec.mode === 'enforce' ? spec.routes.find(r => r.kind === 'side' && r.body === 'any') : null;
  if (freeBody) throw new Error('route ' + safeText(freeBody.id, 40) + ': an enforcing rule cannot have a side route with a free body (body "any"); side routes are body-less');
  const hosts = [...new Set(spec.routes.map(r => r.host))].sort();
  return { spec, mode: spec.mode, digest: sha256(raw), specDigest: specDigest(spec), modelRoutes, hosts };
}

// Bir yolun başlık sabitlerindeki ve parça listesindeki yer tutucular (loadRules'un başındaki açıklama). Biçimi bozuk
// bir başlık kuralına dokunmaz: onu specProblem reddeder.
function fillHeaderPins(r, values) {
  const h = isObj(r.headers) ? r.headers : {};
  const at = 'route ' + safeText(r.id, 40);
  for (const [key, list] of Object.entries(isObj(h.tokens) ? h.tokens : {})) {
    if (Array.isArray(list) && list.some(v => typeof v === 'string' && v.includes('${'))) throw new Error(at + ': a placeholder is not filled in headers.tokens.' + safeText(key, 60));
  }
  for (const [key, list] of Object.entries(isObj(h.pins) ? h.pins : {})) {
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length; i++) {
      if (typeof list[i] !== 'string' || !list[i].includes('${')) continue;
      const where = at + ': headers.pins.' + safeText(key, 60);
      const filled = list[i].replace(HEADER_PLACEHOLDER, (whole, name) => {
        if (!Object.prototype.hasOwnProperty.call(values, name)) throw new Error(where + ' has an unknown placeholder (only ${model} and ${effort})');
        const v = values[name];
        if (typeof v !== 'string' || !v) throw new Error(at + ': this run has no value for ${' + name + '}');
        if (!HEADER_FILL.test(v)) throw new Error(where + ': the value of ${' + name + '} cannot be written into a header pin (letters, digits, ".", "_" and "-" only)');
        return v;
      });
      // Kapanmamış ya da iç içe bir yer tutucu: doldurulmadan kalan '${' hiçbir isteğin taşımadığı bir değeri sabitlerdi.
      if (filled.includes('${')) throw new Error(where + ' has an unknown placeholder (only ${model} and ${effort})');
      list[i] = filled;
    }
  }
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
// Sabitlenmiş kural dosyası (guard/pins.cjs): adı doldurulmuş kuralın özeti, içeriği anahtarları sıralanmış kuralın
// kendisidir; okuyan kişi neyi kurduğunu görebilir. Dönen: { name, text }.
function pinEntry(spec) {
  const problem = specProblem(spec);
  if (problem) throw new Error('not a valid rule: ' + problem);
  return { name: specDigest(spec) + '.json', text: canonJson(spec) + '\n' };
}

function policyEntry({ name, spec, hosts }) {
  if (!NAME_RE.test(String(name))) throw new Error('the guard name must be a registered service name (lowercase letters, digits, "-" and "_")');
  return { [ENTRY]: { middleware: name, order: 10, on_error: 'fail_closed', config: spec, endpoints: { include: [...hosts] } } };
}

// Gateway'in geri bildirdiği network_middlewares bölümü istenenle aynı şeyi söylüyor mu? Canlıda bir kez görülen
// biçim (OpenShell 0.1.10, vm sürücüsü, 2026-12-27): gönderilen alanlar aynen, artı girdinin anahtarını yineleyen bir
// `name` alanı. Tek gözlem olduğu için alan alan ve kapalı okunur: bilinmeyen bir anahtar, başka bir servis, başka bir sıra, başka bir
// kural, eksik ya da fazla makine, boş olmayan bir dışlama listesi, fail_closed dışında ya da hiç yazılmamış bir hata
// davranışı (yazılmamışsa gateway'in varsayılanı geçerlidir ve o bilinmiyor) uyuşmazlıktır. Uyuşuyorsa null döner.
function attachedProblem(readBack, want) {
  if (!isObj(readBack)) return 'the sandbox policy has no network_middlewares section';
  const keys = Object.keys(readBack);
  if (keys.length !== 1 || keys[0] !== ENTRY) return 'the sandbox policy does not carry exactly the one guard entry';
  const got = readBack[ENTRY];
  const w = want[ENTRY];
  if (!isObj(got) || !Object.keys(got).every(k => ['name', 'middleware', 'order', 'on_error', 'config', 'endpoints'].includes(k))) return 'the guard entry has an unexpected field';
  // name: gateway girdinin anahtarını bu alanda yineler; başka bir değer başka bir girdiyi anlatır.
  if (Object.hasOwn(got, 'name') && got.name !== ENTRY) return 'the guard entry carries another name';
  if (got.middleware !== w.middleware) return 'the guard entry names another service';
  if (got.order !== w.order) return 'the guard entry has another order';
  if (got.on_error !== 'fail_closed') return 'the guard entry does not fail closed';
  if (canon(got.config) !== canon(w.config)) return 'the guard entry carries another rule';
  const ep = got.endpoints;
  if (!isObj(ep) || !Object.keys(ep).every(k => k === 'include' || k === 'exclude')) return 'the guard entry has unexpected endpoint fields';
  if (ep.exclude !== undefined && !(Array.isArray(ep.exclude) && ep.exclude.length === 0)) return 'the guard entry excludes endpoints';
  if (!Array.isArray(ep.include) || canon([...ep.include].sort()) !== canon([...w.endpoints.include].sort())) return 'the guard entry is bound to other hosts';
  return null;
}

// Kayıt klasörü servisin yazdığı klasördür: mutlak, var olan, POSIX'te bu kullanıcıya ait ve başkasına kapalı (0700).
// Yolun hiçbir bileşeni bağlantı olamaz ve hiçbir üst klasörü başka bir kullanıcının değiştirebileceği bir klasör
// olamaz (başkasına ait, ya da yapışkan bit olmadan gruba/herkese yazılabilir): öyle bir üst klasörde başka bir
// kullanıcı kayıt klasörünü yeniden adlandırıp yerine kendi klasörünü koyabilir. Dönüş: { problem } ya da klasörün
// kimliği { dev, ino, path }; kayıt okunurken aynı klasör olduğu bununla yeniden sınanır (readRecord dirState).
//
// owner (isteğe bağlı): servisin ayrı hesabının kullanıcı kimliği (sayı). Verilirse kayıt o hesabındır ve bu hesap onu
// yalnızca okuma grubundan okur (klasör en çok 0750, dosyalar en çok 0640: guard/record.cjs, readGroup). O zaman
// klasör o hesaba aittir, grubu yazamaz ve başkalarına kapalıdır; klasörün her üst klasörü kök ya da o hesaba aittir ve
// grubu da başkaları da yazamaz (yapışkan bit ayrıcalık tanımaz; bu hesaba ait bir üst klasör, izni kapalı olsa da
// sahibi tarafından açılabilir). ACL'de grup bitleri maskedir: adı verilmiş bir kullanıcıya ya da gruba verilen yazma
// izni grup yazma biti olarak görünür ve reddedilir (Linux POSIX ACL'leri; NFSv4 ACL'leri bu denetimin dışındadır).
// Kayıt dosyaları o hesaba ait, tek bağlı ve grubunca ya da başkalarınca yazılamayan sıradan dosyalardır (readPlain).
// Dönüşe owner ve uid de eklenir. uid: bu hesabın kimliği, lstat: testler için değiştirilebilir.
function recordDirState(dir, { owner, uid = typeof process.getuid === 'function' ? process.getuid() : -1, lstat = fs.lstatSync } = {}) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return { problem: 'must be an absolute path' };
  // "." ve ".." bileşenleri reddedilir: path.resolve "bağlantı/.." yazımını metin olarak sadeleştirir, çekirdek ise
  // yolu bağlantının içinden çözer; denetlenen yol ile okunan yol ayrışırdı.
  if (dir.split(process.platform === 'win32' ? /[\\/]+/ : /\/+/).some(part => part === '.' || part === '..')) return { problem: 'must not contain a "." or ".." component' };
  if (owner !== undefined) {
    if (process.platform === 'win32') return { problem: 'a named record owner needs a POSIX system' };
    if (!Number.isSafeInteger(owner) || owner <= 0) return { problem: 'the record owner must be a user id above 0' };
    if (owner === uid) return { problem: 'the record owner must be another account than this one' };
  }
  // path.resolve sondaki bölüyü atar: "bağlantı/" yazımı lstat'ın bağlantıyı izlemesine yol açmasın.
  const clean = path.resolve(dir);
  let st, real;
  try { st = lstat(clean); } catch { return { problem: 'does not exist' }; }
  if (st.isSymbolicLink()) return { problem: 'is a symbolic link' };
  if (!st.isDirectory()) return { problem: 'is not a directory' };
  try { real = fs.realpathSync(clean); } catch { return { problem: 'does not exist' }; }
  if (real !== clean) return { problem: 'has a symbolic link in its path' };
  if (owner !== undefined) {
    if (st.uid !== owner) return { problem: 'must belong to the named record owner' };
    if (st.mode & 0o027) return { problem: 'must not be writable by its group or open to others (chmod 750 at most)' };
    const up = untrustedPath(path.dirname(clean), { uid: owner, lstat });
    if (up) return { problem: 'parent folders: ' + up.replace(/^a folder on the path /, 'one ').replace(/^a path component /, 'one ') };
    // lstat sayılamaz bir alan olarak saklanır: kayıt okunurken klasör aynı denetimle yeniden sınanır (readRecord dirState).
    return Object.defineProperty({ dev: st.dev, ino: st.ino, path: clean, owner, uid }, 'lstat', { value: lstat });
  }
  if (process.platform !== 'win32') {
    const me = uid;
    if (st.uid !== me || (st.mode & 0o077)) return { problem: 'must belong to this user and be closed to group and others (chmod 700)' };
    for (let p = path.dirname(clean); ; p = path.dirname(p)) {
      let up;
      try { up = lstat(p); } catch { return { problem: 'a parent folder could not be read' }; }
      const othersWrite = (up.mode & 0o022) && !(up.mode & 0o1000);
      if ((up.uid !== me && up.uid !== 0) || othersWrite) return { problem: 'a parent folder can be changed by other users' };
      if (p === path.dirname(p)) break;
    }
  }
  return { dev: st.dev, ino: st.ino, path: clean };
}
const recordDirProblem = (dir, o) => recordDirState(dir, o).problem || null;

// Bağlantıyı izlemeden, normal ve sınırı aşmayan bir dosyayı okur; okunamazsa null. Servis dosyalarını bu kullanıcıyla
// ve tek adla yazar: başkasına ait ya da birden çok adı olan (sabit bağlantı) bir dosya okunmaz.
// owner: kaydın sahibi olarak adı verilmiş hesap (recordDirState owner); verilmezse bu hesap. Adı verilmiş hesabın
// dosyası grubunca ya da başkalarınca yazılabiliyorsa (ACL maskesi dahil) okunmaz.
function readPlain(file, max, onlyHead, owner) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    if (process.platform !== 'win32' && (st.uid !== (owner === undefined ? process.getuid() : owner) || st.nlink !== 1)) return null;
    if (owner !== undefined && (st.mode & 0o022)) return null;
    if (!onlyHead && st.size > max) return { tooLarge: st.size };
    const buf = Buffer.alloc(Math.min(st.size, max));
    let k = 0, n;
    while (k < buf.length && (n = fs.readSync(fd, buf, k, buf.length - k, k)) > 0) k += n;
    return { buf: buf.subarray(0, k) };
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

const parseLine = text => { try { const j = JSON.parse(text); return isObj(j) ? j : null; } catch { return null; } };

// Servisin dosya adı kuralı (guard/record.cjs fileFor): güvenli karakterler değilse kimliğin özeti.
const recordBase = id => (/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) ? id : 'id-' + sha256(id).slice(0, 32));

// Klasörün ortak işaret dosyasından kayıt dosyası adları (bases; boşsa yalnızca taşma aranır) için: { present, lines,
// overflow? }. Kapalı okunur: dosya var ama okunamıyor (bağlantı, başkasına ait, sınırı aşmış), boş, ya da bozuk ya da
// tanınmayan bir satır taşıyorsa taşma sayılır; taşma satırı olan klasörde her kaydın eksik olabileceği varsayılır.
function markerFacts(dir, bases, owner) {
  const out = { present: false, lines: 0 };
  const markerFile = path.join(dir, MARKER_FILE);
  try { fs.lstatSync(markerFile); } catch (e) { if (e.code === 'ENOENT') return out; }
  const all = readPlain(markerFile, MARKER_MAX, false, owner);
  const fail = () => { out.present = true; out.overflow = true; };
  if (!all || all.tooLarge || !all.buf.length) { fail(); return out; }
  for (const text of all.buf.toString('utf8').split('\n')) {
    if (!text) continue;
    const j = parseLine(text);
    if (!j || (j.kind !== 'dropped' && j.kind !== 'overflow') || (j.kind === 'dropped' && typeof j.file !== 'string')) fail();
    else if (j.kind === 'overflow') fail();
    else if (bases.includes(j.file)) { out.present = true; out.lines++; }
  }
  return out;
}

// O sandbox'ın kayıt dosyası: önce kimliğinden türeyen ad (<kimlik>.jsonl). Bulunamazsa ilk satırındaki sandbox adı
// bu kutunun adı olan tek dosya aranır (servisin dosya adında kullandığı kimliğin gateway'in bildirdiğiyle aynı olduğu
// canlı görülmedi). Kutu adları koşuya özgü ve rastgeledir.
// listed: önceden alınmış bir listRecords sonucu (verilmezse klasör burada listelenir); çok girişimi aynı klasörde arayan
// okuyucu klasörü her girişim için yeniden taramasın. owner: recordDirState owner (readPlain).
function locate(dir, { id, name }, listed, { owner } = {}) {
  if (typeof id === 'string' && id) {
    const f = path.join(dir, recordBase(id) + '.jsonl');
    try { if (fs.lstatSync(f).isFile()) return { file: f, by: 'id' }; } catch { /* aşağıda adla aranır */ }
  }
  const all = listed || listRecords(dir, { owner });
  if (all.problem) return { problem: all.problem };
  const hits = all.files.filter(f => f.sandbox === name);
  if (hits.length === 1) return { file: path.join(dir, hits[0].file), by: 'name' };
  return { problem: hits.length ? 'ambiguous' : 'not_found' };
}

// Bir kayıt dosyasının sahibi: sandbox adını taşıyan ilk satırdaki ad (eski biçimli bir istek sonu satırı ad taşımaz).
// Dosyanın yalnızca başı okunur; okunamayan ya da ad taşımayan dosyada undefined.
function ownerOf(file, owner) {
  const head = readPlain(file, FIRST_LINE_MAX, true, owner);
  if (!head || !head.buf) return undefined;
  const text = head.buf.toString('utf8');
  for (let from = 0; from < text.length;) {
    let to = text.indexOf('\n', from);
    if (to < 0) to = text.length;
    const j = parseLine(text.slice(from, to));
    if (j && typeof j.sandbox === 'string') return j.sandbox;
    from = to + 1;
  }
  return undefined;
}

// Kayıt klasöründeki bütün kayıt dosyaları (<ad>.jsonl) ve sahipleri: { files: [{ file, sandbox }] }; sandbox, sahibi
// okunamayan dosyada undefined. Dosya adları sıralıdır. Klasör okunamıyorsa ya da dosya sayısı sınırı aşıyorsa
// { problem } (unreadable, too_many_files): eksik bir liste "başka kayıt yok" diye okunmasın.
// maxFiles (isteğe bağlı): SCAN_MAX_FILES'tan küçük bir dosya sayısı sınırı (okuyanın bayt bütçesi için).
function listRecords(dir, { owner, maxFiles = SCAN_MAX_FILES } = {}) {
  let names;
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')).sort(); } catch { return { problem: 'unreadable' }; }
  if (names.length > Math.min(SCAN_MAX_FILES, maxFiles)) return { problem: 'too_many_files' };
  return { files: names.map(n => ({ file: n, sandbox: ownerOf(path.join(dir, n), owner) })) };
}

// Sayaç anahtarı kayıttan gelen bir metindir: kısaltılır, sayısı sınırlıdır ve nesnenin kendi alanı olarak tutulur.
// Sınır dolunca yeni anahtarlar '(other)' altında sayılır: hiçbir satır sayısız kalmaz.
const bump = (map, key, cap = 32) => {
  let k = (typeof key === 'string' ? safeText(key, 64) : key === undefined ? '' : '(invalid)') || '(none)';
  if (k === '__proto__') k = '(invalid)';
  if (!Object.hasOwn(map, k) && Object.keys(map).filter(x => x !== '(other)').length >= cap) k = '(other)';
  map[k] = (Object.hasOwn(map, k) ? map[k] : 0) + 1;
};

// Bir sandbox'ın istek kaydından sayılar. modelRoutes: kuraldaki model yollarının kimlikleri. ruleDigest (isteğe
// bağlı): koşunun kutuya bağladığı kuralın özeti (loadRules specDigest). Satırlar servisin uyguladığı kuralın özetini
// taşır (rule_digest); verildiyse ya da bir satır özet taşıyorsa sonuç rule alanını taşır: { digests (özet -> satır
// sayısı), missing (özetsiz satır) } ve ruleDigest verildiyse expected ile ok. ok yalnızca her satır çözülebiliyor ve
// beklenen özeti taşıyorsa true'dur: özetsiz, başka bir özetli ya da çözülemeyen bir satır kuralın başka bir kural
// olabileceğini gösterir (kapalı). Özetsiz eski kayıtlarda ve ruleDigest verilmeyince sonuç eskisiyle aynıdır. Dönen
// nesne yerel yol taşımaz. found false ise problem alanı nedenini söyler (not_found, ambiguous, unreadable, too_large, too_many_files,
// folder_changed). dirState (isteğe bağlı): recordDirState'in daha önce döndürdüğü kimlik; verilirse klasör yeniden
// sınanır ve aynı klasör değilse kayıt okunmaz.
// owner: recordDirState owner; dirState verildiyse onunki kullanılır.
// listed (isteğe bağlı): listRecords'un bu klasör için döndürdüğü liste; verilirse klasör yeniden taranmaz.
function readRecord(dir, { id, name, modelRoutes = [], dirState, ruleDigest, owner: given, listed }) {
  const owner = dirState ? dirState.owner : given;
  if (dirState) {
    const now = recordDirState(dir, { owner: dirState.owner, uid: dirState.uid, lstat: dirState.lstat });
    if (now.problem || now.dev !== dirState.dev || now.ino !== dirState.ino) return { found: false, problem: 'folder_changed' };
    // Bundan sonraki her okuma denetlenen yolun kendisiyle yapılır.
    dir = now.path;
  }
  const at = locate(dir, { id, name }, listed, { owner });
  if (at.problem) {
    // Kayıt dosyası yoksa da işaret okunur: klasör ya da dosya sayısı doluyken ilk satırı yazılamayan bir kutunun
    // dosyası hiç açılmaz, eksikliği yalnızca ortak işaret dosyasında görünür (kimliğinden türeyen dosya adıyla).
    const dropped = markerFacts(dir, typeof id === 'string' && id ? [recordBase(id)] : [], owner);
    return dropped.present ? { found: false, problem: at.problem, dropped } : { found: false, problem: at.problem };
  }
  const got = readPlain(at.file, RECORD_MAX, false, owner);
  if (!got) return { found: false, problem: 'unreadable' };
  if (got.tooLarge) return { found: false, problem: 'too_large' };
  const models = new Set(modelRoutes);
  const out = { found: true, locatedBy: at.by, bytes: got.buf.length, digest: sha256(got.buf), lines: 0, unparsed: 0, otherSandbox: 0,
    requests: { total: 0, allowed: 0, denied: 0, wouldDeny: 0, reasons: {} },
    modelRequests: { admitted: 0, unanswered: 0 },
    responses: { total: 0, completeBody: 0, providerComplete: 0, byEnd: {}, models: [], usage: {} },
    requestEnds: 0, dropped: { present: false, lines: 0 } };
  // Kimlik başına sayılır: kimliği boş ya da yinelenen istekler tek istek sayılmasın. Yanıt satırı yalnızca model
  // yolundansa bir model isteğini yanıtlamış sayılır; kimliği boş bir istek hiçbir yanıtla eşleştirilemez.
  const inexact = new Set();
  const admitted = new Map();
  const answered = new Map();
  const count = (map, key) => map.set(key, (map.get(key) || 0) + 1);
  let admittedTotal = 0;
  const ruleDigests = {};
  let ruleMissing = 0;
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
    if (typeof j.rule_digest === 'string' && /^[0-9a-f]{64}$/.test(j.rule_digest)) bump(ruleDigests, j.rule_digest);
    else ruleMissing++;
    if (j.sandbox !== undefined && j.sandbox !== name) out.otherSandbox++;
    if (j.kind === 'request') {
      const q = out.requests;
      q.total++;
      if (j.decision === 'allow') q.allowed++; else q.denied++;
      if (j.would_deny !== undefined) q.wouldDeny++;
      if (j.reason !== undefined || j.would_deny !== undefined) bump(q.reasons, j.reason !== undefined ? j.reason : j.would_deny);
      if (j.decision === 'allow' && models.has(j.route)) { admittedTotal++; count(admitted, typeof j.request_id === 'string' ? j.request_id : ''); }
    } else if (j.kind === 'response') {
      const p = out.responses;
      p.total++;
      if (j.complete_body === true) p.completeBody++;
      bump(p.byEnd, j.end);
      if (typeof j.request_id === 'string' && j.request_id && models.has(j.route)) count(answered, j.request_id);
      const f = isObj(j.fields) ? j.fields : {};
      if (f.complete === true) p.providerComplete++;
      for (const m of Array.isArray(f.models) ? f.models : []) {
        const shown = typeof m === 'string' ? safeText(m, 80) : '';
        if (!shown || p.models.includes(shown)) continue;
        if (p.models.length < MODELS_MAX) p.models.push(shown); else p.modelsTruncated = true;
      }
      for (const k of USAGE_KEYS) {
        if (!isObj(f.usage) || !Number.isSafeInteger(f.usage[k]) || f.usage[k] < 0 || inexact.has(k)) continue;
        const sum = (p.usage[k] || 0) + f.usage[k];
        // Güvenli tamsayı aralığını aşan toplam yanlış bir sayı olurdu: o alan yazılmaz ve işaretlenir.
        if (Number.isSafeInteger(sum)) p.usage[k] = sum; else { inexact.add(k); delete p.usage[k]; p.usageInexact = true; }
      }
    } else if (j.kind === 'request_end') {
      out.requestEnds++;
      // Karar verilmeden biten istek "total" içinde değildir; kuralın işareti (record kipinde baş şartına takılıp gövdesi
      // gelmeden biten istek) yine sayılır: "wouldDeny" sıfırsa kural hiçbir isteği işaretlememiştir.
      if (j.would_deny !== undefined) { out.requests.wouldDeny++; bump(out.requests.reasons, j.would_deny); }
    }
  }
  out.responses.models.sort();
  out.modelRequests.admitted = admittedTotal;
  const wantRule = typeof ruleDigest === 'string' && ruleDigest !== '';
  if (wantRule || Object.keys(ruleDigests).length) {
    out.rule = { digests: ruleDigests, missing: ruleMissing };
    if (wantRule) {
      const seen = Object.keys(ruleDigests);
      out.rule.expected = ruleDigest;
      out.rule.ok = out.lines > 0 && out.unparsed === 0 && ruleMissing === 0 && seen.length === 1 && seen[0] === ruleDigest;
    }
  }
  for (const [key, n] of admitted) out.modelRequests.unanswered += key === '' ? n : Math.max(0, n - (answered.get(key) || 0));
  // Eski biçim: kutu başına işaret dosyası (<kayıt>.dropped).
  // Var olup okunamayan (bağlantı, başkasına ait, çok bağlı, grubunca yazılabilen) işaret, ortak işaret dosyası gibi
  // taşma sayılır: "işaret yok" diye okunmaz.
  const markFile = at.file.replace(/\.jsonl$/, '.dropped');
  let markThere = true;
  try { fs.lstatSync(markFile); } catch (e) { if (e.code === 'ENOENT') markThere = false; }
  const mark = markThere ? readPlain(markFile, DROPPED_MAX, true, owner) : null;
  if (mark && mark.buf) { out.dropped.present = true; out.dropped.lines = mark.buf.toString('utf8').split('\n').filter(Boolean).length; }
  else if (markThere) { out.dropped.present = true; out.dropped.overflow = true; }
  // Kimlik verildiyse o kimliğin adıyla yazılmış işaret her zaman okunur: dosya adla bulunduysa (başka bir dosya o
  // kutunun adını taşıyorsa) kimliğin kendi işareti yok sayılmasın.
  const bases = [path.basename(at.file, '.jsonl')];
  if (typeof id === 'string' && id && !bases.includes(recordBase(id))) bases.push(recordBase(id));
  const shared = markerFacts(dir, bases, owner);
  if (shared.present) { out.dropped.present = true; out.dropped.lines += shared.lines; }
  if (shared.overflow) out.dropped.overflow = true;
  return out;
}

module.exports = { ENTRY, NAME_RE, loadRules, pinEntry, profileHosts, policyEntry, attachedProblem, recordDirProblem, recordDirState, readRecord, locate, listRecords, canon,
  readPlain, parseLine, markerFacts, recordBase, RECORD_MAX, FIRST_LINE_MAX, SCAN_MAX_FILES };
