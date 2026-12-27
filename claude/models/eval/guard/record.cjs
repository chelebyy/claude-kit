'use strict';
// İstek kaydının yazıcısı. Sandbox başına bir JSONL dosyası; her satır tek bir olaydır ve yalnızca çıkarılmış
// alanları taşır: gövde, başlık değeri (kuralda adı yazılı olanlar dışında) ve kimlik bilgisi kayda girmez.
// Klasör 0700, dosyalar 0600 olmalı ve bu sürecin kullanıcısına ait olmalıdır (POSIX); değilse servis başlamaz.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_LINE_BYTES = 256 * 1024;

function openRecord(dir) {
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
  return {
    dir,
    fileFor,
    write(sandboxId, event) {
      const line = JSON.stringify({ t: new Date().toISOString(), n: ++seq, ...event }) + '\n';
      if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new Error('record line too large');
      const file = fileFor(sandboxId);
      // O_NOFOLLOW: kayıt klasörüne konmuş bir bağlantının hedefine yazılmaz.
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0), 0o600);
      try { fs.writeSync(fd, line); } finally { fs.closeSync(fd); }
    },
  };
}

module.exports = { openRecord, MAX_LINE_BYTES };
