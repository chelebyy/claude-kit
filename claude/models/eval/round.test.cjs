'use strict';
// Çalıştırma: node --test claude/models/eval/round.test.cjs  (gerçek codex ya da claude çağrılmaz)
// round.cjs her koşuyu run.cjs süreci olarak başlatır; burada onun yerine fake-run.test-helper.cjs başlar ve gerçek
// run.cjs'i sahte araçlarla çalıştırır. Böylece durma, sürdürme ve yeniden kullanma kuralları uçtan uca ölçülür.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const path = require('path');
const run = require('./run.cjs');
const round = require('./round.cjs');

const tasksDir = path.join(__dirname, 'tasks');
round.testHooks.runner = path.join(__dirname, 'fake-run.test-helper.cjs');
// Argüman denetimi: Linux'ta Codex adayı yalnızca OpenShell'de kabul edilir; testler sahte codex'i ana makinede çalıştırır.
run.testHooks.platform = 'win32';

const CLAUDE = { model: 'claude-haiku-5-5', effort: 'low' };
const CODEX = { model: 'gpt-fake-model', effort: 'low', tier: 'default', codexWindowsSandbox: 'unelevated' };

// Geçici bir tur: görev seti (fix-pagination), sonuç kökü, manifest ve boş bir model kaydı.
function setup(runs, extra = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-round-')));
  const tasks = path.join(base, 'tasks');
  const results = path.join(base, 'results');
  fs.mkdirSync(tasks);
  fs.mkdirSync(results);
  fs.cpSync(path.join(tasksDir, 'fix-pagination'), path.join(tasks, 'fix-pagination'), { recursive: true });
  const registry = path.join(base, 'registry.json');
  fs.writeFileSync(registry, JSON.stringify({ codex: {} }));
  const manifest = path.join(base, 'round.json');
  const write = (r = runs, more = extra) => fs.writeFileSync(manifest, JSON.stringify({ name: 'test-round', tasks, results, repeats: 2, runs: r, ...more }, null, 2));
  write();
  const calls = path.join(base, 'calls.jsonl');
  return { base, tasks, results, manifest, registry, calls, write, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}

// round.main'i süreç içinde çalıştırır; çıktısını (stdout'taki JSON rapor) ve çıkış kodunu döndürür.
function go(t, env, ...args) {
  const saved = {};
  const vars = { FAKE_REGISTRY: t.registry, FAKE_PLATFORM: 'win32', FAKE_RUN_LOG: t.calls, ...env };
  for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; process.env[k] = v; }
  const log = console.log, err = console.error;
  let out = '', errors = '';
  // round.cjs model kaydını run.cjs'in okuduğu yerden okur (kısıtlı roller); testte geçici kayıt.
  run.testHooks.registryPath = t.registry;
  console.log = s => { out += s + '\n'; };
  console.error = s => { errors += s + '\n'; };
  try {
    const code = round.main(['--manifest', t.manifest, ...args]);
    return { code, report: JSON.parse(out), errors };
  } finally {
    console.log = log; console.error = err;
    delete run.testHooks.registryPath;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
const calls = t => (fs.existsSync(t.calls) ? fs.readFileSync(t.calls, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const events = t => fs.readFileSync(path.join(t.results, 'round-test-round.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const summaryIn = (t, dir) => JSON.parse(fs.readFileSync(path.join(t.results, dir, 'summary.json'), 'utf8'));
const attempts = s => s.tasks.map(r => `${r.id}#${r.run || 1}:${r.pass}`).sort();

test('manifest: bilinmeyen alan, eksik ad, bozuk koşu ve aynı klasöre yazan iki koşu hiçbir şey çalışmadan reddedilir', () => {
  const t = setup([CLAUDE]);
  try {
    const bad = (runs, more, re) => { t.write(runs, more); assert.throws(() => go(t, {}), re); };
    bad([CLAUDE], { extra: 1 }, /bilinmeyen alan "extra"/);
    bad([{ ...CLAUDE, shell: 'x' }], {}, /runs\[0\]: bilinmeyen alan "shell"/);
    bad([CLAUDE], { name: 'Kötü Ad' }, /manifest\.name/);
    bad([], {}, /en az bir koşu/);
    bad([{ model: '--model', effort: 'low' }], {}, /'-' ile başlamayan/);
    bad([{ model: 'claude-haiku-5-5', effort: 'ultra' }], {}, /runs\[0\]: --effort \(Claude\)/);
    bad([CLAUDE, { ...CLAUDE, tier: 'fast' }], {}, /runs\[1\]: Claude modellerinde --tier/);
    bad([CLAUDE, CLAUDE], {}, /runs\[1\]: runs\[0\] ile aynı sonuç klasörüne yazardı/);
    bad([CLAUDE], { repeats: '2' }, /manifest\.repeats/);
    bad([CLAUDE], { tasks: path.join(t.base, 'yok') }, /--tasks var olan bir klasör olmalı/);
    // Sonuç kökü görev setinin kendisi olamaz: tur günlüğü görev setinin içerik özetini değiştirirdi.
    bad([CLAUDE], { results: t.tasks }, /görev seti klasörüyle aynı olamaz/);
    assert.deepStrictEqual(calls(t), [], 'hiçbir koşu başlamamalı');
    assert.deepStrictEqual(fs.readdirSync(t.results), [], 'sonuç köküne hiçbir şey yazılmamalı');
    assert.deepStrictEqual(fs.readdirSync(t.tasks), ['fix-pagination'], 'görev setine hiçbir şey yazılmamalı');
  } finally { t.done(); }
});

test('--dry-run: planı yazar, hiçbir şey çalıştırmaz ve yazmaz', () => {
  const t = setup([CLAUDE, CODEX]);
  try {
    round.testHooks.today = '2026-01-05';
    const { code, report } = go(t, {}, '--dry-run');
    assert.strictEqual(code, 0);
    assert.deepStrictEqual(report.runs.map(r => r.dir), ['2026-01-05-claude-haiku-5-5-low', '2026-01-05-gpt-fake-model-low']);
    assert.strictEqual(report.date, '2026-01-05');
    assert.strictEqual(report.started, false);
    assert.ok(report.runs.every(r => r.argv === undefined), 'plan yerel yol taşıyan argüman listesi yazmamalı');
    assert.deepStrictEqual(calls(t), []);
    assert.deepStrictEqual(fs.readdirSync(t.results), []);
  } finally { delete round.testHooks.today; t.done(); }
});

test('tur tek komutla biter; yeniden çalıştırınca hiçbir deneme yeniden ölçülmez; başka bir gün de aynı klasöre yazar', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    const first = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(first.code, 0);
    assert.strictEqual(first.report.status, 'done');
    assert.deepStrictEqual(first.report.runs.map(r => [r.status, r.passed, r.total]), [['done', 2, 2]]);
    const dir = '2026-01-05-claude-haiku-5-5-low';
    const before = fs.readFileSync(path.join(t.results, dir, 'summary.json'), 'utf8');
    assert.deepStrictEqual(attempts(JSON.parse(before)), ['fix-pagination#1:true', 'fix-pagination#2:true']);
    // İki gün sonra aynı komut: gün sabittir, yeni klasör açılmaz; sahte araç artık hata verse de ölçülmüş deneme yeniden çalışmaz.
    round.testHooks.today = '2026-01-07';
    const again = go(t, { FAKE_MODE_CLAUDE: 'claude-error' });
    assert.strictEqual(again.code, 0);
    assert.strictEqual(again.report.date, '2026-01-05');
    assert.strictEqual(fs.readFileSync(path.join(t.results, dir, 'summary.json'), 'utf8'), before, 'özet değişmemeli');
    assert.deepStrictEqual(fs.readdirSync(t.results).filter(n => /^\d{4}-/.test(n)), [dir], 'ikinci bir sonuç klasörü açılmamalı');
    assert.ok(calls(t).every(c => c[c.indexOf('--date') + 1] === '2026-01-05' && c.includes('--stop-on-unmeasured')));
    assert.deepStrictEqual(events(t).map(e => e.event), ['round-start', 'run-start', 'run-end', 'round-end', 'run-start', 'run-end', 'round-end']);
    assert.ok(!fs.existsSync(path.join(t.results, 'round-test-round.lock')), 'kilit bırakılmalı');
  } finally { delete round.testHooks.today; t.done(); }
});

test('kota koruması: ölçülmeyen ilk denemede koşu durur, kalan denemeler haklarını harcamaz; sağlayıcı açılmadan sürmez', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    const dir = '2026-01-05-claude-haiku-5-5-low';
    // Araç her çağrıda hata veriyor (kullanım sınırı gibi): 1. deneme "ölçülmedi", 2. deneme hiç başlamaz.
    const stop = go(t, { FAKE_MODE_CLAUDE: 'claude-error' });
    assert.strictEqual(stop.code, round.STOPPED_EXIT);
    assert.strictEqual(stop.report.status, 'stopped');
    assert.deepStrictEqual(attempts(summaryIn(t, dir)), ['fix-pagination#1:null'], '2. deneme başlamamalıydı');
    const n = calls(t).length;
    // Sağlayıcı açılmadan aynı komut: koşu başlatılmaz (durma nedeni okunmadan kalan denemeler harcanmaz).
    const wait = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(wait.code, round.STOPPED_EXIT);
    assert.deepStrictEqual(wait.report.runs.map(r => r.status), ['waiting']);
    assert.strictEqual(calls(t).length, n, 'run.cjs başlatılmamalıydı');
    // Sınır sürerken açılırsa: aynı denemenin ikinci son mesajsız çıkışı model başarısızlığıdır (hak deneme başına birdir,
    // durmak onu geri vermez) ve koşu yine orada durur: sıradaki deneme başlamaz. Bir sürdürmede en çok bir deneme yanar.
    const burn = go(t, { FAKE_MODE_CLAUDE: 'claude-error' }, '--resume-provider', 'claude');
    assert.strictEqual(burn.code, round.STOPPED_EXIT);
    const s = summaryIn(t, dir);
    assert.deepStrictEqual(attempts(s), ['fix-pagination#1:false'], '2. deneme başlamamalıydı');
    assert.strictEqual(s.tasks.find(r => (r.run || 1) === 1).noFinalMessageTwice, true);
    // Sınır kalkınca: kalan deneme ölçülür, ölçülmüş başarısızlık yeniden çalışmaz.
    const done = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }, '--resume-provider', 'claude');
    assert.strictEqual(done.code, 0);
    assert.deepStrictEqual(attempts(summaryIn(t, dir)), ['fix-pagination#1:false', 'fix-pagination#2:true']);
    const ev = events(t).map(e => (e.event.startsWith('provider-') ? `${e.event}:${e.provider}` : e.status ? `${e.event}:${e.status}` : e.event));
    assert.deepStrictEqual(ev, ['round-start', 'run-start', 'run-end:stopped', 'round-end:stopped',
      'round-end:stopped',
      'provider-resumed:claude', 'run-start', 'run-end:stopped', 'round-end:stopped',
      'provider-resumed:claude', 'run-start', 'run-end:done', 'round-end:done']);
  } finally { delete round.testHooks.today; t.done(); }
});

