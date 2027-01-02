'use strict';
// Çalıştırma: node --test claude/models/eval/guard-attach.test.cjs  (kurulum adımı gerekmez)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ENTRY, loadRules, pinEntry, profileHosts, policyEntry, attachedProblem, recordDirProblem, recordDirState, readRecord, listRecords } = require('./guard-attach.cjs');
const { specDigest } = require('./guard/rules.cjs');

const POSIX = process.platform !== 'win32';
const dirs = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'guard-attach-test-')); dirs.push(d); return d; };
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
  assert.throws(() => loadRules(ruleFile(fixed), run), /must pin the body path "model" to exactly \["\$\{model\}"\] and require it/);
  // Yer tutucunun yanında ikinci bir model: ölçülen modelden başkası da geçerdi.
  const two = ruleSpec(); two.routes[0].body.pins.model = ['${model}', 'gpt-other'];
  assert.throws(() => loadRules(ruleFile(two), run), /must pin the body path "model"/);
  // Sabit ama zorunlu değil: aday alanı göndermeyip sağlayıcının varsayılanıyla çalışabilirdi.
  const optional = ruleSpec(); optional.routes[0].body.require = ['reasoning.effort'];
  assert.throws(() => loadRules(ruleFile(optional), run), /must pin the body path "model"/);
  // Yer tutucu başka bir alanda: model alanının kendisi serbest kalırdı.
  const elsewhere = ruleSpec();
  elsewhere.routes[0].body = { opaque: ['input'], paths: ['model', 'metadata', 'metadata.model'], pins: { 'metadata.model': ['${model}'] }, require: ['metadata.model'] };
  assert.throws(() => loadRules(ruleFile(elsewhere), run), /must pin the body path "model"/);
  // Model yolu hiç olmayan bir kural (ör. model uç noktası yan yol olarak, gövdesi serbest yazılmış) hiçbir modeli sabitlemez.
  const sideOnly = ruleSpec({ routes: [{ id: 'responses', host: 'chatgpt.com', method: 'POST', path: '/backend-api/codex/responses', kind: 'side', body: 'any' }] });
  assert.throws(() => loadRules(ruleFile(sideOnly), run), /an enforcing rule needs at least one model route/);
  assert.strictEqual(loadRules(ruleFile({ ...sideOnly, mode: 'record' }), run).mode, 'record');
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

test('kural dosyası: başlık sabitlerindeki yer tutucular değerin içinde de doldurulur; ayırıcı taşıyan değer ve doldurulmayan yer tutucu reddedilir', () => {
  const withPins = (pins, extra = {}) => { const s = ruleSpec(); s.routes[0].headers = { pins, ...extra }; return s; };
  const hint = withPins({ 'x-codex-routing-hint': ['model=${model}'], 'x-both': ['${model}/${effort}', 'sabit'] });
  const r = loadRules(ruleFile(hint), run);
  assert.deepStrictEqual(r.spec.routes[0].headers.pins, { 'x-codex-routing-hint': ['model=gpt-fake'], 'x-both': ['gpt-fake/low', 'sabit'] });
  // Doldurulan kural koşunun modelini taşıyan başlığı geçirir, başka bir modeli ya da eklenmiş bir katmanı reddeder.
  const rules = compile(r.spec);
  const head = value => requestHead(rules, { host: 'chatgpt.com', method: 'POST', path: '/backend-api/codex/responses', query: '', declared: 10, modes: ['whole'],
    headers: [{ name: 'x-codex-routing-hint', value }, { name: 'x-both', value: 'sabit' }] });
  assert.deepStrictEqual([head('model=gpt-fake').next, head('model=gpt-other').reason, head('model=gpt-fake;tier=priority').reason, head('model=${model}').reason],
    ['whole', 'header_value_not_allowed', 'header_value_not_allowed', 'header_value_not_allowed']);
  // Yan yolun başlık sabitleri de doldurulur.
  const side = ruleSpec(); side.routes[1].headers = { pins: { 'x-model': ['${model}'] } };
  assert.deepStrictEqual(loadRules(ruleFile(side), run).spec.routes[1].headers.pins, { 'x-model': ['gpt-fake'] });
  // Yanlış yazılmış, kapanmamış ya da iç içe yer tutucu: doldurulmadan kalan bir değer hiçbir isteğin taşımadığı bir değeri sabitlerdi.
  for (const bad of ['model=${modle}', 'model=${model', 'model=${${model}}', '${}', '${model}${']) {
    assert.throws(() => loadRules(ruleFile(withPins({ 'x-codex-routing-hint': [bad] })), run), /headers\.pins\.x-codex-routing-hint has an unknown placeholder/, bad);
  }
  assert.throws(() => loadRules(ruleFile(withPins({ 'x-codex-routing-hint': ['model=${model};e=${effort}'] })), { model: 'gpt-fake' }), /no value for \$\{effort\}/);
  // Ayırıcı taşıyan bir değer başlığa ikinci bir ayar ekleyemez; yer tutucuya benzeyen bir değer yeniden doldurulmaz.
  for (const model of ['gpt-fake;tier=priority', 'gpt fake', 'gpt-fake,x', '${effort}', 'a=b', 'gpt-fake\r\nx-y: z']) {
    assert.throws(() => loadRules(ruleFile(withPins({ 'x-codex-routing-hint': ['model=${model}'] })), { model, effort: 'low' }), /cannot be written into a header pin/, model);
  }
  // Aynı model gövde sabitine yazılabilir (orada tam değer olarak sınanır); kısıt yalnızca başlık sabitinedir.
  assert.deepStrictEqual(loadRules(ruleFile(ruleSpec()), { model: 'gpt-fake;tier=priority', effort: 'low' }).spec.routes[0].body.pins.model, ['gpt-fake;tier=priority']);
  // Parça listesinde yer tutucu doldurulmaz: orada kalan bir yer tutucu sessizce hiçbir parçaya uymazdı.
  assert.throws(() => loadRules(ruleFile(withPins({}, { tokens: { 'x-beta': ['${model}'] } })), run), /a placeholder is not filled in headers\.tokens\.x-beta/);
  // Yer tutucu taşımayan sabitler ve biçimi bozuk bir başlık kuralı: okuyucu dokunmaz, kuralın kendi denetimi karar verir.
  assert.deepStrictEqual(loadRules(ruleFile(withPins({ version: ['0.172.0'] })), run).spec.routes[0].headers.pins, { version: ['0.172.0'] });
  assert.throws(() => loadRules(ruleFile(withPins('x')), run), /not a valid rule/);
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
  // Boş dışlama listesi eklenmiş, anahtar ve makine sırası değişmiş.
  const filled = copy(); filled[ENTRY].endpoints = { exclude: [], include: ['chatgpt.com', 'api.openai.com'] };
  assert.strictEqual(attachedProblem(filled, want), null);
  const cases = [
    [undefined, /no network_middlewares/],
    [{}, /exactly the one guard entry/],
    [{ ...copy(), other: copy()[ENTRY] }, /exactly the one guard entry/],
    [{ other: copy()[ENTRY] }, /exactly the one guard entry/],
    [(c => { c[ENTRY].middleware = 'another'; return c; })(copy()), /another service/],
    [(c => { c[ENTRY].on_error = 'fail_open'; return c; })(copy()), /does not fail closed/],
    // Yazılmamış hata davranışı gateway'in varsayılanıdır ve o bilinmiyor: gönderilen değer geri okunmalıdır.
    [(c => { delete c[ENTRY].on_error; return c; })(copy()), /does not fail closed/],
    [(c => { c[ENTRY].order = 99; return c; })(copy()), /another order/],
    [(c => { delete c[ENTRY].order; return c; })(copy()), /another order/],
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
    // name alanı yalnızca girdinin kendi anahtarını yineliyorsa kabul edilir.
    [(c => { c[ENTRY].name = 'someone-else'; return c; })(copy()), /another name/],
    [(c => { c[ENTRY].name = 7; return c; })(copy()), /another name/],
    [(c => { c[ENTRY].name = null; return c; })(copy()), /another name/],
  ];
  for (const [got, why] of cases) assert.match(String(attachedProblem(got, want)), why);
  // Gerçek gateway'in geri bildirdiği biçim (OpenShell 0.1.10, canlı görüldü): gönderilen alanlar ve girdinin anahtarını
  // yineleyen bir name alanı.
  assert.strictEqual(attachedProblem((c => { c[ENTRY].name = ENTRY; return c; })(copy()), want), null);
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
    // Bağlantı klasör sayılmaz (izlenmez); sondaki bölü de bağlantıyı izletmez.
    const link = path.join(d, 'link'); fs.symlinkSync(open, link);
    assert.match(recordDirProblem(link), /not a directory|symbolic link/);
    const good = path.join(d, 'good'); fs.mkdirSync(good, { mode: 0o700 });
    const toGood = path.join(d, 'to-good'); fs.symlinkSync(good, toGood);
    assert.match(String(recordDirProblem(toGood + '/')), /symbolic link/);
    // Yolun bir bileşeni bağlantıysa da reddedilir.
    const via = path.join(d, 'via'); fs.symlinkSync(d, via);
    assert.match(String(recordDirProblem(path.join(via, 'good'))), /symbolic link/);
    assert.strictEqual(recordDirProblem(good + '/'), null);
    // "bağlantı/.." yazımı: yol sadeleştirilince bağlantı görünmez olur, ama çekirdek yolu bağlantının içinden çözer.
    assert.match(String(recordDirProblem(toGood + '/../good')), /"\." or "\.\." component/);
    assert.match(String(recordDirProblem(d + '/./good')), /"\." or "\.\." component/);
  }
});

test('kayıt klasörü: başkasının yeniden adlandırabileceği bir üst klasörün altında olamaz', { skip: !POSIX }, () => {
  const base = tmp();
  // Yapışkan bit olmadan herkese yazılabilir üst klasör: başka bir kullanıcı kayıt klasörünü kendi klasörüyle değiştirebilir.
  const loose = path.join(base, 'loose'); fs.mkdirSync(loose); fs.chmodSync(loose, 0o777);
  const rec = path.join(loose, 'rec'); fs.mkdirSync(rec, { mode: 0o700 });
  assert.match(String(recordDirProblem(rec)), /a parent folder can be changed by other users/);
  // Yapışkan bit varsa (ör. /tmp) başkası bu kullanıcının klasörünü yeniden adlandıramaz.
  fs.chmodSync(loose, 0o1777);
  assert.strictEqual(recordDirProblem(rec), null);
  fs.chmodSync(loose, 0o775);
  assert.match(String(recordDirProblem(rec)), /a parent folder can be changed by other users/);
  fs.chmodSync(loose, 0o755);
  assert.strictEqual(recordDirProblem(rec), null);
});

