'use strict';
// OpenShell arka ucu (run.cjs --backend openshell). Çalıştırıcı Windows'ta kalır; OpenShell'e ve WSL'e her çağrı tek
// yardımcıdan geçer: wsl.exe -d <dağıtım> --exec <program> <argümanlar…>, argüman dizisiyle (hiçbir yerde kabuk metni
// yok). Aday ve kontrol ayrı OpenShell sandbox'larında (mikro VM) çalışır: aday sağlayıcıyla (codex-eval) ve görevin
// fixture'ıyla, kontrol sağlayıcısız ve ağsız ayrı bir sandbox'ta. Gizli dosyalar aday sandbox'ına hiç girmez.
// Ayrıntılar ve bilinen sınırlar: claude/models/README.md "OpenShell arka ucu".
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

// Sandbox içindeki yollar (mikro VM'de çalışma klasörü her zaman /sandbox).
const SB_ROOT = '/sandbox';
const SB_WORK = '/sandbox/work';
const SB_OUT = '/sandbox/out';
const SB_HOME = '/sandbox/.home';
const LAST_MESSAGE = SB_OUT + '/last.md';
const IMAGE_CODEX = '/usr/local/lib/codex/bin/codex';
const IMAGE_START = '/usr/local/lib/codex/start.cjs';
// Sandbox'ta ve WSL'de çalıştırılan araçlar mutlak yolla (imajda /usr salt okunurdur).
const BIN = { node: '/usr/local/bin/node', timeout: '/usr/bin/timeout', python: '/usr/bin/python3', find: '/usr/bin/find',
  sha256sum: '/usr/bin/sha256sum', mkdir: '/usr/bin/mkdir', rm: '/usr/bin/rm', chmod: '/usr/bin/chmod',
  printenv: '/usr/bin/printenv', podman: '/usr/bin/podman' };

// Politikalar. JSON geçerli bir YAML'dır (openshell policy lint kabul ediyor); özetleri bu metinden alınır.
// Landlock hard_requirement: kurallar uygulanamazsa sandbox açılmaz (best_effort kuralsız açardı). Ağ kuralı yok:
// kontrol sandbox'ında bütün çıkışlar kapalı; aday sandbox'ında ağı yalnızca sağlayıcının katmanı açar (codex
// ikilisi, sağlayıcı profilindeki uç noktalar).
const SYSTEM_READ_ONLY = ['/bin', '/usr', '/lib', '/proc', '/dev/urandom', '/etc', '/var/log'];
const basePolicy = () => ({ version: 1,
  filesystem_policy: { include_workdir: true, read_only: [...SYSTEM_READ_ONLY], read_write: ['/tmp', '/dev/null'] },
  landlock: { compatibility: 'hard_requirement' } });
const POLICIES = { candidate: basePolicy(), check: basePolicy() };
const policyText = p => JSON.stringify(p, null, 2) + '\n';

// Salt okunur görevler için ikinci bir Landlock katmanı. OpenShell'in yükleme aracı (tar) da sandbox politikasıyla
// çalışır ve dosya sistemi politikası canlı (durdurulmuş dahil) bir sandbox'ta daraltılamaz (ölçüldü, 2026-11-28):
// /sandbox/work salt okunur olsaydı fixture yüklenemezdi. Bu yüzden aday, çalışma klasörü yüklendikten sonra bu
// katmanın altında başlar: katman yazma türü hakları ele alır ve yalnızca aşağıdaki yollara izin verir; okuma ve
// çalıştırma dış politikaya kalır. Katman kaldırılamaz ve alt süreçlere geçer (no_new_privs + landlock_restrict_self).
const RO_WRITABLE = ['/tmp', '/dev/null', SB_HOME, SB_OUT];
const RO_LAYER_PY = [
  'import ctypes, os, sys',
  'libc = ctypes.CDLL(None, use_errno=True)',
  'libc.syscall.restype = ctypes.c_long',
  'abi = libc.syscall(444, None, ctypes.c_size_t(0), ctypes.c_uint32(1))',
  'if abi < 3:',
  '    sys.stderr.write("landlock-ro: Landlock ABI %d < 3\\n" % abi); sys.exit(125)',
  'WRITE_FILE, REMOVE_DIR, REMOVE_FILE, REFER, TRUNCATE = 1 << 1, 1 << 4, 1 << 5, 1 << 13, 1 << 14',
  'MAKE = sum(1 << b for b in range(6, 13))',
  'HANDLED = WRITE_FILE | REMOVE_DIR | REMOVE_FILE | MAKE | REFER | TRUNCATE',
  'class RulesetAttr(ctypes.Structure):',
  '    _fields_ = [("handled_access_fs", ctypes.c_uint64)]',
  'class PathBeneath(ctypes.Structure):',
  '    _pack_ = 1',
  '    _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int32)]',
  'attr = RulesetAttr(HANDLED)',
  'rfd = libc.syscall(444, ctypes.byref(attr), ctypes.c_size_t(ctypes.sizeof(attr)), ctypes.c_uint32(0))',
  'if rfd < 0:',
  '    sys.stderr.write("landlock-ro: create_ruleset failed\\n"); sys.exit(125)',
  'sep = sys.argv.index("--")',
  'for p in sys.argv[1:sep]:',
  '    fd = os.open(p, os.O_PATH | os.O_CLOEXEC)',
  '    rights = HANDLED if os.path.isdir(p) else (WRITE_FILE | TRUNCATE)',
  '    if libc.syscall(445, ctypes.c_int(rfd), ctypes.c_int(1), ctypes.byref(PathBeneath(rights, fd)), ctypes.c_uint32(0)) != 0:',
  '        sys.stderr.write("landlock-ro: add_rule failed\\n"); sys.exit(125)',
  '    os.close(fd)',
  'if libc.prctl(38, 1, 0, 0, 0) != 0:',
  '    sys.stderr.write("landlock-ro: no_new_privs failed\\n"); sys.exit(125)',
  'if libc.syscall(446, ctypes.c_int(rfd), ctypes.c_uint32(0)) != 0:',
  '    sys.stderr.write("landlock-ro: restrict_self failed\\n"); sys.exit(125)',
  'os.close(rfd)',
  'os.execv(sys.argv[sep + 1], sys.argv[sep + 1:])',
  ''].join('\n');
