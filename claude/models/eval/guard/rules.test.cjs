'use strict';
// Çalıştırma: node --test claude/models/eval/guard/rules.test.cjs  (kurulum adımı gerekmez)
const test = require('node:test');
const assert = require('node:assert');
const { specProblem, compile, requestHead, requestBody, safeText } = require('./rules.cjs');

// Gözlenen istek yapılarına benzeyen kurallar (alan adları 2026-12-27 denemesindeki gibidir; değerler uydurmadır).
const claudeRoute = () => ({ id: 'messages', host: 'api.anthropic.com', method: 'POST', path: '/v1/messages', kind: 'model', query: ['beta=true'],
  response: 'anthropic', response_headers: ['anthropic-ratelimit-unified-status'],
  headers: { allow: ['content-type', 'accept', 'user-agent'], pins: { 'content-type': ['application/json'] }, tokens: { 'anthropic-beta': ['feature-a', 'feature-b'] } },
  body: { opaque: ['messages', 'system', 'tools[].input_schema', 'tools[].description'],
    paths: ['model', 'max_tokens', 'stream', 'tools', 'tools[].name', 'output_config', 'output_config.effort', 'thinking', 'thinking.type', 'metadata', 'metadata.user_id', 'betas', 'stop', 'stop[]'],
    pins: { model: ['model-a'], 'output_config.effort': ['medium'], 'tools[].name': ['Bash', 'Read'], stream: [true], 'betas[]': ['b1'] },
    require: ['model', 'output_config.effort', 'messages'], observe: ['model', 'output_config.effort', 'tools[].name'] } });
const spec = (over = {}) => ({ version: 1, mode: 'enforce', routes: [claudeRoute(),
  { id: 'settings', host: 'api.anthropic.com', method: 'GET', path: '/api/claude_code/settings', kind: 'side' },
  { id: 'metrics', host: 'api.anthropic.com', method: 'POST', path: '/api/metrics', kind: 'side', body: 'any' }], ...over });
const body = (over = {}) => ({ model: 'model-a', max_tokens: 1000, stream: true, output_config: { effort: 'medium' },
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi', anything: { 'a.b': 1 } }] }],
  tools: [{ name: 'Bash', description: 'x', input_schema: { type: 'object', properties: { '-A': {} } } }, { name: 'Read', description: 'y', input_schema: {} }], ...over });
const buf = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o));
const head = (over = {}) => ({ host: 'api.anthropic.com', method: 'POST', path: '/v1/messages', query: 'beta=true',
  headers: [{ name: 'content-type', value: 'application/json' }, { name: 'anthropic-beta', value: 'feature-a, feature-b' }], modes: ['whole', 'duplex'], unavailable: [], ...over });
const rules = (over) => compile(spec(over));
const modelRoute = r => r.routes[0];

test('geçerli kural kabul edilir; bilinmeyen anahtar, yanlış sürüm ve yinelenen hedef reddedilir', () => {
  assert.strictEqual(specProblem(spec()), null);
  assert.match(specProblem({ ...spec(), extra: 1 }), /unknown key/);
  assert.match(specProblem(spec({ version: 2 })), /version/);
  assert.match(specProblem(spec({ mode: 'off' })), /mode/);
  const twice = spec(); twice.routes.push({ ...twice.routes[1], id: 'again' });
  assert.match(specProblem(twice), /appears twice/);
  const typo = spec(); typo.routes[0].bodi = {};
  assert.match(specProblem(typo), /unknown key/);
  assert.match(specProblem(null), /object/);
});

test('kural açıkken model yolu zorunlu alan ve sabit değer olmadan kabul edilmez', () => {
  const s = spec(); delete s.routes[0].body.pins; delete s.routes[0].body.require;
  assert.match(specProblem(s), /needs body\.require and body\.pins/);
  s.mode = 'record';
  assert.strictEqual(specProblem(s), null);
});

