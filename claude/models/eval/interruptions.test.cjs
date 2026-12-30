'use strict';
// Çalıştırma: node --test claude/models/eval/interruptions.test.cjs  (kurulum adımı gerekmez)
// Kesintiye duyarlılık: liste (özetten ve dosyadan), okunuş, "Ortanca" sayımları, sekiz hesabın adları.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fromSummary, plannedStems, fromFiles, interruptionList, reading, applyReading, baselineMedian, candidateMedian, calculations, unreadRecords, main } = require('./interruptions.cjs');
const run = require('./run.cjs');

const dirs = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'interruptions-test-')); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const open = (attempt = 1) => ({ attempt, startedAt: '2026-12-30T10:00:00.000Z' });
const IDS = ['alpha', 'beta.v2', 'gamma'];

test('özetten: satırı ya da önceki girişimlerinden biri işaret taşıyan deneme listededir; bir deneme bir kez sayılır', () => {
  const summary = { tasks: [
    { id: 'alpha', pass: true },
    // Hâlâ açık girişim.
    { id: 'beta.v2', pass: null, attemptOpen: open() },
    // İki kez kesilmiş, sonra bitmiş deneme: işaretler previousAttempts altında.
    { id: 'gamma', run: 2, pass: true, previousAttempts: [{ id: 'gamma', run: 2, pass: null, attemptOpen: open() }, { id: 'gamma', run: 2, pass: null, timedOut: true, attemptOpen: open(2) }] },
    // Süre aşımıyla yinelenmiş, kesilmemiş deneme listede değildir.
    { id: 'gamma', run: 1, pass: true, timeoutRetries: [{ id: 'gamma', pass: null, timedOut: true }], previousAttempts: [{ id: 'gamma', pass: false }] },
  ] };
  const { trials, malformed } = fromSummary(summary);
  assert.strictEqual(malformed, 0);
  assert.deepStrictEqual([...trials.values()], [{ id: 'beta.v2', run: 1, markers: 1 }, { id: 'gamma', run: 2, markers: 2 }]);
  // Bozuk özet "kesinti yok" diye okunmaz: bozuk satırlar sayılır.
  for (const bad of [null, [], 'x', {}, { tasks: 'x' }]) assert.deepStrictEqual([fromSummary(bad).trials.size, fromSummary(bad).malformed], [0, 1], JSON.stringify(bad));
  const partly = fromSummary({ tasks: [null, { pass: true }, { id: 'alpha', previousAttempts: 'x' }, { id: 'beta.v2', previousAttempts: [null, { attemptOpen: open() }] }] });
  assert.deepStrictEqual([partly.malformed, [...partly.trials.values()]], [4, [{ id: 'beta.v2', run: 1, markers: 1 }]]);
});

test('dosyadan: denemenin kökünü taşıyan kenara alınmış kesinti dosyası denemeyi listeye sokar; içerik okunmaz', () => {
  const names = ['alpha.md', 'alpha.patch', 'summary.json', '.lock',
    // alpha'nın 1. denemesi: bir kesinti, üç dosya.
    'alpha.interrupted1.md', 'alpha.interrupted1.stderr.txt', 'alpha.interrupted1.patch',
    // beta.v2'nin 3. denemesi: iki ayrı kesinti.
    'beta.v2.run3.interrupted1.md', 'beta.v2.run3.interrupted2.stderr.txt',
    // Süre aşımından kenara alınan dosya kesinti değildir.
    'gamma.timeout1.md', 'gamma.run2.timeout1.patch',
    // Kaynak olmayanlar: özetin kenara alınmış geçici kopyası, başka uzantılar.
    'summary.json.tmp.interrupted1', 'summary.json.tmp.interrupted2', 'alpha.interrupted1.txt', 'alpha.interrupted.md', 'alpha.interruptedx.md',
    // Planlanan hiçbir denemenin kökünü taşımayan adlar: listeye girmez, gösterilir.
    'delta.interrupted1.md', 'alpha.run4.interrupted1.md', 'gamma.timeout1.interrupted1.md'];
  const { trials, unmatched, summaryCopies } = fromFiles(names, IDS, 3);
  assert.deepStrictEqual([...trials.values()], [
    { id: 'alpha', run: 1, files: ['alpha.interrupted1.md', 'alpha.interrupted1.patch', 'alpha.interrupted1.stderr.txt'], groups: 1 },
    { id: 'beta.v2', run: 3, files: ['beta.v2.run3.interrupted1.md', 'beta.v2.run3.interrupted2.stderr.txt'], groups: 2 },
  ]);
  assert.deepStrictEqual(unmatched, ['alpha.run4.interrupted1.md', 'delta.interrupted1.md', 'gamma.timeout1.interrupted1.md']);
  assert.strictEqual(summaryCopies, 2);
  // Tekrar sayısı artınca alpha'nın 4. denemesi de planlıdır.
  assert.deepStrictEqual([...fromFiles(names, IDS, 4).trials.keys()], ['alpha#1', 'alpha#4', 'beta.v2#3']);
  // Sayı kısmı çalıştırıcının yazmayacağı biçimde de olsa (baştaki sıfır) kesinti sayılır: liste dar değil geniş okur.
  assert.deepStrictEqual([...fromFiles(['gamma.interrupted007.md'], IDS, 1).trials.keys()], ['gamma#1']);
  assert.throws(() => fromFiles('x', IDS, 1), /names bir liste olmalı/);
});

