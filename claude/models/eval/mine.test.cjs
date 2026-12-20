'use strict';
// Çalıştırma: node --test claude/models/eval/mine.test.cjs
// Gerçek git ile geçici bir depo kurar; test çalıştırıcısı olarak --deps altına Jest'in --json biçimini üreten küçük bir
// sahte jest konur (gerçek Jest gerekmez). git ya da tar yoksa depo isteyen testler atlanır.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const mineModule = require('./mine.cjs');
const { classify, safeRel, mine, isCandidate, sizeOf, overlayTestSide, parseJest, verdictOf, validate, privateOut, parseArgs, main } = mineModule;
const { PRIVATE_AUTHOR_DIR } = require('./run.cjs');

const has = cmd => { const r = spawnSync(cmd, ['--version'], { windowsHide: true }); return !r.error && r.status === 0; };
const TOOLS = has('git') && has('tar');
const tmp = prefix => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

// Sahte jest: her test dosyasını yükler; dosya global test(ad, fn) ile testlerini bildirir.
const FAKE_JEST = `
const fs = require('fs'), path = require('path');
const argv = process.argv.slice(2);
const out = argv[argv.indexOf('--outputFile') + 1];
const files = argv.slice(argv.indexOf('--runTestsByPath') + 1);
const testResults = [];
let passed = 0, failed = 0, suitesFailed = 0;
for (const f of files) {
  const abs = path.resolve(f);
  const assertionResults = [];
  global.test = (name, fn) => {
    try { fn(); assertionResults.push({ fullName: name, status: 'passed' }); passed++; }
    catch { assertionResults.push({ fullName: name, status: 'failed' }); failed++; }
  };
  let status = 'passed';
  try { require(abs); } catch { status = 'failed'; assertionResults.length = 0; }
  if (assertionResults.some(a => a.status === 'failed')) status = 'failed';
  if (status === 'failed') suitesFailed++;
  testResults.push({ name: abs, status, assertionResults });
}
fs.writeFileSync(out, JSON.stringify({ numPassedTests: passed, numFailedTests: failed, numFailedTestSuites: suitesFailed, testResults }));
process.exit(failed || suitesFailed ? 1 : 0);
`;

function fakeDeps() {
  const deps = tmp('mine-deps-');
  fs.mkdirSync(path.join(deps, 'jest', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(deps, 'jest', 'bin', 'jest.js'), FAKE_JEST);
  return deps;
}

function makeRepo() {
  const repo = tmp('mine-repo-');
  const g = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  };
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
  g('init', '-q', '-b', 'main');
  write('src/lib.js', 'exports.value = () => 1;\nexports.add = (a, b) => a + b;\n');
  write('src/test-utils/helper.js', 'exports.expected = () => 1;\n');
  write('README.md', 'x\n');
  g('add', '-A'); g('commit', '-q', '-m', 'base');
  // files: { yol: metin | null (sil) }
  const pr = (n, head, files) => {
    g('checkout', '-q', '-b', `b${n}`);
    for (const [file, text] of Object.entries(files)) { if (text === null) g('rm', '-q', file); else write(file, text); }
    g('add', '-A'); g('commit', '-q', '-m', `work ${n}`);
    g('checkout', '-q', 'main');
    g('merge', '-q', '--no-ff', `b${n}`, '-m', `Merge pull request #${n} from ${head}`);
  };
  return { repo, pr, g, write };
}

