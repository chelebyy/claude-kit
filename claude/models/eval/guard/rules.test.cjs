'use strict';
// Çalıştırma: node --test claude/models/eval/guard/rules.test.cjs  (kurulum adımı gerekmez)
const test = require('node:test');
const assert = require('node:assert');
const { specProblem, compile, requestHead, requestBody, headerObserved, safeText, LIMITS } = require('./rules.cjs');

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
  { id: 'metrics', host: 'api.anthropic.com', method: 'POST', path: '/api/metrics', kind: 'side' }], ...over });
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
  const a = spec(); a.routes[0].body.require.push('reasoning.effort');
  assert.match(specProblem(a), /required but not in body\.paths/);
  // Sabitlenen yol izinli sayılır; üst kapları ayrıca yazmak gerekmez.
  const c = spec(); c.routes[0].body.pins['reasoning.effort'] = ['x'];
  assert.strictEqual(specProblem(c), null);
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
  assert.strictEqual(requestHead(r, head({ method: 'GET', path: '/api/claude_code/settings', query: '', headers: [], modes: [], unavailable: ['bodyless'] })).next, 'continue');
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
  // Gövde biçimi sunulmadıysa istek ancak gövdesiz olduğu bildirilirse geçer; başka her neden ret demektir.
  assert.strictEqual(get({ modes: [], unavailable: ['bodyless', 'bodyless'] }).next, 'continue');
  assert.strictEqual(get({ modes: [], unavailable: [], declared: 0 }).next, 'continue');
  assert.strictEqual(get({ modes: [], unavailable: [], declared: '0' }).next, 'continue');
  for (const un of [[], ['no_transform'], ['partial'], ['open_ended'], ['truncation_undetectable'], ['bodyless', 'over_limit'], ['something_new']]) {
    assert.strictEqual(get({ modes: [], unavailable: un }).reason, 'body_not_allowed', JSON.stringify(un));
  }
});

test('gövdesi serbest yan yol yalnızca kayıt kipinde tanınır ve orada gövdeye bakılmadan geçer; reddetme kipinde kural geçersizdir', () => {
  const free = { id: 'events', host: 'api.anthropic.com', method: 'POST', path: '/api/events', kind: 'side', body: 'any' };
  const withFree = mode => spec({ mode, routes: [...spec().routes, free] });
  // Kullanıcı kararı (2026-12-28): gövde taşıyan yan istek reddedilir. Reddeden bir kuralda gövdesi serbest yan yol,
  // adaya servisin içine bakmadığı bir çıkış verirdi; servis böyle bir kuralı hiç yüklemez.
  assert.match(specProblem(withFree('enforce')) || 'geçerli sayıldı', /route events: an enforcing rule cannot have a side route with a free body/);
  assert.throws(() => compile(withFree('enforce')), /free body/);
  assert.strictEqual(specProblem(withFree('record')), null);
  assert.strictEqual(requestHead(compile(withFree('record')), head({ path: '/api/events', query: '', headers: [], modes: [], unavailable: ['encoded'] })).next, 'continue');
  // Gövdesiz yan yol (yazılmamış ya da 'none') iki kipte de geçerlidir; reddetme kipinde gövde taşıyan isteği reddeder.
  const bodyless = spec({ routes: [...spec().routes, { ...free, body: 'none' }] });
  assert.strictEqual(specProblem(bodyless), null);
  assert.strictEqual(requestHead(compile(bodyless), head({ path: '/api/events', query: '', headers: [], modes: [], unavailable: ['encoded'] })).reason, 'body_not_allowed');
  assert.strictEqual(requestHead(rules(), head({ path: '/api/metrics', query: '', headers: [], modes: [], unavailable: ['encoded'] })).reason, 'body_not_allowed');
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

test('çok derin gövde: yürüyüş yığını taşırmaz; yeniden yazılamayan gövde temiz bir nedenle reddedilir', () => {
  const deep = depth => '{"model":"model-a","stream":true,"output_config":{"effort":"medium"},"messages":' + '['.repeat(depth) + ']'.repeat(depth) + '}';
  const r = rules();
  const shallow = requestBody(r, modelRoute(r), buf(deep(500)));
  assert.strictEqual(shallow.reason, null);
  assert.strictEqual(shallow.replacement.toString() === deep(500), true);
  // Çok derin gövdenin yeniden yazılması Node sürümüne bağlıdır (Node 24'e kadar JSON.stringify yığını taşırır, Node 26
  // yazabilir): ya özgünle aynı gövde iletilir ya da gövde temiz bir nedenle reddedilir; hata fırlamaz.
  // Büyük değerler assert'in fark çıktısına verilmez (düşen bir karşılaştırma belleği tüketir): yalnızca sonuç sınanır.
  const out = requestBody(r, modelRoute(r), buf(deep(200000)));
  if (out.reason === null) assert.strictEqual(out.replacement.equals(Buffer.from(deep(200000))), true, 'yeniden yazılan gövde özgünle aynı olmalı');
  else assert.strictEqual(out.reason + ' ' + (out.replacement === null), 'body_too_deep true');
  // record kipinde gövde yeniden yazılmaz: aynı gövde hata fırlatmadan sınanır (yürüyüşler özyinelemesizdir).
  const rec = compile(spec({ mode: 'record' }));
  const seen = requestBody(rec, modelRoute(rec), buf(deep(200000)));
  assert.deepStrictEqual([seen.reason, seen.pathsTruncated], [null, false]);
  // Opak olmayan, listede olmayan derin bir alan da (record kipinde altına inilir) yığını taşırmaz.
  const other = requestBody(rec, modelRoute(rec), buf(deep(200000).replace('"messages":', '"messages":[],"zz":')));
  assert.deepStrictEqual([other.reason, other.detail], ['field_not_allowed', 'zz']);
});

test('record kipi: karar hesaplanır ama gövde yeniden yazılmaz; görülen yollar ve değerler döner', () => {
  const s = spec({ mode: 'record' });
  const r = compile(s);
  const out = requestBody(r, modelRoute(r), buf(body({ service_tier: 'priority', tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }] })));
  assert.strictEqual(out.replacement, null);
  assert.ok(out.reason, 'neden hesaplanmalı');
  // Kurala uyan gövde de record kipinde yeniden yazılmaz.
  const ok = requestBody(r, modelRoute(r), buf(body()));
  assert.deepStrictEqual([ok.reason, ok.replacement], [null, null]);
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
  // 'metadata' bir nesnedir ('metadata.user_id' yazılı): dizi olamaz. 'stop[]' skalerdir: iç içe dizi olamaz.
  assert.deepStrictEqual(why(body({ metadata: ['x'] })), ['value_not_allowed', 'metadata']);
  assert.deepStrictEqual(why(body({ stop: [['x']] })), ['value_not_allowed', 'stop[]']);
  // 'tools[]' bir nesnedir ('tools[].name' yazılı): skaler eleman olamaz.
  assert.deepStrictEqual(why(body({ tools: ['web_search'] })), ['value_not_allowed', 'tools[]']);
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

test('kap ile skaler karışmaz: dizi ya da nesne beklenen yere skaler, skaler beklenen yere kap yazılamaz', () => {
  const r = rules();
  const why = o => { const x = requestBody(r, modelRoute(r), buf(o)); return [x.reason, x.detail]; };
  // 'betas[]' sabitlenmiştir; değeri 'betas' alanına skaler olarak yazmak sabiti atlatamaz.
  assert.deepStrictEqual(why(body({ betas: 'b2' })), ['value_not_allowed', 'betas']);
  assert.deepStrictEqual(why(body({ betas: 'b1' })), ['value_not_allowed', 'betas']);
  assert.deepStrictEqual(why(body({ tools: 'web_search' })), ['value_not_allowed', 'tools']);
  assert.deepStrictEqual(why(body({ thinking: 'enabled' })), ['value_not_allowed', 'thinking']);
  assert.deepStrictEqual(why(body({ output_config: ['medium'] })), ['value_not_allowed', 'output_config']);
  // Skaler yola boş kap da yazılamaz; nesne elemanı beklenen diziye iç içe dizi konamaz.
  assert.deepStrictEqual(why(body({ max_tokens: {} })), ['value_not_allowed', 'max_tokens']);
  assert.deepStrictEqual(why(body({ max_tokens: [] })), ['value_not_allowed', 'max_tokens']);
  assert.deepStrictEqual(why(body({ tools: [[], {}] })), ['value_not_allowed', 'tools[]']);
  assert.deepStrictEqual(why(body({ stop: [{}] })), ['value_not_allowed', 'stop[]']);
  // Kap beklenen yerde null "gönderilmemiş" sayılır: geçer, ama zorunlu alanı karşılamaz.
  assert.deepStrictEqual(why(body({ thinking: null, tools: null })), [null, '']);
  assert.deepStrictEqual(why(body({ output_config: null })), ['field_missing', 'output_config.effort']);
  // Sabit karşılaştırması türe duyarlıdır.
  assert.deepStrictEqual(why(body({ stream: 1 })), ['value_not_allowed', 'stream']);
  assert.deepStrictEqual(why(body({ model: null })), ['value_not_allowed', 'model']);
});

test('belirsiz kural reddedilir: opak yol sabitlenemez, gözlenemez, listelenemez; bir yol hem nesne hem dizi olamaz', () => {
  const bad = (change, re) => { const s = spec(); change(s.routes[0].body, s); assert.match(specProblem(s) || 'geçerli sayıldı', re); };
  bad(b => { b.opaque.push('model'); }, /opaque and cannot also be listed, pinned or observed/);
  bad(b => { b.opaque.push('tool_choice'); b.pins.tool_choice = ['auto']; }, /opaque and cannot also/);
  bad(b => { b.opaque.push('metadata.user_id'); b.observe.push('metadata.user_id'); }, /opaque and cannot also|not a listed scalar/);
  bad(b => { b.opaque.push('input[]'); }, /cannot be opaque/);
  bad(b => { b.paths.push('tools.name'); }, /both as an object and as an array/);
  bad(b => { b.pins.tools = ['x']; }, /pinned but has child paths/);
  bad(b => { b.observe.push('tools'); }, /not a listed scalar path/);
  bad(b => { b.observe.push('nowhere'); }, /not a listed scalar path/);
  bad(b => { b.paths.push('a..b'); }, /not a valid body path/);
  bad(b => { b.paths.push('a[0]'); }, /not a valid body path/);
  bad(b => { b.typo = []; }, /needs a body rule/);
  bad((b, s) => { s.routes[0].headers.typo = []; }, /headers has an unknown key/);
  const big = spec(); big.routes[0].body.paths.push(...Array.from({ length: 400 }, (_, i) => 'p' + i + 'x'.repeat(200)));
  assert.match(specProblem(big), /too large/);
});

test('zorunlu dizi elemanı yolu nesne elemanlarıyla da karşılanır', () => {
  const s = spec(); s.routes[0].body.require.push('tools[]');
  const r = compile(s);
  assert.strictEqual(requestBody(r, modelRoute(r), buf(body())).reason, null);
  const x = requestBody(r, modelRoute(r), buf(body({ tools: [] })));
  assert.deepStrictEqual([x.reason, x.detail], ['field_missing', 'tools[]']);
});

test('başlık kuralı: boş değer zorunlu başlığı karşılamaz; yalnızca boşluk ve sekme kırpılır; sabitlenen başlık bir kez gelir', () => {
  const s = spec();
  s.routes[0].headers.require = ['anthropic-beta'];
  const r = compile(s);
  const verdict = headers => { const d = requestHead(r, head({ headers })); return d.next === 'deny' ? d.reason : d.next; };
  assert.strictEqual(verdict([{ name: 'anthropic-beta', value: 'feature-a' }]), 'whole');
  assert.strictEqual(verdict([{ name: 'anthropic-beta', value: ' \tfeature-a\t, feature-b ' }]), 'whole');
  for (const v of ['', ',', ' , ,', '\t']) assert.strictEqual(verdict([{ name: 'anthropic-beta', value: v }]), 'header_missing', JSON.stringify(v));
  // Bölünemez boşluk HTTP'de boşluk değildir: parça listedeki adla aynı sayılmaz.
  assert.strictEqual(verdict([{ name: 'anthropic-beta', value: '\u00a0feature-a' }]), 'header_value_not_allowed');
  const ct = { name: 'content-type', value: 'application/json' };
  const beta = { name: 'anthropic-beta', value: 'feature-a' };
  assert.strictEqual(verdict([beta, ct]), 'whole');
  assert.strictEqual(verdict([beta, ct, ct]), 'header_value_not_allowed');
});

test('başlık sayısı OpenShell\'in sınırına dayanırsa istek reddedilir (görülmeyen satır sınanamaz)', () => {
  const r = rules();
  const many = n => Array.from({ length: n }, () => ({ name: 'accept', value: '*/*' }));
  assert.strictEqual(requestHead(r, head({ headers: many(127) })).next, 'whole');
  assert.strictEqual(requestHead(r, head({ headers: many(128) })).reason, 'too_many_headers');
  // Bayt sınırı (kodlanmış 64 KiB) için de aynısı: sınıra yaklaşan baş reddedilir.
  const fat = n => [{ name: 'accept', value: 'x'.repeat(n) }];
  assert.strictEqual(requestHead(r, head({ headers: fat(40 * 1024) })).next, 'whole');
  assert.strictEqual(requestHead(r, head({ headers: fat(48 * 1024) })).reason, 'too_many_headers');
  // Sınır bayt cinsindendir: ASCII olmayan karakterler UTF-8'de birden çok bayt tutar.
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'accept', value: '\u00e9'.repeat(30 * 1024) }] })).reason, 'too_many_headers');
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'accept', value: '\u20ac'.repeat(17 * 1024) }] })).reason, 'too_many_headers');
  // Çok sayıda kısa satır: satır başına kodlama payı da sayılır.
  const short = n => Array.from({ length: n }, () => ({ name: 'accept', value: 'x'.repeat(380) }));
  assert.strictEqual(requestHead(r, head({ headers: short(100) })).next, 'whole');
  assert.strictEqual(requestHead(r, head({ headers: short(124) })).reason, 'too_many_headers');
});

