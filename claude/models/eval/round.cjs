#!/usr/bin/env node
// Ölçüm turu: bir koşu listesini (manifest) tek komutla, sırayla çalıştırır ve kesilince kaldığı yerden sürdürür.
// Kullanım:
//   node claude/models/eval/round.cjs --manifest <tur.json> [--dry-run] [--resume-provider <codex|claude>]...
//   node claude/models/eval/round.cjs --manifest <tur.json> --guard-pins <yeni klasör>
//
// Bu betik deneme çalıştırmaz ve sonuç yazmaz: her koşu için run.cjs'i ayrı bir süreç olarak başlatır. Ölçüm kuralları
// (zaman aşımı, "ölçülmedi" hakkı, güvenlik rolü sınırı, ortam ve görev sürümü denetimi, yerel yolların gizlenmesi,
// sonuç klasörü kilidi) run.cjs'tedir ve burada yinelenmez. Bu betiğin yaptıkları:
// - Günü sabitler: tur ilk başladığı günün adını taşıyan sonuç klasörlerine yazar (run.cjs --date). Böylece başka bir
//   gün süren tur aynı klasörlere devam eder; ölçülmüş denemeler yeniden çalışmaz.
// - Kota koruması: run.cjs --stop-on-unmeasured ile çalışır. Bir deneme "ölçülmedi" bitince o koşu durur; aynı
//   sağlayıcının (codex ya da claude) kalan koşuları başlatılmaz, öteki sağlayıcının koşuları sürer. Tur süreci bir
//   koşunun ortasında kesilirse o sağlayıcı da durmuş sayılır (koşunun nasıl bittiği bilinmez). Durmuş sağlayıcı,
//   neden okunup giderildikten sonra (kullanım sınırı için: sınırın kalktığı aday ortamının dışından doğrulandıktan
//   sonra) --resume-provider ile açılır. Karar çıktıdaki metne bakmaz ve hiçbir denemeye hak kazandırmaz.
// - Eski sonucu yeniden kullanma: "reuse" verilen koşu çalıştırılmaz. Gösterilen sonuç klasörü ancak bugünkü ortamla
//   (run.cjs --plan) aynıysa, planlanan her denemeyi ölçülmüş olarak taşıyorsa ve model, efor, katman, bölüm, tekrar
//   ve görev sürümleri tutuyorsa kabul edilir. Klasör kopyalanmaz ve değiştirilmez.
// - Tur günlüğü: <sonuç kökü>/round-<ad>.jsonl (yalnızca eklenir): başlangıç, her koşunun başı ve sonu, durmalar.
//   Manifest tur başladıktan sonra değişirse tur durur (plan, ilk denemeden önce sabittir). Çalıştırıcının deposu
//   başka bir commit'e geçtiyse de durur (run.cjs ortamı değişmiş bir klasöre devam etmez).
// - Denetim servisi (isteğe bağlı): tur düzeyinde "guard" (ağ geçidine kayıtlı servis adı) ve "guardRecordDir" (servisin
//   kayıt klasörü; isteğe bağlı "guardRecordOwner": kaydın sahibi olan servis hesabının kullanıcı kimliği), koşu düzeyinde "guardRules" (o koşunun kural dosyası) run.cjs'in --guard seçeneklerine geçer. Üçü
//   birlikte verilir: bir tur ya bütün koşularıyla servislidir ya da hiç değildir. Kural dosyalarının içeriği de planın
//   parçasıdır: özetleri tur başlarken sabitlenir; dosya sonradan değişirse tur sürmez. Kaydı bu betik okumaz ve
//   puanlamaz (run.cjs sayıları deneme sonucuna yazar). Her koşunun doldurulmuş kuralının özeti (ruleSpecDigest) de
//   plandadır; servisin kayıt satırlarındaki özet onunla karşılaştırılır. --guard-pins, servisin sabitlenmiş kural
//   klasörüne (guard/pins.cjs) konacak dosyaları yeni bir klasöre yazar ve çıkar; hiçbir koşu çalıştırmaz. Dosyaları
//   servisin klasörüne kullanıcı yetkili bir komutla koyar.
// - Kısıtlı roller: kayıtta security, advisor ya da scene-author rolüyle onaylı bir Codex modelini bu betik
//   başlatmaz. model-guard bu modelleri komut metnindeki adlarından tanır; manifest dosyasını görmez.
// Ayrıntılar: claude/models/README.md, "Ölçüm turu"
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const run = require('./run.cjs');
const guardAttach = require('./guard-attach.cjs');
const { PINS_MAX } = require('./guard/pins.cjs');

const RUN = path.join(__dirname, 'run.cjs');
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PROVIDERS = ['codex', 'claude'];
const STOPPED_EXIT = run.STOPPED_EXIT;
// Okunan dosyaların üst sınırları: manifest küçük bir ayar dosyasıdır; özet (summary.json) aday metni taşır.
const MANIFEST_MAX = 1024 * 1024;
const LOG_MAX = 16 * 1024 * 1024;
// model-guard'ın tek bir komut kalıbına bağladığı Codex rolleri (claude/models/README.md, "Bilinen sınırlar").
const RESTRICTED_ROLES = ['security', 'advisor', 'scene-author'];
const SUMMARY_MAX = 256 * 1024 * 1024;
const PLAN_MAX = 64 * 1024 * 1024;

// Yalnızca round.test.cjs içindir (süreç içi nesne; ortam değişkeni ya da manifest alanıyla verilemez):
// runner: run.cjs yerine başlatılacak betik (sahte araçlarla gerçek run.cjs'i çalıştırır); today: günün tarihi.
const testHooks = {};
const today = () => testHooks.today || new Date().toISOString().slice(0, 10);

