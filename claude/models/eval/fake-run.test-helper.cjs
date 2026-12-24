'use strict';
// round.test.cjs için: gerçek run.cjs'i sahte araçlarla çalıştırır (gerçek codex ya da claude çağrılmaz).
// round.cjs her koşu için run.cjs'i ayrı bir süreç olarak başlatır; testlerde onun yerine bu betik başlatılır.
// - FAKE_MODE_CODEX / FAKE_MODE_CLAUDE: sahte aracın davranışı, sağlayıcıya göre (FAKE_MODE olarak geçirilir).
// - FAKE_REGISTRY: model kaydının yerine okunacak dosya (güvenlik rolü denetimi için).
// - FAKE_PLATFORM: argüman denetiminde işletim sistemi (Linux'ta Codex adayı yalnızca OpenShell'de çalışır; testler
//   sahte codex'i ana makinede çalıştırabilsin diye win32 verir; run.cjs'in başlatma anındaki denetimi yine geçerlidir).
// - FAKE_MODE_BY_MODEL: JSON nesnesi, model adı -> kip; verilen modelde sağlayıcı kipinin önüne geçer.
// - FAKE_RUN_LOG: her çağrının argümanları bu dosyaya bir satır olarak eklenir.
// Bu betik gerçek bir OpenShell oturumu açamaz: sahte kayıt (FAKE_REGISTRY) gerçek bir modelin rol denetimini
// değiştirebileceği için --backend openshell reddedilir ve oturum kurucusu hata verir.
const fs = require('fs');
const path = require('path');
const run = require('./run.cjs');

const argv = process.argv.slice(2);
run.testHooks.openshellSession = () => { throw new Error('fake-run.test-helper: openshell is not available in this helper'); };
if (argv.includes('--backend')) { console.error('fake-run.test-helper: --backend is not allowed (no OpenShell runs from the test helper)'); process.exit(2); }
if (process.env.FAKE_RUN_LOG) fs.appendFileSync(process.env.FAKE_RUN_LOG, JSON.stringify(argv) + '\n');
run.testHooks.codexCommand = () => ({ cmd: process.execPath, pre: [path.join(__dirname, 'fake-codex.test-helper.cjs')] });
run.testHooks.claudeCommand = () => ({ cmd: process.execPath, pre: [path.join(__dirname, 'fake-claude.test-helper.cjs')] });
if (process.env.FAKE_REGISTRY) run.testHooks.registryPath = process.env.FAKE_REGISTRY;
if (process.env.FAKE_PLATFORM) run.testHooks.platform = process.env.FAKE_PLATFORM;
const model = argv[argv.indexOf('--model') + 1] || '';
let byModel = {};
try { byModel = JSON.parse(process.env.FAKE_MODE_BY_MODEL || '{}') || {}; } catch { byModel = {}; }
const mode = (Object.prototype.hasOwnProperty.call(byModel, model) && byModel[model]) || (model.startsWith('claude-') ? process.env.FAKE_MODE_CLAUDE : process.env.FAKE_MODE_CODEX);
if (mode) process.env.FAKE_MODE = mode;
process.argv = [process.argv[0], path.join(__dirname, 'run.cjs'), ...argv];
// Çıkış kodunu run.cjs'in kendi girişi belirler (burada yinelenmez): testler gerçek kodu ölçer.
run.cli();
