'use strict';
// İstek kaydının yazıcısı. Sandbox başına bir JSONL dosyası; her satır tek bir olaydır ve yalnızca çıkarılmış
// alanları taşır: gövde, başlık değeri (kuralda adı yazılı olanlar dışında) ve kimlik bilgisi kayda girmez.
// Klasör 0700, dosyalar 0600 olmalı ve bu sürecin kullanıcısına ait olmalıdır (POSIX); değilse servis başlamaz.
//
// Okuma grubu (readGroup, isteğe bağlı; service.cjs --record-group): servis ayrı bir hesapta çalışırken kaydı yöneten
// hesap yalnızca bu grubun üyesi olarak okur. O zaman klasörü kök önceden kurar ve servis onu yaratmaz: klasör var
// olmalı, bu sürecin kullanıcısına ait olmalı, grubu readGroup olmalı, setgid biti (yeni dosyalar klasörün grubunu
// alır) açık olmalı, grubu yazamamalı ve başkalarına kapalı olmalıdır (02750); klasör ve her üst klasörü bağlantı
// olmayan, kök ya da bu hesaba ait ve grubunca ya da başkalarınca yazılamayan klasörlerdir (pins.cjs untrustedPath).
// Dosyalar 0640'tır: açılış kipi umask'e bağlı olduğu ve var olan dosyada hiç uygulanmadığı için her açılışta açılan
// dosya üzerinde yeniden ayarlanır; dosya bu hesaba ait değilse ya da grubu readGroup değilse yazılmaz.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { untrustedPath } = require('./pins.cjs');

// Genişletilmiş POSIX ACL'ler kip bitlerinde görünmez (yalnızca maske görünür): adı verilmiş bir kullanıcıya verilen
// okuma izni kayıtları okuma grubunun dışına açar, varsayılan bir ACL grubun okumasını yeni dosyalarda kapatabilir.
// Node ACL okuyamaz; getfacl --skip-base yalnızca genişletilmiş ACL'i (erişim ya da varsayılan) olan girdileri yazar.
// Dönen: sorun yoksa null, varsa neden. Program kökün, yalnızca kökün yazabildiği sabit yoldadır; ortam boştur.
const GETFACL = ['/usr/bin/getfacl', '/bin/getfacl'];
function extendedAclProblem(dir) {
  const bin = GETFACL.find(p => { try { const s = fs.statSync(p); return s.isFile() && s.uid === 0 && !(s.mode & 0o022); } catch { return false; } });
  if (!bin) return 'getfacl was not found (' + GETFACL[0] + '), so POSIX ACLs cannot be checked';
  const r = spawnSync(bin, ['--absolute-names', '--skip-base', '--recursive', '--physical', '--', dir], { encoding: 'utf8', env: { LC_ALL: 'C' }, timeout: 10000, maxBuffer: 1024 * 1024 });
  if (r.error || r.status !== 0) return 'getfacl failed (' + (r.error ? r.error.code || r.error.message : 'exit ' + r.status) + ')';
  if (r.stdout.trim()) return 'the record directory or a file in it has an extended POSIX ACL (getfacl --skip-base lists it)';
  return null;
}