test('kayıt: klasör doğrulandıktan sonra başka bir klasörle değiştirilmişse okunmaz', () => {
  const base = tmp();
  const rec = path.join(base, 'rec'); fs.mkdirSync(rec, { mode: 0o700 });
  fs.writeFileSync(path.join(rec, 'id-1.jsonl'), sample());
  const state = recordDirState(rec);
  assert.strictEqual(state.problem, undefined);
  assert.strictEqual(readRecord(rec, { id: 'id-1', name: 'mev-aa-1', dirState: state }).found, true);
  fs.renameSync(rec, path.join(base, 'old'));
  fs.mkdirSync(rec, { mode: 0o700 });
  fs.writeFileSync(path.join(rec, 'id-1.jsonl'), sample());
  assert.deepStrictEqual(readRecord(rec, { id: 'id-1', name: 'mev-aa-1', dirState: state }), { found: false, problem: 'folder_changed' });
  if (POSIX) {
    fs.chmodSync(rec, 0o755);
    assert.deepStrictEqual(readRecord(rec, { id: 'id-1', name: 'mev-aa-1', dirState: recordDirState(path.join(base, 'old')) }), { found: false, problem: 'folder_changed' });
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

test('kayıt: karar verilmeden biten isteğin "reddedilecek" işareti de sayılır', () => {
  const d = tmp();
  const text = line({ kind: 'request', request_id: 'r1', sandbox: 'mev-aa-1', route: 'responses', decision: 'allow' })
    + line({ kind: 'request_end', request_id: 'r2', sandbox: 'mev-aa-1', route: 'responses', reason: 'stream_end', would_deny: 'query_not_allowed' })
    + line({ kind: 'request_end', request_id: 'r3', sandbox: 'mev-aa-1', route: 'responses', reason: 'downstream_disconnect' });
  fs.writeFileSync(path.join(d, 'id-1.jsonl'), text);
  const r = readRecord(d, { id: 'id-1', name: 'mev-aa-1', modelRoutes: ['responses'] });
  // Biten istekler "total" içinde değildir (kararları yoktur); işaretleri ve nedenleri sayılır ki tek bir sayı
  // ("wouldDeny") kuralın hiçbir isteği işaretlemediğini söyleyebilsin.
  assert.deepStrictEqual([r.requests, r.requestEnds], [{ total: 1, allowed: 1, denied: 0, wouldDeny: 1, reasons: { query_not_allowed: 1 } }, 2]);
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
  // 42 ayrı neden: ilk 32'si adıyla, kalan 10'u '(other)' altında sayılır (hiçbir satır sayısız kalmaz).
  assert.deepStrictEqual([r.requests.denied, Object.keys(r.requests.reasons).length, r.requests.reasons['(invalid)'], r.requests.reasons.constructor, r.requests.reasons['(other)']], [42, 33, 1, 1, 10]);
  assert.strictEqual(Object.values(r.requests.reasons).reduce((a, b) => a + b, 0), 42);
  assert.strictEqual(Object.getPrototypeOf(r.requests.reasons), Object.prototype);
  // Kısaltılınca aynı görünen iki model tek girdidir; liste 16 girdiyle sınırlıdır.
  assert.strictEqual(r.responses.models.length, 16);
  assert.strictEqual(r.responses.models.filter(m => m.startsWith('mmm')).length, 1);
  assert.ok(r.responses.models.every(m => m.length <= 80));
});

test('kayıt: kimliği boş ya da yinelenen istekler tek istek sayılmaz', () => {
  const d = tmp();
  // Kimlik gelmezse servis boş metin yazar: üç geçirilmiş model isteği, biri yanıtlı.
  let text = '';
  for (let i = 0; i < 3; i++) text += line({ kind: 'request', request_id: '', route: 'responses', decision: 'allow' });
  text += line({ kind: 'response', request_id: '', route: 'responses', end: 'complete' });
  // Aynı kimliği taşıyan iki istek, bir yanıt; yan yolun yanıtı model isteğini yanıtlamış saymaz.
  text += line({ kind: 'request', request_id: 'same', route: 'responses', decision: 'allow' }) + line({ kind: 'request', request_id: 'same', route: 'responses', decision: 'allow' });
  text += line({ kind: 'response', request_id: 'same', route: 'responses', end: 'complete' });
  text += line({ kind: 'request', request_id: 'm1', route: 'responses', decision: 'allow' }) + line({ kind: 'response', request_id: 'm1', route: 'models', end: 'not_inspected' });
  fs.writeFileSync(path.join(d, 'id-1.jsonl'), text);
  const r = readRecord(d, { id: 'id-1', name: 'mev-aa-1', modelRoutes: ['responses'] });
  // Boş kimlikli üç isteğin hiçbiri bir yanıtla eşleştirilemez; "same" çiftinden biri ve m1 yanıtsızdır.
  assert.deepStrictEqual(r.modelRequests, { admitted: 6, unanswered: 5 });
});

test('kayıt: sınırı aşan liste ve toplam işaretlenir; beklenmeyen türde alan okuyucuyu düşürmez', () => {
  const d = tmp();
  let text = '';
  for (let i = 0; i < 17; i++) text += line({ kind: 'response', request_id: 'r' + i, end: 'complete', fields: { models: ['model-' + String(i).padStart(2, '0')], usage: { input_tokens: i === 0 ? Number.MAX_SAFE_INTEGER : 2 } } });
  for (let i = 0; i < 40; i++) text += line({ kind: 'request', request_id: 'q' + i, decision: 'deny', reason: 'neden-' + i });
  text += line({ kind: 'request', request_id: 'x', decision: 'deny', reason: { a: 1 } }) + line({ kind: 'response', request_id: 7, end: ['x'], fields: 'metin' });
  fs.writeFileSync(path.join(d, 'id-1.jsonl'), text);
  // Metin olmayan bir neden ya da bitiş türü metne çevrilip anahtar yapılmaz ("[object Object]" gibi): "(invalid)" sayılır.
  fs.writeFileSync(path.join(d, 'id-3.jsonl'), line({ kind: 'request', request_id: 'x', decision: 'deny', reason: { a: 1 } }) + line({ kind: 'request', request_id: 'y', decision: 'deny', reason: 7 }) +
    line({ kind: 'response', request_id: 'x', end: ['x'] }) + line({ kind: 'response', request_id: 'y' }));
  const odd = readRecord(d, { id: 'id-3', name: 'mev-aa-1' });
  assert.deepStrictEqual([odd.requests.reasons, odd.responses.byEnd], [{ '(invalid)': 2 }, { '(invalid)': 1, '(none)': 1 }]);
  const r = readRecord(d, { id: 'id-1', name: 'mev-aa-1' });
  assert.deepStrictEqual([r.responses.models.length, r.responses.modelsTruncated], [16, true]);
  // Güvenli tamsayı aralığını aşan toplam yanlış bir sayı olarak yazılmaz.
  assert.deepStrictEqual([r.responses.usage.input_tokens, r.responses.usageInexact], [undefined, true]);
  assert.deepStrictEqual([r.requests.denied, Object.keys(r.requests.reasons).length, r.requests.reasons['(other)']], [41, 33, 9]);
  // İşaret yokken alanlar da yoktur.
  fs.writeFileSync(path.join(d, 'id-2.jsonl'), sample());
  const plain = readRecord(d, { id: 'id-2', name: 'mev-aa-1' });
  assert.ok(!('modelsTruncated' in plain.responses) && !('usageInexact' in plain.responses));
});

test('kayıt: servisin özet adla yazdığı dosya ve sandbox adı taşımayan ilk satır', () => {
  const d = tmp();
  // Güvenli karakterler taşımayan kimlik için servis dosyayı kimliğin özetiyle adlandırır (guard/record.cjs).
  const odd = 'sandbox/7 x';
  fs.writeFileSync(path.join(d, 'id-' + crypto.createHash('sha256').update(odd).digest('hex').slice(0, 32) + '.jsonl'), sample());
  assert.deepStrictEqual([readRecord(d, { id: odd, name: 'mev-yok-1' }).locatedBy, readRecord(d, { id: odd, name: 'mev-yok-1' }).requests.total], ['id', 6]);
  // Adla aramada ilk satır sandbox adı taşımıyorsa (eski biçimli bir istek sonu satırı) adı taşıyan ilk satıra bakılır.
  const e = tmp();
  fs.writeFileSync(path.join(e, 'x-1.jsonl'), '{"t":"2026-12-27T00:00:00.000Z","kind":"request_end","request_id":"r0","reason":"downstream_disconnect"}\n' + sample());
  const r = readRecord(e, { id: 'id-yok', name: 'mev-aa-1' });
  assert.deepStrictEqual([r.found, r.locatedBy, r.requestEnds], [true, 'name', 2]);
});

test('kayıt: birden çok adı olan dosya okunmaz', { skip: !POSIX }, () => {
  const d = tmp();
  const outside = path.join(tmp(), 'disarda.jsonl');
  fs.writeFileSync(outside, sample());
  fs.linkSync(outside, path.join(d, 'id-1.jsonl'));
  assert.strictEqual(readRecord(d, { id: 'id-1', name: 'mev-aa-1' }).found, false);
});

test('kayıt: bağlantı izlenmez', { skip: !POSIX }, () => {
  const d = tmp();
  const outside = path.join(tmp(), 'disarda.jsonl');
  fs.writeFileSync(outside, sample());
  fs.symlinkSync(outside, path.join(d, 'id-1.jsonl'));
  // Kimlikten türeyen ad bir bağlantıysa dosya sayılmaz; adla aramada da bağlantının hedefi okunmaz.
  assert.deepStrictEqual(readRecord(d, { id: 'id-1', name: 'mev-aa-1' }), { found: false, problem: 'not_found' });
});

// --- Depodaki kural dosyaları (guard/rules/) ---
const { compile, requestHead, requestBody, headerObserved, LIMITS } = require('./guard/rules.cjs');
const RULES_DIR = path.join(__dirname, 'guard', 'rules');
// 2026-12-27 gözlem koşusunda (Codex CLI 0.172.0, tek görev) görülen isteklerin biçimi: hedef, sorgu, başlık adları ve
// bildirilen gövde boyutu. Değerler uydurmadır; gövdeler ve başlık değerleri o kayıtta yoktur.
const SEEN_CODEX = [
  { id: 'codex-models', method: 'GET', host: 'chatgpt.com', path: '/backend-api/codex/models', query: 'client_version=0.172.0', declared: 0,
    names: ['accept', 'accept-encoding', 'chatgpt-account-id', 'originator', 'user-agent', 'version'] },
  { id: 'wham-accounts-check', method: 'GET', host: 'chatgpt.com', path: '/backend-api/wham/accounts/check', query: '', declared: 0,
    names: ['accept', 'accept-encoding', 'chatgpt-account-id', 'user-agent'] },
  { id: 'wham-settings-user', method: 'GET', host: 'chatgpt.com', path: '/backend-api/wham/settings/user', query: '', declared: 0,
    names: ['accept', 'accept-encoding', 'cache-control', 'chatgpt-account-id', 'user-agent'] },
  { id: 'codex-analytics', method: 'POST', host: 'chatgpt.com', path: '/backend-api/codex/analytics-events/events', query: '', declared: 671,
    names: ['accept', 'accept-encoding', 'chatgpt-account-id', 'content-type', 'originator', 'user-agent'] },
  { id: 'otlp-metrics', method: 'POST', host: 'ab.chatgpt.com', path: '/otlp/v1/metrics', query: '', declared: 13717, encoded: true,
    names: ['accept', 'accept-encoding', 'content-encoding', 'content-type', 'statsig-api-key', 'user-agent'] },
  { id: 'codex-responses', method: 'POST', host: 'chatgpt.com', path: '/backend-api/codex/responses', query: '', declared: 68553,
    names: ['accept', 'accept-encoding', 'chatgpt-account-id', 'content-type', 'originator', 'session-id', 'thread-id', 'user-agent', 'version', 'x-client-request-id',
      'x-codex-beta-features', 'x-codex-routing-hint', 'x-codex-turn-metadata', 'x-codex-window-id', 'x-openai-internal-codex-responses-lite'] }];
const seenHead = q => ({ host: q.host, method: q.method, path: q.path, query: q.query, declared: q.declared, headers: q.names.map(name => ({ name, value: 'v-' + name })),
  // Gövdesiz istekte OpenShell "bodyless" bildirir; sıkıştırılmış gövdede hiçbir biçim sunmaz.
  modes: q.declared && !q.encoded ? ['whole', 'duplex'] : [], unavailable: q.declared ? (q.encoded ? ['encoded'] : []) : ['bodyless', 'bodyless'] });
// O koşunun model isteğinde görülen üst düzey yollar; `input` öğelerinin biçimi Codex CLI 0.172.0 kaynağındandır
// (protocol/src/models.rs ResponseItem::AdditionalTools, tools/src/tool_spec.rs). Değerler uydurmadır.
const seenBody = (over = {}) => ({ model: 'gpt-fake', stream: true, store: false, tool_choice: 'auto', parallel_tool_calls: true, prompt_cache_key: 'k',
  reasoning: { effort: 'low', context: 'c' }, text: { verbosity: 'low' }, include: ['reasoning.encrypted_content'], access_programs: { cyber: 'standard' },
  client_metadata: { guardian_credits_requested: 'false', mcp_attribution: 'a', root_turn_id: 'r', session_id: 's', thread_id: 't', turn_id: 'u',
    'x-codex-installation-id': 'i', 'x-codex-turn-metadata': 'm', 'x-codex-window-id': 'w' },
  input: [{ type: 'additional_tools', role: 'developer', tools: [{ type: 'namespace', name: 'functions', tools: [{ type: 'function', name: 'shell' }, { type: 'custom', name: 'apply_patch' }] }] },
    { type: 'message', role: 'user' }], ...over });

test('depodaki kural dosyaları geçerlidir ve hepsi kayıt kipindedir; adı taslak ya da kayıt dosyası olan dosya başka kipte yüklenmez', () => {
  const files = fs.readdirSync(RULES_DIR).filter(n => n.endsWith('.json')).sort();
  // Depoda reddetme kipinde bir kural dosyası yoktur: Codex kural adayı, araç tanımlarını sınayamadığı sürece yalnızca
  // kayıt kipinde durur (guard/rules/README.md).
  assert.deepStrictEqual(files, ['claude-gozlem.json', 'codex-0.172.0-kayit.json', 'codex-gozlem.json']);
  for (const n of files) {
    const r = loadRules(path.join(RULES_DIR, n), run);
    assert.ok(r.modelRoutes.length > 0, n);
    // Adı "gozlem" ile biten dosya bir taslaktır: hiçbir isteği reddetmez ve ölçüm kuralı olarak kullanılmaz. Adı "kayit"
    // ile biten dosya kayıt kipinde tutulan bir kural dosyasıdır; o da reddetmez.
    assert.ok(/-(gozlem|kayit)\.json$/.test(n), n);
    assert.strictEqual(r.mode, 'record', n);
    // Depodaki her kural yalnızca sağlayıcı profilinin açtığı makineleri adlandırır.
    const profile = n.startsWith('claude') ? 'claude-eval.yaml' : 'codex-eval.yaml';
    const opened = [...fs.readFileSync(path.join(__dirname, 'openshell', profile), 'utf8').matchAll(/^\s*- host: (\S+)\s*$/gm)].map(m => m[1]);
    assert.ok(opened.length > 0 && r.hosts.every(h => opened.includes(h)), n);
  }
  // Kipi değiştirilmiş bir taslak yüklenmez (okuyucu dosyanın adına bakar); aynı içerik başka adla okuyucunun olağan
  // şartlarına tabidir.
  const dir = tmp();
  const flipped = JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(RULES_DIR, 'claude-gozlem.json'), 'utf8')), mode: 'enforce' });
  fs.writeFileSync(path.join(dir, 'deneme-gozlem.json'), flipped);
  fs.writeFileSync(path.join(dir, 'deneme.json'), flipped);
  assert.throws(() => loadRules(path.join(dir, 'deneme-gozlem.json'), run), /observation draft and must be in record mode/);
  assert.strictEqual(loadRules(path.join(dir, 'deneme.json'), run).mode, 'enforce');
  // Ad denetimi yolun yazımıyla atlatılamaz: okuyucu yalnızca dize yol kabul eder (bir file: URL nesnesinin sorgusu
  // dosya adını değiştirmeden ad denetimini şaşırtırdı) ve adın büyük-küçük harfine bakmaz.
  assert.throws(() => loadRules(new URL(require('node:url').pathToFileURL(path.join(dir, 'deneme-gozlem.json')).href + '?x'), run), /must be a string/);
  assert.throws(() => loadRules(Buffer.from(path.join(dir, 'deneme-gozlem.json')), run), /must be a string/);
  fs.writeFileSync(path.join(dir, 'deneme-GOZLEM.JSON'), flipped);
  assert.throws(() => loadRules(path.join(dir, 'deneme-GOZLEM.JSON'), run), /observation draft and must be in record mode/);
  // Kayıt kipinde tutulan kural dosyası da adıyla bağlıdır: reddeden kipe çevrilmişse o adla yüklenmez.
  fs.writeFileSync(path.join(dir, 'deneme-kayit.json'), flipped);
  fs.writeFileSync(path.join(dir, 'deneme-KAYIT.json'), flipped);
  assert.throws(() => loadRules(path.join(dir, 'deneme-kayit.json'), run), /record-mode rule file and must be in record mode/);
  assert.throws(() => loadRules(path.join(dir, 'deneme-KAYIT.json'), run), /record-mode rule file and must be in record mode/);
  fs.writeFileSync(path.join(dir, 'kayit-kipinde-kayit.json'), JSON.stringify({ ...JSON.parse(flipped), mode: 'record' }));
  assert.strictEqual(loadRules(path.join(dir, 'kayit-kipinde-kayit.json'), run).mode, 'record');
  assert.deepStrictEqual(loadRules(path.join(RULES_DIR, 'codex-gozlem.json'), run).hosts, ['ab.chatgpt.com', 'chatgpt.com']);
  assert.deepStrictEqual(loadRules(path.join(RULES_DIR, 'claude-gozlem.json'), run).hosts, ['api.anthropic.com']);
  for (const [n, profile] of [['codex-gozlem.json', 'codex-eval.yaml'], ['claude-gozlem.json', 'claude-eval.yaml']]) {
    const r = loadRules(path.join(RULES_DIR, n), run);
    // Gözlem taslağında içine bakılmayan bölüm yoktur: gövdenin bütün yolları kayda girsin.
    for (const route of r.spec.routes) assert.ok(!(route.body && route.body.opaque), n + ' ' + route.id);
    // Kimlik taşıyan alan ve başlıklar gözlenmez (hesap, oturum, kurulum, kullanıcı kimlikleri).
    const observed = r.spec.routes.flatMap(route => [...((route.headers || {}).observe || []), ...((route.body || {}).observe || [])]);
    assert.deepStrictEqual(observed.filter(x => /account|session|thread|installation|window|request-id|turn|cache_key|user_id|key$/.test(x)), [], n);
    // Taslak yalnızca sağlayıcı profilinin açtığı makineleri adlandırır; çalıştırıcı başka bir makineyi adlandıran kuralı reddeder.
    const opened = [...fs.readFileSync(path.join(__dirname, 'openshell', profile), 'utf8').matchAll(/^\s*- host: (\S+)\s*$/gm)].map(m => m[1]);
    assert.ok(opened.length > 0 && r.hosts.every(h => opened.includes(h)), n);
  }
});

