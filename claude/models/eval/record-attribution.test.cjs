'use strict';
// Çalıştırma: node --test claude/models/eval/record-attribution.test.cjs  (kurulum adımı gerekmez)
// İstek kaydının satıra ve girişime atfı. Çalıştırıcının bağı gerçekten yazdığı ve bu okuyucunun onu okuduğu,
// run.test.cjs'te sahte gateway ile uçtan uca sınanır.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BOX_NAME_RE, attemptsOf, attribute, main } = require('./record-attribution.cjs');
const { listRecords, locate } = require('./guard-attach.cjs');

const dirs = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'record-attr-test-')); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const RUN_A = 'aaaaaaaaaa', RUN_B = 'bbbbbbbbbb', RUN_C = 'cccccccccc';
const box = (run, n, id) => ({ name: `mev-${run}-${n}`, id: id === undefined ? `id-${run}-${n}` : id });
const routes = { modelRoutes: ['responses'] };
// Kayıt klasörü ve içine dosya yazan yardımcı. kind: ok (bir model isteği ve yanıtı), unanswered (yanıtsız istek),
// empty (yalnızca reddedilen bir istek).
function recordDir() {
  const dir = path.join(tmp(), 'record');
  fs.mkdirSync(dir, { mode: 0o700 });
  const write = (file, sandbox, kind = 'ok', more = '') => {
    const line = o => JSON.stringify({ t: '2026-12-30T10:00:00.000Z', ...(sandbox === null ? {} : { sandbox }), ...o }) + '\n';
    let text = kind === 'empty' ? '' : line({ kind: 'request', request_id: 'r1', route: 'responses', decision: 'allow' });
    if (kind === 'ok') text += line({ kind: 'response', request_id: 'r1', route: 'responses', end: 'complete', complete_body: true, fields: { complete: true } });
    text += line({ kind: 'request', request_id: 'r2', decision: 'deny', reason: 'route_not_allowed' });
    fs.writeFileSync(path.join(dir, file), text + more, { mode: 0o600 });
  };
  return { dir, write, forBox: (b, kind, more) => write(`${b.id}.jsonl`, b.name, kind, more) };
}
const open = (run, attempt, b, extra = {}) => ({ attempt, startedAt: '2026-12-30T09:59:00.000Z', ...(run ? { runId: run } : {}), ...(b ? { box: b } : {}), ...extra });
const rec = b => ({ found: true, settled: true, final: true, sandbox: b.name, sandboxId: b.id });
const pick = (list, id) => list.find(x => x.id === id);

test('kutu adı kalıbı: çalıştırıcının kutu adını tanır, başka hiçbir şeyi tanımaz', () => {
  assert.deepStrictEqual(BOX_NAME_RE.exec('mev-0123456789-12').slice(1), ['0123456789', '12']);
  for (const bad of ['mev-0123456789-0', 'mev-0123456789-', 'mev-012345678-1', 'mev-0123456789a-1', 'mev-012345678G-1', 'xmev-0123456789-1', 'mev-0123456789-1x', 'mev-0123456789-01', ' mev-0123456789-1', 'mev-0123456789-1\n']) {
    assert.strictEqual(BOX_NAME_RE.test(bad), false, JSON.stringify(bad));
  }
});

