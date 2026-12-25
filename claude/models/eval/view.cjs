#!/usr/bin/env node
'use strict';
// Salt okunur sonuç görüntüleyici: bir sonuç kökündeki koşu klasörlerinin summary.json dosyalarını tarayıcıda gösterir.
//
//   node claude/models/eval/view.cjs --results <sonuç kökü> [--port <n>]
//
// Ne yapar: yalnızca 127.0.0.1'i dinler; iki sayfa sunar (koşu listesi ve tek bir koşunun deneme tablosu).
// Ne yapmaz: hiçbir şey yazmaz, hiçbir şey çalıştırmaz, koşu başlatmaz; summary.json dışında hiçbir dosyayı okumaz
// (model cevapları, kör anahtarlar, görev dosyaları, tur günlüğü sunulmaz).
//
// Tehdit modeli: sonuç klasörlerinin içeriği güvenilmeyen girdidir (aday modelin metnini taşır; yazarı güvenilmeyen
// bir görev setinin yanında durabilir). Bu yüzden:
// - Özetten yalnızca aşağıda sayılan alanlar gösterilir; her değer türüne göre denetlenir, kısaltılır ve kaçışlanır.
// - Sayfalarda betik yoktur; Content-Security-Policy hiçbir kaynağa izin vermez (yalnızca bu dosyadaki sabit stil).
// - Bağlantılar izlenmez: koşu klasörü gerçek bir klasör, summary.json tek adlı düz bir dosya olmalıdır; dosya
//   beklemeyen ve bağlantı izlemeyen bir açışla açılır, açılan tanıtıcı yeniden denetlenir, boyut sınırlıdır.
// - İstek yolu çözümlenmez: yalnızca "/" ve "/run/<ad>" (ad sabit bir harf kümesinden) kabul edilir.
// - Host başlığı 127.0.0.1:<port> ya da localhost:<port> olmalıdır (başka bir alan adını bu adrese çeviren bir
//   sayfa sonuçları okuyamasın); yalnızca GET kabul edilir.
// - Yanıtlar ve hata metinleri yerel yol taşımaz.
// Sınır: denetim dosya düzeyindedir. Sonuç kökünün kendisini ya da üst klasörlerini başkası yazabiliyorsa klasör
// düzeyindeki değiştirmelere karşı koruma yoktur; sonuç kökünü yalnızca kendi hesabının yazabildiği bir yerde tut.
// Görev yazarının özel kökünün (~/model-eval-private) altındaki bir sonuç kökü reddedilir.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;   // koşu klasörü adı; "." ve ".." ile başlayamaz, ayırıcı içeremez
const SUMMARY_MAX = 16 * 1024 * 1024;      // tek bir summary.json
const REQUEST_BUDGET = 64 * 1024 * 1024;   // bir istekte okunan toplam bayt
const SCAN_MAX = 10000;                    // sonuç kökünde bakılan girdi sayısı
const RUNS_MAX = 500;                      // listede gösterilen koşu sayısı
const ROWS_MAX = 5000;                     // bir koşuda gösterilen deneme sayısı
const TEXT_MAX = 200;                      // gösterilen tek bir metnin uzunluğu
const URL_MAX = 300;
const PRIVATE_DIR = 'model-eval-private';  // görev yazarının özel kökü (run.cjs: PRIVATE_AUTHOR_DIR)
// Bir deneme satırında gösterilen işaretler (run.cjs'in yazdığı alanlar): değeri tam olarak true olanların adı,
// değeri tam olarak false olan iki kural alanının sabit açıklaması. Başka hiçbir alan gösterilmez.
const FLAGS = ['timedOut', 'timedOutTwice', 'noFinalMessage', 'noFinalMessageTwice', 'errorAfterModelTwice', 'checkTimedOut', 'workDirFailed', 'cyberBlocked', 'linksLeft'];
const BROKEN = { protectedOk: 'korunan dosya değişti', readOnlyOk: 'salt okunur görevde dosya değişti' };

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Güvenilmeyen metin: yalnızca dize; denetim karakterleri ve yön değiştiren karakterler gösterilmez; kısaltılır; kaçışlanır.
function text(v) {
  if (typeof v !== 'string' || v === '') return '—';
  const clean = v.slice(0, TEXT_MAX + 1).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '\ufffd');
  return esc(clean.length > TEXT_MAX ? `${clean.slice(0, TEXT_MAX)}…` : clean);
}
const count = v => (Number.isSafeInteger(v) && v >= 0 ? String(v) : '—');
const amount = (v, digits) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e12 ? v.toFixed(digits) : '—');
const verdict = v => (v === true ? '<span class="ok">geçti</span>' : v === false ? '<span class="no">kaldı</span>' : v === null ? '<span class="na">ölçülmedi</span>' : '—');

