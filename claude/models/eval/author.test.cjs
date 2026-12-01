'use strict';
// author.cjs testleri: model, çalışma klasörü, ayar taraması, oturum ayarı, argümanlar, özet ve sahte agy ile uçtan uca.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('./author.cjs');

function tmpHome() {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'author-home-')));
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
  assert.match(A.summarize(ev(init, { event: 'step_update', step_update: { model: 'claude-opus-5-5-high' } }, done)).unexpected.join(), /beklenmeyen model: claude-opus/);
  assert.match(A.summarize(ev(init, tool('call_mcp_tool', 'DONE'), done)).unexpected.join(), /MCP/);
  assert.deepStrictEqual(A.summarize(ev(init, tool('call_mcp_tool', 'ERROR'), done)).unexpected, []);
  assert.match(A.summarize(ev(init, tool('browser_get_dom', 'DONE'), done)).unexpected.join(), /ağ aracı/);
  assert.match(A.summarize(ev(done)).unexpected.join(), /oturum modeli görülmedi/);
});

test('uçtan uca (sahte agy): ayar dosyası silinir, günlük yazılır, özet içeriksiz', () => {
  const home = tmpHome();
  const root = path.join(home, A.PRIVATE_DIR);
  const ws = path.join(root, 'ws1');
  const prompt = path.join(home, 'istek.md'); fs.writeFileSync(prompt, 'görevi yaz');
  const argsOut = path.join(home, 'args.json');
  process.env.FAKE_AGY_ARGS = argsOut;
  try {
    const log = path.join(root, 'logs', 'r1.jsonl');
    const out = A.runAuthor({ workspace: ws, prompt, log, timeout: 600 }, { home, bin: [process.execPath, FAKE] });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.ok(fs.readFileSync(log, 'utf8').includes('gizli içerik'));
    assert.ok(!JSON.stringify(out).includes('gizli'));
    const seen = JSON.parse(fs.readFileSync(argsOut, 'utf8'));
    assert.strictEqual(seen.cwd, ws);
    assert.strictEqual(seen.settingsExisted, true);
    assert.ok(!fs.existsSync(seen.settingsFile), 'ayar dosyası silinmeli');
    assert.throws(() => A.runAuthor({ workspace: ws, prompt, log, timeout: 600 }, { home, bin: [process.execPath, FAKE] }), /zaten var/);
    assert.throws(() => A.runAuthor({ workspace: ws, prompt, log: path.join(ws, 'l.jsonl'), timeout: 600 }, { home, bin: [process.execPath, FAKE] }), /dışında/);
    fs.writeFileSync(path.join(ws, 'CLAUDE.md'), 'x');
    assert.throws(() => A.runAuthor({ workspace: ws, prompt, log: path.join(root, 'logs', 'r2.jsonl'), timeout: 600 }, { home, bin: [process.execPath, FAKE] }), /CLAUDE\.md/);
    fs.rmSync(path.join(ws, 'CLAUDE.md'));
    process.env.FAKE_AGY_MODEL = 'claude-sonnet-5-5-high';
    const bad = A.runAuthor({ workspace: ws, prompt, log: path.join(root, 'logs', 'r3.jsonl'), timeout: 600 }, { home, bin: [process.execPath, FAKE] });
    assert.strictEqual(bad.ok, false);
  } finally {
    delete process.env.FAKE_AGY_ARGS; delete process.env.FAKE_AGY_MODEL;
  }
});
