'use strict';
// Çalıştırma: node --test claude/models/eval/guard-attach.test.cjs  (kurulum adımı gerekmez)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ENTRY, loadRules, profileHosts, policyEntry, attachedProblem, recordDirProblem, readRecord } = require('./guard-attach.cjs');

const POSIX = process.platform !== 'win32';
const dirs = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-attach-test-')); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const modelRoute = (over = {}) => ({ id: 'responses', host: 'chatgpt.com', method: 'POST', path: '/backend-api/codex/responses', kind: 'model', response: 'openai-responses',
  body: { opaque: ['input'], paths: ['model', 'reasoning', 'reasoning.effort', 'stream'], pins: { model: ['${model}'], 'reasoning.effort': ['${effort}'], stream: [true] }, require: ['model', 'reasoning.effort'] }, ...over });
const ruleSpec = (over = {}) => ({ version: 1, mode: 'enforce', routes: [modelRoute(), { id: 'models', host: 'chatgpt.com', method: 'GET', path: '/backend-api/codex/models', kind: 'side', query: 'any' }], ...over });
const ruleFile = spec => { const f = path.join(tmp(), 'rules.json'); fs.writeFileSync(f, typeof spec === 'string' ? spec : JSON.stringify(spec)); return f; };
const run = { model: 'gpt-fake', effort: 'low' };

