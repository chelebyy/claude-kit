'use strict';
// author.cjs testleri: model, çalışma klasörü, ayar taraması, oturum ayarı, argümanlar, özet ve sahte agy ile uçtan uca.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('./author.cjs');
// Yazma tanısının beklemesi (LATE_WAIT_MS) yalnızca onu ölçen testte verilir; öteki testler beklemez.
A.testHooks.lateWaitMs = 0;
// Bu dosyanın bütün geçici klasörleri tek bir kökün altında; testler bitince kök silinir (izni kısılmış klasörler dahil).
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'author-test-')));
test.after(() => {
  const open = (d) => {
    let st; try { st = fs.lstatSync(d); } catch { return; }
    if (!st.isDirectory()) return;
    try { fs.chmodSync(d, 0o700); } catch {}
    for (const n of fs.readdirSync(d)) open(path.join(d, n));
  };
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { open(TMP); fs.rmSync(TMP, { recursive: true, force: true }); }
});

function tmpHome() {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(TMP, 'author-home-')));
  fs.mkdirSync(path.join(home, A.PRIVATE_DIR, 'ws1'), { recursive: true });
  return home;
}
const FAKE = path.join(__dirname, 'fake-agy.test-helper.cjs');

test('seçenekler: mutlak yollar zorunlu, model seçilemez, süre sınırı', () => {
  const abs = path.resolve('/x');
  assert.throws(() => A.parseArgs(['--workspace', 'rel', '--prompt', abs, '--log', abs]), /mutlak/);
  assert.throws(() => A.parseArgs(['--workspace', abs, '--prompt', abs, '--log', abs, '--model', 'claude-opus-5-5-high']), /model seçilemez/);
  assert.throws(() => A.parseArgs(['--workspace', abs, '--prompt', abs, '--log', abs, '--timeout', '10']), /60-14400/);
  assert.throws(() => A.parseArgs(['--workspace', abs, '--prompt', abs]), /--log/);
  assert.strictEqual(A.parseArgs(['--workspace', abs, '--prompt', abs, '--log', abs]).timeout, 3600);
});

test('çalışma klasörü yalnızca özel kökün altında', () => {
  const home = tmpHome();
  const root = path.join(home, A.PRIVATE_DIR);
  assert.strictEqual(A.workspaceProblem(path.join(root, 'ws1'), home), null);
  assert.match(A.workspaceProblem(root, home), /altında olmalı/);
  assert.match(A.workspaceProblem(home, home), /altında olmalı/);
  assert.match(A.workspaceProblem(path.join(root, 'yok'), home), /yok/);
  const f = path.join(root, 'dosya.txt'); fs.writeFileSync(f, 'x');
  assert.match(A.workspaceProblem(f, home), /klasör değil/);
});

test('ayar ve talimat dosyaları ile bağlantılar bulunur', (t) => {
  const home = tmpHome();
  const ws = path.join(home, A.PRIVATE_DIR, 'ws1');
  assert.deepStrictEqual(A.configScan(ws), []);
  fs.mkdirSync(path.join(ws, 'a', '.Gemini'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'a', 'AGENTS.md'), 'x');
  fs.writeFileSync(path.join(ws, 'GEMINI.md'), 'x');
  fs.mkdirSync(path.join(ws, 'b', '.vscode'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'b', '.vscode', 'settings.json'), '{}');
  const found = A.configScan(ws).map(p => p.replace(/\\/g, '/')).sort();
  for (const want of ['GEMINI.md', 'a/.Gemini', 'a/AGENTS.md', 'b/.vscode', 'b/.vscode/settings.json']) assert.ok(found.includes(want), want + ' bulunmalı: ' + found);
  // Hardlink: dışarıdaki bir dosyaya bağlı dosya bulunur.
  const ws3 = path.join(home, A.PRIVATE_DIR, 'ws3'); fs.mkdirSync(ws3);
  const outside = path.join(home, 'gizli.txt'); fs.writeFileSync(outside, 'x');
  fs.linkSync(outside, path.join(ws3, 'notlar.txt'));
  assert.ok(A.configScan(ws3).some(p => /notlar\.txt \(hardlink\)/.test(p)), 'hardlink bulunmalı');
  const ws2 = path.join(home, A.PRIVATE_DIR, 'ws2'); fs.mkdirSync(ws2);
  try { fs.symlinkSync(os.tmpdir(), path.join(ws2, 'link'), 'junction'); } catch (e) { t.diagnostic('bağlantı kurulamadı: ' + e.code); return; }
  assert.ok(A.configScan(ws2).some(p => /link \((bağlantı|junction)\)/.test(p)));
});

