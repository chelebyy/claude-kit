'use strict';
// run.test.cjs için: run.cjs'i ayrı bir süreçte, sahte claude ve sahte codex (kontrol sandbox'ı) ile çalıştırır;
// gerçek Codex ya da Claude çağrılmaz. Süreç böylece gerçekten öldürülebilir
// (dışarıdan SIGKILL ya da RUN_CHILD_DIE_AT_WRITE ile kendi kendine) ve geride kalan kayıt sınanır.
// Argümanlar run.cjs'inkilerdir. Ortam:
//   RUN_CHILD_REGISTRY: model kaydı dosyası (testHooks.registryPath).
//   RUN_CHILD_DIE_AT_WRITE=n: n. özet yazımında, geçici dosya yazılıp diske boşaltıldıktan sonra ve yerine konmadan
//     önce süreç kendini öldürür (yazım ortasında ölen çalıştırıcı).
//   RUN_CHILD_STAGE_HOME: yazarı güvenilmeyen setin kopya kökünün açıldığı ev klasörü (stage.cjs testHooks.home);
//     testler gerçek ev klasörüne yazmaz.
const path = require('path');
const run = require('./run.cjs');
if (process.env.RUN_CHILD_STAGE_HOME) require('./stage.cjs').testHooks.home = process.env.RUN_CHILD_STAGE_HOME;

run.testHooks.codexCommand = () => ({ cmd: process.execPath, pre: [path.join(__dirname, 'fake-codex.test-helper.cjs')] });
run.testHooks.claudeCommand = () => ({ cmd: process.execPath, pre: [path.join(__dirname, 'fake-claude.test-helper.cjs')] });
run.testHooks.registryPath = process.env.RUN_CHILD_REGISTRY;
const dieAt = Number(process.env.RUN_CHILD_DIE_AT_WRITE) || 0;
if (dieAt) {
  let n = 0;
  run.testHooks.beforeSummaryRename = () => { if (++n === dieAt) process.kill(process.pid, 'SIGKILL'); };
}
process.argv = [process.argv[0], path.join(__dirname, 'run.cjs'), ...process.argv.slice(2)];
run.cli();