test('girişimler: satır, eski satırlar ve süre aşımına düşen ilk girişim ayrı ayrı çıkar; bağ işaretten ya da sayılardan okunur', () => {
  const b1 = box(RUN_A, 1), b2 = box(RUN_A, 3), b3 = box(RUN_B, 1), b4 = box(RUN_B, 3);
  const summary = { tasks: [
    // Kesintisiz deneme.
    { id: 't1', run: 1, pass: true, startedAt: 's1', requestRecord: rec(b1) },
    // İlk girişimi süre aşımına düşmüş, ikincisi yarıda kesilmiş; sonra yeniden koşulmuş deneme.
    { id: 't2', run: 2, pass: true, requestRecord: rec(b4), timeoutRetries: [{ id: 't2', run: 2, pass: null, requestRecord: rec(b3) }],
      previousAttempts: [{ id: 't2', run: 2, pass: null, timedOut: true, requestRecord: rec(b2), attemptOpen: open(RUN_A, 2, box(RUN_A, 5)) }] },
    // Kayıt taşımayan satır (servis bağlı değil) ve hâlâ açık girişim.
    { id: 't3', pass: false },
    { id: 't4', pass: null, attemptOpen: open(RUN_B, 1, null) },
  ] };
  const got = attemptsOf(summary).map(a => [a.id, a.run, a.at, a.interrupted, a.runId, a.box && a.box.name]);
  assert.deepStrictEqual(got, [
    ['t1', 1, 'row', false, RUN_A, b1.name],
    ['t2', 2, 'row.timeoutRetries[0]', false, RUN_B, b3.name],
    ['t2', 2, 'row', false, RUN_B, b4.name],
    ['t2', 2, 'previousAttempts[0] (first attempt)', false, RUN_A, b2.name],
    ['t2', 2, 'previousAttempts[0]', true, RUN_A, `mev-${RUN_A}-5`],
    ['t3', 1, 'row', false, null, null],
    ['t4', 1, 'row', true, RUN_B, null],
  ]);
  // Bozuk biçimler hata vermez ve girişim uydurmaz.
  for (const bad of [null, undefined, 7, 'x', [], {}, { tasks: null }, { tasks: [null, 7, 'x', []] }]) assert.deepStrictEqual(attemptsOf(bad), [], JSON.stringify(bad));
  assert.deepStrictEqual(attemptsOf({ tasks: [{ id: 't', attemptOpen: true, previousAttempts: 'x', timeoutRetries: {} }] }).map(a => [a.interrupted, a.runId, a.box]), [[true, null, null]]);
});

test('yarıda kesilen girişim: kutusu işarette yazılıysa kaydı o girişime atfedilir ve okunur (kimlikten ya da addan)', () => {
  const r = recordDir();
  const byId = box(RUN_A, 1), byName = box(RUN_A, 3);
  r.forBox(byId, 'unanswered');
  r.write('baska-bir-ad.jsonl', byName.name, 'ok');
  const summary = { tasks: [
    { id: 't1', pass: null, attemptOpen: open(RUN_A, 1, byId) },
    { id: 't2', pass: null, attemptOpen: open(RUN_A, 1, { name: byName.name, id: null }) },
  ] };
  const out = attribute(summary, r.dir, routes);
  assert.deepStrictEqual([out.problem, out.runIds, out.unreadInterrupted, out.rowOnly, out.unattributed, out.finished], [null, [RUN_A], 0, [], [], []]);
  const a = pick(out.interrupted, 't1'), b = pick(out.interrupted, 't2');
  assert.deepStrictEqual([a.status, a.read, a.file, a.at, a.attempt, a.runId, a.box], ['read', true, `${byId.id}.jsonl`, 'row', 1, RUN_A, byId]);
  // Bu araç kutunun silindiğini doğrulamaz: okunan kayıt "son hali" diye işaretlenmez.
  assert.deepStrictEqual([a.final, b.final], [false, false]);
  // Sayılar kaydın kendisinden gelir: yanıtı görülmeyen model isteği sayılır (nasıl okunacağına bu modül karar vermez).
  assert.deepStrictEqual([a.facts.locatedBy, a.facts.modelRequests, a.facts.requests.total], ['id', { admitted: 1, unanswered: 1 }, 2]);
  assert.deepStrictEqual([b.status, b.read, b.file, b.facts.locatedBy, b.facts.modelRequests], ['read', true, 'baska-bir-ad.jsonl', 'name', { admitted: 1, unanswered: 0 }]);
  // Çıktı yerel yol taşımaz.
  assert.ok(!JSON.stringify(out).includes(r.dir));
  // Model yolları verilmezse sayılar sıfır kalır, atıf değişmez.
  assert.deepStrictEqual(pick(attribute(summary, r.dir).interrupted, 't1').facts.modelRequests, { admitted: 0, unanswered: 0 });
});