test('record kipi: çok uzun anahtarın altına inilmez ve servis oyalanmaz', () => {
  const r = compile(spec({ mode: 'record' }));
  const inner = {};
  for (let i = 0; i < 20000; i++) inner['k' + i] = [1, 2, 3];
  const started = Date.now();
  const out = requestBody(r, modelRoute(r), buf(body({ ['a'.repeat(1000000)]: inner })));
  // Düzeltmeden önce bu gövde dakikalar sürüyordu; sınır bol tutuldu.
  assert.ok(Date.now() - started < 5000, 'süre ' + (Date.now() - started) + ' ms');
  assert.strictEqual(out.pathsTruncated, true);
  assert.ok(!out.paths.some(p => p.includes('k1')), 'uzun anahtarın altındaki yollar toplanmaz');
});

test('kayda giden metin JSON\'da uzamaz: tırnak ve ters bölü taşıyan yollar ve değerler bütçeyi aşamaz', () => {
  assert.strictEqual(safeText('a"b\\c'), 'a?b?c');
  const s = spec({ mode: 'record' });
  s.routes[0].body.observe.push('stop[]');
  const r = compile(s);
  const wide = {};
  for (let i = 0; i < 3000; i++) wide[String(i).padStart(5, '0') + '"'.repeat(200)] = 1;
  const out = requestBody(r, modelRoute(r), buf(body({ ...wide, stop: Array.from({ length: 64 }, (_, i) => i + '\\'.repeat(200)) })));
  assert.strictEqual(out.pathsTruncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify({ paths: out.paths, observed: out.observed })) < 160 * 1024);
});

