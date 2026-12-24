#!/usr/bin/env node
// Kendi deponun geçmişinden görev adayı çıkarır: birleşmiş her PR bir adaydır (önceki commit başlangıç ağacı, PR'ın kendi
// testleri gizli kontrol). Aday ancak testleri önceki ağaçta kalıyor ve PR'ın ağacında geçiyorsa geçerlidir.
// Kullanım:
//   node claude/models/eval/mine.cjs mine --repo <depo> --out <klasör> [--skip-head <metin>]
//   node claude/models/eval/mine.cjs validate --repo <depo> --out <klasör> --deps <node_modules klasörü>
//     [--repeats <1-5; varsayılan 3>] [--jobs <1-8; varsayılan 4>] [--only <PR no,PR no…>]
// --out, hesabın ev klasöründeki model-eval-private/ altında olmalıdır: adayların listesi (candidates.json) ve doğrulama
// sonucu (validation.json) oraya yazılır, ağaçlar orada açılıp silinir. Depoya hiçbir şey yazılmaz (git log, diff, archive).
// Ekrana yalnızca sayılar ve PR numaraları basılır; PR metni, dal adı ya da dosya adı basılmaz.
// --skip-head düz metindir: başlık dalının adında geçiyorsa o birleştirme atlanır (ör. /release/).
// GÜVEN SINIRI: depo ve --deps kullanıcının kendi, güvendiği kodudur. validate, deponun testlerini ve --deps altındaki
// test çalıştırıcısını ana makinede, yalıtım olmadan çalıştırır; git archive de deponun ayarındaki filtreleri çalıştırabilir.
// Güvenilmeyen bir depoda ya da bir adayın (modelin) yazdığı yamayı sınamak için kullanma: aday yamaları yalnızca
// çalıştırıcının yalıtılmış kontrolünden (run.cjs) geçer.
// Şimdilik yalnızca Jest ile çalışan depolar (--deps altında jest/bin/jest.js).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { PRIVATE_AUTHOR_DIR } = require('./run.cjs');

