'use strict';
// Kesintiye duyarlılık: yarıda kesilen girişim taşıyan denemelerin listesi, okunuşu ve sayımları (ölçüm sözleşmesi,
// 11. bölüm, 3. alt bölüm, 10. madde; 15. bölüm, 10. açık madde).
//
// Kullanım: node claude/models/eval/interruptions.cjs <sonuç-klasörü> --tasks <görev-seti> [--repeats <n>] [--untrusted]
// Bir satırın (model ve efor) sonuç klasöründen listeyi çıkarır ve JSON yazar (yerel yol taşımaz). Ağ ve alt süreç
// yoktur; hiçbir dosya yazılmaz; sonuç klasöründeki dosyaların yalnızca adlarına bakılır.
//
// Bu modülde olanlar: liste (iki kaynak: özet ve kenara alınmış dosyalar), listedeki bir denemenin iki taraftaki okunuşu,
// "Ortanca" kuralının sayımları, bu okunuşu taşıyan sekiz hesabın hangi okunuşları birlikte taşıdığı ve kaydı okunmamış
// kesintilerin listesi. Olmayanlar: karar hesabı (şartlar, düzeltilmiş sınama, eşikler, öneri), 7., 8. ve 9. maddelerin
// kendi düzenekleri (bu modül onların "en iyi değerle okunan" ve "kaydı eksik" deneme kümelerini girdi olarak alır),
// 7. maddenin yeniden koşusu ve ona bağlı liste kuralları ("Listenin kalıcılığı", "Yeniden koşu"), rolde seçim. Sekiz
// hesap bu yüzden burada yapılmaz: yalnızca adlandırılır. Bu modül hiçbir karşılaştırma için sonuç ya da öneri üretmez.
const fs = require('fs');
const path = require('path');
const { answerStem, ATTEMPT_FILE_EXTS, REPEATS_MAX, stemProblem } = require('./stems.cjs');

const isObj = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const keyOf = t => `${t.id}#${t.run}`;
const runOf = row => (Number.isInteger(row.run) && row.run >= 1 ? row.run : 1);

// Yarıda kesilen bir girişimden kenara alınmış dosya adı: <kök>.interrupted<n><uzantı> (run.cjs setAsideAttemptFiles).
// Sayı kısmı her rakam dizisini kabul eder (çalıştırıcı 1'den sayar): liste, çalıştırıcının yazabileceğinden geniş bir
// ad kümesini kesinti sayar, dar bir kümeyi değil (liste geçişin aleyhine okunur).
const SET_ASIDE_INTERRUPTED_RE = /^(.+)\.interrupted([0-9]+)$/;
// Özetin kenara alınmış geçici kopyası bir girişimin kaydı değildir ("Kaynak olmayanlar").
const SUMMARY_TMP_RE = /^summary\.json\.tmp\.interrupted[0-9]+$/;

// "Özetten": satırı ya da önceki girişimlerinden biri yarıda kesilen girişim işaretini (attemptOpen) taşıyan denemeler.
// Dönüş: Map(anahtar -> { id, run, markers }); markers o denemenin işaret taşıyan kayıtlarının sayısıdır (satır ve
// previousAttempts altındaki eski satırlar). Biçimi bozuk satırlar atlanır ve sayısı ayrıca döner: bozuk bir özet "kesinti
// yok" diye okunmasın.
function fromSummary(summary) {
  const trials = new Map();
  let malformed = 0;
  if (!isObj(summary) || !Array.isArray(summary.tasks)) return { trials, malformed: 1 };
  for (const row of summary.tasks) {
    if (!isObj(row) || typeof row.id !== 'string') { malformed++; continue; }
    const prev = row.previousAttempts === undefined ? [] : row.previousAttempts;
    if (!Array.isArray(prev)) { malformed++; continue; }
    let markers = row.attemptOpen ? 1 : 0;
    for (const p of prev) {
      if (!isObj(p)) { malformed++; continue; }
      if (p.attemptOpen) markers++;
    }
    if (!markers) continue;
    const t = { id: row.id, run: runOf(row) };
    const had = trials.get(keyOf(t));
    trials.set(keyOf(t), { ...t, markers: markers + (had ? had.markers : 0) });
  }
  return { trials, malformed };
}