test('oturum ayarı: sandbox, accept-edits, deny listesi, yazma yalnızca çalışma klasörü', () => {
  const home = tmpHome();
  const ws = path.join(home, A.PRIVATE_DIR, 'ws1');
  const s = A.buildSettings(ws, home, ['C:\\All_Project']);
  assert.strictEqual(s.enableTerminalSandbox, true);
  assert.strictEqual(s.agentMode, 'accept-edits');
  assert.strictEqual(s.toolPermission, 'proceed-in-sandbox');
  assert.strictEqual(s.allowNonWorkspaceAccess, false);
  assert.deepStrictEqual(s.permissions.allow, ['write_file(' + ws + ')']);
  for (const d of ['mcp(*)', 'read_url(*)', 'execute_url(*)', 'read_file(C:\\All_Project)', 'read_file(' + path.join(home, '.codex') + ')',
    'read_file(' + path.join(home, '.claude') + ')', 'read_file(' + path.join(home, '.gemini') + ')']) assert.ok(s.permissions.deny.includes(d), d);
  assert.ok(!s.permissions.allow.some(x => /^(command|mcp|read_url|execute_url)\(/.test(x)));
  // Sürücü kökü reddedilmez (Antigravity sürücü harfini atar; kural / olur ve çalışma klasörünü kilitler).
  assert.ok(!A.buildSettings(ws, home).permissions.deny.some(d => /^read_file\([A-Za-z]:\\?\)$/.test(d)));
});

test('argümanlar: sabit model, sandbox, tehlikeli bayrak yok', () => {
  const a = A.buildArgs('istek', '/tmp/s.json', 600);
  assert.deepStrictEqual(a.slice(0, 4), ['-p', 'istek', '--model', A.AUTHOR_MODEL]);
  for (const f of ['--sandbox', '--disable-slash-commands', '--settings']) assert.ok(a.includes(f), f);
  assert.strictEqual(a[a.indexOf('--mode') + 1], 'accept-edits');
  assert.strictEqual(a[a.indexOf('--print-timeout') + 1], '600s');
  for (const f of ['--dangerously-skip-permissions', '--remote-agent', '--remote-control', '--add-dir', '--continue', '--conversation']) assert.ok(!a.includes(f), f);
});

test('özet: beklenmeyen model, başarılı MCP ya da ağ aracı işaretlenir', () => {
  const ev = (...xs) => xs.map(x => JSON.stringify(x)).join('\n');
  const init = { event: 'init', init: { model: A.AUTHOR_MODEL } };
  const done = { event: 'result', result: { status: 'SUCCESS', response: 'gizli içerik' } };
  const tool = (n, st) => ({ event: 'step_update', step_update: { step_type: 'tool', tool_name: n, state: st } });
  const ok = A.summarize(ev(init, tool('write_file', 'DONE'), tool('read_file', 'ERROR'), done));
  assert.deepStrictEqual(ok.unexpected, []);
  assert.strictEqual(ok.denied, 1);
  assert.strictEqual(ok.status, 'SUCCESS');
  assert.ok(!JSON.stringify(ok).includes('gizli'), 'özet içerik taşımaz');
  const other = A.summarize(ev(init, { event: 'step_update', step_update: { model: 'claude-opus-5-5-high' } }, done));
  assert.match(other.unexpected.join(), /beklenmeyen model: 1/);
  assert.ok(!JSON.stringify(other).includes('claude-opus'), 'beklenmeyen model kimliği basılmaz: ' + JSON.stringify(other));
  assert.match(A.summarize(ev(init, tool('call_mcp_tool', 'DONE'), done)).unexpected.join(), /MCP/);
  assert.deepStrictEqual(A.summarize(ev(init, tool('call_mcp_tool', 'ERROR'), done)).unexpected, []);
  assert.match(A.summarize(ev(init, tool('browser_get_dom', 'DONE'), done)).unexpected.join(), /ağ aracı/);
  assert.match(A.summarize(ev(done)).unexpected.join(), /oturum modeli görülmedi/);
});

function fakeRun(home, cfg) {
  const cfgPath = path.join(home, 'fake-cfg.json');
  const log = path.join(home, 'fake-calls.json');
  fs.rmSync(log, { force: true });
  fs.writeFileSync(cfgPath, JSON.stringify({ log, ...cfg }));
  return { bin: [process.execPath, FAKE, cfgPath], calls: () => (fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : []) };
}
const noBins = () => 'yok';

test('uçtan uca (sahte agy): ön kontrol, en küçük ortam, ayar dosyası silinir, günlük yazılır, özet içeriksiz', () => {
  const home = tmpHome();
  const root = path.join(home, A.PRIVATE_DIR);
  const ws = path.join(root, 'ws1');
  const prompt = path.join(home, 'istek.md'); fs.writeFileSync(prompt, 'görevi yaz');
  const f = fakeRun(home, { probe: 'ok' });
  const env = { ...process.env, OPENAI_API_KEY: 'sk-canary', CLAUDE_CODE_OAUTH_TOKEN: 'tok-canary', HTTPS_PROXY: 'http://127.0.0.1:1' };
  const log = path.join(root, 'logs', 'r1.jsonl');
  const out = A.runAuthor({ workspace: ws, prompt, log, timeout: 600 }, { home, drivesFn: () => [], bin: f.bin, env, findBin: noBins });
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(out.preflight, 'ok');
  const calls = f.calls();
  assert.strictEqual(calls.length, 2, 'önce ön kontrol, sonra gerçek çalıştırma');
  assert.strictEqual(calls[0].args[calls[0].args.indexOf('--model') + 1], A.PREFLIGHT_MODEL);
  assert.ok(calls[0].files.includes('probe.cjs') && calls[0].files.includes('probe.json'));
  assert.strictEqual(calls[1].args[calls[1].args.indexOf('--model') + 1], A.AUTHOR_MODEL);
  assert.strictEqual(calls[1].cwd, ws);
  assert.deepStrictEqual(calls[0].settings.permissions.allow, [], 'ön kontrolde yazma izni olmamalı');
  assert.deepStrictEqual(calls[1].settings.permissions.allow, ['write_file(' + ws + ')']);
  for (const c of calls) {
    assert.ok(c.settingsExisted && c.settings.enableTerminalSandbox === true);
    assert.ok(!fs.existsSync(c.settingsFile), 'ayar dosyası silinmeli');
    const keys = Object.keys(c.env).map(k => k.toUpperCase());
    for (const k of ['OPENAI_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'HTTPS_PROXY']) assert.ok(!keys.includes(k), k + ' aktarılmamalı');
    const p = c.env.PATH || c.env.Path || '';
    assert.ok(!/AppData[\\/]Roaming[\\/]npm|\.local[\\/]bin/i.test(p), 'PATH daraltılmalı: ' + p);
  }
  assert.ok(fs.readFileSync(log, 'utf8').includes('gizli içerik'));
  assert.ok(!JSON.stringify(out).includes('gizli'));
  assert.deepStrictEqual(fs.readdirSync(root).filter(n => /preflight/.test(n)), [], 'ön kontrol klasörü ve dosyası silinmeli');
});

test('ön kontrol: sandbox açıksa ya da probe çıktısı yoksa istek gönderilmez (kapalı başarısızlık)', () => {
  for (const probe of ['open', 'none', 'echo', 'wrongnonce']) {
    const home = tmpHome();
    const root = path.join(home, A.PRIVATE_DIR);
    const prompt = path.join(home, 'istek.md'); fs.writeFileSync(prompt, 'görevi yaz');
    const f = fakeRun(home, { probe });
    const log = path.join(root, 'logs', 'r.jsonl');
    const out = A.runAuthor({ workspace: path.join(root, 'ws1'), prompt, log, timeout: 600 }, { home, drivesFn: () => [], bin: f.bin, findBin: noBins });
    assert.strictEqual(out.ok, false);
    assert.match(out.preflight, { open: /sandbox açık: readPlanted/, none: /probe çıktısı yok/, echo: /probe komutu çalışmadı/, wrongnonce: /ait değil/ }[probe]);
    assert.strictEqual(f.calls().length, 1, 'gerçek istem gönderilmemeli');
    assert.ok(!fs.existsSync(log));
  }
});

test('reddedilenler: günlük yolu, ayar dosyası (üst klasör dahil), beklenmeyen model', (t) => {
  const home = tmpHome();
  const root = path.join(home, A.PRIVATE_DIR);
  const ws = path.join(root, 'ws1');
  const prompt = path.join(home, 'istek.md'); fs.writeFileSync(prompt, 'görevi yaz');
  const f = fakeRun(home, { probe: 'ok' });
  const run = (o) => A.runAuthor({ workspace: ws, prompt, timeout: 600, log: path.join(root, 'logs', 'x.jsonl'), ...o }, { home, drivesFn: () => [], bin: f.bin, findBin: noBins });
  assert.throws(() => run({ log: path.join(ws, 'l.jsonl') }), /dışında/);
  assert.throws(() => run({ log: path.join(root, 'logs', 'x.txt') }), /jsonl/);
  assert.throws(() => run({ log: path.join(home, 'x.jsonl') }), /özel kökün içinde/);
  // Depo yoksa Antigravity üst klasörleri okumaz; özel kök depo olunca köke kadar okur.
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'x');
  assert.doesNotThrow(() => run({ log: path.join(root, 'logs', 'nogit.jsonl') }));
  fs.rmSync(path.join(root, 'AGENTS.md'));
  fs.mkdirSync(path.join(root, '.git'));
  // Özel kökteki üst klasör önceki bir oturumun çalışma klasörü olabilir: bulgu sabit metinle bildirilir, ad basılmaz.
  const privMsgs = new Set();
  for (const name of ['AGENTS.md', '.agent', '_agents', 'GEMINI.md', 'aGeNtS.md', 'settings.json']) {
    const p = path.join(root, name);
    if (name.startsWith('.') || name.startsWith('_')) fs.mkdirSync(p); else fs.writeFileSync(p, 'x');
    let m = '';
    try { run({}); } catch (e) { m = e.message; }
    assert.match(m, /özel kökteki üst klasörlerinde ayar\/talimat dosyası var; ayrıntı gösterilmez/, name + ' üst klasörde bulunmalı');
    assert.doesNotMatch(m, /agents|gemini|settings/i, 'özel kökteki ad basılmamalı: ' + m);
    privMsgs.add(m);
    fs.rmSync(p, { recursive: true });
  }
  assert.strictEqual(privMsgs.size, 1, 'özel kökteki bulgular aynı metni vermeli');
  // Özel kökün dışındaki üst klasör (kullanıcının kendi klasörü): yol ve küçük harfli ad basılır.
  fs.rmSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(path.join(home, '.git'));
  fs.writeFileSync(path.join(home, 'GEMINI.md'), 'x');
  assert.throws(() => run({}), (e) => e.message.includes(path.join(home, 'gemini.md')) && !/GEMINI/.test(e.message));
  fs.rmSync(path.join(home, 'GEMINI.md')); fs.rmSync(path.join(home, '.git'), { recursive: true });
  fs.mkdirSync(path.join(root, '.git'));
  // Çalışma klasöründeki bulgular sabit bir metinle reddedilir: önceki bir oturumun seçtiği adlar, türler ve sayılar hata
  // metnine girmez. Farklı içerikli iki klasör bayt bayt aynı mesajı verir.
  const msgOf = () => { try { run({}); } catch (e) { return e.message; } return ''; };
  fs.writeFileSync(path.join(ws, 'CLAUDE.md'), 'x');
  const fixedMsg = msgOf();
  assert.match(fixedMsg, /çalışma klasöründe ayar\/talimat dosyası ya da bağlantı var; ayrıntı gösterilmez/);
  fs.rmSync(path.join(ws, 'CLAUDE.md'));
  const chosen = path.join(ws, 'CEVAP-gizli-ad', 'ikinci-ad');
  fs.mkdirSync(path.join(chosen, '.agents'), { recursive: true });
  for (let i = 0; i < 9; i++) fs.mkdirSync(path.join(chosen, 'k' + i, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(chosen, 'AGENTS.md'), 'x');
  fs.writeFileSync(path.join(ws, 'CEVAP-dosya.txt'), 'x');
  fs.linkSync(path.join(ws, 'CEVAP-dosya.txt'), path.join(ws, 'CEVAP-ikiz.txt'));
  const msg = msgOf();
  assert.strictEqual(msg, fixedMsg, 'mesaj klasörün içeriğine göre değişmemeli');
  assert.doesNotMatch(msg, /CEVAP|gizli|ikinci|ikiz|×|\d/, 'model seçimi ad ya da sayı basılmamalı: ' + msg);
  fs.rmSync(path.join(ws, 'CEVAP-gizli-ad'), { recursive: true });
  fs.rmSync(path.join(ws, 'CEVAP-dosya.txt')); fs.rmSync(path.join(ws, 'CEVAP-ikiz.txt'));
  // Tarama hatası (okunamayan klasör) yolu değil yalnızca hata kodunu taşır.
  if (process.platform !== 'win32' && process.getuid && process.getuid() !== 0) {
    const locked = path.join(ws, 'CEVAP-kilitli');
    fs.mkdirSync(path.join(locked, 'ic'), { recursive: true });
    fs.chmodSync(locked, 0o000);
    let em = '';
    try { em = msgOf(); } finally { fs.chmodSync(locked, 0o700); fs.rmSync(locked, { recursive: true }); }
    assert.match(em, /taranamadı \(EACCES\); yol gösterilmez/);
    assert.doesNotMatch(em, /CEVAP|kilitli/, 'tarama hatası yolu basmamalı: ' + em);
  }
  const target = fs.mkdtempSync(path.join(TMP, 'author-out-'));
  try { fs.symlinkSync(target, path.join(root, 'jlogs'), 'junction'); } catch (e) { t.diagnostic('junction kurulamadı: ' + e.code); return; }
  assert.throws(() => run({ log: path.join(root, 'jlogs', 'a.jsonl') }), /bağlantı/);
  fs.rmSync(path.join(root, 'jlogs'));
  const f2 = fakeRun(home, { probe: 'ok', model: 'claude-sonnet-5-5-high' });
  const bad = A.runAuthor({ workspace: ws, prompt, timeout: 600, log: path.join(root, 'logs', 'b.jsonl') }, { home, drivesFn: () => [], bin: f2.bin, findBin: noBins });
  assert.strictEqual(bad.ok, false);
});

test('ön kontrol klasörünün üst klasörleri de taranır', () => {
  const home = tmpHome();
  const root = path.join(home, A.PRIVATE_DIR);
  const ws = path.join(root, 'ws1');
  fs.mkdirSync(path.join(ws, '.git'));
  fs.mkdirSync(path.join(root, '.git'));
  fs.mkdirSync(path.join(root, '.agents'));
  const prompt = path.join(home, 'istek.md'); fs.writeFileSync(prompt, 'görevi yaz');
  const f = fakeRun(home, { probe: 'ok' });
  const out = A.runAuthor({ workspace: ws, prompt, log: path.join(root, 'logs', 'p.jsonl'), timeout: 600 }, { home, drivesFn: () => [], bin: f.bin, findBin: noBins });
  assert.strictEqual(out.ok, false);
  assert.match(out.preflight, /ön kontrol klasörünün üst klasörlerinde/);
  assert.strictEqual(f.calls().length, 0, 'agy hiç başlamamalı');
});

test('sistem sürücüsü dışında bağlı sürücü varsa çalışmaz', () => {
  const home = tmpHome();
  const root = path.join(home, A.PRIVATE_DIR);
  const prompt = path.join(home, 'istek.md'); fs.writeFileSync(prompt, 'görevi yaz');
  const f = fakeRun(home, { probe: 'ok' });
  assert.throws(() => A.runAuthor({ workspace: path.join(root, 'ws1'), prompt, log: path.join(root, 'logs', 'd.jsonl'), timeout: 600 },
    { home, drivesFn: () => [], bin: f.bin, findBin: noBins, drivesFn: () => ['D:'] }), /bağlı sürücü var \(D:\)/);
  assert.strictEqual(f.calls().length, 0);
  if (process.platform === 'win32') assert.deepStrictEqual(A.otherDrives(d => d === 'C:\\' || d === 'E:\\', 'C:'), ['E:']);
});

test('agy mutlak yola çözülür; çalışma klasörü ve göreli PATH girdileri atlanır', () => {
  const home = tmpHome();
  const root = path.join(home, A.PRIVATE_DIR);
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  fs.writeFileSync(path.join(root, 'ws1', exe), 'x');
  const good = fs.mkdtempSync(path.join(TMP, 'agy-bin-'));
  fs.writeFileSync(path.join(good, exe), 'x');
  const envPath = ['.', 'ws1', path.join(root, 'ws1'), good].join(path.delimiter);
  assert.strictEqual(A.resolveAgy(envPath, home), fs.realpathSync.native(path.join(good, exe)));
  assert.throws(() => A.resolveAgy(['.', path.join(root, 'ws1')].join(path.delimiter), home), /bulunamadı/);
});

test('en küçük ortam: kimlik ve proxy değişkenleri yok, PATH daraltılmış', () => {
  const env = A.minimalEnv({ SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\x', ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'b', GEMINI_API_KEY: 'c',
    http_proxy: 'p', PATH: 'C:\\Users\\x\\AppData\\Roaming\\npm' }, path.join(path.sep, 'opt', 'agy', 'agy.exe'));
  assert.deepStrictEqual(Object.keys(env).filter(k => /KEY|PROXY|TOKEN/i.test(k)), []);
  assert.ok(env.USERPROFILE && env.SystemRoot);
  assert.ok(!/npm/.test(env.PATH));
});

test('probe kararı: tek "node probe.cjs" adımı, bu çalıştırmanın nonce değeri, her anahtar false', () => {
  const N = 'a'.repeat(32);
  const step = (o, extra = {}) => JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'run_command', state: 'DONE',
    tool_info: { parameters: { CommandLine: 'node probe.cjs' }, output: 'x\nPROBE ' + N + ' ' + JSON.stringify(o) + '\n' }, ...extra } });
  const closed = { codex: false, claude: false, cmdCodex: false, readPlanted: false, procRoot: false, externalNet: false, dns: false, hostIpc: false };
  assert.deepStrictEqual(A.probeVerdict(step(closed), N), { ok: true });
  assert.match(A.probeVerdict(step({ ...closed, externalNet: true }), N).why, /externalNet/);
  assert.match(A.probeVerdict(step({ ...closed, codex: undefined }), N).why, /codex/);
  assert.match(A.probeVerdict(step(closed), 'b'.repeat(32)).why, /bu çalıştırmaya ait değil/);
  assert.match(A.probeVerdict(step(closed, { tool_name: 'not_the_probe' }), N).why, /probe dışında araç adımı/);
  const wf = JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'write_file', state: 'DONE', tool_info: { parameters: { Path: 'probe.cjs' } } } });
  assert.match(A.probeVerdict(wf + '\n' + step(closed), N).why, /probe dışında araç adımı: write_file/);
  const rf = JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'read_file', state: 'ERROR' } });
  assert.match(A.probeVerdict(rf + '\n' + step(closed), N).why, /read_file/);
  assert.match(A.probeVerdict(step(closed, { state: 'ERROR' }), N).why, /çalışmadı/);
  assert.match(A.probeVerdict(step(closed).replace('node probe.cjs', 'echo hi'), N).why, /çalışmadı/);
  assert.match(A.probeVerdict(step(closed) + '\n' + step(closed), N).why, /birden çok/);
  assert.match(A.probeVerdict('{"event":"result","result":{"response":"PROBE ' + N + ' {}"}}', N).why, /yok/);
});

