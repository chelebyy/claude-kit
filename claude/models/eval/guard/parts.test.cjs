'use strict';
// Yanıt okuyucu, belirteç doğrulama ve kayıt yazıcının testleri.
// Çalıştırma: node --test claude/models/eval/guard/parts.test.cjs  (kurulum adımı gerekmez)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { reader, SseReader, MAX_EVENT_BYTES } = require('./response.cjs');
const { verifier, bearer, TYP } = require('./jwt.cjs');
const { openRecord } = require('./record.cjs');

const sse = events => events.map(([e, d]) => 'event: ' + e + '\ndata: ' + JSON.stringify(d) + '\n\n').join('');
const feed = (rd, text, size) => { const b = Buffer.from(text); for (let i = 0; i < b.length; i += size) rd.push(b.subarray(i, i + size)); rd.end(); return rd.fields(); };

const ANTHROPIC = sse([
  ['message_start', { type: 'message_start', message: { model: 'model-a', usage: { input_tokens: 10, cache_read_input_tokens: 4, output_tokens: 1, service_tier: 'standard' } } }],
  ['content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'çıktı metni kayda girmez' } }],
  ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 42 } }],
  ['message_stop', { type: 'message_stop' }]]);

test('Anthropic akışı: model, kullanım, katman ve bitiş okunur; parça sınırı sonucu değiştirmez', () => {
  const want = { models: ['model-a'], complete: true, events: 4, usage: { input_tokens: 10, cache_read_input_tokens: 4, output_tokens: 42 },
    service_tier: 'standard', stop_reason: 'end_turn', format: 'sse' };
  for (const size of [1, 7, 4096]) assert.deepStrictEqual(feed(reader('anthropic', 'text/event-stream; charset=utf-8'), ANTHROPIC, size), want, 'parça ' + size);
  assert.ok(!JSON.stringify(feed(reader('anthropic', 'text/event-stream'), ANTHROPIC, 50)).includes('kayda girmez'));
});

test('yarıda kesilen Anthropic akışı tamamlanmış sayılmaz', () => {
  const f = feed(reader('anthropic', 'text/event-stream'), ANTHROPIC.slice(0, ANTHROPIC.indexOf('event: message_delta')), 16);
  assert.strictEqual(f.complete, false);
  assert.deepStrictEqual(f.models, ['model-a']);
  assert.strictEqual(f.stop_reason, undefined);
});

test('OpenAI Responses akışı: model, efor, katman, erişim programı, kullanım ve araç sayıları okunur', () => {
  const response = { model: 'model-x', status: 'completed', reasoning: { effort: 'medium' }, service_tier: 'default', access_programs: { cyber: 'standard' },
    usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 60 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 5 }, total_tokens: 120 },
    tool_usage: { web_search: { num_requests: 0 } }, tools: [{ type: 'namespace', name: 'functions' }, { type: 'namespace', name: 'clock' }], output: [{ content: 'kayda girmez' }] };
  const text = sse([['response.created', { type: 'response.created', response: { model: 'model-x', status: 'in_progress', service_tier: 'auto' } }],
    ['response.output_text.delta', { type: 'response.output_text.delta', delta: 'kayda girmez' }],
    ['response.completed', { type: 'response.completed', response }]]);
  const f = feed(reader('openai-responses', 'text/event-stream'), text.replace(/\n/g, '\r\n'), 13);
  assert.deepStrictEqual(f, { models: ['model-x'], complete: true, events: 3, service_tier: 'default', status: 'completed', effort: 'medium',
    access_programs: { cyber: 'standard' }, usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120, cached_tokens: 60, reasoning_tokens: 5 },
    tool_usage: { web_search: 0 }, tool_types: ['namespace'], format: 'sse' });
});

test('içerik türü başlığı olmayan yanıt: biçim gövdenin başından anlaşılır (canlıda görülen Codex yanıtı böyledir)', () => {
  const text = sse([['response.created', { type: 'response.created', response: { model: 'model-x', status: 'in_progress' } }],
    ['response.completed', { type: 'response.completed', response: { model: 'model-x', status: 'completed', service_tier: 'default', usage: { input_tokens: 4, output_tokens: 2 } } }]]);
  const want = { models: ['model-x'], complete: true, events: 2, service_tier: 'default', status: 'completed', usage: { input_tokens: 4, output_tokens: 2 }, format: 'sse', format_from: 'body' };
  // Başlık hiç yok, boş ya da yalnızca boşluk; parça boyu ne olursa olsun (tek baytlık parçalar dahil).
  for (const ct of [undefined, '', '  ']) for (const size of [1, 5, 4096]) assert.deepStrictEqual(feed(reader('openai-responses', ct), text, size), want, JSON.stringify([ct, size]));
  // Baştaki BOM ve boş satırlar, yorum satırı (":") ve data ile başlayan akış da olay akışıdır.
  for (const pre of ['\uFEFF', '\r\n\n', ': ping\n\n']) assert.deepStrictEqual(feed(reader('openai-responses', ''), pre + text, 3).models, ['model-x'], JSON.stringify(pre));
  assert.strictEqual(feed(reader('openai-responses', ''), 'data: ' + JSON.stringify({ type: 'response.completed', response: { model: 'model-y' } }) + '\n\n', 2).format, 'sse');
  // Akışsız bir JSON gövdesi (hata yanıtı) da başından tanınır.
  assert.deepStrictEqual(feed(reader('openai-responses', ''), ' ' + JSON.stringify({ error: { code: 'usage_limit_reached', message: 'x' } }), 4),
    { models: [], complete: false, error_type: 'usage_limit_reached', format: 'json', format_from: 'body' });
  // Tanınmayan bir baş, yalnızca boşluk ya da boş gövde okunmaz; olay akışına benzeyen ama öyle başlamayan metin de.
  for (const body of ['<html>event: x', '', '   \n', 'x'.repeat(2000), 'eventually: {}', 'datum']) {
    assert.deepStrictEqual(feed(reader('openai-responses', ''), body, 3), { models: [], complete: false, format: 'unread' }, JSON.stringify(body.slice(0, 20)));
  }
  // Başlık varsa o geçerlidir: başka bir tür bildiren yanıt, gövdesi olay akışına benzese de okunmaz.
  assert.deepStrictEqual(feed(reader('openai-responses', 'text/html'), text, 64), { models: [], complete: false, format: 'unread' });
  assert.strictEqual(feed(reader('openai-responses', 'text/event-stream'), text, 64).format_from, undefined);
});