// Manifest alanları. Tur düzeyi: bütün koşularda ortak. Koşu düzeyi: modele özgü.
const ROUND_KEYS = ['name', 'tasks', 'results', 'split', 'repeats', 'backend', 'untrusted', 'openshellImage', 'openshellDistro', 'guard', 'guardRecordDir', 'guardRecordOwner', 'runs'];
const RUN_KEYS = ['model', 'effort', 'tier', 'cyber', 'task', 'openshellProvider', 'openshellCodexHome', 'codexWindowsSandbox', 'codexAuthStore', 'guardRules', 'reuse'];
// Dosya yolu taşıyan koşu alanları (göreli yol manifest dosyasının klasörüne göre çözülür).
const RUN_PATHS = new Set(['openshellCodexHome', 'guardRules']);
const RUN_FLAGS = { tier: '--tier', cyber: '--cyber-access-program', task: '--task', openshellProvider: '--openshell-provider',
  openshellCodexHome: '--openshell-codex-home', codexWindowsSandbox: '--codex-windows-sandbox', codexAuthStore: '--codex-auth-store', guardRules: '--guard-rules' };

const isObject = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v, what) => { if (typeof v !== 'string' || !v || v.startsWith('-') || /[\0\r\n]/.test(v)) throw new Error(`${what}: boş olmayan, '-' ile başlamayan tek satırlık bir metin olmalı`); return v; };

function parseArgs(argv) {
  const a = { dryRun: false, resume: [], pins: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--dry-run') a.dryRun = true;
    else if (k === '--manifest') a.manifest = argv[++i];
    else if (k === '--guard-pins') { a.pins = argv[++i]; if (typeof a.pins !== 'string' || !a.pins) throw new Error('--guard-pins <yeni klasör>'); }
    else if (k === '--resume-provider') {
      const v = argv[++i];
      if (!PROVIDERS.includes(v)) throw new Error('--resume-provider: codex|claude');
      if (!a.resume.includes(v)) a.resume.push(v);
    } else throw new Error(`bilinmeyen argüman: ${k}`);
  }
  if (typeof a.manifest !== 'string' || !a.manifest) throw new Error('--manifest <tur.json> gerekir');
  if (a.pins !== null && (a.dryRun || a.resume.length)) throw new Error('--guard-pins tek başına verilir (--dry-run ve --resume-provider olmadan)');
  return a;
}

// Dosya sistemi hatası: ham mesaj mutlak yolu taşır; raporlara ve paylaşılan günlüklere girmesin diye yalnızca
// dosyanın adı (ya da ne olduğu) ve hata kodu yazılır.
const fsError = (what, e) => Object.assign(new Error(`${what}: ${e.code || 'dosya hatası'}`), { code: e.code });

function readCapped(file, max, what) {
  let st;
  try { st = fs.statSync(file); } catch (e) { throw fsError(what, e); }
  if (!st.isFile()) throw new Error(`${what}: normal bir dosya değil`);
  if (st.size > max) throw new Error(`${what}: çok büyük (${st.size} bayt)`);
  try { return fs.readFileSync(file); } catch (e) { throw fsError(what, e); }
}

// Kayıtta onaylı ve kısıtlı roldeki Codex modelinin rolü; değilse null.
function restrictedRole(registry, model) {
  const codex = isObject(registry) && isObject(registry.codex) ? registry.codex : {};
  const e = Object.prototype.hasOwnProperty.call(codex, model) ? codex[model] : null;
  return isObject(e) && e.status === 'approved' && RESTRICTED_ROLES.includes(e.role) ? e.role : null;
}

