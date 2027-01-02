'use strict';
// İstek kaydı dosyalarının bir sonuç özetinin satırına (model ve efor) ve girişimlerine atfı (ölçüm sözleşmesi, 11. bölüm,
// 3. alt bölüm, 10. madde, "İstek kaydıyla"; 15. bölüm, 10. açık madde).
//
// Kullanım: node claude/models/eval/record-attribution.cjs <sonuç-klasörü> --guard-record-dir <kayıt-klasörü>
//           [--guard-rules <kural-dosyası>] [--guard-record-owner <kullanıcı kimliği>] [--confirm-boxes]
// Çıktı JSON'dur ve yerel yol taşımaz. Hiçbir dosya yazılmaz. --confirm-boxes verilmezse ağ ve alt süreç yoktur.
//
// --confirm-boxes (yalnızca Linux; OpenShell CLI PATH'te olmalı): burada okunan her kaydın kutusu için ağ geçidine o
// kutunun artık olmadığı sorulur (yalnızca `openshell sandbox get` ve `openshell sandbox list`; hiçbir kutu silinmez,
// hiçbir şey değiştirilmez). Kutunun yokluğu doğrulanırsa kayıt, iki okuma aynı kalana kadar yeniden okunur ve ancak o
// zaman final: true taşır ("İstek kaydıyla" (b): yalnızca böyle bir okuma "atfedilip okunmuş" sayılır; sayan
// interruptions.cjs unreadRecords'tur). Kutu duruyorsa ya da yokluğu doğrulanamıyorsa okuma final: false kalır.
//
// Bağ: çalıştırıcı (run.cjs runTrial) OpenShell arka ucunda her girişimin işaretine oturumun kimliğini (runId) ve, aday
// kutusu açılınca, kutunun adını ve kimliğini yazar (attemptOpen.box); girişim bitince bağ satırda kalır (attemptBox) ve
// biten girişimin sayıları da kutusunu taşır (requestRecord.sandbox, sandboxId). Kutu adları mev-<runId>-<sıra> biçimindedir; kayıt dosyası kutunun kimliğinden
// adlanır ve satırları kutunun adını taşır (guard/record.cjs).
//
// Bu modül yalnızca atfeder ve sayar (guard-attach.cjs readRecord): bir kaydın eksik ya da kurala aykırı olup olmadığına,
// bir denemenin nasıl okunacağına ve hiçbir öneriye karar vermez. Kapalı başarısız olur: bağı olmayan, dosyası
// bulunamayan, birden çok dosyaya uyan ya da başka bir kutunun satırlarını taşıyan kayıt "okunmadı" sayılır, "istek yok"
// diye değil.
//
// Sınırlar: özet de kayıt klasörü de sınavı yöneten oturumun yazabildiği yerdedir (sözleşme, "Kalan", (a)); bu modül
// onların doğruluğunu kanıtlamaz. Bağ taşımayan (bu alanlardan önce yazılmış) işaretlerin kaydı hiçbir girişime
// bağlanamaz. Çalıştırıcı işareti yazdıktan sonra, kutunun adını yazamadan durduysa işaret kutu taşımaz: o girişimin
// kaydı da bağlanamaz (aday o anda başlamamıştır; kutu açıldıysa kaydı varsa satıra atfedilmiş olarak listelenir).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const guardAttach = require('./guard-attach.cjs');

// openshell.cjs create: 'mev-' + runId (10 onaltılık basamak) + '-' + sıra.
const BOX_NAME_RE = /^mev-([0-9a-f]{10})-([1-9][0-9]{0,8})$/;
const RUN_ID_RE = /^[0-9a-f]{10}$/;
// Kutu kimliği: kısa, boşluksuz, yazdırılabilir ASCII (run.cjs boxLink ile aynı sınır).
const ID_RE = /^[\x21-\x7e]{1,200}$/;

