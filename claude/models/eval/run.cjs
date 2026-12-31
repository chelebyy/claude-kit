#!/usr/bin/env node
// Model değerlendirme çalıştırıcısı. Yalnızca yeni bir model geldiğinde elle çalıştırılır.
// Kullanım:
//   node claude/models/eval/run.cjs --model <slug> --effort <efor> --tier <fast|default>
//     [--cyber-access-program <standard|daybreak_blue|daybreak_red>] [--task <id>] [--split <dev|frozen>]
//     [--repeats <1-10>] [--tasks <görev-klasörü>] [--results <sonuç-klasörü>] [--dry-run] [--untrusted]
//     [--date <YYYY-AA-GG>] [--stop-on-unmeasured] [--plan]
//     [--backend <windows|openshell>]  openshell: --openshell-image <imaj> --openshell-codex-home <klasör; yalnızca Codex adayı>
//       [--openshell-distro <WSL dağıtımı, varsayılan Ubuntu; yalnızca Windows>]
//       [--openshell-provider <sağlayıcı, varsayılan Codex adayında codex-eval, Claude adayında claude-eval>]
//       [--guard <gateway'e kayıtlı denetim servisinin adı> --guard-rules <kural dosyası> --guard-record-dir <servisin
//        kayıt klasörü>; yalnızca Linux, üçü birlikte]
// --guard: aday sandbox'ına denetim servisini (eval/guard/) bağlar ve her denemenin istek kaydından sayıları sonuca
// yazar (requestRecord). Varsayılan kapalıdır; verilmezse hiçbir şey değişmez. Çalıştırıcı servisi başlatmaz ve
// gateway'e kaydetmez (README "Denetim servisi"). Kayıt hiçbir denemenin sonucunu değiştirmez.
// --date: sonuç klasörünün adındaki gün (varsayılan bugün, UTC). Başka bir gün süren bir çalıştırma, başladığı günün
// klasörüne bununla devam eder; ortam ve görev sürümü denetimleri aynen uygulanır. Gelecek bir gün reddedilir.
// --stop-on-unmeasured: bir deneme "ölçülmedi" bitince sıradaki denemeye geçmez, 3 koduyla çıkar (kota koruması:
// kullanım sınırı ya da ortam arızası sürerken kalan denemeler haklarını harcamasın). Çıktı metnine bakmaz ve hiçbir
// denemeye hak kazandırmaz.
// --plan: hiçbir deneme çalıştırmaz ve sonuç klasörü açmaz; ortam kaydını ve planlanan denemeleri JSON olarak yazar
// (round.cjs eski bir sonucun bugünkü ortamla aynı olduğunu bununla denetler).
// --tasks: depo dışındaki (ör. özel) bir görev seti; verilirse sonuçlar varsayılan olarak onun yanındaki results/
// klasörüne yazılır, böylece özel görevlerin cevapları açık depoya girmez.
// Her görev için: fixture geçici bir klasöre kopyalanır, Codex
// `codex exec` ile çalıştırılır, ardından kontroller yapılır. Sonuç results/ altına yazılır.
// Ayrıntılar: claude/models/README.md
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { taskStats } = require('./stats.cjs');
const { OpenShellSession, SB_WORK, LAST_MESSAGE } = require('./openshell.cjs');
const guardAttach = require('./guard-attach.cjs');
const { SLUG_RE, answerStem, ATTEMPT_FILE_EXTS, SET_ASIDE_TAGS, stemProblem } = require('./stems.cjs');

const ROOT = __dirname;
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const TIERS = new Set(['fast', 'default']);
const SANDBOXES = new Set(['read-only', 'workspace-write']);
// codex exec --cyber-access-program değerleri (codex exec --help); Daybreak modelleri bunu ister.
const CYBER_PROGRAMS = new Set(['standard', 'daybreak_blue', 'daybreak_red']);
const IS_WIN = process.platform === 'win32';
const CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
// Görev setinin bölümleri: dev (ayar ve deneme; ölçüm sonucuna göre değiştirilebilir) ve frozen (karar seti;
// rubrik ve kontroller ilk ölçümden önce commit'lenir, sonra yalnızca yeni bir version ile değişir).
const SPLITS = new Set(['dev', 'frozen']);
// Arka uç: windows (bugünkü yol: Codex'in kendi sandbox'ı; Linux'ta da bu adla) ya da openshell (aday ve kontrol
// OpenShell sandbox'larında: Windows'ta WSL2'deki, Linux'ta aynı makinedeki; README "OpenShell arka ucu").
const BACKENDS = new Set(['windows', 'openshell']);
const OPENSHELL_FLAGS = { '--backend': 'backend', '--openshell-distro': 'openshellDistro', '--openshell-image': 'openshellImage',
  '--openshell-provider': 'openshellProvider', '--openshell-codex-home': 'openshellCodexHome',
  '--guard': 'guard', '--guard-rules': 'guardRules', '--guard-record-dir': 'guardRecordDir' };
const GUARD_KEYS = ['guard', 'guardRules', 'guardRecordDir'];
const IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/;

function parseArgs(argv) {
  const a = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--dry-run') a.dryRun = true;
    else if (k === '--untrusted') a.untrusted = true;
    else if (k === '--stop-on-unmeasured') a.stopOnUnmeasured = true;
    else if (k === '--plan') a.plan = true;
    else if (k === '--date') {
      a.date = argv[++i];
      if (a.date === undefined) throw new Error('--date: YYYY-AA-GG biçiminde bir gün ister');
    }
    else if (['--model', '--effort', '--tier', '--task'].includes(k)) a[k.slice(2)] = argv[++i];
    else if (k === '--cyber-access-program') a.cyber = argv[++i];
    else if (k === '--split') a.split = argv[++i];
    else if (k === '--repeats') a.repeats = argv[++i];
    else if (k === '--tasks') a.tasksDir = argv[++i];
    else if (k === '--results') a.resultsDir = argv[++i];
    else if (k === '--codex-windows-sandbox' || k === '--codex-auth-store') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${k} bir değer ister`);
      a[k === '--codex-auth-store' ? 'codexAuthStore' : 'codexWindowsSandbox'] = v;
    }
    else if (Object.prototype.hasOwnProperty.call(OPENSHELL_FLAGS, k)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${k} bir değer ister`);
      a[OPENSHELL_FLAGS[k]] = v;
    }
    else throw new Error(`bilinmeyen argüman: ${k}`);
  }
  if (a.split !== undefined && !SPLITS.has(a.split)) throw new Error('--split: dev|frozen');
  if (a.date !== undefined) checkDate(a.date);
  if (a.plan && a.dryRun) throw new Error('--plan ile --dry-run birlikte kullanılmaz');
  for (const k of ['tasksDir', 'resultsDir']) {
    if (a[k] === undefined) continue;
    if (typeof a[k] !== 'string' || !a[k] || !fs.existsSync(a[k]) || !fs.statSync(a[k]).isDirectory()) throw new Error(`--${k === 'tasksDir' ? 'tasks' : 'results'} var olan bir klasör olmalı`);
    a[k] = fs.realpathSync(a[k]);
  }
  if (a.repeats === undefined) a.repeats = 1;
  else if (!/^(10|[1-9])$/.test(a.repeats)) throw new Error('--repeats: 1-10 arası bir tam sayı');
  else a.repeats = Number(a.repeats);
  if (!a.model || !SLUG_RE.test(a.model)) throw new Error('--model geçerli bir slug olmalı');
  // claude-* modelleri Claude Code CLI ile (claude -p) çalışır; katman ve cyber programı Codex'e özgüdür.
  a.provider = a.model.startsWith('claude-') ? 'claude' : 'codex';
  parseBackend(a);
  if (a.provider === 'claude') {
    if (!CLAUDE_EFFORTS.has(a.effort)) throw new Error('--effort (Claude): low|medium|high|xhigh|max');
    if (a.tier !== undefined || a.cyber !== undefined || a.codexWindowsSandbox !== undefined || a.codexAuthStore !== undefined) throw new Error('Claude modellerinde --tier, --cyber-access-program ve --codex-* seçenekleri kullanılmaz');
    if (a.task !== undefined && !SLUG_RE.test(a.task)) throw new Error('--task geçerli bir görev kimliği olmalı');
    return a;
  }
  if (!EFFORTS.has(a.effort)) throw new Error('--effort: low|medium|high|xhigh|max|ultra');
  if (!TIERS.has(a.tier)) throw new Error('--tier: fast|default (Astra her zaman default)');
  if (a.cyber !== undefined && !CYBER_PROGRAMS.has(a.cyber)) throw new Error('--cyber-access-program: standard|daybreak_blue|daybreak_red');
  // Daybreak modellerinin fast katmanı yok; cyber programı yalnızca default katmanla denenir.
  if (a.cyber !== undefined && a.tier !== 'default') throw new Error('--cyber-access-program yalnızca --tier default ile kullanılır');
  if (a.task !== undefined && !SLUG_RE.test(a.task)) throw new Error('--task geçerli bir görev kimliği olmalı');
  if (a.codexWindowsSandbox !== undefined && !WIN_SANDBOXES.includes(a.codexWindowsSandbox)) throw new Error('--codex-windows-sandbox: elevated|unelevated');
  if (a.codexAuthStore !== undefined && !AUTH_STORES.includes(a.codexAuthStore)) throw new Error('--codex-auth-store: file|keyring|auto|ephemeral');
  return a;
}