// Manifesti okur ve doğrular; her koşunun run.cjs argümanlarını kurar. Hiçbir koşu başlamadan önce bütün koşular
// run.cjs'in kendi argüman denetiminden (parseArgs) geçer: bozuk bir koşu, öncekiler kota harcadıktan sonra değil,
// en başta durdurur. Göreli yollar (tasks, results, reuse, openshellCodexHome, guardRecordDir, guardRules) manifest dosyasının klasörüne göre
// çözülür: tur hangi klasörden başlatılırsa başlatılsın aynı sonuç köküne ve aynı tur günlüğüne gider.
function loadManifest(file) {
  const raw = readCapped(file, MANIFEST_MAX, 'manifest');
  let m;
  try { m = JSON.parse(raw.toString('utf8')); } catch (e) { throw new Error(`manifest JSON olarak okunamadı (${e.message})`); }
  if (!isObject(m)) throw new Error('manifest bir JSON nesnesi olmalı');
  for (const k of Object.keys(m)) if (!ROUND_KEYS.includes(k)) throw new Error(`manifest: bilinmeyen alan "${k}"`);
  if (typeof m.name !== 'string' || !NAME_RE.test(m.name)) throw new Error('manifest.name: küçük harf, rakam ve . _ - içeren bir ad olmalı');
  const rel = (v, what) => path.resolve(path.dirname(file), str(v, what));
  const common = ['--tasks', rel(m.tasks, 'manifest.tasks'), '--results', rel(m.results, 'manifest.results')];
  if (m.split !== undefined) common.push('--split', str(m.split, 'manifest.split'));
  if (m.repeats !== undefined) {
    if (!Number.isInteger(m.repeats)) throw new Error('manifest.repeats: tam sayı olmalı');
    common.push('--repeats', String(m.repeats));
  }
  if (m.backend !== undefined) common.push('--backend', str(m.backend, 'manifest.backend'));
  if (m.openshellImage !== undefined) common.push('--openshell-image', str(m.openshellImage, 'manifest.openshellImage'));
  if (m.openshellDistro !== undefined) common.push('--openshell-distro', str(m.openshellDistro, 'manifest.openshellDistro'));
  if (m.untrusted !== undefined) {
    if (typeof m.untrusted !== 'boolean') throw new Error('manifest.untrusted: true ya da false olmalı');
    if (m.untrusted) common.push('--untrusted');
  }
  // Denetim servisi: ad ve kayıt klasörü turun bütün koşularında ortaktır; kural dosyası koşuya özgüdür (sağlayıcıya göre
  // değişir). Üçünün birlikte verilmesini run.cjs denetler: servisli bir turda kuralı olmayan koşu reddedilir.
  if (m.guard !== undefined) common.push('--guard', str(m.guard, 'manifest.guard'));
  if (m.guardRecordDir !== undefined) common.push('--guard-record-dir', rel(m.guardRecordDir, 'manifest.guardRecordDir'));
  // Kaydın sahibi olan servis hesabının kullanıcı kimliği (isteğe bağlı; run.cjs --guard-record-owner).
  if (m.guardRecordOwner !== undefined) {
    if (!Number.isSafeInteger(m.guardRecordOwner) || m.guardRecordOwner <= 0) throw new Error('manifest.guardRecordOwner: servisin hesabının kullanıcı kimliği (0\'dan büyük bir tam sayı) olmalı');
    common.push('--guard-record-owner', String(m.guardRecordOwner));
  }
  if (!Array.isArray(m.runs) || !m.runs.length) throw new Error('manifest.runs: en az bir koşu olmalı');
  if (m.runs.length > 64) throw new Error('manifest.runs: en çok 64 koşu');
  // Kayıt run.cjs'in okuduğu yerden okunur (hesabın gerçek ev klasörü); okunamazsa tur başlamaz. run.cjs'in hata
  // metni kaydın mutlak yolunu taşır; burada yol yazılmaz.
  let registry;
  try { registry = run.loadRegistry(); } catch { throw new Error('model kaydı (registry.json) okunamadı; kısıtlı rol denetimi yapılamaz, tur başlamaz'); }
  const runs = m.runs.map((r, i) => {
    const at = `manifest.runs[${i}]`;
    if (!isObject(r)) throw new Error(`${at}: bir JSON nesnesi olmalı`);
    for (const k of Object.keys(r)) if (!RUN_KEYS.includes(k)) throw new Error(`${at}: bilinmeyen alan "${k}"`);
    const argv = ['--model', str(r.model, `${at}.model`), '--effort', str(r.effort, `${at}.effort`)];
    for (const [k, flag] of Object.entries(RUN_FLAGS)) if (r[k] !== undefined) argv.push(flag, RUN_PATHS.has(k) ? rel(r[k], `${at}.${k}`) : str(r[k], `${at}.${k}`));
    argv.push(...common);
    let parsed;
    try { parsed = run.parseArgs(argv); } catch (e) { throw new Error(`${at}: ${e.message}`); }
    const reuse = r.reuse === undefined ? null : rel(r.reuse, `${at}.reuse`);
    // "reuse" modeli başlatmaz (yalnızca bitmiş bir sonuç klasörünü okur), bu yüzden kısıtlı rol ona engel değildir.
    const role = reuse ? null : restrictedRole(registry, parsed.model);
    if (role) throw new Error(`${at}: ${parsed.model} kayıtta ${role} rolünde; bu roldeki modelin ölçümünü tur betiği başlatmaz (model-guard manifest dosyasını görmez). Koşuyu kullanıcı run.cjs ile kendisi başlatır (--date ve --stop-on-unmeasured ile); bitmiş sonuç klasörü, planlanan denemelerin tamamını ve yalnızca onları taşıyorsa "reuse" ile gösterilebilir`);
    // Kural dosyası burada bir kez okunur ve doğrulanır (run.cjs'in okuyucusuyla); özeti planın parçası olur.
    // Doldurulmuş kuralın özeti dosyanın özetinden, modelden ve efordan türer (hepsi planda): plan özetine ayrıca girmez.
    let rulesDigest = null, ruleSpecDigest = null;
    if (parsed.guard !== undefined) { try { ({ digest: rulesDigest, specDigest: ruleSpecDigest } = run.guardFor(parsed).rules); } catch (e) { throw new Error(`${at}: ${e.message}`); } }
    return { index: i, argv, parsed, provider: parsed.provider, model: parsed.model, effort: parsed.effort, reuse, rulesDigest, ruleSpecDigest };
  });
  const results = runs[0].parsed.resultsDir;
  // Tur günlüğü ve kilit sonuç köküne yazılır: kökün yeri run.cjs'in kuralıyla, hiçbir şey yazılmadan önce denetlenir
  // (görev setinin kendisi ya da bir görev klasörünün içi olamaz; yoksa günlük görev setinin içerik özetini değiştirirdi).
  run.resultsLayout(runs[0].parsed.tasksDir, results);
  // Plan özeti: manifest dosyasının baytları; servisli turda her koşunun kural dosyasının özeti de eklenir (manifest
  // yalnızca dosyanın yolunu taşır; içeriği değişen bir kural başka bir plandır). Servissiz turun özeti eskisiyle aynıdır.
  const h = crypto.createHash('sha256').update(raw);
  const pinned = runs.filter(r => r.rulesDigest).map(r => [r.index, r.rulesDigest]);
  if (pinned.length) h.update('\0guard-rules\0' + JSON.stringify(pinned));
  return { name: m.name, results, runs, digest: h.digest('hex') };
}

// Koşunun kural dosyası plandaki dosya mı (yeniden okunur). Servissiz koşuda ve dosya aynıysa null. Neden metni dosyanın
// yolunu ve okuma hatasının metnini taşımaz (günlüğe ve rapora girer).
function rulesDrift(e) {
  if (!e.rulesDigest) return null;
  let now;
  try { now = guardAttach.loadRules(e.parsed.guardRules, { model: e.parsed.model, effort: e.parsed.effort }).digest; } catch { return 'kural dosyası artık okunamıyor ya da geçerli değil'; }
  return now === e.rulesDigest ? null : 'kural dosyası tur başladıktan sonra değişmiş';
}
// Sonuç klasörünün ortam kaydındaki kural özeti (run.cjs yazar: environment.openshell.guard.rulesDigest; spec true ise
// doldurulmuş kuralın özeti: ruleSpecDigest); yoksa undefined.
function usedRules(summary, spec = false) {
  const env = isObject(summary) ? summary.environment : null;
  const g = isObject(env) && isObject(env.openshell) ? env.openshell.guard : null;
  const k = spec ? 'ruleSpecDigest' : 'rulesDigest';
  return isObject(g) && typeof g[k] === 'string' ? g[k] : undefined;
}