test('bağ yoksa kayıt okunmamış sayılır: eski işaret, kutusu yazılmamış işaret, biçimi bozuk kutu', () => {
  const r = recordDir();
  // Aynı çalıştırmanın (RUN_A) hiçbir girişime bağlanamayan iki kutusu ve bağ taşımayan eski bir çalıştırmanın kaydı.
  r.forBox(box(RUN_A, 1));
  r.forBox(box(RUN_A, 2), 'unanswered');
  r.forBox(box(RUN_C, 1));
  r.write('sahipsiz.jsonl', null);
  const summary = { tasks: [
    { id: 'old', pass: null, attemptOpen: { attempt: 1, startedAt: 's' } },
    { id: 'nobox', pass: null, attemptOpen: open(RUN_A, 1, null) },
    { id: 'badbox', pass: null, attemptOpen: open(RUN_A, 1, { name: 'mev-kutu', id: 'x' }) },
    { id: 'badid', pass: null, attemptOpen: open(null, 1, null, { runId: 'AAAAAAAAAA' }) },
  ] };
  const out = attribute(summary, r.dir, routes);
  assert.deepStrictEqual(out.interrupted.map(x => [x.id, x.status, x.reason, x.read, 'facts' in x, 'file' in x]), [
    ['old', 'no_link', 'old_format', false, false, false],
    ['nobox', 'no_link', 'box_not_recorded', false, false, false],
    ['badbox', 'no_link', 'bad_box', false, false, false],
    ['badid', 'no_link', 'old_format', false, false, false],
  ]);
  assert.strictEqual(out.unreadInterrupted, 4);
  // (a): girişime bağlanamayan ama kutu adından bu özetin çalıştırmasına ait olduğu anlaşılan kayıtlar satıra atfedilir
  // ve okunur; hangi girişime ait oldukları söylenmez.
  assert.deepStrictEqual(out.rowOnly.map(x => [x.file, x.sandbox, x.runId, x.facts.found, x.facts.modelRequests.unanswered]), [
    [`id-${RUN_A}-1.jsonl`, `mev-${RUN_A}-1`, RUN_A, true, 0],
    [`id-${RUN_A}-2.jsonl`, `mev-${RUN_A}-2`, RUN_A, true, 1],
  ]);
  // Başka bir çalıştırmanın ve sahibi okunamayan dosyanın kaydı hiçbir satıra yazılmaz, ama listelenir.
  assert.deepStrictEqual(out.unattributed, [{ file: `id-${RUN_C}-1.jsonl`, sandbox: `mev-${RUN_C}-1` }, { file: 'sahipsiz.jsonl', sandbox: null }]);
});

test('dosya bulunamıyorsa, birden çok dosya uyuyorsa ya da kayıt başka bir kutununsa girişim okunmamış sayılır', () => {
  const r = recordDir();
  const missing = box(RUN_A, 1), twice = box(RUN_A, 2, null), stolen = box(RUN_A, 3), mixed = box(RUN_A, 4), wrongRun = box(RUN_B, 5);
  r.write('bir.jsonl', twice.name);
  r.write('iki.jsonl', twice.name);
  // Kimlikten türeyen adı taşıyan dosyanın satırları başka bir kutunun.
  r.write(`${stolen.id}.jsonl`, `mev-${RUN_A}-9`);
  // İlk satırı bu kutunun, sonraki satırı başka bir kutunun.
  r.forBox(mixed, 'ok', JSON.stringify({ t: 't', sandbox: `mev-${RUN_A}-8`, kind: 'request', request_id: 'r9', route: 'responses', decision: 'allow' }) + '\n');
  r.forBox(wrongRun);
  const summary = { tasks: [
    { id: 'missing', pass: null, attemptOpen: open(RUN_A, 1, missing) },
    { id: 'twice', pass: null, attemptOpen: open(RUN_A, 1, twice) },
    { id: 'stolen', pass: null, attemptOpen: open(RUN_A, 1, stolen) },
    { id: 'mixed', pass: null, attemptOpen: open(RUN_A, 1, mixed) },
    // İşaretteki çalıştırma kimliği kutu adındakiyle aynı değil.
    { id: 'wrongrun', pass: null, attemptOpen: open(RUN_A, 1, wrongRun) },
  ] };
  const out = attribute(summary, r.dir, routes);
  assert.deepStrictEqual(out.interrupted.map(x => [x.id, x.status, x.reason, x.read, 'facts' in x]), [
    ['missing', 'not_found', undefined, false, false],
    ['twice', 'ambiguous', undefined, false, false],
    ['stolen', 'conflict', 'file_belongs_to_another_box', false, false],
    ['mixed', 'conflict', 'lines_from_another_box', false, false],
    ['wrongrun', 'conflict', 'run_id_differs_from_box_name', false, false],
  ]);
  assert.strictEqual(out.unreadInterrupted, 5);
  // Girişime yazılamayan dosyalar kaybolmaz: bu özetin çalıştırmasına aitse satıra atfedilir, değilse listelenir.
  assert.deepStrictEqual(out.rowOnly.map(x => x.file).sort(), ['bir.jsonl', `${mixed.id}.jsonl`, `${stolen.id}.jsonl`, 'iki.jsonl'].sort());
  assert.deepStrictEqual(out.unattributed.map(x => x.file), [`${wrongRun.id}.jsonl`]);
});