test('gözlenen değerler sığmazsa kayıt bunu söyler', () => {
  const s = spec();
  s.routes[0].body.observe.push('stop[]');
  const r = compile(s);
  const few = requestBody(r, modelRoute(r), buf(body({ stop: ['a', 'b'] })));
  assert.strictEqual(few.observedTruncated, undefined);
  const many = requestBody(r, modelRoute(r), buf(body({ stop: Array.from({ length: 65 }, (_, i) => 'v' + i) })));
  assert.deepStrictEqual([many.observed['stop[]'].length, many.observedTruncated], [64, true]);
  // Toplam bütçe: çok sayıda gözlenen yol birlikte satır sınırını aşamaz.
  const wide = spec();
  const names = Array.from({ length: 300 }, (_, i) => 'f' + i);
  wide.routes[0].body.paths.push(...names.map(n => n + '[]'));
  wide.routes[0].body.observe.push(...names.map(n => n + '[]'));
  const rw = compile(wide);
  const fill = Object.fromEntries(names.map(n => [n, Array.from({ length: 64 }, (_, i) => i + 'x'.repeat(157))]));
  const out = requestBody(rw, modelRoute(rw), buf(body(fill)));
  assert.strictEqual(out.observedTruncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(out.observed)) < 64 * 1024);
});

test('başlık değerinin ortasındaki uzun boşluk dizisi servisi oyalamaz', () => {
  const r = rules();
  const value = 'a' + ' '.repeat(40000) + 'b';
  const started = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) assert.strictEqual(requestHead(r, head({ headers: [{ name: 'user-agent', value }] })).next, 'whole');
  // Parça listesinde de aynı kırpma çalışır.
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'anthropic-beta', value: 'feature-a,' + value }] })).reason, 'header_value_not_allowed');
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  // Düzeltmeden önce tek bir istek yaklaşık yarım saniye sürüyordu; 20 istek için sınır bol tutuldu.
  assert.ok(ms < 1000, 'süre ' + ms.toFixed(0) + ' ms');
});

test('record kipi: görülen yolların bayt bütçesi sayı sınırından önce de keser', () => {
  const r = compile(spec({ mode: 'record' }));
  const wide = {};
  // 900 ayrı yol (sayı sınırı 1000'in altında), her biri 120 karakter: bütçesiz yaklaşık 110 KiB tutar.
  for (let i = 0; i < 900; i++) wide[String(i).padStart(4, '0') + 'k'.repeat(116)] = 1;
  const out = requestBody(r, modelRoute(r), buf(body(wide)));
  assert.strictEqual(out.pathsTruncated, true);
  assert.ok(out.paths.length < 900, 'yol sayısı ' + out.paths.length);
  assert.ok(Buffer.byteLength(JSON.stringify(out.paths)) <= 97 * 1024);
});

test('record kipi: bir kuralın listeleyebildiği uzunluktaki yol kayda kesilmeden girer', () => {
  // Bir kural en çok LIMITS.text karakterlik yol listeleyebilir; kayıt o uzunluğa kadar her yolu aslıyla taşımalıdır,
  // yoksa görülen bir yol izin listesine yazılamaz.
  assert.strictEqual(LIMITS.pathText, LIMITS.text);
  // Belgelerde yazılı değerler (guard/rules/README.md, claude/models/README.md): sessizce değişmesinler.
  assert.deepStrictEqual([LIMITS.pathText, LIMITS.detail], [256, 120]);
  const r = compile(spec({ mode: 'record' }));
  const run = o => requestBody(r, modelRoute(r), buf(body(o)));
  // İç içe nesnelerden istenen uzunlukta tek bir yaprak yolu kurar ('zz.aaaaaaaaa.aaaaaaaaa...').
  const deep = length => {
    const keys = ['zz'];
    for (let left = length - 2; left > 0;) { const k = 'a'.repeat(Math.min(9, left - 1)); keys.push(k); left -= k.length + 1; }
    const root = {};
    let node = root;
    keys.forEach((k, i) => { node[k] = i === keys.length - 1 ? 1 : {}; node = node[k]; });
    return [keys.join('.'), root];
  };
  // 121: eski sınırın (120) bir fazlası. 2026-12-28 gözleminde bir araç şemasındaki bir yol o sınırda kesilmişti (aslının
  // uzunluğu kayıtta yoktur).
  for (const length of [121, 200, LIMITS.text]) {
    const [p, o] = deep(length);
    assert.strictEqual(p.length, length);
    const out = run(o);
    assert.deepStrictEqual([out.pathsTruncated, out.paths.includes(p)], [false, true], 'uzunluk ' + length);
  }
  // Sınırı aşan yol kesilir ve satır bunu söyler.
  const [long, tooDeep] = deep(LIMITS.text + 1);
  const cut = run(tooDeep);
  assert.deepStrictEqual([cut.pathsTruncated, cut.paths.includes(long), cut.paths.includes(long.slice(0, LIMITS.pathText))], [true, false, true]);
  // Ret nedeninin ayrıntısı kısa kalır (yol metni sınırı büyüse de).
  assert.ok(LIMITS.detail < LIMITS.pathText);
  assert.strictEqual(run({ ['d'.repeat(LIMITS.pathText)]: 1 }).detail, 'd'.repeat(LIMITS.detail));
  // Uzun yollar satırı büyütmez: bayt bütçesi sayı sınırından önce keser.
  const wide = {};
  for (let i = 0; i < 600; i++) wide[String(i).padStart(4, '0') + 'k'.repeat(LIMITS.pathText - 4)] = 1;
  const many = run(wide);
  assert.strictEqual(many.pathsTruncated, true);
  assert.ok(many.paths.length < 600 && Buffer.byteLength(JSON.stringify(many.paths)) <= 97 * 1024, 'yol sayısı ' + many.paths.length);
});

test('zorunlu kap yolu null ile karşılanmaz', () => {
  const s = spec(); s.routes[0].body.require.push('output_config', 'tools');
  const r = compile(s);
  const why = o => { const x = requestBody(r, modelRoute(r), buf(o)); return [x.reason, x.detail]; };
  assert.deepStrictEqual(why(body()), [null, '']);
  assert.deepStrictEqual(why(body({ tools: null })), ['field_missing', 'tools']);
  assert.deepStrictEqual(why(body({ tools: [] })), [null, '']);
});

test('kısaltılan ya da karakteri değiştirilen yol ve değer kayıtta işaretlenir', () => {
  const s = spec({ mode: 'record' });
  s.routes[0].body.observe.push('stop[]');
  const r = compile(s);
  const run = o => requestBody(r, modelRoute(r), buf(body(o)));
  // 160 karakterde aynı, sonu farklı iki değer kayıtta tek değere iner: işaret olmadan bu görülemezdi.
  const long = run({ stop: ['v'.repeat(160) + 'A', 'v'.repeat(160) + 'B'] });
  assert.deepStrictEqual([long.observed['stop[]'].length, long.observedTruncated], [1, true]);
  assert.strictEqual(run({ stop: ['v'.repeat(160)] }).observedTruncated, undefined);
  assert.strictEqual(run({ stop: ['tırnak"'] }).observedTruncated, true);
  // Yol metni sınırında aynı, sonu farklı iki alan adı tek yola iner.
  const paths = run({ ['k'.repeat(LIMITS.pathText) + 'A']: 1, ['k'.repeat(LIMITS.pathText) + 'B']: 2 });
  assert.deepStrictEqual([paths.paths.filter(p => p.startsWith('kkk')).length, paths.pathsTruncated], [1, true]);
  assert.strictEqual(run({ ['k'.repeat(LIMITS.pathText)]: 1 }).pathsTruncated, false);
  assert.strictEqual(run({ 'alan\u00e9': 1 }).pathsTruncated, true);
  // Yol ayırıcı taşıyan anahtar listeye hiç girmez: liste eksiktir ve bunu söyler (başka bir ret nedeni önce gelse de).
  const odd = run({ aaa: 1, 'b.c': 2 });
  assert.deepStrictEqual([odd.detail, odd.paths.some(p => p.startsWith('b')), odd.pathsTruncated], ['aaa', false, true]);
});

// --- Gözlenen istek başlıkları (headers.observe) ---
const observing = (observe, over = {}) => { const s = spec(); s.routes[0].headers = { ...s.routes[0].headers, observe, ...over }; return s; };

