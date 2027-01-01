'use strict';
// Yazarı güvenilmeyen görev setinin çalıştırıcıya ait kopyası (yalnızca Linux).
//
// Çalıştırıcı ve doğrulayıcı böyle bir seti canlı klasörden değil, bu kopyadan okur: görevlerin yüklenmesi, setin içerik
// özeti (run.cjs treeDigest) ve sandbox'lara giden fixture, gizli ve doğrulayıcı dosyaları aynı baytlardır. Kopya bittikten
// sonra canlı klasöre yazan bir süreç koşulan içeriği değiştiremez.
//
// Kopya adla değil tanıtıcıyla yürür: kök, verilen yolun her bileşeni bağlantı izlenmeden (O_NOFOLLOW) açılarak alınır;
// sonra her girdi, üst klasörün açık tanıtıcısına göre (/proc/self/fd/<n>/<ad>) tek bir bileşenle ve bağlantı
// izlenmeden O_PATH ile açılır, türüne fstat ile bakılır ve ancak normal dosya ya da klasörse okumak için aynı nesne
// yeniden açılır (/proc/self/fd/<O_PATH tanıtıcısı>). /proc/self/fd/<n> yolu yeniden çözmez, açılmış nesneye gider: bir
// üst klasörün adını kopya sürerken bağlantıyla değiştirmek açık tanıtıcıyı başka bir yere yöneltmez. Böylece setin
// dışındaki bir dosya, ad değiştirme ya da bağlantı yarışıyla kopyaya giremez.
//
// Kapatmadıkları (README "Yazarı güvenilmeyen set"):
// - Kopya setin bir anlık görüntüsü değildir: kopya sürerken sete yazan bir süreç karışık bir içerik bırakabilir; özet
//   yine tam olarak koşulan baytları tanımlar.
// - Kopya kökü: ev klasörünün altındaki ~/model-eval-stage (0700, hesabın; TMPDIR kullanılmaz). Görev yazarının
//   sandbox'ı 2027-01-01 ölçümünde (Linux, tek ölçüm) /tmp'ye ve ~/.cache'e yazabildi, ev klasörünün kendisine ve bu köke
//   yazamadı; yazarın ön kontrolü bunu her çalıştırmada ev sahibi tarafında yeniden ölçer ve yazma görürse durur
//   (author.cjs). Kopya bu sürece karşı değişmez. Aynı kullanıcıyla sandbox dışında çalışan bir süreç (yöneten oturum) onu
//   değiştirebilir.
// - Kökün verilen yolunda bağlantı olamaz; yolun kendisini çağıran seçer.
// - Bağlı dosya sistemleri: her klasörün aygıtı kökünkiyle aynı olmalıdır ve kökün altında bir bağlama noktası
//   olmamalıdır (kopyadan önce ve sonra /proc/self/mountinfo). Aynı dosya sistemindeki bir bağlamayı kopya sürerken
//   kurup kaldıran bir süreç bunlardan kaçabilir; bağlama kurmak yazarın sandbox'ında mümkün değildir (varsayım).
// - Yalnızca Linux: Windows'ta ve macOS'ta tanıtıcıya göre açış yoktur; yazarı güvenilmeyen set orada reddedilir.
const fs = require('fs');
const os = require('os');
const path = require('path');

// Linux'taki O_PATH (x86_64, arm64, arm, riscv64, ppc64, s390x, loongarch64'te aynı değer). Node sabitlerde vermiyor;
// anlamı her kopyanın başında sınanır (probe).
const O_PATH = 0o10000000;
const C = fs.constants;

// Kopyanın set geneli sınırları: görev başına sınırlardan türetildi (run.cjs UNTRUSTED_LIMITS: 5000 dosya, 2000 klasör,
// derinlik 30, görev başına 64 MiB, dosya başına 16 MiB): dosya ve klasör sayısında yirmi, bayt sınırında on altı görevlik
// yer; tek dosya sınırı görev başına sınırla aynıdır; derinlik set kökünden sayıldığı için bir fazladır. pathBytes:
// bellekte ve kopyada tutulan göreli yolların toplam uzunluğu (UTF-8 bayt). Ölçülmüş bir setten değil.
const STAGE_LIMITS = Object.freeze({ files: 100000, dirs: 40000, depth: 31, bytes: 1024 * 1024 * 1024, fileBytes: 16 * 1024 * 1024,
  pathBytes: 16 * 1024 * 1024 });

const testHooks = {};