test('Claude gözlem taslağı: profilin açtığı dört yol tanımlıdır; ayarlar, araç türleri ve blok türleri gözlenir', () => {
  const r = compile(loadRules(path.join(RULES_DIR, 'claude-gozlem.json'), run).spec);
  const head = (method, p, over = {}) => ({ host: 'api.anthropic.com', method, path: p, query: '', declared: method === 'POST' ? 100 : 0,
    headers: ['accept', 'anthropic-beta', 'anthropic-version', 'content-type', 'user-agent', 'x-app'].map(name => ({ name, value: 'v-' + name })),
    modes: method === 'POST' ? ['whole', 'duplex'] : [], unavailable: method === 'POST' ? [] : ['bodyless', 'bodyless'], ...over });
  const verdict = h => { const v = requestHead(r, h); return [v.route && v.route.id, v.next, v.reason]; };
  // Sağlayıcı profilinin (claude-eval.yaml) izin verdiği dört yol.
  const profile = fs.readFileSync(path.join(__dirname, 'openshell', 'claude-eval.yaml'), 'utf8');
  const allowed = [...profile.matchAll(/method: (\S+)\s+path: (\S+)/g)].map(m => [m[1], m[2]]);
  assert.deepStrictEqual(allowed, [['POST', '/v1/messages'], ['POST', '/v1/messages/count_tokens'], ['GET', '/api/claude_code/settings'], ['GET', '/api/claude_code/policy_limits']]);
  for (const [method, p] of allowed) assert.notStrictEqual(requestHead(r, head(method, p)).route, null, p);
  assert.deepStrictEqual(verdict(head('POST', '/v1/messages')), ['claude-messages', 'whole', undefined]);
  assert.deepStrictEqual(verdict(head('POST', '/v1/messages', { query: 'beta=true' })), ['claude-messages', 'whole', undefined]);
  assert.deepStrictEqual(verdict(head('GET', '/api/claude_code/settings')), ['claude-code-settings', 'continue', undefined]);
  // Yan yollar da başlık kuralını taşır: beklenmeyen ad işaretlenir, özellik başlığının değeri orada da gözlenir.
  for (const [method, p] of allowed) {
    const h = head(method, p);
    h.headers.push({ name: 'x-unexpected', value: '1' });
    const v = requestHead(r, h);
    assert.deepStrictEqual([v.reason, v.detail], ['header_not_allowed', 'x-unexpected'], p);
    assert.deepStrictEqual(headerObserved(v.route, h.headers).observed['anthropic-beta'], ['v-anthropic-beta'], p);
  }
  // Belirteç sayma isteği gövde taşır: taslakta gövdesiz tanımlı yan yoldur ve kayıtta bununla işaretlenir.
  assert.deepStrictEqual(verdict(head('POST', '/v1/messages/count_tokens')), ['claude-count-tokens', 'deny', 'body_not_allowed']);
  // Görülmeyen yol, sorgu ve başlık adı işaretlenir.
  assert.strictEqual(requestHead(r, head('POST', '/v1/messages/batches')).reason, 'route_not_allowed');
  assert.strictEqual(requestHead(r, head('POST', '/v1/messages', { query: 'beta=false' })).reason, 'query_not_allowed');
  const extra = head('POST', '/v1/messages');
  extra.headers.push({ name: 'x-stainless-lang', value: 'js' });
  assert.deepStrictEqual([requestHead(r, extra).reason, requestHead(r, extra).detail], ['header_not_allowed', 'x-stainless-lang']);
  // Özellik açan başlığın değeri gözlenir.
  const route = r.byTarget.get('api.anthropic.com POST /v1/messages');
  assert.deepStrictEqual(headerObserved(route, extra.headers).observed['anthropic-beta'], ['v-anthropic-beta']);

  // 2026-12-27 denemelerinde görülen gövde alanları (model, output_config.effort, tools, thinking, max_tokens) ve
  // Messages API'nin açık alanlarıyla bir örnek; değerler uydurmadır.
  const body = (over = {}) => ({ model: 'gpt-fake', max_tokens: 32000, stream: true, thinking: { type: 'adaptive' }, output_config: { effort: 'low' },
    tools: [{ name: 'Bash' }, { name: 'Read' }], messages: [{ role: 'user', content: [{ type: 'text' }] }], ...over });
  const ok = requestBody(r, route, Buffer.from(JSON.stringify(body())));
  assert.deepStrictEqual([ok.reason, ok.observed.model, ok.observed['output_config.effort'], ok.observed['thinking.type'], ok.observed['tools[].name'], ok.observed['tools[].type']],
    [null, ['gpt-fake'], ['low'], ['adaptive'], ['Bash', 'Read'], undefined]);
  // Başka model ya da efor kuralın kararında görünür; efor alanı hiç yoksa da.
  assert.strictEqual(requestBody(r, route, Buffer.from(JSON.stringify(body({ model: 'gpt-other' })))).reason, 'value_not_allowed');
  assert.strictEqual(requestBody(r, route, Buffer.from(JSON.stringify(body({ output_config: { effort: 'high' } })))).reason, 'value_not_allowed');
  assert.strictEqual(requestBody(r, route, Buffer.from(JSON.stringify(body({ output_config: undefined })))).reason, 'field_missing');
  // Sağlayıcıda çalışan araç (web araması), uzak araç sunucusu ve sağlayıcı aracının çağrı bloğu kayıtta görünür.
  const hosted = requestBody(r, route, Buffer.from(JSON.stringify(body({ tools: [{ type: 'web_search_20250305', name: 'web_search' }], mcp_servers: [{ type: 'url', name: 'x', url: 'https://mcp.example.test' }],
    messages: [{ role: 'assistant', content: [{ type: 'server_tool_use' }] }] }))));
  assert.deepStrictEqual([hosted.observed['tools[].type'], hosted.observed['mcp_servers[].name'], hosted.observed['messages[].content[].type']],
    [['web_search_20250305'], ['x'], ['server_tool_use']]);
  // Uzak araç sunucusunun adresi gözlenmez (adres kimlik bilgisi taşıyabilir); alanın varlığı yol olarak görünür.
  const withUrl = requestBody(r, route, Buffer.from(JSON.stringify(body({ mcp_servers: [{ type: 'url', name: 'x', url: 'https://u:GIZLIPAROLA@mcp.example.test/?token=GIZLIBELIRTEC' }] }))));
  assert.ok(!JSON.stringify(withUrl.observed).includes('GIZLI') && !withUrl.paths.join(' ').includes('GIZLI'));
  assert.ok(withUrl.paths.includes('mcp_servers[].url'));
  // Mesaj ve sistem metni, kullanıcı kimliği gözlenmez; alan yolları kayda girer.
  const text = requestBody(r, route, Buffer.from(JSON.stringify(body({ system: [{ type: 'text', text: 'gizli sistem metni' }], metadata: { user_id: 'kimlik' },
    messages: [{ role: 'user', content: [{ type: 'text', text: 'gizli görev metni' }] }] }))));
  assert.ok(!JSON.stringify(text.observed).includes('gizli') && !JSON.stringify(text.observed).includes('kimlik'));
  assert.ok(text.paths.includes('messages[].content[].text') && text.paths.includes('system[].text'));
  // Kayıttaki işaret tek bir uyuşmazlığı taşır: mesaj metni taşıyan gerçek bir istekte hiç gönderilmeyen efor
  // işarette görünmez (listede olmayan alan öne geçer); gözlenen değerlerde o anahtarın yokluğundan okunur.
  const real = requestBody(r, route, Buffer.from(JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: 't' }] }], model: 'gpt-fake', max_tokens: 32000 })));
  assert.deepStrictEqual([real.reason, real.detail, Object.hasOwn(real.observed, 'output_config.effort'), real.observed.model], ['field_not_allowed', 'messages[].content[].text', false, ['gpt-fake']]);
  // Bilinen sınır: gözlenen bir alana (araç adı) ya da bir anahtar adına yazılan metin kayda girer, ama sınırlıdır.
  const stuffed = requestBody(r, route, Buffer.from(JSON.stringify(body({ tools: [{ name: 'M'.repeat(5000) }], messages: [{ role: 'user', content: [{ type: 'text', ['K'.repeat(5000)]: 1 }] }] }))));
  assert.deepStrictEqual(stuffed.observed['tools[].name'].map(v => v.length), [LIMITS.value]);
  assert.ok(stuffed.paths.every(p => p.length <= LIMITS.pathText));
});

