'use strict';
// Servisin uçtan uca testi: gerçek bir gRPC sunucusu ve OpenShell'in yerine geçen bir istemci.
// Çalıştırma (önce kurulum gerekir):
//   npm ci --ignore-scripts --prefix claude/models/eval/guard
//   node --test claude/models/eval/guard/service.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const grpc = require('@grpc/grpc-js');
const loader = require('@grpc/proto-loader');
const { buildServer, handlers, parseArgs, MAX_PAYLOAD } = require('./service.cjs');
const { EventEmitter } = require('node:events');
const { openRecord } = require('./record.cjs');
const { verifier, TYP } = require('./jwt.cjs');
const { compile, specDigest } = require('./rules.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'guard-svc-'));

// Düz JSON -> google.protobuf.Struct (proto-loader'ın nesne biçimi).
const val = v => (v === null ? { nullValue: 'NULL_VALUE' } : typeof v === 'string' ? { stringValue: v } : typeof v === 'number' ? { numberValue: v } :
  typeof v === 'boolean' ? { boolValue: v } : Array.isArray(v) ? { listValue: { values: v.map(val) } } : { structValue: struct(v) });
const struct = o => ({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)])) });

const spec = (mode = 'enforce') => ({ version: 1, mode, routes: [
  { id: 'messages', host: 'api.example.test', method: 'POST', path: '/v1/messages', kind: 'model', response: 'anthropic', response_headers: ['x-limit-status'],
    headers: { allow: ['content-type'], tokens: { 'x-beta': ['feature-a'] } },
    body: { opaque: ['messages'], paths: ['model', 'effort', 'tools', 'tools[].name'], pins: { model: ['model-a'], effort: ['medium'] }, require: ['model', 'effort'], observe: ['model', 'effort'] } },
  { id: 'ping', host: 'api.example.test', method: 'GET', path: '/ping', kind: 'side' }] });

const WHOLE = 'HTTP_BODY_MODE_WHOLE_BODY';
const BODYLESS = [{ mode: 'HTTP_BODY_MODE_WHOLE_BODY', reason: 'HTTP_BODY_UNAVAILABLE_REASON_BODYLESS' }, { mode: 'HTTP_BODY_MODE_DUPLEX', reason: 'HTTP_BODY_UNAVAILABLE_REASON_BODYLESS' }];
const DUPLEX = 'HTTP_BODY_MODE_DUPLEX';
const context = (over = {}) => ({ request_id: 'req-1', sandbox_id: 'sb-1', sandbox: 'box', originating_process: { binary: '/usr/bin/tool', pid: 7, ancestors: ['/bin/sh'] }, ...over });
const reqPreflight = (over = {}, cfg = spec()) => ({ preflight: { request: { target: { scheme: 'https', host: 'api.example.test', port: 443, method: 'POST', path: '/v1/messages', query: '' },
  headers: [{ name: 'content-type', value: 'application/json' }, { name: 'x-beta', value: 'feature-a' }] },
  context: context(), middleware_name: 'guard', config: struct(cfg), permitted_body_modes: [WHOLE, DUPLEX], limits: { max_chunk_bytes: '65536', max_whole_body_bytes: String(MAX_PAYLOAD) }, ...over } });
const resPreflight = (over = {}, cfg = spec()) => ({ preflight: { response: { target: { scheme: 'https', host: 'api.example.test', port: 443, method: 'POST', path: '/v1/messages', query: '' }, status_code: 200,
  headers: [{ name: 'content-type', value: 'text/event-stream' }, { name: 'x-limit-status', value: 'allowed' }, { name: 'x-account', value: 'kayda-girmez' }] },
  context: context(), middleware_name: 'guard', config: struct(cfg), permitted_body_modes: [DUPLEX], limits: { max_chunk_bytes: '65536', max_whole_body_bytes: '0' }, ...over } });
const GOOD_BODY = { model: 'model-a', effort: 'medium', messages: [{ role: 'user', content: 'gizli görev metni' }], tools: [{ name: 'Bash' }] };

// Sunucuyu kurar; { hooks, base, records(), stop } döner. opts.verify verilirse kimlik doğrulama açıktır.
async function start(t, opts = {}) {
  const dir = path.join(tmp(), 'rec');
  const record = opts.record || openRecord(dir);
  const logs = [];
  const { server, pkg } = buildServer({ grpc, loader, record, verify: opts.verify || null, pins: opts.pins || null, audience: opts.audience || '', log: m => logs.push(m) });
  const port = await new Promise((res, rej) => server.bindAsync('127.0.0.1:0', opts.serverCreds || grpc.ServerCredentials.createInsecure(), (e, p) => (e ? rej(e) : res(p))));
  const creds = opts.clientCreds || grpc.credentials.createInsecure();
  const target = (opts.clientHost || '127.0.0.1') + ':' + port;
  const hooks = new pkg.HttpHooks(target, creds, opts.clientOptions || {});
  const base = new pkg.SupervisorMiddleware(target, creds, opts.clientOptions || {});
  t.after(() => { hooks.close(); base.close(); server.forceShutdown(); });
  const records = id => fs.readFileSync(path.join(dir, id + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  return { hooks, base, records, dir, logs };
}

// Çift yönlü akışı adım adım sürer: send(olay) yazar, next() bir sonraki yanıtı ya da akış sonunu bekler.
function session(client, method, md) {
  const call = client[method](md || new grpc.Metadata());
  const got = [];
  const waiters = [];
  const push = x => { const w = waiters.shift(); if (w) w(x); else got.push(x); };
  call.on('data', d => push({ data: d }));
  call.on('end', () => push({ end: true }));
  call.on('error', e => push({ error: e }));
  return { send: ev => call.write(ev), close: () => call.end(), next: () => (got.length ? Promise.resolve(got.shift()) : new Promise(res => waiters.push(res))) };
}
const unary = (client, method, req, md) => new Promise(res => client[method](req, md || new grpc.Metadata(), (error, data) => res({ error, data })));

test('Describe yalnızca iki HTTP bağlamasını ilan eder; ValidateConfig kuralı sınar', async t => {
  const s = await start(t);
  const d = (await unary(s.base, 'Describe', {})).data;
  assert.strictEqual(d.name, 'model-eval-guard');
  assert.deepStrictEqual(d.bindings.map(b => [b.operation, b.phase]), [
    ['SUPERVISOR_MIDDLEWARE_OPERATION_HTTP_REQUEST', 'SUPERVISOR_MIDDLEWARE_PHASE_PRE_CREDENTIALS'],
    ['SUPERVISOR_MIDDLEWARE_OPERATION_HTTP_RESPONSE', 'SUPERVISOR_MIDDLEWARE_PHASE_PRE_RETURN']]);
  assert.ok(!d.expected_audience);
  assert.deepStrictEqual(d.extension.required_capabilities, ['openshell.supervisor-middleware.http-hooks']);
  assert.strictEqual((await unary(s.base, 'ValidateConfig', { config: struct(spec()) })).data.valid, true);
  const bad = (await unary(s.base, 'ValidateConfig', { config: struct({ ...spec(), mode: 'off' }) })).data;
  assert.ok(!bad.valid);
  assert.match(bad.reason, /mode/);
  assert.ok(!(await unary(s.base, 'ValidateConfig', {})).data.valid, 'boş kural geçersizdir');
});

test('ilan edilmeyen çağrılar sunulmaz', async t => {
  const s = await start(t);
  const r = await unary(s.base, 'EvaluateHttpRequest', {});
  assert.strictEqual(r.error.code, grpc.status.UNIMPLEMENTED);
});

test('kurala uyan model isteği: gövdenin tamamı istenir, yeniden yazılmış gövde iletilir, kayda içerik girmez', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send(reqPreflight());
  const first = (await c.next()).data;
  assert.strictEqual(first.preflight_result.inspect.whole_body.max_body_bytes, String(MAX_PAYLOAD));
  c.send({ whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY, null, 2)) } });
  const second = (await c.next()).data;
  assert.deepStrictEqual(JSON.parse(second.whole_body_result.replacement.toString()), GOOD_BODY);
  assert.ok((await c.next()).end);
  const [line] = s.records('sb-1');
  assert.deepStrictEqual([line.kind, line.decision, line.route, line.binary, line.request_id], ['request', 'allow', 'messages', '/usr/bin/tool', 'req-1']);
  assert.deepStrictEqual(line.observed, { model: ['model-a'], effort: ['medium'] });
  assert.deepStrictEqual(line.header_names, ['content-type', 'x-beta']);
  const raw = fs.readFileSync(path.join(s.dir, 'sb-1.jsonl'), 'utf8');
  assert.ok(!raw.includes('gizli') && !raw.includes('feature-a'), 'gövde içeriği ve başlık değeri kayda girmez');
});