const roLayerArgv = () => [BIN.python, '-I', '-c', RO_LAYER_PY, ...RO_WRITABLE, '--'];

// Davranış denemeleri: politika kendini doğrulamaz (best_effort ya da atlanan yol sessizce geçebilirdi). Betikler
// komut satırında değil standart girdiden verilir (node -): bu makinede komut satırında child_process + net taşıyan
// bir süreç başlatma virüs korumasınca EPERM ile engelleniyor (run.cjs runCheck'teki gibi; wsl.exe'nin komut satırı
// da Windows'ta görünür). Başarı 0 değil 42'dir: betik ulaşmazsa node - boş betiği çalıştırıp 0 döner.
const PROBE_OK = 42;
// Kontrol: Node izin modeli alt süreci ve ağı reddetmeli (run.cjs runCheck'teki denemeyle aynı).
const PERMISSION_PROBE = 'const D=e=>e&&e.code==="ERR_ACCESS_DENIED";' +
  'try{require("child_process").spawnSync(process.execPath,["-e","0"]);process.exit(3)}catch(e){if(!D(e))process.exit(3)}' +
  'let s;try{s=require("net").connect(9,"127.0.0.1")}catch(e){process.exit(D(e)?42:3)}' +
  's.on("error",e=>process.exit(D(e)?42:3));s.on("connect",()=>process.exit(3));setTimeout(()=>process.exit(3),5000);';
// Kontrol sandbox'ı: Landlock etkin (politikada olmayan /home okunamaz) ve ağ kapalı (dışarıya bağlantı kurulamaz).
const ISOLATION_PROBE = 'const fs=require("fs");try{fs.readdirSync("/home");process.exit(3)}catch(e){if(e.code!=="EACCES"&&e.code!=="EPERM")process.exit(3)}' +
  'const s=require("net").connect(443,"1.1.1.1");s.on("connect",()=>process.exit(3));s.on("error",()=>process.exit(42));setTimeout(()=>process.exit(42),3000);';
// Aday: sağlayıcının yer tutucu erişim değeri ve hesap kimliği ortamda olmalı (değerleri yazdırılmaz).
const CANDIDATE_ENV_PROBE = 'process.exit(process.env.CODEX_AUTH_ACCESS_TOKEN&&process.env.CODEX_ACCOUNT_ID?42:3)';
// Salt okunur katman: çalışma klasörüne yazma reddedilmeli, çıktı klasörüne yazma kabul edilmeli.
const RO_PROBE = 'const fs=require("fs");const D=e=>e&&["EACCES","EPERM","ERR_ACCESS_DENIED"].includes(e.code);' +
  'const w="/sandbox/work/.model-eval-ro-probe";try{fs.writeFileSync(w,"x");fs.rmSync(w,{force:true});process.exit(3)}catch(e){if(!D(e))process.exit(3)}' +
  'try{fs.writeFileSync("/sandbox/out/.ro-probe","x");fs.rmSync("/sandbox/out/.ro-probe")}catch{process.exit(4)}process.exit(42)';

// Sınırlar: model çalışmasından sonra indirilen klasör (yerel diski doldurmasın) ve son mesaj.
const WORK_MAX_ENTRIES = 20000;
const WORK_MAX_BYTES = 256 * 1024 * 1024;
const ANSWER_MAX = 8 * 1024 * 1024;
const CREATE_TIMEOUT_MS = 360000;
const STEP_TIMEOUT_MS = 300000;
const NON_REGULAR = 'non-regular-entry';

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const canon = v => JSON.stringify(v === undefined ? null : v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x));
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// wsl.exe argümanları: dağıtım ve --exec; programın argümanları olduğu gibi (kabuk yok).
const bridgeArgv = (distro, argv) => ['-d', distro, '--exec', ...argv];