const IS_WIN = process.platform === 'win32';
// Ekrana yalnızca bu sınıfın sabit metinleri basılır. Öteki hataların iletisi yol, dosya içeriği ya da kullanıcı girdisi
// taşıyabilir; onlardan yalnızca hata kodu (ENOENT gibi) gösterilir.
class MineError extends Error {}
const publicMessage = e => (e instanceof MineError ? e.message : `beklenmeyen hata (${/^[A-Z][A-Z0-9_]{1,30}$/.test(String(e && e.code)) ? e.code : 'ayrıntı gösterilmez'})`);
const SHA_RE = /^[0-9a-f]{40,64}$/;
const MERGE_RE = /^Merge pull request #(\d{1,9}) from (\S+)/;
const CODE_EXT = /\.[cm]?[jt]sx?$/;
const UNIT_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TESTS_DIR = /(^|\/)__tests__\/.*\.[cm]?[jt]sx?$/;
// Testin yanında gelen dosyalar: testle birlikte önceki ağaca konur, yoksa "önce kalıyor" sonucu eski bir yardımcıdan gelebilir.
const SUPPORT = /(^|\/)(__mocks__|__snapshots__|__fixtures__|test-utils)\/|(^|\/)jest\.setup\.[cm]?[jt]s$/;
const NOT_CODE = /(^|\/)(docs|scripts|node_modules|android|ios|e2e)\/|\.d\.ts$|(^|\/)[^/]+\.config\.[cm]?[jt]s$/;
const DEPS = /^(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;

function classify(file) {
  const f = file.replace(/\\/g, '/');
  if (/(^|\/)e2e\//.test(f)) return 'other';
  if (SUPPORT.test(f)) return 'support';
  if (UNIT_TEST.test(f) || TESTS_DIR.test(f)) return 'test';
  if (DEPS.test(f)) return 'deps';
  if (CODE_EXT.test(f) && !NOT_CODE.test(f)) return 'code';
  return 'other';
}

// Depodan gelen yol: göreli, üst klasöre çıkmayan, boş parçasız. git böyle bir ad üretmez; yine de kapalı başarısızlık.
function safeRel(file) {
  if (typeof file !== 'string' || !file || file.includes('\0') || path.isAbsolute(file) || /^[A-Za-z]:/.test(file)) return false;
  return file.split(/[\\/]/).every(p => p && p !== '.' && p !== '..');
}

// Bir girdi başkalarına kapalıdır: kendisi ve bütün üst klasörleri bu hesabın ya da root'un ve grup ile diğerleri yazamıyor.
// Yapışkan bitli (sticky) bir üst klasör (ör. /tmp) başkalarınca yazılabilir olsa da kabul edilir: orada bir girdiyi
// yalnızca girdinin sahibi, klasörün sahibi ya da root değiştirebilir; alttaki girdinin sahibi bir önceki adımda
// denetlenmiştir. Girdinin kendisi için bu istisna yoktur. Yol gerçek yol olmalıdır (içinde bağlantı varsa kapalı sayılmaz).
function closedToOthers(real, uid = process.getuid()) {
  for (let p = real, first = true; ; p = path.dirname(p), first = false) {
    let st;
    try { st = fs.lstatSync(p); } catch { return false; }
    if (st.isSymbolicLink() || (st.uid !== uid && st.uid !== 0)) return false;
    if ((st.mode & 0o022) && (first || !st.isDirectory() || !(st.mode & 0o1000))) return false;
    if (path.dirname(p) === p) return true;
  }
}

// Bir program yolunu güvenilir gerçek yoluna çözer; güvenilir değilse null. POSIX'te bağlantılar adım adım izlenir ve her
// adımda girdinin bulunduğu klasör başkalarına kapalı olmalıdır: yoksa başkası o klasöre aynı adla, güvenilir başka bir
// programı (ör. bir kabuğu) gösteren bir bağlantı koyabilirdi. Son dosya ve bulunduğu klasör de başkalarına kapalı olmalıdır
// (yapışkan bit istisnası yalnızca daha üstteki klasörler içindir).
// Windows'ta sahiplik bitleri yoktur; orada yalnızca gerçek yola çözülür (README, "Sınırlar").
function trustedFile(file, uid = IS_WIN ? null : process.getuid()) {
  try {
    if (IS_WIN) { const real = fs.realpathSync.native(file); return fs.statSync(real).isFile() ? real : null; }
    let cur = file;
    for (let hop = 0; hop < 40; hop++) {
      const dir = fs.realpathSync.native(path.dirname(cur));
      cur = path.join(dir, path.basename(cur));
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        if ((st.uid !== uid && st.uid !== 0) || !closedToOthers(dir, uid)) return null;
        cur = path.resolve(dir, fs.readlinkSync(cur));
        continue;
      }
      if (!st.isFile() || !closedToOthers(dir, uid) || !closedToOthers(cur, uid)) return null;
      fs.accessSync(cur, fs.constants.X_OK);
      return cur;
    }
  } catch {}
  return null;
}

// git ve tar yalın adla çalıştırılmaz (PATH'in başına konmuş aynı adlı bir program bu hesabın yetkisiyle çalışırdı): ad,
// PATH'in yalnızca mutlak girdilerinde aranır; güvenilir olmayan aday atlanır (çalıştırılmaz), güvenilir ilk aday kullanılır.
const toolCache = new Map();
function trustedTool(name, envPath = process.env.PATH, cache = toolCache) {
  const key = `${name}\0${envPath}`;
  if (cache.has(key)) return cache.get(key);
  for (const dir of String(envPath || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const real = trustedFile(path.join(dir, IS_WIN ? `${name}.exe` : name));
    if (!real) continue;
    cache.set(key, real);
    return real;
  }
  throw new MineError(`güvenilir bir ${name} bulunamadı (PATH'te yok ya da bulunduğu yer başkalarınca yazılabilir)`);
}

// git ve tar'a geçen ortam:
//  - başka bir depoya, ayara ya da seçeneğe yönlendiren değişkenler (GIT_*, TAR_OPTIONS, TAPE) çıkarılır;
//  - PATH yalnızca mutlak ve (POSIX'te) başkalarına kapalı klasörlerden oluşur: git'in kendi başlattığı yardımcılar da
//    (ör. ssh) güvenilmeyen bir klasörden çalışmaz;
//  - git eksik nesneleri uzaktan indirmez (GIT_NO_LAZY_FETCH) ve isteğe bağlı kilit dosyası yazmaz (GIT_OPTIONAL_LOCKS):
//    depoya hiçbir şey yazılmaz. Kısmi klonlar ayrıca baştan reddedilir (partialClone).
const pathCache = new Map();
function trustedPath(envPath) {
  const key = String(envPath || '');
  if (!pathCache.has(key)) {
    // PATH'e denetlenen gerçek yol yazılır, özgün girdi değil: girdi bir bağlantıysa denetimden sonra başka yere çevrilebilirdi.
    // Gerçek yolunda ayırıcı (':') olan klasör atılır: PATH'e yazılsa iki girdiye bölünür, parçaların hiçbiri denetlenmemiş olurdu.
    const dirs = key.split(path.delimiter).map(dir => {
      if (!dir || !path.isAbsolute(dir)) return null;
      if (IS_WIN) return dir;
      try { const real = fs.realpathSync.native(dir); return !real.includes(path.delimiter) && fs.statSync(real).isDirectory() && closedToOthers(real) ? real : null; } catch { return null; }
    }).filter(Boolean);
    pathCache.set(key, [...new Set(dirs)].join(path.delimiter));
  }
  return pathCache.get(key);
}
function toolEnv(env = process.env) {
  const out = {};
  let pathKey = 'PATH';
  for (const [k, v] of Object.entries(env)) {
    if (/^(GIT_|TAR_OPTIONS$|TAPE$)/i.test(k)) continue;
    if (/^PATH$/i.test(k)) { pathKey = k; continue; }
    out[k] = v;
  }
  out[pathKey] = trustedPath(env[pathKey]);
  out.GIT_NO_LAZY_FETCH = '1';
  out.GIT_OPTIONAL_LOCKS = '0';
  out.GIT_TERMINAL_PROMPT = '0';
  return out;
}

function git(repo, args, opts = {}) {
  const r = spawnSync(trustedTool('git'), ['-c', 'core.fsmonitor=false', '-C', repo, ...args],
    { encoding: opts.encoding === undefined ? 'utf8' : opts.encoding, maxBuffer: 256 * 1024 * 1024, windowsHide: true, env: toolEnv() });
  if (r.error || r.status !== 0) throw new MineError('git çalışmadı');
  return r.stdout;
}

// Kısmi klon (partial clone): eksik nesneler okunurken git onları uzaktan indirip depoya yazar. GIT_NO_LAZY_FETCH yeni
// git sürümlerinde bunu kapatır; eski sürümler değişkeni tanımadığı için kısmi klon ayarı olan depo hiç işlenmez.
function partialClone(repo) {
  const r = spawnSync(trustedTool('git'), ['-C', repo, 'config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.(promisor|partialclonefilter))$'],
    { encoding: 'utf8', windowsHide: true, env: toolEnv() });
  if (r.error || (r.status !== 0 && r.status !== 1)) throw new MineError('git çalışmadı');
  return r.status === 0;
}

// İki gerçek yol aynıysa ya da biri ötekinin içindeyse kesişir. Windows ve macOS'ta dosya adları harf ayrımı yapmaz.
const FOLD = IS_WIN || process.platform === 'darwin';
function overlaps(a, b) {
  const norm = p => (FOLD ? path.resolve(p).toLowerCase() : path.resolve(p));
  const within = (x, y) => { const r = path.relative(y, x); return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)); };
  return within(norm(a), norm(b)) || within(norm(b), norm(a));
}

