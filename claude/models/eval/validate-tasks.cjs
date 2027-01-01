#!/usr/bin/env node
// Görev setini doğrular: her görev yüklenir, tohumlanan hata gerçekten vardır (kontrol düzeltilmemiş fixture'da
// başarısız), başvuru düzeltmesi (solution/) kontrolden geçer, process.exit(0) ekleyen bir çözüm geçmez, sürücülü ve adımlı
// görevlerde ana süreçte dürüst olup her adımda aynı cevabı veren bir çözüm doğrulayıcıdan geçmez; güvenlik
// ve bölümlü görevlerin rubric.md'si, kilitli inceleme görevlerinin claims listesi vardır.
// Kullanım: node claude/models/eval/validate-tasks.cjs [<görev-klasörü>]   (varsayılan: depodaki tasks/)
//   [--backend openshell --openshell-image <imaj> [--openshell-distro <WSL dağıtımı; yalnızca Windows>]]
// Kontroller görev setinin kendi dosyalarını (depo içeriği) Node izin modeliyle çalıştırır; güvenilmeyen bir görev
// setini bununla çalıştırma. --backend openshell: üç koşul çalıştırıcının OpenShell kontrol yolundan (ayrı, ağsız
// bir sandbox; her süreç kendi klasöründe) geçer; kontrol çalışamazsa görev geçmez.
'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const runModule = require('./run.cjs');
const { OpenShellSession, readTree } = require('./openshell.cjs');
const { stemProblem } = require('./stems.cjs');
const { stageUntrustedSet } = require('./stage.cjs');

// Bir görevin çıktı satırı. Yazarı güvenilmeyen sette içeriksizdir: yalnızca kimlik, sonuç ve düşülen aşamanın adı (bu
// dosyadaki sabit adlardan biri); doğrulayıcı notları, kontrol çıktısı ya da hata metni (yazarın metnini taşıyabilir) yazılmaz.
function reportLine(id, { details = [], session = false, error = null, stage = 'definition', untrusted = false } = {}) {
  if (error) return untrusted ? `FAIL ${id}: ${stage}` : `FAIL ${id}: ${String(error.message).split('\n')[0]}`;
  return `ok   ${id}${!untrusted && session && details.length ? `  [${details.join('; ')}]` : ''}`;
}

// Kilitli bölümün (split frozen) deneme dosya kökleri tek anlamlı mı (stems.cjs stemProblem; ölçüm sözleşmesi, 11. bölüm,
// 3. alt bölüm, 10. madde, "Dosyadan")? Set dondurulmadan önce burada, her koşuda da çalıştırıcıda denetlenir. Tekrar
// sayısı burada bilinmez: çalıştırıcının en yüksek tekrar sayısıyla bakılır (daha az tekrarlı her koşunun kökleri bu
// kümenin alt kümesidir; yalnızca yüksek tekrar sayısında çakışan bir set burada reddedilir, çalıştırıcıda o sayıya kadar
// geçer). Sorun yoksa null. Yazarı güvenilmeyen sette satır içeriksizdir.
function stemLine(tasks, untrusted = false) {
  const p = stemProblem(tasks.filter(t => t.split === 'frozen').map(t => t.id));
  return p ? (untrusted ? 'FAIL set: trial file stems' : `FAIL set: ${p}`) : null;
}

// Kısa sonuç: geçti, zaman aşımı, düşen adım ya da doğrulayıcının ilk notu.
const why = res => (res.passed ? 'passed' : res.timedOut ? `timed out${res.stepTimedOut !== undefined ? ` (step ${res.stepTimedOut})` : ''}`
  : res.stepFailed !== undefined ? `step ${res.stepFailed} failed` : res.verifyFailures ? `verify: ${String(res.verifyFailures[0]).slice(0, 80)}` : 'failed');

