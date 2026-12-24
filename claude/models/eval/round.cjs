#!/usr/bin/env node
// Ölçüm turu: bir koşu listesini (manifest) tek komutla, sırayla çalıştırır ve kesilince kaldığı yerden sürdürür.
// Kullanım:
//   node claude/models/eval/round.cjs --manifest <tur.json> [--dry-run] [--resume-provider <codex|claude>]...
//
// Bu betik deneme çalıştırmaz ve sonuç yazmaz: her koşu için run.cjs'i ayrı bir süreç olarak başlatır. Ölçüm kuralları
// (zaman aşımı, "ölçülmedi" hakkı, güvenlik rolü sınırı, ortam ve görev sürümü denetimi, yerel yolların gizlenmesi,
// sonuç klasörü kilidi) run.cjs'tedir ve burada yinelenmez. Bu betiğin yaptıkları:
// - Günü sabitler: tur ilk başladığı günün adını taşıyan sonuç klasörlerine yazar (run.cjs --date). Böylece başka bir
//   gün süren tur aynı klasörlere devam eder; ölçülmüş denemeler yeniden çalışmaz.
// - Kota koruması: run.cjs --stop-on-unmeasured ile çalışır. Bir deneme "ölçülmedi" bitince o koşu durur; aynı
//   sağlayıcının (codex ya da claude) kalan koşuları başlatılmaz, öteki sağlayıcının koşuları sürer. Durmuş sağlayıcı,
//   neden okunup giderildikten sonra (kullanım sınırı için: sınırın kalktığı aday ortamının dışından doğrulandıktan
//   sonra) --resume-provider ile açılır. Karar çıktıdaki metne bakmaz ve hiçbir denemeye hak kazandırmaz.
// - Eski sonucu yeniden kullanma: "reuse" verilen koşu çalıştırılmaz. Gösterilen sonuç klasörü ancak bugünkü ortamla
//   (run.cjs --plan) aynıysa, planlanan her denemeyi ölçülmüş olarak taşıyorsa ve model, efor, katman, bölüm, tekrar
//   ve görev sürümleri tutuyorsa kabul edilir. Klasör kopyalanmaz ve değiştirilmez.
// - Tur günlüğü: <sonuç kökü>/round-<ad>.jsonl (yalnızca eklenir): başlangıç, her koşunun başı ve sonu, durmalar.
//   Manifest tur başladıktan sonra değişirse tur durur (plan, ilk denemeden önce sabittir).
// Ayrıntılar: claude/models/README.md, "Ölçüm turu"
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const run = require('./run.cjs');

const RUN = path.join(__dirname, 'run.cjs');
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PROVIDERS = ['codex', 'claude'];
const STOPPED_EXIT = run.STOPPED_EXIT;
// Okunan dosyaların üst sınırları: manifest küçük bir ayar dosyasıdır; özet (summary.json) aday metni taşır.
const MANIFEST_MAX = 1024 * 1024;
const SUMMARY_MAX = 256 * 1024 * 1024;
const PLAN_MAX = 64 * 1024 * 1024;

// Yalnızca round.test.cjs içindir (süreç içi nesne; ortam değişkeni ya da manifest alanıyla verilemez):
// runner: run.cjs yerine başlatılacak betik (sahte araçlarla gerçek run.cjs'i çalıştırır); today: günün tarihi.
const testHooks = {};
const today = () => testHooks.today || new Date().toISOString().slice(0, 10);

// Manifest alanları. Tur düzeyi: bütün koşularda ortak. Koşu düzeyi: modele özgü.
const ROUND_KEYS = ['name', 'tasks', 'results', 'split', 'repeats', 'backend', 'untrusted', 'openshellImage', 'openshellDistro', 'runs'];
const RUN_KEYS = ['model', 'effort', 'tier', 'cyber', 'task', 'openshellProvider', 'openshellCodexHome', 'codexWindowsSandbox', 'codexAuthStore', 'reuse'];
const RUN_FLAGS = { tier: '--tier', cyber: '--cyber-access-program', task: '--task', openshellProvider: '--openshell-provider',
  openshellCodexHome: '--openshell-codex-home', codexWindowsSandbox: '--codex-windows-sandbox', codexAuthStore: '--codex-auth-store' };

