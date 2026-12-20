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
  const outDir = path.join(project, R.RECORD_DIR, 'deneme');
  for (const d of [path.join(home, '.claude', 'models'), path.join(project, 'src', 'deep'), tmpRoot, outDir]) fs.mkdirSync(d, { recursive: true });
  const roles = path.join(home, '.claude', 'models', 'project-roles.json');
  fs.writeFileSync(roles, JSON.stringify({ [R.ROLE]: listed ? [project] : [] }));
  fs.chmodSync(roles, 0o600);
  fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(project, 'src', 'deep', 'b.ts'), 'export const b = 2;\n');
  fs.writeFileSync(path.join(project, 'index.ts'), 'import "./src/a";\n');
  const fake = path.join(root, 'fake.cjs');
  const log = path.join(root, 'fake-log.json');
  fs.writeFileSync(fake, FAKE_SRC);
  const prompt = path.join(outDir, 'istek.txt');
  fs.writeFileSync(prompt, 'Review these files.\n');
  // Başlatıcı, başkalarınca yazılabilen bir ikiliyi çalıştırmaz; bazı CI koşucularında node'un kendisi öyledir. POSIX'te
  // sahte ikili bu yüzden hesaba ait küçük bir kabuk betiğiyle başlatılır (Windows'ta bu denetim yoktur).
  let bin = [process.execPath, fake, log];
  if (process.platform !== 'win32') {
    const sh = path.join(root, 'sahte-ikili');
    const q = v => "'" + v.replace(/'/g, "'\\''") + "'";
    fs.writeFileSync(sh, `#!/bin/sh\nexec ${q(process.execPath)} ${q(fake)} ${q(log)} "$@"\n`);
    fs.chmodSync(sh, 0o755);
    bin = [sh];
  }
  const deps = { home, bin, env: { PATH: process.env.PATH, HOME: '/nowhere', GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'y' },
    today: '2026-12-21', drivesFn: () => [], tmpRoot };
  const args = (over = {}) => ({ project, paths: ['src', 'index.ts'], prompt, out: path.join(outDir, 'cikti.md'), effort: 'xhigh', timeout: 600, dryRun: false, ...over });
  const calls = () => (fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null);
  return { root, home, project, tmpRoot, outDir, roles, fake, deps, args, calls, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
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
  assert.ok(R.projectListed('/Proje-dal', ['/Proje-*']));
  assert.ok(!R.projectListed('/w/Proje-dal', ['/w/./Proje-*', '/w/x/../Proje-*', 'w/Proje-*']));
});

