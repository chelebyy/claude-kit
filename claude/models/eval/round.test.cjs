'use strict';
// Çalıştırma: node --test claude/models/eval/round.test.cjs  (gerçek codex ya da claude çağrılmaz)
// round.cjs her koşuyu run.cjs süreci olarak başlatır; burada onun yerine fake-run.test-helper.cjs başlar ve gerçek
// run.cjs'i sahte araçlarla çalıştırır. Böylece durma, sürdürme ve yeniden kullanma kuralları uçtan uca ölçülür.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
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
  console.log = s => { out += s + '\n'; };
  console.error = s => { errors += s + '\n'; };
  try {
    const code = round.main(['--manifest', t.manifest, ...args]);
    return { code, report: JSON.parse(out), errors };
  } finally {
    console.log = log; console.error = err;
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
    assert.ok(report.runs.every(r => r.argv.includes('--stop-on-unmeasured') && r.argv[r.argv.indexOf('--date') + 1] === '2026-01-05'));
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
    // durmak onu geri vermez); sıradaki deneme "ölçülmedi" olur ve koşu yine durur. Bir sürdürmede en çok bir deneme yanar.
    const burn = go(t, { FAKE_MODE_CLAUDE: 'claude-error' }, '--resume-provider', 'claude');
    assert.strictEqual(burn.code, round.STOPPED_EXIT);
    const s = summaryIn(t, dir);
    assert.deepStrictEqual(attempts(s), ['fix-pagination#1:false', 'fix-pagination#2:null']);
    assert.strictEqual(s.tasks.find(r => (r.run || 1) === 1).noFinalMessageTwice, true);
    // Sınır kalkınca: kalan deneme ölçülür, ölçülmüş başarısızlık yeniden çalışmaz.
    const done = go(t, { FAKE_MODE_CLAUDE: 'claude-fix' }, '--resume-provider', 'claude');
    assert.strictEqual(done.code, 0);
    assert.deepStrictEqual(attempts(summaryIn(t, dir)), ['fix-pagination#1:false', 'fix-pagination#2:true']);
    const ev = events(t).map(e => (e.event.startsWith('provider-') ? `${e.event}:${e.provider}` : e.status ? `${e.event}:${e.status}` : e.event));
    assert.deepStrictEqual(ev, ['round-start', 'run-start', 'run-end:stopped', 'provider-stopped:claude', 'round-end:stopped',
      'round-end:stopped',
      'provider-resumed:claude', 'run-start', 'run-end:stopped', 'provider-stopped:claude', 'round-end:stopped',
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

// run.cjs'in iki seçeneği doğrudan (round.cjs olmadan), ayrı bir süreçte: çıkış kodu ve diske yazılanlar.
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