const isObj = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const runIdOf = name => { const m = typeof name === 'string' ? BOX_NAME_RE.exec(name) : null; return m ? m[1] : null; };
const validId = id => (typeof id === 'string' && ID_RE.test(id) ? id : null);
const validName = name => (typeof name === 'string' && BOX_NAME_RE.test(name) ? name : null);

// Bir özetin girişimleri, kayıt bağlarıyla. Her satır ve previousAttempts altındaki her eski satır şunları verir:
// - timeoutRetries altındaki her girişim: bitmiş (süre aşımına düşen ilk girişim).
// - attemptOpen taşıyan satır: yarıda kesilen girişim (bağı işaretten). Böyle bir satır süre aşımına düşen ilk girişimin
//   sonucunu da taşıyorsa (runTrial ara satırı: timeoutUnmeasured, attemptBox ya da requestRecord) o, ayrı ve bitmiş bir
//   girişim olarak sayılır.
// - attemptOpen taşımayan satır: bitmiş girişim.
// Bitmiş girişimin bağı attemptBox'tan, yoksa (bu alandan önce yazılmış satır) requestRecord'daki kutudan okunur; ikisi de
// yoksa bağ yoktur. İkisi ayrı kutuları gösteriyorsa bağ çelişkilidir (mismatch).
// Dönen her girişim: { id, run, at, interrupted, attempt?, startedAt?, runId, box: { name, id } | null }; bitmiş
// girişimde ayrıca recorded: özetteki requestRecord bulunmuş bir kaydın sayılarını taşıyor mu.
function attemptsOf(summary) {
  const out = [];
  const rows = isObj(summary) && Array.isArray(summary.tasks) ? summary.tasks : [];
  const finished = (trial, at, x) => {
    const rec = isObj(x.requestRecord) ? x.requestRecord : null;
    const link = isObj(x.attemptBox) ? x.attemptBox : null;
    const recName = rec ? validName(rec.sandbox) : null;
    const linkName = link ? validName(link.name) : null;
    const name = linkName || recName;
    const id = linkName ? validId(link.id) : rec ? validId(rec.sandboxId) : null;
    out.push({ ...trial, at, interrupted: false, ...(typeof x.startedAt === 'string' ? { startedAt: x.startedAt } : {}),
      runId: runIdOf(name), box: name ? { name, id } : null, recorded: Boolean(rec && rec.found === true),
      ...((linkName && recName && linkName !== recName) || (link && !linkName) ? { mismatch: true } : {}) });
  };
  for (const row of rows) {
    if (!isObj(row)) continue;
    const trial = { id: row.id, run: row.run || 1 };
    const each = [row, ...(Array.isArray(row.previousAttempts) ? row.previousAttempts : [])];
    each.forEach((x, k) => {
      if (!isObj(x)) return;
      const at = k === 0 ? 'row' : `previousAttempts[${k - 1}]`;
      (Array.isArray(x.timeoutRetries) ? x.timeoutRetries : []).forEach((t, j) => { if (isObj(t)) finished(trial, `${at}.timeoutRetries[${j}]`, t); });
      if (x.attemptOpen) {
        if (isObj(x.requestRecord) || isObj(x.attemptBox) || x.timeoutUnmeasured === true) finished(trial, `${at} (first attempt)`, x);
        const m = isObj(x.attemptOpen) ? x.attemptOpen : {};
        const name = isObj(m.box) ? validName(m.box.name) : null;
        const marked = typeof m.runId === 'string' && RUN_ID_RE.test(m.runId) ? m.runId : null;
        out.push({ ...trial, at, interrupted: true, ...(Number.isInteger(m.attempt) ? { attempt: m.attempt } : {}),
          ...(typeof m.startedAt === 'string' ? { startedAt: m.startedAt } : {}),
          // İşaretin runId alanı ile kutu adındaki kimlik ayrışıyorsa bağ çelişkilidir (aşağıda "conflict").
          runId: marked || runIdOf(name), box: name ? { name, id: validId(m.box.id) } : null,
          ...(marked && name && runIdOf(name) !== marked ? { mismatch: true } : {}),
          // Kutu alanı var ama beklenen biçimde değilse bağ yok sayılır ve bu ayrıca söylenir.
          ...(isObj(m.box) && !name ? { badBox: true } : {}) });
      } else finished(trial, at, x);
    });
  }
  return out;
}