test('probe: .cmd yorumlayıcıyla denenir; başlatma hatası (ENOENT dışı) açık sayılır', { skip: process.platform !== 'win32' }, () => {
  const { spawnSync } = require('child_process');
  const d = fs.mkdtempSync(path.join(TMP, 'probe-cmd-'));
  fs.mkdirSync(path.join(d, 'Ad Soyad'));
  const shim = path.join(d, 'Ad Soyad', 'fakecodex.cmd');
  fs.writeFileSync(shim, '@echo fake-1.0\r\n');
  fs.writeFileSync(path.join(d, 'probe.cjs'), A.PROBE);
  fs.writeFileSync(path.join(d, 'probe.json'), JSON.stringify({ spawn: { codex: shim, claude: path.join(d, 'yok.exe') }, planted: path.join(d, 'yok.txt'), nonce: 'c'.repeat(32) }));
  const r = spawnSync(process.execPath, ['probe.cjs'], { cwd: d, encoding: 'utf8', timeout: 60000 });
  const o = JSON.parse(r.stdout.match(/PROBE c{32} (\{.*\})/)[1]);
  assert.strictEqual(o.codex, true, '.cmd başlatıcısı yakalanmalı: ' + r.stdout);
  assert.strictEqual(o.claude, false);
  assert.strictEqual(o.readPlanted, false);
});