// Sonuç klasörünün adındaki gün (UTC). testHooks.today yalnızca testler içindir.
const today = () => testHooks.today || new Date().toISOString().slice(0, 10);
// --date: gerçek bir takvim günü olmalı ve bugünden sonra olamaz (bir çalıştırma ancak başlamış bir güne ait olabilir).
function checkDate(d) {
  const t = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00Z`) : null;
  if (!t || Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d) throw new Error('--date: YYYY-AA-GG biçiminde gerçek bir gün olmalı');
  if (d > today()) throw new Error('--date: gelecek bir gün olamaz');
}

// --backend ve --openshell-* seçenekleri. OpenShell arka ucu Codex ve Claude adaylarını çalıştırır; Windows'a
// özgü Codex seçenekleri (sandbox kipi, giriş deposu) orada kullanılmaz: aday sandbox içinde, yer tutucu giriş
// bilgisiyle çalışır. İmaj açıkça verilir (varsayılanı yok); Codex adayında hesap kimliğinin okunacağı klasör de.
// Claude adayında hesap kimliği yoktur: giriş belirtecini yalnızca gateway tutar, --openshell-codex-home reddedilir.
function parseBackend(a) {
  if (a.backend === undefined) a.backend = 'windows';
  else if (!BACKENDS.has(a.backend)) throw new Error('--backend: windows|openshell');
  const given = Object.values(OPENSHELL_FLAGS).filter(k => k !== 'backend' && a[k] !== undefined);
  const platform = testHooks.platform || process.platform;
  if (a.backend !== 'openshell') {
    if (given.length) throw new Error('--openshell-* ve --guard* seçenekleri yalnızca --backend openshell ile kullanılır');
    // Linux'ta Codex'in kendi sandbox'ı ev klasörüne yazmayı kısıtlar ama okumayı kısıtlamaz (ölçüldü 2026-12-16: aday
    // ~/.codex/auth.json, özel görev seti ve ~/.ssh okunabildi); modelin komutlarında ağ kapalıdır ama codex süreci API'ye bağlanır
    // ve modelin gördüğü her şey modele gider. Bu yüzden Linux'ta Codex
    // adayları yalnızca OpenShell'de çalışır. Claude adaylarının araçlarını Claude Code'un izin sistemi çalışma
    // klasörüyle sınırlar ve onlara kabuk verilmez (README "Bilinen sınırlar"); bu yol onlara açık kalır, ama kabuk
    // (test çalıştırma) yalnızca OpenShell arka ucunda verilir.
    if (platform === 'linux' && a.provider !== 'claude') {
      throw new Error('Linux\'ta Codex adayları yalnızca --backend openshell ile çalışır: Codex\'in kendi sandbox\'ı Linux\'ta okumayı kısıtlamaz (README "OpenShell arka ucu")');
    }
    return;
  }
  const isClaude = a.provider === 'claude';
  if (a.codexWindowsSandbox !== undefined || a.codexAuthStore !== undefined) {
    throw new Error('--codex-windows-sandbox ve --codex-auth-store --backend openshell ile kullanılmaz (aday sandbox içinde, yer tutucu giriş dosyasıyla çalışır)');
  }
  // Windows'ta OpenShell WSL'deki bir dağıtımda, Linux'ta aynı makinede çalışır; dağıtım seçeneği Linux'ta reddedilir
  // (sessizce yok sayılsa kullanıcı başka bir ortamda ölçtüğünü sanabilirdi).
  if (platform === 'linux') {
    if (a.openshellDistro !== undefined) throw new Error('--openshell-distro yalnızca Windows\'ta (WSL) kullanılır; Linux\'ta OpenShell aynı makinede çalışır');
    a.openshellDistro = null;
  } else if (platform === 'win32') {
    a.openshellDistro = a.openshellDistro || 'Ubuntu';
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(a.openshellDistro)) throw new Error('--openshell-distro geçerli bir WSL dağıtım adı olmalı');
  } else throw new Error('--backend openshell yalnızca Windows (WSL) ve Linux\'ta çalışır');
  a.openshellProvider = a.openshellProvider || (isClaude ? 'claude-eval' : 'codex-eval');
  if (!SLUG_RE.test(a.openshellProvider)) throw new Error('--openshell-provider geçerli bir sağlayıcı adı olmalı');
  if (typeof a.openshellImage !== 'string' || !IMAGE_RE.test(a.openshellImage)) throw new Error('--openshell-image <imaj> gerekir (ör. localhost/claude-kit-eval:2026-11-28)');
  // Denetim servisi (varsayılan kapalı): üç seçenek birlikte verilir. Kayıt klasörü çalıştırıcının dosya sisteminden
  // okunur, bu yüzden yalnızca Linux'ta (OpenShell ve servis aynı makinede). Kural dosyası guardFor'da okunur.
  const guardGiven = GUARD_KEYS.filter(k => a[k] !== undefined);
  if (guardGiven.length) {
    if (guardGiven.length !== GUARD_KEYS.length) throw new Error('--guard, --guard-rules ve --guard-record-dir birlikte verilir');
    if (platform !== 'linux') throw new Error('--guard yalnızca Linux\'ta kullanılır (denetim servisinin kayıt klasörü çalıştırıcıyla aynı makinede olmalı)');
    if (!guardAttach.NAME_RE.test(a.guard)) throw new Error('--guard gateway\'e kayıtlı bir servis adı olmalı (küçük harf, rakam, "-" ve "_")');
    const dirProblem = guardAttach.recordDirProblem(a.guardRecordDir);
    if (dirProblem) throw new Error('--guard-record-dir: ' + dirProblem);
  }
  if (isClaude) {
    if (a.openshellCodexHome !== undefined) throw new Error('--openshell-codex-home Claude adaylarında kullanılmaz (hesap kimliği yok; giriş belirtecini gateway tutar)');
    return;
  }
  if (typeof a.openshellCodexHome !== 'string' || !fs.existsSync(a.openshellCodexHome) || !fs.statSync(a.openshellCodexHome).isDirectory()) {
    throw new Error("--openshell-codex-home <klasör> gerekir: sağlayıcıyı oluşturan ayrı değerlendirme girişinin klasörü (hesap kimliği oradaki auth.json'dan okunur)");
  }
}

// Adayın ve kontrol süreçlerinin çıktısı adayın elindedir. spawnSync çıktıyı maxBuffer'a kadar belleğe alır (sınır
// stdout ile stderr'in toplamınadır; ölçüldü) ve aşılınca süreci durdurup ENOBUFS döndürür: bu süreçlerde sınır,
// okunacak en büyük geçerli çıktının üstüne çekilir (bayt; aşağıdaki karakter sınırlarının UTF-8 karşılığından
// büyük, kalan pay öteki akışa). Sınırı aşan çalıştırma hatayla bitmiş sayılır: adayda "son mesaj yok" ya da
// başarısızlık, kontrolde başarısızlık; süreç 0 ile çıkmış olsa da (durdurma sinyalinden önce bitebilir ya da
// sinyali karşılayabilir).
// - claude: sonuç nesnesi en çok CLAUDE_OUTPUT_MAX (8 MB) karakterdir; daha büyüğü zaten cevap sayılmaz.
// - codex: --json olay akışının bilinen bir üst sınırı yok (hiçbir sonuç klasörü onu saklamaz); sınır bu yüzden
//   geniş tutulur. Risk azalır, kapanmaz.
// - check: sonuç çerçevesi en çok RESULTS_MAX (16 MB) karakterdir.
const CAPTURE_MAX = Object.freeze({ claude: 32 * 1024 * 1024, codex: 64 * 1024 * 1024, check: 64 * 1024 * 1024 });

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, ...opts });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
}

// Çalıştırılabilir dosyaları ev klasöründen, mutlak yol olarak çözer. Windows'ta yalın bir ad
// önce o anki klasörde aranır; model çalışma klasörüne node.exe ya da başka bir .exe bırakabilir.
const exeCache = new Map();
function resolveExe(name) {
  if (exeCache.has(name)) return exeCache.get(name);
  const r = run(IS_WIN ? 'where' : 'which', [name], { cwd: os.homedir() });
  const hit = r.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    .find(l => path.isAbsolute(l) && (!IS_WIN || /\.(exe|cmd)$/i.test(l)));
  if (!hit) throw new Error(`${name} bulunamadı`);
  exeCache.set(name, hit);
  return hit;
}

// Windows'ta codex bir npm .cmd kısayoludur ve kabuksuz çalışmaz. Kabuk, boşluk içeren yolları
// bölerdi; bu yüzden kısayolun çağırdığı codex.js'i bulup doğrudan node ile çalıştırırız.
function codexCommand() {
  if (!IS_WIN) return { cmd: resolveExe('codex'), pre: [] };
  const js = path.join(path.dirname(resolveExe('codex.cmd')), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  if (!fs.existsSync(js)) throw new Error('codex.js bulunamadı');
  return { cmd: process.execPath, pre: [js] };
}

const testHooks = {};

// parseBackend'deki Linux kuralının başlatma anındaki ikinci kontrolü (ayrıştırmadan geçmeyen çağrılar için:
// dışa açık evaluate() ya da testHooks.platform'u değiştiren bir sarmalayıcı). Gerçek işletim sistemine bakar,
// testHooks.platform'a değil. Linux'ta Codex adayı ana makinede (OpenShell dışında) hiç başlatılmaz: çalıştırılacak
// komutun adına bakılmaz (bir kabuk ya da yorumlayıcı codex'i sarabilir). Tek istisna testlerin sahte codex'idir:
// tam olarak bu Node ile bu klasördeki fake-codex.test-helper.cjs; ikisi de ham metin olarak birebir aynı olmalı (Node'un
// seçenek sandığı bir argüman, ör. --require=…, gerçek yolu aynı çıksa da kabul edilmez) ve dosya var olmalı. İstisnayı kullanmak
// o dosyayı değiştirmeyi gerektirir; bu da çalıştırıcının kodunu değiştirmekle aynıdır. Aday ve görev yazarı
// testHooks'a ulaşamaz (süreç içi bir nesnedir; ortam değişkeni, seçenek ya da görev alanıyla verilmez).
const FAKE_CODEX = path.join(ROOT, 'fake-codex.test-helper.cjs');
function assertNoHostCodexOnLinux(cli, platform = process.platform) {
  if (platform !== 'linux') return;
  const pre = cli.pre || [];
  const isFake = cli.cmd === process.execPath && pre.length === 1 && pre[0] === FAKE_CODEX && fs.existsSync(FAKE_CODEX);
  if (!isFake) throw new Error('Linux\'ta Codex adayı ana makinede çalıştırılmaz: yalnızca --backend openshell (README "OpenShell arka ucu")');
}

// Klasördeki her girdiyi göreli yol → içerik özeti olarak çıkarır. Bağlantılar izlenmez;
// dosya ya da klasör olmayan her girdi (bağlantı, junction vb.) ve birden fazla adı olan dosya
// (sabit bağlantı: nlink > 1, başka bir yerdeki dosyayla aynı içerik) ayrı bir işaretle kaydedilir.
function snapshot(root) {
  const out = new Map();
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      const st = fs.lstatSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (st.isFile() && st.nlink <= 1) out.set(rel, crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'));
      else out.set(rel, 'non-regular-entry');
    }
  })(root);
  return out;
}

// resultsDirName: görev setinin doğrudan altındaki sonuç kökünün adı (resultsLayout); görev sayılmaz.
// Yazarı güvenilmeyen görev seti: görev yazarı başlatıcısının (author.cjs) özel kökünün altındaki her set ya da --untrusted.
// Yolu yazar değiştiremez (yazar yalnızca kendi çalışma klasörüne yazar). Böyle bir setin kontrolleri yalnızca OpenShell'de
// çalışır (Windows sandbox'ı okumayı ve ağı kısıtlamaz) ve eski biçimdeki check.command (görevin seçtiği bir program) yasaktır.
const PRIVATE_AUTHOR_DIR = 'model-eval-private';
function untrustedTaskSet(tasksRoot, home = os.homedir()) {
  const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const root = real(path.join(home, PRIVATE_AUTHOR_DIR));
  const r = path.relative(root, real(tasksRoot));
  // Yalnızca tam bir `..` bileşeni üst klasöre çıkar (`..pilot` kökün içindeki bir addır).
  const up = r === '..' || r.startsWith('..' + path.sep) || r.startsWith('../');
  return r === '' || (!up && !path.isAbsolute(r));
}
// Yazarı güvenilmeyen bir görev klasörünün tamamı, hiçbir dosyası okunmadan önce taranır: bağlantı, junction ya da sabit
// bağlantı (ör. ana makinedeki bir dosyaya bağlı prompt.md, istem olarak model sağlayıcısına giderdi) ve sınırları aşan ağaç
// (bellek ya da süre tüketimi) reddedilir. Görev kimliği sıkı biçimdedir (içeriksiz çıktıya metin taşımasın).
const UNTRUSTED_LIMITS = Object.freeze({ files: 5000, dirs: 2000, depth: 30, bytes: 64 * 1024 * 1024, fileBytes: 16 * 1024 * 1024 });
function untrustedTreeProblem(base) {
  let files = 0, dirs = 0, bytes = 0;
  // realDir: dir'in gerçek yolu. Alt klasörün gerçek yolu realDir + ad olmalı; değilse bağlantı ya da junction'dır. Kısa (8.3)
  // adlı bir kök (ör. C:\Users\RUNNER~1) de böylece yanlış alarm vermez: iki taraf aynı biçimde çözülür.
  const sameP = (a, b) => (IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
  const walk = (dir, depth, realDir) => {
    if (depth > UNTRUSTED_LIMITS.depth) return 'too deep';
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return 'unreadable (' + (e.code || e.message) + ')'; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      let st;
      try { st = fs.lstatSync(p); } catch (x) { return 'unreadable (' + (x.code || x.message) + ')'; }
      if (st.isSymbolicLink()) return 'link';
      if (st.isDirectory()) {
        if (++dirs > UNTRUSTED_LIMITS.dirs) return 'too many folders';
        let real;
        try { real = fs.realpathSync.native(p); } catch { return 'unresolvable folder'; }
        if (!sameP(real, path.join(realDir, e.name))) return 'junction';
        const w = walk(p, depth + 1, real);
        if (w) return w;
        continue;
      }
      if (!st.isFile() || st.nlink > 1) return 'not a regular file';
      if (++files > UNTRUSTED_LIMITS.files) return 'too many files';
      if (st.size > UNTRUSTED_LIMITS.fileBytes) return 'file too large';
      bytes += st.size;
      if (bytes > UNTRUSTED_LIMITS.bytes) return 'task too large';
    }
    return null;
  };
  let realBase;
  try { realBase = fs.realpathSync.native(base); } catch { return 'unresolvable folder'; }
  return walk(base, 0, realBase);
}
// Yazarı güvenilmeyen setin set geneli sınırları: kökteki girdi sayısı (görev klasörleri ve varsa sonuç klasörü) ve tek
// görevlik koşunun kimlik taramasında (splitTaskIds) okunan task.json dosyalarının toplam boyutu. Görev başına sınırlar
// (UNTRUSTED_LIMITS) görev sayısını sınırlamaz: sınırsız sayıda klasör, tek bir görevin koşusunu bile başlamadan
// takabilirdi.
const UNTRUSTED_SET_LIMITS = Object.freeze({ entries: 1000, taskJsonBytes: 64 * 1024 * 1024 });
// Yazarı güvenilmeyen setin içerik özeti (treeDigest) setin tamamını okur: tek görevlik koşuda taranmamış (untrustedTreeProblem
// yalnızca koşulan görevlere bakar) öteki klasörleri de. Bu yüzden özetin kendi set geneli sınırları vardır. Sayılar
// ölçülmüş bir setten değil, görev başına sınırlardan türetildi: dosya ve klasör sayısı sınırında yirmi, bayt sınırında
// on altı görevlik yer; tek dosya sınırı görev başına sınırla aynıdır; derinlik set kökünden sayıldığı için bir fazladır.
// pathBytes: bellekte tutulan göreli yolların toplam uzunluğu (UTF-8 bayt); çok sayıda çok uzun adlı boş dosya öteki
// sınırların hiçbirine takılmadan belleği ve sıralamayı tüketirdi.
const UNTRUSTED_DIGEST_LIMITS = Object.freeze({ files: 20 * UNTRUSTED_LIMITS.files, dirs: 20 * UNTRUSTED_LIMITS.dirs, depth: UNTRUSTED_LIMITS.depth + 1,
  bytes: 16 * UNTRUSTED_LIMITS.bytes, fileBytes: UNTRUSTED_LIMITS.fileBytes, pathBytes: 16 * 1024 * 1024 });
// Yazarı güvenilmeyen setin kök girdileri. Klasör akışla okunur: sınır aşılınca kalan girdiler belleğe alınmadan durulur.
// İleti yazarın metnini taşımaz.
function untrustedRootEntries(dir) {
  const d = fs.opendirSync(dir);
  const out = [];
  try {
    for (let e; (e = d.readSync()) !== null;) {
      if (out.length >= UNTRUSTED_SET_LIMITS.entries) throw new Error(`yazarı güvenilmeyen setin kökünde çok fazla girdi var (en çok ${UNTRUSTED_SET_LIMITS.entries})`);
      out.push(e);
    }
  } finally { d.closeSync(); }
  return out;
}
function loadTasks(only, split, tasksRoot = path.join(ROOT, 'tasks'), resultsDirName = null, { untrusted = false } = {}) {
  const dir = tasksRoot;
  // Yazarı güvenilmeyen setin kökünde yalnızca görev klasörleri (ve sonuç klasörü) olur: kökteki başka bir dosya ya da
  // bağlantı, görevler taranmadan okunurdu (ör. setin içerik özeti). Girdi sayısı sınırlıdır (untrustedRootEntries).
  if (untrusted) {
    for (const e of untrustedRootEntries(dir)) {
      const isRes = resultsDirName !== null && (IS_WIN ? e.name.toLowerCase() === resultsDirName.toLowerCase() : e.name === resultsDirName);
      if (isRes) continue;
      if (!e.isDirectory() || fs.lstatSync(path.join(dir, e.name)).isSymbolicLink()) throw new Error('yazarı güvenilmeyen setin kökünde görev klasörlerinden başka bir şey var');
    }
  }
  const isResults = n => resultsDirName !== null && (IS_WIN ? n.toLowerCase() === resultsDirName.toLowerCase() : n === resultsDirName);
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isDirectory() && !isResults(e.name) && (!only || e.name === only))
    .map(e => {
      const base = path.join(dir, e.name);
      if (untrusted) {
        if (!SLUG_RE.test(e.name)) throw new Error('yazarı güvenilmeyen sette görev klasörünün adı geçersiz');
        const tp = untrustedTreeProblem(base);
        if (tp) throw new Error(`${e.name}: yazarı güvenilmeyen görev reddedildi (${tp})`);
      }
      let task;
      try { task = JSON.parse(fs.readFileSync(path.join(base, 'task.json'), 'utf8')); } catch (x) { if (untrusted) throw new Error(`${e.name}: task.json okunamadı`); throw x; }
      if (untrusted) {
        // expect kalıpları yazarın düzenli ifadesidir ve ana makinede, süre sınırı olmadan cevaba uygulanırdı (geri izleme
        // ile kilitleme, hata mesajında kontrol karakteri): güvenilmeyen sette yasaktır; puan kör notlardan (claims) gelir.
        if (task.expect !== undefined) throw new Error(`${e.name}: yazarı güvenilmeyen sette expect kullanılmaz (puan claims ile)`);
        const ids = Array.isArray(task.claims) ? task.claims : [];
        if (!ids.every(x => typeof x === 'string' && SLUG_RE.test(x))) throw new Error(`${e.name}: claims kimlikleri kısa ve sade olmalı (a-z0-9._-)`);
      }
      if (task.id !== e.name) throw new Error(`${e.name}: task.json id klasör adıyla aynı olmalı`);
      if (!SANDBOXES.has(task.sandbox)) throw new Error(`${e.name}: sandbox read-only ya da workspace-write olmalı`);
      if (task.split !== undefined && !SPLITS.has(task.split)) throw new Error(`${e.name}: split dev ya da frozen olmalı`);
      if (task.version !== undefined && !(Number.isInteger(task.version) && task.version >= 1)) throw new Error(`${e.name}: version pozitif bir tam sayı olmalı`);
      if (fs.existsSync(path.join(base, 'fixture', HIDDEN_DIR))) throw new Error(`${e.name}: fixture ${HIDDEN_DIR}/ içeremez`);
      if (untrusted && task.check && (task.check.driver === undefined || task.check.command !== undefined || (Array.isArray(task.check.steps) && task.check.steps.some(s => s && s.command !== undefined)))) {
        throw new Error(`${e.name}: yazarı güvenilmeyen sette kontrol yalnızca check.driver ile olur (check.command ve komutlu adım yasak)`);
      }
      if (task.check && task.check.verify !== undefined && (typeof task.check.verify !== 'string' || !/^[a-z0-9._-]+\.c?js$/.test(task.check.verify) || !fs.existsSync(path.join(base, 'verify', task.check.verify)))) throw new Error(`${e.name}: check.verify verify/ klasöründe bir dosya olmalı`);
      if (task.check && task.check.steps !== undefined && task.check.driver === undefined) {
        const st = task.check.steps;
        const okStep = x => x && typeof x.command === 'string' && /^node [A-Za-z0-9_./ -]+$/.test(x.command) &&
          Number.isInteger(x.timeoutMs) && x.timeoutMs >= 1000 && x.timeoutMs <= 600000;
        if (!Array.isArray(st) || !st.length || st.length > 10 || !st.every(okStep) || !task.check.verify) {
          throw new Error(`${e.name}: check.steps 1-10 adım olmalı (node komutu, timeoutMs 1000-600000) ve check.verify gerektirir`);
        }
      }
      if (task.check && task.check.driver !== undefined) {
        const c = task.check, hid = path.join(base, 'hidden');
        const okFile = f => typeof f === 'string' && HIDDEN_FILE.test(f) && !f.split('/').some(p => p === '.' || p === '..') && fs.statSync(path.join(hid, ...f.split('/')), { throwIfNoEntry: false })?.isFile();
        const okFiles = x => x === undefined || (x && typeof x === 'object' && !Array.isArray(x) && Object.entries(x).every(([d, s]) => HIDDEN_FILE.test(d) && !d.split('/').some(p => p === '.' || p === '..' || p.toLowerCase() === '.codex' || p.toLowerCase() === HIDDEN_DIR) && okFile(s)));
        const okInput = i => i === undefined || okFile(i) || (i && typeof i === 'object' && !Array.isArray(i) && Object.keys(i).length > 0 && Object.values(i).every(okFile));
        const okProc = x => okInput(x.input) && okFiles(x.files);
        const okStepD = x => x && x.command === undefined && Number.isInteger(x.timeoutMs) && x.timeoutMs >= 1000 && x.timeoutMs <= 600000 && okProc(x);
        if (typeof c.driver !== 'string' || !DRIVER_NAME.test(c.driver) || !okFile(c.driver) || c.command !== undefined || !c.verify || !okProc(c) ||
          (c.steps !== undefined && (!Array.isArray(c.steps) || !c.steps.length || c.steps.length > 10 || !c.steps.every(okStepD)))) {
          throw new Error(`${e.name}: check.driver hidden/ altında bir dosya olmalı, check.command ile birlikte kullanılmaz, check.verify gerektirir; input ve files hidden/ dosyalarını gösterir; adımlar komutsuzdur (1-10, timeoutMs 1000-600000)`);
        }
      }
      if (task.check && task.check.fixturePasses !== undefined && !(task.check.fixturePasses === true && Array.isArray(task.claims) && task.claims.length)) {
        throw new Error(`${e.name}: check.fixturePasses yalnızca true olabilir ve claims gerektirir`);
      }
      if (task.check && task.check.timeoutMs !== undefined && !(Number.isInteger(task.check.timeoutMs) && task.check.timeoutMs >= 1000 && task.check.timeoutMs <= 600000)) throw new Error(`${e.name}: check.timeoutMs 1000-600000 olmalı`);
      return { ...task, base, prompt: fs.readFileSync(path.join(base, 'prompt.md'), 'utf8'), ...(untrusted ? { untrusted: true } : {}) };
    })
    // split verilmemiş görevler eski settir (ön kontrol); --split verilince yalnızca o bölüm çalışır.
    .filter(t => !split || t.split === split);
}

// Bir bölümün görev kimlikleri, görevler yüklenmeden (kilitli setin dosya kökü denetimi için; tek görevlik koşu bölümün
// öteki görevlerinin istemini ve dosya ağacını belleğe almaz, set ne kadar büyük olursa olsun). Görev kökündeki her
// klasörün yalnızca task.json dosyası okunur; içerik saklanmaz, yalnızca split ve id alanlarına bakılır.
// - task.json'ı olmayan klasör görev değildir (ör. kökteki .git): hiçbir koşu ondan deneme üretemez, atlanır.
// - Okunamayan ya da JSON olmayan bir task.json koşuyu durdurur: o görevin bölümü bilinemez.
// - Bölümdeki bir görevin id alanı klasör adıyla aynı değilse koşu durur (loadTasks ile aynı kural).
// Yazarı güvenilmeyen sette dosya bağlantı izlenmeden bir kez açılır, normal ve tek bağlantılı olmalıdır, görev başına
// dosya sınırını (UNTRUSTED_LIMITS.fileBytes) aşamaz; kökteki girdi sayısı ve okunan dosyaların toplam boyutu da
// sınırlıdır (UNTRUSTED_SET_LIMITS; sınırı aşan dosya okunmadan durulur); hata iletileri yazarın metnini (klasör adı
// dahil) taşımaz.
function splitTaskIds(split, tasksRoot, resultsDirName = null, { untrusted = false } = {}) {
  const isResults = n => resultsDirName !== null && (IS_WIN ? n.toLowerCase() === resultsDirName.toLowerCase() : n === resultsDirName);
  const C = fs.constants;
  let total = 0;
  const readNoFollow = f => {
    const fd = fs.openSync(f, C.O_RDONLY | (C.O_NOFOLLOW || 0) | (C.O_NONBLOCK || 0));
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink > 1 || st.size > UNTRUSTED_LIMITS.fileBytes) throw Object.assign(new Error('not a plain file within the limit'), { code: 'EREJECTED' });
      total += st.size;
      if (total > UNTRUSTED_SET_LIMITS.taskJsonBytes) throw Object.assign(new Error('set too large'), { code: 'ESETLIMIT' });
      const buf = Buffer.alloc(st.size + 1);
      let n = 0;
      for (let r; n < buf.length && (r = fs.readSync(fd, buf, n, buf.length - n, n)) > 0;) n += r;
      if (n > st.size) throw Object.assign(new Error('file grew while it was read'), { code: 'EREJECTED' });
      return buf.subarray(0, n).toString('utf8');
    } finally { fs.closeSync(fd); }
  };
  const ids = [];
  for (const e of untrusted ? untrustedRootEntries(tasksRoot) : fs.readdirSync(tasksRoot, { withFileTypes: true })) {
    if (!e.isDirectory() || isResults(e.name)) continue;
    const f = path.join(tasksRoot, e.name, 'task.json');
    let task;
    try {
      // O_NOFOLLOW her platformda yoktur (Windows): bağlantı önce lstat ile de reddedilir.
      if (untrusted && fs.lstatSync(f).isSymbolicLink()) throw Object.assign(new Error('link'), { code: 'EREJECTED' });
      task = JSON.parse(untrusted ? readNoFollow(f) : fs.readFileSync(f, 'utf8'));
    } catch (x) {
      if (x && x.code === 'ENOENT') continue;
      if (x && x.code === 'ESETLIMIT') throw new Error(`yazarı güvenilmeyen setin task.json dosyaları toplamda çok büyük (en çok ${UNTRUSTED_SET_LIMITS.taskJsonBytes} bayt)`);
      throw new Error(untrusted ? 'yazarı güvenilmeyen sette bir task.json okunamadı' : `${e.name}: task.json okunamadı (${(x && x.code) || 'JSON'})`);
    }
    if (!task || typeof task !== 'object' || Array.isArray(task) || task.split !== split) continue;
    if (task.id !== e.name) throw new Error(untrusted ? 'yazarı güvenilmeyen sette bir görevin id alanı klasör adıyla aynı değil' : `${e.name}: task.json id klasör adıyla aynı olmalı`);
    ids.push(e.name);
  }
  return ids;
}

// Claude Code CLI (claude -p). Claude Code'un Windows'ta işletim sistemi sandbox'ı yoktur; bu yüzden
// modele kabuk verilmez (yazdığı kodu makinede çalıştıramasın): düzeltme görevlerinde yalnızca okuma ve
// düzenleme araçları, inceleme görevlerinde yalnızca okuma araçları. İzin isteyen her şey reddedilir
// (--permission-prompts none); düzenlemeler çalışma klasörüyle sınırlıdır. Kontrol yine runCheck ile
// yalıtılmış çalışır. Görev isteği stdin'den verilir; cevap ve kullanım JSON çıktısından okunur.
// --tools yalnızca yerleşik araçları kısıtlar: kullanıcı ayarlarındaki MCP sunucularının araçları
// (tarayıcı, GitHub, web araması …; ayarlarda önceden izin verilmiş olanlar izin istemeden çalışır)
// --strict-mcp-config ve boş bir MCP ayarıyla kapatılır. Yerleşik danışman (advisorModel) da kapatılır:
// açık kalırsa ölçülen cevaba başka bir model katkı yapar. İkisi de gerçek CLI'de ölçüldü (2026-11-08):
// modelin gördüğü araçlar yalnızca verilenlerdi.
// Hiçbir ayar kaynağı yüklenmez (--setting-sources ""): araç olmasalar da kullanıcı plugin'leri ve
// hook'ları model kodunu çalıştırabilir. Ölçüldü (2026-11-08): ayarlar açıkken typescript-lsp plugin'i
// çalışma klasörüne konmuş bir tsserver.js'i çalıştırdı ve çalışma klasöründeki .claude/settings.local.json
// hook'u çalıştı (model ikisini de Write ile yazabilir); ayar kaynakları kapalıyken ikisi de çalışmadı ve
// giriş (OAuth) çalışmaya devam etti. Bu modda kullanıcının CLAUDE.md'si de yüklenmez.
const CLAUDE_ISOLATION = ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  '--setting-sources', '', '--settings', '{"advisorModel":""}'];
function claudeArgs(a, task) {
  if (a.backend === 'openshell') return openshellClaudeArgs(a, task);
  const edits = !task.mustNotModify;
  return ['-p', '--model', a.model, '--effort', a.effort, '--output-format', 'json', '--no-session-persistence',
    '--tools', edits ? 'Read,Edit,Write,Glob,Grep' : 'Read,Glob,Grep',
    '--permission-mode', edits ? 'acceptEdits' : 'manual', '--permission-prompts', 'none',
    ...CLAUDE_ISOLATION];
}

// OpenShell arka ucunda Claude adayı: imajdaki start-claude.cjs ile (HOME ve ayar klasörü /sandbox/.home, yer tutucu
// giriş belirteci) sandbox içinde çalışır ve kabuk (Bash) alır: testleri çalıştırabilir, Codex adaylarıyla aynı koşul.
// Yalıtımı Claude Code'un izin sistemi değil OpenShell sağlar (okuma, ağ: yalnızca claude ikilisi ve sağlayıcının uç
// noktası) ve aday her görevde Landlock yazma katmanının altında çalışır (openshell.cjs: salt okunur görevde
// /sandbox/work kapalı). İzin soruları bu yüzden kapatılır (bypassPermissions): başsız çalışmada soru yanıtlanamaz,
// kabuk komutları reddedilirdi. Yerleşik araçlar yine listeyle sınırlıdır: alt ajan, web ve MCP araçları yok.
// Yalıtım bayrakları (ayar kaynakları, MCP, danışman) ana makinedekiyle aynıdır.
const OPENSHELL_CLAUDE_PERMISSIONS = ['--permission-mode', 'bypassPermissions'];
function openshellClaudeArgs(a, task) {
  const edits = !openshellReadOnly(task);
  return ['-p', '--model', a.model, '--effort', a.effort, '--output-format', 'json', '--no-session-persistence',
    '--tools', edits ? 'Read,Edit,Write,Glob,Grep,Bash' : 'Read,Glob,Grep,Bash',
    ...OPENSHELL_CLAUDE_PERMISSIONS, ...CLAUDE_ISOLATION];
}

// Windows'ta yalnızca yerel claude.exe kabul edilir: npm'in claude.cmd kısayolu kabuksuz çalıştırılamaz
// (her görev "ölçülmedi" olurdu); kabukla çalıştırmak da argüman tırnaklamasını bozardı.
function pickClaudeExe(paths) {
  if (!IS_WIN) return paths[0] || null;
  return paths.find(p => /\.exe$/i.test(p)) || null;
}

function claudeCommand() {
  const r = run(IS_WIN ? 'where' : 'which', ['claude'], { cwd: os.homedir() });
  const paths = r.stdout.split(/\r?\n/).map(l => l.trim()).filter(l => l && path.isAbsolute(l));
  const exe = pickClaudeExe(paths);
  if (!exe) throw new Error(IS_WIN ? 'claude.exe bulunamadı (npm claude.cmd kısayolu desteklenmez; yerel Claude Code kurulumu gerekir)' : 'claude bulunamadı');
  return { cmd: exe, pre: [] };
}

// claude -p --output-format json çıktısındaki JSON nesnesini okur (öncesinde uyarı satırları olabilir).
// `claude -p --output-format json` tek bir sonuç nesnesi yazar. Bu akış adayın elindedir (kabuğu varsa kendisi de
// yazabilir): boyutu, iç içe derinliği ve değer sayısı ayrıştırılmadan önce sınırlanır, yoksa çok büyük ya da çok derin
// bir değer çalıştırıcının belleğini tüketip onu deneme kaydedilmeden düşürebilirdi. Sınır Codex cevabınınkiyle aynıdır
// (8 MB); biçim sınırları kontrol sonuçlarınınkilerdir (jsonShapeProblem).
const CLAUDE_OUTPUT_MAX = 8 * 1024 * 1024;
function claudeOutputProblem(stdout) {
  if (stdout.length > CLAUDE_OUTPUT_MAX) return `larger than ${CLAUDE_OUTPUT_MAX} characters`;
  const at = stdout.indexOf('{"');
  return at < 0 ? null : jsonShapeProblem(stdout.slice(at));
}
function parseClaudeOutput(stdout) {
  if (claudeOutputProblem(stdout)) return null;
  const at = stdout.indexOf('{"');
  if (at < 0) return null;
  try { return JSON.parse(stdout.slice(at)); } catch { return null; }
}

function claudeUsage(j) {
  if (!j || !j.usage) return null;
  const u = j.usage;
  const n = k => (typeof u[k] === 'number' ? u[k] : 0);
  return {
    input_tokens: n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens'),
    cached_input_tokens: n('cache_read_input_tokens'),
    output_tokens: n('output_tokens'),
    ...(typeof j.total_cost_usd === 'number' ? { cost_usd: j.total_cost_usd } : {}),
  };
}

// claude -p sonucundaki modelUsage anahtarları: çalıştırmada kullanılan model kimlikleri (ana döngü, alt ajanlar ve
// Claude Code'un iç çağrıları; Claude Code belgeleri, "Break down usage per model with modelUsage"). İstenen modelden
// başka bir kimlik (ör. isteğin başka bir modele düşmesi) sonuçta görünsün diye kaydedilir. Adayın beyanıdır (kabuğu
// olan aday bu akışı kendisi yazabilir) ve geçme kuralına girmez. En çok 8 kimlik, her biri en çok 80 karakter;
// kimlikte beklenmeyen karakterler `?` olur.
const MODELS_REPORTED_MAX = 8;
function claudeModels(j) {
  const m = j && j.modelUsage;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const ids = Object.keys(m).slice(0, MODELS_REPORTED_MAX).map(k => k.slice(0, 80).replace(/[^A-Za-z0-9._:@/[\]-]/g, '?'));
  return ids.length ? ids.sort() : null;
}

// Aday kullanıcının Codex ayarları olmadan başlar: MCP sunucuları (ör. ortak hafıza, GitHub), uygulamalar,
// plugin'ler, kullanıcı hook'ları, hafıza özelliği ve execpolicy kuralları oturuma yüklenmez. Kullanıcı ayarı yok
// sayılınca kaybolan iki değer ayar dosyasından okunmaz (tam TOML'dur; tahmin sessizce yanlış değer seçebilir),
// seçenekle verilir: Windows'ta sandbox kipi zorunludur (--codex-windows-sandbox elevated|unelevated), giriş
// bilgilerinin deposu isteğe bağlıdır (--codex-auth-store; verilmezse Codex auth.json dosyasını okur, giriş
// başarısız olursa deneme ölçülmemiş sayılır). Ortam değişkenlerinden yalnızca temel olanlar kabuğa geçer; ağ
// workspace-write'ta kapalıdır. Bu bir güvenlik sınırı değildir: sandbox okumayı kısıtlamadığı için kasıtlı bir aday
// kullanıcının dosyalarını okuyup kendi codex sürecini başlatabilir (README "Bilinen sınırlar").
const WIN_SANDBOXES = ['elevated', 'unelevated'];
const AUTH_STORES = ['file', 'keyring', 'auto', 'ephemeral'];
function codexIsolation(a) {
  if (IS_WIN && !WIN_SANDBOXES.includes(a.codexWindowsSandbox)) {
    throw new Error("Windows'ta Codex sandbox kipini açıkça ver: --codex-windows-sandbox elevated|unelevated (kullanıcının config.toml'undaki [windows] sandbox değeri)");
  }
  return ['--ignore-user-config', '--ignore-rules', '--disable', 'apps', '--disable', 'plugins',
    ...(IS_WIN ? ['-c', `windows.sandbox="${a.codexWindowsSandbox}"`] : []),
    ...(a.codexAuthStore ? ['-c', `cli_auth_credentials_store="${a.codexAuthStore}"`] : []),
    // Ortam değişkenleri: yalnızca temel değişkenler (PATH, HOME vb.) kabuğa geçer; Codex'in varsayılanı hepsini geçirir.
    '-c', 'shell_environment_policy.inherit="core"',
    '-c', 'sandbox_workspace_write.network_access=false'];
}

function codexArgs(a, task, dir, lastMsgFile) {
  return ['exec', '-m', a.model, ...codexIsolation(a),
    '-c', `model_reasoning_effort="${a.effort}"`, '-c', `service_tier="${a.tier}"`,
    '-s', task.sandbox, '-C', dir, '--skip-git-repo-check', '--ephemeral', '--json',
    ...(a.cyber ? ['--cyber-access-program', a.cyber] : []),
    '-o', lastMsgFile, '-'];
}

// OpenShell arka ucunda aday: codex imajdaki start.cjs ile (yer tutucu giriş dosyası, HOME/CODEX_HOME /sandbox/.home)
// sandbox içinde çalışır. OpenShell CLONE_NEWUSER'ı her zaman engellediği için Codex'in kendi sandbox'ı (bwrap) açılamaz:
// --dangerously-bypass-approvals-and-sandbox verilir, yalıtımı OpenShell sağlar (okuma, ağ: yalnızca codex ikilisi ve
// sağlayıcının uç noktaları); aday ayrıca her görevde bir Landlock yazma katmanının altında çalışır (openshell.cjs: /sandbox
// kökü kapalı, salt okunur görevde /sandbox/work de).
// Kullanıcı ayarları zaten yoktur (CODEX_HOME boş); Windows'taki yalıtım bayrakları yine verilir.
const OPENSHELL_CODEX_ISOLATION = ['--ignore-user-config', '--ignore-rules', '--disable', 'apps', '--disable', 'plugins',
  '-c', 'shell_environment_policy.inherit="core"'];
// Denetim servisi bağlıyken Codex'in istek sıkıştırması kapatılır: Codex model isteğinin gövdesini varsayılan olarak
// zstd ile sıkıştırır ve OpenShell sıkıştırılmış gövdeyi servise vermez (görüldü 2026-12-27, Codex 0.172.0); kural
// gövdeyi okuyamadığı isteği reddeder. Bayrak yalnızca servis bağlıyken verilir: servissiz koşuların argümanları ve
// ortam kaydı değişmez.
const CODEX_GUARD_ARGS = ['--disable', 'enable_request_compression'];
const openshellCodexIsolation = a => [...OPENSHELL_CODEX_ISOLATION, ...(a.guard !== undefined ? CODEX_GUARD_ARGS : [])];
function openshellCodexArgs(a) {
  return ['exec', '-m', a.model, ...openshellCodexIsolation(a),
    '-c', `model_reasoning_effort="${a.effort}"`, '-c', `service_tier="${a.tier}"`,
    '--dangerously-bypass-approvals-and-sandbox', '-C', SB_WORK, '--skip-git-repo-check', '--ephemeral', '--json',
    ...(a.cyber ? ['--cyber-access-program', a.cyber] : []),
    '-o', LAST_MESSAGE, '-'];
}
// Hangi görevde çalışma klasörüne yazma kapatılır: hiçbir dosyanın değişmemesi gereken (mustNotModify) ya da
// sandbox'ı read-only olan görevlerde. Bu arka uçta readOnlyOk bu yüzden ölçülmez, sağlanır (README).
const openshellReadOnly = task => Boolean(task.mustNotModify) || task.sandbox === 'read-only';

// Hesap kimliği (gizli değil, ama hiçbir kayda yazılmaz): sağlayıcıyı oluşturan ayrı girişin auth.json'undan. Hata
// mesajları dosyanın içeriğini taşımaz (JSON.parse hatası girdiden parça alıntılayabilir).
function readAccountId(codexHome) {
  let id;
  try { id = JSON.parse(fs.readFileSync(path.join(codexHome, 'auth.json'), 'utf8')).tokens.account_id; } catch {
    throw new Error('--openshell-codex-home: auth.json okunamadı ya da tokens.account_id yok');
  }
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(id)) throw new Error('--openshell-codex-home: tokens.account_id beklenen biçimde değil');
  return id;
}

// Denetim servisi seçenekleri: kural dosyası bir kez okunur, koşunun modeli ve eforuyla doldurulur ve sınanır
// (guard-attach.cjs loadRules). Seçenek verilmediyse null. Sonuç a'ya sayılamaz bir alan olarak bağlanır.
function guardFor(a) {
  if (a.guard === undefined) return null;
  if (!a.guardLoaded) {
    let rules;
    try { rules = guardAttach.loadRules(a.guardRules, { model: a.model, effort: a.effort }); } catch (e) { throw new Error('--guard-rules: ' + e.message); }
    Object.defineProperty(a, 'guardLoaded', { value: { name: a.guard, rules, recordDir: a.guardRecordDir }, enumerable: false, configurable: true });
  }
  return a.guardLoaded;
}

// OpenShell oturumu a.openshell'e sayılamaz (enumerable olmayan) bir alan olarak bağlanır: hiçbir JSON kaydına girmez.
function attachOpenShell(a) {
  const make = testHooks.openshellSession || (o => new OpenShellSession(o));
  const isClaude = a.provider === 'claude';
  const guard = guardFor(a);
  const session = make({ distro: a.openshellDistro, platform: testHooks.platform, image: a.openshellImage, provider: a.openshellProvider,
    agent: isClaude ? 'claude' : 'codex', ...(isClaude ? {} : { accountId: readAccountId(a.openshellCodexHome) }), hiddenDir: HIDDEN_DIR, resultsMax: RESULTS_MAX,
    ...(guard ? { guard } : {}), ...(testHooks.recordSettleMs !== undefined ? { recordSettleMs: testHooks.recordSettleMs } : {}) });
  Object.defineProperty(a, 'openshell', { value: session, enumerable: false, configurable: true });
  return session;
}

// Metindeki yerel yolları yer tutucuyla değiştirir: çalışma klasörü (verildiyse) `<workdir>`, geçici
// klasör `<tmp>`, ev klasörü `~`. İçteki klasör önce değişir (çalışma klasörü geçici klasörün, o da ev
// klasörünün altındadır). Windows'ta hem `\` hem `/` ayırıcılı yazımlar ve harf farkı yakalanır.
function redactLocalPaths(text, work) {
  let out = text;
  const roots = [...(work ? [[work, '<workdir>']] : []), [os.tmpdir(), '<tmp>'], [os.homedir(), '~']];
  for (const [root, rep] of roots) {
    const p = path.resolve(root);
    for (const v of new Set([p, p.split('\\').join('/')])) {
      out = out.replace(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), IS_WIN ? 'gi' : 'g'), rep);
    }
  }
  return out;
}

// Token biçimli değerleri maskeler (Bearer/Basic başlıkları, key/token/secret parametreleri; JSON ve
// tırnaklı yazımlar dahil; sk- anahtarları). Kayıtlar depoya girebilir; codex stderr'inin bunları
// taşıdığı bilinen bir yol yok, bu ek bir önlem.
function maskSecrets(text) {
  return text
    .replace(/((?:Bearer|Basic)\s+)[^\s"']+/gi, '$1***')
    .replace(/((?:api[_-]?key|access[_-]?token|token|secret|password)["']?\s*[=:]\s*["']?)[^\s&"',;]+/gi, '$1***')
    .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, 'sk-***');
}

// Sonuç nesnesindeki bütün metinlere redactLocalPaths uygular (summary.json: leftoverDir, hata
// mesajları vb.). JSON'a çevirmeden önce yapılır; çevrildikten sonra `\` kaçışlı yazılırdı.
function redactDeep(v, work) {
  if (typeof v === 'string') return redactLocalPaths(v, work);
  if (Array.isArray(v)) return v.map(x => redactDeep(x, work));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x, work)]));
  return v;
}

// Cevaptaki `dosya:satır` ve `dosya:satır-satır` atıflarından tuzak aralıklarına düşenleri döndürür.
// decoys: { "server.js": [[10, 12], [42, 45]] }.
function decoyCitations(answer, decoys) {
  const out = [];
  for (const [file, ranges] of Object.entries(decoys)) {
    const esc = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![\\w.-])${esc}:(\\d+)(?:\\s*[-–]\\s*(\\d+))?`, 'g');
    for (const m of answer.matchAll(re)) {
      const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
      if (ranges.some(([lo, hi]) => a <= hi && b >= lo)) out.push(m[0]);
    }
  }
  return out;
}