// Sonuç kökü görev yazarının özel kökünün içinde mi? (run.cjs untrustedTaskSet ile aynı kural.)
function insidePrivate(root, home = os.homedir()) {
  const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const r = path.relative(real(path.join(home, PRIVATE_DIR)), real(root));
  const up = r === '..' || r.startsWith('..' + path.sep) || r.startsWith('../');
  return r === '' || (!up && !path.isAbsolute(r));
}

// Sonuç kökünün doğrudan altındaki gerçek klasörler (bağlantılar klasör sayılmaz), yeniden eskiye.
function listRuns(root) {
  const names = [];
  let more = false, seen = 0;
  const dir = fs.opendirSync(root);
  try {
    for (let d = dir.readSync(); d; d = dir.readSync()) {
      if (++seen > SCAN_MAX) { more = true; break; }
      if (d.isDirectory() && NAME_RE.test(d.name)) names.push(d.name);
    }
  } finally { dir.closeSync(); }
  names.sort().reverse();
  return { names: names.slice(0, RUNS_MAX), more: more || names.length > RUNS_MAX };
}

// <kök>/<ad>/summary.json. Dönen: { summary } | { missing: true } | { problem }. budget.left okunan baytla azalır.
function readSummary(root, name, budget) {
  const C = fs.constants;
  const dir = path.join(root, name), file = path.join(dir, 'summary.json');
  let fd;
  try {
    let dst;
    try { dst = fs.lstatSync(dir); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { missing: true }; throw e; }
    if (!dst.isDirectory()) return { problem: 'koşu klasörü gerçek bir klasör değil' };
    let st;
    try { st = fs.lstatSync(file, { bigint: true }); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { missing: true }; throw e; }
    const plain = s => s.isFile() && s.nlink === 1n;
    if (!plain(st)) return { problem: 'summary.json tek adlı düz bir dosya değil' };
    if (st.size > BigInt(SUMMARY_MAX)) return { problem: 'summary.json çok büyük' };
    if (st.size > BigInt(budget.left)) return { problem: 'bu istekte okunabilecek veri sınırı doldu' };
    fd = fs.openSync(file, C.O_RDONLY | (C.O_NOFOLLOW || 0) | (C.O_NONBLOCK || 0));
    const fst = fs.fstatSync(fd, { bigint: true });
    // Açılan dosya lstat'ın gördüğü dosya olmalı (araya konan bir bağlantı ya da başka dosya okunmaz). Windows'ta
    // yol ve tanıtıcı için bildirilen aygıt numarası sürüme göre değişebildiğinden orada yalnızca dosya numarasına bakılır.
    if (!plain(fst) || fst.ino !== st.ino || (process.platform !== 'win32' && fst.dev !== st.dev)) return { problem: 'summary.json tek adlı düz bir dosya değil' };
    if (fst.size > BigInt(SUMMARY_MAX)) return { problem: 'summary.json çok büyük' };
    if (fst.size > BigInt(budget.left)) return { problem: 'bu istekte okunabilecek veri sınırı doldu' };
    const size = Number(fst.size), buf = Buffer.alloc(size);
    let got = 0;
    while (got < size) {
      const n = fs.readSync(fd, buf, got, size - got, got);
      if (n === 0) break;
      got += n;
    }
    budget.left -= got;
    const parsed = JSON.parse(buf.subarray(0, got).toString('utf8'));
    if (!isObject(parsed) || !Array.isArray(parsed.tasks)) return { problem: 'summary.json beklenen biçimde değil' };
    return { summary: parsed };
  } catch (e) {
    if (e instanceof SyntaxError) return { problem: 'summary.json geçerli JSON değil' };
    return { problem: `summary.json okunamadı (${typeof e.code === 'string' && /^[A-Z0-9_]{1,30}$/.test(e.code) ? e.code : 'hata'})` };
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* kapatılamadı: yapılacak bir şey yok */ } }
  }
}