test('bir sağlayıcı durunca onun kalan koşuları başlamaz, öteki sağlayıcı sürer', () => {
  const t = setup([CODEX, CLAUDE, { ...CODEX, model: 'gpt-fake-other' }]);
  try {
    round.testHooks.today = '2026-01-05';
    const r = go(t, { FAKE_MODE_CODEX: 'crash-no-answer', FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(r.code, round.STOPPED_EXIT);
    assert.deepStrictEqual(r.report.runs.map(x => [x.model, x.status]), [['gpt-fake-model', 'stopped'], ['claude-haiku-5-5', 'done'], ['gpt-fake-other', 'waiting']]);
    assert.deepStrictEqual(calls(t).map(c => c[c.indexOf('--model') + 1]), ['gpt-fake-model', 'claude-haiku-5-5']);
    assert.deepStrictEqual(attempts(summaryIn(t, '2026-01-05-gpt-fake-model-low')), ['fix-pagination#1:null']);
    // Açılınca: Claude koşusu yeniden ölçülmez, Codex koşuları sürer.
    const done = go(t, { FAKE_MODE_CODEX: 'fix', FAKE_MODE_CLAUDE: 'claude-error' }, '--resume-provider', 'codex');
    assert.strictEqual(done.code, 0);
    assert.deepStrictEqual(done.report.runs.map(x => [x.status, x.passed]), [['done', 2], ['done', 2], ['done', 2]]);
  } finally { delete round.testHooks.today; t.done(); }
});

test('run.cjs hata verirse tur durur ve sonraki koşular başlamaz', () => {
  const t = setup([CLAUDE, { model: 'claude-other-1', effort: 'low' }]);
  try {
    round.testHooks.today = '2026-01-05';
    // Sonuç klasöründe kalmış bir kilit: run.cjs 1 koduyla durur.
    fs.mkdirSync(path.join(t.results, '2026-01-05-claude-haiku-5-5-low'));
    fs.writeFileSync(path.join(t.results, '2026-01-05-claude-haiku-5-5-low', '.lock'), '{}');
    const r = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.report.status, 'error');
    assert.deepStrictEqual(r.report.runs.map(x => x.status), ['error']);
    assert.strictEqual(calls(t).length, 1, 'ikinci koşu başlamamalıydı');
  } finally { delete round.testHooks.today; t.done(); }
});

test('manifest tur başladıktan sonra değişirse tur durur', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }).code, 0);
    t.write([CLAUDE, { model: 'claude-other-1', effort: 'low' }]);
    const n = calls(t).length;
    assert.throws(() => go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }), /manifest tur başladıktan sonra değişmiş/);
    assert.strictEqual(calls(t).length, n);
    assert.ok(!fs.existsSync(path.join(t.results, 'round-test-round.lock')), 'hata durumunda da kilit bırakılmalı');
  } finally { delete round.testHooks.today; t.done(); }
});

test('aynı turda ikinci bir süreç başlamaz (kilit)', () => {
  const t = setup([CLAUDE]);
  try {
    fs.writeFileSync(path.join(t.results, 'round-test-round.lock'), '{}');
    assert.throws(() => go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }), /başka bir tur süreci/);
    assert.deepStrictEqual(calls(t), []);
  } finally { t.done(); }
});

test('eski sonucu yeniden kullanma: ortam aynıysa koşu çalışmaz; görev seti değişmişse ya da deneme eksikse reddedilir', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }).code, 0);
    const old = path.join(t.results, '2026-01-05-claude-haiku-5-5-low');
    const before = fs.readFileSync(path.join(old, 'summary.json'), 'utf8');
    // Yeni tur: görevdeki modelin eski sonucu gösterilir, yeni aday koşar.
    round.testHooks.today = '2026-01-09';
    const next = (name, reuse = old) => fs.writeFileSync(t.manifest, JSON.stringify({ name, tasks: t.tasks, results: t.results, repeats: 2,
      runs: [{ ...CLAUDE, reuse }, { model: 'claude-other-1', effort: 'low' }] }));
    next('test-round-2');
    const n = calls(t).length;
    const r = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(r.code, 0);
    assert.deepStrictEqual(r.report.runs.map(x => [x.model, x.status, x.passed, x.total]), [['claude-haiku-5-5', 'reused', 2, 2], ['claude-other-1', 'done', 2, 2]]);
    assert.deepStrictEqual(r.report.runs[0].differs, []);
    // Yeniden kullanılan koşu için yalnızca --plan çağrısı yapılır; hiçbir deneme çalışmaz ve klasör değişmez.
    const made = calls(t).slice(n);
    assert.deepStrictEqual(made.map(c => [c[c.indexOf('--model') + 1], c.includes('--plan')]), [['claude-haiku-5-5', true], ['claude-other-1', false]]);
    assert.strictEqual(fs.readFileSync(path.join(old, 'summary.json'), 'utf8'), before);
    // Eksik deneme: planlanan bir deneme ölçülmemiş.
    const s = JSON.parse(before);
    const partial = path.join(t.base, 'partial');
    fs.mkdirSync(partial);
    fs.writeFileSync(path.join(partial, 'summary.json'), JSON.stringify({ ...s, tasks: s.tasks.map(x => ((x.run || 1) === 2 ? { ...x, pass: null } : x)) }));
    next('test-round-3', partial);
    const p = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(p.code, 1);
    assert.match(p.report.runs[0].problem, /ölçülmemiş ya da eksik deneme: fix-pagination#2/);
    assert.strictEqual(p.report.runs.length, 1, 'aday koşusu başlamamalıydı');
    // Başka bir modelin sonucu bu koşunun yerine geçemez.
    const other = path.join(t.base, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'summary.json'), JSON.stringify({ ...s, model: 'claude-else-1' }));
    next('test-round-4', other);
    assert.match(go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }).report.runs[0].problem, /model farklı/);
    // Görev seti değişti: ortam kaydındaki içerik özeti tutmaz.
    fs.appendFileSync(path.join(t.tasks, 'fix-pagination', 'prompt.md'), '\nEk bir şart.\n');
    next('test-round-5');
    const c = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(c.code, 1);
    assert.match(c.report.runs[0].problem, /ortam farklı: taskSet/);
    assert.match(c.errors, /eski sonuç yeniden kullanılamaz/);
  } finally { delete round.testHooks.today; t.done(); }
});