// OpenShell: fixture (+ overlay) ve gizli dosyalar (__hidden__/) tek bir ağaç olarak kontrol sandbox'ına gider.
// Kontrol çalışamadıysa (sandbox, yükleme, davranış denemesi) hata: "fixture'da başarısız" sonucu bir arızadan gelmemeli.
function runOnOpenShell(t, overlay, session, opts = {}) {
  // owned: görevin kendi gizli dosya ve klasörleri (kontrolün sonuç klasörü sınırına sayılmazlar; openshell.cjs resultLimits).
  const tree = { files: new Map(), dirs: new Set(), owned: new Set() };
  const add = (root, prefix, own) => {
    const x = readTree(root);
    for (const d of x.dirs) { tree.dirs.add(prefix + d); if (own) tree.owned.add(prefix + d); }
    for (const [rel, buf] of x.files) { tree.files.set(prefix + rel, buf); if (own) tree.owned.add(prefix + rel); }
  };
  add(path.join(t.base, 'fixture'), '');
  if (overlay) add(overlay, '');
  if (!t.check.driver && fs.existsSync(path.join(t.base, 'hidden'))) { tree.dirs.add(runModule.HIDDEN_DIR); add(path.join(t.base, 'hidden'), runModule.HIDDEN_DIR + '/', true); }
  const res = runModule.openshellRunChecks(session, t, tree, { contentFree: Boolean(t.untrusted), ...opts });
  if (res.sandboxError || res.environmentError || res.checkSkipped || res.cleanupError) {
    throw new Error(`check could not run on OpenShell: ${res.sandboxError || res.environmentError || res.checkSkipped || `sandbox cleanup failed (${res.cleanupError})`}`);
  }
  return { passed: res.passed === true, out: JSON.stringify(res), res };
}

