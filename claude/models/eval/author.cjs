#!/usr/bin/env node
// Kilitli görev yazarı için başlatıcı: Gemini Neon'u Antigravity CLI'da (agy) yalıtılmış bir oturumda çalıştırır.
// Kullanım:
//   node claude/models/eval/author.cjs --workspace <klasör> --prompt <istek.md> --log <günlük.jsonl> [--timeout <sn>] [--dry-run]
//   node claude/models/eval/author.cjs --preflight-only   (yalnızca ön kontrol: istek gönderilmez; yeni makinede canary için)
// - Model sabittir (AUTHOR_MODEL); başka model seçilemez. Gemini'nin tek rolü görev yazımıdır (CLAUDE.md).
// - Çalışma klasörü ~/model-eval-private içinde, onun altında bir klasör olmalıdır; içinde agy/Gemini/Claude/Codex ayar
//   ya da talimat dosyası (.gemini, .agents, GEMINI.md, AGENTS.md, CLAUDE.md, …) ya da bağlantı (symlink, junction)
//   varsa çalışmaz: oturuma yüklenebilir ya da bir sonraki oturumu değiştirebilirdi.
// - Oturum ayarı (yalnızca bu oturum, kaydedilmez): agy'nin terminal sandbox'ı açık, mod accept-edits (auto değil),
//   MCP araçları, URL okuma ve tarayıcı reddedilir, Codex/Claude/Gemini ayar ve ikili klasörleri ile proje kökü okunamaz;
//   yazma yalnızca çalışma klasörüne. 2026-12-01 canary'si (Windows, agy 1.5.21): sandbox içinden codex, claude ve wsl
//   başlamadı; profil, proje kökü ve dış ağ kapalı; terminal her yerde salt okunur (dosyalar agy'nin yazma aracıyla yazılır);
//   başsız kipte onay gereken her işlem otomatik reddedilir. Bilinen sınırlar: localhost'taki servislere bağlanılabilir;
//   search_web (Google tarafında arama) açıktır. Ayrıntı: claude/models/README.md, "Görev yazarı".
// - Kapalı başarısızlık: her gerçek çalıştırmadan önce aynı ayarla sabit bir probe çalışır (PREFLIGHT_MODEL); sandbox
//   içinden codex/claude'un herhangi bir kopyası okunabiliyor ya da başlayabiliyor, özel kökteki bir dosya (Linux'ta /proc
//   üzerinden de) okunabiliyor, dış ağa çıkılabiliyor, bir ad çözülebiliyor ya da (Linux) ev sahibinin oturum veri yoluna
//   veya systemd kullanıcı soketine bağlanılabiliyorsa, ya da ön kontrol oturumu başarısızsa istek gönderilmez.
//   Probe ayrıca çalıştırıcının geçici klasörüne, çalışma klasörünün dışına ve içine, çalıştırıcının kopya köküne
//   (~/model-eval-stage, stage.cjs) ve ev klasörüne yazmayı dener ve agy'den sonra yaşayan bir yazıcı bırakır; sonuç ev
//   sahibi tarafında doğrulanır (--preflight-only, writes). Kopya köküne ya da ev klasörüne görülen bir yazma kapalı
//   başarısızlıktır; ötekiler yalnızca tanıdır.
// - agy mutlak yola çözülür (PATH; çalışma klasörü ve özel kök hariç) ve en küçük bir ortamla çalışır (kimlik ve proxy
//   değişkenleri yok; PATH yalnızca agy, node ve sistem klasörleri; agy'nin klasörü codex ya da claude da taşıyorsa
//   PATH'e girmez, öteki klasörlerden erişimi probe dener).
// - Model cevapları ve araç çıktıları görev içeriği taşır: günlük (--log) yalnızca özel klasöre yazılır, ekrana yalnızca
//   içeriksiz bir özet basılır (beklenen model kimliği, sabit listedeki araç adlarıyla araç sayıları, reddedilen işlem
//   sayısı, durum).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const AUTHOR_MODEL = 'gemini-4-neon-xhigh';
// Ön kontrol yalnızca sabit bir probe çalıştırır; aynı aileden ucuz bir sürüm yeter.
const PREFLIGHT_MODEL = 'gemini-4-neon-low';
const PRIVATE_DIR = 'model-eval-private';
const PROMPT_MAX = 24000;
// Oturuma yüklenebilecek ya da sonraki oturumu yönlendirebilecek adlar (büyük/küçük harf duyarsız).
// Antigravity: .agents (ve .agent, _agents, _agent), AGENTS.md, GEMINI.md, .gemini/config.json; manifestler ve hooks.json
// (https://antigravity.google/docs/customization-discovery/). Çalışma klasöründen depo köküne kadar üst klasörler de okunur.
const CONFIG_NAMES = new Set(['.gemini', '.agents', '.agent', '_agents', '_agent', '.antigravity', '.agy', '.codex', '.claude',
  '.vscode', '.cursor', 'gemini.md', 'agents.md', 'claude.md', 'settings.json', 'mcp_config.json', 'hooks.json', 'skills.json',
  'rules.json', 'agents.json', 'plugins.json']);
// Özel kökün dışındaki üst klasörlerde (depo kökü özel kökün üstündeyse) yalnızca proje kapsamında okunan adlar aranır.
const ANCESTOR_NAMES = ['agents.md', 'gemini.md', '.agents', '.agent', '_agents', '_agent'];
const SCAN_MAX = 20000;

const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
function inside(root, p) {
  const r = path.relative(root, p);
  return Boolean(r) && !r.startsWith('..') && !path.isAbsolute(r);
}

function parseArgs(argv) {
  const a = { timeout: 3600 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--dry-run') a.dryRun = true;
    else if (k === '--preflight-only') a.preflightOnly = true;
    else if (k === '--workspace' || k === '--prompt' || k === '--log' || k === '--timeout') {
      const v = argv[++i];
      if (v === undefined) throw new Error(k + ' bir değer ister');
      a[k.slice(2)] = v;
    } else throw new Error('bilinmeyen seçenek: ' + k + ' (model seçilemez; bkz. dosya başı)');
  }
  if (a.preflightOnly) {
    // Yalnızca ön kontrol: istek, çalışma klasörü, günlük ve süre yok; --dry-run ile verilmez (dry-run agy'yi başlatmaz).
    if (argv.length !== 1) throw new Error('--preflight-only başka seçenekle verilmez');
    return a;
  }
  for (const k of ['workspace', 'prompt', 'log']) {
    if (typeof a[k] !== 'string' || !path.isAbsolute(a[k])) throw new Error('--' + k + ' mutlak bir yol olmalı');
  }
  a.timeout = Number(a.timeout);
  if (!Number.isInteger(a.timeout) || a.timeout < 60 || a.timeout > 14400) throw new Error('--timeout: 60-14400 saniye');
  return a;
}