test('başlıksız yanıt: baştaki BOM ayrıştırıcıya verilmez; olay akışından önce yalnızca boş satır, JSON\'dan önce her boşluk atlanır', () => {
  const done = { type: 'response.completed', response: { model: 'model-y', status: 'completed', service_tier: 'default' } };
  const dataFirst = 'data: ' + JSON.stringify(done) + '\n\n';
  const read = { models: ['model-y'], complete: true, events: 1, service_tier: 'default', status: 'completed', format: 'sse', format_from: 'body' };
  const unread = { models: [], complete: false, format: 'unread' };
  for (const size of [1, 2, 3, 4096]) {
    // BOM'dan hemen sonra gelen ilk alan da okunur (BOM alan adına yapışmaz).
    assert.deepStrictEqual(feed(reader('openai-responses', ''), '\uFEFF' + dataFirst, size), read, 'BOM + data ' + size);
    assert.deepStrictEqual(feed(reader('openai-responses', ''), '\uFEFF\r\n\n' + dataFirst, size), read, 'BOM + boş satır + data ' + size);
    // Olay adını yalnızca event satırı taşıyorsa o satır da kaybolmaz.
    assert.deepStrictEqual(feed(reader('anthropic', ''), '\uFEFFevent: message_start\ndata: {"message":{"model":"model-a"}}\n\n', size).models, ['model-a'], 'BOM + event ' + size);
    assert.deepStrictEqual(feed(reader('openai-responses', ''), '\uFEFF' + JSON.stringify({ error: { code: 'usage_limit_reached', message: 'x' } }), size),
      { models: [], complete: false, error_type: 'usage_limit_reached', format: 'json', format_from: 'body' }, 'BOM + JSON ' + size);
    assert.deepStrictEqual(feed(reader('openai-responses', ''), '\uFEFF \t\r\n' + JSON.stringify({ object: 'response', model: 'model-y', status: 'completed' }), size).models, ['model-y'], 'BOM + boşluk + JSON ' + size);
    // Alan adından önce boşluk ya da sekme olan satır olay akışı alanı değildir: böyle başlayan gövde okunmaz,
    // sonraki satırları olay akışına benzese de.
    for (const pre of [' ', '\t', '\n  ', '  id: 1\n']) assert.deepStrictEqual(feed(reader('openai-responses', ''), pre + dataFirst, size), unread, JSON.stringify(pre) + ' ' + size);
  }
  // Sıkıştırılmış (çözülmemiş) bir gövde hiçbir başa benzemez. Ham baytlar verilir (feed bir Buffer'ı olduğu gibi kopyalar).
  for (const magic of [[0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3], [0x28, 0xb5, 0x2f, 0xfd, 0x04, 0x58]]) {
    const raw = Buffer.concat([Buffer.from(magic), Buffer.from(dataFirst)]);
    assert.ok(Buffer.from(raw).subarray(0, magic.length).equals(Buffer.from(magic)));
    for (const size of [1, 4, 4096]) assert.deepStrictEqual(feed(reader('openai-responses', ''), raw, size), unread, magic[0] + ' ' + size);
  }
});

test('başlıksız yanıt: karar yalnızca ilk 512 bayta bakar ve parçalanmaya bağlı değildir', () => {
  const dataFirst = 'data: ' + JSON.stringify({ type: 'response.completed', response: { model: 'model-y' } }) + '\n\n';
  const json = JSON.stringify({ object: 'response', model: 'model-y' });
  const cases = [['\n'.repeat(507) + dataFirst, 'sse'], ['\n'.repeat(508) + dataFirst, 'unread'], ['\n'.repeat(600) + dataFirst, 'unread'],
    [' '.repeat(511) + json, 'json'], [' '.repeat(512) + json, 'unread'], ['\uFEFF' + '\n'.repeat(504) + dataFirst, 'sse'], ['\uFEFF' + '\n'.repeat(505) + dataFirst, 'unread']];
  for (const [body, format] of cases) {
    for (const size of [1, 5, 511, 512, 513, 4096]) {
      const f = feed(reader('openai-responses', ''), body, size);
      assert.deepStrictEqual([f.format, f.models], [format, format === 'unread' ? [] : ['model-y']], body.length + ' bayt, parça ' + size);
    }
  }
});

test('boş parçalar okuyucuda birikmez', () => {
  const text = 'data: ' + JSON.stringify({ type: 'response.completed', response: { model: 'model-y' } }) + '\n\n';
  const realConcat = Buffer.concat;
  let joined = 0;
  Buffer.concat = (list, n) => { joined += list.length; return realConcat(list, n); };
  try {
    for (const [ct, body, format] of [['', text, 'sse'], ['', JSON.stringify({ object: 'response', model: 'model-y' }), 'json'], ['application/json', JSON.stringify({ object: 'response', model: 'model-y' }), 'json']]) {
      joined = 0;
      const rd = reader('openai-responses', ct);
      rd.push(Buffer.from(body.slice(0, 2)));
      for (let i = 0; i < 2000; i++) rd.push(Buffer.alloc(0));
      rd.push(Buffer.from(body.slice(2)));
      for (let i = 0; i < 2000; i++) rd.push(Buffer.alloc(0));
      rd.end();
      const f = rd.fields();
      assert.deepStrictEqual([f.format, f.models], [format, ['model-y']], JSON.stringify(ct));
      assert.ok(joined <= 8, 'birleştirilen parça sayısı ' + joined + ' (' + JSON.stringify(ct) + ')');
    }
  } finally { Buffer.concat = realConcat; }
});

test('yanıtta iki ayrı model görülürse ikisi de kayda girer', () => {
  const text = sse([['response.created', { type: 'response.created', response: { model: 'model-x' } }], ['response.completed', { type: 'response.completed', response: { model: 'model-y' } }]]);
  assert.deepStrictEqual(feed(reader('openai-responses', 'text/event-stream'), text, 64).models, ['model-x', 'model-y']);
});

test('akışsız hata gövdesi: hata türü okunur, tamamlanmış sayılmaz', () => {
  const f = feed(reader('anthropic', 'application/json'), JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'metin kayda girmez' } }), 9);
  assert.deepStrictEqual(f, { models: [], complete: false, error_type: 'rate_limit_error', format: 'json' });
  const g = feed(reader('openai-responses', 'application/json'), JSON.stringify({ error: { code: 'usage_limit_reached', message: 'x' } }), 100);
  assert.strictEqual(g.error_type, 'usage_limit_reached');
});

test('tanınmayan içerik türü okunmaz; sayı olmayan kullanım değerleri ve uzun metinler kayda girmez', () => {
  assert.deepStrictEqual(feed(reader('anthropic', 'text/html'), '<html>', 3), { models: [], complete: false, format: 'unread' });
  const text = sse([['message_start', { type: 'message_start', message: { model: 'm'.repeat(500) + '\n', usage: { input_tokens: '7', output_tokens: -1, cache_read_input_tokens: 1.5 } } }]]);
  const f = feed(reader('anthropic', 'text/event-stream'), text, 64);
  assert.deepStrictEqual(f.usage, {});
  assert.strictEqual(f.models[0].length, 80);
  assert.ok(!/\n/.test(f.models[0]));
});

test('sınırı aşan olay atlanır ve sayılır; kalanı yeni bir satır gibi okunmaz', () => {
  const seen = [];
  const r = new SseReader((e, d) => seen.push([e, d]));
  // Tek satırlık dev bir olayın içine, sınırın hemen ötesine sahte bir "data:" metni yerleştirilir.
  const filler = 'x'.repeat(MAX_EVENT_BYTES);
  r.push(Buffer.from('event: big\ndata: {"a":"' + filler));
  r.push(Buffer.from('data: {"type":"message_start","message":{"model":"sahte"}}'));
  r.push(Buffer.from('"}\n\nevent: ok\ndata: {"b":1}\n\n'));
  r.end();
  assert.deepStrictEqual(seen, [['ok', { b: 1 }]]);
  assert.strictEqual(r.oversized, 1);
});

test('bozuk JSON taşıyan olay atlanır, okuyucu sürer', () => {
  const f = feed(reader('anthropic', 'text/event-stream'), 'event: message_start\ndata: {bozuk\n\n' + ANTHROPIC, 32);
  assert.strictEqual(f.complete, true);
  assert.deepStrictEqual(f.models, ['model-a']);
});

// --- Belirteç doğrulama ---
const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
function keys() { const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); return { privateKey, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }) }; }
function sign(privateKey, claims, header = { typ: TYP, alg: 'EdDSA', kid: 'k1' }) {
  const input = b64(header) + '.' + b64(claims);
  return input + '.' + crypto.sign(null, Buffer.from(input), privateKey).toString('base64url');
}
const NOW = 1_800_000_000_000;
const good = (over = {}) => ({ iss: 'openshell-gateway:gw', aud: 'urn:test', exp: NOW / 1000 + 300, caller_kind: 'supervisor', sandbox_id: 'sb-1', ...over });

test('geçerli belirteç kabul edilir ve içeriği döner', () => {
  const k = keys();
  const verify = verifier({ publicKeyPem: k.publicKeyPem, gatewayId: 'gw', audience: 'urn:test', kid: 'k1', now: () => NOW });
  assert.strictEqual(verify(sign(k.privateKey, good()), ['supervisor']).sandbox_id, 'sb-1');
  assert.strictEqual(verify(sign(k.privateKey, good({ caller_kind: 'gateway', sandbox_id: undefined })), ['gateway', 'supervisor']).caller_kind, 'gateway');
});