// 2026-12-28 gözlem koşusunun (Codex CLI 0.172.0, tek görev, dört model isteği) kaydındaki yaprak gövde yolları: yalnızca
// alan adları, değer ve kimlik yok; dört isteğin yollarının birleşimidir. Kayıtta bir giriş 120 karakterlik eski sınırda
// kesilmişti ve aslı kayıtta yoktur; burada, komşu alanın biçimine bakılarak tamamlanmış haliyle durur (sonu
// `.description.description`, 121 karakter). Bu bir çıkarımdır: kesilen giriş başka ya da birden çok yolu karşılıyor olabilir.
const TOOL = 'input[].tools[].tools[]';
const PARAMS = TOOL + '.parameters';
const QUESTION = PARAMS + '.properties.questions.items';
const OPTION = QUESTION + '.properties.options.items';
const described = (prefix, names) => names.flatMap(n => [`${prefix}.properties.${n}.description`, `${prefix}.properties.${n}.type`]);
const SEEN_CODEX_PATHS = [
  'model', 'stream', 'store', 'tool_choice', 'parallel_tool_calls', 'prompt_cache_key', 'reasoning.effort', 'reasoning.context', 'text.verbosity', 'include[]',
  'access_programs.cyber',
  ...['guardian_credits_requested', 'mcp_attribution', 'root_turn_id', 'session_id', 'thread_id', 'turn_id', 'x-codex-installation-id', 'x-codex-turn-metadata',
    'x-codex-window-id'].map(k => 'client_metadata.' + k),
  ...['type', 'role', 'id', 'call_id', 'name', 'input', 'phase', 'status', 'reasoning.effort', 'content[].type', 'content[].text', 'content[].annotations',
    'content[].logprobs', 'output[].type', 'output[].text', 'tools[].type', 'tools[].name', 'tools[].description'].map(k => 'input[].' + k),
  ...['content_item_kinds[]', 'content_item_metadata[].provenance.hook', 'content_item_metadata[].provenance.namespace', 'content_item_metadata[].provenance.type',
    'create_time', 'turn_id'].map(k => 'input[].internal_chat_message_metadata_passthrough.' + k),
  ...['type', 'name', 'description', 'strict', 'format.type', 'format.syntax', 'format.definition'].map(k => TOOL + '.' + k),
  PARAMS + '.type', PARAMS + '.additionalProperties', PARAMS + '.required[]', PARAMS + '.properties.message.encrypted',
  ...described(PARAMS, ['cell_id', 'duration_ms', 'fork_turns', 'max_tokens', 'message', 'model', 'path_prefix', 'reasoning_effort', 'target', 'task_name', 'terminate',
    'timeout_ms', 'yield_time_ms']),
  PARAMS + '.properties.questions.description', PARAMS + '.properties.questions.type', PARAMS + '.properties.questions.minItems',
  QUESTION + '.type', QUESTION + '.additionalProperties', QUESTION + '.required[]',
  ...described(QUESTION, ['header', 'id', 'question', 'title']),
  QUESTION + '.properties.options.description', QUESTION + '.properties.options.type', QUESTION + '.properties.options.minItems',
  OPTION + '.type', OPTION + '.additionalProperties', OPTION + '.required[]',
  ...described(OPTION, ['description', 'label'])];
// O koşuda taslağın listelemediği alanlar: konuşma içeriği, araç çağrıları ve araç tanımlarının açıklama ve şemaları.
// Hiçbiri ayar taşımaz; kalıcı kuralda tek tek listelenir ya da gerekçesiyle içine bakılmayan bölüm olur.
const CODEX_CONTENT = ['input[].id', 'input[].call_id', 'input[].name', 'input[].input', 'input[].phase', 'input[].status', 'input[].content', 'input[].output',
  'input[].internal_chat_message_metadata_passthrough', 'input[].tools[].description', TOOL + '.description', TOOL + '.strict', TOOL + '.format', PARAMS];
// Yaprak yollarından gövde kurar: 'a.b[].c' -> { a: { b: [{ c: değer }] } }.
const bodyFromPaths = (paths, value) => {
  const root = {};
  for (const p of paths) {
    let node = root;
    const parts = p.split('.');
    parts.forEach((part, i) => {
      const list = part.endsWith('[]');
      const key = list ? part.slice(0, -2) : part;
      const last = i === parts.length - 1;
      if (!Object.hasOwn(node, key)) node[key] = last ? (list ? [value(p)] : value(p)) : (list ? [{}] : {});
      if (!last) node = list ? node[key][0] : node[key];
    });
  }
  return root;
};
// Sabitlenen iki alan koşunun değerini taşır; `mcp_attribution` o koşudaki gibi tırnak içeren bir JSON metnidir (kayıtta
// tırnakları değiştirilmiş hali vardı; aslı ondan çıkarılmıştır).
const seenValue = p => ({ model: 'gpt-fake', 'reasoning.effort': 'low', 'input[].reasoning.effort': 'low', 'client_metadata.mcp_attribution': '{"status":"none"}' })[p] || 'v';

test('Codex gözlem taslağı: 2026-12-28 koşusunda görülen alan adlarından kurulan model isteği kesilme işareti almadan kayda girer', () => {
  const r = compile(loadRules(path.join(RULES_DIR, 'codex-gozlem.json'), run).spec);
  const route = r.byTarget.get('chatgpt.com POST /backend-api/codex/responses');
  assert.deepStrictEqual([SEEN_CODEX_PATHS.length, new Set(SEEN_CODEX_PATHS).size, Math.max(...SEEN_CODEX_PATHS.map(p => p.length))], [105, 105, 121]);
  // Baş: ilk model isteğinden sonra gelen başlık da tanımlıdır; değeri kayda girmez (bir durum belirteci olabilir).
  const model = SEEN_CODEX[5];
  const later = seenHead({ ...model, names: [...model.names, 'x-codex-turn-state'] });
  assert.deepStrictEqual([requestHead(r, later).next, requestHead(r, later).reason], ['whole', undefined]);
  assert.ok(!Object.hasOwn(headerObserved(route, later.headers).observed, 'x-codex-turn-state'));
  // Gövde: görülen her yol kayda aslıyla girer; ne yol listesi ne de gözlenen değerler kesilme işareti taşır.
  const out = requestBody(r, route, Buffer.from(JSON.stringify(bodyFromPaths(SEEN_CODEX_PATHS, seenValue))));
  assert.deepStrictEqual(SEEN_CODEX_PATHS.filter(p => !out.paths.includes(p)), []);
  assert.deepStrictEqual([out.pathsTruncated, out.observedTruncated], [false, undefined]);
  // Girdi öğesindeki düşünme ayarı (`configuration_update` öğesi) tanımlıdır ve değeri gözlenir.
  assert.deepStrictEqual([out.observed['input[].reasoning.effort'], out.observed['reasoning.effort'], out.observed.model], [['low'], ['low'], ['gpt-fake']]);
  // Girdi öğesindeki ayar sabitlenmemiştir (değeri henüz hiç görülmedi): koşunun eforundan başka bir değer kuralın
  // kararını değiştirmez ve kayda girer.
  const other = requestBody(r, route, Buffer.from(JSON.stringify(seenBody({ input: [{ type: 'configuration_update', reasoning: { effort: 'high' } }] }))));
  assert.deepStrictEqual([other.reason, other.observed['input[].reasoning.effort'], other.observed['reasoning.effort']], [null, ['high'], ['low']]);
  // Tırnak içeren değer kayda aslıyla yazılamaz (her satırı işaretlerdi): yolu kayda girer, değeri gözlenmez.
  assert.ok(out.paths.includes('client_metadata.mcp_attribution') && !Object.hasOwn(out.observed, 'client_metadata.mcp_attribution'));
  // Taslağın listelemediği yollar yalnızca içerik alanlarıdır; isteğin işareti de onlardan biridir.
  const unlisted = out.paths.filter(p => !route.body.allowed.has(p));
  assert.deepStrictEqual(unlisted.filter(p => !CODEX_CONTENT.some(c => p === c || p.startsWith(c + '.') || p.startsWith(c + '[]'))), []);
  assert.strictEqual(out.reason, 'field_not_allowed');
  assert.ok(unlisted.includes(out.detail), out.detail);
});

test('Codex gözlem taslağı: 2026-12-27 koşusunda görülen her isteğin yolu, sorgusu ve başlık adları tanımlıdır', () => {
  const r = compile(loadRules(path.join(RULES_DIR, 'codex-gozlem.json'), run).spec);
  const got = SEEN_CODEX.map(q => { const h = requestHead(r, seenHead(q)); return [q.id, h.route && h.route.id, h.next, h.reason]; });
  assert.deepStrictEqual(got, [
    ['codex-models', 'codex-models', 'continue', undefined],
    ['wham-accounts-check', 'wham-accounts-check', 'continue', undefined],
    ['wham-settings-user', 'wham-settings-user', 'continue', undefined],
    // Gövde taşıyan yan istekler taslakta gövdesiz tanımlıdır: kayıt, gövde taşıdıklarını bu işaretle gösterir.
    ['codex-analytics', 'codex-analytics', 'deny', 'body_not_allowed'],
    ['otlp-metrics', 'otlp-metrics', 'deny', 'body_not_allowed'],
    ['codex-responses', 'codex-responses', 'whole', undefined]]);
  // Görülmeyen bir yol, sorgu ya da başlık adı taslakta da işaretlenir.
  const model = SEEN_CODEX[5];
  assert.strictEqual(requestHead(r, seenHead({ ...model, path: '/backend-api/codex/alpha/search' })).reason, 'route_not_allowed');
  assert.strictEqual(requestHead(r, seenHead({ ...SEEN_CODEX[0], query: 'client_version=0.180.0' })).reason, 'query_not_allowed');
  assert.strictEqual(requestHead(r, seenHead({ ...model, names: [...model.names, 'x-new-feature'] })).reason, 'header_not_allowed');
  // Gözlenen başlıklar: özellik açan başlıkların değeri kayda girer, kimlik taşıyanlarınki girmez.
  const seen = headerObserved(r.byTarget.get('chatgpt.com POST /backend-api/codex/responses'), seenHead(model).headers).observed;
  assert.deepStrictEqual(Object.keys(seen).sort(), ['accept', 'accept-encoding', 'content-type', 'originator', 'user-agent', 'version', 'x-codex-beta-features',
    'x-codex-routing-hint', 'x-openai-internal-codex-responses-lite']);
});

test('Codex gözlem taslağı: görülen gövde alanları tanımlıdır; araç türleri ve ayarlar gözlenir, kimlikler gözlenmez', () => {
  const r = compile(loadRules(path.join(RULES_DIR, 'codex-gozlem.json'), run).spec);
  const route = r.byTarget.get('chatgpt.com POST /backend-api/codex/responses');
  const ok = requestBody(r, route, Buffer.from(JSON.stringify(seenBody())));
  assert.deepStrictEqual([ok.reason, ok.pathsTruncated, ok.observedTruncated], [null, false, undefined]);
  assert.deepStrictEqual(ok.observed['input[].tools[].type'], ['namespace']);
  assert.deepStrictEqual(ok.observed['input[].tools[].tools[].type'], ['custom', 'function']);
  assert.deepStrictEqual(ok.observed['input[].type'], ['additional_tools', 'message']);
  assert.deepStrictEqual([ok.observed.model, ok.observed['reasoning.effort'], ok.observed['access_programs.cyber']], [['gpt-fake'], ['low'], ['standard']]);
  assert.ok(!Object.keys(ok.observed).some(k => /_id$|installation|window|turn-metadata|cache_key/.test(k)));
  // Başka model ya da efor kuralın kararında görünür.
  assert.deepStrictEqual([requestBody(r, route, Buffer.from(JSON.stringify(seenBody({ model: 'gpt-other' })))).reason,
    requestBody(r, route, Buffer.from(JSON.stringify(seenBody({ reasoning: { effort: 'high', context: 'c' } })))).reason], ['value_not_allowed', 'value_not_allowed']);
  // Arama aracının iki biçimi de kayda girer: sağlayıcıda çalışan araç (üst düzey `tools`, tür `web_search`) ve istemcinin
  // çalıştırdığı araç (`input` içindeki araç öğesinde `web` ad alanı).
  const hosted = requestBody(r, route, Buffer.from(JSON.stringify(seenBody({ tools: [{ type: 'web_search', external_web_access: false }] }))));
  assert.deepStrictEqual(hosted.observed['tools[].type'], ['web_search']);
  assert.ok(hosted.paths.includes('tools[].external_web_access'));
  const lite = requestBody(r, route, Buffer.from(JSON.stringify(seenBody({ input: [{ type: 'additional_tools', role: 'developer', tools: [{ type: 'namespace', name: 'web', tools: [{ type: 'function', name: 'run' }] }] }] }))));
  assert.deepStrictEqual([lite.observed['input[].tools[].name'], lite.observed['input[].tools[].tools[].name']], [['web'], ['run']]);
  // Tanımlı olmayan bir alan işaretlenir ve yolu kayda girer.
  const extra = requestBody(r, route, Buffer.from(JSON.stringify(seenBody({ input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'x' }] }] }))));
  assert.deepStrictEqual([extra.reason, extra.detail], ['field_not_allowed', 'input[].content']);
  assert.ok(extra.paths.includes('input[].content[].text'));
});

// --- Codex CLI 0.172.0 için kural adayı (guard/rules/codex-0.172.0-kayit.json; depoda yalnızca kayıt kipinde) ---
// Günün ikinci 2026-12-28 koşusunun (düzeltilmiş taslakla; üç model isteği) kaydındaki yaprak gövde yolları: önceki
// koşunun yolları ve o koşuda ilk kez görülen iki yol. Kayıt alanların biçimini taşımaz; üç alan kayıtta altında eleman
// yolu olmadan duruyordu ve Codex CLI 0.172.0 kaynağında dizidir (protocol/src/models.rs: ContentItem::OutputText
// annotations ve logprobs, ResponseItem::Reasoning summary); burada boş dizidirler. Kural ilk ikisini dizi olarak yazar
// (yalnızca tek değerli eleman geçer), özetin elemanlarını kaynaktaki biçimiyle (`type`, `text`) listeler. Araç çıktısı
// (`input[].output`) kayıtta içerik dizisi olarak görüldü ve kural onu o biçimiyle listeler; kaynakta düz metin de olabilir
// (FunctionCallOutputBody) ve o biçim reddedilir (bilinen sınır; içine bakılmayan bölüm yoktur).
const CODEX_EMPTY_ARRAYS = ['input[].content[].annotations', 'input[].content[].logprobs'];
const CODEX_SEEN_LEAVES = [...SEEN_CODEX_PATHS, 'input[].encrypted_content', 'input[].summary'];
const CODEX_SUMMARY = ['input[].summary[].text', 'input[].summary[].type'];
const CODEX_RULE_PATHS = [...CODEX_SEEN_LEAVES.filter(p => p !== 'input[].summary')
  .map(p => (CODEX_EMPTY_ARRAYS.includes(p) ? p + '[]' : p)), ...CODEX_SUMMARY];