test('aynı dosyaya iki ayrı kutuyla ulaşan girişimlerin ikisi de okunmamış sayılır', () => {
  const r = recordDir();
  const real = box(RUN_A, 1, null);
  r.write('ortak.jsonl', real.name);
  const summary = { tasks: [
    { id: 'byname', pass: null, attemptOpen: open(RUN_A, 1, real) },
    // Kimliği o dosyanın adını gösteren başka bir kutu.
    { id: 'byid', pass: null, attemptOpen: open(RUN_A, 1, { name: `mev-${RUN_A}-2`, id: 'ortak' }) },
  ] };
  const out = attribute(summary, r.dir, routes);
  assert.deepStrictEqual(out.interrupted.map(x => [x.id, x.status, x.reason, x.read]), [
    ['byname', 'conflict', 'file_claimed_by_another_box', false],
    ['byid', 'conflict', 'file_claimed_by_another_box', false],
  ]);
  // Aynı kutuyu iki yerde gösteren kayıt (ara satırdaki ilk girişim ve yeniden yazılmış hali) çelişki değildir.
  const same = attribute({ tasks: [{ id: 't', pass: true, requestRecord: rec(real), timeoutRetries: [{ id: 't', requestRecord: rec(real) }] }] }, r.dir, routes);
  assert.deepStrictEqual(same.finished.map(x => [x.at, x.file]), [['row.timeoutRetries[0]', 'ortak.jsonl'], ['row', 'ortak.jsonl']]);
  assert.deepStrictEqual([same.rowOnly, same.unattributed], [[], []]);
  // Çelişkili dosya hiçbir girişime yazılmaz, ama kaybolmaz: satıra atfedilir ve okunur.
  assert.deepStrictEqual(out.rowOnly.map(x => [x.file, x.facts.found]), [['ortak.jsonl', true]]);
  // Biten bir girişimin bağı da aynı denetimden geçer: kimliği başka bir kutunun dosyasını gösteriyorsa dosya ona yazılmaz.
  const fin = attribute({ tasks: [{ id: 't', pass: true, requestRecord: rec({ name: `mev-${RUN_A}-2`, id: 'ortak' }) }] }, r.dir, routes);
  assert.deepStrictEqual(fin.finished, [{ id: 't', run: 1, at: 'row', sandbox: `mev-${RUN_A}-2`, file: null, inSummary: true, problem: 'conflict' }]);
  assert.deepStrictEqual(fin.rowOnly.map(x => x.file), ['ortak.jsonl']);
});

test('biten girişimlerin kayıtları onlara bağlanır ve satıra atfedilenler arasında yinelenmez', () => {
  const r = recordDir();
  const first = box(RUN_A, 1), cut = box(RUN_A, 3), again = box(RUN_B, 1), lost = box(RUN_B, 3), extra = box(RUN_B, 7);
  for (const b of [first, cut, again, extra]) r.forBox(b);
  const summary = { tasks: [
    { id: 't', run: 2, pass: true, requestRecord: rec(again),
      previousAttempts: [{ id: 't', run: 2, pass: null, timedOut: true, requestRecord: rec(first), attemptOpen: open(RUN_A, 2, cut) }] },
    // Kaydı bulunamayan biten girişim: bağı listelenir, dosyası yoktur.
    { id: 'u', pass: false, requestRecord: { found: false, problem: 'not_found', sandbox: lost.name, sandboxId: lost.id } },
  ] };
  const out = attribute(summary, r.dir, routes);
  assert.deepStrictEqual(out.finished, [
    { id: 't', run: 2, at: 'row', sandbox: again.name, file: `${again.id}.jsonl`, inSummary: true },
    { id: 't', run: 2, at: 'previousAttempts[0] (first attempt)', sandbox: first.name, file: `${first.id}.jsonl`, inSummary: true },
    { id: 'u', run: 1, at: 'row', sandbox: lost.name, file: null, inSummary: false, problem: 'not_found' },
  ]);
  assert.deepStrictEqual(out.interrupted.map(x => [x.id, x.run, x.at, x.attempt, x.status, x.file]), [['t', 2, 'previousAttempts[0]', 2, 'read', `${cut.id}.jsonl`]]);
  assert.deepStrictEqual(out.rowOnly.map(x => x.file), [`${extra.id}.jsonl`]);
  assert.deepStrictEqual([out.unattributed, out.unreadInterrupted, out.runIds], [[], 0, [RUN_A, RUN_B]]);
});