// Planlanan denemelerin dosya kökleri: Map(kök -> { id, run }). Kökler tek anlamlı değilse hata verir: çakışan bir sette
// dosya adı bir denemeyi göstermez ve liste dosyadan çıkarılamaz (set dondurulurken reddedilmiş olmalıydı).
function plannedStems(ids, repeats) {
  const problem = stemProblem(ids, repeats);
  if (problem) throw new Error(`deneme dosya kökleri tek anlamlı değil: ${problem}`);
  const stems = new Map();
  for (const id of ids) for (let run = 1; run <= repeats; run++) stems.set(answerStem({ id, run }), { id, run });
  return stems;
}

// "Dosyadan": sonuç klasöründe, bir denemenin dosya kökünü taşıyan ve yarıda kesilen bir girişimden kenara alınmış bir
// dosyası bulunan denemeler. names: sonuç klasöründeki adlar (içerik okunmaz). ids, repeats: setin planlanan denemeleri.
// Dönüş: trials Map(anahtar -> { id, run, files, groups }) (groups: ayrı <n> değerlerinin sayısı, yani kenara alınmış
// girişim sayısı); unmatched: kenara alınmış kesinti dosyası gibi adlanmış ama planlanan hiçbir denemenin kökünü
// taşımayan adlar (listeye deneme eklemez, raporda gösterilir); summaryCopies: özetin kenara alınmış geçici kopyalarının
// sayısı (kaynak değildir).
function fromFiles(names, ids, repeats) {
  if (!Array.isArray(names)) throw new Error('fromFiles: names bir liste olmalı');
  const stems = plannedStems(ids, repeats);
  const trials = new Map();
  const unmatched = [];
  let summaryCopies = 0;
  for (const name of [...names].sort()) {
    if (typeof name !== 'string') continue;
    if (SUMMARY_TMP_RE.test(name)) { summaryCopies++; continue; }
    const ext = ATTEMPT_FILE_EXTS.find(e => name.endsWith(e));
    if (!ext) continue;
    const m = SET_ASIDE_INTERRUPTED_RE.exec(name.slice(0, -ext.length));
    if (!m) continue;
    const t = stems.get(m[1]);
    if (!t) { unmatched.push(name); continue; }
    const had = trials.get(keyOf(t)) || { ...t, files: [], ns: new Set() };
    had.files.push(name);
    had.ns.add(m[2]);
    trials.set(keyOf(t), had);
  }
  for (const [k, v] of trials) { const { ns, ...rest } = v; trials.set(k, { ...rest, groups: ns.size }); }
  return { trials, unmatched, summaryCopies };
}

// Liste: iki kaynaktan en az birine giren her deneme, bir kez. Deneme satırın sonuç klasöründe göreviyle ve deneme
// numarasıyla tanınır; işaretteki girişim sırası kimlik değildir. Dönüş:
//   trials: [{ id, run, sources: ['summary'|'files'...], markers, files, groups, planned }] (kimliğe ve denemeye göre
//     sıralı). planned false: özette işareti olan ama setin planlanan denemeleri arasında olmayan deneme (yine listededir:
//     liste kayıttan çıkar, deneme çıkarılmaz).
//   interruptedAttempts: { markers, fileGroups } (özetteki işaretlerin ve kenara alınmış girişimlerin toplam sayısı; iki
//     kaynak aynı girişimi gösterebilir, toplanmaz).
//   unmatchedFiles, summaryCopies, malformedRows: raporda gösterilecek sayımlar.
function interruptionList({ summary, names, ids, repeats }) {
  const s = fromSummary(summary);
  const f = fromFiles(names, ids, repeats);
  const planned = new Set();
  for (const id of ids) for (let run = 1; run <= repeats; run++) planned.add(keyOf({ id, run }));
  const keys = [...new Set([...s.trials.keys(), ...f.trials.keys()])];
  const trials = keys.map(k => {
    const a = s.trials.get(k), b = f.trials.get(k);
    const { id, run } = a || b;
    return { id, run, sources: [...(a ? ['summary'] : []), ...(b ? ['files'] : [])], markers: a ? a.markers : 0, files: b ? b.files : [], groups: b ? b.groups : 0, planned: planned.has(k) };
  }).sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : x.run - y.run));
  return { trials,
    interruptedAttempts: { markers: trials.reduce((n, t) => n + t.markers, 0), fileGroups: trials.reduce((n, t) => n + t.groups, 0) },
    unmatchedFiles: f.unmatched, summaryCopies: f.summaryCopies, malformedRows: s.malformed };
}

