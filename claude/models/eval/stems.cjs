'use strict';
// Deneme dosya kökleri: bir denemenin sonuç klasöründeki dosyalarının adı ve bu adların tek anlamlı olup olmadığı.
// Çalıştırıcı (run.cjs) dosyaları bu adlarla yazar ve kenara alır; bir sonuç klasörünü dosya adından okuyan her araç
// aynı tanımı kullanır. Ağ, alt süreç ya da dosya erişimi yoktur.

// Kısa kimlik biçimi: küçük ASCII harf, rakam, nokta, alt çizgi, tire; en çok 64 karakter.
const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// Bir çalıştırmanın en yüksek tekrar sayısı (run.cjs --repeats).
const REPEATS_MAX = 10;

// Denemenin dosya kökü: 1. deneme <görev> (eski sonuçlarla aynı), sonrakiler <görev>.run<n>.
const answerStem = task => (task.run > 1 ? `${task.id}.run${task.run}` : task.id);

// Bir girişimin sonuç klasöründeki dosyaları: cevap, tanı ve değişiklik kaydı (<kök><uzantı>).
const ATTEMPT_FILE_EXTS = ['.md', '.stderr.txt', '.patch'];
// Kenara alınan girişimin dosyaları <kök>.<etiket><n><uzantı> adını alır (run.cjs setAsideAttemptFiles).
// timeout: süre aşımıyla yinelenen girişim; interrupted: çalıştırıcı girişim sürerken durdu.
const SET_ASIDE_TAGS = ['timeout', 'interrupted'];
// Bir kök, başka bir kökün kenara alınmış adı mı? Sayı kısmı her rakam dizisini kabul eder (çalıştırıcı 1'den sayar):
// denetim, çalıştırıcının üretebileceğinden geniş bir kümeyi reddeder, dar bir kümeyi değil.
const SET_ASIDE_RE = new RegExp(`^(.+)\\.(?:${SET_ASIDE_TAGS.join('|')})[0-9]+$`);

// İletiye giren kimlik kısaltılır ve yazdırılabilir ASCII dışındaki her karakteri kaçışlıdır (denetim karakteri, satır
// sonu, yön değiştiren Unicode karakterleri iletiye ham girmez).
const shown = x => JSON.stringify(String(x).slice(0, 80)).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// Bir sonuç klasörünü paylaşan görevlerin (kimlikleri ids) 1..repeats denemelerinin dosya kökleri tek anlamlı mı?
// Değilse ilk sorunu anlatan metin, öyleyse null. Kilitli bölümün seti bu denetimden geçmelidir (ölçüm sözleşmesi,
// 11. bölüm, 3. alt bölüm, 10. madde, "Dosyadan"): yarıda kesilen girişimleri dosya adından okuyan hesap, çakışan bir
// sette hiç kesilmemiş bir denemeyi kesilmiş sayar.
// - Her kimlik kısa kimlik biçimindedir. Bu biçimde iki ad, büyük-küçük harf ayırmayan ya da Unicode adları
//   birleştiren bir dosya sisteminde de ancak karakter karakter aynıysa aynı dosyayı gösterir; aşağıdaki iki
//   karşılaştırma bu yüzden düz metin eşitliğidir.
// - (a) Kökler birbirinden farklıdır ("foo" görevinin 2. denemesi ile "foo.run2" görevinin 1. denemesi aynı kökü üretir).
// - (b) Hiçbir kök, başka bir kökün kenara alınmış adına eşit değildir ("foo.interrupted1" görevinin cevap dosyası,
//   "foo" görevinin kenara alınmış cevap dosyasından ayırt edilemez).
function stemProblem(ids, repeats = REPEATS_MAX) {
  if (!Array.isArray(ids)) throw new Error('stemProblem: ids bir liste olmalı');
  if (!(Number.isInteger(repeats) && repeats >= 1 && repeats <= REPEATS_MAX)) throw new Error(`stemProblem: repeats 1-${REPEATS_MAX} arası bir tam sayı olmalı`);
  for (const id of ids) if (typeof id !== 'string' || !SLUG_RE.test(id)) return `görev kimliği kısa kimlik biçiminde değil (a-z0-9._-, en çok 64 karakter): ${shown(id)}`;
  const owner = new Map();
  for (const id of ids) {
    for (let run = 1; run <= repeats; run++) {
      const stem = answerStem({ id, run });
      const trial = `${id}#${run}`;
      if (owner.has(stem)) return `${owner.get(stem)} ile ${trial} aynı dosya kökünü üretiyor (${stem})`;
      owner.set(stem, trial);
    }
  }
  for (const [stem, trial] of owner) {
    const m = SET_ASIDE_RE.exec(stem);
    if (m && owner.has(m[1])) return `${trial} denemesinin dosya kökü (${stem}), ${owner.get(m[1])} denemesinin kenara alınmış dosyalarının adıyla aynı`;
  }
  return null;
}

module.exports = { SLUG_RE, REPEATS_MAX, answerStem, ATTEMPT_FILE_EXTS, SET_ASIDE_TAGS, SET_ASIDE_RE, stemProblem };