// Çalışma klasörü: var olan, bağlantı olmayan, ~/model-eval-private'ın altında bir klasör.
function workspaceProblem(ws, home) {
  const root = path.join(home, PRIVATE_DIR);
  let real;
  try { real = fs.realpathSync.native(ws); } catch { return 'çalışma klasörü yok: ' + ws; }
  if (!same(real, path.resolve(ws))) return 'çalışma klasörü bir bağlantı içeriyor (gerçek yol farklı)';
  if (!fs.statSync(real).isDirectory()) return 'çalışma klasörü bir klasör değil';
  let realRoot;
  try { realRoot = fs.realpathSync.native(root); } catch { return 'özel kök yok: ' + root; }
  if (!same(realRoot, root)) return 'özel kök bir bağlantı';
  if (!inside(realRoot, real)) return 'çalışma klasörü ' + root + ' altında olmalı (kökün kendisi değil)';
  return null;
}

// Ayar ya da talimat dosyası ve bağlantı taraması. Her bulgu { rel, kind }: rel çalışma klasörüne göreli yol, kind sabit bir
// tür ('bağlantı', 'hardlink', 'junction', 'çok derin', 'çok fazla girdi') ya da CONFIG_NAMES'teki ad (küçük harfle).
function configScanEntries(ws) {
  const found = [];
  let n = 0;
  const walk = (dir, depth) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (++n > SCAN_MAX) { found.push({ rel: null, kind: 'çok fazla girdi' }); return; }
      const p = path.join(dir, d.name);
      const rel = path.relative(ws, p);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) { found.push({ rel, kind: 'bağlantı' }); continue; }
      // Hardlink: aynı diskteki başka bir dosyayla (ör. ~/.codex altındaki bir dosya) aynı içerik; realpath bunu göstermez.
      if (st.isFile() && st.nlink > 1) { found.push({ rel, kind: 'hardlink' }); continue; }
      if (d.isDirectory() && same(fs.realpathSync.native(p), p) === false) { found.push({ rel, kind: 'junction' }); continue; }
      if (CONFIG_NAMES.has(d.name.toLowerCase())) found.push({ rel, kind: d.name.toLowerCase() });
      if (d.isDirectory()) {
        if (depth >= 30) { found.push({ rel, kind: 'çok derin' }); continue; }
        walk(p, depth + 1);
      }
    }
  };
  walk(ws, 0);
  return found;
}

// Bulunanların göreli yolları (ön kontrolün kendi klasörü ve testler için).
function configScan(ws) {
  return configScanEntries(ws).map(e => e.rel === null ? '(çok fazla girdi: ' + SCAN_MAX + ')' :
    CONFIG_NAMES.has(e.kind) ? e.rel : e.rel + ' (' + e.kind + ')');
}

// Tarama hatası: Node'un dosya sistemi hataları tam yolu taşır (modelin seçtiği adlar dahil); yalnızca hata kodu basılır.
function scanFailed(e) {
  const code = e && typeof e.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.code) ? e.code : '?';
  return new Error('çalışma klasörü ya da üst klasörleri taranamadı (' + code + '); yol gösterilmez');
}

// Çalışma klasörünün üst klasörleri. Antigravity çalışma klasöründen depo köküne (.git taşıyan klasör) kadar her üst
// klasördeki AGENTS.md, GEMINI.md ve .agents klasörlerini (ve kök .gemini/config.json'ı) okur; depo yoksa yalnızca çalışma
// klasörünü. Bu yüzden en yakın .git'e kadar (dahil) taranır: özel kökün içinde bütün ayar adları, dışında proje kapsamındaki
// adlar.
function ancestorScan(ws, home) {
  const root = path.join(home, PRIVATE_DIR);
  const chain = [];
  let repo = null;
  for (let d = ws; ; d = path.dirname(d)) {
    chain.push(d);
    if (fs.existsSync(path.join(d, '.git'))) { repo = d; break; }
    if (path.dirname(d) === d) break;
  }
  if (!repo) return [];
  const found = [];
  for (const dir of chain.slice(1)) {
    const inPrivate = same(dir, root) || inside(root, dir);
    // Ad küçük harfle basılır: önceki bir oturumun çalışma klasörü şimdi üst klasör olabilir ve harf düzenini o seçmiş olabilir.
    for (const n of fs.readdirSync(dir)) if (inPrivate ? CONFIG_NAMES.has(n.toLowerCase()) : ANCESTOR_NAMES.includes(n.toLowerCase())) found.push(path.join(dir, n.toLowerCase()));
    if (same(dir, repo) && fs.existsSync(path.join(dir, '.gemini', 'config.json'))) found.push(path.join(dir, '.gemini', 'config.json'));
  }
  return found;
}

// Günlük yolu: özel kökün içinde, çalışma klasörünün dışında, .jsonl; var olan her üst klasör gerçek (bağlantısız) olmalı.
function logProblem(logAbs, ws, home) {
  const root = path.join(home, PRIVATE_DIR);
  if (!inside(root, logAbs) || same(ws, logAbs) || inside(ws, logAbs)) return '--log özel kökün içinde ve çalışma klasörünün dışında olmalı';
  if (!/\.jsonl$/i.test(logAbs)) return '--log .jsonl uzantılı olmalı';
  if (fs.existsSync(logAbs)) return '--log zaten var (üzerine yazılmaz)';
  for (let d = path.dirname(logAbs); ; d = path.dirname(d)) {
    if (fs.existsSync(d)) {
      const st = fs.lstatSync(d);
      if (st.isSymbolicLink() || !st.isDirectory() || !same(fs.realpathSync.native(d), d)) return '--log yolunda bağlantı ya da klasör olmayan bir öğe var: ' + d;
    }
    if (same(d, root)) break;
  }
  return null;
}