const MAX_LINE_BYTES = 256 * 1024;
// Bir sandbox'ın kayıt dosyasının üst sınırı. Aşılırsa yazma hata verir ve servis o sandbox'ın isteklerini reddeder:
// bir aday istek yağdırarak diski dolduramaz, öteki sandbox'ların kaydı etkilenmez.
const MAX_FILE_BYTES = 64 * 1024 * 1024;
// Kabul edilen her istek için dosyada bir yanıt satırı kadar yer ayrılır: istek satırı ancak kendisine ve bekleyen
// bütün yanıt satırlarına yer varsa yazılır (yazılamazsa istek reddedilir). Böylece aday dosyayı doldurup kabul edilmiş
// bir isteğin yanıtını kayıtsız bırakamaz. Yanıt satırı bu yüzden öteki satırlardan daha sıkı sınırlıdır. Sayaç
// bellektedir: yanıtı hiç gelmeyen bir istek (sağlayıcıya ulaşamadı, aday bağlantıyı kesti ve oturum sonu gelmedi)
// ayrılan yeri servis yeniden başlayana kadar geri vermez; bu, o sandbox'ın sınırına daha erken dayanması demektir.
const RESPONSE_LINE_BYTES = 32 * 1024;
// Klasörün tamamı için sınırlar. Yöneten hesap ağ geçidinin imzalama anahtarına eriştiği için belirteç üretip sahte
// kutu kimlikleriyle istek gönderebilir; kutu başına sınır tek başına klasörü (ve diski) korumaz. Toplam sınır ve dosya
// sayısı sınırı bütün kayıt dosyalarını kapsar; dolunca yeni satır yazılmaz ve istek reddedilir. Sayaçlar servis
// başlarken klasördeki dosyalardan yeniden hesaplanır.
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
const MAX_FILES = 10000;
// Yazılamayan satırların işaretleri klasörde tek bir dosyadadır (dropped.log) ve kayıt dosyalarının toplam sınırının
// dışında ayrı bir payı vardır: kayıt dosyalarını dolduran istekler işaretlerin yerini tüketemez. İşaret dosyası da
// sınırlıdır; dolmak üzereyken bir kez "taşma" satırı yazılır (OVERFLOW_RESERVE onun yeridir) ve ondan sonra işaret
// yazılmaz: taşmadan sonra her kutunun kaydı eksik olabilir ve okuyucu bunu öyle sayar (guard-attach.cjs readRecord).
// Bu güvence servisin kendi sınırlarıyla ilgilidir: dosya sisteminin kendisi dolarsa (başka bir yazar, ya da yazma
// sırasında yer isteyen bir dosya sistemi) işaret de yazılamayabilir ve eksiklik yalnızca servis günlüğüne düşer.
const MARKER_FILE = 'dropped.log';
const MARKER_BYTES = 1024 * 1024;
const OVERFLOW_RESERVE = 256;

