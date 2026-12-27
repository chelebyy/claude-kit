'use strict';
// İstek kaydının yazıcısı. Sandbox başına bir JSONL dosyası; her satır tek bir olaydır ve yalnızca çıkarılmış
// alanları taşır: gövde, başlık değeri (kuralda adı yazılı olanlar dışında) ve kimlik bilgisi kayda girmez.
// Klasör 0700, dosyalar 0600 olmalı ve bu sürecin kullanıcısına ait olmalıdır (POSIX); değilse servis başlamaz.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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
const MAX_MARKER_BYTES = 64 * 1024;

function openRecord(dir, { maxFileBytes = MAX_FILE_BYTES, responseLineBytes = RESPONSE_LINE_BYTES } = {}) {
  if (!(responseLineBytes > 0 && responseLineBytes < maxFileBytes)) throw new Error('the response line limit must be smaller than the file limit');
  if (!path.isAbsolute(dir)) throw new Error('the record directory must be an absolute path');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) throw new Error('the record path is not a directory');
  if (process.platform !== 'win32') {
    if (st.uid !== process.getuid()) throw new Error('the record directory belongs to another user');
    if (st.mode & 0o077) throw new Error('the record directory must not be accessible to group or others (chmod 700)');
  }
  // Dosya adı çağıranın verdiği sandbox kimliğinden türer: güvenli karakterler değilse kimliğin özeti kullanılır.
  const fileFor = sandboxId => {
    const id = String(sandboxId || '');
    const name = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) ? id : 'id-' + crypto.createHash('sha256').update(id).digest('hex').slice(0, 32);
    return path.join(dir, name + '.jsonl');
  };
  let seq = 0;
  // dosya -> yanıt satırı beklenen (kabul edilmiş) istek sayısı
  const pending = new Map();
  // Testler yazma ve eşitleme çağrılarını değiştirebilsin diye ayrı tutulur.
  const io = { writeSync: fs.writeSync, fdatasyncSync: fs.fdatasyncSync, ftruncateSync: fs.ftruncateSync,
    // Yeni oluşturulan dosyanın klasör girdisi de diske inmelidir; yoksa güç kesintisinde dosyanın kendisi kaybolabilir.
    // Windows'ta klasör açılıp eşitlenemez; orada bu adım atlanır.
    syncDir() {
      if (process.platform === 'win32') return;
      const dfd = fs.openSync(dir, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0));
      try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
    } };
  const open = file => fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0), 0o600);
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
      // O_NOFOLLOW: kayıt klasörüne konmuş bir bağlantının hedefine yazılmaz.
      const fd = open(file);
      try {
        const before = fs.fstatSync(fd).size;
        const limit = isResponse ? maxFileBytes : maxFileBytes - (waiting + (admits ? 1 : 0)) * responseLineBytes;
        if (before + buf.length > limit) throw Object.assign(new Error('record file is full'), { code: 'RECORD_FULL' });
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
          throw e;
        }
      } finally { fs.closeSync(fd); }
      if (admits) pending.set(file, waiting + 1);
      else if (isResponse && waiting > 1) pending.set(file, waiting - 1);
      else if (isResponse) pending.delete(file);
    },
    // Bir satır yazılamadığında (dosya dolu, disk hatası) bunu kalıcı olarak söyleyen küçük işaret dosyası:
    // <sandbox>.dropped. Koşunun kaydının eksik olduğu buradan anlaşılır. Kendisi de yazılamazsa hata fırlatır.
    noteDropped(sandboxId, what) {
      const file = fileFor(sandboxId).replace(/\.jsonl$/, '.dropped');
      const fd = open(file);
      try {
        const size = fs.fstatSync(fd).size;
        if (size >= MAX_MARKER_BYTES) return;
        fs.writeSync(fd, JSON.stringify({ t: new Date().toISOString(), kind: 'dropped', what: String(what || '').replace(/[^a-z_]/g, '').slice(0, 40) }) + '\n');
        io.fdatasyncSync(fd);
        if (size === 0) io.syncDir();
      } finally { fs.closeSync(fd); }
    },
  };
}

module.exports = { openRecord, MAX_LINE_BYTES, MAX_FILE_BYTES, RESPONSE_LINE_BYTES };