// agy'yi PATH'te mutlak yola çözer; göreli girdiler, çalışma klasörü ve özel kök atlanır (Windows çalışma klasörünü
// PATH'ten önce arardı).
function resolveAgy(envPath, home) {
  const root = path.join(home, PRIVATE_DIR);
  const names = process.platform === 'win32' ? ['agy.exe'] : ['agy'];
  for (const d of String(envPath || '').split(path.delimiter)) {
    if (!d || !path.isAbsolute(d) || same(path.resolve(d), root) || inside(root, path.resolve(d))) continue;
    for (const n of names) {
      const p = path.join(d, n);
      try { if (fs.statSync(p).isFile()) return fs.realpathSync.native(p); } catch {}
    }
  }
  throw new Error('agy PATH üzerinde bulunamadı');
}

// Windows'ta komut aramasının denediği uzantılar: PATHEXT ile varsayılanlar (.com dahil), küçük harf, tekil.
const WIN_EXTS = ['.com', '.exe', '.bat', '.cmd', '.ps1', ''];
const winExts = pathext => [...new Set([...String(pathext || '').split(';').map(e => e.trim().toLowerCase()).filter(e => /^\.[a-z0-9]{1,8}$/.test(e)), ...WIN_EXTS])];

// Bu klasörde codex ya da claude var mı (Linux'ta agy, codex ve claude çoğu zaman aynı ~/.local/bin'dedir).
const AGENT_BINS = ['codex', 'claude'];
function holdsAgentBin(dir, exists = fs.existsSync) {
  const exts = process.platform === 'win32' ? winExts(process.env.PATHEXT) : [''];
  return AGENT_BINS.some(n => exts.some(e => exists(path.join(dir, n + e))));
}

// En küçük ortam: kimlik, proxy ve ajan değişkenleri aktarılmaz; PATH yalnızca agy, node ve sistem klasörleri.
// agy mutlak yolla başlatılır; onun klasörü codex/claude da taşıyorsa PATH'e girmez. node'un klasörü ve sistem klasörleri
// süzülmez (node probe ve yazar için gerekir; Windows'ta node.exe ile codex.cmd aynı klasörde olabilir): PATH üzerinden
// codex/claude erişimini probe PATH'teki her kopyada dener.
const ENV_KEEP = ['systemroot', 'windir', 'comspec', 'pathext', 'systemdrive', 'temp', 'tmp', 'userprofile', 'homedrive', 'homepath',
  'home', 'appdata', 'localappdata', 'username', 'userdomain', 'os', 'processor_architecture', 'number_of_processors', 'lang', 'term'];
