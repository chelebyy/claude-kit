'use strict';
// run.test.cjs için sahte WSL + OpenShell. wsl.exe -d <dağıtım> --exec <argv…> çağrısının --exec sonrasını (Linux'ta
// doğrudan çalıştırılan argüman dizisini) alır: openshell alt komutları ve çalıştırıcının WSL'de ya da Linux'ta kullandığı
// araçlar (find, sha256sum, rm, chmod, printenv, podman).
// Sandbox'lar FAKE_OS_ROOT/boxes/<ad>/ altında klasördür (/sandbox -> <kutu>/sandbox). Gerçek yalıtım taklit edilmez;
// salt okunur Landlock katmanı Node izin modeliyle (yalnızca izinli yollara yazma) taklit edilir. Her çağrının argv'si
// FAKE_OS_LOG'a eklenir (hesap kimliğinin değeri değil, yalnızca ortamda olup olmadığı).
// Arıza taklitleri: FAKE_OS_CREATE=fail, FAKE_OS_POLICY=global, FAKE_OS_UPLOAD=corrupt, FAKE_OS_DOWNLOAD=corrupt|dir|hardlink
// (çalışma klasöründen indirilen dosya bozulur, yerine bir klasör ya da aynı içerikte bir sabit bağlantı gelir), FAKE_OS_EXEC_HANG=1 (aday komutu takılır),
// FAKE_OS_LAYER=broken, FAKE_OS_ISOLATION=broken, FAKE_OS_START=other, FAKE_OS_DELETE=fail|fail-candidate (silme
// başarısız, sandbox kalır), FAKE_OS_ALIAS=<ad>|<göreli dosya> (find çıktısına, o dosyanın kopyası gibi görünen ve
// Linux'ta geçerli bir ad ekler: ör. ters bölü içeren bir ad).
// Sağlayıcının türü adından çıkar: "claude" ile başlayan bir sağlayıcı Claude Code profilidir (ağ katmanı claude ikilisi
// içindir, sandbox'ta CLAUDE_CODE_OAUTH_TOKEN yer tutucusu görünür); ötekiler Codex profilidir. Claude arızaları:
// FAKE_OS_CLAUDE_ENV=real (belirteç yer tutucu değil), =apikey (ortamda ANTHROPIC_API_KEY de var), =baseurl
// (ANTHROPIC_BASE_URL var), =bedrock (CLAUDE_CODE_USE_BEDROCK var).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const osb = require('./openshell.cjs');