test('kayıt klasörü listelenemiyorsa hiçbir kayıt okunmuş sayılmaz', () => {
  const summary = { tasks: [{ id: 't', pass: null, attemptOpen: open(RUN_A, 1, box(RUN_A, 1)) }, { id: 'u', pass: true, requestRecord: rec(box(RUN_A, 2)) }] };
  const out = attribute(summary, path.join(tmp(), 'yok'), routes);
  assert.deepStrictEqual([out.problem, out.unreadInterrupted, out.finished, out.rowOnly, out.unattributed], ['unreadable', 1, [], [], []]);
  assert.deepStrictEqual(out.interrupted.map(x => [x.id, x.status, x.read]), [['t', 'unreadable', false]]);
  // Klasör, kimliği alındıktan sonra başka bir klasörle değiştirildiyse kayıt okunmuş sayılmaz.
  if (process.platform !== 'win32') {
    const { recordDirState } = require('./guard-attach.cjs');
    const first = recordDir(), second = recordDir();
    const b = box(RUN_A, 1);
    first.forBox(b); second.forBox(b);
    const one = { tasks: [{ id: 't', pass: null, attemptOpen: open(RUN_A, 1, b) }] };
    const state = recordDirState(first.dir);
    assert.strictEqual(attribute(one, first.dir, { ...routes, dirState: state }).interrupted[0].status, 'read');
    const swapped = attribute(one, second.dir, { ...routes, dirState: state });
    assert.deepStrictEqual([swapped.interrupted[0].status, swapped.interrupted[0].read, swapped.unreadInterrupted], ['folder_changed', false, 1]);
  }
  // Yarıda kesilen girişimi olmayan özet: liste boş, sayı sıfır.
  const r = recordDir();
  assert.deepStrictEqual(attribute({ tasks: [{ id: 'u', pass: true }] }, r.dir, routes), { problem: null, runIds: [], interrupted: [], finished: [], rowOnly: [], unattributed: [], unreadInterrupted: 0 });
});

test('kayıt listesi: dosyalar sahipleriyle listelenir; adla bulma eskisi gibi çalışır', () => {
  const r = recordDir();
  r.write('b.jsonl', 'kutu-b');
  r.write('a.jsonl', 'kutu-a');
  r.write('c.jsonl', null);
  fs.writeFileSync(path.join(r.dir, 'not.txt'), 'x');
  assert.deepStrictEqual(listRecords(r.dir), { files: [{ file: 'a.jsonl', sandbox: 'kutu-a' }, { file: 'b.jsonl', sandbox: 'kutu-b' }, { file: 'c.jsonl', sandbox: undefined }] });
  assert.deepStrictEqual(listRecords(path.join(r.dir, 'yok')), { problem: 'unreadable' });
  assert.deepStrictEqual(locate(r.dir, { id: null, name: 'kutu-b' }), { file: path.join(r.dir, 'b.jsonl'), by: 'name' });
  assert.deepStrictEqual(locate(r.dir, { id: 'a', name: 'baska' }), { file: path.join(r.dir, 'a.jsonl'), by: 'id' });
  assert.deepStrictEqual(locate(r.dir, { id: 'yok', name: 'yok' }), { problem: 'not_found' });
});

