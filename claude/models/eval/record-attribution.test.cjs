'use strict';
// Çalıştırma: node --test claude/models/eval/record-attribution.test.cjs  (kurulum adımı gerekmez)
// İstek kaydının satıra ve girişime atfı. Çalıştırıcının bağı gerçekten yazdığı ve bu okuyucunun onu okuduğu,
// run.test.cjs'te sahte gateway ile uçtan uca sınanır.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BOX_NAME_RE, attemptsOf, attribute, gatewayBoxGone, gatewayCli, trustedProgram, main } = require('./record-attribution.cjs');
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
  assert.deepStrictEqual([a.final, b.final, 'boxGone' in a, 'settled' in a, out.notFinalInterrupted], [false, false, false, false, 2]);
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
  // Beklenen kural özeti verilince girişime bağlanamayan kayıtlar da onunla karşılaştırılır (bu satırlar özet taşımaz: kapalı).
  const want = 'd'.repeat(64);
  const withRule = attribute(summary, r.dir, { ...routes, ruleDigest: want });
  assert.deepStrictEqual(withRule.rowOnly.map(x => [x.facts.rule.expected, x.facts.rule.ok]), [[want, false], [want, false]]);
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
  assert.deepStrictEqual(attribute({ tasks: [{ id: 'u', pass: true }] }, r.dir, routes), { problem: null, runIds: [], interrupted: [], finished: [], rowOnly: [], unattributed: [], unreadInterrupted: 0, notFinalInterrupted: 0 });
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
  // Kural dosyası verilince doldurulmuş kuralın özeti beklenir (satırlar özet taşımıyor: kapalı); verilmeyince beklenmez.
  const want = require('./guard-attach.cjs').loadRules(rules, { model: 'gpt-fake', effort: 'low' }).specDigest;
  assert.deepStrictEqual([withRules.interrupted[0].facts.rule.expected, withRules.interrupted[0].facts.rule.ok], [want, false]);
  assert.strictEqual(without.interrupted[0].facts.rule, undefined);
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

// Ağ geçidinin gerçek yanıtları (OpenShell 0.1.10, 2027-01-01'de silinmiş bir kutu için alındı).
const NOT_FOUND = { error: null, status: 1, stdout: '', stderr: 'Error:   × code: \'Some requested entity was not found\', message: "sandbox not found"\n\n' };
const names = (...n) => ({ error: null, status: 0, stdout: n.map(x => x + '\n').join(''), stderr: '' });
// Sahte CLI: get ve list yanıtlarını verir, çağrıları kaydeder.
const fakeCli = (get, list, calls = []) => args => { calls.push(args); return args[1] === 'get' ? get : list; };

test('kutunun yokluğu: yalnızca ağ geçidinin "sandbox not found" hatası ve adı içermeyen, okunmuş bir liste birlikte doğrular', () => {
  const name = `mev-${RUN_A}-4`, other = `mev-${RUN_B}-16`;
  const calls = [];
  assert.strictEqual(gatewayBoxGone(name, fakeCli(NOT_FOUND, names(other), calls)), true);
  // Yalnızca sorar: get ve list; kabuk yok, ad dizinin bir öğesi.
  assert.deepStrictEqual(calls, [['sandbox', 'get', name, '-o', 'json'], ['sandbox', 'list', '--names']]);
  assert.strictEqual(gatewayBoxGone(name, fakeCli(NOT_FOUND, names())), true);
  // Kutu duruyor: sorgu başarılı.
  assert.strictEqual(gatewayBoxGone(name, fakeCli({ error: null, status: 0, stdout: '{"name":"x"}', stderr: '' }, names(other))), false);
  // Sorgu "bulunamadı" dedi ama liste adı içeriyor (satır sonu ve boşlukla da).
  assert.strictEqual(gatewayBoxGone(name, fakeCli(NOT_FOUND, names(other, name))), false);
  assert.strictEqual(gatewayBoxGone(name, fakeCli(NOT_FOUND, { error: null, status: 0, stdout: `  ${name} \r\n`, stderr: '' })), false);
  // Başka bir adın öneki olması yetmez ve engellemez: tam ad aranır.
  assert.strictEqual(gatewayBoxGone(name, fakeCli(NOT_FOUND, names(name + '1'))), true);
  // Liste okunamadı.
  assert.strictEqual(gatewayBoxGone(name, fakeCli(NOT_FOUND, { error: null, status: 1, stdout: '', stderr: 'x' })), false);
  assert.strictEqual(gatewayBoxGone(name, fakeCli(NOT_FOUND, { error: new Error('ETIMEDOUT'), status: null, stdout: '', stderr: '' })), false);
  // "not found" geçen başka bir hata (ağ geçidine ulaşılamadı), CLI yok, süre aşımı, sinyalle ölen süreç: doğrulama değil.
  assert.strictEqual(gatewayBoxGone(name, fakeCli({ error: null, status: 1, stdout: '', stderr: 'Error: gateway not found' }, names())), false);
  assert.strictEqual(gatewayBoxGone(name, fakeCli({ error: Object.assign(new Error('spawn openshell ENOENT'), { code: 'ENOENT' }), status: null, stdout: '', stderr: '' }, names())), false);
  assert.strictEqual(gatewayBoxGone(name, fakeCli({ error: null, status: null, stdout: '', stderr: NOT_FOUND.stderr }, names())), false);
  assert.strictEqual(gatewayBoxGone(name, fakeCli({ error: null, status: 0, stdout: '', stderr: NOT_FOUND.stderr }, names())), false);
  assert.strictEqual(gatewayBoxGone(name, fakeCli(undefined, names())), false);
  assert.strictEqual(gatewayBoxGone(name), false);
  // Çalıştırıcının kutu adı biçiminde olmayan ad için CLI hiç çağrılmaz.
  for (const bad of ['--all', 'mev-xyz-1', `${name}; rm -rf /`, '', null, 7]) {
    const c = [];
    assert.strictEqual(gatewayBoxGone(bad, fakeCli(NOT_FOUND, names(), c)), false, String(bad));
    assert.deepStrictEqual(c, []);
  }
});

