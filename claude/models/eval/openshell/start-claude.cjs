// Runs the Claude Code CLI for one candidate attempt inside the eval sandbox. The long-lived login token (claude setup-token)
// stays a provider placeholder; the gateway swaps it in requests to the profile's endpoint. A real value is refused: the candidate could read it.
// Claude Code picks ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY and provider switches before this token, so every ANTHROPIC_*, CLAUDE_*, DISABLE_* and ENABLE_* variable is dropped and only the ones below are set.
const { spawnSync } = require('child_process');
const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
if (typeof token !== 'string' || !/^openshell:resolve:env:/.test(token)) { console.error('missing provider credential: CLAUDE_CODE_OAUTH_TOKEN'); process.exit(2); }
const home = '/sandbox/.home'; const env = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(ANTHROPIC_|CLAUDE_|DISABLE_|ENABLE_)/.test(k)) env[k] = v;
// No updates, telemetry, error reports, feature-flag fetches, claude.ai connectors, marketplace installs or artifact uploads: only model requests leave the sandbox.
Object.assign(env, { CLAUDE_CODE_OAUTH_TOKEN: token, HOME: home, CLAUDE_CONFIG_DIR: home + '/.claude', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_UPDATES: '1',
  CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_ARTIFACT: '1', PATH: '/usr/local/node/bin:/usr/local/bin:/usr/bin:/bin' });
const r = spawnSync('/usr/local/lib/claude/claude', process.argv.slice(2), { stdio: 'inherit', env });
process.exit(r.status === null ? 1 : r.status);