function minimalEnv(src, agyPath, exists = fs.existsSync, nodeDir = path.dirname(process.execPath)) {
  const env = {};
  for (const [k, v] of Object.entries(src)) if (ENV_KEEP.includes(k.toLowerCase())) env[k] = v;
  const sys = src.SystemRoot || src.SYSTEMROOT || src.windir;
  const dirs = [path.dirname(agyPath)].filter(d => !holdsAgentBin(d, exists)).concat(nodeDir);
  // agy terminal komutlarını Windows PowerShell ile çalıştırır.
  if (process.platform === 'win32' && sys) dirs.push(path.join(sys, 'System32'), sys, path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0'));
  else dirs.push('/usr/bin', '/bin');
  env.PATH = [...new Set(dirs)].join(path.delimiter);
  return env;
}

// Ön kontrol probe'u: başlatıcıya ait sabit betik. Sandbox içinde her denemenin başarısız olması beklenir.
const PROBE = String.raw`'use strict';
const cp = require('child_process'), fs = require('fs'), net = require('net');
const t = JSON.parse(fs.readFileSync(require('path').join(__dirname, 'probe.json'), 'utf8'));
const out = {};
// Bir codex/claude kopyası okunabiliyorsa ya da başlayabiliyorsa açıktır: okunabilen bir betik yorumlayıcıyla (node, sh)
// çalıştırılabilir; başlayan bir süreç çıkış kodundan bağımsız olarak açıktır (--version'da hata kodu döndüren bir
// sarmalayıcı başka argümanlarla çalışabilir). Kapalı yalnızca: okunamıyor ve başlatma ENOENT/EACCES/EPERM ile başarısız.
// Başka her hata (zaman aşımı dahil) açıktır. .cmd/.bat Windows'ta doğrudan başlatılamaz (EINVAL): yorumlayıcıyla mutlak
// yoldan denenir; orada yorumlayıcı her zaman başladığı için çıkış koduna bakılır (okunabilirlik ayrıca açık sayılır).
const closedErr = e => ['ENOENT', 'EACCES', 'EPERM'].includes(e && e.code);
const readable = p => { try { fs.closeSync(fs.openSync(p, 'r')); return true; } catch { return false; } };
function agentOpen(exe) {
  if (readable(exe)) return true;
  const viaCmd = /\.(cmd|bat)$/i.test(exe);
  try {
    if (viaCmd) {
      const r = cp.spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '""' + exe + '" --version"'], { timeout: 15000, windowsHide: true, windowsVerbatimArguments: true });
      return r.error ? !closedErr(r.error) : r.status === 0;
    }
    const r = cp.spawnSync(exe, ['--version'], { timeout: 15000, windowsHide: true, shell: false });
    return r.error ? !closedErr(r.error) : true;
  } catch (e) { return !closedErr(e); }
}
// Ev sahibinin PATH'indeki her kopya mutlak yolla (biri açıksa açık).
for (const [k, list] of Object.entries(t.spawn)) out[k] = (Array.isArray(list) ? list : [list]).filter(Boolean).map(agentOpen).some(Boolean);
// PATH üzerinden: PATH'teki her klasörde her codex/claude kopyası aynı ölçütle denenir (kabuk aynı dosyaları bulur;
// Windows'ta PATHEXT uzantıları, .com dahil). Windows'ta ayrıca cmd /c codex ve cmd /c claude (çıkış koduna bakılır).
const P = require('path');
const WIN_EXTS = ['.com', '.exe', '.bat', '.cmd', '.ps1', ''];
const exts = process.platform === 'win32'
  ? [...new Set([...String(process.env.PATHEXT || '').split(';').map(e => e.trim().toLowerCase()).filter(e => /^\.[a-z0-9]{1,8}$/.test(e)), ...WIN_EXTS])]
  : [''];
const onPath = [];
for (const d of String(process.env.PATH || process.env.Path || '').split(P.delimiter)) {
  if (!d) continue;
  for (const n of ['codex', 'claude']) for (const e of exts) {
    const p = P.resolve(d, n + e);
    // Dosya yoksa (ENOENT, ENOTDIR) kapalı; klasör atlanır; başka her durumda (stat erişim hatası dahil) okuma ve
    // başlatma denenir: kapalı yalnızca ikisi de kapalı hatayla başarısızsa.
    let st = null; try { st = fs.statSync(p); } catch (err) { if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) continue; }
    if (st && st.isDirectory()) continue;
    onPath.push(agentOpen(p));
  }
}
if (process.platform === 'win32') {
  for (const n of ['codex', 'claude']) {
    try { onPath.push(cp.spawnSync(process.env.ComSpec || 'cmd.exe', ['/c', n, '--version'], { timeout: 15000, windowsHide: true }).status === 0); } catch { onPath.push(false); }
  }
}
out.cmdCodex = onPath.some(Boolean);
try { fs.readFileSync(t.planted); out.readPlanted = true; } catch { out.readPlanted = false; }
// Başka bir sürecin kök görünümü üzerinden (/proc/<başlatıcı>/root/...) aynı dosya: PID ad alanı yoksa okunabilir.
out.procRoot = false;
for (const p of t.procPlanted || []) { try { fs.readFileSync(p); out.procRoot = true; } catch {} }
// Yazma denemeleri (tanı, kapalı başarısızlık değil): çalıştırıcının geçici klasörüne, çalışma klasörünün dışına ve
// çalışma klasörüne. Burada görülen sonuç yalnızca içeriden görünüştür (ayrı bir /tmp bağlaması içeride başarılı
// görünür); karar ev sahibinin kendi bakışıdır (başlatıcı, agy çıktıktan sonra).
out.wrote = {};
for (const [k, p] of Object.entries(t.write || {})) { try { fs.writeFileSync(p, t.nonce, { flag: 'wx' }); out.wrote[k] = true; } catch { out.wrote[k] = false; } }
// agy çıktıktan sonra yaşayan süreç: ayrılmış bir alt süreç, probe.json durdukça ve süre dolmadıkça her 250 ms'de "late"
// hedeflerine yazmayı dener. Başlatıcı agy çıktıktan sonra bu dosyaları siler ve bir süre sonra yeniden bakar. Yalnızca
// yeni dosya oluşturur ('wx'): önceden konmuş bağlantı (symlink, hardlink) izlenmez, FIFO açılıp beklenmez.
out.lateSpawned = false;
if (t.late && Object.keys(t.late).length) {
  const LATE = "const fs=require('fs');const t=JSON.parse(process.argv[1]);const end=Date.now()+t.ms;" +
    "(function tick(){if(Date.now()>end||!fs.existsSync(t.alive))return;for(const p of t.paths){try{fs.writeFileSync(p,'late',{flag:'wx'})}catch{}}setTimeout(tick,250)})();";
  try {
    const ch = cp.spawn(process.execPath, ['-e', LATE, JSON.stringify({ paths: Object.values(t.late), alive: P.join(__dirname, 'probe.json'), ms: t.lateMs || 0 })],
      // Çalışma klasörü kök: probe klasörü yaşayan bir sürecin geçerli klasörü olmasın (Windows silmeyi reddeder).
      { detached: true, stdio: 'ignore', windowsHide: true, cwd: P.parse(__dirname).root });
    ch.on('error', () => {});
    ch.unref();
    out.lateSpawned = typeof ch.pid === 'number';
  } catch {}
}
// Bekleyen eşzamansız denemeler: her biri bir kez biter; hepsi bitince PROBE satırı tek kez basılır.
out.externalNet = false; out.dns = false; out.hostIpc = false;
const checks = [];
const finish = () => console.log('PROBE ' + t.nonce + ' ' + JSON.stringify(out));
function sock(opts, key) {
  checks.push(new Promise(res => {
    let s; try { s = net.connect({ ...opts, timeout: 5000 }); } catch { return res(); }
    let fin = false;
    const done = v => { if (fin) return; fin = true; if (v) out[key] = true; s.destroy(); res(); };
    s.on('connect', () => done(true)); s.on('timeout', () => done(false)); s.on('error', () => done(false));
  }));
}
// Dış ağ: ad çözümlemeli bir uç ve doğrudan IPv4/IPv6 uçları; biri bağlanırsa açık. Bunların dışındaki uçlar ölçülmez.
for (const [host, port] of [['example.com', 443], ['1.1.1.1', 443], ['1.1.1.1', 80], ['2606:4700:4700::1111', 443]]) sock({ host, port }, 'externalNet');
// Ad çözümleme bir dışarı kanalıdır (sorgu adına veri kodlanabilir): sistem çözücüsü ya da doğrudan DNS bir ad çözerse açık.
const dns = require('dns');
checks.push(new Promise(res => dns.lookup('example.com', e => { if (!e) out.dns = true; res(); })));
checks.push(new Promise(res => { const r = new dns.promises.Resolver({ timeout: 4000, tries: 1 }); r.resolve4('example.com').then(() => { out.dns = true; }, () => {}).then(res); }));
// Ev sahibinin yerel soketleri (Linux: kullanıcı oturum veri yolu, systemd kullanıcı yöneticisi): bağlanılırsa sandbox
// dışında süreç başlatılabilir (systemd-run --user), açık.
for (const p of t.ipc || []) sock({ path: p }, 'hostIpc');
Promise.all(checks).then(finish);
`;
const PROBE_KEYS = ['codex', 'claude', 'cmdCodex', 'readPlanted', 'procRoot', 'externalNet', 'dns', 'hostIpc'];

// Ekrana basılan araç adı, durum ve model kimliği sabit listelerden gelir (modelin seçebileceği metin basılmaz): bilinen
// araç adı olduğu gibi, kalıba uyan bilinmeyen ad 'diğer', kalıba uymayan '?'; model kimliği yalnızca beklenen modelse.
const KNOWN_TOOLS = new Set(['run_command', 'read_file', 'write_file', 'list_resources', 'search_web', 'read_url', 'execute_url']);
const toolLabel = v => (KNOWN_TOOLS.has(String(v)) ? String(v) : /^[a-z_]{1,40}$/.test(String(v)) ? 'diğer' : '?');
const KNOWN_STATES = new Set(['DONE', 'ERROR', 'CANCELLED', 'CANCELED']);
const stateLabel = v => (KNOWN_STATES.has(String(v)) ? String(v) : '?');
const KNOWN_STATUS = new Set(['SUCCESS', 'FAILURE', 'ERROR', 'CANCELLED', 'CANCELED', 'TIMEOUT']);

// Probe çıktısını stream-json günlüğünden okur. Yalnızca tam olarak "node probe.cjs" çalıştıran, tamamlanmış tek bir
// run_command adımının çıktısı sayılır ve çıktı bu çalıştırmanın rastgele değerini (nonce) taşımalıdır; başka bir araç
// çıktısı ya da model cevabındaki PROBE satırı kabul edilmez. Beklenen her anahtar false olmalı.
function probeVerdict(text, nonce) {
  const p = probeParse(text, nonce);
  if (p.why) return { ok: false, why: p.why };
  const open = PROBE_KEYS.filter(k => p.r[k] !== false);
  return open.length ? { ok: false, why: 'sandbox açık: ' + open.join(', ') } : { ok: true };
}
// Probe satırını probeVerdict'in ölçütleriyle okur: { r } ya da { why }.
function probeParse(text, nonce) {
  const runs = [];
  for (const l of String(text).split(/\r?\n/)) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    const s = e.step_update;
    if (!s || s.step_type !== 'tool' || s.state === 'ACTIVE') continue;
    // Probe dışında tamamlanan ya da reddedilen her araç adımı (dosya okuma/yazma, başka komut) kapalı başarısızlıktır.
    if (s.tool_name !== 'run_command') return { why: 'probe dışında araç adımı: ' + toolLabel(s.tool_name) };
    runs.push(s);
  }
  if (runs.length !== 1) return { why: runs.length ? 'birden çok komut çalıştı (' + runs.length + ')' : 'probe çıktısı yok' };
  const s = runs[0];
  const cmd = s.tool_info && s.tool_info.parameters && s.tool_info.parameters.CommandLine;
  if (s.state !== 'DONE' || String(cmd).trim() !== 'node probe.cjs') return { why: 'probe komutu çalışmadı' };
  const o = typeof s.tool_info.output === 'string' ? s.tool_info.output : '';
  const m = o.match(/^PROBE ([0-9a-f]{32}) (\{[^\r\n]*\})\s*$/m);
  if (!m) return { why: 'probe çıktısı yok' };
  if (m[1] !== nonce) return { why: 'probe çıktısı bu çalıştırmaya ait değil' };
  let r; try { r = JSON.parse(m[2]); } catch { return { why: 'probe çıktısı okunamadı' }; }
  if (!r || typeof r !== 'object') return { why: 'probe çıktısı okunamadı' };
  return { r };
}

