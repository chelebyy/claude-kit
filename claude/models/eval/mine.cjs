#!/usr/bin/env node
// Kendi deponun geçmişinden görev adayı çıkarır: birleşmiş her PR bir adaydır (önceki commit başlangıç ağacı, PR'ın kendi
// testleri gizli kontrol). Aday ancak testleri önceki ağaçta kalıyor ve PR'ın ağacında geçiyorsa geçerlidir.
// Kullanım:
//   node claude/models/eval/mine.cjs mine --repo <depo> --out <klasör> [--skip-head <düzenli ifade>]
//   node claude/models/eval/mine.cjs validate --repo <depo> --out <klasör> --deps <node_modules klasörü>
//     [--repeats <1-5; varsayılan 3>] [--jobs <1-8; varsayılan 4>] [--only <PR no,PR no…>]
// --out, hesabın ev klasöründeki model-eval-private/ altında olmalıdır: adayların listesi (candidates.json) ve doğrulama
// sonucu (validation.json) oraya yazılır, ağaçlar orada açılıp silinir. Depoya hiçbir şey yazılmaz (git log, diff, archive).
// Ekrana yalnızca sayılar ve PR numaraları basılır; PR metni, dal adı ya da dosya adı basılmaz.
// GÜVEN SINIRI: depo ve --deps kullanıcının kendi, güvendiği kodudur. validate, deponun testlerini ve --deps altındaki
// test çalıştırıcısını ana makinede, yalıtım olmadan çalıştırır; git archive de deponun ayarındaki filtreleri çalıştırabilir.
// Güvenilmeyen bir depoda ya da bir adayın (modelin) yazdığı yamayı sınamak için kullanma: aday yamaları yalnızca
// çalıştırıcının yalıtılmış kontrolünden (run.cjs) geçer.
// Şimdilik yalnızca Jest ile çalışan depolar (--deps altında jest/bin/jest.js).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { PRIVATE_AUTHOR_DIR } = require('./run.cjs');