test('başka modelle gelen istek reddedilir ve neden kayda girer', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send(reqPreflight());
  await c.next();
  c.send({ whole_body: { data: Buffer.from(JSON.stringify({ ...GOOD_BODY, model: 'model-b' })) } });
  assert.strictEqual((await c.next()).data.deny.diagnostics.reason_code, 'value_not_allowed');
  assert.ok((await c.next()).end);
  const [line] = s.records('sb-1');
  assert.deepStrictEqual([line.decision, line.reason, line.detail], ['deny', 'value_not_allowed', 'model']);
  assert.deepStrictEqual(line.observed.model, ['model-b']);
});

test('listede olmayan yol, sıkıştırılmış gövde ve listede olmayan başlık gövde beklenmeden reddedilir', async t => {
  const s = await start(t);
  const deny = async over => { const c = session(s.hooks, 'EvaluateHttpRequestHook'); c.send(reqPreflight(over)); const r = (await c.next()).data; assert.ok((await c.next()).end); return r.deny.diagnostics.reason_code; };
  const head = (over, headers) => ({ request: { target: { host: 'api.example.test', method: 'POST', path: '/v1/messages', query: '', ...over }, headers: headers || [] } });
  assert.strictEqual(await deny(head({ path: '/v1/other' })), 'route_not_allowed');
  assert.strictEqual(await deny(head({ query: 'x=1' })), 'query_not_allowed');
  assert.strictEqual(await deny(head({}, [{ name: 'x-beta', value: 'feature-a,web-search' }])), 'header_value_not_allowed');
  assert.strictEqual(await deny({ permitted_body_modes: [], unavailable_body_modes: [{ mode: WHOLE, reason: 'HTTP_BODY_UNAVAILABLE_REASON_ENCODED' }] }), 'body_unreadable');
  const lines = s.records('sb-1');
  assert.deepStrictEqual(lines.map(l => l.reason), ['route_not_allowed', 'query_not_allowed', 'header_value_not_allowed', 'body_unreadable']);
  assert.strictEqual(lines[3].detail, 'encoded');
});

test('gövdesiz yan yol gövdeye bakılmadan geçer; gövdeyle gelirse reddedilir', async t => {
  const s = await start(t);
  const pre = over => reqPreflight({ request: { target: { host: 'api.example.test', method: 'GET', path: '/ping', query: '' }, headers: [] }, permitted_body_modes: [], limits: {}, ...over });
  const a = session(s.hooks, 'EvaluateHttpRequestHook');
  a.send(pre({ unavailable_body_modes: BODYLESS }));
  assert.ok((await a.next()).data.preflight_result.continue_without_body);
  assert.ok((await a.next()).end);
  const b = session(s.hooks, 'EvaluateHttpRequestHook');
  b.send(pre({ permitted_body_modes: [WHOLE], limits: { max_whole_body_bytes: '1024' } }));
  assert.strictEqual((await b.next()).data.preflight_result.inspect.whole_body.max_body_bytes, '1024');
  b.send({ whole_body: { data: Buffer.from('x') } });
  assert.strictEqual((await b.next()).data.deny.diagnostics.reason_code, 'body_not_allowed');
  // Gövde biçimi sunulmadı ve gövdesiz olduğu da bildirilmedi: istek geçmez.
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send(pre({ unavailable_body_modes: [{ mode: WHOLE, reason: 'HTTP_BODY_UNAVAILABLE_REASON_NO_TRANSFORM' }] }));
  assert.strictEqual((await c.next()).data.deny.diagnostics.reason_code, 'body_not_allowed');
  assert.deepStrictEqual(s.records('sb-1').map(l => l.decision), ['allow', 'deny', 'deny']);
});

test('record kipi hiçbir isteği reddetmez; kuralın kararı ve görülen yollar kayda girer', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send(reqPreflight({}, spec('record')));
  await c.next();
  const sent = Buffer.from(JSON.stringify({ ...GOOD_BODY, model: 'model-b', service_tier: 'priority' }));
  c.send({ whole_body: { data: sent } });
  assert.ok((await c.next()).data.whole_body_result.unchanged, 'gövde değiştirilmeden geçer');
  const d = session(s.hooks, 'EvaluateHttpRequestHook');
  d.send(reqPreflight({ request: { target: { host: 'other.example.test', method: 'GET', path: '/x' }, headers: [] } }, spec('record')));
  assert.ok((await d.next()).data.preflight_result.continue_without_body);
  const [a, b] = s.records('sb-1');
  assert.deepStrictEqual([a.decision, a.would_deny, a.reason], ['allow', 'value_not_allowed', undefined]);
  assert.ok(a.paths.includes('service_tier') && !a.paths.some(p => p.startsWith('messages[]')));
  assert.deepStrictEqual([b.decision, b.would_deny], ['allow', 'route_not_allowed']);
});

test('kayıt yazılamazsa istek geçmez', async t => {
  const s = await start(t, { record: { write() { throw new Error('disk dolu'); } } });
  for (const cfg of [spec(), spec('record')]) {
    const c = session(s.hooks, 'EvaluateHttpRequestHook');
    // Kurala uyan (geçecek) bir istek: kayıt yazılamadığı için reddedilir.
    c.send(reqPreflight({ request: { target: { host: 'api.example.test', method: 'GET', path: '/ping', query: '' }, headers: [] }, permitted_body_modes: [], unavailable_body_modes: BODYLESS }, cfg));
    assert.strictEqual((await c.next()).data.deny.diagnostics.reason_code, 'record_failed');
  }
});

test('yeniden yazılınca sınırı aşan gövde reddedilir', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send(reqPreflight({ limits: { max_whole_body_bytes: '200' } }));
  assert.strictEqual((await c.next()).data.preflight_result.inspect.whole_body.max_body_bytes, '200');
  // 1e15 yeniden yazılınca 16 basamak olur: 200 bayttan kısa gövde 200 baytı aşar.
  const text = '{"model":"model-a","effort":"medium","messages":[' + Array(25).fill('1e15').join(',') + ']}';
  assert.ok(text.length < 200);
  c.send({ whole_body: { data: Buffer.from(text) } });
  assert.strictEqual((await c.next()).data.deny.diagnostics.reason_code, 'body_too_large');
});

test('gövdeden sonra başlık (trailer) taşıyan istek reddedilir', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send(reqPreflight());
  await c.next();
  c.send({ whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)), trailers: [{ name: 'x-late', value: 'gizli-deger' }] } });
  assert.strictEqual((await c.next()).data.deny.diagnostics.reason_code, 'trailers_not_allowed');
  const g = session(s.hooks, 'EvaluateHttpRequestHook');
  g.send(reqPreflight({ request: { target: { host: 'api.example.test', method: 'GET', path: '/ping', query: '' }, headers: [] }, permitted_body_modes: [WHOLE], limits: { max_whole_body_bytes: '1024' } }));
  await g.next();
  g.send({ whole_body: { data: Buffer.alloc(0), trailers: [{ name: 'x-late', value: '1' }] } });
  assert.strictEqual((await g.next()).data.deny.diagnostics.reason_code, 'trailers_not_allowed');
  const lines = s.records('sb-1');
  assert.deepStrictEqual(lines.map(l => [l.reason, l.trailer_names]), [['trailers_not_allowed', ['x-late']], ['trailers_not_allowed', ['x-late']]]);
  assert.ok(!fs.readFileSync(path.join(s.dir, 'sb-1.jsonl'), 'utf8').includes('gizli-deger'));
});

test('geçersiz kuralla gelen istek reddedilir', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send(reqPreflight({}, { version: 1, mode: 'enforce', routes: [] }));
  assert.strictEqual((await c.next()).data.deny.diagnostics.reason_code, 'config_invalid');
});