// Sabitlenmiş kural dosyalarını yeni bir klasöre yazar (guard-attach.cjs pinEntry): servisli her koşu için bir dosya,
// aynı özetli koşular için tek dosya. Klasör var olmamalıdır (başka bir dosyanın üzerine yazılmaz). Dönen: liste.
// Yeniden kullanılan ("reuse") koşu çalışmaz: kuralı sabitlenmez (servisin kabul ettiği liste yalnızca çalışacak
// koşuların kurallarıdır). Bütün dosyalar önce bellekte üretilip denetlenir; biri üretilemezse klasör hiç açılmaz.
function writePins(m, dir) {
  const guarded = m.runs.filter(e => e.ruleSpecDigest && !e.reuse);
  if (!guarded.length) throw new Error('--guard-pins: turda denetim servisiyle çalışacak koşu yok (guard, guardRecordDir ve guardRules; reuse koşuları sayılmaz)');
  const out = [];
  const files = new Map();
  for (const e of guarded) {
    const pin = guardAttach.pinEntry(run.guardFor(e.parsed).rules.spec);
    if (pin.name !== e.ruleSpecDigest + '.json') throw new Error(`runs[${e.index}]: kural özeti plandakiyle aynı değil`);
    files.set(pin.name, pin.text);
    out.push({ index: e.index, model: e.model, effort: e.effort, ruleSpecDigest: e.ruleSpecDigest, file: pin.name });
  }
  if (files.size > PINS_MAX) throw new Error(`--guard-pins: ${files.size} ayrı kural; servis en çok ${PINS_MAX} sabitlenmiş kural yükler`);
  try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { throw fsError('--guard-pins klasörü (var olmamalı)', e); }
  for (const [name, text] of files) {
    try { fs.writeFileSync(path.join(dir, name), text, { mode: 0o644, flag: 'wx' }); } catch (err) { throw fsError('--guard-pins dosyası', err); }
  }
  return out;
}

// Tur günlüğü: yalnızca eklenir. Durum (sabit gün, manifest özeti, durmuş sağlayıcılar) bu dosyadan okunur.
const logFile = m => path.join(m.results, `round-${m.name}.jsonl`);
// Günlük dosyası düz bir dosya olmalıdır. Sonuç kökü, yazarı güvenilmeyen bir görev setinin yanında ya da içinde
// olabilir; orada önceden konmuş bir bağlantı (ya da özel dosya) üzerinden kök dışına yazılmaz ve okunmaz: önce
// lstat (bağlantı izlenmez; adlandırılmış boru açılmadan reddedilir), sonra bağlantı izlemeyen ve beklemeyen açış
// (destekleyen sistemlerde O_NOFOLLOW ve O_NONBLOCK: araya konan bir boru süreci bekletmez), sonra açılan tanıtıcının
// kendisinde denetim: düz dosya, tek adlı (başka bir dosyaya sabit bağlantı değil), lstat'ın gördüğü dosyanın aynısı
// (aygıt ve düğüm numarası; O_NOFOLLOW olmayan sistemde araya konan bir bağlantıyı da yakalar) ve boyut sınırı.
// Denetimden geçmeyen tanıtıcıya hiçbir şey yazılmaz ve ondan okunmaz. append: yoksa oluşturur (O_EXCL: araya giren
// bir bağlantı izlenmez). Okumada dosya yoksa null döner. Dönen: { fd, size }.
// İzinler (POSIX): günlük 0600 ile oluşturulur (süreç maskesi ne olursa olsun grup ve ötekiler yazamaz) ve var olan
// günlük bu hesaba ait değilse ya da grubun ya da ötekilerin yazabildiği izinlerle duruyorsa reddedilir: klasöre
// yazamayan biri de öyle bir dosyayı değiştirip durmuş bir sağlayıcıyı açılmış gösterebilirdi. Windows'ta bu denetim
// yoktur (izin bitleri ACL'i göstermez).
// Sınır: sonuç kökünün kendisi ya da üst klasörleri güvenilmeyen birinin yazabildiği bir yerdeyse klasör düzeyindeki
// değiştirmelere karşı koruma yoktur; sonuç kökünü yalnızca kendi hesabının yazabildiği bir yerde tut.
const LOG_MODE = 0o600;
const effectiveUid = () => (testHooks.euid !== undefined ? testHooks.euid : typeof process.geteuid === 'function' ? process.geteuid() : null);
function openLog(m, append) {
  const f = logFile(m), name = path.basename(f), C = fs.constants;
  const notPlain = () => new Error(`${name}: normal bir dosya değil (bağlantı, özel dosya ya da birden çok adı olan dosya); tur günlüğü sonuç kökünde düz bir dosya olmalı`);
  let st = null;
  try { st = fs.lstatSync(f, { bigint: true }); } catch (e) { if (e.code !== 'ENOENT') throw fsError(name, e); }
  if (st && (!st.isFile() || st.nlink !== 1n)) throw notPlain();
  if (!st && !append) return null;
  let fd;
  try {
    fd = fs.openSync(f, (append ? C.O_WRONLY | C.O_APPEND | (st ? 0 : C.O_CREAT | C.O_EXCL) : C.O_RDONLY) | (C.O_NOFOLLOW || 0) | (C.O_NONBLOCK || 0), LOG_MODE);
  } catch (e) { throw fsError(name, e); }
  try {
    const fst = fs.fstatSync(fd, { bigint: true });
    if (!fst.isFile() || fst.nlink !== 1n || (st && (fst.dev !== st.dev || fst.ino !== st.ino))) throw notPlain();
    const uid = effectiveUid();
    if (uid !== null && (fst.uid !== BigInt(uid) || (fst.mode & 0o022n) !== 0n)) {
      throw new Error(`${name}: başka bir hesaba ait ya da grubun ya da ötekilerin yazabildiği izinlerle duruyor; içeriğine güvenilmez. İçeriğini gözden geçirip izni yalnızca kendi hesabının yazabileceği hale getir (chmod 600) ya da yeni bir tur adıyla başla`);
    }
    if (fst.size > BigInt(LOG_MAX)) throw new Error(`${name}: çok büyük (${fst.size} bayt)`);
    return { fd, size: Number(fst.size) };
  } catch (e) { fs.closeSync(fd); throw e; }
}
function readLog(m) {
  const h = openLog(m, false);
  if (h === null) return [];
  let text;
  try { text = fs.readFileSync(h.fd, 'utf8'); } finally { fs.closeSync(h.fd); }
  return text.split('\n').filter(Boolean).map((line, i) => {
    try { const o = JSON.parse(line); if (isObject(o)) return o; } catch {}
    throw new Error(`${path.basename(logFile(m))}: ${i + 1}. satır okunamadı; tur günlüğü elle değiştirilmiş olabilir`);
  });
}
// Satır yazılmadan önce ölçülür: günlüğü boyut sınırının üstüne çıkaracak bir kayıt yazılmaz (yoksa günlük bir daha
// açılamaz ve tur sürdürülemezdi).
function appendLog(m, entry) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n';
  const h = openLog(m, true);
  try {
    if (h.size + Buffer.byteLength(line) > LOG_MAX) throw new Error(`${path.basename(logFile(m))}: dolu (${LOG_MAX} bayt sınırı); kayıt yazılmadı`);
    fs.writeSync(h.fd, line);
  } finally { fs.closeSync(h.fd); }
}

