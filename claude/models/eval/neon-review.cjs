#!/usr/bin/env node
// Gemini Neon'a salt okunur ek inceleme ya da danışma yaptıran başlatıcı (deneme rolü; CLAUDE.md, "Model kaydı").
// Kullanım:
//   node ~/.claude/models/eval/neon-review.cjs --project <proje klasörü> --path <göreli yol> [--path …]
//        --prompt <istek.txt> --out <çıktı.md> [--effort high|xhigh] [--timeout <sn>] [--dry-run]
// - Rol projeye bağlıdır: proje klasörü, hesabın ev klasöründeki ~/.claude/models/project-roles.json dosyasında
//   "gemini-reviewer" için listelenmiş olmalıdır. Liste bir projenin dosyalarıyla ya da HOME ile değiştirilemez.
// - Model sabittir (Neon); yalnızca efor seçilir (high ya da xhigh). Deneme TRIAL_END gününden sonra çalışmaz.
// - Neon projeyi değil, istenen yolların geçici bir kopyasını görür. Kopyaya bağlantılar (symlink), nokta ile başlayan
//   adlar (.env, .git, .claude, …), node_modules ve ajan ayar/talimat dosyaları (CLAUDE.md, AGENTS.md, GEMINI.md, …)
//   girmez: Neon bunları talimat olarak yükleyebilir ya da içlerinde gizli bilgi olabilir.
// - Oturum ayarı (yalnızca bu oturum, kaydedilmez): plan kipi, terminal sandbox'ı açık, yazma izni yok, MCP araçları ve
//   URL okuma reddedilir, Codex/Claude/Gemini ayar ve ikili klasörleri ile proje kökü okunamaz. Ortam en küçük haldedir
//   (kimlik ve proxy değişkenleri yok). Bu ayarlar görev yazarı başlatıcısıyla (author.cjs) ortaktır.
// - Görev yazarından farkı: her çalıştırmadan önce sandbox'ı ölçen ön kontrol (probe) yoktur. Neon burada yalnızca
//   kullanıcının kendi kodunu okur ve metin döndürür; yazdığı bir şey çalıştırılmaz.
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
const PROMPT_MAX = 24000;
const COPY_MAX_FILES = 3000;
const COPY_MAX_BYTES = 30 * 1024 * 1024;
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
  if (!a.project || !a.prompt || !a.out || !a.paths.length) throw new Error('--project, --path, --prompt ve --out zorunlu');
  if (!EFFORTS.includes(a.effort)) throw new Error('--effort ' + EFFORTS.join(' ya da ') + ' olmalı');
  if (!Number.isInteger(a.timeout) || a.timeout < 60 || a.timeout > 3600) throw new Error('--timeout 60 ile 3600 saniye arasında bir tam sayı olmalı');
  return a;
}

// Hesabın gerçek ev klasörü: HOME/USERPROFILE'a bakmaz (bir projenin ayarları ortamı değiştirebilir).
function accountHome() {
  return os.userInfo().homedir;
}

const norm = p => (process.platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p);

// Klasör listedeki bir girdiyle aynıysa ya da girdi '*' ile bitiyorsa aynı üst klasörde, adı girdinin ön ekiyle başlayan
// bir klasörse (worktree'ler: …/Proje-* → …/Proje-dal) izinlidir. model-guard'ın scene-author rolündeki kuralın aynısı.
function projectListed(realDir, entries) {
  const dir = norm(realDir);
  for (const raw of Array.isArray(entries) ? entries : []) {
    if (typeof raw !== 'string' || !path.isAbsolute(raw.replace(/\*$/, ''))) continue;
    if (raw.endsWith('*')) {
      const pre = norm(raw.slice(0, -1));
      const cut = pre.lastIndexOf('/');
      const parent = pre.slice(0, cut + 1);
      const head = pre.slice(cut + 1);
      if (cut < 0 || !head || norm(path.resolve(parent)) + '/' !== parent && parent !== '/') continue;
      if (!dir.startsWith(parent)) continue;
      const name = dir.slice(parent.length);
      if (!name.includes('/') && name.length > head.length && name.startsWith(head) && /^[a-z0-9_-][a-z0-9_.-]*$/i.test(name)) return true;
    } else if (norm(path.resolve(raw)) === dir && path.resolve(raw) === raw) return true;
  }
  return false;
}

function loadRoleDirs(home) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'models', 'project-roles.json'), 'utf8'));
    return v && typeof v === 'object' && Array.isArray(v[ROLE]) ? v[ROLE] : [];
  } catch { return []; }
}

