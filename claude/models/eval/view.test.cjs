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
async function withServer(t, fn) {
  const server = view.createServer(t.results);
  const port = await view.listen(server, 0);
  const get = (url, opts = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method: opts.method || 'GET', setHost: false,
      headers: { Host: opts.host === undefined ? `127.0.0.1:${port}` : opts.host, Connection: 'close' } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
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
      const order = [...index.body.matchAll(/href="\/run\/([^"]+)"/g)].map(m => m[1]);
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
      for (const url of ['/', '/run/kosu', '/yok']) {
        const r = await get(url);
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
        const r = await get(url);
        assert.strictEqual(r.status, 404, url);
        assert.ok(!r.body.includes('DISARIDAKI-DOSYA') && !r.body.includes('gpt-fake-model'), url);
      }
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
      assert.ok(!index.body.includes('href="/run/baglanti-klasor"'), 'bağlantı olan klasör listelenmemeli');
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
        const row = index.split('\n').find(l => l.includes(`href="/run/${name}"`));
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
    // Liste en çok RUNS_MAX koşu gösterir ve kısaltıldığını söyler.
    for (let i = 0; i < view.RUNS_MAX + 3; i++) fs.mkdirSync(path.join(t.results, `kosu-${String(i).padStart(4, '0')}`));
    const listed = view.listRuns(t.results);
    assert.strictEqual(listed.names.length, view.RUNS_MAX);
    assert.strictEqual(listed.more, true);
    assert.strictEqual(listed.names[0], 'uzun');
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
    assert.strictEqual(view.resolveRoot(t.results, t.base), t.results);
    // Görev yazarının özel kökü: kökün kendisi ve altı reddedilir; adı benzeyen kardeş klasör reddedilmez.
    const home = path.join(t.base, 'ev');
    for (const d of ['model-eval-private/set/results', 'model-eval-private-diger/results', 'baska/model-eval-private/results']) fs.mkdirSync(path.join(home, d), { recursive: true });
    assert.throws(() => view.resolveRoot(path.join(home, 'model-eval-private', 'set', 'results'), home), noPath(/özel kökünün/));
    assert.throws(() => view.resolveRoot(path.join(home, 'model-eval-private'), home), noPath(/özel kökünün/));
    assert.ok(view.resolveRoot(path.join(home, 'model-eval-private-diger', 'results'), home));
    assert.ok(view.resolveRoot(path.join(home, 'baska', 'model-eval-private', 'results'), home));
    // Özel köke giden bir bağlantı üzerinden verilen kök de reddedilir.
    if (canLink(() => fs.symlinkSync(path.join(home, 'model-eval-private', 'set'), path.join(t.base, 'kisayol'), 'junction'))) {
      assert.throws(() => view.resolveRoot(path.join(t.base, 'kisayol', 'results'), home), noPath(/özel kökünün/));
    }
  } finally { t.done(); }
});
