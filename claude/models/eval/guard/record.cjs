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

function openRecord(dir, { maxFileBytes = MAX_FILE_BYTES } = {}) {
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
  // Testler yazma ve eşitleme çağrılarını değiştirebilsin diye ayrı tutulur.
  const io = { writeSync: fs.writeSync, fdatasyncSync: fs.fdatasyncSync };
  return {
    dir,
    fileFor,
    io,
    write(sandboxId, event) {
      const buf = Buffer.from(JSON.stringify({ t: new Date().toISOString(), n: ++seq, ...event }) + '\n', 'utf8');
      if (buf.length > MAX_LINE_BYTES) throw Object.assign(new Error('record line too large'), { code: 'LINE_TOO_LARGE' });
      const file = fileFor(sandboxId);
      // O_NOFOLLOW: kayıt klasörüne konmuş bir bağlantının hedefine yazılmaz.
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0), 0o600);
      try {
        const before = fs.fstatSync(fd).size;
        if (before + buf.length > maxFileBytes) throw Object.assign(new Error('record file is full'), { code: 'RECORD_FULL' });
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
        } catch (e) {
          try { fs.ftruncateSync(fd, before); } catch { /* geri alınamadı: hata yine çağırana gider */ }
          throw e;
        }
      } finally { fs.closeSync(fd); }
    },
  };
}

module.exports = { openRecord, MAX_LINE_BYTES, MAX_FILE_BYTES };