test('dosyadan: yazıcıyla aynı ad kuralı; çalıştırıcının kenara aldığı dosyalar denemeyi gösterir', () => {
  const dir = tmp();
  for (const [stem, tag] of [['alpha', 'interrupted'], ['alpha', 'interrupted'], ['beta.v2.run2', 'interrupted'], ['gamma', 'timeout']]) {
    fs.writeFileSync(path.join(dir, `${stem}.md`), 'x');
    fs.writeFileSync(path.join(dir, `${stem}.stderr.txt`), 'x');
    run.setAsideAttemptFiles(dir, stem, tag);
  }
  const { trials, unmatched } = fromFiles(fs.readdirSync(dir), IDS, 2);
  assert.deepStrictEqual([...trials.values()].map(t => [t.id, t.run, t.groups, t.files.length]), [['alpha', 1, 2, 4], ['beta.v2', 2, 1, 2]]);
  assert.deepStrictEqual(unmatched, []);
});

test('dosyadan: kökleri tek anlamlı olmayan sette liste çıkarılmaz', () => {
  assert.throws(() => plannedStems(['foo', 'foo.run2'], 2), /deneme dosya kökleri tek anlamlı değil/);
  assert.throws(() => fromFiles(['foo.interrupted1.md'], ['foo', 'foo.interrupted1'], 1), /deneme dosya kökleri tek anlamlı değil/);
  assert.throws(() => interruptionList({ summary: { tasks: [] }, names: [], ids: ['Foo'], repeats: 1 }), /deneme dosya kökleri tek anlamlı değil/);
  // Tek anlamlı sette her kök tek bir denemeyi gösterir.
  assert.deepStrictEqual([...plannedStems(['a', 'b'], 2)], [['a', { id: 'a', run: 1 }], ['a.run2', { id: 'a', run: 2 }], ['b', { id: 'b', run: 1 }], ['b.run2', { id: 'b', run: 2 }]]);
});

test('liste: iki kaynağın birleşimi; bir deneme bir kez; özette işareti olmayan deneme dosyadan girer', () => {
  const summary = { tasks: [
    { id: 'alpha', pass: true, previousAttempts: [{ id: 'alpha', pass: null, attemptOpen: open() }] },
    { id: 'beta.v2', run: 2, pass: null, attemptOpen: open() },
    { id: 'gamma', pass: true },
    // Setin planında olmayan, ama özette işareti olan deneme: yine listededir.
    { id: 'eski', pass: null, attemptOpen: open() },
  ] };
  const names = ['alpha.interrupted1.md', 'gamma.run2.interrupted1.patch', 'gamma.run2.interrupted2.patch', 'yabanci.interrupted1.md', 'summary.json.tmp.interrupted1'];
  const list = interruptionList({ summary, names, ids: IDS, repeats: 2 });
  assert.deepStrictEqual(list.trials, [
    { id: 'alpha', run: 1, sources: ['summary', 'files'], markers: 1, files: ['alpha.interrupted1.md'], groups: 1, planned: true },
    { id: 'beta.v2', run: 2, sources: ['summary'], markers: 1, files: [], groups: 0, planned: true },
    { id: 'eski', run: 1, sources: ['summary'], markers: 1, files: [], groups: 0, planned: false },
    { id: 'gamma', run: 2, sources: ['files'], markers: 0, files: ['gamma.run2.interrupted1.patch', 'gamma.run2.interrupted2.patch'], groups: 2, planned: true },
  ]);
  assert.deepStrictEqual([list.interruptedAttempts, list.unmatchedFiles, list.summaryCopies, list.malformedRows], [{ markers: 3, fileGroups: 3 }, ['yabanci.interrupted1.md'], 1, 0]);
  // Kesintisiz satır: liste boş.
  assert.deepStrictEqual(interruptionList({ summary: { tasks: [{ id: 'alpha', pass: true }] }, names: ['alpha.md'], ids: IDS, repeats: 1 }).trials, []);
});