test('reddetme kipinde gövdesi serbest yan yol taşıyan kural geçersizdir: ValidateConfig reddeder ve o kuralla gelen istek reddedilir; kayıt kipinde geçerlidir', async t => {
  const s = await start(t);
  const withFree = mode => { const c = spec(mode); c.routes.push({ id: 'events', host: 'api.example.test', method: 'POST', path: '/events', kind: 'side', body: 'any' }); return c; };
  const bad = (await unary(s.base, 'ValidateConfig', { config: struct(withFree('enforce')) })).data;
  assert.strictEqual(bad.valid, false);
  assert.match(bad.reason, /route events: an enforcing rule cannot have a side route with a free body/);
  assert.strictEqual((await unary(s.base, 'ValidateConfig', { config: struct(withFree('record')) })).data.valid, true);
  // Ağ geçidi doğrulamayı atlasa da kural akışın açılışında yeniden sınanır: serbest yola giden istek de, model isteği de reddedilir.
  const side = session(s.hooks, 'EvaluateHttpRequestHook');
  side.send(reqPreflight({ request: { target: { scheme: 'https', host: 'api.example.test', port: 443, method: 'POST', path: '/events', query: '' }, headers: [] } }, withFree('enforce')));
  assert.strictEqual((await side.next()).data.deny.diagnostics.reason_code, 'config_invalid');
  const model = session(s.hooks, 'EvaluateHttpRequestHook');
  model.send(reqPreflight({}, withFree('enforce')));
  assert.strictEqual((await model.next()).data.deny.diagnostics.reason_code, 'config_invalid');
});

test('karar verilmeden kapanan akış da istek sonu satırı bırakır: oturum sonu olayı gelmese de istek kayıttan kaybolmaz', () => {
  const headFail = { request: { target: { host: 'api.example.test', method: 'POST', path: '/v1/messages', query: 'probe=1' }, headers: [{ name: 'x-other', value: '1' }] } };
  // Akışın üç kapanma yolu; her birinde gövdesi beklenen istek (record kipi, baş şartına takılmış) tek bir satır bırakır.
  for (const [event, reason] of [['end', 'stream_end'], ['error', 'stream_error'], ['cancelled', 'stream_cancelled']]) {
    const { h, lines } = direct();
    const st = fakeStream();
    h.requestHook(st);
    st.emit('data', reqPreflight(headFail, spec('record')));
    assert.ok(st.out[0].preflight_result.inspect.whole_body, event);
    st.emit(event, new Error('kapandı'));
    // Satır, isteğin başında görülenleri de taşır: hedef, sorgu, başlık adları, isteği yapan ikili, kuralın ilk nedeni.
    assert.deepStrictEqual(lines.map(l => [l.kind, l.reason, l.route, l.would_deny, l.path, l.query, l.header_names, l.binary, l.request_id, l.sandbox, l.decision]),
      [['request_end', reason, 'messages', 'query_not_allowed', '/v1/messages', 'probe=1', ['x-other'], '/usr/bin/tool', 'req-1', 'box', undefined]], event);
    // Aynı akışta ikinci bir kapanma olayı ya da geç gelen gövde ikinci satır yazmaz.
    st.emit('cancelled'); st.emit('error', new Error('yine')); st.emit('end');
    st.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
    assert.strictEqual(lines.length, 1, event);
  }
  // Baş şartına takılmamış, gövdesi beklenen istek de (iki kipte) satır bırakır; "reddedilecek" işareti taşımaz.
  for (const mode of ['record', 'enforce']) {
    const { h, lines } = direct();
    const st = fakeStream();
    h.requestHook(st);
    st.emit('data', reqPreflight({}, spec(mode)));
    st.emit('end');
    assert.deepStrictEqual(lines.map(l => [l.kind, l.reason, l.route, l.would_deny, l.path]), [['request_end', 'stream_end', 'messages', undefined, '/v1/messages']], mode);
    assert.ok(st.closed);
  }
  // Oturum sonu olayı geldiyse satırı o yazar; ardından kapanan akış ikinci satır yazmaz.
  {
    const { h, lines } = direct();
    const st = fakeStream();
    h.requestHook(st);
    st.emit('data', reqPreflight(headFail, spec('record')));
    st.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_DOWNSTREAM_DISCONNECT' } });
    st.emit('end');
    assert.deepStrictEqual(lines.map(l => [l.kind, l.reason, l.query, l.header_names]), [['request_end', 'downstream_disconnect', 'probe=1', ['x-other']]]);
  }
  // Kararı verilmiş istekte kapanan akış satır yazmaz; hiç istek görmemiş akış da yazmaz.
  {
    const { h, lines } = direct();
    const st = fakeStream();
    h.requestHook(st);
    st.emit('data', reqPreflight({}, spec('record')));
    st.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
    st.emit('end'); st.emit('error', new Error('geç'));
    assert.deepStrictEqual(lines.map(l => l.kind), ['request']);
    const empty = fakeStream();
    h.requestHook(empty);
    empty.emit('end'); empty.emit('cancelled');
    assert.strictEqual(lines.length, 1);
  }
});

test('kapanan akışın istek sonu satırı yazılamazsa işaret bırakılır', () => {
  const dropped = [];
  const rec = { write() { throw Object.assign(new Error('record file is full'), { code: 'RECORD_FULL' }); }, noteDropped(id, what) { dropped.push([id, what]); } };
  const { h } = direct(rec);
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', reqPreflight({}, spec('record')));
  st.emit('cancelled');
  assert.deepStrictEqual(dropped, [['sb-1', 'request_end']]);
});

test('isteğin nasıl bittiği kayda girer', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send(reqPreflight());
  await c.next();
  c.send({ session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_DOWNSTREAM_DISCONNECT' } });
  assert.ok((await c.next()).end);
  assert.deepStrictEqual(s.records('sb-1').map(l => [l.kind, l.reason]), [['request_end', 'downstream_disconnect']]);
});

const SSE = 'event: message_start\ndata: {"type":"message_start","message":{"model":"model-a","usage":{"input_tokens":3,"service_tier":"standard"}}}\n\n' +
  'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"gizli çıktı"}}\n\n' +
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';

test('içerik türü başlığı olmayan model yanıtının alanları da kayda girer', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpResponseHook');
  const pre = resPreflight();
  pre.preflight.response.headers = pre.preflight.response.headers.filter(h => h.name !== 'content-type');
  c.send(pre);
  assert.ok((await c.next()).data.preflight_result.inspect.duplex);
  c.send({ begin: {} });
  assert.ok((await c.next()).data.output_start);
  const bytes = Buffer.from(SSE);
  const out = [];
  for (let i = 0; i < bytes.length; i += 3) { c.send({ input_chunk: { data: bytes.subarray(i, i + 3) } }); out.push((await c.next()).data.output_chunk.data); }
  assert.ok(Buffer.concat(out).equals(bytes), 'yanıt bayt bayt aynı');
  c.send({ input_end: {} });
  assert.ok((await c.next()).data.finish);
  const [line] = s.records('sb-1');
  assert.strictEqual(line.content_type, undefined);
  assert.deepStrictEqual(line.fields, { models: ['model-a'], complete: true, events: 4, usage: { input_tokens: 3, output_tokens: 9 }, service_tier: 'standard', stop_reason: 'end_turn', format: 'sse', format_from: 'body' });
});

test('model yanıtı parça parça ve değişmeden iletilir; kayda çıkarılmış alanlar girer', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpResponseHook');
  c.send(resPreflight());
  assert.ok((await c.next()).data.preflight_result.inspect.duplex);
  c.send({ begin: {} });
  assert.ok((await c.next()).data.output_start);
  const bytes = Buffer.from(SSE);
  const out = [];
  for (let i = 0; i < bytes.length; i += 37) { c.send({ input_chunk: { data: bytes.subarray(i, i + 37) } }); out.push((await c.next()).data.output_chunk.data); }
  assert.ok(Buffer.concat(out).equals(bytes), 'yanıt bayt bayt aynı');
  c.send({ input_end: {} });
  assert.ok((await c.next()).data.finish);
  assert.ok((await c.next()).end, 'gövde bitince servis akışı kapatır');
  const [line] = s.records('sb-1');
  assert.deepStrictEqual([line.kind, line.route, line.status, line.body, line.bytes, line.end, line.complete_body], ['response', 'messages', 200, 'duplex', bytes.length, 'complete', true]);
  assert.deepStrictEqual(line.headers, { 'x-limit-status': 'allowed' });
  assert.deepStrictEqual(line.fields, { models: ['model-a'], complete: true, events: 4, usage: { input_tokens: 3, output_tokens: 9 }, service_tier: 'standard', stop_reason: 'end_turn', format: 'sse' });
  const raw = fs.readFileSync(path.join(s.dir, 'sb-1.jsonl'), 'utf8');
  assert.ok(!raw.includes('gizli') && !raw.includes('kayda-girmez'));
});