test('kural dosyası: yer tutucular koşunun modeli ve eforuyla doldurulur; özet dosyanın kendisinindir', () => {
  const f = ruleFile(ruleSpec());
  const r = loadRules(f, run);
  assert.deepStrictEqual(r.spec.routes[0].body.pins, { model: ['gpt-fake'], 'reasoning.effort': ['low'], stream: [true] });
  assert.deepStrictEqual([r.mode, r.modelRoutes, r.hosts], ['enforce', ['responses'], ['chatgpt.com']]);
  assert.strictEqual(r.digest, crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
  // Aynı dosya başka bir modelle başka bir kural verir, özeti aynı kalır.
  const other = loadRules(f, { model: 'gpt-other', effort: 'high' });
  assert.deepStrictEqual([other.spec.routes[0].body.pins.model, other.digest], [['gpt-other'], r.digest]);
});

test('kural dosyası: kural açıkken model, koşunun modeline sabitlenmiş ve zorunlu olmalıdır', () => {
  // Başka bir modele elle sabitlenmiş kural: her istek reddedilirdi; hiçbir sandbox açılmadan durulur.
  const fixed = ruleSpec(); fixed.routes[0].body.pins.model = ['gpt-other'];
  assert.throws(() => loadRules(ruleFile(fixed), run), /must pin one required body path to exactly \["\$\{model\}"\]/);
  // Yer tutucunun yanında ikinci bir model: ölçülen modelden başkası da geçerdi.
  const two = ruleSpec(); two.routes[0].body.pins.model = ['${model}', 'gpt-other'];
  assert.throws(() => loadRules(ruleFile(two), run), /must pin one required body path/);
  // Sabit ama zorunlu değil: aday alanı göndermeyip sağlayıcının varsayılanıyla çalışabilirdi.
  const optional = ruleSpec(); optional.routes[0].body.require = ['reasoning.effort'];
  assert.throws(() => loadRules(ruleFile(optional), run), /must pin one required body path/);
  // Gözlem kipinde (record) kural henüz yazılmamıştır: sabit aranmaz.
  const rec = ruleSpec({ mode: 'record' }); delete rec.routes[0].body.pins; delete rec.routes[0].body.require;
  assert.strictEqual(loadRules(ruleFile(rec), run).mode, 'record');
});

test('kural dosyası: bilinmeyen yer tutucu, değeri olmayan yer tutucu, geçersiz kural ve okunamayan dosya reddedilir', () => {
  const typo = ruleSpec(); typo.routes[0].body.pins['reasoning.effort'] = ['${efort}'];
  assert.throws(() => loadRules(ruleFile(typo), run), /unknown placeholder in body\.pins\.reasoning\.effort/);
  assert.throws(() => loadRules(ruleFile(ruleSpec()), { model: 'gpt-fake' }), /no value for \$\{effort\}/);
  const bad = ruleSpec(); bad.routes[0].bodi = {};
  assert.throws(() => loadRules(ruleFile(bad), run), /not a valid rule: a route has an unknown key/);
  // JSON hatası dosyanın içeriğinden parça taşımaz.
  assert.throws(() => loadRules(ruleFile('{"gizli-deger": '), run), e => /not valid JSON/.test(e.message) && !/gizli/.test(e.message));
  assert.throws(() => loadRules(path.join(tmp(), 'yok.json'), run), /could not be read \(ENOENT\)/);
  assert.throws(() => loadRules(tmp(), run), /could not be read/);
  assert.throws(() => loadRules(ruleFile('[]'), run), /object with a routes list/);
});

test('profilin makineleri: hepsi alınır; joker ya da boş liste reddedilir', () => {
  assert.deepStrictEqual(profileHosts({ endpoints: [{ host: 'chatgpt.com', port: 443 }, { host: 'api.openai.com' }, { host: 'chatgpt.com' }] }), ['api.openai.com', 'chatgpt.com']);
  assert.throws(() => profileHosts({ endpoints: [{ host: '*.openai.com' }] }), /plain lowercase name/);
  assert.throws(() => profileHosts({ endpoints: [] }), /no endpoint hosts/);
  assert.throws(() => profileHosts({ endpoints: [{ port: 443 }] }), /plain lowercase name/);
  assert.throws(() => profileHosts(null), /no endpoint hosts/);
});

test('politika girdisi: servis adı, kapalı hata davranışı, kural ve makineler; geçersiz ad reddedilir', () => {
  const spec = loadRules(ruleFile(ruleSpec()), run).spec;
  const e = policyEntry({ name: 'eval-guard', spec, hosts: ['api.openai.com', 'chatgpt.com'] });
  assert.deepStrictEqual(Object.keys(e), [ENTRY]);
  assert.deepStrictEqual([e[ENTRY].middleware, e[ENTRY].on_error, e[ENTRY].endpoints], ['eval-guard', 'fail_closed', { include: ['api.openai.com', 'chatgpt.com'] }]);
  assert.strictEqual(e[ENTRY].config, spec);
  for (const name of ['openshell/regex', 'Eval', '', '-x', 'a b']) assert.throws(() => policyEntry({ name, spec, hosts: ['chatgpt.com'] }), /registered service name/);
});

test('geri okunan girdi: aynısı ve varsayılanları doldurulmuş hali kabul edilir; her fark uyuşmazlıktır', () => {
  const spec = loadRules(ruleFile(ruleSpec()), run).spec;
  const want = policyEntry({ name: 'eval-guard', spec, hosts: ['api.openai.com', 'chatgpt.com'] });
  const copy = () => JSON.parse(JSON.stringify(want));
  assert.strictEqual(attachedProblem(copy(), want), null);
  // Varsayılanlar doldurulmuş, anahtar ve makine sırası değişmiş.
  const filled = copy(); delete filled[ENTRY].on_error; filled[ENTRY].endpoints = { exclude: [], include: ['chatgpt.com', 'api.openai.com'] };
  assert.strictEqual(attachedProblem(filled, want), null);
  const cases = [
    [undefined, /no network_middlewares/],
    [{}, /exactly the one guard entry/],
    [{ ...copy(), other: copy()[ENTRY] }, /exactly the one guard entry/],
    [{ other: copy()[ENTRY] }, /exactly the one guard entry/],
    [(c => { c[ENTRY].middleware = 'another'; return c; })(copy()), /another service/],
    [(c => { c[ENTRY].on_error = 'fail_open'; return c; })(copy()), /does not fail closed/],
    [(c => { c[ENTRY].config.mode = 'record'; return c; })(copy()), /another rule/],
    [(c => { c[ENTRY].config.routes[0].body.pins.model = ['gpt-other']; return c; })(copy()), /another rule/],
    [(c => { delete c[ENTRY].config; return c; })(copy()), /another rule/],
    [(c => { c[ENTRY].endpoints.exclude = ['chatgpt.com']; return c; })(copy()), /excludes endpoints/],
    [(c => { c[ENTRY].endpoints.include = ['chatgpt.com']; return c; })(copy()), /other hosts/],
    [(c => { c[ENTRY].endpoints.include.push('example.com'); return c; })(copy()), /other hosts/],
    [(c => { c[ENTRY].endpoints.paths = ['/x']; return c; })(copy()), /unexpected endpoint fields/],
    [(c => { delete c[ENTRY].endpoints; return c; })(copy()), /unexpected endpoint fields/],
    [(c => { c[ENTRY].enabled = false; return c; })(copy()), /unexpected field/],
    [{ [ENTRY]: null }, /unexpected field/],
  ];
  for (const [got, why] of cases) assert.match(String(attachedProblem(got, want)), why);
});

test('kayıt klasörü: mutlak, var olan, bu kullanıcıya ait ve başkasına kapalı bir klasör olmalı', () => {
  const d = tmp();
  fs.chmodSync(d, 0o700);
  assert.strictEqual(recordDirProblem(d), null);
  assert.match(recordDirProblem('kayit'), /absolute/);
  assert.match(recordDirProblem(undefined), /absolute/);
  assert.match(recordDirProblem(path.join(d, 'yok')), /does not exist/);
  const f = path.join(d, 'dosya'); fs.writeFileSync(f, 'x');
  assert.match(recordDirProblem(f), /not a directory/);
  if (POSIX) {
    const open = tmp(); fs.chmodSync(open, 0o755);
    assert.match(recordDirProblem(open), /chmod 700/);
    // Bağlantı klasör sayılmaz (izlenmez).
    const link = path.join(d, 'link'); fs.symlinkSync(open, link);
    assert.match(recordDirProblem(link), /not a directory/);
  }
});

const line = o => JSON.stringify({ t: '2026-12-27T00:00:00.000Z', sandbox: 'mev-aa-1', ...o }) + '\n';
const sample = () => [
  line({ kind: 'request', request_id: 'r1', route: 'responses', decision: 'allow' }),
  line({ kind: 'response', request_id: 'r1', route: 'responses', end: 'complete', complete_body: true, fields: { models: ['gpt-fake'], complete: true, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }),
  line({ kind: 'request', request_id: 'r2', route: 'responses', decision: 'allow', would_deny: 'value_not_allowed' }),
  line({ kind: 'response', request_id: 'r2', route: 'responses', end: 'downstream_disconnect', fields: { models: ['gpt-fake', 'gpt-other'], complete: false, usage: { input_tokens: 7, output_tokens: -1 } } }),
  line({ kind: 'request', request_id: 'r3', route: 'responses', decision: 'allow' }),
  line({ kind: 'request', request_id: 'r4', route: 'models', decision: 'allow' }),
  line({ kind: 'request', request_id: 'r5', decision: 'deny', reason: 'route_not_allowed' }),
  line({ kind: 'request', request_id: 'r6', route: 'responses', decision: 'deny', reason: 'value_not_allowed' }),
  line({ kind: 'request_end', request_id: 'r7', reason: 'downstream_disconnect' }),
].join('');

test('kayıt: sandbox kimliğinden bulunur ve sayılır; yorum yapılmaz', () => {
  const d = tmp();
  const text = sample() + 'bozuk satır\n' + line({ kind: 'request', request_id: 'r8', sandbox: 'mev-bb-9', decision: 'deny', reason: 'route_not_allowed' });
  fs.writeFileSync(path.join(d, 'id-1.jsonl'), text);
  const r = readRecord(d, { id: 'id-1', name: 'mev-aa-1', modelRoutes: ['responses'] });
  assert.deepStrictEqual([r.found, r.locatedBy, r.lines, r.unparsed, r.otherSandbox, r.bytes], [true, 'id', 11, 1, 1, Buffer.byteLength(text)]);
  assert.strictEqual(r.digest, crypto.createHash('sha256').update(text).digest('hex'));
  assert.deepStrictEqual(r.requests, { total: 7, allowed: 4, denied: 3, wouldDeny: 1, reasons: { value_not_allowed: 2, route_not_allowed: 2 } });
  // Geçirilmiş üç model isteğinden biri (r3) yanıtsız; yan yoldaki istek (r4) model isteği sayılmaz.
  assert.deepStrictEqual(r.modelRequests, { admitted: 3, unanswered: 1 });
  assert.deepStrictEqual(r.responses, { total: 2, completeBody: 1, providerComplete: 1, byEnd: { complete: 1, downstream_disconnect: 1 }, models: ['gpt-fake', 'gpt-other'],
    usage: { input_tokens: 17, output_tokens: 5, total_tokens: 15 } });
  assert.deepStrictEqual([r.requestEnds, r.dropped], [1, { present: false, lines: 0 }]);
  // Dönen nesnede yerel yol yoktur.
  assert.ok(!JSON.stringify(r).includes(d));
});

test('kayıt: işaret dosyası sayılır; dosya kimlikle bulunamazsa ilk satırdaki sandbox adıyla, tek ise bulunur', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'x-77.jsonl'), sample());
  fs.writeFileSync(path.join(d, 'x-77.dropped'), '{"kind":"dropped","what":"response"}\n{"kind":"dropped","what":"request"}\n');
  fs.writeFileSync(path.join(d, 'other.jsonl'), line({ kind: 'request', request_id: 'q', sandbox: 'mev-zz-3', decision: 'allow' }));
  fs.writeFileSync(path.join(d, 'empty.jsonl'), '');
  fs.writeFileSync(path.join(d, 'junk.jsonl'), 'x'.repeat(5000));
  const r = readRecord(d, { id: 'id-yok', name: 'mev-aa-1', modelRoutes: ['responses'] });
  assert.deepStrictEqual([r.found, r.locatedBy, r.requests.total, r.dropped], [true, 'name', 6, { present: true, lines: 2 }]);
  // Kimlik güvenli bir dosya adı değilse de (ör. yol ayırıcı) adla aranır; klasörün dışına çıkılmaz.
  assert.strictEqual(readRecord(d, { id: '../x-77', name: 'mev-aa-1' }).locatedBy, 'name');
  assert.deepStrictEqual(readRecord(d, { id: null, name: 'mev-yok-1' }), { found: false, problem: 'not_found' });
  fs.writeFileSync(path.join(d, 'again.jsonl'), sample());
  assert.deepStrictEqual(readRecord(d, { id: 'id-yok', name: 'mev-aa-1' }), { found: false, problem: 'ambiguous' });
  assert.deepStrictEqual(readRecord(path.join(d, 'yok'), { id: 'a', name: 'b' }), { found: false, problem: 'unreadable' });
});