const isObject = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v, what) => { if (typeof v !== 'string' || !v || v.startsWith('-') || /[\0\r\n]/.test(v)) throw new Error(`${what}: boş olmayan, '-' ile başlamayan tek satırlık bir metin olmalı`); return v; };

function parseArgs(argv) {
  const a = { dryRun: false, resume: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--dry-run') a.dryRun = true;
    else if (k === '--manifest') a.manifest = argv[++i];
    else if (k === '--resume-provider') {
      const v = argv[++i];
      if (!PROVIDERS.includes(v)) throw new Error('--resume-provider: codex|claude');
      if (!a.resume.includes(v)) a.resume.push(v);
    } else throw new Error(`bilinmeyen argüman: ${k}`);
  }
  if (typeof a.manifest !== 'string' || !a.manifest) throw new Error('--manifest <tur.json> gerekir');
  return a;
}

function readCapped(file, max, what) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error(`${what}: normal bir dosya değil`);
  if (st.size > max) throw new Error(`${what}: çok büyük (${st.size} bayt)`);
  return fs.readFileSync(file);
}

// Manifesti okur ve doğrular; her koşunun run.cjs argümanlarını kurar. Hiçbir koşu başlamadan önce bütün koşular
// run.cjs'in kendi argüman denetiminden (parseArgs) geçer: bozuk bir koşu, öncekiler kota harcadıktan sonra değil,
// en başta durdurur.
function loadManifest(file) {
  const raw = readCapped(file, MANIFEST_MAX, 'manifest');
  let m;
  try { m = JSON.parse(raw.toString('utf8')); } catch (e) { throw new Error(`manifest JSON olarak okunamadı (${e.message})`); }
  if (!isObject(m)) throw new Error('manifest bir JSON nesnesi olmalı');
  for (const k of Object.keys(m)) if (!ROUND_KEYS.includes(k)) throw new Error(`manifest: bilinmeyen alan "${k}"`);
  if (typeof m.name !== 'string' || !NAME_RE.test(m.name)) throw new Error('manifest.name: küçük harf, rakam ve . _ - içeren bir ad olmalı');
  const common = ['--tasks', str(m.tasks, 'manifest.tasks'), '--results', str(m.results, 'manifest.results')];
  if (m.split !== undefined) common.push('--split', str(m.split, 'manifest.split'));
  if (m.repeats !== undefined) {
    if (!Number.isInteger(m.repeats)) throw new Error('manifest.repeats: tam sayı olmalı');
    common.push('--repeats', String(m.repeats));
  }
  if (m.backend !== undefined) common.push('--backend', str(m.backend, 'manifest.backend'));
  if (m.openshellImage !== undefined) common.push('--openshell-image', str(m.openshellImage, 'manifest.openshellImage'));
  if (m.openshellDistro !== undefined) common.push('--openshell-distro', str(m.openshellDistro, 'manifest.openshellDistro'));
  if (m.untrusted !== undefined) {
    if (typeof m.untrusted !== 'boolean') throw new Error('manifest.untrusted: true ya da false olmalı');
    if (m.untrusted) common.push('--untrusted');
  }
  if (!Array.isArray(m.runs) || !m.runs.length) throw new Error('manifest.runs: en az bir koşu olmalı');
  if (m.runs.length > 64) throw new Error('manifest.runs: en çok 64 koşu');
  const runs = m.runs.map((r, i) => {
    const at = `manifest.runs[${i}]`;
    if (!isObject(r)) throw new Error(`${at}: bir JSON nesnesi olmalı`);
    for (const k of Object.keys(r)) if (!RUN_KEYS.includes(k)) throw new Error(`${at}: bilinmeyen alan "${k}"`);
    const argv = ['--model', str(r.model, `${at}.model`), '--effort', str(r.effort, `${at}.effort`)];
    for (const [k, flag] of Object.entries(RUN_FLAGS)) if (r[k] !== undefined) argv.push(flag, str(r[k], `${at}.${k}`));
    argv.push(...common);
    let parsed;
    try { parsed = run.parseArgs(argv); } catch (e) { throw new Error(`${at}: ${e.message}`); }
    const reuse = r.reuse === undefined ? null : path.resolve(path.dirname(file), str(r.reuse, `${at}.reuse`));
    return { index: i, argv, parsed, provider: parsed.provider, model: parsed.model, effort: parsed.effort, reuse };
  });
  const results = runs[0].parsed.resultsDir;
  // Tur günlüğü ve kilit sonuç köküne yazılır: kökün yeri run.cjs'in kuralıyla, hiçbir şey yazılmadan önce denetlenir
  // (görev setinin kendisi ya da bir görev klasörünün içi olamaz; yoksa günlük görev setinin içerik özetini değiştirirdi).
  run.resultsLayout(runs[0].parsed.tasksDir, results);
  return { name: m.name, results, runs, digest: crypto.createHash('sha256').update(raw).digest('hex') };
}