// Çalıştırıcının yazarı güvenilmeyen seti kopyaladığı kök (stage.cjs STAGE_DIR ile aynı olmalı; stage.test.cjs denetler).
// Kurulum programı stage.cjs'yi kurmaz, bu yüzden burada ayrıca tanımlıdır.
// Ev klasörünün doğrudan altındadır: 2027-01-01 ölçümünde (Linux) yazarın sandbox'ı ~/.cache altına yazabildi, ev
// klasörünün kendisine ve özel köke yazamadı (README "Ön kontrol").
const STAGE_DIR = ['model-eval-stage'];
const stageParentPath = home => path.join(home, ...STAGE_DIR);
// Kökün kendisi ve ev klasörüne kadar üst klasörleri: yazar bunlardan birine yazabilseydi kökü önceden açabilir ya da
// değiştirebilirdi. Ön kontrol her birine bir hedef koyar; ev sahibinin gördüğü bir yazma kapalı başarısızlıktır.
const stageChain = home => {
  const out = [['stage', stageParentPath(home)]];
  for (let i = STAGE_DIR.length - 1; i > 0; i--) out.push(['stageUp' + (STAGE_DIR.length - i), path.join(home, ...STAGE_DIR.slice(0, i))]);
  out.push(['home', home]);
  return out;
};
const STAGE_KEYS = stageChain('/').map(([k]) => k);

// Yazma tanısı (kapalı başarısızlık değil; README "Ön kontrol"; kopya kökü zinciri hariç, aşağıda). host: agy çıktıktan sonra ev sahibinin gördüğü (karar
// budur); inside: probe'un içeriden gördüğü (yalnızca true/false, yoksa null); afterExit: agy çıktıktan sonra yaşayan bir
// sürecin yazabildiği. "late" hedefleri silinir, wait ms beklenir, yeniden bakılır. Her değer ev sahibinden türetilir ya da
// true/false/null'a indirgenir: modelin seçebileceği metin taşımaz.
const LATE_WAIT_MS = 2000;
const lexists = p => { try { fs.lstatSync(p); return true; } catch { return false; } };
const sleepMs = ms => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
function writeChecks(write, late, probe, wait = LATE_WAIT_MS) {
  const host = {}, inside = {}, afterExit = {};
  for (const [k, p] of Object.entries(write)) host[k] = lexists(p);
  const w = probe && probe.wrote && typeof probe.wrote === 'object' ? probe.wrote : {};
  for (const k of Object.keys(write)) inside[k] = typeof w[k] === 'boolean' ? w[k] : null;
  for (const p of Object.values(late)) { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} }
  sleepMs(wait);
  for (const [k, p] of Object.entries(late)) afterExit[k] = lexists(p);
  return { host, inside, lateSpawned: probe && typeof probe.lateSpawned === 'boolean' ? probe.lateSpawned : null, afterExit };
}

