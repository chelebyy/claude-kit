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
const { MAX_CANDIDATES, MineError, publicMessage, checkCandidates, writeOut, readOut, classify, safeRel, mine, isCandidate, sizeOf, overlayTestSide, parseJest, verdictOf, validate, privateOut, parseArgs, main } = mineModule;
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

const K = (file, name, n) => JSON.stringify([file, name, n]);
const P = n => ({ fullName: n, status: 'passed' }), F = n => ({ fullName: n, status: 'failed' }), S = n => ({ fullName: n, status: 'pending' });
// Tek dosyalı bir çalıştırma: after/before = test sonuçları listesi ya da { status, list, exitCode }.
const side = (x, exitCode) => {
  // Jest'in kendi kuralı: kalan test varsa 'failed', atlanan varsa 'focused', yoksa 'passed'.
  const o = Array.isArray(x) ? { status: x.some(a => a.status === 'failed') ? 'failed' : x.some(a => a.status === 'pending') ? 'focused' : 'passed', list: x } : x;
  return { status: 'ok', exitCode: o.exitCode !== undefined ? o.exitCode : exitCode, ...parseJest({ testResults: [{ name: 'a.test.js', status: o.status, assertionResults: o.list }] }, '.') };
};
const run = (after, before) => ({ after: side(after, 0), before: side(before, 1) });

test('Jest çıktısı: aynı adlı testler ayrılır, yüklenemeyen dosya tek bir başarısız girdidir', () => {
  const cwd = path.resolve('x');
  const r = parseJest({ testResults: [
    { name: path.join(cwd, 'a.test.js'), status: 'failed', assertionResults: [P('t'), F('t'), S('u')] },
    { name: path.join(cwd, 'b.test.js'), status: 'failed', assertionResults: [] },
  ] }, cwd);
  assert.deepStrictEqual([...r.per], [[K('a.test.js', 't', 1), 'passed'], [K('a.test.js', 't', 2), 'failed'], [K('a.test.js', 'u', 1), 'pending'], [K('b.test.js', '<suite>', 0), 'failed']]);
  assert.strictEqual(r.passed, 1);
  assert.strictEqual(r.failed, 2);
  assert.strictEqual(r.notRun, 1);
  assert.strictEqual(r.loadFailures, 1);
});

test('Jest çıktısı: adı başka bir testin sıra numaralı adına benzeyen test onun sonucunu örtmez', () => {
  const r = parseJest({ testResults: [{ name: 'a.test.js', status: 'failed', assertionResults: [P('t'), F('t'), P('t#2'), P('t::2')] }] }, '.');
  assert.strictEqual(r.per.size, 4);
  assert.strictEqual(r.failed, 1);
  assert.strictEqual(verdictOf([run([P('t'), F('t'), P('t#2')], [F('t'), F('t'), F('t#2')])]).verdict, 'after-fails');
});

test('Jest çıktısı: testleri geçtiği halde kendisi kalan dosya (ör. afterAll hatası) başarısızdır', () => {
  const r = parseJest({ testResults: [{ name: 'a.test.js', status: 'failed', assertionResults: [P('t')] }] }, '.');
  assert.strictEqual(r.failed, 1);
  assert.strictEqual(verdictOf([run({ status: 'failed', list: [P('t')] }, [F('t')])]).verdict, 'after-fails');
});

test('karar: tekrarlar arasında değişen sonuç kararsızdır; PR ağacında kalan test adayı düşürür', () => {
  assert.deepStrictEqual(verdictOf([run([P('t'), P('u')], [F('t'), P('u')])]), { verdict: 'valid', failToPass: 1, passToPass: 1, loadFailuresBefore: 0, notRunAfter: 0 });
  assert.strictEqual(verdictOf([run([P('t')], [P('t')])]).verdict, 'tests-pass-before');
  assert.strictEqual(verdictOf([run([F('t')], [F('t')])]).verdict, 'after-fails');
  assert.strictEqual(verdictOf([run([P('t')], [F('t')]), run([F('t')], [F('t')])]).verdict, 'flaky');
  assert.strictEqual(verdictOf([run([P('t'), P('u')], [F('t'), P('u')]), run([P('t'), P('u')], [F('t'), F('u')])]).verdict, 'flaky');
  assert.strictEqual(verdictOf([{ after: { status: 'runner-error' }, before: { status: 'ok' } }]).verdict, 'runner-error');
  // Hiç test geçmeyen bir PR ağacı "geçti" sayılmaz.
  assert.strictEqual(verdictOf([run([], [])]).verdict, 'after-fails');
});