// Turun başlangıç kaydı; tur başlamadıysa null. Başlamış tur ancak aynı planla ve aynı çalıştırıcı commit'iyle sürer:
// run.cjs, ortamı (commit dahil) değişmiş bir sonuç klasörüne devam etmez; bunu hiçbir şey yazılmadan ve hiçbir
// sağlayıcı açılmadan önce söylemek, turun ortasında bitmiş bir koşunun hatasıyla durmasından iyidir.
function roundStart(m, events) {
  const first = events.find(e => e.event === 'round-start');
  if (!first) return null;
  if (first.manifest !== m.digest) throw new Error(`round-${m.name}: manifest${m.runs.some(r => r.rulesDigest) ? ' ya da bir denetim kural dosyası' : ''} tur başladıktan sonra değişmiş; plan ilk denemeden önce sabittir. Eski ${m.runs.some(r => r.rulesDigest) ? 'dosyaları' : 'manifesti'} geri koy ya da yeni bir tur adı ver`);
  run.checkDate(first.date);
  if (first.runner !== undefined) {
    const now = run.runnerCommit();
    const short = c => (typeof c === 'string' ? c.slice(0, 12) : 'bilinmiyor');
    if (first.runner !== now) throw new Error(`round-${m.name}: çalıştırıcının deposu tur başladığından beri başka bir commit'e geçmiş (başlangıç ${short(first.runner)}, şimdi ${short(now)}). run.cjs ortamı değişmiş bir sonuç klasörüne devam etmez: depoyu o commit'e döndür (tur boyunca ayrı bir çalışma kopyası kullan) ya da yeni bir tur adıyla başla`);
  }
  return first;
}

// Durmuş sağlayıcılar. Durum tek bir olaydan okunur: "done" dışında biten her koşu (run-end: "stopped" ya da
// "error") sağlayıcısını durdurur; "provider-resumed" onu açar. Hata da durdurur: durduktan sonra oturumu
// kapatamayan run.cjs 1 koduyla çıkar ("error"); o koşu da aslında durmuştur ve neden okunmadan yeniden başlamamalıdır. Sonu yazılmamış bir koşu (run-start var, run-end yok: tur süreci koşu sırasında ya da
// sonucu yazamadan öldü) da sağlayıcısını durdurur: koşunun nasıl bittiği bilinmez, durmuş olabilir. Böylece yarım
// kalan bir turdan sonra sağlayıcı, kullanıcı açıkça açmadan yeniden başlamaz.
function stoppedProviders(events) {
  const state = {};
  const open = new Map();
  for (const e of events) {
    if (!PROVIDERS.includes(e.provider)) continue;
    if (e.event === 'run-start') open.set(e.index, e);
    else if (e.event === 'run-end') {
      open.delete(e.index);
      if (e.status !== 'done') state[e.provider] = { index: e.index, reason: e.status === 'stopped' ? 'stopped' : 'error' };
    } else if (e.event === 'provider-resumed') {
      delete state[e.provider];
      for (const [i, s] of open) if (s.provider === e.provider) open.delete(i);
    }
  }
  for (const s of open.values()) if (!state[s.provider]) state[s.provider] = { index: s.index, reason: 'interrupted' };
  return state;
}

// Aynı turda aynı anda tek süreç (iki süreç aynı koşuyu başlatmasın). Süreç öldürülürse kilit kalır: başka bir tur
// süreci olmadığından emin olunca elle silinir.
function acquireLock(m) {
  const f = path.join(m.results, `round-${m.name}.lock`);
  try { fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' }); } catch (e) {
    if (e.code === 'EEXIST') throw new Error(`round-${m.name}: başka bir tur süreci çalışıyor ya da yarım kaldı (${path.basename(f)}); başka süreç olmadığından eminsen dosyayı sil`);
    throw fsError(path.basename(f), e);
  }
  return () => fs.rmSync(f, { force: true });
}

// run.cjs'i ayrı bir süreç olarak başlatır (kabuk yok; argümanlar dizi olarak verilir). capture: stdout okunur
// (--plan çıktısı); yoksa stdout atılır (run.cjs bütün özeti oraya yazar; özet zaten sonuç klasöründedir).
function runChild(argv, { capture = false } = {}) {
  const script = testHooks.runner || RUN;
  return spawnSync(process.execPath, [script, ...argv], { stdio: ['ignore', capture ? 'pipe' : 'ignore', 'inherit'],
    ...(capture ? { encoding: 'utf8', maxBuffer: PLAN_MAX } : {}) });
}

function readSummary(dir) {
  const f = path.join(dir, 'summary.json');
  let s, text;
  try { text = readCapped(f, SUMMARY_MAX, 'summary.json').toString('utf8'); } catch (e) { return { error: `summary.json okunamadı (${e.code || e.message})` }; }
  // JSON hatasının metni dosyadan bir parça taşır; günlüğe ve rapora girmesin.
  try { s = JSON.parse(text); } catch { return { error: 'summary.json geçerli JSON değil' }; }
  if (!isObject(s) || !Array.isArray(s.tasks) || !s.tasks.every(isObject)) return { error: 'summary.json beklenen biçimde değil' };
  return { summary: s };
}

const attemptKey = r => `${r.id}#${r.run || 1}`;
// Bir özetin sayıları. only: yalnızca bu görevin denemeleri (koşu --task ile tek görev seçtiyse; aynı günün klasöründe
// başka görevlerin sonuçları durabilir ve onlar bu koşunun işi değildir).
function counts(s, only, repeats) {
  const rows = only ? s.tasks.filter(r => r.id === only) : s.tasks;
  return { passed: rows.filter(r => r.pass === true).length, failed: rows.filter(r => r.pass === false).length,
    notMeasured: rows.filter(r => r.pass !== true && r.pass !== false).length, total: only ? repeats : wholeCount(s.total) };
}
// Özetteki sayı alanı günlüğe ve rapora yalnızca negatif olmayan bir tam sayıysa girer; başka her şey null olur
// (özet güvenilmeyen girdi olabilir: uzun bir dizge günlüğü doldururdu).
const wholeCount = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);