// Tur günlüğü: yalnızca eklenir. Durum (sabit gün, manifest özeti, durmuş sağlayıcılar) bu dosyadan okunur.
const logFile = m => path.join(m.results, `round-${m.name}.jsonl`);
function readLog(m) {
  let text;
  try { text = fs.readFileSync(logFile(m), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return text.split('\n').filter(Boolean).map((line, i) => {
    try { const o = JSON.parse(line); if (isObject(o)) return o; } catch {}
    throw new Error(`${path.basename(logFile(m))}: ${i + 1}. satır okunamadı; tur günlüğü elle değiştirilmiş olabilir`);
  });
}
const appendLog = (m, entry) => fs.appendFileSync(logFile(m), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');

// Durmuş sağlayıcılar: son olayı "provider-stopped" olanlar ("provider-resumed" onu kaldırır).
function stoppedProviders(events) {
  const state = {};
  for (const e of events) {
    if (e.event === 'provider-stopped' && PROVIDERS.includes(e.provider)) state[e.provider] = e;
    if (e.event === 'provider-resumed' && PROVIDERS.includes(e.provider)) delete state[e.provider];
  }
  return state;
}

// Aynı turda aynı anda tek süreç (iki süreç aynı koşuyu başlatmasın). Süreç öldürülürse kilit kalır: başka bir tur
// süreci olmadığından emin olunca elle silinir.
function acquireLock(m) {
  const f = path.join(m.results, `round-${m.name}.lock`);
  try { fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' }); } catch (e) {
    if (e.code === 'EEXIST') throw new Error(`round-${m.name}: başka bir tur süreci çalışıyor ya da yarım kaldı (${path.basename(f)}); başka süreç olmadığından eminsen dosyayı sil`);
    throw e;
  }
  return () => fs.rmSync(f, { force: true });
}

// run.cjs'i ayrı bir süreç olarak başlatır (kabuk yok; argümanlar dizi olarak verilir). capture: stdout okunur
// (--plan çıktısı); yoksa stdout atılır (run.cjs bütün özeti oraya yazar; özet zaten sonuç klasöründedir).
function runChild(argv, { capture = false } = {}) {
  const script = testHooks.runner || RUN;
  return spawnSync(process.execPath, [script, ...argv], { stdio: ['ignore', capture ? 'pipe' : 'ignore', 'inherit'],
    ...(capture ? { encoding: 'utf8', maxBuffer: PLAN_MAX } : {}) });
}

function readSummary(dir) {
  const f = path.join(dir, 'summary.json');
  let s, text;
  try { text = readCapped(f, SUMMARY_MAX, 'summary.json').toString('utf8'); } catch (e) { return { error: `summary.json okunamadı (${e.code || e.message})` }; }
  // JSON hatasının metni dosyadan bir parça taşır; günlüğe ve rapora girmesin.
  try { s = JSON.parse(text); } catch { return { error: 'summary.json geçerli JSON değil' }; }
  if (!isObject(s) || !Array.isArray(s.tasks) || !s.tasks.every(isObject)) return { error: 'summary.json beklenen biçimde değil' };
  return { summary: s };
}

const attemptKey = r => `${r.id}#${r.run || 1}`;
const counts = s => ({ passed: s.tasks.filter(r => r.pass === true).length, failed: s.tasks.filter(r => r.pass === false).length,
  notMeasured: s.tasks.filter(r => r.pass !== true && r.pass !== false).length, total: s.total });

// Karşılaştırmada farklı olabilen iki ortam alanı (README "OpenShell arka ucu"): çalıştırıcının commit'i (kod özeti
// aynıyken) ve hesap izi. Kod özeti farklıysa environmentDiff runner.digest'i de döndürür; o kabul edilmez.
const REUSE_MAY_DIFFER = new Set(['runner.commit', 'openshell.account']);

// Eski bir sonuç klasörü bu koşunun yerine geçebilir mi? Geçemiyorsa nedeni döner. stored: klasörün summary.json'u;
// plan: aynı argümanlarla bugün alınan run.cjs --plan çıktısı.
function reuseProblem(stored, plan) {
  const same = (a, b) => (a === undefined ? null : a) === (b === undefined ? null : b);
  for (const [k, pk] of [['model', 'model'], ['effort', 'effort'], ['tier', 'tier'], ['cyberAccessProgram', 'cyberAccessProgram'], ['split', 'split']]) {
    if (!same(stored[k], plan[pk])) return `${k} farklı (kayıtlı ${JSON.stringify(stored[k] === undefined ? null : stored[k])}, istenen ${JSON.stringify(plan[pk] === undefined ? null : plan[pk])})`;
  }
  if ((stored.repeats === undefined ? 1 : stored.repeats) !== plan.repeats) return `tekrar sayısı farklı (kayıtlı ${stored.repeats === undefined ? 1 : stored.repeats}, istenen ${plan.repeats})`;
  if (!isObject(stored.environment)) return 'kayıtlı sonuçta ortam bilgisi (environment) yok';
  const diff = run.environmentDiff(stored.environment, plan.environment).filter(k => !REUSE_MAY_DIFFER.has(k));
  if (diff.length) return `ortam farklı: ${diff.join(', ')}`;
  const want = new Set(plan.attempts);
  const measured = new Set(stored.tasks.filter(r => r.pass === true || r.pass === false).map(attemptKey));
  const missing = [...want].filter(k => !measured.has(k));
  if (missing.length) return `ölçülmemiş ya da eksik deneme: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` (+${missing.length - 5})` : ''}`;
  const extra = stored.tasks.map(attemptKey).filter(k => !want.has(k));
  if (extra.length) return `planda olmayan deneme: ${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ` (+${extra.length - 5})` : ''}`;
  const tv = isObject(stored.taskVersions) ? stored.taskVersions : {};
  for (const [id, v] of Object.entries(plan.taskVersions || {})) {
    const o = tv[id];
    if (!o || !same(o.version, v.version) || !same(o.split, v.split)) return `${id}: görev sürümü ya da bölümü farklı`;
  }
  return null;
}

function checkReuse(entry) {
  const got = readSummary(entry.reuse);
  if (got.error) return { problem: got.error };
  const r = runChild([...entry.argv, '--plan'], { capture: true });
  if (r.error || r.status !== 0) return { problem: `bugünkü ortam okunamadı (run.cjs --plan, çıkış ${r.error ? r.error.code || r.error.message : r.status})` };
  let plan;
  try { plan = JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { plan = null; }
  if (!isObject(plan) || plan.plan !== true || !isObject(plan.environment) || !Array.isArray(plan.attempts)) return { problem: 'run.cjs --plan çıktısı okunamadı' };
  const problem = reuseProblem(got.summary, plan);
  return problem ? { problem } : { counts: counts(got.summary), differs: run.environmentDiff(got.summary.environment, plan.environment) };
}

function main(argv) {
  const a = parseArgs(argv);
  const m = loadManifest(path.resolve(a.manifest));
  // Aynı sonuç klasörüne yazacak iki koşu olamaz (klasör adı model, efor, cyber programı, bölüm ve arka uçtan gelir).
  const seen = new Map();
  for (const e of m.runs) {
    const key = run.resultDirName(e.parsed, '');
    if (seen.has(key)) throw new Error(`manifest.runs[${e.index}]: runs[${seen.get(key)}] ile aynı sonuç klasörüne yazardı (aynı model, efor, program ve bölüm)`);
    seen.set(key, e.index);
  }
  if (a.dryRun) {
    const date = today();
    const plan = m.runs.map(e => ({ index: e.index, model: e.model, effort: e.effort, provider: e.provider,
      ...(e.reuse ? { reuse: e.reuse } : { dir: run.resultDirName(e.parsed, date), argv: ['node', RUN, ...e.argv, '--date', date, '--stop-on-unmeasured'] }) }));
    console.log(JSON.stringify({ round: m.name, dryRun: true, runs: plan }, null, 2));
    return 0;
  }
  fs.mkdirSync(m.results, { recursive: true });
  const release = acquireLock(m);
  try {
    let events = readLog(m);
    const first = events.find(e => e.event === 'round-start');
    if (first && first.manifest !== m.digest) throw new Error(`round-${m.name}: manifest tur başladıktan sonra değişmiş; plan ilk denemeden önce sabittir. Eski manifesti geri koy ya da yeni bir tur adı ver`);
    if (first) run.checkDate(first.date);
    const date = first ? first.date : today();
    if (!first) appendLog(m, { event: 'round-start', round: m.name, manifest: m.digest, date, runs: m.runs.length });
    for (const p of a.resume) {
      if (stoppedProviders(events)[p]) appendLog(m, { event: 'provider-resumed', provider: p });
    }
    events = readLog(m);
    const stopped = stoppedProviders(events);
    const report = [];
    let failed = null;
    for (const e of m.runs) {
      const base = { index: e.index, model: e.model, effort: e.effort, provider: e.provider };
      if (e.reuse) {
        const c = checkReuse(e);
        if (c.problem) {
          appendLog(m, { event: 'reuse-refused', ...base, problem: c.problem });
          report.push({ ...base, status: 'reuse-refused', problem: c.problem });
          failed = `runs[${e.index}] (${e.model}): eski sonuç yeniden kullanılamaz: ${c.problem}`;
          break;
        }
        appendLog(m, { event: 'reuse', ...base, dir: path.basename(e.reuse), differs: c.differs, ...c.counts });
        report.push({ ...base, status: 'reused', dir: e.reuse, differs: c.differs, ...c.counts });
        continue;
      }
      if (stopped[e.provider]) {
        report.push({ ...base, status: 'waiting', reason: `${e.provider} durdu (runs[${stopped[e.provider].index}]); neden giderilince --resume-provider ${e.provider}` });
        continue;
      }
      const dir = path.join(m.results, run.resultDirName(e.parsed, date));
      appendLog(m, { event: 'run-start', ...base, dir: path.basename(dir) });
      const r = runChild([...e.argv, '--date', date, '--stop-on-unmeasured']);
      const code = r.error ? null : r.status;
      const got = readSummary(dir);
      const c = got.summary ? counts(got.summary) : {};
      if (code === 0 && got.summary && c.notMeasured === 0 && c.passed + c.failed === c.total) {
        appendLog(m, { event: 'run-end', ...base, exit: code, status: 'done', ...c });
        report.push({ ...base, status: 'done', dir, ...c });
      } else if (code === STOPPED_EXIT) {
        appendLog(m, { event: 'run-end', ...base, exit: code, status: 'stopped', ...c });
        appendLog(m, { event: 'provider-stopped', provider: e.provider, index: e.index });
        stopped[e.provider] = { index: e.index };
        report.push({ ...base, status: 'stopped', dir, ...c });
      } else {
        const why = r.error ? `başlatılamadı (${r.error.code || r.error.message})` : code === 0 ? `çıkış 0 ama özet tamam değil (${got.error || JSON.stringify(c)})` : `çıkış ${code}${r.signal ? ` (${r.signal})` : ''}`;
        appendLog(m, { event: 'run-end', ...base, exit: code, status: 'error', ...c });
        report.push({ ...base, status: 'error', dir, ...c });
        failed = `runs[${e.index}] (${e.model}): run.cjs ${why}; tur durdu`;
        break;
      }
    }
    const waiting = report.filter(x => x.status === 'waiting' || x.status === 'stopped').length;
    const status = failed ? 'error' : waiting || report.length < m.runs.length ? 'stopped' : 'done';
    appendLog(m, { event: 'round-end', status });
    console.log(JSON.stringify({ round: m.name, date, status, runs: report, ...(failed ? { error: failed } : {}) }, null, 2));
    if (failed) { console.error(`model-eval round: ${failed}`); return 1; }
    if (status === 'stopped') {
      console.error(`model-eval round: durdu. Durmuş sağlayıcı: ${Object.keys(stopped).join(', ')}. Nedeni sonuç klasöründeki summary.json ve .stderr.txt dosyalarından oku; giderilince aynı komutu --resume-provider <sağlayıcı> ile yeniden çalıştır.`);
      return STOPPED_EXIT;
    }
    return 0;
  } finally {
    release();
  }
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`model-eval round: ${e.message}`); process.exitCode = 1; }
} else {
  module.exports = { main, parseArgs, loadManifest, reuseProblem, stoppedProviders, readLog, logFile, testHooks, STOPPED_EXIT, REUSE_MAY_DIFFER };
}