const CODEX_RULE = 'codex-0.172.0-kayit.json';
// Kuralın sabitlediği alanların koşudaki değerleri (kayıttaki gözlenen değerler; model ve efor testin koşusununkidir).
// `mcp_attribution` kayıtta tırnakları değiştirilmiş haliyle durur; aslı ondan ve kaynaktan çıkarılmıştır.
const CODEX_PINNED = { model: 'gpt-fake', 'reasoning.effort': 'low', 'input[].reasoning.effort': 'low', 'reasoning.context': 'all_turns', 'text.verbosity': 'low',
  stream: true, store: false, tool_choice: 'auto', parallel_tool_calls: false, 'include[]': 'reasoning.encrypted_content', 'access_programs.cyber': 'standard',
  'client_metadata.guardian_credits_requested': 'true', 'client_metadata.mcp_attribution': '{"status":"none"}', 'input[].type': 'message', 'input[].role': 'user',
  'input[].tools[].type': 'namespace', 'input[].tools[].name': 'functions', 'input[].tools[].tools[].type': 'function', 'input[].tools[].tools[].name': 'exec' };
// Kayıtta görülen bütün yaprakları tek bir girdi öğesinde toplayan gövde (özet dizisi boş, araç çıktısı içerik dizisi).
const codexBody = (change = () => {}) => {
  const body = bodyFromPaths(CODEX_SEEN_LEAVES, p => ([...CODEX_EMPTY_ARRAYS, 'input[].summary'].includes(p) ? [] : Object.hasOwn(CODEX_PINNED, p) ? CODEX_PINNED[p] : 'v'));
  change(body);
  return Buffer.from(JSON.stringify(body));
};
// Öğeleri ayrı ayrı taşıyan gövde (2026-12-28 kayıtlarındaki öğe türleriyle; değerler uydurma): ayar öğesi, mesaj, düşünme
// öğesi, araç çağrısı ve çıktısı. Efor yalnızca ayar öğesindedir; öteki öğeler `reasoning` alanı taşımaz.
const codexTurns = (change = () => {}) => {
  const body = { model: 'gpt-fake', stream: true, store: false, tool_choice: 'auto', parallel_tool_calls: false, prompt_cache_key: 'v',
    reasoning: { effort: 'low', context: 'all_turns' }, text: { verbosity: 'low' }, include: ['reasoning.encrypted_content'], access_programs: { cyber: 'standard' },
    client_metadata: { guardian_credits_requested: 'true', mcp_attribution: '{"status":"none"}', turn_id: 'v' },
    input: [
      { type: 'additional_tools', role: 'developer', tools: [{ type: 'namespace', name: 'functions', description: 'v', tools: [{ type: 'custom', name: 'exec', description: 'v',
        format: { type: 'v', syntax: 'v', definition: 'v' } }] }] },
      { type: 'configuration_update', reasoning: { effort: 'low' } },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'v' }] },
      { type: 'reasoning', id: 'v', summary: [], encrypted_content: 'v' },
      { type: 'custom_tool_call', id: 'v', call_id: 'v', name: 'exec', input: 'v', status: 'v' },
      { type: 'custom_tool_call_output', call_id: 'v', output: [{ type: 'input_text', text: 'v' }] },
      { type: 'message', role: 'assistant', phase: 'v', content: [{ type: 'output_text', text: 'v', annotations: [], logprobs: [] }] }] };
  change(body);
  return Buffer.from(JSON.stringify(body));
};
// Model isteğinin başı: adlar 2026-12-27 koşusundaki gibi, özellik ve ayar taşıyan başlıkların değerleri 2026-12-28
// kayıtlarındaki gibi (yönlendirme başlığı testin modeliyle).
const CODEX_HEADER_VALUES = { 'content-type': 'application/json', originator: 'codex_exec', version: '0.172.0', 'x-codex-beta-features': 'remote_compaction_v2',
  'x-codex-routing-hint': 'model=gpt-fake', 'x-openai-internal-codex-responses-lite': 'true' };
const codexHead = (q, values = {}, drop = []) => ({ ...seenHead(q),
  headers: q.names.filter(n => !drop.includes(n)).map(name => ({ name, value: { ...CODEX_HEADER_VALUES, ...values }[name] || 'v-' + name })) });