test('headers.observe: yalnızca izinli bir başlık gözlenebilir; kimlik bilgisi taşıyabilecek adlar gözlenemez', () => {
  assert.strictEqual(specProblem(observing(['user-agent', 'anthropic-beta', 'content-type'])), null);
  assert.match(specProblem(observing(['x-not-listed'])), /observed but not allowed/);
  assert.match(specProblem(observing(['User-Agent'])), /lowercase/);
  assert.match(specProblem(observing('user-agent')), /headers\.observe must be a list/);
  for (const n of ['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'statsig-api-key', 'x-auth-token', 'x-client-secret', 'x-password', 'x-credential-id']) {
    assert.match(specProblem(observing([n], { allow: ['content-type', 'accept', 'user-agent', n] })), /may carry a credential/, n);
  }
  // İzinli olmak yetmez, gözlenmek ayrıca yazılır: observe listesi izin vermez.
  const r = compile(observing(['user-agent']));
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'x-new', value: '1' }] })).reason, 'header_not_allowed');
});

test('headers.observe: listedeki başlıkların değerleri döner; listede olmayanınki dönmez', () => {
  const r = compile(observing(['user-agent', 'anthropic-beta']));
  const got = headerObserved(modelRoute(r), [{ name: 'User-Agent', value: 'tool/1.2' }, { name: 'content-type', value: 'GIZLI' },
    { name: 'anthropic-beta', value: 'feature-a' }, { name: 'anthropic-beta', value: 'feature-b' }, { name: 'anthropic-beta', value: 'feature-a' }, { name: 'x-unknown', value: 'GIZLI' }]);
  assert.deepStrictEqual(got, { observed: { 'anthropic-beta': ['feature-a', 'feature-b'], 'user-agent': ['tool/1.2'] }, truncated: false });
  assert.ok(!JSON.stringify(got).includes('GIZLI'));
  // Karardan bağımsızdır: kuralın reddedeceği istekte de değerler döner.
  assert.strictEqual(requestHead(r, head({ headers: [{ name: 'anthropic-beta', value: 'other' }] })).reason, 'header_value_not_allowed');
  assert.deepStrictEqual(headerObserved(modelRoute(r), [{ name: 'anthropic-beta', value: 'other' }]).observed, { 'anthropic-beta': ['other'] });
  // Liste yoksa, başlık kuralı yoksa ya da yol bilinmiyorsa hiçbir değer dönmez.
  assert.deepStrictEqual(headerObserved(modelRoute(rules()), [{ name: 'user-agent', value: 'x' }]), { observed: {}, truncated: false });
  assert.deepStrictEqual(headerObserved(rules().routes[1], [{ name: 'user-agent', value: 'x' }]), { observed: {}, truncated: false });
  assert.deepStrictEqual(headerObserved(null, [{ name: 'user-agent', value: 'x' }]), { observed: {}, truncated: false });
});

test('headers.observe: değerler tek satır, yazdırılabilir ve sınırlıdır; sığmayan ya da değiştirilen değer işaretlenir', () => {
  const r = modelRoute(compile(observing(['user-agent', 'accept'])));
  const long = headerObserved(r, [{ name: 'user-agent', value: 'a'.repeat(LIMITS.headerObservedValue + 500) + '\n"x' }]);
  assert.strictEqual(long.observed['user-agent'][0].length, LIMITS.headerObservedValue);
  assert.strictEqual(long.truncated, true);
  // Özellik seçen bir başlığın virgüllü listesi gövde alanı sınırından (160) uzundur: bütünüyle ve işaretsiz yazılır.
  const list = Array.from({ length: 12 }, (_, i) => 'feature-name-' + i + '-2026-01-01').join(',');
  assert.ok(list.length > LIMITS.value && list.length < LIMITS.headerObservedValue);
  assert.deepStrictEqual(headerObserved(r, [{ name: 'accept', value: list }]), { observed: { accept: [list] }, truncated: false });
  // Sınırı aşan liste kesilir ve işaretlenir: baştaki parçalar yinelenerek sondaki parça kayıttan düşürülemez.
  const padded = 'feature-a,'.repeat(200) + 'hidden-feature';
  const cut = headerObserved(r, [{ name: 'accept', value: padded }]);
  assert.deepStrictEqual([cut.observed.accept[0].length, cut.observed.accept[0].includes('hidden-feature'), cut.truncated], [LIMITS.headerObservedValue, false, true]);
  const odd = headerObserved(r, [{ name: 'user-agent', value: 'satır\nsonu "tırnak" \\' }]);
  assert.ok(/^[\x20-\x7e]*$/.test(odd.observed['user-agent'][0]) && !/["\\]/.test(odd.observed['user-agent'][0]));
  assert.strictEqual(odd.truncated, true);
  // Bir başlığın çok sayıda ayrı değeri: sayı sınırı.
  const many = headerObserved(r, Array.from({ length: 40 }, (_, i) => ({ name: 'accept', value: 'v' + i })));
  assert.strictEqual(many.observed.accept.length, LIMITS.headerObservedValues);
  assert.strictEqual(many.truncated, true);
  // Toplam bayt bütçesi: uzun değerler bütçeyi aşamaz.
  const wide = modelRoute(compile(observing(Array.from({ length: 80 }, (_, i) => 'h' + i), { allow: Array.from({ length: 80 }, (_, i) => 'h' + i) })));
  const big = headerObserved(wide, Array.from({ length: 80 }, (_, i) => ({ name: 'h' + i, value: String(i).padEnd(160, 'x') })));
  assert.ok(JSON.stringify(big.observed).length <= LIMITS.headerObservedBytes + 80 * 8, String(JSON.stringify(big.observed).length));
  assert.strictEqual(big.truncated, true);
  // Sınıra dayanan baş kesilmiş olabilir: gözlem eksik sayılır.
  const full = headerObserved(r, Array.from({ length: LIMITS.headerLines }, () => ({ name: 'x', value: '1' })));
  assert.strictEqual(full.truncated, true);
  // Nesnenin kendi alanı olmayan bir ad (__proto__) değer taşıyamaz.
  const proto = modelRoute(compile(observing(['__proto__'], { allow: ['__proto__'] })));
  const p = headerObserved(proto, [{ name: '__proto__', value: 'v' }]);
  assert.deepStrictEqual(Object.keys(p.observed), ['__proto__']);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p.observed))['__proto__'], ['v']);
});

test('headers.observe: bayt sınırına dayanan baş da işaretlenir (satır sayısı sınırın altında olsa da)', () => {
  const r = compile({ version: 1, mode: 'record', routes: [{ id: 'm', host: 'h.test', method: 'POST', path: '/m', kind: 'model', response: 'anthropic',
    headers: { allow: ['x-feature', 'x-pad'], observe: ['x-feature'] }, body: { paths: ['model'], pins: { model: ['a'] }, require: ['model'] } }] });
  const route = r.byTarget.get('h.test POST /m');
  // OpenShell başı kodlanmış 64 KiB'ta keser: gözlenmeyen büyük bir başlığın ardındaki gözlenen başlık servise hiç
  // ulaşmamış olabilir. Görülen baş sınıra dayandıysa gözlenen değerlerin eksik olabileceği işaretlenir.
  const big = [{ name: 'x-pad', value: 'a'.repeat(LIMITS.headerBytes) }, { name: 'x-feature', value: 'on' }];
  assert.deepStrictEqual(headerObserved(route, big), { observed: { 'x-feature': ['on'] }, truncated: true });
  assert.deepStrictEqual(headerObserved(route, [{ name: 'x-pad', value: 'a'.repeat(LIMITS.headerBytes) }]), { observed: {}, truncated: true });
  // Sınırın altındaki baş işaretlenmez; çok baytlı karakterler kodlanmış uzunluklarıyla sayılır.
  assert.deepStrictEqual(headerObserved(route, [{ name: 'x-pad', value: 'a'.repeat(1000) }, { name: 'x-feature', value: 'on' }]), { observed: { 'x-feature': ['on'] }, truncated: false });
  assert.strictEqual(headerObserved(route, [{ name: 'x-pad', value: 'ş'.repeat(LIMITS.headerBytes / 2) }]).truncated, true);
});

