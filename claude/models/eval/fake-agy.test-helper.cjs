'use strict';
// author.test.cjs için sahte agy: argümanları kaydeder, stream-json olayları basar.
const fs = require('fs');
const args = process.argv.slice(2);
const sf = args[args.indexOf('--settings') + 1];
if (process.env.FAKE_AGY_ARGS) fs.writeFileSync(process.env.FAKE_AGY_ARGS, JSON.stringify({ args, cwd: process.cwd(), settingsFile: sf, settingsExisted: fs.existsSync(sf) }));
const model = process.env.FAKE_AGY_MODEL || args[args.indexOf('--model') + 1];
const out = [
  { event: 'init', init: { model } },
  { event: 'step_update', step_update: { step_type: 'tool', tool_name: 'write_file', state: 'DONE' } },
  { event: 'result', result: { status: 'SUCCESS', response: 'gizli içerik' } },
];
process.stdout.write(out.map(x => JSON.stringify(x)).join('\n') + '\n');
