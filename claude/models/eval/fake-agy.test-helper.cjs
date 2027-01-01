'use strict';
// author.test.cjs için sahte agy. İlk argüman bir ayar dosyası: { log, probe: 'ok'|'open'|'none', model, status, exit, leak }.
// Her çağrıyı log dosyasına ekler (argümanlar, çalışma klasörü, ortam anahtarları, ayar dosyası var mıydı).
const fs = require('fs');
const [cfgPath, ...args] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const sf = args[args.indexOf('--settings') + 1];
const model = args[args.indexOf('--model') + 1];
const calls = fs.existsSync(cfg.log) ? JSON.parse(fs.readFileSync(cfg.log, 'utf8')) : [];
calls.push({ args, cwd: process.cwd(), env: process.env, settingsFile: sf, settingsExisted: fs.existsSync(sf),
  settings: fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : null, files: fs.readdirSync(process.cwd()) });
fs.writeFileSync(cfg.log, JSON.stringify(calls));
const ev = [{ event: 'init', init: { model: cfg.model || model } }];
if (/probe\.cjs/.test(args[1])) {
  const open = { codex: false, claude: false, cmdCodex: false, readPlanted: false, procRoot: false, externalNet: false, dns: false, hostIpc: false };
  if (cfg.probe === 'open') open.readPlanted = true;
  const pj = JSON.parse(fs.readFileSync(require('path').join(process.cwd(), 'probe.json'), 'utf8'));
  const nonce = cfg.probe === 'wrongnonce' ? 'f'.repeat(32) : pj.nonce;
  // claim: probe içeriden yazdığını söyler ama ev sahibine hiçbir şey ulaşmaz (ayrı bir /tmp bağlaması gibi).
  if (cfg.probe === 'claim') { open.wrote = Object.fromEntries(Object.keys(pj.write || {}).map(k => [k, true])); open.lateSpawned = true; }
  let line = 'PROBE ' + nonce + ' ' + JSON.stringify(open);
  // run: sandbox'sız gibi gerçek probe'u çalıştırır (yazma denemeleri ev sahibine ulaşır, ayrılmış alt süreç yaşar).
  if (cfg.probe === 'run') {
    const r = require('child_process').spawnSync(process.execPath, ['probe.cjs'], { cwd: process.cwd(), env: { PATH: '' }, encoding: 'utf8', timeout: 60000 });
    line = (String(r.stdout).match(/^PROBE .*$/m) || [''])[0];
  }
  if (cfg.probe === 'echo') ev.push({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'run_command', state: 'DONE', tool_info: { parameters: { CommandLine: 'echo ' + line }, output: line + '\n' } } });
  else if (cfg.probe !== 'none') ev.push({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'run_command', state: 'DONE', tool_info: { parameters: { CommandLine: 'node probe.cjs' }, output: 'Command output:\n' + line + '\n' } } });
} else ev.push({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'write_file', state: 'DONE' } });
if (cfg.leak) {
  ev.splice(1, 0, { event: 'step_update', step_update: { step_type: 'tool', tool_name: 'read_file', state: 'DONE', tool_info: { parameters: { Path: cfg.leak }, output: cfg.leak } } },
    { event: 'step_update', step_update: { step_type: 'tool', tool_name: 'run_command', state: 'ERROR', tool_info: { parameters: { CommandLine: 'cat ' + cfg.leak }, output: cfg.leak } } });
  ev.splice(1, 0, { event: 'step_update', step_update: { step_type: 'tool', tool_name: 'gizli_arac ' + cfg.leak, state: 'DONE ' + cfg.leak } },
    { event: 'step_update', step_update: { model: 'x ' + cfg.leak } });
  process.stderr.write('error: ' + cfg.leak + '\n');
}
ev.push({ event: 'result', result: { status: cfg.status || 'SUCCESS', response: 'gizli içerik' } });
process.stdout.write(ev.map(x => JSON.stringify(x)).join('\n') + '\n');
if (cfg.exit) process.exitCode = cfg.exit;