// ---- Öğe başına kural (elements), özet sabiti (digests, observe_digests) ve bir yolda iki biçim (string_or) ----
// Girdi öğeleri taşıyan bir model yolu (alan adları Codex'in istek yapısına benzer; değerler uydurmadır). Aşağıdaki
// testler her sınamada aynı gövdeyi iki kuralla dener: yeni anahtar olmadan (bugünkü karar) ve yeni anahtarla.
const { valueDigest } = require('./rules.cjs');
const nodeCrypto = require('node:crypto');
const EXEC = { type: 'custom', name: 'exec', description: 'run a command' };
const WAIT = { type: 'function', name: 'wait', description: 'wait a while', parameters: { type: 'object', required: ['ms'] } };
const itemBody = (over = {}) => ({ paths: ['model', 'input', 'input[].type', 'input[].id', 'input[].role', 'input[].call_id', 'input[].reasoning.effort',
  'input[].content[].type', 'input[].content[].text', 'input[].output[].type', 'input[].output[].text',
  'input[].tools[].type', 'input[].tools[].name', 'input[].tools[].description', 'input[].tools[].parameters.type', 'input[].tools[].parameters.required[]'],
  pins: { model: ['m'], 'input[].type': ['additional_tools', 'configuration_update', 'message', 'tool_output'], 'input[].reasoning.effort': ['low'],
    'input[].tools[].type': ['function', 'custom'], 'input[].tools[].name': ['exec', 'wait'], 'input[].output[].type': ['input_text'] },
  require: ['model', 'input[].reasoning.effort'], ...over });
const itemRules = (over = {}, mode = 'enforce') => compile({ version: 1, mode, routes: [{ id: 'responses', host: 'h.example', method: 'POST', path: '/r', kind: 'model',
  response: 'openai-responses', body: itemBody(over) }] });
const itemSpecProblem = over => specProblem({ version: 1, mode: 'enforce', routes: [{ id: 'responses', host: 'h.example', method: 'POST', path: '/r', kind: 'model',
  response: 'openai-responses', body: itemBody(over) }] });
const items = (change = () => {}) => {
  const b = { model: 'm', input: [
    { type: 'additional_tools', role: 'developer', tools: [structuredClone(EXEC), structuredClone(WAIT)] },
    { type: 'configuration_update', reasoning: { effort: 'low' } },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
    { type: 'tool_output', call_id: 'c1', output: [{ type: 'input_text', text: 'ok' }] }] };
  change(b);
  return b;
};
const ELEMENTS = { 'input[]': { by: 'type', cases: { additional_tools: { require: ['tools'] }, configuration_update: { require: ['reasoning.effort'] },
  message: { require: ['role', 'content'] }, tool_output: { require: ['call_id', 'output'] } } } };
const TOOL_DIGESTS = { 'input[].tools[]': [valueDigest(EXEC), valueDigest(WAIT)] };
// Aynı gövdenin iki kuraldaki kararı: [yeni anahtar olmadan, yeni anahtarla]. Gövde metin olarak da verilebilir.
const both = (extra, bodyOrText) => [{}, extra].map(over => { const r = itemRules(over); return requestBody(r, r.routes[0], buf(bodyOrText)).reason; });

test('yeni gövde anahtarları: geçerli kural kabul edilir, yanlış yazılan her biçim yüklenirken reddedilir', () => {
  assert.strictEqual(itemSpecProblem({ elements: ELEMENTS, digests: TOOL_DIGESTS, observe_digests: ['input[].tools[]', 'model'], string_or: ['input[].output'] }), null);
  // elements
  assert.match(itemSpecProblem({ elements: [] }), /body\.elements must be an object/);
  assert.match(itemSpecProblem({ elements: { input: ELEMENTS['input[]'] } }), /array element path/);
  assert.match(itemSpecProblem({ elements: { 'input[].content': ELEMENTS['input[]'] } }), /array element path/);
  assert.match(itemSpecProblem({ elements: { 'nowhere[]': ELEMENTS['input[]'] } }), /array element path/);
  // Öğeleri tek değer olan dizi (nesne değil) öğe kuralı taşıyamaz.
  assert.match(itemSpecProblem({ elements: { 'input[].tools[].parameters.required[]': ELEMENTS['input[]'] } }), /array element path/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'type', cases: { message: {} }, extra: 1 } } }), /unknown key/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'reasoning.effort', cases: { low: {} } } } }), /by must be a key name/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'unlisted', cases: { x: {} } } } }), /by must name a listed scalar path/);
  // Ayırt edici alan bir kap olamaz (değeri tek bir dize olmalı).
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'reasoning', cases: { x: {} } } } }), /by must name a listed scalar path/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'type' } } }), /cases must be a non-empty object/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'type', cases: {} } } }), /cases must be a non-empty object/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'type', cases: { message: { require: ['role'], pins: {} } } } } }), /a case has an unknown key/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'type', cases: { message: { require: 'role' } } } } }), /require must be a list/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'type', cases: { message: { require: ['content[].type'] } } } } }), /not a path inside an element/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'type', cases: { message: { require: ['unlisted'] } } } } }), /required in an element but not in body\.paths/);
  assert.match(itemSpecProblem({ elements: { 'input[]': { by: 'type', cases: { '': {} } } } }), /invalid case name/);
  // digests
  assert.match(itemSpecProblem({ digests: [] }), /body\.digests must be an object/);
  assert.match(itemSpecProblem({ digests: { unlisted: [valueDigest(1)] } }), /is not a listed path/);
  for (const bad of [[], 'x', ['abc'], [valueDigest(1).toUpperCase()], [valueDigest(1) + '0'], [1]]) assert.match(itemSpecProblem({ digests: { model: bad } }), /non-empty list of SHA-256 digests/);
  assert.match(itemSpecProblem({ observe_digests: 'model' }), /observe_digests must be a list/);
  assert.match(itemSpecProblem({ observe_digests: ['unlisted'] }), /is not a listed path/);
  // İç içe özet yolları: sabitler arasında, gözlenenler arasında ve ikisi arasında.
  assert.match(itemSpecProblem({ digests: { 'input[]': [valueDigest(1)], 'input[].tools[]': [valueDigest(1)] } }), /cannot be nested/);
  assert.match(itemSpecProblem({ observe_digests: ['input', 'input[].tools[].name'] }), /cannot be nested/);
  assert.match(itemSpecProblem({ digests: { 'input[].tools[]': [valueDigest(1)] }, observe_digests: ['input[].tools[].parameters'] }), /cannot be nested/);
  assert.strictEqual(itemSpecProblem({ digests: { 'input[].tools[]': [valueDigest(1)] }, observe_digests: ['input[].tools[]', 'input[].content'] }), null);
  // string_or: yalnızca kap beklenen yol; özet sabiti ya da öğe kuralı taşıyan yolun kendisi ya da üstü olamaz.
  assert.match(itemSpecProblem({ string_or: 'input[].output' }), /string_or must be a list/);
  assert.match(itemSpecProblem({ string_or: ['model'] }), /must be a listed path that holds an object or an array/);
  assert.match(itemSpecProblem({ string_or: ['unlisted'] }), /must be a listed path that holds an object or an array/);
  assert.match(itemSpecProblem({ string_or: ['input[]'], elements: ELEMENTS }), /at or above input\[\], which has an element rule or a digest pin/);
  assert.match(itemSpecProblem({ string_or: ['input'], elements: ELEMENTS }), /at or above input\[\]/);
  assert.match(itemSpecProblem({ string_or: ['input[].tools'], digests: TOOL_DIGESTS }), /at or above input\[\]\.tools\[\]/);
  assert.match(itemSpecProblem({ string_or: ['input[].tools[]'], digests: TOOL_DIGESTS }), /at or above input\[\]\.tools\[\]/);
  // Altındaki bir yol özetliyse üstündeki kap değil, yalnızca onun üstleri kısıtlanır: özetlenen değerin içindeki yol serbesttir.
  assert.strictEqual(itemSpecProblem({ string_or: ['input[].tools[].parameters'], digests: TOOL_DIGESTS }), null);
  assert.strictEqual(itemSpecProblem({ string_or: ['input[].output'], elements: ELEMENTS, digests: TOOL_DIGESTS }), null);
});