// Karşılaştırmada farklı olabilen iki ortam alanı (README "OpenShell arka ucu"): çalıştırıcının commit'i (kod özeti
// aynıyken) ve hesap izi. Kod özeti farklıysa environmentDiff runner.digest'i de döndürür; o kabul edilmez.
const REUSE_MAY_DIFFER = new Set(['runner.commit', 'openshell.account']);

// Eski bir sonuç klasörü bu koşunun yerine geçebilir mi? Geçemiyorsa nedeni döner. stored: klasörün summary.json'u;
// plan: aynı argümanlarla bugün alınan run.cjs --plan çıktısı. Kayıtlı özet güvenilmeyen girdidir (aday metni taşır,
// 256 MiB'a kadar olabilir): neden metni kısaltılır (günlüğe ve rapora girer), denetimler satır sayısıyla doğrusal
// çalışır ve kayıtlı bir değerin tamamı hiçbir zaman dizgeye çevrilmez ya da sıralanmaz.
const PROBLEM_MAX = 400;
const SHOWN_MAX = 80;
// Ortam kaydı (environment) birkaç yüz karakterlik sabit bir yapıdır; bu sınırların üstündeki kayıt karşılaştırılmadan
// reddedilir (run.environmentDiff değerleri anahtarlarını sıralayarak dizgeye çevirir).
const ENV_UNITS_MAX = 64 * 1024;
const ENV_DEPTH_MAX = 16;
const clip = (s, max) => (s.length > max ? `${s.slice(0, max)}…` : s);
// Kayıtlı bir değerin neden metnindeki gösterimi: dizgenin yalnızca başı; nesne ve dizi içerikleriyle gösterilmez.
function shown(v) {
  if (typeof v === 'string') return v.length > SHOWN_MAX ? `${JSON.stringify(v.slice(0, SHOWN_MAX))}…` : JSON.stringify(v);
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return Array.isArray(v) ? 'bir dizi' : 'bir nesne';
}
// Değer kaba ölçüyle (düğüm sayısı + anahtar ve dizge uzunlukları) maxUnits'i aşıyor ya da maxDepth'ten derin mi?
// Sınır aşılır aşılmaz durur: yaptığı iş değerin büyüklüğüyle değil sınırla orantılıdır. Özyineleme yoktur.
function oversized(value, maxUnits, maxDepth) {
  let units = 0;
  const stack = [[value, 0]];
  while (stack.length) {
    const [v, depth] = stack.pop();
    units += 1;
    if (typeof v === 'string') units += v.length;
    else if (v && typeof v === 'object') {
      if (depth >= maxDepth) return true;
      if (Array.isArray(v)) {
        units += v.length;
        if (units > maxUnits) return true;
        for (const x of v) stack.push([x, depth + 1]);
      } else {
        for (const k in v) {
          units += 1 + k.length;
          if (units > maxUnits) return true;
          stack.push([v[k], depth + 1]);
        }
      }
    }
    if (units > maxUnits) return true;
  }
  return false;
}
function reuseProblem(stored, plan) {
  const problem = reuseProblemFull(stored, plan);
  return problem === null ? null : clip(problem, PROBLEM_MAX);
}
function reuseProblemFull(stored, plan) {
  const list = keys => `${keys.slice(0, 5).map(k => clip(k, 60)).join(', ')}${keys.length > 5 ? ` (+${keys.length - 5})` : ''}`;
  const same = (a, b) => (a === undefined ? null : a) === (b === undefined ? null : b);
  for (const [k, pk] of [['model', 'model'], ['effort', 'effort'], ['tier', 'tier'], ['cyberAccessProgram', 'cyberAccessProgram'], ['split', 'split']]) {
    if (!same(stored[k], plan[pk])) return `${k} farklı (kayıtlı ${shown(stored[k])}, istenen ${shown(plan[pk])})`;
  }
  if ((stored.repeats === undefined ? 1 : stored.repeats) !== plan.repeats) return `tekrar sayısı farklı (kayıtlı ${shown(stored.repeats === undefined ? 1 : stored.repeats)}, istenen ${plan.repeats})`;
  if (!isObject(stored.environment)) return 'kayıtlı sonuçta ortam bilgisi (environment) yok';
  if (oversized(stored.environment, ENV_UNITS_MAX, ENV_DEPTH_MAX)) return 'kayıtlı sonuçtaki ortam bilgisi (environment) beklenenden büyük ya da derin; karşılaştırılmadı';
  const diff = run.environmentDiff(stored.environment, plan.environment).filter(k => !REUSE_MAY_DIFFER.has(k));
  if (diff.length) return `ortam farklı: ${list(diff)}`;
  // Kayıtlı satırlar anahtara çevrilmeden önce denetlenir: kimlik bir dizge, tekrar numarası yok (eski kayıt: 1. deneme)
  // ya da 1..repeats arasında bir tam sayı olmalıdır (0 ya da null "1. deneme" yerine geçmesin). Planlanan en uzun
  // anahtardan uzun bir kimlik planda olamaz: anahtarı kurulmadan ve hiçbir kümeye girmeden reddedilir, böylece iş
  // kimliğin uzunluğuna bağlı olmaz (plan güvenilir girdidir: run.cjs --plan çıktısı).
  const idMax = plan.attempts.reduce((n, k) => Math.max(n, String(k).length), 0);
  const keys = [];
  for (const r of stored.tasks) {
    if (typeof r.id !== 'string' || !(r.run === undefined || (Number.isSafeInteger(r.run) && r.run >= 1 && r.run <= plan.repeats))) return 'summary.json beklenen biçimde değil (deneme kimliği ya da tekrar numarası)';
    if (r.id.length > idMax) return `planda olmayan deneme: ${clip(r.id, 60)}`;
    keys.push(attemptKey(r));
  }
  const seenKeys = new Set(), dup = new Set();
  for (const k of keys) (seenKeys.has(k) ? dup : seenKeys).add(k);
  if (dup.size) return `yinelenen deneme: ${list([...dup])}`;
  const want = new Set(plan.attempts);
  const measured = new Set(stored.tasks.filter(r => r.pass === true || r.pass === false).map(attemptKey));
  const missing = [...want].filter(k => !measured.has(k));
  if (missing.length) return `ölçülmemiş ya da eksik deneme: ${list(missing)}`;
  const extra = keys.filter(k => !want.has(k));
  if (extra.length) return `planda olmayan deneme: ${list(extra)}`;
  const tv = isObject(stored.taskVersions) ? stored.taskVersions : {};
  for (const [id, v] of Object.entries(plan.taskVersions || {})) {
    const o = tv[id];
    if (!o || !same(o.version, v.version) || !same(o.split, v.split)) return `${id}: görev sürümü ya da bölümü farklı`;
  }
  // Buraya gelen özet tam olarak planlanan denemeleri taşır. "total" varsa bir tam sayı olmalı ve bu sayıdan küçük
  // olamaz. Büyük olabilir: run.cjs toplamı, özeti yazan koşunun planıyla birlikte sayar (summaryTotal), bu yüzden
  // yarım kalmış daha geniş bir koşunun klasörü, tek görevi tam ölçülmüşken daha büyük bir toplam taşır. Günlüğe ve
  // rapora giren sayılar bu alandan değil, denetlenen denemelerden gelir (checkReuse).
  if (stored.total !== undefined && !(Number.isSafeInteger(stored.total) && stored.total >= want.size)) return `toplam deneme sayısı (total) özetin denemeleriyle uyuşmuyor (kayıtlı ${shown(stored.total)}, en az ${want.size} olmalı)`;
  return null;
}

