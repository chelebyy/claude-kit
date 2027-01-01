'use strict';
// stage.cjs: yazarı güvenilmeyen setin çalıştırıcıya ait kopyası. Kopya yalnızca Linux'ta yapılır; öteki sistemlerde
// yalnızca reddin kendisi sınanır.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { stageUntrustedSet, STAGE_LIMITS, testHooks, STAGE_DIR, stageParentPath, ensureStageParent, sweepStale, SWEEP_MAX } = require('./stage.cjs');
const runModule = require('./run.cjs');

const LINUX = process.platform === 'linux';
const onlyLinux = !LINUX && 'kopya yalnızca Linux\'ta yapılır (tanıtıcıya göre açış)';

// Kopyanın gittiği yer her testte ayrı, boş bir klasördür: testten sonra orada bir şey kalmamalı.
function place() {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-test-stage-')));
  const parent = path.join(tmp, 'copies');
  fs.mkdirSync(parent);
  return { tmp, parent };
}
function set(tmp) {
  const root = path.join(tmp, 'set');
  fs.mkdirSync(path.join(root, 't1', 'fixture'), { recursive: true });
  fs.writeFileSync(path.join(root, 't1', 'task.json'), '{"id":"t1"}');
  fs.writeFileSync(path.join(root, 't1', 'fixture', 'x.js'), '1;');
  fs.mkdirSync(path.join(root, 'gizli-gorev'));
  fs.writeFileSync(path.join(root, 'gizli-gorev', 'sir.txt'), 'abc');
  return root;
}
const L = { files: 100, dirs: 100, depth: 10, bytes: 1000, fileBytes: 500, pathBytes: 10000 };
// Reddin iletisi sabit bir nedendir; setin hiçbir adını ya da yolunu taşımaz. Kopya klasörü reddedilince silinir.
const rejects = (parent, fn, why) => {
  assert.throws(fn, e => {
    assert.strictEqual(e.message, `görev seti kopyalanamadı: yazarı güvenilmeyen set reddedildi (${why})`);
    return true;
  });
  assert.deepStrictEqual(fs.readdirSync(parent), [], 'reddedilen kopya silinir');
};
// Ağacın tamamı (göreli yol -> içerik ya da 'dir').
function tree(root) {
  const out = {};
  (function walk(d, rel) {
    for (const n of fs.readdirSync(d).sort()) {
      const abs = path.join(d, n), r = rel ? `${rel}/${n}` : n;
      if (fs.lstatSync(abs).isDirectory()) { out[r] = 'dir'; walk(abs, r); } else out[r] = fs.readFileSync(abs, 'utf8');
    }
  })(root, '');
  return out;
}