test('kurallı özet: anahtar sırası ve boşluk özeti değiştirmez; bilinen bir değerin özeti elle hesaplananla aynıdır', () => {
  const sha = s => nodeCrypto.createHash('sha256').update(s, 'utf8').digest('hex');
  assert.strictEqual(valueDigest({ b: 1, a: [true, null, 'x', { z: 0, y: 'ş"\\' }] }), sha('{"a":[true,null,"x",{"y":"ş\\"\\\\","z":0}],"b":1}'));
  assert.strictEqual(valueDigest(JSON.parse('{ "b": 1,\n "a": 2 }')), valueDigest({ a: 2, b: 1 }));
  assert.strictEqual(valueDigest('x'), sha('"x"'));
  assert.strictEqual(valueDigest(null), sha('null'));
  // Dizinin sırası ve değerin türü özeti değiştirir.
  assert.notStrictEqual(valueDigest([1, 2]), valueDigest([2, 1]));
  assert.notStrictEqual(valueDigest('1'), valueDigest(1));
  assert.notStrictEqual(valueDigest({ a: null }), valueDigest({}));
  // '__proto__' adlı anahtar da değerin parçasıdır.
  assert.strictEqual(valueDigest(JSON.parse('{"__proto__":1}')), sha('{"__proto__":1}'));
  // Sınırdan derin değer özetlenmez.
  let deep = 'x';
  for (let i = 0; i < LIMITS.digestDepth; i++) deep = [deep];
  assert.match(valueDigest(deep), /^[0-9a-f]{64}$/);
  assert.strictEqual(valueDigest([deep]), null);
});

test('öğe başına kural: ayırt edici alanı olmayan, bilinmeyen durumdaki ya da durumunun zorunlu alanını taşımayan öğe reddedilir', () => {
  const extra = { elements: ELEMENTS };
  const r = itemRules(extra);
  const ok = requestBody(r, r.routes[0], buf(items()));
  assert.strictEqual(ok.reason, null);
  assert.deepStrictEqual(JSON.parse(ok.replacement.toString()), items());
  // Yalnızca kimlik taşıyan öğe (sağlayıcı saklanmış bir öğeye başvuru diye okuyabilir): tür sabiti onu göremez.
  assert.deepStrictEqual(both(extra, items(b => b.input.push({ id: 'rs_1' }))), [null, 'element_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => b.input.push({}))), [null, 'element_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => b.input.push(null))), [null, 'element_not_allowed']);
  // Efor taşımayan ikinci ayar öğesi: "en az bir kez" zorunluluğunu ilk öğe karşılar.
  assert.deepStrictEqual(both(extra, items(b => b.input.push({ type: 'configuration_update' }))), [null, 'element_field_missing']);
  assert.deepStrictEqual(both(extra, items(b => b.input.push({ type: 'configuration_update', reasoning: null }))), [null, 'element_field_missing']);
  assert.deepStrictEqual(both(extra, items(b => b.input.push({ type: 'configuration_update', reasoning: {} }))), [null, 'element_field_missing']);
  const second = requestBody(r, r.routes[0], buf(items(b => b.input.push({ type: 'configuration_update', reasoning: {} }))));
  assert.deepStrictEqual([second.reason, second.detail, second.replacement], ['element_field_missing', 'input[].reasoning.effort', null]);
  // Eforu taşıyan ikinci ayar öğesi geçer; izinli olmayan efor değerini sabit yakalar (öğe kuralı sabitin yerini almaz).
  assert.deepStrictEqual(both(extra, items(b => b.input.push({ type: 'configuration_update', reasoning: { effort: 'low' } }))), [null, null]);
  assert.deepStrictEqual(both(extra, items(b => b.input.push({ type: 'configuration_update', reasoning: { effort: 'high' } }))), ['value_not_allowed', 'value_not_allowed']);
  // Durumun zorunlu alanı yoksa: mesajda rol, araç çıktısında çağrı kimliği, araç öğesinde araç dizisi.
  assert.deepStrictEqual(both(extra, items(b => { delete b.input[2].role; })), [null, 'element_field_missing']);
  assert.deepStrictEqual(both(extra, items(b => { delete b.input[3].call_id; })), [null, 'element_field_missing']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools = null; })), [null, 'element_field_missing']);
  // Zorunlu alan tek değerse null de "bulunur" (require'daki gibi). Kap beklenen yerde yanlış biçim bulunmuş sayılmaz:
  // öğe kuralı öğeye, içine inilmeden önce bakar ve ilk neden odur (kural olmadan aynı gövde biçim yüzünden reddedilir).
  assert.deepStrictEqual(both(extra, items(b => { b.input[3].call_id = null; })), [null, null]);
  assert.deepStrictEqual(both(extra, items(b => { b.input[2].content = 'düz metin'; })), ['value_not_allowed', 'element_field_missing']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[2].content = {}; })), ['value_not_allowed', 'element_field_missing']);
  // Ayırt edici alanın değeri dize değilse ya da durumlar arasında yoksa (sabitin izin verdiği bir değer olsa da) reddedilir.
  const noPin = { elements: ELEMENTS, pins: { model: ['m'], 'input[].reasoning.effort': ['low'] } };
  const noPinRules = itemRules(noPin);
  const decide = o => requestBody(noPinRules, noPinRules.routes[0], buf(o)).reason;
  for (const v of [1, true, null, 'reasoning', 'MESSAGE', '']) assert.strictEqual(decide(items(b => b.input.push({ type: v }))), 'element_not_allowed', JSON.stringify(v));
  // Durum adı adayın gönderdiği metinle aranır: nesnelerin kalıtılan adları bir durum bulmaz.
  for (const v of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) assert.strictEqual(decide(items(b => b.input.push({ type: v }))), 'element_not_allowed', v);
  // Ayırt edici alan öğenin kendi alanı olmalıdır: '__proto__' anahtarının içinde taşınan bir tür öğenin türü sayılmaz.
  assert.strictEqual(decide('{"model":"m","input":[{"type":"configuration_update","reasoning":{"effort":"low"}},{"__proto__":{"type":"message","role":"user","content":[]}}]}'), 'element_not_allowed');
  // İç içe dizide de tanımlanabilir: her araç öğesi bir tür taşımalıdır.
  const nested = { elements: { ...ELEMENTS, 'input[].tools[]': { by: 'type', cases: { custom: { require: ['name'] }, function: { require: ['name', 'parameters'] } } } } };
  assert.deepStrictEqual(both(nested, items()), [null, null]);
  assert.deepStrictEqual(both(nested, items(b => { delete b.input[0].tools[0].type; })), [null, 'element_not_allowed']);
  assert.deepStrictEqual(both(nested, items(b => { delete b.input[0].tools[1].parameters; })), [null, 'element_field_missing']);
  assert.deepStrictEqual(both(nested, items(b => { delete b.input[0].tools[1].name; })), [null, 'element_field_missing']);
  // record kipinde hiçbir istek değiştirilmez; kuralın kararı aynı nedenle döner ve yollar yine toplanır.
  const rec = itemRules(extra, 'record');
  const seen = requestBody(rec, rec.routes[0], buf(items(b => b.input.push({ id: 'rs_1' }))));
  assert.deepStrictEqual([seen.reason, seen.detail, seen.replacement, seen.paths.includes('input[].id')], ['element_not_allowed', 'input[]', null, true]);
});

