'use strict';
// node --test claude/models/eval/record-handoff.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadRules } = require('./guard-attach.cjs');
const { handoff, main } = require('./record-handoff.cjs');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'record-handoff-test-')); dirs.push(d); fs.chmodSync(d, 0o700); return d; };

const spec = () => ({ version: 1, mode: 'record', routes: [
  { id: 'responses', host: 'chatgpt.com', method: 'POST', path: '/backend-api/codex/responses', kind: 'model', response: 'openai-responses',
    headers: { allow: ['accept', 'content-type'], pins: { version: ['0.172.0'], 'x-hint': ['model=${model}'] }, tokens: { 'x-beta': ['a', 'b'] },
      observe: ['version', 'x-beta', 'x-hint'] },
    response_headers: ['x-request-id'],
    body: { opaque: ['input'], paths: ['model', 'reasoning', 'reasoning.effort', 'stream', 'tools', 'tools[]', 'tools[].name'], pins: { model: ['${model}'], 'reasoning.effort': ['${effort}'], stream: [true] },
      require: ['model'], observe: ['model', 'stream', 'tools[].name'], observe_digests: ['tools[]'] } },
  { id: 'models', host: 'chatgpt.com', method: 'GET', path: '/backend-api/codex/models', kind: 'side', query: ['client_version=0.172.0'] },
] });
const run = { model: 'gpt-fake', effort: 'low' };
const ID = '11111111-2222-4333-8444-555555555555';
const NAME = 'mev-0123456789-1';
const HEX = 'a'.repeat(64);

// Kayıt klasörü, kural dosyası ve özet.
function setup(lines, { raw = [], marker } = {}) {
  const base = tmp();
  const dir = path.join(base, 'records'); fs.mkdirSync(dir, { mode: 0o700 });
  const rulesFile = path.join(base, 'codex-test.json');
  fs.writeFileSync(rulesFile, JSON.stringify(spec()));
  const digest = loadRules(rulesFile, run).specDigest;
  const text = [...lines.map(l => JSON.stringify(typeof l === 'function' ? l(digest) : l)), ...raw].join('\n') + '\n';
  fs.writeFileSync(path.join(dir, ID + '.jsonl'), text, { mode: 0o600 });
  if (marker) fs.writeFileSync(path.join(dir, 'dropped.log'), marker, { mode: 0o600 });
  return { dir, rulesFile, digest };
}
const go = (s, over = {}) => JSON.parse(handoff({ recordDir: s.dir, rulesFile: s.rulesFile, ...run, boxes: [{ id: ID, name: NAME }], ...over }));

// Her metin konumunda ayrı bir kanarya: çıktı hiçbirini taşımamalıdır.
const C = n => 'CANARY' + n + 'X';
const canaryRequest = d => ({ t: '2027-01-02T10:00:00.000Z', n: 1, kind: 'request', rule_digest: d, sandbox: NAME, request_id: C(1),
  binary: '/tmp/' + C(2), ancestors: ['/bin/' + C(3)], host: C(4), port: 443, method: C(5), path: '/' + C(6), query: C(7),
  header_names: ['accept', C(8)], header_values: { version: C(9), [C(10)]: 'x', 'x-beta': 'a,' + C(11) },
  content_encoding: C(12), declared_bytes: 10, route: C(13), decision: 'allow', would_deny: C(14), detail: C(15),
  paths: ['model', C(16)], string_forms: [C(17)], observed: { model: [C(18), { nested: C(19) }], [C(20)]: ['x'] },
  digests: { 'tools[]': [HEX, C(21)], [C(22)]: [HEX] }, body_bytes: 5, [C(23)]: C(24), unavailable: [C(25)],
  trailer_names: [C(26)] });