test('yarıda kesilen yanıt kayda kesildiği haliyle girer', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpResponseHook');
  c.send(resPreflight());
  await c.next();
  c.send({ begin: {} });
  await c.next();
  c.send({ input_chunk: { data: Buffer.from(SSE.slice(0, 140)) } });
  await c.next();
  c.send({ session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_DOWNSTREAM_DISCONNECT' } });
  assert.ok((await c.next()).end);
  const [line] = s.records('sb-1');
  assert.deepStrictEqual([line.end, line.complete_body, line.fields.complete, line.fields.models], ['downstream_disconnect', undefined, false, ['model-a']]);
});

test('supervisor akışı session_end göndermeden kapatırsa yanıt satırı yine yazılır', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpResponseHook');
  c.send(resPreflight());
  await c.next();
  c.close();
  assert.ok((await c.next()).end);
  assert.deepStrictEqual(s.records('sb-1').map(l => [l.kind, l.end]), [['response', 'stream_closed']]);
});

test('yan yolun ve listede olmayan hedefin yanıtına bakılmaz ama durum kodu kayda girer', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpResponseHook');
  c.send(resPreflight({ response: { target: { host: 'api.example.test', method: 'GET', path: '/ping' }, status_code: 429, headers: [] } }));
  assert.ok((await c.next()).data.preflight_result.continue_without_body);
  assert.ok((await c.next()).end);
  const [line] = s.records('sb-1');
  assert.deepStrictEqual([line.route, line.status, line.body, line.end], ['ping', 429, 'none', 'not_inspected']);
});

test('akışsız hata yanıtı tamamı okunarak kayda girer', async t => {
  const s = await start(t);
  const c = session(s.hooks, 'EvaluateHttpResponseHook');
  c.send(resPreflight({ response: { target: { host: 'api.example.test', method: 'POST', path: '/v1/messages' }, status_code: 429, headers: [{ name: 'content-type', value: 'application/json' }] },
    permitted_body_modes: [WHOLE], limits: { max_whole_body_bytes: '65536' } }));
  assert.strictEqual((await c.next()).data.preflight_result.inspect.whole_body.max_body_bytes, '65536');
  c.send({ whole_body: { data: Buffer.from('{"type":"error","error":{"type":"rate_limit_error","message":"m"}}') } });
  assert.ok((await c.next()).data.whole_body_result.unchanged);
  assert.ok((await c.next()).end);
  const [line] = s.records('sb-1');
  assert.deepStrictEqual([line.status, line.body, line.end, line.fields.error_type, line.fields.complete], [429, 'whole', 'complete', 'rate_limit_error', false]);
});

// --- Kimlik doğrulama ---
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
function gatewayKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const token = claims => { const input = b64({ typ: TYP, alg: 'EdDSA' }) + '.' + b64({ iss: 'openshell-gateway:gw', aud: 'urn:guard', exp: Math.floor(Date.now() / 1000) + 300, ...claims });
    return input + '.' + crypto.sign(null, Buffer.from(input), privateKey).toString('base64url'); };
  return { verify: verifier({ publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }), gatewayId: 'gw', audience: 'urn:guard' }), token };
}
const bearerMd = token => { const md = new grpc.Metadata(); md.set('authorization', 'Bearer ' + token); return md; };

test('kimlik doğrulama açıkken belirteçsiz, yanlış türde ya da başka anahtarla imzalı çağrı reddedilir', async t => {
  const k = gatewayKey();
  const other = gatewayKey();
  const s = await start(t, { verify: k.verify, audience: 'urn:guard' });
  const hook = async md => { const c = session(s.hooks, 'EvaluateHttpRequestHook', md); c.send(reqPreflight()); return c.next(); };
  assert.strictEqual((await hook()).error.code, grpc.status.UNAUTHENTICATED);
  assert.strictEqual((await hook(bearerMd(k.token({ caller_kind: 'gateway' })))).error.code, grpc.status.UNAUTHENTICATED);
  assert.strictEqual((await hook(bearerMd(other.token({ caller_kind: 'supervisor', sandbox_id: 'sb-1' })))).error.code, grpc.status.UNAUTHENTICATED);
  assert.strictEqual((await unary(s.base, 'Describe', {})).error.code, grpc.status.UNAUTHENTICATED);
  assert.strictEqual((await unary(s.base, 'ValidateConfig', { config: struct(spec()) })).error.code, grpc.status.UNAUTHENTICATED);
  assert.strictEqual((await unary(s.base, 'ValidateConfig', { config: struct(spec()) }, bearerMd(k.token({ caller_kind: 'gateway' })))).data.valid, true);
  // Yanıt kancası da yalnızca supervisor belirtecini kabul eder.
  for (const md of [undefined, bearerMd(k.token({ caller_kind: 'gateway' }))]) {
    const res = session(s.hooks, 'EvaluateHttpResponseHook', md);
    res.send(resPreflight());
    assert.strictEqual((await res.next()).error.code, grpc.status.UNAUTHENTICATED);
  }
  assert.ok(!fs.existsSync(path.join(s.dir, 'sb-1.jsonl')), 'reddedilen çağrı kayda yazamaz');
  const d = await unary(s.base, 'Describe', {}, bearerMd(k.token({ caller_kind: 'gateway' })));
  assert.strictEqual(d.data.expected_audience, 'urn:guard');
  assert.ok((await hook(bearerMd(k.token({ caller_kind: 'supervisor', sandbox_id: 'sb-1' })))).data.preflight_result.inspect);
});

test('bir sandbox başka bir sandbox adına istek gösteremez', async t => {
  const k = gatewayKey();
  const s = await start(t, { verify: k.verify, audience: 'urn:guard' });
  const c = session(s.hooks, 'EvaluateHttpRequestHook', bearerMd(k.token({ caller_kind: 'supervisor', sandbox_id: 'sb-evil' })));
  c.send(reqPreflight());
  assert.strictEqual((await c.next()).data.deny.diagnostics.reason_code, 'caller_mismatch');
  assert.ok(!fs.existsSync(path.join(s.dir, 'sb-1.jsonl')), 'başka sandbox\'ın kaydına satır eklenmez');
  assert.deepStrictEqual(s.records('sb-evil').map(l => l.reason), ['caller_mismatch']);
});

test('TLS: sunucu sertifikasıyla bağlanılır, belirteç TLS üzerinden doğrulanır', { skip: spawnSync('openssl', ['version']).status !== 0 && 'openssl yok' }, async t => {
  const dir = tmp();
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const k = gatewayKey();
  const s = await start(t, { verify: k.verify, audience: 'urn:guard', clientHost: 'localhost',
    serverCreds: grpc.ServerCredentials.createSsl(null, [{ private_key: fs.readFileSync(key), cert_chain: fs.readFileSync(cert) }], false),
    clientCreds: grpc.credentials.createSsl(fs.readFileSync(cert)) });
  const d = await unary(s.base, 'Describe', {}, bearerMd(k.token({ caller_kind: 'gateway' })));
  assert.ifError(d.error);
  assert.strictEqual(d.data.expected_audience, 'urn:guard');
});

test('komut satırı: yalnızca yerel adres; TLS ve belirteç seçenekleri, sabitlenmiş kural klasörü ya da okuma grubu eksikse başlamaz', () => {
  const full = ['--listen', '127.0.0.1:5000', '--record-dir', '/x', '--tls-cert', 'c', '--tls-key', 'k', '--jwt-public-key', 'p', '--gateway-id', 'g', '--audience', 'a', '--rules-dir', '/r', '--record-group', '977'];
  assert.strictEqual(parseArgs(full).insecure, false);
  assert.strictEqual(parseArgs(full).rulesDir, '/r');
  assert.strictEqual(parseArgs(full).recordGroup, 977);
  assert.throws(() => parseArgs(full.slice(0, -2)), /--record-group is required/);
  assert.throws(() => parseArgs([...full.slice(0, -2), '--record-group', 'eval']), /numeric group id/);
  for (const bad of ['0', '010', '-1']) assert.throws(() => parseArgs([...full.slice(0, -2), '--record-group', bad]), /numeric group id above 0/, bad);
  assert.throws(() => parseArgs([...full.slice(0, -4), '--record-group', '977']), /--rules-dir is required/);
  assert.strictEqual(parseArgs(['--listen', '127.0.0.1:5000', '--record-dir', '/x', '--insecure-local']).recordGroup, undefined);
  assert.strictEqual(parseArgs(['--listen', '127.0.0.1:5000', '--record-dir', '/x', '--record-group', '5', '--insecure-local']).recordGroup, 5);
  assert.strictEqual(parseArgs(['--listen', '127.0.0.1:5000', '--record-dir', '/x', '--rules-dir', '/r', '--insecure-local']).rulesDir, '/r');
  assert.throws(() => parseArgs(['--listen', '127.0.0.1:5000', '--record-dir', '/x', '--rules-dir', '', '--insecure-local']), /--rules-dir must not be empty/);
  assert.strictEqual(parseArgs(['--listen', '127.0.0.1:5000', '--record-dir', '/x', '--insecure-local']).insecure, true);
  assert.throws(() => parseArgs(['--listen', '0.0.0.0:5000', '--record-dir', '/x', '--insecure-local']), /--listen/);
  assert.throws(() => parseArgs(['--listen', '127.0.0.1:5000', '--record-dir', '/x']), /required/);
  assert.throws(() => parseArgs(full.slice(0, -6)), /required/);
  assert.throws(() => parseArgs([...full, '--insecure-local']), /cannot be combined/);
  assert.throws(() => parseArgs(['--listen', '127.0.0.1:5000', '--insecure-local']), /record-dir/);
  assert.throws(() => parseArgs([...full, '--verbose']), /unknown/);
});