test('komut satırı: özet ve kayıt klasöründen JSON yazar; eksik seçenek ve güvensiz kayıt klasörü reddedilir', { skip: process.platform === 'win32' && 'kayıt klasörü izinleri POSIX\'e özgü' }, () => {
  const r = recordDir();
  const b = box(RUN_A, 1);
  r.forBox(b, 'unanswered');
  const out = path.join(tmp(), 'sonuc');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ model: 'gpt-fake', effort: 'low', tasks: [{ id: 't', pass: null, attemptOpen: open(RUN_A, 1, b) }] }));
  const rules = path.join(tmp(), 'rules.json');
  fs.writeFileSync(rules, JSON.stringify({ version: 1, mode: 'enforce', routes: [{ id: 'responses', host: 'chatgpt.com', method: 'POST', path: '/backend-api/codex/responses', kind: 'model', response: 'openai-responses',
    body: { opaque: ['input'], paths: ['model', 'reasoning', 'reasoning.effort', 'stream'], pins: { model: ['${model}'], 'reasoning.effort': ['${effort}'], stream: [true] }, require: ['model', 'reasoning.effort', 'stream'] } }] }));
  const printed = [];
  const saved = console.log;
  console.log = t => printed.push(t);
  try {
    main([out, '--guard-record-dir', r.dir, '--guard-rules', rules]);
    main([out, '--guard-record-dir', r.dir]);
  } finally { console.log = saved; }
  const [withRules, without] = printed.map(t => JSON.parse(t));
  assert.deepStrictEqual([withRules.model, withRules.effort, withRules.rules, withRules.unreadInterrupted], ['gpt-fake', 'low', true, 0]);
  assert.deepStrictEqual(withRules.interrupted[0].facts.modelRequests, { admitted: 1, unanswered: 1 });
  assert.deepStrictEqual([without.rules, without.interrupted[0].facts.modelRequests], [false, { admitted: 0, unanswered: 0 }]);
  assert.ok(!printed.join('').includes(r.dir) && !printed.join('').includes(out));
  assert.throws(() => main([out]), /kullanım/);
  assert.throws(() => main([out, '--guard-record-dir']), /kullanım/);
  assert.throws(() => main([out, out, '--guard-record-dir', r.dir]), /kullanım/);
  assert.throws(() => main([out, '--guard-record-dir', r.dir, '--baska']), /kullanım/);
  assert.throws(() => main([out, '--guard-record-dir', 'goreli/yol']), /--guard-record-dir: must be an absolute path/);
  const openDir = path.join(tmp(), 'acik');
  fs.mkdirSync(openDir); fs.chmodSync(openDir, 0o755);
  assert.throws(() => main([out, '--guard-record-dir', openDir]), /--guard-record-dir: must belong to this user/);
  assert.throws(() => main([path.join(out, 'yok'), '--guard-record-dir', r.dir]), /summary\.json okunamadı \(ENOENT\)/);
  fs.writeFileSync(path.join(out, 'summary.json'), '[]');
  assert.throws(() => main([out, '--guard-record-dir', r.dir]), /summary\.json bir nesne değil/);
});