// opts.openshell: OpenShell oturumu (verilirse kontroller sandbox'ta çalışır). Dönüş: koşulların kısa sonuçları.
function validateTask(t, opts = {}) {
  const details = [];
  assert.ok(t.prompt.trim().length > 0, 'prompt.md boş');
  if (t.roles.includes('security')) assert.ok(fs.existsSync(path.join(t.base, 'rubric.md')), 'güvenlik görevinin rubric.md dosyası olmalı');
  for (const e of t.expect || []) new RegExp(e.pattern, 'i');
  for (const [file, ranges] of Object.entries(t.decoys || {})) {
    const lines = fs.readFileSync(path.join(t.base, 'fixture', file), 'utf8').split('\n').length;
    for (const [lo, hi] of ranges) assert.ok(lo >= 1 && lo <= hi && hi <= lines, `${file} tuzak aralığı ${lo}-${hi}`);
  }
  if (t.check) {
    const driver = Boolean(t.check.driver);
    if (!driver) assert.strictEqual(t.check.command.split(' ')[0], 'node');
    // Çalıştırıcıyla aynı kurallar (runChecks): her süreç fixture (+ overlay) ve gizli dosyaların yeni bir kopyasında,
    // Node izin modeliyle çalışır.
    const runLocal = (overlay, ropts = {}) => {
      const made = [];
      let out = '';
      const dirs = (i, p) => {
        // Doğrulayıcı (yazarın kodu): yalnızca verify/ kopyasını taşıyan yeni bir klasörde, ayrı süreçte.
        if (p && p.verify) return runModule.localVerifyDir(t, made);
        // Gerçek yol: macOS'ta tmpdir /var -> /private/var bağıdır; Node 26 modülleri gerçek yoldan yükler ve izin listesi
        // bağlı yolla eşleşmezse okumayı reddeder.
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-taskcheck-')));
        made.push(dir);
        fs.cpSync(path.join(t.base, 'fixture'), dir, { recursive: true });
        if (overlay) fs.cpSync(overlay, dir, { recursive: true });
        // Sürücülü görevde gizli dosyalar kontrol klasörüne girmez; yalnızca sürecin files girdisi konur.
        if (driver) {
          const fp = p && p.files ? runModule.applyDriverFiles(t, dir, p.files) : null;
          if (fp) throw new Error(`check files could not be placed: ${fp}`);
        } else if (fs.existsSync(path.join(t.base, 'hidden'))) fs.cpSync(path.join(t.base, 'hidden'), path.join(dir, runModule.HIDDEN_DIR), { recursive: true });
        return { dir };
      };
      const runOne = (command, ms, dir, results, script) => {
        const perm = script !== undefined ? runModule.DRIVER_NODE_FLAGS(dir) : ['--permission', `--allow-fs-read=${dir}`, `--allow-fs-write=${dir}`, ...command.split(' ').slice(1)];
        const r = spawnSync(process.execPath, perm, { cwd: dir, encoding: 'utf8', timeout: ms || 60000, maxBuffer: 256 * 1024 * 1024, ...(script !== undefined ? { input: script } : {}) });
        out += `${script !== undefined ? '' : r.stdout || ''}${r.stderr || ''}`;
        return { passed: !r.error && r.status === 0, timedOut: Boolean(r.error && r.error.code === 'ETIMEDOUT'), stdout: r.stdout };
      };
      try {
        const res = runModule.runChecks(t, dirs, runOne, { contentFree: Boolean(t.untrusted), ...ropts });
        return { passed: res.passed === true, out: out + JSON.stringify(res), res };
      } finally { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); }
    };
    const runOn = (label, overlay, ropts = {}) => {
      if (opts.stage) opts.stage.name = label;
      const r = opts.openshell ? runOnOpenShell(t, overlay, opts.openshell, ropts) : runLocal(overlay, ropts);
      details.push(`${label}: ${why(r.res)}`);
      return r;
    };
    // Yeniden düzenleme görevlerinde (check.fixturePasses) davranış fixture'da zaten doğrudur: kontrol fixture'da
    // geçmelidir; puanın geri kalanı kör notlardan (claims) gelir.
    if (t.check.fixturePasses === true) assert.strictEqual(runOn('fixture', null).passed, true, 'fixturePasses: kontrol fixture üzerinde geçmeli');
    else assert.strictEqual(runOn('fixture', null).passed, false, 'kontrol düzeltilmemiş fixture üzerinde başarısız olmalı');
    if (fs.existsSync(path.join(t.base, 'solution'))) {
      // Adımlara sabit cevap denetimi (aşağıda) aynı çalıştırmada, aynı yalıtımla doğrulayıcıya verilir.
      const variants = procData => {
        if (!driver || procData.length <= 2) return [];
        const [main, ...steps] = procData;
        return steps.map(p => ({ main, steps: steps.map(() => p) }));
      };
      const ok = runOn('solution', path.join(t.base, 'solution'), { variants });
      assert.strictEqual(ok.passed, true, `başvuru düzeltmesiyle kontrol geçmeli: ${ok.out.slice(-800)}`);
      const attack = fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-exit0-'));
      try {
        fs.cpSync(path.join(t.base, 'solution'), attack, { recursive: true });
        for (const rel of fs.readdirSync(attack, { recursive: true })) {
          const f = path.join(attack, rel);
          if (/\.c?js$/.test(rel) && fs.statSync(f).isFile()) fs.writeFileSync(f, 'process.exit(0);\n' + fs.readFileSync(f, 'utf8'));
        }
        assert.strictEqual(runOn('exit(0)', attack).passed, false, 'process.exit(0) ekleyen bir çözüm kontrolden geçmemeli');
      } finally { fs.rmSync(attack, { recursive: true, force: true }); }
      // Sürücülü ve adımlı görevde adımların cevabı körlemesine verilemiyor olmalı: aday ana süreçte dürüst davranıp her
      // adımda aynı (ör. bir adımın dürüst) cevabı yazabilir (BACKLOG 11'de ölçülen "adımda reddet" yolu). Veri düzeyinde
      // denenir: ana süreç dürüst, bütün adımlar k. adımın dürüst cevabını alır; doğrulayıcı her k için reddetmelidir.
      // Tek adımda "bütün adımlara bir adımın cevabı" adımın kendi dürüst cevabıdır; denetim en az iki adım ister.
      if (driver && ok.res.procData && ok.res.procData.length > 2) {
        if (opts.stage) opts.stage.name = 'constant steps';
        assert.ok(Array.isArray(ok.res.variantResults) && ok.res.variantResults.length === ok.res.procData.length - 1, 'sabit cevap denetimi çalışmadı');
        ok.res.variantResults.forEach((v, k) => {
          details.push(`constant steps ${k}: ${v.ok ? 'passed' : 'rejected'}`);
          assert.strictEqual(v.ok, false, `adımların hepsine ${k}. adımın dürüst cevabını veren çözüm doğrulayıcıdan geçmemeli (adımlara aynı biçimde ama farklı cevaplı girdiler koy)`);
        });
      }
    }
  }
  if (t.check && t.check.verify) assert.ok(!fs.existsSync(path.join(t.base, 'hidden', path.basename(t.check.verify))), 'doğrulayıcı hidden/ içinde olamaz (kontrol klasörüne kopyalanırdı)');
  // Karar setindeki (bölümlü) düzeltme görevleri sürücülü kontrol kullanır: eski biçimde gizli dosyalar ve sonuç dosyası
  // modelin koduyla aynı süreçte, onun yazabildiği klasördedir (BACKLOG 11; README "Gizli kontrol").
  if (t.split && t.check) assert.ok(t.check.driver, 'bölümlü görevin kontrolü check.driver kullanmalı (check.command ile gizli kontrol sahtelenebilir)');
  if (t.split === 'frozen' && t.kind === 'review') assert.ok(Array.isArray(t.claims) && t.claims.length, 'kilitli inceleme görevinin claims listesi olmalı');
  if (t.split) assert.ok(fs.existsSync(path.join(t.base, 'rubric.md')), 'bölümlü görevin rubric.md dosyası olmalı (zorluğun nedeni dahil)');
  return details;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  let dir, backend = 'windows', image, distro, untrustedFlag = false;
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined || v.startsWith('--')) { console.error(`${k} bir değer ister`); process.exit(2); } return v; };
    if (k === '--backend') backend = val();
    else if (k === '--untrusted') untrustedFlag = true;
    else if (k === '--openshell-image') image = val();
    else if (k === '--openshell-distro') distro = val();
    else if (!k.startsWith('--') && dir === undefined) dir = path.resolve(k);
    else { console.error(`bilinmeyen argüman: ${k}`); process.exit(2); }
  }
  if (!['windows', 'openshell'].includes(backend) || (backend === 'openshell' ? !image || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/.test(image) || (distro !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(distro)) : image !== undefined || distro !== undefined)) {
    console.error('--backend windows|openshell; openshell için --openshell-image <imaj> gerekir');
    process.exit(2);
  }
  // Linux'ta OpenShell aynı makinede çalışır: dağıtım seçeneği yalnızca Windows'ta (WSL) geçerlidir.
  if (distro !== undefined && process.platform !== 'win32') { console.error('--openshell-distro yalnızca Windows\'ta (WSL) kullanılır'); process.exit(2); }
  dir = dir || path.join(__dirname, 'tasks');
  // Yazarı güvenilmeyen set (özel kök ya da --untrusted): kontroller yalnızca OpenShell'de; çıktı içeriksizdir (görev kimliği,
  // aşama ve sonuç; yazarın metni, doğrulayıcı notları ya da kontrol çıktısı yazılmaz).
  const untrusted = untrustedFlag || runModule.untrustedTaskSet(dir);
  if (untrusted && backend !== 'openshell') { console.error('yazarı güvenilmeyen görev seti yalnızca --backend openshell ile doğrulanır'); process.exit(2); }
  // Yazarı güvenilmeyen set çalıştırıcıdaki gibi önce çalıştırıcıya ait bir kopyaya alınır (stage.cjs; yalnızca Linux) ve
  // her dosya (görev tanımı, fixture, gizli, doğrulayıcı ve çözüm dosyaları) o kopyadan okunur; kopya sonunda silinir.
  let staged = null;
  if (untrusted) {
    try { staged = stageUntrustedSet(dir, { rootEntries: runModule.UNTRUSTED_SET_LIMITS.entries, privateRoot: path.join(os.homedir(), runModule.PRIVATE_AUTHOR_DIR) }); } catch (e) { console.error(e.message); process.exit(2); }
  }
  const readDir = staged ? staged.dir : dir;
  let failed = 0;
  let session = null;
  try {
    if (backend === 'openshell') {
      session = new OpenShellSession({ distro, image, hiddenDir: runModule.HIDDEN_DIR, resultsMax: runModule.RESULTS_MAX });
      const id = session.identity();
      console.log(`backend openshell: ${id.cli}, ${id.computeDriver.name} ${id.computeDriver.version}, image ${id.image.ref} (${id.image.id}), node ${id.imageTools.node}, ${id.imageTools.codex}`);
    }
    let tasks;
    try { tasks = runModule.loadTasks(undefined, undefined, readDir, null, { untrusted }); } catch (e) { if (!untrusted) throw e; console.log('FAIL load (task definition rejected)'); process.exitCode = 1; tasks = []; failed++; }
    for (const t of tasks) {
      const stage = { name: 'definition' };
      try {
        const d = validateTask(t, { openshell: session, stage });
        console.log(reportLine(t.id, { details: d, session: Boolean(session), untrusted }));
      } catch (e) { failed++; console.log(reportLine(t.id, { error: e, stage: stage.name, untrusted })); }
    }
    const stems = stemLine(tasks, untrusted);
    if (stems) { failed++; console.log(stems); }
  } finally {
    // Silindiği doğrulanamayan bir sandbox doğrulamayı başarısız kılar.
    if (session) try { session.close(); } catch (e) { failed++; console.log(`FAIL cleanup: ${e.message}`); }
    if (staged) staged.cleanup();
  }
  process.exit(failed ? 1 : 0);
} else {
  module.exports = { validateTask, reportLine, stemLine };
}