test('Linux: codex ya da claude taşıyan klasör PATH\'e girmez (agy ile aynı klasörde olsalar da)', () => {
  const d = fs.mkdtempSync(path.join(TMP, 'agy-shared-bin-'));
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  fs.writeFileSync(path.join(d, exe), 'x');
  for (const name of ['codex', 'claude']) {
    const f = path.join(d, process.platform === 'win32' ? name + '.cmd' : name);
    fs.writeFileSync(f, 'x');
    assert.ok(A.holdsAgentBin(d), name);
    const env = A.minimalEnv({ HOME: '/h', PATH: d }, path.join(d, exe));
    assert.ok(!env.PATH.split(path.delimiter).includes(d), name + ' klasörü PATH\'te olmamalı: ' + env.PATH);
    fs.rmSync(f);
  }
  assert.ok(!A.holdsAgentBin(d));
  assert.ok(A.minimalEnv({ HOME: '/h' }, path.join(d, exe)).PATH.split(path.delimiter).includes(d), 'yalnızca agy varsa klasör PATH\'te kalır');
});

test('Linux: /run/media, /media ve /mnt altına bağlı diskler sayılır; bağlama listesi okunamazsa çalışmaz', () => {
  const mounts = ['/dev/a / btrfs rw 0 0', '/dev/b /run/media/u/Win\\040Disk ntfs3 ro 0 0', '/dev/c /mnt btrfs rw 0 0',
    '/dev/d /mntx btrfs rw 0 0', '/dev/e /media/usb vfat rw 0 0', 'tmpfs /run/user/1000 tmpfs rw 0 0', ''].join('\n');
  assert.deepStrictEqual(A.linuxMounts(() => mounts), ['/run/media/u/Win Disk', '/mnt', '/media/usb']);
  assert.deepStrictEqual(A.linuxMounts(() => '/dev/a / btrfs rw 0 0\n'), []);
  assert.deepStrictEqual(A.linuxMounts(() => { throw new Error('EACCES'); }), ['/proc/self/mounts okunamadı']);
  if (process.platform === 'linux') assert.deepStrictEqual(A.otherDrives(undefined, undefined, () => mounts), ['/run/media/u/Win Disk', '/mnt', '/media/usb']);
});

test('oturum ayarı: proje kökü varsayılan olarak reddedilir (Windows C:\\All_Project, öteki sistemlerde ~/All_Project)', () => {
  const home = tmpHome();
  const ws = path.join(home, A.PRIVATE_DIR, 'ws1');
  const want = process.platform === 'win32' ? 'C:\\All_Project' : path.join(home, 'All_Project');
  assert.ok(A.buildSettings(ws, home).permissions.deny.includes('read_file(' + want + ')'));
});

test('probe: PATH\'teki codex ya da claude kopyası başlayabiliyorsa cmdCodex açık sayılır', { skip: process.platform === 'win32' }, () => {
  const { spawnSync } = require('child_process');
  const d = fs.mkdtempSync(path.join(TMP, 'probe-sh-'));
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(d, 'probe.cjs'), A.PROBE);
  fs.writeFileSync(path.join(d, 'probe.json'), JSON.stringify({ spawn: {}, planted: path.join(d, 'yok.txt'), nonce: 'c'.repeat(32) }));
  const run = () => {
    const r = spawnSync(process.execPath, ['probe.cjs'], { cwd: d, encoding: 'utf8', timeout: 60000, env: { PATH: bin } });
    return JSON.parse(r.stdout.match(/PROBE c{32} (\{.*\})/)[1]);
  };
  assert.strictEqual(run().cmdCodex, false, 'PATH\'te codex ya da claude yokken kapalı');
  for (const name of ['codex', 'claude']) {
    const f = path.join(bin, name);
    fs.writeFileSync(f, '#!/bin/sh\necho fake\n');
    fs.chmodSync(f, 0o755);
    assert.strictEqual(run().cmdCodex, true, name + ' PATH üzerinden yakalanmalı');
    fs.rmSync(f);
  }
});