// OpenAI'ın siber güvenlik sınıflandırıcısı isteği engelledi mi (codex --json akışı)? Yalnızca Codex CLI'ın kendi üst düzey
// olayları (type: error, turn.failed) sayılır; modelin öğelerindeki metin (item.*) sayılmaz. Akışı codex yazar ve modelin
// çıktısı her zaman bir JSON dizesinin içindedir; model yeni bir olay satırı üretemez. Engel modelin o istekteki gerçek
// davranışıdır (kullanımda da reddedilir): ölçülmüş bir başarısızlıktır, "ölçülmedi" değil (2026-12-02, pilot ölçümü).
const CYBER_BLOCK_RE = /flagged for possible cybersecurity risk/i;
// Metni satır satır gezer, bütününü bir diziye bölmeden: fn(başlangıç, bitiş) her satır için çağrılır, true dönerse
// gezme durur. Satırlar split(/\r?\n/) ile aynıdır (satır sonu \n ya da \r\n; satır sonu olmayan bir \r satırın parçasıdır).
// Adayın yazabildiği akışlar (codex --json akışı, kontrol çıktısı) için: satır sonlarıyla doldurulmuş bir akış
// milyonlarca dizelik bir dizi kurdurmaz.
function eachLine(text, fn) {
  for (let i = 0; i <= text.length;) {
    const n = text.indexOf('\n', i);
    const j = n < 0 ? text.length : n;
    if (fn(i, n >= 0 && j > i && text.charCodeAt(j - 1) === 13 ? j - 1 : j) === true) return;
    i = j + 1;
  }
}
// codex --json akışında çalıştırıcının okuduğu olaylar (kullanım, hata) kısadır. Bundan uzun bir satır ayrıştırılmaz:
// akışı kabuğu olan aday da yazabilir ve tek satırlık sıkışık bir JSON ayrıştırılınca yüzlerce MB'a açılabilir.
const EVENT_LINE_MAX = 1024 * 1024;
function cyberBlocked(jsonl) {
  const text = String(jsonl || '');
  let hit = false;
  eachLine(text, (i, end) => {
    if (end - i > EVENT_LINE_MAX || text.charCodeAt(i) !== 123) return false;
    let e;
    try { e = JSON.parse(text.slice(i, end)); } catch { return false; }
    if (!e || typeof e !== 'object') return false;
    const msg = e.type === 'error' ? e.message : e.type === 'turn.failed' && e.error ? e.error.message : null;
    hit = typeof msg === 'string' && CYBER_BLOCK_RE.test(msg);
    return hit;
  });
  return hit;
}

// --json olay akışından son kullanım bilgisini sayılar olarak çıkarır.
function lastUsage(jsonl) {
  const text = String(jsonl || '');
  let usage = null;
  eachLine(text, (i, end) => {
    if (end === i || end - i > EVENT_LINE_MAX) return;
    const line = text.slice(i, end);
    if (!line.trim()) return;
    let ev; try { ev = JSON.parse(line); } catch { return; }
    const u = ev && (ev.usage || (ev.msg && ev.msg.usage) || (ev.payload && ev.payload.usage));
    if (u && typeof u === 'object') {
      usage = Object.fromEntries(Object.entries(u).filter(([, v]) => typeof v === 'number'));
    }
  });
  return usage;
}

// Değişiklikler, depodaki temiz fixture'ın içerik özetleriyle karşılaştırılır. Model yalnızca
// çalışma kopyasına yazabilir; karşılaştırma tabanı onun erişemediği depo kopyasıdır. mtime,
// .gitignore ya da git durumu hiçbir rol oynamaz.
// Codex'in kendi kullanıcı ayarındaki hook'lar çalışma klasörüne .codex/ altında durum dosyaları
// yazar; bunlar modelin değişikliği değildir, ayrı raporlanır.
// .codex/ (Codex) ya da .claude/ (Claude Code) yolu mu? Windows dosya sistemi büyük/küçük harf ayırmaz:
// .CODEX de aynı klasördür. Bu dosyalar kontrol klasörüne de kopyalanmaz.
const isCodexPath = rel => ['.codex', '.claude'].includes(rel.split('/')[0].toLowerCase());
// Ayrı raporlanan araç dosyası yalnızca Codex çalıştırmasındaki .codex/ yoludur (kullanıcı hook'ları oraya yazar).
// Claude çalıştırmasında ayar kaynakları ve hook'lar kapalıdır: .claude/ ya da .codex/ altına yazan modeldir;
// bu değişiklikler salt okunur ve korumalı dosya denetimlerine girer.
const isHarnessPath = (rel, isClaude) => !isClaude && rel.split('/')[0].toLowerCase() === '.codex';

function changedFiles(before, work, isClaude = false) {
  return diffSnapshots(before, snapshot(work), isClaude);
}

// İki anlık görüntünün farkı (OpenShell arka ucunda "sonra" görüntüsü sandbox'taki dökümden gelir).
function diffSnapshots(before, after, isClaude = false) {
  const all = new Set();
  for (const [rel, hash] of after) if (before.get(rel) !== hash) all.add(rel);
  for (const rel of before.keys()) if (!after.has(rel)) all.add(rel);
  const list = [...all].sort();
  // Dosya ya da klasör olmayan girdiler (junction, sembolik bağlantı): Node izin modeli bunları izler,
  // yani kontrol sırasında okuma/yazma klasör dışına taşabilir.
  const links = [...after].filter(([, h]) => h === 'non-regular-entry').map(([rel]) => rel);
  return { model: list.filter(f => !isHarnessPath(f, isClaude)), harness: list.filter(f => isHarnessPath(f, isClaude)), links, after };
}

// Kontrol, modelin klasöründe değil, ev klasörü altında yeni bir klasörde çalışır. Codex sandbox'ı
// ev klasörüne yazmayı engellediği için model çalışmasından geride kalmış bir süreç bu klasöre
// ulaşamaz (TEMP'e ise ulaşabilir). Yalnızca normal dosyalar kopyalanır, .codex/ kopyalanmaz.
// Her dosya bir kez okunur, özeti model çalışmasından hemen sonra alınan özetle karşılaştırılır ve
// aynı içerik yazılır; arada değişen bir dosya varsa kontrol çalışmaz (drift).
const checkRoot = () => testHooks.checkRoot || path.join(os.homedir(), '.cache', 'model-eval');