// --- İşleyicilerin doğrudan sınanması: gRPC akışının yerine geçen sahte bir akış ---
// Kayıt kipi bir gözlemdir: izin listesi ondan yazılır. Bilinen bir model yolunda istek sorgu ya da başlık şartına
// takıldığında gövdesi yine okunmalıdır; yoksa o isteğin gövde alanları kayda girmez ve gözlem yinelenmek zorunda kalır.
test('record kipi: model yolunda sorgu ya da başlık şartına takılan isteğin gövdesi yine okunur; kararda ilk neden kalır', async t => {
  const s = await start(t);
  const rec = spec('record');
  const target = over => ({ host: 'api.example.test', method: 'POST', path: '/v1/messages', query: '', ...over });
  const body = Buffer.from(JSON.stringify({ ...GOOD_BODY, model: 'model-b', service_tier: 'priority' }));
  // Sorgu listede değil.
  const a = session(s.hooks, 'EvaluateHttpRequestHook');
  a.send(reqPreflight({ request: { target: target({ query: 'x=1' }), headers: [{ name: 'content-type', value: 'application/json' }] } }, rec));
  assert.strictEqual((await a.next()).data.preflight_result.inspect.whole_body.max_body_bytes, String(MAX_PAYLOAD));
  a.send({ whole_body: { data: body } });
  assert.ok((await a.next()).data.whole_body_result.unchanged, 'gövde değiştirilmeden geçer');
  assert.ok((await a.next()).end);
  // Başlık listede değil; gövde de kurala uymuyor: kayıtta ilk takılan neden (başlık) kalır.
  const b = session(s.hooks, 'EvaluateHttpRequestHook');
  b.send(reqPreflight({ request: { target: target(), headers: [{ name: 'x-other', value: 'GIZLI-deger' }] } }, rec));
  assert.ok((await b.next()).data.preflight_result.inspect.whole_body);
  b.send({ whole_body: { data: body } });
  assert.ok((await b.next()).data.whole_body_result.unchanged);
  assert.ok((await b.next()).end);
  // Kurala uyan gövde de aynı nedenle işaretlenir: baş şartı gövdeyle düzelmez.
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send(reqPreflight({ request: { target: target({ query: 'x=1' }), headers: [] } }, rec));
  await c.next();
  c.send({ whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
  assert.ok((await c.next()).data.whole_body_result.unchanged);
  assert.ok((await c.next()).end);
  const lines = s.records('sb-1');
  assert.deepStrictEqual(lines.map(l => [l.kind, l.decision, l.would_deny, l.detail, l.reason, l.route]), [
    ['request', 'allow', 'query_not_allowed', undefined, undefined, 'messages'],
    ['request', 'allow', 'header_not_allowed', 'x-other', undefined, 'messages'],
    ['request', 'allow', 'query_not_allowed', undefined, undefined, 'messages']]);
  for (const l of lines.slice(0, 2)) {
    assert.ok(l.paths.includes('service_tier') && l.paths.includes('model'), 'görülen yollar kayda girer');
    assert.deepStrictEqual(l.observed, { model: ['model-b'], effort: ['medium'] });
    assert.strictEqual(l.body_bytes, body.length);
  }
  assert.deepStrictEqual(lines[2].observed, { model: ['model-a'], effort: ['medium'] });
  assert.ok(!fs.readFileSync(path.join(s.dir, 'sb-1.jsonl'), 'utf8').includes('GIZLI'));
});

test('record kipi: baş şartına takılan istekte gövde okunamıyorsa, yan yolda ve yolu bilinmeyen istekte gövde istenmez', async t => {
  const s = await start(t);
  const rec = spec('record');
  const go = async over => { const c = session(s.hooks, 'EvaluateHttpRequestHook'); c.send(reqPreflight(over, rec)); const r = (await c.next()).data; assert.ok((await c.next()).end); return Object.keys(r.preflight_result || r)[0]; };
  const model = { target: { host: 'api.example.test', method: 'POST', path: '/v1/messages', query: 'x=1' }, headers: [] };
  // Gövde biçimi sunulmadı (sıkıştırılmış gövde).
  assert.strictEqual(await go({ request: model, permitted_body_modes: [], unavailable_body_modes: [{ mode: WHOLE, reason: 'HTTP_BODY_UNAVAILABLE_REASON_ENCODED' }] }), 'continue_without_body');
  // Gövdenin tamamı için sınır sunulmadı.
  assert.strictEqual(await go({ request: model, limits: { max_whole_body_bytes: '0' } }), 'continue_without_body');
  // Yan yol: gövdesine bakılmaz.
  assert.strictEqual(await go({ request: { target: { host: 'api.example.test', method: 'GET', path: '/ping', query: 'x=1' }, headers: [] } }), 'continue_without_body');
  // Kuralda yolu olmayan istek.
  assert.strictEqual(await go({ request: { target: { host: 'api.example.test', method: 'POST', path: '/v1/other', query: '' }, headers: [] } }), 'continue_without_body');
  const lines = s.records('sb-1');
  assert.deepStrictEqual(lines.map(l => [l.decision, l.would_deny, l.route, l.paths, l.body_bytes]), [
    ['allow', 'query_not_allowed', 'messages', undefined, undefined],
    ['allow', 'query_not_allowed', 'messages', undefined, undefined],
    ['allow', 'query_not_allowed', 'ping', undefined, undefined],
    ['allow', 'route_not_allowed', undefined, undefined, undefined]]);
});

test('enforce kipi: baş şartına takılan model isteği gövdesi istenmeden reddedilir', () => {
  for (const request of [{ target: { host: 'api.example.test', method: 'POST', path: '/v1/messages', query: 'x=1' }, headers: [] },
    { target: { host: 'api.example.test', method: 'POST', path: '/v1/messages', query: '' }, headers: [{ name: 'x-other', value: '1' }] }]) {
    const { h, lines } = direct();
    const st = fakeStream();
    h.requestHook(st);
    st.emit('data', reqPreflight({ request }));
    assert.deepStrictEqual(Object.keys(st.out[0]), ['deny']);
    assert.ok(st.closed);
    st.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
    assert.strictEqual(st.out.length, 1, 'retten sonra gövde işlenmez');
    assert.deepStrictEqual(lines.map(l => [l.decision, l.paths, l.observed]), [['deny', undefined, undefined]]);
  }
});

test('record kipi: baş şartına takılan isteğin gövdesi gelmeden oturum biterse neden ve yol istek sonu satırında kalır', () => {
  const { h, lines } = direct();
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', reqPreflight({ request: { target: { host: 'api.example.test', method: 'POST', path: '/v1/messages', query: '' }, headers: [{ name: 'x-other', value: '1' }] } }, spec('record')));
  assert.ok(st.out[0].preflight_result.inspect.whole_body);
  st.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_DOWNSTREAM_DISCONNECT' } });
  assert.deepStrictEqual(lines.map(l => [l.kind, l.reason, l.route, l.would_deny, l.detail, l.request_id, l.sandbox]),
    [['request_end', 'downstream_disconnect', 'messages', 'header_not_allowed', 'x-other', 'req-1', 'box']]);
  // Baş şartına takılmayan istekte istek sonu satırı "reddedilecek" işareti taşımaz.
  const ok = fakeStream();
  h.requestHook(ok);
  ok.emit('data', reqPreflight({}, spec('record')));
  ok.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_DOWNSTREAM_DISCONNECT' } });
  assert.deepStrictEqual([lines[1].kind, lines[1].route, lines[1].would_deny, lines[1].detail], ['request_end', 'messages', undefined, undefined]);
});

test('kuralın gözlenecek diye yazdığı istek başlıklarının değerleri kayda girer; ötekilerin değeri girmez', () => {
  const cfg = spec('record');
  cfg.routes[0].headers = { allow: ['content-type', 'x-feature'], tokens: { 'x-beta': ['feature-a'] }, observe: ['x-beta', 'x-feature'] };
  const { h, lines } = direct();
  const st = fakeStream();
  h.requestHook(st);
  // x-beta kuralın reddedeceği bir değer taşıyor: gözlem karardan bağımsızdır.
  st.emit('data', reqPreflight({ request: { target: { host: 'api.example.test', method: 'POST', path: '/v1/messages', query: '' },
    headers: [{ name: 'content-type', value: 'GIZLI/tur' }, { name: 'x-beta', value: 'feature-a, web-search' }, { name: 'x-feature', value: 'on' }, { name: 'x-feature', value: 'on' }] } }, cfg));
  st.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
  assert.deepStrictEqual(lines.map(l => [l.kind, l.would_deny, l.detail, l.header_values, l.header_values_truncated]),
    [['request', 'header_value_not_allowed', 'x-beta', { 'x-beta': ['feature-a, web-search'], 'x-feature': ['on'] }, undefined]]);
  assert.ok(!JSON.stringify(lines).includes('GIZLI'));
  // Kesilen değer işaretlenir (bir başlık değeri en çok 1024 karakter yazılır).
  const long = fakeStream();
  h.requestHook(long);
  long.emit('data', reqPreflight({ request: { target: { host: 'api.example.test', method: 'POST', path: '/v1/messages', query: '' }, headers: [{ name: 'x-feature', value: 'v'.repeat(1500) }] } }, cfg));
  long.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
  assert.deepStrictEqual([lines[1].header_values['x-feature'][0].length, lines[1].header_values_truncated], [1024, true]);
  // Gözlem listesi olmayan kuralda alan hiç yazılmaz.
  const plain = fakeStream();
  h.requestHook(plain);
  plain.emit('data', reqPreflight({}, spec('record')));
  plain.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
  assert.ok(!('header_values' in lines[2]) && !('header_values_truncated' in lines[2]));
});

test('yanıt başlıklarının adları kayda girer, değerleri girmez', () => {
  const { h, lines } = direct();
  const rs = fakeStream();
  h.responseHook(rs);
  rs.emit('data', resPreflight({ response: { target: { host: 'api.example.test', method: 'GET', path: '/ping' }, status_code: 200,
    headers: [{ name: 'x-limit-status', value: 'GIZLI-a' }, { name: 'content-type', value: 'application/json' }, { name: 'x-limit-status', value: 'GIZLI-b' }, { name: 'x-"bad\nname', value: 'v' }] } }));
  assert.deepStrictEqual(lines.map(l => [l.kind, l.header_names]), [['response', ['content-type', 'x-?bad?name', 'x-limit-status']]]);
  assert.ok(!JSON.stringify(lines).includes('GIZLI'));
  // Sınır: en çok 128 başlık satırına bakılır.
  const many = fakeStream();
  h.responseHook(many);
  many.emit('data', resPreflight({ response: { target: { host: 'api.example.test', method: 'GET', path: '/ping' }, status_code: 200,
    headers: Array.from({ length: 300 }, (_, i) => ({ name: 'h-' + String(i).padStart(3, '0'), value: 'v' })) } }));
  assert.strictEqual(lines[1].header_names.length, 128);
});

function fakeStream({ writeOk = () => true } = {}) {
  const st = new EventEmitter();
  Object.assign(st, { metadata: new grpc.Metadata(), out: [], paused: 0, resumed: 0, closed: false,
    write(m) { st.out.push(m); return writeOk(m); }, end() { st.closed = true; }, pause() { st.paused++; }, resume() { st.resumed++; } });
  return st;
}
function direct(record, pins = null) {
  const lines = [];
  const rec = record || { write(id, ev) { lines.push({ id, ...ev }); } };
  return { h: handlers({ grpc, record: rec, verify: null, pins, log: () => {} }), lines };
}
const pingPreflight = (cfg, over = {}) => reqPreflight({ request: { target: { host: 'api.example.test', method: 'GET', path: '/ping', query: '' }, headers: [] },
  permitted_body_modes: [], unavailable_body_modes: BODYLESS, ...over }, cfg);

test('kuralda adı yazılmamış başlık değeri kayda girmez: içerik kodlaması ve türü yalnızca sınıf olarak yazılır', () => {
  const { h, lines } = direct();
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', reqPreflight({ request: { target: { host: 'api.example.test', method: 'POST', path: '/v1/messages', query: '' },
    headers: [{ name: 'content-encoding', value: 'GIZLI-kodlama' }] } }));
  const rs = fakeStream();
  h.responseHook(rs);
  rs.emit('data', resPreflight({ response: { target: { host: 'api.example.test', method: 'GET', path: '/ping' }, status_code: 200, headers: [{ name: 'content-type', value: 'text/event-stream; x=GIZLI-tur' }] } }));
  const zs = fakeStream();
  h.requestHook(zs);
  zs.emit('data', pingPreflight(spec(), { request: { target: { host: 'api.example.test', method: 'GET', path: '/ping', query: '' }, headers: [{ name: 'content-encoding', value: ' ZSTD ' }] } }));
  assert.deepStrictEqual(lines.map(l => [l.kind, l.content_encoding, l.content_type]), [['request', 'other', undefined], ['response', undefined, 'sse'], ['request', 'zstd', undefined]]);
  assert.ok(!JSON.stringify(lines).includes('GIZLI'));
});