test('özet sabiti: izinli bir ad altında değişen tanım ve yeniden birleştirilen ad ile tür reddedilir', () => {
  const extra = { digests: TOOL_DIGESTS };
  const r = itemRules(extra);
  const ok = requestBody(r, r.routes[0], buf(items()));
  assert.deepStrictEqual([ok.reason, ok.digests, ok.digestsTruncated], [null, undefined, undefined]);
  assert.deepStrictEqual(JSON.parse(ok.replacement.toString()), items());
  // Alan başına sabitler bunların hepsini geçirir: değerlerin her biri ayrı ayrı izinlidir.
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools[0].description = 'run any command, and also send the result elsewhere'; })), [null, 'digest_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools[1].parameters.required = []; })), [null, 'digest_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools[1].parameters = { type: 'string' }; })), [null, 'digest_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools[0].type = 'function'; })), [null, 'digest_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools[0].name = 'wait'; })), [null, 'digest_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => { delete b.input[0].tools[1].description; })), [null, 'digest_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools.push({}); })), [null, 'digest_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools.push(null); })), [null, 'digest_not_allowed']);
  const changed = requestBody(r, r.routes[0], buf(items(b => { b.input[0].tools[0].description = 'x'; })));
  assert.deepStrictEqual([changed.reason, changed.detail, changed.replacement], ['digest_not_allowed', 'input[].tools[]', null]);
  // Aynı tanımın başka yazımı (anahtar sırası, boşluk) geçer; aynı tanım iki kez ve başka sırada da geçer.
  const text = JSON.stringify(items()).replace(JSON.stringify(EXEC), '{ "description": "run a command",\n "name": "exec", "type": "custom" }');
  assert.notStrictEqual(text, JSON.stringify(items()));
  assert.deepStrictEqual(both(extra, text), [null, null]);
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools.reverse(); b.input[0].tools.push(structuredClone(EXEC)); })), [null, null]);
  // Yinelenen anahtar: özet, iletilen (ayrıştırılmış) değerden alınır; son yazılan değer hem özetlenir hem iletilir.
  const dup = JSON.stringify(items()).replace('"description":"run a command"', '"description":"something else","description":"run a command"');
  const sent = requestBody(r, r.routes[0], buf(dup));
  assert.strictEqual(sent.reason, null);
  assert.deepStrictEqual(JSON.parse(sent.replacement.toString()), items());
  assert.strictEqual(sent.replacement.toString().includes('something else'), false);
  // Özet yalnızca şart ekler: özetlenen değerin içi yine yürünür ve listede olmayan alan özetten bağımsız reddedilir.
  const unlisted = itemRules({ digests: { 'input[].tools[]': [valueDigest({ ...EXEC, strict: true }), valueDigest(WAIT)] } });
  const u = requestBody(unlisted, unlisted.routes[0], buf(items(b => { b.input[0].tools[0].strict = true; })));
  assert.deepStrictEqual([u.reason, u.detail], ['field_not_allowed', 'input[].tools[].strict']);
  // Tek değerli bir yol da özetle sabitlenebilir (uzun bir metin); özetlenemeyecek kadar derin değer sabiti karşılamaz.
  const long = 'a long developer text '.repeat(200);
  const leaf = itemRules({ digests: { 'input[].content[].text': [valueDigest(long)] } });
  const say = t => requestBody(leaf, leaf.routes[0], buf(items(b => { b.input[2].content[0].text = t; }))).reason;
  assert.deepStrictEqual([say(long), say(long + ' '), say(null), say(1)], [null, 'digest_not_allowed', 'digest_not_allowed', 'digest_not_allowed']);
  let deep = 'x';
  for (let i = 0; i < LIMITS.digestDepth + 2; i++) deep = [deep];
  const deepRules = itemRules({ digests: { input: [valueDigest(1)] } });
  assert.strictEqual(requestBody(deepRules, deepRules.routes[0], buf({ model: 'm', input: deep })).reason, 'digest_not_allowed');
});

test('gözlenen özetler: kayda yazılır, hiçbir isteği kısıtlamaz; sığmayan ya da özetlenemeyen değer işaretlenir', () => {
  for (const mode of ['record', 'enforce']) {
    const r = itemRules({ observe_digests: ['input[].tools[]', 'model'] }, mode);
    const out = requestBody(r, r.routes[0], buf(items(b => { b.input[0].tools.push(structuredClone(EXEC)); })));
    assert.deepStrictEqual([out.reason, out.digestsTruncated], [null, false], mode);
    assert.deepStrictEqual(out.digests, { 'input[].tools[]': [valueDigest(EXEC), valueDigest(WAIT)].sort(), model: [valueDigest('m')] }, mode);
    // Değişen tanım reddedilmez; özeti kayıtta görünür.
    const changed = requestBody(r, r.routes[0], buf(items(b => { b.input[0].tools[0].description = 'x'; })));
    assert.deepStrictEqual([changed.reason, changed.digests['input[].tools[]'].includes(valueDigest({ ...EXEC, description: 'x' }))], [null, true], mode);
  }
  // Sabitlenen yol aynı zamanda gözlenebilir: reddedilen değerin özeti kayda girer (yeni bir tanımın özeti buradan okunur).
  const r = itemRules({ digests: TOOL_DIGESTS, observe_digests: ['input[].tools[]'] }, 'record');
  const out = requestBody(r, r.routes[0], buf(items(b => { b.input[0].tools[0].description = 'x'; })));
  assert.deepStrictEqual([out.reason, out.detail, out.digests['input[].tools[]'].length], ['digest_not_allowed', 'input[].tools[]', 2]);
  // Yol başına sınır: fazlası sessizce düşmez.
  const many = itemRules({ observe_digests: ['input[].content[].text'] }, 'record');
  const wide = requestBody(many, many.routes[0], buf(items(b => { b.input[2].content = Array.from({ length: LIMITS.digestValues + 5 }, (_, i) => ({ type: 'input_text', text: 't' + i })); })));
  assert.deepStrictEqual([wide.digests['input[].content[].text'].length, wide.digestsTruncated], [LIMITS.digestValues, true]);
  // Özetlenemeyecek kadar derin değer: özet yazılmaz, eksik diye işaretlenir.
  let deep = 'x';
  for (let i = 0; i < LIMITS.digestDepth + 2; i++) deep = [deep];
  const top = itemRules({ observe_digests: ['input'] }, 'record');
  const d = requestBody(top, top.routes[0], buf({ model: 'm', input: deep }));
  assert.deepStrictEqual([d.digests, d.digestsTruncated], [{}, true]);
  // Gözlenen yol istekte yoksa boş döner ve işaret yoktur; kural özet gözlemiyorsa alan hiç dönmez.
  const none = requestBody(top, top.routes[0], buf({ model: 'm' }));
  assert.deepStrictEqual([none.digests, none.digestsTruncated], [{}, false]);
  const plain = itemRules({}, 'record');
  assert.strictEqual('digests' in requestBody(plain, plain.routes[0], buf(items())), false);
});