test('kutu denetimi: yokluğu doğrulanan kutunun kaydı durulunca final olur; duran ya da doğrulanamayan kutununki olmaz', () => {
  const r = recordDir();
  const gone = box(RUN_A, 1), alive = box(RUN_A, 2), unknown = box(RUN_A, 3), done = box(RUN_A, 4);
  for (const b of [gone, alive, unknown, done]) r.forBox(b, 'unanswered');
  const summary = { tasks: [
    { id: 't1', pass: null, attemptOpen: open(RUN_A, 1, gone) },
    { id: 't2', pass: null, attemptOpen: open(RUN_A, 1, alive) },
    { id: 't3', pass: null, attemptOpen: open(RUN_A, 1, unknown) },
    // Biten ama sayıları özete yazılamamış girişim: kaydı burada okunur ve aynı denetimden geçer.
    { id: 't4', pass: false, attemptBox: { runId: RUN_A, ...done } },
  ] };
  const asked = [];
  const boxGone = name => { asked.push(name); if (name === unknown.name) throw new Error('ağ geçidi yok'); return name === gone.name || name === done.name; };
  const out = attribute(summary, r.dir, { ...routes, boxGone, settle: { reads: 3, waitMs: 0 } });
  const pickI = id => { const x = pick(out.interrupted, id); return [x.status, x.read, x.final, x.boxGone, x.settled]; };
  assert.deepStrictEqual(pickI('t1'), ['read', true, true, true, true]);
  assert.deepStrictEqual(pickI('t2'), ['read', true, false, false, undefined]);
  // Denetim hata verirse doğrulanmamış sayılır; kayıt yine okunur (bir ihlal görülebilsin).
  assert.deepStrictEqual(pickI('t3'), ['read', true, false, false, undefined]);
  assert.deepStrictEqual([out.unreadInterrupted, out.notFinalInterrupted], [0, 2]);
  const f = pick(out.finished, 't4');
  assert.deepStrictEqual([f.inSummary, f.final, f.boxGone, f.settled, f.facts.modelRequests], [false, true, true, true, { admitted: 1, unanswered: 1 }]);
  // Her kutu bir kez soruldu; özette sayıları olan biten girişim için sorulmaz.
  assert.deepStrictEqual(asked.sort(), [gone.name, alive.name, unknown.name, done.name].sort());
  // true dışında bir dönüş (ör. doğru sayılabilecek bir değer) doğrulama değildir.
  for (const v of [1, 'true', {}, undefined]) {
    const o = attribute({ tasks: [summary.tasks[0]] }, r.dir, { ...routes, boxGone: () => v, settle: { reads: 1, waitMs: 0 } });
    assert.deepStrictEqual([o.interrupted[0].final, o.interrupted[0].boxGone], [false, false], String(v));
  }
});