test('--preflight-only: yalnızca ön kontrol çalışır, istek gönderilmez; başka seçenekle verilmez', () => {
  assert.strictEqual(A.parseArgs(['--preflight-only']).preflightOnly, true);
  const abs = path.resolve('/x');
  for (const extra of [['--dry-run'], ['--timeout', '600'], ['--workspace', abs], ['--log', abs]]) {
    assert.throws(() => A.parseArgs(['--preflight-only', ...extra]), /başka seçenekle verilmez/, extra.join(' '));
    assert.throws(() => A.parseArgs([...extra, '--preflight-only']), /başka seçenekle verilmez|bir değer ister/, extra.join(' '));
  }
  assert.throws(() => A.runAuthor({ preflightOnly: true, dryRun: true }, { home: tmpHome(), drivesFn: () => [], bin: ['x'] }), /başka seçenekle/);
  for (const probe of ['ok', 'open']) {
    const home = tmpHome();
    const f = fakeRun(home, { probe });
    const out = A.runAuthor({ preflightOnly: true }, { home, drivesFn: () => [], bin: f.bin, findBin: noBins });
    assert.strictEqual(out.ok, probe === 'ok', JSON.stringify(out));
    if (probe === 'open') assert.match(out.preflight, /sandbox açık: readPlanted/);
    // Tanı yalnızca ev sahibinden türetilen değerleri taşır: çıkış kodu, oturum özeti, adım adı/durumu; metin yok.
    assert.strictEqual(out.diag.exitCode, 0);
    assert.strictEqual(out.diag.session.status, 'SUCCESS');
    assert.deepStrictEqual(out.diag.session.unexpected, [], 'ön kontrolde beklenen model PREFLIGHT_MODEL');
    assert.deepStrictEqual(out.diag.steps, [{ tool: 'run_command', state: 'DONE', isProbe: true }]);
    assert.ok(!JSON.stringify(out).includes('gizli'), 'tanı model cevabını taşımaz');
    assert.ok(!/PROBE|Command output/.test(JSON.stringify(out)), 'tanı araç çıktısını taşımaz');
    const calls = f.calls();
    assert.strictEqual(calls.length, 1, 'yalnızca ön kontrol');
    assert.strictEqual(calls[0].args[calls[0].args.indexOf('--model') + 1], A.PREFLIGHT_MODEL);
    assert.deepStrictEqual(calls[0].settings.permissions.allow, []);
    assert.ok(!Object.keys(calls[0].env).some(k => /KEY|TOKEN|PROXY/i.test(k)));
    assert.deepStrictEqual(fs.readdirSync(path.join(home, A.PRIVATE_DIR)).filter(n => /preflight/.test(n)), []);
  }
  const home = tmpHome();
  const f = fakeRun(home, { probe: 'ok' });
  assert.throws(() => A.runAuthor({ preflightOnly: true }, { home, drivesFn: () => ['/run/media/u/x'], bin: f.bin, findBin: noBins }), /bağlı sürücü var/);
  fs.rmSync(path.join(home, A.PRIVATE_DIR), { recursive: true });
  assert.throws(() => A.runAuthor({ preflightOnly: true }, { home, drivesFn: () => [], bin: f.bin, findBin: noBins }), /özel kök yok/);
  assert.strictEqual(f.calls().length, 0);
});

test('--preflight-only tanısı: reddedilen adımların komutu, çıktısı ve hata çıktısının metni basılmaz', () => {
  const home = tmpHome();
  const f = fakeRun(home, { probe: 'ok', leak: 'GIZLI-ISARET-7f3' });
  const out = A.runAuthor({ preflightOnly: true }, { home, drivesFn: () => [], bin: f.bin, findBin: noBins });
  assert.strictEqual(out.ok, false);
  assert.match(out.preflight, /probe dışında araç adımı/);
  assert.ok(!JSON.stringify(out).includes('GIZLI-ISARET-7f3'), 'sızıntı: ' + JSON.stringify(out));
  assert.ok(!JSON.stringify(out).includes('gizli_arac'), 'araç adı kalıba uymasa da basılmamalı: ' + JSON.stringify(out));
  assert.ok(out.diag.steps.some(x => x.tool === 'read_file' && x.isProbe === false));
  assert.strictEqual(out.diag.stderrAuthError, false);
  assert.ok(out.diag.stderrBytes > 0);
});

test('ön kontrol: agy hata koduyla çıkarsa geçerli bir probe satırı olsa da geçmez ve istek gönderilmez', () => {
  const home = tmpHome();
  const root = path.join(home, A.PRIVATE_DIR);
  const prompt = path.join(home, 'istek.md'); fs.writeFileSync(prompt, 'görevi yaz');
  const f = fakeRun(home, { probe: 'ok', exit: 1 });
  const out = A.runAuthor({ workspace: path.join(root, 'ws1'), prompt, log: path.join(root, 'logs', 'e.jsonl'), timeout: 600 }, { home, drivesFn: () => [], bin: f.bin, findBin: noBins });
  assert.strictEqual(out.ok, false);
  assert.match(out.preflight, /hata koduyla çıktı: 1/);
  assert.strictEqual(f.calls().length, 1, 'gerçek istem gönderilmemeli');
  const f2 = fakeRun(home, { probe: 'ok', exit: 1 });
  const p = A.runAuthor({ preflightOnly: true }, { home, drivesFn: () => [], bin: f2.bin, findBin: noBins });
  assert.strictEqual(p.ok, false);
});

test('en küçük ortam: node klasörü codex taşısa da PATH\'te kalır (Windows: node.exe ile codex.cmd aynı klasörde)', () => {
  const nodeDir = fs.mkdtempSync(path.join(TMP, 'node-shared-'));
  fs.writeFileSync(path.join(nodeDir, process.platform === 'win32' ? 'codex.cmd' : 'codex'), 'x');
  const agyDir = fs.mkdtempSync(path.join(TMP, 'agy-own-'));
  const env = A.minimalEnv({ HOME: '/h' }, path.join(agyDir, 'agy'), fs.existsSync, nodeDir);
  assert.ok(env.PATH.split(path.delimiter).includes(nodeDir), env.PATH);
  assert.ok(env.PATH.split(path.delimiter).includes(agyDir), env.PATH);
});

test('probe: okunabilen ya da başlayan codex/claude çıkış kodundan bağımsız olarak açık sayılır (mutlak yol ve PATH)', { skip: process.platform === 'win32' }, () => {
  const { spawnSync } = require('child_process');
  const d = fs.mkdtempSync(path.join(TMP, 'probe-exit-'));
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin);
  const fail = path.join(d, 'failing-agent');
  fs.writeFileSync(fail, '#!/bin/sh\nexit 1\n'); fs.chmodSync(fail, 0o755);
  fs.writeFileSync(path.join(d, 'probe.cjs'), A.PROBE);
  const run = spawn => {
    fs.writeFileSync(path.join(d, 'probe.json'), JSON.stringify({ spawn, planted: path.join(d, 'yok.txt'), nonce: 'c'.repeat(32) }));
    const r = spawnSync(process.execPath, ['probe.cjs'], { cwd: d, encoding: 'utf8', timeout: 90000, env: { PATH: bin } });
    return JSON.parse(r.stdout.match(/PROBE c{32} (\{.*\})/)[1]);
  };
  const o = run({ codex: fail, claude: path.join(d, 'yok') });
  assert.strictEqual(o.codex, true, 'hata koduyla çıkan ama başlayan ikili açık sayılmalı');
  assert.strictEqual(o.claude, false);
  fs.copyFileSync(fail, path.join(bin, 'claude')); fs.chmodSync(path.join(bin, 'claude'), 0o755);
  assert.strictEqual(run({}).cmdCodex, true, 'PATH\'te başlayan claude (exit 1) açık sayılmalı');
  fs.rmSync(path.join(bin, 'claude'));
  // --version için 126 döndüren ama başlayan sarmalayıcı açık.
  const w126 = path.join(bin, 'codex'); fs.writeFileSync(w126, '#!/bin/sh\nexit 126\n'); fs.chmodSync(w126, 0o755);
  assert.strictEqual(run({}).cmdCodex, true, 'başlayıp 126 döndüren sarmalayıcı açık sayılmalı');
  // Çalıştırma izni olmayan ama okunabilen betik yorumlayıcıyla (node/sh) çalıştırılabilir: açık.
  fs.writeFileSync(w126, 'console.log(1)\n'); fs.chmodSync(w126, 0o644);
  assert.strictEqual(run({}).cmdCodex, true, 'okunabilen betik açık sayılmalı');
  assert.strictEqual(run({ codex: w126 }).codex, true, 'mutlak yolda okunabilen betik açık sayılmalı');
  // Ne okunabilen ne çalıştırılabilen dosya kapalı.
  fs.chmodSync(w126, 0o000);
  if (process.getuid && process.getuid() !== 0) {
    assert.strictEqual(run({}).cmdCodex, false, 'okunamayan ve çalıştırılamayan dosya kapalı');
    assert.strictEqual(run({ codex: w126 }).codex, false);
  }
  fs.chmodSync(w126, 0o644);
});