// Kopya kökü (author.cjs STAGE_DIR ile aynı olmalı; stage.test.cjs denetler).
const STAGE_DIR = ['model-eval-stage'];
const stageParentPath = home => path.join(home, ...STAGE_DIR);
// Bir koşunun sildiği eski kopya sayısının üst sınırı: kalanlar sonraki koşulara kalır.
const SWEEP_MAX = 16;

// İleti yol, ad ya da içerik taşımaz: neden sabit bir sözdür.
const stop = why => Object.assign(new Error(`görev seti kopyalanamadı: yazarı güvenilmeyen set reddedildi (${why})`), { stageStop: true });

const inside = (parent, child) => { const r = path.relative(parent, child); return r !== '' && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r); };

// mountinfo'daki bağlama noktası alanının kaçışları (\040 boşluk, \011 sekme, \012 satır sonu, \134 ters bölü).
const unescapeMount = s => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
function mountPointsUnder(rootPath) {
  let text;
  try { text = testHooks.mountinfoText !== undefined ? testHooks.mountinfoText() : fs.readFileSync('/proc/self/mountinfo', 'utf8'); } catch { throw stop('mounts unreadable'); }
  return text.split('\n').filter(Boolean).map(l => unescapeMount(l.split(' ')[4] || '')).filter(p => p && inside(rootPath, p));
}

// O_PATH'in beklenen anlamı: açılır, fstat çalışır, okuma EBADF ile düşer, /proc/self/fd üzerinden yeniden açılır.
function probe() {
  let fd = null, r = null;
  try {
    fd = fs.openSync('/', O_PATH | C.O_DIRECTORY);
    if (!fs.fstatSync(fd).isDirectory()) return false;
    try { fs.readdirSync('/proc/self/fd/' + fd); } catch { return false; }
    r = fs.openSync('/proc/self/fd/' + fd, C.O_RDONLY | C.O_DIRECTORY);
    return fs.fstatSync(r).ino === fs.fstatSync(fd).ino;
  } catch { return false; } finally {
    if (r !== null) fs.closeSync(r);
    if (fd !== null) fs.closeSync(fd);
  }
}

// Verilen yolun her bileşeni bağlantı izlenmeden, bir öncekinin tanıtıcısına göre açılır. Bir bileşen bağlantıysa
// (ya da klasör değilse) durur: yolun bir atası kopya sırasında bağlantıyla değiştirilse de kök başka yere kaymaz.
function openRootNoLinks(abs) {
  let fd = fs.openSync('/', C.O_RDONLY | C.O_DIRECTORY);
  try {
    for (const part of abs.split('/').filter(Boolean)) {
      let next;
      try { next = fs.openSync(`/proc/self/fd/${fd}/${part}`, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW); } catch { throw stop('link or non-folder in the set path'); }
      fs.closeSync(fd);
      fd = next;
    }
    return fd;
  } catch (e) { fs.closeSync(fd); throw e; }
}

// Kopya klasörünün adı onu açan sürecin kimliğini taşır: model-eval-set-<pid>-<rastgele>. Sinyalle ya da SIGKILL ile
// öldürülen bir koşu kendi kopyasını silemez (finally çalışmaz); sonraki kopya, aynı kullanıcıya ait olup süreci artık
// çalışmayan kopyaları siler. Süreç kimliği yeniden kullanıldıysa kopya kalır (silinmemesi güvenli yöndür). Bağlantı ve
// başka kullanıcının klasörü silinmez.
const COPY_RE = /^model-eval-set-([1-9][0-9]{0,9})-[A-Za-z0-9]{6}$/;
function sweepStale(tmpParent, max = SWEEP_MAX) {
  let names;
  try { names = fs.readdirSync(tmpParent); } catch { return; }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  let removed = 0;
  for (const n of names) {
    if (removed >= max) return;
    const m = COPY_RE.exec(n);
    if (!m || Number(m[1]) === process.pid) continue;
    try { process.kill(Number(m[1]), 0); continue; } catch (e) { if (e.code !== 'ESRCH') continue; }
    const abs = path.join(tmpParent, n);
    try {
      const st = fs.lstatSync(abs);
      if (!st.isDirectory() || st.uid !== uid) continue;
      removed++;
      fs.rmSync(abs, { recursive: true, force: true });
    } catch { /* en iyi çaba: kalan kopya yalnızca sahibinin okuyabildiği geçici klasördedir */ }
  }
}

