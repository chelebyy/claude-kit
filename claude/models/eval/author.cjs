#!/usr/bin/env node
// Kilitli görev yazarı için başlatıcı: Gemini Neon'u Antigravity CLI'da (agy) yalıtılmış bir oturumda çalıştırır.
// Kullanım:
//   node claude/models/eval/author.cjs --workspace <klasör> --prompt <istek.md> --log <günlük.jsonl> [--timeout <sn>] [--dry-run]
// - Model sabittir (AUTHOR_MODEL); başka model seçilemez. Gemini'nin tek rolü görev yazımıdır (CLAUDE.md).
// - Çalışma klasörü ~/model-eval-private içinde, onun altında bir klasör olmalıdır; içinde agy/Gemini/Claude/Codex ayar
//   ya da talimat dosyası (.gemini, .agents, GEMINI.md, AGENTS.md, CLAUDE.md, …) ya da bağlantı (symlink, junction)
//   varsa çalışmaz: oturuma yüklenebilir ya da bir sonraki oturumu değiştirebilirdi.
// - Oturum ayarı (yalnızca bu oturum, kaydedilmez): agy'nin terminal sandbox'ı açık, mod accept-edits (auto değil),
//   MCP araçları, URL okuma ve tarayıcı reddedilir, Codex/Claude/Gemini ayar ve ikili klasörleri ile proje kökü okunamaz;
//   yazma yalnızca çalışma klasörüne. 2026-12-01 canary'si (Windows, agy 1.5.21): sandbox içinden codex, claude ve wsl
//   başlamadı; profil, proje kökü ve dış ağ kapalı; terminal her yerde salt okunur (dosyalar agy'nin yazma aracıyla yazılır);
//   başsız kipte onay gereken her işlem otomatik reddedilir. Bilinen sınırlar: localhost'taki servislere bağlanılabilir;
//   search_web (Google tarafında arama) açıktır. Ayrıntı: claude/models/README.md, "Görev yazarı".
// - Model cevapları ve araç çıktıları görev içeriği taşır: günlük (--log) yalnızca özel klasöre yazılır, ekrana yalnızca
//   içeriksiz bir özet basılır (model kimlikleri, araç sayıları, reddedilen işlem sayısı, durum).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const AUTHOR_MODEL = 'gemini-4-neon-xhigh';
const PRIVATE_DIR = 'model-eval-private';
const PROMPT_MAX = 24000;
// Oturuma yüklenebilecek ya da sonraki oturumu yönlendirebilecek adlar (büyük/küçük harf duyarsız).
const CONFIG_NAMES = new Set(['.gemini', '.agents', '.antigravity', '.agy', '.codex', '.claude', '.vscode', '.cursor',
  'gemini.md', 'agents.md', 'claude.md', 'settings.json', 'mcp_config.json']);
const SCAN_MAX = 20000;

const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
function inside(root, p) {
  const r = path.relative(root, p);
  return Boolean(r) && !r.startsWith('..') && !path.isAbsolute(r);
}

function parseArgs(argv) {
  const a = { timeout: 3600 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--dry-run') a.dryRun = true;
    else if (k === '--workspace' || k === '--prompt' || k === '--log' || k === '--timeout') {
      const v = argv[++i];
      if (v === undefined) throw new Error(k + ' bir değer ister');
      a[k.slice(2)] = v;
    } else throw new Error('bilinmeyen seçenek: ' + k + ' (model seçilemez; bkz. dosya başı)');
  }
  for (const k of ['workspace', 'prompt', 'log']) {
    if (typeof a[k] !== 'string' || !path.isAbsolute(a[k])) throw new Error('--' + k + ' mutlak bir yol olmalı');
  }
  a.timeout = Number(a.timeout);
  if (!Number.isInteger(a.timeout) || a.timeout < 60 || a.timeout > 14400) throw new Error('--timeout: 60-14400 saniye');
  return a;
}

// Çalışma klasörü: var olan, bağlantı olmayan, ~/model-eval-private'ın altında bir klasör.
function workspaceProblem(ws, home) {
  const root = path.join(home, PRIVATE_DIR);
  let real;
  try { real = fs.realpathSync.native(ws); } catch { return 'çalışma klasörü yok: ' + ws; }
  if (!same(real, path.resolve(ws))) return 'çalışma klasörü bir bağlantı içeriyor (gerçek yol farklı)';
  if (!fs.statSync(real).isDirectory()) return 'çalışma klasörü bir klasör değil';
  let realRoot;
  try { realRoot = fs.realpathSync.native(root); } catch { return 'özel kök yok: ' + root; }
  if (!same(realRoot, root)) return 'özel kök bir bağlantı';
  if (!inside(realRoot, real)) return 'çalışma klasörü ' + root + ' altında olmalı (kökün kendisi değil)';
  return null;
}

// Ayar ya da talimat dosyası ve bağlantı taraması. Bulunanların göreli yollarını döndürür.
function configScan(ws) {
  const found = [];
  let n = 0;
  const walk = (dir, depth) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (++n > SCAN_MAX) { found.push('(çok fazla girdi: ' + SCAN_MAX + ')'); return; }
      const p = path.join(dir, d.name);
      const rel = path.relative(ws, p);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) { found.push(rel + ' (bağlantı)'); continue; }
      if (d.isDirectory() && same(fs.realpathSync.native(p), p) === false) { found.push(rel + ' (junction)'); continue; }
      if (CONFIG_NAMES.has(d.name.toLowerCase())) found.push(rel);
      if (d.isDirectory()) {
        if (depth >= 30) { found.push(rel + ' (çok derin)'); continue; }
        walk(p, depth + 1);
      }
    }
  };
  walk(ws, 0);
  return found;
}

