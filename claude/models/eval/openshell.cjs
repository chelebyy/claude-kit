'use strict';
// OpenShell arka ucu (run.cjs --backend openshell). Çalıştırıcı Windows'ta ya da Linux'ta çalışır. Windows'ta OpenShell'e
// ve WSL'e her çağrı tek yardımcıdan geçer: wsl.exe -d <dağıtım> --exec <program> <argümanlar…>; Linux'ta aynı argüman
// dizisi doğrudan çalıştırılır. İkisinde de hiçbir yerde kabuk metni yok. Aday ve kontrol ayrı OpenShell sandbox'larında (mikro VM) çalışır: aday sağlayıcıyla (codex-eval) ve görevin
// fixture'ıyla, kontrol sağlayıcısız ve ağsız ayrı bir sandbox'ta. Gizli dosyalar aday sandbox'ına hiç girmez.
// Ayrıntılar ve bilinen sınırlar: claude/models/README.md "OpenShell arka ucu".
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const guardAttach = require('./guard-attach.cjs');

// Sandbox içindeki yollar (mikro VM'de çalışma klasörü her zaman /sandbox).
const SB_ROOT = '/sandbox';
const SB_WORK = '/sandbox/work';
const SB_OUT = '/sandbox/out';
const SB_HOME = '/sandbox/.home';
const LAST_MESSAGE = SB_OUT + '/last.md';
const IMAGE_CODEX = '/usr/local/lib/codex/bin/codex';
const IMAGE_START = '/usr/local/lib/codex/start.cjs';
const IMAGE_CLAUDE = '/usr/local/lib/claude/claude';
const IMAGE_CLAUDE_START = '/usr/local/lib/claude/start.cjs';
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

// Aday her görevde ikinci bir Landlock katmanının altında başlar (yükleme ve çalıştırıcının kendi adımları bu katmanın
// dışındadır). OpenShell'in yükleme aracı (tar) da sandbox politikasıyla çalışır ve dosya sistemi politikası canlı
// (durdurulmuş dahil) bir sandbox'ta daraltılamaz (ölçüldü, 2026-11-28): bu yüzden kısıt politikayla değil bu katmanla
// konur. Katman yazma türü hakları ele alır ve yalnızca şu yollara izin verir: /tmp, /dev/null, /sandbox/.home,
// /sandbox/out ve salt okunur olmayan görevlerde /sandbox/work. /sandbox'ın kendisinde oluşturma, silme ve yeniden
// adlandırma kapalıdır: adaydan türeyen hiçbir süreç (arka planda kalanlar dahil) /sandbox köküne ya da çalıştırıcının
// /sandbox/.xfer-* aktarma klasörlerine dokunamaz. Okuma ve çalıştırma dış politikaya kalır. Katman kaldırılamaz ve alt
// süreçlere geçer (no_new_privs + landlock_restrict_self).
const LAYER_WRITABLE_BASE = ['/tmp', '/dev/null', SB_HOME, SB_OUT];
const layerWritable = readOnly => (readOnly ? [...LAYER_WRITABLE_BASE] : [...LAYER_WRITABLE_BASE, SB_WORK]);
const WRITE_LAYER_PY = [
  'import ctypes, os, sys',
  'libc = ctypes.CDLL(None, use_errno=True)',
  'libc.syscall.restype = ctypes.c_long',
  'abi = libc.syscall(444, None, ctypes.c_size_t(0), ctypes.c_uint32(1))',
  'if abi < 3:',
  '    sys.stderr.write("landlock-write: Landlock ABI %d < 3\\n" % abi); sys.exit(125)',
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
  '    sys.stderr.write("landlock-write: create_ruleset failed\\n"); sys.exit(125)',
  'sep = sys.argv.index("--")',
  'for p in sys.argv[1:sep]:',
  '    fd = os.open(p, os.O_PATH | os.O_CLOEXEC)',
  '    rights = HANDLED if os.path.isdir(p) else (WRITE_FILE | TRUNCATE)',
  '    if libc.syscall(445, ctypes.c_int(rfd), ctypes.c_int(1), ctypes.byref(PathBeneath(rights, fd)), ctypes.c_uint32(0)) != 0:',
  '        sys.stderr.write("landlock-write: add_rule failed\\n"); sys.exit(125)',
  '    os.close(fd)',
  'if libc.prctl(38, 1, 0, 0, 0) != 0:',
  '    sys.stderr.write("landlock-write: no_new_privs failed\\n"); sys.exit(125)',
  'if libc.syscall(446, ctypes.c_int(rfd), ctypes.c_uint32(0)) != 0:',
  '    sys.stderr.write("landlock-write: restrict_self failed\\n"); sys.exit(125)',
  'os.close(rfd)',
  'os.execv(sys.argv[sep + 1], sys.argv[sep + 1:])',
  ''].join('\n');
const layerArgv = readOnly => [BIN.python, '-I', '-c', WRITE_LAYER_PY, ...layerWritable(readOnly), '--'];
// Sonuç kimliği için: katmanın kodu ve iki izin listesi.
const WRITE_LAYER_DIGEST_INPUT = WRITE_LAYER_PY + '\n' + JSON.stringify({ readOnly: layerWritable(true), readWrite: layerWritable(false) });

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
// Aday: erişim belirteci sağlayıcının yer tutucusu olmalı (gerçek değer değil); hesap kimliği (gizli olmayan bir
// tanımlayıcı) birebir, yer tutucu olmadan CODEX_ACCOUNT_ID'de olmalı: Codex onu çalışma alanı yönlendirmesi için yerelde
// sunucunun cevabıyla karşılaştırır, yer tutucuyla "selected workspace missing from routing discovery" hatası verir
// (ölçüldü, 2026-11-29). Değerler yazdırılmaz.
const CANDIDATE_ENV_PROBE = 'const e=process.env,P=v=>typeof v==="string"&&/^openshell:resolve:env:/.test(v);' +
  'process.exit(P(e.CODEX_AUTH_ACCESS_TOKEN)&&typeof e.CODEX_ACCOUNT_ID==="string"&&e.CODEX_ACCOUNT_ID.length>0&&!P(e.CODEX_ACCOUNT_ID)?42:3)';
// Claude adayı: uzun ömürlü giriş belirteci (claude setup-token) sağlayıcının yer tutucusu olmalı. Claude Code'un ondan
// önce kullandığı kimlik bilgileri (ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY), başka bir uç nokta (ANTHROPIC_BASE_URL) ya
// da başka bir sağlayıcı seçimi (CLAUDE_CODE_USE_*) sandbox'ın ortamında olmamalı: olursa aday başka bir hesapla ya da
// başka bir uç noktayla ölçülürdü. Değerler yazdırılmaz.
const CLAUDE_ENV_PROBE = 'const e=process.env,P=v=>typeof v==="string"&&/^openshell:resolve:env:/.test(v);' +
  'const bad=Object.keys(e).some(k=>/^(ANTHROPIC_|CLAUDE_CODE_USE_)/.test(k));' +
  'process.exit(P(e.CLAUDE_CODE_OAUTH_TOKEN)&&!bad?42:3)';