test('reuseProblem: çalıştırıcı commit\'i ve hesap izi farklı olabilir; kod özeti, tekrar sayısı ve fazla deneme olamaz', () => {
  const env = { runner: { commit: 'a'.repeat(40), digest: '1'.repeat(64) }, taskSet: { digest: '2'.repeat(64) }, codexWindowsSandbox: null, codexAuthStore: null,
    isolation: { args: ['x'] }, backend: 'openshell', openshell: { cli: 'openshell 1', account: { fingerprint: 'f1' }, image: { ref: 'i', id: 'sha256:1' } } };
  const stored = { model: 'm', effort: 'high', tier: 'default', cyberAccessProgram: null, split: 'frozen', repeats: 3, environment: env,
    taskVersions: { t1: { split: 'frozen', version: 2 } }, tasks: [1, 2, 3].map(k => ({ id: 't1', run: k, pass: k !== 2 })) };
  const plan = { model: 'm', effort: 'high', tier: 'default', cyberAccessProgram: null, split: 'frozen', repeats: 3, environment: env,
    taskVersions: { t1: { split: 'frozen', version: 2 } }, attempts: ['t1#1', 't1#2', 't1#3'] };
  assert.strictEqual(round.reuseProblem(stored, plan), null);
  const withEnv = e => ({ ...plan, environment: { ...env, ...e } });
  assert.strictEqual(round.reuseProblem(stored, withEnv({ runner: { commit: 'b'.repeat(40), digest: '1'.repeat(64) } })), null);
  assert.strictEqual(round.reuseProblem(stored, withEnv({ openshell: { ...env.openshell, account: { fingerprint: 'f2' } } })), null);
  assert.match(round.reuseProblem(stored, withEnv({ runner: { commit: 'a'.repeat(40), digest: '9'.repeat(64) } })), /ortam farklı: runner\.digest/);
  assert.match(round.reuseProblem(stored, withEnv({ openshell: { ...env.openshell, image: { ref: 'i', id: 'sha256:2' } } })), /ortam farklı: openshell\.image/);
  assert.match(round.reuseProblem(stored, withEnv({ isolation: { args: ['y'] } })), /ortam farklı: isolation\.args/);
  assert.match(round.reuseProblem(stored, withEnv({ backend: 'windows' })), /ortam farklı: backend/);
  assert.match(round.reuseProblem({ ...stored, repeats: 2 }, plan), /tekrar sayısı farklı/);
  assert.match(round.reuseProblem({ ...stored, tier: 'fast' }, plan), /tier farklı/);
  assert.match(round.reuseProblem({ ...stored, environment: undefined }, plan), /ortam bilgisi/);
  assert.match(round.reuseProblem(stored, { ...plan, attempts: ['t1#1', 't1#2'] }), /planda olmayan deneme: t1#3/);
  assert.match(round.reuseProblem(stored, { ...plan, taskVersions: { t1: { split: 'frozen', version: 3 } } }), /t1: görev sürümü/);
  assert.match(round.reuseProblem({ ...stored, tasks: stored.tasks.slice(0, 2) }, plan), /ölçülmemiş ya da eksik deneme: t1#3/);
});

test('run.cjs --date: sonuç klasörünün gününü sabitler; bozuk ya da gelecek bir gün reddedilir', () => {
  const base = ['--model', 'claude-haiku-5-5', '--effort', 'low'];
  assert.strictEqual(run.parseArgs([...base, '--date', '2026-01-05']).date, '2026-01-05');
  for (const d of ['2026-1-5', '2026-02-30', '20260105', 'yarın', '2026-01-05T00']) assert.throws(() => run.parseArgs([...base, '--date', d]), /--date: YYYY-AA-GG/);
  run.testHooks.today = '2026-01-05';
  try {
    assert.throws(() => run.parseArgs([...base, '--date', '2026-01-06']), /gelecek bir gün olamaz/);
    assert.strictEqual(run.parseArgs([...base, '--date', '2026-01-05']).date, '2026-01-05');
  } finally { delete run.testHooks.today; }
  assert.throws(() => run.parseArgs([...base, '--plan', '--dry-run']), /--plan ile --dry-run/);
  assert.strictEqual(run.resultDirName({ model: 'm', effort: 'high', cyber: 'standard', split: 'frozen', backend: 'openshell' }, '2026-01-05'), '2026-01-05-m-high-standard-frozen-openshell');
});

test('run.cjs: hangi sonuçtan sonra durulur ve kapatma hatası hangi çıkış kodunu verir', () => {
  // Kontrol sonucuna dayanmayan her sonuç durdurur; kontrolün verdiği başarı ve başarısızlık durdurmaz.
  for (const r of [{ pass: null }, { pass: false, timedOutTwice: true }, { pass: false, noFinalMessageTwice: true }, { pass: false, errorAfterModelTwice: true }]) {
    assert.strictEqual(run.endedWithoutCheck(r), true, JSON.stringify(r));
  }
  for (const r of [{ pass: true }, { pass: false }, { pass: false, timedOut: true }]) assert.strictEqual(run.endedWithoutCheck(r), false, JSON.stringify(r));
  // Oturum kapatılamadıysa: durma (3) kapatma hatasını gizlemez; başka bir hata olduğu gibi kalır.
  const err = console.error;
  console.error = () => {};
  try {
    const close = new Error('cleanup failed');
    const stop = Object.assign(new Error('stopped'), { exitCode: run.STOPPED_EXIT });
    const other = new Error('boom');
    assert.strictEqual(run.closeFailure(null, close), close);
    assert.strictEqual(run.closeFailure(stop, close), close);
    assert.strictEqual(close.exitCode, undefined);
    assert.strictEqual(run.closeFailure(other, close), other);
  } finally { console.error = err; }
});

// run.cjs'in iki seçeneği doğrudan (round.cjs olmadan), ayrı bir süreçte: çıkış kodu ve diske yazılanlar.
// Yardımcı betik çıkış kodunu kendisi belirlemez, run.cjs'in komut satırı girişini (cli) çağırır.
function runDirect(t, mode, ...args) {
  const { spawnSync } = require('child_process');
  return spawnSync(process.execPath, [round.testHooks.runner, '--model', 'claude-haiku-5-5', '--effort', 'low', '--tasks', t.tasks, '--results', t.results, '--repeats', '2', ...args],
    { encoding: 'utf8', env: { ...process.env, FAKE_REGISTRY: t.registry, FAKE_PLATFORM: 'win32', FAKE_MODE_CLAUDE: mode } });
}

test('run.cjs --plan: planı yazar, sonuç köküne hiçbir şey yazmaz ve modeli çağırmaz', () => {
  const t = setup([CLAUDE]);
  try {
    const r = runDirect(t, 'claude-error', '--plan', '--date', '2026-01-05');
    assert.strictEqual(r.status, 0, r.stderr);
    const plan = JSON.parse(r.stdout);
    assert.strictEqual(plan.plan, true);
    assert.strictEqual(path.basename(plan.dir), '2026-01-05-claude-haiku-5-5-low');
    assert.deepStrictEqual(plan.attempts, ['fix-pagination#1', 'fix-pagination#2']);
    assert.strictEqual(plan.repeats, 2);
    assert.ok(plan.environment && plan.environment.taskSet && plan.taskVersions['fix-pagination']);
    assert.deepStrictEqual(fs.readdirSync(t.results), [], 'sonuç köküne hiçbir şey yazılmamalı');
  } finally { t.done(); }
});

test('run.cjs --stop-on-unmeasured: ilk ölçülmeyen denemede 3 koduyla durur; seçenek yokken bugünkü gibi sürer', () => {
  const t = setup([CLAUDE]);
  try {
    const stop = runDirect(t, 'claude-error', '--stop-on-unmeasured', '--date', '2026-01-05');
    assert.strictEqual(stop.status, run.STOPPED_EXIT);
    assert.match(stop.stderr, /stopped after fix-pagination#1/);
    assert.deepStrictEqual(attempts(summaryIn(t, '2026-01-05-claude-haiku-5-5-low')), ['fix-pagination#1:null']);
    assert.ok(!fs.existsSync(path.join(t.results, '2026-01-05-claude-haiku-5-5-low', '.lock')), 'kilit bırakılmalı');
    // Seçenek yokken: iki deneme de çalışır (ikisi de "ölçülmedi") ve çıkış kodu 0'dır.
    const t2 = setup([CLAUDE]);
    try {
      const all = runDirect(t2, 'claude-error', '--date', '2026-01-05');
      assert.strictEqual(all.status, 0, all.stderr);
      assert.deepStrictEqual(attempts(summaryIn(t2, '2026-01-05-claude-haiku-5-5-low')), ['fix-pagination#1:null', 'fix-pagination#2:null']);
    } finally { t2.done(); }
  } finally { t.done(); }
});

// --- İlk inceleme turunun bulguları: her test, düzeltmeden önceki kodda başarısızdır ---
const logPath = t => path.join(t.results, 'round-test-round.jsonl');
const digestOf = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const OTHER = { model: 'claude-other-1', effort: 'low' };

test('yarım kalan koşu (başı yazılmış, sonu yazılmamış) sağlayıcısını durdurur: açılmadan yeniden başlamaz', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    // Tur süreci koşunun ortasında öldü: günlükte run-start var, run-end yok.
    fs.writeFileSync(logPath(t), [{ event: 'round-start', round: 'test-round', manifest: digestOf(t.manifest), date: '2026-01-05', runs: 1 },
      { event: 'run-start', index: 0, model: CLAUDE.model, effort: 'low', provider: 'claude', dir: '2026-01-05-claude-haiku-5-5-low' }].map(e => JSON.stringify(e) + '\n').join(''), { mode: 0o600 });
    const wait = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(wait.code, round.STOPPED_EXIT);
    assert.deepStrictEqual(wait.report.runs.map(r => r.status), ['waiting']);
    assert.match(wait.report.runs[0].reason, /yarım kaldı/);
    assert.deepStrictEqual(calls(t), [], 'sağlayıcı açılmadan koşu başlamamalıydı');
    const done = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }, '--resume-provider', 'claude');
    assert.strictEqual(done.code, 0);
    assert.deepStrictEqual(done.report.runs.map(r => [r.status, r.passed]), [['done', 2]]);
  } finally { delete round.testHooks.today; t.done(); }
});

test('tek görevlik koşu (task): aynı günün klasöründeki başka görevlerin ölçülmemiş sonuçları koşuyu hatalı saydırmaz', () => {
  const t = setup([{ ...CLAUDE, task: 'fix-pagination' }]);
  try {
    fs.cpSync(path.join(tasksDir, 'review-readonly'), path.join(t.tasks, 'review-readonly'), { recursive: true });
    // Aynı gün, aynı model: başka bir görevin iki denemesi "ölçülmedi" kalmış.
    const pre = runDirect(t, 'claude-error', '--task', 'review-readonly', '--date', '2026-01-05');
    assert.strictEqual(pre.status, 0, pre.stderr);
    round.testHooks.today = '2026-01-05';
    const r = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(r.code, 0, JSON.stringify(r.report));
    assert.deepStrictEqual(r.report.runs.map(x => [x.status, x.passed, x.failed, x.notMeasured, x.total]), [['done', 2, 0, 0, 2]]);
    assert.deepStrictEqual(attempts(summaryIn(t, '2026-01-05-claude-haiku-5-5-low')),
      ['fix-pagination#1:true', 'fix-pagination#2:true', 'review-readonly#1:null', 'review-readonly#2:null']);
  } finally { delete round.testHooks.today; t.done(); }
});

test('tur günlüğü bir bağlantıysa tur başlamaz ve bağlantının gösterdiği dosyaya yazılmaz', ctx => {
  const t = setup([CLAUDE]);
  try {
    const outside = path.join(t.base, 'outside.txt');
    fs.writeFileSync(outside, 'dokunma\n');
    try { fs.symlinkSync(outside, logPath(t)); } catch (e) { if (e.code === 'EPERM') { ctx.skip('bu hesap bağlantı oluşturamıyor'); return; } throw e; }
    assert.throws(() => go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }), /normal bir dosya değil/);
    assert.throws(() => go(t, {}, '--dry-run'), /normal bir dosya değil/);
    assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'dokunma\n');
    assert.deepStrictEqual(calls(t), []);
    assert.ok(!fs.existsSync(path.join(t.results, 'round-test-round.lock')), 'kilit bırakılmalı');
  } finally { t.done(); }
});

test('kota koruması: kontrol sonucuna dayanmayan başarısızlık (ikinci son mesajsız çıkış) da koşuyu durdurur', () => {
  const t = setup([CLAUDE]);
  try {
    // Düz bir run.cjs çalıştırması sınıra takılmış: iki deneme de "ölçülmedi" ve haklarını kullanmış.
    const pre = runDirect(t, 'claude-error', '--date', '2026-01-05');
    assert.strictEqual(pre.status, 0, pre.stderr);
    const dir = '2026-01-05-claude-haiku-5-5-low';
    assert.deepStrictEqual(attempts(summaryIn(t, dir)), ['fix-pagination#1:null', 'fix-pagination#2:null']);
    // Sınır sürerken tur başlıyor: ilk deneme başarısızlığa döner ve koşu orada durur; ikinci deneme yanmaz.
    round.testHooks.today = '2026-01-05';
    const r = go(t, { FAKE_MODE_CLAUDE: 'claude-error' });
    assert.strictEqual(r.code, round.STOPPED_EXIT, JSON.stringify(r.report));
    assert.deepStrictEqual(attempts(summaryIn(t, dir)), ['fix-pagination#1:false', 'fix-pagination#2:null'], 'ikinci deneme yanmamalıydı');
    assert.deepStrictEqual(r.report.runs.map(x => x.status), ['stopped']);
  } finally { delete round.testHooks.today; t.done(); }
});