// --out yalnızca özel kökün içinde (kökün kendisi değil) bir klasör olabilir.
//  - Özel kök (~/model-eval-private) gerçek bir klasör olmalı; bağlantıysa reddedilir (gerçek yola çevirmek bunu gizlerdi).
//  - Denetim klasör oluşturulmadan önce, var olan en derin üst klasörün gerçek yolu üzerinden yapılır (kökün dışında hiçbir
//    şey oluşturulmaz), oluşturulduktan sonra yinelenir.
//  - protect: --out'un kesişmemesi gereken gerçek yollar (depo, .git klasörleri, --deps); o da oluşturmadan önce denetlenir.
//  - POSIX'te ev klasöründen --out'a kadar her klasör bu hesabın olmalı (ev klasörü root'un da olabilir) ve başkası
//    yazamamalı: yoksa başka bir hesap, denetimden sonra bir klasörü dışarıyı gösteren bir bağlantıyla değiştirebilir.
//    (Aynı hesabın başka bir süreci zaten her yere yazabilir; Node'da klasör tanıtıcısına bağlı yazma olmadığı için o yarış
//    kapatılamaz.) Windows'ta sahiplik bitleri yoktur; orada bu denetim yapılamaz (README, "Sınırlar").
function privateOut(out, home = os.homedir(), protect = []) {
  const outside = () => new MineError(`--out, ~/${PRIVATE_AUTHOR_DIR} altında bir klasör olmalı`);
  const realHome = fs.realpathSync.native(home);
  const root = path.join(realHome, PRIVATE_AUTHOR_DIR);
  let rootSt = null;
  try { rootSt = fs.lstatSync(root); } catch {}
  if (!rootSt || !rootSt.isDirectory()) throw new MineError(`~/${PRIVATE_AUTHOR_DIR} gerçek bir klasör olmalı (yok ya da bir bağlantı)`);
  const inside = p => { const rel = path.relative(root, p); return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
  const clash = p => protect.some(q => overlaps(p, q));
  let existing = path.resolve(out);
  const rest = [];
  while (!fs.existsSync(existing)) {
    const up = path.dirname(existing);
    if (up === existing) break;
    rest.unshift(path.basename(existing));
    existing = up;
  }
  const realExisting = fs.realpathSync.native(existing);
  const planned = path.join(realExisting, ...rest);
  if (!inside(planned)) throw outside();
  if (clash(planned)) throw new MineError('--out; depo, .git ya da --deps klasörüyle kesişemez');
  // Sahiplik denetimi oluşturmadan ÖNCE de yapılır: başkasının yazabildiği bir üst klasörde eksik bir parça, denetimle
  // oluşturma arasında dışarıyı gösteren bir bağlantıyla değiştirilebilir ve klasörler orada oluşurdu.
  const ownedChain = start => {
    if (IS_WIN) return;
    const uid = process.getuid();
    const closed = (dir, rootOk) => {
      const st = fs.lstatSync(dir);
      return st.isDirectory() && (st.uid === uid || (rootOk && st.uid === 0)) && !(st.mode & 0o022);
    };
    if (!closed(realHome, true)) throw new MineError('ev klasörü bu hesabın değil ya da başkaları yazabiliyor');
    for (let dir = start; ; dir = path.dirname(dir)) {
      if (!closed(dir, false)) throw new MineError('--out ya da bir üst klasörü bu hesabın değil ya da başkaları yazabiliyor');
      if (dir === root) break;
    }
  };
  // planned özel kökün içinde olduğu için var olan en derin üst klasör kökün kendisi ya da içidir.
  ownedChain(realExisting === realHome ? root : realExisting);
  fs.mkdirSync(planned, { recursive: true, mode: 0o700 });
  const real = fs.realpathSync.native(planned);
  if (!inside(real) || !fs.statSync(real).isDirectory()) throw outside();
  if (clash(real)) throw new MineError('--out; depo, .git ya da --deps klasörüyle kesişemez');
  ownedChain(real);
  return real;
}

// Deponun yazılmaması gereken yerleri: çalışma ağacı ve git klasörleri (worktree'de ikisi ayrı yerdedir).
function repoPaths(repo) {
  const out = [repo];
  for (const flag of ['--absolute-git-dir', '--git-common-dir']) {
    const p = git(repo, ['rev-parse', flag]).replace(/\r?\n$/, '');
    if (!p) continue;
    try { out.push(fs.realpathSync.native(path.resolve(repo, p))); } catch { throw new MineError('git klasörü çözülemedi'); }
  }
  return out;
}

function mine(repo, { skipHead = null } = {}) {
  const log = git(repo, ['log', '--all', '--merges', '--format=%H%x09%P%x09%cI%x09%s']);
  const seen = new Set();
  const out = [];
  for (const line of log.split('\n')) {
    if (!line) continue;
    const [sha, parents, date, ...rest] = line.split('\t');
    const m = MERGE_RE.exec(rest.join('\t'));
    const parent = (parents || '').split(' ')[0];
    if (!m || seen.has(sha) || !SHA_RE.test(sha) || !SHA_RE.test(parent)) continue;
    seen.add(sha);
    if (skipHead && m[2].includes(skipHead)) continue;
    const stat = git(repo, ['diff', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', parent, sha]);
    const rec = { pr: Number(m[1]), sha, parent, date: date.slice(0, 10), code: { files: 0, added: 0, deleted: 0 }, tests: [], support: [], depsChanged: false };
    for (const entry of stat.split('\0')) {
      const t = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry);
      if (!t || !safeRel(t[3])) continue;
      const kind = classify(t[3]);
      if (kind === 'code') {
        rec.code.files += 1;
        rec.code.added += t[1] === '-' ? 0 : Number(t[1]);
        rec.code.deleted += t[2] === '-' ? 0 : Number(t[2]);
      } else if (kind === 'test') rec.tests.push(t[3]);
      else if (kind === 'support') rec.support.push(t[3]);
      else if (kind === 'deps') rec.depsChanged = true;
    }
    out.push(rec);
  }
  return out.sort((a, b) => a.pr - b.pr || (a.sha < b.sha ? -1 : 1));
}

const isCandidate = c => c.code.files > 0 && c.tests.length > 0;

// Gerçek değişikliğin boyutu (zorluk değil): raporda dağılımı görmek için.
function sizeOf(c) {
  const lines = c.code.added + c.code.deleted;
  if (c.code.files <= 2 && lines <= 60) return 'small';
  if (c.code.files <= 5 && lines <= 250) return 'medium';
  if (c.code.files <= 15 && lines <= 1000) return 'large';
  return 'xlarge';
}

// git archive'ın yazdığı tar dosyasındaki sembolik bağlantı girdilerinin adları (bayt olarak). Beklenen bağlantılar ağaçtan
// değil arşivin kendisinden okunur: export-ignore ile arşive girmeyen bir bağlantı beklenmez, adlar baytları bozulmadan
// gelir ve ağacın tamamı belleğe alınmaz. Dosya başlık başlık okunur (512 bayt), içerikler atlanır. Uzun adlar ve 8 GiB'ı
// aşan boyutlar pax uzantı başlığındadır (tür 'x': bir sonraki girdinin path ve size alanları). Tanınmayan biçim reddedilir.
// Tutulan adların sayısı ve toplam uzunluğu sınırlıdır: çok sayıda bağlantı içeren bir geçmiş belleği tüketemez, aday reddedilir.
const TAR_BLOCK = 512;
const MAX_LINKS = 100000, MAX_LINK_BYTES = 16 * 1024 * 1024;
function archiveLinks(tarFile, { maxLinks = MAX_LINKS, maxBytes = MAX_LINK_BYTES } = {}) {
  const fd = fs.openSync(tarFile, 'r');
  try {
    const total = fs.fstatSync(fd).size, head = Buffer.alloc(TAR_BLOCK), links = [];
    let kept = 0;
    const field = (from, to) => { const f = head.subarray(from, to), end = f.indexOf(0); return end < 0 ? f : f.subarray(0, end); };
    let pos = 0, pax = {};
    while (pos + TAR_BLOCK <= total) {
      if (fs.readSync(fd, head, 0, TAR_BLOCK, pos) !== TAR_BLOCK) throw new MineError('arşiv okunamadı (tar)');
      pos += TAR_BLOCK;
      if (head.every(b => b === 0)) return links; // arşivin sonu
      if (head.toString('latin1', 257, 262) !== 'ustar') throw new MineError('arşiv okunamadı (tar biçimi)');
      const sizeText = field(124, 136).toString('latin1').trim();
      if (!/^[0-7]*$/.test(sizeText)) throw new MineError('arşiv okunamadı (tar boyutu)');
      let size = sizeText ? parseInt(sizeText, 8) : 0;
      const type = String.fromCharCode(head[156]);
      if (type === 'x' || type === 'g') {
        // pax kayıtları: "<uzunluk> <anahtar>=<değer>\n"; uzunluk kaydın tamamını sayar. 'g' (genel başlık) yalnızca atlanır.
        if (size > 16 * 1024 * 1024 || pos + size > total) throw new MineError('arşiv okunamadı (pax)');
        const data = Buffer.alloc(size);
        if (fs.readSync(fd, data, 0, size, pos) !== size) throw new MineError('arşiv okunamadı (pax)');
        if (type === 'x') {
          pax = {};
          for (let at = 0; at < size;) {
            const sp = data.indexOf(0x20, at), len = sp < 0 ? NaN : Number(data.toString('latin1', at, sp));
            if (!Number.isInteger(len) || len <= sp - at + 1 || at + len > size || data[at + len - 1] !== 0x0a) throw new MineError('arşiv okunamadı (pax kaydı)');
            const eq = data.indexOf(0x3d, sp + 1);
            if (eq < 0 || eq >= at + len) throw new MineError('arşiv okunamadı (pax kaydı)');
            pax[data.toString('latin1', sp + 1, eq)] = data.subarray(eq + 1, at + len - 1);
            at += len;
          }
        }
      } else {
        if (pax.size) {
          const text = pax.size.toString('latin1');
          if (!/^\d+$/.test(text)) throw new MineError('arşiv okunamadı (pax boyutu)');
          size = Number(text);
        }
        if (type === '2') {
          const prefix = field(345, 500), name = field(0, 100);
          const link = pax.path ? Buffer.from(pax.path) : prefix.length ? Buffer.concat([prefix, Buffer.from('/'), name]) : Buffer.from(name);
          kept += link.length;
          if (links.length >= maxLinks || kept > maxBytes) throw new MineError('arşivde çok fazla sembolik bağlantı var');
          links.push(link);
        }
        pax = {};
      }
      if (!Number.isSafeInteger(size)) throw new MineError('arşiv okunamadı (tar boyutu)');
      pos += Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
    }
    throw new MineError('arşiv okunamadı (sonu yok)');
  } finally { fs.closeSync(fd); }
}

// Açılan ağaçta arşivdeki her bağlantı girdisi gerçekten bağlantı olmalı. tar 0 ile bitip bağlantıyı düz dosyaya ya da
// hedefin kopyasına çevirmişse testler commit'in ağacında değil, değişmiş bir ağaçta çalışırdı. Adlar bayt olarak gelir;
// ağacın dışına çıkan ad (mutlak, boş ya da '.', '..' parçalı) kabul edilmez.
function linksPreserved(dest, links) {
  const root = Buffer.from(dest + path.sep);
  return links.every(link => {
    const rel = Buffer.isBuffer(link) ? link : Buffer.from(String(link));
    const parts = rel.toString('latin1').split('/');
    if (!rel.length || rel.includes(0) || parts.some(p => !p || p === '.' || p === '..')) return false;
    try { return fs.lstatSync(Buffer.concat([root, rel])).isSymbolicLink(); } catch { return false; }
  });
}

function exportTree(repo, sha, dest) {
  if (!SHA_RE.test(sha)) throw new MineError('geçersiz commit kimliği');
  fs.mkdirSync(dest, { recursive: true });
  const tar = dest + '.tar';
  let links, r;
  try {
    git(repo, ['archive', '--format=tar', '-o', tar, sha]);
    links = archiveLinks(tar);
    // Windows'ta tar bağlantıyı oluşturamayabilir, dosya bağlantısı olarak açabilir ya da hedefi kopyalayabilir; hangisinin
    // olduğu oradan güvenle ayırt edilemez. Arşivinde bağlantı olan commit orada hiç açılmaz (aday "error" olur).
    if (IS_WIN && links.length) throw new MineError('arşivde sembolik bağlantı var; Windows\'ta açılmaz');
    r = spawnSync(trustedTool('tar'), ['-xf', tar, '-C', dest], { windowsHide: true, env: toolEnv() });
  } finally { fs.rmSync(tar, { force: true }); }
  if (r.error || r.status !== 0) throw new MineError('ağaç açılamadı (tar)');
  if (!linksPreserved(dest, links)) throw new MineError('ağaç açılamadı (bağlantılar korunmadı)');
}

// Bağımlılık klasörü, test tarafı dosyaları taşındıktan SONRA bağlanır: taşıma hiçbir zaman bağlantının içine (--deps) yazamaz.
function linkDeps(dest, deps) {
  const link = path.join(dest, 'node_modules');
  fs.rmSync(link, { recursive: true, force: true });
  fs.symlinkSync(deps, link, IS_WIN ? 'junction' : 'dir');
}

// Taşınabilecek yol: güvenli göreli yol ve hiçbir parçası node_modules değil.
const overlayable = f => safeRel(f) && !f.split(/[\\/]/).includes('node_modules');

// Kaynağın (PR ağacındaki dosyanın) üst klasörleri gerçek klasör olmalı; bağlantının arkasındaki dosya kopyalanmaz.
function realAncestors(root, rel) {
  let dir = root;
  for (const part of rel.split(/[\\/]/).slice(0, -1)) {
    dir = path.join(dir, part);
    let st = null;
    try { st = fs.lstatSync(dir); } catch { return true; }
    if (!st.isDirectory()) return false;
  }
  return true;
}

// Hedefin üst klasörleri ağacın içinde gerçek klasör olmalı: önceki ağaçta o adda bir bağlantı ya da dosya varsa (PR onu
// klasöre çevirmiş olabilir) kendisi silinir, izlenmez; yoksa kopya bağlantının gösterdiği yere, ağacın dışına yazılırdı.
function realDirInside(root, rel) {
  let dir = root;
  for (const part of rel.split(/[\\/]/).slice(0, -1)) {
    dir = path.join(dir, part);
    let st = null;
    try { st = fs.lstatSync(dir); } catch {}
    if (st && !st.isDirectory()) { fs.rmSync(dir, { force: true }); st = null; }
    if (!st) fs.mkdirSync(dir);
  }
  const r = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(dir));
  if (r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r)) throw new MineError('hedef klasör ağacın dışında');
}