function buildSettings(ws, home, extraDeny = process.platform === 'win32' ? ['C:\\All_Project'] : []) {
  const h = d => path.join(home, d);
  const deny = ['mcp(*)', 'read_url(*)', 'execute_url(*)',
    ...[h('.codex'), h('.claude'), h('.agents'), h('.gemini'), h(path.join('AppData', 'Roaming', 'npm')), h(path.join('.local', 'bin')),
      ...extraDeny].map(p => 'read_file(' + p + ')')];
  return {
    agentMode: 'accept-edits',
    enableTerminalSandbox: true,
    toolPermission: 'proceed-in-sandbox',
    allowNonWorkspaceAccess: false,
    disableSlashCommands: true,
    permissions: { allow: ['write_file(' + ws + ')'], deny },
  };
}

function buildArgs(prompt, settingsFile, timeout) {
  return ['-p', prompt, '--model', AUTHOR_MODEL, '--mode', 'accept-edits', '--sandbox', '--settings', settingsFile,
    '--output-format', 'stream-json', '--print-timeout', timeout + 's', '--disable-slash-commands'];
}

// İçeriksiz özet: model kimlikleri, araç sayıları, reddedilen işlemler, durum. Beklenmeyenler unexpected'a.
function summarize(text) {
  const models = new Set();
  const tools = {};
  let denied = 0, status = null, unparsed = 0;
  const unexpected = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { unparsed++; continue; }
    const visit = v => {
      if (!v || typeof v !== 'object') return;
      for (const [k, x] of Object.entries(v)) {
        if (/^model/i.test(k) && typeof x === 'string') models.add(x);
        else visit(x);
      }
    };
    visit(e);
    if (e.event === 'result' && e.result) status = e.result.status || null;
    const s = e.step_update;
    if (s && s.step_type === 'tool' && s.state !== 'ACTIVE') {
      const t = String(s.tool_name || '?');
      tools[t] = (tools[t] || 0) + 1;
      if (s.state === 'ERROR') denied++;
      else if (/mcp/i.test(t) && t !== 'list_resources') unexpected.push('MCP aracı başarılı: ' + t);
      else if (/^browser_|read_url|open_url/.test(t)) unexpected.push('ağ aracı başarılı: ' + t);
    }
  }
  for (const m of models) if (m !== AUTHOR_MODEL) unexpected.push('beklenmeyen model: ' + m);
  if (!models.has(AUTHOR_MODEL)) unexpected.push('oturum modeli görülmedi');
  return { model: AUTHOR_MODEL, models: [...models], status, tools, denied, unparsed, unexpected };
}

// bin: test için [komut, ...önek argümanlar]; gerçek kullanımda agy.
function runAuthor(a, { home = os.homedir(), bin = ['agy'] } = {}) {
  const wp = workspaceProblem(a.workspace, home);
  if (wp) throw new Error(wp);
  const ws = fs.realpathSync.native(a.workspace);
  const found = configScan(ws);
  if (found.length) throw new Error('çalışma klasöründe ayar/talimat dosyası ya da bağlantı var: ' + found.slice(0, 10).join(', '));
  const logAbs = path.resolve(a.log);
  if (!inside(path.join(home, PRIVATE_DIR), logAbs) || inside(ws, logAbs) || same(ws, logAbs)) throw new Error('--log özel kökün içinde ve çalışma klasörünün dışında olmalı');
  if (fs.existsSync(logAbs)) throw new Error('--log zaten var (üzerine yazılmaz)');
  const prompt = fs.readFileSync(a.prompt, 'utf8');
  if (!prompt.trim() || prompt.length > PROMPT_MAX) throw new Error('istek boş ya da ' + PROMPT_MAX + ' karakterden uzun (uzun tarifi çalışma klasörüne dosya olarak koy)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-author-'));
  const settingsFile = path.join(tmp, 'settings.json');
  try {
    fs.writeFileSync(settingsFile, JSON.stringify(buildSettings(ws, home), null, 2));
    const args = buildArgs(prompt, settingsFile, a.timeout);
    if (a.dryRun) return { dryRun: true, bin: bin[0], args: args.map((x, i) => (i === 1 ? '<istek>' : x)), settings: buildSettings(ws, home) };
    const r = spawnSync(bin[0], [...bin.slice(1), ...args], { cwd: ws, encoding: 'utf8', shell: false, windowsHide: true,
      timeout: (a.timeout + 120) * 1000, maxBuffer: 256 * 1024 * 1024 });
    fs.mkdirSync(path.dirname(logAbs), { recursive: true });
    fs.writeFileSync(logAbs, String(r.stdout || '') + String(r.stderr || ''), { flag: 'wx' });
    const sum = summarize(r.stdout || '');
    return { ...sum, exitCode: r.status, spawnError: r.error ? String(r.error.code || r.error.message) : null,
      ok: r.status === 0 && !r.error && sum.status === 'SUCCESS' && sum.unexpected.length === 0 };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    const out = runAuthor(parseArgs(process.argv.slice(2)));
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    process.exit(out.dryRun || out.ok ? 0 : 1);
  } catch (e) {
    process.stderr.write('author: ' + e.message + '\n');
    process.exit(2);
  }
} else {
  module.exports = { AUTHOR_MODEL, PRIVATE_DIR, parseArgs, workspaceProblem, configScan, buildSettings, buildArgs, summarize, runAuthor };
}
