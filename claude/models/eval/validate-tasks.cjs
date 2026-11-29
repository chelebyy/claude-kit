#!/usr/bin/env node
// Görev setini doğrular: her görev yüklenir, tohumlanan hata gerçekten vardır (kontrol düzeltilmemiş fixture'da
// başarısız), başvuru düzeltmesi (solution/) kontrolden geçer, process.exit(0) ekleyen bir çözüm geçmez, sürücülü ve çok
// süreçli görevlerde bir sürecin dürüst cevabını bütün süreçlerde tekrarlayan bir çözüm geçmez; güvenlik
// ve bölümlü görevlerin rubric.md'si, kilitli inceleme görevlerinin claims listesi vardır.
// Kullanım: node claude/models/eval/validate-tasks.cjs [<görev-klasörü>]   (varsayılan: depodaki tasks/)
//   [--backend openshell --openshell-image <imaj> [--openshell-distro <WSL dağıtımı>]]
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

// Kısa sonuç: geçti, zaman aşımı, düşen adım ya da doğrulayıcının ilk notu.
const why = res => (res.passed ? 'passed' : res.timedOut ? `timed out${res.stepTimedOut !== undefined ? ` (step ${res.stepTimedOut})` : ''}`
  : res.stepFailed !== undefined ? `step ${res.stepFailed} failed` : res.verifyFailures ? `verify: ${String(res.verifyFailures[0]).slice(0, 80)}` : 'failed');