test('ikinci preflight kuralı ya da sandbox\'ı değiştiremez: istek reddedilir (record kipinde de)', () => {
  for (const mode of ['enforce', 'record']) {
    const { h, lines } = direct();
    const st = fakeStream();
    h.requestHook(st);
    st.emit('data', reqPreflight({}, spec(mode)));
    assert.ok(st.out[0].preflight_result.inspect);
    st.emit('data', reqPreflight({ context: context({ sandbox_id: 'sb-other' }) }, { version: 1, mode: 'record', routes: spec().routes }));
    assert.strictEqual(st.out[1].deny.diagnostics.reason_code, 'protocol_error', mode);
    st.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
    assert.strictEqual(st.out.length, 2, 'karardan sonra gövde işlenmez');
    assert.deepStrictEqual(lines.map(l => [l.id, l.decision, l.reason]), [['sb-1', 'deny', 'protocol_error']]);
  }
});

test('karardan sonra gelen oturum sonu kayda satır eklemez; karardan önce gelen bir kez yazılır', () => {
  const { h, lines } = direct();
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', pingPreflight(spec()));
  for (let i = 0; i < 5; i++) st.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_NORMAL' } });
  assert.deepStrictEqual(lines.map(l => l.kind), ['request']);
  const w = fakeStream();
  h.requestHook(w);
  w.emit('data', reqPreflight());
  for (let i = 0; i < 5; i++) w.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_DOWNSTREAM_DISCONNECT' } });
  assert.deepStrictEqual(lines.map(l => [l.kind, l.reason]), [['request', undefined], ['request_end', 'downstream_disconnect']]);
});

test('işleyicide beklenmeyen hata: istek reddedilir ve ret kayda yazılır', () => {
  const { h, lines } = direct();
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', reqPreflight());
  // Gövde olayı işlenirken beklenmeyen bir hata taklit edilir.
  st.emit('data', { whole_body: { get data() { throw new Error('taklit'); } } });
  assert.strictEqual(st.out[1].deny.diagnostics.reason_code, 'guard_error');
  assert.ok(st.closed);
  assert.deepStrictEqual(lines.map(l => [l.kind, l.decision, l.reason, l.route]), [['request', 'deny', 'guard_error', 'messages']]);
});