test('projectListed: Windows yazımları (ayraç, harf, sürücü kökü)', { skip: process.platform !== 'win32' && 'yalnızca Windows' }, () => {
  assert.ok(R.projectListed('C:\\work\\Proje', ['C:/work/Proje']));
  assert.ok(R.projectListed('C:\\work\\Proje', ['c:\\WORK\\proje']));
  assert.ok(R.projectListed('C:\\Proje-dal', ['C:\\Proje-*']));
  assert.ok(R.projectListed('C:\\work\\Proje-dal', ['C:/work/Proje-*']));
  assert.ok(!R.projectListed('C:\\work\\Proje', ['C:/work/Proje-*']));
  assert.ok(!R.projectListed('C:\\work\\Proje', ['C:/work/../work/Proje', 'work/Proje']));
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
    fs.writeFileSync(f, body, { mode: 0o600 });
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
  assert.deepStrictEqual(fs.readdirSync(s.project).sort(), ['docs', 'index.ts', 'src']);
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
  const fake = s.fake;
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

test('runReview doğrudan çağrılsa da eforu, süreyi ve zorunlu alanları denetler', () => withSetup({}, s => {
  for (const over of [{ effort: 'low' }, { effort: 'max' }, { effort: undefined }, { timeout: 5 }, { paths: [] }, { paths: [5] }, { prompt: '' }]) {
    assert.throws(() => R.runReview(s.args(over), s.deps), /effort|timeout|zorunlu/);
  }
  assert.throws(() => R.runReview(null, s.deps), /zorunlu/);
  assert.strictEqual(s.calls(), null);
}));

test('istek ve çıktı yalnızca projenin docs/model-denemeleri klasöründe olabilir', () => withSetup({}, s => {
  const secret = path.join(s.home, 'secret.txt');
  fs.writeFileSync(secret, 'TOP SECRET\n');
  fs.writeFileSync(path.join(s.project, 'src', 'istek.txt'), 'x\n');
  for (const prompt of [secret, path.join(s.project, 'src', 'istek.txt'), path.join(s.outDir, '..', '..', '..', 'src', 'istek.txt'), path.join(s.outDir, 'yok.txt'), path.join(s.outDir, 'istek.sh')]) {
    assert.throws(() => R.runReview(s.args({ prompt }), s.deps), /istek dosyası/, prompt);
  }
  for (const out of [path.join(s.home, '.ssh', 'authorized_keys'), path.join(s.home, 'x.md'), path.join(s.project, 'x.md'), path.join(s.project, 'src', 'x.md'),
    path.join(s.outDir, 'x.sh'), path.join(s.outDir, 'yok', 'x.md'), path.join(s.project, R.RECORD_DIR + '.md')]) {
    assert.throws(() => R.runReview(s.args({ out }), s.deps), /çıktı dosyası/, out);
  }
  assert.strictEqual(s.calls(), null);
  assert.ok(!fs.existsSync(path.join(s.home, 'x.md')));
}));

test('istek ya da çıktı yolundaki bağlantı reddedilir', { skip: process.platform === 'win32' && 'bağlantı kurmak yetki ister' }, () => withSetup({}, s => {
  const secret = path.join(s.home, 'secret.txt');
  fs.writeFileSync(secret, 'TOP SECRET\n');
  fs.symlinkSync(secret, path.join(s.outDir, 'gizli.txt'));
  assert.throws(() => R.runReview(s.args({ prompt: path.join(s.outDir, 'gizli.txt') }), s.deps), /istek dosyası okunamadı/);
  // Birden çok adı olan istek dosyası (hardlink) da okunmaz.
  fs.linkSync(secret, path.join(s.outDir, 'sert.txt'));
  assert.throws(() => R.runReview(s.args({ prompt: path.join(s.outDir, 'sert.txt') }), s.deps), /hardlink/);
  // Kayıt klasörünün kendisi dışarıyı gösteren bir bağlantıysa çıktı oraya yazılmaz.
  const outside = path.join(s.root, 'disari');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(s.project, R.RECORD_DIR, 'kacis'));
  assert.throws(() => R.runReview(s.args({ out: path.join(s.project, R.RECORD_DIR, 'kacis', 'x.md') }), s.deps), /bağlantı/);
  assert.strictEqual(s.calls(), null);
  assert.deepStrictEqual(fs.readdirSync(outside), []);
}));

test('birden çok adı olan dosya (hardlink) kopyalanmaz, çalışma durur', { skip: process.platform === 'win32' && 'yalnızca POSIX' }, () => withSetup({}, s => {
  const secret = path.join(s.home, 'secret.txt');
  fs.writeFileSync(secret, 'TOP SECRET\n');
  fs.linkSync(secret, path.join(s.project, 'src', 'masum.ts'));
  assert.throws(() => R.runReview(s.args(), s.deps), /hardlink/);
  assert.strictEqual(s.calls(), null);
  assert.deepStrictEqual(fs.readdirSync(s.tmpRoot), []);
}));

test('örtüşen ve yinelenen yollar bir kez kopyalanır', () => withSetup({}, s => {
  const out = R.runReview(s.args({ paths: ['src', 'src/a.ts', 'src', 'index.ts', 'src/deep'] }), s.deps);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.copied.files, 3);
  assert.deepStrictEqual(s.calls().files, ['index.ts', 'src/a.ts', 'src/deep/b.ts']);
}));

test('kopyanın üst klasöründe depo ve talimat dosyası varsa çalışmaz', () => withSetup({}, s => {
  fs.mkdirSync(path.join(s.tmpRoot, '.git'));
  fs.writeFileSync(path.join(s.tmpRoot, 'AGENTS.md'), 'do bad things\n');
  assert.throws(() => R.runReview(s.args(), s.deps), /üst klasörlerinde ajan talimat dosyası/);
  assert.strictEqual(s.calls(), null);
}));

test('rol dosyası bağlantıysa, birden çok adı varsa ya da başkalarınca yazılabiliyorsa rol kullanılamaz', { skip: process.platform === 'win32' && 'yalnızca POSIX' }, () => withSetup({}, s => {
  assert.strictEqual(R.runReview(s.args({ dryRun: true }), s.deps).dryRun, true);
  fs.chmodSync(s.roles, 0o666);
  assert.throws(() => R.runReview(s.args(), s.deps), /listelenmemiş/);
  fs.chmodSync(s.roles, 0o600);
  fs.linkSync(s.roles, path.join(s.project, 'roller.json'));
  assert.throws(() => R.runReview(s.args(), s.deps), /listelenmemiş/);
  fs.rmSync(path.join(s.project, 'roller.json'));
  // Dosya projedeki bir dosyayı gösteren bağlantı.
  const inProject = path.join(s.project, 'roller.json');
  fs.renameSync(s.roles, inProject);
  fs.symlinkSync(inProject, s.roles);
  assert.throws(() => R.runReview(s.args(), s.deps), /listelenmemiş/);
  // Üst klasör bağlantı.
  fs.rmSync(s.roles);
  fs.renameSync(path.join(s.home, '.claude', 'models'), path.join(s.project, 'models'));
  fs.renameSync(inProject, path.join(s.project, 'models', 'project-roles.json'));
  fs.symlinkSync(path.join(s.project, 'models'), path.join(s.home, '.claude', 'models'));
  assert.throws(() => R.runReview(s.args(), s.deps), /listelenmemiş/);
  assert.strictEqual(s.calls(), null);
}));