// Aday türleri: sağlayıcının güvendiği ikili (imajda salt okunur bir yolda), onu başlatan betik (imajda ve depoda),
// sandbox'a birebir verilen ortam değişkeni (yalnızca Codex'in hesap kimliği) ve ortam denemesi.
const AGENTS = {
  codex: { binary: IMAGE_CODEX, start: IMAGE_START, startFile: 'start.cjs', envFrom: 'CODEX_ACCOUNT_ID', envProbe: CANDIDATE_ENV_PROBE, tool: 'codex',
    envWhat: 'provider placeholder or account id is not as expected in the sandbox' },
  claude: { binary: IMAGE_CLAUDE, start: IMAGE_CLAUDE_START, startFile: 'start-claude.cjs', envFrom: null, envProbe: CLAUDE_ENV_PROBE, tool: 'claude',
    envWhat: 'provider placeholder is missing or another Anthropic credential or endpoint is set in the sandbox' },
};
// Çalıştırıcının aktarma adımı (yazma katmanının dışında): verilen dosyaları yeni ve rastgele adlı bir klasöre
// (/sandbox/.xfer-*) nötr adlarla (<sıra>) kopyalar. Adaydan türeyen süreçler katman yüzünden /sandbox'ta hiçbir şey
// oluşturamaz, silemez ya da yeniden adlandıramaz: kopyalar indirilene kadar değiştirilemez. Modelin seçtiği adlar hiçbir
// komut satırına girmez (/sandbox'a göre yollar standart girdiden JSON olarak gelir). Son parça bağlantıysa izlenmez
// (O_NOFOLLOW); yalnızca normal, tek bağlantılı ve sınırı aşmayan dosya kopyalanır. Kopyalar 0400, klasör 0500 olur.
const XFER_SCRIPT = 'const fs=require("fs"),p=require("path"),C=fs.constants;const [base,dst]=process.argv.slice(1);' +
  'const list=JSON.parse(fs.readFileSync(0,"utf8"));fs.mkdirSync(dst,{mode:0o700});' +
  'for(const [rel,n,max] of list){let fd;try{fd=fs.openSync(p.join(base,rel),C.O_RDONLY|(C.O_NOFOLLOW||0)|(C.O_NONBLOCK||0));' +
  'const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink>1||st.size>max)continue;const t=p.join(dst,String(n));' +
  'const b=Buffer.alloc(max+1);let k=0,r;while(k<b.length&&(r=fs.readSync(fd,b,k,b.length-k,null))>0)k+=r;if(k>max)continue;' +
  'fs.writeFileSync(t,b.subarray(0,k),{flag:"wx",mode:0o600});fs.chmodSync(t,0o400)}catch{}finally{if(fd!==undefined)fs.closeSync(fd)}}' +
  'fs.chmodSync(dst,0o500)';
// Yazma katmanı: /sandbox köküne yazma (yeni bir girdi) reddedilmeli, /sandbox/out'a kabul edilmeli; /sandbox/work'e
// salt okunur görevde reddedilmeli, ötekilerde kabul edilmeli (deneme dosyası hemen silinir).
const layerProbe = readOnly => 'const fs=require("fs");const D=e=>e&&["EACCES","EPERM","ERR_ACCESS_DENIED"].includes(e.code);' +
  'const deny=f=>{try{fs.writeFileSync(f,"x");fs.rmSync(f,{force:true});return false}catch(e){return D(e)}};' +
  'const allow=f=>{try{fs.writeFileSync(f,"x");fs.rmSync(f);return true}catch{return false}};' +
  'if(!deny("/sandbox/.model-eval-layer-probe"))process.exit(3);if(!allow("/sandbox/out/.model-eval-layer-probe"))process.exit(4);' +
  'const w="/sandbox/work/.model-eval-layer-probe";' + (readOnly ? 'if(!deny(w))process.exit(5);' : 'if(!allow(w))process.exit(5);') + 'process.exit(42)';

// Sınırlar: model çalışmasından sonra indirilen klasör (yerel diski doldurmasın) ve son mesaj.
const WORK_MAX_ENTRIES = 20000;
const WORK_MAX_BYTES = 256 * 1024 * 1024;
const ANSWER_MAX = 8 * 1024 * 1024;
// Adayın elindeki çıktılar için yakalama sınırları (bayt; spawnSync sınırda süreci öldürür, ENOBUFS). Döküm: girdi
// sınırı (WORK_MAX_ENTRIES) içindeki her ağaç sığmalı, yani sınır yalnızca bellek sınırıdır: 20 000 girdi, en uzun
// yolla (PATH_MAX 4096) ve kayıt başına 128 baytlık payla (tür, sayılar ya da özet, kök) 85 MB'ın altındadır.
// Kontrol: run.cjs CAPTURE_MAX.check ile aynı.
const LISTING_RECORD_MAX = 4096 + 128;
const LISTING_CAPTURE_MAX = 96 * 1024 * 1024;
// Kontrol sürecinin sonuç klasörünün dökümü: görevin oraya yüklenen kendi gizli dosyaları (ağacın owned kümesi: görevin
// hidden/ klasöründen gelenler) güvenilirdir ve sınıra sayılmaz (girdi, bayt ve yakalama sınırı onların sayısı ve boyutu
// kadar genişler). Adayın o adla bıraktığı dosyalar (hidden/ klasörü olmayan görevde kontrol ağacına girer) owned
// kümesinde değildir: sınıra sayılır, payı genişletmez. Yakalama sınırı çalıştırıcının kendi adımlarının varsayılanını
// (256 MB) geçmez. Bayt sınırı özet komutunun okuyacağı veriyi sınırlar: kontrol sırasında
// çalışan aday kodu klasöre ne yazarsa yazsın, sınırın üstündeki ağaç özetlenmeden reddedilir.
const RESULT_LISTING_CAPTURE_CEILING = 256 * 1024 * 1024;
const resultLimits = (staged, stagedBytes = 0) => ({ entries: WORK_MAX_ENTRIES + staged, bytes: WORK_MAX_BYTES + stagedBytes,
  capture: Math.min(RESULT_LISTING_CAPTURE_CEILING, LISTING_CAPTURE_MAX + staged * LISTING_RECORD_MAX) });
// tree.owned'daki (görevin kendi gizli dosyaları ve klasörleri; yoksa hiçbiri) yolların dir altındaki girdi sayısı:
// dosyalar ve klasörler (ara klasörler dahil, dir'in kendisi hariç), dökümün sayacağı gibi.
function entriesUnder(tree, dir) {
  const own = tree.owned instanceof Set ? tree.owned : new Set();
  const seen = new Set();
  const pre = dir + '/';
  const add = p => { for (; p.startsWith(pre) && !seen.has(p); p = p.slice(0, p.lastIndexOf('/'))) seen.add(p); };
  for (const d of tree.dirs) if (own.has(d)) add(d);
  for (const rel of tree.files.keys()) if (own.has(rel)) add(rel);
  return seen.size;
}
// tree.owned'daki dosyaların dir altındaki toplam boyutu.
function bytesUnder(tree, dir) {
  const own = tree.owned instanceof Set ? tree.owned : new Set();
  let n = 0;
  for (const [rel, buf] of tree.files) if (own.has(rel) && rel.startsWith(dir + '/')) n += buf.length;
  return n;
}
const CHECK_CAPTURE_MAX = 64 * 1024 * 1024;
// Model çalışmasından sonra tek tek indirilen (fixture'dakinden farklı) dosya sayısının sınırı.
const DOWNLOAD_MAX_FILES = 2000;
const DELETE_WAIT_MS = 60000;
// Hesap kimliğinin kayıttaki izi: sabit bir bağlam anahtarıyla HMAC-SHA256 (kimlik rastgele olduğu için geri çevrilemez).
const ACCOUNT_FP_KEY = 'claude-kit model-eval openshell account v1';
const CREATE_TIMEOUT_MS = 360000;
const STEP_TIMEOUT_MS = 300000;
const NON_REGULAR = 'non-regular-entry';

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const canon = v => JSON.stringify(v === undefined ? null : v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x));
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Çalıştırıcının nerede olduğu: Windows'ta OpenShell'e WSL'deki dağıtımdan (wsl.exe köprüsü), Linux'ta doğrudan
// ulaşılır. Başka bir işletim sistemi desteklenmez (döküm GNU find -printf'e dayanır).
function hostKind(platform) {
  if (platform === 'win32') return 'wsl';
  if (platform === 'linux') return 'linux';
  throw new Error('the OpenShell backend runs on Windows (through WSL) or on Linux, not on ' + platform);
}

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