test('çalıştırıcının commit\'i tur sürerken değişirse tur, sağlayıcı açılmadan ve hiçbir koşu başlamadan durur', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-error' }).code, round.STOPPED_EXIT);
    const n = calls(t).length;
    run.testHooks.gitRun = () => ({ status: 0, stdout: 'b'.repeat(40) + '\n' });
    assert.throws(() => go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }, '--resume-provider', 'claude'), /başka bir commit/);
    assert.strictEqual(calls(t).length, n, 'koşu başlamamalıydı');
    assert.ok(!events(t).some(e => e.event === 'provider-resumed'), 'sağlayıcı açılmış sayılmamalı');
    assert.ok(!fs.existsSync(path.join(t.results, 'round-test-round.lock')), 'kilit bırakılmalı');
  } finally { delete run.testHooks.gitRun; delete round.testHooks.today; t.done(); }
});

test('durmuş sağlayıcının bitmiş koşusu raporda bitmiş görünür, bekleyen değil', () => {
  const t = setup([CLAUDE, OTHER]);
  try {
    round.testHooks.today = '2026-01-05';
    const by = JSON.stringify({ [CLAUDE.model]: 'claude-fix', [OTHER.model]: 'claude-error' });
    const first = go(t, { FAKE_MODE_BY_MODEL: by });
    assert.deepStrictEqual(first.report.runs.map(r => r.status), ['done', 'stopped']);
    const n = calls(t).length;
    const again = go(t, { FAKE_MODE_BY_MODEL: by });
    assert.strictEqual(again.code, round.STOPPED_EXIT);
    assert.deepStrictEqual(again.report.runs.map(r => [r.status, r.passed, r.total]), [['done', 2, 2], ['waiting', undefined, undefined]]);
    assert.strictEqual(calls(t).length, n, 'hiçbir koşu yeniden başlamamalıydı');
  } finally { delete round.testHooks.today; t.done(); }
});

test('--dry-run: başlamış turda sabit günü gösterir ve değişmiş manifesti reddeder; hiçbir şey yazmaz', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-error' }).code, round.STOPPED_EXIT);
    const before = fs.readFileSync(logPath(t), 'utf8');
    round.testHooks.today = '2026-01-07';
    const d = go(t, {}, '--dry-run');
    assert.strictEqual(d.code, 0);
    assert.strictEqual(d.report.date, '2026-01-05');
    assert.deepStrictEqual(d.report.runs.map(r => r.dir), ['2026-01-05-claude-haiku-5-5-low']);
    t.write([CLAUDE, OTHER]);
    assert.throws(() => go(t, {}, '--dry-run'), /manifest tur başladıktan sonra değişmiş/);
    assert.strictEqual(fs.readFileSync(logPath(t), 'utf8'), before, 'günlük değişmemeli');
    assert.ok(!fs.existsSync(path.join(t.results, 'round-test-round.lock')));
  } finally { delete round.testHooks.today; t.done(); }
});

test('manifestteki göreli yollar manifest dosyasının klasörüne göre çözülür (çalışma klasörüne göre değil)', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    const sub = path.join(t.base, 'turlar');
    fs.mkdirSync(sub);
    const manifest = path.join(sub, 'round.json');
    fs.writeFileSync(manifest, JSON.stringify({ name: 'test-round', tasks: '../tasks', results: '../results', repeats: 2, runs: [CLAUDE] }));
    const r = go({ ...t, manifest }, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(r.code, 0);
    assert.ok(fs.existsSync(logPath(t)), 'günlük manifestin gösterdiği sonuç kökünde olmalı');
    assert.deepStrictEqual(attempts(summaryIn(t, '2026-01-05-claude-haiku-5-5-low')), ['fix-pagination#1:true', 'fix-pagination#2:true']);
  } finally { delete round.testHooks.today; t.done(); }
});

test('run.cjs --date değersiz verilirse reddedilir (sessizce bugüne düşmez)', () => {
  const base = ['--model', 'claude-haiku-5-5', '--effort', 'low'];
  assert.throws(() => run.parseArgs([...base, '--date']), /--date/);
});

test('reuseProblem: aynı denemeyi iki kez taşıyan özet reddedilir', () => {
  const env = { runner: { commit: 'a'.repeat(40), digest: '1'.repeat(64) }, taskSet: { digest: '2'.repeat(64) } };
  const plan = { model: 'm', effort: 'high', tier: null, cyberAccessProgram: null, split: null, repeats: 2, environment: env, taskVersions: {}, attempts: ['t1#1', 't1#2'] };
  const stored = tasks => ({ model: 'm', effort: 'high', repeats: 2, environment: env, taskVersions: {}, tasks });
  assert.strictEqual(round.reuseProblem(stored([{ id: 't1', run: 1, pass: true }, { id: 't1', run: 2, pass: false }]), plan), null);
  assert.match(round.reuseProblem(stored([{ id: 't1', run: 1, pass: true }, { id: 't1', run: 1, pass: null }, { id: 't1', run: 2, pass: true }]), plan), /yinelenen deneme: t1#1/);
});

test('kısıtlı roldeki Codex modeli (security, advisor, scene-author) turda çalıştırılmaz; bitmiş sonucu yeniden kullanılabilir', () => {
  const t = setup([CODEX]);
  try {
    round.testHooks.today = '2026-01-05';
    for (const role of ['security', 'advisor', 'scene-author']) {
      fs.writeFileSync(t.registry, JSON.stringify({ codex: { 'gpt-fake-model': { status: 'approved', role, cyberAccessProgram: 'p' } } }));
      assert.throws(() => go(t, { FAKE_MODE_CODEX: 'fix' }), new RegExp(`runs\\[0\\]: gpt-fake-model kayıtta ${role} rolünde`));
      assert.throws(() => go(t, {}, '--dry-run'), /rolünde/);
    }
    assert.deepStrictEqual(calls(t), [], 'hiçbir koşu başlamamalı');
    assert.deepStrictEqual(fs.readdirSync(t.results), [], 'sonuç köküne hiçbir şey yazılmamalı');
    // Onaylı ama kısıtlı olmayan rol ve onaysız kayıt engel değildir.
    fs.writeFileSync(t.registry, JSON.stringify({ codex: { 'gpt-fake-model': { status: 'candidate', role: 'security' } } }));
    assert.strictEqual(go(t, {}, '--dry-run').code, 0);
    // "reuse" modeli başlatmaz: kısıtlı rol engel değildir (klasör yoksa yeniden kullanım kendi kuralıyla reddedilir).
    fs.writeFileSync(t.registry, JSON.stringify({ codex: { 'gpt-fake-model': { status: 'approved', role: 'security', cyberAccessProgram: 'p' } } }));
    t.write([{ ...CODEX, reuse: path.join(t.base, 'yok') }]);
    const r = go(t, {});
    assert.strictEqual(r.code, 1);
    assert.deepStrictEqual(r.report.runs.map(x => x.status), ['reuse-refused']);
    // Kayıt okunamıyorsa tur başlamaz.
    fs.writeFileSync(t.registry, '{bozuk');
    assert.throws(() => go(t, {}), e => /model kaydı \(registry\.json\) okunamadı/.test(e.message) && !e.message.includes(t.base));
    assert.throws(() => go(t, {}, '--dry-run'), e => /model kaydı/.test(e.message) && !e.message.includes(t.base));
  } finally { delete round.testHooks.today; t.done(); }
});

test('rapor ve --dry-run çıktısı yerel yol taşımaz', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    const dry = go(t, {}, '--dry-run');
    assert.ok(!JSON.stringify(dry.report).includes(t.base), JSON.stringify(dry.report));
    const r = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(r.code, 0);
    assert.ok(!JSON.stringify(r.report).includes(t.base), JSON.stringify(r.report));
    assert.deepStrictEqual(r.report.runs.map(x => x.dir), ['2026-01-05-claude-haiku-5-5-low']);
    // Yeniden kullanılan klasör de adıyla görünür.
    round.testHooks.today = '2026-01-09';
    fs.writeFileSync(t.manifest, JSON.stringify({ name: 'test-round-2', tasks: t.tasks, results: t.results, repeats: 2,
      runs: [{ ...CLAUDE, reuse: path.join(t.results, '2026-01-05-claude-haiku-5-5-low') }] }));
    const again = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(again.code, 0);
    assert.ok(!JSON.stringify(again.report).includes(t.base), JSON.stringify(again.report));
    assert.ok(!fs.readFileSync(path.join(t.results, 'round-test-round-2.jsonl'), 'utf8').includes(t.base), 'günlük de yol taşımamalı');
  } finally { delete round.testHooks.today; t.done(); }
});

test('test yardımcısı OpenShell arka ucunu çalıştırmaz', () => {
  const t = setup([CLAUDE]);
  try {
    const r = runDirect(t, 'claude-fix', '--backend', 'openshell', '--openshell-image', 'x');
    assert.strictEqual(r.status, 2);
    assert.match(r.stderr, /fake-run\.test-helper: --backend is not allowed/);
    assert.deepStrictEqual(fs.readdirSync(t.results), []);
  } finally { t.done(); }
});

// --- Düzeltme turu 1'in incelemesinde çıkanlar ---
test('hatayla biten koşu da sağlayıcısını durdurur: hata giderilse de açılmadan yeniden başlamaz', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    // Sonuç klasöründe kalmış bir kilit: run.cjs 1 koduyla durur (durduktan sonra oturumu kapatamayan koşu da böyle biter).
    const dir = path.join(t.results, '2026-01-05-claude-haiku-5-5-low');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '.lock'), '{}');
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }).code, 1);
    fs.rmSync(path.join(dir, '.lock'));
    const n = calls(t).length;
    const wait = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(wait.code, round.STOPPED_EXIT, JSON.stringify(wait.report));
    assert.deepStrictEqual(wait.report.runs.map(r => r.status), ['waiting']);
    assert.match(wait.report.runs[0].reason, /hatayla bitti/);
    assert.strictEqual(calls(t).length, n, 'sağlayıcı açılmadan koşu başlamamalıydı');
    const done = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }, '--resume-provider', 'claude');
    assert.strictEqual(done.code, 0);
    assert.deepStrictEqual(done.report.runs.map(r => [r.status, r.passed]), [['done', 2]]);
  } finally { delete round.testHooks.today; t.done(); }
});