test('sabitlenen ya da zorunlu yol izinli yollarda olmalı; opak alt ağacın içine kural yazılamaz', () => {
  const a = spec(); a.routes[0].body.pins['reasoning.effort'] = ['x'];
  assert.match(specProblem(a), /not in body\.paths/);
  const b = spec(); b.routes[0].body.paths.push('messages[].role');
  assert.match(specProblem(b), /inside the opaque subtree/);
});

test('listede olmayan yol, yöntem ya da makine reddedilir', () => {
  const r = rules();
  assert.strictEqual(requestHead(r, head({ path: '/v1/complete' })).reason, 'route_not_allowed');
  assert.strictEqual(requestHead(r, head({ method: 'PUT' })).reason, 'route_not_allowed');
  assert.strictEqual(requestHead(r, head({ host: 'example.com' })).reason, 'route_not_allowed');
  assert.strictEqual(requestHead(r, head({ path: '/v1/messages/' })).reason, 'route_not_allowed');
});

test('makine adı büyük harfle gelse de eşleşir; yol büyük-küçük harfe duyarlıdır', () => {
  const r = rules();
  assert.strictEqual(requestHead(r, head({ host: 'API.Anthropic.com' })).next, 'whole');
  assert.strictEqual(requestHead(r, head({ path: '/V1/messages' })).reason, 'route_not_allowed');
});

test('sorgu yalnızca listedeki metinle geçer; liste yoksa yalnızca boş sorgu', () => {
  const r = rules();
  assert.strictEqual(requestHead(r, head({ query: 'beta=true&x=1' })).reason, 'query_not_allowed');
  assert.strictEqual(requestHead(r, head({ query: '' })).reason, 'query_not_allowed');
  assert.strictEqual(requestHead(r, head({ method: 'GET', path: '/api/claude_code/settings', query: 'a=1' })).reason, 'query_not_allowed');
  assert.strictEqual(requestHead(r, head({ method: 'GET', path: '/api/claude_code/settings', query: '', headers: [], modes: [] })).next, 'continue');
});

test('başlık kuralı: listede olmayan ad, sabit değerden farklı değer ve listede olmayan parça reddedilir', () => {
  const r = rules();
  assert.strictEqual(requestHead(r, head()).next, 'whole');
  const extra = requestHead(r, head({ headers: [{ name: 'x-feature', value: '1' }] }));
  assert.deepStrictEqual([extra.reason, extra.detail], ['header_not_allowed', 'x-feature']);
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'content-type', value: 'text/plain' }] })).reason, 'header_value_not_allowed');
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'anthropic-beta', value: 'feature-a,web-search' }] })).reason, 'header_value_not_allowed');
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'anthropic-beta', value: 'feature-b' }] })).next, 'whole');
});

test('aynı başlık iki kez gelirse her satır ayrı sınanır', () => {
  const r = rules();
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'anthropic-beta', value: 'feature-a' }, { name: 'anthropic-beta', value: 'web-search' }] })).reason, 'header_value_not_allowed');
});

test('başlık kuralı yazılmamış yolda başlıklar sınanmaz', () => {
  const s = spec(); delete s.routes[0].headers;
  assert.strictEqual(requestHead(compile(s), head({ headers: [{ name: 'x-anything', value: '1' }] })).next, 'whole');
});

test('model yolunda gövde okunamıyorsa (sıkıştırılmış) istek reddedilir', () => {
  const d = requestHead(rules(), head({ modes: [], unavailable: ['encoded'] }));
  assert.deepStrictEqual([d.next, d.reason, d.detail], ['deny', 'body_unreadable', 'encoded']);
  assert.strictEqual(requestHead(rules(), head({ modes: ['duplex'] })).reason, 'body_unreadable');
});

test('gövdesiz yan yol: bildirilen gövde reddedilir, biçim sunulmuşsa boşluğu sınanır, sıkıştırılmış gövde reddedilir', () => {
  const r = rules();
  const get = over => requestHead(r, head({ method: 'GET', path: '/api/claude_code/settings', query: '', headers: [], ...over }));
  assert.strictEqual(get({ declared: 12 }).reason, 'body_not_allowed');
  assert.strictEqual(get({ modes: ['whole'] }).next, 'empty');
  assert.strictEqual(get({ modes: [], unavailable: ['encoded'] }).reason, 'body_not_allowed');
  assert.strictEqual(get({ modes: [], unavailable: [] }).next, 'continue');
});