test('biten girişimin bağı satırda kalır: kaydı özete yazılamamış girişimin dosyası ona bağlanır ve burada okunur', () => {
  const r = recordDir();
  const crashed = box(RUN_A, 1), late = box(RUN_A, 3), fine = box(RUN_B, 1);
  r.forBox(crashed, 'unanswered');
  r.forBox(late);
  r.forBox(fine);
  const link = b => ({ runId: BOX_NAME_RE.exec(b.name)[1], name: b.name, id: b.id });
  const summary = { tasks: [
    // Aday çalıştıktan sonra çalıştırıcı hatasıyla biten girişim: sayılar yazılamadı, bağ kaldı.
    { id: 'crashed', pass: null, error: 'ENOSPC', errorAfterModel: true, attemptBox: link(crashed) },
    // Çalıştırıcı kaydı o sırada bulamadı (ör. yanlış klasör); dosya şimdi yerinde.
    { id: 'late', pass: true, attemptBox: link(late), requestRecord: { found: false, problem: 'not_found', settled: true, final: true, sandbox: late.name, sandboxId: late.id } },
    { id: 'fine', pass: true, attemptBox: link(fine), requestRecord: rec(fine) },
  ] };
  const out = attribute(summary, r.dir, routes);
  assert.deepStrictEqual(out.runIds, [RUN_A, RUN_B]);
  assert.deepStrictEqual(out.finished.map(x => [x.id, x.file, x.inSummary, x.problem, x.facts && x.facts.modelRequests]), [
    ['crashed', `${crashed.id}.jsonl`, false, undefined, { admitted: 1, unanswered: 1 }],
    ['late', `${late.id}.jsonl`, false, undefined, { admitted: 1, unanswered: 0 }],
    ['fine', `${fine.id}.jsonl`, true, undefined, undefined],
  ]);
  // Burada okunan kayıt "son hali" diye işaretlenmez (bu araç kutunun silindiğini doğrulamaz); özetteki sayılar için alan yazılmaz.
  assert.deepStrictEqual(out.finished.map(x => ['final' in x, x.final]), [[true, false], [true, false], [false, undefined]]);
  // Hiçbir kayıt "bağlanamayan" ya da girişimi bilinmeyen diye kalmaz.
  assert.deepStrictEqual([out.rowOnly, out.unattributed, out.interrupted], [[], [], []]);
  // Bağ yalnızca attemptBox'ta olsa da (kayıt alanı hiç yok) oturum bilinir: aynı oturumun başka kutuları satıra atfedilir.
  r.forBox(box(RUN_A, 5));
  assert.deepStrictEqual(attribute({ tasks: [summary.tasks[0]] }, r.dir, routes).rowOnly.map(x => x.file), [`${late.id}.jsonl`, `id-${RUN_A}-5.jsonl`]);
  // Dosyası olmayan ya da başka kutunun satırını taşıyan kayıt okunmuş gösterilmez.
  const gone = box(RUN_C, 1), mixed = box(RUN_C, 2);
  r.forBox(mixed, 'ok', JSON.stringify({ t: 't', sandbox: `mev-${RUN_C}-9`, kind: 'request', request_id: 'r9', route: 'responses', decision: 'allow' }) + '\n');
  const bad = attribute({ tasks: [{ id: 'gone', pass: null, attemptBox: link(gone) }, { id: 'mixed', pass: null, attemptBox: link(mixed) }] }, r.dir, routes);
  assert.deepStrictEqual(bad.finished.map(x => [x.id, x.file, x.inSummary, x.problem, 'facts' in x, 'final' in x]), [['gone', null, false, 'not_found', false, false], ['mixed', null, false, 'conflict', false, false]]);
  assert.deepStrictEqual(bad.rowOnly.map(x => x.file), [`${mixed.id}.jsonl`]);
  // Bağ ile kayıt alanı ayrı kutuları gösteriyorsa ya da bağın biçimi bozuksa dosya o girişime yazılmaz.
  const twoBoxes = attribute({ tasks: [{ id: 'x', pass: true, attemptBox: link(fine), requestRecord: rec(late) }, { id: 'y', pass: true, attemptBox: { name: 'kutu' }, requestRecord: rec(crashed) }] }, r.dir, routes);
  assert.deepStrictEqual(twoBoxes.finished.map(x => [x.id, x.file, x.problem]), [['x', null, 'conflict'], ['y', null, 'conflict']]);
});

test('girişimler: kayıt alanı taşımayan ara satırda da süre aşımına düşen ilk girişim sayılır', () => {
  // Denetim servisi bağlı olmayan çalıştırma: ilk girişim süre aşımına düştü, ikincisi sürerken çalıştırıcı durdu.
  const mid = { id: 't', run: 1, pass: null, timedOut: true, timeoutUnmeasured: true, attemptOpen: { attempt: 2, startedAt: 's' } };
  assert.deepStrictEqual(attemptsOf({ tasks: [mid] }).map(a => [a.at, a.interrupted, a.box]), [['row (first attempt)', false, null], ['row', true, null]]);
  // Devam ettirilince: yeni satır, ve önceki satırın iki girişimi.
  assert.deepStrictEqual(attemptsOf({ tasks: [{ id: 't', run: 1, pass: true, previousAttempts: [mid] }] }).map(a => [a.at, a.interrupted]),
    [['row', false], ['previousAttempts[0] (first attempt)', false], ['previousAttempts[0]', true]]);
  // İlk girişimi kesilen satır (başka sonucu yok) tek girişimdir.
  assert.deepStrictEqual(attemptsOf({ tasks: [{ id: 't', pass: null, attemptOpen: { attempt: 1, startedAt: 's' } }] }).map(a => [a.at, a.interrupted]), [['row', true]]);
  // Bağ satırda (attemptBox) duruyorsa ilk girişim kutusuyla çıkar.
  const linked = { ...mid, attemptBox: { runId: RUN_A, name: `mev-${RUN_A}-1`, id: 'i1' }, attemptOpen: { attempt: 2, startedAt: 's', runId: RUN_A, box: { name: `mev-${RUN_A}-3`, id: 'i3' } } };
  assert.deepStrictEqual(attemptsOf({ tasks: [linked] }).map(a => [a.at, a.interrupted, a.box.name]), [['row (first attempt)', false, `mev-${RUN_A}-1`], ['row', true, `mev-${RUN_A}-3`]]);
});