// Test tarafı dosyaları PR'ın ağacından önceki ağaca taşınır; PR'ın sildiği dosya önceki ağaçtan da silinir.
// Yalnızca normal dosyalar kopyalanır (kaynakta bağlantı izlenmez); hedefte var olan girdi izlenmeden silinir.
function overlayTestSide(after, before, files) {
  const present = [];
  for (const f of files) {
    if (!overlayable(f) || !realAncestors(after, f)) continue;
    const src = path.join(after, f), dst = path.join(before, f);
    let st = null;
    try { st = fs.lstatSync(src); } catch {}
    if (st && !st.isFile()) continue;
    realDirInside(before, f);
    fs.rmSync(dst, { recursive: true, force: true });
    if (!st) continue;
    fs.copyFileSync(src, dst);
    present.push(f);
  }
  return present;
}

// Jest'in --json çıktısı → test başına durum. Anahtar: dosya, o dosyanın raporda kaçıncı kez geçtiği, test adı ve o adın
// sıra numarası. Aynı adlı testler ve aynı dosyayı çalıştıran birden çok Jest projesi birbirinin üzerine yazmaz.
// Dosyanın durumu yalnızca 'failed' ise başarısızdır: Jest atlanan test içeren ama geçen dosyaya 'focused', tümü atlanan
// dosyaya 'skipped' der. Başarısız dosya iki ayrı durumdur:
//  - hiç test bildirmedi (yüklenemedi): loadFailed kümesine girer; önceki ağaçta bu dosyanın testleri "kalmış" sayılır.
//  - testlerini bildirdi, hiçbiri kalmadı ama dosya kaldı (ör. afterAll hatası): yalnızca "<suite>" girdisi başarısızdır.
const keyOf = (file, occurrence, name, n) => JSON.stringify([file, occurrence, name, n]);
const suiteOf = key => JSON.stringify(JSON.parse(key).slice(0, 2));
const SUITE = '<suite>';
function parseJest(json, cwd) {
  const per = new Map();
  const loadFailed = new Set();
  const files = new Map();
  // Aynı dosyayı birden çok proje çalıştırdıysa raporda o dosya birden çok kez geçer ve proje adı raporda yoktur: bir
  // girdinin önceki ağaçtaki ve PR ağacındaki karşılığı bilinemez. Eşleştirmeye çalışılmaz; sonuçlar birbirini ezmesin diye
  // rapordaki sıraya göre numaralanır ve tekrar eden dosya sayısı bildirilir (verdictOf böyle bir adayı karara bağlamaz).
  for (const suite of json.testResults || []) {
    const file = path.relative(cwd, String(suite.name || '')).replace(/\\/g, '/');
    const occurrence = (files.get(file) || 0) + 1;
    files.set(file, occurrence);
    const list = suite.assertionResults || [];
    const seen = new Map();
    for (const a of list) {
      const name = String(a.fullName || a.title || '');
      const n = (seen.get(name) || 0) + 1;
      seen.set(name, n);
      per.set(keyOf(file, occurrence, name, n), String(a.status));
    }
    if (suite.status !== 'failed') continue;
    if (!list.length) { per.set(keyOf(file, occurrence, SUITE, 0), 'failed'); loadFailed.add(JSON.stringify([file, occurrence])); }
    else if (!list.some(a => a.status === 'failed')) per.set(keyOf(file, occurrence, SUITE, 0), 'failed');
  }
  const statuses = [...per.values()];
  return { per, loadFailed, loadFailures: loadFailed.size, repeatedFiles: [...files.values()].filter(n => n > 1).length, passed: statuses.filter(s => s === 'passed').length,
    failed: statuses.filter(s => s === 'failed').length, notRun: statuses.filter(s => s !== 'passed' && s !== 'failed').length };
}