test('gövdesi serbest yan yol gövdeye bakılmadan geçer', () => {
  assert.strictEqual(requestHead(rules(), head({ path: '/api/metrics', query: '', headers: [], modes: [], unavailable: ['encoded'] })).next, 'continue');
});

test('kurala uyan gövde geçer ve yeniden yazılmış hali iletilir', () => {
  const r = rules();
  const out = requestBody(r, modelRoute(r), buf(body()));
  assert.strictEqual(out.reason, null);
  assert.deepStrictEqual(JSON.parse(out.replacement.toString()), body());
  assert.deepStrictEqual(out.observed, { model: ['model-a'], 'output_config.effort': ['medium'], 'tools[].name': ['Bash', 'Read'] });
});

test('başka model, başka efor ve listede olmayan araç adı reddedilir', () => {
  const r = rules();
  const why = o => { const x = requestBody(r, modelRoute(r), buf(o)); return [x.reason, x.detail]; };
  assert.deepStrictEqual(why(body({ model: 'model-b' })), ['value_not_allowed', 'model']);
  assert.deepStrictEqual(why(body({ output_config: { effort: 'high' } })), ['value_not_allowed', 'output_config.effort']);
  assert.deepStrictEqual(why(body({ tools: [{ name: 'WebFetch' }] })), ['value_not_allowed', 'tools[].name']);
  assert.deepStrictEqual(why(body({ model: ['model-a'] })), ['value_not_allowed', 'model']);
  assert.deepStrictEqual(why(body({ model: { id: 'model-a' } })), ['value_not_allowed', 'model']);
  assert.deepStrictEqual(why(body({ stream: 'true' })), ['value_not_allowed', 'stream']);
});

test('listede olmayan alan reddedilir: üst düzeyde, iç içe ve araç girdisinde', () => {
  const r = rules();
  const why = o => { const x = requestBody(r, modelRoute(r), buf(o)); return [x.reason, x.detail]; };
  assert.deepStrictEqual(why(body({ service_tier: 'priority' })), ['field_not_allowed', 'service_tier']);
  assert.deepStrictEqual(why(body({ output_config: { effort: 'medium', format: {} } })), ['field_not_allowed', 'output_config.format']);
  // Sağlayıcı tarafında çalışan bir araç `type` alanıyla bildirilir; `tools[].type` listede yoktur.
  assert.deepStrictEqual(why(body({ tools: [{ type: 'web_search_20250305', name: 'Bash' }] })), ['field_not_allowed', 'tools[].type']);
  assert.deepStrictEqual(why(body({ mcp_servers: [{ url: 'https://example.com' }] })), ['field_not_allowed', 'mcp_servers']);
});

test('zorunlu alan eksikse istek reddedilir', () => {
  const r = rules();
  const noEffort = body(); delete noEffort.output_config;
  assert.deepStrictEqual([requestBody(r, modelRoute(r), buf(noEffort)).reason, requestBody(r, modelRoute(r), buf(noEffort)).detail], ['field_missing', 'output_config.effort']);
  const noMessages = body(); delete noMessages.messages;
  assert.strictEqual(requestBody(r, modelRoute(r), buf(noMessages)).detail, 'messages');
});

test('yol ayırıcı taşıyan anahtar izinli bir yolun yerine geçemez', () => {
  const r = rules();
  // Gerçek alan yokken (sağlayıcı kendi varsayılanını kullanır) aynı adı taşıyan düz bir anahtar zorunlu alanı ve
  // sabit değeri karşılamış sayılmamalıdır.
  const flat = body({ 'output_config.effort': 'medium' });
  delete flat.output_config;
  const x = requestBody(r, modelRoute(r), buf(flat));
  assert.deepStrictEqual([x.reason, x.replacement], ['field_not_allowed', null]);
  const arr = body({ 'tools[]': { name: 'Bash' } });
  assert.strictEqual(requestBody(r, modelRoute(r), buf(arr)).reason, 'field_not_allowed');
});