// Okunuş: listedeki bir denemenin, bu maddenin hesaplarındaki değeri. Taraf karşılaştırma başınadır.
// - candidate (öneri doğuracak taraf: adayın karar satırı, efor düşürme satırı): doğrulukta ve tutarlılıkta başarısızlık;
//   süresi ve maliyeti bilinen her değerden büyük.
// - baseline (ölçü satırı): doğru teslim; süresi ve maliyeti bilinen her değerden küçük.
// Bunlar hesap değerleridir: denemenin gerçekten başarısız ya da başarılı olduğunu söylemez ve kaydı değiştirmez.
const SIDES = ['candidate', 'baseline'];
function reading(side) {
  if (side === 'candidate') return { pass: false, duration: Infinity, cost: Infinity };
  if (side === 'baseline') return { pass: true, duration: -Infinity, cost: -Infinity };
  throw new Error('reading: taraf candidate ya da baseline olmalı');
}

// Bir satırın denemelerini bu okunuşla okur. trials: [{ id, run, ...değerler }]; listed: listedeki denemeler (anahtar
// kümesi ya da interruptionList'in trials alanı). Listedeki her deneme okunuşun değerlerini alır ve çalıştırıcının
// kaydettiği değerler recorded altında yanında durur; öteki denemeler olduğu gibi döner. Girdi değiştirilmez.
function applyReading(trials, listed, side) {
  const keys = keySet(listed);
  const r = reading(side);
  return trials.map(t => (keys.has(keyOf({ id: t.id, run: runOf(t) })) ? { id: t.id, run: runOf(t), ...r, reading10: side, recorded: t } : t));
}

function keySet(x) {
  if (x instanceof Set) return x;
  if (!Array.isArray(x)) throw new Error('deneme kümesi bir liste ya da Set olmalı');
  return new Set(x.map(t => (typeof t === 'string' ? t : keyOf({ id: t.id, run: runOf(t) }))));
}

// "Ortanca" kuralının sayımları. rowKeys: satırın bütün denemeleri (sayım yalnızca bunların içinde yapılır); kümeler
// deneme anahtarları ya da { id, run } listeleridir. "Yarısı ya da fazlası": sayı * 2 >= satırın deneme sayısı.
// - Ölçü satırı: bir hesapta, hangi okunuşla olursa olsun en iyi değerle okunan denemeler (7. maddenin ikinci hesabı,
//   8., 9. ve bu maddenin okunuşları; o hesabın taşıdıkları) birleşim üzerinden, bir deneme bir kez sayılır. Yarısı ya
//   da fazlasıysa ortanca bilinmez: süre ve maliyet şartları o hesapta sağlanmamış sayılır.
function baselineMedian(rowKeys, bestReadSets) {
  const row = keySet(rowKeys);
  const union = new Set();
  for (const set of bestReadSets) for (const k of keySet(set)) if (row.has(k)) union.add(k);
  const unknown = row.size > 0 && union.size * 2 >= row.size;
  return { trials: row.size, bestRead: union.size, medianUnknown: unknown };
}
// - Öneri doğuracak taraf: bu maddenin okunuşuyla süresi bilinen her değerden büyük sayılan denemeler yarısı ya da
//   fazlasıysa süre şartı o hesapta sağlanmamış sayılır; maliyette bu maddenin okunuşu ve 7. madde (kaydı eksik girişim)
//   birleşim üzerinden sayılır.
function candidateMedian(rowKeys, listed, incompleteRecord = []) {
  const row = keySet(rowKeys);
  const dur = new Set([...keySet(listed)].filter(k => row.has(k)));
  const cost = new Set([...dur, ...[...keySet(incompleteRecord)].filter(k => row.has(k))]);
  return { trials: row.size, worstDuration: dur.size, worstCost: cost.size,
    durationFails: row.size > 0 && dur.size * 2 >= row.size, costFails: row.size > 0 && cost.size * 2 >= row.size };
}

