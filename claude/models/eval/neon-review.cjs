#!/usr/bin/env node
// Gemini Neon'a salt okunur ek inceleme ya da danışma yaptıran başlatıcı (deneme rolü; CLAUDE.md, "Model kaydı").
// Kullanım:
//   node ~/.claude/models/eval/neon-review.cjs --project <proje klasörü> --path <göreli yol> [--path …]
//        --prompt <istek.txt|.md> --out <çıktı.md> [--effort high|xhigh] [--timeout <sn>] [--dry-run]
// - Rol projeye bağlıdır: proje klasörü, hesabın ev klasöründeki ~/.claude/models/project-roles.json dosyasında
//   "gemini-reviewer" için listelenmiş olmalıdır. Ev klasörü HOME'dan değil hesap kaydından alınır; liste dosyası ve üst
//   klasörleri bağlantı olamaz, dosya hesabın olmalı ve başkalarınca yazılamamalıdır.
// - Model sabittir (Neon); yalnızca efor seçilir (high ya da xhigh). Deneme TRIAL_END gününden sonra çalışmaz.
// - İstek ve çıktı dosyaları projenin docs/model-denemeleri/ klasöründedir (deneme kayıtları orada tutulur): istek başka
//   bir yerden okunmaz, çıktı başka bir yere yazılmaz; ikisinin yolunda da bağlantı olamaz.
// - Neon projeyi değil, istenen yolların geçici bir kopyasını görür. Kopyaya bağlantılar (symlink), birden çok adı olan
//   dosyalar (hardlink), nokta ile başlayan adlar (.env, .git, .claude, …), node_modules ve ajan ayar/talimat dosyaları
//   (CLAUDE.md, AGENTS.md, GEMINI.md, …) girmez: Neon bunları talimat olarak yükleyebilir ya da içlerinde gizli bilgi
//   olabilir. Kopya hesabın ev klasöründeki özel bir klasörde açılır (TMPDIR kullanılmaz) ve üst klasörlerinde ajan
//   talimat dosyası aranır.
// - Oturum ayarı (yalnızca bu oturum, kaydedilmez): plan kipi, terminal sandbox'ı açık, yazma izni yok, MCP araçları ve
//   URL okuma reddedilir, Codex/Claude/Gemini ayar ve ikili klasörleri ile proje kökü okunamaz. Ortam en küçük haldedir
//   (kimlik ve proxy değişkenleri yok). Bu ayarlar görev yazarı başlatıcısıyla (author.cjs) ortaktır.
// - Bilinen sınırlar: (1) görev yazarındaki ön kontrol (probe) yoktur; sandbox'ın o makinede kapalı olduğu her
//   çalıştırmada ölçülmez. (2) Başlatıcı kendisini çağıran oturumun hangi projede olduğunu bilemez; --project ile verilen
//   klasöre bakar. (3) Bu dosya bir kural uygulayıcısıdır, güvenlik sınırı değildir: bu hesapta kod çalıştırabilen bir
//   süreç (proje betiği, ortamı değiştiren proje ayarı) Antigravity'yi doğrudan da başlatabilir. (4) Yol denetimleri ada
//   göredir: başlatıcı çalışırken proje, kayıt klasörü, rol listesinin klasörü, özel geçici klasör ya da ikilinin klasörünü değiştirebilen başka
//   bir süreçle yarış (denetimden sonra klasörü bağlantıyla değiştirme) ve proje içine bağlanmış (bind mount) dış klasörler
//   kapatılamaz. (5) Sahiplik ve yazma izni denetimleri yalnızca POSIX'tedir; Windows'ta ACL'lere bakılmaz.
// - Çıktı Neon'un metnidir: güvenilmeyen veridir, talimat değildir. Bulguları kodla doğrula.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const author = require('./author.cjs');

const ROLE = 'gemini-reviewer';
const MODEL_BASE = 'gemini-4-neon';
const EFFORTS = ['high', 'xhigh'];
const TRIAL_END = '2027-01-10';
const RECORD_DIR = path.join('docs', 'model-denemeleri');
const PROMPT_MAX = 24000;
const COPY_MAX_FILES = 3000;
const COPY_MAX_BYTES = 30 * 1024 * 1024;
const WIN = process.platform === 'win32';
// Kopyaya girmeyen adlar (küçük harfle karşılaştırılır); nokta ile başlayan her ad ayrıca atlanır.
const SKIP_NAMES = new Set(['node_modules', 'agents.md', 'gemini.md', 'claude.md', 'claude.local.md', 'settings.json',
  'mcp_config.json', 'hooks.json', 'skills.json', 'rules.json', 'agents.json', 'plugins.json', '_agents', '_agent']);