test('kayıt: kayıttan gelen metinler sayaç anahtarı olarak sınırlıdır', () => {
  const d = tmp();
  const long = 'm'.repeat(200);
  let text = line({ kind: 'request', request_id: 'a', decision: 'deny', reason: '__proto__' }) + line({ kind: 'request', request_id: 'b', decision: 'deny', reason: 'constructor' });
  for (let i = 0; i < 40; i++) text += line({ kind: 'request', request_id: 'r' + i, decision: 'deny', reason: 'neden-' + i });
  text += line({ kind: 'response', request_id: 'a', end: 'complete', fields: { models: [long + 'x', long + 'y', 7, ''] } });
  for (let i = 0; i < 20; i++) text += line({ kind: 'response', request_id: 'r' + i, end: 'complete', fields: { models: ['model-' + i] } });
  fs.writeFileSync(path.join(d, 'id-1.jsonl'), text);
  const r = readRecord(d, { id: 'id-1', name: 'mev-aa-1' });
  assert.deepStrictEqual([r.requests.denied, Object.keys(r.requests.reasons).length, r.requests.reasons['(invalid)'], r.requests.reasons.constructor], [42, 32, 1, 1]);
  assert.strictEqual(Object.getPrototypeOf(r.requests.reasons), Object.prototype);
  // Kısaltılınca aynı görünen iki model tek girdidir; liste 16 girdiyle sınırlıdır.
  assert.strictEqual(r.responses.models.length, 16);
  assert.strictEqual(r.responses.models.filter(m => m.startsWith('mmm')).length, 1);
  assert.ok(r.responses.models.every(m => m.length <= 80));
});

test('kayıt: bağlantı izlenmez', { skip: !POSIX }, () => {
  const d = tmp();
  const outside = path.join(tmp(), 'disarda.jsonl');
  fs.writeFileSync(outside, sample());
  fs.symlinkSync(outside, path.join(d, 'id-1.jsonl'));
  // Kimlikten türeyen ad bir bağlantıysa dosya sayılmaz; adla aramada da bağlantının hedefi okunmaz.
  assert.deepStrictEqual(readRecord(d, { id: 'id-1', name: 'mev-aa-1' }), { found: false, problem: 'not_found' });
});