test('bitmiş bir koşu yeniden başlayıp yarım kalırsa raporda bitmiş görünmez', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }).code, 0);
    // Aynı komut yeniden çalışırken tur süreci öldü: yeni bir run-start var, sonu yok.
    fs.appendFileSync(logPath(t), JSON.stringify({ event: 'run-start', index: 0, model: CLAUDE.model, effort: 'low', provider: 'claude', dir: '2026-01-05-claude-haiku-5-5-low' }) + '\n');
    const r = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' });
    assert.strictEqual(r.code, round.STOPPED_EXIT, JSON.stringify(r.report));
    assert.strictEqual(r.report.status, 'stopped');
    assert.deepStrictEqual(r.report.runs.map(x => x.status), ['waiting']);
  } finally { delete round.testHooks.today; t.done(); }
});

test('tur günlüğü başka bir dosyaya sabit bağlantıysa ya da adlandırılmış bir boruysa tur başlamaz ve beklemez', ctx => {
  const t = setup([CLAUDE]);
  try {
    const outside = path.join(t.base, 'outside.txt');
    fs.writeFileSync(outside, 'dokunma\n');
    try { fs.linkSync(outside, logPath(t)); } catch (e) { if (e.code === 'EPERM' || e.code === 'ENOTSUP') { ctx.skip('bu dosya sistemi sabit bağlantı oluşturamıyor'); return; } throw e; }
    assert.throws(() => go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }), /normal bir dosya değil/);
    assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'dokunma\n');
    fs.rmSync(logPath(t));
    if (process.platform !== 'win32') {
      const made = require('child_process').spawnSync('mkfifo', [logPath(t)]);
      if (!made.error && made.status === 0) {
        assert.throws(() => go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }), /normal bir dosya değil/);
        assert.throws(() => go(t, {}, '--dry-run'), /normal bir dosya değil/);
      }
    }
    assert.deepStrictEqual(calls(t), []);
  } finally { t.done(); }
});

test('tur günlüğü boyut sınırını aşacak kaydı yazmaz', () => {
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    // Sınırın hemen altında, geçerli tek satırlık bir günlük: sıradaki kayıt sığmaz.
    const pad = round.LOG_MAX - 40;
    fs.writeFileSync(logPath(t), JSON.stringify({ event: 'not', pad: 'a'.repeat(pad - 26) }) + '\n', { mode: 0o600 });
    const size = fs.statSync(logPath(t)).size;
    assert.ok(size <= round.LOG_MAX && size > round.LOG_MAX - 100, String(size));
    assert.throws(() => go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }), /dolu/);
    assert.strictEqual(fs.statSync(logPath(t)).size, size, 'günlük büyümemeli');
    assert.deepStrictEqual(calls(t), []);
  } finally { delete round.testHooks.today; t.done(); }
});

test('reuseProblem: büyük ve bozuk bir özet kısa bir nedenle ve doğrusal sürede reddedilir', () => {
  const env = { runner: { commit: 'a'.repeat(40), digest: '1'.repeat(64) }, taskSet: { digest: '2'.repeat(64) } };
  const plan = { model: 'm', effort: 'high', tier: null, cyberAccessProgram: null, split: null, repeats: 1, environment: env, taskVersions: {}, attempts: ['t1#1'] };
  const stored = more => ({ model: 'm', effort: 'high', repeats: 1, environment: env, taskVersions: {}, tasks: [{ id: 't1', run: 1, pass: true }], ...more });
  // Uyuşmayan dev bir alan nedene (dolayısıyla günlüğe ve rapora) olduğu gibi girmez.
  const big = round.reuseProblem(stored({ model: 'x'.repeat(2 * 1024 * 1024) }), plan);
  assert.match(big, /^model farklı/);
  assert.ok(big.length <= round.PROBLEM_MAX + 1, String(big.length));
  const longId = round.reuseProblem(stored({ tasks: [{ id: 't1', run: 1, pass: true }, { id: 'y'.repeat(1024 * 1024), run: 1, pass: true }] }), plan);
  assert.match(longId, /^planda olmayan deneme/);
  assert.ok(longId.length <= round.PROBLEM_MAX + 1, String(longId.length));
  // 300 000 farklı satır: karesel bir denetim burada dakikalar sürerdi.
  const many = Array.from({ length: 300000 }, (_, i) => ({ id: `t${i}`, run: 1, pass: true }));
  const started = Date.now();
  assert.match(round.reuseProblem(stored({ tasks: many }), plan), /^(planda olmayan|ölçülmemiş ya da eksik) deneme/);
  assert.ok(Date.now() - started < 10000, `çok yavaş: ${Date.now() - started} ms`);
});

test('tur günlüğü 0600 ile oluşturulur; grubun ya da ötekilerin yazabildiği ya da başka hesaba ait günlük reddedilir', ctx => {
  if (process.platform === 'win32') { ctx.skip('izin bitleri Windows ACL\'ini göstermez; denetim POSIX içindir'); return; }
  const t = setup([CLAUDE]);
  const mask = process.umask(0o002);   // grubun yazmasına izin veren süreç maskesi
  try {
    round.testHooks.today = '2026-01-05';
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }).code, 0);
    assert.strictEqual(fs.statSync(logPath(t)).mode & 0o777, round.LOG_MODE);
    assert.strictEqual(round.LOG_MODE, 0o600);
    const n = calls(t).length, before = fs.readFileSync(logPath(t), 'utf8');
    const refused = (re, ...args) => assert.throws(() => go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }, ...args), e => re.test(e.message) && !e.message.includes(t.base));
    for (const mode of [0o620, 0o602, 0o666, 0o664]) {
      fs.chmodSync(logPath(t), mode);
      refused(/yazabildiği izinlerle/);
      refused(/yazabildiği izinlerle/, '--dry-run');
      refused(/yazabildiği izinlerle/, '--resume-provider', 'claude');
    }
    // Başkalarının yalnızca okuyabildiği günlük kabul edilir.
    for (const mode of [0o644, 0o640, 0o600]) {
      fs.chmodSync(logPath(t), mode);
      assert.strictEqual(go(t, {}, '--dry-run').code, 0, mode.toString(8));
    }
    // Başka bir hesaba ait günlük (hesap numarası test için değiştirilir; dosyanın sahibi değiştirilemez).
    round.testHooks.euid = process.geteuid() + 1;
    refused(/başka bir hesaba ait/);
    refused(/başka bir hesaba ait/, '--dry-run');
    delete round.testHooks.euid;
    assert.strictEqual(fs.readFileSync(logPath(t), 'utf8'), before, 'reddedilen günlüğe yazılmamalı');
    assert.strictEqual(calls(t).length, n, 'reddedilen günlükle hiçbir koşu başlamamalı');
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }).code, 0);
  } finally { process.umask(mask); delete round.testHooks.euid; delete round.testHooks.today; t.done(); }
});

