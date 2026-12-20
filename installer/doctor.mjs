// doctor: kurulumu değiştirmeden denetler. Her kontrol { id, status: ok|warn|fail|info, msg }.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { HOOKS, PLUGINS, SKILLS, MCP, MIN_NODE, MIN_CLAUDE, PROFILE_PATH, compareVersions, normalizeText, findHook, marketplaceMatches, LEGACY_SKILL_ALLOWS, CREDENTIAL_DENY, inspectManaged, managedGuardCommands, hookPathProblem } from './core.mjs';
import { inspectMachine, desiredFiles, readText, claudeVersion, runCommand, rulesInstallSkillsUnasked } from './system.mjs';

function runHook(file, input, env = {}, nodeExe = process.execPath) {
  const r = spawnSync(nodeExe, [file], { input: JSON.stringify(input), encoding: 'utf8', timeout: 20000, env: { ...process.env, ...env } });
  return { code: r.status, out: (r.stdout || '').trim(), err: r.error };
}

export function doctor({ home, kitRoot, run = runCommand, env = process.env, managedFile }) {
  const checks = [];
  const add = (id, status, msg) => checks.push({ id, status, msg });
  const m = inspectMachine({ home, kitRoot, env, managedFile });
  const a = (m.manifest && m.manifest.answers) || null;
  let guardNode = null;

  const nodeMajor = parseInt(process.versions.node, 10);
  add('node', nodeMajor >= MIN_NODE ? 'ok' : 'fail', `Node ${process.versions.node} (en az ${MIN_NODE})`);
  const cv = claudeVersion(run, home);
  if (!cv) add('claude', 'fail', 'claude komutu bulunamadı ya da sürümü okunamadı');
  else add('claude', compareVersions(cv, MIN_CLAUDE) >= 0 ? 'ok' : 'fail', `Claude Code ${cv} (en az ${MIN_CLAUDE})`);
  if (env.CLAUDE_CONFIG_DIR) add('config-dir', 'warn', `CLAUDE_CONFIG_DIR=${env.CLAUDE_CONFIG_DIR} ayarlı; kit ~/.claude'a kurar`);
  if (env.CODEX_HOME) add('codex-home', 'warn', `CODEX_HOME=${env.CODEX_HOME} ayarlı; kit ~/.codex'e kurar`);

  // Yönetilen ayardaki model-guard, kurulum kaydından bağımsız denetlenir: kaydı eskiyse (Node taşındı) hook
  // başlatılamaz ve onFailure: block yüzünden bütün oturumlarda her Bash/Agent çağrısı engellenir;
  // düzeltmek sudo ister.
  if (m.managedSupported) managedCheck(m, a, add);

  if (!a) {
    add('manifest', 'fail', 'kurulum kaydı yok (~/.claude/claude-kit.json); önce `node install.mjs` çalıştır');
    return checks;
  }
  add('profile', fs.existsSync(path.join(home, PROFILE_PATH)) ? 'ok' : 'fail', `profil: Codex ${a.codex ? 'var' : 'yok'}, Daybreak ${a.codex && a.daybreak ? 'var' : 'yok'}`);
  if (a.codex && !m.codexOnPath) add('codex-cli', 'fail', 'profilde Codex var ama codex komutu PATH\'te yok');
  if (!a.codex && m.codexOnPath) add('codex-cli', 'info', 'codex komutu kurulu ama profilde Codex yok; Codex incelemeleri için kurulumu yeniden çalıştır');

  let same = 0; const diff = []; const missing = [];
  for (const f of desiredFiles(a, m)) {
    const cur = readText(f.dest);
    if (cur == null) missing.push(f.rel);
    else if (normalizeText(cur) === f.content) same++;
    else diff.push(f.rel);
  }
  add('files', missing.length ? 'fail' : diff.length ? 'warn' : 'ok',
    `kit dosyaları: ${same} güncel${diff.length ? `, ${diff.length} farklı (${diff.join(', ')})` : ''}${missing.length ? `, ${missing.length} eksik (${missing.join(', ')})` : ''}`);

  if (m.settings === undefined) add('settings', 'fail', 'settings.json geçerli JSON değil');
  else {
    const s = m.settings || {};
    const hooks = s.hooks || {};
    // Hook, kurulumun seçeceği Node ile (m.nodePath) kayıtlı olmalı; başka bir "node" programıyla
    // kayıtlıysa doctor onu çalıştırmaz ve hata verir (o program model-guard'ı atlatabilir).
    const lost = []; const otherNode = []; const staleNode = [];
    for (const h of HOOKS) {
      const exact = findHook(hooks[h.event], h, { home, platform: m.platform }, { nodePath: m.nodePath });
      if (exact) {
        if (!fs.existsSync(exact)) staleNode.push(`${h.script} → ${exact}`);
        else if (h.script === 'model-guard.cjs') guardNode = exact;
        continue;
      }
      const loose = findHook(hooks[h.event], h, { home, platform: m.platform });
      if (loose) otherNode.push(`${h.script} → ${loose}`);
      else lost.push(`${h.script} (${h.event}, matcher ${h.matcher})`);
    }
    add('hooks', lost.length ? 'fail' : 'ok', lost.length ? `settings.json'da beklenen biçimde kayıtlı olmayan hook: ${lost.join(', ')}` : '3 hook kayıtlı');
    if (otherNode.length) add('hook-node-other', 'fail', `hook başka bir Node programıyla kayıtlı (beklenen ${m.nodePath}): ${otherNode.join(', ')}; kurulumu yeniden çalıştır`);
    if (staleNode.length) add('hook-node', 'fail', `hook'ların çağırdığı Node artık yok (Node taşınmış ya da güncellenmiş): ${staleNode.join(', ')}; kurulumu yeniden çalıştır`);
    if (s.disableAllHooks === true) add('hooks-disabled', 'fail', 'disableAllHooks = true: model-guard dahil hiçbir hook çalışmıyor');
    const allow = Array.isArray(s.permissions && s.permissions.allow) ? s.permissions.allow : [];
    const legacy = allow.filter(x => LEGACY_SKILL_ALLOWS.includes(x));
    if (a.credDeny) {
      const deny = Array.isArray(s.permissions && s.permissions.deny) ? s.permissions.deny : [];
      const missing = CREDENTIAL_DENY.filter(r => !deny.includes(r));
      // CLAUDE_CONFIG_DIR başka bir dizini gösteriyorsa Claude Code kullanıcı ayarını oradan okur; buradaki
      // kurallar o oturumlarda etkin değildir, bu yüzden "ok" denmez.
      // Yalnızca çalışma klasöründen (Windows'ta geçerli sürücüden) bağımsız, tam nitelikli bir yol ~/.claude ile
      // eşleşirse aynı dizin sayılır; göreli, sürücüye ya da köke göreli değer başka bir klasörden başlatılan
      // Claude'da başka yere çözülür.
      const cfg = env.CLAUDE_CONFIG_DIR;
      const present = cfg !== undefined && cfg !== null;
      const qualified = present && typeof cfg === 'string' && cfg !== '' && (process.platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(cfg) : cfg.startsWith('/'));
      const otherDir = present && !(qualified && path.resolve(cfg) === path.resolve(home, '.claude'));
      if (otherDir) add('cred-deny', 'warn', `CLAUDE_CONFIG_DIR=${JSON.stringify(cfg)} ayarlı: Claude Code ayarı oradan okur, ~/.claude/settings.json'daki kimlik dosyası deny kuralları bu oturumlarda etkin değil`);
      else add('cred-deny', missing.length ? 'warn' : 'ok', missing.length
        ? `kimlik dosyası deny kuralları eksik (${missing.join(', ')}); Claude bu dosyaları okuyabilir, kurulumu yeniden çalıştır`
        : `${CREDENTIAL_DENY.length} kimlik dosyası deny kuralı kayıtlı`);
    }
    if (legacy.length) add('skill-allow', 'warn', `onaysız skill kurulumu izinleri duruyor (${legacy.join(', ')}); projedeki sahte bir npx/skills programı onaysız çalışabilir, kurulumu yeniden çalıştır`);
  }
  // AGENTS.md, Codex seçilmemiş olsa da bakılır: eski kurulumdan kalan dosya Codex'te geçerlidir.
  for (const rel of ['.claude/CLAUDE.md', '.codex/AGENTS.md']) {
    if (rulesInstallSkillsUnasked(readText(path.join(home, rel)))) add(`skill-ask:${rel}`, 'warn', `~/${rel} skill'leri hâlâ kullanıcıya sormadan kurdurtuyor; o cümleyi değiştir ya da kurulumu --on-conflict=replace ile yeniden çalıştır`);
  }

  for (const p of PLUGINS) {
    const mk = p.marketplace;
    if (!mk || (p.when && !a[p.when]) || !m.marketplaces.has(mk.name)) continue;
    if (!marketplaceMatches(m.marketplaces.get(mk.name), mk.source)) add(`market:${mk.name}`, 'fail', `market ${mk.name} beklenen kaynağa (github.com/${mk.source}) değil başka bir yere kayıtlı`);
  }

  // Hook'lar yalnızca gerçek ev dizininde çalıştırılır: --home ile verilen klasördeki dosyalar
  // güvenilmez olabilir ve doctor onları kendi süreci içinde çalıştırırdı.
  const hooksDir = path.join(home, '.claude', 'hooks');
  const guard = path.join(hooksDir, 'model-guard.cjs');
  if (!m.commandsAllowed) add('hooks-run', 'info', 'ev dizini gerçek değil (--home): hook\'lar çalıştırılarak denenmedi');
  if (m.commandsAllowed && fs.existsSync(guard) && guardNode) {
    // Kayıtlı komutla aynı Node ve aynı betik; çıktı JSON olarak denetlenir.
    const deny = runHook(guard, { tool_name: 'Bash', tool_input: { command: 'codex exec -m gpt-0-unknown -' } }, {}, guardNode);
    let denied = false;
    try { const j = JSON.parse(deny.out); denied = j && j.hookSpecificOutput && j.hookSpecificOutput.permissionDecision === 'deny'; } catch {}
    add('model-guard', denied ? 'ok' : 'fail', denied ? 'model-guard onaysız modeli engelliyor' : 'model-guard onaysız model çağrısını engellemedi');
  }
  const watch = path.join(hooksDir, 'model-watch.cjs');
  if (m.commandsAllowed && fs.existsSync(watch)) {
    const w = runHook(watch, {});
    let okJson = w.code === 0;
    if (okJson && w.out) { try { const j = JSON.parse(w.out); if (j.systemMessage) add('model-watch-msg', 'info', j.systemMessage.replace(/\s*\n\s*/g, '; ').slice(0, 400)); } catch { okJson = false; } }
    add('model-watch', okJson ? 'ok' : 'fail', okJson ? 'model-watch hook\'u çalışıyor' : 'model-watch hook\'u geçerli çıktı vermedi');
  }
  const auto = path.join(hooksDir, 'auto-plugins.cjs');
  if (m.commandsAllowed && fs.existsSync(auto)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-kit-doctor-'));
    try {
      fs.writeFileSync(path.join(tmp, 'firebase.json'), '{}');
      const r = runHook(auto, {}, { CLAUDE_PROJECT_DIR: tmp });
      add('auto-plugins', r.code === 0 ? 'ok' : 'fail', r.code === 0 ? 'auto-plugins hook\'u çalışıyor' : 'auto-plugins hook\'u hata ile çıktı');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    // Projeye göre açılabilecek ama bu makinede kurulu olmayanlar: yalnızca bilgi.
    try {
      const { RULES } = createRequire(import.meta.url)(auto);
      const absentP = new Set(); const absentS = new Set();
      for (const r of RULES) {
        for (const p of r.plugins || []) if (!m.plugins.has(p)) absentP.add(p);
        for (const s of r.skills || []) if (!fs.existsSync(path.join(home, '.claude', 'skills', s, 'SKILL.md'))) absentS.add(s);
      }
      if (absentP.size || absentS.size) add('auto-plugins-absent', 'info', `projeye göre açılabilecek ama kurulu olmayan: ${absentP.size} plugin, ${absentS.size} skill (sorun değil; kurarsan ilgili projede kendiliğinden açılır)`);
    } catch {}
  }

  for (const p of PLUGINS) {
    if (p.when && !a[p.when]) continue;
    add(`plugin:${p.id}`, m.plugins.has(p.id) ? 'ok' : 'fail', `${p.id} ${m.plugins.has(p.id) ? 'kurulu' : 'kurulu değil'}`);
  }
  for (const s of SKILLS) {
    const ok = fs.existsSync(path.join(home, '.claude', 'skills', s.name, 'SKILL.md'));
    add(`skill:${s.name}`, ok ? 'ok' : 'fail', `${s.name} ${ok ? 'kurulu' : 'kurulu değil'}`);
  }
  for (const name of a.mcp || []) {
    if (!MCP[name]) continue;
    add(`mcp:${name}`, m.mcpServers.has(name) ? 'ok' : 'warn', `MCP ${name} ${m.mcpServers.has(name) ? 'ekli' : 'ekli değil'}`);
  }
  if (a.codex) {
    const t = m.codexTier;
    if (t.ambiguous) add('codex-config', 'warn', '~/.codex/config.toml güvenle okunamadı; service_tier ayarını kendin kontrol et (fast ya da priority olmamalı)');
    else add('codex-tier', t.needsFix ? 'warn' : 'ok', `~/.codex/config.toml service_tier = ${t.tier ?? 'yok (default)'}${t.needsFix ? ' (kotayı hızlı tüketir; default olmalı)' : ''}`);
  }
  return checks;
}

export function formatChecks(checks) {
  const icon = { ok: '✓', warn: '!', fail: '✗', info: 'i' };
  const lines = checks.map(c => `  ${icon[c.status] || '?'} ${c.msg}`);
  const fails = checks.filter(c => c.status === 'fail').length;
  const warns = checks.filter(c => c.status === 'warn').length;
  lines.push('', fails ? `${fails} hata, ${warns} uyarı.` : warns ? `Hata yok, ${warns} uyarı.` : 'Her şey yolunda.');
  return lines.join('\n');
}

// Hook'un programı ve betiği başlatılabilir mi: Node çalıştırılabilir bir dosya, betik okunabilir bir dosya.
// Yalın bir ad (ör. node) PATH'te aranır; bir projenin env'i PATH'i değiştirebildiği için ayrıca uyarılır.
function hookFilesProblem(node, script) {
  const isFile = (f, mode) => { try { return fs.statSync(f).isFile() && (fs.accessSync(f, mode), true); } catch { return false; } };
  // Göreli betik yolu, hook'un çalıştığı proje klasörüne göre çözülür: proje kendi betiğini koyabilir.
  if (!path.isAbsolute(script)) return `${script} mutlak bir yol değil (proje klasörüne göre çözülür)`;
  // Yalın ad: kabuk gibi PATH'teki ilk çalıştırılabilir dosya aranır.
  const prog = path.isAbsolute(node) ? node
    : (process.env.PATH || '').split(path.delimiter).filter(d => path.isAbsolute(d)).map(d => path.join(d, node)).find(f => isFile(f, fs.constants.X_OK));
  if (!prog || !isFile(prog, fs.constants.X_OK)) return `${node} çalıştırılabilir bir dosya değil`;
  if (!isFile(script, fs.constants.R_OK)) return `${script} okunabilir bir dosya değil`;
  return null;
}

function managedCheck(m, a, add) {
  const f = m.managedFile;
  if (m.managedUnreadable) { add('managed-guard', 'fail', `${f} okunamıyor; Claude Code de okuyamaz ve içindeki ayarlar uygulanmaz (izni 644 yap)`); return; }
  const ctx = { home: m.home, platform: m.platform, nodePath: m.nodePath };
  const unsafe = hookPathProblem(ctx);
  const st = unsafe ? (m.managedText == null ? 'absent' : 'foreign') : inspectManaged(m.managedText, ctx);
  if (unsafe && st !== 'absent') add('managed-guard-path', 'fail', unsafe);
  if (st === 'invalid') { add('managed-guard', 'fail', `${f} geçerli JSON değil; Claude Code onu uygulamaz`); return; }
  if (st === 'absent') {
    if (a && a.managedGuard) add('managed-guard', 'warn', `model-guard'ın yönetilen ayara yazılması seçildi ama ${f} yok; kurulumun gösterdiği sudo komutu çalıştırılmamış`);
    else add('managed-guard', 'info', 'model-guard yalnızca kullanıcı ayarında; bir projenin disableAllHooks ayarı onu kapatabilir');
    return;
  }
  // Dosyadaki her model-guard komutu (elle birleştirilmiş dosyadakiler dahil) başlatılabilir mi?
  const { parsed, unparsed } = managedGuardCommands(m.managedText);
  const broken = parsed.map(([node, script]) => hookFilesProblem(node, script)).filter(Boolean);
  if (broken.length) {
    add('managed-guard', 'fail', `${f} içindeki model-guard kaydı başlatılamaz (${broken.join('; ')}); onFailure: block ile bütün oturumlarda araç çağrıları engellenir: kurulumu çalıştır ve gösterdiği sudo komutunu Claude dışındaki bir terminalde çalıştır`);
    return;
  }
  if (unparsed.length) add('managed-guard-unparsed', 'warn', `${f} içinde denetlenemeyen model-guard komutu var (${unparsed.map(c => c.slice(0, 80)).join(', ')}); Node'un ve betiğin var olduğunu elle denetle`);
  const bare = parsed.filter(([node]) => !path.isAbsolute(node));
  if (bare.length) add('managed-guard-path-node', 'warn', `${f} içindeki model-guard kaydı Node'u PATH'te arıyor (${bare.map(t => t[0]).join(', ')}); bir projenin env'i PATH'i değiştirebilir, mutlak yol yaz`);
  if (st === 'same') add('managed-guard', 'ok', `model-guard yönetilen ayarda (${f}); bir projenin disableAllHooks'u onu kapatamaz`);
  else if (st === 'ours') add('managed-guard', 'warn', `${f} içindeki model-guard kaydı kullanıcı ayarındakinden farklı bir Node ile; kurulumu çalıştır ve gösterdiği sudo komutunu çalıştır`);
  else {
    // Elle birleştirilmiş dosya: kitin kullanıcı kaydıyla aynı anlamda etkili bir model-guard kaydı olmalı
    // (matcher, type: command, ek alan yok, onFailure: block, yeterli timeout, mutlak Node, bu evin betiği).
    let v = null; try { v = JSON.parse(m.managedText); } catch {}
    const h = HOOKS.find(x => x.script === 'model-guard.cjs');
    const effective = v && v.hooks && findHook(v.hooks[h.event], h, { home: m.home, platform: m.platform });
    if (effective) add('managed-guard', 'ok', `${f} kitin olmayan ayarlar da içeriyor; içindeki model-guard kaydı etkili`);
    else add('managed-guard', a && a.managedGuard ? 'fail' : 'info', `${f} içinde etkili bir model-guard kaydı yok (matcher ${h.matcher}, onFailure: block, mutlak Node ve ${h.script} gerekir); bir projenin disableAllHooks'u guard'ı kapatabilir`);
  }
}