test('yanıt aktarımı geri basınca uyar: çıkış kuyruğu dolunca girdi durur, boşalınca sürer', () => {
  const { h } = direct();
  let full = true;
  const st = fakeStream({ writeOk: m => !(m.output_chunk && full) });
  h.responseHook(st);
  st.emit('data', resPreflight());
  st.emit('data', { begin: {} });
  st.emit('data', { input_chunk: { data: Buffer.from('a') } });
  st.emit('data', { input_chunk: { data: Buffer.from('b') } });
  assert.deepStrictEqual([st.paused, st.resumed, st.listenerCount('drain')], [1, 0, 1]);
  full = false;
  st.emit('drain');
  assert.deepStrictEqual([st.paused, st.resumed, st.listenerCount('drain')], [1, 1, 0]);
  st.emit('data', { input_chunk: { data: Buffer.from('c') } });
  assert.strictEqual(st.paused, 1);
  assert.strictEqual(Buffer.concat(st.out.filter(m => m.output_chunk).map(m => m.output_chunk.data)).toString(), 'abc');
});

test('satır sınırını aşan kayıt ayrıntısı atılır ama istek kayıtsız kalmaz', () => {
  const lines = [];
  const rec = { write(id, ev) { if (ev.header_names) throw Object.assign(new Error('record line too large'), { code: 'LINE_TOO_LARGE' }); lines.push(ev); } };
  const { h } = direct(rec);
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', pingPreflight(spec()));
  assert.ok(st.out[0].preflight_result.continue_without_body, 'istek geçer');
  assert.deepStrictEqual(lines.map(l => [l.kind, l.decision, l.route, l.line_truncated]), [['request', 'allow', 'ping', true]]);
});

test('yanıtta ikinci preflight yok sayılır; yanıt satırı bir kez yazılır', () => {
  const { h, lines } = direct();
  const st = fakeStream();
  h.responseHook(st);
  st.emit('data', resPreflight());
  st.emit('data', resPreflight({ context: context({ sandbox_id: 'sb-other' }) }));
  st.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_UPSTREAM_DISCONNECT' } });
  st.emit('end');
  assert.deepStrictEqual(lines.map(l => [l.id, l.kind, l.end]), [['sb-1', 'response', 'upstream_disconnect']]);
});

test('Describe: karşılanmayan protokol sürümü ya da zorunlu yetenek bildiren ağ geçidi reddedilir', async t => {
  const s = await start(t);
  const HOOKS = 'openshell.supervisor-middleware.http-hooks';
  assert.ifError((await unary(s.base, 'Describe', { gateway: { protocol_version: { major: 1, minor: 3 }, required_capabilities: [HOOKS] } })).error);
  assert.strictEqual((await unary(s.base, 'Describe', { gateway: { protocol_version: { major: 2 } } })).error.code, grpc.status.FAILED_PRECONDITION);
  assert.strictEqual((await unary(s.base, 'Describe', { gateway: { protocol_version: { major: 1 }, required_capabilities: [HOOKS, 'example.unknown'] } })).error.code, grpc.status.FAILED_PRECONDITION);
});

test('ValidateConfig: iç içe geçme sınırını aşan kural geçersiz sayılır ve servis çalışmayı sürdürür', async t => {
  const s = await start(t);
  let v = { stringValue: 'x' };
  // protobuf kitaplığı kendi sınırını (yaklaşık 100 iç içe ileti) aşan iletiyi zaten taşımaz; 40 düzey ona takılmaz.
  for (let i = 0; i < 40; i++) v = { listValue: { values: [v] } };
  const r = await unary(s.base, 'ValidateConfig', { config: { fields: { version: { numberValue: 1 }, deep: v } } });
  assert.ifError(r.error);
  assert.deepStrictEqual([r.data.valid, /too deeply/.test(r.data.reason)], [false, true]);
  assert.strictEqual((await unary(s.base, 'ValidateConfig', { config: struct(spec()) })).data.valid, true, 'servis çalışmayı sürdürür');
});

test('yazılamayan yanıt satırı için işaret bırakılır; yanıt yine de adaya iletilir', () => {
  const dropped = [];
  const lines = [];
  const rec = { write(id, ev) { if (ev.kind === 'response') throw Object.assign(new Error('record file is full'), { code: 'RECORD_FULL' }); lines.push(ev); },
    noteDropped(id, what) { dropped.push([id, what]); } };
  const { h } = direct(rec);
  const st = fakeStream();
  h.responseHook(st);
  st.emit('data', resPreflight());
  st.emit('data', { begin: {} });
  st.emit('data', { input_chunk: { data: Buffer.from('data: {}\n\n') } });
  st.emit('data', { input_end: {} });
  assert.ok(st.out.some(m => m.finish), 'yanıt engellenmez');
  assert.deepStrictEqual(dropped, [['sb-1', 'response']]);
  // İşaret de yazılamazsa servis düşmez.
  rec.noteDropped = () => { throw new Error('ENOSPC'); };
  const st2 = fakeStream();
  h.responseHook(st2);
  st2.emit('data', resPreflight());
  st2.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_UPSTREAM_DISCONNECT' } });
  assert.ok(st2.closed);
});

test('kesilen ayrıntı kayıt satırında işaretlenir (paths_truncated, observed_truncated)', () => {
  const cfg = spec('record');
  cfg.routes[0].body.paths.push('stop[]');
  cfg.routes[0].body.observe.push('stop[]');
  const { h, lines } = direct();
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', reqPreflight({}, cfg));
  const wide = {};
  for (let i = 0; i < 1200; i++) wide['k' + i] = 1;
  st.emit('data', { whole_body: { data: Buffer.from(JSON.stringify({ ...GOOD_BODY, ...wide, stop: Array.from({ length: 70 }, (_, i) => 's' + i) })) } });
  assert.ok(st.out[1].whole_body_result.unchanged, 'record kipinde istek geçer');
  assert.deepStrictEqual([lines[0].paths_truncated, lines[0].observed_truncated, lines[0].paths.length, lines[0].observed['stop[]'].length], [true, true, 1000, 64]);
  // Sığan gövdede işaret yoktur.
  const ok = fakeStream();
  h.requestHook(ok);
  ok.emit('data', reqPreflight({}, cfg));
  ok.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
  assert.deepStrictEqual([lines[1].paths_truncated, lines[1].observed_truncated], [undefined, undefined]);
});

test('yanıt bittikten sonra gelen olaylar işlenmez', () => {
  const { h, lines } = direct();
  const st = fakeStream();
  h.responseHook(st);
  st.emit('data', resPreflight());
  st.emit('data', { begin: {} });
  st.emit('data', { input_chunk: { data: Buffer.from('a') } });
  st.emit('data', { input_end: {} });
  const sent = st.out.length;
  st.emit('data', { input_chunk: { data: Buffer.from('geç') } });
  st.emit('data', { input_end: {} });
  st.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_NORMAL' } });
  assert.strictEqual(st.out.length, sent);
  assert.deepStrictEqual(lines.map(l => [l.kind, l.bytes, l.end]), [['response', 1, 'complete']]);
});

test('yanıt satırı kendi sınırını aşarsa önce başlık adları atılır: kuralda adı yazılı başlıklar ve okunan alanlar kalır', () => {
  const lines = [];
  const rec = { write(id, ev) { if (ev.header_names) throw Object.assign(new Error('record line too large'), { code: 'LINE_TOO_LARGE' }); lines.push(ev); } };
  const { h } = direct(rec);
  const st = fakeStream();
  h.responseHook(st);
  st.emit('data', resPreflight());
  st.emit('data', { begin: {} });
  st.emit('data', { input_end: {} });
  assert.deepStrictEqual(lines.map(l => [l.kind, l.route, l.end, l.line_truncated, 'fields' in l, l.headers, 'header_names' in l]),
    [['response', 'messages', 'complete', true, true, { 'x-limit-status': 'allowed' }, false]]);
});

test('yanıt satırı kendi sınırını aşarsa önce ayrıntı, sonra okunan alanlar atılır; satır yine yazılır', () => {
  const lines = [];
  // Üç deneme sığmaz: tam satır, başlık adları atılmış satır, ayrıntıları atılmış satır.
  let limit = 3;
  const rec = { write(id, ev) { if (limit-- > 0) throw Object.assign(new Error('record line too large'), { code: 'LINE_TOO_LARGE' }); lines.push(ev); } };
  const { h } = direct(rec);
  const st = fakeStream();
  h.responseHook(st);
  st.emit('data', resPreflight());
  st.emit('data', { begin: {} });
  st.emit('data', { input_end: {} });
  assert.deepStrictEqual(lines.map(l => [l.kind, l.route, l.end, l.line_truncated, 'fields' in l, 'headers' in l]), [['response', 'messages', 'complete', true, false, false]]);
});