test('okunuş: öneri doğuracak tarafta başarısızlık ve en kötü değer, ölçü satırında doğru teslim ve en iyi değer; kayıt değişmez', () => {
  assert.deepStrictEqual(reading('candidate'), { pass: false, duration: Infinity, cost: Infinity });
  assert.deepStrictEqual(reading('baseline'), { pass: true, duration: -Infinity, cost: -Infinity });
  assert.throws(() => reading('other'), /taraf/);
  const rows = [{ id: 'alpha', pass: true, duration: 10, cost: 2 }, { id: 'alpha', run: 2, pass: false, duration: 30, cost: 4 }, { id: 'gamma', pass: null }];
  const frozen = JSON.stringify(rows);
  const listed = [{ id: 'alpha', run: 1 }, { id: 'gamma', run: 1 }];
  const cand = applyReading(rows, listed, 'candidate');
  // Sonradan geçmiş deneme de başarısız okunur; kaydedilen sonuç yanında durur.
  assert.deepStrictEqual(cand[0], { id: 'alpha', run: 1, pass: false, duration: Infinity, cost: Infinity, reading10: 'candidate', recorded: rows[0] });
  assert.strictEqual(cand[1], rows[1], 'listede olmayan deneme olduğu gibi okunur');
  assert.deepStrictEqual([cand[2].pass, cand[2].recorded.pass], [false, null]);
  const base = applyReading(rows, new Set(['alpha#2']), 'baseline');
  assert.deepStrictEqual(base[1], { id: 'alpha', run: 2, pass: true, duration: -Infinity, cost: -Infinity, reading10: 'baseline', recorded: rows[1] });
  assert.strictEqual(base[0], rows[0]);
  // Aynı satır iki karşılaştırmada iki ayrı tarafla okunabilir; girdi değişmez.
  assert.strictEqual(JSON.stringify(rows), frozen);
});

test('ortanca: en iyi değerle okunan denemeler birleşim üzerinden, bir deneme bir kez; yarısı ya da fazlasıysa ortanca bilinmez', () => {
  const row = ['a#1', 'a#2', 'b#1', 'b#2', 'c#1', 'c#2'];
  // Üç okunuşun birleşimi: a#1, b#1, c#1 (üç deneme = yarısı): bilinmez.
  assert.deepStrictEqual(baselineMedian(row, [['a#1', 'b#1'], ['b#1'], [{ id: 'c', run: 1 }]]), { trials: 6, bestRead: 3, medianUnknown: true });
  // Aynı deneme iki okunuşta: bir kez sayılır (iki deneme < yarısı).
  assert.deepStrictEqual(baselineMedian(row, [['a#1', 'b#1'], ['a#1', 'b#1']]), { trials: 6, bestRead: 2, medianUnknown: false });
  // Satırın dışındaki denemeler sayılmaz.
  assert.deepStrictEqual(baselineMedian(row, [['a#1', 'x#1', 'y#1', 'z#1']]), { trials: 6, bestRead: 1, medianUnknown: false });
  // Tek sayıda deneme: 3/5 yarıdan fazla, 2/5 değil.
  assert.strictEqual(baselineMedian(row.slice(0, 5), [['a#1', 'a#2', 'b#1']]).medianUnknown, true);
  assert.strictEqual(baselineMedian(row.slice(0, 5), [['a#1', 'a#2']]).medianUnknown, false);
  assert.deepStrictEqual(baselineMedian([], [['a#1']]), { trials: 0, bestRead: 0, medianUnknown: false });
  assert.deepStrictEqual(baselineMedian(row, []), { trials: 6, bestRead: 0, medianUnknown: false });
  // Öneri doğuracak taraf: sürede yalnızca bu maddenin listesi; maliyette kaydı eksik girişimlerle birleşim.
  assert.deepStrictEqual(candidateMedian(row, ['a#1', 'b#1'], ['b#1', 'c#1']), { trials: 6, worstDuration: 2, worstCost: 3, durationFails: false, costFails: true });
  assert.deepStrictEqual(candidateMedian(row, ['a#1', 'b#1', 'c#1']), { trials: 6, worstDuration: 3, worstCost: 3, durationFails: true, costFails: true });
  assert.deepStrictEqual(candidateMedian(row, ['a#1', 'x#9'], ['y#9']), { trials: 6, worstDuration: 1, worstCost: 1, durationFails: false, costFails: false });
  assert.throws(() => baselineMedian('x', []), /deneme kümesi/);
});