// Kopya kökünü açar ya da var olanı doğrular: ev klasörünün gerçek yolunun altında, yolunda bağlantı yok, klasör, bu
// hesabın ve yalnızca ona açık (0700). Uymazsa hiçbir şey silinmez ve yazılmaz.
function ensureStageParent(home, uid = typeof process.getuid === 'function' ? process.getuid() : null) {
  let realHome;
  try { realHome = fs.realpathSync.native(home); } catch { throw stop('copy folder unusable'); }
  const dir = stageParentPath(realHome);
  try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (!e || e.code !== 'EEXIST') throw stop('copy folder unusable'); }
  let st, real;
  try { st = fs.lstatSync(dir); real = fs.realpathSync.native(dir); } catch { throw stop('copy folder unusable'); }
  if (!st.isDirectory() || real !== dir) throw stop('copy folder unusable');
  if (uid !== null && (st.uid !== uid || (st.mode & 0o077) !== 0)) throw stop('copy folder unusable');
  return dir;
}

// srcRoot: setin yolu (göreli olabilir; bağlantısız olmalı). skipRootNames: kökün doğrudan altında kopyalanmayan klasör
// adları (sonuç kökü; kökteki .git her zaman). Dönüş: { dir, cleanup }. dir, çalıştırıcıya ait (0700) yeni bir klasördür;
// görev yazarının özel kökünün (privateRoot) ve setin dışında olmalıdır. rootEntries: set kökündeki girdi sınırı (run.cjs
// UNTRUSTED_SET_LIMITS.entries); kopyadan önce, atlanan adlar da sayılarak bakılır ve aşan set hiç kopyalanmaz.
function stageUntrustedSet(srcRoot, { skipRootNames = [], limits = STAGE_LIMITS, rootEntries = null, tmpParent = testHooks.tmpParent || null, privateRoot = null, platform = testHooks.platform || process.platform } = {}) {
  if (platform !== 'linux') {
    throw new Error('yazarı güvenilmeyen görev seti yalnızca Linux ana makinesinde çalışır: set, çalıştırıcıya ait bir kopyaya tanıtıcıya göre açışla kopyalanır ve bu Windows\'ta ve macOS\'ta yoktur (README "Yazarı güvenilmeyen set"); Windows\'ta çalıştırıcıyı WSL\'nin kendi dosya sisteminde çalıştır');
  }
  if (!probe()) throw stop('handle-relative open unavailable');
  if (tmpParent === null) tmpParent = ensureStageParent(testHooks.home || os.homedir());
  const rootPath = path.resolve(srcRoot);
  const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const priv = privateRoot ? real(privateRoot) : null;
  // Kopyanın yeri, eski kopyalar silinmeden ve yeni kopya açılmadan önce denetlenir: geçici klasör (TMPDIR) setin ya da
  // yazarın özel kökünün içini gösteriyorsa orada hiçbir şey silinmez ve yazılmaz.
  const within = (root, p) => inside(root, p) || path.relative(root, p) === '';
  // Bundan sonraki her işlem (silme, klasör açma, kopya) denetlenen gerçek yol üzerinden yapılır, verilen yoldan değil:
  // verilen yol bir bağlantıysa denetimden sonra başka yere çevrilse de etkisi olmaz.
  let realTmp;
  try { realTmp = fs.realpathSync.native(tmpParent); } catch { throw stop('copy folder unusable'); }
  if ((priv && within(priv, realTmp)) || within(rootPath, realTmp) || within(real(rootPath), realTmp)) throw stop('copy folder inside the set or the author root');
  if (testHooks.afterPlaceCheck) testHooks.afterPlaceCheck();
  sweepStale(realTmp);
  const dest = fs.mkdtempSync(path.join(realTmp, `model-eval-set-${process.pid}-`));
  const cleanup = () => { try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* kalan klasör yalnızca çalıştırıcının geçici klasöründedir */ } };
  try {
    fs.chmodSync(dest, 0o700);
    const realDest = fs.realpathSync.native(dest);
    if (path.dirname(realDest) !== realTmp || (priv && within(priv, realDest)) || inside(rootPath, realDest)) throw stop('copy folder inside the set or the author root');
    copyTree(rootPath, dest, new Set(['.git', ...skipRootNames]), limits, rootEntries);
    return { dir: dest, cleanup };
  } catch (e) {
    cleanup();
    if (e && e.stageStop) throw e;
    throw stop('unreadable');
  }
}