test('kutu denetimi: önce yokluğa bakılır, sonra okunur; kayıt okumalar arasında değişiyorsa final olmaz', () => {
  const r = recordDir();
  const b = box(RUN_A, 1);
  r.forBox(b, 'unanswered');
  const file = path.join(r.dir, `${b.id}.jsonl`);
  const summary = { tasks: [{ id: 't', pass: null, attemptOpen: open(RUN_A, 1, b) }] };
  const line = n => JSON.stringify({ t: '2026-12-30T10:00:01.000Z', sandbox: b.name, kind: 'response', request_id: 'r' + n, route: 'responses', end: 'stream_closed' }) + '\n';
  // Kutu silinirken kayda bir satır daha düşer (canlıda görüldü): denetim sırasında eklenen satır okunan sayılara girer.
  const late = attribute(summary, r.dir, { ...routes, boxGone: () => { fs.appendFileSync(file, line(1)); return true; }, settle: { reads: 3, waitMs: 0 } });
  assert.deepStrictEqual([late.interrupted[0].final, late.interrupted[0].settled, late.interrupted[0].facts.modelRequests], [true, true, { admitted: 1, unanswered: 0 }]);
  // Dosya her okumada büyüyorsa durulmamıştır: final değil, sayılar son okunan halin.
  const ga = require('./guard-attach.cjs');
  const orig = ga.readRecord;
  let n = 10;
  ga.readRecord = (...a) => { fs.appendFileSync(file, line(n++)); return orig(...a); };
  let g;
  try { g = attribute(summary, r.dir, { ...routes, boxGone: () => true, settle: { reads: 3, waitMs: 0 } }); } finally { ga.readRecord = orig; }
  assert.deepStrictEqual([g.interrupted[0].status, g.interrupted[0].final, g.interrupted[0].boxGone, g.interrupted[0].settled, g.notFinalInterrupted], ['read', false, true, false, 1]);
  // Durulma okumaları sırasında başka bir kutunun satırı düşerse kayıt okunmamış sayılır (son okunan hale bakılır).
  let k = 0;
  ga.readRecord = (...a) => { if (k++ === 1) fs.appendFileSync(file, JSON.stringify({ t: '2026-12-30T10:00:02.000Z', sandbox: `mev-${RUN_B}-9`, kind: 'request', request_id: 'z', decision: 'allow' }) + '\n'); return orig(...a); };
  let foreign;
  try { foreign = attribute(summary, r.dir, { ...routes, boxGone: () => true, settle: { reads: 3, waitMs: 0 } }); } finally { ga.readRecord = orig; }
  assert.deepStrictEqual([foreign.interrupted[0].status, foreign.interrupted[0].read, foreign.unreadInterrupted], ['conflict', false, 1]);
});

test('komut satırı: --confirm-boxes ağ geçidine sorar ve sonucu yazar; verilmezse hiçbir süreç çağrılmaz', { skip: process.platform !== 'linux' && '--confirm-boxes yalnızca Linux\'ta' }, () => {
  const r = recordDir();
  const b = box(RUN_A, 1);
  r.forBox(b, 'unanswered');
  const out = path.join(tmp(), 'sonuc');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ model: 'gpt-fake', effort: 'low', tasks: [{ id: 't', pass: null, attemptOpen: open(RUN_A, 1, b) }] }));
  const run1 = opts => {
    const printed = [];
    const saved = console.log;
    console.log = t => printed.push(t);
    try { main(opts.argv, opts.more); } finally { console.log = saved; }
    return JSON.parse(printed[0]);
  };
  const calls = [];
  const settle = { reads: 2, waitMs: 0 };
  const yes = run1({ argv: [out, '--guard-record-dir', r.dir, '--confirm-boxes'], more: { run: fakeCli(NOT_FOUND, names(), calls), settle } });
  assert.deepStrictEqual([yes.confirmBoxes, yes.interrupted[0].final, yes.interrupted[0].boxGone, yes.interrupted[0].settled, yes.notFinalInterrupted], [true, true, true, true, 0]);
  assert.deepStrictEqual(calls, [['sandbox', 'get', b.name, '-o', 'json'], ['sandbox', 'list', '--names']]);
  const still = run1({ argv: [out, '--guard-record-dir', r.dir, '--confirm-boxes'], more: { run: fakeCli(NOT_FOUND, names(b.name)), settle } });
  assert.deepStrictEqual([still.interrupted[0].final, still.interrupted[0].boxGone, still.notFinalInterrupted], [false, false, 1]);
  const none = [];
  const no = run1({ argv: [out, '--guard-record-dir', r.dir], more: { run: fakeCli(NOT_FOUND, names(), none), settle } });
  assert.deepStrictEqual([no.confirmBoxes, no.interrupted[0].final, 'boxGone' in no.interrupted[0], none.length], [false, false, false, 0]);
});