test('karar: önceki ağaçta atlanan test kalmış sayılmaz; yüklenemeyen dosyanın testleri kalmış sayılır', () => {
  assert.strictEqual(verdictOf([run([P('t')], [S('t')])]).verdict, 'tests-pass-before');
  // Önceki ağaçta bir tekrarda kalan, ötekinde atlanan test: kalanların kümesi değişti.
  assert.strictEqual(verdictOf([run([P('t')], [F('t')]), run([P('t')], [S('t')])]).verdict, 'flaky');
  // Önceki ağaçta hiç bildirilmeyen test, dosya da yüklendiyse kalmış sayılmaz.
  assert.strictEqual(verdictOf([run([P('t'), P('new')], [P('t')])]).verdict, 'tests-pass-before');
  const loadFail = verdictOf([run([P('t'), P('u')], { status: 'failed', list: [] })]);
  assert.deepStrictEqual(loadFail, { verdict: 'valid', failToPass: 2, passToPass: 0, loadFailuresBefore: 1, notRunAfter: 0 });
  // PR ağacında atlanan test adayı düşürmez ama sayılır.
  assert.strictEqual(verdictOf([run([P('t'), S('u')], [F('t'), S('u')])]).notRunAfter, 1);
});

test('karar: atlanan test içeren ama geçen dosya (Jest durumu focused ya da skipped) başarısız sayılmaz', () => {
  assert.deepStrictEqual(verdictOf([run([P('t'), S('u')], [F('t'), S('u')])]), { verdict: 'valid', failToPass: 1, passToPass: 0, loadFailuresBefore: 0, notRunAfter: 1 });
  const r = parseJest({ testResults: [{ name: 'a.test.js', status: 'focused', assertionResults: [P('t'), S('u')] }, { name: 'b.test.js', status: 'skipped', assertionResults: [S('v')] },
    { name: 'c.test.js', status: 'skipped', assertionResults: [] }] }, '.');
  assert.strictEqual(r.failed, 0);
  assert.strictEqual(r.loadFailures, 0);
});

test('karar: önceki ağaçta yüklenen ama kendisi kalan dosyada (afterAll hatası) eksik test kalmış sayılmaz', () => {
  const v = verdictOf([run([P('old'), P('new')], { status: 'failed', list: [P('old')] })]);
  assert.strictEqual(v.verdict, 'tests-pass-before');
  assert.strictEqual(v.loadFailuresBefore, 0);
});

test('karar: PR ağacında çıkış kodu 0 değilse ya da süre dolduysa aday geçerli olmaz', () => {
  assert.strictEqual(verdictOf([run({ status: 'passed', list: [P('t')], exitCode: 1 }, [F('t')])]).verdict, 'after-fails');
  assert.strictEqual(verdictOf([{ after: { status: 'timeout' }, before: side([F('t')], 1) }]).verdict, 'timeout');
  assert.strictEqual(verdictOf([run([P('t')], [F('t')]), { after: side([P('t')], 0), before: { status: 'timeout' } }]).verdict, 'timeout');
});