const ROOT = process.env.FAKE_OS_ROOT;
const FAKE_CODEX = path.join(__dirname, 'fake-codex.test-helper.cjs');
const FAKE_CLAUDE = path.join(__dirname, 'fake-claude.test-helper.cjs');
const isClaudeProvider = p => typeof p === 'string' && p.startsWith('claude');
const argv = process.argv.slice(2);
if (process.env.FAKE_OS_LOG) {
  fs.appendFileSync(process.env.FAKE_OS_LOG, JSON.stringify({ argv, accountEnv: Boolean(process.env.CODEX_ACCOUNT_ID), wslenv: process.env.WSLENV || null }) + '\n');
}
const note = o => { if (process.env.FAKE_OS_LOG) fs.appendFileSync(process.env.FAKE_OS_LOG, JSON.stringify(o) + '\n'); };
// Eşzamanlı yazılır: process.stdout.write boruya yazmayı ertelediğinde ardından gelen process.exit büyük bir dökümü
// (binlerce girdi) yarıda keserdi; gerçek openshell çıktısını kesmez.
const out = s => {
  const b = Buffer.from(String(s));
  for (let o = 0; o < b.length;) {
    try { o += fs.writeSync(1, b, o); } catch (e) { if (e.code !== 'EAGAIN') throw e; }
  }
};
const die = (msg, code = 1) => { process.stderr.write('Error: ' + msg + '\n'); process.exit(code); };
// Gerçek gateway'in biçimi (openshell 0.1.10).
const NOT_FOUND = '  × code: \'Some requested entity was not found\', message: "sandbox not found"';
const deletedLog = () => path.join(ROOT, 'deleted.json');
const deletedNames = () => { try { return JSON.parse(fs.readFileSync(deletedLog(), 'utf8')); } catch { return []; } };
// 0500 aktarma klasörleri (Linux'ta) silinebilsin diye önce bütün klasörler yazılabilir yapılır.
const rmBox = d => { if (!fs.existsSync(d)) return; (function w(x) { try { fs.chmodSync(x, 0o700); } catch {} for (const e of fs.readdirSync(x, { withFileTypes: true })) if (e.isDirectory()) w(path.join(x, e.name)); })(d); fs.rmSync(d, { recursive: true, force: true }); };
const boxDir = n => path.join(ROOT, 'boxes', n);
const meta = n => { try { return JSON.parse(fs.readFileSync(path.join(boxDir(n), 'meta.json'), 'utf8')); } catch { return null; } };
const flag = (a, f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

// Sandbox yolu -> yerel yol (argümanın tamamı ya da --allow-fs-*=<yol> biçimi).
function mapper(name) {
  const sb = path.join(boxDir(name), 'sandbox');
  // /tmp da kutuya özeldir: Linux'ta testlerin kendi geçici klasörü /tmp altında olduğundan eşlenmezse salt okunur katmanın
  // taklidi (izinli yazma yolları) sahte sandbox'ın tamamına yazmaya izin verirdi.
  const tmp = path.join(boxDir(name), 'tmp');
  const under = (p, r) => p === r || p.startsWith(r + '/');
  const one = p => (under(p, '/sandbox') ? path.join(sb, ...p.slice('/sandbox'.length).split('/').filter(Boolean))
    : under(p, '/tmp') ? (fs.mkdirSync(tmp, { recursive: true }), path.join(tmp, ...p.slice('/tmp'.length).split('/').filter(Boolean))) : p);
  return a => { const m = /^(--allow-fs-(?:read|write)=)(.*)$/.exec(a); return m ? m[1] + one(m[2]) : one(a); };
}

// find (yalnızca çalıştırıcının iki biçimi) ve sha256sum -z, lstat ile (bağlantılar izlenmez).
function walk(root) {
  const outList = [];
  (function w(dir, rel) {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      const r = rel ? rel + '/' + name : name;
      const st = fs.lstatSync(abs);
      const type = st.isSymbolicLink() ? 'l' : st.isDirectory() ? 'd' : st.isFile() ? 'f' : 'p';
      outList.push({ r, abs, st, type });
      if (type === 'd') w(abs, r);
    }
  })(root, '');
  return outList;
}
function find(a, map) {
  const shown = a[0];
  const root = map(shown);
  if (!fs.existsSync(root)) die('find: no such directory');
  const list = walk(root);
  // Takma ad yalnızca çalışma klasörünün kendisinde görünür (sandbox'taki /sandbox/work ya da bütün olarak indirilmiş bir
  // work/ kopyası); tek dosyalık indirme klasörlerinde değil.
  if (process.env.FAKE_OS_ALIAS && (shown === osb.SB_WORK || path.basename(root) === 'work')) {
    const [alias, src] = process.env.FAKE_OS_ALIAS.split('|');
    const e = list.find(x => x.r === src && x.type === 'f');
    if (e) {
      // Takma adın üst klasörleri de (gerçek bir Linux ağacındaki gibi) klasör olarak listelenir.
      const parts = alias.split('/');
      for (let i = 1; i < parts.length; i++) {
        const d = parts.slice(0, i).join('/');
        if (!list.some(x => x.r === d)) list.push({ r: d, abs: root, st: fs.lstatSync(root), type: 'd' });
      }
      list.push({ ...e, r: alias });
    }
  }
  if (a.includes('-printf')) { out(list.map(e => e.type + '\t' + e.st.nlink + '\t' + (e.type === 'f' ? e.st.size : 0) + '\t' + e.r + '\0').join('')); return 0; }
  if (a.includes('-exec')) { out(list.filter(e => e.type === 'f').map(e => sha(fs.readFileSync(e.abs)) + '  ' + shown + '/' + e.r + '\0').join('')); return 0; }
  die('find: unsupported');
}