test('yinelenen anahtar: sınanan değer ile iletilen değer aynıdır', () => {
  const r = rules();
  const text = '{"model":"model-b","model":"model-a","max_tokens":1,"stream":true,"output_config":{"effort":"medium"},"messages":[]}';
  const out = requestBody(r, modelRoute(r), buf(text));
  assert.strictEqual(out.reason, null);
  // İlk değeri okuyan bir ayrıştırıcı "model-b" görürdü; iletilen metinde anahtar bir kez ve sınanan değerle yer alır.
  assert.strictEqual(out.replacement.toString().match(/"model"/g).length, 1);
  assert.strictEqual(JSON.parse(out.replacement.toString()).model, 'model-a');
  const bad = requestBody(r, modelRoute(r), buf(text.replace('"model":"model-b","model":"model-a"', '"model":"model-a","model":"model-b"')));
  assert.strictEqual(bad.reason, 'value_not_allowed');
});

test('JSON olmayan, UTF-8 olmayan, nesne olmayan ve sondaki artığı olan gövde reddedilir', () => {
  const r = rules();
  const why = b => requestBody(r, modelRoute(r), b).reason;
  assert.strictEqual(why(buf('not json')), 'body_not_json');
  assert.strictEqual(why(buf('[1,2]')), 'body_not_json');
  assert.strictEqual(why(buf(JSON.stringify(body()) + ' {"model":"model-b"}')), 'body_not_json');
  assert.strictEqual(why(Buffer.concat([buf('{"model":"model-a","x":"'), Buffer.from([0xff, 0xfe]), buf('"}')])), 'body_not_utf8');
  assert.strictEqual(why(Buffer.alloc(0)), 'body_not_json');
});

test('yeniden yazmada değeri değişecek sayı (çok büyük tamsayı, sonsuz) reddedilir', () => {
  const r = rules();
  const why = t => requestBody(r, modelRoute(r), buf(t)).reason;
  const base = JSON.stringify(body());
  assert.strictEqual(why(base.replace('"max_tokens":1000', '"max_tokens":12345678901234567890')), 'number_not_exact');
  assert.strictEqual(why(base.replace('"max_tokens":1000', '"max_tokens":1e999')), 'number_not_exact');
  // Opak alt ağacın içindeki sayı da iletilen metinde yer aldığı için sınanır.
  assert.strictEqual(why(base.replace('"anything":{"a.b":1}', '"anything":{"a.b":98765432109876543210}')), 'number_not_exact');
  assert.strictEqual(why(base.replace('"max_tokens":1000', '"max_tokens":0.5')), null);
});

test('opak alt ağacın içine bakılmaz: mesaj içeriği serbesttir', () => {
  const r = rules();
  const out = requestBody(r, modelRoute(r), buf(body({ messages: [{ role: 'user', content: [{ type: 'server_tool_use', name: 'web_search', model: 'model-b' }] }] })));
  assert.strictEqual(out.reason, null);
});

test('çok derin gövde yığını taşırmadan reddedilir', () => {
  const r = rules();
  let deep = '1';
  for (let i = 0; i < 200; i++) deep = '{"thinking":' + deep + '}';
  const out = requestBody(r, modelRoute(r), buf('{"model":"model-a","thinking":' + deep + '}'));
  assert.ok(out.reason === 'body_too_deep' || out.reason === 'field_not_allowed', out.reason);
});

test('record kipi: karar hesaplanır ama gövde yeniden yazılmaz; görülen yollar ve değerler döner', () => {
  const s = spec({ mode: 'record' });
  const r = compile(s);
  const out = requestBody(r, modelRoute(r), buf(body({ service_tier: 'priority', tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }] })));
  assert.strictEqual(out.replacement, null);
  assert.ok(out.reason, 'neden hesaplanmalı');
  assert.ok(out.paths.includes('service_tier') && out.paths.includes('tools[].type') && out.paths.includes('tools[].max_uses'));
  assert.ok(!out.paths.some(p => p.startsWith('messages.') || p.startsWith('messages[]')), 'opak alt ağacın içi kayda girmez');
  assert.deepStrictEqual(out.observed['tools[].name'], ['web_search']);
});