test('seçenekler: bilinmeyen seçenek, eksik değer ve sınır dışı sayılar reddedilir', () => {
  assert.throws(() => parseArgs(['mine', '--repo', 'r']), /--repo ve --out/);
  assert.throws(() => parseArgs(['run', '--repo', 'r', '--out', 'o']), /komut/);
  assert.throws(() => parseArgs(['mine', '--repo', 'r', '--out', 'o', '--x']), /bilinmeyen seçenek$/);
  assert.throws(() => parseArgs(['mine', '--repo', 'r', '--out']), /değeri eksik/);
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

test('test tarafı dosyaları: önceki ağaçta klasör yerine duran bağlantı izlenmez, ağacın dışına yazılmaz', () => {
  const base = tmp('mine-ovl-');
  const after = path.join(base, 'after'), before = path.join(base, 'before'), outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(after, 'tests', 'deep'), { recursive: true });
  fs.mkdirSync(before);
  fs.mkdirSync(path.join(outside, 'deep'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'a.test.js'), 'keep');
  fs.writeFileSync(path.join(outside, 'deep', 'b.test.js'), 'keep');
  fs.writeFileSync(path.join(after, 'tests', 'a.test.js'), 'new');
  fs.writeFileSync(path.join(after, 'tests', 'deep', 'b.test.js'), 'new');
  try { fs.symlinkSync(outside, path.join(before, 'tests'), process.platform === 'win32' ? 'junction' : 'dir'); } catch { return; }
  const present = overlayTestSide(after, before, ['tests/a.test.js', 'tests/deep/b.test.js', 'tests/gone.test.js']);
  assert.deepStrictEqual(present, ['tests/a.test.js', 'tests/deep/b.test.js']);
  assert.strictEqual(fs.readFileSync(path.join(outside, 'a.test.js'), 'utf8'), 'keep');
  assert.strictEqual(fs.readFileSync(path.join(outside, 'deep', 'b.test.js'), 'utf8'), 'keep');
  assert.strictEqual(fs.lstatSync(path.join(before, 'tests')).isSymbolicLink(), false);
  assert.strictEqual(fs.readFileSync(path.join(before, 'tests', 'deep', 'b.test.js'), 'utf8'), 'new');
  // Üst klasör yerinde bir dosya varsa da klasöre çevrilir.
  fs.writeFileSync(path.join(before, 'plain'), 'file');
  fs.mkdirSync(path.join(after, 'plain'));
  fs.writeFileSync(path.join(after, 'plain', 'c.test.js'), 'new');
  assert.deepStrictEqual(overlayTestSide(after, before, ['plain/c.test.js']), ['plain/c.test.js']);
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
  assert.strictEqual(by[1].notRunAfter, 0);
  assert.ok(Number.isInteger(by[1].seconds));
  assert.deepStrictEqual(fs.readdirSync(work), [], 'açılan ağaçlar silinmeli');
  // Depoya hiçbir şey yazılmadı.
  const st = spawnSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' });
  assert.strictEqual(st.stdout, '');
  const wt = spawnSync('git', ['-C', repo, 'worktree', 'list'], { encoding: 'utf8' });
  assert.strictEqual(wt.stdout.trim().split('\n').length, 1);
});

test('süre: raporu yazıp bitmeyen çalıştırıcı geçerli sayılmaz', { skip: !TOOLS && 'git ya da tar yok' }, async () => {
  const { repo, pr } = makeRepo();
  pr(1, 'o/fix', { 'src/lib.js': 'exports.value = () => 1;\nexports.add = (a, b) => a + b;\nexports.mul = (a, b) => a * b;\n',
    'src/mul.test.js': "const l = require('./lib.js');\ntest('mul', () => { if (l.mul(2, 3) !== 6) throw new Error('x'); });\n" });
  const deps = fakeDeps();
  const bin = path.join(deps, 'jest', 'bin', 'jest.js');
  fs.writeFileSync(bin, fs.readFileSync(bin, 'utf8').replace('process.exit(failed || suitesFailed ? 1 : 0);', 'setInterval(() => {}, 1000);'));
  const work = tmp('mine-work-');
  const results = await validate(repo, mine(repo), { deps, work, repeats: 1, jobs: 1, timeoutMs: 1500 });
  assert.strictEqual(results[0].verdict, 'timeout');
  assert.deepStrictEqual(fs.readdirSync(work), []);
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

const link = (target, at, type) => { try { fs.symlinkSync(target, at, type); return true; } catch { return false; } };

test('çıktı dosyası: yerinde duran bağlantı izlenmez, gösterdiği dosya değişmez', () => {
  const base = tmp('mine-wo-');
  const out = path.join(base, 'out');
  fs.mkdirSync(out);
  const sentinel = path.join(base, 'sentinel');
  fs.writeFileSync(sentinel, 'keep');
  writeOut(out, 'plain.json', 'one');
  writeOut(out, 'plain.json', 'two');
  assert.strictEqual(fs.readFileSync(path.join(out, 'plain.json'), 'utf8'), 'two');
  if (link(sentinel, path.join(out, 'candidates.json'))) {
    writeOut(out, 'candidates.json', 'new');
    assert.strictEqual(fs.readFileSync(sentinel, 'utf8'), 'keep');
    assert.strictEqual(fs.lstatSync(path.join(out, 'candidates.json')).isSymbolicLink(), false);
    assert.strictEqual(fs.readFileSync(path.join(out, 'candidates.json'), 'utf8'), 'new');
  }
  assert.deepStrictEqual(fs.readdirSync(out).filter(n => n.endsWith('.tmp')), []);
});

test('komut satırı: çıktı dosyaları bağlantıysa hedefleri değişmez; bağlantı olan candidates.json okunmaz', { skip: !TOOLS && 'git ya da tar yok' }, async () => {
  const { repo, pr } = makeRepo();
  pr(1, 'o/fix', { 'src/lib.js': 'exports.value = () => 1;\nexports.add = (a, b) => a + b;\nexports.mul = (a, b) => a * b;\n',
    'src/mul.test.js': "const l = require('./lib.js');\ntest('mul', () => { if (l.mul(2, 3) !== 6) throw new Error('x'); });\n" });
  const home = tmp('mine-home-');
  const out = path.join(home, PRIVATE_AUTHOR_DIR, 'set');
  fs.mkdirSync(out, { recursive: true });
  const s1 = path.join(home, 's1'), s2 = path.join(home, 's2');
  fs.writeFileSync(s1, 'keep'); fs.writeFileSync(s2, 'keep');
  if (!link(s1, path.join(out, 'candidates.json')) || !link(s2, path.join(out, 'validation.json'))) return;
  const log = () => {};
  await assert.rejects(main(['validate', '--repo', repo, '--out', out, '--deps', fakeDeps()], { home, log }), /normal bir dosya değil/);
  await main(['mine', '--repo', repo, '--out', out], { home, log });
  await main(['validate', '--repo', repo, '--out', out, '--deps', fakeDeps(), '--repeats', '1'], { home, log });
  assert.strictEqual(fs.readFileSync(s1, 'utf8'), 'keep');
  assert.strictEqual(fs.readFileSync(s2, 'utf8'), 'keep');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(out, 'validation.json'), 'utf8'))[0].verdict, 'valid');
});