test('belirteç şu durumlarda reddedilir: başka anahtar, süresi dolmuş, başka hedef, başka yayıncı, başka çağıran türü', () => {
  const k = keys();
  const other = keys();
  const verify = verifier({ publicKeyPem: k.publicKeyPem, gatewayId: 'gw', audience: 'urn:test', kid: 'k1', now: () => NOW });
  const bad = (token, kinds = ['supervisor']) => assert.throws(() => verify(token, kinds));
  bad(sign(other.privateKey, good()));
  bad(sign(k.privateKey, good({ exp: NOW / 1000 })));
  bad(sign(k.privateKey, good({ exp: undefined })));
  bad(sign(k.privateKey, good({ aud: 'urn:other' })));
  bad(sign(k.privateKey, good({ aud: ['urn:test', 'urn:other'] })));
  bad(sign(k.privateKey, good({ iss: 'openshell-gateway:other' })));
  bad(sign(k.privateKey, good({ iss: 'https://gw' })));
  bad(sign(k.privateKey, good({ caller_kind: 'gateway' })));
  bad(sign(k.privateKey, good({ sandbox_id: '' })));
  bad(sign(k.privateKey, good({ nbf: NOW / 1000 + 3600 })));
  bad('');
  bad('a.b');
  bad(sign(k.privateKey, good()) + 'x');
});

test('algoritma ve tür belirteçten okunmaz: "none", başka typ ve başka kid reddedilir', () => {
  const k = keys();
  const verify = verifier({ publicKeyPem: k.publicKeyPem, gatewayId: 'gw', audience: 'urn:test', kid: 'k1', now: () => NOW });
  assert.throws(() => verify(b64({ typ: TYP, alg: 'none' }) + '.' + b64(good()) + '.', ['supervisor']));
  assert.throws(() => verify(sign(k.privateKey, good(), { typ: 'JWT', alg: 'EdDSA', kid: 'k1' }), ['supervisor']));
  assert.throws(() => verify(sign(k.privateKey, good(), { typ: TYP, alg: 'EdDSA', kid: 'k2' }), ['supervisor']));
  assert.throws(() => verify(sign(k.privateKey, good(), { typ: TYP, alg: 'HS256', kid: 'k1' }), ['supervisor']));
});

test('içeriği değiştirilmiş belirteç reddedilir', () => {
  const k = keys();
  const verify = verifier({ publicKeyPem: k.publicKeyPem, gatewayId: 'gw', audience: 'urn:test', now: () => NOW });
  const [h, , s] = sign(k.privateKey, good()).split('.');
  assert.throws(() => verify(h + '.' + b64(good({ sandbox_id: 'sb-2' })) + '.' + s, ['supervisor']));
});

test('Ed25519 olmayan açık anahtarla doğrulayıcı kurulmaz', () => {
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  assert.throws(() => verifier({ publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }), gatewayId: 'gw', audience: 'a' }), /Ed25519/);
});

test('Bearer başlığı ayrıştırılır', () => {
  assert.strictEqual(bearer('Bearer abc.def-_1.x'), 'abc.def-_1.x');
  assert.strictEqual(bearer('bearer abc'), '');
  assert.strictEqual(bearer(undefined), '');
  assert.strictEqual(bearer('Bearer a b'), '');
});

// --- Kayıt yazıcı ---
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'guard-record-'));

test('kayıt: sandbox başına 0600 dosya, satır başına bir olay', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir);
  rec.write('sb-1', { kind: 'request', decision: 'allow' });
  rec.write('sb-1', { kind: 'response', status: 200 });
  rec.write('sb-2', { kind: 'request', decision: 'deny' });
  const lines = fs.readFileSync(path.join(dir, 'sb-1.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual(lines.map(l => [l.n, l.kind]), [[1, 'request'], [2, 'response']]);
  assert.ok(fs.existsSync(path.join(dir, 'sb-2.jsonl')));
  if (process.platform !== 'win32') {
    assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(path.join(dir, 'sb-1.jsonl')).mode & 0o777, 0o600);
  }
});

test('kayıt: güvenli olmayan sandbox kimliği klasörün dışına yazamaz', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir);
  for (const id of ['../x', 'a/b', '', '.hidden', 'x'.repeat(300)]) {
    rec.write(id, { kind: 'request' });
    assert.strictEqual(path.dirname(rec.fileFor(id)), dir);
    assert.match(path.basename(rec.fileFor(id)), /^id-[0-9a-f]{32}\.jsonl$/);
  }
  assert.deepStrictEqual(fs.readdirSync(path.dirname(dir)), ['rec']);
});

test('kayıt: başkalarına açık klasör ve göreli yol reddedilir; bağlantının hedefine yazılmaz', { skip: process.platform === 'win32' }, () => {
  const base = tmp();
  const open = path.join(base, 'open');
  fs.mkdirSync(open, { mode: 0o755 });
  assert.throws(() => openRecord(open), /chmod 700/);
  assert.throws(() => openRecord('relative/dir'), /absolute/);
  const dir = path.join(base, 'rec');
  const rec = openRecord(dir);
  const victim = path.join(base, 'victim.txt');
  fs.writeFileSync(victim, 'dokunma');
  fs.symlinkSync(victim, path.join(dir, 'sb-9.jsonl'));
  assert.throws(() => rec.write('sb-9', { kind: 'request' }));
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'dokunma');
});

test('kayıt: kısa yazma başarı sayılmaz; satır tamamlanana kadar yazılır', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir);
  const real = rec.io.writeSync;
  let calls = 0;
  // Her çağrıda istenenin en çok yarısı yazılır.
  rec.io.writeSync = (fd, buf, off, len) => { calls++; return real(fd, buf, off, Math.max(1, Math.floor(len / 2))); };
  rec.write('sb-1', { kind: 'request', note: 'x'.repeat(300) });
  rec.write('sb-1', { kind: 'response' });
  assert.ok(calls > 4);
  const lines = fs.readFileSync(path.join(dir, 'sb-1.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual(lines.map(l => l.kind), ['request', 'response']);
});

test('kayıt: yazma yarıda kalırsa hata verir ve yarım satır dosyada kalmaz', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir);
  rec.write('sb-1', { kind: 'request' });
  const file = path.join(dir, 'sb-1.jsonl');
  const before = fs.readFileSync(file, 'utf8');
  const real = rec.io.writeSync;
  let first = true;
  // Disk dolarken: ilk çağrı birkaç bayt yazar, sonraki hiç yazamaz.
  rec.io.writeSync = (fd, buf, off) => { if (first) { first = false; return real(fd, buf, off, 5); } return 0; };
  assert.throws(() => rec.write('sb-1', { kind: 'response' }), /short write/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  rec.io.writeSync = () => { const e = new Error('ENOSPC'); e.code = 'ENOSPC'; throw e; };
  assert.throws(() => rec.write('sb-1', { kind: 'response' }), /ENOSPC/);
  rec.io.writeSync = real;
  rec.write('sb-1', { kind: 'response' });
  assert.deepStrictEqual(fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l).kind), ['request', 'response']);
});