test('sınıflandırma: test, testin yanındaki dosya, kod, bağımlılık ve ötekiler', () => {
  assert.strictEqual(classify('services/a.test.ts'), 'test');
  assert.strictEqual(classify('components/__tests__/Card.tsx'), 'test');
  assert.strictEqual(classify('lib/b.spec.mjs'), 'test');
  assert.strictEqual(classify('__mocks__/fs.js'), 'support');
  assert.strictEqual(classify('src/test-utils/render.tsx'), 'support');
  assert.strictEqual(classify('src/__tests__/__snapshots__/a.test.ts.snap'), 'support');
  assert.strictEqual(classify('jest.setup.js'), 'support');
  assert.strictEqual(classify('services/a.ts'), 'code');
  assert.strictEqual(classify('package-lock.json'), 'deps');
  assert.strictEqual(classify('sub/package.json'), 'other');
  assert.strictEqual(classify('types/a.d.ts'), 'other');
  assert.strictEqual(classify('docs/x.js'), 'other');
  assert.strictEqual(classify('e2e/login.test.ts'), 'other');
  assert.strictEqual(classify('babel.config.js'), 'other');
  assert.strictEqual(classify('README.md'), 'other');
});

test('depodan gelen yol: mutlak, üst klasöre çıkan ya da boş parçalı yol reddedilir', () => {
  assert.ok(safeRel('src/a.test.js'));
  for (const bad of ['', '/etc/passwd', '../x', 'a/../../x', 'a//b', 'C:\\x', 'a\\..\\b', 'a\0b', './a']) assert.strictEqual(safeRel(bad), false, bad);
});

test('boyut: dosya ve satır sayısına göre', () => {
  const c = (files, added, deleted) => ({ code: { files, added, deleted } });
  assert.strictEqual(sizeOf(c(2, 40, 20)), 'small');
  assert.strictEqual(sizeOf(c(3, 40, 20)), 'medium');
  assert.strictEqual(sizeOf(c(5, 300, 0)), 'large');
  assert.strictEqual(sizeOf(c(16, 10, 0)), 'xlarge');
});

test('Jest çıktısı: aynı adlı testler ayrılır, yüklenemeyen dosya tek bir başarısız girdidir', () => {
  const cwd = path.resolve('x');
  const r = parseJest({ testResults: [
    { name: path.join(cwd, 'a.test.js'), status: 'failed', assertionResults: [{ fullName: 't', status: 'passed' }, { fullName: 't', status: 'failed' }, { fullName: 'u', status: 'pending' }] },
    { name: path.join(cwd, 'b.test.js'), status: 'failed', assertionResults: [] },
  ] }, cwd);
  assert.deepStrictEqual([...r.per], [['a.test.js::t', 'passed'], ['a.test.js::t#2', 'failed'], ['a.test.js::u', 'pending'], ['b.test.js::<suite>', 'failed']]);
  assert.strictEqual(r.passed, 1);
  assert.strictEqual(r.failed, 2);
  assert.strictEqual(r.loadFailures, 1);
});

test('karar: tekrarlar arasında değişen sonuç kararsızdır; PR ağacında kalan test adayı düşürür', () => {
  const run = (after, before) => ({ after: { status: 'ok', ...parseJest({ testResults: [{ name: 'a', status: 'x', assertionResults: after }] }, '.') },
    before: { status: 'ok', ...parseJest({ testResults: [{ name: 'a', status: 'x', assertionResults: before }] }, '.') } });
  const P = n => ({ fullName: n, status: 'passed' }), F = n => ({ fullName: n, status: 'failed' });
  assert.deepStrictEqual(verdictOf([run([P('t'), P('u')], [F('t'), P('u')])]), { verdict: 'valid', failToPass: 1, passToPass: 1, loadFailuresBefore: 0 });
  assert.strictEqual(verdictOf([run([P('t')], [P('t')])]).verdict, 'tests-pass-before');
  assert.strictEqual(verdictOf([run([F('t')], [F('t')])]).verdict, 'after-fails');
  assert.strictEqual(verdictOf([run([P('t')], [F('t')]), run([F('t')], [F('t')])]).verdict, 'flaky');
  assert.strictEqual(verdictOf([run([P('t'), P('u')], [F('t'), P('u')]), run([P('t'), P('u')], [F('t'), F('u')])]).verdict, 'flaky');
  assert.strictEqual(verdictOf([{ after: { status: 'runner-error' }, before: { status: 'ok' } }]).verdict, 'runner-error');
  // Hiç test geçmeyen bir PR ağacı "geçti" sayılmaz.
  assert.strictEqual(verdictOf([run([], [])]).verdict, 'after-fails');
});

