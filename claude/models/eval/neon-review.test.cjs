'use strict';
// neon-review.cjs testleri: gerçek Antigravity çalıştırılmaz; sahte bir ikili aldığı argümanları, ortamı ve çalışma
// klasörünün içeriğini kaydeder.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('./neon-review.cjs');

const FAKE_SRC = String.raw`'use strict';
const fs = require('fs'); const path = require('path');
const log = process.argv[2]; const args = process.argv.slice(3);
const list = (d, pre = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? list(path.join(d, e.name), pre + e.name + '/') : [pre + e.name]);
const si = args.indexOf('--settings');
fs.writeFileSync(log, JSON.stringify({ args, cwd: process.cwd(), files: list(process.cwd()).sort(), env: process.env,
  settings: JSON.parse(fs.readFileSync(args[si + 1], 'utf8')) }));
if (process.env.FAKE_EMPTY !== '1') process.stdout.write('REVIEW TEXT\n');
process.exit(Number(process.env.FAKE_EXIT || 0));
`;

// Her test için: ev klasörü (rol listesiyle), proje, sahte ikili, çıktı klasörü ve ayrı bir geçici kök.
function setup({ listed = true } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'neon-test-')));
  const home = path.join(root, 'home');
  const project = path.join(root, 'work', 'Proje');
  const tmpRoot = path.join(root, 'tmp');
  const outDir = path.join(root, 'out');
  for (const d of [path.join(home, '.claude', 'models'), path.join(project, 'src', 'deep'), tmpRoot, outDir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'models', 'project-roles.json'), JSON.stringify({ [R.ROLE]: listed ? [project] : [] }));
  fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(project, 'src', 'deep', 'b.ts'), 'export const b = 2;\n');
  fs.writeFileSync(path.join(project, 'index.ts'), 'import "./src/a";\n');
  const fake = path.join(root, 'fake.cjs');
  const log = path.join(root, 'fake-log.json');
  fs.writeFileSync(fake, FAKE_SRC);
  const prompt = path.join(root, 'istek.txt');
  fs.writeFileSync(prompt, 'Review these files.\n');
  const deps = { home, bin: [process.execPath, fake, log], env: { PATH: process.env.PATH, HOME: '/nowhere', GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'y' },
    today: '2026-12-21', drivesFn: () => [], tmpRoot };
  const args = (over = {}) => ({ project, paths: ['src', 'index.ts'], prompt, out: path.join(outDir, 'cikti.md'), effort: 'xhigh', timeout: 600, dryRun: false, ...over });
  const calls = () => (fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null);
  return { root, home, project, tmpRoot, outDir, deps, args, calls, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const withSetup = (opts, fn) => { const s = setup(opts); try { return fn(s); } finally { s.cleanup(); } };

test('parseArgs: zorunlu seçenekler, efor ve süre sınırları', () => {
  const ok = ['--project', 'p', '--path', 'src', '--prompt', 'i.txt', '--out', 'o.md'];
  assert.deepStrictEqual(R.parseArgs(ok).paths, ['src']);
  assert.strictEqual(R.parseArgs(ok).effort, 'xhigh');
  assert.strictEqual(R.parseArgs([...ok, '--effort', 'high']).effort, 'high');
  assert.throws(() => R.parseArgs(ok.slice(2)), /zorunlu/);
  assert.throws(() => R.parseArgs(['--project', 'p', '--prompt', 'i', '--out', 'o']), /zorunlu/);
  for (const e of ['low', 'medium', 'max', 'xhigh --dangerously-skip-permissions', '']) assert.throws(() => R.parseArgs([...ok, '--effort', e]));
  for (const t of ['10', '99999', '1.5', 'abc']) assert.throws(() => R.parseArgs([...ok, '--timeout', t]), /timeout/);
  assert.throws(() => R.parseArgs([...ok, '--model', 'gemini-9']), /bilinmeyen seçenek/);
  assert.throws(() => R.parseArgs([...ok, '--dangerously-skip-permissions']), /bilinmeyen seçenek/);
});

test('projectListed: tam eşleşme ve worktree ön eki; düz ön ek ve göreli girdi eşleşmez', { skip: process.platform === 'win32' && 'yollar POSIX biçiminde' }, () => {
  assert.ok(R.projectListed('/w/Proje', ['/w/Proje']));
  assert.ok(R.projectListed('/w/Proje-dal', ['/w/Proje-*']));
  assert.ok(!R.projectListed('/w/Proje', ['/w/Proje-*']));
  assert.ok(!R.projectListed('/w/Proje-dal/alt', ['/w/Proje-*']));
  assert.ok(!R.projectListed('/w/Proje-dal', ['/w/Proje']));
  assert.ok(!R.projectListed('/w/Projex', ['/w/Proje']));
  assert.ok(!R.projectListed('/w/Proje/alt', ['/w/Proje']));
  assert.ok(!R.projectListed('/w/Proje', ['Proje', 'w/Proje', '*', '/*']));
  assert.ok(!R.projectListed('/w/Proje', ['/w/../w/Proje']));
  assert.ok(!R.projectListed('/w/Proje', 'not-a-list'));
  assert.ok(!R.projectListed('/w/Proje', [null, 5, {}]));
});

test('listelenmemiş projede çalışmaz ve ikiliyi başlatmaz', () => withSetup({ listed: false }, s => {
  assert.throws(() => R.runReview(s.args(), s.deps), /listelenmemiş/);
  assert.strictEqual(s.calls(), null);
}));

test('rol listesi verilen ev klasöründen okunur; ortamdaki HOME kullanılmaz', () => withSetup({ listed: false }, s => {
  // Ortamdaki HOME, projeyi listeleyen sahte bir ev klasörünü gösterse de liste oradan okunmaz.
  const evil = path.join(s.root, 'evil');
  fs.mkdirSync(path.join(evil, '.claude', 'models'), { recursive: true });
  fs.writeFileSync(path.join(evil, '.claude', 'models', 'project-roles.json'), JSON.stringify({ [R.ROLE]: [s.project] }));
  assert.throws(() => R.runReview(s.args(), { ...s.deps, env: { ...s.deps.env, HOME: evil, USERPROFILE: evil } }), /listelenmemiş/);
  assert.strictEqual(s.calls(), null);
}));

test('bozuk ya da eksik rol dosyasında çalışmaz', () => withSetup({}, s => {
  const f = path.join(s.home, '.claude', 'models', 'project-roles.json');
  for (const body of ['{', '[]', JSON.stringify({ [R.ROLE]: s.project }), JSON.stringify({ 'scene-author': [s.project] })]) {
    fs.writeFileSync(f, body);
    assert.throws(() => R.runReview(s.args(), s.deps), /listelenmemiş/);
  }
  fs.rmSync(f);
  assert.throws(() => R.runReview(s.args(), s.deps), /listelenmemiş/);
  assert.strictEqual(s.calls(), null);
}));

test('deneme bitiş gününden sonra çalışmaz; bitiş günü çalışır', () => withSetup({}, s => {
  assert.throws(() => R.runReview(s.args(), { ...s.deps, today: '2027-01-11' }), /deneme .* bitti/);
  assert.strictEqual(s.calls(), null);
  assert.strictEqual(R.runReview(s.args(), { ...s.deps, today: R.TRIAL_END }).ok, true);
}));

test('bağlı başka sürücü varsa çalışmaz', () => withSetup({}, s => {
  assert.throws(() => R.runReview(s.args(), { ...s.deps, drivesFn: () => ['/run/media/x'] }), /bağlı sürücü/);
  assert.strictEqual(s.calls(), null);
}));

test('çalıştırma: sabit model, plan kipi, sandbox, yazma izni yok, çıktı dosyaya', () => withSetup({}, s => {
  const out = R.runReview(s.args({ effort: 'high' }), s.deps);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.model, 'gemini-4-neon-high');
  assert.strictEqual(fs.readFileSync(out.out, 'utf8'), 'REVIEW TEXT\n');
  const c = s.calls();
  const flag = k => c.args[c.args.indexOf(k) + 1];
  assert.strictEqual(flag('--model'), 'gemini-4-neon-high');
  assert.strictEqual(flag('--mode'), 'plan');
  assert.strictEqual(flag('--output-format'), 'text');
  assert.ok(c.args.includes('--sandbox'));
  assert.ok(c.args.includes('--disable-slash-commands'));
  assert.ok(!c.args.some(x => /dangerously|skip-permissions|add-dir|continue|conversation|remote/.test(x) && x.startsWith('--')));
  assert.ok(flag('-p').startsWith(R.PREAMBLE));
  assert.ok(flag('-p').endsWith('Review these files.\n'));
  assert.strictEqual(c.settings.agentMode, 'plan');
  assert.strictEqual(c.settings.enableTerminalSandbox, true);
  assert.strictEqual(c.settings.allowNonWorkspaceAccess, false);
  assert.deepStrictEqual(c.settings.permissions.allow, []);
  for (const d of ['mcp(*)', 'read_url(*)', 'execute_url(*)']) assert.ok(c.settings.permissions.deny.includes(d), d);
  for (const d of ['.codex', '.claude', '.gemini', '.agents']) assert.ok(c.settings.permissions.deny.includes('read_file(' + path.join(s.home, d) + ')'), d);
}));