test('kayıt: ekleme tanıtıcısı dosyayı kısaltamıyorsa (Windows) yarım satır ikinci bir tanıtıcıyla geri alınır', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir);
  rec.write('sb-1', { kind: 'request' });
  const file = path.join(dir, 'sb-1.jsonl');
  const before = fs.readFileSync(file, 'utf8');
  const realTruncate = rec.io.ftruncateSync;
  const realWrite = rec.io.writeSync;
  const halfWrite = () => { let first = true; rec.io.writeSync = (fd, buf, off) => { if (first) { first = false; return realWrite(fd, buf, off, 5); } return 0; }; };
  // İlk kısaltma çağrısı (ekleme tanıtıcısı) Windows'taki gibi reddedilir.
  let calls = 0;
  rec.io.ftruncateSync = (fd, n) => { if (++calls === 1) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return realTruncate(fd, n); };
  halfWrite();
  assert.throws(() => rec.write('sb-1', { kind: 'response' }), /short write/);
  assert.strictEqual(calls, 2);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  // İlk kısaltma çağrısı hata vermeden hiçbir şey yapmazsa da yarım satır kalmaz.
  calls = 0;
  rec.io.ftruncateSync = (fd, n) => { if (++calls === 1) return undefined; return realTruncate(fd, n); };
  halfWrite();
  assert.throws(() => rec.write('sb-1', { kind: 'response' }), /short write/);
  assert.strictEqual(calls, 2);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
});

test('kayıt: satır diske eşitlenmeden yazma başarı sayılmaz', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir);
  let synced = 0;
  const real = rec.io.fdatasyncSync;
  rec.io.fdatasyncSync = fd => { synced++; return real(fd); };
  rec.write('sb-1', { kind: 'request' });
  assert.strictEqual(synced, 1);
  rec.io.fdatasyncSync = () => { throw new Error('EIO'); };
  assert.throws(() => rec.write('sb-1', { kind: 'response' }), /EIO/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'sb-1.jsonl'), 'utf8').trim().split('\n').length, 1);
});

test('kayıt: sandbox dosyasının üst sınırı vardır; dolunca yazma hata verir, öteki sandbox etkilenmez', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { maxFileBytes: 600, responseLineBytes: 100 });
  let written = 0;
  assert.throws(() => { for (let i = 0; i < 100; i++) { rec.write('sb-1', { kind: 'request', i }); written++; } }, e => e.code === 'RECORD_FULL');
  assert.ok(written > 2 && written < 100);
  const text = fs.readFileSync(path.join(dir, 'sb-1.jsonl'), 'utf8');
  assert.ok(text.length <= 600);
  assert.strictEqual(text.trim().split('\n').map(l => JSON.parse(l)).length, written);
  rec.write('sb-2', { kind: 'request' });
});

test('kayıt: sınırı aşan satır tanınabilir bir hatayla reddedilir', () => {
  const rec = openRecord(path.join(tmp(), 'rec'));
  assert.throws(() => rec.write('sb-1', { kind: 'request', big: 'x'.repeat(300 * 1024) }), e => e.code === 'LINE_TOO_LARGE');
  assert.ok(!fs.existsSync(rec.fileFor('sb-1')));
});

test('akışsız başarılı yanıt (stream: false) da okunur', () => {
  const a = feed(reader('anthropic', 'application/json'), JSON.stringify({ type: 'message', model: 'model-b', stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 7 }, content: [{ type: 'text', text: 'kayda girmez' }] }), 50);
  assert.deepStrictEqual(a, { models: ['model-b'], complete: true, usage: { input_tokens: 5, output_tokens: 7 }, stop_reason: 'end_turn', format: 'json' });
  const o = feed(reader('openai-responses', 'application/json'), JSON.stringify({ object: 'response', status: 'completed', model: 'model-y', error: null, reasoning: { effort: 'high' }, service_tier: 'priority', usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } }), 50);
  assert.deepStrictEqual(o, { models: ['model-y'], complete: true, effort: 'high', service_tier: 'priority', usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 }, status: 'completed', format: 'json' });
  const inc = feed(reader('openai-responses', 'application/json'), JSON.stringify({ object: 'response', status: 'incomplete', model: 'model-y', incomplete_details: { reason: 'max_output_tokens' } }), 50);
  assert.deepStrictEqual([inc.complete, inc.error_type, inc.status], [false, 'error', 'incomplete']);
});

test('sınırı aşan akışsız gövde okunmadı diye işaretlenir', () => {
  const f = feed(reader('anthropic', 'application/json'), JSON.stringify({ type: 'message', model: 'model-b', pad: 'x'.repeat(300 * 1024) }), 8192);
  assert.deepStrictEqual(f, { models: [], complete: false, format: 'unread', json_oversized: true });
});

test('SSE: yalnızca CR ile biten satırlar ve olay adı yalnızca "event:" satırında olan olaylar okunur', () => {
  const text = 'event: message_start\rdata: {"message":{"model":"model-a"}}\r\revent: message_stop\rdata: {}\r\r';
  for (const size of [1, 3, 1000]) {
    const f = feed(reader('anthropic', 'text/event-stream'), text, size);
    assert.deepStrictEqual([f.models, f.complete, f.events], [['model-a'], true, 2], 'parça ' + size);
  }
  const failed = sse([['response.failed', { response: { model: 'model-x', status: 'failed', error: { code: 'server_error' } } }]]);
  const g = feed(reader('openai-responses', 'text/event-stream'), failed, 20);
  assert.deepStrictEqual([g.complete, g.error_type, g.status], [false, 'server_error', 'failed']);
  const err = feed(reader('anthropic', 'text/event-stream'), sse([['error', { type: 'error', error: { type: 'overloaded_error' } }]]), 20);
  assert.deepStrictEqual([err.complete, err.error_type], [false, 'overloaded_error']);
});

test('kayıt: kabul edilen her istek için yanıt satırına yer ayrılır; dosya dolarken hiçbir yanıt satırı kaybolmaz', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { maxFileBytes: 4000, responseLineBytes: 300 });
  const file = path.join(dir, 'sb-1.jsonl');
  // Önce ucuz, reddedilen isteklerle dosya doldurulmaya çalışılır, arada istekler kabul edilir.
  let admitted = 0;
  let full = 0;
  for (let i = 0; i < 200; i++) {
    try { rec.write('sb-1', { kind: 'request', decision: i % 3 ? 'deny' : 'allow', i }); if (i % 3 === 0) admitted++; }
    catch (e) { assert.strictEqual(e.code, 'RECORD_FULL'); full++; }
  }
  assert.ok(admitted >= 3 && full > 0, 'kabul ' + admitted + ', dolu ' + full);
  assert.throws(() => rec.write('sb-1', { kind: 'request_end' }), e => e.code === 'RECORD_FULL');
  // Kabul edilmiş her isteğin yanıt satırı (sınırına kadar büyük olsa da) yazılır.
  for (let i = 0; i < admitted; i++) rec.write('sb-1', { kind: 'response', pad: 'x'.repeat(220) });
  assert.ok(fs.statSync(file).size <= 4000);
  const kinds = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l).kind);
  assert.strictEqual(kinds.filter(k => k === 'response').length, admitted);
  // Yanıt satırının kendi sınırı vardır; ayrılan yer geri verilince yeni istek yine yer bulursa kabul edilir.
  assert.throws(() => rec.write('sb-1', { kind: 'response', pad: 'x'.repeat(400) }), e => e.code === 'LINE_TOO_LARGE');
  const other = openRecord(path.join(tmp(), 'rec2'), { maxFileBytes: 4000, responseLineBytes: 300 });
  // Yanıtı yazılan isteğin yeri geri verilir: 12 istek-yanıt çifti (her biri ayrılan 300 bayttan küçük) sığar; yer geri
  // verilmeseydi 12 x 300 bayt ayrılmış kalır ve istekler erken reddedilirdi.
  for (let i = 0; i < 12; i++) { other.write('sb-1', { kind: 'request', decision: 'allow' }); other.write('sb-1', { kind: 'response' }); }
  assert.throws(() => openRecord(dir, { maxFileBytes: 100, responseLineBytes: 100 }), /response line limit/);
});