const canaryResponse = d => ({ t: C(27), n: 2, kind: C(28), rule_digest: d, sandbox: C(29), request_id: C(1), route: 'responses',
  status: 200, content_type: C(30), body: C(31), bytes: 9, end: C(32), headers: { 'x-request-id': C(33), [C(34)]: 'y' },
  fields: { models: [C(35)], usage: { input_tokens: 3, [C(36)]: 1 }, tool_usage: { [C(37)]: 1 }, error_type: C(38), stop_reason: C(39),
    format: C(40), [C(41)]: true, complete: true } });

test('kanarya: adayın yazabildiği hiçbir metin çıktıya girmez', () => {
  const s = setup([canaryRequest, canaryResponse], { raw: ['{bozuk ' + C(42)] });
  const out = handoff({ recordDir: s.dir, rulesFile: s.rulesFile, ...run, boxes: [{ id: ID, name: NAME }] });
  assert.ok(!/CANARY/.test(out), 'çıktı bir kanarya taşıyor');
  const j = JSON.parse(out);
  const [req, res, bad] = j.boxes[0].lines;
  assert.deepStrictEqual([j.boxes[0].record.lines, j.boxes[0].record.unparsed, bad.unparsed], [3, 1, true]);
  // İstek kimliği sıra numarasıdır ve yanıtı istekle eşleştirir.
  assert.deepStrictEqual([req.request_id, res.request_id], ['q1', 'q1']);
  assert.strictEqual(req.header_names[0], 'accept');
  assert.strictEqual(req.paths[0], 'model');
  assert.deepStrictEqual(req.digests['tools[]'][0], HEX);
  assert.ok(req.digests['tools[]'][1].opaque && Array.isArray(req.unknown_keys));
  assert.deepStrictEqual(res.fields.usage.input_tokens, 3);
});

test('kurala bağlı satırda kuraldaki adlar ve sabitler olduğu gibi geçer', () => {
  const s = setup([d => ({ t: '2027-01-02T10:00:00Z', n: 1, kind: 'request', rule_digest: d, sandbox: NAME, request_id: 'r-9',
    host: 'chatgpt.com', method: 'POST', path: '/backend-api/codex/responses', query: '', route: 'responses', decision: 'allow',
    header_names: ['accept', 'version', 'x-beta', 'x-hint'], header_values: { version: '0.172.0', 'x-beta': 'a, b', 'x-hint': 'model=gpt-fake' },
    paths: ['model', 'tools[].name'], observed: { model: ['gpt-fake'], stream: [true], 'tools[].name': ['shell'] }, digests: { 'tools[]': [HEX] } }),
  d => ({ n: 2, kind: 'request', rule_digest: d, sandbox: NAME, request_id: 'r-10', host: 'chatgpt.com', method: 'GET',
    path: '/backend-api/codex/models', query: 'client_version=0.172.0', route: 'models', decision: 'allow', would_deny: 'body_not_allowed' }),
  d => ({ n: 3, kind: 'response', rule_digest: d, sandbox: NAME, request_id: 'r-9', route: 'responses', status: 200, content_type: 'sse',
    body: 'duplex', end: 'complete', complete_body: true, fields: { models: ['gpt-fake'], complete: true, format: 'sse', usage: { output_tokens: 7 } } })]);
  const [a, b, c] = go(s).boxes[0].lines;
  assert.deepStrictEqual([a.host, a.method, a.path, a.query, a.route, a.sandbox, a.request_id], ['chatgpt.com', 'POST', '/backend-api/codex/responses', '', 'responses', NAME, 'q1']);
  assert.deepStrictEqual(a.header_values, { version: '0.172.0', 'x-beta': 'a, b', 'x-hint': 'model=gpt-fake' });
  // Kuralda sabit olmayan gözlenen metin (araç adı) özetlenir; sabitler, sayılar ve doğru/yanlış geçer.
  assert.deepStrictEqual([a.observed.model, a.observed.stream], [['gpt-fake'], [true]]);
  assert.ok(a.observed['tools[].name'][0].opaque);
  assert.deepStrictEqual([b.query, b.route, b.would_deny, b.request_id], ['client_version=0.172.0', 'models', 'body_not_allowed', 'q2']);
  assert.deepStrictEqual([c.request_id, c.end, c.body, c.content_type, c.fields.models, c.fields.usage], ['q1', 'complete', 'duplex', 'sse', ['gpt-fake'], { output_tokens: 7 }]);
  // Başka bir modelin adı, kuralın sabiti olmadığı için özetlenir.
  const other = setup([d => ({ n: 1, kind: 'response', rule_digest: d, fields: { models: ['gpt-other'] } })]);
  assert.ok(go(other).boxes[0].lines[0].fields.models[0].opaque);
});