const inside = (root, p) => {
  const rel = path.relative(root, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

const skipName = name => name.startsWith('.') || SKIP_NAMES.has(name.toLowerCase());

// İstenen yolları projeden kopyaya taşır. Her yol proje içinde, bağlantı olmayan gerçek bir dosya ya da klasör olmalıdır.
function copyPaths(project, relPaths, dest) {
  const st = { files: 0, bytes: 0, skipped: 0 };
  const copyFile = (src, dst) => {
    const size = fs.lstatSync(src).size;
    st.files++; st.bytes += size;
    if (st.files > COPY_MAX_FILES || st.bytes > COPY_MAX_BYTES) throw new Error('kopya sınırı aşıldı (' + COPY_MAX_FILES + ' dosya ya da ' + COPY_MAX_BYTES + ' bayt): daha dar yollar ver');
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
  };
  const walk = (src, dst) => {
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
    const parts = path.relative(project, abs).split(path.sep);
    if (parts.some(skipName)) throw new Error('--path kopyaya girmeyen bir ad içeriyor (nokta ile başlayan ad, node_modules ya da ayar/talimat dosyası): ' + rel);
    // Yolun hiçbir parçası bağlantı olmamalı: gerçek yol, yazılan yolla aynı olmalı.
    let real;
    try { real = fs.realpathSync.native(abs); } catch { throw new Error('--path bulunamadı: ' + rel); }
    if (real !== abs) throw new Error('--path bir bağlantı (symlink) içeriyor: ' + rel);
    const s = fs.lstatSync(abs);
    const dst = path.join(dest, path.relative(project, abs));
    if (s.isDirectory()) walk(abs, dst);
    else if (s.isFile()) copyFile(abs, dst);
    else throw new Error('--path dosya ya da klasör değil: ' + rel);
  }
  if (!st.files) throw new Error('kopyalanacak dosya yok');
  return st;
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

// deps testler içindir: home, bin (sahte agy), env, today, drivesFn, tmpRoot.
function runReview(a, { home = accountHome(), bin = null, env = process.env, today = new Date().toISOString().slice(0, 10),
  drivesFn = author.otherDrives, tmpRoot = os.tmpdir() } = {}) {
  if (today > TRIAL_END) throw new Error('deneme ' + TRIAL_END + ' günü bitti: rolün sürmesi kullanıcı kararı ve kural değişikliği ister');
  let project;
  try { project = fs.realpathSync.native(path.resolve(a.project)); } catch { throw new Error('proje klasörü bulunamadı: ' + a.project); }
  if (!fs.statSync(project).isDirectory()) throw new Error('proje bir klasör değil: ' + a.project);
  if (!projectListed(project, loadRoleDirs(home))) {
    throw new Error('bu proje ' + ROLE + ' rolü için listelenmemiş: ' + path.join(home, '.claude', 'models', 'project-roles.json') + ' dosyasına kullanıcı ekler');
  }
  const drives = drivesFn();
  if (drives.length) throw new Error('sistem sürücüsü dışında bağlı sürücü var (' + drives.join(', ') + '): sandbox bunları okunabilir bırakır; önce ayır');
  const prompt = fs.readFileSync(a.prompt, 'utf8');
  if (!prompt.trim() || prompt.length > PROMPT_MAX) throw new Error('istek boş ya da ' + PROMPT_MAX + ' karakterden uzun');
  const outAbs = path.resolve(a.out);
  if (fs.existsSync(outAbs)) throw new Error('çıktı dosyası zaten var: ' + outAbs);
  if (!fs.existsSync(path.dirname(outAbs))) throw new Error('çıktı klasörü yok: ' + path.dirname(outAbs));

  const realTmp = fs.realpathSync.native(tmpRoot);
  if (realTmp === project || inside(project, realTmp)) throw new Error('geçici klasör projenin içinde olamaz');
  const tmp = fs.mkdtempSync(path.join(realTmp, 'neon-review-'));
  const ws = path.join(tmp, 'kopya');
  const settingsFile = path.join(tmp, 'settings.json');
  try {
    fs.mkdirSync(ws);
    const copied = copyPaths(project, a.paths, ws);
    // İkinci bakış: kopyada ayar/talimat dosyası ya da bağlantı kalmamalı.
    if (author.configScanEntries(ws).length) throw new Error('kopyada ayar/talimat dosyası ya da bağlantı var; çalıştırılmadı');
    const settings = buildSettings(ws, home);
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    const args = buildArgs(PREAMBLE + prompt, settingsFile, a.effort, a.timeout);
    const agyBin = bin || [author.resolveAgy(env.PATH || env.Path, home)];
    const childEnv = author.minimalEnv(env, agyBin[0]);
    const model = MODEL_BASE + '-' + a.effort;
    if (a.dryRun) return { dryRun: true, model, copied, args: args.map((x, i) => (i === 1 ? '<istek>' : x)), settings, envKeys: Object.keys(childEnv) };
    const r = spawnSync(agyBin[0], [...agyBin.slice(1), ...args], { cwd: ws, env: childEnv, encoding: 'utf8', shell: false,
      windowsHide: true, timeout: (a.timeout + 120) * 1000, maxBuffer: 64 * 1024 * 1024 });
    const text = String(r.stdout || '');
    fs.writeFileSync(outAbs, text, { flag: 'wx' });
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
  module.exports = { ROLE, MODEL_BASE, EFFORTS, TRIAL_END, PREAMBLE, parseArgs, projectListed, copyPaths, buildSettings, buildArgs, runReview };
}