// Bu okunuşu taşıyan sekiz hesap: okunuş tek başına ve 7. maddenin ikinci hesabının, 8. maddenin ve 9. maddenin
// okunuşlarının her birleşimiyle. Her girdi o hesabın taşıdığı okunuşları adlandırır ('10' hepsinde vardır). Hesapların
// kendisi burada yapılmaz (dosyanın başındaki açıklama).
const OTHER_READINGS = ['7b', '8', '9'];
function calculations() {
  // Sıra: yalnız; tek tek; ikişerli; üçü birlikte (sözleşmedeki sayım).
  const [a, b, c] = OTHER_READINGS;
  return [[], [a], [b], [c], [a, b], [a, c], [b, c], [a, b, c]].map(s => ['10', ...s]);
}

// Kaydı okunmamış kesintiler ("İstek kaydıyla", (b)): listedeki bir denemenin yarıda kesilen girişiminin kaydı o girişime
// atfedilip okunmamışsa deneme burada listelenir. attributed: record-attribution.cjs attribute() çıktısının interrupted
// alanı ([{ id, run, at, read, status }]; her işaret için bir girdi); verilmezse (düzenek çalıştırılmadı) listedeki her
// deneme okunmamış sayılır.
// Bir kesintinin kaydı ancak son haliyle okunduysa okunmuş sayılır (kullanıcının 2027-01-01 yön kararı): girdi read: true
// ve final: true taşımalı (record-attribution.cjs --confirm-boxes: kutunun yokluğu doğrulandı ve kayıt duruldu; girdi
// bunları da taşımalı: boxGone: true ve settled: true; taşımadan final: true diyen girdi bozuktur). final
// taşımayan (bu alandan önce yazılmış) ya da final'i true olmayan okuma sayılmaz: kutu sürerken okunan kayıt sonradan
// büyüyebilir.
// Bir denemenin okunmuş sayılması için bilinen her kesintisinin okunmuş bir kaydı olmalı. Kesinti sayısı iki kaynağın
// büyüğüdür: özetteki işaretler ve kenara alınmış girişimler (groups). Dosya kaynağı özettekinden çok kesinti gösteriyorsa
// (ya da deneme yalnızca dosyadan listeye girdiyse) fazlasının işareti yoktur ve kaydı hiçbir girişime atfedilemez:
// deneme okunmamış sayılır. Bu yalnızca bir listedir: o satır için öneri yapılıp yapılmayacağına karar hesabı bakar.
function unreadRecords(list, attributed) {
  const trials = Array.isArray(list) ? list : list.trials;
  // Atıf girdisi başka bir aracın çıktısıdır ve burada sıkı okunur: her girdi bir denemenin bir işaretini (at: işaretin
  // özetteki yeri) gösterir. Biçimi bozuk, deneme numarası ya da yeri eksik, ya da aynı işareti iki kez gösteren bir girdi
  // varsa çıktının bütünü güvenilmez sayılır ve listedeki her deneme okunmamış döner: eksik bir alan varsayılan değerle
  // doldurulup bir kaydı okunmuş saydırmasın.
  const read = new Map(), seen = new Map(), fin = new Map();
  let bad = false;
  if (Array.isArray(attributed)) {
    const places = new Set();
    for (const x of attributed) {
      const ok = isObj(x) && typeof x.id === 'string' && Number.isInteger(x.run) && x.run >= 1 && typeof x.at === 'string' && x.at !== ''
        && typeof x.read === 'boolean' && typeof x.status === 'string' && (x.read === (x.status === 'read'))
        // final: true ancak kendi kanıtlarıyla birlikte geçerlidir (okunmuş, kutunun yokluğu doğrulanmış, kayıt durulmuş);
        // çelişen bir girdi bozuktur.
        && (x.final !== true || (x.read === true && x.boxGone === true && x.settled === true));
      const place = ok ? JSON.stringify([x.id, x.run, x.at]) : null;
      if (!ok || places.has(place)) { bad = true; break; }
      places.add(place);
      const k = keyOf(x);
      seen.set(k, (seen.get(k) || 0) + 1);
      if (x.read) read.set(k, (read.get(k) || 0) + 1);
      if (x.read && x.final === true) fin.set(k, (fin.get(k) || 0) + 1);
    }
  }
  const out = [];
  for (const t of trials) {
    const k = keyOf(t);
    let reason = null;
    if (!Array.isArray(attributed)) reason = 'no_attribution';
    else if (bad) reason = 'bad_attribution';
    else if (!t.markers || (t.groups || 0) > t.markers) reason = 'no_marker';
    // Her işaretin tam bir girdisi ve o girdinin okunmuş bir kaydı olmalı: eksik ya da fazla girdi de okunmamıştır.
    else if ((seen.get(k) || 0) !== t.markers || (read.get(k) || 0) !== t.markers) reason = 'unread';
    // Her işaretin kaydı okunmuş, ama en az biri son haliyle değil.
    else if ((fin.get(k) || 0) !== t.markers) reason = 'not_final';
    if (reason) out.push({ id: t.id, run: t.run, reason, markers: t.markers, groups: t.groups || 0, read: bad ? 0 : read.get(k) || 0, final: bad ? 0 : fin.get(k) || 0 });
  }
  return out;
}