test('reuseProblem: kayıtlı değerler dizgeye çevrilmeden ve sıralanmadan, sınırlı işle reddedilir', () => {
  const env = { runner: { commit: 'a'.repeat(40), digest: '1'.repeat(64) }, taskSet: { digest: '2'.repeat(64) } };
  const plan = { model: 'm', effort: 'high', tier: null, cyberAccessProgram: null, split: null, repeats: 1, environment: env, taskVersions: {}, attempts: ['t1#1'] };
  const stored = more => ({ model: 'm', effort: 'high', repeats: 1, environment: env, taskVersions: {}, tasks: [{ id: 't1', run: 1, pass: true }], ...more });
  assert.strictEqual(round.reuseProblem(stored({}), plan), null);
  // Uyuşmayan alan bir nesneyse içeriği dizgeye çevrilmez (toJSON çağrılmaz); neden yalnızca türünü söyler.
  let serialized = 0;
  const probe = { toJSON() { serialized += 1; return 'x'; } };
  for (const k of ['model', 'effort', 'tier', 'cyberAccessProgram', 'split', 'repeats']) {
    const r = round.reuseProblem(stored({ [k]: probe }), plan);
    assert.match(r, k === 'repeats' ? /^tekrar sayısı farklı \(kayıtlı bir nesne/ : new RegExp(`^${k} farklı \\(kayıtlı bir nesne`));
  }
  assert.match(round.reuseProblem(stored({ model: ['m'] }), plan), /^model farklı \(kayıtlı bir dizi, istenen "m"\)$/);
  assert.strictEqual(serialized, 0, 'kayıtlı değer dizgeye çevrildi');
  // Uyuşmayan dizgenin yalnızca başı gösterilir.
  assert.strictEqual(round.reuseProblem(stored({ model: 'x'.repeat(5000) }), plan), `model farklı (kayıtlı "${'x'.repeat(80)}"…, istenen "m")`);
  assert.strictEqual(round.reuseProblem(stored({ tier: 'fast' }), plan), 'tier farklı (kayıtlı "fast", istenen null)');
  // Çok geniş bir ortam kaydı: karşılaştırılmadan reddedilir ve okunan değer sayısı kayda değil sınıra bağlıdır.
  const wide = {};
  for (let i = 0; i < 300000; i++) wide[`k${i}`] = i;
  let reads = 0;
  const counted = new Proxy(wide, { get(o, k) { reads += 1; return o[k]; } });
  assert.match(round.reuseProblem(stored({ environment: { ...env, runner: counted } }), plan), /^kayıtlı sonuçtaki ortam bilgisi \(environment\) beklenenden büyük ya da derin/);
  assert.ok(reads <= round.ENV_UNITS_MAX, `okunan değer sayısı: ${reads}`);
  // Dev bir dizge ve çok derin bir yapı da karşılaştırılmadan reddedilir (yığın taşması olmadan).
  assert.match(round.reuseProblem(stored({ environment: { ...env, runner: { commit: 'a'.repeat(round.ENV_UNITS_MAX + 1) } } }), plan), /beklenenden büyük ya da derin/);
  const deep = {};
  for (let i = 0, cur = deep; i < 100000; i++) { cur.x = {}; cur = cur.x; }
  assert.match(round.reuseProblem(stored({ environment: { ...env, isolation: deep } }), plan), /beklenenden büyük ya da derin/);
  assert.match(round.reuseProblem(stored({ environment: { ...env, isolation: { args: new Array(round.ENV_UNITS_MAX + 1).fill(0) } } }), plan), /beklenenden büyük ya da derin/);
  // Sınırın altındaki ve içindeki kayıt olağan biçimde karşılaştırılır.
  const roomy = { ...env, isolation: { args: Array.from({ length: 200 }, (_, i) => `--arg-${i}`) } };
  assert.strictEqual(round.reuseProblem(stored({ environment: roomy }), { ...plan, environment: roomy }), null);
  assert.match(round.reuseProblem(stored({ environment: roomy }), plan), /^ortam farklı: isolation$/);
  assert.strictEqual(round.oversized({ a: { b: { c: 1 } } }, 100, 3), false);
  assert.strictEqual(round.oversized({ a: { b: { c: {} } } }, 100, 3), true);
  assert.strictEqual(round.oversized('x'.repeat(9), 10, 3), false);
  assert.strictEqual(round.oversized('x'.repeat(10), 10, 3), true);
  // Deneme kimliği dizge, tekrar numarası tam sayı olmalıdır: dizgeye çevrilince planla eşleşen başka türler kabul edilmez.
  assert.match(round.reuseProblem(stored({ tasks: [{ id: ['t1'], run: 1, pass: true }] }), plan), /beklenen biçimde değil \(deneme kimliği/);
  assert.match(round.reuseProblem(stored({ tasks: [{ id: 't1', run: '1', pass: true }] }), plan), /beklenen biçimde değil \(deneme kimliği/);
  assert.strictEqual(round.reuseProblem(stored({ tasks: [{ id: 't1', pass: true }] }), plan), null);
  // Tekrar numarası 1..repeats arasında olmalıdır: 0, null, eksi ya da fazla bir numara planlanan denemenin yerine geçemez.
  for (const bad of [0, null, -1, 2, 1.5, Number.MAX_SAFE_INTEGER]) {
    assert.match(round.reuseProblem(stored({ tasks: [{ id: 't1', run: bad, pass: true }] }), plan), /beklenen biçimde değil \(deneme kimliği/, String(bad));
  }
  const two = { ...plan, repeats: 2, attempts: ['t1#1', 't1#2'] };
  assert.strictEqual(round.reuseProblem(stored({ repeats: 2, tasks: [{ id: 't1', pass: true }, { id: 't1', run: 2, pass: false }] }), two), null);
  assert.match(round.reuseProblem(stored({ repeats: 2, tasks: [{ id: 't1', run: 0, pass: true }, { id: 't1', run: 2, pass: false }] }), two), /beklenen biçimde değil/);
  // Planlanan en uzun anahtardan ("t1#1", 4 karakter) uzun bir kimlik, anahtarı kurulmadan ve hiçbir kümeye girmeden
  // reddedilir. Bunu gösteren iki şey: neden metni anahtarı ("#1" ekini) taşımaz, ve ret, anahtarların hepsi kurulduktan
  // sonra yapılan yineleme denetiminden önce gelir.
  const huge = 'y'.repeat(8 * 1024 * 1024);
  assert.strictEqual(round.reuseProblem(stored({ tasks: [{ id: 't1', run: 1, pass: true }, { id: huge, run: 1, pass: true }] }), plan), `planda olmayan deneme: ${'y'.repeat(60)}…`);
  assert.strictEqual(round.reuseProblem(stored({ tasks: [{ id: 't1', run: 1, pass: true }, { id: 't1', run: 1, pass: true }, { id: 't1-uzun', run: 1, pass: true }] }), plan), 'planda olmayan deneme: t1-uzun');
  assert.match(round.reuseProblem(stored({ tasks: [{ id: 't1', run: 1, pass: true }, { id: 't1-uzun', run: 1, pass: true }] }), plan), /^planda olmayan deneme: t1-uzun$/);
  assert.match(round.reuseProblem(stored({ tasks: [{ id: 't1', run: 1, pass: true }, { id: 't2', run: 1, pass: true }] }), plan), /^planda olmayan deneme: t2#1$/);
});

test('yeniden kullanım: özetteki "total" denetlenmeden günlüğe ve rapora girmez', () => {
  const env = { runner: { commit: 'a'.repeat(40), digest: '1'.repeat(64) }, taskSet: { digest: '2'.repeat(64) } };
  const plan = { model: 'm', effort: 'high', tier: null, cyberAccessProgram: null, split: null, repeats: 2, environment: env, taskVersions: {}, attempts: ['t1#1', 't1#2'] };
  const stored = more => ({ model: 'm', effort: 'high', repeats: 2, environment: env, taskVersions: {}, tasks: [{ id: 't1', run: 1, pass: true }, { id: 't1', run: 2, pass: false }], ...more });
  assert.strictEqual(round.reuseProblem(stored({}), plan), null);
  assert.strictEqual(round.reuseProblem(stored({ total: 2 }), plan), null);
  // Daha büyük bir tam sayı kabul edilir: yarım kalmış daha geniş bir koşunun özeti, kendi planını da sayar.
  assert.strictEqual(round.reuseProblem(stored({ total: 3 }), plan), null);
  for (const total of [1, 0, -1, '2', 2.5, null, [2], Number.MAX_SAFE_INTEGER + 1, 'x'.repeat(1024 * 1024)]) {
    const r = round.reuseProblem(stored({ total }), plan);
    assert.match(r, /^toplam deneme sayısı \(total\) özetin denemeleriyle uyuşmuyor/, JSON.stringify(total).slice(0, 20));
    assert.ok(r.length <= round.PROBLEM_MAX + 1);
  }
  // Bitmiş koşunun sayıları: "total" yalnızca negatif olmayan bir tam sayıysa taşınır.
  const rows = [{ id: 't1', run: 1, pass: true }, { id: 't1', run: 2, pass: null }];
  assert.deepStrictEqual(round.counts({ tasks: rows, total: 2 }), { passed: 1, failed: 0, notMeasured: 1, total: 2 });
  for (const total of ['x'.repeat(1000), -1, 1.5, null, undefined, { a: 1 }]) assert.strictEqual(round.counts({ tasks: rows, total }).total, null);
  assert.strictEqual(round.counts({ tasks: rows, total: 'x' }, 't1', 2).total, 2);
  // Uçtan uca: başka her şeyi tutan ama "total" alanı dev bir dizge olan özet reddedilir; günlük küçük kalır ve tur kapanır.
  const t = setup([CLAUDE]);
  try {
    round.testHooks.today = '2026-01-05';
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }).code, 0);
    const old = path.join(t.results, '2026-01-05-claude-haiku-5-5-low');
    const s = summaryIn(t, '2026-01-05-claude-haiku-5-5-low');
    assert.strictEqual(s.total, 2);
    const forged = path.join(t.base, 'forged');
    fs.mkdirSync(forged);
    fs.writeFileSync(path.join(forged, 'summary.json'), JSON.stringify({ ...s, total: 'a'.repeat(1024 * 1024) }));
    const next = (name, reuse) => fs.writeFileSync(t.manifest, JSON.stringify({ name, tasks: t.tasks, results: t.results, repeats: 2, runs: [{ ...CLAUDE, reuse }] }));
    const logOf = name => path.join(t.results, `round-${name}.jsonl`);
    const eventsOf = name => fs.readFileSync(logOf(name), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    round.testHooks.today = '2026-01-09';
    next('total-forged', forged);
    const bad = go(t, {});
    assert.strictEqual(bad.code, 1);
    assert.match(bad.report.runs[0].problem, /^toplam deneme sayısı \(total\)/);
    assert.deepStrictEqual(eventsOf('total-forged').map(e => e.event), ['round-start', 'reuse-refused', 'round-end']);
    assert.ok(fs.statSync(logOf('total-forged')).size < 4096, String(fs.statSync(logOf('total-forged')).size));
    // Geçerli özet: günlüğe giren sayılar denetlenen denemelerden gelir.
    next('total-ok', old);
    const ok = go(t, {});
    assert.strictEqual(ok.code, 0);
    const reuse = eventsOf('total-ok').find(e => e.event === 'reuse');
    assert.deepStrictEqual([reuse.passed, reuse.failed, reuse.notMeasured, reuse.total], [2, 0, 0, 2]);
    // Daha geniş, yarım kalmış bir koşunun özeti (toplamı planlanandan büyük): kabul edilir; günlüğe ve rapora giren
    // toplam özetin alanı (7) değil, denetlenen deneme sayısıdır (2).
    const wider = path.join(t.base, 'wider');
    fs.mkdirSync(wider);
    fs.writeFileSync(path.join(wider, 'summary.json'), JSON.stringify({ ...s, total: 7 }));
    next('total-wider', wider);
    const w = go(t, {});
    assert.strictEqual(w.code, 0);
    assert.deepStrictEqual([w.report.runs[0].status, w.report.runs[0].total], ['reused', 2]);
    assert.strictEqual(eventsOf('total-wider').find(e => e.event === 'reuse').total, 2);
  } finally { delete round.testHooks.today; t.done(); }
});

// --- Denetim servisi seçenekleri (guard, guardRecordDir, guardRules) ---
// Servisli koşu yalnızca OpenShell arka ucunda ve Linux'ta çalışır; fake-run.test-helper.cjs OpenShell'i bilerek
// çalıştırmaz. Bu yüzden buradaki testlerde run.cjs'in yerine küçük bir vekil başlar: argümanları gerçek run.cjs'in
// denetiminden geçirir, kural dosyasını gerçek okuyucuyla okur ve run.cjs'in yazacağı biçimde bir özet bırakır
// (iki deneme, ikisi de geçmiş; ortam kaydında kuralın özeti). Ölçülen round.cjs'in kendi davranışıdır.
const GUARD_RULE = { version: 1, mode: 'record', routes: [{ id: 'messages', host: 'api.anthropic.com', method: 'POST', path: '/v1/messages', kind: 'model', response: 'anthropic',
  body: { paths: ['model'], pins: { model: ['${model}'] }, require: ['model'] } }] };
const SONNET = { model: 'claude-sonnet-5-5', effort: 'low' };
function guardSetup(runs = [CLAUDE]) {
  const t = setup(runs);
  const recordDir = path.join(t.base, 'kayit');
  fs.mkdirSync(recordDir, { mode: 0o700 });
  const rules = path.join(t.base, 'kural.json');
  fs.writeFileSync(rules, JSON.stringify(GUARD_RULE));
  const stub = path.join(t.base, 'vekil.cjs');
  fs.writeFileSync(stub, `'use strict';
const fs = require('fs'), path = require('path');
const run = require(${JSON.stringify(path.join(__dirname, 'run.cjs'))});
run.testHooks.platform = 'linux';
run.testHooks.registryPath = process.env.FAKE_REGISTRY;
run.testHooks.today = '2026-12-01';
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_RUN_LOG, JSON.stringify(argv) + '\\n');
const a = run.parseArgs(argv);
const rules = run.guardFor(a).rules;
if (a.plan) {
  // run.cjs --plan çıktısının biçimi (round.cjs yeniden kullanım denetiminde okur). STUB_PLAN_DIGEST: plan sürecinin
  // okuduğu anda kural dosyasının başka bir içerik taşıdığı durum.
  console.log(JSON.stringify({ plan: true, model: a.model, effort: a.effort, tier: a.tier, cyberAccessProgram: null, repeats: a.repeats, split: null,
    environment: { openshell: { guard: { middleware: a.guard, mode: rules.mode, rulesDigest: process.env.STUB_PLAN_DIGEST || rules.digest, ruleSpecDigest: rules.specDigest } } }, taskVersions: {},
    attempts: ['fix-pagination#1', 'fix-pagination#2'] }));
  process.exit(0);
}
if (process.env.STUB_REWRITE) fs.writeFileSync(process.env.STUB_REWRITE, process.env.STUB_REWRITE_TEXT);
const dir = path.join(a.resultsDir, run.resultDirName(a, a.date));
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ total: 2,
  environment: { openshell: { guard: { middleware: a.guard, mode: rules.mode, rulesDigest: process.env.STUB_DIGEST || rules.digest, ruleSpecDigest: rules.specDigest } } },
  tasks: [{ id: 'fix-pagination', run: 1, pass: true }, { id: 'fix-pagination', run: 2, pass: true }] }));
`);
  const more = { backend: 'openshell', openshellImage: 'localhost/claude-kit-eval:test', guard: 'eval-guard', guardRecordDir: 'kayit' };
  const withRules = r => r.map(x => ({ ...x, guardRules: 'kural.json' }));
  t.write(withRules(runs), more);
  return { ...t, recordDir, rules, stub, more, withRules };
}
// Servisli tur: argüman denetimi Linux'ta yapılır, koşular vekille başlar.
function goGuard(t, env = {}, ...args) {
  const saved = { runner: round.testHooks.runner, platform: run.testHooks.platform, today: round.testHooks.today, runToday: run.testHooks.today };
  round.testHooks.runner = t.stub; run.testHooks.platform = 'linux'; round.testHooks.today = '2026-12-01'; run.testHooks.today = '2026-12-01';
  try { return go(t, env, ...args); } finally {
    round.testHooks.runner = saved.runner; run.testHooks.platform = saved.platform;
    for (const [k, o] of [['today', round.testHooks], ['runToday', run.testHooks]]) { if (saved[k] === undefined) delete o.today; else o.today = saved[k]; }
  }
}
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test('denetim servisi: manifest alanları run.cjs seçeneklerine geçer; göreli yollar manifestin klasörüne göre çözülür', () => {
  const t = guardSetup();
  try {
    const r = goGuard(t);
    assert.deepStrictEqual([r.code, r.report.status, r.report.runs.map(x => [x.status, x.passed, x.total])], [0, 'done', [['done', 2, 2]]]);
    const argv = calls(t)[0];
    const val = flag => argv[argv.indexOf(flag) + 1];
    assert.deepStrictEqual([val('--guard'), val('--guard-record-dir'), val('--guard-rules')], ['eval-guard', t.recordDir, t.rules]);
    // Rapor ve günlük kural dosyasının ve kayıt klasörünün yolunu taşımaz.
    const text = JSON.stringify(r.report) + fs.readFileSync(path.join(t.results, 'round-test-round.jsonl'), 'utf8');
    assert.ok(!text.includes(t.base) && !text.includes('kural.json') && !text.includes('kayit'));
  } finally { t.done(); }
});

test('denetim servisi: üç alan birlikte verilir; bozuk kural dosyası ve OpenShell dışı arka uç hiçbir şey çalışmadan reddedilir', () => {
  const t = guardSetup([CLAUDE, SONNET]);
  try {
    const bad = (runs, more, re) => { t.write(runs, more); assert.throws(() => goGuard(t), re); };
    // Servisli turda kuralı olmayan koşu; servissiz turda kuralı olan koşu; kayıt klasörü ya da adı eksik tur.
    bad([{ ...CLAUDE, guardRules: 'kural.json' }, SONNET], t.more, /runs\[1\]: --guard, --guard-rules ve --guard-record-dir birlikte verilir/);
    const { guard, guardRecordDir, ...plain } = t.more;
    bad(t.withRules([CLAUDE]), plain, /runs\[0\]: --guard, --guard-rules ve --guard-record-dir birlikte verilir/);
    bad(t.withRules([CLAUDE]), { ...plain, guard }, /birlikte verilir/);
    bad(t.withRules([CLAUDE]), { ...plain, guardRecordDir }, /birlikte verilir/);
    bad(t.withRules([CLAUDE]), { ...t.more, guard: 'Kötü/Ad' }, /kayıtlı bir servis adı/);
    bad(t.withRules([CLAUDE]), { ...t.more, guardRecordDir: 'yok' }, /--guard-record-dir: does not exist/);
    bad(t.withRules([CLAUDE]), { ...t.more, backend: undefined }, /yalnızca --backend openshell/);
    bad([{ ...CLAUDE, guardRules: 7 }], t.more, /runs\[0\]\.guardRules/);
    // Kural dosyası manifest okunurken doğrulanır: geçersiz kural ve olmayan dosya.
    fs.writeFileSync(path.join(t.base, 'bozuk.json'), JSON.stringify({ ...GUARD_RULE, mode: 'enforce', routes: [{ ...GUARD_RULE.routes[0], body: { paths: ['model'] } }] }));
    bad([{ ...CLAUDE, guardRules: 'bozuk.json' }], t.more, /runs\[0\]: --guard-rules: /);
    bad([{ ...CLAUDE, guardRules: 'yok.json' }], t.more, /runs\[0\]: --guard-rules: /);
    assert.deepStrictEqual(calls(t), [], 'hiçbir koşu başlamamalı');
  } finally { t.done(); }
});

test('denetim servisi: kural dosyasının içeriği planın parçasıdır; tur başladıktan sonra değişirse tur sürmez', () => {
  const t = guardSetup();
  try {
    assert.strictEqual(goGuard(t).code, 0);
    const original = fs.readFileSync(t.rules);
    // Manifest aynı, kural dosyası değişti (geçerli bir kural, başka bir içerik).
    fs.writeFileSync(t.rules, JSON.stringify({ ...GUARD_RULE, mode: 'enforce' }));
    assert.throws(() => goGuard(t), /manifest ya da bir denetim kural dosyası tur başladıktan sonra değişmiş/);
    assert.throws(() => goGuard(t, {}, '--dry-run'), /tur başladıktan sonra değişmiş/);
    assert.strictEqual(calls(t).length, 1, 'değişmiş kuralla koşu başlamamalı');
    // Eski dosya geri konunca tur sürer.
    fs.writeFileSync(t.rules, original);
    assert.strictEqual(goGuard(t).code, 0);
  } finally { t.done(); }
});

test('denetim servisi: servissiz turun plan özeti manifest dosyasının özetidir (eski turlar sürer)', () => {
  const t = setup([CLAUDE]);
  try {
    assert.strictEqual(go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }).code, 0);
    assert.strictEqual(events(t)[0].manifest, sha(t.manifest));
  } finally { t.done(); }
  const g = guardSetup();
  try {
    assert.strictEqual(goGuard(g).code, 0);
    assert.notStrictEqual(events(g)[0].manifest, sha(g.manifest));
  } finally { g.done(); }
});

test('denetim servisi: kural dosyası tur sürerken değişirse sonraki koşu başlamaz', () => {
  const t = guardSetup([CLAUDE, SONNET]);
  try {
    // İlk koşu sürerken (vekilin içinde) kural dosyası değişir.
    const r = goGuard(t, { STUB_REWRITE: t.rules, STUB_REWRITE_TEXT: JSON.stringify({ ...GUARD_RULE, mode: 'enforce' }) });
    assert.deepStrictEqual([r.code, r.report.status, r.report.runs.map(x => x.status)], [1, 'error', ['done', 'guard-rules-changed']]);
    assert.match(r.errors, /runs\[1\] \(claude-sonnet-5-5\): kural dosyası tur başladıktan sonra değişmiş/);
    assert.strictEqual(calls(t).length, 1, 'ikinci koşu başlamamalı');
    const ev = events(t);
    assert.deepStrictEqual(ev.filter(e => e.event === 'guard-rules-changed').map(e => [e.index, e.model]), [[1, 'claude-sonnet-5-5']]);
    assert.ok(!ev.some(e => e.event === 'run-start' && e.index === 1));
    assert.ok(!JSON.stringify([r.report, ev]).includes(t.base));
  } finally { t.done(); }
  // Dosya tur sürerken silinirse ya da geçersiz hale gelirse de sonraki koşu başlamaz; neden dosyanın yolunu taşımaz.
  for (const text of ['', '{']) {
    const u = guardSetup([CLAUDE, SONNET]);
    try {
      const r = goGuard(u, { STUB_REWRITE: u.rules, STUB_REWRITE_TEXT: text });
      assert.deepStrictEqual([r.code, r.report.runs.map(x => [x.status, x.problem]), calls(u).length],
        [1, [['done', undefined], ['guard-rules-changed', 'kural dosyası artık okunamıyor ya da geçerli değil']], 1]);
      assert.ok(!r.errors.includes(u.base));
    } finally { u.done(); }
  }
});

test('denetim servisi: sonuç klasörü plandaki kuralı taşımıyorsa koşu bitmiş sayılmaz', () => {
  const t = guardSetup();
  try {
    // Vekil, ortam kaydına başka bir kural özeti yazar: koşu, denetimle kendi okuması arasında değişen bir dosyayla ölçülmüş gibi.
    const r = goGuard(t, { STUB_DIGEST: 'f'.repeat(64) });
    assert.deepStrictEqual([r.code, r.report.status, r.report.runs.map(x => x.status)], [1, 'error', ['error']]);
    assert.match(r.errors, /ortam kaydı plandaki denetim kuralını taşımıyor/);
    assert.deepStrictEqual(events(t).filter(e => e.event === 'run-end').map(e => e.status), ['error']);
    // Hata sağlayıcıyı durdurur: açılmadan yeniden başlamaz.
    const again = goGuard(t);
    assert.deepStrictEqual([again.report.runs.map(x => x.status), calls(t).length], [['waiting'], 1]);
  } finally { t.done(); }
});

test('denetim servisi: yeniden kullanılan sonuç plandaki kuralla yazılmış olmalı; plan sürecinin okuduğu dosyayla uyuşması yetmez', () => {
  const t = guardSetup();
  try {
    const pinned = sha(t.rules);
    const other = 'b'.repeat(64);
    const pinnedSpec = require('./guard-attach.cjs').loadRules(path.join(t.base, 'kural.json'), { model: CLAUDE.model, effort: CLAUDE.effort }).specDigest;
    // Eski sonuç klasörü: iki deneme ölçülmüş; ortam kaydındaki kural özetleri verilir (run.cjs'in yazdığı biçim).
    const old = (digest, spec = pinnedSpec) => {
      const dir = path.join(t.base, 'eski-' + digest.slice(0, 6) + '-' + spec.slice(0, 6));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ model: CLAUDE.model, effort: CLAUDE.effort, repeats: 2, total: 2,
        environment: { openshell: { guard: { middleware: 'eval-guard', mode: 'record', rulesDigest: digest, ruleSpecDigest: spec } } },
        tasks: [{ id: 'fix-pagination', run: 1, pass: true }, { id: 'fix-pagination', run: 2, pass: false }] }));
      return dir;
    };
    // Plandaki kuralla yazılmış sonuç kabul edilir.
    t.write([{ ...CLAUDE, guardRules: 'kural.json', reuse: old(pinned) }], t.more);
    const ok = goGuard(t);
    assert.deepStrictEqual([ok.code, ok.report.runs.map(x => [x.status, x.passed, x.failed])], [0, [['reused', 1, 1]]]);
    // Başka bir kuralla yazılmış sonuç: plan süreci dosyayı o başka içerikle okusa da (denetimle plan arasında değişen
    // dosya) kabul edilmez. Yeni bir tur adı: manifest değişti.
    const u = guardSetup();
    try {
      const dir = path.join(u.base, 'eski');
      fs.cpSync(old(other), dir, { recursive: true });
      fs.writeFileSync(u.manifest, JSON.stringify({ name: 'test-round', tasks: u.tasks, results: u.results, repeats: 2, ...u.more,
        runs: [{ ...CLAUDE, guardRules: 'kural.json', reuse: dir }] }));
      const r = goGuard(u, { STUB_PLAN_DIGEST: other });
      assert.deepStrictEqual([r.code, r.report.runs.map(x => [x.status, x.problem])], [1, [['reuse-refused', 'eski sonuç plandaki denetim kuralıyla yazılmamış']]]);
      // Ortam kaydında kural özeti hiç olmayan (servissiz ölçülmüş) sonuç da kabul edilmez.
      const s = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
      fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ ...s, environment: {} }));
      assert.deepStrictEqual(goGuard(u, { STUB_PLAN_DIGEST: other }).report.runs.map(x => x.status), ['reuse-refused']);
    } finally { u.done(); }
    // Dosyası aynı ama doldurulmuş kuralı başka (ya da özeti yazılmamış) sonuç da kabul edilmez.
    for (const spec of ['c'.repeat(64), '']) {
      const w = guardSetup();
      try {
        const dir = path.join(w.base, 'eski');
        fs.cpSync(old(pinned, spec || pinnedSpec), dir, { recursive: true });
        if (!spec) { const s = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8')); delete s.environment.openshell.guard.ruleSpecDigest; fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(s)); }
        fs.writeFileSync(w.manifest, JSON.stringify({ name: 'test-round', tasks: w.tasks, results: w.results, repeats: 2, ...w.more,
          runs: [{ ...CLAUDE, guardRules: 'kural.json', reuse: dir }] }));
        const r = goGuard(w);
        assert.deepStrictEqual(r.report.runs.map(x => [x.status, x.problem]), [['reuse-refused', 'eski sonuç plandaki denetim kuralıyla yazılmamış']], spec || 'özetsiz');
      } finally { w.done(); }
    }
  } finally { t.done(); }
});