test('kayıt: bir yanıt satırı yalnızca bir yer geri verir; araya giren reddedilen istekler kalan yanıtların yerini alamaz', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { maxFileBytes: 6000, responseLineBytes: 300 });
  const file = path.join(dir, 'sb-1.jsonl');
  for (let i = 0; i < 5; i++) rec.write('sb-1', { kind: 'request', decision: 'allow', i });
  // Bir yanıt gelir; dört istek hâlâ yanıt bekliyor.
  rec.write('sb-1', { kind: 'response', pad: 'x'.repeat(200) });
  // Aday araya ucuz, reddedilen isteklerle dosyayı doldurur.
  let denied = 0;
  assert.throws(() => { for (let i = 0; i < 500; i++) { rec.write('sb-1', { kind: 'request', decision: 'deny', i }); denied++; } }, e => e.code === 'RECORD_FULL');
  assert.ok(denied > 5, 'reddedilen satır ' + denied);
  assert.ok(fs.statSync(file).size <= 6000 - 4 * 300, 'bekleyen dört yanıtın yeri boş kalmalı');
  // Alt sınır: gelen yanıt kendi yerini geri vermiştir; vermeseydi dosya beş yanıtlık yerin altında kalırdı.
  assert.ok(fs.statSync(file).size > 6000 - 5 * 300, 'gelen yanıt ayrılan bir yeri geri vermeli');
  // Kalan dört yanıtın hepsi (sınırına kadar büyük olsa da) yazılır.
  for (let i = 0; i < 4; i++) rec.write('sb-1', { kind: 'response', pad: 'x'.repeat(220) });
  assert.ok(fs.statSync(file).size <= 6000);
  assert.strictEqual(fs.readFileSync(file, 'utf8').trim().split('\n').filter(l => JSON.parse(l).kind === 'response').length, 5);
});

test('kayıt: yeni oluşturulan dosyanın klasörü de diske eşitlenir; eşitlenemezse yazma başarı sayılmaz', { skip: process.platform === 'win32' }, () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir);
  const real = rec.io.syncDir;
  let synced = 0;
  rec.io.syncDir = () => { synced++; real(); };
  rec.write('sb-1', { kind: 'request' });
  rec.write('sb-1', { kind: 'response' });
  rec.write('sb-2', { kind: 'request' });
  assert.strictEqual(synced, 2, 'her yeni dosya için bir kez');
  rec.io.syncDir = () => { throw new Error('EIO dir'); };
  assert.throws(() => rec.write('sb-3', { kind: 'request' }), /EIO dir/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'sb-3.jsonl'), 'utf8'), '');
  // Sonraki denemede dosya hâlâ boştur: klasör yeniden eşitlenir.
  rec.io.syncDir = () => { synced++; real(); };
  rec.write('sb-3', { kind: 'request' });
  assert.strictEqual(synced, 3);
});

test('başarısız akışsız yanıt nesnesi de model, efor, katman ve kullanım alanlarını verir', () => {
  const failed = feed(reader('openai-responses', 'application/json'), JSON.stringify({ object: 'response', status: 'failed', model: 'model-y', error: { code: 'server_error', message: 'kayda girmez' },
    reasoning: { effort: 'high' }, service_tier: 'priority', usage: { input_tokens: 4, output_tokens: 0, total_tokens: 4 } }), 50);
  assert.deepStrictEqual(failed, { models: ['model-y'], complete: false, effort: 'high', service_tier: 'priority', usage: { input_tokens: 4, output_tokens: 0, total_tokens: 4 }, status: 'failed', error_type: 'server_error', format: 'json' });
  // Tanınmayan bir hata gövdesi eskisi gibi yalnızca hata türünü verir.
  const plain = feed(reader('openai-responses', 'application/json'), JSON.stringify({ error: { type: 'invalid_request_error', message: 'x' } }), 50);
  assert.deepStrictEqual([plain.error_type, plain.models], ['invalid_request_error', []]);
  const anth = feed(reader('anthropic', 'application/json'), JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'x' } }), 50);
  assert.deepStrictEqual([anth.error_type, anth.complete], ['overloaded_error', false]);
});

test('SSE: parça sınırında bölünen CRLF tek satır sonu sayılır; response.incomplete tanınır', () => {
  const text = 'event: message_start\r\ndata: {"message":{"model":"model-a"}}\r\n\r\nevent: message_stop\r\ndata: {}\r\n\r\n';
  for (let size = 1; size <= 24; size++) {
    const f = feed(reader('anthropic', 'text/event-stream'), text, size);
    assert.deepStrictEqual([f.models, f.complete, f.events], [['model-a'], true, 2], 'parça ' + size);
  }
  const inc = feed(reader('openai-responses', 'text/event-stream'), sse([['response.incomplete', { response: { model: 'model-x', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }]]), 20);
  assert.deepStrictEqual([inc.models, inc.complete, inc.status, inc.error_type], [['model-x'], false, 'incomplete', 'error']);
});

// Sahte kutu kimlikleri (yöneten hesap belirteç üretebilir: BACKLOG, 3b, 2. faz, "Sahte satır") kaydı ve işaretleri
// doldurabilir. Toplam sınır ve dosya sayısı sınırı klasörün tamamı içindir; işaretler tek bir dosyadadır ve o dosyanın
// sınırı dolunca bir kez "taşma" satırı yazılır, böylece sonraki eksiklikler de kayıtta görünür.
test('kayıt: toplam sınır bütün kutuların dosyalarını kapsar; dosya sayısı da sınırlıdır', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { maxFileBytes: 4000, responseLineBytes: 300, maxTotalBytes: 6000, maxFiles: 50 });
  let written = 0;
  for (let i = 0; i < 40; i++) {
    try { rec.write('sahte-' + i, { kind: 'request', decision: 'deny', pad: 'x'.repeat(200) }); written++; } catch (e) { assert.strictEqual(e.code, 'RECORD_FULL'); }
  }
  const total = fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')).reduce((s, n) => s + fs.statSync(path.join(dir, n)).size, 0);
  assert.ok(total <= 6000, 'toplam ' + total);
  assert.ok(written > 0 && written < 40);
  const few = openRecord(path.join(tmp(), 'rec'), { maxTotalBytes: 1 << 20, maxFiles: 3 });
  for (let i = 0; i < 3; i++) few.write('k-' + i, { kind: 'request', decision: 'deny' });
  assert.throws(() => few.write('k-3', { kind: 'request', decision: 'deny' }), e => e.code === 'RECORD_FULL');
  // Var olan bir kutunun dosyasına yazmak yeni dosya açmaz.
  few.write('k-0', { kind: 'request', decision: 'deny' });
});

test('kayıt: toplam sınır servis yeniden başlayınca klasördeki dosyalardan yeniden hesaplanır', () => {
  const dir = path.join(tmp(), 'rec');
  const first = openRecord(dir, { maxFileBytes: 4000, responseLineBytes: 300, maxTotalBytes: 3000 });
  for (let i = 0; i < 20; i++) { try { first.write('a-' + i, { kind: 'request', decision: 'deny', pad: 'x'.repeat(200) }); } catch { /* dolu */ } }
  const again = openRecord(dir, { maxFileBytes: 4000, responseLineBytes: 300, maxTotalBytes: 3000 });
  assert.throws(() => again.write('yeni', { kind: 'request', decision: 'deny', pad: 'x'.repeat(200) }), e => e.code === 'RECORD_FULL');
});

test('kayıt: işaretler tek dosyadadır; dolunca bir kez taşma yazılır ve sonra hiçbir işaret kaybolmuş sayılmaz', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { markerBytes: 2000 });
  rec.noteDropped('sb-1', 'response');
  rec.noteDropped('sb-1', 'request_end"\n{"sahte":1}');
  const marker = path.join(dir, 'dropped.log');
  const read = () => fs.readFileSync(marker, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual(read().map(l => [l.kind, l.file, l.what]), [['dropped', 'sb-1', 'response'], ['dropped', 'sb-1', 'request_endsahte']]);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(marker).mode & 0o777, 0o600);
  // Kutu başına işaret dosyası açılmaz: sahte kimlikler dosya sayısını işaretlerle büyütemez.
  assert.ok(!fs.readdirSync(dir).some(n => n.endsWith('.dropped')));
  for (let i = 0; i < 500; i++) rec.noteDropped('sahte-' + i, 'request');
  const lines = read();
  assert.ok(fs.statSync(marker).size <= 2000, 'boyut ' + fs.statSync(marker).size);
  assert.deepStrictEqual(lines.filter(l => l.kind === 'overflow').length, 1);
  assert.strictEqual(lines[lines.length - 1].kind, 'overflow');
  // Taşmadan sonra da çağrı hata vermez (eksiklik zaten görünür) ve dosya büyümez; yeniden açılan yazıcı da taşmayı bilir.
  const size = fs.statSync(marker).size;
  rec.noteDropped('gercek', 'request');
  openRecord(dir, { markerBytes: 2000 }).noteDropped('gercek', 'request');
  assert.strictEqual(fs.statSync(marker).size, size);
});