test('seçenekler: bilinmeyen seçenek, eksik değer ve sınır dışı sayılar reddedilir', () => {
  assert.throws(() => parseArgs(['mine', '--repo', 'r']), /--repo ve --out/);
  assert.throws(() => parseArgs(['run', '--repo', 'r', '--out', 'o']), /komut/);
  assert.throws(() => parseArgs(['mine', '--repo', 'r', '--out', 'o', '--x']), /bilinmeyen/);
  assert.throws(() => parseArgs(['mine', '--repo', 'r', '--out']), /değer ister/);
  assert.throws(() => parseArgs(['validate', '--repo', 'r', '--out', 'o']), /--deps/);
  assert.throws(() => parseArgs(['mine', '--repo', 'r', '--out', 'o', '--deps', 'd']), /yalnızca validate/);
  assert.throws(() => parseArgs(['validate', '--repo', 'r', '--out', 'o', '--deps', 'd', '--repeats', '9']), /--repeats/);
  assert.throws(() => parseArgs(['validate', '--repo', 'r', '--out', 'o', '--deps', 'd', '--jobs', '0']), /--jobs/);
  assert.throws(() => parseArgs(['validate', '--repo', 'r', '--out', 'o', '--deps', 'd', '--only', '1,x']), /--only/);
  assert.deepStrictEqual([...parseArgs(['validate', '--repo', 'r', '--out', 'o', '--deps', 'd', '--only', '3,7']).only], [3, 7]);
});