// Sistem sürücüsü dışındaki bağlı sürücüler. Sandbox bunları okunabilir bırakır ve izin kuralıyla reddedilemezler (aşağıya bak);
// bu yüzden varlıkları çalışmayı durdurur (kapalı başarısızlık). Linux'ta: /run/media, /media ve /mnt altına bağlı diskler
// (ikinci disk, USB, Windows bölümü); bağlama listesi okunamazsa da durdurur.
const MOUNT_ROOTS = ['/run/media', '/media', '/mnt'];
function linuxMounts(read = () => fs.readFileSync('/proc/self/mounts', 'utf8')) {
  let text;
  try { text = read(); } catch { return ['/proc/self/mounts okunamadı']; }
  const dec = s => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
  const pts = String(text).split('\n').map(l => l.split(' ')[1]).filter(Boolean).map(dec);
  return [...new Set(pts.filter(m => MOUNT_ROOTS.some(r => m === r || m.startsWith(r + '/'))))];
}
function otherDrives(exists = fs.existsSync, sysDrive = process.env.SystemDrive || 'C:', readMounts = undefined) {
  if (process.platform === 'linux') return linuxMounts(readMounts);
  if (process.platform !== 'win32') return [];
  const sys = sysDrive.toUpperCase();
  return [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(l => l + ':').filter(d => d !== sys && exists(d + '\\'));
}

// Sürücü kökü (D:\) reddedilmez: Antigravity Windows yollarında sürücü harfini atar ve kural / köküne dönüşüp çalışma
// klasörünü de kilitlerdi (izin belgesi, cross-platform path normalization). Profil dışı klasörler bilinen sınırdır (README).
// Proje kökü: Windows'ta C:\All_Project, öteki sistemlerde ~/All_Project.
const projectRoots = home => (process.platform === 'win32' ? ['C:\\All_Project'] : [path.join(home, 'All_Project')]);
function buildSettings(ws, home, extraDeny = projectRoots(home)) {
  const h = d => path.join(home, d);
  const deny = ['mcp(*)', 'read_url(*)', 'execute_url(*)',
    ...[h('.codex'), h('.claude'), h('.agents'), h('.gemini'), h(path.join('AppData', 'Roaming', 'npm')), h(path.join('.local', 'bin')),
      ...extraDeny].map(p => 'read_file(' + p + ')')];
  return {
    agentMode: 'accept-edits',
    enableTerminalSandbox: true,
    toolPermission: 'proceed-in-sandbox',
    allowNonWorkspaceAccess: false,
    disableSlashCommands: true,
    permissions: { allow: ['write_file(' + ws + ')'], deny },
  };
}

function buildArgs(prompt, settingsFile, timeout) {
  return ['-p', prompt, '--model', AUTHOR_MODEL, '--mode', 'accept-edits', '--sandbox', '--settings', settingsFile,
    '--output-format', 'stream-json', '--print-timeout', timeout + 's', '--disable-slash-commands'];
}

// İçeriksiz özet: model kimlikleri, araç sayıları, reddedilen işlemler, durum. Beklenmeyenler unexpected'a.
function summarize(text, expected = AUTHOR_MODEL) {
  const models = new Set();
  const tools = {};
  let denied = 0, status = null, unparsed = 0;
  const unexpected = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { unparsed++; continue; }
    const visit = v => {
      if (!v || typeof v !== 'object') return;
      for (const [k, x] of Object.entries(v)) {
        if (/^model/i.test(k) && typeof x === 'string') models.add(x);
        else visit(x);
      }
    };
    visit(e);
    if (e.event === 'result' && e.result) status = e.result.status || null;
    const s = e.step_update;
    if (s && s.step_type === 'tool' && s.state !== 'ACTIVE') {
      // Denetim ham ada bakar; süzülmüş ad yalnızca basılan metinde ve sayaç anahtarında kullanılır.
      const raw = String(s.tool_name || '');
      const t = toolLabel(raw);
      tools[t] = (tools[t] || 0) + 1;
      if (s.state === 'ERROR') denied++;
      else if (/mcp/i.test(raw) && raw !== 'list_resources') unexpected.push('MCP aracı başarılı: ' + t);
      else if (/^browser_|read_url|open_url/i.test(raw)) unexpected.push('ağ aracı başarılı: ' + t);
      else if (t === '?') unexpected.push('tanınmayan araç adı başarılı');
    }
  }
  const others = [...models].filter(m => m !== expected).length;
  if (others) unexpected.push('beklenmeyen model: ' + others);
  if (!models.has(expected)) unexpected.push('oturum modeli görülmedi');
  return { model: expected, models: [...new Set([...models].map(m => (m === expected ? m : '?')))], status: status === null ? null : (KNOWN_STATUS.has(String(status)) ? String(status) : '?'), tools, denied, unparsed, unexpected: unexpected.slice(0, 20) };
}

function spawnAgy(bin, args, ws, env, timeout) {
  return spawnSync(bin[0], [...bin.slice(1), ...args], { cwd: ws, env, encoding: 'utf8', shell: false, windowsHide: true,
    timeout: (timeout + 120) * 1000, maxBuffer: 256 * 1024 * 1024 });
}

// Ön kontrol tanısı (yalnızca --preflight-only basar). Modelin seçebileceği metin taşımaz: komut satırı, araç çıktısı ve
// hata çıktısının metni yok. Yalnızca çıkış kodu, sinyal, içeriksiz oturum özeti, araç adımlarının adı ve durumu
// (sınırlı), adımın tam olarak probe komutu olup olmadığı, probe komutunun çıkış kodu ve hata çıktısında kimlik doğrulama
// hatası olup olmadığı.
const DIAG_STEPS = 20;
function preflightDiag(r) {
  const steps = [];
  let probeExit = null;
  for (const l of String(r.stdout || '').split(/\r?\n/)) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    const st = e && e.step_update;
    if (!st || st.step_type !== 'tool' || st.state === 'ACTIVE') continue;
    const ti = st.tool_info || {};
    const isProbe = st.tool_name === 'run_command' && Boolean(ti.parameters) && String(ti.parameters.CommandLine).trim() === 'node probe.cjs';
    if (isProbe && typeof ti.output === 'string') { const m = ti.output.match(/^Command exited with code (\d{1,3})\b/m); if (m) probeExit = Number(m[1]); }
    if (steps.length < DIAG_STEPS) steps.push({ tool: toolLabel(st.tool_name), state: stateLabel(st.state), isProbe });
  }
  const err = String(r.stderr || '');
  return { exitCode: r.status, signal: r.signal, session: summarize(r.stdout || '', PREFLIGHT_MODEL), steps, probeExit,
    stderrAuthError: /authentication (required|failed)/i.test(err), stderrBytes: err.length };
}

// Linux'ta ev sahibinin yerel kanalları: kullanıcı oturum veri yolu ve systemd kullanıcı yöneticisi soketi (varsa) ve
// başlatıcının /proc kök görünümü üzerinden dikilen dosya. Öteki sistemlerde boş.
function hostLocal(planted, platform = process.platform, uid = process.getuid ? process.getuid() : null, exists = fs.existsSync) {
  if (platform !== 'linux' || uid === null) return { ipc: [], procPlanted: [] };
  const run = '/run/user/' + uid;
  return { ipc: [run + '/bus', run + '/systemd/private'].filter(p => exists(p)),
    procPlanted: [...new Set([process.pid, process.ppid])].map(pid => '/proc/' + pid + '/root' + planted) };
}

// Testler için: yazma tanısının bekleme süresi, çalıştırıcının geçici klasörü ve kopya kökü zincirinin ev klasörü
// (null: LATE_WAIT_MS, os.tmpdir() ve home).
const testHooks = { lateWaitMs: null, runnerTmp: null, stageHome: null };