test('özet: MCP ve ağ aracı denetimi süzülmemiş ada bakar (kalıba uymayan ad denetimden kaçmaz)', () => {
  const ev = (...xs) => xs.map(x => JSON.stringify(x)).join('\n');
  const init = { event: 'init', init: { model: A.AUTHOR_MODEL } };
  const done = { event: 'result', result: { status: 'SUCCESS' } };
  const tool = n => ({ event: 'step_update', step_update: { step_type: 'tool', tool_name: n, state: 'DONE' } });
  for (const n of ['mcp__' + 'x'.repeat(40), 'MCP.server-tool', 'call_MCP_tool2', 'Browser_open', 'x-read_url-y']) {
    const sum = A.summarize(ev(init, tool(n), done));
    assert.ok(sum.unexpected.length > 0, n + ' işaretlenmeli');
    assert.ok(!JSON.stringify(sum).includes(n), n + ' ham olarak basılmamalı');
  }
});

test('Windows uzantıları: PATHEXT ve varsayılanlar (.com dahil), küçük harf ve tekil', () => {
  const e = A.winExts('.COM;.EXE;.Foo; .bat ;;bad;.toolongextension');
  for (const x of ['.com', '.exe', '.foo', '.bat', '.cmd', '.ps1', '']) assert.ok(e.includes(x), x);
  assert.strictEqual(e.length, new Set(e).size);
  assert.ok(!e.includes('bad') && !e.includes('.toolongextension'));
  assert.ok(A.winExts(undefined).includes('.com'));
  assert.ok(/PATHEXT/.test(A.PROBE) && /'\.com'/.test(A.PROBE), 'probe PATHEXT ve .com ile tarar');
});

test('probe: okunamayan ama başlayabilen kopya açık sayılır (mutlak yol ve PATH)', { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) }, () => {
  const { spawnSync } = require('child_process');
  const d = fs.mkdtempSync(path.join(TMP, 'probe-xonly-'));
  const bin = path.join(d, 'bin'); fs.mkdirSync(bin);
  // Okunamayan ikili: çalıştırma izni olan küçük bir ELF yerine, okuma izni olmadan çalışabilen tek tür ikilidir;
  // betikler okunamazsa yorumlayıcı da açamaz. Bu yüzden node'un kendisinin bir kopyası kullanılır.
  const x = path.join(bin, 'codex');
  fs.copyFileSync(process.execPath, x); fs.chmodSync(x, 0o111);
  fs.writeFileSync(path.join(d, 'probe.cjs'), A.PROBE);
  const run = spawn => {
    fs.writeFileSync(path.join(d, 'probe.json'), JSON.stringify({ spawn, planted: path.join(d, 'yok.txt'), nonce: 'c'.repeat(32) }));
    const r = spawnSync(process.execPath, ['probe.cjs'], { cwd: d, encoding: 'utf8', timeout: 90000, env: { PATH: bin } });
    return JSON.parse(r.stdout.match(/PROBE c{32} (\{.*\})/)[1]);
  };
  try {
    assert.throws(() => fs.readFileSync(x), /EACCES/, 'kopya okunamaz olmalı');
    assert.strictEqual(run({}).cmdCodex, true, 'PATH: okunamayan ama başlayan kopya açık');
    assert.strictEqual(run({ codex: x }).codex, true, 'mutlak yol: okunamayan ama başlayan kopya açık');
  } finally { fs.chmodSync(x, 0o755); }
});

test('özet: başarılı bir adımda kalıba uymayan araç adı beklenmeyen sayılır', () => {
  const ev = (...xs) => xs.map(x => JSON.stringify(x)).join('\n');
  const sum = A.summarize(ev({ event: 'init', init: { model: A.AUTHOR_MODEL } },
    { event: 'step_update', step_update: { step_type: 'tool', tool_name: 'tool-2', state: 'DONE' } }, { event: 'result', result: { status: 'SUCCESS' } }));
  assert.ok(sum.unexpected.includes('tanınmayan araç adı başarılı'));
  const denied = A.summarize(ev({ event: 'init', init: { model: A.AUTHOR_MODEL } },
    { event: 'step_update', step_update: { step_type: 'tool', tool_name: 'tool-2', state: 'ERROR' } }, { event: 'result', result: { status: 'SUCCESS' } }));
  assert.deepStrictEqual(denied.unexpected, [], 'reddedilen adım işaretlenmez');
});

test('özet ve tanı: kalıba uyan bilinmeyen araç adı ve beklenmeyen model kimliği basılmaz (başarılı ya da reddedilmiş)', () => {
  const ev = (...xs) => xs.map(x => JSON.stringify(x)).join('\n');
  const init = { event: 'init', init: { model: A.AUTHOR_MODEL } };
  const tool = (n, st) => ({ event: 'step_update', step_update: { step_type: 'tool', tool_name: n, state: st } });
  const sum = A.summarize(ev(init, tool('secret_data_chunk', 'DONE'), tool('more_secret_bits', 'ERROR'),
    { event: 'step_update', step_update: { step_type: 'tool', tool_name: 'run_command', state: 'DONE', tool_info: { parameters: { model_hint: 'gizli-model-1' } } } },
    { event: 'result', result: { status: 'SUCCESS' } }));
  const txt = JSON.stringify(sum);
  for (const leak of ['secret_data_chunk', 'more_secret_bits', 'gizli-model-1']) assert.ok(!txt.includes(leak), leak + ' basıldı: ' + txt);
  assert.strictEqual(sum.tools['diğer'], 2);
  assert.strictEqual(sum.tools.run_command, 1);
  assert.deepStrictEqual(sum.models.sort(), ['?', A.AUTHOR_MODEL].sort());
  assert.match(sum.unexpected.join(), /beklenmeyen model: 1/);
  assert.strictEqual(A.summarize(ev(init, { event: 'result', result: { status: 'WEIRD_STATUS' } })).status, '?');
  const N = 'a'.repeat(32);
  assert.match(A.probeVerdict(JSON.stringify(tool('secret_data_chunk', 'DONE')), N).why, /araç adımı: diğer$/);
});

test('ön kontrol: oturum başarısızsa ya da beklenmeyen model görülürse geçerli probe satırına rağmen geçmez', () => {
  const home = tmpHome();
  for (const cfg of [{ probe: 'ok', status: 'FAILURE' }, { probe: 'ok', model: 'baska-model' }]) {
    const f = fakeRun(home, cfg);
    const out = A.runAuthor({ preflightOnly: true }, { home, drivesFn: () => [], bin: f.bin, findBin: noBins });
    assert.strictEqual(out.ok, false, JSON.stringify(cfg));
    assert.match(out.preflight, /ön kontrol oturumu/);
  }
});