test('denetim servisi: --guard-pins her koşunun doldurulmuş kuralını adı özeti olan bir dosyaya yazar (aynı özetli koşular tek dosya); hiçbir koşu çalışmaz; klasör var olmamalı', () => {
  const runs = [CLAUDE, { ...CLAUDE, effort: 'medium' }, SONNET];
  const t = guardSetup(runs);
  try {
    t.write(runs.map(r => ({ ...r, guardRules: 'kural.json' })), t.more);
    const out = path.join(t.base, 'pins');
    const r = goGuard(t, {}, '--guard-pins', out);
    assert.strictEqual(r.code, 0);
    assert.deepStrictEqual(calls(t), [], 'koşu çalışmaz');
    const ga = require('./guard-attach.cjs');
    const { specDigest } = require('./guard/rules.cjs');
    const want = runs.map(x => ga.loadRules(path.join(t.base, 'kural.json'), x).specDigest);
    // Kural yalnızca modeli sabitler: aynı modelin iki eforu aynı kuraldır, başka model başka kuraldır.
    assert.strictEqual(want[0], want[1]);
    assert.notStrictEqual(want[0], want[2]);
    assert.deepStrictEqual(r.report.guardPins.map(p => [p.index, p.ruleSpecDigest, p.file]), want.map((d, i) => [i, d, d + '.json']));
    assert.deepStrictEqual(fs.readdirSync(out).sort(), [...new Set(want)].map(d => d + '.json').sort());
    for (const d of new Set(want)) assert.strictEqual(specDigest(JSON.parse(fs.readFileSync(path.join(out, d + '.json'), 'utf8'))), d);
    // Klasör zaten varsa hiçbir şey yazılmaz; dry-run planı özetleri gösterir.
    assert.throws(() => goGuard(t, {}, '--guard-pins', out), /var olmamalı/);
    assert.deepStrictEqual(goGuard(t, {}, '--dry-run').report.runs.map(x => x.ruleSpecDigest), want);
    assert.throws(() => goGuard(t, {}, '--guard-pins', path.join(t.base, 'p2'), '--dry-run'), /tek başına/);
  } finally { t.done(); }
});