test('kopya: değişmemiş setin kopyası aynı ağaçtır ve özeti canlı setin özetiyle aynıdır; sonuç kökü ve kökteki .git kopyalanmaz; kopya 0700 ve silinir', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  try {
    const root = set(tmp);
    fs.mkdirSync(path.join(root, 'results', 'r1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'results', 'r1', 'summary.json'), 'x'.repeat(5000));
    fs.mkdirSync(path.join(root, '.git'));
    fs.writeFileSync(path.join(root, '.git', 'index'), 'y'.repeat(5000));
    fs.writeFileSync(path.join(root, 't1', 'bos.txt'), '');
    fs.writeFileSync(path.join(root, 't1', 'tam.bin'), Buffer.alloc(L.fileBytes, 7));
    const s = stageUntrustedSet(root, { skipRootNames: ['results'], limits: L, tmpParent: parent });
    try {
      assert.ok(s.dir.startsWith(parent + path.sep));
      assert.strictEqual(fs.statSync(s.dir).mode & 0o777, 0o700);
      const want = tree(root);
      for (const k of Object.keys(want)) if (k === 'results' || k.startsWith('results/') || k === '.git' || k.startsWith('.git/')) delete want[k];
      assert.deepStrictEqual(tree(s.dir), want);
      assert.strictEqual(runModule.treeDigest(s.dir, []), runModule.treeDigest(root, [path.join(root, 'results')]));
      // Kopya bittikten sonra canlı sette yapılan değişiklik kopyaya ulaşmaz.
      fs.writeFileSync(path.join(root, 'gizli-gorev', 'sir.txt'), 'sonradan');
      assert.strictEqual(fs.readFileSync(path.join(s.dir, 'gizli-gorev', 'sir.txt'), 'utf8'), 'abc');
    } finally { s.cleanup(); }
    assert.deepStrictEqual(fs.readdirSync(parent), []);
    // Sonuç kökü de normal bir klasör olmalı.
    fs.rmSync(path.join(root, 'results'), { recursive: true });
    fs.writeFileSync(path.join(root, 'results'), 'dosya');
    rejects(parent, () => stageUntrustedSet(root, { skipRootNames: ['results'], limits: L, tmpParent: parent }), 'not a regular file or folder');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya: sınırı aşan set reddedilir, sınırın tam değeri geçer; sınır okunan bayta uygulanır', { skip: onlyLinux }, () => {
  const cases = [
    ['too many files', r => { for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(r, 'gizli-gorev', `f${i}`), ''); }, { files: 5 }],
    ['too many folders', r => { for (let i = 0; i < 3; i++) fs.mkdirSync(path.join(r, 'gizli-gorev', `d${i}`)); }, { dirs: 5 }],
    ['too deep', r => fs.mkdirSync(path.join(r, 'gizli-gorev', 'a', 'b', 'c'), { recursive: true }), { depth: 3 }],
    ['file too large', r => fs.writeFileSync(path.join(r, 'gizli-gorev', 'buyuk.bin'), Buffer.alloc(L.fileBytes + 1)), {}],
    ['set too large', r => { for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(r, 'gizli-gorev', `p${i}`), Buffer.alloc(400)); }, {}],
  ];
  for (const [why, build, lim] of cases) {
    const { tmp, parent } = place();
    try {
      const root = set(tmp);
      const limits = { ...L, ...lim };
      stageUntrustedSet(root, { limits, tmpParent: parent }).cleanup();
      build(root);
      rejects(parent, () => stageUntrustedSet(root, { limits, tmpParent: parent }), why);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  const { tmp, parent } = place();
  try {
    const root = set(tmp);
    // t1, t1/fixture, gizli-gorev: 3 klasör; 3 dosya; 'abc' + '1;' + task.json 11 bayt = 16; en derin klasör derinlik 2.
    stageUntrustedSet(root, { limits: { ...L, files: 3, dirs: 3, depth: 2, bytes: 16 }, tmpParent: parent }).cleanup();
    for (const lim of [{ files: 2 }, { dirs: 2 }, { depth: 1 }, { bytes: 15 }]) {
      assert.throws(() => stageUntrustedSet(root, { limits: { ...L, ...lim }, tmpParent: parent }), /reddedildi/, JSON.stringify(lim));
    }
    assert.deepStrictEqual(fs.readdirSync(parent), []);
    // Başta bakılan boyut sınırın içindeyken okunurken büyüyen dosya da durur (sınır okunan baytlardadır).
    // Büyüme boyut denetiminden ve yeniden açıştan sonra, okumadan hemen önce olur.
    let grew = false;
    testHooks.beforeRead = r => { if (r === 'gizli-gorev/sir.txt') { grew = true; fs.appendFileSync(path.join(root, 'gizli-gorev', 'sir.txt'), Buffer.alloc(L.fileBytes)); } };
    try { rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'file too large'); } finally { delete testHooks.beforeRead; }
    assert.ok(grew);
    // Toplam sınır da okunan baytlara uygulanır.
    fs.writeFileSync(path.join(root, 'gizli-gorev', 'sir.txt'), 'abc');
    testHooks.beforeRead = r => { if (r === 'gizli-gorev/sir.txt') fs.appendFileSync(path.join(root, 'gizli-gorev', 'sir.txt'), Buffer.alloc(L.fileBytes - 3)); };
    try { rejects(parent, () => stageUntrustedSet(root, { limits: { ...L, bytes: 400 }, tmpParent: parent }), 'set too large'); } finally { delete testHooks.beforeRead; }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya: set kökündeki girdi sınırı kopyadan önce uygulanır; atlanan adlar da sayılır', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  try {
    const root = set(tmp);
    fs.mkdirSync(path.join(root, 'results'));
    // Kökte t1, gizli-gorev ve results: 3 girdi.
    stageUntrustedSet(root, { skipRootNames: ['results'], rootEntries: 3, limits: L, tmpParent: parent }).cleanup();
    let opened = 0;
    testHooks.afterOpen = () => { opened++; };
    try { rejects(parent, () => stageUntrustedSet(root, { skipRootNames: ['results'], rootEntries: 2, limits: L, tmpParent: parent }), 'too many entries in the set root'); } finally { delete testHooks.afterOpen; }
    assert.strictEqual(opened, 0, 'hiçbir girdi kopyalanmak için açılmadı');
    // Sayımdan sonra köke eklenen girdi de kopya taramasında sınıra takılır.
    testHooks.afterRootCount = () => fs.mkdirSync(path.join(root, 'sonradan'));
    try { rejects(parent, () => stageUntrustedSet(root, { skipRootNames: ['results'], rootEntries: 3, limits: L, tmpParent: parent }), 'too many entries in the set root'); } finally { delete testHooks.afterRootCount; }
    assert.strictEqual(runModule.UNTRUSTED_SET_LIMITS.entries, 1000);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// Sinyalle öldürülen koşunun kopyası (finally çalışmaz) sonraki kopyada silinir: süreci çalışmayan, aynı kullanıcının
// klasörüyse. Çalışan sürecin kopyası, bağlantı ve kalıba uymayan ad kalır.
test('kopya: süreci çalışmayan eski kopyalar silinir; çalışan sürecinki, bağlantı ve başka adlar kalır', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  try {
    const root = set(tmp);
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const deadPid = Number(dead.stdout);
    assert.ok(deadPid > 0);
    const mk = name => { fs.mkdirSync(path.join(parent, name)); fs.writeFileSync(path.join(parent, name, 'gizli.txt'), 'x'); };
    mk(`model-eval-set-${deadPid}-abc123`);
    mk(`model-eval-set-${process.ppid}-def456`);
    mk(`model-eval-set-${deadPid}-kisa`);
    mk('baska-klasor');
    const target = path.join(tmp, 'hedef');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'kalmali.txt'), 'y');
    fs.symlinkSync(target, path.join(parent, `model-eval-set-${deadPid}-lnk999`));
    const s = stageUntrustedSet(root, { limits: L, tmpParent: parent });
    try {
      const left = fs.readdirSync(parent).sort();
      assert.ok(!left.includes(`model-eval-set-${deadPid}-abc123`), 'süreci çalışmayan kopya silindi');
      for (const n of [`model-eval-set-${process.ppid}-def456`, `model-eval-set-${deadPid}-kisa`, 'baska-klasor', `model-eval-set-${deadPid}-lnk999`, path.basename(s.dir)]) assert.ok(left.includes(n), n);
      assert.match(path.basename(s.dir), new RegExp(`^model-eval-set-${process.pid}-[A-Za-z0-9]{6}$`));
      assert.strictEqual(fs.readFileSync(path.join(target, 'kalmali.txt'), 'utf8'), 'y', 'bağlantının hedefi silinmedi');
    } finally { s.cleanup(); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya: toplam yol uzunluğu sınırlıdır', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  try {
    const root = set(tmp);
    const total = ['t1', 't1/fixture', 't1/fixture/x.js', 't1/task.json', 'gizli-gorev', 'gizli-gorev/sir.txt'].reduce((n, r) => n + Buffer.byteLength(r), 0);
    stageUntrustedSet(root, { limits: { ...L, pathBytes: total }, tmpParent: parent }).cleanup();
    rejects(parent, () => stageUntrustedSet(root, { limits: { ...L, pathBytes: total - 1 }, tmpParent: parent }), 'names too long');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya: bağlantı, sabit bağlantı ve FIFO reddedilir; yolunda bağlantı olan kök reddedilir', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  const outside = path.join(tmp, 'disari');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'ana-makine.txt'), 'gizli');
  try {
    let root = set(tmp);
    fs.linkSync(path.join(outside, 'ana-makine.txt'), path.join(root, 'gizli-gorev', 'kopya.txt'));
    rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'not a regular file or folder');
    fs.rmSync(root, { recursive: true });
    root = set(tmp);
    fs.symlinkSync(outside, path.join(root, 'gizli-gorev', 'lnk'));
    rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'link');
    fs.rmSync(path.join(root, 'gizli-gorev', 'lnk'));
    fs.symlinkSync(path.join(outside, 'ana-makine.txt'), path.join(root, 'gizli-gorev', 'lnk'));
    rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'link');
    fs.rmSync(path.join(root, 'gizli-gorev', 'lnk'));
    const ff = spawnSync('mkfifo', [path.join(root, 'gizli-gorev', 'boru')]);
    if (ff.status === 0) {
      // Okunmak için açılmaz (açılsaydı yazanı olmayan bir FIFO kopyayı takardı): türüne O_PATH tanıtıcısıyla bakılır.
      rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'not a regular file or folder');
      fs.rmSync(path.join(root, 'gizli-gorev', 'boru'));
    }
    stageUntrustedSet(root, { limits: L, tmpParent: parent }).cleanup();
    // Kökün kendisi ya da bir atası bağlantıysa kopya başlamaz.
    fs.symlinkSync(root, path.join(tmp, 'set-lnk'));
    rejects(parent, () => stageUntrustedSet(path.join(tmp, 'set-lnk'), { limits: L, tmpParent: parent }), 'link or non-folder in the set path');
    fs.symlinkSync(tmp, path.join(outside, 'ata'));
    rejects(parent, () => stageUntrustedSet(path.join(outside, 'ata', 'set'), { limits: L, tmpParent: parent }), 'link or non-folder in the set path');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// Kopya sürerken bir klasörü bağlantıyla değiştiren süreç dışarıdaki bir dosyayı kopyaya sokamaz: açılmış klasör
// tanıtıcısı yolu yeniden çözmez. Değiştirme açmadan önce olursa girdi bağlantıdır ve reddedilir; sonra olursa kopya
// asıl klasörün içeriğini alır. Her iki durumda da dışarıdaki içerik kopyada yoktur.
test('kopya: kopya sürerken üst klasörü bağlantıyla değiştirmek dışarıdaki dosyayı kopyaya sokmaz', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  const outside = path.join(tmp, 'disari');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'sir.txt'), 'ana makinenin sirri');
  const swapIn = root => {
    fs.renameSync(path.join(root, 'gizli-gorev'), path.join(tmp, 'yedek'));
    fs.symlinkSync(outside, path.join(root, 'gizli-gorev'));
  };
  try {
    for (const at of ['gizli-gorev', 'gizli-gorev/sir.txt']) {
      const root = set(tmp);
      let swapped = false;
      testHooks.afterOpen = r => { if (r === at && !swapped) { swapped = true; swapIn(root); } };
      let s;
      try { s = stageUntrustedSet(root, { limits: L, tmpParent: parent }); } finally { delete testHooks.afterOpen; }
      try {
        assert.ok(swapped, at);
        assert.strictEqual(fs.readFileSync(path.join(s.dir, 'gizli-gorev', 'sir.txt'), 'utf8'), 'abc', at);
        assert.ok(!JSON.stringify(tree(s.dir)).includes('ana makinenin'), at);
      } finally { s.cleanup(); }
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(path.join(tmp, 'yedek'), { recursive: true, force: true });
    }
    // Değiştirme klasör açılmadan önceyse girdi bağlantıdır: kopya reddedilir.
    const root = set(tmp);
    testHooks.afterOpen = r => { if (r === 't1' && fs.lstatSync(path.join(root, 'gizli-gorev')).isDirectory()) swapIn(root); };
    let out;
    try { out = stageUntrustedSet(root, { limits: L, tmpParent: parent }); } catch (e) { out = e; } finally { delete testHooks.afterOpen; }
    if (out instanceof Error) assert.strictEqual(out.message, 'görev seti kopyalanamadı: yazarı güvenilmeyen set reddedildi (link)');
    else {
      // Okuma sırası dosya sistemine bağlıdır: gizli-gorev t1'den önce okunduysa asıl içerik kopyalanmıştır.
      try { assert.ok(!JSON.stringify(tree(out.dir)).includes('ana makinenin')); } finally { out.cleanup(); }
    }
    assert.deepStrictEqual(fs.readdirSync(parent), []);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya: kökün altında bir bağlama noktası varsa reddedilir (kopyadan önce ve sonra)', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  try {
    const root = set(tmp);
    const line = p => `36 35 98:0 / ${p.replace(/ /g, '\\040')} rw,noatime master:1 - ext4 /dev/root rw`;
    testHooks.mountinfoText = () => [line('/'), line(path.dirname(root)), line(root)].join('\n') + '\n';
    try { stageUntrustedSet(root, { limits: L, tmpParent: parent }).cleanup(); } finally { delete testHooks.mountinfoText; }
    testHooks.mountinfoText = () => [line('/'), line(path.join(root, 'gizli-gorev'))].join('\n') + '\n';
    try { rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'mount under the set'); } finally { delete testHooks.mountinfoText; }
    // Boşluklu bağlama noktası kaçışıyla çözülür.
    fs.mkdirSync(path.join(root, 'bir klasor'));
    testHooks.mountinfoText = () => line(path.join(root, 'bir klasor')) + '\n';
    try { rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'mount under the set'); } finally { delete testHooks.mountinfoText; }
    // Kopyanın ortasında kurulan bağlama da sonraki bakışta görülür.
    let n = 0;
    testHooks.mountinfoText = () => (n++ ? line(path.join(root, 't1')) : line('/')) + '\n';
    try { rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'mount under the set'); } finally { delete testHooks.mountinfoText; }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya: kopya klasörü setin ya da görev yazarının özel kökünün içinde olamaz', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  try {
    const root = set(tmp);
    rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent, privateRoot: tmp }), 'copy folder inside the set or the author root');
    rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent, privateRoot: parent }), 'copy folder inside the set or the author root');
    const inner = path.join(root, 'gizli-gorev');
    assert.throws(() => stageUntrustedSet(root, { limits: L, tmpParent: inner }), /copy folder inside the set/);
    assert.deepStrictEqual(fs.readdirSync(inner), ['sir.txt']);
    // Geçici klasör setin ya da özel kökün kendisi ya da içiyse, kalıba uyan ve süreci çalışmayan bir klasör de silinmez.
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const look = `model-eval-set-${Number(dead.stdout)}-abc123`;
    fs.mkdirSync(path.join(root, look));
    fs.writeFileSync(path.join(root, look, 'veri.txt'), 'kalmali');
    for (const [tmpParent, privateRoot] of [[root, null], [inner, null], [root, root], [tmp, tmp]]) {
      assert.throws(() => stageUntrustedSet(root, { limits: L, tmpParent, privateRoot }), /copy folder inside the set or the author root/, tmpParent);
      assert.strictEqual(fs.readFileSync(path.join(root, look, 'veri.txt'), 'utf8'), 'kalmali', tmpParent);
    }
    assert.deepStrictEqual(fs.readdirSync(inner), ['sir.txt']);
    // Geçici klasör yolu bir bağlantıysa denetimden sonra başka yere çevrilmesi işe yaramaz: silme ve kopya denetlenen
    // gerçek yolda yapılır.
    const other = path.join(tmp, 'baska');
    fs.mkdirSync(other);
    fs.mkdirSync(path.join(other, look));
    fs.writeFileSync(path.join(other, look, 'veri.txt'), 'kalmali');
    const lnk = path.join(tmp, 'tmp-lnk');
    fs.symlinkSync(parent, lnk);
    testHooks.afterPlaceCheck = () => { fs.rmSync(lnk); fs.symlinkSync(other, lnk); };
    let s;
    try { s = stageUntrustedSet(root, { limits: L, tmpParent: lnk }); } finally { delete testHooks.afterPlaceCheck; }
    try {
      assert.strictEqual(path.dirname(s.dir), parent, 'kopya denetlenen yerde');
      assert.deepStrictEqual(fs.readdirSync(other), [look], 'çevrilen hedefte hiçbir şey açılmadı');
      assert.strictEqual(fs.readFileSync(path.join(other, look, 'veri.txt'), 'utf8'), 'kalmali', 'çevrilen hedefte hiçbir şey silinmedi');
    } finally { s.cleanup(); }
    // Çözülemeyen geçici klasör yolu reddedilir.
    assert.throws(() => stageUntrustedSet(root, { limits: L, tmpParent: path.join(tmp, 'yok') }), /copy folder unusable/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya: beklenmeyen dosya sistemi hatası ad taşımayan iletiyle bildirilir', { skip: (onlyLinux || process.getuid() === 0) && 'yalnızca Linux\'ta ve root olmayan hesapta' }, () => {
  const { tmp, parent } = place();
  const root = set(tmp);
  try {
    fs.chmodSync(path.join(root, 'gizli-gorev'), 0o000);
    rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'unreadable');
    fs.chmodSync(path.join(root, 'gizli-gorev'), 0o755);
    fs.chmodSync(path.join(root, 'gizli-gorev', 'sir.txt'), 0o000);
    rejects(parent, () => stageUntrustedSet(root, { limits: L, tmpParent: parent }), 'unreadable');
  } finally {
    try { fs.chmodSync(path.join(root, 'gizli-gorev'), 0o755); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('kopya: Linux dışında yazarı güvenilmeyen set reddedilir ve hiçbir şey yazılmaz', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-test-stage-'));
  try {
    for (const platform of ['win32', 'darwin']) {
      assert.throws(() => stageUntrustedSet(tmp, { platform, tmpParent: tmp }), /yalnızca Linux ana makinesinde çalışır/);
    }
    assert.deepStrictEqual(fs.readdirSync(tmp), []);
    if (!LINUX) assert.throws(() => stageUntrustedSet(tmp, { tmpParent: tmp }), /yalnızca Linux ana makinesinde çalışır/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya: varsayılan sınırlar çalıştırıcının özet sınırlarıdır', () => {
  assert.strictEqual(runModule.UNTRUSTED_DIGEST_LIMITS, STAGE_LIMITS);
  assert.deepStrictEqual(STAGE_LIMITS, { files: 20 * runModule.UNTRUSTED_LIMITS.files, dirs: 20 * runModule.UNTRUSTED_LIMITS.dirs, depth: runModule.UNTRUSTED_LIMITS.depth + 1,
    bytes: 16 * runModule.UNTRUSTED_LIMITS.bytes, fileBytes: runModule.UNTRUSTED_LIMITS.fileBytes, pathBytes: 16 * 1024 * 1024 });
});

// Kopya kökü: ev klasörünün altında ~/model-eval-stage (0700, hesabın). Görev yazarının sandbox'ı /tmp'ye ve ~/.cache'e
// yazabildi (2027-01-01 ölçümü); kopya artık oraya açılmaz. Yazarın ön kontrolü aynı kökü ölçer (author.cjs).
test('kopya kökü: varsayılan yer ev klasöründeki model-eval-stage\'dir (0700); /tmp kullanılmaz ve oradaki eski kopyalar süpürülmez', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  const home = path.join(tmp, 'ev');
  fs.mkdirSync(home);
  testHooks.home = home;
  try {
    const root = set(tmp);
    // TMPDIR'deki (burada: place() klasörü) süreci çalışmayan bir kopyaya dokunulmaz: o yer artık çalıştırıcınınki değil.
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const old = path.join(parent, `model-eval-set-${Number(dead.stdout)}-abc123`);
    fs.mkdirSync(old);
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = parent;
    let s;
    try { s = stageUntrustedSet(root, { limits: L }); } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
    try {
      const stage = stageParentPath(home);
      assert.strictEqual(path.dirname(s.dir), stage);
      assert.strictEqual(fs.statSync(stage).mode & 0o777, 0o700);
      assert.strictEqual(fs.statSync(s.dir).mode & 0o777, 0o700);
      assert.ok(fs.existsSync(old), 'TMPDIR\'deki eski kopya süpürülmez');
    } finally { s.cleanup(); }
    assert.deepStrictEqual(fs.readdirSync(stageParentPath(home)), [], 'kopya silinir, kök kalır');
  } finally { delete testHooks.home; fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya kökü: bağlantı, klasör olmayan, başkalarına açık ya da başka hesabın kökü reddedilir ve içine yazılmaz', { skip: onlyLinux }, () => {
  const { tmp } = place();
  try {
    const root = set(tmp);
    const mkHome = n => { const h = path.join(tmp, n); fs.mkdirSync(h); return h; };
    const stageOf = h => stageParentPath(h);
    const refuse = (h, label) => {
      testHooks.home = h;
      try { assert.throws(() => stageUntrustedSet(root, { limits: L }), /\(copy folder unusable\)$/, label); } finally { delete testHooks.home; }
    };
    // Bağlantı: hedefi yazılabilir bir klasör olsa da kök reddedilir ve hedefte hiçbir şey açılmaz.
    const h1 = mkHome('ev-lnk');
    const target = path.join(tmp, 'hedef');
    fs.mkdirSync(target, { mode: 0o700 });
    fs.symlinkSync(target, stageOf(h1));
    refuse(h1, 'bağlantı');
    assert.deepStrictEqual(fs.readdirSync(target), []);
    // Klasör değil.
    const h2 = mkHome('ev-dosya');
    fs.writeFileSync(stageOf(h2), 'x');
    refuse(h2, 'dosya');
    // Grup ya da başkaları için izinli (önceden açılmış) kök.
    for (const mode of [0o750, 0o707, 0o770]) {
      const h = mkHome('ev-' + mode.toString(8));
      fs.mkdirSync(stageOf(h));
      fs.chmodSync(stageOf(h), mode);
      refuse(h, mode.toString(8));
      assert.deepStrictEqual(fs.readdirSync(stageOf(h)), [], mode.toString(8));
    }
    // Başka hesabın kökü (sahiplik karşılaştırması: uid parametresiyle).
    const h3 = mkHome('ev-sahip');
    assert.throws(() => ensureStageParent(h3, process.getuid() + 1), /\(copy folder unusable\)$/);
    assert.strictEqual(ensureStageParent(h3), stageOf(fs.realpathSync.native(h3)));
    // Ev klasörünün kendisi bir bağlantıysa kök gerçek yolun altında açılır.
    const real = mkHome('ev-gercek');
    const viaLink = path.join(tmp, 'ev-bag');
    fs.symlinkSync(real, viaLink);
    assert.strictEqual(ensureStageParent(viaLink), stageOf(real));
    // Ev klasörü yoksa reddedilir.
    assert.throws(() => ensureStageParent(path.join(tmp, 'yok')), /\(copy folder unusable\)$/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('kopya kökü: tanımı yazarın ön kontrolününkiyle aynıdır (author.cjs STAGE_DIR)', () => {
  const author = require('./author.cjs');
  assert.deepStrictEqual(author.STAGE_DIR, STAGE_DIR);
  assert.strictEqual(author.stageParentPath('/ev'), stageParentPath('/ev'));
  assert.deepStrictEqual(STAGE_DIR, ['model-eval-stage']);
});

test('kopya: bir koşu en fazla SWEEP_MAX eski kopya siler; kalanlar sonraki koşulara kalır', { skip: onlyLinux }, () => {
  const { tmp, parent } = place();
  try {
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const pid = Number(dead.stdout);
    const n = SWEEP_MAX + 5;
    for (let i = 0; i < n; i++) fs.mkdirSync(path.join(parent, `model-eval-set-${pid}-a${String(i).padStart(5, '0')}`));
    sweepStale(parent);
    assert.strictEqual(fs.readdirSync(parent).length, n - SWEEP_MAX);
    sweepStale(parent);
    assert.strictEqual(fs.readdirSync(parent).length, 0);
    assert.strictEqual(SWEEP_MAX, 16);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