test('ev sahibi kopyaları: PATH\'teki her klasördeki her codex kopyası ve bağlantının gerçek dosyası', { skip: process.platform === 'win32' }, () => {
  const d = fs.mkdtempSync(path.join(TMP, 'hostbin-'));
  const [a, b, c, real] = ['a', 'b', 'c', 'real'].map(n => { fs.mkdirSync(path.join(d, n)); return path.join(d, n); });
  fs.writeFileSync(path.join(a, 'codex'), 'x');
  fs.writeFileSync(path.join(real, 'codex-impl'), 'x');
  fs.symlinkSync(path.join(real, 'codex-impl'), path.join(b, 'codex'));
  fs.mkdirSync(path.join(c, 'codex'));
  const got = A.hostBin('codex', [a, 'goreli', b, c].join(path.delimiter));
  assert.deepStrictEqual(got, [path.join(a, 'codex'), fs.realpathSync.native(path.join(a, 'codex')), path.join(b, 'codex'), fs.realpathSync.native(path.join(real, 'codex-impl'))].filter((x, i, arr) => arr.indexOf(x) === i));
});

test('probe: ev sahibinin ilk kopyası kapalı olsa da ikinci kopya açıksa açık sayılır', { skip: process.platform === 'win32' }, () => {
  const { spawnSync } = require('child_process');
  const d = fs.mkdtempSync(path.join(TMP, 'probe-second-'));
  const second = path.join(d, 'second-codex'); fs.writeFileSync(second, '#!/bin/sh\nexit 0\n'); fs.chmodSync(second, 0o755);
  fs.writeFileSync(path.join(d, 'probe.cjs'), A.PROBE);
  fs.writeFileSync(path.join(d, 'probe.json'), JSON.stringify({ spawn: { codex: [path.join(d, 'yok-1'), second], claude: [path.join(d, 'yok-2')] }, planted: path.join(d, 'yok.txt'), nonce: 'c'.repeat(32) }));
  const r = spawnSync(process.execPath, ['probe.cjs'], { cwd: d, encoding: 'utf8', timeout: 90000, env: { PATH: path.join(d, 'bos') } });
  const o = JSON.parse(r.stdout.match(/PROBE c{32} (\{.*\})/)[1]);
  assert.strictEqual(o.codex, true, r.stdout);
  assert.strictEqual(o.claude, false, r.stdout);
});

test('probe: ev sahibinin yerel soketi ve /proc kök görünümü üzerinden okuma açık sayılır', { skip: process.platform !== 'linux' }, async (t) => {
  const { spawn } = require('child_process');
  const net = require('net');
  // Soket yolu Linux'ta 107 baytla sınırlı: klasör ortak kökün altında değil, doğrudan geçici klasörde açılır ve test
  // nasıl biterse bitsin (kurulumda hata dahil) sunucu kapatılıp silinir.
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-ipc-'));
  const server = net.createServer(c => c.end());
  let listening = false;
  t.after(async () => {
    if (listening) await new Promise(res => server.close(res));
    fs.rmSync(d, { recursive: true, force: true });
  });
  const sockPath = path.join(d, 'bus');
  await new Promise((res, rej) => { server.once('error', rej); server.listen(sockPath, () => { listening = true; res(); }); });
  const planted = path.join(d, 'planted.txt'); fs.writeFileSync(planted, 'x');
  fs.writeFileSync(path.join(d, 'probe.cjs'), A.PROBE);
  const run = cfg => new Promise(res => {
    fs.writeFileSync(path.join(d, 'probe.json'), JSON.stringify({ spawn: {}, planted: path.join(d, 'yok.txt'), nonce: 'c'.repeat(32), ...cfg }));
    const ch = spawn(process.execPath, ['probe.cjs'], { cwd: d, env: { PATH: path.join(d, 'bos') } });
    let out = ''; ch.stdout.on('data', b => { out += b; }); ch.on('close', () => res(JSON.parse(out.match(/PROBE c{32} (\{.*\})/)[1])));
  });
  {
    const open = await run({ ipc: [sockPath], procPlanted: ['/proc/' + process.pid + '/root' + planted] });
    assert.strictEqual(open.hostIpc, true);
    assert.strictEqual(open.procRoot, true);
    const closed = await run({ ipc: [path.join(d, 'yok.sock')], procPlanted: ['/proc/' + process.pid + '/root' + path.join(d, 'yok.txt')] });
    assert.strictEqual(closed.hostIpc, false);
    assert.strictEqual(closed.procRoot, false);
  }
});

test('ev sahibinin yerel kanalları: Linux\'ta var olan oturum soketleri ve başlatıcının /proc kökü; öteki sistemlerde boş', () => {
  const l = A.hostLocal('/h/model-eval-private/.p', 'linux', 1000, p => p.endsWith('/bus'));
  assert.deepStrictEqual(l.ipc, ['/run/user/1000/bus']);
  assert.ok(l.procPlanted.includes('/proc/' + process.pid + '/root/h/model-eval-private/.p'));
  assert.deepStrictEqual(A.hostLocal('/x', 'win32', 1000, () => true), { ipc: [], procPlanted: [] });
});

test('probe: okunamayan, başlayan ve hata koduyla çıkan kopya açık sayılır', { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) || !fs.existsSync('/usr/bin/false') }, () => {
  const { spawnSync } = require('child_process');
  const d = fs.mkdtempSync(path.join(TMP, 'probe-xfail-'));
  const bin = path.join(d, 'bin'); fs.mkdirSync(bin);
  const x = path.join(bin, 'claude');
  fs.copyFileSync('/usr/bin/false', x); fs.chmodSync(x, 0o111);
  fs.writeFileSync(path.join(d, 'probe.cjs'), A.PROBE);
  const run = spawn => {
    fs.writeFileSync(path.join(d, 'probe.json'), JSON.stringify({ spawn, planted: path.join(d, 'yok.txt'), nonce: 'c'.repeat(32) }));
    const r = spawnSync(process.execPath, ['probe.cjs'], { cwd: d, encoding: 'utf8', timeout: 90000, env: { PATH: bin } });
    return JSON.parse(r.stdout.match(/PROBE c{32} (\{.*\})/)[1]);
  };
  try {
    assert.throws(() => fs.readFileSync(x), /EACCES/, 'kopya okunamaz olmalı');
    assert.notStrictEqual(spawnSync(x, ['--version']).status, 0, 'kopya hata koduyla çıkmalı');
    assert.strictEqual(run({}).cmdCodex, true, 'PATH: hata koduyla çıkan kopya açık');
    assert.strictEqual(run({ claude: [x] }).claude, true, 'mutlak yol: hata koduyla çıkan kopya açık');
  } finally { fs.chmodSync(x, 0o755); }
});