function checkReuse(entry) {
  const got = readSummary(entry.reuse);
  if (got.error) return { problem: got.error };
  // Denetim servisli koşu: eski sonuç, tur planına sabitlenen kural dosyasıyla yazılmış olmalıdır. Aşağıdaki ortam
  // karşılaştırması bunu tek başına göstermez: plan süreci kural dosyasını kendisi okur, dosya o anda başka bir içerik
  // taşıyorsa (rulesDrift denetiminden sonra değişmişse) o içerikle yazılmış bir sonuç "aynı ortam" görünür.
  if (entry.rulesDigest && (usedRules(got.summary) !== entry.rulesDigest || usedRules(got.summary, true) !== entry.ruleSpecDigest)) return { problem: 'eski sonuç plandaki denetim kuralıyla yazılmamış' };
  const r = runChild([...entry.argv, '--plan'], { capture: true });
  if (r.error || r.status !== 0) return { problem: `bugünkü ortam okunamadı (run.cjs --plan, çıkış ${r.error ? r.error.code || r.error.message : r.status})` };
  let plan;
  try { plan = JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { plan = null; }
  if (!isObject(plan) || plan.plan !== true || !isObject(plan.environment) || !Array.isArray(plan.attempts)) return { problem: 'run.cjs --plan çıktısı okunamadı' };
  const problem = reuseProblem(got.summary, plan);
  if (problem) return { problem };
  // Sayılar özetin kendi alanlarından değil, az önce denetlenen denemelerden gelir (özet tam olarak planı taşıyor).
  const passed = got.summary.tasks.filter(r => r.pass === true).length;
  return { counts: { passed, failed: got.summary.tasks.length - passed, notMeasured: 0, total: got.summary.tasks.length },
    differs: run.environmentDiff(got.summary.environment, plan.environment) };
}

function main(argv) {
  const a = parseArgs(argv);
  const m = loadManifest(path.resolve(a.manifest));
  // Aynı sonuç klasörüne yazacak iki koşu olamaz (klasör adı model, efor, cyber programı, bölüm ve arka uçtan gelir).
  const seen = new Map();
  for (const e of m.runs) {
    const key = run.resultDirName(e.parsed, '');
    if (seen.has(key)) throw new Error(`manifest.runs[${e.index}]: runs[${seen.get(key)}] ile aynı sonuç klasörüne yazardı (aynı model, efor, program ve bölüm)`);
    seen.set(key, e.index);
  }
  if (a.pins !== null) {
    // Tur başladıysa plan değişmemiş olmalı (dry-run gibi): değişmiş bir planın kuralları sabitlenmesin.
    roundStart(m, readLog(m));
    const pins = writePins(m, path.resolve(a.pins));
    console.log(JSON.stringify({ round: m.name, guardPins: pins }, null, 2));
    return 0;
  }
  if (a.dryRun) {
    // Hiçbir şey yazmaz; günlük yalnızca okunur: tur başladıysa gün ondan gelir ve değişmiş bir plan burada da reddedilir.
    const first = roundStart(m, readLog(m));
    const date = first ? first.date : today();
    const plan = m.runs.map(e => ({ index: e.index, model: e.model, effort: e.effort, provider: e.provider, ...(e.ruleSpecDigest ? { ruleSpecDigest: e.ruleSpecDigest } : {}),
      ...(e.reuse ? { reuse: path.basename(e.reuse) } : { dir: run.resultDirName(e.parsed, date) }) }));
    console.log(JSON.stringify({ round: m.name, dryRun: true, date, started: Boolean(first), runs: plan }, null, 2));
    return 0;
  }
  try { fs.mkdirSync(m.results, { recursive: true }); } catch (e) { throw fsError('sonuç kökü', e); }
  const release = acquireLock(m);
  try {
    let events = readLog(m);
    const first = roundStart(m, events);
    const date = first ? first.date : today();
    if (!first) appendLog(m, { event: 'round-start', round: m.name, manifest: m.digest, date, runs: m.runs.length, runner: run.runnerCommit() });
    for (const p of a.resume) {
      if (stoppedProviders(events)[p]) appendLog(m, { event: 'provider-resumed', provider: p });
    }
    events = readLog(m);
    const stopped = stoppedProviders(events);
    // Her koşunun günlükteki son bitişi: durmuş sağlayıcının bitmiş koşusu raporda bitmiş görünür.
    // Bitişten sonra yeniden başlamış ve sonu yazılmamış koşu bitmiş sayılmaz (yeni başlangıç eski bitişi siler).
    const ended = new Map();
    for (const ev of events) {
      if (ev.event === 'run-end') ended.set(ev.index, ev);
      else if (ev.event === 'run-start') ended.delete(ev.index);
    }
    const report = [];
    let failed = null;
    for (const e of m.runs) {
      const base = { index: e.index, model: e.model, effort: e.effort, provider: e.provider };
      // Kural dosyası bu çağrı sürerken de değişmiş olabilir (plan tur başında sabitlendi): değiştiyse koşu başlamaz ve
      // eski sonuç yeniden kullanılmaz. Durmuş sağlayıcının bekleyen koşusunda da bakılır: sürdürülmeden önce görülsün.
      const drift = rulesDrift(e);
      if (drift) {
        appendLog(m, { event: 'guard-rules-changed', ...base, problem: drift });
        report.push({ ...base, status: 'guard-rules-changed', problem: drift });
        failed = `runs[${e.index}] (${e.model}): ${drift}; tur durdu. Eski dosyayı geri koy ya da yeni bir tur adı ver`;
        break;
      }
      if (e.reuse) {
        const c = checkReuse(e);
        if (c.problem) {
          appendLog(m, { event: 'reuse-refused', ...base, problem: c.problem });
          report.push({ ...base, status: 'reuse-refused', problem: c.problem });
          failed = `runs[${e.index}] (${e.model}): eski sonuç yeniden kullanılamaz: ${c.problem}`;
          break;
        }
        appendLog(m, { event: 'reuse', ...base, dir: path.basename(e.reuse), differs: c.differs, ...c.counts });
        report.push({ ...base, status: 'reused', dir: path.basename(e.reuse), differs: c.differs, ...c.counts });
        continue;
      }
      const dir = path.join(m.results, run.resultDirName(e.parsed, date));
      // Rapor ve günlük yalnızca klasör adını taşır (yerel yol yazılmaz; run.cjs'in özetleriyle aynı kural).
      const name = path.basename(dir);
      if (stopped[e.provider]) {
        const end = ended.get(e.index);
        if (end && end.status === 'done') {
          report.push({ ...base, status: 'done', dir: name, passed: end.passed, failed: end.failed, notMeasured: end.notMeasured, total: end.total });
          continue;
        }
        const why = { interrupted: 'koşusu yarım kaldı (tur süreci kesildi)', error: 'koşusu hatayla bitti' }[stopped[e.provider].reason] || 'durdu';
        report.push({ ...base, status: 'waiting', reason: `${e.provider} ${why} (runs[${stopped[e.provider].index}]); neden okunup giderilince --resume-provider ${e.provider}` });
        continue;
      }
      appendLog(m, { event: 'run-start', ...base, dir: name });
      const r = runChild([...e.argv, '--date', date, '--stop-on-unmeasured']);
      const code = r.error ? null : r.status;
      const got = readSummary(dir);
      const c = got.summary ? counts(got.summary, e.parsed.task, e.parsed.repeats) : {};
      // Servisli koşunun sonuç klasörü plandaki kuralla yazılmış olmalı: denetimle koşunun kendi okuması arasında dosya
      // değiştiyse koşu başka bir kuralla ölçülmüştür ve bitmiş sayılmaz.
      const otherRules = Boolean(e.rulesDigest) && Boolean(got.summary) && (usedRules(got.summary) !== e.rulesDigest || usedRules(got.summary, true) !== e.ruleSpecDigest);
      if (code === 0 && got.summary && !otherRules && c.notMeasured === 0 && c.passed + c.failed === c.total) {
        appendLog(m, { event: 'run-end', ...base, exit: code, status: 'done', ...c });
        report.push({ ...base, status: 'done', dir: name, ...c });
      } else if (code === STOPPED_EXIT && !otherRules) {
        appendLog(m, { event: 'run-end', ...base, exit: code, status: 'stopped', ...c });
        stopped[e.provider] = { index: e.index, reason: 'stopped' };
        report.push({ ...base, status: 'stopped', dir: name, ...c });
      } else {
        const why = r.error ? `başlatılamadı (${r.error.code || r.error.message})` : otherRules ? 'sonuç klasörünün ortam kaydı plandaki denetim kuralını taşımıyor' : code === 0 ? `çıkış 0 ama özet tamam değil (${got.error || JSON.stringify(c)})` : `çıkış ${code}${r.signal ? ` (${r.signal})` : ''}`;
        appendLog(m, { event: 'run-end', ...base, exit: code, status: 'error', ...c });
        report.push({ ...base, status: 'error', dir: name, ...c });
        failed = `runs[${e.index}] (${e.model}): run.cjs ${why}; tur durdu`;
        break;
      }
    }
    const waiting = report.filter(x => x.status === 'waiting' || x.status === 'stopped').length;
    const status = failed ? 'error' : waiting || report.length < m.runs.length ? 'stopped' : 'done';
    appendLog(m, { event: 'round-end', status });
    console.log(JSON.stringify({ round: m.name, date, status, runs: report, ...(failed ? { error: failed } : {}) }, null, 2));
    if (failed) { console.error(`model-eval round: ${failed}`); return 1; }
    if (status === 'stopped') {
      console.error(`model-eval round: durdu. Durmuş sağlayıcı: ${Object.keys(stopped).join(', ')}. Nedeni sonuç klasöründeki summary.json ve .stderr.txt dosyalarından oku; giderilince aynı komutu --resume-provider <sağlayıcı> ile yeniden çalıştır.`);
      return STOPPED_EXIT;
    }
    return 0;
  } finally {
    release();
  }
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`model-eval round: ${e.message}`); process.exitCode = 1; }
} else {
  module.exports = { main, parseArgs, loadManifest, rulesDrift, usedRules, reuseProblem, counts, oversized, stoppedProviders, restrictedRole, readLog, logFile, testHooks, STOPPED_EXIT, REUSE_MAY_DIFFER, RESTRICTED_ROLES, LOG_MAX, PROBLEM_MAX, ENV_UNITS_MAX, ENV_DEPTH_MAX, LOG_MODE };
}