// Linux'ta yalın bir program adı (yalnızca openshell) PATH'in mutlak girdilerinde aranır: göreli ya da boş bir girdi
// (o anki klasör) atlanır, bulunan yol çalıştırılabilir bir normal dosya olmalıdır. Mutlak yollar (BIN) olduğu gibi kalır.
function resolveOnPath(name, envPath, isExec = f => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } }) {
  if (path.isAbsolute(name)) return name;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error('unexpected program name: ' + name);
  for (const dir of String(envPath || '').split(':')) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const f = path.join(dir, name);
    if (isExec(f)) return f;
  }
  throw new Error(name + ' not found on PATH');
}

// Linux'ta argüman dizisi doğrudan çalıştırılır (kabuk yok); program adı bir kez mutlak yola çözülür.
function nativeSpawn() {
  const cache = new Map();
  return (argv, opts = {}) => {
    if (!cache.has(argv[0])) cache.set(argv[0], resolveOnPath(argv[0], process.env.PATH));
    return spawnSync(cache.get(argv[0]), argv.slice(1), { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  };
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
// limits: false (çalıştırıcının kendi ağaçları: sınır yok), true (adayın klasörü: WORK_MAX_ENTRIES girdi,
// WORK_MAX_BYTES, LISTING_CAPTURE_MAX) ya da { entries, bytes, capture } (kontrol sürecinin sonuç klasörü: resultLimits).
// Bayt sınırı özet komutundan önce denenir.
// Aynı ada çözülen iki kayıt (geçersiz UTF-8 baytları çözülünce aynı dizeye düşer) hatadır: girdi sınırı Map'in
// boyutuyla sayılır ve üst üste yazılan adlar sayılmadan geçerdi.
function manifest(run, root, limits = false) {
  const lim = limits === true ? { entries: WORK_MAX_ENTRIES, bytes: WORK_MAX_BYTES, capture: LISTING_CAPTURE_MAX } : limits || null;
  // Sınır istendiğinde (adayın ya da kontrol sürecinin yazabildiği klasör) dökümün kendisi de sınırlı yakalanır.
  const cap = lim ? { maxBuffer: lim.capture } : undefined;
  const l = run([BIN.find, root, '-mindepth', '1', '-printf', '%y\\t%n\\t%s\\t%P\\0'], cap);
  if (lim && l.error && l.error.code === 'ENOBUFS') return { tooLarge: 'listing larger than ' + lim.capture + ' bytes' };
  if (l.error || l.status !== 0) return { error: 'listing failed (' + (l.error ? l.error.code || l.error.message : 'exit ' + l.status) + ')' };
  const entries = new Map();
  let bytes = 0;
  // Kayıtlar tek tek okunur ve girdi sınırı döngünün içinde denenir: aday milyonlarca girdi bırakırsa döküm belleğe
  // parça parça bile alınmaz (dev bir dizi ya da Map'in üst sınırı çalıştırıcıyı düşürürdü).
  const out = String(l.stdout);
  for (let i = 0; i < out.length;) {
    let j = out.indexOf('\0', i);
    if (j < 0) j = out.length;
    const rec = out.slice(i, j);
    i = j + 1;
    if (!rec) continue;
    const m = /^([a-zA-Z])\t(\d+)\t(\d+)\t([\s\S]+)$/.exec(rec);
    if (!m) return { error: 'unexpected listing output' };
    if (entries.has(m[4])) return { error: 'two entries with the same decoded name' };
    entries.set(m[4], { type: m[1], nlink: Number(m[2]), size: Number(m[3]) });
    if (m[1] === 'f') bytes += Number(m[3]);
    if (lim && entries.size > lim.entries) return { tooLarge: 'more than ' + lim.entries + ' entries' };
  }
  if (lim && bytes > lim.bytes) return { tooLarge: entries.size + ' entries, ' + bytes + ' bytes' };
  const h = run([BIN.find, root, '-mindepth', '1', '-type', 'f', '-exec', BIN.sha256sum, '-z', '--', '{}', '+'], cap);
  if (h.error || h.status !== 0) return { error: 'hashing failed (' + (h.error ? h.error.code || h.error.message : 'exit ' + h.status) + ')' };
  const prefix = root.endsWith('/') ? root : root + '/';
  const sums = new Map();
  // Döküm gibi kayıt kayıt okunur: iki komut arasında ağaç büyürse (geride kalan bir süreç) özet çıktısı da girdi
  // sınırını geçemez.
  const hs = String(h.stdout);
  for (let i = 0; i < hs.length;) {
    let j = hs.indexOf('\0', i);
    if (j < 0) j = hs.length;
    const rec = hs.slice(i, j);
    i = j + 1;
    if (!rec) continue;
    const m = /^([0-9a-f]{64}) {2}([\s\S]+)$/.exec(rec);
    if (!m || !m[2].startsWith(prefix)) return { error: 'unexpected hash output' };
    const rel = m[2].slice(prefix.length);
    if (sums.has(rel)) return { error: 'two hashed files with the same decoded name' };
    sums.set(rel, m[1]);
    if (lim && sums.size > lim.entries) return { tooLarge: 'more than ' + lim.entries + ' hashed files' };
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

// Linux'ta (sandbox) geçerli olup Windows'ta yol ayırıcısı, sürücü ya da aygıt anlamına gelen adlar: ters bölü, ':',
// joker ve tırnak karakterleri, denetim karakterleri, '.'/'..' ve boş parçalar, sonda nokta ya da boşluk (Windows
// siler), ayrılmış aygıt adları (CON, NUL, COM1 … uzantılı yazımları dahil). Böyle bir ad yerel bir yola hiç
// çevrilmez; nedenini, ad güvenliyse null döndürür.
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)$/i;
function unsafeName(rel) {
  if (typeof rel !== 'string' || !rel) return 'empty name';
  if (rel.startsWith('/')) return 'absolute path';
  if (/[\x00-\x1f\x7f]/.test(rel)) return 'control character';
  if (/[\\:*?"<>|]/.test(rel)) return 'character not allowed on the host';
  for (const seg of rel.split('/')) {
    if (!seg) return 'empty path segment';
    if (seg === '.' || seg === '..') return 'dot segment';
    if (/[. ]$/.test(seg)) return 'trailing dot or space';
    if (WIN_RESERVED.test(seg.split('.')[0].replace(/ +$/, ''))) return 'reserved Windows device name';
  }
  return null;
}
// Bir dökümdeki bütün adlar: ilk güvensiz ad ya da (Windows büyük/küçük harf ayırmaz) yalnızca harf farkıyla çakışan
// iki ad varsa { rel, why }, yoksa null.
function unsafeNames(rels) {
  const seen = new Map();
  for (const rel of rels) {
    const why = unsafeName(rel);
    if (why) return { rel, why };
    const k = rel.toLowerCase();
    if (seen.has(k) && seen.get(k) !== rel) return { rel, why: 'differs from ' + JSON.stringify(seen.get(k)) + ' only in case' };
    seen.set(k, rel);
  }
  return null;
}
// Göreli adı yerel kökün altında bir yola çevirir; güvensiz ad ya da kökün dışına çıkan sonuç hatadır.
function hostPath(root, rel) {
  const why = unsafeName(rel);
  const p = why ? null : path.join(root, ...rel.split('/'));
  const r = p && path.relative(root, p);
  if (why || !r || r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r)) {
    throw Object.assign(new Error('unsafe name ' + JSON.stringify(rel) + ': ' + (why || 'outside the target directory')), { code: 'EUNSAFENAME' });
  }
  return p;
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
  const bad = unsafeNames([...tree.dirs, ...tree.files.keys()]);
  if (bad) throw Object.assign(new Error('unsafe name ' + JSON.stringify(bad.rel) + ': ' + bad.why), { code: 'EUNSAFENAME' });
  fs.mkdirSync(dst, { recursive: true });
  for (const d of [...tree.dirs].sort()) fs.mkdirSync(hostPath(dst, d), { recursive: true });
  for (const [rel, buf] of tree.files) {
    const f = hostPath(dst, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, buf, { flag: 'wx' });
  }
}

const tailLine = t => String(t || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';

class OpenShellSession {
  #accountId;

  // o: { distro (yalnızca Windows/WSL), image, provider, agent ('codex' varsayılan ya da 'claude'), accountId (yalnızca
  //      Codex adayı için), platform (testler; varsayılan process.platform), spawn (testler), stageRoot (testler: yerel
  //      klasör), toHost (testler), marginMs, deleteWaitMs, hiddenDir, resultsMax, startScript (depodaki başlatma betiği),
  //      guard (isteğe bağlı; yoksa hiçbir şey değişmez): { name (gateway'e kayıtlı denetim servisinin adı), rules
  //      (guard-attach.cjs loadRules sonucu), recordDir (servisin kayıt klasörü), recordOwner (isteğe bağlı: kaydın
  //      sahibi olan servis hesabının kullanıcı kimliği; guard-attach.cjs recordDirState owner) }, recordSettleMs (testler) }
  // Hesap kimliği aday sandbox'ına birebir verilir (komut satırında değil: --env-from ile CLI'nin ortamından; WSL'de
  // WSLENV ile), kayıtlardan gizlenir ve sonuç kimliğine yalnızca izi (HMAC) yazılır.
  constructor(o) {
    this.host = hostKind(o.platform || process.platform);
    if (this.host === 'linux' && o.distro) throw new Error('the OpenShell distro option only applies on Windows (WSL)');
    this.distro = this.host === 'wsl' ? o.distro || 'Ubuntu' : null;
    this.image = o.image;
    this.provider = o.provider || null;
    const agent = o.agent === undefined ? 'codex' : o.agent;
    if (!Object.prototype.hasOwnProperty.call(AGENTS, agent)) throw new Error('unknown OpenShell agent: ' + String(agent));
    this.agent = agent;
    this.kind = AGENTS[agent];
    // Hesap kimliği yalnızca Codex adayında vardır; Claude adayında verilirse hiçbir yere gitmez, bu yüzden reddedilir.
    if (!this.kind.envFrom && o.accountId) throw new Error('the ' + agent + ' agent takes no account id');
    this.#accountId = o.accountId || null;
    this.spawn = o.spawn || (this.host === 'wsl' ? realSpawn(this.distro) : nativeSpawn());
    // Hazırlık klasörünün çalıştırıcıdan görünen yolu: WSL'de \\wsl$ üzerinden, Linux'ta aynı yol.
    this.toHost = o.toHost || (this.host === 'wsl' ? (lin => '\\\\wsl$\\' + this.distro + lin.split('/').join('\\')) : (lin => lin));
    this.stageBase = o.stageRoot || null;
    this.marginMs = o.marginMs === undefined ? 60000 : o.marginMs;
    this.deleteWaitMs = o.deleteWaitMs === undefined ? DELETE_WAIT_MS : o.deleteWaitMs;
    this.imageId = null;
    this.halted = null;
    this.hiddenDir = o.hiddenDir || '__hidden__';
    this.resultsMax = o.resultsMax || 16 * 1024 * 1024;
    this.startScript = o.startScript || path.join(__dirname, 'openshell', this.kind.startFile);
    this.runId = crypto.randomBytes(5).toString('hex');
    this.seq = 0;
    this.live = new Set();
    this.root = null;
    this.wslHome = null;
    // Denetim servisi: aday sandbox'ının politikasına bağlanır ve koşudan sonra kaydı sayılır. Kayıt klasörü çalıştırıcının
    // dosya sisteminden okunur; WSL'de servis başka bir dosya sisteminde çalışırdı, bu yüzden yalnızca Linux'ta.
    if (o.guard && this.host !== 'linux') throw new Error('the guard option only applies on Linux (OpenShell and the guard service on the same machine)');
    this.guard = o.guard || null;
    // Kayıt klasörü burada bir kez daha sınanır ve kimliği saklanır: kayıt okunurken aynı klasör olmalıdır.
    this.guardDir = this.guard ? guardAttach.recordDirState(this.guard.recordDir, { owner: this.guard.recordOwner }) : null;
    if (this.guardDir && this.guardDir.problem) throw new Error('the guard record folder ' + this.guardDir.problem);
    this.guardPolicy = null;
    this.prof = null;
    this.recordSettleMs = o.recordSettleMs === undefined ? 300 : o.recordSettleMs;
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
    if (this.wslHome) out = out.split(this.wslHome).join(this.host === 'wsl' ? '<wsl-home>' : '<home>');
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
      if (h.error || h.status !== 0 || !/^\/[A-Za-z0-9._/-]+$/.test(home)) throw new Error('the ' + (this.host === 'wsl' ? 'WSL ' : '') + 'home directory could not be read');
      this.wslHome = home;
      base = home + '/.cache/model-eval-os';
    }
    const root = base + '/' + this.runId;
    fs.mkdirSync(this.toHost(root), { recursive: true, mode: 0o700 });
    const c = this.call([BIN.chmod, '700', base, root]);
    if (c.error || c.status !== 0) throw new Error('the staging directory could not be made private (' + this.why(c) + ')');
    this.root = root;
    return root;
  }

  removeStage(lin) { this.call([BIN.rm, '-rf', '--one-file-system', '--', lin], { timeout: STEP_TIMEOUT_MS }); }

  // İmaj etiketi bir kez, ilk kullanımda imaj kimliğine çevrilir; bütün sandbox'lar o kimlikten açılır (--from
  // sha256:<kimlik>, ölçüldü): etiket çalıştırma sırasında başka bir imaja taşınsa da ölçüm aynı imajla sürer.
  resolveImage() {
    if (this.imageId) return this.imageId;
    const im = this.call([BIN.podman, 'image', 'inspect', '--format', '{{.Id}}', this.image]);
    const id = tailLine(im.stdout).replace(/^sha256:/, '');
    if (im.error || im.status !== 0 || !/^[0-9a-f]{64}$/.test(id)) throw new Error('podman image inspect ' + this.image + ' failed (' + this.why(im) + ')');
    this.imageId = 'sha256:' + id;
    return this.imageId;
  }

  accountEnv() {
    if (!this.#accountId) throw new Error('the OpenShell candidate sandbox needs the account id (--openshell-codex-home)');
    if (this.host !== 'wsl') return { ...process.env, CODEX_ACCOUNT_ID: this.#accountId };
    const wslenv = process.env.WSLENV ? process.env.WSLENV + ':' : '';
    return { ...process.env, CODEX_ACCOUNT_ID: this.#accountId, WSLENV: wslenv + 'CODEX_ACCOUNT_ID' };
  }

  // Sağlayıcının profili (bir kez okunur). Okunamazsa hata fırlatır.
  profile() {
    if (this.prof) return this.prof;
    const pg = this.cli(['provider', 'get', this.provider]);
    const type = /^\s*Type:\s*(\S+)\s*$/m.exec(pg.stdout);
    if (pg.error || pg.status !== 0 || !type) throw new Error('provider get ' + this.provider + ' (' + this.why(pg) + ')');
    const pe = this.cli(['profile', 'export', type[1], '-o', 'json']);
    let prof = null;
    try { prof = JSON.parse(pe.stdout); } catch {}
    if (pe.error || pe.status !== 0 || !prof || typeof prof !== 'object') throw new Error('profile export ' + type[1]);
    delete prof.resource_version;
    this.prof = { type: type[1], prof };
    return this.prof;
  }

  // Aday sandbox'ının politikası. Denetim servisi istenmediyse taban politikadır. İstendiyse servis, sağlayıcı profilinin
  // açtığı bütün makinelere bağlanır (bağlanmayan bir makineye giden istek hiç denetlenmezdi); kuralın adını yazdığı
  // ama profilin açmadığı bir makine hatadır (o yol hiç kullanılamazdı: büyük olasılıkla yanlış kural dosyası).
  candidatePolicy() {
    if (!this.guard) return POLICIES.candidate;
    if (!this.guardPolicy) {
      const hosts = guardAttach.profileHosts(this.profile().prof);
      const outside = this.guard.rules.hosts.filter(h => !hosts.includes(h));
      if (outside.length) throw new Error('the guard rule names a host the provider profile does not open (' + outside[0] + ')');
      this.guardPolicy = { ...basePolicy(), network_middlewares: guardAttach.policyEntry({ name: this.guard.name, spec: this.guard.rules.spec, hosts }) };
    }
    return this.guardPolicy;
  }

  // Sandbox oluşturur ve Ready olduğunu, istenen politikayla (gateway-global bir politika olmadan) açıldığını doğrular.
  // Hesap kimliği komut satırına girmez: --env-from ile CLI sürecinin ortamından (WSL'de WSLENV ile) okunur.
  // Silindiği doğrulanamayan bir aday sandbox'ından sonra (halted) yeni sandbox açılmaz.
  create(policyKey, withProvider, sleepSec) {
    if (this.halted) throw new Error('OpenShell: ' + this.halted + '; no further sandboxes are started');
    const from = this.resolveImage();
    const guarded = policyKey === 'candidate' && Boolean(this.guard);
    const wanted = policyKey === 'candidate' ? this.candidatePolicy() : POLICIES[policyKey];
    const name = 'mev-' + this.runId + '-' + (++this.seq);
    const dir = this.stageRoot() + '/' + name;
    fs.mkdirSync(this.toHost(dir), { recursive: true });
    const pol = dir + '/policy.yaml';
    fs.writeFileSync(this.toHost(pol), policyText(wanted));
    const args = ['sandbox', 'create', '--name', name, '--from', from, '--policy', pol,
      '--label', 'model-eval-run=' + this.runId, '--no-tty', '--detach', '--no-auto-providers',
      ...(withProvider ? ['--provider', this.provider, ...(this.kind.envFrom ? ['--env-from', this.kind.envFrom] : [])] : []),
      '--', 'sleep', String(sleepSec)];
    this.live.add(name);
    const box = { name, dir };
    const r = this.cli(args, { timeout: CREATE_TIMEOUT_MS, ...(withProvider && this.kind.envFrom ? { env: this.accountEnv() } : {}) });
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
    // (_provider_*, yalnızca imajdaki aday ikilisi için: codex ya da claude); sağlayıcısız sandbox'ta hiçbir ağ kuralı yok.
    // Denetim servisi istendiyse onun bölümü ayrıca, alan alan karşılaştırılır (guard-attach.cjs attachedProblem);
    // istenmediyse böyle bir bölüm taban politikadan fark sayılır.
    const { network_policies: net, ...rest } = (j.policy && typeof j.policy === 'object') ? j.policy : {};
    const { network_middlewares: attached, ...withoutGuard } = rest;
    const base = guarded ? withoutGuard : rest;
    if (j.policy_source !== 'sandbox' || canon(base) !== canon(POLICIES[policyKey])) {
      return { ...box, error: 'the sandbox policy differs from the requested policy (is a gateway-global policy active?)' };
    }
    if (guarded) {
      const problem = guardAttach.attachedProblem(attached, wanted.network_middlewares);
      if (problem) return { ...box, error: 'the guard is not attached as requested (' + problem + ')' };
      box.id = typeof j.id === 'string' ? j.id : null;
    }
    const layers = Object.entries(net && typeof net === 'object' ? net : {});
    // Tam olarak bir katman ve o da seçilen sağlayıcının (başka bir _provider_* katmanı başka uç noktalar açabilirdi).
    const ownLayer = '_provider_' + String(this.provider || '').replace(/-/g, '_');
    const providerOnly = layers.length === 1 && layers.every(([k, v]) => k === ownLayer && v && Array.isArray(v.binaries) &&
      v.binaries.length > 0 && v.binaries.every(b => b && b.path === this.kind.binary));
    if (withProvider ? !providerOnly : layers.length) return { ...box, error: 'the sandbox has unexpected network rules' };
    // Sağlayıcının bu sandbox'ta açtığı her makine denetim servisine bağlı olmalı ve servisin görebildiği türden
    // olmalı: servis yalnızca OpenShell'in TLS'i açıp HTTP olarak okuduğu (protocol: rest) trafiği görür; TLS'i
    // açılmadan geçirilen (tls: skip) ya da başka protokolle açılan bir uç noktadaki istek hiç denetlenmezdi.
    if (guarded) {
      const bound = wanted.network_middlewares[guardAttach.ENTRY].endpoints.include;
      const eps = layers[0][1].endpoints;
      if (!Array.isArray(eps) || !eps.length || !eps.every(e => e && bound.includes(e.host))) return { ...box, error: 'the provider opens a host the guard is not bound to' };
      if (!eps.every(e => e.protocol === 'rest' && e.tls === undefined)) return { ...box, error: 'the provider opens an endpoint the guard cannot inspect' };
    }
    return box;
  }

  // Sandbox'ı siler ve gateway'in onu artık bulamadığını doğrular ("cleanup pending" sürebilir). Silindiği
  // doğrulanamazsa nedenini, doğrulanırsa null döndürür.
  destroy(box) {
    if (!box) return null;
    const r = this.cli(['sandbox', 'delete', box.name], { timeout: STEP_TIMEOUT_MS });
    // Yokluk iki yoldan doğrulanır: o adın sorgusu gateway'in "sandbox not found" hatasıyla düşmeli ve sandbox listesi
    // (başarıyla okunup) o adı tam olarak içermemeli. "not found" geçen başka bir hata (ör. gateway'e ulaşılamadı) ya da
    // okunamayan bir liste doğrulama sayılmaz.
    let gone = false;
    for (const end = Date.now() + this.deleteWaitMs; ;) {
      const g = this.cli(['sandbox', 'get', box.name, '-o', 'json'], { timeout: 60000 });
      if (!g.error && g.status !== 0 && /message: "sandbox not found"/.test(g.stderr + g.stdout)) {
        const l = this.cli(['sandbox', 'list', '--names'], { timeout: 60000 });
        if (!l.error && l.status === 0 && !String(l.stdout).split(/\r?\n/).map(n => n.trim()).includes(box.name)) { gone = true; break; }
      }
      if (Date.now() >= end) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
    this.removeStage(box.dir);
    if (gone) { this.live.delete(box.name); return null; }
    return 'sandbox ' + box.name + ' still exists' + (r.error || r.status !== 0 ? ' (delete: ' + this.why(r) + ')' : '');
  }

  // --no-login-shell: sandbox kullanıcısının başlangıç dosyaları (aday HOME'a yazabilir) komuttan önce çalışmasın.
  exec(box, argv, { workdir, input, timeoutMs, maxBuffer } = {}) {
    return this.cli(['sandbox', 'exec', '-n', box.name, '--no-tty', '--no-login-shell', ...(workdir ? ['--workdir', workdir] : []), '--', ...argv],
      { timeout: timeoutMs || STEP_TIMEOUT_MS, ...(input !== undefined ? { input } : {}), ...(maxBuffer ? { maxBuffer } : {}) });
  }
  // --no-git-ignore her zaman: yoksa CLI kaynak klasörde git çalıştırır; modelin bıraktığı bir .git/config
  // (core.fsmonitor) WSL'de komut çalıştırabilirdi (ölçüldü, 2026-11-28). /mnt/c yerine her zaman WSL dosya sistemi.
  upload(box, lin, dest) { return this.cli(['sandbox', 'upload', '--no-git-ignore', box.name, lin, dest], { timeout: STEP_TIMEOUT_MS }); }
  download(box, src, lin) { return this.cli(['sandbox', 'download', box.name, src, lin], { timeout: STEP_TIMEOUT_MS }); }
  inBox(box) { return (argv, o) => this.exec(box, argv, o); }
  onHost() { return (argv, o) => this.call(argv, { timeout: STEP_TIMEOUT_MS, ...o }); }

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

  // src'yi (sandbox'ta bir dosya) yeni lin klasörüne indirir; WSL'deki döküm tek bir normal dosyayı istenen özetle
  // göstermelidir; içerik yeniden özetlenir. İçeriği ya da null döndürür.
  fetchOne(box, src, want, lin) {
    const base = src.split('/').pop();
    const dir = this.toHost(lin);
    if (fs.existsSync(dir)) return null;
    fs.mkdirSync(dir, { recursive: true });
    const d = this.download(box, src, lin + '/');
    if (d.error || d.status !== 0) return null;
    const m = manifest(this.onHost(), lin);
    const got = !m.error && m.entries.size === 1 && m.entries.get(base);
    if (!got || got.type !== 'f' || got.nlink > 1 || m.sums.get(base) !== want) return null;
    let buf;
    try { buf = fs.readFileSync(hostPath(dir, base)); } catch { return null; }
    return sha256(buf) === want ? buf : null;
  }

  // Çalıştırıcının aktarması. items: [{ rel (/sandbox'a göre), max, want? }]. Dosyalar yeni bir /sandbox/.xfer-*
  // klasörüne kopyalanır (XFER_SCRIPT; adaydan türeyen süreçler yazma katmanı yüzünden oraya dokunamaz), orada yeniden
  // özetlenir (want verildiyse aynı olmalı), sonra her biri kendi yeni WSL klasörüne indirilir; WSL'de tür, bağlantı
  // sayısı ve özet yeniden denetlenir. Adayın yazabildiği bir yoldan hiçbir şey indirilmez, klasör arşivi de hiç
  // indirilmez. Dönüş: items sırasıyla içerik ya da null.
  transfer(box, items, lin) {
    const out = items.map(() => null);
    if (!items.length) return out;
    const xfer = SB_ROOT + '/.xfer-' + crypto.randomBytes(8).toString('hex');
    const dl = lin + '/' + xfer.slice(SB_ROOT.length + 2);
    const c = this.exec(box, [BIN.node, '-e', XFER_SCRIPT, SB_ROOT, xfer], { input: JSON.stringify(items.map((it, i) => [it.rel, i, it.max])) });
    if (c.error || c.status !== 0) return out;
    const m = manifest(this.inBox(box), xfer);
    if (m.error) return out;
    items.forEach((it, i) => {
      const e = m.entries.get(String(i));
      const sum = m.sums.get(String(i));
      // Boyut kopyada yeniden denetlenir: kaynak, ilk denetimden sonra büyüse de sınırı aşan hiçbir şey inmez.
      if (!e || e.type !== 'f' || e.nlink > 1 || !(e.size <= it.max) || !sum || (it.want && sum !== it.want)) return;
      out[i] = this.fetchOne(box, xfer + '/' + i, sum, dl + '/' + i);
    });
    return out;
  }

  // Aday denemesi. work: Windows'ta boş bir yerel klasör; modelin çalışmasından sonraki çalışma klasörünün normal
  // dosyaları buraya, özetleri doğrulanarak kopyalanır. Dönüş:
  //   { envError }: model çalışmadan önceki bir arıza (ölçülmedi).
  //   { r, durationMs, answer, after, failure?, tooLarge?, unsafe?, drift?, cleanupError? }: r spawnSync biçimindedir
  //   (zaman aşımında error.code ETIMEDOUT); after run.cjs snapshot() biçimindedir ve sandbox'taki dökümden gelir.
  // Aday sandbox'ı (sağlayıcılı) silindiği doğrulanamazsa oturum durur (halted): başka sandbox açılmaz.
  runCandidate(o) {
    const holder = { box: null };
    let res;
    try { res = this.candidate(o, holder); } finally {
      const err = holder.box ? this.destroy(holder.box) : null;
      if (err) {
        this.halted = this.halted || 'a candidate sandbox could not be confirmed deleted (' + err + ')';
        if (res) res.cleanupError = err;
      }
    }
    // İstek kaydı sandbox silindikten sonra sayılır: geride kalan bir süreç o ana kadar istek gönderebilir.
    if (this.guard && holder.box && res && !res.envError) res.requestRecord = this.recordFacts(holder.box, !res.cleanupError);
    return res;
  }

  // O sandbox'ın istek kaydından sayılar (guard-attach.cjs readRecord); final: sandbox'ın silindiği doğrulandı mı.
  // Servis yanıt satırını akış kapanırken yazar: silinen sandbox'ın son satırları biraz sonra düşebilir, bu yüzden dosya
  // iki okumada aynı kalana kadar yeniden okunur (ilk okumadan sonra en çok on okuma). settled: son iki okuma aynı
  // mıydı; değilse sayılar hâlâ değişen bir dosyanın son okunan halidir. Kayıt okunurken çıkan bir hata denemenin
  // sonucunu düşürmez: kayıt okunamadı sayılır.
  recordFacts(box, final) {
    const read = () => {
      try { return guardAttach.readRecord(this.guard.recordDir, { id: box.id, name: box.name, modelRoutes: this.guard.rules.modelRoutes, dirState: this.guardDir, ruleDigest: this.guard.rules.specDigest }); }
      catch { return { found: false, problem: 'unreadable' }; }
    };
    let facts = read();
    let settled = false;
    for (let i = 0; i < 10 && !settled; i++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, this.recordSettleMs);
      const again = read();
      settled = again.found === facts.found && again.digest === facts.digest && again.problem === facts.problem;
      facts = again;
    }
    // sandbox, sandboxId: kaydın ait olduğu kutu (biten girişimin kayıt dosyasıyla bağı; record-attribution.cjs).
    return { ...facts, settled, final, sandbox: box.name, sandboxId: typeof box.id === 'string' ? box.id : null };
  }

  // agentArgs: başlatma betiğine verilen argümanlar (codex exec … ya da claude -p …); codexArgs eski adıdır.
  // onStart: model başlatılmadan hemen önce çağrılır (çağıran, sonraki hataları "model çalıştıktan sonra" sayar).
  // maxBuffer: adayın stdout ve stderr'inin toplamı için yakalama sınırı (run.cjs CAPTURE_MAX).
  // onBox({ name, id }): aday kutusu açılıp doğrulandıktan sonra, içine hiçbir şey yüklenmeden ve aday başlatılmadan önce
  // çağrılır (çağıran, kutunun adını girişimin kaydına kalıcı yazar: çalıştırıcı girişim sürerken durursa o kutunun
  // istek kaydı girişime bağlanabilsin). id yalnızca denetim servisi bağlıyken okunur, yoksa null. onBox hata verirse
  // aday başlatılmaz (kutu silinir): bağı yazılamayan bir girişim istek göndermez.
  candidate({ fixture, prompt, agentArgs, codexArgs, readOnly, timeoutSec, work, onStart, onBox, maxBuffer }, holder) {
    const args = agentArgs || codexArgs;
    if (!Array.isArray(args)) return { envError: 'candidate arguments are missing' };
    let tree;
    try { tree = readTree(fixture); } catch (e) { return { envError: 'fixture could not be staged (' + (e.code || e.message) + ')' }; }
    const T = timeoutSec;
    const box = holder.box = this.create('candidate', true, T + 1800);
    if (box.error) return { envError: box.error };
    if (onBox) onBox({ name: box.name, id: typeof box.id === 'string' ? box.id : null });
    const up = this.stageUpload(box, tree, 'work');
    if (up) return { envError: up };
    const mk = this.exec(box, [BIN.mkdir, '-p', SB_OUT, SB_HOME]);
    if (mk.error || mk.status !== 0) return { envError: 'sandbox directories could not be created (' + this.why(mk) + ')' };
    const env = this.probe(box, [BIN.node], this.kind.envProbe);
    if (env) return { envError: this.kind.envWhat + ' (' + env + ')' };
    // Yazma katmanı her görevde (salt okunur görevde /sandbox/work de kapalı); model çalışmadan önce denenir.
    const lp = this.probe(box, [...layerArgv(readOnly), BIN.node], layerProbe(readOnly));
    if (lp) return { envError: 'write layer probe failed (' + lp + ')' };
    const argv = [BIN.timeout, '-k', '10', String(T), ...layerArgv(readOnly), BIN.node, this.kind.start, ...args];
    if (onStart) onStart();
    const t0 = Date.now();
    const x = this.exec(box, argv, { workdir: SB_WORK, input: prompt, timeoutMs: T * 1000 + this.marginMs, maxBuffer });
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
    // Adlar yerel bir yola çevrilmeden önce denetlenir (Linux adı Windows'ta ayırıcı, sürücü ya da aygıt olabilir).
    const bad = unsafeNames(mIn.entries.keys());
    if (bad) return { ...res, unsafe: JSON.stringify(bad.rel) + ' (' + bad.why + ')' };
    res.after = mIn.after;
    // Yerel kopya: klasörler; fixture'dakiyle aynı özetteki dosyalar yerel fixture'dan, diğer normal dosyalar ve son mesaj
    // çalıştırıcının aktarmasıyla (transfer). Bağlantılar ve normal olmayan girdiler kopyalanmaz (run.cjs onları linksLeft
    // sayar).
    const fixtureSum = new Map([...tree.files].map(([rel, buf]) => [rel, sha256(buf)]));
    const changed = [...mIn.after].filter(([rel, h]) => h !== NON_REGULAR && fixtureSum.get(rel) !== h);
    if (changed.length > DOWNLOAD_MAX_FILES) return { ...res, tooLarge: changed.length + ' changed files (at most ' + DOWNLOAD_MAX_FILES + ')' };
    const keep = (rel, why) => { res.drift = res.drift || rel + (why ? ' (' + why + ')' : ''); };
    for (const d of [...mIn.dirs].sort()) {
      try { fs.mkdirSync(hostPath(work, d), { recursive: true }); } catch (e) { keep(d, 'cannot be stored on the host: ' + (e.code || e.message)); }
    }
    const rel0 = d => d.slice(SB_ROOT.length + 1);
    const bufs = this.transfer(box, [...changed.map(([rel, h]) => ({ rel: rel0(SB_WORK) + '/' + rel, max: WORK_MAX_BYTES, want: h })),
      { rel: rel0(LAST_MESSAGE), max: ANSWER_MAX }], box.dir + '/dl');
    const got = new Map(changed.map(([rel], i) => [rel, bufs[i]]));
    for (const [rel, h] of mIn.after) {
      if (h === NON_REGULAR) continue;
      const buf = fixtureSum.get(rel) === h ? tree.files.get(rel) : got.get(rel);
      if (!buf || sha256(buf) !== h) { keep(rel, 'download differs from the sandbox'); continue; }
      try { fs.writeFileSync(hostPath(work, rel), buf, { flag: 'wx' }); } catch (e) { keep(rel, 'cannot be stored on the host: ' + (e.code || e.message)); }
    }
    // Sandbox'taki klasör indirme süresince değişmemiş olmalı (geride kalan bir süreç): yeniden dökülür.
    const again = manifest(this.inBox(box), SB_WORK, true);
    const diff = again.error || again.tooLarge ? SB_WORK : treeDifference(mIn, again);
    if (diff !== null) keep(diff, 'changed while it was copied');
    const answer = bufs[bufs.length - 1];
    if (answer) res.answer = answer.toString('utf8');
    return res;
  }

  // Kontrol sandbox'ı: sağlayıcısız, ağsız. tree: { files: Map(göreli yol -> içerik), dirs, owned } (gizli dosyalar dahil;
  // owned: görevin kendi gizli dosya ve klasörlerinin yolları, sonuç klasörünün sınırına sayılmazlar: resultLimits).
  // Dönüş { sandboxError } ya da run.cjs runChecks için { dirs, runOne, close }. Her süreç kendi klasöründe
  // (/sandbox/c<rastgele>, yeni bir yükleme) ve Node izin modeliyle çalışır: okuma ve yazma yalnızca o klasör, ağ ve alt
  // süreç kapalı (Windows'taki kontrolle aynı kurallar). Sonuç dosyaları süreç biter bitmez indirilip doğrulanır.
  openCheck(tree) {
    const box = this.create('check', false, 7200);
    const locals = [];
    // close: silindiği doğrulanamazsa nedenini, yoksa null döndürür.
    const close = () => {
      const err = this.destroy(box);
      for (const d of locals) fs.rmSync(d, { recursive: true, force: true });
      return err;
    };
    if (box.error) { const err = close(); return { sandboxError: box.error, ...(err ? { cleanupError: err } : {}) }; }
    const p1 = this.probe(box, [BIN.node, '--permission', '--allow-fs-read=/sandbox/probe', '--allow-fs-write=/sandbox/probe'], PERMISSION_PROBE);
    const p2 = p1 || this.probe(box, [BIN.node], ISOLATION_PROBE);
    if (p1 || p2) {
      const err = close();
      return { sandboxError: (p1 ? 'Node permission model probe failed (' : 'sandbox isolation probe failed (') + (p1 || p2) + ')', ...(err ? { cleanupError: err } : {}) };
    }
    const map = new Map();
    // overlay: o sürecin ağacı (sürücülü görevde files girdisi konmuş kopya); verilmezse ortak ağaç.
    // Süreç klasörünün adı rastgeledir: sıralı bir ad (c0 ana kontrol, c1… adımlar) modelin koduna hangi süreçte
    // çalıştığını söylerdi (sürücülü kontrolde süreçler birbirinden ayırt edilemez olmalı; run.cjs driverScript).
    const dirs = (i, overlay) => {
      const name = 'c' + crypto.randomBytes(8).toString('hex');
      const problem = this.stageUpload(box, overlay || tree, name);
      if (problem) return { skip: 'check dir not usable: ' + problem };
      const ld = fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-oscheck-'));
      locals.push(ld);
      map.set(ld, { sb: SB_ROOT + '/' + name, name, staged: entriesUnder(overlay || tree, this.hiddenDir), stagedBytes: bytesUnder(overlay || tree, this.hiddenDir) });
      return { dir: ld };
    };
    const runOne = (command, ms, ld, results, script) => {
      const t = map.get(ld);
      // Sürücülü kontrol (run.cjs driverScript): betik standart girdiden, yalnızca okuma izniyle; standart çıktı döner,
      // hiçbir dosya indirilmez.
      if (script !== undefined) {
        const argv = [BIN.timeout, '-k', '5', (ms / 1000).toFixed(3), BIN.node, '--permission', '--allow-fs-read=' + t.sb, '--no-experimental-sqlite', '-'];
        const t0 = Date.now();
        const r = this.exec(box, argv, { workdir: t.sb, input: script, timeoutMs: ms + this.marginMs, maxBuffer: CHECK_CAPTURE_MAX });
        const elapsed = Date.now() - t0;
        if ((r.error && r.error.code === 'ETIMEDOUT') || ((r.status === 124 || r.status === 137) && elapsed >= ms)) return { passed: false, timedOut: true };
        return { passed: !r.error && r.status === 0, stdout: r.stdout };
      }
      const [cmd, ...rest] = command.split(' ');
      if (cmd !== 'node') return { sandboxError: 'the OpenShell backend runs only node check commands' };
      const argv = [BIN.timeout, '-k', '5', (ms / 1000).toFixed(3), BIN.node, '--permission', '--allow-fs-read=' + t.sb, '--allow-fs-write=' + t.sb, ...rest];
      const t0 = Date.now();
      const r = this.exec(box, argv, { workdir: t.sb, timeoutMs: ms + this.marginMs, maxBuffer: CHECK_CAPTURE_MAX });
      const elapsed = Date.now() - t0;
      if ((r.error && r.error.code === 'ETIMEDOUT') || ((r.status === 124 || r.status === 137) && elapsed >= ms)) return { passed: false, timedOut: true };
      const passed = !r.error && r.status === 0;
      if (passed) this.fetchResults(box, t, ld, results);
      return { passed };
    };
    return { dirs, runOne, close };
  }

  // Kontrol sürecinin __hidden__/results*.json dosyalarını (normal dosya, sınır içinde) yerel klasöre getirir.
  // Gelmeyen dosya run.cjs readResultsFile'da "sonuç yok" başarısızlığıdır.
  // Yalnızca o sürecin beklenen dosyası indirilir: aday kodu kontrol sırasında binlerce benzer adlı dosya bıraksa da
  // aktarma tek dosyadır.
  fetchResults(box, t, ld, want) {
    if (typeof want !== 'string' || !/^results(-step\d+)?\.json$/.test(want)) return;
    const hid = t.sb + '/' + this.hiddenDir;
    // Klasöre kontrol sırasında çalışan aday kodu yazabilir: döküm sınırlarla alınır (girdi sayısı, boyut, yakalama).
    // Sınırlar görevin oraya yüklenen gizli dosyalarını saymaz (t.staged, t.stagedBytes). Sınırı aşan klasörden sonuç
    // alınmaz ("sonuç yok" başarısızlığı).
    const m = manifest(this.inBox(box), hid, resultLimits(t.staged, t.stagedBytes));
    if (m.error || m.tooLarge) return;
    const e = m.entries.get(want);
    const names = e && e.type === 'f' ? [want] : [];
    const bufs = this.transfer(box, names.map(n => ({ rel: hid.slice(SB_ROOT.length + 1) + '/' + n, max: this.resultsMax, want: m.sums.get(n) })), box.dir + '/res/' + t.name);
    names.forEach((n, i) => {
      if (!bufs[i]) return;
      fs.mkdirSync(path.join(ld, this.hiddenDir), { recursive: true });
      fs.writeFileSync(hostPath(ld, this.hiddenDir + '/' + n), bufs[i], { flag: 'wx' });
    });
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
    let id;
    try { id = this.resolveImage(); } catch (e) { fail(e.message); }
    // host: wsl (Windows'ta çalıştırıcı, OpenShell WSL'de) ya da linux (ikisi aynı makinede). İki ortamın sonuçları
    // birbiriyle karşılaştırılmaz (README "OpenShell arka ucu").
    const out = { cli, computeDriver: { name: dn[1], version: dv[1] }, host: this.host, distro: this.distro,
      image: { ref: this.image, id },
      // Hangi değerlendirme girişiyle ölçüldü: kimliğin kendisi değil, geri çevrilemez izi.
      account: this.#accountId ? { fingerprint: crypto.createHmac('sha256', ACCOUNT_FP_KEY).update(this.#accountId).digest('hex') } : null,
      policies: { candidate: null, check: sha256(policyText(POLICIES.check)), writeLayer: sha256(WRITE_LAYER_DIGEST_INPUT) },
      provider: null, imageTools: null };
    if (this.provider) {
      let p;
      try { p = this.profile(); } catch (e) { fail(e.message); }
      out.provider = { name: this.provider, profile: p.type, profileDigest: sha256(canon(p.prof)) };
    }
    // Aday politikasının özeti gerçekten gönderilen politikadandır (denetim servisi bağlıysa kuralıyla birlikte). Kural
    // dosyası ya da profil uyuşmuyorsa çalıştırma burada, hiçbir aday sandbox'ı açılmadan durur.
    try { out.policies.candidate = sha256(policyText(this.candidatePolicy())); } catch (e) { fail(e.message); }
    // Denetim servisiyle ve servissiz ölçülen sonuçlar birbirine karışmaz: alan yalnızca servis bağlıyken vardır.
    // recordOwner: kayıt ayrı bir hesabın mıydı (yoksa bu hesabın); ortam karşılaştırması sahibi farklı bir sonucu yeniden kullanmaz.
    if (this.guard) out.guard = { middleware: this.guard.name, mode: this.guard.rules.mode, rulesDigest: this.guard.rules.digest, ruleSpecDigest: this.guard.rules.specDigest,
      ...(this.guard.recordOwner !== undefined ? { recordOwner: this.guard.recordOwner } : {}) };
    const box = this.create('check', false, 600);
    try {
      if (box.error) fail(box.error);
      const read = argv => { const r = this.exec(box, argv); return r.error || r.status !== 0 ? null : tailLine(r.stdout); };
      const tool = read([this.kind.binary, '--version']);
      const node = read([BIN.node, '--version']);
      const st = read([BIN.sha256sum, this.kind.start]);
      if (!tool || !node || !st) fail('image tools could not be read');
      const start = st.split(/\s+/)[0];
      const want = sha256(fs.readFileSync(this.startScript));
      if (start !== want) fail('the image ' + this.kind.start + ' differs from ' + path.basename(path.dirname(this.startScript)) + '/' + this.kind.startFile + ' in the repo; rebuild the image');
      out.imageTools = { [this.kind.tool]: tool, node, startScript: start };
    } finally {
      const err = this.destroy(box);
      if (err) fail(err);
    }
    return out;
  }

  // Çalıştırmanın sonunda: kalan sandbox'lar (etiketle de aranır) silinir ve silindikleri doğrulanır, hazırlık klasörü
  // silinir. Doğrulanamayan her sandbox hatadır (sessizce geçilmez).
  close() {
    const problems = [];
    for (const name of [...this.live]) { const e = this.destroy({ name, dir: (this.root || '') + '/' + name }); if (e) problems.push(e); }
    const l = this.cli(['sandbox', 'list', '--selector', 'model-eval-run=' + this.runId, '--names'], { timeout: 60000 });
    if (l.error || l.status !== 0) problems.push('remaining sandboxes could not be listed (' + this.why(l) + ')');
    else {
      for (const n of String(l.stdout).split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
        const e = this.destroy({ name: n, dir: (this.root || '') + '/' + n });
        if (e) problems.push(e);
      }
    }
    if (this.root) this.removeStage(this.root);
    if (problems.length) throw new Error('OpenShell cleanup failed: ' + problems.join('; '));
  }
}

module.exports = { OpenShellSession, bridgeArgv, hostKind, resolveOnPath, nativeSpawn, unsafeName, unsafeNames, hostPath, writeTree, manifest, treeDifference, readTree, expectedManifest, policyText, POLICIES, WRITE_LAYER_PY, LAYER_WRITABLE_BASE,
  layerWritable, layerArgv, layerProbe, WRITE_LAYER_DIGEST_INPUT, XFER_SCRIPT, PERMISSION_PROBE, ISOLATION_PROBE, CANDIDATE_ENV_PROBE, PROBE_OK, SB_ROOT, SB_WORK, SB_OUT, SB_HOME, LAST_MESSAGE,
  IMAGE_CODEX, IMAGE_START, IMAGE_CLAUDE, IMAGE_CLAUDE_START, CLAUDE_ENV_PROBE, AGENTS, BIN, NON_REGULAR, WORK_MAX_ENTRIES, WORK_MAX_BYTES, LISTING_CAPTURE_MAX, LISTING_RECORD_MAX, CHECK_CAPTURE_MAX, resultLimits, entriesUnder, bytesUnder };