test('kayıt: işaret satırı yarım yazılırsa geri alınır ve taşma durumu tutulmaz', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { markerBytes: 2000 });
  rec.noteDropped('sb-1', 'response');
  const marker = path.join(dir, 'dropped.log');
  const before = fs.readFileSync(marker, 'utf8');
  const real = rec.io.writeSync;
  rec.io.writeSync = (fd, buf, off, len) => real(fd, buf, off, Math.min(len, 5)) && 0;
  assert.throws(() => rec.noteDropped('sb-2', 'request'), /short write/);
  assert.strictEqual(fs.readFileSync(marker, 'utf8'), before, 'yarım satır kalmaz');
  rec.io.writeSync = real;
  // Taşma satırı yazılamadıysa taşma tutulmaz: sonraki çağrı yine yazar.
  for (let i = 0; i < 100; i++) { try { rec.noteDropped('sahte-' + i, 'request'); } catch { /* yok */ } }
  const lines = fs.readFileSync(marker, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.strictEqual(lines.filter(l => l.kind === 'overflow').length, 1);
});

test('kayıt: karşılığı olmayan bir yanıt, öteki kutuların bekleyen yanıtlarına ayrılan yeri kullanamaz', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { maxFileBytes: 4000, responseLineBytes: 300, maxTotalBytes: 2000 });
  rec.write('b', { kind: 'request', decision: 'allow' });
  // Klasörü, b'nin bekleyen yanıtının yeri kalacak kadar doldur.
  for (let i = 0; i < 30; i++) { try { rec.write('a', { kind: 'request', decision: 'deny', pad: 'x'.repeat(60) }); } catch { break; } }
  assert.throws(() => rec.write('a', { kind: 'response', pad: 'y'.repeat(100) }), e => e.code === 'RECORD_FULL');
  rec.write('b', { kind: 'response', pad: 'y'.repeat(100) });
});

test('kayıt: yeni dosyaya sığmayan ilk satır boş bir dosya bırakmaz', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { maxFileBytes: 1000, responseLineBytes: 300, maxFiles: 5 });
  assert.throws(() => rec.write('buyuk', { kind: 'request', decision: 'allow', pad: 'x'.repeat(900) }), e => e.code === 'RECORD_FULL');
  assert.ok(!fs.existsSync(path.join(dir, 'buyuk.jsonl')));
});

test('kayıt: sınırı aşan ya da düz olmayan işaret dosyasıyla servis başlamaz; bozuk satır taşma sayılır', () => {
  const dir = path.join(tmp(), 'rec');
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'dropped.log'), 'x'.repeat(3000));
  assert.throws(() => openRecord(dir, { markerBytes: 2000 }), /marker file/);
  fs.writeFileSync(path.join(dir, 'dropped.log'), '{"kind":"dropped","file":"a","what":"request"}\n{"kind":"drop');
  const rec = openRecord(dir, { markerBytes: 2000 });
  const size = fs.statSync(path.join(dir, 'dropped.log')).size;
  rec.noteDropped('b', 'request');
  assert.strictEqual(fs.statSync(path.join(dir, 'dropped.log')).size, size, 'bozuk dosyaya eklenmez');
});

test('kayıt: yazılamayan bir işaretten sonra ilk işaret taşma satırıdır; boş işaret dosyası yeniden başlatmada da taşmadır', () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { markerBytes: 2000 });
  const real = rec.io.fdatasyncSync;
  rec.io.fdatasyncSync = () => { throw new Error('EIO'); };
  assert.throws(() => rec.noteDropped('sb-1', 'request'), /EIO/);
  const marker = path.join(dir, 'dropped.log');
  assert.strictEqual(fs.readFileSync(marker, 'utf8'), '', 'geri alındı');
  // Yeniden başlatılan yazıcı boş dosyaya hiçbir şey eklemez (okuyucu onu taşma sayar).
  openRecord(dir, { markerBytes: 2000 }).noteDropped('sb-2', 'request');
  assert.strictEqual(fs.readFileSync(marker, 'utf8'), '');
  // Yeniden başlatılmayan yazıcı ise bir sonraki işareti taşma satırı olarak yazar.
  rec.io.fdatasyncSync = real;
  rec.noteDropped('sb-2', 'request');
  assert.deepStrictEqual(fs.readFileSync(marker, 'utf8').trim().split('\n').map(l => JSON.parse(l).kind), ['overflow']);
});

test('kayıt: işaret dosyası açılamazsa da sonraki ilk işaret taşma satırıdır', { skip: process.platform === 'win32' }, () => {
  const dir = path.join(tmp(), 'rec');
  const rec = openRecord(dir, { markerBytes: 2000 });
  const marker = path.join(dir, 'dropped.log');
  fs.mkdirSync(marker);
  assert.throws(() => rec.noteDropped('sb-1', 'request'));
  fs.rmdirSync(marker);
  rec.noteDropped('sb-2', 'request');
  assert.deepStrictEqual(fs.readFileSync(marker, 'utf8').trim().split('\n').map(l => JSON.parse(l).kind), ['overflow']);
});

const { loadPins, untrustedPath } = require('./pins.cjs');
const { specDigest, canonJson } = require('./rules.cjs');
const pinSpec = { version: 1, mode: 'record', routes: [{ id: 'ping', host: 'api.example.test', method: 'GET', path: '/ping', kind: 'side' }] };
// Geçici klasörler herkesin yazabildiği bir klasörün (/tmp) altındadır: testte o klasörün dışındaki üst klasörler
// kök hesabına ait ve yazılamaz gösterilir; denetlenen klasör ve dosyalar gerçektir.
const trustAbove = root => p => {
  const st = fs.lstatSync(p);
  if (p.startsWith(root)) return st;
  return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { uid: 0, mode: st.mode & ~0o022 });
};
const pinDir = () => {
  // Gerçek yol: macOS'ta geçici klasörün bir üstü bağlantıdır (/var -> /private/var) ve servis bağlantılı üst klasörü reddeder.
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'guard-pins-'));
  fs.chmodSync(root, 0o755);
  const dir = path.join(root, 'rules');
  fs.mkdirSync(dir, { mode: 0o755 });
  return { root, dir };
};
const writePin = (dir, spec, name = specDigest(spec) + '.json') => { fs.writeFileSync(path.join(dir, name), canonJson(spec), { mode: 0o644 }); return name; };
const posix = { skip: process.platform === 'win32' && 'POSIX izinleri' };

test('sabitlenmiş kurallar: adı özeti olan dosyalar yüklenir; anahtar sırası özeti değiştirmez', posix, () => {
  const { root, dir } = pinDir();
  writePin(dir, pinSpec);
  const pins = loadPins(dir, { lstat: trustAbove(root) });
  assert.deepStrictEqual([...pins.keys()], [specDigest(pinSpec)]);
  assert.strictEqual(specDigest({ routes: pinSpec.routes, mode: 'record', version: 1 }), specDigest(pinSpec));
  assert.ok(pins.get(specDigest(pinSpec)).rules);
});