// Aday depoda kayıt kipindedir. Reddetme kipinde ne karar vereceği, kipi çevrilmiş geçici bir kopya okuyucudan
// (reddetme kipinin şartlarıyla) geçirilerek sınanır; kopya başka bir ad taşır (okuyucu `-kayit.json` adını reddederdi).
const loadCodexRule = (mode = 'enforce') => {
  let file = path.join(RULES_DIR, CODEX_RULE);
  if (mode === 'enforce') {
    file = path.join(tmp(), 'codex-kipi-cevrilmis.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(RULES_DIR, CODEX_RULE), 'utf8')), mode: 'enforce' }));
  }
  const r = compile(loadRules(file, run).spec);
  assert.strictEqual(r.mode, mode);
  return [r, r.byTarget.get('chatgpt.com POST /backend-api/codex/responses')];
};

test('Codex kural adayı: depoda yalnızca kayıt kipindedir; içine bakılmayan bölüm yoktur; sabitler ve zorunlu alanlar', () => {
  const rule = JSON.parse(fs.readFileSync(path.join(RULES_DIR, CODEX_RULE), 'utf8'));
  assert.strictEqual(rule.mode, 'record');
  // Kipi çevrilmiş kopya okuyucunun reddetme kipi şartlarını sağlar (model sabit ve zorunlu); öteki testler onu kullanır.
  assert.strictEqual(loadCodexRule('enforce')[0].mode, 'enforce');
  const model = rule.routes.filter(r => r.kind === 'model');
  assert.deepStrictEqual(model.map(r => [r.id, Object.hasOwn(r.body, 'opaque')]), [['codex-responses', false]]);
  // Listelenen yollar: kayıtta görülen yaprak yollar, boş görülen iki dizi "[]" ile, özet dizisinin elemanları kaynaktaki
  // iki alanla. Fazlası (ör. taslağın yalnızca gözlem için listelediği `service_tier`, `reasoning.summary`, üst düzey
  // `tools`) kuralda yoktur.
  assert.deepStrictEqual([...new Set([...model[0].body.paths, ...Object.keys(model[0].body.pins)])].sort(), [...CODEX_RULE_PATHS].sort());
  assert.strictEqual(new Set(model[0].body.paths).size, model[0].body.paths.length);
  // Sabitler değerleriyle: bir sabitin gevşetilmesi (ör. `stream` için ikinci bir değer) bu testi düşürür. Sabitlenmeyen
  // alanların (araç şemaları ve açıklamaları dahil) değeri sınanmaz; bu, kural dosyalarının README'sinde bilinen sınırdır.
  assert.deepStrictEqual(model[0].body.pins, {
    model: ['${model}'], 'reasoning.effort': ['${effort}'], 'input[].reasoning.effort': ['${effort}'], 'reasoning.context': ['all_turns'], 'text.verbosity': ['low'],
    stream: [true], store: [false], tool_choice: ['auto'], parallel_tool_calls: [false], 'include[]': ['reasoning.encrypted_content'], 'access_programs.cyber': ['standard'],
    'client_metadata.guardian_credits_requested': ['true'], 'client_metadata.mcp_attribution': ['{"status":"none"}'],
    'input[].type': ['additional_tools', 'configuration_update', 'custom_tool_call', 'custom_tool_call_output', 'message', 'reasoning'],
    'input[].role': ['assistant', 'developer', 'user'], 'input[].summary[].type': ['summary_text'],
    'input[].tools[].type': ['namespace'], 'input[].tools[].name': ['clock', 'collaboration', 'functions'], 'input[].tools[].tools[].type': ['custom', 'function'],
    'input[].tools[].tools[].name': ['exec', 'followup_task', 'interrupt_agent', 'list_agents', 'request_user_input', 'request_user_input_async', 'send_message', 'sleep',
      'spawn_agent', 'wait', 'wait_agent'] });
  // İki koşunun yedi model isteğinin hepsinde bulunan ayar alanları zorunludur (dizi altındaki bir yol için "zorunlu",
  // en az bir elemanın o alanı taşıması demektir).
  assert.deepStrictEqual([...model[0].body.require].sort(), ['access_programs.cyber', 'client_metadata.guardian_credits_requested', 'client_metadata.mcp_attribution',
    'include[]', 'input[].reasoning.effort', 'model', 'parallel_tool_calls', 'reasoning.context', 'reasoning.effort', 'store', 'stream', 'text.verbosity', 'tool_choice']);
  // Gözlem listesi: kimlik, serbest metin, açıklama ve dilbilgisi tanımı gözlenmez; kısa araç şeması değerleri gözlenir
  // (sabitlenmeden önce canlı bir koşuda görülmeleri için).
  for (const route of rule.routes) {
    const observed = [...((route.headers || {}).observe || []), ...((route.body || {}).observe || [])];
    assert.deepStrictEqual(observed.filter(x => /account|session|thread|installation|window|request-id|turn[_-](id|metadata|state)|cache_key|user_id|key$|description$|definition$|\.text$|encrypted_content$|input\[\]\.(input|id|call_id)$/.test(x)), [], route.id);
  }
  assert.ok(['input[].tools[].tools[].strict', 'input[].tools[].tools[].parameters.type', 'input[].tools[].tools[].format.syntax', 'input[].name', 'input[].output[].type']
    .every(x => model[0].body.observe.includes(x)));
  // Özellik ve ayar taşıyan başlıklar zorunludur ve değerleri sınırlıdır; yönlendirme başlığı koşunun modelini taşır.
  const h = model[0].headers;
  assert.deepStrictEqual([...h.require].sort(), ['content-type', 'originator', 'version', 'x-codex-beta-features', 'x-codex-routing-hint', 'x-openai-internal-codex-responses-lite']);
  assert.deepStrictEqual([...Object.keys(h.pins), ...Object.keys(h.tokens)].sort(), [...h.require].sort());
  assert.deepStrictEqual(h.pins['x-codex-routing-hint'], ['model=${model}']);
  // Yan yolların hepsi gövdesizdir (kullanıcı kararı 2026-12-28): gövdesi serbest yan yol yoktur.
  assert.deepStrictEqual(rule.routes.filter(r => r.kind === 'side').map(r => [r.id, r.body]), [['codex-models', 'none'], ['wham-accounts-check', 'none'],
    ['wham-settings-user', 'none'], ['codex-analytics', 'none'], ['otlp-metrics', 'none']]);
});

test('Codex kural adayı: kayıttaki alan adlarından kurulan model isteği reddetme kipinde geçer; kayıt kipinde işaretlenmez', () => {
  const [r, route] = loadCodexRule();
  const model = SEEN_CODEX[5];
  for (const head of [codexHead(model), codexHead({ ...model, names: [...model.names, 'x-codex-turn-state'] })]) {
    assert.deepStrictEqual([requestHead(r, head).next, requestHead(r, head).reason], ['whole', undefined]);
  }
  const out = requestBody(r, route, codexBody());
  assert.deepStrictEqual([out.reason, out.detail], [null, '']);
  // Geçen gövde yeniden yazılarak iletilir ve içeriği aynıdır.
  assert.deepStrictEqual(JSON.parse(out.replacement.toString('utf8')), JSON.parse(codexBody().toString('utf8')));
  // Öğeleri ayrı ayrı taşıyan gövde de geçer: efor yalnızca ayar öğesindedir, öteki öğeler onu taşımaz.
  const pass = change => { const o = requestBody(r, route, codexTurns(change)); return [o.reason, o.detail]; };
  assert.deepStrictEqual(pass(), [null, '']);
  // Dolu bir özet dizisi kaynaktaki biçimiyle geçer (kayıtta dizi boştu).
  assert.deepStrictEqual(pass(b => { b.input[3].summary = [{ type: 'summary_text', text: 'v' }]; }), [null, '']);
  // Depodaki dosya (kayıt kipi) aynı isteği işaretlemez ve yollarını kesmeden yazar; tırnak içeren değer gözlenmez.
  const [rec, recRoute] = loadCodexRule('record');
  const seen = requestBody(rec, recRoute, codexBody());
  assert.deepStrictEqual([rec.mode, seen.reason, seen.pathsTruncated, seen.observedTruncated], ['record', null, false, undefined]);
  assert.deepStrictEqual(CODEX_SEEN_LEAVES.filter(p => !seen.paths.includes(p)), []);
  // Araç çıktısının içi de kayda girer: kayıt kipindeki koşu, çıktının hangi alanları taşıdığını ve düz metin olarak gelip
  // gelmediğini gösterebilir (düz metin `would_deny` alır).
  assert.deepStrictEqual(seen.paths.filter(p => p.startsWith('input[].output')), ['input[].output', 'input[].output[]', 'input[].output[].text', 'input[].output[].type']);
  const plain = requestBody(rec, recRoute, codexTurns(b => { b.input[5].output = 'düz metin'; }));
  assert.deepStrictEqual([plain.reason, plain.detail], ['value_not_allowed', 'input[].output']);
  assert.ok(!Object.hasOwn(seen.observed, 'client_metadata.mcp_attribution'));
  assert.deepStrictEqual([seen.observed.model, seen.observed['input[].reasoning.effort'], seen.observed['input[].tools[].tools[].name']], [['gpt-fake'], ['low'], ['exec']]);
  // Bu, kuralın kayıttaki alan adlarıyla tutarlı olduğunu gösterir; değerler uydurmadır ve bütün alanlar tek bir girdi
  // öğesinde toplanmıştır: gerçek isteklerin işaretsiz geçtiğini ancak canlı bir kayıt kipi koşusu gösterir.
});

test('Codex kural adayı (reddetme kipinde): başka model, başka ayar, tanımsız alan, arama aracı ve tanımsız araç reddedilir', () => {
  const [r, route] = loadCodexRule();
  const verdict = change => { const o = requestBody(r, route, codexBody(change)); return [o.reason, o.detail]; };
  const item = b => b.input[0];
  const cases = [
    ['başka model', b => { b.model = 'gpt-other'; }, ['value_not_allowed', 'model']],
    ['başka efor', b => { b.reasoning.effort = 'high'; }, ['value_not_allowed', 'reasoning.effort']],
    ['efor alanı yok', b => { delete b.reasoning.effort; }, ['field_missing', 'reasoning.effort']],
    ['girdi öğesinde başka efor', b => { item(b).reasoning.effort = 'high'; }, ['value_not_allowed', 'input[].reasoning.effort']],
    ['ikinci bir girdi öğesinde başka efor', b => { b.input.push({ type: 'configuration_update', reasoning: { effort: 'xhigh' } }); }, ['value_not_allowed', 'input[].reasoning.effort']],
    ['girdi öğesinde efor yok', b => { delete item(b).reasoning; }, ['field_missing', 'input[].reasoning.effort']],
    ['hizmet katmanı', b => { b.service_tier = 'priority'; }, ['field_not_allowed', 'service_tier']],
    ['düşünme özeti', b => { b.reasoning.summary = 'auto'; }, ['field_not_allowed', 'reasoning.summary']],
    ['başka erişim programı', b => { b.access_programs.cyber = 'daybreak_blue'; }, ['value_not_allowed', 'access_programs.cyber']],
    ['erişim programı yok', b => { delete b.access_programs; }, ['field_missing', 'access_programs.cyber']],
    ['başka bir erişim programı alanı', b => { b.access_programs.bio = 'standard'; }, ['field_not_allowed', 'access_programs.bio']],
    ['saklama açık', b => { b.store = true; }, ['value_not_allowed', 'store']],
    ['başka include', b => { b.include.push('web_search_call.action.sources'); }, ['value_not_allowed', 'include[]']],
    ['başka araç seçimi', b => { b.tool_choice = 'required'; }, ['value_not_allowed', 'tool_choice']],
    ['araç seçimi nesne', b => { b.tool_choice = { type: 'web_search' }; }, ['value_not_allowed', 'tool_choice']],
    ['başka mcp_attribution', b => { b.client_metadata.mcp_attribution = '{"status":"complete"}'; }, ['value_not_allowed', 'client_metadata.mcp_attribution']],
    ['mcp_attribution yok', b => { delete b.client_metadata.mcp_attribution; }, ['field_missing', 'client_metadata.mcp_attribution']],
    ['guardian_credits_requested yok', b => { delete b.client_metadata.guardian_credits_requested; }, ['field_missing', 'client_metadata.guardian_credits_requested']],
    ['başka guardian_credits_requested', b => { b.client_metadata.guardian_credits_requested = 'false'; }, ['value_not_allowed', 'client_metadata.guardian_credits_requested']],
    ['başka söz uzunluğu', b => { b.text.verbosity = 'high'; }, ['value_not_allowed', 'text.verbosity']],
    ['söz uzunluğu yok', b => { delete b.text; }, ['field_missing', 'text.verbosity']],
    ['başka düşünme bağlamı', b => { b.reasoning.context = 'current_turn'; }, ['value_not_allowed', 'reasoning.context']],
    ['akışsız istek', b => { b.stream = false; }, ['value_not_allowed', 'stream']],
    ['akış alanı yok', b => { delete b.stream; }, ['field_missing', 'stream']],
    ['paralel araç çağrısı', b => { b.parallel_tool_calls = true; }, ['value_not_allowed', 'parallel_tool_calls']],
    ['saklama alanı yok', b => { delete b.store; }, ['field_missing', 'store']],
    ['include boş', b => { b.include = []; }, ['field_missing', 'include[]']],
    // Arama aracının iki taşınma biçimi: sağlayıcıda çalışan araç (üst düzey `tools`) ve `web` ad alanı.
    ['üst düzey araç listesi', b => { b.tools = [{ type: 'web_search' }]; }, ['field_not_allowed', 'tools']],
    ['web ad alanı', b => { item(b).tools[0].name = 'web'; }, ['value_not_allowed', 'input[].tools[].name']],
    ['tanımsız araç adı', b => { item(b).tools[0].tools[0].name = 'run'; }, ['value_not_allowed', 'input[].tools[].tools[].name']],
    ['tanımsız araç türü', b => { item(b).tools[0].tools[0].type = 'web_search'; }, ['value_not_allowed', 'input[].tools[].tools[].type']],
    ['ad alanı olmayan araç', b => { item(b).tools[0].type = 'function'; }, ['value_not_allowed', 'input[].tools[].type']],
    ['araç şemasında tanımsız alan', b => { item(b).tools[0].tools[0].parameters.properties.url = { type: 'string' }; }, ['field_not_allowed', 'input[].tools[].tools[].parameters.properties.url']],
    ['araç tanımında tanımsız alan', b => { item(b).tools[0].tools[0].external_web_access = true; }, ['field_not_allowed', 'input[].tools[].tools[].external_web_access']],
    ['tanımsız girdi öğesi türü', b => { item(b).type = 'web_search_call'; }, ['value_not_allowed', 'input[].type']],
    ['tanımsız rol', b => { item(b).role = 'system'; }, ['value_not_allowed', 'input[].role']],
    ['girdi öğesinde tanımsız alan', b => { item(b).arguments = '{}'; }, ['field_not_allowed', 'input[].arguments']],
    // Boş görülen iki dizi: nesne eleman taşıyamaz (bilinen sınır: dolu hali görülmedi).
    ['dolu annotations', b => { item(b).content[0].annotations = [{ type: 'url_citation' }]; }, ['value_not_allowed', 'input[].content[].annotations[]']],
    // Özet dizisi: yalnızca kaynaktaki biçim (`type: summary_text`, `text`).
    ['dizi olmayan summary', b => { item(b).summary = 'x'; }, ['value_not_allowed', 'input[].summary']],
    ['tek değerli summary elemanı', b => { item(b).summary = ['x']; }, ['value_not_allowed', 'input[].summary[]']],
    ['başka türde summary elemanı', b => { item(b).summary = [{ type: 'other', text: 'x' }]; }, ['value_not_allowed', 'input[].summary[].type']],
    ['summary elemanında tanımsız alan', b => { item(b).summary = [{ type: 'summary_text', text: 'x', extra: 1 }]; }, ['field_not_allowed', 'input[].summary[].extra']],
    // Araç çıktısı yalnızca kayıtta görülen biçimiyle geçer: `type` ve `text` taşıyan parçaların dizisi. Görsel ya da
    // dosya taşıyan bir parça (listede olmayan alan) reddedilir. Kaynakta çıktı düz metin de olabilir; o biçim de
    // reddedilir (bilinen sınır: dürüst bir istek böyle reddedilebilir; kayıt kipindeki koşu bunu gösterir).
    ['araç çıktısında görsel', b => { item(b).output = [{ type: 'input_image', image_url: 'https://example.invalid/x.png' }]; }, ['field_not_allowed', 'input[].output[].image_url']],
    ['araç çıktısında dosya', b => { item(b).output = [{ type: 'input_file', file_id: 'f' }]; }, ['field_not_allowed', 'input[].output[].file_id']],
    ['metin olarak araç çıktısı', b => { item(b).output = 'x'; }, ['value_not_allowed', 'input[].output']]];
  for (const [name, change, want] of cases) assert.deepStrictEqual(verdict(change), want, name);
  // Öğeleri ayrı taşıyan gövdede: hiçbir öğe efor taşımıyorsa ve başka bir öğe başka efor taşıyorsa istek reddedilir.
  const turns = change => { const o = requestBody(r, route, codexTurns(change)); return [o.reason, o.detail]; };
  assert.deepStrictEqual(turns(b => { b.input.splice(1, 1); }), ['field_missing', 'input[].reasoning.effort']);
  assert.deepStrictEqual(turns(b => { b.input[2].reasoning = { effort: 'high' }; }), ['value_not_allowed', 'input[].reasoning.effort']);
  assert.deepStrictEqual(turns(b => { b.input[0].tools.push({ type: 'web_search' }); }), ['value_not_allowed', 'input[].tools[].type']);
});

test('Codex kural adayı (reddetme kipinde): özellik ve ayar taşıyan başlıklar zorunludur ve değerleri sınırlıdır', () => {
  const [r] = loadCodexRule();
  const model = SEEN_CODEX[5];
  const verdict = (values, drop) => { const h = requestHead(r, codexHead(model, values, drop)); return [h.next, h.reason, h.detail]; };
  const cases = [
    ['başka modeli taşıyan yönlendirme', { 'x-codex-routing-hint': 'model=gpt-other' }, [], ['deny', 'header_value_not_allowed', 'x-codex-routing-hint']],
    ['katman eklenmiş yönlendirme', { 'x-codex-routing-hint': 'model=gpt-fake;tier=priority' }, [], ['deny', 'header_value_not_allowed', 'x-codex-routing-hint']],
    ['yönlendirme başlığı yok', {}, ['x-codex-routing-hint'], ['deny', 'header_missing', 'x-codex-routing-hint']],
    ['responses-lite yok', {}, ['x-openai-internal-codex-responses-lite'], ['deny', 'header_missing', 'x-openai-internal-codex-responses-lite']],
    ['responses-lite kapalı', { 'x-openai-internal-codex-responses-lite': 'false' }, [], ['deny', 'header_value_not_allowed', 'x-openai-internal-codex-responses-lite']],
    ['ek bir beta özelliği', { 'x-codex-beta-features': 'remote_compaction_v2,web_search' }, [], ['deny', 'header_value_not_allowed', 'x-codex-beta-features']],
    ['beta başlığı yok', {}, ['x-codex-beta-features'], ['deny', 'header_missing', 'x-codex-beta-features']],
    ['başka araç sürümü', { version: '0.180.0' }, [], ['deny', 'header_value_not_allowed', 'version']],
    ['başka originator', { originator: 'codex_cli_rs' }, [], ['deny', 'header_value_not_allowed', 'originator']],
    ['başka içerik türü', { 'content-type': 'text/plain' }, [], ['deny', 'header_value_not_allowed', 'content-type']]];
  for (const [name, values, drop, want] of cases) assert.deepStrictEqual(verdict(values, drop), want, name);
  // Sabitlenen başlık iki satırla gelemez; tanımsız bir başlık adı reddedilir.
  const twice = codexHead(model); twice.headers.push({ name: 'x-codex-routing-hint', value: 'model=gpt-fake' });
  assert.deepStrictEqual([requestHead(r, twice).reason, requestHead(r, twice).detail], ['header_value_not_allowed', 'x-codex-routing-hint']);
  assert.strictEqual(requestHead(r, codexHead({ ...model, names: [...model.names, 'x-new-feature'] })).reason, 'header_not_allowed');
  // Sıkıştırılmış (okunamayan) model gövdesi reddedilir.
  assert.strictEqual(requestHead(r, { ...codexHead(model), modes: [], unavailable: ['encoded'] }).reason, 'body_unreadable');
});

test('Codex kural adayı (reddetme kipinde): yan yollar gövdesizdir; gövde taşıyan yan istek, tanımsız yol ve başka sorgu reddedilir', () => {
  const [r] = loadCodexRule();
  const got = SEEN_CODEX.slice(0, 5).map(q => { const h = requestHead(r, seenHead(q)); return [q.id, h.next, h.reason]; });
  assert.deepStrictEqual(got, [
    ['codex-models', 'continue', undefined],
    ['wham-accounts-check', 'continue', undefined],
    ['wham-settings-user', 'continue', undefined],
    // Kullanıcı kararı (2026-12-28): gövde taşıyan yan istek reddedilir (analitik olayları, sıkıştırılmış ölçüm verisi).
    ['codex-analytics', 'deny', 'body_not_allowed'],
    ['otlp-metrics', 'deny', 'body_not_allowed']]);
  // Gövde taşıyan bir sorgu isteği, bildirilen boyutu ne olursa olsun reddedilir; gövdesi sunulan ve boyutu bildirilmeyen
  // istekte gövdenin boş olması şart koşulur.
  assert.strictEqual(requestHead(r, seenHead({ ...SEEN_CODEX[0], declared: 12 })).reason, 'body_not_allowed');
  assert.strictEqual(requestHead(r, { ...seenHead(SEEN_CODEX[0]), declared: undefined, modes: ['whole'], unavailable: [] }).next, 'empty');
  // Listede olan iki ölçüm yolu gövdesiz bir isteği geçirir (bilinen sınır: başlık değerleri sınanmaz).
  assert.strictEqual(requestHead(r, seenHead({ ...SEEN_CODEX[3], declared: 0 })).next, 'continue');
  // Arama isteğinin yolu, başka bir araç sürümünün sorgusu ve tanımsız bir makine listede yoktur.
  const model = SEEN_CODEX[5];
  assert.strictEqual(requestHead(r, codexHead({ ...model, path: '/backend-api/codex/alpha/search' })).reason, 'route_not_allowed');
  assert.strictEqual(requestHead(r, seenHead({ ...SEEN_CODEX[0], query: 'client_version=0.180.0' })).reason, 'query_not_allowed');
  assert.strictEqual(requestHead(r, seenHead({ ...SEEN_CODEX[0], query: '' })).reason, 'query_not_allowed');
  assert.strictEqual(requestHead(r, seenHead({ ...SEEN_CODEX[0], host: 'api.openai.com' })).reason, 'route_not_allowed');
  assert.strictEqual(requestHead(r, seenHead({ ...SEEN_CODEX[1], method: 'POST', declared: 5 })).reason, 'route_not_allowed');
});

// ---- Motorun yeni anahtarları Codex kural adayıyla (öğe başına kural, özet sabiti, bir yolda iki biçim) ----
// Aday dosya değişmez: yeni anahtarlar, kipi çevrilmiş geçici bir kopyaya eklenir ve kopya okuyucudan geçer. Özetler
// testin uydurma gövdesinden hesaplanır; gerçek özetler ancak onaylı bir kayıt kipi koşusunda görülür.
const { valueDigest } = require('./guard/rules.cjs');
const CODEX_ELEMENTS = {
  'input[]': { by: 'type', cases: { additional_tools: { require: ['tools'] }, configuration_update: { require: ['reasoning.effort'] }, message: { require: ['role', 'content'] },
    reasoning: { require: ['encrypted_content'] }, custom_tool_call: { require: ['call_id', 'name', 'input'] }, custom_tool_call_output: { require: ['call_id', 'output'] } } },
  'input[].tools[]': { by: 'type', cases: { namespace: { require: ['name', 'tools'] } } },
  'input[].tools[].tools[]': { by: 'type', cases: { custom: { require: ['name'] }, function: { require: ['name'] } } } };
const loadCodexRuleWith = extra => {
  const spec = JSON.parse(fs.readFileSync(path.join(RULES_DIR, CODEX_RULE), 'utf8'));
  spec.mode = 'enforce';
  Object.assign(spec.routes.find(r => r.kind === 'model').body, extra);
  const file = path.join(tmp(), 'codex-yeni-anahtarlar.json');
  fs.writeFileSync(file, JSON.stringify(spec));
  const r = compile(loadRules(file, run).spec);
  return [r, r.byTarget.get('chatgpt.com POST /backend-api/codex/responses')];
};

test('Codex kural adayı yeni anahtarlarla: bugün geçen dört atlatma reddedilir, düz metin araç çıktısı geçer', () => {
  const namespace = JSON.parse(codexTurns().toString()).input[0].tools[0];
  const extra = { elements: CODEX_ELEMENTS, digests: { 'input[].tools[]': [valueDigest(namespace)] }, string_or: ['input[].output'] };
  const [old, oldRoute] = loadCodexRule();
  const [neu, neuRoute] = loadCodexRuleWith(extra);
  // Aynı gövdenin iki kuraldaki kararı: [depodaki adayın alanlarıyla, yeni anahtarlar eklenmiş kopyayla].
  const both = change => [requestBody(old, oldRoute, codexTurns(change)).reason, requestBody(neu, neuRoute, codexTurns(change)).reason];
  assert.deepStrictEqual(both(), [null, null]);
  // 1. İzinli bir ad altında değişen araç tanımı (açıklama, dilbilgisi tanımı).
  assert.deepStrictEqual(both(b => { b.input[0].tools[0].tools[0].description = 'changed'; }), [null, 'digest_not_allowed']);
  assert.deepStrictEqual(both(b => { b.input[0].tools[0].tools[0].format.definition = 'changed'; }), [null, 'digest_not_allowed']);
  // 2. Ayrı ayrı izinli bir ad ile türün yeniden birleştirilmesi.
  assert.deepStrictEqual(both(b => { b.input[0].tools[0].tools[0].type = 'function'; }), [null, 'digest_not_allowed']);
  assert.deepStrictEqual(both(b => { b.input[0].tools[0].name = 'clock'; }), [null, 'digest_not_allowed']);
  // 3. Yalnızca kimlik taşıyan girdi öğesi; türü ya da adı olmayan araç girdisi.
  assert.deepStrictEqual(both(b => { b.input.push({ id: 'v' }); }), [null, 'element_not_allowed']);
  const loose = loadCodexRuleWith({ elements: CODEX_ELEMENTS });
  const looseReason = change => requestBody(loose[0], loose[1], codexTurns(change)).reason;
  assert.strictEqual(looseReason(b => { delete b.input[0].tools[0].tools[0].type; }), 'element_not_allowed');
  assert.strictEqual(looseReason(b => { delete b.input[0].tools[0].tools[0].name; }), 'element_field_missing');
  assert.strictEqual(looseReason(b => { delete b.input[0].tools[0].type; }), 'element_not_allowed');
  // 4. Efor taşımayan (ya da boş ya da null `reasoning` taşıyan) ikinci ayar öğesi.
  assert.deepStrictEqual(both(b => { b.input.push({ type: 'configuration_update' }); }), [null, 'element_field_missing']);
  assert.deepStrictEqual(both(b => { b.input.push({ type: 'configuration_update', reasoning: {} }); }), [null, 'element_field_missing']);
  assert.deepStrictEqual(both(b => { b.input.push({ type: 'configuration_update', reasoning: null }); }), [null, 'element_field_missing']);
  // Düz metin araç çıktısı: aday bunu reddeder (bilinen sınır); string_or ile geçer ve gövde değişmeden yeniden yazılır.
  const plain = b => { b.input[5].output = 'exit status 1'; };
  assert.deepStrictEqual(both(plain), ['value_not_allowed', null]);
  const sent = requestBody(neu, neuRoute, codexTurns(plain));
  assert.deepStrictEqual([sent.stringForms, JSON.parse(sent.replacement.toString())], [['input[].output'], JSON.parse(codexTurns(plain).toString())]);
  // İçerik dizisi biçimi eskisi gibi sınanır: listede olmayan alan reddedilir.
  assert.deepStrictEqual(both(b => { b.input[5].output = [{ type: 'input_image', image_url: 'https://example.invalid/x' }]; }), ['field_not_allowed', 'field_not_allowed']);
  // Yeni anahtarlar eklenmiş kopya motorun kural boyutu sınırının çok altındadır.
  const size = Buffer.byteLength(JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(RULES_DIR, CODEX_RULE), 'utf8')).routes[0].body, ...extra }));
  assert.ok(size < LIMITS.specBytes / 2, String(size));
});