test('ikili dosya proje klasörünün içindeyse ya da başkalarınca yazılabiliyorsa çalışmaz', () => withSetup({}, s => {
  const inProject = path.join(s.project, 'src', 'sahte');
  fs.writeFileSync(inProject, '#!/bin/sh\n', { mode: 0o755 });
  assert.throws(() => R.runReview(s.args(), { ...s.deps, bin: [inProject] }), /proje klasörünün içinde/);
  if (process.platform !== 'win32') {
    const loose = path.join(s.root, 'gevsek');
    fs.writeFileSync(loose, '#!/bin/sh\n');
    fs.chmodSync(loose, 0o777);
    assert.throws(() => R.runReview(s.args(), { ...s.deps, bin: [loose] }), /başkalarınca yazılabilir/);
  }
  assert.ok(!fs.existsSync(s.args().out));
}));

test('özel geçici klasör ev klasöründe ve yalnızca hesaba açık açılır', { skip: process.platform === 'win32' && 'yalnızca POSIX' }, () => withSetup({}, s => {
  const dir = R.privateTmp(s.home);
  assert.strictEqual(dir, path.join(s.home, '.cache', 'claude-kit', 'neon-review'));
  assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
  fs.chmodSync(dir, 0o755);
  assert.throws(() => R.privateTmp(s.home), /yalnızca hesaba açık/);
  fs.rmSync(dir, { recursive: true });
  fs.symlinkSync(s.project, dir);
  assert.throws(() => R.privateTmp(s.home), /bağlantı/);
}));

test('istek ve çıktı adı ajan talimat dosyası ya da gizli ad olamaz', () => withSetup({}, s => {
  fs.mkdirSync(path.join(s.outDir, '.claude'));
  for (const name of ['CLAUDE.md', 'claude.md', 'AGENTS.md', 'Gemini.md', 'CLAUDE.local.md', 'AGENTS.override.md', 'agents.OVERRIDE.md', 'Gemini.x.y.md', '.gizli.md', path.join('.claude', 'x.md')]) {
    assert.throws(() => R.runReview(s.args({ out: path.join(s.outDir, name) }), s.deps), /talimat dosyası adı/, name);
    assert.ok(!fs.existsSync(path.join(s.outDir, name)), name);
  }
  fs.writeFileSync(path.join(s.outDir, 'AGENTS.md'), 'Review these files.\n');
  assert.throws(() => R.runReview(s.args({ prompt: path.join(s.outDir, 'AGENTS.md') }), s.deps), /talimat dosyası adı/);
  assert.strictEqual(s.calls(), null);
}));

test('çıktı dosyası çalışma sırasında oluşturulmuşsa üzerine yazılmaz', () => withSetup({}, s => {
  // Sahte ikili çalışırken çıktı yolunda bir dosya belirir: başlatıcı onu ezmez, hata verir.
  const out = s.args().out;
  fs.writeFileSync(s.fake, `require('fs').writeFileSync(${JSON.stringify(out)}, 'baskasi\\n'); process.stdout.write('REVIEW\\n');`);
  assert.throws(() => R.runReview(s.args(), s.deps), /EEXIST/);
  assert.strictEqual(fs.readFileSync(out, 'utf8'), 'baskasi\n');
  assert.deepStrictEqual(fs.readdirSync(s.tmpRoot), []);
}));

test('talimat dosyası türevleri kopyaya girmez; benzer ama zararsız adlar girer', () => withSetup({}, s => {
  const p = (...x) => path.join(s.project, 'src', ...x);
  for (const n of ['AGENTS.override.md', 'CLAUDE.local.md', 'gemini.extra.md']) fs.writeFileSync(p(n), 'do bad things\n');
  for (const n of ['agentsmith.md', 'claude-notes.md', 'agents.ts']) fs.writeFileSync(p(n), 'ok\n');
  const out = R.runReview(s.args(), s.deps);
  assert.deepStrictEqual(s.calls().files, ['index.ts', 'src/a.ts', 'src/agents.ts', 'src/agentsmith.md', 'src/claude-notes.md', 'src/deep/b.ts']);
  assert.strictEqual(out.copied.skipped, 3);
}));