test('kayda giden metin tek satır, yazdırılabilir ve sınırlıdır', () => {
  assert.strictEqual(safeText('a\nb\u0000c\u2028d'), 'a?b?c?d');
  assert.strictEqual(safeText('x'.repeat(500)).length, 160);
  const r = rules();
  const out = requestBody(r, modelRoute(r), buf(body({ ['evil\n{"kind":"request"}']: 1 })));
  assert.ok(!/\n/.test(out.detail));
});

test('gözlenen değerlerin sayısı sınırlıdır', () => {
  const s = spec({ mode: 'record' });
  const r = compile(s);
  const tools = Array.from({ length: 500 }, (_, i) => ({ name: 'tool' + i }));
  const out = requestBody(r, modelRoute(r), buf(body({ tools })));
  assert.strictEqual(out.observed['tools[].name'].length, 64);
});

test('record kipinde kayda girecek yolların toplamı sınırlıdır (tek kayıt satırına sığar)', () => {
  const r = compile(spec({ mode: 'record' }));
  const wide = {};
  for (let i = 0; i < 5000; i++) wide['k' + i + 'x'.repeat(300)] = 1;
  const out = requestBody(r, modelRoute(r), buf(body(wide)));
  assert.strictEqual(out.pathsTruncated, true);
  assert.ok(JSON.stringify(out.paths).length < 200 * 1024, 'satır sınırının altında');
});

test('dizi elemanları: skaler eleman ancak yolu listedeyse geçer; sabitlenen eleman yolunda nesne ya da iç içe dizi olamaz', () => {
  const r = rules();
  const why = o => { const x = requestBody(r, modelRoute(r), buf(o)); return [x.reason, x.detail]; };
  assert.deepStrictEqual(why(body({ betas: ['b1'], stop: ['a', 'b'] })), [null, '']);
  assert.deepStrictEqual(why(body({ betas: ['b2'] })), ['value_not_allowed', 'betas[]']);
  // Sabit değer, elemanı bir dizinin ya da nesnenin içine koyarak atlatılamaz.
  assert.deepStrictEqual(why(body({ betas: [['b2']] })), ['value_not_allowed', 'betas[]']);
  assert.deepStrictEqual(why(body({ betas: [{ id: 'b2' }] })), ['value_not_allowed', 'betas[]']);
  // 'metadata' izinli ama 'metadata[]' değil: skaler elemanlar reddedilir.
  assert.deepStrictEqual(why(body({ metadata: ['x'] })), ['field_not_allowed', 'metadata[]']);
  assert.deepStrictEqual(why(body({ stop: [['x']] })), ['field_not_allowed', 'stop[][]']);
  assert.deepStrictEqual(why(body({ tools: ['web_search'] })), ['field_not_allowed', 'tools[]']);
});

test('record kipinde skaler dizi elemanlarının yolu da kayda girer', () => {
  const r = compile(spec({ mode: 'record' }));
  const out = requestBody(r, modelRoute(r), buf(body({ include: ['x'] })));
  assert.ok(out.paths.includes('include') && out.paths.includes('include[]'));
});

test('zorunlu başlık eksikse istek reddedilir; zorunlu başlık izinli sayılır', () => {
  const s = spec();
  s.routes[0].headers.require = ['anthropic-version'];
  const r = compile(s);
  const d = requestHead(r, head());
  assert.deepStrictEqual([d.reason, d.detail], ['header_missing', 'anthropic-version']);
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'anthropic-version', value: '2023-06-01' }] })).next, 'whole');
  s.routes[0].headers.require = 'anthropic-version';
  assert.match(specProblem(s), /headers\.require/);
});