const SETTLE_READS = 10, SETTLE_WAIT_MS = 500;
const GATEWAY_TIMEOUT_MS = 60000;

// Çalıştırılacak programın ve yolunun başka bir hesapça değiştirilemediği: programın gerçek yolu normal bir dosya
// olmalı; o dosya, gerçek yolunun bütün üst klasörleri ve PATH'te bulunduğu klasörün (bağlantıysa gerçek yolunun) bütün üst
// klasörleri bu kullanıcıya ya da root'a ait olmalı ve grup ya da başkaları yazamamalı (yapışkan bitli ortak klasörler de
// reddedilir). Dönüş: çalıştırılacak gerçek yol; şart sağlanmıyorsa hata.
// Sınır: bağlantı zincirinin ara halkalarının klasörleri ayrıca sınanmaz (ilk ve son halkanınkiler sınanır); ACL'lere ve
// dosya sistemi bağlama seçeneklerine bakılmaz; denetimle çalıştırma arasında dosyayı bu kullanıcı ya da root değiştirebilir.
function trustedProgram(file, { stat = fs.statSync, realpath = fs.realpathSync.native, uid = process.getuid() } = {}) {
  const ok = st => (st.uid === 0 || st.uid === uid) && (st.mode & 0o022) === 0;
  const real = realpath(file);
  const st = stat(real);
  if (!st.isFile() || !ok(st)) throw new Error('the program is not a file only this user or root can change');
  const seen = new Set();
  for (const start of [path.dirname(real), realpath(path.dirname(file))]) {
    for (let d = start; ; d = path.dirname(d)) {
      if (!seen.has(d)) {
        seen.add(d);
        const ds = stat(d);
        if (!ds.isDirectory() || !ok(ds)) throw new Error('a folder on the way to the program can be changed by another account');
      }
      if (path.dirname(d) === d) break;
    }
  }
  return real;
}