test('çıktı klasörü: yalnızca özel kökün içinde; dışarıda hiçbir klasör oluşturulmaz', () => {
  const home = tmp('mine-home-');
  const root = path.join(home, PRIVATE_AUTHOR_DIR);
  fs.mkdirSync(root);
  assert.strictEqual(privateOut(path.join(root, 'a', 'b'), home), path.join(root, 'a', 'b'));
  assert.throws(() => privateOut(root, home), /altında bir klasör/);
  const outside = path.join(home, 'elsewhere', 'x');
  assert.throws(() => privateOut(outside, home), /altında bir klasör/);
  assert.strictEqual(fs.existsSync(path.join(home, 'elsewhere')), false);
  assert.throws(() => privateOut(path.join(root, '..', 'sibling'), home), /altında bir klasör/);
  assert.strictEqual(fs.existsSync(path.join(home, 'sibling')), false);
  // Kökün içinden dışarıyı gösteren bir bağlantı üzerinden de çıkılamaz.
  const target = path.join(home, 'target');
  fs.mkdirSync(target);
  let linked = true;
  try { fs.symlinkSync(target, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir'); } catch { linked = false; }
  if (linked) {
    assert.throws(() => privateOut(path.join(root, 'link', 'x'), home), /altında bir klasör/);
    assert.strictEqual(fs.existsSync(path.join(target, 'x')), false);
  }
});

test('test tarafı dosyaları: önceki ağaca taşınır, PR\'ın sildiği silinir, bağlantı ve güvensiz yol atlanır', () => {
  const base = tmp('mine-ov-');
  const after = path.join(base, 'after'), before = path.join(base, 'before');
  fs.mkdirSync(path.join(after, 'd'), { recursive: true });
  fs.mkdirSync(path.join(before, 'd'), { recursive: true });
  fs.writeFileSync(path.join(after, 'd', 'new.test.js'), 'new');
  fs.writeFileSync(path.join(before, 'd', 'gone.test.js'), 'old');
  fs.writeFileSync(path.join(base, 'secret'), 'secret');
  let linked = true;
  try { fs.symlinkSync(path.join(base, 'secret'), path.join(after, 'd', 'link.test.js')); } catch { linked = false; }
  const present = overlayTestSide(after, before, ['d/new.test.js', 'd/gone.test.js', 'd/link.test.js', '../secret']);
  assert.deepStrictEqual(present, ['d/new.test.js']);
  assert.strictEqual(fs.readFileSync(path.join(before, 'd', 'new.test.js'), 'utf8'), 'new');
  assert.strictEqual(fs.existsSync(path.join(before, 'd', 'gone.test.js')), false);
  if (linked) assert.strictEqual(fs.existsSync(path.join(before, 'd', 'link.test.js')), false);
  assert.strictEqual(fs.readFileSync(path.join(base, 'secret'), 'utf8'), 'secret');
});

test('geçmişten adaylar ve doğrulama (gerçek git, sahte jest)', { skip: !TOOLS && 'git ya da tar yok' }, async () => {
  const { repo, pr } = makeRepo();
  const flag = path.join(tmp('mine-flag-'), 'flip').replace(/\\/g, '/');
  // 1: gerçek bir düzeltme ve testi → geçerli.
  pr(1, 'o/fix-add', { 'src/lib.js': 'exports.value = () => 1;\nexports.add = (a, b) => a + b;\nexports.mul = (a, b) => a * b;\n',
    'src/mul.test.js': "const l = require('./lib.js');\ntest('mul', () => { if (l.mul(2, 3) !== 6) throw new Error('x'); });\ntest('add', () => { if (l.add(1, 2) !== 3) throw new Error('x'); });\n" });
  // 2: yalnız kod.
  pr(2, 'o/code-only', { 'src/other.js': 'exports.x = 1;\n' });
  // 3: test önceki ağaçta da geçiyor → geçersiz.
  pr(3, 'o/no-signal', { 'src/other.js': 'exports.x = 2;\n', 'src/add.test.js': "const l = require('./lib.js');\ntest('add again', () => { if (l.add(2, 2) !== 4) throw new Error('x'); });\n" });
  // 4: kod yok.
  pr(4, 'o/docs', { 'README.md': 'y\n' });
  // 5: test PR'ın kendi ağacında kalıyor → geçersiz.
  pr(5, 'o/broken', { 'src/other.js': 'exports.x = 3;\n', 'src/broken.test.js': "test('never', () => { throw new Error('x'); });\n" });
  // 6: testin yanındaki dosya da değişti: eski yardımcıyla test önceki ağaçta geçerdi; yardımcı da taşınınca kalır.
  pr(6, 'o/helper', { 'src/lib.js': 'exports.value = () => 2;\nexports.add = (a, b) => a + b;\nexports.mul = (a, b) => a * b;\n',
    'src/test-utils/helper.js': 'exports.expected = () => 2;\n',
    'src/value.test.js': "const l = require('./lib.js'), h = require('./test-utils/helper.js');\ntest('value', () => { if (l.value() !== h.expected()) throw new Error('x'); });\n" });
  // 7: sürüm dalı birleştirmesi (--skip-head ile atlanır).
  pr(7, 'o/release/1.0', { 'src/rel.js': 'exports.r = 1;\n', 'src/rel.test.js': "const r = require('./rel.js');\ntest('rel', () => { if (r.r !== 1) throw new Error('x'); });\n" });
  // 8: her çalıştırmada sonucu değişen test → kararsız.
  pr(8, 'o/flaky', { 'src/fl.js': 'exports.f = 1;\n',
    'src/fl.test.js': `const fs = require('fs');\nconst p = ${JSON.stringify(flag)} + '-' + require('path').basename(process.cwd());\ntest('flip', () => { const n = fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0; fs.writeFileSync(p, String(n + 1)); require('./fl.js'); if (n % 2) throw new Error('x'); });\n` });
  // 9: adı tireyle başlayan test dosyası seçenek sayılmaz.
  pr(9, 'o/dash', { 'dash.js': 'exports.d = 1;\n', '-dash.test.js': "const d = require('./dash.js');\ntest('dash', () => { if (d.d !== 1) throw new Error('x'); });\n" });

  const all = mine(repo);
  assert.deepStrictEqual(all.map(c => c.pr), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepStrictEqual(all.filter(isCandidate).map(c => c.pr), [1, 3, 5, 6, 7, 8, 9]);
  const six = all.find(c => c.pr === 6);
  assert.deepStrictEqual(six.tests, ['src/value.test.js']);
  assert.deepStrictEqual(six.support, ['src/test-utils/helper.js']);
  assert.deepStrictEqual(all.find(c => c.pr === 1).code, { files: 1, added: 1, deleted: 0 });
  const list = mine(repo, { skipHead: /\/release\// });
  assert.deepStrictEqual(list.map(c => c.pr), [1, 2, 3, 4, 5, 6, 8, 9]);

  const deps = fakeDeps();
  const work = tmp('mine-work-');
  const results = await validate(repo, list, { deps, work, repeats: 2, jobs: 3 });
  const by = Object.fromEntries(results.map(r => [r.pr, r]));
  assert.deepStrictEqual(Object.keys(by).map(Number), [1, 3, 5, 6, 8, 9]);
  assert.strictEqual(by[1].verdict, 'valid');
  assert.strictEqual(by[1].failToPass, 1);
  assert.strictEqual(by[1].passToPass, 1);
  assert.strictEqual(by[3].verdict, 'tests-pass-before');
  assert.strictEqual(by[5].verdict, 'after-fails');
  assert.strictEqual(by[6].verdict, 'valid', 'testin yanındaki yardımcı önceki ağaca taşınmalı');
  assert.strictEqual(by[8].verdict, 'flaky');
  assert.strictEqual(by[9].verdict, 'valid');
  assert.strictEqual(by[9].loadFailuresBefore, 1);
  assert.ok(Number.isInteger(by[1].seconds));
  assert.deepStrictEqual(fs.readdirSync(work), [], 'açılan ağaçlar silinmeli');
  // Depoya hiçbir şey yazılmadı.
  const st = spawnSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' });
  assert.strictEqual(st.stdout, '');
  const wt = spawnSync('git', ['-C', repo, 'worktree', 'list'], { encoding: 'utf8' });
  assert.strictEqual(wt.stdout.trim().split('\n').length, 1);
});

test('komut satırı: dosyalar özel köke yazılır, ekrana dal adı ya da dosya adı basılmaz', { skip: !TOOLS && 'git ya da tar yok' }, async () => {
  const { repo, pr } = makeRepo();
  pr(1, 'owner/secret-branch-name', { 'src/lib.js': 'exports.value = () => 1;\nexports.add = (a, b) => a + b;\nexports.mul = (a, b) => a * b;\n',
    'src/mul.test.js': "const l = require('./lib.js');\ntest('mul', () => { if (l.mul(2, 3) !== 6) throw new Error('x'); });\n" });
  const home = tmp('mine-home-');
  fs.mkdirSync(path.join(home, PRIVATE_AUTHOR_DIR));
  const out = path.join(home, PRIVATE_AUTHOR_DIR, 'set');
  const lines = [];
  const log = s => lines.push(s);
  assert.strictEqual(await main(['mine', '--repo', repo, '--out', out], { home, log }), 0);
  assert.strictEqual(await main(['validate', '--repo', repo, '--out', out, '--deps', fakeDeps(), '--repeats', '1'], { home, log }), 0);
  const printed = lines.join('\n');
  assert.match(printed, /PR: 1 \| kod \+ test: 1/);
  assert.match(printed, /geçerli PR numaraları: 1$/);
  assert.doesNotMatch(printed, /secret-branch-name|mul\.test|src\//);
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'validation.json'), 'utf8'));
  assert.strictEqual(saved[0].verdict, 'valid');
  assert.deepStrictEqual(fs.readdirSync(out).sort(), ['candidates.json', 'validation.json']);
  await assert.rejects(main(['mine', '--repo', repo, '--out', path.join(home, 'outside')], { home, log }), /altında bir klasör/);
  await assert.rejects(main(['validate', '--repo', repo, '--out', out, '--deps', tmp('mine-nodeps-')], { home, log }));
});