// Sandbox içindeki bir argv'yi çalıştırılacak sürece çevirir: { cmd, args, env } ya da { builtin }.
function resolve(a, name, env) {
  const map = mapper(name);
  const prog = path.posix.basename(a[0]);
  if (prog === 'timeout') {
    const k = a.indexOf('-k');
    const secs = Number(a[k + 2]);
    return { ...resolve(a.slice(k + 3), name, env), timeoutMs: secs * 1000 };
  }
  if (prog === 'python3') {
    if (a[3] !== osb.WRITE_LAYER_PY) return { builtin: () => 125 };
    const sep = a.indexOf('--');
    const inner = resolve(a.slice(sep + 1), name, env);
    if (process.env.FAKE_OS_LAYER === 'broken' || !inner.cmd) return inner;
    // Node izin modelinde sembolik bağlantı oluşturulamaz; gerçek katman /sandbox/work içinde buna izin verir. Bu yüzden
    // okuma-yazma görevinde aday (sahte codex) katmansız çalışır; katmanın /sandbox kökünü kapattığı deneme betiğiyle
    // (aşağıdaki izin modeli) ve gerçek sandbox'taki bütünleşik denemeyle sınanır.
    if (a.slice(4, sep).includes(osb.SB_WORK) && (inner.args[0] === FAKE_CODEX || inner.args[0] === FAKE_CLAUDE)) return inner;
    // Katmanın taklidi: Node izin modeliyle yalnızca izinli yollara yazma (okuma serbest).
    const writable = a.slice(4, sep).filter(p => p !== '/dev/null').map(p => map('--allow-fs-write=' + p));
    return { ...inner, args: ['--permission', '--allow-fs-read=*', ...writable, ...inner.args] };
  }
  if (a[0] === osb.BIN.node || prog === 'node') {
    if (a[1] === osb.IMAGE_START) {
      if (!env.CODEX_ACCOUNT_ID || !env.CODEX_AUTH_ACCESS_TOKEN) return { builtin: () => { process.stderr.write('missing provider credential\n'); return 2; } };
      // FAKE_SB_DIR: modelin gördüğü (sandbox içindeki) çalışma klasörü yolu.
      env.FAKE_SB_DIR = a[a.indexOf('-C') + 1];
      return { cmd: process.execPath, args: [FAKE_CODEX, ...a.slice(2).map(map)] };
    }
    if (a[1] === osb.IMAGE_CLAUDE_START) {
      // Gerçek start-claude.cjs gibi: belirteç yer tutucu değilse başlamaz. Sahte claude çalışma klasörünü cwd'den alır.
      if (!/^openshell:resolve:env:/.test(String(env.CLAUDE_CODE_OAUTH_TOKEN || ''))) return { builtin: () => { process.stderr.write('missing provider credential: CLAUDE_CODE_OAUTH_TOKEN\n'); return 2; } };
      return { cmd: process.execPath, args: [FAKE_CLAUDE, ...a.slice(2)] };
    }
    if (a[a.length - 1] === '-') {
      // Standart girdiden betik (denemeler): yalıtım denemesi burada taklit edilir; betikteki /sandbox yolları çevrilir.
      const script = fs.readFileSync(0, 'utf8');
      if (script === osb.ISOLATION_PROBE) return { builtin: () => (process.env.FAKE_OS_ISOLATION === 'broken' ? 3 : osb.PROBE_OK) };
      const sbFwd = path.join(boxDir(name), 'sandbox').split(path.sep).join('/');
      return { cmd: process.execPath, args: a.slice(1).map(map), input: script.split('"/sandbox/').join('"' + sbFwd + '/') };
    }
    return { cmd: process.execPath, args: a.slice(1).map(map) };
  }
  if (a[0] === osb.IMAGE_CODEX) return { builtin: () => { out('codex-cli 0.172.0\n'); return 0; } };
  if (a[0] === osb.IMAGE_CLAUDE) return { builtin: () => { out('2.1.356 (Claude Code)\n'); return 0; } };
  if (prog === 'sha256sum' && a[1] === osb.IMAGE_CLAUDE_START) {
    return { builtin: () => { const b = fs.readFileSync(path.join(__dirname, 'openshell', 'start-claude.cjs')); out(sha(process.env.FAKE_OS_START === 'other' ? Buffer.concat([b, Buffer.from('x')]) : b) + '  ' + osb.IMAGE_CLAUDE_START + '\n'); return 0; } };
  }
  if (prog === 'sha256sum' && a[1] === osb.IMAGE_START) {
    return { builtin: () => { const b = fs.readFileSync(path.join(__dirname, 'openshell', 'start.cjs')); out(sha(process.env.FAKE_OS_START === 'other' ? Buffer.concat([b, Buffer.from('x')]) : b) + '  ' + osb.IMAGE_START + '\n'); return 0; } };
  }
  if (prog === 'find') {
    // FAKE_OS_RELIST_EXTRA=<ad>: /sandbox/work'ün üçüncü ve sonraki dökümünde (yükleme doğrulaması ve model çalışmasından
    // sonraki dökümden sonra) fazladan bir girdi: kopyalama sırasında değişen klasör (geride kalan bir süreç).
    const extra = process.env.FAKE_OS_RELIST_EXTRA;
    if (extra && a[1] === osb.SB_WORK && a.includes('-printf')) {
      const counter = path.join(boxDir(name), 'listings');
      const n = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1;
      fs.writeFileSync(counter, String(n));
      if (n >= 3) return { builtin: () => { const c = find(a.slice(1), map); out('f\t1\t0\t' + extra + '\0'); return c; } };
    }
    return { builtin: () => find(a.slice(1), map) };
  }
  if (prog === 'mkdir') return { builtin: () => { for (const p of a.slice(1).filter(x => !x.startsWith('-'))) fs.mkdirSync(map(p), { recursive: true }); return 0; } };
  return { builtin: () => { process.stderr.write(prog + ': not found\n'); return 127; } };
}

