#!/usr/bin/env node
'use strict';
// Salt okunur sonuç görüntüleyici: bir sonuç kökündeki koşu klasörlerinin summary.json dosyalarını tarayıcıda gösterir.
//
//   node claude/models/eval/view.cjs --results <sonuç kökü> [--port <n>]
//
// Ne yapar: yalnızca 127.0.0.1'i dinler; iki sayfa sunar (koşu listesi ve tek bir koşunun deneme tablosu). Adres her
// başlatmada değişen rastgele bir anahtar taşır (http://127.0.0.1:<port>/<anahtar>/); anahtarsız istek hiçbir dosyaya
// dokunmadan reddedilir.
// Ne yapmaz: hiçbir şey yazmaz, hiçbir şey çalıştırmaz, koşu başlatmaz; summary.json dışında hiçbir dosyayı okumaz
// (model cevapları, kör anahtarlar, görev dosyaları, tur günlüğü sunulmaz).
//
// Tehdit modeli: sonuç klasörlerinin içeriği güvenilmeyen girdidir (aday modelin metnini taşır; yazarı güvenilmeyen
// bir görev setinin yanında durabilir). Bu yüzden:
// - Özetten yalnızca aşağıda sayılan alanlar gösterilir; her değer türüne göre denetlenir, kısaltılır ve kaçışlanır.
//   Gösterilen bir alanın değeri olduğu gibi (kaçışlanarak) gösterilir: özet o alana bir yol yazdıysa o da görünür.
// - Sayfalarda betik yoktur; Content-Security-Policy hiçbir kaynağa izin vermez (yalnızca bu dosyadaki sabit stil).
// - Bağlantılar izlenmez: koşu klasörü gerçek bir klasör, summary.json tek adlı düz bir dosya olmalıdır; açılan
//   tanıtıcı yeniden denetlenir (lstat'ın gördüğü dosyanın aynısı), boyut sınırlıdır. POSIX'te dosya ayrıca bağlantı
//   izlemeyen ve beklemeyen bir açışla açılır; Windows'ta bu açış bayrakları yoktur, koruma açıştan önceki ve sonraki
//   denetimdir.
// - İstek yolu çözümlenmez: yalnızca "/<anahtar>/" ve "/<anahtar>/run/<ad>" (ad sabit bir harf kümesinden) kabul edilir.
// - Host başlığı tek olmalı ve 127.0.0.1:<port> ya da localhost:<port> olmalıdır (başka bir alan adını bu adrese
//   çeviren bir sayfa sonuçları okuyamasın); yalnızca GET kabul edilir.
// - Anahtar: adresi bilmeyen yerel bir süreç ya da tarayıcıda açık başka bir sayfa sonuçları okuyamaz ve sunucuya
//   dosya okutamaz. Anahtar yalnızca başlangıçta yazılan adrestedir.
// - Her bağlantı kabul edildikten en çok 30 saniye sonra kapatılır (yavaş gönderen ya da yanıtı okumayan istemci
//   bağlantı yuvasını tutamaz).
// - Görüntüleyicinin kendi yanıtları ve hata metinleri yerel yol taşımaz.
// Sınır: sonuç ağacının tamamı (kök, üst klasörleri ve koşu klasörleri) yalnızca kendi hesabının yazabildiği bir yerde
// olmalıdır. Başkası yazabiliyorsa klasör düzeyindeki değiştirmelere karşı koruma yoktur; Windows'ta bir koşu
// klasörünü yazabilen biri, denetim ile açış arasında summary.json'u değiştirerek açışı başka bir hedefe yöneltebilir.
// Görev yazarının özel kökü (~/model-eval-private): onun altındaki ya da onu içeren bir sonuç kökü reddedilir.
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
const TOKEN_RE = /^[0-9a-f]{32}$/;          // adresteki anahtar: 16 rastgele bayt
const ROUTE_RE = new RegExp(`^/([0-9a-f]{32})/(?:run/(${NAME_RE.source.slice(1, -1)}))?$`);   // "/<anahtar>/" ya da "/<anahtar>/run/<ad>"
const CONNECTION_TIMEOUT = 30000;          // bir bağlantının en uzun ömrü (ms)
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