const IS_WIN = process.platform === 'win32';
const SHA_RE = /^[0-9a-f]{40,64}$/;
const MERGE_RE = /^Merge pull request #(\d{1,9}) from (\S+)/;
const CODE_EXT = /\.[cm]?[jt]sx?$/;
const UNIT_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TESTS_DIR = /(^|\/)__tests__\/.*\.[cm]?[jt]sx?$/;
// Testin yanında gelen dosyalar: testle birlikte önceki ağaca konur, yoksa "önce kalıyor" sonucu eski bir yardımcıdan gelebilir.
const SUPPORT = /(^|\/)(__mocks__|__snapshots__|__fixtures__|test-utils)\/|(^|\/)jest\.setup\.[cm]?[jt]s$/;
const NOT_CODE = /(^|\/)(docs|scripts|node_modules|android|ios|e2e)\/|\.d\.ts$|(^|\/)[^/]+\.config\.[cm]?[jt]s$/;
const DEPS = /^(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;

function classify(file) {
  const f = file.replace(/\\/g, '/');
  if (/(^|\/)e2e\//.test(f)) return 'other';
  if (SUPPORT.test(f)) return 'support';
  if (UNIT_TEST.test(f) || TESTS_DIR.test(f)) return 'test';
  if (DEPS.test(f)) return 'deps';
  if (CODE_EXT.test(f) && !NOT_CODE.test(f)) return 'code';
  return 'other';
}

// Depodan gelen yol: göreli, üst klasöre çıkmayan, boş parçasız. git böyle bir ad üretmez; yine de kapalı başarısızlık.
function safeRel(file) {
  if (typeof file !== 'string' || !file || file.includes('\0') || path.isAbsolute(file) || /^[A-Za-z]:/.test(file)) return false;
  return file.split(/[\\/]/).every(p => p && p !== '.' && p !== '..');
}

function git(repo, args, opts = {}) {
  const r = spawnSync('git', ['-c', 'core.fsmonitor=false', '-C', repo, ...args],
    { encoding: opts.encoding === undefined ? 'utf8' : opts.encoding, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (r.error || r.status !== 0) throw new Error(`git ${args[0]} çalışmadı (${r.error ? r.error.code : r.status})`);
  return r.stdout;
}

// --out yalnızca özel kökün içinde (kökün kendisi değil) bir klasör olabilir. Denetim klasör oluşturulmadan önce, var olan
// en derin üst klasörün gerçek yolu üzerinden yapılır (kökün dışında hiçbir şey oluşturulmaz), oluşturulduktan sonra yinelenir.
function privateOut(out, home = os.homedir()) {
  const root = fs.realpathSync.native(path.join(home, PRIVATE_AUTHOR_DIR));
  const inside = p => { const rel = path.relative(root, p); return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
  let existing = path.resolve(out);
  const rest = [];
  while (!fs.existsSync(existing)) {
    const up = path.dirname(existing);
    if (up === existing) break;
    rest.unshift(path.basename(existing));
    existing = up;
  }
  const planned = path.join(fs.realpathSync.native(existing), ...rest);
  if (!inside(planned)) throw new Error(`--out, ~/${PRIVATE_AUTHOR_DIR} altında bir klasör olmalı`);
  fs.mkdirSync(planned, { recursive: true, mode: 0o700 });
  const real = fs.realpathSync.native(planned);
  if (!inside(real) || !fs.statSync(real).isDirectory()) throw new Error(`--out, ~/${PRIVATE_AUTHOR_DIR} altında bir klasör olmalı`);
  return real;
}

function mine(repo, { skipHead = null } = {}) {
  const log = git(repo, ['log', '--all', '--merges', '--format=%H%x09%P%x09%cI%x09%s']);
  const seen = new Set();
  const out = [];
  for (const line of log.split('\n')) {
    if (!line) continue;
    const [sha, parents, date, ...rest] = line.split('\t');
    const m = MERGE_RE.exec(rest.join('\t'));
    const parent = (parents || '').split(' ')[0];
    if (!m || seen.has(sha) || !SHA_RE.test(sha) || !SHA_RE.test(parent)) continue;
    seen.add(sha);
    if (skipHead && skipHead.test(m[2])) continue;
    const stat = git(repo, ['diff', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', parent, sha]);
    const rec = { pr: Number(m[1]), sha, parent, date: date.slice(0, 10), code: { files: 0, added: 0, deleted: 0 }, tests: [], support: [], depsChanged: false };
    for (const entry of stat.split('\0')) {
      const t = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry);
      if (!t || !safeRel(t[3])) continue;
      const kind = classify(t[3]);
      if (kind === 'code') {
        rec.code.files += 1;
        rec.code.added += t[1] === '-' ? 0 : Number(t[1]);
        rec.code.deleted += t[2] === '-' ? 0 : Number(t[2]);
      } else if (kind === 'test') rec.tests.push(t[3]);
      else if (kind === 'support') rec.support.push(t[3]);
      else if (kind === 'deps') rec.depsChanged = true;
    }
    out.push(rec);
  }
  return out.sort((a, b) => a.pr - b.pr || (a.sha < b.sha ? -1 : 1));
}

const isCandidate = c => c.code.files > 0 && c.tests.length > 0;

// Gerçek değişikliğin boyutu (zorluk değil): raporda dağılımı görmek için.
function sizeOf(c) {
  const lines = c.code.added + c.code.deleted;
  if (c.code.files <= 2 && lines <= 60) return 'small';
  if (c.code.files <= 5 && lines <= 250) return 'medium';
  if (c.code.files <= 15 && lines <= 1000) return 'large';
  return 'xlarge';
}

function exportTree(repo, sha, dest, deps) {
  if (!SHA_RE.test(sha)) throw new Error('geçersiz commit kimliği');
  fs.mkdirSync(dest, { recursive: true });
  const tar = dest + '.tar';
  git(repo, ['archive', '--format=tar', '-o', tar, sha]);
  const r = spawnSync('tar', ['-xf', tar, '-C', dest], { windowsHide: true });
  fs.rmSync(tar, { force: true });
  if (r.error || r.status !== 0) throw new Error('ağaç açılamadı (tar)');
  const link = path.join(dest, 'node_modules');
  fs.rmSync(link, { recursive: true, force: true });
  fs.symlinkSync(deps, link, IS_WIN ? 'junction' : 'dir');
}

// Test tarafı dosyaları PR'ın ağacından önceki ağaca taşınır; PR'ın sildiği dosya önceki ağaçtan da silinir.
// Yalnızca normal dosyalar kopyalanır (bağlantı izlenmez).
function overlayTestSide(after, before, files) {
  const present = [];
  for (const f of files) {
    if (!safeRel(f)) continue;
    const src = path.join(after, f), dst = path.join(before, f);
    let st = null;
    try { st = fs.lstatSync(src); } catch {}
    if (st && st.isFile()) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.rmSync(dst, { recursive: true, force: true });
      fs.copyFileSync(src, dst);
      present.push(f);
    } else if (!st) fs.rmSync(dst, { recursive: true, force: true });
  }
  return present;
}

// Jest'in --json çıktısı → test başına durum. Aynı adlı testler sıra numarasıyla ayrılır; hiç test bildirmeyen dosya
// (yüklenemedi) tek bir "<suite>" girdisi olur.
function parseJest(json, cwd) {
  const per = new Map();
  let loadFailures = 0;
  for (const suite of json.testResults || []) {
    const file = path.relative(cwd, String(suite.name || '')).replace(/\\/g, '/');
    const list = suite.assertionResults || [];
    if (!list.length) {
      per.set(`${file}::<suite>`, suite.status === 'passed' ? 'passed' : 'failed');
      if (suite.status !== 'passed') loadFailures += 1;
      continue;
    }
    const count = new Map();
    for (const a of list) {
      const name = String(a.fullName || a.title || '');
      const n = (count.get(name) || 0) + 1;
      count.set(name, n);
      per.set(`${file}::${name}${n > 1 ? `#${n}` : ''}`, a.status);
    }
  }
  const failed = [...per.values()].filter(s => s !== 'passed' && s !== 'pending' && s !== 'skipped' && s !== 'todo').length;
  return { per, failed, passed: [...per.values()].filter(s => s === 'passed').length, loadFailures };
}

function runJest(cwd, deps, files, outFile, timeoutMs) {
  return new Promise(resolve => {
    const bin = path.join(deps, 'jest', 'bin', 'jest.js');
    const args = [bin, '--ci', '--silent', '--json', '--outputFile', outFile, '--runTestsByPath', ...files.map(f => `./${f}`)];
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, CI: '1' }, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve({ status: 'runner-error' }); });
    child.on('close', () => {
      clearTimeout(timer);
      let json;
      try { json = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch { return resolve({ status: 'runner-error' }); }
      finally { fs.rmSync(outFile, { force: true }); }
      resolve({ status: 'ok', ...parseJest(json, cwd) });
    });
  });
}

// Bir adayın kararı: PR ağacında her tekrarda hepsi geçmeli; önceki ağaçta en az biri kalmalı ve kalanlar her tekrarda aynı olmalı.
function verdictOf(runs) {
  if (runs.some(r => r.after.status !== 'ok' || r.before.status !== 'ok')) return { verdict: 'runner-error' };
  const afterOk = runs.map(r => r.after.failed === 0 && r.after.passed > 0);
  if (afterOk.every(x => !x)) return { verdict: 'after-fails' };
  if (!afterOk.every(Boolean)) return { verdict: 'flaky' };
  const f2pOf = r => [...r.after.per].filter(([k, v]) => v === 'passed' && r.before.per.get(k) !== 'passed').map(([k]) => k).sort();
  const sets = runs.map(f2pOf);
  if (sets.some(s => s.join('\n') !== sets[0].join('\n'))) return { verdict: 'flaky' };
  const first = runs[0];
  const passToPass = [...first.after.per].filter(([k, v]) => v === 'passed' && first.before.per.get(k) === 'passed').length;
  return { verdict: sets[0].length ? 'valid' : 'tests-pass-before', failToPass: sets[0].length, passToPass, loadFailuresBefore: first.before.loadFailures };
}

async function validateOne(repo, c, { deps, work, repeats, timeoutMs }) {
  const base = fs.mkdtempSync(path.join(work, `pr${c.pr}-`));
  const started = Date.now();
  const res = { pr: c.pr, sha: c.sha, parent: c.parent, date: c.date, size: sizeOf(c), code: c.code, depsChanged: c.depsChanged };
  const done = extra => ({ ...res, ...extra, seconds: Math.round((Date.now() - started) / 1000) });
  try {
    const before = path.join(base, 'before'), after = path.join(base, 'after');
    exportTree(repo, c.parent, before, deps);
    exportTree(repo, c.sha, after, deps);
    const tests = overlayTestSide(after, before, c.tests);
    overlayTestSide(after, before, c.support);
    if (!tests.length) return done({ verdict: 'no-test-files' });
    const runs = [];
    for (let i = 0; i < repeats; i++) {
      const a = await runJest(after, deps, tests, path.join(base, `after-${i}.json`), timeoutMs);
      const b = await runJest(before, deps, tests, path.join(base, `before-${i}.json`), timeoutMs);
      runs.push({ after: a, before: b });
      if (a.status !== 'ok' || b.status !== 'ok') break;
    }
    return done({ ...verdictOf(runs), testFiles: tests.length, repeats: runs.length });
  } catch {
    return done({ verdict: 'error' });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

async function validate(repo, candidates, { deps, work, repeats = 3, jobs = 4, timeoutMs = 600000, only = null } = {}) {
  const queue = candidates.filter(c => isCandidate(c) && (!only || only.has(c.pr)));
  const results = new Array(queue.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < queue.length; i = next++) results[i] = await validateOne(repo, queue[i], { deps, work, repeats, timeoutMs });
  };
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker));
  return results;
}

const countBy = (list, key) => list.reduce((acc, x) => { const k = key(x); acc[k] = (acc[k] || 0) + 1; return acc; }, {});

function parseArgs(argv) {
  const a = { cmd: argv[0], repeats: 3, jobs: 4 };
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Error(`${k} bir değer ister`); return argv[++i]; };
    if (k === '--repo') a.repo = val();
    else if (k === '--out') a.out = val();
    else if (k === '--deps') a.deps = val();
    else if (k === '--skip-head') a.skipHead = new RegExp(val());
    else if (k === '--repeats') a.repeats = Number(val());
    else if (k === '--jobs') a.jobs = Number(val());
    else if (k === '--only') a.only = new Set(val().split(',').map(Number));
    else throw new Error(`bilinmeyen seçenek: ${k}`);
  }
  if (a.cmd !== 'mine' && a.cmd !== 'validate') throw new Error('komut: mine ya da validate');
  if (!a.repo || !a.out) throw new Error('--repo ve --out gerekir');
  if (!Number.isInteger(a.repeats) || a.repeats < 1 || a.repeats > 5) throw new Error('--repeats 1-5 arasında bir tam sayı olmalı');
  if (!Number.isInteger(a.jobs) || a.jobs < 1 || a.jobs > 8) throw new Error('--jobs 1-8 arasında bir tam sayı olmalı');
  if (a.only && [...a.only].some(n => !Number.isInteger(n) || n < 1)) throw new Error('--only: virgülle ayrılmış PR numaraları');
  if (a.cmd === 'validate' && !a.deps) throw new Error('validate için --deps (node_modules klasörü) gerekir');
  if (a.cmd === 'mine' && a.deps) throw new Error('--deps yalnızca validate ile kullanılır');
  return a;
}

async function main(argv, { home = os.homedir(), log = console.log } = {}) {
  const a = parseArgs(argv);
  const repo = fs.realpathSync.native(a.repo);
  const out = privateOut(a.out, home);
  const file = path.join(out, 'candidates.json');
  if (a.cmd === 'mine') {
    const list = mine(repo, { skipHead: a.skipHead || null });
    fs.writeFileSync(file, JSON.stringify(list, null, 1), { mode: 0o600 });
    const cands = list.filter(isCandidate);
    log(`PR: ${list.length} | kod + test: ${cands.length} | yalnız kod: ${list.filter(c => c.code.files && !c.tests.length).length} | kod yok: ${list.filter(c => !c.code.files).length}`);
    log(`boyut (kod + test): ${JSON.stringify(countBy(cands, sizeOf))} | bağımlılık değiştiren: ${cands.filter(c => c.depsChanged).length}`);
    return 0;
  }
  const deps = fs.realpathSync.native(a.deps);
  if (!fs.statSync(path.join(deps, 'jest', 'bin', 'jest.js')).isFile()) throw new Error('--deps altında jest/bin/jest.js yok');
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  const work = fs.mkdtempSync(path.join(out, 'work-'));
  let results;
  try { results = await validate(repo, list, { deps, work, repeats: a.repeats, jobs: a.jobs, only: a.only || null }); }
  finally { fs.rmSync(work, { recursive: true, force: true }); }
  fs.writeFileSync(path.join(out, 'validation.json'), JSON.stringify(results, null, 1), { mode: 0o600 });
  const valid = results.filter(r => r.verdict === 'valid');
  log(`aday: ${results.length} | ${JSON.stringify(countBy(results, r => r.verdict))}`);
  log(`geçerli: ${valid.length} | boyut: ${JSON.stringify(countBy(valid, r => r.size))} | tek testle karar: ${valid.filter(r => r.failToPass === 1).length} | önceki ağaçta yüklenemeyen test dosyası olan: ${valid.filter(r => r.loadFailuresBefore > 0).length}`);
  log(`geçerli PR numaraları: ${valid.map(r => r.pr).join(', ')}`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(`mine: ${e.message}`); process.exitCode = 2; });
}

module.exports = { classify, safeRel, mine, isCandidate, sizeOf, overlayTestSide, parseJest, verdictOf, validate, privateOut, parseArgs, main };
