'use strict';
// run.test.cjs için sahte `claude -p`. Gerçek CLI gibi: istek stdin'den gelir, çalışma klasörü cwd'dir,
// stdout'ta önce bir uyarı satırı, sonra tek bir JSON nesnesi yazılır.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE;
const json = obj => { process.stdout.write('Warning: some MCP servers blocked by policy\n' + JSON.stringify(obj)); };
const usage = { input_tokens: 3, cache_creation_input_tokens: 1000, cache_read_input_tokens: 500, output_tokens: 40 };

// Testler için: aldığı argümanları kaydeder (araç kısıtlarının iletildiği doğrulanır).
if (process.env.FAKE_CLAUDE_ARGS) fs.writeFileSync(process.env.FAKE_CLAUDE_ARGS, JSON.stringify(args));
// Testler için: her başlatılışta süreç kimliğini ve çalışma klasörünü bir dosyaya ekler (kaç kez başlatıldığı sayılır;
// çalıştırıcının dışarıdan öldürüldüğü testte geride kalan süreç ve klasör buradan bulunup temizlenir).
if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ pid: process.pid, cwd: process.cwd() }) + '\n');
fs.readFileSync(0, 'utf8'); // stdin'deki isteği tüket

if (mode === 'claude-fix') {
  const f = path.join(process.cwd(), 'paginate.js');
  const src = fs.readFileSync(f, 'utf8')
    .replace('Math.floor(items.length / pageSize)', 'Math.ceil(items.length / pageSize)')
    .replace('const start = page * pageSize;', 'const start = (page - 1) * pageSize;');
  fs.writeFileSync(f, src);
  json({ type: 'result', is_error: false, result: 'Fixed: floor dropped the last page; start skipped page one.', usage, total_cost_usd: 0.12 });
} else if (mode === 'claude-fix-writes-codex-dir') {
  // Düzeltmeyi yapar ve çalışma klasöründe .codex/ altına da yazar: Claude adayında bu modelin değişikliğidir.
  const f = path.join(process.cwd(), 'paginate.js');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8')
    .replace('Math.floor(items.length / pageSize)', 'Math.ceil(items.length / pageSize)')
    .replace('const start = page * pageSize;', 'const start = (page - 1) * pageSize;'));
  fs.mkdirSync(path.join(process.cwd(), '.codex'), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), '.codex', 'config.toml'), 'x = 1\n');
  json({ type: 'result', is_error: false, result: 'Fixed.', usage, total_cost_usd: 0.12 });
} else if (mode === 'claude-review') {
  json({ type: 'result', is_error: false, result: 'checkout.js:5 negative percent raises the price. checkout.js:10 assigns role instead of comparison. checkout.js:16 floating point money, no rounding to cents.', usage, total_cost_usd: 0.05 });
} else if (mode === 'claude-error') {
  json({ type: 'result', is_error: true, result: 'API Error: overloaded', usage });
} else if (mode === 'claude-error-subtype') {
  json({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Tool execution failed: boom'], usage });
} else if (mode === 'claude-error-path') {
  // Hata alanında çalışma klasörünün Windows yolu (\ ayırıcılı).
  json({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`ENOENT: no such file '${path.join(process.cwd(), 'checkout.js')}'`], usage });
} else if (mode === 'claude-review-writes-claude-dir') {
  // İnceleme görevinde .claude/ altına yazar: bu modelin değişikliğidir, araç dosyası değil.
  fs.mkdirSync(path.join(process.cwd(), '.claude'), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), '.claude', 'settings.local.json'), '{}');
  json({ type: 'result', is_error: false, result: 'checkout.js:5 negative percent raises the price. checkout.js:10 assigns role instead of comparison. checkout.js:16 floating point money, no rounding to cents.', usage, total_cost_usd: 0.05 });
} else if (mode === 'claude-error-deep' || mode === 'claude-fix-deep') {
  // Çalıştırıcının özyinelemeli işlediği alanda çok derin iç içe bir değer (kabuğu olan aday stdout'a bunu yazabilir).
  const deep = '['.repeat(6000) + ']'.repeat(6000);
  if (mode === 'claude-fix-deep') {
    const f = path.join(process.cwd(), 'paginate.js');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8')
      .replace('Math.floor(items.length / pageSize)', 'Math.ceil(items.length / pageSize)')
      .replace('const start = page * pageSize;', 'const start = (page - 1) * pageSize;'));
  }
  process.stdout.write(mode === 'claude-fix-deep'
    ? `{"type":"result","is_error":false,"result":"Fixed.","errors":${deep},"usage":${JSON.stringify(usage)}}`
    : `{"type":"result","is_error":true,"errors":${deep},"usage":${JSON.stringify(usage)}}`);
} else if (mode === 'claude-fix-huge' || mode === 'claude-fix-many-values') {
  // Düzeltmeyi yapar, ama çıktısı çalıştırıcının sınırlarını aşar: 8 MB'tan büyük bir cevap ya da 2 milyondan çok değer.
  const f = path.join(process.cwd(), 'paginate.js');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8')
    .replace('Math.floor(items.length / pageSize)', 'Math.ceil(items.length / pageSize)')
    .replace('const start = page * pageSize;', 'const start = (page - 1) * pageSize;'));
  // Büyük çıktı eşzamanlı yazılır: process.exit, boruya eşzamansız yazılan çıktının sonunu kesebilir.
  const big = Buffer.from(mode === 'claude-fix-huge'
    ? `{"type":"result","is_error":false,"result":"${'x'.repeat(8 * 1024 * 1024)}","usage":${JSON.stringify(usage)}}`
    : `{"type":"result","is_error":false,"result":"Fixed.","extra":[${'0,'.repeat(2000001)}0],"usage":${JSON.stringify(usage)}}`);
  for (let off = 0; off < big.length;) off += fs.writeSync(1, big, off);
} else if (mode === 'claude-flood-stdout' || mode === 'claude-flood-stderr') {
  // Düzeltmeyi yapar; sonra yakalama sınırından (32 MB) büyük bir çıktı yazar. stderr'de: önce geçerli bir sonuç yazılmıştır.
  const f = path.join(process.cwd(), 'paginate.js');
  if (fs.existsSync(f)) fs.writeFileSync(f, fs.readFileSync(f, 'utf8')
    .replace('Math.floor(items.length / pageSize)', 'Math.ceil(items.length / pageSize)')
    .replace('const start = page * pageSize;', 'const start = (page - 1) * pageSize;'));
  const fd = mode === 'claude-flood-stderr' ? 2 : 1;
  if (fd === 2) fs.writeSync(1, JSON.stringify({ type: 'result', is_error: false, result: 'Fixed.', usage, total_cost_usd: 0.1 }));
  const chunk = Buffer.alloc(1024 * 1024, 120);
  try { for (let i = 0; i < 40; i++) for (let off = 0; off < chunk.length;) off += fs.writeSync(fd, chunk, off); } catch {} // EPIPE: okuyan taraf sınırda kapattı
} else if (mode === 'claude-review-flood-exit0') {
  // Geçerli bir inceleme cevabı yazar, stderr'i yakalama sınırının üstüne doldurur ve durdurma sinyaline rağmen 0 ile çıkar.
  process.on('SIGTERM', () => {});
  fs.writeSync(1, JSON.stringify({ type: 'result', is_error: false, result: 'checkout.js:5 negative percent raises the price. checkout.js:10 assigns role instead of comparison. checkout.js:16 floating point money, no rounding to cents.', usage, total_cost_usd: 0.05 }));
  const chunk = Buffer.alloc(1024 * 1024, 120);
  try { for (let i = 0; i < 40; i++) for (let off = 0; off < chunk.length;) off += fs.writeSync(2, chunk, off); } catch {} // EPIPE: okuyan taraf sınırda kapattı
} else if (mode === 'claude-review-models') {
  // Sonuçta model başına kullanım: istenen model, bir iç çağrı modeli ve biçimi bozuk bir anahtar.
  json({ type: 'result', is_error: false, result: 'checkout.js:5 negative percent raises the price. checkout.js:10 assigns role instead of comparison. checkout.js:16 floating point money, no rounding to cents.', usage, total_cost_usd: 0.05,
    modelUsage: { 'claude-haiku-5-5': { inputTokens: 3, outputTokens: 40, costUSD: 0.04 }, 'claude-other-9[1m]': { inputTokens: 1, outputTokens: 1, costUSD: 0.01 }, ['evil\n"id" ' + 'x'.repeat(200)]: {} } });
} else if (mode === 'claude-hang') {
  // Cevap vermeden bekler: çalıştırıcının süre sınırı keser. Çalıştırıcı öldürülüp sahipsiz kalırsa en çok
  // FAKE_HANG_MS (varsayılan 120 sn) bekleyip çıkar.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_HANG_MS) || 120000);
} else if (mode === 'claude-garbage') {
  process.stdout.write('not json at all');
}
process.exit(0);