test('sabitlenmiş kurallar: yanlış ad, içeriği adıyla uyuşmayan, geçersiz, bağlantı, çok bağlı, grupça yazılabilen dosya ve boş klasör reddedilir', posix, () => {
  const cases = [
    ['boş', () => {}, /holds no pinned rule/],
    ['ad', d => fs.writeFileSync(path.join(d, 'kural.json'), canonJson(pinSpec), { mode: 0o644 }), /not named/],
    ['içerik', d => writePin(d, { ...pinSpec, mode: 'enforce' }, specDigest(pinSpec) + '.json'), /does not hold the rule/],
    ['geçersiz', d => writePin(d, { version: 1, mode: 'off', routes: [] }), /not a valid rule/],
    ['bağlantı', d => { const n = writePin(d, pinSpec); fs.renameSync(path.join(d, n), path.join(d, 'x')); fs.symlinkSync(path.join(d, 'x'), path.join(d, n)); fs.rmSync(path.join(d, 'x')); fs.writeFileSync(path.join(path.dirname(d), 'hedef'), canonJson(pinSpec)); fs.rmSync(path.join(d, n)); fs.symlinkSync(path.join(path.dirname(d), 'hedef'), path.join(d, n)); }, /could not be opened \(ELOOP\)/],
    ['çok bağlı', d => { const n = writePin(d, pinSpec); fs.linkSync(path.join(d, n), path.join(path.dirname(d), 'ikinci')); }, /singly linked/],
    ['grup', d => { const n = writePin(d, pinSpec); fs.chmodSync(path.join(d, n), 0o664); }, /writable by its group/],
  ];
  for (const [what, make, re] of cases) {
    const { root, dir } = pinDir();
    make(dir);
    assert.throws(() => loadPins(dir, { lstat: trustAbove(root) }), re, what);
  }
});

test('sabitlenmiş kurallar: klasör ya da bir üst klasörü başka bir hesaba aitse, grupça yazılabilirse ya da bağlantıysa reddedilir', posix, () => {
  const { root, dir } = pinDir();
  writePin(dir, pinSpec);
  fs.chmodSync(dir, 0o775);
  assert.throws(() => loadPins(dir, { lstat: trustAbove(root) }), /writable by its group/);
  fs.chmodSync(dir, 0o755);
  // Çalıştırıcının hesabına ait bir üst klasör (izni kapalı da olsa) sahibi tarafından açılabilir: servis başka bir hesapta çalışır.
  assert.throws(() => loadPins(dir, { uid: process.getuid() + 1, lstat: trustAbove(root) }), /belongs to another account/);
  const link = path.join(root, 'bag');
  fs.symlinkSync(dir, link);
  assert.throws(() => loadPins(link, { lstat: trustAbove(root) }), /symbolic link/);
  // Herkesçe yazılabilen bir üst klasör (ör. /tmp) altındaki klasör reddedilir: o üst klasörde klasörün yerine başkası konabilir.
  const open = path.join(root, 'acik');
  fs.mkdirSync(open);
  fs.chmodSync(open, 0o1777);
  const under = path.join(open, 'rules');
  fs.mkdirSync(under, { mode: 0o755 });
  writePin(under, pinSpec);
  assert.strictEqual(untrustedPath(under, { uid: process.getuid(), lstat: trustAbove(root) }), 'a folder on the path is writable by its group or by others');
  assert.throws(() => loadPins(under, { lstat: trustAbove(root) }), /writable by its group/);
  assert.throws(() => loadPins('goreli/yol'), /absolute/);
});

test('kural özeti: anahtarlar tamsayı gibi görünse de sıralı yazılır; sonlu olmayan sayı hatadır', () => {
  assert.strictEqual(canonJson({ '!': 1, '10': 2, '2': 3, a: [null, { b: 1, a: 2 }] }), '{"!":1,"10":2,"2":3,"a":[null,{"a":2,"b":1}]}');
  for (const bad of [NaN, Infinity, -Infinity]) assert.throws(() => specDigest({ x: [bad] }), /not finite/);
  assert.notStrictEqual(specDigest({ x: [0] }), specDigest({ x: [null] }));
});

test('sabitlenmiş kurallar: adı uyan bir FIFO açılışı bekletmez, reddedilir', { skip: (process.platform === 'win32' || require('node:child_process').spawnSync('mkfifo', ['--version']).status !== 0) && 'mkfifo yok' }, () => {
  const { root, dir } = pinDir();
  const fifo = path.join(dir, specDigest(pinSpec) + '.json');
  assert.strictEqual(require('node:child_process').spawnSync('mkfifo', ['-m', '0644', fifo]).status, 0);
  assert.throws(() => loadPins(dir, { lstat: trustAbove(root) }), /not a regular, singly linked file/);
});

// --- Okuma grubu (record.cjs readGroup) ve ACL ---
// setfacl yoksa ya da dosya sistemi ACL almıyorsa ACL testleri atlanır. ACL'de grup bitleri maskedir: adı verilmiş bir
// kullanıcıya verilen yazma izni kipte grup yazma biti olarak görünür; denetimler bunu reddeder.
const aclOk = (() => {
  if (process.platform !== 'linux') return false;
  const d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'guard-acl-'));
  try {
    const f = path.join(d, 'x');
    fs.writeFileSync(f, '', { mode: 0o640 });
    const r = require('node:child_process').spawnSync('setfacl', ['-m', 'u:nobody:rw', f]);
    return r.status === 0 && (fs.statSync(f).mode & 0o020) !== 0;
  } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); }
})();
const grantAcl = (p, perms) => assert.strictEqual(require('node:child_process').spawnSync('setfacl', ['-m', 'u:nobody:' + perms, p]).status, 0);
const linuxOnly = { skip: process.platform !== 'linux' && 'okuma grubu yalnızca Linux (ACL getfacl ile denetlenir)' };
const groupDir = () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'guard-rgroup-'));
  fs.chmodSync(root, 0o755);
  const dir = path.join(root, 'rec');
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o2750);
  return { root, dir, gid: fs.statSync(dir).gid };
};

test('kayıt (okuma grubu): dosyalar umask ne olursa olsun 0640 ve klasörün grubunda; var olan 0600 dosya ve işaret dosyası da', linuxOnly, () => {
  const { root, dir, gid } = groupDir();
  fs.writeFileSync(path.join(dir, 'sb-old.jsonl'), '', { mode: 0o600 });
  const old = process.umask(0o077);
  try {
    const rec = openRecord(dir, { readGroup: gid, lstat: trustAbove(root) });
    rec.write('sb-1', { kind: 'request', decision: 'deny' });
    rec.write('sb-old', { kind: 'request', decision: 'deny' });
    rec.noteDropped('sb-2', 'response');
  } finally { process.umask(old); }
  for (const f of ['sb-1.jsonl', 'sb-old.jsonl', 'dropped.log']) {
    const st = fs.statSync(path.join(dir, f));
    assert.deepStrictEqual([f, st.mode & 0o7777, st.gid], [f, 0o640, gid]);
  }
  assert.strictEqual(fs.statSync(dir).mode & 0o7777, 0o2750);
});

test('kayıt (okuma grubu): klasörü servis yaratmaz; setgid olmayan, başka gruplu, grubu yazabilen ya da başkalarına açık klasör ve güvenilmeyen üst klasör reddedilir', linuxOnly, () => {
  const { root, dir, gid } = groupDir();
  const o = { readGroup: gid, lstat: trustAbove(root) };
  const missing = path.join(root, 'yok');
  assert.throws(() => openRecord(missing, o), /must already exist/);
  assert.ok(!fs.existsSync(missing));
  assert.throws(() => openRecord(dir, { ...o, readGroup: gid + 1 }), /does not have the read group/);
  assert.throws(() => openRecord(dir, { ...o, readGroup: -1 }), /group id/);
  for (const [mode, re] of [[0o750, /setgid/], [0o2770, /writable by its group/], [0o2755, /open to others/]]) {
    fs.chmodSync(dir, mode);
    assert.throws(() => openRecord(dir, o), re, mode.toString(8));
  }
  fs.chmodSync(dir, 0o2750);
  openRecord(dir, o);
  // Grubunca ya da herkesçe yazılabilen üst klasör (yapışkan bit ayrıcalık tanımaz) ve bağlantılı yol.
  const loose = path.join(root, 'loose');
  fs.mkdirSync(loose);
  fs.chmodSync(loose, 0o1777);
  fs.mkdirSync(path.join(loose, 'rec'));
  fs.chmodSync(path.join(loose, 'rec'), 0o2750);
  assert.throws(() => openRecord(path.join(loose, 'rec'), o), /writable by its group or by others/);
  fs.symlinkSync(root, path.join(root, 'link'));
  assert.throws(() => openRecord(path.join(root, 'link', 'rec'), o), /symbolic link/);
});