function copyTree(rootPath, dest, skipRootNames, limits, rootEntries) {
  if (mountPointsUnder(rootPath).length) throw stop('mount under the set');
  const rootFd = openRootNoLinks(rootPath);
  let files = 0, dirs = 0, bytes = 0, pathBytes = 0;
  const chunk = Buffer.alloc(1024 * 1024);
  try {
    const rootDev = fs.fstatSync(rootFd, { bigint: true }).dev;
    if (rootEntries !== null) {
      // Akışla sayılır: sınır aşılınca kalan girdiler okunmadan durulur. Kopya taraması da kök girdilerini sayar: sayımdan
      // sonra köke eklenen girdiler de sınıra takılır.
      const d = fs.opendirSync(`/proc/self/fd/${rootFd}`);
      try { for (let n = 0; d.readSync() !== null;) if (++n > rootEntries) throw stop('too many entries in the set root'); } finally { d.closeSync(); }
      if (testHooks.afterRootCount) testHooks.afterRootCount();
    }
    let rootSeen = 0;
    const walk = (dirFd, destDir, rel, depth) => {
      if (depth > limits.depth) throw stop('too deep');
      const d = fs.opendirSync(`/proc/self/fd/${dirFd}`);
      try {
        for (let e; (e = d.readSync()) !== null;) {
          const name = e.name;
          if (!rel && rootEntries !== null && ++rootSeen > rootEntries) throw stop('too many entries in the set root');
          const r = rel ? `${rel}/${name}` : name;
          const pfd = fs.openSync(`/proc/self/fd/${dirFd}/${name}`, O_PATH | C.O_NOFOLLOW);
          try {
            if (testHooks.afterOpen) testHooks.afterOpen(r);
            const st = fs.fstatSync(pfd, { bigint: true });
            if (!rel && skipRootNames.has(name)) {
              // Sonuç kökü de normal bir klasör olmalı; içeriği kopyalanmaz. Kökteki .git'e bakılmaz.
              if (name !== '.git' && !st.isDirectory()) throw stop('not a regular file or folder');
              continue;
            }
            if (st.isSymbolicLink()) throw stop('link');
            pathBytes += Buffer.byteLength(r);
            if (pathBytes > limits.pathBytes) throw stop('names too long');
            if (st.isDirectory()) {
              if (++dirs > limits.dirs) throw stop('too many folders');
              if (st.dev !== rootDev) throw stop('mount under the set');
              const sub = fs.openSync(`/proc/self/fd/${pfd}`, C.O_RDONLY | C.O_DIRECTORY);
              try {
                const s2 = fs.fstatSync(sub, { bigint: true });
                if (s2.ino !== st.ino || s2.dev !== st.dev) throw stop('changed while it was read');
                const out = path.join(destDir, name);
                fs.mkdirSync(out, { mode: 0o700 });
                walk(sub, out, r, depth + 1);
              } finally { fs.closeSync(sub); }
            } else if (st.isFile()) {
              if (++files > limits.files) throw stop('too many files');
              if (st.nlink > 1n) throw stop('not a regular file or folder');
              if (st.size > BigInt(limits.fileBytes)) throw stop('file too large');
              const rfd = fs.openSync(`/proc/self/fd/${pfd}`, C.O_RDONLY | C.O_NONBLOCK);
              try {
                const s2 = fs.fstatSync(rfd, { bigint: true });
                if (s2.ino !== st.ino || s2.dev !== st.dev || !s2.isFile()) throw stop('changed while it was read');
                if (testHooks.beforeRead) testHooks.beforeRead(r);
                const wfd = fs.openSync(path.join(destDir, name), 'wx', 0o600);
                try {
                  // Sınır okunan baytlara uygulanır (başta bakılan boyuta değil): okunurken büyüyen dosya da durur.
                  let n = 0;
                  for (let got; (got = fs.readSync(rfd, chunk, 0, chunk.length, n)) > 0;) {
                    n += got;
                    bytes += got;
                    if (n > limits.fileBytes) throw stop('file too large');
                    if (bytes > limits.bytes) throw stop('set too large');
                    for (let w = 0; w < got;) w += fs.writeSync(wfd, chunk, w, got - w);
                  }
                } finally { fs.closeSync(wfd); }
              } finally { fs.closeSync(rfd); }
            } else {
              throw stop('not a regular file or folder');
            }
          } finally { fs.closeSync(pfd); }
        }
      } finally { d.closeSync(); }
    };
    walk(rootFd, dest, '', 0);
  } finally { fs.closeSync(rootFd); }
  if (mountPointsUnder(rootPath).length) throw stop('mount under the set');
}

module.exports = { stageUntrustedSet, STAGE_LIMITS, testHooks, openRootNoLinks, sweepStale, STAGE_DIR, stageParentPath, ensureStageParent, SWEEP_MAX };