function main(argv) {
  const usage = 'kullanım: interruptions.cjs <sonuç-klasörü> --tasks <görev-seti> [--repeats <n>] [--untrusted]';
  let dir, tasksRoot, repeats, untrusted = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--tasks') tasksRoot = argv[++i];
    else if (argv[i] === '--repeats') repeats = Number(argv[++i]);
    else if (argv[i] === '--untrusted') untrusted = true;
    else if (argv[i].startsWith('--') || dir !== undefined) throw new Error(usage);
    else dir = argv[i];
  }
  if (dir === undefined || typeof tasksRoot !== 'string') throw new Error(usage);
  let summary;
  try { summary = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8')); } catch (e) { throw new Error('summary.json okunamadı (' + (e.code || 'JSON') + ')'); }
  if (!isObj(summary)) throw new Error('summary.json bir nesne değil');
  if (summary.split !== 'frozen') throw new Error('özet kilitli bölümün bir koşusu değil (split: frozen değil)');
  // Tekrar sayısı özetten okunur; --repeats verildiyse aynı olmalı. Özette yoksa (bu alandan önce yazılmış özet) --repeats
  // gerekir; özetteki değer bozuksa durulur: tahmin edilen küçük bir sayı, sonraki denemelerin kesinti dosyalarını plan
  // dışı sayardı.
  const validRepeats = x => Number.isInteger(x) && x >= 1 && x <= REPEATS_MAX;
  if (summary.repeats !== undefined && !validRepeats(summary.repeats)) throw new Error(`özetteki tekrar sayısı 1-${REPEATS_MAX} arası bir tam sayı değil`);
  if (repeats !== undefined && !validRepeats(repeats)) throw new Error(`tekrar sayısı 1-${REPEATS_MAX} arası bir tam sayı olmalı`);
  if (repeats !== undefined && summary.repeats !== undefined && repeats !== summary.repeats) throw new Error('--repeats özetteki tekrar sayısıyla aynı değil');
  const n = summary.repeats !== undefined ? summary.repeats : repeats;
  if (n === undefined) throw new Error('özette tekrar sayısı yok; --repeats ile ver');
  // Setin kilitli görev kimlikleri çalıştırıcının okuduğu yoldan okunur (yalnızca task.json'lar; run.cjs splitTaskIds).
  // Yazarı güvenilmeyen set çalıştırıcıdaki kuralla belirlenir: --untrusted ya da görev yazarının özel kökünün altındaki
  // her set (run.cjs untrustedTaskSet); bayrağın unutulması güvenilmeyen bir seti güvenilen yoldan okutmaz.
  const { splitTaskIds, untrustedTaskSet, resultsLayout } = require('./run.cjs');
  const root = path.resolve(tasksRoot);
  untrusted = untrusted || untrustedTaskSet(root);
  let ids;
  try {
    // Sonuç kökü (satırın sonuç klasörünün üst klasörü) görev setinin doğrudan altındaysa görev sayılmaz; başka yerdeyse
    // hiçbir klasör dışarıda bırakılmaz (çalıştırıcıdaki kural: "results" adlı bir görev de geçerlidir).
    const resultsDirName = resultsLayout(root, path.dirname(path.resolve(dir)));
    ids = splitTaskIds('frozen', root, resultsDirName, { untrusted });
  } catch (e) { throw new Error(untrusted ? 'görev seti okunamadı' : `görev seti okunamadı: ${e.message}`); }
  // Set, özetin koşulduğu set olmalı: yanlış ya da boş bir sette dosya kaynağı planlanan hiçbir kökü tanımaz ve kesilen
  // denemeler sessizce listeden düşerdi. İletiler görev kimliği taşımaz.
  if (!ids.length) throw new Error('görev setinde kilitli görev yok (--tasks doğru seti mi gösteriyor?)');
  const known = new Set(ids);
  const rowIds = (Array.isArray(summary.tasks) ? summary.tasks : []).filter(r => isObj(r) && typeof r.id === 'string');
  const versionIds = isObj(summary.taskVersions) ? Object.keys(summary.taskVersions) : [];
  const foreign = new Set([...rowIds.map(r => r.id), ...versionIds].filter(id => !known.has(id)));
  if (foreign.size) throw new Error(`özetteki ${foreign.size} görev bu setin kilitli görevleri arasında değil (--tasks doğru seti mi gösteriyor?)`);
  if (rowIds.some(r => runOf(r) > n)) throw new Error('özetteki bir deneme numarası tekrar sayısını aşıyor');
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { throw new Error('sonuç klasörü okunamadı (' + (e.code || 'hata') + ')'); }
  let list;
  try { list = interruptionList({ summary, names, ids, repeats: n }); } catch (e) { throw new Error(untrusted ? 'deneme dosya kökleri tek anlamlı değil' : e.message); }
  // Çıktıya giren metin: setin kısa kimlik biçimindeki görev kimlikleri (yukarıda: özetteki her kimlik setin kimliğidir ve
  // kökler denetimden geçmiştir) ve onlardan türeyen dosya adları. Planlanan hiçbir denemeye uymayan dosya adları güvenilen
  // sette ve yalnızca kısa, yazdırılabilir ASCII ise gösterilir; sayıları her zaman yazılır.
  const names2 = untrusted ? [] : list.unmatchedFiles.filter(x => /^[\x21-\x7e]{1,150}$/.test(x));
  console.log(JSON.stringify({ model: summary.model, effort: summary.effort, repeats: n, plannedTrials: ids.length * n, untrusted, ...list,
    unmatchedFiles: names2, unmatchedFileCount: list.unmatchedFiles.length,
    calculations: calculations(), unreadRecords: unreadRecords(list, null) }, null, 2));
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(`interruptions: ${e.message}`); process.exit(1); }
}

module.exports = { SIDES, OTHER_READINGS, fromSummary, plannedStems, fromFiles, interruptionList, reading, applyReading, baselineMedian, candidateMedian, calculations, unreadRecords, main };