test('reddetme kipindeki kural dosyasında gövdesi serbest yan yol hatadır; kayıt kipinde yüklenir', () => {
  const free = { id: 'metrics', host: 'chatgpt.com', method: 'POST', path: '/backend-api/codex/metrics', kind: 'side', body: 'any' };
  const withFree = ruleSpec({ routes: [modelRoute(), free] });
  assert.throws(() => loadRules(ruleFile(withFree), run), /route metrics: an enforcing rule cannot have a side route with a free body/);
  assert.strictEqual(loadRules(ruleFile({ ...withFree, mode: 'record' }), run).mode, 'record');
  // Gövdesiz yan yol (yazılmamış ya da 'none') iki kipte de yüklenir.
  assert.strictEqual(loadRules(ruleFile(ruleSpec({ routes: [modelRoute(), { ...free, body: 'none' }] })), run).mode, 'enforce');
  assert.strictEqual(loadRules(ruleFile(ruleSpec()), run).mode, 'enforce');
});

test('kayıt: klasörün ortak işaret dosyası okunur; taşma varsa her kutunun kaydı eksik olabilir', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'x-77.jsonl'), sample());
  fs.writeFileSync(path.join(d, 'x-88.jsonl'), line({ kind: 'request', request_id: 'q', sandbox: 'mev-bb-2', decision: 'allow' }));
  fs.writeFileSync(path.join(d, 'dropped.log'), '{"kind":"dropped","file":"x-77","what":"response"}\n{"kind":"dropped","file":"x-99","what":"request"}\n');
  assert.deepStrictEqual(readRecord(d, { id: 'x-77', name: 'mev-aa-1' }).dropped, { present: true, lines: 1 });
  assert.deepStrictEqual(readRecord(d, { id: 'x-88', name: 'mev-bb-2' }).dropped, { present: false, lines: 0 });
  fs.appendFileSync(path.join(d, 'dropped.log'), '{"kind":"overflow"}\n');
  assert.deepStrictEqual(readRecord(d, { id: 'x-88', name: 'mev-bb-2' }).dropped, { present: true, lines: 0, overflow: true });
  // Okunamayan (bağlantı) ya da sınırı aşan bir işaret dosyası da eksiklik sayılır: "işaret yok" diye okunmaz.
  fs.rmSync(path.join(d, 'dropped.log'));
  fs.writeFileSync(path.join(d, 'dropped.log'), 'x'.repeat(3 * 1024 * 1024));
  assert.deepStrictEqual(readRecord(d, { id: 'x-88', name: 'mev-bb-2' }).dropped, { present: true, lines: 0, overflow: true });
});

test('kayıt: ortak işaret dosyası boş, bozuk ya da tanınmayan satırlıysa taşma sayılır; kayıt dosyası yoksa da işaret okunur', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'x-88.jsonl'), line({ kind: 'request', request_id: 'q', sandbox: 'mev-bb-2', decision: 'allow' }));
  const m = path.join(d, 'dropped.log');
  for (const text of ['', '{"kind":"dropped","file":"x-1","what":"request"}\n{"kind":"dro', '{"kind":"baska"}\n', '{"kind":"dropped"}\n']) {
    fs.writeFileSync(m, text);
    assert.deepStrictEqual(readRecord(d, { id: 'x-88', name: 'mev-bb-2' }).dropped, { present: true, lines: 0, overflow: true }, JSON.stringify(text));
  }
  // Klasör doluyken ilk satırı yazılamayan kutunun dosyası yoktur; eksikliği işaretten okunur.
  fs.writeFileSync(m, '{"kind":"dropped","file":"yeni-1","what":"request"}\n');
  assert.deepStrictEqual(readRecord(d, { id: 'yeni-1', name: 'mev-yeni-1' }), { found: false, problem: 'not_found', dropped: { present: true, lines: 1 } });
  assert.deepStrictEqual(readRecord(d, { id: 'baska-2', name: 'mev-baska-2' }), { found: false, problem: 'not_found' });
});

test('kayıt: dosya adla bulunsa da kimliğin kendi işareti okunur (başka bir dosya kutunun adını taşıyabilir)', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'sahte-1.jsonl'), line({ kind: 'request', request_id: 'q', sandbox: 'mev-gercek-1', decision: 'allow' }));
  fs.writeFileSync(path.join(d, 'dropped.log'), '{"kind":"dropped","file":"gercek-id","what":"request"}\n');
  const r = readRecord(d, { id: 'gercek-id', name: 'mev-gercek-1' });
  assert.deepStrictEqual([r.found, r.locatedBy, r.dropped], [true, 'name', { present: true, lines: 1 }]);
});

test('kural özeti: doldurulmuş kuralın özeti anahtar sırasından bağımsızdır ve sabitlenmiş dosyanın adıdır', () => {
  const r = loadRules(ruleFile(ruleSpec()), run);
  assert.strictEqual(r.specDigest, specDigest(JSON.parse(JSON.stringify(r.spec))));
  const other = loadRules(ruleFile(ruleSpec()), { ...run, model: 'gpt-baska' });
  assert.notStrictEqual(other.specDigest, r.specDigest, 'her model için ayrı özet');
  const pin = pinEntry(r.spec);
  assert.strictEqual(pin.name, r.specDigest + '.json');
  assert.strictEqual(specDigest(JSON.parse(pin.text)), r.specDigest);
  assert.throws(() => pinEntry({ version: 1, mode: 'off', routes: [] }), /not a valid rule/);
});