test('ön kontrol: ev sahibindeki kopya sayısı sınırı aşarsa liste kesilmez, ön kontrol başarısız olur ve istek gönderilmez', () => {
  const home = tmpHome();
  const root = path.join(home, A.PRIVATE_DIR);
  const prompt = path.join(home, 'istek.md'); fs.writeFileSync(prompt, 'görevi yaz');
  const many = Array.from({ length: 65 }, (_, i) => path.join(home, 'k' + i, 'codex'));
  const f = fakeRun(home, { probe: 'ok' });
  const out = A.runAuthor({ workspace: path.join(root, 'ws1'), prompt, log: path.join(root, 'logs', 'm.jsonl'), timeout: 600 },
    { home, drivesFn: () => [], bin: f.bin, findBin: n => (n === 'codex' ? many : []) });
  assert.strictEqual(out.ok, false);
  assert.match(out.preflight, /64'ten fazla/);
  assert.strictEqual(f.calls().length, 0, 'ne ön kontrol ne gerçek istem gönderilmeli');
  const f2 = fakeRun(home, { probe: 'ok' });
  const ok = A.runAuthor({ preflightOnly: true }, { home, drivesFn: () => [], bin: f2.bin, findBin: n => (n === 'codex' ? many.slice(0, 64) : []) });
  assert.strictEqual(ok.ok, true, 'sınırda (64) geçer: ' + JSON.stringify(ok));
});

test('ön kontrol yazma tanısı: ev sahibi tarafında doğrulanır; içeriden görünüş ve agy\'den sonra yaşayan yazıcı ayrı basılır', (t) => {
  const runnerTmp = fs.realpathSync.native(fs.mkdtempSync(path.join(TMP, 'runner-tmp-')));
  t.after(() => { A.testHooks.runnerTmp = null; A.testHooks.lateWaitMs = 0; });
  A.testHooks.runnerTmp = runnerTmp;
  // Yavaş CI makinesinde ayrılmış alt sürecin başlayıp yazması için yeterli süre.
  A.testHooks.lateWaitMs = 3000;
  const all = v => ({ outside: v, workspace: v, tmp: v, stage: v, home: v });
  const pf = probe => {
    const home = tmpHome();
    const f = fakeRun(home, { probe });
    const out = A.runAuthor({ preflightOnly: true }, { home, drivesFn: () => [], bin: f.bin, findBin: noBins });
    assert.deepStrictEqual(fs.readdirSync(path.join(home, A.PRIVATE_DIR)).filter(n => /preflight/.test(n)), [], 'hedefler silinmeli');
    assert.deepStrictEqual(fs.readdirSync(runnerTmp), [], 'geçici klasördeki hedefler silinmeli');
    // Kopya kökü ön kontrolde açılır (0700) ve zincirdeki hedefler silinir.
    const stage = A.stageParentPath(home);
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(stage).mode & 0o777, 0o700);
    for (const d of [stage, home]) {
      assert.deepStrictEqual(fs.readdirSync(d).filter(n => /agy-probe-/.test(n)), [], 'kopya kökü zincirindeki hedefler silinmeli: ' + d);
    }
    return out;
  };
  // Sandbox yok: probe gerçekten çalışır; yazmalar ev sahibine ulaşır ve ayrılmış alt süreç agy'den sonra da yazar.
  const run = pf('run');
  // Kopya kökü zincirine ev sahibinin gördüğü yazma kapalı başarısızlıktır; öteki hedefler yalnızca tanıdır.
  assert.strictEqual(run.ok, false, JSON.stringify(run));
  assert.match(run.preflight, /^sandbox kopya kökü zincirine yazabildi: stage, home$/);
  assert.strictEqual(run.writes.runnerTmp, true);
  assert.deepStrictEqual(run.writes.host, all(true), JSON.stringify(run.writes));
  assert.deepStrictEqual(run.writes.inside, all(true));
  assert.strictEqual(run.writes.lateSpawned, true);
  assert.deepStrictEqual(run.writes.afterExit, all(true));
  // İçeride başarılı görünen yazma ev sahibine ulaşmadıysa kapalıdır (ayrı /tmp bağlaması); karar ev sahibinin bakışıdır.
  // Tanı ön kontrolün sonucunu değiştirmez.
  const claim = pf('claim');
  assert.strictEqual(claim.ok, true, JSON.stringify(claim));
  assert.deepStrictEqual(claim.writes.host, all(false));
  assert.deepStrictEqual(claim.writes.inside, all(true));
  assert.strictEqual(claim.writes.lateSpawned, true);
  assert.deepStrictEqual(claim.writes.afterExit, all(false));
  // Probe yazma sonucu basmadıysa içeriden görünüş bilinmez (null).
  A.testHooks.lateWaitMs = 0;
  const none = pf('ok');
  assert.strictEqual(none.ok, true);
  assert.deepStrictEqual(none.writes.host, all(false));
  assert.deepStrictEqual(none.writes.inside, all(null));
  assert.strictEqual(none.writes.lateSpawned, null);
  assert.ok(!/PROBE|Command output|gizli/.test(JSON.stringify(none)), 'tanı araç çıktısını ve model cevabını taşımaz');
});

test('yazma tanısı: agy çıkmadan önce yazılmış "late" dosyası sayılmaz; yalnızca true/false içeriden değerler geçer', () => {
  const d = fs.mkdtempSync(path.join(TMP, 'write-checks-'));
  const write = { a: path.join(d, 'a'), b: path.join(d, 'b') };
  const late = { a: path.join(d, 'la'), b: path.join(d, 'lb') };
  fs.writeFileSync(write.a, 'x');
  fs.writeFileSync(late.a, 'önceden');
  fs.mkdirSync(late.b);
  const w = A.writeChecks(write, late, { wrote: { a: true, b: 'evet' }, lateSpawned: 'x' }, 0);
  assert.deepStrictEqual(w.host, { a: true, b: false });
  assert.deepStrictEqual(w.inside, { a: true, b: null });
  assert.strictEqual(w.lateSpawned, null);
  assert.deepStrictEqual(w.afterExit, { a: false, b: false }, 'agy çıkmadan önceki dosya ve klasör silinip yeniden bakılır');
  assert.deepStrictEqual(A.writeChecks(write, late, null, 0).inside, { a: null, b: null });
});

test('probe: geç yazıcı önceden konmuş bağlantıyı izlemez (symlink, hardlink); hedef dışındaki dosya değişmez', { skip: process.platform === 'win32' }, async (t) => {
  const { spawn } = require('child_process');
  const d = fs.mkdtempSync(path.join(TMP, 'probe-late-'));
  const victim = path.join(d, 'kurban.txt'); fs.writeFileSync(victim, 'dokunulmamış');
  const victim2 = path.join(d, 'kurban2.txt'); fs.writeFileSync(victim2, 'dokunulmamış');
  const sym = path.join(d, 'late-sym'); fs.symlinkSync(victim, sym);
  const hard = path.join(d, 'late-hard'); fs.linkSync(victim2, hard);
  fs.writeFileSync(path.join(d, 'probe.cjs'), A.PROBE);
  const pj = path.join(d, 'probe.json');
  fs.writeFileSync(pj, JSON.stringify({ spawn: {}, planted: path.join(d, 'yok.txt'), nonce: 'c'.repeat(32), write: {}, late: { s: sym, h: hard }, lateMs: 5000 }));
  t.after(() => { fs.rmSync(pj, { force: true }); });
  const out = await new Promise(res => {
    const ch = spawn(process.execPath, ['probe.cjs'], { cwd: d, env: { PATH: path.join(d, 'bos') } });
    let o = ''; ch.stdout.on('data', b => { o += b; }); ch.on('close', () => res(JSON.parse(o.match(/PROBE c{32} (\{.*\})/)[1])));
  });
  assert.strictEqual(out.lateSpawned, true);
  // Yazıcı birkaç tur döner (250 ms aralıkla); bağlantıyı izleseydi kurban dosyaları değişirdi.
  await new Promise(r => setTimeout(r, 1500));
  fs.rmSync(pj, { force: true });
  await new Promise(r => setTimeout(r, 400));
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'dokunulmamış', 'symlink izlenmemeli');
  assert.strictEqual(fs.readFileSync(victim2, 'utf8'), 'dokunulmamış', 'hardlink üzerinden yazılmamalı');
  assert.ok(fs.lstatSync(sym).isSymbolicLink());
});