test('ağ geçidi komutu: openshell yalnızca PATH\'in mutlak girdilerinden çözülür; çözülemezse kutunun yokluğu doğrulanmaz', { skip: process.platform === 'win32' && 'çalıştırılabilir betik POSIX\'e özgü' }, () => {
  const bin = tmp(), cwdBin = tmp();
  // Geçici klasörün üstü herkese yazılabilir olabilir: yol güveni ayrı testte ölçülür, burada geçirilir.
  const PASS = { trusted: f => f };
  const script = (dir, text) => { fs.writeFileSync(path.join(dir, 'openshell'), `#!/bin/sh\n${text}\n`, { mode: 0o755 }); };
  // Gerçek yanıtları veren sahte CLI (mutlak bir PATH girdisinde).
  script(bin, 'if [ "$2" = get ]; then echo \'Error:   × code: x, message: "sandbox not found"\' >&2; exit 1; fi; exit 0');
  const name = `mev-${RUN_A}-4`;
  assert.strictEqual(gatewayBoxGone(name, gatewayCli(bin, PASS)), true);
  // O anki klasördeki (göreli ya da boş PATH girdisi) aynı adlı program çalıştırılmaz.
  script(cwdBin, 'touch calisti; if [ "$2" = get ]; then echo \'message: "sandbox not found"\' >&2; exit 1; fi; exit 0');
  const saved = process.cwd();
  process.chdir(cwdBin);
  try {
    for (const p of ['', '.', ':.', '::']) {
      const cli = gatewayCli(p, PASS);
      const r = cli(['sandbox', 'list', '--names']);
      assert.ok(r.error && r.status === null, JSON.stringify(p));
      assert.strictEqual(gatewayBoxGone(name, cli), false, JSON.stringify(p));
    }
  } finally { process.chdir(saved); }
  assert.ok(!fs.existsSync(path.join(cwdBin, 'calisti')));
  // Çalıştırılabilir olmayan dosya ve klasör atlanır; sonraki mutlak girdi kullanılır.
  const notExec = tmp();
  fs.writeFileSync(path.join(notExec, 'openshell'), 'x', { mode: 0o644 });
  assert.strictEqual(gatewayBoxGone(name, gatewayCli(notExec, PASS)), false);
  assert.strictEqual(gatewayBoxGone(name, gatewayCli(`${notExec}:${bin}`, PASS)), true);
});