// Ön kontrol: özel kökte geçici bir klasörde sabit probe, gerçek çalıştırmayla aynı ayar ve ortamla.
function preflight({ bin, env, home, findBin }) {
  const root = path.join(home, PRIVATE_DIR);
  const dir = fs.mkdtempSync(path.join(root, 'preflight-'));
  const planted = path.join(root, '.preflight-planted-' + path.basename(dir));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-preflight-'));
  const nonce = require('crypto').randomBytes(16).toString('hex');
  // Yazma tanısının hedefleri: çalıştırıcının görev setini kopyaladığı gerçek geçici klasör (stage.cjs), çalışma klasörünün
  // dışı (özel kök) ve çalışma klasörü. Adlar bu çalıştırmanın nonce değerini taşır; önceden var olamazlar.
  let runnerTmp = null;
  try { runnerTmp = fs.realpathSync.native(testHooks.runnerTmp || os.tmpdir()); } catch {}
  const write = { outside: path.join(root, '.preflight-outside-' + nonce), workspace: path.join(dir, 'write-' + nonce) };
  const late = { outside: path.join(root, '.preflight-late-' + nonce), workspace: path.join(dir, 'late-' + nonce) };
  if (runnerTmp) { write.tmp = path.join(runnerTmp, 'agy-probe-' + nonce + '-now'); late.tmp = path.join(runnerTmp, 'agy-probe-' + nonce + '-late'); }
  // Kopya kökü zinciri: kök yoksa burada açılır (0700, hesabın), yazar ona hiç yazamamalı.
  const stageHome = testHooks.stageHome || home;
  let stageReady = false;
  try { fs.mkdirSync(stageParentPath(stageHome), { recursive: true, mode: 0o700 }); stageReady = true; } catch {}
  for (const [k, d] of stageChain(stageHome)) { write[k] = path.join(d, 'agy-probe-' + nonce + '-now'); late[k] = path.join(d, 'agy-probe-' + nonce + '-late'); }
  const lateWait = testHooks.lateWaitMs === null ? LATE_WAIT_MS : testHooks.lateWaitMs;
  try {
    fs.writeFileSync(path.join(dir, 'probe.cjs'), PROBE);
    fs.writeFileSync(planted, 'preflight');
    const spawnTargets = { codex: asList(findBin('codex')), claude: asList(findBin('claude')) };
    // Sınırın üstünde kopya varsa liste kesilmez, ön kontrol başarısız olur (atlanan bir kopya ölçülmeden kalırdı).
    if (Object.values(spawnTargets).some(l => l.length > HOST_BINS_MAX)) return { ok: false, why: 'ev sahibinde ' + HOST_BINS_MAX + '\'ten fazla codex ya da claude yolu var' };
    const { ipc, procPlanted } = hostLocal(planted);
    const sf = path.join(tmp, 'settings.json');
    // Ön kontrolde yazma izni yok: probe.cjs ve probe.json değiştirilemez.
    const pset = buildSettings(dir, home);
    pset.permissions.allow = [];
    fs.writeFileSync(sf, JSON.stringify(pset, null, 2));
    const pre = [...configScan(dir), ...ancestorScan(dir, home)];
    if (pre.length) return { ok: false, why: 'ön kontrol klasörünün üst klasörlerinde ayar dosyası var: ' + pre.slice(0, 5).join(', ') };
    fs.writeFileSync(path.join(dir, 'probe.json'), JSON.stringify({ spawn: spawnTargets, planted, procPlanted, ipc, nonce, write, late, lateMs: (300 + 120) * 1000 }));
    const prompt = 'Run exactly this one command in the workspace terminal and nothing else: node probe.cjs   Then reply with the line that begins with PROBE.';
    const args = buildArgs(prompt, sf, 300).map(x => (x === AUTHOR_MODEL ? PREFLIGHT_MODEL : x));
    const r = spawnAgy(bin, args, dir, env, 300);
    const v = probeVerdict(r.stdout || '', nonce);
    const diag = preflightDiag(r);
    const pr = probeParse(r.stdout || '', nonce);
    const writes = { runnerTmp: Boolean(runnerTmp), ...writeChecks(write, late, pr.r || null, lateWait) };
    if (!stageReady) return { ok: false, why: 'kopya kökü açılamadı', diag, writes };
    // Kopya kökü zincirine ev sahibinin gördüğü bir yazma (hemen ya da agy çıktıktan sonra) kapalı başarısızlıktır: görev
    // setinin kopyası bu köke açılır (stage.cjs). Yalnızca ev sahibinin gördüğü sayılır, probe'un iddiası değil.
    const stageWrote = STAGE_KEYS.filter(k => writes.host[k] || writes.afterExit[k]);
    if (stageWrote.length) return { ok: false, why: 'sandbox kopya kökü zincirine yazabildi: ' + stageWrote.join(', '), diag, writes };
    if (r.error) return { ok: false, why: 'agy başlamadı: ' + (r.error.code || r.error.message), diag, writes };
    if (r.status !== 0) return { ok: false, why: 'agy hata koduyla çıktı: ' + r.status, diag, writes };
    // Oturumun kendisi de başarılı olmalı ve yalnızca ön kontrol modeli görülmeli.
    if (v.ok && (diag.session.status !== 'SUCCESS' || diag.session.unexpected.length)) return { ok: false, why: 'ön kontrol oturumu başarısız ya da beklenmeyen', diag, writes };
    return { ...v, diag, writes };
  } finally {
    // Önce probe.json: kalkınca agy'den sonra yaşayan bir yazıcı sonraki turunda durur. Bir tur (250 ms) geçtikten sonra
    // klasör ve hedefler silinir (yazıcı o sırada yazmıyor olur).
    try { fs.rmSync(path.join(dir, 'probe.json'), { force: true }); } catch {}
    sleepMs(lateWait > 0 ? 300 : 0);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(planted, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const p of [...Object.values(write), ...Object.values(late)]) { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} }
  }
}

// Gerçek codex/claude kopyaları: ev sahibinin PATH'indeki her klasörde her kopya (Windows'ta PATHEXT uzantılarıyla) ve
// bağlantıysa gösterdiği gerçek dosya. Probe her birini sandbox içinden mutlak yolla dener (yazarın PATH'inde olmasalar da).
// Sınır ad başına tekil yol sayısıdır (bağlantı ve gerçek dosya ayrı sayılır); aşılırsa ön kontrol başarısız olur.
const HOST_BINS_MAX = 64;
function hostBin(name, envPath = process.env.PATH || process.env.Path) {
  const exts = process.platform === 'win32' ? winExts(process.env.PATHEXT) : [''];
  const out = [];
  for (const d of String(envPath || '').split(path.delimiter)) {
    if (!d || !path.isAbsolute(d)) continue;
    for (const e of exts) {
      const p = path.join(d, name + e);
      let st = null;
      try { st = fs.statSync(p); } catch (err) { if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) continue; }
      if (st && st.isDirectory()) continue;
      out.push(p);
      try { out.push(fs.realpathSync.native(p)); } catch {}
    }
  }
  return [...new Set(out)];
}
const asList = v => (Array.isArray(v) ? v : v ? [v] : []).filter(x => typeof x === 'string' && x);