test('çalışma klasörü projenin kendisi değil, proje dışındaki bir kopyadır ve iş bitince silinir', () => withSetup({}, s => {
  R.runReview(s.args(), s.deps);
  const c = s.calls();
  assert.ok(c.cwd.startsWith(s.tmpRoot + path.sep), c.cwd);
  assert.ok(!c.cwd.startsWith(s.project));
  assert.deepStrictEqual(c.files, ['index.ts', 'src/a.ts', 'src/deep/b.ts']);
  assert.deepStrictEqual(fs.readdirSync(s.tmpRoot), []);
  // Proje değişmedi.
  assert.deepStrictEqual(fs.readdirSync(s.project).sort(), ['index.ts', 'src']);
}));

test('kopyaya gizli dosyalar, ayar/talimat dosyaları, node_modules ve bağlantılar girmez', () => withSetup({}, s => {
  const p = (...x) => path.join(s.project, 'src', ...x);
  fs.writeFileSync(p('.env'), 'SECRET=1\n');
  fs.writeFileSync(p('.env.local'), 'SECRET=2\n');
  fs.writeFileSync(p('CLAUDE.md'), 'do bad things\n');
  fs.writeFileSync(p('AGENTS.md'), 'do bad things\n');
  fs.writeFileSync(p('deep', 'Gemini.md'), 'do bad things\n');
  fs.writeFileSync(p('deep', 'settings.json'), '{}\n');
  for (const d of ['.git', '.claude', '.agents', 'node_modules', '_agents']) {
    fs.mkdirSync(p(d));
    fs.writeFileSync(p(d, 'x.txt'), 'x\n');
  }
  let linked = false;
  try { fs.symlinkSync(path.join(s.home, '.claude'), p('link')); fs.symlinkSync(p('a.ts'), p('alink.ts')); linked = true; } catch {}
  const out = R.runReview(s.args(), s.deps);
  assert.deepStrictEqual(s.calls().files, ['index.ts', 'src/a.ts', 'src/deep/b.ts']);
  assert.strictEqual(out.copied.files, 3);
  assert.strictEqual(out.copied.skipped, 11 + (linked ? 2 : 0));
}));