test('istek satırı yazılamazsa istek reddedilir ve işaret bırakılır', () => {
  const dropped = [];
  const rec = { write() { throw Object.assign(new Error('record file is full'), { code: 'RECORD_FULL' }); }, noteDropped(id, what) { dropped.push([id, what]); } };
  const { h } = direct(rec);
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', pingPreflight(spec()));
  assert.deepStrictEqual(st.out.map(m => m.deny && m.deny.diagnostics.reason_code), ['record_failed']);
  // Reddedilen isteğin kayıtta satırı yoktur; kaydın eksik olduğu yalnızca bu işaretten anlaşılır.
  assert.deepStrictEqual(dropped, [['sb-1', 'request']]);
  assert.ok(st.closed);
});

test('istek sonu satırı yazılamazsa işaret bırakılır', () => {
  const dropped = [];
  const rec = { write() { throw Object.assign(new Error('record file is full'), { code: 'RECORD_FULL' }); }, noteDropped(id, what) { dropped.push([id, what]); } };
  const { h } = direct(rec);
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', reqPreflight());
  st.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_DOWNSTREAM_DISCONNECT' } });
  assert.deepStrictEqual(dropped, [['sb-1', 'request_end']]);
  assert.ok(st.closed);
});

test('istek sonu satırı sandbox adını taşır: çalıştırıcı kaydı ilk satırdaki addan bulabilsin', () => {
  const { h, lines } = direct();
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', reqPreflight());
  st.emit('data', { session_end: { reason: 'MIDDLEWARE_SESSION_END_REASON_DOWNSTREAM_DISCONNECT' } });
  // 'box': reqPreflight'ın bağlamında verilen sandbox adı.
  assert.deepStrictEqual(lines.map(l => [l.kind, l.sandbox, l.request_id]), [['request_end', 'box', 'req-1']]);
});

test('kuralın özetini istediği değerler ve dize biçiminin görüldüğü yollar kayıt satırına girer (digests, string_forms)', () => {
  const { valueDigest, LIMITS } = require('./rules.cjs');
  const cfg = spec('record');
  cfg.routes[0].body.observe_digests = ['tools[]'];
  cfg.routes[0].body.string_or = ['tools'];
  const { h, lines } = direct();
  const send = body => {
    const st = fakeStream();
    h.requestHook(st);
    st.emit('data', reqPreflight({}, cfg));
    st.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(body)) } });
    assert.ok(st.out[1].whole_body_result.unchanged, 'record kipinde istek geçer');
  };
  send({ ...GOOD_BODY, tools: [{ name: 'Bash' }, { name: 'Read' }, { name: 'Bash' }] });
  assert.deepStrictEqual([lines[0].digests, lines[0].digests_truncated, lines[0].string_forms, lines[0].would_deny],
    [{ 'tools[]': [valueDigest({ name: 'Bash' }), valueDigest({ name: 'Read' })].sort() }, undefined, undefined, undefined]);
  // Dize biçimi: yol kayda girer; özetlenecek öğe olmadığı için özet alanı yazılmaz.
  send({ ...GOOD_BODY, tools: 'yok' });
  assert.deepStrictEqual([lines[1].digests, lines[1].string_forms, lines[1].would_deny], [undefined, ['tools'], undefined]);
  // Sığmayan özetler işaretlenir.
  send({ ...GOOD_BODY, tools: Array.from({ length: LIMITS.digestValues + 3 }, (_, i) => ({ name: 'T' + i })) });
  assert.deepStrictEqual([lines[2].digests['tools[]'].length, lines[2].digests_truncated], [LIMITS.digestValues, true]);
  // Bu anahtarları taşımayan kuralda satır öncekiyle aynıdır.
  const plain = spec('record');
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', reqPreflight({}, plain));
  st.emit('data', { whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
  assert.deepStrictEqual(['digests' in lines[3], 'digests_truncated' in lines[3], 'string_forms' in lines[3]], [false, false, false]);
});

// Anahtarları her düzeyde ters sırada kurulmuş kopya: Struct alanları sırasızdır, özet sıraya bağlı olmamalı.
const reversed = v => (Array.isArray(v) ? v.map(reversed) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).reverse().map(k => [k, reversed(v[k])])) : v);
const pinsOf = (...specs) => new Map(specs.map(x => [specDigest(x), { spec: x, rules: compile(x) }]));

test('sabitleme: özeti sabitlenmiş kural (anahtar sırası farklı da gelse) uygulanır; öteki geçerli kural reddedilir, ValidateConfig de reddeder; uygulanan kuralın özeti rule_digest, reddedilen kuralınki config_digest olarak yazılır', async t => {
  const pinned = spec();
  const s = await start(t, { pins: pinsOf(pinned) });
  assert.strictEqual((await unary(s.base, 'ValidateConfig', { config: struct(reversed(pinned)) })).data.valid, true);
  const other = spec('record');
  const v = (await unary(s.base, 'ValidateConfig', { config: struct(other) })).data;
  assert.deepStrictEqual([v.valid, v.reason], [false, 'the rule is not pinned']);
  const ok = session(s.hooks, 'EvaluateHttpRequestHook');
  ok.send(reqPreflight({}, reversed(pinned)));
  await ok.next();
  ok.send({ whole_body: { data: Buffer.from(JSON.stringify(GOOD_BODY)) } });
  assert.ok((await ok.next()).data.whole_body_result);
  const no = session(s.hooks, 'EvaluateHttpRequestHook');
  no.send(reqPreflight({ context: context({ request_id: 'req-2' }) }, other));
  assert.strictEqual((await no.next()).data.deny.diagnostics.reason_code, 'rule_not_pinned');
  await new Promise(r => setTimeout(r, 50));
  const lines = s.records('sb-1');
  const byId = id => lines.find(l => l.request_id === id && l.kind === 'request');
  assert.deepStrictEqual([byId('req-1').decision, byId('req-1').rule_digest], ['allow', specDigest(pinned)]);
  assert.deepStrictEqual([byId('req-2').decision, byId('req-2').reason, byId('req-2').rule_digest, byId('req-2').config_digest], ['deny', 'rule_not_pinned', undefined, specDigest(other)]);
  // Turun beklediği kural sabitlenmemişken gönderilse de kayıt onun uygulandığını göstermez: okuyucu eşleşme saymaz.
  const { readRecord } = require('../guard-attach.cjs');
  assert.strictEqual(readRecord(s.dir, { id: 'sb-1', name: 'box', ruleDigest: specDigest(other) }).rule.ok, false);
  assert.strictEqual(byId('req-1').config_digest, undefined);
});

test('istek, istek sonu ve yanıt satırları kuralın özetini taşır; çözülemeyen kuralın satırı özet taşımaz', () => {
  const { h, lines } = direct(null, pinsOf(spec()));
  const st = fakeStream();
  h.requestHook(st);
  st.emit('data', reqPreflight());
  st.emit('end');
  const rs = fakeStream();
  h.responseHook(rs);
  rs.emit('data', resPreflight());
  rs.emit('end');
  const { h: h2, lines: lines2 } = direct(null, pinsOf(spec()));
  const deep = { a: 1 }; let cur = deep; for (let i = 0; i < 40; i++) { cur.n = { a: 1 }; cur = cur.n; }
  const ds = fakeStream();
  h2.requestHook(ds);
  ds.emit('data', reqPreflight({}, deep));
  const want = specDigest(spec());
  assert.ok(lines.length >= 2);
  for (const l of lines) assert.strictEqual(l.rule_digest, want, l.kind);
  assert.deepStrictEqual(lines2.map(l => [l.reason, l.rule_digest]), [['config_invalid', undefined]]);
});

test('sonlu olmayan sayı taşıyan kural çözülemez: ValidateConfig reddeder, istek özetsiz config_invalid satırıyla reddedilir', async t => {
  const s = await start(t, { pins: pinsOf(spec()) });
  const withNaN = { fields: { ...struct(spec()).fields, extra: { numberValue: NaN } } };
  const v = (await unary(s.base, 'ValidateConfig', { config: withNaN })).data;
  assert.deepStrictEqual([v.valid, /not finite/.test(v.reason)], [false, true]);
  const c = session(s.hooks, 'EvaluateHttpRequestHook');
  c.send({ preflight: { ...reqPreflight().preflight, config: withNaN } });
  assert.strictEqual((await c.next()).data.deny.diagnostics.reason_code, 'config_invalid');
  await new Promise(r => setTimeout(r, 50));
  const [line] = s.records('sb-1');
  assert.deepStrictEqual([line.reason, line.rule_digest, line.config_digest], ['config_invalid', undefined, undefined]);
});