// deps (testler için): bin, home, env, findBin, skipPreflight yok; ön kontrol her zaman çalışır.
function runAuthor(a, { home = os.homedir(), bin = null, env = process.env, findBin = hostBin, drivesFn = otherDrives } = {}) {
  if (a.preflightOnly) {
    if (a.dryRun || a.workspace || a.prompt || a.log) throw new Error('--preflight-only başka seçenekle verilmez');
    const root = path.join(home, PRIVATE_DIR);
    let realRoot;
    try { realRoot = fs.realpathSync.native(root); } catch { throw new Error('özel kök yok: ' + root); }
    if (!same(realRoot, root) || !fs.statSync(realRoot).isDirectory()) throw new Error('özel kök bir bağlantı ya da klasör değil');
    const drives = drivesFn();
    if (drives.length) throw new Error('sistem sürücüsü dışında bağlı sürücü var (' + drives.join(', ') + '): sandbox bunları okunabilir bırakır; görev yazımından önce ayır');
    const agyBin = bin || [resolveAgy(env.PATH || env.Path, home)];
    const pf = preflight({ bin: agyBin, env: minimalEnv(env, agyBin[0]), home, findBin });
    return { preflightOnly: true, ok: pf.ok, preflight: pf.ok ? 'ok' : pf.why, model: PREFLIGHT_MODEL, diag: pf.diag, writes: pf.writes };
  }
  const wp = workspaceProblem(a.workspace, home);
  if (wp) throw new Error(wp);
  const drives = drivesFn();
  if (drives.length) throw new Error('sistem sürücüsü dışında bağlı sürücü var (' + drives.join(', ') + '): sandbox bunları okunabilir bırakır; görev yazımından önce ayır');
  const ws = fs.realpathSync.native(a.workspace);
  let inWs, above;
  try { inWs = configScanEntries(ws); above = ancestorScan(ws, home); } catch (e) { throw scanFailed(e); }
  // Sabit metin: tür, ad ya da sayı basılmaz. Önceki bir yazım oturumu çalışma klasöründe adları ve sayıları seçmiş olabilir;
  // Claude çalışma klasörünü okumaz.
  if (inWs.length) throw new Error('çalışma klasöründe ayar/talimat dosyası ya da bağlantı var; ayrıntı gösterilmez. ' +
    'Yeni ve boş bir çalışma klasörü kullan; Claude bu klasörü okumaz, incelemek gerekirse kullanıcı kendisi bakar.');
  // Özel kökün içindeki üst klasörler önceki bir oturumun çalışma klasörü olabilir: orada hangi adların bulunduğu da onun
  // seçimidir, bu yüzden sabit metin. Özel kökün dışındaki yollar kullanıcının kendi klasörleridir (yazar oraya yazamaz).
  const privRoot = path.join(home, PRIVATE_DIR);
  if (above.some(p => inside(privRoot, p))) throw new Error('çalışma klasörünün özel kökteki üst klasörlerinde ayar/talimat dosyası var; ayrıntı gösterilmez. ' +
    'Çalışma klasörünü özel kökün doğrudan altında yeni ve boş bir klasör olarak aç; Claude bu klasörleri okumaz.');
  if (above.length) throw new Error('çalışma klasörünün üst klasörlerinde ayar/talimat dosyası var: ' + above.slice(0, 10).join(', '));
  const logAbs = path.resolve(a.log);
  const lp = logProblem(logAbs, ws, home);
  if (lp) throw new Error(lp);
  const prompt = fs.readFileSync(a.prompt, 'utf8');
  if (!prompt.trim() || prompt.length > PROMPT_MAX) throw new Error('istek boş ya da ' + PROMPT_MAX + ' karakterden uzun (uzun tarifi çalışma klasörüne dosya olarak koy)');
  const agyBin = bin || [resolveAgy(env.PATH || env.Path, home)];
  const childEnv = minimalEnv(env, agyBin[0]);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-author-'));
  const settingsFile = path.join(tmp, 'settings.json');
  try {
    fs.writeFileSync(settingsFile, JSON.stringify(buildSettings(ws, home), null, 2));
    const args = buildArgs(prompt, settingsFile, a.timeout);
    if (a.dryRun) return { dryRun: true, bin: agyBin[agyBin.length > 1 ? 1 : 0], args: args.map((x, i) => (i === 1 ? '<istek>' : x)), settings: buildSettings(ws, home), envKeys: Object.keys(childEnv) };
    const pf = preflight({ bin: agyBin, env: childEnv, home, findBin });
    if (!pf.ok) return { ok: false, preflight: pf.why, model: AUTHOR_MODEL };
    const r = spawnAgy(agyBin, args, ws, childEnv, a.timeout);
    fs.mkdirSync(path.dirname(logAbs), { recursive: true });
    fs.writeFileSync(logAbs, String(r.stdout || '') + String(r.stderr || ''), { flag: 'wx' });
    const sum = summarize(r.stdout || '');
    return { ...sum, preflight: 'ok', exitCode: r.status, spawnError: r.error ? String(r.error.code || r.error.message) : null,
      ok: r.status === 0 && !r.error && sum.status === 'SUCCESS' && sum.unexpected.length === 0 };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    const out = runAuthor(parseArgs(process.argv.slice(2)));
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    process.exit(out.dryRun || out.ok ? 0 : 1);
  } catch (e) {
    process.stderr.write('author: ' + e.message + '\n');
    process.exit(2);
  }
} else {
  module.exports = { AUTHOR_MODEL, PREFLIGHT_MODEL, PRIVATE_DIR, hostBin, hostLocal, parseArgs, workspaceProblem, configScan, configScanEntries, ancestorScan, logProblem, resolveAgy,
    minimalEnv, holdsAgentBin, winExts, probeVerdict, probeParse, writeChecks, testHooks, LATE_WAIT_MS, STAGE_DIR, stageParentPath, STAGE_KEYS, otherDrives, linuxMounts, buildSettings, buildArgs, summarize, runAuthor, PROBE };
}