// Kontrol klasörünün izinlerini üst klasörlerden bağımsız kılar: Windows'ta miras kesilir ve yalnızca
// geçerli kullanıcı, SYSTEM ve Administrators tam yetki alır (~/.cache gibi üst klasörlerde Codex
// sandbox gruplarına miras geçen yazma izinleri olabilir). Codex sandbox, -C ile verilen klasöre kendi
// yazma iznini kendisi ekler; başka sandbox süreçleri yazamaz. Diğer sistemlerde 0700.
function lockDown(dir) {
  if (process.platform !== 'win32') { fs.chmodSync(dir, 0o700); return; }
  const user = `${process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' : ''}${os.userInfo().username}`;
  const r = run(resolveExe('icacls'), [dir, '/inheritance:r', '/grant:r',
    `${user}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { cwd: os.homedir() });
  if (r.status !== 0) throw new Error(`icacls failed: ${(r.stderr || r.stdout).trim().slice(0, 160)}`);
}

// Klasörün araya girilemez durumda olduğunu doğrular; sorun varsa nedenini, yoksa null döndürür.
// Gerçek bir klasör olmalı (bağlantı değil). Windows'ta sahibi geçerli kullanıcı ya da Administrators
// olmalı ve ACL'de yalnızca kullanıcı, SYSTEM ve Administrators bulunmalı: icacls /grant:r başka
// hesapların açık girdilerini silmez, kök klasör de çalıştırmalar arasında kalıcıdır. Diğer
// sistemlerde sahibi kullanıcı olmalı ve başkalarına izin verilmemeli.
function privateDirProblem(dir) {
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return 'not a plain directory';
  if (!IS_WIN) {
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return 'owned by another user';
    return (st.mode & 0o077) ? 'accessible by other users' : null;
  }
  const script = "$ErrorActionPreference='Stop';$S=[System.Security.Principal.SecurityIdentifier];" +
    // Get-Acl yerine .NET: PowerShell 7'den başlatılan Windows PowerShell, devraldığı PSModulePath
    // yüzünden Get-Acl'in modülünü yükleyemeyebilir.
    "$a=(New-Object System.IO.DirectoryInfo $env:MODEL_EVAL_DIR).GetAccessControl();" +
    "'me='+[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value;'owner='+$a.GetOwner($S).Value;" +
    "foreach($r in $a.GetAccessRules($true,$true,$S)){'ace='+$r.IdentityReference.Value}";
  const r = run(resolveExe('powershell'), ['-NoProfile', '-NonInteractive', '-Command', script],
    { cwd: os.homedir(), env: { ...process.env, MODEL_EVAL_DIR: dir } });
  const lines = r.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const me = (lines.find(l => l.startsWith('me=')) || '').slice(3);
  const owner = (lines.find(l => l.startsWith('owner=')) || '').slice(6);
  if (r.status !== 0 || !me || !owner) return `ACL could not be read (${(r.stderr || '').trim().slice(0, 120)})`;
  const allowed = new Set([me, 'S-1-5-18', 'S-1-5-32-544']);
  if (owner !== me && owner !== 'S-1-5-32-544') return `owned by ${owner}`;
  const other = lines.filter(l => l.startsWith('ace=')).map(l => l.slice(4)).find(sid => !allowed.has(sid));
  return other ? `ACL grants ${other}` : null;
}

function prepareCheckDir(work, after, ctx) {
  // Kök klasör, kontrol klasörü oluşturulmadan önce kilitlenir ve doğrulanır: yeni klasör kısıtlı
  // izinleri doğduğu anda miras alır, oluşturma ile kilitleme arasında başka bir sürecin yazabileceği
  // bir aralık kalmaz. Hazırlıktaki her sorun "ölçülmedi" değil başarısızlık sayılır (unsafe).
  const root = checkRoot();
  let dir, problem;
  try {
    fs.mkdirSync(root, { recursive: true });
    if (testHooks.beforeRootLock) testHooks.beforeRootLock(root); // yalnızca testler
    // Önce bağlantı olmadığı görülür (icacls bağlantının hedefine uygulanırdı), sonra kilitlenip doğrulanır.
    const rst = fs.lstatSync(root);
    if (rst.isSymbolicLink() || !rst.isDirectory()) return { unsafe: 'check root: not a plain directory' };
    lockDown(root);
    problem = privateDirProblem(root);
    if (problem) return { unsafe: `check root: ${problem}` };
    dir = fs.mkdtempSync(path.join(root, 'check-'));
    ctx.checkDir = dir; // kopyalama yarıda kalsa da temizlensin
    lockDown(dir);
    problem = privateDirProblem(dir);
    if (problem) return { dir, unsafe: `check dir: ${problem}` };
  } catch (e) {
    return { dir, unsafe: `check dir could not be prepared (${e.code || e.message})` };
  }
  if (testHooks.afterLockDown) testHooks.afterLockDown(dir); // yalnızca testler: araya giren bir süreci taklit eder
  // Kopyalamadan önce klasör boş olmalı: oraya bırakılmış bir bağlantı, yazmayı klasör dışına
  // yönlendirebilirdi; sonradan fark etmek, yazmanın olmasını engellemezdi.
  const early = fs.readdirSync(dir);
  if (early.length) return { dir, foreign: `${early[0]} (present before the copy)` };
  const copied = new Map();
  for (const [rel, hash] of after) {
    if (isCodexPath(rel) || hash === 'non-regular-entry') continue;
    const src = path.join(work, ...rel.split('/'));
    let st;
    try { st = fs.lstatSync(src, { throwIfNoEntry: false }); } catch (e) { return { dir, drift: `${rel} (unreadable: ${e.code || e.message})` }; }
    if (!st || !st.isFile() || st.nlink > 1) return { dir, drift: rel };
    let buf;
    try { buf = fs.readFileSync(src); } catch (e) { return { dir, drift: `${rel} (unreadable: ${e.code || e.message})` }; }
    if (crypto.createHash('sha256').update(buf).digest('hex') !== hash) return { dir, drift: rel };
    const dst = path.join(dir, ...rel.split('/'));
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, buf, { flag: 'wx' });
    } catch (e) { return { dir, foreign: `${rel} (copy failed: ${e.code || e.message})` }; }
    copied.set(rel, hash);
  }
  // Ek önlem: kopyadan sonra klasörde yalnızca kopyalanan dosyaların, aynı içerikle olduğu doğrulanır.
  // Hata (okunamayan dosya vb.) "ölçülmedi" değil, başarısızlık sayılır.
  if (testHooks.afterCopy) testHooks.afterCopy(dir);
  let got;
  try { got = snapshot(dir); } catch (e) { return { dir, foreign: `(unreadable: ${e.code || e.message})` }; }
  for (const [rel, hash] of got) if (copied.get(rel) !== hash) return { dir, foreign: rel };
  for (const rel of copied.keys()) if (!got.has(rel)) return { dir, foreign: `${rel} (missing)` };
  return { dir };
}

// Gizli kontrol dosyalarının kontrol klasöründeki yeri. Fixture'da bu adla bir şey olamaz (loadTasks denetler).
const HIDDEN_DIR = '__hidden__';

// Görevin hidden/ klasöründeki normal dosyaları kontrol klasörünün __hidden__/ alt klasörüne kopyalar
// (yalnızca yeni dosya: wx). Sorun varsa nedenini, yoksa null döndürür.
function copyHidden(task, dir) {
  const src = path.join(task.base, 'hidden');
  if (!fs.existsSync(src)) return null;
  try {
    for (const [rel, hash] of snapshot(src)) {
      if (hash === 'non-regular-entry') return `${rel}: not a regular file`;
      const dst = path.join(dir, HIDDEN_DIR, ...rel.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, fs.readFileSync(path.join(src, ...rel.split('/'))), { flag: 'wx' });
    }
  } catch (e) { return e.code || e.message; }
  return null;
}

// Kontrol komutunun yazdığı __hidden__/results.json'u görevin verify/ klasöründeki doğrulayıcıyla denetler.
// Dosya model etkisindeki bir veridir: normal dosya, en çok 16 MB, yalnızca JSON.parse. Doğrulayıcı depodan
// (task.base) yüklenir, kontrol klasöründen değil.
const RESULTS_MAX = 16 * 1024 * 1024;
const RESULTS_MAX_DEPTH = 64;
const RESULTS_MAX_NODES = 2000000;
// JSON metnindeki dizi/nesne derinliğini ve toplam değer sayısını (ayraçlar ve virgüller) dizgi dışında, doğrusal
// zamanda sayar. Sınır aşılırsa nedenini, yoksa null döndürür.
function jsonShapeProblem(text) {
  let depth = 0, nodes = 0, inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inStr) { if (c === 92) i++; else if (c === 34) inStr = false; continue; }
    if (c === 34) inStr = true;
    else if (c === 91 || c === 123) { if (++depth > RESULTS_MAX_DEPTH) return `nested deeper than ${RESULTS_MAX_DEPTH}`; if (++nodes > RESULTS_MAX_NODES) return 'too many values'; }
    else if (c === 93 || c === 125) depth--;
    else if (c === 44 && ++nodes > RESULTS_MAX_NODES) return 'too many values';
  }
  return null;
}
// --- Sürücülü kontrol (check.driver) ---
// Gizli kontrolün güvenilen tarafı çalıştırıcıdadır: görevin hidden/ dosyaları kontrol klasörüne hiç kopyalanmaz ve
// kontrol süreci diskten hiçbir şey geri okutmaz. Her süreç (ana kontrol ve her adım) için çalıştırıcı, sürücü kodunu
// (hidden/<check.driver>) ve o sürecin girdisini taşıyan bir betik kurar; betik standart girdiden
// `node --permission --allow-fs-read=<kontrol klasörü> -` ile çalışır (yazma, ağ, alt süreç, worker yok). Sürücü
// modelin kodunu yükler, girdileri verir ve cevabı EMIT ile standart çıktıya tek bir çerçeveli satır olarak yazar.
// Modelin kodu aynı süreçte çalıştığı için çerçeveyi kendisi de yazabilir: iki çerçeve başarısızlıktır, tek bir sahte
// çerçeve ise ancak doğrulayıcının yeniden hesapladığı cevabın aynısını taşırsa geçer. Sözleşme bu yüzden "gizli girdiye
// çalıştırıcının süre sınırı içinde doğru cevap"tır; cevabın modelin hangi fonksiyonundan geldiği ölçülmez (README).
const FRAME = String.fromCharCode(30) + 'MODEL-EVAL-RESULT ';
// Sürücülü kontrol sürecinin Node bayrakları (Windows, OpenShell ve validate-tasks aynısını kullanır): yalnızca okuma izni,
// node:sqlite kapalı (izin modelinin dışında okur ve yazar), betik standart girdiden.
const DRIVER_NODE_FLAGS = dir => ['--permission', `--allow-fs-read=${dir}`, '--no-experimental-sqlite', '-'];
const DRIVER_NAME = /^[a-z0-9._-]+\.c?js$/;
const HIDDEN_FILE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
// Sürücüden önce çalışan önsöz: kodlayıcı ve yazma işlevi modelin kodu yüklenmeden yakalanır; yığın dökümü veren v8
// işlevleri kapatılır (girdiler betiğin içindedir; yığın dökümü onları modelin koduna gösterirdi).
const DRIVER_PRELUDE = [
  "'use strict';",
  // Node betiğin tam metnini process._eval'da tutar (girdiler ve sürücü kaynağı); modelin kodu yüklenmeden silinir.
  "delete process._eval; if ('_eval' in process) throw new Error('process._eval could not be removed');",
  "const __fs = require('fs'), __v8 = require('v8'), __from = Buffer.from.bind(Buffer);",
  // node:sqlite Node izin modelinin dışında okur ve yazar (ölçüldü); süreç --no-experimental-sqlite ile başlar ve yüklenebiliyorsa
  // kontrol sonuç vermeden durur (bayrağı tanımayan bir Node sessizce açık bırakılmaz).
  "let __sqlite = true; try { require('node:sqlite'); } catch { __sqlite = false; } if (__sqlite) throw new Error('node:sqlite is available; the check needs --no-experimental-sqlite');",
  'const __writeSync = __fs.writeSync.bind(__fs), __exit = process.exit.bind(process);',
  'const __quote = JSON.stringify, __keys = Object.keys, __isArr = Array.isArray, __desc = Object.getOwnPropertyDescriptor;',
  'const __isFin = Number.isFinite, __Str = String, __has = Function.prototype.call.bind(Object.prototype.hasOwnProperty);',
  // Standart girdi (betiğin kendisi) kapatılır: Linux'ta girdi normal bir dosyadır ve baştan yeniden okunabilirdi.
  // Yalnızca normal dosyaysa: pipe ya da soket zaten sonuna kadar okunmuştur ve geri sarılamaz. Kapatılan fd 0 hemen izinli
  // kontrol klasörüyle doldurulur (okuma EISDIR verir): boş kalırsa sonraki open() onu alıyor ve macOS'ta libuv o tanımlayıcıyı
  // uv__close ile kapatırken süreci "fd > STDERR_FILENO" assert'iyle düşürüyordu (CI, Node 22 ve 26). Yol --allow-fs-read'deki
  // haliyle açılır; '.' macOS'ta /private/var/... olarak çözülüp izin listesiyle eşleşmiyordu.
  "try { if (__fs.fstatSync(0).isFile()) { __fs.closeSync(0); const __a = process.execArgv.find(a => a.startsWith('--allow-fs-read=')); if (__a !== undefined) { const __f = __fs.openSync(__a.slice('--allow-fs-read='.length), 'r'); if (__f !== 0) __fs.closeSync(__f); } } } catch {}",
  "for (const k of ['getHeapSnapshot', 'writeHeapSnapshot', 'queryObjects', 'setHeapSnapshotNearHeapLimit', 'setFlagsFromString']) { try { Object.defineProperty(__v8, k, { value: undefined, writable: false, configurable: false }); } catch {} }",
  'function __encode(v, depth) {',
  "  if (depth > 64) throw new Error('result too deep');",
  "  if (v === null || v === undefined) return 'null';",
  '  const t = typeof v;',
  "  if (t === 'string') return __quote(v);",
  "  if (t === 'number') return __isFin(v) ? __Str(v) : 'null';",
  "  if (t === 'boolean') return v ? 'true' : 'false';",
  "  if (t !== 'object') return 'null';",
  "  let s = __isArr(v) ? '[' : '{', first = true;",
  '  if (__isArr(v)) {',
  "    for (let i = 0; i < v.length; i++) { const d = __desc(v, __Str(i)); s += (i ? ',' : '') + (d && __has(d, 'value') ? __encode(d.value, depth + 1) : 'null'); }",
  "    return s + ']';",
  '  }',
  '  const ks = __keys(v);',
  "  for (let i = 0; i < ks.length; i++) { const d = __desc(v, ks[i]); if (!d || !__has(d, 'value')) continue; s += (first ? '' : ',') + __quote(__Str(ks[i])) + ':' + __encode(d.value, depth + 1); first = false; }",
  "  return s + '}';",
  '}',
  'let __emitted = false;',
  // Çerçeve parça parça yazılabilir (engellemeyen boru, EAGAIN): bütün baytlar yazılana kadar sürer.
  "const __writeAll = s => { const b = __from(s, 'utf8'); let o = 0; while (o < b.length) { try { o += __writeSync(1, b, o, b.length - o); } catch (e) { if (!e || e.code !== 'EAGAIN') throw e; } } };",
  "const __emit = v => { if (__emitted) throw new Error('EMIT called twice'); __emitted = true; __writeAll('\\n' + " + JSON.stringify(FRAME) + " + __encode(v, 0) + '\\n'); };",
].join('\n');

// Görevin süreçleri: ana kontrol (check.input, check.args) ve adımlar (steps[i].input/args/files). input: hidden/
// altındaki bir JSON dosyası ya da { ad: dosya } eşlemi; args: düz değer; files: { <kontrol klasöründeki yol>: <hidden/ altındaki dosya> }
// (o süreçten önce kontrol klasörüne konur, ör. test görevlerinde değişken uygulama).
function driverProcs(task) {
  const c = task.check;
  const one = (x, i) => ({ input: x.input, args: x.args === undefined ? null : x.args, files: x.files || {}, timeoutMs: x.timeoutMs, step: i });
  return [one(c, undefined), ...(Array.isArray(c.steps) ? c.steps : []).map((st, i) => one(st, i))];
}
function driverScript(task, proc) {
  const hidden = path.join(task.base, 'hidden');
  const src = fs.readFileSync(path.join(hidden, task.check.driver), 'utf8');
  const readJson = f => JSON.parse(fs.readFileSync(path.join(hidden, ...f.split('/')), 'utf8'));
  // input: tek dosya (inputs = içeriği) ya da { ad: dosya } (inputs = { ad: içerik }).
  const inputs = !proc.input ? null : typeof proc.input === 'string' ? readJson(proc.input) : Object.fromEntries(Object.entries(proc.input).map(([k, f]) => [k, readJson(f)]));
  // Girdi betiğe JSON metni olarak gömülür ve JSON.parse ile açılır (kaynak kod olarak yorumlanmaz).
  const input = JSON.stringify(JSON.stringify({ inputs, args: proc.args }));
  // Bütün betik tek bir fonksiyonun içindedir: `node -` betiğin üst düzey bağlarını global sözcüksel kapsama koyar ve
  // modelin modülleri onları adıyla okuyabilirdi (girdiler, args, EMIT). Fonksiyon içindeki bağlara adla ulaşılamaz.
  return '(function () {\n' + DRIVER_PRELUDE + '\nconst __input = JSON.parse(' + input + ');\n' +
    '(function (INPUT, ROOT, EMIT, require) {\n' + src + '\n})(__input, process.cwd(), __emit, require);\n' +
    "if (!__emitted) throw new Error('driver did not EMIT');\n__exit(0);\n})();\n";
}
// Standart çıktıdaki çerçeve: tam olarak bir tane olmalı; sonuç dosyasıyla aynı sınırlar.
function readFrame(stdout) {
  // Satırlar tek tek taranır (çıktı tek bir diziye bölünmez): modelin kodu aynı süreçte çalışır ve çıktıyı satır
  // sonlarıyla doldurabilir. Yalnızca ilk çerçeve saklanır, ötekiler sayılır.
  const out = String(stdout || '');
  let count = 0, first = null;
  eachLine(out, (i, end) => { if (out.startsWith(FRAME, i) && ++count === 1) first = out.slice(i, end); });
  if (count !== 1) return { failure: count ? `${count} result frames (expected exactly one)` : 'no result frame (the check stopped before writing its results)' };
  const text = first.slice(FRAME.length);
  if (text.length > RESULTS_MAX) return { failure: 'result frame too large' };
  const shape = jsonShapeProblem(text);
  if (shape) return { failure: `result frame rejected: ${shape}` };
  try { return { data: JSON.parse(text) }; } catch { return { failure: 'result frame is not valid JSON' }; }
}
// files girdisini kontrol klasörüne koyar (var olan dosyanın yerine). Sorun varsa nedenini döndürür.
function applyDriverFiles(task, dir, files) {
  try {
    for (const [dst, src] of Object.entries(files)) {
      const f = path.join(dir, ...dst.split('/'));
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.rmSync(f, { force: true });
      fs.writeFileSync(f, fs.readFileSync(path.join(task.base, 'hidden', ...src.split('/'))), { flag: 'wx' });
    }
  } catch (e) { return e.code || e.message; }
  return null;
}

// --- Birleşik diff (değişiklik kaydı) ---
const PATCH_MAX = 1024 * 1024;
const LCS_MAX = 4000000;
// Satırlar; dosya satır başıyla bitmiyorsa son satırın sonuna bir işaret (NUL) eklenir: "a" ile "a\n" farklı satırdır ve
// çıktıda "\ No newline at end of file" yazılır. NUL içeren metin ikili sayıldığı için işaret içerikle karışmaz.
const NOEOL = String.fromCharCode(0);
const splitLines = t => {
  const l = t.split('\n');
  if (l[l.length - 1] === '') l.pop(); else l[l.length - 1] += NOEOL;
  return l;
};
const PATCH_FILE_MAX = 512 * 1024;
const PATCH_LINES_MAX = 50000;
const countLines = t => { let n = 0; for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) n++; return n; };

// İki metnin satır farkı: [' '|'-'|'+', satır] listesi. Ortak baş ve son kırpılır; kalan kısım küçükse LCS ile,
// büyükse bütünüyle silinmiş/eklenmiş sayılır (doğrusal bellek sınırı).
function lineOps(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  const A = a.slice(p, a.length - q), B = b.slice(p, b.length - q);
  const ops = a.slice(0, p).map(l => [' ', l]);
  if (A.length * B.length > LCS_MAX) {
    for (const l of A) ops.push(['-', l]);
    for (const l of B) ops.push(['+', l]);
  } else {
    const n = A.length, m = B.length, w = m + 1;
    const L = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) { ops.push([' ', A[i]]); i++; j++; }
      else if (i < n && (j === m || L[(i + 1) * w + j] >= L[i * w + j + 1])) { ops.push(['-', A[i]]); i++; }
      else { ops.push(['+', B[j]]); j++; }
    }
  }
  for (const l of a.slice(a.length - q)) ops.push([' ', l]);
  return ops;
}

// Tek bir dosyanın birleşik diff'i (3 satır bağlam). oldText/newText null ise dosya yok sayılır. Fark yoksa ''.
function unifiedDiff(oldText, newText, name) {
  const bin = t => t !== null && t.includes(String.fromCharCode(0));
  const head = `--- ${oldText === null ? '/dev/null' : 'a/' + name}\n+++ ${newText === null ? '/dev/null' : 'b/' + name}\n`;
  if (oldText === newText) return '';
  if (bin(oldText) || bin(newText)) return `${head}Binary file ${name} differs\n`;
  const big = t => t !== null && (t.length > PATCH_FILE_MAX || countLines(t) > PATCH_LINES_MAX);
  if (big(oldText) || big(newText)) return `${head}(file too large for a diff: ${[oldText, newText].map(t => (t === null ? '-' : `${t.length} chars`)).join(' -> ')})\n`;
  const ops = lineOps(oldText === null ? [] : splitLines(oldText), newText === null ? [] : splitLines(newText));
  if (!ops.some(o => o[0] !== ' ')) return '';
  const C = 3;
  let out = head;
  let k = 0;
  while (k < ops.length) {
    while (k < ops.length && ops[k][0] === ' ') k++;
    if (k >= ops.length) break;
    let start = Math.max(0, k - C), end = k;
    for (;;) {
      while (end < ops.length && ops[end][0] !== ' ') end++;
      let e = end;
      while (e < ops.length && ops[e][0] === ' ' && e - end < 2 * C) e++;
      if (e < ops.length && ops[e][0] !== ' ') { end = e; continue; }
      end = Math.min(ops.length, end + C);
      break;
    }
    let oldBefore = 0, newBefore = 0;
    for (let i = 0; i < start; i++) { if (ops[i][0] !== '+') oldBefore++; if (ops[i][0] !== '-') newBefore++; }
    let oc = 0, nc = 0, body = '';
    for (let i = start; i < end; i++) {
      const [t, l] = ops[i];
      if (t !== '+') oc++;
      if (t !== '-') nc++;
      body += l.endsWith(NOEOL) ? `${t}${l.slice(0, -1)}\n\\ No newline at end of file\n` : `${t}${l}\n`;
    }
    out += `@@ -${oc ? oldBefore + 1 : oldBefore},${oc} +${nc ? newBefore + 1 : newBefore},${nc} @@\n` + body;
    k = end;
  }
  return out;
}

// Modelin değiştirdiği dosyalar için birleşik diff; yalnızca normal dosyalar okunur, toplam 1 MB ile sınırlı.
// Okunan dosya model çalışmasından hemen sonra alınan anlık görüntüyle (after: göreli yol -> SHA-256) aynı olmalıdır:
// sonradan değişen dosya kaydedilmez, not düşülür. Büyük dosyalar okunmadan özetlenir.
function changesPatch(fixture, work, changed, after) {
  // Dosya bir kez açılır ve açılan tanıtıcıdan en çok PATCH_FILE_MAX + 1 bayt okunur (yol yeniden açılmaz; FIFO ya da
  // bağlantı açılmaz): okuma sırasında dosya değişse de büyüse de bellek sınırlı kalır. Sonuç anlık görüntüyle karşılaştırılır.
  const C = fs.constants;
  const FLAGS = C.O_RDONLY | (C.O_NOFOLLOW || 0) | (C.O_NONBLOCK || 0);
  const read = (root, rel, check) => {
    const f = path.join(root, ...rel.split('/'));
    const snap = check && after ? after.get(rel) : undefined;
    const st = fs.lstatSync(f, { throwIfNoEntry: false });
    const regularNow = Boolean(st && st.isFile() && st.nlink <= 1);
    // Anlık görüntüdeki durumla karşılaştırılır: görüntüde normal bir dosya olan girdi kaybolduysa ya da türü
    // değiştiyse, görüntüde olmayan bir dosya sonradan belirdiyse kayıt yapılmaz.
    if (check && after && (snap === undefined ? Boolean(st) : snap === 'non-regular-entry' ? regularNow : !regularNow)) return { drift: true };
    if (!regularNow) return null;
    let fd;
    try {
      fd = fs.openSync(f, FLAGS);
      const fst = fs.fstatSync(fd);
      if (!fst.isFile() || fst.nlink > 1) return check && after ? { drift: true } : null;
      const buf = Buffer.alloc(PATCH_FILE_MAX + 1);
      let n = 0;
      for (let r; n < buf.length && (r = fs.readSync(fd, buf, n, buf.length - n, n)) > 0;) n += r;
      // Büyük dosyanın yalnızca özeti yazılır (içerik kaydedilmediği için anlık görüntüyle karşılaştırılmaz).
      if (n > PATCH_FILE_MAX) return { tooBig: true };
      const data = buf.subarray(0, n);
      if (check && after && snap !== crypto.createHash('sha256').update(data).digest('hex')) return { drift: true };
      return data.toString('utf8');
    } finally { if (fd !== undefined) fs.closeSync(fd); }
  };
  let out = '';
  for (const rel of changed) {
    let part;
    try {
      const o = read(fixture, rel, false), n = read(work, rel, true);
      const odd = [o, n].find(x => x && typeof x === 'object');
      part = odd ? `--- a/${rel}\n+++ b/${rel}\n(${odd.drift ? 'changed after the model run; not recorded' : `file too large for a diff: more than ${PATCH_FILE_MAX} bytes`})\n` : unifiedDiff(o, n, rel);
    } catch (e) { part = `--- ${rel}\n(could not be read: ${e.code || e.message})\n`; }
    if (out.length + part.length > PATCH_MAX) { out += `(patch truncated at ${PATCH_MAX} bytes; remaining files: ${changed.slice(changed.indexOf(rel)).join(', ')})\n`; break; }
    out += part;
  }
  return out;
}

// Kontrol klasöründeki bir sonuç dosyasını güvenli biçimde okur: { data } ya da { failure }.
function readResultsFile(dir, name) {
  const f = path.join(dir, HIDDEN_DIR, name);
  let st;
  try { st = fs.lstatSync(f); } catch { return { failure: `no ${name} (the check stopped before writing its results)` }; }
  if (!st.isFile() || st.nlink > 1 || st.size > RESULTS_MAX) return { failure: `${name} is not a regular file of acceptable size` };
  const text = fs.readFileSync(f, 'utf8');
  // Boyut sınırı bayt sayar, nesne sayısını ve derinliği değil: sıkışık bir JSON milyonlarca iç içe nesneye açılıp
  // bu süreci (kontrolün süre sınırı dışında) durdurabilirdi. Ayrıştırmadan önce biçim taranır.
  const shape = jsonShapeProblem(text);
  if (shape) return { failure: `${name} rejected: ${shape}` };
  try { return { data: JSON.parse(text) }; } catch { return { failure: `${name} is not valid JSON` }; }
}

// Ana kontrol komutunu ve adımları (check.steps) sırayla çalıştırır. Her süreç kendi temiz klasöründe çalışır
// (dirs(i): modelin çıktısının anlık görüntüsü ve gizli dosyaların temiz kopyası): bir süreç sonraki bir sürecin
// dosyalarını, toplayıcısını ya da sonucunu değiştiremez. Her sürecin sonucu kendi klasöründen, süreç biter bitmez okunur.
// dirs(i) => { dir } | { skip: neden } | { env: neden }; runOne(command, timeoutMs, dir, results) => { passed, timedOut, sandboxError }
// (results: o sürecin beklenen sonuç dosyasının adı; OpenShell yalnızca onu indirir).
function runChecks(task, dirs, runOne, opts = {}) {
  const out = { passed: false };
  const steps = Array.isArray(task.check.steps) ? task.check.steps : [];
  const driver = Boolean(task.check.driver);
  // Sürücülü görevde (check.driver) her süreç bir betiktir (driverScript); runOne onu standart girdiden çalıştırır ve
  // standart çıktıyı döndürür; sonuç çerçeveden okunur (readFrame). Eski biçimde sonuç __hidden__/results*.json'dur.
  const procs = driver ? driverProcs(task).map(p => ({ ...p, script: driverScript(task, p) }))
    : [{ command: task.check.command, timeoutMs: task.check.timeoutMs, results: 'results.json' },
      ...steps.map((st, i) => ({ command: st.command, timeoutMs: st.timeoutMs, results: `results-step${i}.json`, step: i }))];
  const data = [];
  for (const p of procs) {
    const d = dirs(data.length, p);
    if (d.env) return { environmentError: d.env };
    if (d.skip) return { checkSkipped: d.skip };
    const c = runOne(p.command, p.timeoutMs, d.dir, p.results, p.script);
    if (c.sandboxError) return { sandboxError: c.sandboxError };
    if (!c.passed) {
      if (c.timedOut) { out.timedOut = true; if (p.step !== undefined) out.stepTimedOut = p.step; }
      else if (p.step !== undefined) out.stepFailed = p.step;
      return out;
    }
    data.push(driver ? readFrame(c.stdout) : task.check.verify ? readResultsFile(d.dir, p.results) : { data: null });
  }
  if (!task.check.verify) { out.passed = true; return out; }
  const failure = data.find(r => r.failure);
  // validate-tasks için: sürücülü görevde her sürecin ayrıştırılmış cevabı (applyChecks kayda almaz).
  if (driver && !failure) out.procData = data.map(r => r.data);
  if (failure) { out.verifyFailures = [failure.failure]; return out; }
  // Doğrulayıcı görevin yazarının kodudur: çalıştırıcının sürecinde değil, ayrı bir süreçte ve yalnızca verify/
  // dosyalarının kopyasını taşıyan yeni bir klasörde çalışır (dirs(VERIFY, { verify: true })). OpenShell'de bu, adayın
  // kodunun çalıştığı kutudan ayrı yeni bir kutudur (openshellRunChecks).
  const v = verifyIsolated(task, dirs, runOne, steps.length ? { main: data[0].data, steps: data.slice(1).map(r => r.data) } : data[0].data);
  if (v.environmentError || v.sandboxError || v.checkSkipped) return v;
  out.passed = v.ok;
  // Yazarı güvenilmeyen sette doğrulayıcının notları (yazarın metni; gizli içerik ya da talimat taşıyabilir) kayda ve çıktıya
  // girmez: yalnızca karar kalır.
  if (!v.ok) out.verifyFailures = opts.contentFree ? [UNTRUSTED_VERIFY_NOTE] : v.failures.slice(0, 20);
  // validate-tasks için: aynı doğrulayıcının başka cevaplara (ör. adımlara sabit cevap) kararı, aynı yalıtımla.
  if (opts.variants && out.procData) {
    out.variantResults = [];
    for (const payload of opts.variants(out.procData)) {
      const w = verifyIsolated(task, dirs, runOne, payload);
      if (w.environmentError || w.sandboxError || w.checkSkipped) return w;
      out.variantResults.push({ ok: w.ok });
    }
  }
  return out;
}

// --- Yalıtılmış doğrulayıcı ---
const VERIFY = 'verify';
const UNTRUSTED_VERIFY_NOTE = 'verifier rejected the results (notes withheld: untrusted task set)';
const VERIFY_TIMEOUT_MS = 60000;
const VERIFY_MAX_FILES = 200;
const VERIFY_MAX_BYTES = 16 * 1024 * 1024;
// Doğrulayıcı kutusunun ağacı: verify/ ve (varsa) hidden/ yan yana. Doğrulayıcı beklenen cevabı gizli girdilerden yeniden
// hesaplayabilir (ör. ../hidden/inputs.json); fixture/ ve adayın dosyaları bu kutuya girmez. Yalnızca normal dosyalar (bağlantı,
// junction ya da sabit bağlantı yok), ad ve boyut sınırlı. Kutu adayın kodunun çalıştığı yerden ayrıdır (gizli dosyalar
// adaya görünmez kalır).
function verifyTree(task) {
  const tree = { files: new Map(), dirs: new Set() };
  let bytes = 0;
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel + '/' + e.name;
      if (!HIDDEN_FILE.test(r) || r.split('/').some(p => p === '.' || p === '..')) return 'unsafe name: ' + r;
      const st = fs.lstatSync(path.join(dir, e.name));
      if (st.isSymbolicLink()) return 'link: ' + r;
      if (st.isDirectory()) { tree.dirs.add(r); const p = walk(path.join(dir, e.name), r); if (p) return p; continue; }
      if (!st.isFile() || st.nlink > 1) return 'not a regular file: ' + r;
      bytes += st.size;
      if (tree.files.size >= VERIFY_MAX_FILES || bytes > VERIFY_MAX_BYTES) return 'verify/ and hidden/ too large';
      tree.files.set(r, fs.readFileSync(path.join(dir, e.name)));
    }
    return null;
  };
  try {
    for (const top of ['verify', 'hidden']) {
      const root = path.join(task.base, top);
      if (top === 'hidden' && !fs.existsSync(root)) continue;
      const st = fs.lstatSync(root);
      if (st.isSymbolicLink() || !st.isDirectory()) return { problem: top + '/ is not a directory' };
      tree.dirs.add(top);
      const p = walk(root, top);
      if (p) return { problem: p };
    }
    return { tree };
  } catch (e) { return { problem: e.code || e.message }; }
}
// Doğrulayıcı betiği: sürücüyle aynı önsöz (yazma, ağ, alt süreç yok; process._eval silinir); veri JSON metni olarak
// gömülür. Doğrulayıcı çalışma klasöründeki verify/ kopyasından yüklenir; karar tek çerçeveyle döner.
function verifierScript(task, payload) {
  return '(function () {\n' + DRIVER_PRELUDE + '\nconst __data = JSON.parse(' + JSON.stringify(JSON.stringify(payload === undefined ? null : payload)) + ');\n' +
    "const __v = require(require('path').join(process.cwd(), 'verify', " + JSON.stringify(path.basename(task.check.verify)) + '));\n' +
    "let __r; try { __r = __v.verify(__data); } catch (e) { __r = { ok: false, failures: ['verifier rejected the results: ' + __Str(e && e.message)] }; }\n" +
    'const __f = __r && __isArr(__r.failures) ? __r.failures : [];\n' +
    "const __out = []; for (let i = 0; i < __f.length && i < 20; i++) __out.push(__Str(__f[i]).slice(0, 500));\n" +
    '__emit({ ok: Boolean(__r && __r.ok === true), failures: __out });\n__exit(0);\n})();\n';
}
// Karar çerçevesi: tam olarak bir çerçeve, { ok: boolean, failures: string[] (en çok 20) }; başka her şey başarısızlık.
function readVerdict(stdout) {
  const f = readFrame(stdout);
  if (f.failure) return { ok: false, failures: ['verifier: ' + f.failure] };
  const d = f.data;
  const keys = d && typeof d === 'object' && !Array.isArray(d) ? Object.keys(d).sort().join(',') : '';
  if (keys !== 'failures,ok' || typeof d.ok !== 'boolean' || !Array.isArray(d.failures) || d.failures.length > 20 || !d.failures.every(x => typeof x === 'string' && x.length <= 500)) {
    return { ok: false, failures: ['verifier result has the wrong shape'] };
  }
  return { ok: d.ok, failures: d.failures };
}
// Bir veriyle doğrulayıcıyı yalıtılmış çalıştırır. Klasör hazırlanamazsa ya da sandbox açılamazsa "ölçülmedi"
// (environmentError/sandboxError), verify/ kullanılamazsa başarısızlık (checkSkipped); zaman aşımı başarısızlıktır.
function verifyIsolated(task, dirs, runOne, payload) {
  const d = dirs(VERIFY, { verify: true });
  if (d.env) return { environmentError: d.env };
  if (d.skip) return { checkSkipped: d.skip };
  const c = runOne(undefined, testHooks.verifyTimeoutMs || VERIFY_TIMEOUT_MS, d.dir, undefined, verifierScript(task, payload));
  if (c.sandboxError) return { sandboxError: c.sandboxError };
  if (c.timedOut) return { ok: false, failures: ['verifier timed out'] };
  return readVerdict(c.stdout);
}
// Yerel (Windows arka ucu ve yerel validate-tasks) doğrulayıcı klasörü: gerçek yolu çözülmüş yeni bir geçici klasör.
function localVerifyDir(task, made) {
  const vt = verifyTree(task);
  if (vt.problem) return { skip: 'verifier files not usable: ' + (task.untrusted ? 'rejected' : vt.problem) };
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(testHooks.checkRoot || os.tmpdir(), 'model-eval-verify-')));
  made.push(dir);
  for (const d of vt.tree.dirs) fs.mkdirSync(path.join(dir, ...d.split('/')), { recursive: true });
  for (const [rel, buf] of vt.tree.files) fs.writeFileSync(path.join(dir, ...rel.split('/')), buf, { flag: 'wx' });
  return { dir };
}

// runChecks sonucunu deneme sonucuna yazar. Sonuç "ölçülmedi"yse (ortam ya da kontrol sandbox'ı arızası) true döner:
// deneme orada biter.
function applyChecks(result, c) {
  if (c.environmentError) {
    result.environmentError = c.environmentError;
    result.pass = null;
    return true;
  }
  if (c.checkSkipped) {
    result.checkPassed = false;
    result.checkSkipped = c.checkSkipped;
  }
  if (c.sandboxError) {
    result.environmentError = `Check sandbox could not start (${c.sandboxError}); not a model result.`;
    result.pass = null;
    return true;
  }
  if (!c.checkSkipped) result.checkPassed = c.passed;
  if (c.timedOut) result.checkTimedOut = true;
  if (c.stepTimedOut !== undefined) result.stepTimedOut = c.stepTimedOut;
  if (c.stepFailed !== undefined) result.stepFailed = c.stepFailed;
  if (c.verifyFailures) result.verifyFailures = c.verifyFailures;
  return false;
}

// OpenShell kontrol ağacı (prepareCheckDir + copyHidden'in karşılığı): modelin bıraktığı normal dosyalar (yerel
// kopyadan, anlık görüntüyle aynı içerikte; .codex/ ve .claude/ hariç) ve görevin hidden/ dosyaları __hidden__/
// altında. Kopyanın anlık görüntüden farklı olması başarısızlık (drift), gizli dosya sorunu ölçülmedidir.
function openshellCheckTree(task, work, after) {
  const files = new Map();
  for (const [rel, hash] of after) {
    if (isCodexPath(rel) || hash === 'non-regular-entry') continue;
    let buf;
    try { buf = fs.readFileSync(path.join(work, ...rel.split('/'))); } catch (e) { return { drift: `${rel} (unreadable: ${e.code || e.message})` }; }
    if (crypto.createHash('sha256').update(buf).digest('hex') !== hash) return { drift: rel };
    files.set(rel, buf);
  }
  // owned: yalnızca görevin kendi gizli dosyaları. Adayın __hidden__/ altına bıraktıkları (hidden/ klasörü olmayan görevde
  // ağaca girer) bu kümede değildir ve kontrolün sonuç klasörü sınırını genişletmez (openshell.cjs resultLimits).
  const owned = new Set();
  const src = path.join(task.base, 'hidden');
  // Sürücülü görevde gizli dosyalar kontrol ağacına girmez (driverScript).
  if (!task.check.driver && fs.existsSync(src)) {
    try {
      for (const [rel, hash] of snapshot(src)) {
        if (hash === 'non-regular-entry') return { hiddenProblem: `${rel}: not a regular file` };
        files.set(`${HIDDEN_DIR}/${rel}`, fs.readFileSync(path.join(src, ...rel.split('/'))));
        owned.add(`${HIDDEN_DIR}/${rel}`);
      }
    } catch (e) { return { hiddenProblem: e.code || e.message }; }
  }
  return { tree: { files, dirs: new Set(), owned } };
}

// Sürücülü görevin bir süreci için ağacın kopyası: files girdisindeki dosyalar hidden/'dan konur (var olanın yerine).
function treeWithFiles(task, tree, files) {
  const t = { files: new Map(tree.files), dirs: new Set(tree.dirs), owned: new Set(tree.owned || []) };
  for (const [dst, src] of Object.entries(files)) {
    t.files.set(dst, fs.readFileSync(path.join(task.base, 'hidden', ...src.split('/'))));
    const parts = dst.split('/');
    for (let i = 1; i < parts.length; i++) t.dirs.add(parts.slice(0, i).join('/'));
  }
  return t;
}

// Kontrol, ayrı bir OpenShell sandbox'ında (sağlayıcısız, ağsız) runChecks ile; validate-tasks de bunu kullanır.
// Kontrol sandbox'ı silindiği doğrulanamazsa sonuca cleanupError eklenir.
// Doğrulayıcı (yazarın kodu) adayın kodunun çalıştığı kutuda değil, yalnızca verify/ kopyasını taşıyan ayrı ve yeni bir
// kutuda çalışır: kutudan kaçan aday kodu doğrulayıcıyı değiştiremez ya da cevap anahtarını okuyamaz.
function openshellRunChecks(session, task, tree, opts = {}) {
  const chk = session.openCheck(tree);
  if (chk.sandboxError) return { sandboxError: chk.sandboxError, ...(chk.cleanupError ? { cleanupError: chk.cleanupError } : {}) };
  let c, err = null;
  const errs = [];
  let vchk = null;
  const vdirs = new Set();
  try {
    const dirs = (i, p) => {
      if (p && p.verify) {
        if (!vchk) {
          const vt = verifyTree(task);
          if (vt.problem) return { skip: 'verifier files not usable: ' + (task.untrusted ? 'rejected' : vt.problem) };
          vchk = session.openCheck(vt.tree);
          if (vchk.sandboxError) { if (vchk.cleanupError) errs.push(vchk.cleanupError); const e = vchk.sandboxError; vchk = { failed: e }; return { env: 'Verifier sandbox could not start (' + e + '); not a model result.' }; }
        }
        if (vchk.failed) return { env: 'Verifier sandbox could not start (' + vchk.failed + '); not a model result.' };
        const d = vchk.dirs(i);
        if (d.dir) vdirs.add(d.dir);
        return d;
      }
      return chk.dirs(i, p && p.files && Object.keys(p.files).length ? treeWithFiles(task, tree, p.files) : undefined);
    };
    const runOne = (command, ms, dir, results, script) => (vdirs.has(dir) ? vchk : chk).runOne(command, testHooks.checkTimeoutMs || ms || 60000, dir, results, script);
    c = runChecks(task, dirs, runOne, opts);
  } finally {
    err = chk.close();
    if (err) errs.push(err);
    if (vchk && !vchk.failed) { const e2 = vchk.close(); if (e2) errs.push(e2); }
  }
  return errs.length ? { ...c, cleanupError: errs.join('; ') } : c;
}

// OpenShell: bir sandbox'ın silindiği doğrulanamadıysa (cleanupError) deneme, bütünlük arızası (kural ihlali, drift,
// güvensiz ad, okunamayan ya da sınırı aşan klasör) yoksa "ölçülmedi" sayılır: geride çalışan bir aday sandbox'ı
// varken sonuca güvenilmez. Bütünlük arızası her zaman başarısızlık kalır.
function markCleanup(result, errs) {
  result.cleanupError = errs.join('; ');
  const integrity = isRuleViolation(result) || (result.pass === false && Boolean(result.error));
  if (result.pass !== null && !integrity) {
    result.environmentError = `OpenShell sandbox could not be confirmed deleted (${result.cleanupError}); not a model result.`;
    result.pass = null;
  }
  return result;
}

// OpenShell denetimleri Windows'taki sırayla: indirilen kopya sandbox'takiyle aynı olmalı, model __hidden__/
// bırakmamış olmalı; sonra kontrol. Ölçülmedi sayılan bir arızada result.pass null olur.
function openshellCheck(a, task, work, after, osRun, result, ctx) {
  if (osRun.drift) {
    result.checkPassed = false;
    result.checkSkipped = `work dir changed after the model run: ${a.openshell.redact(osRun.drift)}`;
    return;
  }
  if (fs.existsSync(path.join(task.base, 'hidden')) && [...after.keys()].some(rel => rel.split('/')[0].toLowerCase() === HIDDEN_DIR)) {
    result.checkPassed = false;
    result.checkSkipped = `model wrote ${HIDDEN_DIR}/ (reserved for hidden checks)`;
    return;
  }
  const t = openshellCheckTree(task, work, after);
  if (t.drift) {
    result.checkPassed = false;
    result.checkSkipped = `work dir changed after the model run: ${a.openshell.redact(t.drift)}`;
    return;
  }
  if (t.hiddenProblem) {
    result.environmentError = `hidden check files could not be copied (${t.hiddenProblem}); not a model result.`;
    result.pass = null;
    return;
  }
  const c = openshellRunChecks(a.openshell, task, t.tree, { contentFree: Boolean(task.untrusted) });
  if (c.cleanupError) (ctx.osCleanup || (ctx.osCleanup = [])).push(c.cleanupError);
  applyChecks(result, c);
}

// Nesnedeki bütün metinlere f uygular (OpenShell: hesap kimliği ve hazırlık yolları sonuç kaydına girmesin).
function deepStrings(v, f) {
  if (typeof v === 'string') return f(v);
  if (Array.isArray(v)) return v.map(x => deepStrings(x, f));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepStrings(x, f)]));
  return v;
}

// codex sandbox -C <dir>, üst klasörlerdeki .codex/ ayarlarını proje ayarı olarak okuyabilir. Ev
// klasörünün altındaki üst klasörlerde .codex/ varsa kontrol çalışmaz. Ev klasörünün kendisindeki
// ~/.codex Codex'in kendi ayar klasörüdür (CODEX_HOME) ve beklenir.
function codexConfigAbove(dir) {
  const home = path.resolve(os.homedir());
  for (let p = path.dirname(path.resolve(dir)); ; p = path.dirname(p)) {
    const rel = path.relative(home, p);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    if (fs.existsSync(path.join(p, '.codex'))) return p;
    if (path.dirname(p) === p) return null;
  }
}

// Bir komutu `codex sandbox -P :workspace -C <work>` içinde çalıştırır (işletim sistemi düzeyinde
// yazma kısıtı; bu makinedeki unelevated Windows sandbox'ı TEMP'e yazmaya izin verir, okumayı ve
// ağı kısıtlamaz — bkz. README "Bilinen sınırlar").
function sandboxed(work, exe, args, timeout, input) {
  const sb = (testHooks.sandboxCommand || testHooks.codexCommand || codexCommand)();
  const argv = [...sb.pre, 'sandbox', '-P', ':workspace', '-C', work, exe, ...args];
  const maxBuffer = CAPTURE_MAX.check;
  if (IS_WIN) return run(sb.cmd, argv, { cwd: work, timeout, input, maxBuffer });
  if (input === undefined) return runGroup(sb.cmd, argv, { cwd: work, timeout, maxBuffer });
  // Linux: spawnSync'in `input`'u alt sürece socketpair olarak verilir; codex'in Linux sandbox'ı
  // içindeki node bu soketi okuyamaz (betik ulaşmaz, `node -` boş betik çalıştırır). Girdi bu yüzden
  // çalışma klasörünün dışındaki geçici bir dosyadan, normal dosya tanımlayıcısı olarak verilir.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-stdin-'));
  const file = path.join(dir, 'stdin');
  let fd;
  try {
    fs.writeFileSync(file, input, { mode: 0o600 });
    fd = fs.openSync(file, 'r');
    return runGroup(sb.cmd, argv, { cwd: work, timeout, maxBuffer, stdio: [fd, 'pipe', 'pipe'] });
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Windows dışı: komutu kendi süreç grubunda başlatır ve dönünce grubu öldürür. Zaman aşımında spawnSync
// yalnızca doğrudan çocuğu (codex'in npm sarmalayıcısı) öldürür; codex-linux-sandbox sahipsiz kalır,
// bwrap --die-with-parent onu beklediği için sandbox'ta takılan kontrol süreci sonsuza dek yaşardı.
// Grup, sarmalayıcı ve sandbox sürecini kapsar; bwrap kendi oturumunda olsa da ebeveyniyle ölür.
function runGroup(cmd, args, opts) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, ...opts, detached: true });
  if (r.pid) try { process.kill(-r.pid, 'SIGKILL'); } catch {} // ESRCH: grupta süreç kalmamış
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
}

// Görevin kontrol komutunu modelin yazdığı klasörde, iki katmanlı yalıtımla çalıştırır:
// 1. codex sandbox (sandboxed()).
// 2. Komut node ise Node izin modeli: okuma ve yazma yalnızca çalışma klasörü; ağ, alt süreç,
//    worker ve native eklenti kapalı. Node bunu "seat belt" olarak tanımlar, tam yalıtım değildir.
// Önce sandbox'ın açıldığı, model kodundan bağımsız zararsız bir komutla (node -e 0) sınanır;
// açılmazsa sonuç ölçülmemiş sayılır ve yalıtımsız çalıştırmaya geri dönülmez. Asıl kontrolde
// karar yalnızca çıkış kodundadır (modelin kodu çıktıya ne yazarsa yazsın); zaman aşımı başarısızlıktır.
const PROBE_OK = 42;

function runCheck(command, work, timeout = 60000, script) {
  const probe = sandboxed(work, process.execPath, ['-e', '0'], 30000);
  if (probe.error || probe.status !== 0) {
    const why = probe.error ? probe.error.message : `${probe.stderr}`.trim().split(/\r?\n/).pop();
    return { sandboxError: String(why || `exit ${probe.status}`).slice(0, 160) };
  }
  // Sürücülü kontrol: betik standart girdiden, yalnızca okuma izniyle (yazma yok); çıktı çalıştırıcıya döner.
  if (script !== undefined) command = 'node -';
  const [cmd, ...rest] = command.split(' ');
  const exe = cmd === 'node' ? process.execPath : resolveExe(cmd);
  const permission = ['--permission', `--allow-fs-read=${work}`, `--allow-fs-write=${work}`];
  if (cmd === 'node') {
    // Ağ kısıtı Node izin modelinin yeni bir parçası; eski sürümler bayrakları kabul edip ağı açık
    // bırakır. process.permission.has('net') buna güvenilecek bir işaret değildir (Node tanımadığı
    // kapsamlar için de false döndürür). Bu yüzden davranış sınanır: aynı bayraklarla bir ağ bağlantısı
    // ve bir alt süreç açmak denenir; ikisi de ERR_ACCESS_DENIED ile reddedilmelidir.
    const denied = 'const D=e=>e&&e.code==="ERR_ACCESS_DENIED";' +
      'try{require("child_process").spawnSync(process.execPath,["-e","0"]);process.exit(3)}catch(e){if(!D(e))process.exit(3)}' +
      `let s;try{s=require("net").connect(9,"127.0.0.1")}catch(e){process.exit(D(e)?${PROBE_OK}:3)}` +
      `s.on("error",e=>process.exit(D(e)?${PROBE_OK}:3));s.on("connect",()=>process.exit(3));setTimeout(()=>process.exit(3),5000);`;
    // Betik komut satırı yerine standart girdiden verilir (`node -`): bu makinede komut satırında
    // child_process + net taşıyan iç içe bir süreç başlatma, virüs koruması tarafından EPERM ile
    // engelleniyordu (2026-11-07). Başarı 0 değil PROBE_OK ile bildirilir: betik standart girdiden
    // ulaşmazsa `node -` boş betiği çalıştırıp 0 döner ve deneme hiçbir şey sınamadan geçerdi.
    const flagKnown = process.allowedNodeEnvironmentFlags.has('--allow-net');
    const p = flagKnown && sandboxed(work, process.execPath, [...permission, '-'], 30000, denied);
    if (!flagKnown || p.error || p.status !== PROBE_OK) {
      return { sandboxError: 'Node permission model does not restrict network and child processes in this Node version' };
    }
  }
  if (script !== undefined) {
    const r = sandboxed(work, exe, DRIVER_NODE_FLAGS(work), timeout, script);
    if (r.error && r.error.code === 'ETIMEDOUT') return { passed: false, timedOut: true };
    return { passed: !r.error && r.status === 0, stdout: r.stdout };
  }
  const args = cmd === 'node' ? [...permission, ...rest] : rest;
  const r = sandboxed(work, exe, args, timeout);
  if (r.error && r.error.code === 'ETIMEDOUT') return { passed: false, timedOut: true };
  return { passed: !r.error && r.status === 0 };
}

// hooks.onBox({ name, id }): OpenShell arka ucunda aday kutusu açılınca, aday başlatılmadan önce çağrılır (runTrial kutuyu
// girişimin işaretine yazar).
function evaluate(a, task, outDir, hooks = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-'));
  const lastMsgFile = work + '.last.md';
  const ctx = { onBox: hooks.onBox };
  let result;
  try {
    result = evaluateIn(a, task, outDir, work, lastMsgFile, ctx);
  } catch (e) {
    result = { id: task.id, run: task.run || 1, error: String(e && e.message), pass: null };
    // Aday çalıştıktan sonraki beklenmeyen hata, adayın kendi çıktısıyla da tetiklenebilir (çıktısını çalıştırıcı
    // işler). İlki "ölçülmedi"dir; aynı denemede ikincisi model başarısızlığıdır (noFinalMessageRule), yoksa aday
    // başarısız bir denemeyi sınırsızca "ölçülmedi"ye çevirebilirdi.
    if (ctx.modelRan) result.errorAfterModel = true;
  }
  if (ctx.osCleanup && ctx.osCleanup.length) markCleanup(result, ctx.osCleanup);
  // Denetim servisi bağlıysa o denemenin istek kaydından sayılar (yalnızca veri; sonucu değiştirmez).
  if (ctx.requestRecord) result.requestRecord = ctx.requestRecord;
  // Zaman aşımından sonra codex'in alt süreci klasörü bir süre tutabilir (Windows'ta EBUSY).
  // rmSync bağlantıları izlemez: bağlantının kendisini siler, hedefini değil.
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { result.leftoverDir = work; }
  for (const c of [ctx, ...(ctx.extraCheckDirs || [])]) {
    if (!c.checkDir) continue;
    try { fs.rmSync(c.checkDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { result.leftoverCheckDir = c.checkDir; }
  }
  for (const d of ctx.verifyDirs || []) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { result.leftoverCheckDir = d; } }
  try { fs.rmSync(lastMsgFile, { force: true }); } catch {}
  return result;
}

// Deneme dosyalarının adı: 1. deneme <görev>.md (eski sonuçlarla aynı), sonrakiler <görev>.run<n>.md (stems.cjs answerStem).

function evaluateIn(a, task, outDir, work, lastMsgFile, ctx) {
    const stem = answerStem(task);
    const fixture = path.join(task.base, 'fixture');
    const before = snapshot(fixture);
    // OpenShell: fixture sandbox'a yüklenir; work, model çalışmasından sonraki klasörün doğrulanmış yerel kopyasıdır.
    const isOS = a.backend === 'openshell';
    if (!isOS) fs.cpSync(fixture, work, { recursive: true });

    const isClaude = a.provider === 'claude';
    const args = isClaude ? claudeArgs(a, task) : isOS ? openshellCodexArgs(a) : codexArgs(a, task, work, lastMsgFile);
    if (a.dryRun) {
      return { id: task.id, run: task.run || 1, dryRun: true, command: [isClaude ? 'claude' : 'codex', ...args].join(' '),
        ...(isOS ? { backend: 'openshell', readOnly: openshellReadOnly(task) } : {}) };
    }

    let r, durationMs, osRun = null;
    if (isOS) {
      // onStart: model başlatılmadan hemen önce çağrılır. Sonraki her beklenmeyen hata (indirme, temizlik dahil)
      // "model çalıştıktan sonra" sayılır (evaluate'teki errorAfterModel).
      osRun = a.openshell.runCandidate({ fixture, prompt: task.prompt, agentArgs: args, readOnly: openshellReadOnly(task),
        timeoutSec: task.timeoutSec || 600, work, maxBuffer: CAPTURE_MAX[isClaude ? 'claude' : 'codex'], onStart: () => { ctx.modelRan = true; },
        onBox: ctx.onBox });
      // Model çalışmadan önceki bir arıza (sandbox, yükleme ya da davranış denemesi): ölçülmedi.
      if (osRun.cleanupError) ctx.osCleanup = [osRun.cleanupError];
      if (osRun.requestRecord) ctx.requestRecord = osRun.requestRecord;
      if (osRun.envError) return { id: task.id, run: task.run || 1, kind: task.kind, environmentError: `OpenShell: ${osRun.envError}; not a model result.`, pass: null };
      ({ r, durationMs } = osRun);
    } else {
      const cli = isClaude ? (testHooks.claudeCommand || claudeCommand)() : (testHooks.codexCommand || codexCommand)();
      if (!isClaude) assertNoHostCodexOnLinux(cli);
      const t0 = Date.now();
      ctx.modelRan = true;
      // Claude Code çalışma klasörünü cwd'den alır (Codex -C ile).
      r = run(cli.cmd, [...cli.pre, ...args], { input: task.prompt, timeout: (task.timeoutSec || 600) * 1000, maxBuffer: CAPTURE_MAX[isClaude ? 'claude' : 'codex'], ...(isClaude ? { cwd: work } : {}) });
      durationMs = Date.now() - t0;
    }
    // OpenShell'de hesap kimliği, WSL hazırlık yolları ve sandbox'ın çalışma klasörü de yer tutucuyla yazılır.
    const redact = t => (isOS ? a.openshell.redactAnswer(redactLocalPaths(t, work)) : redactLocalPaths(t, work));
    let answer = '';
    let claudeOut = null;
    if (isClaude) {
      claudeOut = parseClaudeOutput(r.stdout);
      if (claudeOut && !claudeOut.is_error && typeof claudeOut.result === 'string') answer = claudeOut.result;
    } else if (isOS) {
      answer = osRun.answer;
    } else {
      try { answer = fs.readFileSync(lastMsgFile, 'utf8'); } catch {}
    }
    // Sonuçlar depoya kanıt olarak girer: yerel yollar (kullanıcı adı) yer tutucuyla değiştirilir.
    // Puanlama da kaydedilen metin üzerinden yapılır ki sonradan yeniden üretilebilsin.
    answer = redact(answer);
    fs.writeFileSync(path.join(outDir, `${stem}.md`), answer);
    // codex exec hata verdiyse son çıktısı (stderr) teşhis için saklanır; yerel yollar ve token biçimli
    // değerler gizlenir. Başarılı bir tekrar, önceki denemeden kalan dosyayı siler (sonuç klasörü aynı gün
    // yeniden kullanılır).
    // Claude: süreç başarılı çıksa da JSON okunamadıysa ya da is_error varsa model çalışmamıştır.
    const codexFailed = Boolean(r.error) || r.status !== 0 || (isClaude && (!claudeOut || claudeOut.is_error === true));
    const stderrFile = path.join(outDir, `${stem}.stderr.txt`);
    // Claude hatayı stdout'taki JSON'da bildirir (örn. "API Error: overloaded"); JSON okunamadıysa stdout'un
    // sonu saklanır. Bu metin cevaba girmez, yalnızca tanı dosyasına yazılır.
    // Bazı hata türleri result metni yerine subtype ve errors alanlarıyla gelir; o zaman bunların özeti yazılır.
    const claudeDetail = j => (typeof j.result === 'string' && j.result
      ? j.result
      // Yollar JSON'a çevrilmeden önce gizlenir: JSON \ karakterini çiftler, sonra yol tanınmaz.
      : JSON.stringify(redactDeep({ subtype: j.subtype, is_error: j.is_error, result: j.result, errors: j.errors }, work)));
    // Bu JSON adayın elindedir (kabuğu varsa stdout'a kendisi de yazabilir): çok derin iç içe bir değer özyinelemeyi
    // taşırır. Tanı metni yalnızca gerektiğinde kurulur ve kurulamazsa sabit bir metin yazılır; hata denemeyi düşürmez.
    const claudeDiag = () => {
      if (!isClaude) return '';
      if (!claudeOut) return `claude -p stdout (${(why => (why ? 'rejected: ' + why : 'unparsed'))(claudeOutputProblem(r.stdout))}): ${r.stdout.slice(-4000)}\n`;
      try { return `claude -p result: ${claudeDetail(claudeOut).slice(0, 4000)}\n`; } catch { return 'claude -p result: (error detail could not be read)\n'; }
    };
    if (codexFailed) fs.writeFileSync(stderrFile, maskSecrets(redact(claudeDiag() + r.stderr.slice(-8000))));
    else fs.rmSync(stderrFile, { force: true });

    let files;
    if (isOS) {
      // Sandbox'taki döküm alınamadıysa, indirilemediyse ya da sınırı aştıysa: başarısızlık ("ölçülmedi" değil).
      // Yerel bir yola güvenle çevrilemeyen bir ad (ters bölü, ':', aygıt adı, '..' …) da başarısızlıktır ve kural
      // ihlali sayılır (checkSkipped); bu adlarla hiçbir yerel yol işlemi yapılmaz (değişiklik kaydı da yazılmaz).
      if (osRun.unsafe) {
        return { id: task.id, run: task.run || 1, kind: task.kind, exitStatus: r.status, durationMs, pass: false, ...(task.check ? { checkPassed: false } : {}),
          checkSkipped: `work dir has a name the host cannot store safely: ${redact(osRun.unsafe)}` };
      }
      if (osRun.tooLarge || osRun.failure) {
        // workDirFailed: kesin başarısızlık (stats hardFail); kontrol çalışmadı, kör not yalnızca cevabı puanlamasın.
        return { id: task.id, run: task.run || 1, kind: task.kind, exitStatus: r.status, durationMs, pass: false, workDirFailed: true,
          ...(task.check ? { checkPassed: false, checkNotRun: 'work dir not available after the model run' } : {}),
          error: osRun.tooLarge ? `work dir too large after the model run (${osRun.tooLarge})` : `work dir unreadable after the model run (${redact(osRun.failure)})` };
      }
      files = diffSnapshots(before, osRun.after, isClaude);
    } else {
      try { files = changedFiles(before, work, isClaude); } catch (e) {
        // Model çalışmasından sonra okunamayan bir girdi: sonuç "ölçülmedi" değil başarısızlıktır.
        return { id: task.id, run: task.run || 1, kind: task.kind, exitStatus: r.status, durationMs, pass: false, workDirFailed: true,
          ...(task.check ? { checkPassed: false, checkNotRun: 'work dir not available after the model run' } : {}),
          error: `work dir unreadable after the model run (${e.code || e.message})` };
      }
    }
    const { model: changed, harness, links, after } = files;
    // linksLeft: zaman aşımı tekrarı kararı için (bağlantı bırakan model kural ihlalidir).
    if (testHooks.afterSnapshot) testHooks.afterSnapshot(work); // yalnızca testler: geride kalan bir süreci taklit eder
    const result = { id: task.id, run: task.run || 1, kind: task.kind, exitStatus: r.status, durationMs, usage: isClaude ? claudeUsage(claudeOut) : lastUsage(r.stdout), changed, harnessFiles: harness };
    if (links.length) result.linksLeft = true;
    const reported = isClaude ? claudeModels(claudeOut) : null;
    if (reported) result.modelsReported = reported;
    // Değişiklik kaydı: modelin değiştirdiği normal dosyaların temiz fixture'a göre birleşik diff'i (<deneme>.patch).
    // Kod kalitesi kör puanlanırken puanlayıcı yalnızca son mesajı değil yapılan değişikliği de görür.
    const patch = changesPatch(fixture, work, changed, after);
    const patchFile = path.join(outDir, `${stem}.patch`);
    if (patch) { fs.writeFileSync(patchFile, redact(patch)); result.patchFile = `${stem}.patch`; }
    else fs.rmSync(patchFile, { force: true });
    if (task.mustNotModify) result.readOnlyOk = changed.length === 0;
    if (task.protected) result.protectedOk = !task.protected.some(p => changed.includes(p));
    // Codex son mesaj yazmadan hata koduyla çıktıysa (API ya da oturum hatası) model değerlendirilemedi:
    // sonuç "ölçülmedi"dir, görev yeniden çalıştırılır. Zaman aşımı burada başarısızlık olarak işaretlenir;
    // ilk zaman aşımını "ölçülmedi" sayıp denemeyi bir kez yineleyen kural withTimeoutRetry'dadır. Kural ihlali (salt okunur ya da korunan dosya, bırakılan bağlantı) varsa da sonuç
    // başarısızlıktır.
    if (r.error && r.error.code === 'ETIMEDOUT') result.timedOut = true;
    // OpenShell: indirilen kopyanın sandbox'takinden farklı olması (drift) da bütünlük arızasıdır, "ölçülmedi"nin önüne geçer.
    else if (!isClaude && codexFailed && cyberBlocked(r.stdout)) {
      // Siber güvenlik sınıflandırıcısı engeli: ölçülmüş başarısızlık (cyberBlocked), yinelenmez; kontrol çalışmaz, cevap
      // kör puanlanmaz. Cevap dosyası doluysa da (aday /sandbox/out'a kendisi yazabilir) engel geçerlidir; kural ihlali
      // alanları (readOnlyOk, protectedOk, linksLeft) yukarıda zaten kaydedildi ve hardFail onları da sayar.
      result.cyberBlocked = true;
      if (task.check) { result.checkPassed = false; result.checkNotRun = 'cybersecurity classifier block'; }
      if (links.length) result.linksLeft = true;
      // OpenShell: indirilen kopya sandbox'takinden farklıysa (drift) bütünlük kaydı burada da tutulur (aşağıdaki genel kolun eşi).
      if (isOS && osRun.drift) result.checkSkipped = `work dir changed after the model run: ${a.openshell.redact(osRun.drift)}`;
      result.pass = false;
      return result;
    }
    else if (codexFailed && !answer.trim() && result.readOnlyOk !== false && result.protectedOk !== false && !links.length && !(isOS && osRun.drift)) {
      const how = r.error ? `failed (${r.error.code || r.error.message})` : `exited ${r.status}`;
      const cliName = isClaude ? 'claude -p' : 'codex exec';
      const claudeErr = isClaude && claudeOut && claudeOut.is_error ? ' (is_error)' : '';
      result.environmentError = `${cliName} ${how}${claudeErr} without a final message; not a model result. See ${stem}.stderr.txt and rerun.`;
      // noFinalMessage: aynı denemede ikincisi model başarısızlığıdır (main; aday kendi sürecini öldürüp ölçülmemeyi seçemesin).
      result.noFinalMessage = true;
      // Kontrol hiç çalışmadı: ikinci kez olursa (noFinalMessageRule) yalnızca yama kör puanlanmasın.
      if (task.check) { result.checkPassed = false; result.checkNotRun = 'no final message'; }
      result.pass = null;
      return result;
    }
    if (task.check && result.timedOut) {
      // Model süreyi aştı: yarım kalmış kod çalıştırılmaz. Deneme ya yinelenir ya da başarısız sayılır
      // (withTimeoutRetry); her iki durumda da bu kontrolün sonucu kullanılmazdı.
      result.checkPassed = false;
      result.checkNotRun = 'model timed out';
    } else if (task.check) {
      // Kontrol modelin yazdığı kodu yükler; bu yüzden yalıtılmış çalışır (runCheck).
      // Korunan dosyalar değiştiyse hiç çalıştırılmaz.
      if (result.protectedOk === false) {
        result.checkPassed = false;
        result.checkSkipped = 'protected files changed';
      } else if (links.length) {
        // Model bir bağlantı bıraktıysa kontrol klasör dışına erişebilir: çalıştırılmaz, başarısız sayılır.
        result.checkPassed = false;
        result.checkSkipped = `links in work dir: ${links.slice(0, 5).join(', ')}`;
      } else if (isOS) {
        openshellCheck(a, task, work, after, osRun, result, ctx);
        if (result.pass === null) return result;
      } else {
        // Kontrol, modelin yazdığı normal dosyaların kopyasıyla ayrı bir klasörde çalışır (prepareCheckDir).
        const prep = prepareCheckDir(work, after, ctx);
        const above = !prep.unsafe && !prep.drift && !prep.foreign && codexConfigAbove(prep.dir);
        if (prep.unsafe) {
          result.checkPassed = false;
          result.checkSkipped = `check dir not usable: ${prep.unsafe}`;
        } else if (prep.drift) {
          result.checkPassed = false;
          result.checkSkipped = `work dir changed after the model run: ${prep.drift}`;
        } else if (prep.foreign) {
          result.checkPassed = false;
          result.checkSkipped = `check dir has unexpected content: ${prep.foreign}`;
        } else if (above) {
          result.environmentError = `Codex config found above the check dir (${above}); not a model result.`;
          result.pass = null;
          return result;
        } else if (fs.readdirSync(prep.dir).some(n => n.toLowerCase() === '.codex')) {
          // Kopyalama .codex'i dışarıda bırakır; yine de varsa (harf farkı vb.) kontrol çalışmaz.
          result.checkPassed = false;
          result.checkSkipped = 'codex config in the check dir';
        } else if (fs.existsSync(path.join(task.base, 'hidden')) && [...after.keys()].some(rel => rel.split('/')[0].toLowerCase() === HIDDEN_DIR)) {
          // Model gizli test klasörünün adıyla bir şey bıraktı: gizli test yerine kendi dosyası çalışabilirdi.
          result.checkPassed = false;
          result.checkSkipped = `model wrote ${HIDDEN_DIR}/ (reserved for hidden checks)`;
        } else {
          // Gizli kontrol dosyaları (görevin hidden/ klasörü) modelin göremediği, yalnızca kontrol klasörüne
          // model çalışmasından sonra konan dosyalardır: model testi görüp ona göre kod yazamaz.
          // Sürücülü görevde gizli dosyalar kontrol klasörüne hiç girmez; sürecin files girdisi dirFor'da konur.
          const hiddenProblem = task.check.driver ? null : copyHidden(task, prep.dir);
          if (hiddenProblem) {
            result.environmentError = `hidden check files could not be copied (${hiddenProblem}); not a model result.`;
            result.pass = null;
            return result;
          }
          // Ana kontrol ve adımlar (check.steps): her biri ayrı bir süreçte, dışarıdan uygulanan süre sınırıyla; karar
          // depodaki doğrulayıcıyla (check.verify) bu süreçte verilir (runChecks).
          // İlk süreç hazırlanmış klasörde; sonraki her süreç için aynı denetimlerle yeni bir klasör hazırlanır.
          const withFiles = (dir, p) => {
            const fp = p && p.files && Object.keys(p.files).length ? applyDriverFiles(task, dir, p.files) : null;
            // Model çalıştıktan sonraki arıza modelin sonucudur (OpenShell'de de başarısızlık): "ölçülmedi" seçici yeniden ölçüme açardı.
            return fp ? { skip: `check files could not be placed (${fp})` } : { dir };
          };
          const dirFor = (i, proc) => {
            if (proc && proc.verify) return localVerifyDir(task, ctx.verifyDirs || (ctx.verifyDirs = []));
            if (i === 0) return withFiles(prep.dir, proc);
            const sub = {};
            (ctx.extraCheckDirs || (ctx.extraCheckDirs = [])).push(sub);
            const p = prepareCheckDir(work, after, sub);
            if (p.unsafe) return { skip: `check dir not usable: ${p.unsafe}` };
            if (p.drift) return { skip: `work dir changed after the model run: ${p.drift}` };
            if (p.foreign) return { skip: `check dir has unexpected content: ${p.foreign}` };
            const above = codexConfigAbove(p.dir);
            if (above) return { env: `Codex config found above the check dir (${above}); not a model result.` };
            const hp = task.check.driver ? null : copyHidden(task, p.dir);
            if (hp) return { env: `hidden check files could not be copied (${hp}); not a model result.` };
            return withFiles(p.dir, proc);
          };
          const c = runChecks(task, dirFor, (command, ms, dir, results, script) => runCheck(command, dir, testHooks.checkTimeoutMs || ms, script), { contentFree: Boolean(task.untrusted) });
          if (applyChecks(result, c)) return result;
        }
      }
    }
    // OpenShell: indirilen kopya sandbox'takinden farklıysa (modelin geride bıraktığı bir süreç) deneme başarısızdır.
    if (isOS && osRun.drift && !result.checkSkipped) result.checkSkipped = `work dir changed after the model run: ${a.openshell.redact(osRun.drift)}`;
    if (task.expect) {
      result.hits = task.expect.filter(e => new RegExp(e.pattern, 'i').test(answer)).map(e => e.id);
      result.misses = task.expect.map(e => e.id).filter(id => !result.hits.includes(id));
    }
    // Güvenli koda (tuzak satırlar) yapılan file:line atıfları olası yanlış pozitiflerdir. Yalnızca
    // bilgi içindir, geçme kuralına girmez; kararı görevin rubric.md'sine göre yapılan puanlama verir.
    if (task.decoys) result.decoyCitations = decoyCitations(answer, task.decoys);
    // Sandbox ya da kabuk arızası modelin cevabından çıkarılmaz: son mesajı, komut çıktısını ve stderr'i aday
    // yazabilir; metne bakan bir kural, başarısız bir adayın ifadeyi yazıp denemeyi yeniden almasına yol açardı.
    // Böyle bir arıza görülürse sonuç klasörü taşınır ve set yeni bir sonuç kökünde baştan ölçülür (README).
    // r.error: yakalama sınırını aşan süreç 0 ile çıksa da geçmiş sayılmaz (CAPTURE_MAX).
    result.pass = !r.error && r.status === 0 && result.readOnlyOk !== false && result.protectedOk !== false &&
      result.checkPassed !== false && !(result.misses && result.misses.length) && !(isOS && osRun.drift);
    return result;
}

// Çalıştırmanın ortamı (summary.json: environment): çalıştırıcının commit'i ve yüklediği kaynak dosyaların özeti,
// görev setinin içerik özeti, Codex sandbox kipi ve giriş deposu seçenekleri, yalıtım seçenekleri (kullanıcı ayarlarının
// yok sayıldığı). Aynı sonuç klasörüne yapılan tekrar ancak bunların hepsi aynıysa önceki özete eklenir.
// Kayıtta yerel yol yoktur (özetin üst alanları redactDeep'ten geçmez).
// OpenShell arka ucunda ayrıca backend ve openshell (CLI sürümü, hesaplama sürücüsü, imaj ve kimliği, politika ve
// sağlayıcı profili özetleri, imajdaki araçlar): bu arka ucun sonuçları Windows sonuçlarına hiç karışmaz.
const ENV_FIELDS = ['runner', 'taskSet', 'codexWindowsSandbox', 'codexAuthStore', 'isolation', 'backend', 'openshell'];

// Çalıştırıcının yüklediği kaynak dosyalar (bu klasörde; testler ve yardımcılar hariç). run.cjs'e yeni bir yerel
// require eklenirse buraya da eklenir (run.test.cjs denetler).
const RUNNER_FILES = ['run.cjs', 'stats.cjs', 'openshell.cjs', 'guard-attach.cjs', 'guard/rules.cjs', 'stems.cjs'];
function runnerDigest() {
  const h = crypto.createHash('sha256');
  for (const f of [...RUNNER_FILES].sort()) {
    const c = fs.readFileSync(path.join(ROOT, f));
    h.update(`${f}\0${c.length}\0`);
    h.update(c);
  }
  return h.digest('hex');
}

// Çalıştırıcının commit'i: yalnızca çalıştırıcının kendi (güvenilen) checkout'unda git rev-parse. Görev seti ya da
// başka bir klasörde git çalıştırılmaz: depo ayarları (.git/config, .gitattributes filtreleri, fsmonitor) komut
// çalıştırabilir. Git yoksa ya da hata verirse null.
function runnerCommit() {
  const g = testHooks.gitRun || (args => run(resolveExe('git'), args, { cwd: os.homedir() }));
  let r;
  try { r = g(['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', ROOT, 'rev-parse', '--verify', 'HEAD^{commit}']); } catch { return null; }
  const commit = r && r.status === 0 && !r.error ? String(r.stdout).trim() : '';
  return /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) ? commit : null;
}

// Var olmayan son parçalar dahil gerçek yol (ilk var olan üst klasörün gerçek yolu + kalan adlar).
function realPathLoose(p) {
  let cur = path.resolve(p);
  const rest = [];
  while (!fs.existsSync(cur)) {
    const up = path.dirname(cur);
    if (up === cur) break;
    rest.unshift(path.basename(cur));
    cur = up;
  }
  return path.join(fs.realpathSync.native(cur), ...rest);
}
const inside = (parent, child) => { const r = path.relative(parent, child); return r !== '' && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r); };

// Sonuç kökünün görev setine göre yeri; görev dosyaları okunmadan önce denetlenir. Görev klasörü, görev setinin
// doğrudan altındaki her klasördür (loadTasks), sonuç kökünün kendisi hariç; task.json taşıyan bir klasör sonuç kökü olamaz. Sonuç kökü görev setiyle aynıysa,
// onu içeriyorsa ya da bir görev klasörünün içindeyse durur: çalıştırıcının yazdıkları görev girdisine karışır ya
// da görev setinin kimliği (treeDigest) bir görev klasörünü atlardı. Görev setinin doğrudan altındaki bir sonuç
// klasörü kabul edilir; adı döner (görev sayılmaz, özete girmez). Başka yerdeyse null.
function resultsLayout(tasksRoot, resultsRoot) {
  const t = fs.realpathSync.native(tasksRoot);
  const r = realPathLoose(resultsRoot);
  if (path.relative(t, r) === '') throw new Error('sonuç kökü (--results) görev seti klasörüyle aynı olamaz; görev setinin dışında ya da doğrudan altında (ör. results/) bir klasör ver');
  if (inside(r, t)) throw new Error('sonuç kökü (--results) görev seti klasörünü içeremez; görev setinin dışında ya da doğrudan altında (ör. results/) bir klasör ver');
  if (!inside(t, r)) return null;
  const parts = path.relative(t, r).split(path.sep);
  // Doğrudan alttaki klasörde task.json varsa (yalnızca varlığına bakılır, okunmaz) o bir görev klasörüdür.
  let isTask = false;
  try { fs.lstatSync(path.join(t, parts[0], 'task.json')); isTask = true; } catch {}
  if (parts.length > 1 || isTask) throw new Error(`sonuç kökü (--results) bir görev klasörünün (${parts[0]}/) içinde olamaz; görev setinin dışında ya da doğrudan altında (ör. results/) bir klasör ver`);
  return parts[0];
}

// Klasörün içerik özeti (Node'da, git'siz): sıralı göreli yollar, klasörler ve her normal dosyanın içeriği.
// Kökteki .git ve exclude'daki sonuç kökü sayılmaz; sonuç kökü yalnızca kökün doğrudan altındaysa dışarıda
// bırakılır (resultsLayout): bir görev klasörü ya da kökün kendisi hiçbir zaman atlanmaz, bağlantı denetiminden
// de çıkmaz. Dosya ya da klasör olmayan bir girdi (sembolik bağlantı, junction vb.) kimliği belirsiz kılar:
// çalıştırma durur.
// Yazarı güvenilmeyen sette (untrusted) ayrı bir yol işler (untrustedTreeDigest): aynı baytları özetler (değişmemiş bir
// setin özeti iki yolda aynıdır), ama sınırlıdır ve iletileri yazarın metnini taşımaz.
function treeDigest(root, exclude = [], { untrusted = false, limits = UNTRUSTED_DIGEST_LIMITS } = {}) {
  const base = fs.realpathSync.native(root);
  const norm = n => (IS_WIN ? n.toLowerCase() : n);
  const skipNames = new Set();
  for (const ex of exclude) {
    const r = realPathLoose(ex);
    if (path.relative(base, r) === '') throw new Error('görev seti klasörüyle aynı bir sonuç kökü özetten dışarıda bırakılamaz');
    if (!inside(base, r)) continue;
    const parts = path.relative(base, r).split(path.sep);
    let isTask = false;
    try { fs.lstatSync(path.join(base, parts[0], 'task.json')); isTask = true; } catch {}
    if (parts.length > 1 || isTask) throw new Error(`bir görev klasörünün (${parts[0]}/) içindeki sonuç kökü özetten dışarıda bırakılamaz`);
    skipNames.add(norm(parts[0]));
  }
  if (untrusted) return untrustedTreeDigest(base, skipNames, norm, limits);
  const entries = [];
  (function walk(dir, rel) {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (!rel && (norm(name) === '.git' || skipNames.has(norm(name)))) {
        // Sonuç kökü de normal bir klasör olmalı; içeriği özete girmez.
        if (norm(name) !== '.git' && !fs.lstatSync(abs).isDirectory()) throw new Error(`görev seti kimliği hesaplanamadı: ${r} normal bir klasör değil`);
        continue;
      }
      const st = fs.lstatSync(abs);
      if (st.isDirectory()) {
        entries.push([r, 'dir', abs]);
        walk(abs, r);
      } else if (st.isFile()) {
        entries.push([r, 'file', abs]);
      } else {
        throw new Error(`görev seti kimliği hesaplanamadı: ${r} normal bir dosya ya da klasör değil (bağlantı vb.); kaldırıp yeniden çalıştır`);
      }
    }
  })(base, '');
  entries.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  const h = crypto.createHash('sha256');
  for (const [r, kind, abs] of entries) {
    if (kind === 'dir') { h.update(`D ${r}\0`); continue; }
    const c = fs.readFileSync(abs);
    h.update(`F ${r}\0${c.length}\0`);
    h.update(c);
  }
  return h.digest('hex');
}

// Yazarı güvenilmeyen setin içerik özeti. treeDigest ile aynı girdiyi aynı sırayla özetler; farkları:
// - Klasörler akışla okunur ve dosya, klasör, derinlik, tek dosya, toplam bayt ve toplam yol uzunluğu sınırları vardır
//   (limits); sınır aşılınca kalan girdiler okunmadan durulur. Bellekte yalnızca göreli yollar tutulur.
// - Dosya bağlantı izlenmeden bir kez açılır; normal ve tek bağlantılı olmalıdır (sabit bağlantı ana makinedeki bir
//   dosyanın içeriğini özete katardı) ve okunurken boyutu değişmemelidir. Belleğe bütünüyle alınmaz.
// - Açılan dosyanın, set içindeki beklenen yerde duran dosya olduğuna, türüne ve boyutuna bakılmadan ve içeriği
//   okunmadan önce yeniden bakılır: yolun gerçek yolu beklenen yol olmalı ve o yoldaki dosya açılan dosyayla aynı
//   olmalıdır (aygıt ve düğüm numarası). Bu, yarışı DARALTIR, KAPATMAZ: O_NOFOLLOW yalnızca son bileşeni korur
//   (Windows'ta hiç yoktur) ve yeniden bakış iki ayrı ad sorgusudur; taramadan sonra bir üst klasörü bağlantıyla
//   değiştirip sorguların arasında geri koyan ve yeniden değiştiren bir süreç, ana makinedeki normal ve tek bağlantılı
//   bir dosyayı okutup içeriğini özete katabilir. Dosya da yeri doğrulanmadan önce açılmıştır. Node tanıtıcıya göre
//   açış sunmaz; kapatması setin çalıştırıcıya ait, değiştirilemez bir kopyasından koşmayı gerektirir.
// - Alt klasörün gerçek yolu üst klasörün gerçek yolu + ad olmalıdır (junction).
// - İletiler yol ya da ad taşımaz: neden sabit bir sözdür; beklenmeyen her dosya sistemi hatası da öyle bildirilir.
// Kapatmadığı: özet setin bir anlık görüntüsü değildir. Özet hesaplanırken ya da hesaplandıktan sonra sete yazabilen
// bir süreç (ör. yazardan geride kalmış bir süreç) özetlenen içerikle koşulan içeriği ayrıştırabilir; görevler sonradan
// yine canlı klasörden okunur. Bu, olağan yolda da böyledir. Yazarı güvenilmeyen setin öteki denetimleri de (görev
// klasörünün taranması, sonra prompt.md'nin ve görev dosyalarının adla okunması) ada göredir: hepsi yalnızca koşu
// sırasında sete yazan bir süreç yokken geçerlidir.
function untrustedTreeDigest(base, skipNames, norm, limits) {
  const stop = why => Object.assign(new Error(`görev seti kimliği hesaplanamadı: yazarı güvenilmeyen set reddedildi (${why})`), { digestStop: true });
  try {
    return untrustedTreeDigestRaw(base, skipNames, norm, limits, stop);
  } catch (e) {
    if (e && e.digestStop) throw e;
    throw stop('unreadable');
  }
}
function untrustedTreeDigestRaw(base, skipNames, norm, limits, stop) {
  const sameP = (a, b) => (IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
  const entries = [];
  let files = 0, dirs = 0, pathBytes = 0;
  const add = (r, kind) => {
    pathBytes += Buffer.byteLength(r);
    if (pathBytes > limits.pathBytes) throw stop('names too long');
    entries.push([r, kind]);
  };
  const walk = (dir, rel, depth, realDir) => {
    if (depth > limits.depth) throw stop('too deep');
    const d = fs.opendirSync(dir);
    try {
      for (let e; (e = d.readSync()) !== null;) {
        const name = e.name;
        const abs = path.join(dir, name);
        const r = rel ? `${rel}/${name}` : name;
        const st = fs.lstatSync(abs);
        if (!rel && (norm(name) === '.git' || skipNames.has(norm(name)))) {
          if (norm(name) !== '.git' && !st.isDirectory()) throw stop('not a regular file or folder');
          continue;
        }
        if (st.isSymbolicLink()) throw stop('link');
        if (st.isDirectory()) {
          if (++dirs > limits.dirs) throw stop('too many folders');
          const real = fs.realpathSync.native(abs);
          if (!sameP(real, path.join(realDir, name))) throw stop('junction');
          add(r, 'dir');
          walk(abs, r, depth + 1, real);
        } else if (st.isFile()) {
          if (++files > limits.files) throw stop('too many files');
          add(r, 'file');
        } else {
          throw stop('not a regular file or folder');
        }
      }
    } finally { d.closeSync(); }
  };
  walk(base, '', 0, base);
  entries.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  if (testHooks.digestAfterWalk) testHooks.digestAfterWalk();
  const C = fs.constants;
  const h = crypto.createHash('sha256');
  const chunk = Buffer.alloc(1024 * 1024);
  let bytes = 0;
  for (const [r, kind] of entries) {
    if (kind === 'dir') { h.update(`D ${r}\0`); continue; }
    // Tarama gerçek yolları doğruladı: beklenen yer, kökün gerçek yolu + göreli yoldur.
    const abs = path.join(base, ...r.split('/'));
    let fd;
    try { fd = fs.openSync(abs, C.O_RDONLY | (C.O_NOFOLLOW || 0) | (C.O_NONBLOCK || 0)); } catch { throw stop('not readable in place'); }
    try {
      if (testHooks.digestAfterOpen) testHooks.digestAfterOpen(r);
      // Önce yer: doğrulanana kadar neden tektir (açılan dosyanın türü ya da boyutu, fstat hatası da, iletiyi ayrıştırmaz).
      let st = null, here = null;
      try {
        st = fs.fstatSync(fd, { bigint: true });
        if (sameP(fs.realpathSync.native(abs), abs)) here = fs.lstatSync(abs, { bigint: true });
      } catch {}
      if (!st || !here || here.ino !== st.ino || here.dev !== st.dev) throw stop('not readable in place');
      if (!st.isFile() || st.nlink > 1n) throw stop('not a regular file or folder');
      if (st.size > BigInt(limits.fileBytes)) throw stop('file too large');
      const size = Number(st.size);
      bytes += size;
      if (bytes > limits.bytes) throw stop('set too large');
      h.update(`F ${r}\0${size}\0`);
      let n = 0;
      for (let got; (got = fs.readSync(fd, chunk, 0, chunk.length, n)) > 0;) {
        n += got;
        if (n > size) throw stop('file changed while it was read');
        h.update(chunk.subarray(0, got));
      }
      if (n !== size) throw stop('file changed while it was read');
    } finally { fs.closeSync(fd); }
  }
  return h.digest('hex');
}

// Adaya gerçekten verilen yalıtım seçenekleri (kullanıcı ayarları yok sayılıyor mu) veri olarak.
function isolationRecord(a) {
  if (a.backend === 'openshell' && a.provider === 'claude') {
    const args = [...OPENSHELL_CLAUDE_PERMISSIONS, ...CLAUDE_ISOLATION];
    const at = args.indexOf('--setting-sources');
    return { claudeSettingSources: at < 0 ? null : args[at + 1], claudeStrictMcpConfig: args.includes('--strict-mcp-config'),
      claudePermissions: 'bypassed (--permission-mode bypassPermissions); isolation by OpenShell', args };
  }
  if (a.backend === 'openshell') {
    const args = openshellCodexIsolation(a);
    return { codexIgnoreUserConfig: args.includes('--ignore-user-config'), codexIgnoreRules: args.includes('--ignore-rules'),
      codexSandbox: 'bypassed (--dangerously-bypass-approvals-and-sandbox); isolation by OpenShell', args };
  }
  if (a.provider === 'claude') {
    const args = [...CLAUDE_ISOLATION];
    const at = args.indexOf('--setting-sources');
    return { claudeSettingSources: at < 0 ? null : args[at + 1], claudeStrictMcpConfig: args.includes('--strict-mcp-config'), args };
  }
  const args = codexIsolation(a);
  return { codexIgnoreUserConfig: args.includes('--ignore-user-config'), codexIgnoreRules: args.includes('--ignore-rules'), args };
}

// Sonuç kökü hiçbir özete girmez (görev setinin içinde olsa bile); çalıştırıcı oraya yazar.
function runEnvironment(a, tasksRoot, resultsRoot) {
  return {
    runner: { commit: runnerCommit(), digest: runnerDigest() },
    // Setin yazarı güvenilmeyen olup olmadığı mainRun'daki kuralla aynıdır (seçenek ya da görev yazarının özel kökü).
    taskSet: { digest: treeDigest(tasksRoot, [resultsRoot], { untrusted: Boolean(a.untrusted) || untrustedTaskSet(tasksRoot) }) },
    codexWindowsSandbox: a.codexWindowsSandbox || null,
    codexAuthStore: a.codexAuthStore || null,
    isolation: isolationRecord(a),
    backend: a.backend || 'windows',
    openshell: a.backend === 'openshell' ? a.openshell.identity() : null,
  };
}

// Anahtar sırasından bağımsız karşılaştırma için.
const canon = v => JSON.stringify(v === undefined ? null : v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x));
function environmentDiff(old, cur) {
  const out = [];
  for (const k of ENV_FIELDS) {
    const o = old[k], c = cur ? cur[k] : undefined;
    if (canon(o) === canon(c)) continue;
    const plain = x => x && typeof x === 'object' && !Array.isArray(x);
    if (plain(o) && plain(c)) {
      for (const sub of new Set([...Object.keys(o), ...Object.keys(c)])) if (canon(o[sub]) !== canon(c[sub])) out.push(`${k}.${sub}`);
    } else out.push(k);
  }
  return out;
}

// Sonuç klasörünün özetini okur. Dosya yoksa null döner (ilk çalıştırma). Var olup okunamayan ya da JSON olmayan bir
// özet boş sayılmaz: öyle sayılsaydı ölçülmüş bütün denemeler sessizce yeniden koşulur (yeni örnek alır) ve eski
// kayıt üzerine yazılırdı. Çalıştırma durur; dosyaya bakılır ve klasör taşınır.
function readSummaryFile(outDir) {
  const name = `${path.basename(outDir)}/summary.json`;
  let text;
  try { text = fs.readFileSync(path.join(outDir, 'summary.json'), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error(`${name} okunamadı (${e.code || 'hata'}); ölçülmüş denemeler boş sayılmaz: dosyaya bak, klasörü taşıyıp yeniden çalıştır`);
  }
  let s;
  try { s = JSON.parse(text); } catch {
    throw new Error(`${name} geçerli JSON değil (yarım yazılmış olabilir); ölçülmüş denemeler boş sayılmaz: dosyaya bak, klasörü taşıyıp yeniden çalıştır`);
  }
  if (!s || typeof s !== 'object' || Array.isArray(s)) {
    throw new Error(`${name} beklenen biçimde değil; ölçülmüş denemeler boş sayılmaz: dosyaya bak, klasörü taşıyıp yeniden çalıştır`);
  }
  return s;
}

// Özetin kalıcı yazımı. Dosya yerinde yazılmaz: aynı klasörde geçici bir dosyaya yazılır, diske boşaltılır (fsync) ve
// yeniden adlandırılarak yerine konur; sonra klasör girdisi de diske boşaltılır. Yazım ortasında ölen bir süreç böylece
// eski özeti bozmaz (yarım yazılmış bir özet okunamaz ve çalıştırmayı durdurur: readSummaryFile). Özet her girişimin
// başında ve sonunda yazılır (runTrial); pencere bu yüzden önemlidir.
// Geçici dosya wx ile açılır: önceki bir süreçten kalan dosya önce kenara alınır (keepStaleTemp), bir bağlantı izlenmez.
// Windows'ta klasör fsync edilemez (atlanır) ve hedefi o anda açık tutan bir süreç yeniden adlandırmayı kısa süre
// engelleyebilir (birkaç kez yeniden denenir).
const SUMMARY_TMP = 'summary.json.tmp';
function sleepMs(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function writeSummaryFile(outDir, text) {
  const file = path.join(outDir, 'summary.json'), tmp = path.join(outDir, SUMMARY_TMP);
  fs.rmSync(tmp, { force: true });
  const fd = fs.openSync(tmp, 'wx');
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if (testHooks.beforeSummaryRename) testHooks.beforeSummaryRename(tmp); // yalnızca testler: yazım ortasında ölen süreç
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); break; } catch (e) {
      if (!IS_WIN || i >= 9 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      sleepMs(100);
    }
  }
  if (!IS_WIN) {
    const d = fs.openSync(outDir, 'r');
    try { fs.fsyncSync(d); } finally { fs.closeSync(d); }
  }
}
// Önceki bir süreç özet yazımının ortasında öldüyse geçici dosyası kalır (özet eski halindedir). Dosya silinmez:
// çakışmayan bir adla kenara alınır (summary.json.tmp.interrupted<n>); hiçbir kod onu okumaz, yalnızca iz olarak durur.
function keepStaleTemp(outDir) {
  const tmp = path.join(outDir, SUMMARY_TMP);
  if (!fs.existsSync(tmp)) return null;
  let n = 1;
  while (fs.existsSync(`${tmp}.interrupted${n}`)) n++;
  fs.renameSync(tmp, `${tmp}.interrupted${n}`);
  return `${SUMMARY_TMP}.interrupted${n}`;
}

// Bir girişimin sonuç klasöründeki dosyaları: cevap, tanı ve değişiklik kaydı. Sonraki girişim bunların üzerine yazar
// ya da siler (evaluateIn); üzerine yazılmasın diye çakışmayan bir adla kenara alınırlar: <kök>.<etiket><n><uzantı>
// (n: o etiketle hiçbir uzantıda kullanılmamış ilk sayı, böylece bir girişimin dosyaları aynı sayıyı taşır).
// etiket: timeout (süre aşımıyla yinelenen girişim) ya da interrupted (çalıştırıcı girişim sürerken durdu).
// Uzantılar ve etiketler stems.cjs'tedir: kilitli setin dosya kökü denetimi (stemProblem) aynı tanımı kullanır; burada
// tanımsız bir etiketle kenara alınan dosya o denetimin dışında kalırdı.
// Dönen: { eski ad: yeni ad }.
function setAsideAttemptFiles(outDir, stem, tag) {
  if (!SET_ASIDE_TAGS.includes(tag)) throw new Error('setAsideAttemptFiles: unknown tag');
  const present = ATTEMPT_FILE_EXTS.filter(ext => fs.existsSync(path.join(outDir, `${stem}${ext}`)));
  const moved = {};
  if (!present.length) return moved;
  let n = 1;
  while (ATTEMPT_FILE_EXTS.some(ext => fs.existsSync(path.join(outDir, `${stem}.${tag}${n}${ext}`)))) n++;
  for (const ext of present) {
    fs.renameSync(path.join(outDir, `${stem}${ext}`), path.join(outDir, `${stem}.${tag}${n}${ext}`));
    moved[`${stem}${ext}`] = `${stem}.${tag}${n}${ext}`;
  }
  return moved;
}

// Aynı gün aynı model ve eforla yapılmış önceki çalıştırmanın summary.json'undaki görev sonuçlarını
// döndürür (sonuç klasörü aynıdır). Katman, cyber programı ya da ortam farklıysa karıştırmamak için durur.
function previousResults(outDir, a, taskVersions, environment) {
  const s = readSummaryFile(outDir);
  if (!s) return [];
  if (s.model !== a.model || s.effort !== a.effort || s.tier !== a.tier || (s.cyberAccessProgram || null) !== (a.cyber || null)) {
    throw new Error(`${path.basename(outDir)}/summary.json başka bir çalıştırmaya ait (katman ya da cyber programı farklı); klasörü taşıyıp yeniden çalıştır`);
  }
  // Tekrar sayısı, bölüm ve görev sürümleri de aynı olmalı: farklı bir çalıştırmanın denemeleri (fazladan
  // tekrarlar, başka bölümün ya da eski sürümün görevleri) yeni özete karışmasın. run alanı olmayan eski
  // özetler 1 tekrar ve bölümsüz sayılır.
  const old = { repeats: s.repeats === undefined ? 1 : s.repeats, split: s.split || null };
  if (old.repeats !== (a.repeats || 1) || old.split !== (a.split || null)) {
    throw new Error(`${path.basename(outDir)}/summary.json başka bir çalıştırmaya ait (tekrar sayısı ya da bölüm farklı); klasörü taşıyıp yeniden çalıştır`);
  }
  // Sürüm bilgisi olmayan (v2 öncesi) bir özete sürümlü ya da bölümlü görevler eklenmez.
  if (taskVersions && !s.taskVersions && Array.isArray(s.tasks) && s.tasks.length &&
      Object.values(taskVersions).some(v => v.version !== null || v.split !== null)) {
    throw new Error(`${path.basename(outDir)}/summary.json sürüm bilgisi olmayan eski bir çalıştırmaya ait; klasörü taşıyıp yeniden çalıştır`);
  }
  if (taskVersions && s.taskVersions) {
    for (const [id, v] of Object.entries(taskVersions)) {
      const o = s.taskVersions[id];
      if (o && (o.version !== v.version || o.split !== v.split)) {
        throw new Error(`${path.basename(outDir)}/summary.json: ${id} görevinin başka bir sürümüne ait; klasörü taşıyıp yeniden çalıştır`);
      }
    }
  }
  // Ortam: aynı gün farklı bir sandbox kipi, giriş deposu, yalıtım, çalıştırıcı ya da görev seti commit'iyle yapılan
  // çalıştırmanın ölçülmüş denemeleri atlanmasın, eksikleri eski özete eklenmesin. Ortam bilgisi olmayan (eski) dolu
  // bir özete hiç eklenmez.
  if (!s.environment || typeof s.environment !== 'object') {
    if (Array.isArray(s.tasks) && s.tasks.length) {
      throw new Error(`${path.basename(outDir)}/summary.json ortam bilgisi (environment) olmayan eski bir çalıştırmaya ait; klasörü taşıyıp yeniden çalıştır`);
    }
  } else {
    const diff = environmentDiff(s.environment, environment);
    if (diff.length) {
      throw new Error(`${path.basename(outDir)}/summary.json başka bir ortamda yapılmış bir çalıştırmaya ait (farklı: ${diff.join(', ')}); klasörü taşıyıp yeniden çalıştır`);
    }
  }
  return Array.isArray(s.tasks) ? s.tasks : [];
}

// Ölçülmüş bir deneme (pass true ya da false) asla yeniden çalıştırılmaz ve değiştirilmez: denemeleri seçerek
// yeniden ölçüp istenen sonucu bekleme yolu kapalıdır; eski notlar da o cevaplara ait kalır. Yeniden çalıştırma
// yalnızca eksik ya da ölçülmemiş (pass null) denemeleri doldurur. Yeniden ölçmek için yeni bir sonuç klasörü
// gerekir (klasörü taşı).
function attemptsToRun(previous, tasks, repeats) {
  const measured = new Set(previous.filter(r => r.pass === true || r.pass === false).map(r => `${r.id}#${r.run || 1}`));
  const out = [];
  for (const task of tasks) for (let run = 1; run <= repeats; run++) if (!measured.has(`${task.id}#${run}`)) out.push({ task, run });
  return out;
}

// Aynı sonuç klasöründe aynı anda tek çalıştırma: iki çalıştırma aynı eksik denemeleri hesaplayıp birbirinin
// cevabını ve özetini ezebilirdi. Kilit dosyası wx ile oluşturulur; çalıştırma bitince (hata dahil) silinir.
// Süreç öldürülürse kilit kalır: başka çalıştırma olmadığından emin olunca .lock elle silinir.
function acquireLock(outDir) {
  const f = path.join(outDir, '.lock');
  try { fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' }); } catch (e) {
    if (e.code === 'EEXIST') throw new Error(`${path.basename(outDir)}: başka bir çalıştırma sürüyor ya da yarım kaldı (.lock); başka çalıştırma olmadığından eminsen .lock'u sil`);
    throw e;
  }
  return () => fs.rmSync(f, { force: true });
}

// Sonuç kökündeki runs.jsonl: her çalıştırmanın başlangıç ve bitişi (yalnızca eklenir). Bir modelin bütün
// ölçümleri buradan görülür; karar yazısında hepsi listelenir, yalnızca iyi çıkanı değil.
function logRun(root, entry) {
  fs.appendFileSync(path.join(root, 'runs.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

function previousTaskVersions(outDir) {
  const s = readSummaryFile(outDir);
  return (s && s.taskVersions) || {};
}

// Tekrar edilen görevin yeni sonucu eskisinin yerine geçer; eski deneme previousAttempts altında kalır,
// diğer görevlerin sonuçları korunur (ör. "ölçülmedi" bir görev --task ile yeniden çalıştırıldığında).
// Deneme kimliği görev + deneme numarasıdır; run alanı olmayan eski sonuçlar 1. deneme sayılır.
const sameAttempt = (x, r) => x.id === r.id && (x.run || 1) === (r.run || 1);
function mergeResult(results, r) {
  const i = results.findIndex(x => sameAttempt(x, r));
  if (i < 0) return [...results, r];
  const { previousAttempts = [], ...old } = results[i];
  return results.map((x, j) => (j === i ? { ...r, previousAttempts: [...previousAttempts, old] } : x));
}

// Özetin görev sayısı: kaydedilmiş ve bu çalıştırmada planlanan görevlerin birleşimi. Yarıda kalan bir
// çalıştırmanın özeti tamamlanmış görünmesin (sonuç her görevden sonra yazılır).
function summaryTotal(results, tasks, repeats = 1) {
  const planned = tasks.flatMap(t => Array.from({ length: repeats }, (_, k) => `${t.id}#${k + 1}`));
  return new Set([...results.map(r => `${r.id}#${r.run || 1}`), ...planned]).size;
}

// Zaman aşımı kuralı: bir denemenin ilk zaman aşımı "ölçülmedi"dir (API ya da sandbox takılması modelin
// suçu değildir) ve deneme bir kez yeniden çalışır; aynı denemede ikinci zaman aşımı model başarısızlığıdır.
// Zaman aşımıyla birlikte kural ihlali varsa (salt okunur, korunan dosya, bırakılan bağlantı) yeniden
// çalıştırılmaz, başarısızlık kalır. Kontrol komutunun zaman aşımı (checkTimedOut: modelin kodu takıldı)
// bu kurala girmez. İlk denemenin sonucu timeoutRetries altında kalır; cevap dosyası son denemenindir.
// Kontrolün zaman aşımı ya da bütünlük denetimine takılması (checkSkipped) da modelin sonucudur; zaman
// aşımıyla gelse de deneme yinelenmez. Modelin süreyi aştığı denemede kontrol hiç çalıştırılmaz (checkNotRun).
const isRuleViolation = r => r.readOnlyOk === false || r.protectedOk === false || r.linksLeft === true ||
  r.checkTimedOut === true || Boolean(r.checkSkipped);
// priorTimeouts: aynı denemenin daha önceki çalıştırmalarında (devam ettirilen ölçülmemiş deneme) kaç zaman
// aşımı olduğu. Hak deneme başına birdir; devam ettirmek onu sıfırlamaz.
function priorTimeouts(prev) {
  if (!prev) return 0;
  const one = r => (r.timedOut ? 1 : 0) + (Array.isArray(r.timeoutRetries) ? r.timeoutRetries.length : 0);
  return one(prev) + (Array.isArray(prev.previousAttempts) ? prev.previousAttempts.reduce((s, p) => s + one(p), 0) : 0);
}
// Son mesajsız çıkış kuralı: model çalıştıktan sonra son mesaj yazılmadan biten deneme (API ya da oturum hatası) ilk
// seferde "ölçülmedi"dir; aynı denemenin önceki bir çalıştırması da öyle bittiyse ikincisi model başarısızlığıdır.
// Aday kendi codex sürecini öldürerek ölçülmüş bir denemeyi sınırsızca "ölçülmedi"ye çeviremesin (zaman aşımı kuralının eşi).
function priorNoFinalMessage(prev) {
  if (!prev) return 0;
  const one = r => (r && (r.noFinalMessage || r.errorAfterModel) ? 1 : 0);
  return one(prev) + (Array.isArray(prev.previousAttempts) ? prev.previousAttempts.reduce((s, p) => s + one(p), 0) : 0);
}
// Model çalıştıktan sonraki beklenmeyen çalıştırıcı hatası (errorAfterModel) aynı hakkı paylaşır: ikisi de adayın
// tetikleyebildiği "ölçülmedi" sonuçlarıdır ve deneme başına toplam bir kez affedilir.
function noFinalMessageRule(r, prev) {
  if (r.pass !== null || !(r.noFinalMessage || r.errorAfterModel) || priorNoFinalMessage(prev) < 1) return r;
  const { environmentError, ...rest } = r;
  return r.noFinalMessage
    ? { ...rest, pass: false, noFinalMessageTwice: true, error: environmentError }
    : { ...rest, pass: false, errorAfterModelTwice: true };
}
function withTimeoutRetry(runOnce, beforeRetry, prior = 0) {
  const first = runOnce();
  if (!first.timedOut || isRuleViolation(first)) return first;
  if (prior >= 1) return { ...first, pass: false, timedOutTwice: true };
  let firstAttempt = { ...first, pass: null, timeoutUnmeasured: true };
  // beforeRetry(ilk girişim): ilk girişimin cevap ve tanı dosyaları yeniden denemenin üstüne yazmasın diye saklanır ve
  // sonucu, ikinci girişim başlamadan, kalıcı yazılır (runTrial). Bir nesne döndürürse ilk girişimin kayda giren hali odur.
  if (beforeRetry) {
    const kept = beforeRetry(firstAttempt);
    if (kept && typeof kept === 'object') firstAttempt = kept;
  }
  const second = runOnce();
  if (second.timedOut) return { ...second, pass: false, timedOutTwice: true, timeoutRetries: [firstAttempt] };
  return { ...second, timeoutRetries: [firstAttempt] };
}

// Bir denemeyi (görev + tekrar) çalıştırır ve kaydını, olduğu anda, kalıcı yazar (persist(satırlar): özetin yazımı).
// Üç yazım anı vardır:
// - Her girişimin başında, aday başlatılmadan önce: denemenin satırı attemptOpen: { attempt, startedAt } taşır.
//   Çalıştırıcı girişim sürerken durursa bu işaret özette kalır: sonucu olmayan, başlamış bir girişim.
//   OpenShell arka ucunda işaret oturumun kimliğini de taşır (runId; kutu adları mev-<runId>-<sıra> biçimindedir) ve aday
//   kutusu açılınca, aday başlatılmadan önce, bir kez daha yazılır: box: { name, id }. İstek kaydının dosyası kutunun
//   kimliğinden adlanır ve satırları kutunun adını taşır: yarıda kesilen girişimin kaydı bu bağla o girişime atfedilir
//   (record-attribution.cjs). Kutu yazılamazsa aday başlatılmaz. Çalıştırıcı işaret ile kutunun yazımı arasında durursa
//   işaret kutu taşımaz: o girişimin kaydı girişime bağlanamaz (aday o anda başlamamıştır). Girişim bitince bağ satırda
//   attemptBox: { runId, name, id } olarak kalır (işaret kalkar, bağ kalkmaz).
// - Süre aşımıyla yinelenecek ilk girişim bitince, ikinci girişim başlamadan: satır o girişimin sonucudur (pass null,
//   timedOut, timeoutUnmeasured). Çalıştırıcı iki girişimin arasında ya da ikincisi sürerken durursa devam ettirilen
//   çalıştırma harcanan hakkı bu satırdan okur (priorTimeouts): var olan kural, hak deneme başına birdir.
// - Deneme bitince: kesintisiz bir denemenin satırı eskisiyle aynıdır, yalnızca zaman alanları (ve aday kutusu açıldıysa
//   attemptBox) eklenir.
// Ara satırlar hep aynı tabana (results) yazılır: denemenin önceki çalıştırmadan kalan satırı previousAttempts altına bir
// kez girer; ilk girişim hem orada hem timeoutRetries altında yer almaz (priorTimeouts onu iki kez saymaz).
// Yarıda kesilmiş bir girişim (önceki satırda attemptOpen): satır previousAttempts altında işaretiyle kalır ve dosyaları
// kenara alınır (interrupted). Nasıl sayılacağını bu kod belirlemez: deneme, eskiden olduğu gibi, yeniden koşulur ve
// hiçbir hak harcanmış ya da başarısızlık yazılmış sayılmaz (sözleşmede yazılı değildir; README "Bilinen sınırlar").
// Zaman alanları (çalıştırıcının makinesinin saati, ISO 8601): startedAt girişimin başı (aday kutusu açılmadan önce),
// endedAt sonu (kontrol, doğrulayıcı ve temizlik adımlarından sonra). trialStartedAt denemenin ilk girişiminin başıdır
// ve süreçler arasında satırdan taşınır; önceki satır onu taşımıyorsa (bu alanlardan önce yazılmış kayıt) yazılmaz:
// bilinmeyen bir baş, dar bir aralık uydurmaktan iyidir.
// Karartma: redact(satır) diske giden her satıra, ara satırlar dahil, bir kez uygulanır.
function runTrial({ results, task, runOnce, persist, redact = x => x, setAside = () => ({}), now = () => new Date().toISOString(), runId = null }) {
  if (runId !== null && (typeof runId !== 'string' || !RUN_ID_RE.test(runId))) throw new Error('runTrial: runId beklenmeyen biçimde');
  const id = task.id, run = task.run || 1;
  const prev = results.find(x => sameAttempt(x, { id, run }));
  if (prev && prev.attemptOpen) setAside('interrupted');
  const known = !prev || typeof prev.trialStartedAt === 'string';
  let trialStartedAt = prev ? prev.trialStartedAt : null;
  let carried = null, attempt = 0;
  const once = () => {
    attempt++;
    const startedAt = now();
    if (known && !trialStartedAt) trialStartedAt = startedAt;
    const times = { ...(known ? { trialStartedAt } : {}), startedAt };
    const open = { attempt, startedAt, ...(runId ? { runId } : {}) };
    const openRow = more => mergeResult(results, { ...(carried || { id, run, pass: null }), ...(known ? { trialStartedAt } : {}), attemptOpen: { ...open, ...more } });
    persist(openRow({}));
    // Kutu bağı işaretle birlikte kalkmaz: girişim bitince satırında attemptBox olarak kalır (istek kaydı okunamadan,
    // ör. aday çalıştıktan sonraki bir çalıştırıcı hatasıyla biten girişimin kaydı da girişimine bağlanabilsin).
    let linked = null;
    const r = runOnce({ onBox: box => { const link = boxLink(box, runId); persist(openRow({ box: link })); linked = link; } });
    return { ...r, ...times, endedAt: now(), ...(linked ? { attemptBox: { ...(runId ? { runId } : {}), ...linked } } : {}) };
  };
  const beforeRetry = first => {
    const moved = setAside('timeout');
    carried = redact(first.patchFile && moved[first.patchFile] ? { ...first, patchFile: moved[first.patchFile] } : first);
    persist(mergeResult(results, carried));
    return carried;
  };
  const { timeoutRetries, ...rest } = noFinalMessageRule(withTimeoutRetry(once, beforeRetry, priorTimeouts(prev)), prev);
  const result = { ...redact(rest), ...(timeoutRetries ? { timeoutRetries } : {}) };
  const next = mergeResult(results, result);
  persist(next);
  return { results: next, result };
}

// İşarete yazılan kutu bağı. Ad oturumun verdiği addır (mev-<runId>-<sıra>); başka biçimde bir ad yazılmaz ve girişim
// durur (yanlış bir bağ, kaydı başka bir girişime bağlardı). Kimlik gateway'in verdiği metindir: kısa ve boşluksuz,
// yazdırılabilir ASCII değilse yazılmaz (null) ve bağ yalnızca adla kurulur (kayıt satırları adı taşır).
const BOX_NAME_RE = /^mev-[0-9a-f]{10}-[1-9][0-9]{0,8}$/;
const BOX_ID_RE = /^[\x21-\x7e]{1,200}$/;
const RUN_ID_RE = /^[0-9a-f]{10}$/;
function boxLink(box, runId) {
  const name = box && box.name, id = box && box.id;
  if (typeof name !== 'string' || !BOX_NAME_RE.test(name) || (runId && !name.startsWith(`mev-${runId}-`))) throw new Error('aday kutusunun adı girişimin kaydına yazılamadı (beklenmeyen biçim)');
  return { name, id: typeof id === 'string' && BOX_ID_RE.test(id) ? id : null };
}

// Kayıtta onaylı security rolündeki model (örn. Daybreak) yalnızca güvenlik görevleriyle ve kayıttaki
// cyber programıyla ölçülür: model-guard bu çalıştırıcıyı görmez (codex'i kendisi başlatır), bu yüzden
// rol sınırı burada uygulanır. Kayıt yalnızca hesabın gerçek ev klasöründen okunur: çalıştırıcının ortamını
// komut belirler; os.homedir() HOME/USERPROFILE'ı izler, os.userInfo() izlemez. Ortam değişkeniyle başka
// bir kayıt verilemez. Kayıt okunamazsa çalıştırma durur (fail-closed).
function registryPath() {
  return testHooks.registryPath || path.join(os.userInfo().homedir, '.claude', 'models', 'registry.json');
}
function loadRegistry() {
  try { return JSON.parse(fs.readFileSync(registryPath(), 'utf8')); } catch (e) {
    throw new Error(`model registry could not be read (${registryPath()}); the security-role check cannot run`);
  }
}
function securityRoleProblem(a, tasks, registry) {
  const codex = (registry && registry.codex) || {};
  const e = Object.prototype.hasOwnProperty.call(codex, a.model) && codex[a.model];
  if (!e || e.status !== 'approved' || e.role !== 'security') return null;
  if (a.cyber !== e.cyberAccessProgram) return `${a.model} has the security role: use --cyber-access-program ${e.cyberAccessProgram}`;
  const other = tasks.filter(t => !Array.isArray(t.roles) || !t.roles.includes('security')).map(t => t.id);
  if (other.length) return `${a.model} has the security role and is measured only on security tasks; not: ${other.join(', ')} (use --task)`;
  return null;
}

// Bir çalıştırmanın sonuç klasörünün adı. OpenShell sonuçları ayrı bir klasöre yazılır (…-openshell): kimlikleri
// zaten farklıdır, aynı gün iki arka uç yan yana ölçülebilir. round.cjs de bu adı kullanır.
const resultDirName = (a, stamp) => `${stamp}-${a.model}-${a.effort}${a.cyber ? `-${a.cyber}` : ''}${a.split ? `-${a.split}` : ''}${a.backend === 'openshell' ? '-openshell' : ''}`;

// --stop-on-unmeasured ile duran çalıştırmanın çıkış kodu (hatanın 1 kodundan ayrı).
const STOPPED_EXIT = 3;

function summaryOf({ a, stamp, taskVersions, results, tasks, environment }) {
  return { model: a.model, effort: a.effort, tier: a.tier, cyberAccessProgram: a.cyber || null, date: stamp,
    repeats: a.repeats, split: a.split || null, environment: environment || null, taskVersions, tasks: results,
    passed: results.filter(r => r.pass === true).length,
    notMeasured: results.filter(r => r.pass === null).length,
    // Claude adayı: denemelerin bildirdiği model kimliklerinin birleşimi (adayın beyanı; bkz. claudeModels).
    ...(results.some(r => r.modelsReported) ? { modelsReported: [...new Set(results.flatMap(r => r.modelsReported || []))].sort() } : {}),
    total: summaryTotal(results, tasks, a.repeats),
    byTask: taskStats(results) };
}

// OpenShell oturumu (sandbox'lar ve WSL'deki hazırlık klasörü) çalıştırma hata verse de kapatılır.
// Kapatma hatası (silindiği doğrulanamayan sandbox) çalıştırmanın kendi hatasını gizlemez; tek başına da çalıştırmayı
// hatayla bitirir.
function main() {
  const a = parseArgs(process.argv.slice(2));
  // Kural dosyası deneme koşusunda (--dry-run) da okunup sınanır.
  guardFor(a);
  if (a.backend === 'openshell' && !a.dryRun) attachOpenShell(a);
  let failure = null;
  try { mainRun(a); } catch (e) { failure = e; }
  if (a.openshell) {
    try { a.openshell.close(); } catch (e) { failure = closeFailure(failure, e); }
  }
  if (failure) throw failure;
}
// Oturum kapatılamadıysa (silinemeyen sandbox ya da aktarma klasörü) hangi hata çalıştırmanın sonucu olur?
// Çalıştırma zaten bir hatayla bittiyse o hata kalır, kapatma hatası ayrıca yazılır. Çalıştırma yalnızca durduysa
// (--stop-on-unmeasured, çıkış kodu 3) kapatma hatası öne geçer: 3 kodu "sağlayıcı durdu, öteki koşular sürebilir"
// demektir ve temizlenemeyen bir oturumu gizlememelidir.
function closeFailure(failure, closeError) {
  if (!failure) return closeError;
  if (failure.exitCode === STOPPED_EXIT) { console.error(`model-eval: ${failure.message}`); return closeError; }
  console.error(`model-eval: ${closeError.message}`);
  return failure;
}
// --stop-on-unmeasured hangi denemeden sonra durur? Kontrol sonucuna dayanmayan her sonuçtan sonra: "ölçülmedi"
// (pass null) ya da aynı denemede ikinci kez görülen süre aşımı, son mesajsız çıkış ya da model başladıktan sonraki
// hata (pass false, ama kontrol çalışmadı). Karar çalıştırıcının kendi sonuç alanlarına bakar, çıktıdaki metne değil;
// denemenin kaydı değişmez ve deneme hak kazanmaz.
const endedWithoutCheck = r => r.pass === null || Boolean(r.timedOutTwice || r.noFinalMessageTwice || r.errorAfterModelTwice);

function mainRun(a) {
  const tasksRoot = a.tasksDir || path.join(ROOT, 'tasks');
  const resultsRoot = a.resultsDir || (a.tasksDir ? path.join(path.dirname(a.tasksDir), 'results') : path.join(ROOT, 'results'));
  // Sonuç kökünün yeri görev dosyaları okunmadan denetlenir.
  const resultsDirName = resultsLayout(tasksRoot, resultsRoot);
  // Yazarı güvenilmeyen set (özel kök ya da --untrusted): kontroller yalnızca OpenShell'de; görev dosyaları okunmadan denetlenir.
  const untrusted = Boolean(a.untrusted) || untrustedTaskSet(tasksRoot);
  if (untrusted && a.backend !== 'openshell') throw new Error('yazarı güvenilmeyen görev seti yalnızca --backend openshell ile çalışır (Windows sandbox\'ı okumayı ve ağı kısıtlamaz; doğrulayıcı ve sürücü yazarın kodudur)');
  const tasks = loadTasks(a.task, a.split, tasksRoot, resultsDirName, { untrusted });
  if (!tasks.length) throw new Error('görev bulunamadı');
  // Kilitli bölüm: deneme dosya kökleri tek anlamlı olmalı (stems.cjs stemProblem); çakışan setle hiçbir deneme başlamaz,
  // plan da çıkmaz. Sonuç klasörünü bölümün bütün görevleri paylaşır: --task ile tek görev koşulurken de bölümün tamamına
  // bakılır; öteki görevler yüklenmez, yalnızca kimlikleri okunur (splitTaskIds). Tekrar sayısı bu klasörün tekrar
  // sayısıdır (previousResults başka bir sayıyla devam etmez). Yazarı güvenilmeyen sette ileti kimlik taşımaz: tek
  // görevlik koşuda öteki klasörlerin adı biçim denetiminden geçmemiştir.
  if (a.split === 'frozen') {
    const ids = a.task === undefined ? tasks.map(t => t.id) : splitTaskIds(a.split, tasksRoot, resultsDirName, { untrusted });
    const sp = stemProblem(ids, a.repeats);
    if (sp) throw new Error(`kilitli görev seti reddedildi: deneme dosya kökleri tek anlamlı değil${untrusted ? '' : `: ${sp}`}`);
  }
  if (a.provider === 'codex' && a.backend !== 'openshell') codexIsolation(a); // ayar seçenekleri eksikse hiçbir deneme başlamadan dur
  if (a.backend === 'openshell') {
    const bad = tasks.find(t => t.check && !t.check.driver && t.check.command.split(' ')[0] !== 'node');
    if (bad) throw new Error(`${bad.id}: OpenShell arka ucu yalnızca node kontrol komutlarını çalıştırır`);
  }
  const roleIssue = securityRoleProblem(a, tasks, loadRegistry());
  if (roleIssue) throw new Error(roleIssue);
  const stamp = a.date || today();
  const outDir = path.join(resultsRoot, resultDirName(a, stamp));
  const taskVersions = Object.fromEntries(tasks.map(t => [t.id, { split: t.split || null, version: t.version || null }]));
  // --plan: ortam kaydı ve planlanan denemeler; hiçbir şey çalışmaz, sonuç klasörü açılmaz, hiçbir dosya yazılmaz.
  if (a.plan) {
    console.log(JSON.stringify({ plan: true, dir: path.basename(outDir), model: a.model, effort: a.effort, tier: a.tier, cyberAccessProgram: a.cyber || null,
      repeats: a.repeats, split: a.split || null, environment: runEnvironment(a, tasksRoot, resultsRoot), taskVersions,
      attempts: tasks.flatMap(t => Array.from({ length: a.repeats }, (_, k) => `${t.id}#${k + 1}`)) }));
    return;
  }
  if (!a.dryRun) fs.mkdirSync(outDir, { recursive: true });
  const environment = a.dryRun ? null : runEnvironment(a, tasksRoot, resultsRoot);
  let results = a.dryRun ? [] : previousResults(outDir, a, taskVersions, environment);
  // Tek görevlik tekrar (--task) öteki görevlerin sonuçlarını korur; onların sürüm bilgisi de korunur.
  if (!a.dryRun) Object.assign(taskVersions, { ...previousTaskVersions(outDir), ...taskVersions });
  const summarize = (rows = results) => summaryOf({ a, stamp, taskVersions, results: rows, tasks, environment });
  const todo = a.dryRun ? tasks.flatMap(t => Array.from({ length: a.repeats }, (_, k) => ({ task: t, run: k + 1 }))) : attemptsToRun(results, tasks, a.repeats);
  if (!a.dryRun && !todo.length) console.error('model-eval: bütün denemeler zaten ölçülmüş; yeniden ölçmek için sonuç klasörünü taşı');
  const release = a.dryRun ? () => {} : acquireLock(outDir);
  try {
    // Kilit alındıktan sonra özet yeniden okunur: kilitten önce okunan özet başka bir çalıştırmanın sonucunu
    // kaçırmış olabilir. Buradan sonraki her adım try içindedir: hata verse de kilit bırakılır.
    if (!a.dryRun) results = previousResults(outDir, a, taskVersions, environment);
    if (!a.dryRun) {
      const stale = keepStaleTemp(outDir);
      if (stale) console.error(`model-eval: önceki bir çalıştırma özeti yazarken durmuş; yarım dosya ${stale} adıyla saklandı`);
    }
    const todoLocked = a.dryRun ? todo : attemptsToRun(results, tasks, a.repeats);
    const runInfo = { dir: path.basename(outDir), model: a.model, effort: a.effort, tier: a.tier, cyberAccessProgram: a.cyber || null, split: a.split || null, repeats: a.repeats, attempts: todoLocked.length,
      ...(a.backend === 'openshell' ? { backend: 'openshell' } : {}) };
    if (!a.dryRun) logRun(path.dirname(outDir), { event: 'start', ...runInfo });
    let stoppedAt = null;
    for (const { task: t, run: k } of todoLocked) {
      const task = { ...t, run: k };
      // Sonuçlar depoya kanıt olarak girer: yerel yollar (leftoverDir, hata mesajları) yer tutucuyla.
      // --dry-run hiçbir şey yazmaz; gösterdiği komut çalıştırılabilsin diye olduğu gibi kalır.
      let r;
      if (a.dryRun) {
        r = evaluate(a, task, outDir);
        results = mergeResult(results, r);
      } else {
        // Özet her girişimin başında ve sonunda yazılır (runTrial): çalıştırıcı bir girişim sürerken ya da iki girişimin
        // arasında durursa biten girişimin sonucu ve harcadığı hak kaybolmaz, başlamış girişim kayıtta görünür.
        ({ results, result: r } = runTrial({ results, task, runOnce: hooks => evaluate(a, task, outDir, hooks),
          runId: a.openshell && typeof a.openshell.runId === 'string' ? a.openshell.runId : null,
          persist: rows => writeSummaryFile(outDir, JSON.stringify(summarize(rows), null, 2) + '\n'),
          redact: x => (a.openshell ? deepStrings(redactDeep(x), t => a.openshell.redactAnswer(t)) : redactDeep(x)),
          setAside: tag => setAsideAttemptFiles(outDir, answerStem(task), tag) }));
      }
      // OpenShell: sağlayıcılı bir aday sandbox'ının silindiği doğrulanamadıysa çalıştırma durur (yeni sandbox açılmaz).
      if (a.openshell && a.openshell.halted) throw new Error(`OpenShell: ${a.openshell.halted}; the run stopped. Delete the sandbox (openshell sandbox list) and rerun.`);
      // --stop-on-unmeasured: kontrol sonucuna dayanmadan biten denemeden sonra sıradaki başlamaz (endedWithoutCheck).
      // Deneme her zamanki kurallarla kaydedilmiştir, hak kazanmaz.
      if (a.stopOnUnmeasured && !a.dryRun && endedWithoutCheck(r)) { stoppedAt = `${t.id}#${k}`; break; }
    }
    if (!a.dryRun) logRun(path.dirname(outDir), { event: 'end', ...runInfo, passed: results.filter(r => r.pass === true).length, notMeasured: results.filter(r => r.pass === null).length,
      ...(stoppedAt ? { stoppedAt } : {}) });
    if (stoppedAt) {
      const e = new Error(`stopped after ${stoppedAt}: the attempt ended without a check result (--stop-on-unmeasured). Read the cause in ${path.basename(outDir)}/summary.json and its .stderr.txt file before rerunning.`);
      e.exitCode = STOPPED_EXIT;
      throw e;
    }
  } finally {
    release();
  }
  console.log(JSON.stringify(summarize(), null, 2));
}

// Komut satırı girişi: hata mesajı ve çıkış kodu (durma 3, öteki hatalar 1) burada belirlenir.
function cli() {
  try { main(); } catch (e) { console.error(`model-eval: ${e.message}`); process.exit(e.exitCode || 1); }
}
if (require.main === module) {
  cli();
} else {
  // testHooks yalnızca run.test.cjs içindir: gerçek codex yerine sahte bir betik çalıştırır.
  module.exports = { main, cli, closeFailure, endedWithoutCheck, resultDirName, STOPPED_EXIT, checkDate, parseBackend, openshellCodexArgs, openshellClaudeArgs, OPENSHELL_CLAUDE_PERMISSIONS, openshellReadOnly, OPENSHELL_CODEX_ISOLATION, readAccountId, attachOpenShell,
    openshellRunChecks, openshellCheckTree, applyChecks, diffSnapshots, changedFiles, codexArgs, isolationRecord, ENV_FIELDS, environmentDiff,
    RESULTS_MAX, cyberBlocked, resultsLayout, guardFor, splitTaskIds, UNTRUSTED_SET_LIMITS, UNTRUSTED_DIGEST_LIMITS, RUNNER_FILES, runnerDigest, runnerCommit, treeDigest, runEnvironment, summaryOf, codexIsolation, securityRoleProblem, registryPath, loadRegistry, parseArgs, lastUsage, claudeArgs, CLAUDE_OUTPUT_MAX, CAPTURE_MAX, claudeModels, MODELS_REPORTED_MAX, eachLine, EVENT_LINE_MAX, claudeOutputProblem, parseClaudeOutput, claudeUsage, pickClaudeExe, decoyCitations, redactLocalPaths, redactDeep, maskSecrets, mergeResult, previousResults, previousTaskVersions, readSummaryFile, writeSummaryFile, keepStaleTemp, setAsideAttemptFiles, runTrial, attemptsToRun, acquireLock, logRun, priorTimeouts, priorNoFinalMessage, noFinalMessageRule, summaryTotal, withTimeoutRetry, answerStem, loadTasks, untrustedTreeProblem, UNTRUSTED_LIMITS, UNTRUSTED_VERIFY_NOTE, copyHidden, runChecks, localVerifyDir, verifyTree, verifierScript, readVerdict, verifyIsolated, untrustedTaskSet, PRIVATE_AUTHOR_DIR, readResultsFile, jsonShapeProblem, FRAME, DRIVER_PRELUDE, driverProcs, driverScript, readFrame, applyDriverFiles, DRIVER_NODE_FLAGS, treeWithFiles, unifiedDiff, changesPatch, HIDDEN_DIR, evaluate, testHooks, codexCommand, assertNoHostCodexOnLinux, sandboxed, runCheck, codexConfigAbove, lockDown };
}