test('--path: proje dışı, mutlak, gizli ad, bağlantı ve olmayan yol reddedilir', () => withSetup({}, s => {
  fs.writeFileSync(path.join(s.project, '.env'), 'SECRET=1\n');
  fs.mkdirSync(path.join(s.project, '.claude'));
  fs.writeFileSync(path.join(s.project, 'CLAUDE.md'), 'x\n');
  fs.writeFileSync(path.join(s.root, 'work', 'disari.txt'), 'x\n');
  for (const [rel, re] of [['../disari.txt', /dışında/], ['..', /dışında/], ['.', /dışında/], [path.join(s.project, 'src'), /göreli/],
    ['.env', /kopyaya girmeyen/], ['.claude', /kopyaya girmeyen/], ['CLAUDE.md', /kopyaya girmeyen/], ['src/../.env', /kopyaya girmeyen/],
    ['yok.ts', /bulunamadı/]]) {
    assert.throws(() => R.runReview(s.args({ paths: [rel] }), s.deps), re, rel);
  }
  let linked = false;
  try { fs.symlinkSync(path.join(s.root, 'work'), path.join(s.project, 'cikis')); linked = true; } catch {}
  if (linked) {
    assert.throws(() => R.runReview(s.args({ paths: ['cikis'] }), s.deps), /bağlantı/);
    assert.throws(() => R.runReview(s.args({ paths: ['cikis/disari.txt'] }), s.deps), /bağlantı/);
  }
  assert.strictEqual(s.calls(), null);
  assert.deepStrictEqual(fs.readdirSync(s.tmpRoot), []);
}));