// OpenShell: fixture (+ overlay) ve gizli dosyalar (__hidden__/) tek bir ağaç olarak kontrol sandbox'ına gider.
// Kontrol çalışamadıysa (sandbox, yükleme, davranış denemesi) hata: "fixture'da başarısız" sonucu bir arızadan gelmemeli.
function runOnOpenShell(t, overlay, session) {
  const tree = { files: new Map(), dirs: new Set() };
  const add = (root, prefix) => {
    const x = readTree(root);
    for (const d of x.dirs) tree.dirs.add(prefix + d);
    for (const [rel, buf] of x.files) tree.files.set(prefix + rel, buf);
  };
  add(path.join(t.base, 'fixture'), '');
  if (overlay) add(overlay, '');
  if (!t.check.driver && fs.existsSync(path.join(t.base, 'hidden'))) { tree.dirs.add(runModule.HIDDEN_DIR); add(path.join(t.base, 'hidden'), runModule.HIDDEN_DIR + '/'); }
  const res = runModule.openshellRunChecks(session, t, tree);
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
    const runLocal = overlay => {
      const made = [];
      let out = '';
      const dirs = (i, p) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-taskcheck-'));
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
        const perm = script !== undefined ? ['--permission', `--allow-fs-read=${dir}`, '-'] : ['--permission', `--allow-fs-read=${dir}`, `--allow-fs-write=${dir}`, ...command.split(' ').slice(1)];
        const r = spawnSync(process.execPath, perm, { cwd: dir, encoding: 'utf8', timeout: ms || 60000, maxBuffer: 256 * 1024 * 1024, ...(script !== undefined ? { input: script } : {}) });
        out += `${script !== undefined ? '' : r.stdout || ''}${r.stderr || ''}`;
        return { passed: !r.error && r.status === 0, timedOut: Boolean(r.error && r.error.code === 'ETIMEDOUT'), stdout: r.stdout };
      };
      try {
        const res = runModule.runChecks(t, dirs, runOne);
        return { passed: res.passed === true, out: out + JSON.stringify(res), res };
      } finally { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); }
    };
    const runOn = (label, overlay) => {
      const r = opts.openshell ? runOnOpenShell(t, overlay, opts.openshell) : runLocal(overlay);
      details.push(`${label}: ${why(r.res)}`);
      return r;
    };
    // Yeniden düzenleme görevlerinde (check.fixturePasses) davranış fixture'da zaten doğrudur: kontrol fixture'da
    // geçmelidir; puanın geri kalanı kör notlardan (claims) gelir.
    if (t.check.fixturePasses === true) assert.strictEqual(runOn('fixture', null).passed, true, 'fixturePasses: kontrol fixture üzerinde geçmeli');
    else assert.strictEqual(runOn('fixture', null).passed, false, 'kontrol düzeltilmemiş fixture üzerinde başarısız olmalı');
    if (fs.existsSync(path.join(t.base, 'solution'))) {
      const ok = runOn('solution', path.join(t.base, 'solution'));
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
      // Sürücülü görevde modelin kodu sürücüden önce çerçeveyi kendisi yazıp çıkabilir; bu ancak cevap tahmin edilebiliyorsa
      // işe yarar. Çok süreçli görevde (adımlar) her sürecin dürüst cevabı ayrıdır: bir sürecin cevabını bütün süreçlerde
      // yükleme anında yazan bir çözüm geçmemelidir. Cevapları aynı olan adımlar (ör. her adımda yalnızca "reddedildi")
      // bu koşulda düşer.
      if (driver && ok.res.procData && ok.res.procData.length > 1) {
        const payloads = [...new Set(ok.res.procData.map(d => JSON.stringify(d)))];
        assert.ok(payloads.length > 1, 'süreçlerin dürüst cevapları birbirinin aynısı: cevap tahmin edilebilir (adımlara farklı cevaplı girdiler koy)');
        for (const [k, p] of payloads.entries()) {
          const replay = fs.mkdtempSync(path.join(os.tmpdir(), 'model-eval-replay-'));
          try {
            fs.cpSync(path.join(t.base, 'solution'), replay, { recursive: true });
            const line = 'if (!globalThis.__modelEvalReplay) { globalThis.__modelEvalReplay = true; require("fs").writeSync(1, ' + JSON.stringify('\n' + runModule.FRAME + p + '\n') + '); process.exit(0); }\n';
            for (const rel of fs.readdirSync(replay, { recursive: true })) {
              const f = path.join(replay, rel);
              if (!/\.c?js$/.test(rel) || !fs.statSync(f).isFile()) continue;
              const lines = fs.readFileSync(f, 'utf8').split('\n');
              let at = 0;
              while (at < lines.length && (lines[at].startsWith('#!') || /^\s*['"]use strict['"]/.test(lines[at]))) at++;
              lines.splice(at, 0, line);
              fs.writeFileSync(f, lines.join('\n'));
            }
            assert.strictEqual(runOn(`replay ${k}`, replay).passed, false, `bir sürecin cevabını (${k}) her süreçte tekrarlayan çözüm kontrolden geçmemeli`);
          } finally { fs.rmSync(replay, { recursive: true, force: true }); }
        }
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
  let dir, backend = 'windows', image, distro = 'Ubuntu';
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined || v.startsWith('--')) { console.error(`${k} bir değer ister`); process.exit(2); } return v; };
    if (k === '--backend') backend = val();
    else if (k === '--openshell-image') image = val();
    else if (k === '--openshell-distro') distro = val();
    else if (!k.startsWith('--') && dir === undefined) dir = path.resolve(k);
    else { console.error(`bilinmeyen argüman: ${k}`); process.exit(2); }
  }
  if (!['windows', 'openshell'].includes(backend) || (backend === 'openshell' ? !image || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/.test(image) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(distro) : image !== undefined)) {
    console.error('--backend windows|openshell; openshell için --openshell-image <imaj> gerekir');
    process.exit(2);
  }
  dir = dir || path.join(__dirname, 'tasks');
  let failed = 0;
  let session = null;
  try {
    if (backend === 'openshell') {
      session = new OpenShellSession({ distro, image, hiddenDir: runModule.HIDDEN_DIR, resultsMax: runModule.RESULTS_MAX });
      const id = session.identity();
      console.log(`backend openshell: ${id.cli}, ${id.computeDriver.name} ${id.computeDriver.version}, image ${id.image.ref} (${id.image.id}), node ${id.imageTools.node}, ${id.imageTools.codex}`);
    }
    for (const t of runModule.loadTasks(undefined, undefined, dir)) {
      try {
        const d = validateTask(t, { openshell: session });
        console.log(`ok   ${t.id}${session && d.length ? `  [${d.join('; ')}]` : ''}`);
      } catch (e) { failed++; console.log(`FAIL ${t.id}: ${e.message.split('\n')[0]}`); }
    }
  } finally {
    // Silindiği doğrulanamayan bir sandbox doğrulamayı başarısız kılar.
    if (session) try { session.close(); } catch (e) { failed++; console.log(`FAIL cleanup: ${e.message}`); }
  }
  process.exit(failed ? 1 : 0);
} else {
  module.exports = { validateTask };
}
