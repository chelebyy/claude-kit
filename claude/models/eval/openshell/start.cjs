// Account id is non-secret and passed literally (as OpenShell scripts/agents/gator does); the access token stays a provider placeholder.
// Writes a placeholder auth.json (as in OpenShell examples/codex-app-server) and runs codex with the given args.
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
for (const n of ['CODEX_AUTH_ACCESS_TOKEN', 'CODEX_ACCOUNT_ID']) if (!process.env[n]) { console.error('missing provider credential: ' + n); process.exit(2); }
const home = '/sandbox/.home'; const codexHome = path.join(home, '.codex'); fs.mkdirSync(codexHome, { recursive: true });
const b64u = v => Buffer.from(JSON.stringify(v)).toString('base64url'); const now = Math.floor(Date.now() / 1000);
const idToken = [b64u({ alg: 'none', typ: 'JWT' }), b64u({ iss: 'https://auth.openai.com', aud: 'codex', sub: 'openshell-eval', email: 'eval@openshell.local', iat: now, exp: now + 3600 }), 'placeholder'].join('.');
fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgptAuthTokens', OPENAI_API_KEY: null, tokens: { id_token: idToken, access_token: process.env.CODEX_AUTH_ACCESS_TOKEN, refresh_token: '', account_id: process.env.CODEX_ACCOUNT_ID }, last_refresh: new Date().toISOString() }), { mode: 0o600 });
const r = spawnSync('/usr/local/lib/codex/bin/codex', process.argv.slice(2), { stdio: 'inherit', env: { ...process.env, HOME: home, CODEX_HOME: codexHome, PATH: '/usr/local/lib/codex/codex-path:/usr/local/node/bin:/usr/bin:/bin' } });
process.exit(r.status === null ? 1 : r.status);