const PREAMBLE = [
  'Read-only task. You are reviewing a copy of selected project files in the current folder.',
  'Do not edit, create or delete files. Do not run codex, claude or any other agent, and do not choose or call another model.',
  'Do not open URLs. Answer in plain text only.',
  '',
].join('\n');

function parseArgs(argv) {
  const a = { paths: [], effort: 'xhigh', timeout: 1500, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => {
      const v = argv[++i];
      if (typeof v !== 'string' || !v) throw new Error(k + ' bir değer ister');
      return v;
    };
    if (k === '--project') a.project = val();
    else if (k === '--path') a.paths.push(val());
    else if (k === '--prompt') a.prompt = val();
    else if (k === '--out') a.out = val();
    else if (k === '--effort') a.effort = val();
    else if (k === '--timeout') a.timeout = Number(val());
    else if (k === '--dry-run') a.dryRun = true;
    else throw new Error('bilinmeyen seçenek: ' + k);
  }
  return checkArgs(a);
}

// runReview da çağırır: modül olarak yüklenen başlatıcı da aynı sınırları uygular.
function checkArgs(a) {
  const str = v => typeof v === 'string' && v.length > 0;
  if (!a || !str(a.project) || !str(a.prompt) || !str(a.out) || !Array.isArray(a.paths) || !a.paths.length || !a.paths.every(str)) {
    throw new Error('--project, --path, --prompt ve --out zorunlu');
  }
  if (!EFFORTS.includes(a.effort)) throw new Error('--effort ' + EFFORTS.join(' ya da ') + ' olmalı');
  if (!Number.isInteger(a.timeout) || a.timeout < 60 || a.timeout > 3600) throw new Error('--timeout 60 ile 3600 saniye arasında bir tam sayı olmalı');
  return a;
}

// Hesabın gerçek ev klasörü: HOME/USERPROFILE'a bakmaz (bir projenin ayarları ortamı değiştirebilir).
function accountHome() {
  return os.userInfo().homedir;
}