// wsl.exe mutlak yolla çözülür (Windows yalın adı önce o anki klasörde arar).
function resolveWsl() {
  if (process.platform !== 'win32') throw new Error('the OpenShell backend runs the runner on Windows and reaches OpenShell through wsl.exe');
  const r = spawnSync('where', ['wsl'], { cwd: os.homedir(), encoding: 'utf8', windowsHide: true });
  const hit = String(r.stdout || '').split(/\r?\n/).map(l => l.trim()).find(l => path.isAbsolute(l) && /\.exe$/i.test(l));
  if (!hit) throw new Error('wsl.exe not found');
  return hit;
}

function realSpawn(distro) {
  let exe = null;
  return (argv, opts = {}) => {
    if (!exe) exe = resolveWsl();
    return spawnSync(exe, bridgeArgv(distro, argv), { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, ...opts });
  };
}

// find + sha256sum çıktısından klasör dökümü: göreli yol -> { type, nlink, size } ve normal dosyaların özeti.
// Aynı kod hem sandbox'ta (aday ya da kontrol sandbox'ı) hem WSL'de (indirilen kopya) çalışır; türler ve bağlantı
// sayısı Linux tarafında okunur (\\wsl$ üzerinden Windows'un gördüğü türe güvenilmez).
function manifest(run, root, limits = false) {
  const l = run([BIN.find, root, '-mindepth', '1', '-printf', '%y\\t%n\\t%s\\t%P\\0']);
  if (l.error || l.status !== 0) return { error: 'listing failed (' + (l.error ? l.error.code || l.error.message : 'exit ' + l.status) + ')' };
  const entries = new Map();
  let bytes = 0;
  for (const rec of String(l.stdout).split('\0')) {
    if (!rec) continue;
    const m = /^([a-zA-Z])\t(\d+)\t(\d+)\t([\s\S]+)$/.exec(rec);
    if (!m) return { error: 'unexpected listing output' };
    entries.set(m[4], { type: m[1], nlink: Number(m[2]), size: Number(m[3]) });
    if (m[1] === 'f') bytes += Number(m[3]);
  }
  if (limits && (entries.size > WORK_MAX_ENTRIES || bytes > WORK_MAX_BYTES)) return { tooLarge: entries.size + ' entries, ' + bytes + ' bytes' };
  const h = run([BIN.find, root, '-mindepth', '1', '-type', 'f', '-exec', BIN.sha256sum, '-z', '--', '{}', '+']);
  if (h.error || h.status !== 0) return { error: 'hashing failed (' + (h.error ? h.error.code || h.error.message : 'exit ' + h.status) + ')' };
  const prefix = root.endsWith('/') ? root : root + '/';
  const sums = new Map();
  for (const rec of String(h.stdout).split('\0')) {
    if (!rec) continue;
    const m = /^([0-9a-f]{64}) {2}([\s\S]+)$/.exec(rec);
    if (!m || !m[2].startsWith(prefix)) return { error: 'unexpected hash output' };
    sums.set(m[2].slice(prefix.length), m[1]);
  }
  // after: run.cjs snapshot() biçimi (göreli yol -> SHA-256 ya da non-regular-entry); klasörler ayrı.
  const after = new Map();
  const dirs = new Set();
  for (const [rel, e] of entries) {
    if (e.type === 'd') { dirs.add(rel); continue; }
    if (e.type === 'f' && e.nlink <= 1) {
      if (!sums.has(rel)) return { error: 'entry changed while it was read: ' + rel };
      after.set(rel, sums.get(rel));
    } else after.set(rel, NON_REGULAR);
  }
  return { entries, sums, after, dirs };
}

// İki döküm aynı mı? Farklı ilk girdinin yolunu, aynıysa null döndürür (tür, boyut ve normal dosyanın özeti).
function treeDifference(a, b) {
  for (const [rel, e] of a.entries) {
    const f = b.entries.get(rel);
    if (!f || f.type !== e.type) return rel;
    if (e.type === 'f' && (f.size !== e.size || a.sums.get(rel) !== b.sums.get(rel))) return rel;
  }
  for (const rel of b.entries.keys()) if (!a.entries.has(rel)) return rel;
  return null;
}

// Yerel bir klasörü (görevin fixture'ı) ağaç olarak okur: göreli yol -> içerik, klasörler ayrı. Normal dosya ya da
// klasör olmayan girdi (bağlantı vb.) görev tanımı hatasıdır.
function readTree(root) {
  const files = new Map();
  const dirs = new Set();
  (function walk(dir, rel) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      const st = fs.lstatSync(abs);
      if (st.isDirectory()) { dirs.add(r); walk(abs, r); }
      else if (st.isFile() && st.nlink <= 1) files.set(r, fs.readFileSync(abs));
      else throw new Error(r + ': not a regular file or directory');
    }
  })(root, '');
  return { files, dirs };
}