// Çalışan test süreçleri: süre dolunca ya da araç kesilince süreç ağacıyla birlikte öldürülür. Jest işçi süreçleri açar;
// yalnızca ana süreci öldürmek takılı kalmış bir işçiyi yetim bırakırdı. POSIX'te çocuk kendi süreç grubunda başlar ve grup
// öldürülür; Windows'ta taskkill /T ağacı kapatır.
const live = new Set();
function killTree(child) {
  if (IS_WIN) {
    const r = spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    if (r.error || r.status !== 0) child.kill('SIGKILL');
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
}
const killAll = () => { for (const child of live) killTree(child); };

// Süre dolduysa ya da süreç bir sinyalle bittiyse rapor yazılmış olsa da sonuç sayılmaz (açık kalan bir tutamaç yüzünden
// bitmeyen çalıştırma "geçti" olmasın). Çıkış kodu da saklanır: PR'ın ağacında 0 olmalıdır.
function runJest(cwd, deps, files, outFile, timeoutMs) {
  return new Promise(resolve => {
    const bin = path.join(deps, 'jest', 'bin', 'jest.js');
    const args = [bin, '--ci', '--silent', '--json', '--outputFile', outFile, '--runTestsByPath', ...files.map(f => `./${f}`)];
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, CI: '1' }, stdio: 'ignore', windowsHide: true, detached: !IS_WIN });
    live.add(child);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    // Çalıştırıcı kendiliğinden bittiğinde de grubunda kalan süreçler (testin açıp kapatmadığı yardımcılar) öldürülür;
    // yoksa ağaç silinirken çalışmaya devam ederlerdi. Windows'ta biten sürecin ağacı bulunamaz (README, "Sınırlar").
    const reap = () => { if (!IS_WIN && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } };
    child.on('error', () => { clearTimeout(timer); live.delete(child); reap(); resolve({ status: 'runner-error' }); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      live.delete(child);
      reap();
      let json = null;
      try { json = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch {}
      fs.rmSync(outFile, { force: true });
      if (timedOut) return resolve({ status: 'timeout' });
      if (signal || !json) return resolve({ status: 'runner-error' });
      resolve({ status: 'ok', exitCode: code, ...parseJest(json, cwd) });
    });
  });
}