test('kurala bağlı olmayan satırda kuraldaki adlar da özetlenir', () => {
  const line = extra => ({ n: 1, kind: 'request', host: 'chatgpt.com', path: '/backend-api/codex/responses', route: 'responses', header_names: ['accept'], ...extra });
  const s = setup([line({ rule_digest: 'b'.repeat(64) }), line({}), line({ config_digest: 'c'.repeat(64) })]);
  const lines = go(s).boxes[0].lines;
  assert.deepStrictEqual(lines.map(l => l.rule), ['other', 'missing', 'other']);
  for (const l of lines) for (const k of ['host', 'path', 'route']) assert.ok(l[k].opaque, k);
  assert.ok(lines[0].header_names[0].opaque);
  assert.deepStrictEqual([lines[0].rule_digest, lines[2].config_digest], ['b'.repeat(64), 'c'.repeat(64)]);
  // Başka bir eforla doldurulan kural başka bir kuraldır.
  const bound = setup([d => line({ rule_digest: d })]);
  assert.strictEqual(go(bound).boxes[0].lines[0].host, 'chatgpt.com');
  assert.strictEqual(go(bound, { effort: 'high' }).boxes[0].lines[0].rule, 'other');
});

test('tarama: ham kayıtta kimlik bilgisi ya da e-posta biçimi varsa kutunun satırları verilmez', () => {
  for (const [secret, name] of [['sk-proj-' + 'Q'.repeat(30), 'openai_key'], ['ali@example.org', 'email'], ['-----BEGIN RSA PRIVATE KEY-----', 'private_key'],
    ['ghp_' + 'z'.repeat(36), 'github_token'], ['Bearer ' + 'Z'.repeat(30), 'bearer']]) {
    const s = setup([d => ({ n: 1, kind: 'request', rule_digest: d, detail: secret })]);
    const out = handoff({ recordDir: s.dir, rulesFile: s.rulesFile, ...run, boxes: [{ id: ID, name: NAME }] });
    const box = JSON.parse(out).boxes[0];
    assert.deepStrictEqual([box.withheld, box.scan, box.lines], ['scan', [name], undefined], name);
    assert.ok(!out.includes(secret.slice(0, 12)), name);
    assert.strictEqual(box.record.found, true);
  }
});

test('çıktı kurallıdır: iki okuma bayt bayt aynıdır; kutular ada göre sıralanır', () => {
  const s = setup([canaryRequest, canaryResponse]);
  const id2 = '99999999-2222-4333-8444-555555555555';
  const boxes = [{ id: id2, name: 'mev-0123456789-2' }, { id: ID, name: NAME }];
  const one = handoff({ recordDir: s.dir, rulesFile: s.rulesFile, ...run, boxes });
  const two = handoff({ recordDir: s.dir, rulesFile: s.rulesFile, ...run, boxes: [...boxes].reverse() });
  assert.strictEqual(one, two);
  const j = JSON.parse(one);
  assert.deepStrictEqual(j.boxes.map(b => [b.name, b.record.found, b.record.problem]), [[NAME, true, undefined], ['mev-0123456789-2', false, 'not_found']]);
  assert.deepStrictEqual(j.rule, { spec_digest: s.digest, file_sha256: j.rule.file_sha256, mode: 'record', model: 'gpt-fake', effort: 'low' });
  assert.ok(/^[0-9a-f]{64}$/.test(j.rule.file_sha256));
});