function runSpec(spec, cwd, env) {
  if (spec.builtin) return spec.builtin();
  const io = spec.input !== undefined ? { input: spec.input, stdio: ['pipe', 'inherit', 'inherit'] } : { stdio: 'inherit' };
  const r = spawnSync(spec.cmd, spec.args, { cwd, env, ...io, ...(spec.timeoutMs ? { timeout: spec.timeoutMs } : {}) });
  if (r.error && r.error.code === 'ETIMEDOUT') return 124;
  return r.status === null ? 137 : r.status;
}

function hostTool(a) {
  const prog = path.posix.basename(a[0]);
  if (prog === 'find') return find(a.slice(1), p => p);
  if (prog === 'rm') { fs.rmSync(a[a.length - 1], { recursive: true, force: true }); return 0; }
  if (prog === 'chmod') return 0;
  if (prog === 'printenv') { out((process.env.FAKE_OS_HOME || '/home/fake') + '\n'); return 0; }
  if (prog === 'podman') { out('sha256:' + sha(a[a.length - 1]) + '\n'); return 0; }
  process.stderr.write(prog + ': not found\n');
  return 127;
}

function sandbox(a) {
  const sub = a[0];
  if (sub === 'create') {
    if (process.env.FAKE_OS_CREATE === 'fail') die('create failed');
    const name = flag(a, '--name');
    const sep = a.indexOf('--');
    const envFrom = flag(a, '--env-from');
    const m = { name, image: flag(a, '--from'), policy: JSON.parse(fs.readFileSync(flag(a, '--policy'), 'utf8')),
      policy_source: process.env.FAKE_OS_POLICY === 'global' ? 'global' : 'sandbox', provider: flag(a, '--provider') || null,
      label: flag(a, '--label'), account: envFrom ? process.env[envFrom] || null : null, command: a.slice(sep + 1), id: crypto.randomUUID() };
    fs.mkdirSync(path.join(boxDir(name), 'sandbox'), { recursive: true });
    fs.writeFileSync(path.join(boxDir(name), 'meta.json'), JSON.stringify(m));
    note({ created: name, from: m.image, policy: m.policy, provider: m.provider, command: m.command });
    out('Created sandbox: ' + name + '\n');
    return 0;
  }
  if (sub === 'get') {
    const m = meta(a[1]);
    // FAKE_OS_GET=generic: silinmesi istenmiş bir sandbox için "not found" geçen ama o sandbox'a özgü olmayan bir hata.
    if (process.env.FAKE_OS_GET === 'generic' && m && m.deleteRequested) die('  × code: \'Some requested entity was not found\', message: "gateway route not found"');
    if (!m) die(NOT_FOUND);
    // Etkin politika: sağlayıcı varsa onun ağ katmanı eklenir (gerçek gateway gibi). FAKE_OS_NET=extra: fazladan bir kural.
    const net = {};
    if (m.provider && isClaudeProvider(m.provider)) net['_provider_' + m.provider.replace(/-/g, '_')] = { name: '_provider_' + m.provider, binaries: [{ path: osb.IMAGE_CLAUDE }], endpoints: [{ host: 'api.anthropic.com', port: 443, protocol: 'rest' }] };
    else if (m.provider) net['_provider_' + m.provider.replace(/-/g, '_')] = { name: '_provider_' + m.provider, binaries: [{ path: osb.IMAGE_CODEX }], endpoints: [{ host: 'chatgpt.com', port: 443, protocol: 'rest' }] };
    if (process.env.FAKE_OS_NET === 'extra') net.other = { name: 'other', binaries: [{ path: '/usr/bin/curl' }], endpoints: [{ host: 'example.com', port: 443 }] };
    // FAKE_OS_NET=other-provider: aynı codex ikilisi için başka bir sağlayıcının katmanı.
    if (process.env.FAKE_OS_NET === 'other-provider' && m.provider) net._provider_other = { name: '_provider_other', binaries: [{ path: osb.IMAGE_CODEX }], endpoints: [{ host: 'example.com', port: 443, protocol: 'rest' }] };
    // FAKE_OS_NET=wider: sağlayıcının katmanı profilde olmayan bir makineyi de açar.
    if (process.env.FAKE_OS_NET === 'wider' && m.provider) Object.values(net)[0].endpoints.push({ host: 'example.com', port: 443, protocol: 'rest' });
    // FAKE_OS_NET=tls-skip|tcp: sağlayıcının uç noktası denetim servisinin göremeyeceği türdendir.
    if (process.env.FAKE_OS_NET === 'tls-skip' && m.provider) Object.values(net)[0].endpoints[0].tls = 'skip';
    if (process.env.FAKE_OS_NET === 'tcp' && m.provider) Object.values(net)[0].endpoints[0].protocol = 'tcp';
    // FAKE_OS_GUARD: gateway'in politikadaki denetim girdisini (network_middlewares) geri bildirme biçimleri. Varsayılan:
    // gerçek gateway'in yaptığı gibi (OpenShell 0.1.10, canlı görüldü 2026-12-27): gönderilen alanlar ve girdinin
    // anahtarını yineleyen bir name alanı. no-name: name alanı yok (gönderildiği gibi); other-name: name başka bir ad;
    // drop: hiç bildirmez; defaults: boş bir exclude listesi ekler; no-on-error: on_error alanını
    // bildirmez; no-order / other-order: sırayı bildirmez ya da değiştirir; open: fail_open; exclude: bir makineyi
    // dışlar; other-rule: başka bir kural; extra-field: bilinmeyen bir alan.
    let policy = m.policy;
    const g = process.env.FAKE_OS_GUARD;
    if (policy.network_middlewares) {
      const mw = JSON.parse(JSON.stringify(policy.network_middlewares));
      const e = mw[Object.keys(mw)[0]];
      if (g !== 'no-name') e.name = g === 'other-name' ? 'someone-else' : Object.keys(mw)[0];
      if (g === 'defaults') e.endpoints.exclude = [];
      if (g === 'no-on-error') delete e.on_error;
      if (g === 'no-order') delete e.order;
      if (g === 'other-order') e.order = 99;
      if (g === 'open') e.on_error = 'fail_open';
      if (g === 'exclude') e.endpoints.exclude = [e.endpoints.include[0]];
      if (g === 'other-rule') e.config = { ...e.config, mode: e.config.mode === 'record' ? 'enforce' : 'record' };
      if (g === 'extra-field') e.enabled = false;
      policy = { ...policy, network_middlewares: mw };
      if (g === 'drop') delete policy.network_middlewares;
    }
    out(JSON.stringify({ id: m.id, name: m.name, phase: 'Ready', policy: Object.keys(net).length ? { ...policy, network_policies: net } : policy, policy_source: m.policy_source }));
    return 0;
  }
  if (sub === 'upload') {
    if (!a.includes('--no-git-ignore')) die('fake: upload without --no-git-ignore would run git in the source directory');
    const rest = a.filter(x => x !== '--no-git-ignore');
    const [, name, src, dest] = rest;
    if (!meta(name)) die('sandbox not found');
    const dst = path.join(mapper(name)(dest), path.basename(src));
    note({ upload: name, as: path.basename(src), files: walk(src).map(e => e.r) });
    fs.cpSync(src, dst, { recursive: true });
    if (process.env.FAKE_OS_UPLOAD === 'corrupt') {
      const f = walk(dst).find(e => e.type === 'f');
      if (f) fs.writeFileSync(f.abs, Buffer.alloc(f.st.size));
    }
    process.stderr.write('Upload complete\n');
    return 0;
  }
  if (sub === 'download') {
    const [, name, src, dest] = a;
    if (!meta(name)) die('sandbox not found');
    const s = mapper(name)(src);
    if (fs.statSync(s).isDirectory()) {
      fs.mkdirSync(dest, { recursive: true });
      for (const n of fs.readdirSync(s)) fs.cpSync(path.join(s, n), path.join(dest, n), { recursive: true, verbatimSymlinks: true });
      if (process.env.FAKE_OS_DOWNLOAD === 'corrupt') { const f = walk(dest).find(e => e.type === 'f'); if (f) fs.appendFileSync(f.abs, 'x'); }
      if (process.env.FAKE_OS_DOWNLOAD === 'symlink') { fs.mkdirSync(path.join(dest, 'tgt'), { recursive: true }); fs.symlinkSync(path.join(dest, 'tgt'), path.join(dest, 'lnk'), 'junction'); }
    } else {
      fs.mkdirSync(dest, { recursive: true });
      // Bozma taklitleri yalnızca aktarma klasöründen gelen dosyalara uygulanır (çalıştırıcı başka yerden indirmez).
      const fromWork = /^\/sandbox\/\.xfer-/.test(src);
      const out = path.join(dest, path.basename(s));
      note({ download: name, file: src });
      // FAKE_OS_DOWNLOAD_ESCAPE=1: adayın yazabildiği bir yoldan indirme, arşivi açarken hedefin dışına yazar (bir bağlantı
      // üzerinden yazmanın taklidi). Testler böyle bir yan etkinin hiç oluşmadığını denetler.
      if (process.env.FAKE_OS_DOWNLOAD_ESCAPE === '1' && /^\/sandbox\/(work|out|c\d+)\//.test(src)) fs.writeFileSync(path.join(ROOT, 'ESCAPED-' + path.basename(s)), 'x');
      if (fromWork && process.env.FAKE_OS_DOWNLOAD === 'dir') fs.mkdirSync(out);
      // Arşivden sabit bağlantı olarak çıkan bir dosya (içerik aynı, ama WSL'de başka bir yola bağlı).
      else if (fromWork && process.env.FAKE_OS_DOWNLOAD === 'hardlink') fs.linkSync(s, out);
      else {
        fs.copyFileSync(s, out);
        if (fromWork && process.env.FAKE_OS_DOWNLOAD === 'corrupt') fs.appendFileSync(out, 'x');
      }
    }
    process.stderr.write('Download complete\n');
    return 0;
  }
  if (sub === 'exec') {
    const name = flag(a, '-n');
    const m = meta(name);
    if (!m) die('sandbox not found');
    if (!a.includes('--no-login-shell')) die('fake: exec without --no-login-shell');
    const cmd = a.slice(a.indexOf('--') + 1);
    if (process.env.FAKE_OS_EXEC_HANG === '1' && (cmd.includes(osb.IMAGE_START) || cmd.includes(osb.IMAGE_CLAUDE_START))) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000); return 0; }
    // Sağlayıcının yer tutucuları (gerçek gateway'deki biçimde) ve --env-from ile verilen hesap kimliği.
    const claude = isClaudeProvider(m.provider);
    const env = { ...process.env, ...(m.provider && !claude ? { CODEX_AUTH_ACCESS_TOKEN: 'openshell:resolve:env:s0fake_CODEX_AUTH_ACCESS_TOKEN', CODEX_AUTH_ACCOUNT_ID: 'openshell:resolve:env:v1_CODEX_AUTH_ACCOUNT_ID' } : {}) };
    delete env.CODEX_ACCOUNT_ID;
    if (m.account) env.CODEX_ACCOUNT_ID = m.account;
    if (!m.provider || claude) { delete env.CODEX_AUTH_ACCESS_TOKEN; delete env.CODEX_AUTH_ACCOUNT_ID; }
    // Sandbox'a ana makinenin ortamı geçmez: testi çalıştıran oturumun Anthropic/Claude değişkenleri temizlenir.
    for (const k of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN$)/.test(k)) delete env[k];
    if (claude) {
      const mode = process.env.FAKE_OS_CLAUDE_ENV;
      env.CLAUDE_CODE_OAUTH_TOKEN = mode === 'real' ? 'not-a-placeholder' : 'openshell:resolve:env:v1fake_CLAUDE_CODE_OAUTH_TOKEN';
      if (mode === 'apikey') env.ANTHROPIC_API_KEY = 'fake';
      if (mode === 'baseurl') env.ANTHROPIC_BASE_URL = 'https://example.invalid';
      if (mode === 'bedrock') env.CLAUDE_CODE_USE_BEDROCK = '1';
    }
    // Denetim servisinin taklidi: FAKE_OS_RECORD_DIR verilmişse ve sandbox'ın politikasında denetim girdisi varsa, aday
    // başlatılırken o sandbox'ın kayıt dosyası yazılır (gerçekte servis yazar). FAKE_OS_RECORD: ok (varsayılan: bir model
    // isteği ve yanıtı, bir reddedilen istek), unanswered (yanıt satırı yok), dropped (ayrıca işaret dosyası), by-name
    // (dosya adı sandbox kimliğinden türemez), none (dosya yok).
    const recDir = process.env.FAKE_OS_RECORD_DIR;
    if (recDir && m.policy.network_middlewares && (cmd.includes(osb.IMAGE_START) || cmd.includes(osb.IMAGE_CLAUDE_START))) {
      const mode = process.env.FAKE_OS_RECORD || 'ok';
      const cfg = Object.values(m.policy.network_middlewares)[0].config;
      const route = cfg.routes.find(r => r.kind === 'model').id;
      const line = o => JSON.stringify({ t: new Date().toISOString(), sandbox: m.name, ...o }) + '\n';
      let text = line({ kind: 'request', request_id: 'r1', route, decision: 'allow' });
      if (mode !== 'unanswered') text += line({ kind: 'response', request_id: 'r1', route, end: 'complete', complete_body: true, fields: { models: ['gpt-fake'], complete: true, usage: { input_tokens: 10, output_tokens: 5 } } });
      text += line({ kind: 'request', request_id: 'r2', decision: 'deny', reason: 'route_not_allowed' });
      if (mode !== 'none') fs.writeFileSync(path.join(recDir, (mode === 'by-name' ? 'x-' : '') + m.id + '.jsonl'), text, { mode: 0o600 });
      if (mode === 'dropped') fs.writeFileSync(path.join(recDir, m.id + '.dropped'), line({ kind: 'dropped', what: 'response' }), { mode: 0o600 });
    }
    const wd = flag(a, '--workdir');
    const cwd = wd ? mapper(name)(wd) : path.join(boxDir(name), 'sandbox');
    return runSpec(resolve(cmd, name, env), cwd, env);
  }
  if (sub === 'delete') {
    for (const n of a.slice(1)) {
      const m = meta(n);
      if (m && (process.env.FAKE_OS_DELETE === 'fail' || (process.env.FAKE_OS_DELETE === 'fail-candidate' && m.provider))) {
        fs.writeFileSync(path.join(boxDir(n), 'meta.json'), JSON.stringify({ ...m, deleteRequested: true }));
        die('delete failed');
      }
      rmBox(boxDir(n));
      fs.writeFileSync(deletedLog(), JSON.stringify([...deletedNames(), n]));
    }
    out('Deleted\n');
    return 0;
  }
  if (sub === 'list') {
    const sel = flag(a, '--selector');
    if (process.env.FAKE_OS_LIST === 'fail') die('list failed');
    const dir = path.join(ROOT, 'boxes');
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => { const m = meta(n); return m && (sel === undefined || m.label === sel); }) : [];
    // FAKE_OS_LIST=stale: silinmiş adlar listede kalır (doğrulanamayan silme).
    if (process.env.FAKE_OS_LIST === 'stale' && sel === undefined) names.push(...deletedNames());
    out(names.map(n => n + '\n').join(''));
    return 0;
  }
  die('fake: unsupported sandbox command ' + sub);
}