// Bir adayın kararı. PR'ın ağacında her tekrarda: çıkış kodu 0, kalan test yok, en az bir test geçiyor. Önceki ağaçta
// "kalan" test, orada gerçekten başarısız olan ya da dosyası yüklenemediği için hiç bildirilmeyen testtir; atlanan
// (skipped, pending, todo) test kalmış sayılmaz. Tekrarlar arasında üç şey aynı olmalıdır: PR'ın ağacında geçen testler,
// önceki ağaçta kalan bütün testler (PR'ın ağacında atlananlar dahil) ve ikisinden çıkan "önce kalıyor, sonra geçiyor" kümesi.
function verdictOf(runs) {
  if (runs.some(r => r.after.status === 'timeout' || r.before.status === 'timeout')) return { verdict: 'timeout' };
  if (runs.some(r => r.after.status !== 'ok' || r.before.status !== 'ok')) return { verdict: 'runner-error' };
  if (runs.some(r => r.after.repeatedFiles || r.before.repeatedFiles)) return { verdict: 'repeated-suites' };
  const afterOk = runs.map(r => r.after.exitCode === 0 && r.after.failed === 0 && r.after.passed > 0);
  if (afterOk.every(x => !x)) return { verdict: 'after-fails' };
  if (!afterOk.every(Boolean)) return { verdict: 'flaky' };
  const failedBefore = (r, key) => {
    const st = r.before.per.get(key);
    if (st !== undefined) return st === 'failed';
    return r.before.loadFailed.has(suiteOf(key));
  };
  const withStatus = (side, status) => [...side.per].filter(([, v]) => v === status).map(([k]) => k).sort().join('\n');
  const f2pOf = r => [...r.after.per].filter(([k, v]) => v === 'passed' && failedBefore(r, k)).map(([k]) => k).sort();
  const sets = runs.map(f2pOf);
  const same = pick => runs.every(r => pick(r) === pick(runs[0]));
  if (!same(r => withStatus(r.after, 'passed')) || !same(r => withStatus(r.before, 'failed')) || sets.some(s => s.join('\n') !== sets[0].join('\n'))) return { verdict: 'flaky' };
  const first = runs[0];
  const passToPass = [...first.after.per].filter(([k, v]) => v === 'passed' && first.before.per.get(k) === 'passed').length;
  return { verdict: sets[0].length ? 'valid' : 'tests-pass-before', failToPass: sets[0].length, passToPass,
    loadFailuresBefore: first.before.loadFailures, notRunAfter: first.after.notRun };
}