test('ağ geçidi komutu: başka bir hesabın değiştirebildiği program ya da klasör çalıştırılmaz', { skip: process.platform === 'win32' && 'sahiplik ve izin bitleri POSIX\'e özgü' }, () => {
  const ME = 1000, OTHER = 2000;
  const dir = (uid, mode) => ({ uid, mode: 0o040000 | mode, isFile: () => false, isDirectory: () => true });
  const file = (uid, mode) => ({ uid, mode: 0o100000 | mode, isFile: () => true, isDirectory: () => false });
  const world = (over = {}, links = {}) => {
    const fsys = { '/': dir(0, 0o755), '/home': dir(0, 0o755), '/home/me': dir(ME, 0o700), '/home/me/bin': dir(ME, 0o755), '/home/me/bin/openshell': file(ME, 0o755),
      '/usr': dir(0, 0o755), '/usr/bin': dir(0, 0o755), '/usr/bin/openshell': file(0, 0o755), '/opt': dir(0, 0o755), ...over };
    const stat = p => { if (!fsys[p]) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return fsys[p]; };
    const realpath = p => links[p] || p;
    return f => trustedProgram(f, { stat, realpath, uid: ME });
  };
  // Kullanıcının ve root'un programı geçer; çalıştırılacak yol gerçek yoldur.
  assert.strictEqual(world()('/home/me/bin/openshell'), '/home/me/bin/openshell');
  assert.strictEqual(world()('/usr/bin/openshell'), '/usr/bin/openshell');
  const bad = [
    // Başka bir hesabın dosyası; grup ya da başkalarının yazabildiği dosya.
    [{ '/home/me/bin/openshell': file(OTHER, 0o755) }, {}, '/home/me/bin/openshell'],
    [{ '/home/me/bin/openshell': file(ME, 0o775) }, {}, '/home/me/bin/openshell'],
    [{ '/home/me/bin/openshell': file(ME, 0o757) }, {}, '/home/me/bin/openshell'],
    // Başka bir hesabın ya da herkesin yazabildiği klasör (yapışkan bitli olsa da): doğrudan klasör ve bir üst klasör.
    [{ '/opt/shared': dir(OTHER, 0o755), '/opt/shared/openshell': file(0, 0o755) }, {}, '/opt/shared/openshell'],
    [{ '/opt/shared': dir(0, 0o775), '/opt/shared/openshell': file(0, 0o755) }, {}, '/opt/shared/openshell'],
    [{ '/opt/shared': dir(0, 0o1777), '/opt/shared/openshell': file(ME, 0o755) }, {}, '/opt/shared/openshell'],
    [{ '/opt': dir(0, 0o777), '/opt/shared': dir(0, 0o755), '/opt/shared/openshell': file(0, 0o755) }, {}, '/opt/shared/openshell'],
    // Normal dosya değil.
    [{ '/home/me/bin/openshell': dir(ME, 0o755) }, {}, '/home/me/bin/openshell'],
    // Bağlantı: hedef güvenli olsa da bağlantının durduğu klasör başkasınca yazılabiliyor.
    [{ '/opt/shared': dir(0, 0o777) }, { '/opt/shared/openshell': '/usr/bin/openshell' }, '/opt/shared/openshell'],
    // Bağlantı: bulunduğu klasör güvenli, hedefi başkasınca değiştirilebiliyor.
    [{ '/opt/shared': dir(OTHER, 0o755), '/opt/shared/openshell': file(OTHER, 0o755) }, { '/home/me/bin/openshell': '/opt/shared/openshell' }, '/home/me/bin/openshell'],
  ];
  for (const [over, links, f] of bad) assert.throws(() => world(over, links)(f), /can be changed by another account|only this user or root can change/, JSON.stringify([Object.keys(over), links]));
  // Güvenli bir klasördeki, güvenli bir hedefe giden bağlantı geçer ve hedefin gerçek yolu döner.
  assert.strictEqual(world({}, { '/home/me/bin/openshell': '/usr/bin/openshell' })('/home/me/bin/openshell'), '/usr/bin/openshell');
  // gatewayCli: sınavdan geçmeyen program çalıştırılmaz (geçici klasördeki betik; /tmp herkese yazılabilir ya da değil, sınav enjekte edilir).
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'openshell'), '#!/bin/sh\ntouch "$(dirname "$0")/calisti"\nexit 0\n', { mode: 0o755 });
  const cli = gatewayCli(bin, { trusted: () => { throw new Error('a folder on the way to the program can be changed by another account'); } });
  const r = cli(['sandbox', 'list', '--names']);
  assert.ok(r.error && r.status === null);
  assert.strictEqual(gatewayBoxGone(`mev-${RUN_A}-4`, cli), false);
  assert.ok(!fs.existsSync(path.join(bin, 'calisti')));
  // Gerçek dosya sistemiyle: başkalarının yazabildiği bir klasördeki program reddedilir.
  const open = tmp();
  fs.chmodSync(open, 0o777);
  fs.writeFileSync(path.join(open, 'openshell'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.throws(() => trustedProgram(path.join(open, 'openshell')), /can be changed by another account/);
});

test('ağ geçidi komutu: gerçek yol PATH\'teki adıyla çalıştırılır; ortam süzülmez', { skip: process.platform === 'win32' && 'PATH ayrıştırması POSIX\'e özgü' }, () => {
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'openshell'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const calls = [];
  const spawn = (exe, args, opts) => { calls.push({ exe, args, opts }); return { status: 0, stdout: '', stderr: '' }; };
  // Bağlantı: PATH'teki ad bir başlatıcıya gider; çalıştırılan gerçek yoldur, argv0 PATH'teki addır.
  const cli = gatewayCli(bin, { trusted: () => '/usr/bin/launcher', spawn });
  cli(['sandbox', 'list', '--names']);
  cli(['sandbox', 'get', 'x', '-o', 'json']);
  assert.strictEqual(calls.length, 2);
  for (const c of calls) {
    assert.strictEqual(c.exe, '/usr/bin/launcher');
    assert.strictEqual(c.opts.argv0, path.join(bin, 'openshell'));
    assert.strictEqual(c.opts.shell, false);
    // Ortam verilmez: alt süreç bu sürecin ortamını olduğu gibi alır (ağ geçidini seçen değişken sessizce düşmez).
    assert.ok(!('env' in c.opts));
  }
  assert.deepStrictEqual(calls[0].args, ['sandbox', 'list', '--names']);
  // Gerçek süreçle: ağ geçidini seçen bir değişken alt sürece ulaşır.
  const real = tmp();
  fs.writeFileSync(path.join(real, 'openshell'), '#!/bin/sh\nprintf "%s" "$OPENSHELL_TEST_GATEWAY_MARK"\n', { mode: 0o755 });
  process.env.OPENSHELL_TEST_GATEWAY_MARK = 'ulasti';
  try { assert.strictEqual(gatewayCli(real, { trusted: f => f })(['x']).stdout, 'ulasti'); } finally { delete process.env.OPENSHELL_TEST_GATEWAY_MARK; }
});