function openshell(a) {
  if (a[0] === '--version') { out('openshell 0.1.10\n'); return 0; }
  if (a[0] === 'gateway' && a[1] === 'info') { out('Gateway Info\n\n  Compute drivers:\n    vm\n      Driver name: openshell-driver-vm\n      Driver version: 0.1.10\n'); return 0; }
  if (a[0] === 'provider' && a[1] === 'get' && isClaudeProvider(a[2])) { out('Provider:\n\n  Name: ' + a[2] + '\n  Type: claude-eval\n  Credential keys: CLAUDE_CODE_OAUTH_TOKEN\n'); return 0; }
  if (a[0] === 'provider' && a[1] === 'get') { out('Provider:\n\n  Name: ' + a[2] + '\n  Type: codex-eval\n  Credential keys: CODEX_AUTH_ACCESS_TOKEN, CODEX_AUTH_ACCOUNT_ID\n'); return 0; }
  if (a[0] === 'profile' && a[1] === 'export' && isClaudeProvider(a[2])) { out(JSON.stringify({ id: a[2], resource_version: Date.now(), endpoints: [{ host: 'api.anthropic.com', port: 443 }], binaries: [osb.IMAGE_CLAUDE] })); return 0; }
  if (a[0] === 'profile' && a[1] === 'export') { out(JSON.stringify({ id: a[2], resource_version: Date.now(), endpoints: [{ host: 'chatgpt.com', port: 443 }], binaries: [osb.IMAGE_CODEX] })); return 0; }
  if (a[0] === 'sandbox') return sandbox(a.slice(1));
  die('fake: unsupported openshell command');
}

process.exit(argv[0] === 'openshell' ? openshell(argv.slice(1)) : hostTool(argv));