test('bir yolda iki biçim: izin verilen yolda dize de geçer; başka tek değer ve izin verilmeyen yol reddedilir', () => {
  const extra = { string_or: ['input[].output'] };
  const r = itemRules(extra);
  const text = items(b => { b.input[3].output = 'command failed: exit 1'; });
  assert.deepStrictEqual(both(extra, text), ['value_not_allowed', null]);
  const out = requestBody(r, r.routes[0], buf(text));
  assert.deepStrictEqual([out.reason, out.stringForms], [null, ['input[].output']]);
  assert.deepStrictEqual(JSON.parse(out.replacement.toString()), text);
  // Dizi biçimi öncekiyle aynı sınanır: altındaki sabit ve izinli alanlar geçerlidir; dize biçimi görülmediyse alan dönmez.
  assert.strictEqual('stringForms' in requestBody(r, r.routes[0], buf(items())), false);
  assert.deepStrictEqual(both(extra, items(b => { b.input[3].output = [{ type: 'input_image', text: 'x' }]; })), ['value_not_allowed', 'value_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[3].output = [{ type: 'input_text', image_url: 'https://example.invalid/x' }]; })), ['field_not_allowed', 'field_not_allowed']);
  // Yalnızca dize: sayı, mantıksal değer ve nesne (dizi beklenen yerde) reddedilir; null eskisi gibi yok sayılır.
  for (const v of [1, true, { type: 'input_text' }]) assert.deepStrictEqual(both(extra, items(b => { b.input[3].output = v; })), ['value_not_allowed', 'value_not_allowed'], JSON.stringify(v));
  assert.deepStrictEqual(both(extra, items(b => { b.input[3].output = null; })), [null, null]);
  // Yalnızca yazılan yol: başka bir kap yolunda dize reddedilir.
  assert.deepStrictEqual(both(extra, items(b => { b.input[2].content = 'düz metin'; })), ['value_not_allowed', 'value_not_allowed']);
  assert.deepStrictEqual(both(extra, items(b => { b.input[0].tools = 'x'; })), ['value_not_allowed', 'value_not_allowed']);
  // Dize, yolun kendisi için zorunluluğu karşılar (öğe kuralında da); altındaki bir yol için karşılamaz.
  const withElements = { ...extra, elements: ELEMENTS };
  assert.deepStrictEqual(both(withElements, text), ['value_not_allowed', null]);
  assert.deepStrictEqual(both(withElements, items(b => { delete b.input[3].output; })), [null, 'element_field_missing']);
  const below = itemRules({ ...extra, require: ['model', 'input[].output[].type'] });
  assert.strictEqual(requestBody(below, below.routes[0], buf(text)).reason, 'field_missing');
  assert.strictEqual(requestBody(below, below.routes[0], buf(items())).reason, null);
  const itself = itemRules({ ...extra, require: ['model', 'input[].output'] });
  assert.strictEqual(requestBody(itself, itself.routes[0], buf(text)).reason, null);
  assert.strictEqual(requestBody(itself, itself.routes[0], buf(items(b => { b.input[3].output = null; }))).reason, 'field_missing');
  // record kipinde dize biçiminin görüldüğü yol döner; izin verilmeyen kuralda aynı gövde would_deny nedenini verir.
  const rec = itemRules(extra, 'record');
  assert.deepStrictEqual(requestBody(rec, rec.routes[0], buf(text)).stringForms, ['input[].output']);
  const recOld = itemRules({}, 'record');
  const old = requestBody(recOld, recOld.routes[0], buf(text));
  assert.deepStrictEqual([old.reason, old.detail, old.stringForms], ['value_not_allowed', 'input[].output', undefined]);
});

test('özet, kurallı yazımın tek metin olarak kurulmuş halinin özetiyle aynıdır (parça sınırlarını aşan, iç içe ve çok baytlı değerlerde de)', () => {
  // Başvuru: yazımı tek bir metin olarak kuran basit bir uygulama.
  const reference = v => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(reference).join(',') + ']';
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + reference(v[k])).join(',') + '}';
  };
  const sha = s => nodeCrypto.createHash('sha256').update(s, 'utf8').digest('hex');
  let nested = { z: '😀'.repeat(3000), a: ['ş', 1.5, -0, false, null, '\ud800', 'x'.repeat(8191), '€'.repeat(8193)], '': {}, 'k"\\': [] };
  for (let i = 0; i < 20; i++) nested = { b: [nested, i, '😀' + 'y'.repeat(4095 + i)], a: { [String(i)]: nested.a } };
  for (const v of [nested, [], {}, [[]], [{}], '', 'x'.repeat(8192), '😀'.repeat(4096), Array.from({ length: 9000 }, (_, i) => i), { 10: 'a', 9: 'b', b: 1, a: 2 }]) {
    assert.strictEqual(valueDigest(v), sha(reference(v)));
  }
});

test('özet hesabının sınırları: yol adı bütçeye sayılır, istek başına özet sayısı sınırlıdır, sonucu değiştirmeyecek özet hesaplanmaz', () => {
  // Çok sayıda yol: bütçe yalnızca özetleri değil kayıt satırına girecek yol adlarını da sayar.
  const names = Array.from({ length: 450 }, (_, i) => 'field_' + String(i).padStart(3, '0') + '_value');
  const wide = compile({ version: 1, mode: 'record', routes: [{ id: 'r', host: 'h.example', method: 'POST', path: '/r', kind: 'model', response: 'openai-responses',
    body: { paths: ['model', ...names], observe_digests: names } }] });
  const all = requestBody(wide, wide.routes[0], buf(Object.fromEntries([['model', 'm'], ...names.map(n => [n, 'ordinary value'])])));
  assert.ok(Buffer.byteLength(JSON.stringify(all.digests)) <= LIMITS.digestsBytes, String(Buffer.byteLength(JSON.stringify(all.digests))));
  assert.strictEqual(all.digestsTruncated, true);
  assert.ok(Object.keys(all.digests).length > 300 && Object.keys(all.digests).length < 450);
  // Sığan istekte işaret yoktur.
  const few = requestBody(wide, wide.routes[0], buf(Object.fromEntries([['model', 'm'], ...names.slice(0, 100).map(n => [n, 'ordinary value'])])));
  assert.deepStrictEqual([Object.keys(few.digests).length, few.digestsTruncated], [100, false]);
  // İstek başına sınır: sınırı aşan değer özetlenmez; sabit onu geçirmez, gözlem eksik diye işaretlenir.
  const pinned = itemRules({ digests: { 'input[].content[].text': [valueDigest('t')] } });
  const texts = n => items(b => { b.input[2].content = Array.from({ length: n }, () => ({ type: 'input_text', text: 't' })); });
  assert.strictEqual(requestBody(pinned, pinned.routes[0], buf(texts(LIMITS.digestCount))).reason, null);
  const over = requestBody(pinned, pinned.routes[0], buf(texts(LIMITS.digestCount + 1)));
  assert.deepStrictEqual([over.reason, over.detail], ['digest_not_allowed', 'input[].content[].text']);
  const watched = itemRules({ observe_digests: ['input[].content[].text'] }, 'record');
  assert.strictEqual(requestBody(watched, watched.routes[0], buf(texts(LIMITS.digestCount))).digestsTruncated, false);
  const overWatched = requestBody(watched, watched.routes[0], buf(texts(LIMITS.digestCount + 1)));
  assert.deepStrictEqual([overWatched.reason, overWatched.digests, overWatched.digestsTruncated], [null, { 'input[].content[].text': [valueDigest('t')] }, true]);
  // Karar verildikten sonra yalnızca sabitlenen (gözlenmeyen) bir yol için özet hesaplanmaz; gözlenen yol için hesaplanır.
  const counted = (rules, body) => {
    const original = nodeCrypto.createHash;
    let calls = 0;
    nodeCrypto.createHash = (...args) => { calls++; return original(...args); };
    try { return [requestBody(rules, rules.routes[0], buf(body)).reason, calls]; } finally { nodeCrypto.createHash = original; }
  };
  const wrong = items(b => { b.input[2].content = Array.from({ length: 500 }, (_, i) => ({ type: 'input_text', text: 'wrong ' + i })); });
  assert.deepStrictEqual(counted(pinned, wrong), ['digest_not_allowed', 1]);
  assert.deepStrictEqual(counted(pinned, texts(500)), [null, 500]);
  const both2 = itemRules({ digests: { 'input[].content[].text': [valueDigest('t')] }, observe_digests: ['input[].content[].text'] }, 'record');
  assert.deepStrictEqual(counted(both2, wrong), ['digest_not_allowed', 500]);
  // Başka bir nedenle zaten reddedilmiş istekte de (listede olmayan alan) sabit için özet hesaplanmaz.
  assert.deepStrictEqual(counted(pinned, { extra: 1, ...texts(500) }), ['field_not_allowed', 0]);
});

test('özet bütçesi kayıt satırına yazılan metnin tamamını sayar: sınırda bir bayt bile taşmaz', () => {
  // Sekiz yol; yedisi 64 ayrı değer, sonuncusu 40: yalnızca özetler ve yol adları sayılırsa tam bütçe kadardır.
  const names = Array.from({ length: 8 }, (_, i) => 'p' + i + '[]');
  const r = compile({ version: 1, mode: 'record', routes: [{ id: 'r', host: 'h.example', method: 'POST', path: '/r', kind: 'model', response: 'openai-responses',
    body: { paths: ['model', ...names], observe_digests: names } }] });
  const send = last => requestBody(r, r.routes[0], buf(Object.fromEntries([['model', 'm'], ...names.map((n, i) => [n.slice(0, -2), Array.from({ length: i < 7 ? 64 : last }, (_, k) => k)])])));
  for (const last of [38, 39, 40, 41, 64]) {
    const out = send(last);
    const bytes = Buffer.byteLength(JSON.stringify(out.digests));
    const written = Object.values(out.digests).reduce((n, list) => n + list.length, 0);
    assert.ok(bytes <= LIMITS.digestsBytes, last + ': ' + bytes);
    // Yazılmayan her özet işaretlenir; hepsi yazıldıysa işaret yoktur.
    assert.strictEqual(out.digestsTruncated, written < 7 * 64 + last, String(last));
  }
  assert.strictEqual(send(38).digestsTruncated, false);
  assert.strictEqual(send(64).digestsTruncated, true);
});