async function validateOne(repo, c, { deps, work, repeats, timeoutMs }) {
  const base = fs.mkdtempSync(path.join(work, `pr${c.pr}-`));
  const started = Date.now();
  const res = { pr: c.pr, sha: c.sha, parent: c.parent, date: c.date, size: sizeOf(c), code: c.code, depsChanged: c.depsChanged };
  const done = extra => ({ ...res, ...extra, seconds: Math.round((Date.now() - started) / 1000) });
  try {
    const before = path.join(base, 'before'), after = path.join(base, 'after');
    exportTree(repo, c.parent, before);
    exportTree(repo, c.sha, after);
    const tests = overlayTestSide(after, before, c.tests);
    overlayTestSide(after, before, c.support);
    linkDeps(before, deps);
    linkDeps(after, deps);
    if (!tests.length) return done({ verdict: 'no-test-files' });
    const runs = [];
    for (let i = 0; i < repeats; i++) {
      const a = await runJest(after, deps, tests, path.join(base, `after-${i}.json`), timeoutMs);
      const b = await runJest(before, deps, tests, path.join(base, `before-${i}.json`), timeoutMs);
      runs.push({ after: a, before: b });
      if (a.status !== 'ok' || b.status !== 'ok') break;
    }
    return done({ ...verdictOf(runs), testFiles: tests.length, repeats: runs.length });
  } catch {
    return done({ verdict: 'error' });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

async function validate(repo, candidates, { deps, work, repeats = 3, jobs = 4, timeoutMs = 600000, only = null } = {}) {
  const queue = candidates.filter(c => isCandidate(c) && (!only || only.has(c.pr)));
  const results = new Array(queue.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < queue.length; i = next++) results[i] = await validateOne(repo, queue[i], { deps, work, repeats, timeoutMs });
  };
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker));
  return results;
}

// candidates.json bu aracın kendi çıktısıdır ama diskten geri okunur: klasör ya da dosya adı ve ekran çıktısı olacak her
// alan kullanılmadan önce biçimine göre denetlenir (PR numarası klasör adına ve ekrana gider).
const MAX_CANDIDATES = 5000;
const count = n => Number.isInteger(n) && n >= 0 && n <= 1e9;
function checkCandidates(list) {
  const bad = () => new MineError('candidates.json beklenen biçimde değil; mine ile yeniden üret');
  // Aynı commit iki kez doğrulanmaz ve liste sınırlıdır: her kayıt ana makinede süreç çalıştırır.
  if (!Array.isArray(list) || list.length > MAX_CANDIDATES) throw bad();
  const seen = new Set();
  return list.map(c => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw bad();
    const { pr, sha, parent, date, code, tests, support, depsChanged } = c;
    if (!Number.isInteger(pr) || pr < 1 || pr > 999999999) throw bad();
    if (typeof sha !== 'string' || !SHA_RE.test(sha) || typeof parent !== 'string' || !SHA_RE.test(parent)) throw bad();
    if (seen.has(sha)) throw bad();
    seen.add(sha);
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad();
    if (!code || typeof code !== 'object' || !count(code.files) || !count(code.added) || !count(code.deleted)) throw bad();
    for (const files of [tests, support]) {
      if (!Array.isArray(files) || files.length > 2000 || files.some(f => typeof f !== 'string' || f.length > 4096 || !safeRel(f))) throw bad();
    }
    if (typeof depsChanged !== 'boolean') throw bad();
    return { pr, sha, parent, date, code: { files: code.files, added: code.added, deleted: code.deleted }, tests: [...tests], support: [...support], depsChanged };
  });
}