test('sekiz hesap: bu okunuş tek başına ve öteki üç okunuşun her birleşimiyle', () => {
  assert.deepStrictEqual(calculations(), [['10'], ['10', '7b'], ['10', '8'], ['10', '9'], ['10', '7b', '8'], ['10', '7b', '9'], ['10', '8', '9'], ['10', '7b', '8', '9']]);
});

test('kaydı okunmamış kesintiler: her işaretin okunmuş bir kaydı yoksa deneme listelenir', () => {
  const list = { trials: [
    { id: 'a', run: 1, markers: 1 }, { id: 'b', run: 1, markers: 2 }, { id: 'c', run: 2, markers: 1 }, { id: 'd', run: 1, markers: 0 }, { id: 'e', run: 1, markers: 1 },
  ] };
  const attributed = [
    { id: 'a', run: 1, read: true, status: 'read' },
    // b: iki işaretten biri okunmuş.
    { id: 'b', run: 1, read: true, status: 'read' }, { id: 'b', run: 1, read: false, status: 'not_found' },
    { id: 'c', run: 2, read: false, status: 'no_link' },
    // e: atıf çıktısında hiç yok.
  ];
  assert.deepStrictEqual(unreadRecords(list, attributed), [
    { id: 'b', run: 1, reason: 'unread', markers: 2, read: 1 },
    { id: 'c', run: 2, reason: 'unread', markers: 1, read: 0 },
    // Yalnızca dosya kaynağından giren denemenin işareti yoktur: kaydı hiçbir girişime atfedilemez.
    { id: 'd', run: 1, reason: 'no_marker', markers: 0, read: 0 },
    { id: 'e', run: 1, reason: 'unread', markers: 1, read: 0 },
  ]);
  // Atıf çıktısı verilmediyse (düzenek çalıştırılmadı) listedeki her deneme okunmamıştır.
  assert.deepStrictEqual(unreadRecords(list, null).map(x => [x.id, x.reason]), [['a', 'no_attribution'], ['b', 'no_attribution'], ['c', 'no_attribution'], ['d', 'no_attribution'], ['e', 'no_attribution']]);
  // read: true tek başına yetmez (status read olmalı); bozuk girdiler okunmuş saymaz.
  assert.deepStrictEqual(unreadRecords([{ id: 'a', run: 1, markers: 1 }], [{ id: 'a', run: 1, read: true, status: 'conflict' }, null, 7]).map(x => x.reason), ['unread']);
  assert.deepStrictEqual(unreadRecords([{ id: 'a', run: 1, markers: 1 }], [{ id: 'a', read: true, status: 'read' }]), []);
});

// Komut satırı: gerçek bir sonuç klasörü ve görev seti (task.json'ların yalnızca kimliği ve bölümü okunur).
function fixture() {
  const root = tmp();
  const set = path.join(root, 'set'), out = path.join(root, 'out');
  fs.mkdirSync(set); fs.mkdirSync(out);
  for (const [id, split] of [['alpha', 'frozen'], ['beta.v2', 'frozen'], ['egzersiz', 'dev']]) {
    fs.mkdirSync(path.join(set, id));
    fs.writeFileSync(path.join(set, id, 'task.json'), JSON.stringify({ id, split, prompt: 'x' }));
  }
  const write = summary => fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary));
  return { root, set, out, write };
}
const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'interruptions.cjs'), ...args], { encoding: 'utf8' });
// home: os.homedir() için sahte ev klasörü (görev yazarının özel kökü onun altındadır).
const cliHome = (home, ...args) => spawnSync(process.execPath, [path.join(__dirname, 'interruptions.cjs'), ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });

test('komut satırı: özetten ve dosyalardan listeyi JSON olarak yazar; yerel yol taşımaz', () => {
  const f = fixture();
  f.write({ model: 'gpt-fake', effort: 'low', split: 'frozen', repeats: 2, tasks: [
    { id: 'alpha', run: 1, pass: true, previousAttempts: [{ id: 'alpha', run: 1, pass: null, attemptOpen: open() }] },
    { id: 'beta.v2', run: 2, pass: true },
  ] });
  for (const n of ['alpha.interrupted1.md', 'beta.v2.run2.interrupted1.patch', 'egzersiz.interrupted1.md', 'summary.json.tmp.interrupted1']) fs.writeFileSync(path.join(f.out, n), 'x');
  const r = cli(f.out, '--tasks', f.set);
  assert.strictEqual(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.deepStrictEqual([j.model, j.effort, j.repeats, j.plannedTrials], ['gpt-fake', 'low', 2, 4]);
  assert.deepStrictEqual(j.trials.map(t => [t.id, t.run, t.sources]), [['alpha', 1, ['summary', 'files']], ['beta.v2', 2, ['files']]]);
  // Kilitli bölümde olmayan görevin dosyası planlanan bir denemeyi göstermez.
  assert.deepStrictEqual([j.unmatchedFiles, j.unmatchedFileCount, j.summaryCopies, j.interruptedAttempts, j.untrusted], [['egzersiz.interrupted1.md'], 1, 1, { markers: 1, fileGroups: 2 }, false]);
  assert.strictEqual(j.calculations.length, 8);
  // Atıf bu komutta yapılmaz: listedeki her denemenin kaydı okunmamış görünür.
  assert.deepStrictEqual(j.unreadRecords.map(x => [x.id, x.reason]), [['alpha', 'no_attribution'], ['beta.v2', 'no_attribution']]);
  assert.ok(!r.stdout.includes(f.root));
  // Sonuç klasörüne hiçbir şey yazılmaz.
  assert.deepStrictEqual(fs.readdirSync(f.out).sort(), ['alpha.interrupted1.md', 'beta.v2.run2.interrupted1.patch', 'egzersiz.interrupted1.md', 'summary.json', 'summary.json.tmp.interrupted1']);
});

test('komut satırı: eksik seçenek, kilitli olmayan özet, uyuşmayan tekrar sayısı ve çakışan set reddedilir', () => {
  const f = fixture();
  f.write({ model: 'm', effort: 'low', split: 'frozen', repeats: 2, tasks: [] });
  const fails = (args, re) => { const r = cli(...args); assert.strictEqual(r.status, 1, r.stdout); assert.match(r.stderr, re); assert.strictEqual(r.stdout, ''); };
  fails([f.out], /kullanım/);
  fails([f.out, '--tasks'], /kullanım/);
  fails([f.out, f.out, '--tasks', f.set], /kullanım/);
  fails([f.out, '--tasks', f.set, '--baska'], /kullanım/);
  fails([path.join(f.out, 'yok'), '--tasks', f.set], /summary\.json okunamadı \(ENOENT\)/);
  fails([f.out, '--tasks', f.set, '--repeats', '3'], /--repeats özetteki tekrar sayısıyla aynı değil/);
  fails([f.out, '--tasks', path.join(f.set, 'yok')], /görev seti okunamadı/);
  // Tekrar sayısı özette yoksa seçenekten okunur; sınır dışındaysa reddedilir.
  f.write({ model: 'm', effort: 'low', split: 'frozen', tasks: [] });
  fails([f.out, '--tasks', f.set, '--repeats', '11'], /tekrar sayısı 1-10 arası/);
  fails([f.out, '--tasks', f.set, '--repeats', 'x'], /tekrar sayısı 1-10 arası/);
  assert.strictEqual(JSON.parse(cli(f.out, '--tasks', f.set, '--repeats', '3').stdout).plannedTrials, 6);
  assert.strictEqual(JSON.parse(cli(f.out, '--tasks', f.set).stdout).plannedTrials, 2);
  f.write({ model: 'm', effort: 'low', split: 'dev', tasks: [] });
  fails([f.out, '--tasks', f.set], /kilitli bölümün bir koşusu değil/);
  f.write('x');
  fails([f.out, '--tasks', f.set], /summary\.json bir nesne değil/);
  // Kökleri çakışan set: liste çıkarılmaz; güvenilmeyen sette ileti görev kimliğini taşımaz.
  f.write({ model: 'm', effort: 'low', split: 'frozen', repeats: 2, tasks: [] });
  fs.mkdirSync(path.join(f.set, 'alpha.run2'));
  fs.writeFileSync(path.join(f.set, 'alpha.run2', 'task.json'), JSON.stringify({ id: 'alpha.run2', split: 'frozen', prompt: 'x' }));
  fails([f.out, '--tasks', f.set], /deneme dosya kökleri tek anlamlı değil: .*alpha/);
  const quiet = cli(f.out, '--tasks', f.set, '--untrusted');
  assert.strictEqual(quiet.status, 1);
  assert.ok(/deneme dosya kökleri tek anlamlı değil/.test(quiet.stderr) && !quiet.stderr.includes('alpha'), quiet.stderr);
});

test('komut satırı: güven çalıştırıcıdaki kuralla belirlenir; özel kökün altındaki set bayrak verilmeden de güvenilmeyen settir', () => {
  const home = tmp();
  const set = path.join(home, 'model-eval-private', 'tur', 'tasks'), out = path.join(home, 'out');
  fs.mkdirSync(set, { recursive: true }); fs.mkdirSync(out);
  const task = (id, text) => { fs.mkdirSync(path.join(set, id)); fs.writeFileSync(path.join(set, id, 'task.json'), text === undefined ? JSON.stringify({ id, split: 'frozen', prompt: 'x' }) : text); };
  task('alpha');
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ model: 'm', effort: 'low', split: 'frozen', repeats: 2, tasks: [
    { id: 'alpha', pass: null, attemptOpen: open() },
    // Kısa kimlik biçiminde olmayan bir kimlik çıktıya metin olarak girmez; deneme listede kalır.
    { id: 'Gizli\u202eMetin', pass: null, attemptOpen: open() },
  ] }));
  for (const n of ['alpha.interrupted1.md', 'yabanci.interrupted1.md']) fs.writeFileSync(path.join(out, n), 'x');
  const ok = cliHome(home, out, '--tasks', set);
  assert.strictEqual(ok.status, 0, ok.stderr);
  const j = JSON.parse(ok.stdout);
  assert.strictEqual(j.untrusted, true);
  assert.deepStrictEqual(j.trials.map(t => [t.id, t.idHidden === true, t.sources]), [[null, true, ['summary']], ['alpha', false, ['summary', 'files']]]);
  // Güvenilmeyen sette eşleşmeyen dosya adları gösterilmez, sayılır.
  assert.deepStrictEqual([j.unmatchedFiles, j.unmatchedFileCount], [[], 1]);
  assert.ok(!ok.stdout.includes('Gizli') && !ok.stdout.includes('yabanci'));
  assert.deepStrictEqual(j.unreadRecords.map(x => x.id), [null, 'alpha']);
  // Aynı ev klasörünün dışındaki set güvenilen settir: bayrak yoksa adlar gösterilir.
  const other = fixture();
  fs.writeFileSync(path.join(other.out, 'summary.json'), JSON.stringify({ model: 'm', effort: 'low', split: 'frozen', repeats: 1, tasks: [] }));
  fs.writeFileSync(path.join(other.out, 'yabanci.interrupted1.md'), 'x');
  const trusted = JSON.parse(cliHome(home, other.out, '--tasks', other.set).stdout);
  assert.deepStrictEqual([trusted.untrusted, trusted.unmatchedFiles, trusted.unmatchedFileCount], [false, ['yabanci.interrupted1.md'], 1]);
  // Çakışan set ve bozuk task.json: ileti, bayrak verilmeden de, yazarın metnini taşımaz.
  task('alpha.run2');
  const clash = cliHome(home, out, '--tasks', set);
  assert.strictEqual(clash.status, 1);
  assert.ok(/deneme dosya kökleri tek anlamlı değil/.test(clash.stderr) && !clash.stderr.includes('alpha'), clash.stderr);
  fs.rmSync(path.join(set, 'alpha.run2'), { recursive: true });
  task('bozuk', '{ "id": "SIZINTI');
  const broken = cliHome(home, out, '--tasks', set);
  assert.strictEqual(broken.status, 1);
  assert.strictEqual(broken.stderr.trim(), 'interruptions: görev seti okunamadı');
});