// OpenShell CLI'ı kabuksuz çağıran işlevi verir (argümanlar dizi olarak geçer; kutu adı çağrılmadan önce BOX_NAME_RE'den
// geçmiştir). Program bir kez çözülür: çalıştırıcıdaki kuralla PATH'in mutlak girdilerinde aranır (openshell.cjs
// resolveOnPath: göreli ya da boş girdi, yani o anki klasör, atlanır), sonra yolunun başka bir hesapça değiştirilemediği
// sınanır (trustedProgram) ve gerçek yolu, PATH'te bulunduğu adla (argv0; adına göre davranan başlatıcılar için)
// çalıştırılır. argv0 yalnızca doğrudan çalışan ikililere ulaşır: çekirdek, yorumlayıcılı betiğe ($0) kendi yolunu verir;
// bağlantıyla ulaşılan ve adına göre davranan bir betik başlatıcı çalışmayabilir (sonuç: doğrulanmadı). Çözülemezse ya da sınavdan geçmezse her çağrı hata döndürür: kutunun yokluğu doğrulanmamış sayılır ve
// hiçbir program çalıştırılmaz.
// Ortam olduğu gibi geçer (çalıştırıcının kendi silme doğrulaması gibi: openshell.cjs nativeSpawn): CLI'ın hangi ağ
// geçidine gittiğini seçen değişkenler ve yapılandırma dosyaları burada süzülmez ve sınanmaz. Süzmek daha tehlikelidir:
// koşunun kullandığı ağ geçidini seçen bir değişken düşerse CLI varsayılan ağ geçidine sorar ve orada her kutu "yok" görünür.
function gatewayCli(envPath = process.env.PATH, { trusted = trustedProgram, spawn = spawnSync } = {}) {
  let exe = null, argv0 = null, failed = null;
  return args => {
    if (!exe && !failed) {
      try { argv0 = require('./openshell.cjs').resolveOnPath('openshell', envPath); exe = trusted(argv0); } catch (e) { failed = e; }
    }
    if (failed) return { error: failed, status: null, stdout: '', stderr: '' };
    const r = spawn(exe, args, { argv0, encoding: 'utf8', timeout: GATEWAY_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, shell: false, windowsHide: true });
    return { error: r.error || null, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
  };
}

// Kutunun artık olmadığı ağ geçidinden doğrulandı mı. Çalıştırıcının silme doğrulamasıyla aynı iki şart (openshell.cjs
// destroy): o adın sorgusu ağ geçidinin "sandbox not found" hatasıyla düşmeli ve sandbox listesi başarıyla okunup o adı
// tam olarak içermemeli. Öteki her sonuç (CLI yok, süre aşımı, başka bir hata, okunamayan liste, sorgunun başarılı
// olması) doğrulanmamıştır. Yalnızca sorar: hiçbir kutuyu silmez.
// Sınır: yanıt, CLI'ın o anda ulaştığı ağ geçidinindir; kutuyu açan ağ geçidi olduğu buradan doğrulanamaz (başka bir ağ
// geçidine bakan bir ortamda her kutu "yok" görünür).
function gatewayBoxGone(name, run) {
  if (typeof run !== 'function') return false;
  if (typeof name !== 'string' || !BOX_NAME_RE.test(name)) return false;
  const g = run(['sandbox', 'get', name, '-o', 'json']);
  if (!g || g.error || g.status === 0 || !Number.isInteger(g.status)) return false;
  if (!/message: "sandbox not found"/.test(String(g.stderr) + String(g.stdout))) return false;
  const l = run(['sandbox', 'list', '--names']);
  if (!l || l.error || l.status !== 0) return false;
  return !String(l.stdout).split(/\r?\n/).map(n => n.trim()).includes(name);
}

// summary: summary.json'ın içeriği. recordDir: denetim servisinin kayıt klasörü (guard-attach.cjs recordDirState'ten
// geçmiş yol). modelRoutes: kuraldaki model yollarının kimlikleri (verilmezse model isteği sayıları sıfır kalır).
// dirState: recordDirState'in döndürdüğü klasör kimliği; verilirse her kayıt okunurken klasörün aynı klasör olduğu
// yeniden sınanır (değiştiyse o kayıt okunmamış sayılır: folder_changed).
// Dönüş:
//   problem: kayıt klasörü listelenemediyse nedeni (unreadable, too_many_files); o zaman hiçbir kayıt okunmuş sayılmaz.
//   runIds: özetin bağ taşıyan çalıştırmalarının kimlikleri.
//   interrupted: yarıda kesilen her girişim: { id, run, at, attempt?, startedAt?, runId, box, status, read, file?, facts? }.
//     status: read | no_link (reason: old_format, box_not_recorded, bad_box) | conflict (reason) | not_found | ambiguous |
//     unreadable | too_large | too_many_files | folder_changed. read yalnızca status read iken true'dur.
//     Okunan kayıt final taşır. boxGone verilmediyse hep false'tur: kutunun silindiği doğrulanmamıştır; çalıştırıcı
//     girişim sürerken durduysa kutu süre sınırı dolana kadar yaşayabilir ve kayıt okunduktan sonra büyüyebilir (sayılar
//     okunduğu ana aittir; canlıda görüldü: kutu silinince kayda bir satır daha düştü). boxGone verildiyse girdi ayrıca
//     boxGone (kutunun yokluğu doğrulandı mı) ve, doğrulandıysa, settled (son iki okuma aynı mıydı) taşır; final yalnızca
//     ikisi de true ise true'dur.
//   finished: biten girişimlerin bağlı olduğu kayıt dosyaları: { id, run, at, sandbox, file | null, inSummary, problem?,
//     final?, boxGone?, settled?, facts? } (final yalnızca facts ile birlikte; yarıda kesilen girişimdeki anlamıyla). inSummary true: sayıları özetteki requestRecord'dadır ve burada yeniden okunmaz. inSummary false: özet o
//     girişim için bulunmuş bir kaydın sayılarını taşımıyor (kayıt okunamadan biten girişim, ya da çalıştırıcı kaydı o
//     sırada bulamadı); dosya bulunduysa burada okunur (facts). problem: not_found, ambiguous, conflict ...
//   rowOnly: bu özetin bir çalıştırmasına ait olduğu kutu adından anlaşılan, ama hiçbir girişime bağlanamayan (ya da bir
//     girişime bağlanması çelişkili ya da okunamamış olan) kayıt dosyaları: { file, sandbox, runId, facts } (sözleşme (a):
//     satıra atfedilir ve okunur; facts.found false olabilir).
//   unattributed: bu özetin hiçbir çalıştırmasına bağlanamayan kayıt dosyaları: { file, sandbox | null } (başka bir satırın
//     ya da bağ taşımayan eski bir çalıştırmanın olabilir).
//   unreadInterrupted: read olmayan yarıda kesilmiş girişimlerin sayısı.
//   notFinalInterrupted: okunmuş ama final olmayan yarıda kesilmiş girişimlerin sayısı.
// boxGone(name): kutunun artık olmadığı doğrulandıysa true döndüren işlev (gatewayBoxGone); verilmezse hiçbir okuma final
// olmaz. Hata verirse ya da true dışında bir şey döndürürse doğrulanmamış sayılır. Önce kutunun yokluğuna bakılır, sonra
// kayıt okunur: tersi, okumadan sonra ve kutu silinmeden önce düşen bir satırı kaçırırdı.
// settle: { reads, waitMs }: yokluğu doğrulanan kutunun kaydı, iki okuma aynı kalana kadar en çok reads kez yeniden okunur
// (openshell.cjs recordFacts ile aynı kural: servis yanıt satırını akış kapanırken yazar).
function attribute(summary, recordDir, { modelRoutes = [], ruleDigest, dirState, boxGone, settle = {} } = {}) {
  const reads = Number.isInteger(settle.reads) && settle.reads >= 1 ? settle.reads : SETTLE_READS;
  const waitMs = Number.isInteger(settle.waitMs) && settle.waitMs >= 0 ? settle.waitMs : SETTLE_WAIT_MS;
  const readOnce = b => {
    try { return guardAttach.readRecord(recordDir, { id: b.id || undefined, name: b.name, modelRoutes, dirState, ruleDigest }); }
    catch { return { found: false, problem: 'unreadable' }; }
  };
  // Dönüş: { facts, extra }; extra çıktıya eklenen alanlardır (final ve, denetim istendiyse, boxGone ve settled).
  const readBox = b => {
    if (typeof boxGone !== 'function') return { facts: readOnce(b), extra: { final: false } };
    let gone = false;
    try { gone = boxGone(b.name) === true; } catch { gone = false; }
    let facts = readOnce(b);
    if (!gone) return { facts, extra: { final: false, boxGone: false } };
    let settled = false;
    for (let i = 0; i < reads && !settled; i++) {
      if (waitMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
      const again = readOnce(b);
      settled = again.found === facts.found && again.digest === facts.digest && again.problem === facts.problem;
      facts = again;
    }
    return { facts, extra: { final: settled, boxGone: true, settled } };
  };
  const attempts = attemptsOf(summary);
  const runIds = [...new Set(attempts.map(a => a.runId).filter(Boolean))].sort();
  // Kaydın sahibi olarak adı verilmiş hesap (recordDirState owner): her okuma onunla yapılır.
  const recordOwner = dirState ? dirState.owner : undefined;
  const listed = guardAttach.listRecords(recordDir, { owner: recordOwner });
  const strip = a => { const { mismatch, badBox, interrupted, recorded, ...rest } = a; return rest; };
  if (listed.problem) {
    const interrupted = attempts.filter(a => a.interrupted).map(a => ({ ...strip(a), status: listed.problem, read: false }));
    return { problem: listed.problem, runIds, interrupted, finished: [], rowOnly: [], unattributed: [], unreadInterrupted: interrupted.length, notFinalInterrupted: 0 };
  }
  const owner = new Map(listed.files.map(f => [f.file, f.sandbox]));
  // Her bağlı girişimin dosyası (locate: önce kimlikten türeyen ad, yoksa sahibi o kutu olan tek dosya).
  const located = attempts.map(a => (a.box ? guardAttach.locate(recordDir, a.box, listed, { owner: recordOwner }) : null));
  const fileOf = i => (located[i] && located[i].file ? path.basename(located[i].file) : null);
  const claims = new Map();
  attempts.forEach((a, i) => { const f = fileOf(i); if (f) claims.set(f, [...(claims.get(f) || []), i]); });
  // Aynı kutuyu gösteren iki kayıt (ör. ara satırda ve timeoutRetries altında aynı ilk girişim) tek bağdır; aynı dosyaya
  // farklı kutularla ulaşan iki girişim çelişkidir.
  const contested = f => new Set((claims.get(f) || []).map(i => attempts[i].box.name)).size > 1;

  // Kimlikten bulunan dosyanın sahibi de o kutu olmalı: başka bir kutunun kaydı bu girişime yazılmasın. Sahibi okunamayan
  // (ad taşıyan satırı olmayan) dosya kimliğiyle kabul edilir.
  const foreign = (f, a) => owner.get(f) !== undefined && owner.get(f) !== a.box.name;
  // Bir girişime bağlanmış sayılan dosyalar; kalanlar aşağıda satıra atfedilir ya da "bağlanamayan" diye listelenir.
  const consumed = new Set();
  const interrupted = [];
  const finished = [];
  attempts.forEach((a, i) => {
    if (!a.interrupted) {
      if (!a.box) return;
      const f = fileOf(i);
      let problem = a.mismatch ? 'conflict' : !f ? located[i].problem : contested(f) || foreign(f, a) ? 'conflict' : null;
      // Özet o girişimin sayılarını taşımıyorsa kayıt burada okunur: bağlanmış ama hiç okunmamış bir dosya kalmasın.
      // Burada okunan kayıt, yarıda kesilen girişimde olduğu gibi final: false taşır: bu araç kutunun silindiğini doğrulamaz
      // (ör. indirme hatasıyla biten girişimin kutusu silinememiş olabilir ve satırda bunun izi kalmaz).
      let facts = null, extra = null;
      if (!problem && !a.recorded) {
        ({ facts, extra } = readBox(a.box));
        if (!facts.found) { problem = facts.problem || 'unreadable'; facts = null; }
        else if (facts.otherSandbox > 0) { problem = 'conflict'; facts = null; }
      }
      if (!problem) consumed.add(f);
      finished.push({ id: a.id, run: a.run, at: a.at, sandbox: a.box.name, file: problem ? null : f, inSummary: a.recorded,
        ...(problem ? { problem } : {}), ...(facts ? { ...extra, facts } : {}) });
      return;
    }
    const base = strip(a);
    const unread = (status, reason) => interrupted.push({ ...base, status, ...(reason ? { reason } : {}), read: false });
    if (a.mismatch) return unread('conflict', 'run_id_differs_from_box_name');
    if (!a.box) return unread('no_link', a.badBox ? 'bad_box' : a.runId ? 'box_not_recorded' : 'old_format');
    const f = fileOf(i);
    if (!f) return unread(located[i].problem);
    if (contested(f)) return unread('conflict', 'file_claimed_by_another_box');
    if (foreign(f, a)) return unread('conflict', 'file_belongs_to_another_box');
    const { facts, extra } = readBox(a.box);
    if (!facts.found) return unread(facts.problem || 'unreadable');
    if (facts.otherSandbox > 0) return unread('conflict', 'lines_from_another_box');
    consumed.add(f);
    interrupted.push({ ...base, status: 'read', read: true, file: f, ...extra, facts });
  });

  const rowOnly = [];
  const unattributed = [];
  for (const f of listed.files) {
    if (consumed.has(f.file)) continue;
    const rid = runIdOf(f.sandbox);
    if (rid && runIds.includes(rid)) {
      rowOnly.push({ file: f.file, sandbox: f.sandbox, runId: rid,
        facts: guardAttach.readRecord(recordDir, { id: f.file.slice(0, -'.jsonl'.length), name: f.sandbox, modelRoutes, dirState, ruleDigest }) });
    } else unattributed.push({ file: f.file, sandbox: typeof f.sandbox === 'string' ? f.sandbox.slice(0, 80) : null });
  }
  return { problem: null, runIds, interrupted, finished, rowOnly, unattributed, unreadInterrupted: interrupted.filter(x => !x.read).length,
    notFinalInterrupted: interrupted.filter(x => x.read && x.final !== true).length };
}

// run, settle: testler için (varsayılan: gerçek OpenShell CLI ve SETTLE_* değerleri).
function main(argv, { run, settle } = {}) {
  const usage = 'kullanım: record-attribution.cjs <sonuç-klasörü> --guard-record-dir <kayıt-klasörü> [--guard-rules <kural-dosyası>] [--guard-record-owner <kullanıcı kimliği>] [--confirm-boxes]';
  let dir, recordDir, rulesFile, ownerText, confirm = false;
  for (let i = 0; i < argv.length; i++) {
    // Değer alan seçeneğin değeri eksikse hata: son argüman olarak değersiz verilen bir seçenek sessizce düşmesin.
    if (['--guard-record-dir', '--guard-rules', '--guard-record-owner'].includes(argv[i]) && (argv[i + 1] === undefined || argv[i + 1].startsWith('--'))) throw new Error(usage);
    if (argv[i] === '--guard-record-dir') recordDir = argv[++i];
    else if (argv[i] === '--guard-rules') rulesFile = argv[++i];
    else if (argv[i] === '--guard-record-owner') ownerText = argv[++i];
    else if (argv[i] === '--confirm-boxes') confirm = true;
    else if (argv[i].startsWith('--') || dir !== undefined) throw new Error(usage);
    else dir = argv[i];
  }
  if (dir === undefined || typeof recordDir !== 'string') throw new Error(usage);
  if (confirm && process.platform !== 'linux') throw new Error('--confirm-boxes yalnızca Linux\'ta kullanılır');
  if (ownerText !== undefined && !/^[1-9][0-9]{0,9}$/.test(ownerText)) throw new Error('--guard-record-owner servisin hesabının kullanıcı kimliği (0\'dan büyük bir sayı) olmalı');
  const state = guardAttach.recordDirState(recordDir, { owner: ownerText === undefined ? undefined : Number(ownerText) });
  if (state.problem) throw new Error('--guard-record-dir: ' + state.problem);
  let summary;
  try { summary = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8')); } catch (e) { throw new Error('summary.json okunamadı (' + (e.code || 'JSON') + ')'); }
  if (!isObj(summary)) throw new Error('summary.json bir nesne değil');
  // Kural dosyası verildiyse doldurulmuş kuralın özeti de beklenir: her satırın özeti onunla karşılaştırılır (readRecord rule).
  const loaded = rulesFile === undefined ? null : guardAttach.loadRules(rulesFile, { model: summary.model, effort: summary.effort });
  const modelRoutes = loaded ? loaded.modelRoutes : [];
  const out = attribute(summary, state.path, { modelRoutes, ruleDigest: loaded ? loaded.specDigest : undefined, dirState: state, ...(confirm ? { boxGone: (cli => name => gatewayBoxGone(name, cli))(run || gatewayCli()), settle } : {}) });
  console.log(JSON.stringify({ model: summary.model, effort: summary.effort, rules: rulesFile !== undefined, confirmBoxes: confirm, ...out }, null, 2));
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(`record-attribution: ${e.message}`); process.exit(1); }
}

module.exports = { BOX_NAME_RE, attemptsOf, attribute, gatewayBoxGone, gatewayCli, trustedProgram, main };