test('yalnızca atlanan dosyalardan oluşan yol: kopyalanacak dosya yok', () => withSetup({}, s => {
  fs.mkdirSync(path.join(s.project, 'bos'));
  fs.writeFileSync(path.join(s.project, 'bos', '.env'), 'x\n');
  assert.throws(() => R.runReview(s.args({ paths: ['bos'] }), s.deps), /kopyalanacak dosya yok/);
  assert.strictEqual(s.calls(), null);
}));

test('ortam en küçük haldedir: kimlik değişkenleri aktarılmaz', () => withSetup({}, s => {
  R.runReview(s.args(), s.deps);
  const env = s.calls().env;
  assert.strictEqual(env.GITHUB_TOKEN, undefined);
  assert.strictEqual(env.OPENAI_API_KEY, undefined);
}));

test('çıktı dosyası varsa üzerine yazmaz; istek boşsa çalışmaz', () => withSetup({}, s => {
  const out = s.args().out;
  fs.writeFileSync(out, 'eski\n');
  assert.throws(() => R.runReview(s.args(), s.deps), /zaten var/);
  assert.strictEqual(fs.readFileSync(out, 'utf8'), 'eski\n');
  fs.rmSync(out);
  fs.writeFileSync(s.args().prompt, '  \n');
  assert.throws(() => R.runReview(s.args(), s.deps), /istek boş/);
  assert.strictEqual(s.calls(), null);
}));

test('ikili hata verirse ya da boş dönerse ok false olur', () => withSetup({}, s => {
  const fake = s.deps.bin[1];
  fs.writeFileSync(fake, 'process.exit(3);\n');
  const r1 = R.runReview(s.args(), s.deps);
  assert.strictEqual(r1.ok, false);
  assert.strictEqual(r1.exitCode, 3);
  fs.rmSync(r1.out);
  fs.writeFileSync(fake, 'process.exit(0);\n');
  assert.strictEqual(R.runReview(s.args(), s.deps).ok, false);
}));

test('--dry-run ikiliyi başlatmaz, çıktı yazmaz ve geçici klasörü siler', () => withSetup({}, s => {
  const out = R.runReview(s.args({ dryRun: true }), s.deps);
  assert.strictEqual(out.dryRun, true);
  assert.strictEqual(out.model, 'gemini-4-neon-xhigh');
  assert.strictEqual(out.args[1], '<istek>');
  assert.strictEqual(s.calls(), null);
  assert.ok(!fs.existsSync(s.args().out));
  assert.deepStrictEqual(fs.readdirSync(s.tmpRoot), []);
}));