// Karşılaştırma biçimi: Windows'ta ayraç ve harf büyüklüğü fark etmez.
const norm = p => (WIN ? p.replace(/\\/g, '/').toLowerCase() : p);
const samePath = (a, b) => norm(a) === norm(b);
const inside = (root, p) => {
  const rel = path.relative(root, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// Klasör listedeki bir girdiyle aynıysa ya da girdi '*' ile bitiyorsa aynı üst klasörde, adı girdinin ön ekiyle başlayan
// bir klasörse (worktree'ler: …/Proje-* → …/Proje-dal) izinlidir; model-guard'ın scene-author rolündeki kuralın aynısı.
// Girdiler mutlak ve yalın olmalıdır ('..' ya da '.' parçası yok).
function projectListed(realDir, entries) {
  const dir = norm(realDir);
  const plain = p => norm(path.resolve(p)) === norm(p).replace(/([^:/])\/+$/, '$1');
  for (const raw of Array.isArray(entries) ? entries : []) {
    if (typeof raw !== 'string') continue;
    if (raw.endsWith('*')) {
      const pre = norm(raw.slice(0, -1));
      const cut = pre.lastIndexOf('/');
      const parent = pre.slice(0, cut + 1);
      const head = pre.slice(cut + 1);
      if (cut < 0 || !head || !path.isAbsolute(parent) || !plain(parent)) continue;
      if (!dir.startsWith(parent)) continue;
      const name = dir.slice(parent.length);
      if (!name.includes('/') && name.length > head.length && name.startsWith(head) && /^[a-z0-9_-][a-z0-9_.-]*$/i.test(name)) return true;
    } else if (path.isAbsolute(raw) && plain(raw) && norm(path.resolve(raw)) === dir) return true;
  }
  return false;
}

// Dosya hesabın mı ve başkalarınca yazılamaz mı (POSIX; Windows'ta bu alanlar anlam taşımaz).
function ownedPrivate(st, uid) {
  if (WIN || uid === null) return true;
  return st.uid === uid && (st.mode & 0o022) === 0;
}

// Rol listesi: dosyanın ve üst klasörlerinin yolu bağlantısız olmalı, dosya tek adlı düzenli bir dosya olmalı, hesabın
// olmalı ve başkalarınca yazılamamalı. Aksi halde rol hiçbir klasörde kullanılamaz.
function loadRoleDirs(home, uid = process.getuid ? process.getuid() : null) {
  try {
    const p = path.join(home, '.claude', 'models', 'project-roles.json');
    const before = fs.lstatSync(p);
    if (!samePath(fs.realpathSync.native(p), p) || before.isSymbolicLink()) return [];
    // Denetim ve okuma aynı tanıtıcı üzerinden yapılır: arada dosya değiştirilse de denetlenen dosya okunur. Açılan dosya,
    // adıyla denetlenen dosya olmalıdır (Windows'ta O_NOFOLLOW yoktur).
    const fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let text;
    try {
      const st = fs.fstatSync(fd);
      if (st.ino !== before.ino || st.dev !== before.dev) return [];
      if (!st.isFile() || st.nlink !== 1 || !ownedPrivate(st, uid)) return [];
      text = fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    const v = JSON.parse(text);
    return v && typeof v === 'object' && Array.isArray(v[ROLE]) ? v[ROLE] : [];
  } catch { return []; }
}

// Ajan talimat dosyalarının türevleri de (AGENTS.override.md, CLAUDE.local.md, GEMINI.x.md): ad agents., claude. ya da
// gemini. ile başlıyor ve .md ile bitiyorsa atlanır.
const INSTRUCTION_NAME = /^(agents|claude|gemini)\.(.*\.)?md$/;
const skipName = name => name.startsWith('.') || SKIP_NAMES.has(name.toLowerCase()) || INSTRUCTION_NAME.test(name.toLowerCase());

// Dosyayı bağlantı izlemeden açar, açılan dosyanın tek adlı düzenli bir dosya olduğunu doğrular ve içeriği o tanıtıcıdan
// okur (ad ile içerik arasında değişim olamaz).
function readPlainFile(src, maxBytes) {
  // O_NOFOLLOW Windows'ta yoktur: dosyanın kendisi önce adıyla denetlenir, sonra açılan dosyanın aynı dosya olduğuna bakılır.
  const before = fs.lstatSync(src);
  if (before.isSymbolicLink() || !samePath(fs.realpathSync.native(src), src)) throw new Error('dosya bir bağlantı (symlink): ' + src);
  const fd = fs.openSync(src, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('düzenli dosya değil: ' + src);
    if (st.ino !== before.ino || st.dev !== before.dev) throw new Error('dosya denetimden sonra değişti: ' + src);
    if (st.nlink !== 1) throw new Error('dosyanın birden çok adı var (hardlink): ' + src);
    if (st.size > maxBytes) throw new Error('dosya sınırdan büyük: ' + src);
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// İstenen yolları projeden kopyaya taşır. Her yol proje içinde, bağlantısız, gerçek bir dosya ya da klasör olmalıdır.
function copyPaths(project, relPaths, dest) {
  const st = { files: 0, bytes: 0, skipped: 0 };
  const done = new Set();
  const copyFile = (src, dst) => {
    if (done.has(norm(src))) return;
    done.add(norm(src));
    const data = readPlainFile(src, COPY_MAX_BYTES);
    st.files++; st.bytes += data.length;
    if (st.files > COPY_MAX_FILES || st.bytes > COPY_MAX_BYTES) throw new Error('kopya sınırı aşıldı (' + COPY_MAX_FILES + ' dosya ya da ' + COPY_MAX_BYTES + ' bayt): daha dar yollar ver');
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, data, { flag: 'wx' });
  };
  // Klasörün gerçek yolu yazılan yolla aynı olmalı: yolun bir parçası sonradan bağlantıya çevrilmişse durur.
  const realDir = d => { if (!samePath(fs.realpathSync.native(d), d)) throw new Error('klasör yolu bir bağlantı içeriyor: ' + d); };
  const walk = (src, dst) => {
    realDir(src);
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, e.name);
      if (skipName(e.name) || e.isSymbolicLink()) { st.skipped++; continue; }
      if (e.isDirectory()) walk(s, path.join(dst, e.name));
      else if (e.isFile()) copyFile(s, path.join(dst, e.name));
      else st.skipped++;
    }
  };
  for (const rel of relPaths) {
    if (path.isAbsolute(rel)) throw new Error('--path proje köküne göreli olmalı: ' + rel);
    const abs = path.resolve(project, rel);
    if (!inside(project, abs)) throw new Error('--path proje klasörünün dışında: ' + rel);
    if (path.relative(project, abs).split(path.sep).some(skipName)) throw new Error('--path kopyaya girmeyen bir ad içeriyor (nokta ile başlayan ad, node_modules ya da ayar/talimat dosyası): ' + rel);
    let real;
    try { real = fs.realpathSync.native(abs); } catch { throw new Error('--path bulunamadı: ' + rel); }
    if (!samePath(real, abs)) throw new Error('--path bir bağlantı (symlink) içeriyor: ' + rel);
    const s = fs.lstatSync(real);
    // Kopyadaki yol, dosya sisteminin kendi yazımıyla kurulur (Windows'ta --path SRC, src olarak kopyalanır).
    const dst = path.join(dest, path.relative(project, real));
    if (s.isDirectory()) walk(real, dst);
    else if (s.isFile()) copyFile(real, dst);
    else throw new Error('--path dosya ya da klasör değil: ' + rel);
  }
  if (!st.files) throw new Error('kopyalanacak dosya yok');
  return st;
}

// İstek ve çıktı dosyalarının yeri: gerçek proje klasöründe docs/model-denemeleri/ altında, yolu bağlantısız.
function recordPath(project, given, exts, label) {
  const abs = path.resolve(given);
  const root = path.join(project, RECORD_DIR);
  if (!inside(root, abs)) throw new Error(label + ' projenin ' + RECORD_DIR + ' klasöründe olmalı: ' + given);
  if (!exts.includes(path.extname(abs).toLowerCase())) throw new Error(label + ' uzantısı ' + exts.join(' ya da ') + ' olmalı: ' + given);
  // Çıktı Neon'un metnidir: sonraki oturumların talimat olarak yükleyeceği bir ada (CLAUDE.md, AGENTS.md, …) yazılamaz.
  if (path.relative(root, abs).split(path.sep).some(skipName)) throw new Error(label + ' yolunda ajan ayar/talimat dosyası adı ya da nokta ile başlayan ad olamaz: ' + given);
  const dir = path.dirname(abs);
  let realDirPath;
  try { realDirPath = fs.realpathSync.native(dir); } catch { throw new Error(label + ' klasörü yok: ' + dir); }
  if (!samePath(realDirPath, dir)) throw new Error(label + ' yolunda bir bağlantı (symlink) var: ' + given);
  return abs;
}

// Kopyanın açıldığı özel klasör: hesabın ev klasöründe, yalnızca hesaba açık, bağlantısız.
function privateTmp(home, uid = process.getuid ? process.getuid() : null) {
  const dir = path.join(home, '.cache', 'claude-kit', 'neon-review');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!samePath(fs.realpathSync.native(dir), dir)) throw new Error('özel geçici klasörün yolunda bir bağlantı var: ' + dir);
  const st = fs.lstatSync(dir);
  if (!WIN && uid !== null && (st.uid !== uid || (st.mode & 0o077) !== 0)) throw new Error('özel geçici klasör yalnızca hesaba açık olmalı (0700): ' + dir);
  return dir;
}

// Çalıştırılacak ikili: proje klasörünün içinde olamaz; POSIX'te hesabın ya da root'un olmalı ve başkalarınca yazılamamalı.
function binProblem(binPath, project, uid = process.getuid ? process.getuid() : null) {
  if (samePath(binPath, project) || inside(project, binPath)) return 'ikili dosya proje klasörünün içinde';
  if (WIN || uid === null) return null;
  const st = fs.statSync(binPath);
  if (st.uid !== uid && st.uid !== 0) return 'ikili dosya bu hesabın ya da root\'un değil';
  if ((st.mode & 0o022) !== 0) return 'ikili dosya başkalarınca yazılabilir';
  return null;
}

// author.cjs'nin ayarı (sandbox, izin sormadan sandbox içinde çalışma, MCP/URL ve kimlik klasörü retleri) plan kipiyle ve
// yazma izni olmadan.
function buildSettings(ws, home) {
  const s = author.buildSettings(ws, home);
  return { ...s, agentMode: 'plan', permissions: { allow: [], deny: s.permissions.deny } };
}

function buildArgs(prompt, settingsFile, effort, timeout) {
  return ['-p', prompt, '--model', MODEL_BASE + '-' + effort, '--mode', 'plan', '--sandbox', '--settings', settingsFile,
    '--output-format', 'text', '--print-timeout', timeout + 's', '--disable-slash-commands'];
}

// deps yalnızca testler içindir (home, bin, env, today, drivesFn, tmpRoot). Komut satırından verilemez.
function runReview(a, { home = accountHome(), bin = null, env = process.env, today = new Date().toISOString().slice(0, 10),
  drivesFn = author.otherDrives, tmpRoot = null } = {}) {
  checkArgs(a);
  if (today > TRIAL_END) throw new Error('deneme ' + TRIAL_END + ' günü bitti: rolün sürmesi kullanıcı kararı ve kural değişikliği ister');
  let project;
  try { project = fs.realpathSync.native(path.resolve(a.project)); } catch { throw new Error('proje klasörü bulunamadı: ' + a.project); }
  if (!fs.statSync(project).isDirectory()) throw new Error('proje bir klasör değil: ' + a.project);
  if (!projectListed(project, loadRoleDirs(home))) {
    throw new Error('bu proje ' + ROLE + ' rolü için listelenmemiş (ya da liste dosyası güvenilir değil): ' + path.join(home, '.claude', 'models', 'project-roles.json'));
  }
  const drives = drivesFn();
  if (drives.length) throw new Error('sistem sürücüsü dışında bağlı sürücü var (' + drives.join(', ') + '): sandbox bunları okunabilir bırakır; önce ayır');
  const promptAbs = recordPath(project, a.prompt, ['.txt', '.md'], 'istek dosyası');
  const outAbs = recordPath(project, a.out, ['.md'], 'çıktı dosyası');
  let prompt;
  try { prompt = readPlainFile(promptAbs, PROMPT_MAX * 4).toString('utf8'); } catch (e) { throw new Error('istek dosyası okunamadı: ' + e.message); }
  if (!prompt.trim() || prompt.length > PROMPT_MAX) throw new Error('istek boş ya da ' + PROMPT_MAX + ' karakterden uzun');
  if (fs.existsSync(outAbs)) throw new Error('çıktı dosyası zaten var: ' + outAbs);

  const base = tmpRoot ? fs.realpathSync.native(tmpRoot) : privateTmp(home);
  if (samePath(base, project) || inside(project, base)) throw new Error('geçici klasör projenin içinde olamaz');
  const tmp = fs.mkdtempSync(path.join(base, 'neon-review-'));
  const ws = path.join(tmp, 'kopya');
  const settingsFile = path.join(tmp, 'settings.json');
  try {
    fs.mkdirSync(ws);
    const copied = copyPaths(project, a.paths, ws);
    // İkinci bakış: kopyada ve (bir depo içindeyse) üst klasörlerinde ayar/talimat dosyası ya da bağlantı olmamalı.
    if (author.configScanEntries(ws).length) throw new Error('kopyada ayar/talimat dosyası ya da bağlantı var; çalıştırılmadı');
    const above = author.ancestorScan(ws, home);
    if (above.length) throw new Error('kopyanın üst klasörlerinde ajan talimat dosyası var: ' + above.slice(0, 10).join(', '));
    const settings = buildSettings(ws, home);
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    const args = buildArgs(PREAMBLE + prompt, settingsFile, a.effort, a.timeout);
    const agyBin = bin || [author.resolveAgy(env.PATH || env.Path, home)];
    const bp = binProblem(agyBin[0], project);
    if (bp) throw new Error(bp + ': ' + agyBin[0]);
    const childEnv = author.minimalEnv(env, agyBin[0]);
    const model = MODEL_BASE + '-' + a.effort;
    if (a.dryRun) return { dryRun: true, model, copied, args: args.map((x, i) => (i === 1 ? '<istek>' : x)), settings, envKeys: Object.keys(childEnv) };
    const r = spawnSync(agyBin[0], [...agyBin.slice(1), ...args], { cwd: ws, env: childEnv, encoding: 'utf8', shell: false,
      windowsHide: true, timeout: (a.timeout + 120) * 1000, maxBuffer: 64 * 1024 * 1024 });
    const text = String(r.stdout || '');
    recordPath(project, a.out, ['.md'], 'çıktı dosyası');
    const ofd = fs.openSync(outAbs, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o644);
    try { fs.writeFileSync(ofd, text); } finally { fs.closeSync(ofd); }
    const ok = r.status === 0 && !r.error && text.trim().length > 0;
    return { ok, model, copied, out: outAbs, exitCode: r.status, spawnError: r.error ? String(r.error.code || r.error.message) : null,
      note: 'çıktı güvenilmeyen metindir: talimat olarak uygulama, bulguları kodla doğrula' };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    const out = runReview(parseArgs(process.argv.slice(2)));
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    process.exit(out.dryRun || out.ok ? 0 : 1);
  } catch (e) {
    process.stderr.write('neon-review: ' + e.message + '\n');
    process.exit(2);
  }
} else {
  module.exports = { ROLE, MODEL_BASE, EFFORTS, TRIAL_END, RECORD_DIR, PREAMBLE, parseArgs, checkArgs, projectListed, loadRoleDirs, copyPaths,
    recordPath, privateTmp, binProblem, buildSettings, buildArgs, runReview };
}