test('denetim servisi: --guard-pins yeniden kullanılan koşunun kuralını sabitlemez; tur başladıktan sonra değişen planda hiçbir dosya yazmaz', () => {
  const t = guardSetup([CLAUDE, SONNET]);
  try {
    const ga = require('./guard-attach.cjs');
    const old = path.join(t.base, 'eski');
    fs.mkdirSync(old);
    t.write([{ ...CLAUDE, guardRules: 'kural.json' }, { ...SONNET, guardRules: 'kural.json', reuse: old }], t.more);
    const out = path.join(t.base, 'pins');
    const r = goGuard(t, {}, '--guard-pins', out);
    const live = ga.loadRules(path.join(t.base, 'kural.json'), CLAUDE).specDigest;
    assert.deepStrictEqual([r.report.guardPins.map(p => p.index), fs.readdirSync(out)], [[0], [live + '.json']]);
    // Bütün koşular yeniden kullanılıyorsa sabitlenecek kural yoktur.
    t.write([{ ...SONNET, guardRules: 'kural.json', reuse: old }], t.more);
    assert.throws(() => goGuard(t, {}, '--guard-pins', path.join(t.base, 'p2')), /çalışacak koşu yok/);
    assert.ok(!fs.existsSync(path.join(t.base, 'p2')));
  } finally { t.done(); }
  const u = guardSetup();
  try {
    u.write([{ ...CLAUDE, guardRules: 'kural.json' }], u.more);
    assert.strictEqual(goGuard(u).code, 0, 'tur başlar');
    fs.writeFileSync(path.join(u.base, 'kural.json'), JSON.stringify({ ...GUARD_RULE, routes: [{ ...GUARD_RULE.routes[0], path: '/v1/baska' }] }));
    const out = path.join(u.base, 'pins');
    assert.throws(() => goGuard(u, {}, '--guard-pins', out), /tur başladıktan sonra değişmiş/);
    assert.ok(!fs.existsSync(out));
  } finally { u.done(); }
});

test('denetim servisi: guardRecordOwner kaydın sahibi olan hesabın kimliğidir ve run.cjs --guard-record-owner olarak geçer', { skip: process.platform === 'win32' && 'POSIX kimlikleri' }, () => {
  const t = guardSetup();
  try {
    const bad = (more, re) => { t.write(t.withRules([CLAUDE]), more); assert.throws(() => goGuard(t), re); };
    for (const v of [0, -1, 1.5, '1000', true]) bad({ ...t.more, guardRecordOwner: v }, /manifest\.guardRecordOwner/);
    // Değer run.cjs'in denetimine ulaşır: bu klasörün sahibi o kimlik değildir; bu hesabın kimliği de sahip olamaz.
    bad({ ...t.more, guardRecordOwner: 2147480001 }, /runs\[0\]: --guard-record-dir: must belong to the named record owner/);
    bad({ ...t.more, guardRecordOwner: process.getuid() }, /runs\[0\]: --guard-record-dir: the record owner must be another account/);
    assert.deepStrictEqual(calls(t), [], 'hiçbir koşu başlamamalı');
  } finally { t.done(); }
});