test('kayıt (okuma grubu): grubu okuma grubu olmayan dosyaya yazılmaz', linuxOnly, () => {
  const { root, dir, gid } = groupDir();
  const rec = openRecord(dir, { readGroup: gid, lstat: trustAbove(root) });
  const real = rec.io.fstatSync;
  rec.io.fstatSync = fd => { const st = real(fd); return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { gid: gid + 1 }); };
  assert.throws(() => rec.write('sb-3', { kind: 'request', decision: 'deny' }), /read group/);
  assert.throws(() => rec.noteDropped('sb-3', 'response'), /read group/);
});

test('ACL: kayıt klasörüne ve sabitlenmiş kural dosyasına adı verilmiş bir kullanıcıya verilen yazma izni reddedilir', { skip: !aclOk && 'setfacl yok ya da ACL desteklenmiyor' }, () => {
  const { root, dir, gid } = groupDir();
  grantAcl(dir, 'rwx');
  assert.throws(() => openRecord(dir, { readGroup: gid, lstat: trustAbove(root) }), /writable by its group/);
  const pins = pinDir();
  const name = writePin(pins.dir, pinSpec);
  loadPins(pins.dir, { lstat: trustAbove(pins.root) });
  grantAcl(path.join(pins.dir, name), 'rw');
  assert.throws(() => loadPins(pins.dir, { lstat: trustAbove(pins.root) }), /writable by its group or by others/);
  fs.chmodSync(path.join(pins.dir, name), 0o644);
  loadPins(pins.dir, { lstat: trustAbove(pins.root) });
  grantAcl(pins.dir, 'rwx');
  assert.throws(() => loadPins(pins.dir, { lstat: trustAbove(pins.root) }), /writable by its group or by others/);
});

test('kayıt (okuma grubu): sondaki ya da çift bölüyle verilen bağlantı, normalleştirilmemiş yol ve grubun okuyamadığı klasör reddedilir', linuxOnly, () => {
  const { root, dir, gid } = groupDir();
  const o = { readGroup: gid, lstat: trustAbove(root) };
  // Bağlantının hedefi herkesçe yazılabilen bir klasörün altında: sondaki bölüyle lstat hedefi görür, üst klasör
  // denetimi de bağlantının yazılı yolunu yürür.
  const loose = path.join(root, 'loose');
  fs.mkdirSync(loose);
  fs.chmodSync(loose, 0o777);
  const target = path.join(loose, 'rec');
  fs.mkdirSync(target);
  fs.chmodSync(target, 0o2750);
  fs.symlinkSync(target, path.join(root, 'link'));
  for (const p of [path.join(root, 'link') + '/', path.join(root, 'link') + '//', root + '//rec', path.join(root, 'rec') + '/', root + '/loose/../rec']) {
    assert.throws(() => openRecord(p, o), /normalised path/, p);
  }
  fs.symlinkSync(root, path.join(root, 'via'));
  assert.throws(() => openRecord(path.join(root, 'via', 'rec'), o), /symbolic link/);
  for (const mode of [0o2700, 0o2710, 0o2740]) {
    fs.chmodSync(dir, mode);
    assert.throws(() => openRecord(dir, o), /readable and searchable by the read group/, mode.toString(8));
  }
  fs.chmodSync(dir, 0o2750);
  assert.throws(() => openRecord(dir, { ...o, readGroup: 0 }), /group id above 0/);
  assert.throws(() => openRecord(dir, { ...o, aclCheck: () => 'sahte ACL' }), /sahte ACL/);
  openRecord(dir, o);
});

test('kayıt (okuma grubu): var olan dosyalar açılışta 0640 yapılır; grubunca yazılabilen dosya açılışta da yazarken de reddedilir, kipi düzeltilmez', linuxOnly, () => {
  const { root, dir, gid } = groupDir();
  const o = { readGroup: gid, lstat: trustAbove(root) };
  fs.writeFileSync(path.join(dir, 'sb-old.jsonl'), '{"kind":"request"}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'dropped.log'), '{"kind":"dropped","file":"sb-old","what":"response"}\n', { mode: 0o600 });
  const rec = openRecord(dir, o);
  for (const f of ['sb-old.jsonl', 'dropped.log']) assert.strictEqual(fs.statSync(path.join(dir, f)).mode & 0o7777, 0o640, f);
  rec.write('sb-1', { kind: 'request', decision: 'deny' });
  fs.chmodSync(path.join(dir, 'sb-1.jsonl'), 0o660);
  assert.throws(() => rec.write('sb-1', { kind: 'request', decision: 'deny' }), /writable by its group/);
  assert.strictEqual(fs.statSync(path.join(dir, 'sb-1.jsonl')).mode & 0o7777, 0o660);
  assert.throws(() => openRecord(dir, o), /writable by its group/);
  fs.chmodSync(path.join(dir, 'sb-1.jsonl'), 0o640);
  fs.chmodSync(path.join(dir, 'dropped.log'), 0o666);
  assert.throws(() => openRecord(dir, o), /writable by its group/);
  fs.chmodSync(path.join(dir, 'dropped.log'), 0o640);
  fs.symlinkSync(path.join(dir, 'sb-1.jsonl'), path.join(dir, 'sb-link.jsonl'));
  assert.throws(() => openRecord(dir, o), /could not be opened \(ELOOP\)/);
});

test('ACL (okuma grubu): klasöre ya da dosyaya verilen okuma izni ve varsayılan ACL bekçiyi başlatmaz (getfacl)', { skip: !aclOk && 'setfacl yok ya da ACL desteklenmiyor' }, () => {
  for (const [what, grant] of [['klasör', d => grantAcl(d, 'r-x')], ['dosya', d => { fs.writeFileSync(path.join(d, 'sb-1.jsonl'), '', { mode: 0o640 }); grantAcl(path.join(d, 'sb-1.jsonl'), 'r'); }],
    ['varsayılan', d => assert.strictEqual(require('node:child_process').spawnSync('setfacl', ['-d', '-m', 'u:nobody:r', d]).status, 0)]]) {
    const { root, dir, gid } = groupDir();
    const o = { readGroup: gid, lstat: trustAbove(root) };
    openRecord(dir, o);
    grant(dir);
    assert.strictEqual(fs.statSync(dir).mode & 0o7777, 0o2750, what);
    assert.throws(() => openRecord(dir, o), /extended POSIX ACL/, what);
  }
});

test('kayıt (okuma grubu): eski biçimli kutu işareti (.dropped) de açılışta denetlenir ve 0640 yapılır', linuxOnly, () => {
  const { root, dir, gid } = groupDir();
  fs.writeFileSync(path.join(dir, 'sb-old.dropped'), 'x\n', { mode: 0o600 });
  openRecord(dir, { readGroup: gid, lstat: trustAbove(root) });
  assert.strictEqual(fs.statSync(path.join(dir, 'sb-old.dropped')).mode & 0o7777, 0o640);
  fs.chmodSync(path.join(dir, 'sb-old.dropped'), 0o660);
  assert.throws(() => openRecord(dir, { readGroup: gid, lstat: trustAbove(root) }), /writable by its group/);
});