// Çıktı dosyası: aynı klasörde yeni (wx: var olan hiçbir girdiyi, bağlantıyı da, açmaz) bir geçici dosyaya yazılır ve adı
// değiştirilerek yerine konur. Yerinde bir bağlantı varsa bağlantının kendisi değişir, gösterdiği dosyaya yazılmaz.
function writeOut(dir, name, text) {
  const dest = path.join(dir, name);
  let st = null;
  try { st = fs.lstatSync(dest); } catch {}
  if (st && st.isDirectory()) throw new MineError('çıktı dosyasının yerinde bir klasör var');
  const tmpFile = path.join(dir, `.${name}.${process.pid}.${require('crypto').randomBytes(8).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmpFile, text, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmpFile, dest);
  } catch (e) { fs.rmSync(tmpFile, { force: true }); throw e; }
}

// Geri okunan dosya normal bir dosya olmalı ve makul boyutta. Üç denetim:
//  - açmadan önce lstat: bağlantı, FIFO, aygıt ya da klasör hiç açılmaz. O_NOFOLLOW Windows'ta yoktur; orada bağlantıyı
//    yalnızca bu denetim durdurur. Yazanı olmayan bir FIFO'yu açmak da sonsuza kadar beklerdi.
//  - O_NOFOLLOW | O_NONBLOCK ile açma: lstat ile açma arasında yerine bağlantı ya da FIFO konursa izlenmez, beklenmez.
//  - açılan tanıtıcıda fstat: okunan şey, denetlenen dosyanın kendisi (aynı aygıt ve inode) olmalı.
const MAX_CANDIDATES_BYTES = 64 * 1024 * 1024;
function readOut(dir, name, { noFollow = fs.constants.O_NOFOLLOW || 0 } = {}) {
  const file = path.join(dir, name);
  const notRegular = () => new MineError('candidates.json normal bir dosya değil');
  let before = null;
  try { before = fs.lstatSync(file); } catch (e) {
    if (e && e.code === 'ENOENT') throw new MineError('candidates.json yok; önce mine çalıştır');
    throw notRegular();
  }
  if (!before.isFile()) throw notRegular();
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow | (fs.constants.O_NONBLOCK || 0)); } catch { throw notRegular(); }
  let json;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_CANDIDATES_BYTES || st.ino !== before.ino || st.dev !== before.dev) throw notRegular();
    try { json = JSON.parse(fs.readFileSync(fd, 'utf8')); } catch { throw new MineError('candidates.json okunamadı'); }
  } finally { fs.closeSync(fd); }
  return checkCandidates(json);
}

const countBy = (list, key) => list.reduce((acc, x) => { const k = key(x); acc[k] = (acc[k] || 0) + 1; return acc; }, {});

function parseArgs(argv) {
  const a = { cmd: argv[0], repeats: 3, jobs: 4 };
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new MineError('bir seçeneğin değeri eksik'); return argv[++i]; };
    if (k === '--repo') a.repo = val();
    else if (k === '--out') a.out = val();
    else if (k === '--deps') a.deps = val();
    else if (k === '--skip-head') a.skipHead = val();
    else if (k === '--repeats') a.repeats = Number(val());
    else if (k === '--jobs') a.jobs = Number(val());
    else if (k === '--only') a.only = new Set(val().split(',').map(Number));
    else throw new MineError('bilinmeyen seçenek');
  }
  if (a.cmd !== 'mine' && a.cmd !== 'validate') throw new MineError('komut: mine ya da validate');
  if (!a.repo || !a.out) throw new MineError('--repo ve --out gerekir');
  if (!Number.isInteger(a.repeats) || a.repeats < 1 || a.repeats > 5) throw new MineError('--repeats 1-5 arasında bir tam sayı olmalı');
  if (!Number.isInteger(a.jobs) || a.jobs < 1 || a.jobs > 8) throw new MineError('--jobs 1-8 arasında bir tam sayı olmalı');
  if (a.only && [...a.only].some(n => !Number.isInteger(n) || n < 1)) throw new MineError('--only: virgülle ayrılmış PR numaraları');
  // Düz metin: başlık dalının adında geçiyorsa atlanır. Düzenli ifade değildir (kullanıcının yazdığı bir ifade, geçmişteki
  // uzun bir dal adında sonsuza yakın sürebilirdi).
  if (a.skipHead !== undefined && (!a.skipHead || a.skipHead.length > 200)) throw new MineError('--skip-head: 1-200 karakterlik bir metin');
  if (a.cmd === 'validate' && !a.deps) throw new MineError('validate için --deps (node_modules klasörü) gerekir');
  if (a.cmd === 'mine' && a.deps) throw new MineError('--deps yalnızca validate ile kullanılır');
  return a;
}

async function main(argv, { home = os.homedir(), log = console.log } = {}) {
  const a = parseArgs(argv);
  const repo = fs.realpathSync.native(a.repo);
  let deps = null;
  if (a.cmd === 'validate') {
    deps = fs.realpathSync.native(a.deps);
    let jest = null;
    try { jest = fs.statSync(path.join(deps, 'jest', 'bin', 'jest.js')); } catch {}
    if (!jest || !jest.isFile()) throw new MineError('--deps altında jest/bin/jest.js yok');
  }
  if (partialClone(repo)) throw new MineError('kısmi klon (partial clone) desteklenmez: eksik nesneler indirilirken depoya yazılırdı');
  // --out oluşturulmadan önce deponun ve --deps'in yerleri bilinir: çıktı onların içine (ya da üstüne) kurulamaz.
  const out = privateOut(a.out, home, [...repoPaths(repo), ...(deps ? [deps] : [])]);
  if (a.cmd === 'mine') {
    const list = mine(repo, { skipHead: a.skipHead || null });
    if (list.length > MAX_CANDIDATES) throw new MineError(`aday listesi sınırı (${MAX_CANDIDATES}) aşıldı; --skip-head ile daralt`);
    writeOut(out, 'candidates.json', JSON.stringify(list, null, 1));
    const cands = list.filter(isCandidate);
    log(`PR: ${list.length} | kod + test: ${cands.length} | yalnız kod: ${list.filter(c => c.code.files && !c.tests.length).length} | kod yok: ${list.filter(c => !c.code.files).length}`);
    log(`boyut (kod + test): ${JSON.stringify(countBy(cands, sizeOf))} | bağımlılık değiştiren: ${cands.filter(c => c.depsChanged).length}`);
    return 0;
  }
  const list = readOut(out, 'candidates.json');
  const work = fs.mkdtempSync(path.join(out, 'work-'));
  let results;
  try { results = await validate(repo, list, { deps, work, repeats: a.repeats, jobs: a.jobs, only: a.only || null }); }
  finally { fs.rmSync(work, { recursive: true, force: true }); }
  writeOut(out, 'validation.json', JSON.stringify(results, null, 1));
  const valid = results.filter(r => r.verdict === 'valid');
  log(`aday: ${results.length} | ${JSON.stringify(countBy(results, r => r.verdict))}`);
  log(`geçerli: ${valid.length} | boyut: ${JSON.stringify(countBy(valid, r => r.size))} | tek testle karar: ${valid.filter(r => r.failToPass === 1).length} | önceki ağaçta yüklenemeyen test dosyası olan: ${valid.filter(r => r.loadFailuresBefore > 0).length}`);
  log(`geçerli PR numaraları: ${valid.map(r => r.pr).join(', ')}`);
  return 0;
}

if (require.main === module) {
  // Araç kesilirse kendi süreç gruplarındaki test süreçleri de kapatılır (yoksa çalışmaya devam ederlerdi).
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { killAll(); process.exit(130); });
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(`mine: ${publicMessage(e)}`); process.exitCode = 2; });
}

module.exports = { archiveLinks, linksPreserved, exportTree, trustedFile, trustedPath, partialClone, trustedTool, toolEnv, closedToOthers, overlaps, repoPaths, killAll, MAX_CANDIDATES, MineError, publicMessage, checkCandidates, writeOut, readOut, classify, safeRel, mine, isCandidate, sizeOf, overlayTestSide, parseJest, verdictOf, validate, privateOut, parseArgs, main };