function openRecord(dir, { maxFileBytes = MAX_FILE_BYTES, responseLineBytes = RESPONSE_LINE_BYTES, maxTotalBytes = MAX_TOTAL_BYTES,
  maxFiles = MAX_FILES, markerBytes = MARKER_BYTES, readGroup, lstat, aclCheck = extendedAclProblem } = {}) {
  if (!(responseLineBytes > 0 && responseLineBytes < maxFileBytes)) throw new Error('the response line limit must be smaller than the file limit');
  if (!(responseLineBytes < maxTotalBytes)) throw new Error('the response line limit must be smaller than the total limit');
  if (!(Number.isSafeInteger(maxFiles) && maxFiles > 0)) throw new Error('the file count limit must be a positive integer');
  if (!(markerBytes >= 4 * OVERFLOW_RESERVE)) throw new Error('the marker file limit is too small');
  if (!path.isAbsolute(dir)) throw new Error('the record directory must be an absolute path');
  if (readGroup !== undefined) {
    if (process.platform !== 'linux') throw new Error('a record read group needs Linux (POSIX ACLs are checked with getfacl)');
    // 0 kök grubudur, ayrı bir okuma grubu değildir.
    if (!Number.isSafeInteger(readGroup) || readGroup <= 0) throw new Error('the record read group must be a group id above 0');
    // Yol normalleştirilmiş ve bağlantısız olmalıdır: sondaki ya da çift bölü lstat'a bağlantının hedefini okutur ve üst
    // klasör denetimi bağlantının yazılı yolunu yürür, hedefin üst klasörlerini değil.
    if (path.resolve(dir) !== dir) throw new Error('the record directory must be a normalised path (no trailing or double slash, no . or ..)');
    let real;
    try { real = fs.realpathSync(dir); } catch (e) { throw new Error('the record directory must already exist (set up by root with the read group; ' + (e.code || 'error') + ')'); }
    if (real !== dir) throw new Error('the record directory has a symbolic link in its path');
    let st;
    try { st = fs.lstatSync(dir); } catch (e) { throw new Error('the record directory must already exist (set up by root with the read group; ' + (e.code || 'error') + ')'); }
    // lstat: yalnızca üst klasörlerin denetimi için, testlerde değiştirilebilir.
    const bad = untrustedPath(dir, { uid: process.getuid(), lstat });
    if (bad) throw new Error('the record directory: ' + bad);
    if (st.uid !== process.getuid()) throw new Error('the record directory belongs to another user');
    if (st.gid !== readGroup) throw new Error('the record directory does not have the read group');
    if (!(st.mode & 0o2000)) throw new Error('the record directory must be setgid, so new files get the read group (chmod 2750)');
    if (st.mode & 0o027) throw new Error('the record directory must not be writable by its group or open to others (chmod 2750)');
    // Okuma grubu klasörü listeleyip dosyalarını açabilmeli; yoksa kayıt koşudan sonra okunamaz.
    if ((st.mode & 0o050) !== 0o050) throw new Error('the record directory must be readable and searchable by the read group (chmod 2750)');
    const acl = aclCheck(dir);
    if (acl) throw new Error(acl);
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(dir);
    if (!st.isDirectory()) throw new Error('the record path is not a directory');
    if (process.platform !== 'win32') {
      if (st.uid !== process.getuid()) throw new Error('the record directory belongs to another user');
      if (st.mode & 0o077) throw new Error('the record directory must not be accessible to group or others (chmod 700)');
    }
  }
  // Okuma grubuyla açılan dosya: bu hesabın sıradan, tek bağlı dosyası, grubu okuma grubu; grubunca ya da başkalarınca
  // yazılabiliyorsa (ACL maskesi dahil) reddedilir: kipi sessizce düzeltmek, dosyanın yazılabilir kaldığı izini silerdi.
  // Kip umask yüzünden ya da var olan dosyada 0640'tan dar olabilir; öyleyse 0640'a getirilir.
  // fstat: yazma yolunda io.fstatSync (testler değiştirebilir).
  const checkGroupFile = (fd, fstat = fs.fstatSync) => {
    const st = fstat(fd);
    if (!st.isFile() || st.uid !== process.getuid() || st.nlink !== 1) throw new Error('a record file is not a regular, singly linked file of this user');
    if (st.gid !== readGroup) throw new Error('a record file does not have the read group (is the directory setgid?)');
    if (st.mode & 0o022) throw new Error('a record file is writable by its group or by others');
    if ((st.mode & 0o7777) !== 0o640) fs.fchmodSync(fd, 0o640);
  };
  // Dosya adı çağıranın verdiği sandbox kimliğinden türer: güvenli karakterler değilse kimliğin özeti kullanılır.
  const fileFor = sandboxId => {
    const id = String(sandboxId || '');
    const name = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) ? id : 'id-' + crypto.createHash('sha256').update(id).digest('hex').slice(0, 32);
    return path.join(dir, name + '.jsonl');
  };
  // Bir işaret yazılamadıysa (geri alındı) o eksiklik hiçbir satırda yoktur: sonraki ilk işaret taşma satırı olur.
  let markerFailed = false;
  let seq = 0;
  // dosya -> yanıt satırı beklenen (kabul edilmiş) istek sayısı
  const pending = new Map();
  let pendingTotal = 0;
  // Klasördeki kayıt dosyaları ve toplam boyutları (servis başlarken bir kez sayılır, sonra yazdıkça güncellenir).
  const known = new Set();
  let total = 0;
  // Okuma grubuyla: var olan her kayıt ve işaret dosyası açılışta da denetlenir ve 0640'a getirilir (sonradan hiç
  // yazılmayacak bir dosya da okunabilsin); grubunca ya da başkalarınca yazılabilen bir dosya reddedilir.
  if (readGroup !== undefined) {
    for (const name of fs.readdirSync(dir)) {
      // .dropped: eski biçimli, kutu başına işaret dosyası (okuyucu hâlâ okur).
      if (!name.endsWith('.jsonl') && !name.endsWith('.dropped') && name !== MARKER_FILE) continue;
      let fd;
      try { fd = fs.openSync(path.join(dir, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) { throw new Error('a record file could not be opened (' + (e.code || 'error') + ')'); }
      try { checkGroupFile(fd); } finally { fs.closeSync(fd); }
    }
  }
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.jsonl')) continue;
    const f = path.join(dir, name);
    let s;
    try { s = fs.lstatSync(f); } catch { continue; }
    known.add(f);
    if (s.isFile()) total += s.size;
  }
  const markerFile = path.join(dir, MARKER_FILE);
  // Taşma yazılmış mı? Okuyucuyla aynı kural (guard-attach.cjs readRecord): taşma satırı, ya da bozuk ya da tanınmayan
  // bir satır, taşma sayılır ve yeni işaret yazılmaz (okuyucu o klasördeki her kaydı zaten eksik sayar). Dosya düz bir
  // dosya değilse, sınırı aşmışsa ya da okunamıyorsa servis başlamaz: yazıcı ile okuyucu ayrışmasın.
  let overflowed = false;
  let st2 = null;
  try { st2 = fs.lstatSync(markerFile); } catch (e) { if (e.code !== 'ENOENT') throw new Error('the marker file could not be read (' + e.code + ')'); }
  if (st2) {
    if (!st2.isFile() || st2.size > markerBytes) throw new Error('the marker file is not a regular file within its limit');
    // Boş işaret dosyası, ilk işareti yazılamamış (geri alınmış) bir dosyadır: okuyucu onu taşma sayar, yazıcı da.
    if (st2.size === 0) overflowed = true;
    for (const text of fs.readFileSync(markerFile, 'utf8').split('\n')) {
      if (!text) continue;
      let j = null;
      try { j = JSON.parse(text); } catch { /* bozuk satır */ }
      if (!j || j.kind !== 'dropped' || typeof j.file !== 'string') overflowed = true;
    }
  }
  // Testler yazma ve eşitleme çağrılarını değiştirebilsin diye ayrı tutulur.
  const io = { writeSync: fs.writeSync, fdatasyncSync: fs.fdatasyncSync, ftruncateSync: fs.ftruncateSync, fstatSync: fs.fstatSync,
    // Yeni oluşturulan dosyanın klasör girdisi de diske inmelidir; yoksa güç kesintisinde dosyanın kendisi kaybolabilir.
    // Windows'ta klasör açılıp eşitlenemez; orada bu adım atlanır.
    syncDir() {
      if (process.platform === 'win32') return;
      const dfd = fs.openSync(dir, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0));
      try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
    } };
  const fileMode = readGroup !== undefined ? 0o640 : 0o600;
  const open = file => {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0), fileMode);
    if (readGroup === undefined) return fd;
    try { checkGroupFile(fd, io.fstatSync); } catch (e) { fs.closeSync(fd); throw e; }
    return fd;
  };
  // Yarım kalan satırı geri alır. Windows'ta yalnızca ekleme izniyle (O_APPEND) açılan tanıtıcı dosyayı kısaltamaz;
  // kısaltma olmadıysa dosya yazma izniyle ayrıca açılıp kısaltılır. O da olmazsa hata fırlatır.
  const rollback = (fd, file, size) => {
    try { io.ftruncateSync(fd, size); if (fs.fstatSync(fd).size === size) return; } catch { /* ikinci yol aşağıda */ }
    const fd2 = fs.openSync(file, fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0));
    try { io.ftruncateSync(fd2, size); } finally { fs.closeSync(fd2); }
  };
  return {
    dir,
    fileFor,
    io,
    write(sandboxId, event) {
      const buf = Buffer.from(JSON.stringify({ t: new Date().toISOString(), n: ++seq, ...event }) + '\n', 'utf8');
      const isResponse = Boolean(event) && event.kind === 'response';
      const admits = Boolean(event) && event.kind === 'request' && event.decision === 'allow';
      if (buf.length > (isResponse ? responseLineBytes : MAX_LINE_BYTES)) throw Object.assign(new Error('record line too large'), { code: 'LINE_TOO_LARGE' });
      const file = fileFor(sandboxId);
      const waiting = pending.get(file) || 0;
      const full = what => Object.assign(new Error(what), { code: 'RECORD_FULL' });
      // Yanıt satırının yeri istek kabul edilirken ayrılmıştır. Yalnızca yeri ayrılmış bir yanıt (dosyasında bekleyen bir
      // istek var) o yeri kullanır; öteki satırlar, karşılığı olmayan yanıtlar dahil, bekleyen bütün yanıtların yerini bırakır.
      const reserved = isResponse && waiting > 0;
      const totalLimit = reserved ? maxTotalBytes : maxTotalBytes - (pendingTotal + (admits ? 1 : 0)) * responseLineBytes;
      if (total + buf.length > totalLimit) throw full('record directory is full');
      if (!known.has(file)) {
        if (known.size >= maxFiles) throw full('record directory has too many files');
        // Yeni dosyaya sığmayacak satır dosyayı hiç açmaz: boş bir dosya dosya sayısından yer tutmasın.
        if (buf.length > (isResponse ? maxFileBytes : maxFileBytes - (admits ? 1 : 0) * responseLineBytes)) throw full('record file is full');
      }
      // O_NOFOLLOW: kayıt klasörüne konmuş bir bağlantının hedefine yazılmaz.
      const fd = open(file);
      known.add(file);
      try {
        const before = fs.fstatSync(fd).size;
        const limit = isResponse ? maxFileBytes : maxFileBytes - (waiting + (admits ? 1 : 0)) * responseLineBytes;
        if (before + buf.length > limit) throw full('record file is full');
        // writeSync istenenden az bayt yazabilir (disk dolarken): satırın tamamı yazılmadıkça başarı sayılmaz. Yarım
        // kalan satır geri alınır ki sonraki satır ona yapışmasın.
        try {
          for (let off = 0; off < buf.length;) {
            const n = io.writeSync(fd, buf, off, buf.length - off);
            if (!(n > 0)) throw new Error('short write');
            off += n;
          }
          // Satır diske inmeden istek geçmez.
          io.fdatasyncSync(fd);
          if (before === 0) io.syncDir();
        } catch (e) {
          try { rollback(fd, file, before); } catch { /* geri alınamadı: hata yine çağırana gider */ }
          // Geri alınamayan baytlar diskte kalır: toplam sayaç onları da saysın.
          try { total += Math.max(0, fs.fstatSync(fd).size - before); } catch { /* sayılamadı */ }
          throw e;
        }
      } finally { fs.closeSync(fd); }
      total += buf.length;
      if (admits) { pending.set(file, waiting + 1); pendingTotal++; }
      else if (isResponse && waiting > 0) { if (waiting > 1) pending.set(file, waiting - 1); else pending.delete(file); pendingTotal--; }
    },
    // Bir satır yazılamadığında (dosya ya da klasör dolu, disk hatası) bunu kalıcı olarak söyleyen işaret: klasörün
    // ortak işaret dosyasına (dropped.log) kutunun kayıt dosyasının adıyla bir satır. Koşunun kaydının eksik olduğu
    // buradan anlaşılır. Dosya dolmak üzereyken bir kez taşma satırı yazılır ve sonrası sessizce atlanır (eksiklik
    // taşmadan okunur). Kendisi de yazılamazsa hata fırlatır.
    noteDropped(sandboxId, what) {
      if (overflowed) return;
      const name = path.basename(fileFor(sandboxId), '.jsonl');
      const line = JSON.stringify({ t: new Date().toISOString(), kind: 'dropped', file: name, what: String(what || '').replace(/[^a-z_]/g, '').slice(0, 40) }) + '\n';
      // Açılamayan ya da boyutu okunamayan işaret dosyası da yazılamamış bir işarettir.
      let fd, size;
      try { fd = open(markerFile); size = fs.fstatSync(fd).size; } catch (e) {
        markerFailed = true;
        if (fd !== undefined) fs.closeSync(fd);
        throw e;
      }
      try {
        const last = markerFailed || size + Buffer.byteLength(line) > markerBytes - OVERFLOW_RESERVE;
        const buf = Buffer.from(last ? JSON.stringify({ t: new Date().toISOString(), kind: 'overflow' }) + '\n' : line, 'utf8');
        // Satır ya bütünüyle yazılır ya hiç: yarım kalan satır geri alınır (write() gibi). Taşma durumu ancak taşma satırı
        // diske indikten sonra tutulur; yazılamazsa sonraki çağrı yeniden dener.
        try {
          for (let off = 0; off < buf.length;) {
            const n = io.writeSync(fd, buf, off, buf.length - off);
            if (!(n > 0)) throw new Error('short write');
            off += n;
          }
          io.fdatasyncSync(fd);
          if (size === 0) io.syncDir();
        } catch (e) {
          try { rollback(fd, markerFile, size); } catch { /* geri alınamadı: okuyucu yarım satırı taşma sayar */ }
          markerFailed = true;
          throw e;
        }
        if (last) overflowed = true;
      } finally { fs.closeSync(fd); }
    },
  };
}

module.exports = { openRecord, MAX_LINE_BYTES, MAX_FILE_BYTES, RESPONSE_LINE_BYTES, MAX_TOTAL_BYTES, MAX_FILES, MARKER_FILE, MARKER_BYTES };
