'use strict';
// Sabitlenmiş kurallar: servis açılışta, kendi hesabının koruduğu bir klasördeki kural dosyalarını bir kez okur ve
// politikadan gelen kuralı yalnızca özeti bu dosyalardan birinin özetiyse kabul eder (service.cjs, --rules-dir).
// Her dosya doldurulmuş bir kuraldır ve adı o kuralın özetidir: <specDigest>.json (rules.cjs, specDigest). Ad içerikle
// yeniden sınanır. Dosyaları çalıştırıcı üretir (guard-attach.cjs pinEntry, round.cjs --guard-pins) ve kullanıcı
// yetkili bir komutla klasöre koyar.
//
// Klasör ve her üst klasörü bağlantı olmayan birer klasördür, kök ya da servisin hesabına aittir ve grup ya da
// başkaları yazamaz (ACL'de grup bitleri maskedir: adı verilmiş bir kullanıcıya verilen yazma izni de grup yazma biti
// olarak görünür). Her dosya bağlantı olmayan, tek bağlı (nlink 1), kök ya da servisin hesabına ait ve grup ya da
// başkalarınca yazılamayan sıradan bir dosyadır; dosya O_NOFOLLOW ile açılır ve denetim açılan dosya üzerinde yapılır.
// Klasörde başka bir ad, boş bir klasör ya da sınırı aşan bir dosya varsa servis başlamaz.
const fs = require('node:fs');
const path = require('node:path');
const { specProblem, compile, specDigest } = require('./rules.cjs');

const PIN_NAME = /^([0-9a-f]{64})\.json$/;
const PINS_MAX = 64;
const PIN_FILE_MAX = 256 * 1024;

// Yolun kendisi ve bütün üst klasörleri için: güvenilir değilse nedeni (yol taşımaz), güvenilirse null.
// uid: servisin hesabı. lstat: testler için değiştirilebilir.
function untrustedPath(dir, { uid, lstat = fs.lstatSync }) {
  let p = dir;
  for (;;) {
    let st;
    try { st = lstat(p); } catch (e) { return 'a folder on the path could not be read (' + (e.code || 'error') + ')'; }
    if (st.isSymbolicLink()) return 'a folder on the path is a symbolic link';
    if (!st.isDirectory()) return 'a path component is not a folder';
    if (st.uid !== 0 && st.uid !== uid) return 'a folder on the path belongs to another account';
    if (st.mode & 0o022) return 'a folder on the path is writable by its group or by others';
    const up = path.dirname(p);
    if (up === p) return null;
    p = up;
  }
}

// Dönen: Map(özet -> { spec, rules }). Hata iletileri dosya içeriği taşımaz.
function loadPins(dir, { uid = typeof process.getuid === 'function' ? process.getuid() : -1, lstat } = {}) {
  if (process.platform === 'win32') throw new Error('pinned rules need a POSIX system');
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || path.resolve(dir) !== dir) throw new Error('--rules-dir must be an absolute, normalised path');
  const bad = untrustedPath(dir, { uid, lstat });
  if (bad) throw new Error('--rules-dir: ' + bad);
  const names = fs.readdirSync(dir).sort();
  if (!names.length) throw new Error('--rules-dir: the folder holds no pinned rule');
  if (names.length > PINS_MAX) throw new Error('--rules-dir: more than ' + PINS_MAX + ' entries');
  const pins = new Map();
  for (const name of names) {
    const m = PIN_NAME.exec(name);
    if (!m) throw new Error('--rules-dir: an entry is not named <digest>.json');
    let fd;
    // O_NONBLOCK: adı uyan bir FIFO açılışı bekletmesin (fstat onu sıradan dosya değil diye reddeder).
    try { fd = fs.openSync(path.join(dir, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK || 0)); } catch (e) { throw new Error('--rules-dir: ' + name + ' could not be opened (' + (e.code || 'error') + ')'); }
    let raw;
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1) throw new Error(name + ' is not a regular, singly linked file');
      if (st.uid !== 0 && st.uid !== uid) throw new Error(name + ' belongs to another account');
      if (st.mode & 0o022) throw new Error(name + ' is writable by its group or by others');
      if (st.size > PIN_FILE_MAX) throw new Error(name + ' is larger than ' + PIN_FILE_MAX + ' bytes');
      raw = Buffer.alloc(st.size);
      for (let off = 0; off < raw.length;) {
        const n = fs.readSync(fd, raw, off, raw.length - off, off);
        if (!(n > 0)) throw new Error(name + ' changed while it was read');
        off += n;
      }
    } catch (e) { throw new Error('--rules-dir: ' + e.message); } finally { fs.closeSync(fd); }
    let spec;
    try { spec = JSON.parse(raw.toString('utf8')); } catch { throw new Error('--rules-dir: ' + name + ' is not valid JSON'); }
    if (specDigest(spec) !== m[1]) throw new Error('--rules-dir: ' + name + ' does not hold the rule its name names');
    const problem = specProblem(spec);
    if (problem) throw new Error('--rules-dir: ' + name + ' is not a valid rule');
    pins.set(m[1], { spec, rules: compile(spec) });
  }
  return pins;
}

module.exports = { loadPins, untrustedPath, PIN_NAME, PINS_MAX, PIN_FILE_MAX };