// Ev klasörleri: ortam değişkeninin (HOME, USERPROFILE) gösterdiği ve hesabın kayıtlı ev klasörü. İkisine de bakılır:
// ortam değişkeni değiştirilmiş bir kabukta özel kök yine tanınır.
function homes() {
  const out = new Set();
  for (const get of [() => os.homedir(), () => os.userInfo().homedir]) {
    try { const h = get(); if (typeof h === 'string' && h) out.add(h); } catch { /* hesap kaydı yok: ötekine bakılır */ }
  }
  return [...out];
}
// Sonuç kökünün görev yazarının özel köküyle ilişkisi: 'inside' (özel kökün kendisi ya da altı; run.cjs
// untrustedTaskSet ile aynı kural), 'contains' (özel kökü içeriyor) ya da null.
function privateRelation(root, home) {
  const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const within = (parent, child) => {
    const r = path.relative(parent, child);
    const up = r === '..' || r.startsWith('..' + path.sep) || r.startsWith('../');   // yalnızca tam bir `..` bileşeni üst klasöre çıkar
    return r === '' || (!up && !path.isAbsolute(r));
  };
  const priv = real(path.join(real(home), PRIVATE_DIR)), r = real(root);
  return within(priv, r) ? 'inside' : within(r, priv) ? 'contains' : null;
}
const insidePrivate = (root, home) => (home === undefined ? homes() : [home]).some(h => privateRelation(root, h) === 'inside');