// Ağacın beklenen dökümü (yükleme doğrulaması için).
function expectedManifest(tree) {
  const entries = new Map();
  const sums = new Map();
  const addDir = d => { for (let p = d; p && !entries.has(p); p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '') entries.set(p, { type: 'd' }); };
  for (const d of tree.dirs) addDir(d);
  for (const [rel, buf] of tree.files) {
    if (rel.includes('/')) addDir(rel.slice(0, rel.lastIndexOf('/')));
    entries.set(rel, { type: 'f', nlink: 1, size: buf.length });
    sums.set(rel, sha256(buf));
  }
  return { entries, sums };
}

function writeTree(dst, tree) {
  fs.mkdirSync(dst, { recursive: true });
  for (const d of [...tree.dirs].sort()) fs.mkdirSync(path.join(dst, ...d.split('/')), { recursive: true });
  for (const [rel, buf] of tree.files) {
    const f = path.join(dst, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, buf, { flag: 'wx' });
  }
}

const tailLine = t => String(t || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';

class OpenShellSession {
  #accountId;

  // o: { distro, image, provider, accountId (yalnızca aday için), spawn (testler), stageRoot (testler: yerel klasör),
  //      toHost (testler), marginMs, hiddenDir, resultsMax, startScript (depodaki start.cjs) }
  constructor(o) {
    this.distro = o.distro || 'Ubuntu';
    this.image = o.image;
    this.provider = o.provider || null;
    this.#accountId = o.accountId || null;
    this.spawn = o.spawn || realSpawn(this.distro);
    this.toHost = o.toHost || (lin => '\\\\wsl$\\' + this.distro + lin.split('/').join('\\'));
    this.stageBase = o.stageRoot || null;
    this.marginMs = o.marginMs === undefined ? 60000 : o.marginMs;
    this.hiddenDir = o.hiddenDir || '__hidden__';
    this.resultsMax = o.resultsMax || 16 * 1024 * 1024;
    this.startScript = o.startScript || path.join(__dirname, 'openshell', 'start.cjs');
    this.runId = crypto.randomBytes(5).toString('hex');
    this.seq = 0;
    this.live = new Set();
    this.root = null;
    this.wslHome = null;
  }

  call(argv, opts = {}) {
    const r = this.spawn(argv, opts);
    return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
  }
  cli(args, opts) { return this.call(['openshell', ...args], opts); }

  // Kayıtlara girebilecek metinden hesap kimliğini ve yerel hazırlık yollarını çıkarır.
  redact(text) {
    let out = String(text);
    if (this.#accountId) out = out.replace(new RegExp(escRe(this.#accountId), 'gi'), '<account-id>');
    if (this.root) for (const v of [this.root, this.toHost(this.root)]) out = out.split(v).join('<stage>');
    if (this.wslHome) out = out.split(this.wslHome).join('<wsl-home>');
    return out;
  }
  // Cevaplarda ve değişiklik kaydında sandbox'ın çalışma klasörü de yer tutucuyla yazılır (Windows'taki <workdir> gibi).
  redactAnswer(text) { return this.redact(text).split(SB_WORK).join('<workdir>'); }
  why(r) {
    const how = r.error ? (r.error.code || r.error.message) : 'exit ' + r.status;
    const last = tailLine(r.stderr) || tailLine(r.stdout);
    return this.redact(how + (last ? ': ' + last.slice(0, 200) : ''));
  }

  stageRoot() {
    if (this.root) return this.root;
    let base = this.stageBase;
    if (!base) {
      const h = this.call([BIN.printenv, 'HOME']);
      const home = String(h.stdout).trim();
      if (h.error || h.status !== 0 || !/^\/[A-Za-z0-9._/-]+$/.test(home)) throw new Error('the WSL home directory could not be read');
      this.wslHome = home;
      base = home + '/.cache/model-eval-os';
    }
    const root = base + '/' + this.runId;
    fs.mkdirSync(this.toHost(root), { recursive: true });
    const c = this.call([BIN.chmod, '700', base, root]);
    if (c.error || c.status !== 0) throw new Error('the staging directory could not be made private (' + this.why(c) + ')');
    this.root = root;
    return root;
  }

  removeStage(lin) { this.call([BIN.rm, '-rf', '--one-file-system', '--', lin], { timeout: STEP_TIMEOUT_MS }); }

  accountEnv() {
    if (!this.#accountId) throw new Error('the OpenShell candidate sandbox needs the account id (--openshell-codex-home)');
    const w = process.env.WSLENV ? process.env.WSLENV + ':' : '';
    return { ...process.env, CODEX_ACCOUNT_ID: this.#accountId, WSLENV: w + 'CODEX_ACCOUNT_ID' };
  }

  // Sandbox oluşturur ve Ready olduğunu, istenen politikayla (gateway-global bir politika olmadan) açıldığını doğrular.
  // Hesap kimliği komut satırına girmez: --env-from ile CLI sürecinin ortamından (WSLENV) okunur.
  create(policyKey, withProvider, sleepSec) {
    const name = 'mev-' + this.runId + '-' + (++this.seq);
    const dir = this.stageRoot() + '/' + name;
    fs.mkdirSync(this.toHost(dir), { recursive: true });
    const pol = dir + '/policy.yaml';
    fs.writeFileSync(this.toHost(pol), policyText(POLICIES[policyKey]));
    const args = ['sandbox', 'create', '--name', name, '--from', this.image, '--policy', pol,
      '--label', 'model-eval-run=' + this.runId, '--no-tty', '--detach', '--no-auto-providers',
      ...(withProvider ? ['--provider', this.provider, '--env-from', 'CODEX_ACCOUNT_ID'] : []),
      '--', 'sleep', String(sleepSec)];
    this.live.add(name);
    const box = { name, dir };
    const r = this.cli(args, { timeout: CREATE_TIMEOUT_MS, ...(withProvider ? { env: this.accountEnv() } : {}) });
    if (r.error || r.status !== 0) return { ...box, error: 'sandbox create failed (' + this.why(r) + ')' };
    // --detach Ready olunca döner (ölçüldü); yine de kısa bir süre Ready beklenir, hata durumunda hemen bırakılır.
    let j = null;
    for (let i = 0; i < 60; i++) {
      const g = this.cli(['sandbox', 'get', name, '-o', 'json'], { timeout: 60000 });
      try { j = JSON.parse(g.stdout); } catch { j = null; }
      if (!j || j.phase === 'Ready' || /error|fail|stop|delet/i.test(String(j.phase))) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
    if (!j || j.phase !== 'Ready') return { ...box, error: 'sandbox is not ready (' + (j ? String(j.phase).slice(0, 40) : 'status unreadable') + ')' };
    // Okunan politika etkin politikadır: istenen taban politika ve sağlayıcı varsa yalnızca onun katmanı
    // (_provider_*, yalnızca imajdaki codex ikilisi için); sağlayıcısız sandbox'ta hiçbir ağ kuralı yok.
    const { network_policies: net, ...base } = (j.policy && typeof j.policy === 'object') ? j.policy : {};
    if (j.policy_source !== 'sandbox' || canon(base) !== canon(POLICIES[policyKey])) {
      return { ...box, error: 'the sandbox policy differs from the requested policy (is a gateway-global policy active?)' };
    }
    const layers = Object.entries(net && typeof net === 'object' ? net : {});
    const providerOnly = layers.length > 0 && layers.every(([k, v]) => k.startsWith('_provider_') && v && Array.isArray(v.binaries) &&
      v.binaries.length > 0 && v.binaries.every(b => b && b.path === IMAGE_CODEX));
    if (withProvider ? !providerOnly : layers.length) return { ...box, error: 'the sandbox has unexpected network rules' };
    return box;
  }

  destroy(box) {
    if (!box) return;
    const r = this.cli(['sandbox', 'delete', box.name], { timeout: STEP_TIMEOUT_MS });
    if (!r.error && r.status === 0) this.live.delete(box.name);
    this.removeStage(box.dir);
  }

  // --no-login-shell: sandbox kullanıcısının başlangıç dosyaları (aday HOME'a yazabilir) komuttan önce çalışmasın.
  exec(box, argv, { workdir, input, timeoutMs } = {}) {
    return this.cli(['sandbox', 'exec', '-n', box.name, '--no-tty', '--no-login-shell', ...(workdir ? ['--workdir', workdir] : []), '--', ...argv],
      { timeout: timeoutMs || STEP_TIMEOUT_MS, ...(input !== undefined ? { input } : {}) });
  }
  // --no-git-ignore her zaman: yoksa CLI kaynak klasörde git çalıştırır; modelin bıraktığı bir .git/config
  // (core.fsmonitor) WSL'de komut çalıştırabilirdi (ölçüldü, 2026-11-28). /mnt/c yerine her zaman WSL dosya sistemi.
  upload(box, lin, dest) { return this.cli(['sandbox', 'upload', '--no-git-ignore', box.name, lin, dest], { timeout: STEP_TIMEOUT_MS }); }
  download(box, src, lin) { return this.cli(['sandbox', 'download', box.name, src, lin], { timeout: STEP_TIMEOUT_MS }); }
  inBox(box) { return argv => this.exec(box, argv); }
  onHost() { return argv => this.call(argv, { timeout: STEP_TIMEOUT_MS }); }

  probe(box, argv, script) {
    const r = this.exec(box, [...argv, '-'], { input: script });
    return !r.error && r.status === PROBE_OK ? null : this.why(r);
  }

  // Ağacı WSL'deki hazırlık klasörüne yazar, sandbox'a yükler ve sandbox'taki dökümün beklenenle aynı olduğunu
  // doğrular (/mnt/c'den yükleme sessizce NUL baytları getiriyordu). Sorun varsa nedenini, yoksa null döndürür.
  stageUpload(box, tree, name) {
    const lin = box.dir + '/up/' + name;
    try { writeTree(this.toHost(lin), tree); } catch (e) { return 'staging failed (' + (e.code || e.message) + ')'; }
    const u = this.upload(box, lin, SB_ROOT);
    if (u.error || u.status !== 0) return 'upload failed (' + this.why(u) + ')';
    const m = manifest(this.inBox(box), SB_ROOT + '/' + name);
    if (m.error) return 'upload could not be verified (' + m.error + ')';
    const diff = treeDifference(expectedManifest(tree), m);
    return diff === null ? null : 'upload did not arrive intact: ' + diff;
  }

  // Sandbox'taki bir klasörü indirir; WSL'deki kopyanın dökümü sandbox'taki dökümle (mIn) aynı olmalıdır.
  fetchDir(box, src, lin, mIn) {
    fs.mkdirSync(this.toHost(lin.slice(0, lin.lastIndexOf('/'))), { recursive: true });
    const d = this.download(box, src, lin);
    if (d.error || d.status !== 0) return { error: 'download failed (' + this.why(d) + ')' };
    const m = manifest(this.onHost(), lin);
    if (m.error) return { error: 'download could not be verified (' + m.error + ')' };
    return { diff: treeDifference(mIn, m) };
  }

  // Tek bir normal dosyayı indirir ve özetini doğrular; içeriği ya da null döndürür.
  fetchFile(box, dirIn, rel, mIn, lin, maxBytes) {
    const e = mIn.entries.get(rel);
    if (!e || e.type !== 'f' || e.nlink > 1 || e.size > maxBytes) return null;
    fs.mkdirSync(this.toHost(lin), { recursive: true });
    const d = this.download(box, dirIn + '/' + rel, lin + '/');
    if (d.error || d.status !== 0) return null;
    const m = manifest(this.onHost(), lin);
    const base = rel.split('/').pop();
    if (m.error || m.after.get(base) !== mIn.sums.get(rel)) return null;
    let buf;
    try { buf = fs.readFileSync(path.join(this.toHost(lin), base)); } catch { return null; }
    return sha256(buf) === mIn.sums.get(rel) ? buf : null;
  }

  // Aday denemesi. work: Windows'ta boş bir yerel klasör; modelin çalışmasından sonraki çalışma klasörünün normal
  // dosyaları buraya, özetleri doğrulanarak kopyalanır. Dönüş:
  //   { envError }: model çalışmadan önceki bir arıza (ölçülmedi).
  //   { r, durationMs, answer, after, failure?, tooLarge?, drift? }: r spawnSync biçimindedir (zaman aşımında
  //   error.code ETIMEDOUT); after run.cjs snapshot() biçimindedir ve sandbox'taki dökümden gelir.
  runCandidate({ fixture, prompt, codexArgs, readOnly, timeoutSec, work }) {
    let tree;
    try { tree = readTree(fixture); } catch (e) { return { envError: 'fixture could not be staged (' + (e.code || e.message) + ')' }; }
    const T = timeoutSec;
    let box = null;
    try {
      box = this.create('candidate', true, T + 1800);
      if (box.error) return { envError: box.error };
      const up = this.stageUpload(box, tree, 'work');
      if (up) return { envError: up };
      const mk = this.exec(box, [BIN.mkdir, '-p', SB_OUT, SB_HOME]);
      if (mk.error || mk.status !== 0) return { envError: 'sandbox directories could not be created (' + this.why(mk) + ')' };
      const env = this.probe(box, [BIN.node], CANDIDATE_ENV_PROBE);
      if (env) return { envError: 'provider credentials are not visible in the sandbox (' + env + ')' };
      if (readOnly) {
        const ro = this.probe(box, [...roLayerArgv(), BIN.node], RO_PROBE);
        if (ro) return { envError: 'read-only layer probe failed (' + ro + ')' };
      }
      const argv = [BIN.timeout, '-k', '10', String(T), ...(readOnly ? roLayerArgv() : []), BIN.node, IMAGE_START, ...codexArgs];
      const t0 = Date.now();
      const x = this.exec(box, argv, { workdir: SB_WORK, input: prompt, timeoutMs: T * 1000 + this.marginMs });
      const durationMs = Date.now() - t0;
      // Zaman aşımı yalnızca süre gerçekten dolduysa: 124/137'yi modelin komutu da döndürebilir.
      const timedOut = Boolean(x.error && x.error.code === 'ETIMEDOUT') || ((x.status === 124 || x.status === 137) && durationMs >= T * 1000);
      const r = { status: timedOut ? null : x.status, stdout: x.stdout, stderr: x.stderr,
        error: timedOut ? Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) : x.error };
      const res = { r, durationMs, answer: '' };
      // Model çalıştıktan sonraki her arıza modelin sonucudur (başarısızlık), "ölçülmedi" değil.
      const mIn = manifest(this.inBox(box), SB_WORK, true);
      if (mIn.tooLarge) return { ...res, tooLarge: mIn.tooLarge };
      if (mIn.error) return { ...res, failure: mIn.error };
      res.after = mIn.after;
      const f = this.fetchDir(box, SB_WORK, box.dir + '/dl/work', mIn);
      if (f.error) return { ...res, failure: f.error };
      // İndirilen kopya sandbox'takinden farklıysa hiçbir şey kopyalanmaz: bir klasörün yerinde bağlantı olabilir ve
      // \\wsl$ üzerinden okuma WSL tarafında onu izlerdi. Deneme zaten başarısızdır.
      if (f.diff !== null) { res.drift = f.diff + ' (download differs from the sandbox)'; return res; }
      // Yerel kopya: klasörler ve özeti sandbox'takiyle aynı normal dosyalar (WSL'deki döküm bu yolların gerçek
      // klasör ve dosya olduğunu gösterdi; kopya yalnızca bu çalıştırıcının yazdığı yerdedir).
      const src = this.toHost(box.dir + '/dl/work');
      for (const d of [...mIn.dirs].sort()) {
        try { fs.mkdirSync(path.join(work, ...d.split('/')), { recursive: true }); } catch (e) { res.drift = res.drift || d + ' (cannot be stored on the host: ' + (e.code || e.message) + ')'; }
      }
      for (const [rel, h] of mIn.after) {
        if (h === NON_REGULAR) continue;
        try {
          const buf = fs.readFileSync(path.join(src, ...rel.split('/')));
          if (sha256(buf) !== h) { res.drift = res.drift || rel; continue; }
          fs.writeFileSync(path.join(work, ...rel.split('/')), buf, { flag: 'wx' });
        } catch (e) { res.drift = res.drift || rel + ' (cannot be stored on the host: ' + (e.code || e.message) + ')'; }
      }
      const mOut = manifest(this.inBox(box), SB_OUT);
      if (!mOut.error) {
        const buf = this.fetchFile(box, SB_OUT, 'last.md', mOut, box.dir + '/dl/out', ANSWER_MAX);
        if (buf) res.answer = buf.toString('utf8');
      }
      return res;
    } finally { this.destroy(box); }
  }

  // Kontrol sandbox'ı: sağlayıcısız, ağsız. tree: { files: Map(göreli yol -> içerik), dirs } (gizli dosyalar dahil).
  // Dönüş { sandboxError } ya da run.cjs runChecks için { dirs, runOne, close }. Her süreç kendi klasöründe
  // (/sandbox/c<i>, yeni bir yükleme) ve Node izin modeliyle çalışır: okuma ve yazma yalnızca o klasör, ağ ve alt
  // süreç kapalı (Windows'taki kontrolle aynı kurallar). Sonuç dosyaları süreç biter bitmez indirilip doğrulanır.
  openCheck(tree) {
    const box = this.create('check', false, 7200);
    const locals = [];
    const close = () => {
      this.destroy(box);
      for (const d of locals) fs.rmSync(d, { recursive: true, force: true });
    };
    if (box.error) { close(); return { sandboxError: box.error }; }
    const p1 = this.probe(box, [BIN.node, '--permission', '--allow-fs-read=/sandbox/probe', '--allow-fs-write=/sandbox/probe'], PERMISSION_PROBE);
    const p2 = p1 || this.probe(box, [BIN.node], ISOLATION_PROBE);
    if (p1 || p2) { close(); return { sandboxError: (p1 ? 'Node permission model probe failed (' : 'sandbox isolation probe failed (') + (p1 || p2) + ')' }; }
    const map = new Map();
    let k = 0;
    const dirs = () => {
      const name = 'c' + (k++);
      const problem = this.stageUpload(box, tree, name);
      if (problem) return { skip: 'check dir not usable: ' + problem };
      const ld = fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-oscheck-'));
      locals.push(ld);
      map.set(ld, { sb: SB_ROOT + '/' + name, name });
      return { dir: ld };
    };
    const runOne = (command, ms, ld) => {
      const t = map.get(ld);
      const [cmd, ...rest] = command.split(' ');
      if (cmd !== 'node') return { sandboxError: 'the OpenShell backend runs only node check commands' };
      const argv = [BIN.timeout, '-k', '5', (ms / 1000).toFixed(3), BIN.node, '--permission', '--allow-fs-read=' + t.sb, '--allow-fs-write=' + t.sb, ...rest];
      const t0 = Date.now();
      const r = this.exec(box, argv, { workdir: t.sb, timeoutMs: ms + this.marginMs });
      const elapsed = Date.now() - t0;
      if ((r.error && r.error.code === 'ETIMEDOUT') || ((r.status === 124 || r.status === 137) && elapsed >= ms)) return { passed: false, timedOut: true };
      const passed = !r.error && r.status === 0;
      if (passed) this.fetchResults(box, t, ld);
      return { passed };
    };
    return { dirs, runOne, close };
  }

  // Kontrol sürecinin __hidden__/results*.json dosyalarını (normal dosya, sınır içinde) yerel klasöre getirir.
  // Gelmeyen dosya run.cjs readResultsFile'da "sonuç yok" başarısızlığıdır.
  fetchResults(box, t, ld) {
    const hid = t.sb + '/' + this.hiddenDir;
    const m = manifest(this.inBox(box), hid);
    if (m.error) return;
    for (const rel of m.entries.keys()) {
      if (!/^results(-step\d+)?\.json$/.test(rel)) continue;
      const buf = this.fetchFile(box, hid, rel, m, box.dir + '/res/' + t.name + '/' + rel.replace(/\.json$/, ''), this.resultsMax);
      if (!buf) continue;
      fs.mkdirSync(path.join(ld, this.hiddenDir), { recursive: true });
      fs.writeFileSync(path.join(ld, this.hiddenDir, rel), buf, { flag: 'wx' });
    }
  }

  // Sonuç klasörünün kimliği (summary.json environment.openshell). Herhangi bir parça okunamazsa çalıştırma durur.
  identity() {
    const fail = what => { throw new Error('OpenShell environment could not be recorded: ' + what); };
    const v = this.cli(['--version']);
    const cli = tailLine(v.stdout);
    if (v.error || v.status !== 0 || !/^openshell \S+$/.test(cli)) fail('openshell --version (' + this.why(v) + ')');
    const gi = this.cli(['gateway', 'info']);
    const dn = /Driver name:\s*(\S+)/.exec(gi.stdout), dv = /Driver version:\s*(\S+)/.exec(gi.stdout);
    if (gi.error || gi.status !== 0 || !dn || !dv) fail('gateway info (' + this.why(gi) + ')');
    const im = this.call([BIN.podman, 'image', 'inspect', '--format', '{{.Id}}', this.image]);
    const id = tailLine(im.stdout).replace(/^sha256:/, '');
    if (im.error || im.status !== 0 || !/^[0-9a-f]{64}$/.test(id)) fail('podman image inspect ' + this.image + ' (' + this.why(im) + ')');
    const out = { cli, computeDriver: { name: dn[1], version: dv[1] }, distro: this.distro,
      image: { ref: this.image, id: 'sha256:' + id },
      policies: { candidate: sha256(policyText(POLICIES.candidate)), check: sha256(policyText(POLICIES.check)), readOnlyLayer: sha256(RO_LAYER_PY) },
      provider: null, imageTools: null };
    if (this.provider) {
      const pg = this.cli(['provider', 'get', this.provider]);
      const type = /^\s*Type:\s*(\S+)\s*$/m.exec(pg.stdout);
      if (pg.error || pg.status !== 0 || !type) fail('provider get ' + this.provider + ' (' + this.why(pg) + ')');
      const pe = this.cli(['profile', 'export', type[1], '-o', 'json']);
      let prof = null;
      try { prof = JSON.parse(pe.stdout); } catch {}
      if (pe.error || pe.status !== 0 || !prof || typeof prof !== 'object') fail('profile export ' + type[1]);
      delete prof.resource_version;
      out.provider = { name: this.provider, profile: type[1], profileDigest: sha256(canon(prof)) };
    }
    const box = this.create('check', false, 600);
    try {
      if (box.error) fail(box.error);
      const read = argv => { const r = this.exec(box, argv); return r.error || r.status !== 0 ? null : tailLine(r.stdout); };
      const codex = read([IMAGE_CODEX, '--version']);
      const node = read([BIN.node, '--version']);
      const st = read([BIN.sha256sum, IMAGE_START]);
      if (!codex || !node || !st) fail('image tools could not be read');
      const start = st.split(/\s+/)[0];
      const want = sha256(fs.readFileSync(this.startScript));
      if (start !== want) fail('the image start.cjs differs from ' + path.basename(path.dirname(this.startScript)) + '/start.cjs in the repo; rebuild the image');
      out.imageTools = { codex, node, startScript: start };
    } finally { this.destroy(box); }
    return out;
  }

  // Çalıştırmanın sonunda: kalan sandbox'lar (etiketle de aranır) ve hazırlık klasörü silinir.
  close() {
    for (const name of [...this.live]) this.destroy({ name, dir: (this.root || '') + '/' + name });
    const l = this.cli(['sandbox', 'list', '--selector', 'model-eval-run=' + this.runId, '--names'], { timeout: 60000 });
    if (!l.error && l.status === 0) for (const n of String(l.stdout).split(/\r?\n/).map(s => s.trim()).filter(Boolean)) this.cli(['sandbox', 'delete', n], { timeout: STEP_TIMEOUT_MS });
    if (this.root) this.removeStage(this.root);
  }
}

module.exports = { OpenShellSession, bridgeArgv, manifest, treeDifference, readTree, expectedManifest, policyText, POLICIES, RO_LAYER_PY, RO_WRITABLE,
  roLayerArgv, PERMISSION_PROBE, ISOLATION_PROBE, CANDIDATE_ENV_PROBE, RO_PROBE, PROBE_OK, SB_ROOT, SB_WORK, SB_OUT, SB_HOME, LAST_MESSAGE,
  IMAGE_CODEX, IMAGE_START, BIN, NON_REGULAR, WORK_MAX_ENTRIES, WORK_MAX_BYTES };