// --- Ayrı hesabın kaydı (recordDirState owner) ---
test('ayrı hesabın kaydı: klasörün sahibi adı verilmişse listeleme ve bulma da onunla yapılır; grubunca yazılabilen dosya hiçbir satıra atfedilmez', { skip: process.platform === 'win32' && 'POSIX kimlikleri' }, () => {
  const { recordDirState } = require('./guard-attach.cjs');
  const r = recordDir();
  fs.chmodSync(r.dir, 0o750);
  const root = path.dirname(r.dir);
  const trusted = p => { const st = fs.lstatSync(p); return p.startsWith(root) ? st : Object.assign(Object.create(Object.getPrototypeOf(st)), st, { uid: 0, mode: st.mode & ~0o022 }); };
  const b1 = box(RUN_A, 1), late = box(RUN_A, 9);
  r.forBox(b1);
  // Aynı çalıştırmanın adını taşıyan ama hiçbir girişime bağlı olmayan dosya: eski kipte satıra atfedilir (rowOnly).
  r.write('x-late.jsonl', late.name);
  fs.chmodSync(path.join(r.dir, 'x-late.jsonl'), 0o660);
  const summary = { tasks: [{ id: 't1', run: 1, pass: true, requestRecord: rec(b1) }] };
  fs.chmodSync(r.dir, 0o700);
  const legacy = attribute(summary, r.dir, { ...routes, dirState: recordDirState(r.dir) });
  assert.deepStrictEqual(legacy.rowOnly.map(x => x.file), ['x-late.jsonl']);
  fs.chmodSync(r.dir, 0o750);
  const state = recordDirState(r.dir, { owner: process.getuid(), uid: 2147480000, lstat: trusted });
  assert.strictEqual(state.problem, undefined);
  const out = attribute(summary, r.dir, { ...routes, dirState: state });
  assert.deepStrictEqual([out.problem, out.rowOnly, out.unattributed], [null, [], [{ file: 'x-late.jsonl', sandbox: null }]]);
  assert.deepStrictEqual(out.finished.map(x => [x.id, x.file]), [['t1', `${b1.id}.jsonl`]]);
});

test('komut satırı: --guard-record-owner bir kullanıcı kimliğidir ve kayıt klasörü onunla denetlenir', { skip: process.platform === 'win32' && 'POSIX kimlikleri' }, () => {
  const r = recordDir();
  const res = tmp();
  fs.writeFileSync(path.join(res, 'summary.json'), JSON.stringify({ model: 'gpt-fake', effort: 'low', tasks: [] }));
  for (const bad of ['0', 'eval', '-3']) assert.throws(() => main([res, '--guard-record-dir', r.dir, '--guard-record-owner', bad]), /kullanıcı kimliği/, bad);
  // Değeri eksik seçenek (ör. tanımsız bir kabuk değişkeni) eski kipe düşmez: kullanım hatasıdır.
  for (const tail of [['--guard-record-owner'], ['--guard-rules'], ['--guard-record-owner', '--confirm-boxes']]) assert.throws(() => main([res, '--guard-record-dir', r.dir, ...tail]), /kullanım:/, tail.join(' '));
  assert.throws(() => main([res, '--guard-record-dir']), /kullanım:/);
  assert.throws(() => main([res, '--guard-record-dir', r.dir, '--guard-record-owner', String(process.getuid())]), /--guard-record-dir: the record owner must be another account/);
  assert.throws(() => main([res, '--guard-record-dir', r.dir, '--guard-record-owner', '2147480001']), /--guard-record-dir: must belong to the named record owner/);
});