// Sayfalar. STYLE sabittir; özeti Content-Security-Policy'ye yazılır, başka hiçbir stil ya da betik çalışmaz.
const STYLE = 'body{font:14px/1.45 system-ui,sans-serif;margin:1.5rem;color:#1b1f24;background:#fff}'
  + 'h1{font-size:1.2rem}table{border-collapse:collapse;margin:.75rem 0}th,td{border:1px solid #c9d1d9;padding:.25rem .55rem;text-align:left;vertical-align:top}'
  + 'th{background:#f3f5f7}td.n{text-align:right;font-variant-numeric:tabular-nums}.ok{color:#116329}.no{color:#a40e26}.na{color:#7d4e00}'
  + '.note{color:#57606a}dl{display:grid;grid-template-columns:max-content 1fr;gap:.15rem 1rem}dt{color:#57606a}dd{margin:0}';
const STYLE_HASH = crypto.createHash('sha256').update(STYLE).digest('base64');
const CSP = `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const page = (title, body) => `<!doctype html>\n<html lang="tr"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${STYLE}</style></head><body>\n${body}\n</body></html>\n`;

function indexPage(root) {
  const budget = { left: REQUEST_BUDGET };
  const { names, more } = listRuns(root);
  const rows = [];
  for (const name of names) {
    const r = readSummary(root, name, budget);
    if (r.missing) continue;   // özeti olmayan klasör bir koşu klasörü değildir
    const link = `<a href="/run/${esc(name)}">${esc(name)}</a>`;
    if (r.problem) { rows.push(`<tr><td>${link}</td><td colspan="6" class="note">${esc(r.problem)}</td></tr>`); continue; }
    const s = r.summary;
    rows.push(`<tr><td>${link}</td><td>${text(s.model)}</td><td>${text(s.effort)}</td><td>${text(s.tier)}</td><td>${text(s.date)}</td>`
      + `<td class="n">${count(s.passed)} / ${count(s.total)}</td><td class="n">${count(s.notMeasured)}</td></tr>`);
  }
  const body = ['<h1>Ölçüm sonuçları</h1>',
    '<p class="note">Salt okunur. Değerler koşu klasörlerindeki summary.json dosyalarından okunur; güvenilmeyen metindir.</p>',
    rows.length
      ? `<table><thead><tr><th>Koşu</th><th>Model</th><th>Efor</th><th>Katman</th><th>Gün</th><th>Geçen / toplam</th><th>Ölçülmeyen</th></tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table>`
      : '<p>Bu sonuç kökünde koşu klasörü yok.</p>',
    more ? `<p class="note">Liste kısaltıldı: en çok ${RUNS_MAX} koşu gösterilir.</p>` : ''];
  return page('Ölçüm sonuçları', body.join('\n'));
}

function runPage(root, name) {
  const r = readSummary(root, name, { left: REQUEST_BUDGET });
  if (r.missing) return null;
  const back = '<p><a href="/">← Koşu listesi</a></p>';
  if (r.problem) return page(name, `${back}\n<h1>${esc(name)}</h1>\n<p class="note">${esc(r.problem)}</p>`);
  const s = r.summary;
  const env = isObject(s.environment) ? s.environment : {};
  const runner = isObject(env.runner) ? env.runner : {};
  const head = [['Model', text(s.model)], ['Efor', text(s.effort)], ['Katman', text(s.tier)], ['Erişim programı', text(s.cyberAccessProgram)],
    ['Gün', text(s.date)], ['Tekrar', count(s.repeats)], ['Bölüm', text(s.split)], ['Arka uç', text(env.backend)],
    ['Çalıştırıcı commit', text(typeof runner.commit === 'string' ? runner.commit.slice(0, 12) : null)],
    ['Geçen / toplam', `${count(s.passed)} / ${count(s.total)}`], ['Ölçülmeyen', count(s.notMeasured)]];
  const rows = [];
  for (const t of s.tasks.slice(0, ROWS_MAX)) {
    if (!isObject(t)) { rows.push('<tr><td colspan="8" class="note">satır beklenen biçimde değil</td></tr>'); continue; }
    const u = isObject(t.usage) ? t.usage : {};
    const flags = [...FLAGS.filter(k => t[k] === true), ...Object.keys(BROKEN).filter(k => t[k] === false).map(k => BROKEN[k])];
    rows.push(`<tr><td>${text(t.id)}</td><td class="n">${t.run === undefined ? '1' : count(t.run)}</td><td>${text(t.kind)}</td><td>${verdict(t.pass)}</td>`
      + `<td class="n">${amount(typeof t.durationMs === 'number' ? t.durationMs / 1000 : null, 1)}</td><td class="n">${count(u.output_tokens)}</td>`
      + `<td class="n">${amount(u.cost_usd, 4)}</td><td>${flags.length ? esc(flags.join(', ')) : ''}</td></tr>`);
  }
  const body = [back, `<h1>${esc(name)}</h1>`,
    `<dl>${head.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`,
    `<table><thead><tr><th>Görev</th><th>Tekrar</th><th>Tür</th><th>Sonuç</th><th>Süre (sn)</th><th>Çıktı token</th><th>Maliyet (USD)</th><th>İşaretler</th></tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table>`,
    s.tasks.length > ROWS_MAX ? `<p class="note">Tablo kısaltıldı: ${ROWS_MAX} deneme gösteriliyor.</p>` : ''];
  return page(name, body.join('\n'));
}

function send(res, status, body, extra = {}) {
  const data = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'Content-Type': status === 200 ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
    'Content-Length': data.length,
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(data);
}

// root: sonuç kökünün gerçek yolu. Sunucu döner; dinlemeyi çağıran başlatır (yalnızca 127.0.0.1'de: listen()).
function createServer(root) {
  const server = http.createServer({ maxHeaderSize: 8192 }, (req, res) => {
    try {
      req.resume();   // gövde okunmaz
      const port = server.address().port;
      if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) return send(res, 403, 'Host başlığı kabul edilmedi\n');
      if (req.method !== 'GET') return send(res, 405, 'yalnızca GET\n', { Allow: 'GET' });
      const url = typeof req.url === 'string' && req.url.length <= URL_MAX ? req.url : '';
      let html = null;
      if (url === '/') html = indexPage(root);
      else if (url.startsWith('/run/') && NAME_RE.test(url.slice(5))) html = runPage(root, url.slice(5));
      if (html === null) return send(res, 404, 'bulunamadı\n');
      return send(res, 200, html);
    } catch {
      // Hata metni yerel yol taşıyabilir; yanıta yazılmaz.
      try { return send(res, 500, 'sonuç kökü okunamadı\n'); } catch { res.destroy(); }
    }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 10000;
  server.keepAliveTimeout = 2000;
  server.maxConnections = 32;
  return server;
}
const listen = (server, port) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen({ port, host: '127.0.0.1', exclusive: true }, () => { server.removeListener('error', reject); resolve(server.address().port); });
});

function parseArgs(argv) {
  const a = { results: null, port: 0 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k !== '--results' && k !== '--port') throw new Error(`bilinmeyen argüman: ${k}`);
    if (v === undefined || v.startsWith('--')) throw new Error(`${k} bir değer ister`);
    if (k === '--results') a.results = v;
    else {
      if (!/^\d{1,5}$/.test(v) || Number(v) > 65535) throw new Error('--port 0 ile 65535 arasında bir tam sayı olmalı');
      a.port = Number(v);
    }
    i++;
  }
  if (!a.results) throw new Error('kullanım: node view.cjs --results <sonuç kökü> [--port <n>]');
  return a;
}

// Sonuç kökünün gerçek yolu; klasör değilse ya da görev yazarının özel kökündeyse hata.
function resolveRoot(results, home = os.homedir()) {
  let root;
  try { root = fs.realpathSync.native(results); if (!fs.statSync(root).isDirectory()) root = null; } catch { root = null; }
  if (root === null) throw new Error('--results var olan bir klasör olmalı');
  if (insidePrivate(root, home)) throw new Error(`--results görev yazarının özel kökünün (~/${PRIVATE_DIR}) altında olamaz; o setlerin sonuçları bu ekranda sunulmaz`);
  return root;
}

async function main(argv) {
  const a = parseArgs(argv);
  const server = createServer(resolveRoot(a.results));
  const port = await listen(server, a.port);
  console.log(`Sonuç görüntüleyici: http://127.0.0.1:${port}/  (salt okunur; durdurmak için Ctrl+C)`);
  return server;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(e => { console.error(`view: ${e.message}`); process.exit(1); });
}

module.exports = { createServer, listen, main, parseArgs, resolveRoot, insidePrivate, listRuns, readSummary, indexPage, runPage, text, esc,
  CSP, NAME_RE, SUMMARY_MAX, REQUEST_BUDGET, RUNS_MAX, ROWS_MAX, TEXT_MAX, FLAGS, BROKEN };
