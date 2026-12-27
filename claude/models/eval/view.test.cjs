'use strict';
// Çalıştırma: node --test claude/models/eval/view.test.cjs
// Sonuç görüntüleyicinin testleri: geçici bir sonuç kökü ve uydurma özetlerle çalışır; gerçek ölçüm sonucu okunmaz.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const view = require('./view.cjs');

const SUMMARY = {
  model: 'gpt-fake-model', effort: 'high', tier: 'default', cyberAccessProgram: null, date: '2026-01-05', repeats: 2, split: null,
  environment: { backend: 'openshell', runner: { commit: 'abcdef0123456789abcdef0123456789abcdef01', digest: 'd'.repeat(64) } },
  tasks: [
    { id: 'fix-pagination', run: 1, kind: 'fix', pass: true, durationMs: 10318, usage: { output_tokens: 1378, cost_usd: 0.0018 }, protectedOk: true },
    { id: 'fix-pagination', run: 2, kind: 'fix', pass: false, durationMs: 2000, timedOutTwice: true, protectedOk: false },
    { id: 'review-readonly', kind: 'review', pass: null, noFinalMessage: true },
  ],
  passed: 1, notMeasured: 1, total: 3,
};

function setup() {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-view-')));   // view.cjs ile aynı çözümleme (Windows kısa adları)
  const results = path.join(base, 'results');
  fs.mkdirSync(results);
  const addRun = (name, summary = SUMMARY) => {
    fs.mkdirSync(path.join(results, name));
    if (summary !== undefined && summary !== null) fs.writeFileSync(path.join(results, name, 'summary.json'), typeof summary === 'string' ? summary : JSON.stringify(summary));
  };
  return { base, results, addRun, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}
// Sunucuyu başlatır, fn'i çalıştırır, kapatır. Her yanıtın gövdesi yerel yol taşımamalıdır; bu her istekte denetlenir.
// get('/x'): adresin anahtarlı hali ("/<anahtar>/x"); get('/x', { raw: true }): yol olduğu gibi (anahtarsız).
async function withServer(t, fn, serverOpts) {
  const server = view.createServer(t.results, serverOpts);
  const port = await view.listen(server, 0);
  const get = (url, opts = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: opts.raw ? url : server.viewPath.slice(0, -1) + url, method: opts.method || 'GET', setHost: false,
      headers: { Host: opts.host === undefined ? `127.0.0.1:${port}` : opts.host, Connection: 'close', ...(opts.headers || {}) } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      // Yarıda kesilen yanıt "end" vermez; beklemek yerine reddedilir.
      res.on('error', reject);
      res.on('close', () => { if (!res.complete) reject(new Error(`yanıt yarıda kesildi: ${url}`)); });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        try { assert.ok(!body.includes(t.base), `yanıt yerel yol taşıyor: ${url}`); } catch (e) { return reject(e); }
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
  try { return await fn(get, port, server); } finally { await new Promise(r => server.close(r)); }
}
// Ham bağlantı: text'i gönderir. read: true ise sunucu bağlantıyı kapatana kadar gelen veriyi toplar ve döndürür
// (istek "Connection: close" taşımalı; sabit bir bekleme süresine bağlı değildir, üst sınır yalnızca takılmaya karşıdır).
// read: false ise gelen veri okunmaz ve bağlantı açık olarak hemen döndürülür.
const rawRequest = (port, text, { read = true } = {}) => new Promise(resolve => {
  const socket = require('net').connect(port, '127.0.0.1');
  let data = '', done = false;
  const finish = () => { if (!done) { done = true; clearTimeout(guard); resolve({ data, socket }); } };
  const guard = setTimeout(finish, 20000);
  socket.on('error', finish);
  if (read) { socket.on('data', d => { data += d; }); socket.on('close', finish); } else socket.pause();
  socket.on('connect', () => { socket.write(text); if (!read) finish(); });
});
const connections = server => new Promise(resolve => server.getConnections((e, n) => resolve(n)));
// Sunucunun sıradaki bağlantıyı kabul etmesini bekler. İstemcinin "connect" olayı sunucunun kabulünden önce gelebilir;
// o anda bağlantı sayısı sıfır görünür ve "kapandı" sanılırdı. Bağlanmadan önce çağrılır. Kabul gelirse true, 10 saniyede
// gelmezse ya da sunucu kapanırsa false döner; reddetmez ve sunucu kapanınca zamanlayıcısını bırakır.
const accepted = server => new Promise(resolve => {
  const done = ok => { clearTimeout(guard); server.off('connection', onAccept); server.off('close', onClose); resolve(ok); };
  const onAccept = () => done(true), onClose = () => done(false);
  const guard = setTimeout(() => done(false), 10000);
  server.once('connection', onAccept);
  server.once('close', onClose);
});
// Okumayan (duraklatılmış) istemci soketinde bekleyen veriyi okur; bağlantı kapanınca okunan bayt sayısını döndürür.
const drain = socket => new Promise(resolve => {
  let bytes = 0;
  const done = () => { clearTimeout(guard); socket.destroy(); resolve(bytes); };
  const guard = setTimeout(done, 10000);
  if (socket.destroyed) return done();
  socket.on('data', d => { bytes += d.length; });
  socket.once('close', done);
  socket.resume();
});
// Sunucudaki açık bağlantı sayısı sıfıra inene kadar bekler; inmezse (üst sınır) son sayıyı döndürür.
async function untilNoConnections(server, limitMs = 15000) {
  const started = Date.now();
  for (;;) {
    const n = await connections(server);
    if (n === 0 || Date.now() - started > limitMs) return n;
    await new Promise(r => setTimeout(r, 50));
  }
}
// Sunucunun istek işleyicisine sahte bir istek verir (bağlanılamayan durumlar için: 80. port, kapanmış sunucu).
function fakeRequest(server, req) {
  const res = { status: null, body: null, writeHead(s) { this.status = s; }, end(b) { this.body = String(b); }, destroy() { this.status = 'destroyed'; }, once() {}, on() {} };
  server.emit('request', { method: 'GET', resume() {}, rawHeaders: ['Host', req.headers.host], ...req }, res);
  return res;
}
const canLink = (make) => { try { make(); return true; } catch (e) { if (['EPERM', 'ENOTSUP', 'EACCES', 'ENOSYS'].includes(e.code)) return false; throw e; } };
const tree = dir => fs.readdirSync(dir, { recursive: true }).sort().map(f => { const s = fs.lstatSync(path.join(dir, f)); return `${f}:${s.size}:${s.mtimeMs}`; });

test('liste ve koşu sayfası: özetin sayılan alanları gösterilir, yeniden eskiye sıralanır, hiçbir şey yazılmaz', async () => {
  const t = setup();
  try {
    t.addRun('2026-01-05-gpt-fake-model-high');
    t.addRun('2026-01-06-claude-haiku-5-5-low', { ...SUMMARY, model: 'claude-haiku-5-5', effort: 'low' });
    t.addRun('ozet-yok', null);                       // özeti olmayan klasör koşu sayılmaz
    t.addRun('.gizli');                                // adı kabul edilmeyen klasör
    t.addRun('bosluklu ad');
    fs.writeFileSync(path.join(t.results, 'not.md'), 'dosya, klasör değil');
    const before = tree(t.results);
    await withServer(t, async (get, port, server) => {
      assert.strictEqual(server.address().address, '127.0.0.1');
      const index = await get('/');
      assert.strictEqual(index.status, 200);
      assert.match(index.headers['content-type'], /^text\/html; charset=utf-8$/);
      const order = [...index.body.matchAll(/href="\/[0-9a-f]{32}\/run\/([^"]+)"/g)].map(m => m[1]);
      assert.deepStrictEqual(order, ['2026-01-06-claude-haiku-5-5-low', '2026-01-05-gpt-fake-model-high']);
      assert.match(index.body, /<td>gpt-fake-model<\/td><td>high<\/td><td>default<\/td><td>2026-01-05<\/td><td class="n">1 \/ 3<\/td><td class="n">1<\/td>/);
      for (const absent of ['ozet-yok', '.gizli', 'bosluklu', 'not.md']) assert.ok(!index.body.includes(absent), absent);
      const run = await get('/run/2026-01-05-gpt-fake-model-high');
      assert.strictEqual(run.status, 200);
      assert.match(run.body, /<dt>Arka uç<\/dt><dd>openshell<\/dd>/);
      assert.match(run.body, /<dt>Çalıştırıcı commit<\/dt><dd>abcdef012345<\/dd>/);
      assert.match(run.body, /<td>fix-pagination<\/td><td class="n">1<\/td><td>fix<\/td><td><span class="ok">geçti<\/span><\/td><td class="n">10\.3<\/td><td class="n">1378<\/td><td class="n">0\.0018<\/td><td><\/td>/);
      assert.match(run.body, /<td class="n">2<\/td><td>fix<\/td><td><span class="no">kaldı<\/span><\/td>.*<td>timedOutTwice, korunan dosya değişti<\/td>/);
      assert.match(run.body, /<td>review-readonly<\/td><td class="n">1<\/td><td>review<\/td><td><span class="na">ölçülmedi<\/span><\/td>.*<td>noFinalMessage<\/td>/);
      assert.strictEqual((await get('/run/ozet-yok')).status, 404);
      assert.strictEqual((await get('/run/hic-yok')).status, 404);
    });
    assert.deepStrictEqual(tree(t.results), before, 'görüntüleyici sonuç kökünde hiçbir şeyi değiştirmemeli');
  } finally { t.done(); }
});

test('güvenilmeyen metin kaçışlanır, kısaltılır ve sayılmayan alanlar hiç gösterilmez; betik çalıştıracak hiçbir şey yok', async () => {
  const t = setup();
  try {
    const evil = '<script>alert(1)</script>';
    t.addRun('kotu', { ...SUMMARY, model: evil, effort: '"><img src=x onerror=alert(2)>', tier: 'x'.repeat(5000), date: 'a\u202eb\u0000c',
      error: 'GIZLI-HATA-METNI', environment: { backend: evil, runner: { commit: evil.repeat(3) }, openshell: { account: { fingerprint: 'GIZLI-IZ' } } },
      passed: '<b>1</b>', total: -5, notMeasured: 1.5,
      tasks: [{ id: evil, run: '<i>', kind: { a: 1 }, pass: '<u>geçti</u>', durationMs: '<s>', usage: { output_tokens: '<q>', cost_usd: Infinity },
        changed: ['GIZLI-DOSYA.js'], environmentError: 'GIZLI-ORTAM-HATASI', timedOut: 'true', cyberBlocked: 1, evilFlag: true, [evil]: true }, 'satır değil', null] });
    await withServer(t, async get => {
      for (const url of ['/', '/run/kotu']) {
        const r = await get(url);
        assert.strictEqual(r.status, 200);
        assert.ok(!/<(script|img|b|i|u|s|q)[\s>]/i.test(r.body), `${url}: kaçışlanmamış etiket`);
        assert.ok(r.body.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), `${url}: kaçışlanmış metin bekleniyordu`);
        for (const secret of ['GIZLI-HATA-METNI', 'GIZLI-IZ', 'GIZLI-DOSYA', 'GIZLI-ORTAM-HATASI', 'evilFlag']) assert.ok(!r.body.includes(secret), `${url}: ${secret}`);
        assert.ok(!r.body.includes('x'.repeat(view.TEXT_MAX + 1)), `${url}: uzun metin kısaltılmalı`);
        assert.ok(r.body.includes(`${'x'.repeat(view.TEXT_MAX)}…`));
        assert.ok(!/[\u0000\u202e]/.test(r.body), `${url}: denetim ya da yön karakteri`);
        assert.ok(r.body.includes('a\ufffdb\ufffdc'));
        // Betik yok: sayfada script etiketi, olay özniteliği taşıyan bir etiket ya da javascript: adresli bir bağlantı bulunmaz.
        assert.ok(!/<script|<[^>]*\son[a-z]+\s*=|<[^>]*javascript:/i.test(r.body), url);
      }
      const run = (await get('/run/kotu')).body;
      // Türü yanlış değerler gösterilmez: sayı olmayan sayaç, dize olan sonuç, true olmayan işaret.
      assert.match(run, /<dt>Geçen \/ toplam<\/dt><dd>— \/ —<\/dd><dt>Ölçülmeyen<\/dt><dd>—<\/dd>/);
      assert.match(run, /<td class="n">—<\/td><td>—<\/td><td>—<\/td><td class="n">—<\/td><td class="n">—<\/td><td class="n">—<\/td><td><\/td><\/tr>/);
      assert.strictEqual((run.match(/satır beklenen biçimde değil/g) || []).length, 2);
    });
  } finally { t.done(); }
});

test('yanıt başlıkları: hiçbir kaynağa izin vermeyen CSP, stil özeti sayfadaki stille aynı', async () => {
  const t = setup();
  try {
    t.addRun('kosu');
    await withServer(t, async get => {
      for (const [url, raw] of [['/', false], ['/run/kosu', false], ['/yok', false], ['/', true]]) {
        const r = await get(url, { raw });
        assert.strictEqual(r.headers['content-security-policy'], view.CSP);
        assert.strictEqual(r.headers['x-content-type-options'], 'nosniff');
        assert.strictEqual(r.headers['x-frame-options'], 'DENY');
        assert.strictEqual(r.headers['cache-control'], 'no-store');
        assert.strictEqual(r.headers['referrer-policy'], 'no-referrer');
        assert.strictEqual(r.headers['access-control-allow-origin'], undefined);
      }
      assert.match(view.CSP, /^default-src 'none'; style-src 'sha256-[A-Za-z0-9+/=]+'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'$/);
      const body = (await get('/')).body;
      const styles = [...body.matchAll(/<style>([^<]*)<\/style>/g)].map(m => m[1]);
      assert.strictEqual(styles.length, 1);
      assert.ok(view.CSP.includes(`'sha256-${crypto.createHash('sha256').update(styles[0]).digest('base64')}'`));
    });
  } finally { t.done(); }
});

test('Host başlığı, yöntem ve yol: yalnızca 127.0.0.1/localhost, yalnızca GET, yalnızca iki yol biçimi', async () => {
  const t = setup();
  try {
    t.addRun('kosu');
    fs.writeFileSync(path.join(t.base, 'disarida.txt'), 'DISARIDAKI-DOSYA');
    await withServer(t, async (get, port) => {
      assert.strictEqual((await get('/', { host: `localhost:${port}` })).status, 200);
      for (const host of ['evil.example', `evil.example:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1', `[::1]:${port}`, `127.0.0.1:${port}.evil.example`, '']) {
        const r = await get('/', { host });
        assert.ok(r.status === 403 || r.status === 400, `Host ${host}: ${r.status}`);
        assert.ok(!r.body.includes('gpt-fake-model'), `Host ${host}: içerik sızdı`);
      }
      for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
        const r = await get('/', { method });
        assert.strictEqual(r.status, 405, method);
        assert.strictEqual(r.headers.allow, 'GET');
      }
      const bad = ['/run/..', '/run/.', '/run/%2e%2e', '/run/..%2fdisarida.txt', '/run/kosu/summary.json', '/run/kosu/', '/run/kosu%2fsummary.json', '/run/', '/run', '//', '/?x=1',
        '/run/kosu?x=1', '/run/kosu#x', '/summary.json', '/../disarida.txt', '/run/kosu\\..', `/run/${'a'.repeat(152)}`, `/${'a'.repeat(400)}`, '/run/ko%73u', '/RUN/kosu'];
      for (const url of bad) {
        for (const raw of [false, true]) {   // anahtarlı ve anahtarsız
          const r = await get(url, { raw });
          assert.strictEqual(r.status, 404, `${url} raw=${raw}`);
          assert.ok(!r.body.includes('DISARIDAKI-DOSYA') && !r.body.includes('gpt-fake-model'), url);
        }
      }
      assert.strictEqual((await get('/run/kosu')).status, 200);
    });
  } finally { t.done(); }
});

test('bağlantılar izlenmez: bağlantı olan koşu klasörü, bağlantı ya da çok adlı summary.json, boru', async ctx => {
  const t = setup();
  try {
    const outside = path.join(t.base, 'disarida');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'summary.json'), JSON.stringify({ ...SUMMARY, model: 'DISARIDAKI-MODEL' }));
    t.addRun('iyi');
    let made = 0;
    if (canLink(() => fs.symlinkSync(outside, path.join(t.results, 'baglanti-klasor'), 'junction'))) made++;
    t.addRun('baglanti-ozet', null);
    if (canLink(() => fs.symlinkSync(path.join(outside, 'summary.json'), path.join(t.results, 'baglanti-ozet', 'summary.json'), 'file'))) made++;
    t.addRun('sabit-baglanti', null);
    // Sabit bağlantının kaynağı ayrı bir dosya: yoksa dışarıdaki summary.json da çok adlı olur ve öteki iki durum
    // (bağlantı olan klasör, bağlantı olan özet) yanlış nedenle reddedilirdi.
    fs.writeFileSync(path.join(outside, 'ozet-sabit.json'), JSON.stringify({ ...SUMMARY, model: 'DISARIDAKI-MODEL' }));
    if (canLink(() => fs.linkSync(path.join(outside, 'ozet-sabit.json'), path.join(t.results, 'sabit-baglanti', 'summary.json')))) made++;
    t.addRun('boru', null);
    if (process.platform !== 'win32') {
      const r = require('child_process').spawnSync('mkfifo', [path.join(t.results, 'boru', 'summary.json')]);
      if (!r.error && r.status === 0) made++;
    }
    if (!made) { ctx.skip('bu sistemde bağlantı ya da boru oluşturulamıyor'); return; }
    await withServer(t, async get => {
      const started = Date.now();
      const index = await get('/');
      assert.strictEqual(index.status, 200);
      assert.ok(index.body.includes('gpt-fake-model'), 'iyi koşu listede olmalı');
      assert.ok(!index.body.includes('DISARIDAKI-MODEL'), 'bağlantının gösterdiği özet okunmamalı');
      assert.ok(!index.body.includes('/run/baglanti-klasor"'), 'bağlantı olan klasör listelenmemeli');
      for (const name of ['baglanti-klasor', 'baglanti-ozet', 'sabit-baglanti', 'boru']) {
        const r = await get(`/run/${name}`);
        assert.ok(!r.body.includes('DISARIDAKI-MODEL'), `${name}: bağlantının gösterdiği özet okunmamalı`);
        assert.ok(r.status === 404 || /class="note"/.test(r.body), `${name}: ${r.status}`);
      }
      assert.ok(Date.now() - started < 8000, 'boru isteği bekletmemeli');
    });
  } finally { t.done(); }
});

test('sınırlar: büyük, bozuk ve beklenmeyen biçimdeki özet okunmaz; uzun tablo ve liste kısaltılır; istek bütçesi', async () => {
  const t = setup();
  try {
    t.addRun('buyuk', null);
    const big = path.join(t.results, 'buyuk', 'summary.json');
    fs.writeFileSync(big, '{');
    fs.truncateSync(big, view.SUMMARY_MAX + 1);
    t.addRun('bozuk', '{"model": ');
    t.addRun('dizi', '[1,2,3]');
    t.addRun('gorevsiz', { model: 'm' });
    t.addRun('derin', '['.repeat(200000));
    t.addRun('uzun', { ...SUMMARY, tasks: Array.from({ length: view.ROWS_MAX + 1 }, (_, i) => ({ id: `t${i}`, pass: true })) });
    await withServer(t, async get => {
      const index = (await get('/')).body;
      for (const [name, reason] of [['buyuk', /çok büyük/], ['bozuk', /geçerli JSON değil/], ['dizi', /beklenen biçimde değil/], ['gorevsiz', /beklenen biçimde değil/], ['derin', /geçerli JSON değil|okunamadı/]]) {
        const row = index.split('\n').find(l => l.includes(`/run/${name}"`));
        assert.ok(row && reason.test(row), `${name}: ${row}`);
        const r = await get(`/run/${name}`);
        assert.strictEqual(r.status, 200);
        assert.match(r.body, reason, name);
      }
      const long = (await get('/run/uzun')).body;
      assert.strictEqual((long.match(/<span class="ok">/g) || []).length, view.ROWS_MAX);
      assert.match(long, /Tablo kısaltıldı/);
    });
    // Bir istekte okunan toplam veri sınırlıdır: bütçe yetmiyorsa dosya açılmaz.
    const budget = { left: 10 };
    assert.match(view.readSummary(t.results, 'dizi', { left: 3 }).problem, /sınırı doldu/);
    assert.match(view.readSummary(t.results, 'uzun', budget).problem, /sınırı doldu/);
    assert.strictEqual(budget.left, 10);
    const enough = { left: 1024 };
    assert.ok(view.readSummary(t.results, 'gorevsiz', enough).problem);
    assert.strictEqual(enough.left, 1024 - fs.statSync(path.join(t.results, 'gorevsiz', 'summary.json')).size);
  } finally { t.done(); }
});

test('liste: özeti olmayan klasörler koşuları gizlemez; en çok RUNS_MAX koşu gösterilir ve kısaltıldığı söylenir', async () => {
  const t = setup();
  try {
    // Adı sıralamada önde gelen 500'den çok boş klasör ve tek bir gerçek koşu: koşu yine listelenir, liste kısaltılmış sayılmaz.
    for (let i = 0; i < view.RUNS_MAX + 20; i++) fs.mkdirSync(path.join(t.results, `z-bos-${String(i).padStart(4, '0')}`));
    t.addRun('2026-01-05-gercek-kosu');
    await withServer(t, async get => {
      const index = (await get('/')).body;
      assert.ok(index.includes('/run/2026-01-05-gercek-kosu"'), 'boş klasörler gerçek koşuyu gizledi');
      assert.ok(!/Liste kısaltıldı|bulunamadı/.test(index));
    });
    assert.strictEqual(view.listRuns(t.results).names.length, view.RUNS_MAX + 21);
    assert.strictEqual(view.listRuns(t.results).truncated, false);
    // RUNS_MAX'tan çok gerçek koşu: en yeni RUNS_MAX tanesi gösterilir ve kısaltıldığı söylenir.
    const tiny = JSON.stringify({ model: 'm', tasks: [] });
    for (let i = 0; i < view.RUNS_MAX + 3; i++) t.addRun(`kosu-${String(i).padStart(4, '0')}`, tiny);
    await withServer(t, async get => {
      const index = (await get('/')).body;
      const shown = [...index.matchAll(/\/run\/(kosu-\d{4})"/g)].map(m => m[1]);
      assert.strictEqual(shown.length, view.RUNS_MAX);
      assert.strictEqual(shown[0], `kosu-${String(view.RUNS_MAX + 2).padStart(4, '0')}`);
      assert.match(index, /Liste kısaltıldı/);
      assert.ok(!index.includes('2026-01-05-gercek-kosu'), 'sınırın ötesindeki eski koşu gösterilmemeli');
    });
  } finally { t.done(); }
});

test('sonuç kökü okunamazsa yanıt yerel yol taşımaz', async () => {
  const t = setup();
  try {
    t.addRun('kosu');
    await withServer(t, async get => {
      fs.rmSync(t.results, { recursive: true, force: true });
      const r = await get('/');
      assert.strictEqual(r.status, 500);
      assert.strictEqual(r.body, 'sonuç kökü okunamadı\n');
      assert.strictEqual((await get('/run/kosu')).status, 404);   // koşu klasörü artık yok
    });
  } finally { t.done(); }
});

test('başlatma: argümanlar, var olmayan kök, görev yazarının özel kökü', () => {
  const t = setup();
  try {
    assert.deepStrictEqual(view.parseArgs(['--results', 'x']), { results: 'x', port: 0 });
    assert.deepStrictEqual(view.parseArgs(['--port', '8123', '--results', 'x']), { results: 'x', port: 8123 });
    for (const [argv, re] of [[[], /kullanım/], [['--results'], /bir değer ister/], [['--results', '--port'], /bir değer ister/], [['--results', 'x', '--host', '0.0.0.0'], /bilinmeyen argüman: --host/],
      [['--results', 'x', '--port', '70000'], /--port/], [['--results', 'x', '--port', '-1'], /--port/], [['--results', 'x', '--port', '80a'], /--port/], [['x'], /bilinmeyen argüman/]]) {
      assert.throws(() => view.parseArgs(argv), re, JSON.stringify(argv));
    }
    const noPath = re => e => re.test(e.message) && !e.message.includes(t.base);
    assert.throws(() => view.resolveRoot(path.join(t.base, 'yok')), noPath(/var olan bir klasör/));
    fs.writeFileSync(path.join(t.base, 'dosya'), 'x');
    assert.throws(() => view.resolveRoot(path.join(t.base, 'dosya')), noPath(/var olan bir klasör/));
    assert.strictEqual(view.resolveRoot(t.results, path.join(t.base, 'ev')), t.results);
    // Görev yazarının özel kökü: kökün kendisi ve altı reddedilir; adı benzeyen kardeş klasör reddedilmez.
    const home = path.join(t.base, 'ev');
    for (const d of ['model-eval-private/set/results', 'model-eval-private-diger/results', 'baska/model-eval-private/results']) fs.mkdirSync(path.join(home, d), { recursive: true });
    assert.throws(() => view.resolveRoot(path.join(home, 'model-eval-private', 'set', 'results'), home), noPath(/özel kökünün/));
    assert.throws(() => view.resolveRoot(path.join(home, 'model-eval-private'), home), noPath(/özel kökünün/));
    assert.ok(view.resolveRoot(path.join(home, 'model-eval-private-diger', 'results'), home));
    assert.ok(view.resolveRoot(path.join(home, 'baska', 'model-eval-private', 'results'), home));
    // Özel kökü içeren bir kök de reddedilir (ev klasörünün kendisi gibi): altındaki özel kök bir koşu klasörü gibi sunulmasın.
    assert.throws(() => view.resolveRoot(home, home), noPath(/özel kökünü .* içeren/));
    assert.throws(() => view.resolveRoot(t.base, home), noPath(/özel kökünü .* içeren/));
    // Özel köke giden bir bağlantı üzerinden verilen kök de reddedilir.
    if (canLink(() => fs.symlinkSync(path.join(home, 'model-eval-private', 'set'), path.join(t.base, 'kisayol'), 'junction'))) {
      assert.throws(() => view.resolveRoot(path.join(t.base, 'kisayol', 'results'), home), noPath(/özel kökünün/));
    }
  } finally { t.done(); }
});

test('özel kök, HOME ya da USERPROFILE değiştirilmiş bir ortamda da tanınır', () => {
  const t = setup();
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  try {
    const recorded = os.userInfo().homedir;
    // Ev klasörü bir bağlantı olabilir (ör. /home -> /var/home): altında var olmayan bir yol kurulurken gerçek yol kullanılır,
    // çünkü var olmayan bir yolun bağlantıları çözülemez (resolveRoot her zaman var olan, çözülmüş bir kök verir).
    const accountHome = (() => { try { return fs.realpathSync.native(recorded); } catch { return recorded; } })();
    process.env.HOME = t.base; process.env.USERPROFILE = t.base;
    assert.ok(view.homes().includes(recorded), 'hesabın kayıtlı ev klasörüne de bakılmalı');
    assert.ok(view.homes().includes(os.homedir()));
    // Klasörün var olması gerekmez: yalnızca yol karşılaştırılır.
    assert.strictEqual(view.insidePrivate(path.join(accountHome, 'model-eval-private', 'set', 'results')), true);
    assert.strictEqual(view.insidePrivate(path.join(t.base, 'model-eval-private', 'set')), true);
    assert.strictEqual(view.insidePrivate(t.results), false);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    t.done();
  }
});

test('anahtar: adresteki anahtar olmadan hiçbir sayfa sunulmaz ve hiçbir dosyaya dokunulmaz; her başlatmada değişir', async () => {
  const t = setup();
  try {
    t.addRun('kosu');
    const token = 'ab'.repeat(16);
    await withServer(t, async (get, port, server) => {
      assert.strictEqual(server.viewPath, `/${token}/`);
      assert.strictEqual((await get('/')).status, 200);
      const wrong = ['/', '/run/kosu', `/${'cd'.repeat(16)}/`, `/${'cd'.repeat(16)}/run/kosu`, `/${token}`, `/${token.toUpperCase()}/`, `/${token.slice(0, 31)}/`, `/${token}0/`, `/x/${token}/`];
      for (const url of wrong) {
        const r = await get(url, { raw: true, headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'http://evil.example' } });
        assert.strictEqual(r.status, 404, url);
        assert.ok(!r.body.includes('gpt-fake-model'), url);
      }
      // Kök silinince anahtarlı istek 500 verir (dosyaya dokunur); anahtarsız istek yine 404 (dokunmaz).
      fs.rmSync(t.results, { recursive: true, force: true });
      assert.strictEqual((await get('/')).status, 500);
      assert.strictEqual((await get('/', { raw: true })).status, 404);
    }, { token });
    assert.throws(() => view.createServer(t.base, { token: 'kisa' }), /anahtar/);
    assert.throws(() => view.createServer(t.base, { token: '' }), /anahtar/);
    const a = view.createServer(t.base).viewPath, b = view.createServer(t.base).viewPath;
    assert.match(a, /^\/[0-9a-f]{32}\/$/);
    assert.notStrictEqual(a, b);
  } finally { t.done(); }
});

test('main: yalnızca 127.0.0.1 dinlenir ve yazılan adres anahtarı taşır', async () => {
  const t = setup();
  const log = console.log;
  let out = '';
  console.log = s => { out += `${s}\n`; };
  let server;
  try {
    server = await view.main(['--results', t.results]);
    assert.strictEqual(server.address().address, '127.0.0.1');
    assert.strictEqual(out.split('\n')[0].split('  ')[0], `Sonuç görüntüleyici: http://127.0.0.1:${server.address().port}${server.viewPath}`);
    assert.ok(!out.includes(t.base), 'başlangıç satırı yerel yol taşımamalı');
  } finally {
    console.log = log;
    if (server) await new Promise(r => server.close(r));
    t.done();
  }
});

test('Host başlığı iki kez gelirse istek reddedilir', async () => {
  const t = setup();
  try {
    t.addRun('kosu');
    await withServer(t, async (get, port, server) => {
      const line = `Host: 127.0.0.1:${port}\r\n`;
      for (const hosts of [line + line, `${line}Host: evil.example\r\n`, `Host: evil.example\r\n${line}`, `${line}hOsT: 127.0.0.1:${port}\r\n`]) {
        const r = await rawRequest(port, `GET ${server.viewPath} HTTP/1.1\r\n${hosts}Connection: close\r\n\r\n`);
        r.socket.destroy();
        assert.match(r.data, /^HTTP\/1\.1 400 /, JSON.stringify(hosts));
        assert.ok(!r.data.includes('gpt-fake-model'));
      }
      const ok = await rawRequest(port, `GET ${server.viewPath} HTTP/1.1\r\n${line}Connection: close\r\n\r\n`);
      ok.socket.destroy();
      assert.match(ok.data, /^HTTP\/1\.1 200 /);
    });
  } finally { t.done(); }
});

test('80. port: tarayıcının gönderdiği portsuz Host kabul edilir; başka portta edilmez', () => {
  const t = setup();
  try {
    t.addRun('kosu');
    const at = port => {
      const server = view.createServer(t.results);
      server.address = () => ({ port, address: '127.0.0.1', family: 'IPv4' });
      server.emit('listening');
      return host => fakeRequest(server, { headers: { host }, url: server.viewPath }).status;
    };
    const on80 = at(80), on8080 = at(8080);
    assert.deepStrictEqual(['127.0.0.1', 'localhost', '127.0.0.1:80', 'localhost:80', 'evil.example', '127.0.0.1:8080'].map(on80), [200, 200, 200, 200, 403, 403]);
    assert.deepStrictEqual(['127.0.0.1', 'localhost', '127.0.0.1:8080', 'localhost:8080', '127.0.0.1:80'].map(on8080), [403, 403, 200, 200, 403]);
  } finally { t.done(); }
});

test('dinlemeyen ya da kapanmış sunucuya gelen istek yanıltıcı bir hata sayfası almaz', async () => {
  const t = setup();
  try {
    t.addRun('kosu');
    const never = view.createServer(t.results);
    assert.strictEqual(fakeRequest(never, { headers: { host: '127.0.0.1:1' }, url: never.viewPath }).status, 'destroyed');
    // Kapanırken süren istek (açık kalmış bağlantı) olağan biçimde yanıtlanır.
    const server = view.createServer(t.results), port = await view.listen(server, 0);
    await new Promise(r => server.close(r));
    const res = fakeRequest(server, { headers: { host: `127.0.0.1:${port}` }, url: server.viewPath });
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.includes('gpt-fake-model'));
  } finally { t.done(); }
});

test('bağlantı süreleri: yanıtı okumayan ve başlığı yarım bırakan istemcinin bağlantısı kapatılır', async () => {
  const t = setup();
  try {
    // Büyük bir sayfa (yaklaşık 4 MB): okumayan istemcide yanıt soket arabelleklerine sığmaz.
    const long = 'x'.repeat(view.TEXT_MAX);
    t.addRun('buyuk', { ...SUMMARY, tasks: Array.from({ length: view.ROWS_MAX }, (_, i) => ({ id: long, kind: long, run: i, pass: true, ...Object.fromEntries(view.FLAGS.map(k => [k, true])) })) });
    // Sayfanın boyutu, olağan bağlantı ömrüyle çalışan bir sunucudan alınır (aşağıdaki 300 ms bu indirmeyi kesebilirdi).
    const page = await withServer(t, get => get('/run/buyuk'));
    // Yanıtı okumayan istemci: bağlantının mutlak ömrü dolunca kapatılır.
    await withServer(t, async (get, port, server) => {
      // Yanıtların tamamı istemciye ulaşabiliyorsa (çekirdek arabelleklerine sığıyorsa) bağlantıyı bağlantı ömrü değil
      // keepAliveTimeout kapatır ve bu denetim hiçbir şey ölçmez; o durumda başarısız olur. Tek sayfa (yaklaşık 3,5 MB)
      // arabelleklere sığabildiği için aynı bağlantıdan art arda sekiz istek gönderilir.
      const full = 8 * Buffer.byteLength(page.body);
      const seen = accepted(server);
      const slow = await rawRequest(port, `GET ${server.viewPath}run/buyuk HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`.repeat(8), { read: false });
      assert.ok(await seen, 'sunucu bağlantıyı kabul etmedi');
      const open = await untilNoConnections(server);
      const received = await drain(slow.socket);
      assert.strictEqual(open, 0, 'okumayan istemcinin bağlantısı açık kaldı');
      assert.ok(received < full, `yanıtların tamamı istemciye ulaştı (${received} / ${full} bayt); denetim bağlantı ömrünü ölçmedi`);
    }, { connectionTimeout: 300 });
    // Başlığı yarım bırakan istemci: headersTimeout dolunca, tarama aralığı beklenmeden kapatılır (bağlantı ömrü burada uzun).
    await withServer(t, async (get, port, server) => {
      assert.ok(server.connectionsCheckingInterval <= 1000);
      const seen = accepted(server);
      const half = await rawRequest(port, 'GET / HTTP/1.1\r\n', { read: false });
      assert.ok(await seen, 'sunucu bağlantıyı kabul etmedi');
      const started = Date.now();
      const open = await untilNoConnections(server);
      half.socket.destroy();
      assert.strictEqual(open, 0, 'yarım başlıklı bağlantı açık kaldı');
      // Bağlantı ömrü (30 sn), requestTimeout (burada 20 sn), varsayılan headersTimeout (10 sn) ya da varsayılan
      // tarama aralığı (30 sn) değil, verilen headersTimeout (300 ms) kapatmış olmalı.
      assert.ok(Date.now() - started < 5000, 'bağlantı headersTimeout ile kapanmadı');
    }, { headersTimeout: 300, requestTimeout: 20000, checkInterval: 100 });
    // Varsayılan sunucu (seçenek verilmeden): bağlantı kabul edilince tam CONNECTION_TIMEOUT süreli bir zamanlayıcı kurulur
    // ve bağlantıyı o zamanlayıcı kapatır. 30 saniye beklenmez: tam o süreyle istenen zamanlayıcı 200 ms ile kurulur ve
    // kendi kendine çalışır; sunucu onu sonradan iptal ederse (clearTimeout, close) bağlantı açık kalır ve denetim başarısız olur.
    // (Node'un kendi süre sınırları global setTimeout'u kullanmaz; varsayılan headersTimeout da 5 saniyede dolmaz.)
    const realSetTimeout = global.setTimeout;
    let lifetimes = 0;
    global.setTimeout = (fn, ms, ...rest) => {
      if (ms !== view.CONNECTION_TIMEOUT) return realSetTimeout(fn, ms, ...rest);
      lifetimes++;
      return realSetTimeout(fn, 200, ...rest);
    };
    try {
      await withServer(t, async (get, port, server) => {
        const seen = accepted(server);
        const idle = await rawRequest(port, 'GET / HTTP/1.1\r\n', { read: false });
        assert.ok(await seen, 'sunucu bağlantıyı kabul etmedi');
        assert.strictEqual(lifetimes, 1, 'varsayılan sunucu bağlantı ömrü zamanlayıcısını kurmadı');
        const open = await untilNoConnections(server, 5000);
        idle.socket.destroy();
        assert.strictEqual(open, 0, 'bağlantı ömrü zamanlayıcısı bağlantıyı kapatmadı');
      });
    } finally { global.setTimeout = realSetTimeout; }
    // README'de yazan varsayılanlar: başlık için 10 saniye, 32 bağlantı yuvası, 30 saniye bağlantı ömrü.
    const defaults = view.createServer(t.results);
    assert.strictEqual(defaults.connectionsCheckingInterval, 1000);
    assert.strictEqual(defaults.headersTimeout, 10000);
    assert.strictEqual(defaults.maxConnections, 32);
    assert.strictEqual(view.CONNECTION_TIMEOUT, 30000);
  } finally { t.done(); }
});