test('test tarafı dosyaları: node_modules altındaki yol ve bağlantının arkasındaki kaynak taşınmaz', () => {
  const base = tmp('mine-ovn-');
  const after = path.join(base, 'after'), before = path.join(base, 'before'), deps = path.join(base, 'deps'), ext = path.join(base, 'ext');
  for (const d of [after, before, deps, ext, path.join(after, 'node_modules', '__mocks__')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(deps, 'victim.js'), 'keep');
  fs.writeFileSync(path.join(after, 'node_modules', '__mocks__', 'x.js'), 'new');
  fs.writeFileSync(path.join(after, 'node_modules', 'victim.js'), 'new');
  fs.writeFileSync(path.join(ext, 'secret.test.js'), 'secret');
  const linked = link(deps, path.join(before, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const viaLink = link(ext, path.join(after, 'lnk'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepStrictEqual(overlayTestSide(after, before, ['node_modules/victim.js', 'node_modules/__mocks__/x.js', 'a/node_modules/b.test.js', 'lnk/secret.test.js']), []);
  if (linked) {
    assert.strictEqual(fs.readFileSync(path.join(deps, 'victim.js'), 'utf8'), 'keep');
    assert.deepStrictEqual(fs.readdirSync(deps), ['victim.js']);
  }
  if (viaLink) assert.strictEqual(fs.existsSync(path.join(before, 'lnk', 'secret.test.js')), false);
});

test('doğrulama: önceki ağaçtaki bağlantı üzerinden ya da bağımlılık klasörüne hiçbir şey yazılmaz', { skip: !TOOLS && 'git ya da tar yok' }, async () => {
  const { repo, pr, g, write } = makeRepo();
  const outside = tmp('mine-outside-');
  fs.writeFileSync(path.join(outside, 'data.js'), 'keep');
  // Önceki ağaçta __fixtures__ dışarıyı gösteren bir bağlantı; PR onu gerçek bir klasöre çevirir.
  if (!link(outside, path.join(repo, '__fixtures__'), process.platform === 'win32' ? 'junction' : 'dir')) return;
  g('add', '-A'); g('commit', '-q', '-m', 'link');
  g('checkout', '-q', '-b', 'b1');
  g('rm', '-q', '--cached', '__fixtures__'); fs.rmSync(path.join(repo, '__fixtures__'), { recursive: true, force: true });
  write('__fixtures__/data.js', 'exports.v = 2;\n');
  write('src/lib.js', 'exports.value = () => 2;\nexports.add = (a, b) => a + b;\n');
  write('src/v.test.js', "const l = require('./lib.js'), d = require('../__fixtures__/data.js');\ntest('v', () => { if (l.value() !== d.v) throw new Error('x'); });\n");
  g('add', '-A'); g('commit', '-q', '-m', 'work'); g('checkout', '-q', 'main');
  g('merge', '-q', '--no-ff', 'b1', '-m', 'Merge pull request #1 from o/b1');
  const deps = fakeDeps();
  const before = fs.readdirSync(deps);
  const results = await validate(repo, mine(repo), { deps, work: tmp('mine-work-'), repeats: 1, jobs: 1 });
  assert.strictEqual(fs.readFileSync(path.join(outside, 'data.js'), 'utf8'), 'keep');
  assert.deepStrictEqual(fs.readdirSync(outside), ['data.js']);
  assert.deepStrictEqual(fs.readdirSync(deps), before);
  assert.strictEqual(results[0].verdict, 'valid');
});

test('candidates.json: biçimi bozuk girdi hiçbir klasör oluşturulmadan reddedilir', async () => {
  const ok = { pr: 7, sha: 'a'.repeat(40), parent: 'b'.repeat(40), date: '2026-01-02', code: { files: 1, added: 2, deleted: 0 }, tests: ['a.test.js'], support: [], depsChanged: false };
  assert.deepStrictEqual(checkCandidates([{ ...ok, extra: 'dropped' }]), [ok]);
  const bads = [{ pr: '/../../../x' }, { pr: '7\n\u001b[31m' }, { pr: 1.5 }, { pr: -1 }, { pr: { a: 1 } }, { sha: '--output=x' }, { parent: 'HEAD' }, { date: 'x\ny' },
    { code: { files: -1, added: 0, deleted: 0 } }, { code: null }, { tests: ['../x.test.js'] }, { tests: 'a.test.js' }, { support: [1] }, { depsChanged: 'no' }];
  for (const b of bads) assert.throws(() => checkCandidates([{ ...ok, ...b }]), MineError, JSON.stringify(b));
  assert.throws(() => checkCandidates({}), MineError);
  // Aynı commit'in yinelenmesi ve sınırı aşan liste reddedilir (her kayıt süreç çalıştırır).
  assert.throws(() => checkCandidates([ok, { ...ok, pr: 8 }]), MineError);
  const many = n => Array.from({ length: n }, (_, i) => ({ ...ok, pr: i + 1, sha: i.toString(16).padStart(40, '0') }));
  assert.strictEqual(checkCandidates(many(MAX_CANDIDATES)).length, MAX_CANDIDATES);
  assert.throws(() => checkCandidates(many(MAX_CANDIDATES + 1)), MineError);
  assert.throws(() => checkCandidates([{ ...ok, tests: Array.from({ length: 2001 }, (_, i) => `t${i}.test.js`) }]), MineError);
  assert.throws(() => checkCandidates([null]), MineError);
  // Uçtan uca: bozuk dosya özel kökün dışında ya da içinde iz bırakmaz, içeriği ekrana gitmez.
  const home = tmp('mine-home-');
  const out = path.join(home, PRIVATE_AUTHOR_DIR, 'set');
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(path.join(home, 'victim'));
  fs.writeFileSync(path.join(out, 'candidates.json'), JSON.stringify([{ ...ok, pr: '/../../../victim/x' }]));
  const lines = [];
  const err = await main(['validate', '--repo', home, '--out', out, '--deps', fakeDeps()], { home, log: s => lines.push(s) }).then(() => null, e => e);
  assert.ok(err instanceof MineError);
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'victim')), []);
  assert.deepStrictEqual(fs.readdirSync(out), ['candidates.json']);
  assert.deepStrictEqual(lines, []);
});

test('hata iletileri: yol, girdi ya da dosya içeriği ekrana gitmez', async () => {
  const home = tmp('mine-home-');
  fs.mkdirSync(path.join(home, PRIVATE_AUTHOR_DIR));
  const out = path.join(home, PRIVATE_AUTHOR_DIR, 'set');
  const shown = async argv => publicMessage(await main(argv, { home, log: () => {} }).then(() => new Error('hata bekleniyordu'), e => e));
  const secret = 'private-project-name';
  assert.strictEqual(await shown(['mine', '--repo', path.join(home, secret), '--out', out]), 'beklenmeyen hata (ENOENT)');
  for (const argv of [['mine', '--repo', home, '--out', out, `--${secret}`], ['mine', '--repo', home, '--out', out, '--skip-head', `(${secret}`],
    ['validate', '--repo', home, '--out', out, '--deps', path.join(home, secret)]]) {
    assert.doesNotMatch(await shown(argv), new RegExp(secret));
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'candidates.json'), `${secret}\u001b[31m{`);
  const msg = await shown(['validate', '--repo', home, '--out', out, '--deps', fakeDeps()]);
  assert.strictEqual(msg, 'candidates.json okunamadı');
  assert.strictEqual(publicMessage(new Error(`x ${secret}`)), 'beklenmeyen hata (ayrıntı gösterilmez)');
  assert.strictEqual(publicMessage(Object.assign(new Error('x'), { code: `E\n${secret}` })), 'beklenmeyen hata (ayrıntı gösterilmez)');
});

test('çıktı klasörü: başkalarının yazabildiği bir klasör ya da üst klasör reddedilir', { skip: process.platform === 'win32' && 'sahiplik bitleri yok' }, () => {
  const home = tmp('mine-home-');
  const root = path.join(home, PRIVATE_AUTHOR_DIR);
  fs.mkdirSync(root, { mode: 0o700 });
  const shared = path.join(root, 'shared');
  fs.mkdirSync(shared);
  fs.chmodSync(shared, 0o777);
  assert.throws(() => privateOut(path.join(shared, 'set'), home), /başkaları yazabiliyor/);
  assert.throws(() => privateOut(shared, home), /başkaları yazabiliyor/);
  fs.chmodSync(shared, 0o700);
  assert.strictEqual(privateOut(path.join(shared, 'set'), home), path.join(shared, 'set'));
  fs.chmodSync(root, 0o770);
  assert.throws(() => privateOut(path.join(shared, 'set'), home), /başkaları yazabiliyor/);
});

test('candidates.json: O_NOFOLLOW olmayan platformda da (Windows) bağlantı izlenmez', () => {
  const base = tmp('mine-ro-');
  const ok = [{ pr: 7, sha: 'a'.repeat(40), parent: 'b'.repeat(40), date: '2026-01-02', code: { files: 1, added: 2, deleted: 0 }, tests: ['a.test.js'], support: [], depsChanged: false }];
  fs.writeFileSync(path.join(base, 'real.json'), JSON.stringify(ok));
  fs.writeFileSync(path.join(base, 'candidates.json'), JSON.stringify(ok));
  // Normal dosya iki yolda da okunur.
  assert.deepStrictEqual(readOut(base, 'candidates.json'), ok);
  assert.deepStrictEqual(readOut(base, 'candidates.json', { noFollow: 0 }), ok);
  fs.rmSync(path.join(base, 'candidates.json'));
  assert.throws(() => readOut(base, 'candidates.json'), /önce mine çalıştır/);
  if (!link(path.join(base, 'real.json'), path.join(base, 'candidates.json'))) return;
  assert.throws(() => readOut(base, 'candidates.json'), /normal bir dosya değil/);
  // Windows'taki durum: açma bayrağı yok (0); geçerli içerikli bir dosyayı gösteren bağlantı yine reddedilmeli.
  assert.throws(() => readOut(base, 'candidates.json', { noFollow: 0 }), /normal bir dosya değil/);
});

test('candidates.json: yazanı olmayan bir FIFO beklemeden reddedilir', { skip: (process.platform === 'win32' || !has('mkfifo')) && 'mkfifo yok' }, () => {
  const base = tmp('mine-fifo-');
  assert.strictEqual(spawnSync('mkfifo', [path.join(base, 'candidates.json')]).status, 0);
  // Ayrı süreçte: bozuk kodda açma çağrısı sonsuza kadar bekler; test asılı kalmak yerine süre dolunca kalmalı.
  const script = `const m = require(${JSON.stringify(require.resolve('./mine.cjs'))}); try { m.readOut(${JSON.stringify(base)}, 'candidates.json'); console.log('okundu'); } catch (e) { console.log(m.publicMessage(e)); }`;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 5000 });
  assert.strictEqual(r.signal, null, 'FIFO açılırken beklenmemeli');
  assert.strictEqual(r.stdout.trim(), 'candidates.json normal bir dosya değil');
});