// Sonuç kökünün doğrudan altındaki gerçek klasörler (bağlantılar klasör sayılmaz), yeniden eskiye. Hangisinin koşu
// klasörü olduğuna (summary.json) burada bakılmaz. truncated: kökte SCAN_MAX'tan çok girdi var, kalanına bakılmadı.
function listRuns(root) {
  const names = [];
  let truncated = false, seen = 0;
  const dir = fs.opendirSync(root);
  try {
    for (let d = dir.readSync(); d; d = dir.readSync()) {
      if (++seen > SCAN_MAX) { truncated = true; break; }
      if (d.isDirectory() && NAME_RE.test(d.name)) names.push(d.name);
    }
  } finally { dir.closeSync(); }
  names.sort().reverse();
  return { names, truncated };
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

// base: "/<anahtar>" (sayfadaki bağlantıların öneki).
function indexPage(root, base) {
  const budget = { left: REQUEST_BUDGET };
  const { names, truncated } = listRuns(root);
  const rows = [];
  let more = false;
  for (const name of names) {
    if (rows.length >= RUNS_MAX) { more = true; break; }
    const r = readSummary(root, name, budget);
    if (r.missing) continue;   // özeti olmayan klasör bir koşu klasörü değildir ve sayılmaz
    const link = `<a href="${base}/run/${esc(name)}">${esc(name)}</a>`;
    if (r.problem) { rows.push(`<tr><td>${link}</td><td colspan="6" class="note">${esc(r.problem)}</td></tr>`); continue; }
    const s = r.summary;
    rows.push(`<tr><td>${link}</td><td>${text(s.model)}</td><td>${text(s.effort)}</td><td>${text(s.tier)}</td><td>${text(s.date)}</td>`
      + `<td class="n">${count(s.passed)} / ${count(s.total)}</td><td class="n">${count(s.notMeasured)}</td></tr>`);
  }
  const body = ['<h1>Ölçüm sonuçları</h1>',
    '<p class="note">Salt okunur. Değerler koşu klasörlerindeki summary.json dosyalarından okunur; güvenilmeyen metindir.</p>',
    rows.length
      ? `<table><thead><tr><th>Koşu</th><th>Model</th><th>Efor</th><th>Katman</th><th>Gün</th><th>Geçen / toplam</th><th>Ölçülmeyen</th></tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table>`
      : '<p>Gösterilecek koşu bulunamadı.</p>',
    more ? `<p class="note">Liste kısaltıldı: en çok ${RUNS_MAX} koşu gösterilir; daha eski klasörlere bakılmadı.</p>` : '',
    truncated ? `<p class="note">Sonuç kökünde çok fazla girdi var: yalnızca ilk ${SCAN_MAX} girdiye bakıldı, liste eksik olabilir.</p>` : ''];
  return page('Ölçüm sonuçları', body.join('\n'));
}

function runPage(root, name, base) {
  const r = readSummary(root, name, { left: REQUEST_BUDGET });
  if (r.missing) return null;
  const back = `<p><a href="${base}/">← Koşu listesi</a></p>`;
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
// opts (testler için): token, headersTimeout, requestTimeout, checkInterval, connectionTimeout (ms).
function createServer(root, opts = {}) {
  const token = opts.token === undefined ? crypto.randomBytes(16).toString('hex') : opts.token;
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new Error('anahtar 32 onaltılık karakter olmalı');
  const tokenBytes = Buffer.from(token, 'latin1');
  const base = `/${token}`;
  let hosts = null;   // dinleme başlayınca belirlenir; sunucu kapanırken süren istekler de bunu kullanır
  const server = http.createServer({
    maxHeaderSize: 8192,
    headersTimeout: opts.headersTimeout || 10000,
    requestTimeout: opts.requestTimeout || 10000,
    keepAliveTimeout: 2000,
    // Node süresi dolan bağlantıları bu aralıkla tarar; varsayılan 30 saniye yukarıdaki süreleri fiilen uzatırdı.
    connectionsCheckingInterval: opts.checkInterval || 1000,
  }, (req, res) => {
    try {
      req.resume();   // gövde okunmaz
      if (hosts === null) { res.destroy(); return; }
      // Host başlığı tam olarak bir kez gelmeli (RFC 9112 3.2) ve bu sunucunun adresi olmalı.
      let hostLines = 0;
      for (let i = 0; i < req.rawHeaders.length; i += 2) if (String(req.rawHeaders[i]).toLowerCase() === 'host') hostLines++;
      if (hostLines !== 1) { send(res, 400, 'Host başlığı tek olmalı\n'); return; }
      if (!hosts.has(req.headers.host)) { send(res, 403, 'Host başlığı kabul edilmedi\n'); return; }
      if (req.method !== 'GET') { send(res, 405, 'yalnızca GET\n', { Allow: 'GET' }); return; }
      // Anahtar denetlenmeden hiçbir dosyaya dokunulmaz.
      const m = typeof req.url === 'string' && req.url.length <= URL_MAX ? ROUTE_RE.exec(req.url) : null;
      if (!m || !crypto.timingSafeEqual(Buffer.from(m[1], 'latin1'), tokenBytes)) { send(res, 404, 'bulunamadı\n'); return; }
      const html = m[2] === undefined ? indexPage(root, base) : runPage(root, m[2], base);
      if (html === null) { send(res, 404, 'bulunamadı\n'); return; }
      send(res, 200, html);
    } catch {
      // Hata metni yerel yol taşıyabilir; yanıta yazılmaz.
      try { send(res, 500, 'sonuç kökü okunamadı\n'); } catch { res.destroy(); }
    }
  });
  server.maxConnections = 32;
  server.on('listening', () => {
    const a = server.address();
    const port = a && typeof a === 'object' ? a.port : null;
    // Tarayıcılar varsayılan HTTP portunu (80) Host başlığına yazmaz.
    hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, ...(port === 80 ? ['127.0.0.1', 'localhost'] : [])]);
  });
  // Bağlantının mutlak ömrü: başlığı yavaş gönderen, yanıtı okumayan ya da bağlantıyı yarı açık bırakan istemci
  // bir bağlantı yuvasını (maxConnections) süresiz tutamaz.
  const connectionTimeout = opts.connectionTimeout || CONNECTION_TIMEOUT;
  server.on('connection', socket => {
    const timer = setTimeout(() => socket.destroy(), connectionTimeout);
    timer.unref();
    socket.once('close', () => clearTimeout(timer));
  });
  server.viewPath = `${base}/`;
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

// Sonuç kökünün gerçek yolu; klasör değilse, görev yazarının özel kökündeyse ya da onu içeriyorsa hata.
// home verilmezse hem ortam değişkeninin hem hesabın ev klasörüne bakılır (homes()).
function resolveRoot(results, home) {
  let root;
  try { root = fs.realpathSync.native(results); if (!fs.statSync(root).isDirectory()) root = null; } catch { root = null; }
  if (root === null) throw new Error('--results var olan bir klasör olmalı');
  for (const h of home === undefined ? homes() : [home]) {
    const rel = privateRelation(root, h);
    if (rel === 'inside') throw new Error(`--results görev yazarının özel kökünün (~/${PRIVATE_DIR}) altında olamaz; o setlerin sonuçları bu ekranda sunulmaz`);
    if (rel === 'contains') throw new Error(`--results görev yazarının özel kökünü (~/${PRIVATE_DIR}) içeren bir klasör olamaz; daha dar bir sonuç kökü ver`);
  }
  return root;
}

async function main(argv) {
  const a = parseArgs(argv);
  const server = createServer(resolveRoot(a.results));
  const port = await listen(server, a.port);
  console.log(`Sonuç görüntüleyici: http://127.0.0.1:${port}${server.viewPath}  (salt okunur; adres bu başlatmaya özeldir; durdurmak için Ctrl+C)`);
  return server;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(e => { console.error(`view: ${e.message}`); process.exit(1); });
}

module.exports = { createServer, listen, main, parseArgs, resolveRoot, insidePrivate, privateRelation, homes, listRuns, readSummary, indexPage, runPage, text, esc,
  CSP, NAME_RE, SUMMARY_MAX, REQUEST_BUDGET, RUNS_MAX, ROWS_MAX, TEXT_MAX, SCAN_MAX, CONNECTION_TIMEOUT, FLAGS, BROKEN };