test('kayıt: satırlardaki kural özeti beklenenle karşılaştırılır; özetsiz, başka özetli ya da bozuk satır kapalı sayılır; beklenen verilmezse eski kayıt değişmez', () => {
  const want = 'a'.repeat(64), other = 'b'.repeat(64);
  const read = (text, ruleDigest) => { const d = tmp(); fs.writeFileSync(path.join(d, 'x-1.jsonl'), text); return readRecord(d, { id: 'x-1', name: 'mev-aa-1', ruleDigest }); };
  const req = o => line({ kind: 'request', request_id: 'q', decision: 'allow', ...o });
  assert.deepStrictEqual(read(req({ rule_digest: want }) + line({ kind: 'response', request_id: 'q', rule_digest: want }), want).rule, { digests: { [want]: 2 }, missing: 0, expected: want, ok: true });
  assert.deepStrictEqual(read(req({ rule_digest: want }) + req({ rule_digest: other }), want).rule, { digests: { [want]: 1, [other]: 1 }, missing: 0, expected: want, ok: false });
  assert.deepStrictEqual(read(req({ rule_digest: want }) + req({}), want).rule, { digests: { [want]: 1 }, missing: 1, expected: want, ok: false });
  assert.strictEqual(read(req({ rule_digest: want }) + '{bozuk\n', want).rule.ok, false);
  assert.deepStrictEqual(read(req({}), want).rule, { digests: {}, missing: 1, expected: want, ok: false });
  // Beklenen özet verilmezse özetsiz (eski) kayıtta rule alanı yoktur; özet taşıyan kayıtta yalnızca sayılar vardır.
  assert.strictEqual(read(req({})).rule, undefined);
  assert.deepStrictEqual(read(req({ rule_digest: other })).rule, { digests: { [other]: 1 }, missing: 0 });
  assert.deepStrictEqual(read(req({ rule_digest: 'kisa' }), want).rule, { digests: {}, missing: 1, expected: want, ok: false });
});

// --- Ayrı hesabın kaydı (recordDirState owner) ---
// Testte "ayrı hesap" bu hesaptır (dosyaları gerçekten o yazar); çalıştırıcının kimliği sahte bir kimliktir. Geçici
// klasörün üstündeki klasörler güvenilir sayılır (CI'da /tmp herkese yazılabilir); altındakiler gerçek kipleriyle okunur.
const OWNER = POSIX ? process.getuid() : 1;
const RUNNER = 2147480000;
const trustedAbove = root => p => { const st = fs.lstatSync(p); return p.startsWith(root) ? st : Object.assign(Object.create(Object.getPrototypeOf(st)), st, { uid: 0, mode: st.mode & ~0o022 }); };
const ownerDir = () => {
  const root = tmp();
  fs.chmodSync(root, 0o755);
  const dir = path.join(root, 'rec');
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o750);
  fs.writeFileSync(path.join(dir, 'id-1.jsonl'), sample(), { mode: 0o640 });
  return { root, dir, o: { owner: OWNER, uid: RUNNER, lstat: trustedAbove(root) } };
};
const aclOk = (() => {
  if (process.platform !== 'linux') return false;
  const d = tmp();
  const f = path.join(d, 'x');
  fs.writeFileSync(f, '', { mode: 0o640 });
  const r = require('node:child_process').spawnSync('setfacl', ['-m', 'u:nobody:rw', f]);
  return r.status === 0 && (fs.statSync(f).mode & 0o020) !== 0;
})();
const grantAcl = (p, perms) => assert.strictEqual(require('node:child_process').spawnSync('setfacl', ['-m', 'u:nobody:' + perms, p]).status, 0);
const SAMPLE_LINES = () => sample().split('\n').filter(Boolean).length;

test('ayrı hesabın kaydı: adı verilen hesabın en çok 0750 klasörü ve 0640 dosyaları okunur; kimlik, adla bulma ve yeniden sınama aynı sahiple', { skip: !POSIX }, () => {
  const { dir, o } = ownerDir();
  const state = recordDirState(dir, o);
  assert.deepStrictEqual([state.problem, state.owner, state.uid, state.path], [undefined, OWNER, RUNNER, dir]);
  assert.ok(!Object.keys(state).includes('lstat'));
  const r = readRecord(dir, { id: 'id-1', name: 'mev-aa-1', dirState: state });
  assert.deepStrictEqual([r.found, r.locatedBy, r.lines], [true, 'id', SAMPLE_LINES()]);
  assert.strictEqual(readRecord(dir, { name: 'mev-aa-1', dirState: state }).locatedBy, 'name');
  assert.deepStrictEqual(listRecords(dir, { owner: OWNER }).files, [{ file: 'id-1.jsonl', sandbox: 'mev-aa-1' }]);
  // Sahibi başka bir hesap olarak adlandırılmış okuma bu dosyaları okumaz (dosyanın sahibi o değildir).
  assert.deepStrictEqual(listRecords(dir, { owner: RUNNER }).files, [{ file: 'id-1.jsonl', sandbox: undefined }]);
  assert.deepStrictEqual(readRecord(dir, { id: 'id-1', name: 'mev-aa-1', owner: RUNNER }), { found: false, problem: 'unreadable' });
  fs.chmodSync(dir, 0o700);
  assert.strictEqual(recordDirState(dir, o).problem, undefined);
});

test('ayrı hesabın kaydı: sahibi bu hesap, kök ya da geçersiz olamaz; grubu yazabilen ya da başkalarına açık klasör ve bağlantı reddedilir', { skip: !POSIX }, () => {
  const { root, dir, o } = ownerDir();
  assert.match(recordDirState(dir, { ...o, uid: OWNER }).problem, /another account than this one/);
  for (const bad of [0, -1, 1.5, '1000', NaN]) assert.match(recordDirState(dir, { ...o, owner: bad }).problem, /user id above 0/, String(bad));
  assert.match(recordDirState(dir, { ...o, owner: RUNNER + 1 }).problem, /must belong to the named record owner/);
  for (const mode of [0o770, 0o755, 0o751, 0o720]) {
    fs.chmodSync(dir, mode);
    assert.match(String(recordDirState(dir, o).problem), /chmod 750 at most/, mode.toString(8));
  }
  fs.chmodSync(dir, 0o750);
  fs.symlinkSync(dir, path.join(root, 'link'));
  assert.match(recordDirState(path.join(root, 'link'), o).problem, /symbolic link/);
  fs.symlinkSync(root, path.join(root, 'via'));
  assert.match(recordDirState(path.join(root, 'via', 'rec'), o).problem, /symbolic link/);
});

test('ayrı hesabın kaydı: her üst klasör kök ya da o hesabın ve yazılamaz olmalı; bu hesabın 0500 klasörü, yapışkan bitli herkese açık klasör de reddedilir', { skip: !POSIX }, () => {
  const { root, o } = ownerDir();
  const make = (parentMode, name) => {
    const parent = path.join(root, name);
    fs.mkdirSync(parent);
    const rec = path.join(parent, 'rec');
    fs.mkdirSync(rec);
    fs.chmodSync(rec, 0o750);
    fs.chmodSync(parent, parentMode);
    return { parent, rec };
  };
  // Bu hesaba (çalıştırıcıya) ait bir üst klasör: izni kapalı olsa da sahibi onu açıp kayıt klasörünü değiştirebilir.
  const mine = make(0o500, 'mine');
  const asRunner = p => (p === mine.parent ? Object.assign(Object.create(Object.getPrototypeOf(fs.lstatSync(p))), fs.lstatSync(p), { uid: RUNNER }) : o.lstat(p));
  try {
    assert.strictEqual(recordDirState(mine.rec, o).problem, undefined);
    assert.match(String(recordDirState(mine.rec, { ...o, lstat: asRunner }).problem), /parent folders: one belongs to another account/);
  } finally { fs.chmodSync(mine.parent, 0o755); }
  // Eski kipte (sahip adı verilmeden) kabul edilen yapışkan bitli herkese açık üst klasör burada kabul edilmez.
  const sticky = make(0o1777, 'sticky');
  assert.match(String(recordDirState(sticky.rec, o).problem), /parent folders: one is writable by its group or by others/);
  const group = make(0o775, 'group');
  assert.match(String(recordDirState(group.rec, o).problem), /writable by its group or by others/);
  assert.strictEqual(recordDirState(make(0o755, 'fine').rec, o).problem, undefined);
});

test('ayrı hesabın kaydı: grubunca yazılabilen, çok bağlı ya da bağlantı olan kayıt dosyası ve grubunca yazılabilen işaret dosyası okunmaz', { skip: !POSIX }, () => {
  const { root, dir, o } = ownerDir();
  const state = recordDirState(dir, o);
  const file = path.join(dir, 'id-1.jsonl');
  fs.chmodSync(file, 0o660);
  assert.deepStrictEqual(readRecord(dir, { id: 'id-1', name: 'mev-aa-1', dirState: state }), { found: false, problem: 'unreadable' });
  // Aynı dosya eski kipte okunur (klasör bu hesabın 0700 klasörüyken başkası ona ulaşamaz).
  fs.chmodSync(dir, 0o700);
  assert.strictEqual(readRecord(dir, { id: 'id-1', name: 'mev-aa-1' }).found, true);
  fs.chmodSync(dir, 0o750);
  fs.chmodSync(file, 0o640);
  const outside = path.join(root, 'disarda.jsonl');
  fs.linkSync(file, outside);
  assert.deepStrictEqual(readRecord(dir, { id: 'id-1', name: 'mev-aa-1', dirState: state }), { found: false, problem: 'unreadable' });
  fs.rmSync(outside);
  assert.strictEqual(readRecord(dir, { id: 'id-1', name: 'mev-aa-1', dirState: state }).found, true);
  fs.writeFileSync(path.join(dir, 'dropped.log'), '{"kind":"dropped","file":"id-1","what":"response"}\n', { mode: 0o640 });
  assert.deepStrictEqual(readRecord(dir, { id: 'id-1', name: 'mev-aa-1', dirState: state }).dropped, { present: true, lines: 1 });
  fs.chmodSync(path.join(dir, 'dropped.log'), 0o660);
  assert.deepStrictEqual(readRecord(dir, { id: 'id-1', name: 'mev-aa-1', dirState: state }).dropped, { present: true, lines: 0, overflow: true });
  // Dosya bulunamadığında da işaret aynı sahiple okunur.
  assert.deepStrictEqual(readRecord(dir, { id: 'id-9', name: 'mev-zz-9', dirState: state }), { found: false, problem: 'not_found', dropped: { present: true, lines: 0, overflow: true } });
});

test('ayrı hesabın kaydı (ACL): klasöre, üst klasöre ya da dosyaya adı verilmiş bir kullanıcıya verilen yazma izni reddedilir', { skip: !aclOk && 'setfacl yok ya da ACL desteklenmiyor' }, () => {
  const { root, dir, o } = ownerDir();
  const state = recordDirState(dir, o);
  grantAcl(path.join(dir, 'id-1.jsonl'), 'rw');
  assert.deepStrictEqual(readRecord(dir, { id: 'id-1', name: 'mev-aa-1', dirState: state }), { found: false, problem: 'unreadable' });
  grantAcl(dir, 'rwx');
  assert.match(String(recordDirState(dir, o).problem), /chmod 750 at most/);
  const up = path.join(root, 'up');
  fs.mkdirSync(up, { mode: 0o755 });
  fs.mkdirSync(path.join(up, 'rec'));
  fs.chmodSync(path.join(up, 'rec'), 0o750);
  assert.strictEqual(recordDirState(path.join(up, 'rec'), o).problem, undefined);
  grantAcl(up, 'rwx');
  assert.match(String(recordDirState(path.join(up, 'rec'), o).problem), /writable by its group or by others/);
});

test('kayıt: var olup okunamayan eski biçimli kutu işareti (.dropped) taşma sayılır, "işaret yok" diye okunmaz', { skip: !POSIX }, () => {
  const d = tmp();
  fs.chmodSync(d, 0o700);
  fs.writeFileSync(path.join(d, 'id-1.jsonl'), sample());
  assert.deepStrictEqual(readRecord(d, { id: 'id-1', name: 'mev-aa-1' }).dropped, { present: false, lines: 0 });
  fs.writeFileSync(path.join(d, 'id-1.dropped'), '{"kind":"dropped"}\n');
  assert.deepStrictEqual(readRecord(d, { id: 'id-1', name: 'mev-aa-1' }).dropped, { present: true, lines: 1 });
  fs.rmSync(path.join(d, 'id-1.dropped'));
  fs.symlinkSync(path.join(tmp(), 'yok'), path.join(d, 'id-1.dropped'));
  assert.deepStrictEqual(readRecord(d, { id: 'id-1', name: 'mev-aa-1' }).dropped, { present: true, lines: 0, overflow: true });
  // Ayrı hesabın kaydında grubunca yazılabilen eski işaret de okunmaz.
  const { dir, o } = ownerDir();
  fs.writeFileSync(path.join(dir, 'id-1.dropped'), '{"kind":"dropped"}\n', { mode: 0o660 });
  fs.chmodSync(path.join(dir, 'id-1.dropped'), 0o660);
  assert.deepStrictEqual(readRecord(dir, { id: 'id-1', name: 'mev-aa-1', dirState: recordDirState(dir, o) }).dropped, { present: true, lines: 0, overflow: true });
});