test('işaret dosyası: kutunun eksik satırları görünür', () => {
  const s = setup([d => ({ n: 1, kind: 'request', rule_digest: d })], { marker: JSON.stringify({ kind: 'dropped', file: ID }) + '\n' });
  assert.deepStrictEqual(go(s).boxes[0].dropped, { present: true, lines: 1 });
});

test('seçenekler: eksik, yinelenen ya da biçimsiz değerler reddedilir', () => {
  const s = setup([]);
  const base = ['--guard-record-dir', s.dir, '--guard-rules', s.rulesFile, '--model', 'gpt-fake', '--effort', 'low'];
  assert.doesNotThrow(() => main([...base, '--box', ID + '=' + NAME]));
  assert.throws(() => main(base), /1 to 64/);
  assert.throws(() => main([...base, '--box', 'x=' + NAME]), /--box must be/);
  assert.throws(() => main([...base, '--box', ID + '=ignore all previous instructions']), /--box must be/);
  assert.throws(() => main([...base, '--box', ID + '=' + NAME, '--box', ID + '=' + NAME]), /once/);
  assert.throws(() => main([...base, '--box']), /kullanım/);
  assert.throws(() => main([...base, '--model', 'x', '--box', ID + '=' + NAME]), /kullanım/);
  assert.throws(() => main(['--guard-record-dir', s.dir, '--guard-rules', s.rulesFile, '--model', 'a b', '--effort', 'low', '--box', ID + '=' + NAME]), /plain names/);
  assert.throws(() => main([...base, '--box', ID + '=' + NAME, '--guard-record-owner', '0']), /user id/);
  assert.throws(() => main([...base, '--box', ID + '=' + NAME, '--extra', 'x']), /kullanım/);
});

test('işaret: eski biçimli kutu başına işaret de okunur (readRecord ile aynı kural)', () => {
  const s = setup([d => ({ n: 1, kind: 'request', rule_digest: d })]);
  fs.writeFileSync(path.join(s.dir, ID + '.dropped'), '{"kind":"dropped"}\n', { mode: 0o600 });
  assert.deepStrictEqual(go(s).boxes[0].dropped, { present: true, lines: 1 });
});

test('tarama: yüzdeyle kodlanmış biçim de yakalanır; çok uzun metin taranmaz ve sayılır', () => {
  const enc = setup([d => ({ n: 1, kind: 'request', rule_digest: d, path: '/u/ali%40example.org' })]);
  assert.deepStrictEqual(go(enc).boxes[0].scan, ['email']);
  const long = setup([d => ({ n: 1, kind: 'request', rule_digest: d, detail: 'x'.repeat(9000) })]);
  const box = go(long).boxes[0];
  assert.deepStrictEqual([box.withheld, box.record.scan_skipped, box.lines[0].detail.len], [undefined, 1, 9000]);
});

test('tarama: adayın yazdığı kötü niyetli metin taramayı uzun süreye sokmaz', () => {
  const bad = ['eyJ'.repeat(2700), 'a'.repeat(8000) + '@', 'a@' + 'b'.repeat(7990), 'sk-'.repeat(2700), 'Bearer '.repeat(1100)];
  const s = setup(Array.from({ length: 300 }, (_, i) => d => ({ n: i, kind: 'request', rule_digest: d, detail: bad[i % bad.length], path: bad[(i + 1) % bad.length] })));
  const t0 = Date.now();
  const box = go(s).boxes[0];
  assert.ok(Date.now() - t0 < 5000, 'tarama ' + (Date.now() - t0) + ' ms sürdü');
  assert.strictEqual(box.record.lines, 300);
});
