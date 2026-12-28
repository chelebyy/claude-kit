#!/usr/bin/env node
// PreToolUse hook: kayıtta (~/.claude/models/registry.json) "approved" olmayan bir modelin
// Claude Code araç çağrılarıyla kullanılmasını engeller.
// - Bash / PowerShell: `codex exec`, `codex review`, `claude -p` çağrılarındaki model bayrakları.
// - Agent: `model` parametresi ve codex:codex-rescue isteğindeki `--model`; claude bloğunda security rolündeki model (gölge deneme) Agent ile çağrılamaz.
// - Bash / PowerShell: `agy` (Antigravity) çağrısı; yalnızca bilgi komutları geçer (görev yazımı author.cjs ile).
// Değerlendirme çalıştırıcısı (node .../eval/run.cjs --model <aday>) bilerek denetlenmez; security
// rolündeki modelin adıyla birlikte codex de geçen her komut ise tek kalıba uymadıkça engellenir (README).
// Bu bir emniyet kemeridir: hook çökerse çağrı geçer ve uyarı gösterilir.
// Kapsam ve sınırlar: claude/models/README.md, "Engelin kapsamı".
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const CLAUDE_ALIASES = new Set(['opus', 'sonnet', 'haiku', 'fable']);
const DYNAMIC_RE = /[$`%]/;
const MAX_DEPTH = 32; // iç içe $( ) / bash -c sınırı; aşılırsa çağrı engellenir (denetlenemez)

// Sınır aşılınca ayrıştırmayı durdurur; check() bunu "denetlenemez" diye engeller (fail-closed).
function tooDeep() { const e = new Error('nesting too deep'); e.tooDeep = true; throw e; }
// Bir denetimde taranabilecek toplam karakter: kasıtlı kurulmuş girdiler (her seviyede farklı yorumlu
// iç içe kabuklar) taramayı katlayabilir; bütçe aşılırsa çağrı engellenir (hook zaman aşımına girip
// çağrıyı geçirmesin).
const SCAN_BUDGET = 4000000;
// Seçenek taramalarındaki toplam adım: aynı sözcük listesinde tekrarlanan kabuk adları (sh -o x sh -o x …)
// taramayı karesel yapabilir; adımlar da sınırlıdır.
const SCAN_STEPS = 20000000;
// Adım bütçesi işi sayar, süreyi değil: 20 milyon adım hızlı bir makinede bir saniyeden az, yavaş bir makinede hook'un
// 5 sn zaman aşımına (installer/core.mjs) yakın sürer. Seçenek taramaları bu yüzden saatle de sınırlıdır: süre dolunca
// çağrı aynı iletiyle engellenir. Saat her adımda okunmaz (pahalıdır): yapılan iş SCAN_CLOCK_WORK birimi geçtikçe
// okunur. Bir adım SCAN_STEP_WORK birimdir (sözcüksüz 16384 adımda bir okuma); taranan her sözcük ayrıca uzunluğu
// kadar birim sayılır, çünkü bir adımın maliyeti sözcüğün uzunluğuyla büyür: megabaytlarca tek bir sözcük birkaç yüz
// adımda saniyeler tutabilir ve yalnız adım sayan bir okuma ona hiç sıra getirmez.
// Saat tekdüzedir (performance.now): sistem saatinin geri ya da ileri alınması süre sınırını kapatmaz ya da
// yersiz yere doldurmaz.
// İkinci, daha geniş bir süre sınırı (SCAN_TOTAL_MS) taramanın bütününü kapsar: sözcüklere ayırma (lexOnce,
// lexOnceRaw), tekrarların atılması ve liste döngüsü de iş sayar. Çok sayıda kısa komuttan oluşan birkaç megabaytlık
// bir metin hiç adım atmadan saniyeler tutabilir. Bu sınır denetimin başından sayılır (taramadan önceki iş de süreden
// düşer) ve seçenek taramasınınkinden geniştir: büyük ama olağan bir komutun sözcüklere ayrılması yavaş bir makinede
// 2 saniyeyi geçer (ölçüldü: yaklaşık 3 milyon karakterlik tek bir codex komutu, yavaş CI koşucusunda 2175 ms) ve
// kendi kararını almalıdır; sözcüklere ayırma dar sınırın saatini okumaz. Dar sınır yine de taramanın başından
// sayılır: komutta kabuk adı varsa ve seçenek taraması saate baktığında 1,5 sn geçmişse çağrı onunla engellenir.
// scanUntil yalnızca check() içindeki tarama sürerken sonludur; dışarıdan doğrudan çağrılan lex() bu sınırla
// sınırlanmaz.
const SCAN_MS = 1500;
const SCAN_TOTAL_MS = 3500;
const SCAN_STEP_WORK = 64;
const SCAN_CLOCK_WORK = 16384 * SCAN_STEP_WORK;
const LEX_CHAR_WORK = 16;
const LEX_CALL_WORK = 256;
function tooComplex() { const e = new Error('command too complex'); e.tooComplex = true; throw e; }
let scanUntil = Infinity;
let scanWork = 0;
// Yapılan işi sayar ve iş SCAN_CLOCK_WORK'ü geçtikçe saate bakar. Yalnızca tooComplex fırlatır; çağrıldığı her yer
// check() içindeki taramanın (invocations) altındadır, hata orada engele çevrilir.
function spendWork(units) {
  scanWork += units;
  if (scanWork < SCAN_CLOCK_WORK) return;
  scanWork = 0;
  if (performance.now() > scanUntil) tooComplex();
}
// Bir bash heredoc'u güvenle okunamadığında (ayırıcı okunamaz, bitiş satırı yok ya da yalnızca \r'siz eşleşir, <<
// bir genişletme ya da aritmetik içinde olabilir) gövdenin nerede bittiği bilinemez: gövdeyi komut gibi okumak da
// güvenli değildir (gövdedeki bir kesme işareti tırnak açıp sonrasını gizler). Kalan metinde (tırnak ve ters bölüler
// atılarak) codex, claude ya da agy geçiyorsa komut engellenir.
const HEREDOC_GUARDED = /codex|claude|agy|antigravity/i;
function heredocUnclear() { const e = new Error('heredoc unclear'); e.heredocUnclear = true; throw e; }
// Heredoc bitiş satırı aramasının bir denetimdeki toplam işi (check() başında sıfırlanır; iç içe her betik ve gövde
// aynı sayacı kullanır).
let heredocWork = 0;
// lexOnceRaw'ın taradığı ters tırnak gövdeleri (bağlamıyla): aynı gövde iki okumada da çıkar ve iç içe
// seviyelerde katlanırdı (2^derinlik); bir kez taranır.
let rawSeen = new Set();

// Kayıt hesabın gerçek ev klasöründen okunur: bir projenin .claude/settings.json'daki env'i hook sürecine ulaşır
// (ölçüldü, 2026-12-19, Claude Code 2.1.353) ve ortam değişkeniyle verilen bir yol kaydı (ve yanındaki
// project-roles.json'u) projenin kendi dosyasıyla değiştirebilirdi. os.homedir() HOME/USERPROFILE'ı izler,
// os.userInfo() izlemez. Testler yolu hook komutunun --registry argümanıyla verir; argüman kullanıcı düzeyindeki
// hook komutunda yazılır, bir projenin ayarları onu değiştiremez.
// os.userInfo() hesap kaydı olmayan bir kullanıcıda (ör. konteyner) hata fırlatır: yol bir kez hesaplanır ve
// hata null olur; kayıt okunamamış sayılır ve model geçen çağrılar reddedilir (fail-closed).
let cachedRegistryPath;
function registryPath() {
  if (cachedRegistryPath !== undefined) return cachedRegistryPath;
  const i = process.argv.indexOf('--registry');
  if (i > 1 && typeof process.argv[i + 1] === 'string') cachedRegistryPath = process.argv[i + 1];
  else {
    try { cachedRegistryPath = path.join(os.userInfo().homedir, '.claude', 'models', 'registry.json'); } catch { cachedRegistryPath = null; }
  }
  return cachedRegistryPath;
}

function loadRegistry() {
  const p = registryPath();
  if (!p) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

// Projeye bağlı rollerin (scene-author) izinli proje klasörleri kayıtta değil, kullanıcı düzeyindeki ayrı bir
// dosyadadır (kayıt repoda yayımlanır, klasör yolları kişiseldir): kaydın yanındaki project-roles.json,
// biçimi { "<rol>": ["<mutlak klasör>", "<mutlak klasör ön eki>*", …] }. Dosya yoksa ya da bozuksa rol
// hiçbir klasörde kullanılamaz. Proje dosyaları bu listeyi değiştiremez.
function loadProjectRoles() {
  const p = registryPath();
  if (!p) return {};
  try {
    const v = JSON.parse(fs.readFileSync(path.join(path.dirname(p), 'project-roles.json'), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

// TOML değerinin dış tırnaklarını atar: model="x" ya da model='x' → x.
function unquote(v) {
  const s = String(v).trim();
  const m = s.match(/^(["'])([\s\S]*)\1$/);
  return m ? m[2] : s;
}

// ---------------------------------------------------------------------------------------------
// Kabuk sözcük ayırıcı. Komutu basit komutlara (her biri sözcük dizisi) böler.
// shell: 'bash' (kaçış karakteri \), 'ps' (PowerShell, kaçış `), 'cmd' (kaçış ^).
// - Tırnaklar sözcüğün parçasıdır ama metne girmez: "git commit -m \"... codex exec ...\"" içindeki
//   metin tek bir sözcüktür, komut sayılmaz.
// - $( … ) (bash ve PowerShell, tırnak içinde de) ile bash'te `…` gerçek komuttur: içi ayrı komut
//   olarak çıkarılır, dıştaki sözcüğe "$(…)" yer tutucusu girer.
// - Heredoc (<<X, <<-X, <<'X') ve PowerShell here-string (@' … '@, @" … "@) gövdeleri stdin'e giden
//   metindir; komut sayılmaz.
// ---------------------------------------------------------------------------------------------
// Komut iki kez taranır ve sonuçlar birleşir: bir taramada yorumlar atlanır, diğerinde # sıradan bir
// karakterdir. Yorumu atlamak, yorumdaki bir kesme işaretinin (# Don't …) tırnak sanılıp sonraki
// komutları gizlemesini önler; ama lexer kabuğun her yorum kuralını izlemez (${x:- #y}, <(…)#z,
// tipografik tırnaklar, ters tırnak sonu) ve yorum sandığı yerde kabuk komutu çalıştırabilir. İkinci
// tarama bu yorum kuralının hiç olmadığı davranıştır; birleşim ikisinin de gördüğü her şeyi görür.
// Bedeli: yorum içine yazılmış onaysız bir çağrı da engellenir.
// Tırnaksız (gerçek) yönlendirme işaretçisi: lexer gerçek < ve > karakterlerinin önüne koyar, tırnaklı
// '>' sıradan metin kalır. Heredoc sınırlayıcısı lexer'da tüketildiği için heredoc ayrı işaretlenir.
// Ham girdide bu karakter varsa denetim reddeder (bkz. check); iç içe betiklerde silinir.
const REDIR = '\u0001';
const HEREDOC = REDIR + 'heredoc';
const unmark = w => w.split(REDIR).join('');
// İşaretli yönlendirme sözcüğünün hedefi bitişik değilse (">", "2>", ">&") sonraki sözcük hedeftir.
// Yalnızca işaretli < > & | operatördür (tırnaklı '>' hedeftir). Bitişik yönlendirmelerde (2>&1>out) son
// operatöre bakılır: ondan sonra hedef kalmıyorsa hedef sonraki sözcüktür.
const redirTargetIsNext = w => {
  const k = w.lastIndexOf(REDIR);
  return k >= 0 && w.slice(k).replace(/^(?:\u0001[<>&|])+/, '') === '';
};

// Komut adı: baştaki yönlendirmeler ve hedefleri atlandıktan sonraki ilk sözcük (>/tmp/cat eval "…" içinde
// komut eval'dir, hedefin adı cat olsa da). Metin aracı denetimi buna bakar.
// Baştaki heredoc'ta ve bash'te atamaya benzeyen sözcükte durulur ve '' döner: komut metin aracı sayılmaz (yalnızca
// fazladan tarama). a=/cat eval "…" içinde komut eval'dir; tırnaklı "a=/x/sh" ise atama değil komut adıdır ve lexer
// tırnağı izlemediği için ikisi ayırt edilmez.
function commandWord(ws, shell) {
  for (let j = 0; j < ws.length; j++) {
    const w = ws[j];
    if (w === HEREDOC) return '';
    // a=/cat, a[b[0]]=/cat, a+=x: alt simgeler iç içe olabildiği için = içeren her sözcük atamaya benzer sayılır.
    if (shell === 'bash' && /^[A-Za-z_]/.test(w) && w.includes('=')) return '';
    if (w.includes(REDIR)) { if (redirTargetIsNext(w)) j++; continue; }
    return w;
  }
  return '';
}

function lex(src, shell) {
  // İki tarama yorum içermeyen girdide aynı listeleri üretir; tekrarlar atılır ki iç içe kabuklar
  // her seviyede iki kez taranmasın. Ham metin okuması (lexOnceRaw) ek taramadır: sonuç ikisinin birleşimidir.
  const seen = new Set();
  const out = [];
  rawSeen = new Set();
  const all = [...lexOnce(src, shell, true), ...lexOnce(src, shell, false)];
  // Tek tek eklenir: push(...x) argüman sınırını aşıp RangeError atardı (hook o zaman engellemez). Ek taramadaki
  // beklenmeyen bir hata da engeldir: üst işleyici onu "denetim yapılamadı" diye geçirirdi.
  // Ek taramanın kuralları yalnızca ters tırnakta ya da heredoc'ta (<<) devreye girer; ikisi yoksa sonucu
  // lexOnce'unkiyle aynıdır ve atlanır (büyük tek satırlık komutlarda süre ana lexer'ınkine iner).
  if (shell === 'bash' && (src.includes('`') || src.includes('<<'))) {
    try {
      for (const c of [true, false]) for (const words of lexOnceRaw(src, shell, c)) all.push(words);
    } catch (e) {
      if (e && (e.tooDeep || e.tooComplex || e.heredocUnclear)) throw e;
      tooComplex();
    }
  }
  for (const words of all) {
    const key = JSON.stringify(words);
    spendWork(SCAN_STEP_WORK + key.length);
    if (!seen.has(key)) { seen.add(key); out.push(words); }
  }
  return out;
}

// heredocBody: src bir tırnaksız heredoc gövdesidir; yalnızca $( … ) ve `…` ikameleri komut olarak
// taranır, geri kalanı (tırnaklar dahil) düz metindir.
function lexOnce(src, shell, comments, depth0 = 0, heredocBody = false) {
  spendWork(LEX_CALL_WORK + src.length);
  const out = [];
  const esc = shell === 'bash' ? '\\' : shell === 'ps' ? '`' : '^';
  // PowerShell kaçış dizileri gerçek karakterlere çevrilir (`n satır sonu, `t sekme …); aksi halde
  // base64 içine konan `n "n" harfi sanılıp kodlanmış betik denetimini atlatır.
  const PS_ESCAPES = { n: '\n', t: '\t', r: '\r', v: '\v', f: '\f', 0: '\0', a: '\x07', b: '\b', e: '\x1b' };
  const escaped = ch => (shell === 'ps' && Object.prototype.hasOwnProperty.call(PS_ESCAPES, ch) ? PS_ESCAPES[ch] : ch);
  let i = 0;

  // Satır sonuna gelindiğinde bekleyen heredoc gövdelerini geç. Bash gibi: önce gövdenin bittiği
  // sınırlayıcı satır ham satırlar üzerinden bulunur; tarama her durumda onun ardından sürer. Sınırlayıcı
  // tırnaksızsa (<<EOF) bash gövdedeki $( … ) ve `…` ikamelerini çalıştırır: bunlar yalnızca gövde
  // diliminin içinde taranır (kapanmamış bir ikame gövdenin dışına taşamaz). Tırnaklı gövde düz metindir.
  // Bitiş satırı aranan toplam metin denetim başına sınırlıdır (her satırda kapanmayan heredoc karesel olurdu):
  // aşılırsa denetim "çok karmaşık" diye reddedilir.
  // unclear(p): p'den sonraki metin güvenle okunamaz; korunan bir ad geçiyorsa engellenir. Kalan metin bir sonektir:
  // p'den sonra temiz bulunduysa daha sonraki her konum da temizdir (doğrusal).
  let clearFrom = Infinity;
  const unclear = p => {
    if (p >= clearFrom) return;
    heredocWork += src.length - p;
    if (heredocWork > 2 * SCAN_BUDGET) tooComplex();
    if (HEREDOC_GUARDED.test(src.slice(p).replace(/\\\r?\n/g, '').replace(/['"\\]/g, ''))) heredocUnclear();
    clearFrom = p;
  };
  function skipHeredocs(pending, depth) {
    for (const h of pending) {
      const start = i;
      let bodyEnd = src.length;
      let after = src.length;
      // Tırnaksız gövdede tek sayıda \ ile biten satır sonrakine birleşir (bash satır devamı); sınırlayıcı
      // birleşmiş mantıksal satırla karşılaştırılır (x\ + EOF = "xEOF", sınırlayıcı değildir). <<- için
      // bash önce fiziksel satırları birleştirir, baştaki sekmeleri birleşik satırdan bir kez siler.
      // Sondaki \ sayısı geriye doğru sayılır (düzenli ifade uzun \ dizilerinde karesel olurdu).
      let joined = '';
      let logicalStart = i;
      let found = false;
      for (let p = i; p < src.length;) {
        let end = src.indexOf('\n', p);
        if (end < 0) end = src.length;
        heredocWork += end - p + 1;
        if (heredocWork > 2 * SCAN_BUDGET) tooComplex();
        const rawCr = src.slice(p, end);
        const raw = rawCr.replace(/\r$/, '');
        // Satır devamı bash'teki gibi ham satıra göre: \ ardından \r gelirse devam değildir.
        let k = rawCr.length;
        while (k > 0 && rawCr.charCodeAt(k - 1) === 92) k--;
        if (!h.quoted && (rawCr.length - k) % 2 === 1) { joined += rawCr.slice(0, -1); p = end + 1; continue; }
        // bash satırı \r ile birlikte karşılaştırır. Yalnızca \r'siz hali eşleşirse bash gövdeyi orada bitirmez:
        // belirsiz sayılır.
        const logical = joined + raw;
        const logicalCr = joined + rawCr;
        const cut = t => (h.strip ? t.replace(/^\t+/, '') : t);
        if (cut(logicalCr) === h.delim) { found = true; bodyEnd = logicalStart; after = Math.min(end + 1, src.length); break; }
        if (cut(logical) === h.delim) unclear(start);
        joined = '';
        p = end + 1;
        logicalStart = p;
      }
      // Bitiş satırı yoksa ayırıcı bash'ten farklı okunmuş olabilir: belirsizdir. Kalan metin yine komut olarak
      // okunur; aynı satırdaki sonraki heredoc'lar aranmaz.
      if (!found) { unclear(start); i = start; break; }
      if (!h.quoted && bodyEnd > start) {
        for (const w of lexOnce(src.slice(start, bodyEnd), shell, comments, depth, true)) out.push(w);
      }
      i = after;
    }
    pending.length = 0;
  }

  // Bir komut listesi okur; endChar (')' ya da '`') görülünce döner.
  // arith: liste $(( … )) ya da (( … )) içindedir (orada << kaydırma işlecidir, heredoc değildir) ya da açık bir
  // ${ … } veya $[ … ] içinde ya da böyle bir listenin içinde başlar (bash ( ; | gibi karakterleri genişletmenin
  // parçası okur): << belirsizdir. inner() iç içe listeye geçecek değerdir.
  function list(endChar, depth, arith = false) {
    let words = [];
    let word = null;
    // Sözcüğün yönlendirme işareti taşıyıp taşımadığı ve son iki karakteri eklenen parçadan izlenir: her
    // & | < > karakterinde büyüyen sözcüğün tamamını taramak (düzenli ifade, includes) karesel olurdu.
    let wordRedir = false;
    let redirAdds = 0; // sözcüğe eklenen yönlendirme işaretli parça sayısı (süreç ikamesinde öneki ayırmak için)
    let beforeRedir = null; // son yönlendirme parçası eklenmeden önceki sözcük (kopyalamadan öneki geri almak için)
    let tail1 = '', tail2 = ''; // sözcüğün sondan ikinci ve son karakteri (metin kurmadan)
    const pending = [];
    // Bu listede açık kalan ${ ve $[ genişletmelerinin kapanışları (yığın): içlerinde << heredoc değildir (bash
    // boşluk ve ; dahil hepsini genişletmenin parçası okur, bu yüzden sözcük bitince sıfırlanmaz). Yalnızca en
    // içtekinin kapanışı yığından düşer (${x/]/…} içindeki ] bir şey kapatmaz); bash $[ … ] içinde düz [ … ]
    // çiftlerini de sayar ($[a[0] << 1]), ${ … } içinde düz { saymaz. Kaçışlı ve tırnaklı karakterler sayılmaz
    // (\} kapatmaz, \${ açmaz).
    const paramStack = [];
    let lastCh = '';
    const inner = () => arith || paramStack.length > 0;
    const add = (s, quotedPiece = false) => {
      if (quotedPiece) lastCh = '';
      for (let k = 0; !quotedPiece && k < s.length; k++) {
        const ch = s[k];
        if (ch === '{' && lastCh === '$') paramStack.push('}');
        else if (ch === '[' && (lastCh === '$' || paramStack[paramStack.length - 1] === ']')) paramStack.push(']');
        else if (paramStack.length && ch === paramStack[paramStack.length - 1]) paramStack.pop();
        lastCh = ch;
      }
      const prev = word;
      word = (word === null ? '' : word) + s;
      if (s.includes(REDIR)) { beforeRedir = prev; wordRedir = true; redirAdds++; }
      if (s.length >= 2) { tail1 = s[s.length - 2]; tail2 = s[s.length - 1]; } else if (s.length === 1) { tail1 = tail2; tail2 = s; }
    };
    // lastCh sözcük sınırında sıfırlanır: $ ve { ayrı sözcüklerdeyse (true $ {) genişletme açılmaz.
    const flushWord = () => { if (word !== null) words.push(word); word = null; wordRedir = false; redirAdds = 0; beforeRedir = null; tail1 = ''; tail2 = ''; lastCh = ''; };
    const flushCmd = () => { flushWord(); if (words.length) out.push(words); words = []; };

    while (i < src.length) {
      spendWork(LEX_CHAR_WORK);
      const c = src[i];
      // Liste aynı satırda kapanırsa ((cat <<EOF), $(cat <<EOF)) bash gövdeyi sonraki satırdan okur; bu liste onu
      // okuyamaz ve gövde komut gibi taranırdı (gövdedeki kesme işareti sonrasını gizler): kalan metin belirsizdir.
      // bash $( … ) ve ( … ) içinde ${ … } ile $[ … ]'yi eşleşen çift olarak okur: açık genişletmedeki ) listeyi
      // kapatmaz, genişletmenin parçasıdır ($(echo ${x/)/<<EOF} …)).
      // Yığın kabaca izlendiği için bu okuma da belirsiz sayılır.
      if (endChar === ')' && c === ')' && paramStack.length) { unclear(i); add(c); i++; continue; }
      if (endChar && c === endChar) { if (pending.length) unclear(i); i++; flushCmd(); return; }
      if (c === '\n') { i++; flushCmd(); if (pending.length) skipHeredocs(pending, depth); continue; }
      if (c === esc) {
        if (src[i + 1] === '\n') { i += 2; continue; } // satır devamı
        if (src[i + 1] === '\r' && src[i + 2] === '\n') { i += 3; continue; }
        if (i + 1 < src.length) add(escaped(src[i + 1]), true);
        i += 2; continue;
      }
      // Yorumlar (yalnızca comments taramasında; bkz. lex): bash ve PowerShell'de sözcük başındaki #
      // satır sonuna kadar (bash ters tırnak içindeyse kapanış ters tırnağına kadar), PowerShell'de
      // <# … #> bloğu. Sözcüğün ortasındaki # (a#b, $#) sözcüğün parçasıdır.
      if (comments && shell === 'ps' && c === '<' && src[i + 1] === '#' && word === null) {
        const end = src.indexOf('#>', i + 2);
        i = end < 0 ? src.length : end + 2;
        continue;
      }
      if (comments && c === '#' && shell !== 'cmd' && word === null) {
        while (i < src.length && src[i] !== '\n' && !(endChar === '`' && src[i] === '`')) i++;
        continue;
      }
      if (c === "'") { i++; add(single(), true); continue; }
      if (c === '"') { i++; add(double(depth), true); continue; }
      if (c === '$' && src[i + 1] === '(' && shell !== 'cmd') {
        const ar = inner() || src[i + 2] === '(';
        i += 2; add('$(…)');
        // Sınırda iç içe inmeyi bırak ama metni atlama: içerik bu listede düz komut olarak taranır.
        if (depth < MAX_DEPTH) list(')', depth + 1, ar); else tooDeep();
        continue;
      }
      if (c === '`' && shell === 'bash') {
        i++; add('`…`');
        if (depth < MAX_DEPTH) list('`', depth + 1, inner()); else tooDeep();
        continue;
      }
      if (shell === 'bash' && c === '<' && src[i + 1] === '<' && src[i + 2] === '<') { i += 3; flushWord(); words.push(REDIR + '<' + REDIR + '<' + REDIR + '<'); continue; } // here-string <<<: sonraki sözcük stdin
      // ${ … }, $[ … ], $(( … )), (( … )) içinde << kaydırma ya da genişletmenin parçasıdır, heredoc değildir; bu
      // bağlam yalnızca kabaca izlendiği için (kaçışlar, iç içe listeler) belirsiz sayılır.
      if (shell === 'bash' && c === '<' && src[i + 1] === '<' && (arith || paramStack.length)) unclear(i);
      if (shell === 'bash' && c === '<' && src[i + 1] === '<' && !arith && !paramStack.length) {
        // bash ayırıcı olarak sözcüğün tamamını alır (boşluğa ya da ; & | < > ( ) karakterine kadar); tırnaklar ve
        // ters bölüler kaldırılır, biri varsa gövde genişletilmez: <<x/cat → x/cat, <<EOF"x" → EOFx, <<x\cat → xcat.
        // Kısa okunan ayırıcı gövdeyi bash'in bitirdiği satırdan sonra da sürdürüp sonraki komutları gizliyordu.
        let j = i + 2;
        const strip = src[j] === '-';
        if (strip) j++;
        while (src[j] === ' ' || src[j] === '\t') j++;
        // Kurallar bash'inki: ters bölü + satır sonu (tırnaksız ve çift tırnak içinde) silinir; çift tırnak içinde
        // ters bölü yalnızca " \ $ ` önünde kaçıştır; tek tırnak içi düzdür. Kapanmayan tırnakta heredoc sayılmaz
        // (bash sözdizimi hatası verir; metin her zamanki gibi taranır). Her adımda j ilerler: doğrusal.
        // $"…" çift tırnak gibi, $'…' tek tırnak gibi okunur ($ düşer; $'…' içinde \' ve \\ çözülür). Okunamayan
        // ayırıcıda (başka bir ANSI-C kaçışı, $( ${ $[ ya da ters tırnak, tırnak içinde de; kapanmayan tırnak; boş
        // sözcük) heredoc sayılmaz ve kalan metin belirsizdir.
        const dstart = j;
        let delim = '', quoted = false, ok = true;
        while (ok && j < src.length) {
          let d = src[j];
          if (d === '\\' && src[j + 1] === '\n') { j += 2; continue; }
          // extglob açıkken @( *( +( ?( !( ayırıcının parçasıdır; kapalıyken ( sözdizimi hatasıdır: ikisinde de okunamaz.
          if (d === '(') { ok = false; break; }
          if (/[ \t\n;&|<>)]/.test(d)) break;
          if (d === '$' && src[j + 1] === "'") {
            quoted = true; j += 2;
            let closed = false;
            while (j < src.length) {
              const q = src[j];
              if (q === "'") { closed = true; j++; break; }
              if (q === '\\') {
                const n = src[j + 1];
                if (n === "'" || n === '\\') { delim += n; j += 2; continue; }
                closed = false; break;
              }
              delim += q; j++;
            }
            if (!closed) { ok = false; break; }
            continue;
          }
          if (d === '$' && src[j + 1] === '"') { j++; d = '"'; }
          if (d === '`' || (d === '$' && /['"({[]/.test(src[j + 1] ?? ''))) { ok = false; break; }
          if (d === "'") {
            const e = src.indexOf("'", j + 1);
            if (e < 0) { ok = false; break; }
            delim += src.slice(j + 1, e); quoted = true; j = e + 1; continue;
          }
          if (d === '"') {
            quoted = true; j++;
            let closed = false;
            while (j < src.length) {
              const q = src[j];
              if (q === '"') { closed = true; j++; break; }
              if (q === '`' || (q === '$' && /[({[]/.test(src[j + 1] ?? ''))) break;
              if (q === '\\' && j + 1 < src.length) {
                const n = src[j + 1];
                if (n === '\n') { j += 2; continue; }
                if (n === '"' || n === '\\' || n === '$' || n === '`') { delim += n; j += 2; continue; }
              }
              delim += q; j++;
            }
            if (!closed) { ok = false; break; }
            continue;
          }
          if (d === '\\') { quoted = true; delim += src[j + 1] ?? ''; j += 2; continue; }
          delim += d; j++;
        }
        if (ok && j > dstart && (delim !== '' || quoted)) {
          pending.push({ strip, delim, quoted });
          flushWord(); words.push(HEREDOC); i = j; continue;
        }
        unclear(i);
      }
      if (shell === 'ps' && c === '@' && (src[i + 1] === "'" || src[i + 1] === '"') && /^[ \t]*\r?\n/.test(src.slice(i + 2, i + 40))) {
        const close = '\n' + src[i + 1] + '@';
        const end = src.indexOf(close, i);
        add('@HERESTRING');
        i = end < 0 ? src.length : end + close.length;
        continue;
      }
      // PowerShell argüman kipinde komutun ortasındaki (ifade) değeri argüman olur: genişletilebilir yer
      // tutucu olarak eklenir (güvenlik sözleşmesi reddeder), içi yine komut olarak taranır.
      // bash süreç ikamesi <(…) / >(…): yönlendirme değil, bir dosya yoluna genişleyen sözcük parçasıdır
      // (cat <(x), codex exec -o >(cat) -c …, -o 2>(cat): argüman 2/dev/fd/N, >/>(cat): hedef //dev/fd/N).
      // Genişletilebilir yer tutucu olur (codex argümanında reddedilir), içi komut olarak taranır ve çağrı
      // bölünmez: ) sonrasındaki sözcükler hâlâ aynı komutun argümanıdır. Sözcükteki tek yönlendirme bu
      // işaretse (>(, 2>() işaret atılır ve sözcük argüman olur; sözcük zaten bir yönlendirmenin hedefiyse
      // (>/>() olduğu gibi kalır. Önek kopyalanmadan geri alınır; tarama doğrusal kalır.
      if (c === '(' && shell === 'bash' && word !== null && tail1 === REDIR && (tail2 === '<' || tail2 === '>')) {
        if (redirAdds === 1) {
          // Önek kopyalanmaz (x>(y)>(y)… zincirinde her kesim büyüyen sözcüğü kopyalayıp karesel oluyordu).
          word = beforeRedir === '' ? null : beforeRedir; wordRedir = false; redirAdds = 0; beforeRedir = null; tail1 = ''; tail2 = '';
        }
        i++; add('$(…)');
        if (depth < MAX_DEPTH) list(')', depth + 1, inner()); else tooDeep();
        continue;
      }
      if (c === '(' && shell === 'ps' && (words.length || word !== null)) { i++; add('$(…)'); if (depth < MAX_DEPTH) list(')', depth + 1, inner()); else tooDeep(); continue; }
      // bash extglob (+(…), @(…), !(…), ?(…), *(…)): sözcüğün parçasıdır ve çalışırken dosya adlarına
      // genişler (+(-m|x) → -m x). Genişletilebilir yer tutucu eklenir (codex argümanında reddedilir); içi
      // yine komut olarak taranır. Gruptan sonra sözcük bölünür: ?(x)codex içindeki codex program adı olarak
      // görünür kalsın (yoksa program adı gizlenir ve çağrı denetlenmez).
      if (c === '(' && shell === 'bash' && word !== null && /[+@!?*]$/.test(word)) { i++; add('$(…)'); if (depth < MAX_DEPTH) list(')', depth + 1, inner()); else tooDeep(); flushWord(); continue; }
      if (c === '(') { i++; flushCmd(); if (depth < MAX_DEPTH) list(')', depth + 1, inner() || src[i] === '('); else tooDeep(); continue; }
      // >&, <&, 2>&1, &>log, &>>log: & yönlendirmenin parçasıdır, komut ayırıcı değil (yoksa sonraki
      // sözcükler çağrının dışında kalır: codex exec 2>&1 -m <onaysız> denetlenmezdi).
      // Yalnızca lexer'ın işaretlediği (tırnaksız) < ya da > sonrası: tırnaklı "x>"& yine ayırıcıdır.
      if ((c === '&' || c === '|') && word !== null && tail1 === REDIR && (tail2 === '<' || tail2 === '>')) { add(REDIR + c); i++; continue; }
      // &>log: önündeki sözcük ayrı bir argümandır (codex&>x exec …: program codex, yönlendirme &>x).
      // cmd'de &> yönlendirme değildir: & komut ayırıcıdır (aşağıda).
      if (c === '&' && src[i + 1] === '>' && shell !== 'cmd') { flushWord(); add(REDIR + c); i++; continue; }
      // Gerçek yönlendirme: önündeki sözcük yalnızca dosya tanımlayıcısı (2>, &>, *>) değilse ayrı bir
      // argümandır (-o>x: argüman -o, yönlendirme >x).
      if (c === '>' || c === '<') {
        // bash'te x<(…), -o2>(…), {a}>(…) tek sözcüktür (süreç ikamesi sözcüğün parçası): sözcük bölünmez.
        if (word !== null && !wordRedir && !(shell === 'bash' && src[i + 1] === '(') && !/^(?:\d+|&|\*)$/.test(word)) flushWord();
        add(REDIR + c); i++; continue;
      }
      if (c === ';' || c === '&' || c === '|' || c === ')') { i++; flushCmd(); continue; }
      if (c === ',' && shell === 'ps') { i++; flushWord(); continue; } // PowerShell dizi elemanları: 'a','b'
      if (c === ' ' || c === '\t' || c === '\r') { i++; flushWord(); continue; }
      add(c); i++;
    }
    flushCmd();
  }

  function single() {
    let s = '';
    while (i < src.length) {
      spendWork(LEX_CHAR_WORK);
      const c = src[i++];
      if (c === "'") {
        if (shell === 'ps' && src[i] === "'") { s += "'"; i++; continue; } // PowerShell: '' → '
        return s;
      }
      s += c;
    }
    return s;
  }

  function double(depth) {
    let s = '';
    while (i < src.length) {
      spendWork(LEX_CHAR_WORK);
      const c = src[i];
      if (c === '"') {
        i++;
        if (shell === 'ps' && src[i] === '"') { s += '"'; i++; continue; } // PowerShell: "" → "
        return s;
      }
      if (shell === 'bash' && c === '\\' && /["\\$`\n]/.test(src[i + 1] || '')) { s += src[i + 1]; i += 2; continue; }
      if (shell === 'ps' && c === '`' && i + 1 < src.length) { s += escaped(src[i + 1]); i += 2; continue; }
      if (shell !== 'cmd' && c === '$' && src[i + 1] === '(') {
        const ar = src[i + 2] === '(';
        i += 2; s += '$(…)';
        // Sınırda dizgiyi burada bitir: kalan metin komut olarak taranır, atlanmaz.
        if (depth < MAX_DEPTH) list(')', depth + 1, ar); else tooDeep();
        continue;
      }
      if (shell === 'bash' && c === '`') {
        i++; s += '`…`';
        if (depth < MAX_DEPTH) list('`', depth + 1); else tooDeep();
        continue;
      }
      s += c; i++;
    }
    return s;
  }

  if (heredocBody) {
    while (i < src.length) {
      spendWork(LEX_CHAR_WORK);
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '$' && src[i + 1] === '(') { const ar = src[i + 2] === '('; i += 2; if (depth0 < MAX_DEPTH) list(')', depth0 + 1, ar); else tooDeep(); continue; }
      if (c === '`') { i++; if (depth0 < MAX_DEPTH) list('`', depth0 + 1); else tooDeep(); continue; }
      i++;
    }
  } else list(null, depth0);
  return out;
}

// Ham metin okuması (lexOnce'un yanında ek tarama): bash'in ham metinde bulduğu sınırları izler (ters tırnak
// ikamesinin sonu ilk kaçışsız `, $( … ) içinde EOF) satırı, dıştaki heredoc'un iç içe ( … ) içinde okunması).
// lex() iki okumanın birleşimini kullanır: biri engellerse komut engellenir, böylece bu tarama lexOnce'un
// engellediği hiçbir şeye izin veremez, yalnızca ek engel getirir.
function lexOnceRaw(src, shell, comments, depth0 = 0, heredocBody = false) {
  spendWork(LEX_CALL_WORK + src.length);
  const out = [];
  const esc = shell === 'bash' ? '\\' : shell === 'ps' ? '`' : '^';
  // PowerShell kaçış dizileri gerçek karakterlere çevrilir (`n satır sonu, `t sekme …); aksi halde
  // base64 içine konan `n "n" harfi sanılıp kodlanmış betik denetimini atlatır.
  const PS_ESCAPES = { n: '\n', t: '\t', r: '\r', v: '\v', f: '\f', 0: '\0', a: '\x07', b: '\b', e: '\x1b' };
  const escaped = ch => (shell === 'ps' && Object.prototype.hasOwnProperty.call(PS_ESCAPES, ch) ? PS_ESCAPES[ch] : ch);
  let i = 0;

  // Satır sonuna gelindiğinde bekleyen heredoc gövdelerini geç. Bash gibi: önce gövdenin bittiği
  // sınırlayıcı satır ham satırlar üzerinden bulunur; tarama her durumda onun ardından sürer. Sınırlayıcı
  // tırnaksızsa (<<EOF) bash gövdedeki $( … ) ve `…` ikamelerini çalıştırır: bunlar yalnızca gövde
  // diliminin içinde taranır (kapanmamış bir ikame gövdenin dışına taşamaz). Tırnaklı gövde düz metindir.
  // Bitiş satırı aranan toplam metin denetim başına sınırlıdır (her satırda kapanmayan heredoc karesel olurdu):
  // aşılırsa denetim "çok karmaşık" diye reddedilir.
  // unclear(p): p'den sonraki metin güvenle okunamaz; korunan bir ad geçiyorsa engellenir. Kalan metin bir sonektir:
  // p'den sonra temiz bulunduysa daha sonraki her konum da temizdir (doğrusal).
  let clearFrom = Infinity;
  const unclear = p => {
    if (p >= clearFrom) return;
    heredocWork += src.length - p;
    if (heredocWork > 2 * SCAN_BUDGET) tooComplex();
    if (HEREDOC_GUARDED.test(src.slice(p).replace(/\\\r?\n/g, '').replace(/['"\\]/g, ''))) heredocUnclear();
    clearFrom = p;
  };
  // csub: heredoc bir $( … ) ya da <( … ) içindedir (araya düz ( … ) ya da { … } girse de). bash 5.3 orada
  // sınırlayıcıyla başlayıp sonra ) içeren bir satırda (EOF), EOF ), EOFx)) heredoc'u bitirir ve satırın kalanını
  // komut okur: heredoc orada biter ve satır komut olarak taranır (E sözcük, ) listeyi kapatır); ayrıca belirsizdir.
  // Adı gizli bir çağrı (cmd /c co^dex) unclear()'ın ad denetiminden geçtiği için gövde sayılmamalıdır. En dıştaki
  // düz ( … ) alt kabukta bu satır gövdedir.
  function skipHeredocs(pending, depth, csub = false) {
    for (const h of pending) {
      const start = i;
      let bodyEnd = src.length;
      let after = src.length;
      // Tırnaksız gövdede tek sayıda \ ile biten satır sonrakine birleşir (bash satır devamı); sınırlayıcı
      // birleşmiş mantıksal satırla karşılaştırılır (x\ + EOF = "xEOF", sınırlayıcı değildir). <<- için
      // bash önce fiziksel satırları birleştirir, baştaki sekmeleri birleşik satırdan bir kez siler.
      // Sondaki \ sayısı geriye doğru sayılır (düzenli ifade uzun \ dizilerinde karesel olurdu).
      let joined = '';
      let logicalStart = i;
      let found = false;
      let csubEnd = false;
      for (let p = i; p < src.length;) {
        let end = src.indexOf('\n', p);
        if (end < 0) end = src.length;
        heredocWork += end - p + 1;
        if (heredocWork > 2 * SCAN_BUDGET) tooComplex();
        const rawCr = src.slice(p, end);
        const raw = rawCr.replace(/\r$/, '');
        // Satır devamı bash'teki gibi ham satıra göre: \ ardından \r gelirse devam değildir.
        let k = rawCr.length;
        while (k > 0 && rawCr.charCodeAt(k - 1) === 92) k--;
        if (!h.quoted && (rawCr.length - k) % 2 === 1) { joined += rawCr.slice(0, -1); p = end + 1; continue; }
        // bash satırı \r ile birlikte karşılaştırır. Yalnızca \r'siz hali eşleşirse bash gövdeyi orada bitirmez:
        // belirsiz sayılır.
        const logical = joined + raw;
        const logicalCr = joined + rawCr;
        const cut = t => (h.strip ? t.replace(/^\t+/, '') : t);
        if (cut(logicalCr) === h.delim) { found = true; bodyEnd = logicalStart; after = Math.min(end + 1, src.length); break; }
        if (cut(logical) === h.delim) unclear(start);
        if (csub) {
          const t = cut(logical);
          if (t.startsWith(h.delim) && t.indexOf(')', h.delim.length) >= 0) {
            unclear(start);
            found = true; csubEnd = true; bodyEnd = logicalStart; after = logicalStart; break;
          }
        }
        joined = '';
        p = end + 1;
        logicalStart = p;
      }
      // Bitiş satırı yoksa ayırıcı bash'ten farklı okunmuş olabilir: belirsizdir. Kalan metin yine komut olarak
      // okunur; aynı satırdaki sonraki heredoc'lar aranmaz.
      if (!found) { unclear(start); i = start; break; }
      if (!h.quoted && bodyEnd > start) {
        for (const w of lexOnceRaw(src.slice(start, bodyEnd), shell, comments, depth, true)) out.push(w);
      }
      i = after;
      // EOF) satırı $( … ) listesini de kapatır; aynı satırda bekleyen öteki heredoc'ları bash sonraki satırdan
      // okur, bu tarama okuyamaz: komut adı gizli olabileceği için ad denetimi yetmez, engellenir.
      if (csubEnd) { if (h !== pending[pending.length - 1]) heredocUnclear(); break; }
    }
    pending.length = 0;
  }

  // Bir komut listesi okur; endChar (')') görülünce döner.
  // arith: liste $(( … )) ya da (( … )) içindedir (orada << kaydırma işlecidir, heredoc değildir) ya da açık bir
  // ${ … } veya $[ … ] içinde ya da böyle bir listenin içinde başlar (bash ( ; | gibi karakterleri genişletmenin
  // parçası okur): << belirsizdir. inner() iç içe listeye geçecek değerdir.
  // outer: dıştaki listenin bekleyen heredoc'ları. bash komut konumundaki düz bir ( … ) alt kabuğunda onların
  // gövdesini alt kabuğun içindeki ilk satır sonundan okur (cat <<EOF; ( ⏎ gövde ⏎ EOF ⏎ …); ((, ${x/( , $[( ,
  // [[ =~ ( ve a[( içinde ( eşleşen çift olarak okunur ve gövde kapanış satırından sonra gelir. Komut konumunu
  // lexer güvenle bilemez ([[ x =~ a|( , a[1|( ): outer beklerken iç listede biten satır her zaman belirsizdir.
  // Bu tarama gövdeyi alt kabuktaki gibi orada okur; eşleşen çift okumasını lexOnce yapar (birleşim).
  // $( … ) ve <( … ) outer almaz (bash orada okumaz).
  // csub: liste bir $( … ) ya da <( … ) içindedir (skipHeredocs'a bak); düz ( … ) bunu dıştaki listeden alır.
  function list(endChar, depth, arith = false, outer = null, csub = endChar === ')') {
    let words = [];
    let word = null;
    // Sözcüğün yönlendirme işareti taşıyıp taşımadığı ve son iki karakteri eklenen parçadan izlenir: her
    // & | < > karakterinde büyüyen sözcüğün tamamını taramak (düzenli ifade, includes) karesel olurdu.
    let wordRedir = false;
    let redirAdds = 0; // sözcüğe eklenen yönlendirme işaretli parça sayısı (süreç ikamesinde öneki ayırmak için)
    let beforeRedir = null; // son yönlendirme parçası eklenmeden önceki sözcük (kopyalamadan öneki geri almak için)
    let tail1 = '', tail2 = ''; // sözcüğün sondan ikinci ve son karakteri (metin kurmadan)
    const pending = [];
    // Bu listede açık kalan ${ ve $[ genişletmelerinin kapanışları (yığın): içlerinde << heredoc değildir (bash
    // boşluk ve ; dahil hepsini genişletmenin parçası okur, bu yüzden sözcük bitince sıfırlanmaz). Yalnızca en
    // içtekinin kapanışı yığından düşer (${x/]/…} içindeki ] bir şey kapatmaz); bash $[ … ] içinde düz [ … ]
    // çiftlerini de sayar ($[a[0] << 1]), ${ … } içinde düz { saymaz. Kaçışlı ve tırnaklı karakterler sayılmaz
    // (\} kapatmaz, \${ açmaz).
    const paramStack = [];
    let lastCh = '';
    const inner = () => arith || paramStack.length > 0;
    const add = (s, quotedPiece = false) => {
      if (quotedPiece) lastCh = '';
      for (let k = 0; !quotedPiece && k < s.length; k++) {
        const ch = s[k];
        if (ch === '{' && lastCh === '$') paramStack.push('}');
        else if (ch === '[' && (lastCh === '$' || paramStack[paramStack.length - 1] === ']')) paramStack.push(']');
        else if (paramStack.length && ch === paramStack[paramStack.length - 1]) paramStack.pop();
        lastCh = ch;
      }
      const prev = word;
      word = (word === null ? '' : word) + s;
      if (s.includes(REDIR)) { beforeRedir = prev; wordRedir = true; redirAdds++; }
      if (s.length >= 2) { tail1 = s[s.length - 2]; tail2 = s[s.length - 1]; } else if (s.length === 1) { tail1 = tail2; tail2 = s; }
    };
    // lastCh sözcük sınırında sıfırlanır: $ ve { ayrı sözcüklerdeyse (true $ {) genişletme açılmaz.
    const flushWord = () => { if (word !== null) words.push(word); word = null; wordRedir = false; redirAdds = 0; beforeRedir = null; tail1 = ''; tail2 = ''; lastCh = ''; };
    const flushCmd = () => { flushWord(); if (words.length) out.push(words); words = []; };

    while (i < src.length) {
      spendWork(LEX_CHAR_WORK);
      const c = src[i];
      // Liste aynı satırda kapanırsa ((cat <<EOF), $(cat <<EOF)) bash gövdeyi sonraki satırdan okur; bu liste onu
      // okuyamaz ve gövde komut gibi taranırdı (gövdedeki kesme işareti sonrasını gizler): kalan metin belirsizdir.
      // bash $( … ) ve ( … ) içinde ${ … } ile $[ … ]'yi eşleşen çift olarak okur: açık genişletmedeki ) listeyi
      // kapatmaz, genişletmenin parçasıdır ($(echo ${x/)/<<EOF} …)).
      // Yığın kabaca izlendiği için bu okuma da belirsiz sayılır.
      if (endChar === ')' && c === ')' && paramStack.length) { unclear(i); add(c); i++; continue; }
      if (endChar && c === endChar) { if (pending.length) unclear(i); i++; flushCmd(); return; }
      if (c === '\n') {
        i++; flushCmd();
        // outer beklerken: belirsizdir ve bu okuma bash'in komut konumundaki alt kabuk okumasını izler (gövde burada
        // okunur). Eşleşen çift okumasını ((, [[ =~ (, a[() lexOnce izler; ikisinin birleşimi iki durumu da kapsar.
        if (outer && outer.length) unclear(i);
        const all = outer && outer.length ? outer.splice(0).concat(pending.splice(0)) : pending;
        // Açık bir ${ … } ya da $[ … ] satırlara yayılırsa bash gövdeyi genişletme kapandıktan sonraki satırdan okur.
        if (all.length && paramStack.length) unclear(i);
        else if (all.length) skipHeredocs(all, depth, csub);
        continue;
      }
      if (c === esc) {
        if (src[i + 1] === '\n') { i += 2; continue; } // satır devamı
        if (src[i + 1] === '\r' && src[i + 2] === '\n') { i += 3; continue; }
        if (i + 1 < src.length) add(escaped(src[i + 1]), true);
        i += 2; continue;
      }
      // Yorumlar (yalnızca comments taramasında; bkz. lex): bash ve PowerShell'de sözcük başındaki #
      // satır sonuna kadar (ters tırnak dilimi ayrı tarandığı için onun sonunda da biter), PowerShell'de
      // <# … #> bloğu. Sözcüğün ortasındaki # (a#b, $#) sözcüğün parçasıdır.
      if (comments && shell === 'ps' && c === '<' && src[i + 1] === '#' && word === null) {
        const end = src.indexOf('#>', i + 2);
        i = end < 0 ? src.length : end + 2;
        continue;
      }
      if (comments && c === '#' && shell !== 'cmd' && word === null) {
        while (i < src.length && src[i] !== '\n') i++;
        continue;
      }
      if (c === "'") { i++; add(single(), true); continue; }
      if (c === '"') { i++; add(double(depth), true); continue; }
      if (c === '$' && src[i + 1] === '(' && shell !== 'cmd') {
        const ar = inner() || src[i + 2] === '(';
        i += 2; add('$(…)');
        // Sınırda iç içe inmeyi bırak ama metni atlama: içerik bu listede düz komut olarak taranır.
        if (depth < MAX_DEPTH) list(')', depth + 1, ar); else tooDeep();
        continue;
      }
      if (c === '`' && shell === 'bash') { i++; add('`…`'); backtick(depth, false); continue; }
      if (shell === 'bash' && c === '<' && src[i + 1] === '<' && src[i + 2] === '<') { i += 3; flushWord(); words.push(REDIR + '<' + REDIR + '<' + REDIR + '<'); continue; } // here-string <<<: sonraki sözcük stdin
      // ${ … }, $[ … ], $(( … )), (( … )) içinde << kaydırma ya da genişletmenin parçasıdır, heredoc değildir; bu
      // bağlam yalnızca kabaca izlendiği için (kaçışlar, iç içe listeler) belirsiz sayılır.
      if (shell === 'bash' && c === '<' && src[i + 1] === '<' && (arith || paramStack.length)) unclear(i);
      if (shell === 'bash' && c === '<' && src[i + 1] === '<' && !arith && !paramStack.length) {
        // bash ayırıcı olarak sözcüğün tamamını alır (boşluğa ya da ; & | < > ( ) karakterine kadar); tırnaklar ve
        // ters bölüler kaldırılır, biri varsa gövde genişletilmez: <<x/cat → x/cat, <<EOF"x" → EOFx, <<x\cat → xcat.
        // Kısa okunan ayırıcı gövdeyi bash'in bitirdiği satırdan sonra da sürdürüp sonraki komutları gizliyordu.
        let j = i + 2;
        const strip = src[j] === '-';
        if (strip) j++;
        while (src[j] === ' ' || src[j] === '\t') j++;
        // Kurallar bash'inki: ters bölü + satır sonu (tırnaksız ve çift tırnak içinde) silinir; çift tırnak içinde
        // ters bölü yalnızca " \ $ ` önünde kaçıştır; tek tırnak içi düzdür. Kapanmayan tırnakta heredoc sayılmaz
        // (bash sözdizimi hatası verir; metin her zamanki gibi taranır). Her adımda j ilerler: doğrusal.
        // $"…" çift tırnak gibi, $'…' tek tırnak gibi okunur ($ düşer; $'…' içinde \' ve \\ çözülür). Okunamayan
        // ayırıcıda (başka bir ANSI-C kaçışı, $( ${ $[ ya da ters tırnak, tırnak içinde de; kapanmayan tırnak; boş
        // sözcük) heredoc sayılmaz ve kalan metin belirsizdir.
        const dstart = j;
        let delim = '', quoted = false, ok = true;
        while (ok && j < src.length) {
          let d = src[j];
          if (d === '\\' && src[j + 1] === '\n') { j += 2; continue; }
          // extglob açıkken @( *( +( ?( !( ayırıcının parçasıdır; kapalıyken ( sözdizimi hatasıdır: ikisinde de okunamaz.
          if (d === '(') { ok = false; break; }
          if (/[ \t\n;&|<>)]/.test(d)) break;
          if (d === '$' && src[j + 1] === "'") {
            quoted = true; j += 2;
            let closed = false;
            while (j < src.length) {
              const q = src[j];
              if (q === "'") { closed = true; j++; break; }
              if (q === '\\') {
                const n = src[j + 1];
                if (n === "'" || n === '\\') { delim += n; j += 2; continue; }
                closed = false; break;
              }
              delim += q; j++;
            }
            if (!closed) { ok = false; break; }
            continue;
          }
          if (d === '$' && src[j + 1] === '"') { j++; d = '"'; }
          if (d === '`' || (d === '$' && /['"({[]/.test(src[j + 1] ?? ''))) { ok = false; break; }
          if (d === "'") {
            const e = src.indexOf("'", j + 1);
            if (e < 0) { ok = false; break; }
            delim += src.slice(j + 1, e); quoted = true; j = e + 1; continue;
          }
          if (d === '"') {
            quoted = true; j++;
            let closed = false;
            while (j < src.length) {
              const q = src[j];
              if (q === '"') { closed = true; j++; break; }
              if (q === '`' || (q === '$' && /[({[]/.test(src[j + 1] ?? ''))) break;
              if (q === '\\' && j + 1 < src.length) {
                const n = src[j + 1];
                if (n === '\n') { j += 2; continue; }
                if (n === '"' || n === '\\' || n === '$' || n === '`') { delim += n; j += 2; continue; }
              }
              delim += q; j++;
            }
            if (!closed) { ok = false; break; }
            continue;
          }
          if (d === '\\') { quoted = true; delim += src[j + 1] ?? ''; j += 2; continue; }
          delim += d; j++;
        }
        if (ok && j > dstart && (delim !== '' || quoted)) {
          pending.push({ strip, delim, quoted });
          flushWord(); words.push(HEREDOC); i = j; continue;
        }
        unclear(i);
      }
      if (shell === 'ps' && c === '@' && (src[i + 1] === "'" || src[i + 1] === '"') && /^[ \t]*\r?\n/.test(src.slice(i + 2, i + 40))) {
        const close = '\n' + src[i + 1] + '@';
        const end = src.indexOf(close, i);
        add('@HERESTRING');
        i = end < 0 ? src.length : end + close.length;
        continue;
      }
      // PowerShell argüman kipinde komutun ortasındaki (ifade) değeri argüman olur: genişletilebilir yer
      // tutucu olarak eklenir (güvenlik sözleşmesi reddeder), içi yine komut olarak taranır.
      // bash süreç ikamesi <(…) / >(…): yönlendirme değil, bir dosya yoluna genişleyen sözcük parçasıdır
      // (cat <(x), codex exec -o >(cat) -c …, -o 2>(cat): argüman 2/dev/fd/N, >/>(cat): hedef //dev/fd/N).
      // Genişletilebilir yer tutucu olur (codex argümanında reddedilir), içi komut olarak taranır ve çağrı
      // bölünmez: ) sonrasındaki sözcükler hâlâ aynı komutun argümanıdır. Sözcükteki tek yönlendirme bu
      // işaretse (>(, 2>() işaret atılır ve sözcük argüman olur; sözcük zaten bir yönlendirmenin hedefiyse
      // (>/>() olduğu gibi kalır. Önek kopyalanmadan geri alınır; tarama doğrusal kalır.
      if (c === '(' && shell === 'bash' && word !== null && tail1 === REDIR && (tail2 === '<' || tail2 === '>')) {
        if (redirAdds === 1) {
          // Önek kopyalanmaz (x>(y)>(y)… zincirinde her kesim büyüyen sözcüğü kopyalayıp karesel oluyordu).
          word = beforeRedir === '' ? null : beforeRedir; wordRedir = false; redirAdds = 0; beforeRedir = null; tail1 = ''; tail2 = '';
        }
        i++; add('$(…)');
        if (depth < MAX_DEPTH) list(')', depth + 1, inner()); else tooDeep();
        continue;
      }
      if (c === '(' && shell === 'ps' && (words.length || word !== null)) { i++; add('$(…)'); if (depth < MAX_DEPTH) list(')', depth + 1, inner()); else tooDeep(); continue; }
      // bash extglob (+(…), @(…), !(…), ?(…), *(…)): sözcüğün parçasıdır ve çalışırken dosya adlarına
      // genişler (+(-m|x) → -m x). Genişletilebilir yer tutucu eklenir (codex argümanında reddedilir); içi
      // yine komut olarak taranır. Gruptan sonra sözcük bölünür: ?(x)codex içindeki codex program adı olarak
      // görünür kalsın (yoksa program adı gizlenir ve çağrı denetlenmez). Grup bir desendir: içindeki << heredoc
      // değildir, belirsiz sayılır.
      // extglob kapalıyken (bash -c varsayılanı) !( ayrılmış sözcük ! ve alt kabuktur: dıştaki heredoc'lar outer olarak
      // geçer, grupta biten satır belirsizdir.
      if (c === '(' && shell === 'bash' && word !== null && /[+@!?*]$/.test(word)) {
        i++; add('$(…)');
        if (pending.length && outer && outer.length) unclear(i);
        if (depth < MAX_DEPTH) list(')', depth + 1, true, pending.length ? pending : outer, csub); else tooDeep();
        flushWord(); continue;
      }
      if (c === '(') {
        i++; flushCmd();
        // Hem bu listenin hem dıştakinin bekleyen heredoc'u varsa sıra belirsizdir.
        if (pending.length && outer && outer.length) unclear(i);
        if (depth < MAX_DEPTH) list(')', depth + 1, inner() || src[i] === '(', pending.length ? pending : outer, csub); else tooDeep();
        continue;
      }
      // >&, <&, 2>&1, &>log, &>>log: & yönlendirmenin parçasıdır, komut ayırıcı değil (yoksa sonraki
      // sözcükler çağrının dışında kalır: codex exec 2>&1 -m <onaysız> denetlenmezdi).
      // Yalnızca lexer'ın işaretlediği (tırnaksız) < ya da > sonrası: tırnaklı "x>"& yine ayırıcıdır.
      if ((c === '&' || c === '|') && word !== null && tail1 === REDIR && (tail2 === '<' || tail2 === '>')) { add(REDIR + c); i++; continue; }
      // &>log: önündeki sözcük ayrı bir argümandır (codex&>x exec …: program codex, yönlendirme &>x).
      // cmd'de &> yönlendirme değildir: & komut ayırıcıdır (aşağıda).
      if (c === '&' && src[i + 1] === '>' && shell !== 'cmd') { flushWord(); add(REDIR + c); i++; continue; }
      // Gerçek yönlendirme: önündeki sözcük yalnızca dosya tanımlayıcısı (2>, &>, *>) değilse ayrı bir
      // argümandır (-o>x: argüman -o, yönlendirme >x).
      if (c === '>' || c === '<') {
        // bash'te x<(…), -o2>(…), {a}>(…) tek sözcüktür (süreç ikamesi sözcüğün parçası): sözcük bölünmez.
        if (word !== null && !wordRedir && !(shell === 'bash' && src[i + 1] === '(') && !/^(?:\d+|&|\*)$/.test(word)) flushWord();
        add(REDIR + c); i++; continue;
      }
      if (c === ';' || c === '&' || c === '|' || c === ')') { i++; flushCmd(); continue; }
      if (c === ',' && shell === 'ps') { i++; flushWord(); continue; } // PowerShell dizi elemanları: 'a','b'
      if (c === ' ' || c === '\t' || c === '\r') { i++; flushWord(); continue; }
      add(c); i++;
    }
    flushCmd();
  }

  // bash ters tırnak ikamesini ham metinde ilk kaçışsız ` ile bitirir (içindeki tırnak, yorum ya da heredoc
  // ondan sonrasına taşamaz). Aradaki dilim \` \\ \$ (çift tırnak içinde \" de) kaçışları çözülerek ayrı bir betik
  // olarak taranır; tarama kapanıştan sonra sürer. Kapanmayan ` sözdizimi hatasıdır; kalan metin yine taranır.
  // Çift tırnak içinde bash \" kaçışını çözer; ama ters tırnak "${x:-…}", ${x+…}, ${x[…]} gibi bir genişletmenin
  // içindeyse çözmez. Lexer bunu izlemediği için \" içeren gövde iki okumayla taranır (\" çözülmüş ve korunmuş);
  // gövdenin sınırı ikisinde de aynıdır ve bash hangisini okursa okusun çağrı sözcüklerde görünür.
  function backtick(depth, inDouble) {
    let dq = false;
    let body = '', raw = '';
    let j = i;
    while (j < src.length && src[j] !== '`') {
      spendWork(LEX_CHAR_WORK);
      if (src[j] === '\\' && j + 1 < src.length) {
        const n = src[j + 1];
        if (inDouble && n === '"') dq = true;
        body += n === '`' || n === '\\' || n === '$' || (inDouble && n === '"') ? n : '\\' + n;
        raw += n === '`' || n === '\\' || n === '$' ? n : '\\' + n;
        j += 2; continue;
      }
      body += src[j]; raw += src[j]; j++;
    }
    i = Math.min(j + 1, src.length);
    if (depth >= MAX_DEPTH) tooDeep();
    for (const t of dq ? [body, raw] : [body]) {
      const key = `${depth}|${comments ? 1 : 0}|${t}`;
      if (rawSeen.has(key)) continue;
      rawSeen.add(key);
      heredocWork += t.length;
      if (heredocWork > 2 * SCAN_BUDGET) tooComplex();
      for (const w of lexOnceRaw(t, shell, comments, depth + 1)) out.push(w);
    }
  }

  function single() {
    let s = '';
    while (i < src.length) {
      spendWork(LEX_CHAR_WORK);
      const c = src[i++];
      if (c === "'") {
        if (shell === 'ps' && src[i] === "'") { s += "'"; i++; continue; } // PowerShell: '' → '
        return s;
      }
      s += c;
    }
    return s;
  }

  function double(depth) {
    let s = '';
    while (i < src.length) {
      spendWork(LEX_CHAR_WORK);
      const c = src[i];
      if (c === '"') {
        i++;
        if (shell === 'ps' && src[i] === '"') { s += '"'; i++; continue; } // PowerShell: "" → "
        return s;
      }
      if (shell === 'bash' && c === '\\' && /["\\$`\n]/.test(src[i + 1] || '')) { s += src[i + 1]; i += 2; continue; }
      if (shell === 'ps' && c === '`' && i + 1 < src.length) { s += escaped(src[i + 1]); i += 2; continue; }
      if (shell !== 'cmd' && c === '$' && src[i + 1] === '(') {
        const ar = src[i + 2] === '(';
        i += 2; s += '$(…)';
        // Sınırda dizgiyi burada bitir: kalan metin komut olarak taranır, atlanmaz.
        if (depth < MAX_DEPTH) list(')', depth + 1, ar); else tooDeep();
        continue;
      }
      if (shell === 'bash' && c === '`') { i++; s += '`…`'; backtick(depth, true); continue; }
      s += c; i++;
    }
    return s;
  }

  if (heredocBody) {
    while (i < src.length) {
      spendWork(LEX_CHAR_WORK);
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '$' && src[i + 1] === '(') { const ar = src[i + 2] === '('; i += 2; if (depth0 < MAX_DEPTH) list(')', depth0 + 1, ar); else tooDeep(); continue; }
      if (c === '`') { i++; backtick(depth0, false); continue; }
      i++;
    }
  } else list(null, depth0);
  return out;
}

const baseName = w => w.split(/[\\/]/).pop().toLowerCase().replace(/\.(cmd|exe|js|ps1|bat)$/, '');
// codex'in değer alan bayrakları: alt komutu bulurken değerleri atlanır.
const CODEX_VALUE_FLAGS = new Set(['-c', '--config', '-m', '--model', '-p', '--profile', '-C', '--cd', '-s', '--sandbox',
  '-a', '--ask-for-approval', '-i', '--image', '--enable', '--disable', '--add-dir', '--local-provider', '--cyber-access-program', '--remote', '--remote-auth-token-env']);
// Argümanı ayrı bir betik olan kabuklar: bash -c "…", pwsh -Command "…", cmd /c …
// Antigravity CLI'ı (agy) yalnızca görev yazarı başlatıcısıyla (node claude/models/eval/author.cjs; sandbox, sabit model)
// ya da bilgi komutlarıyla (AGY_INFO) çalışır (kullanıcı kararı 2026-12-01; Codex güvenlik incelemesi: doğrudan agy -p
// başlatıcının yalıtımını atlar ve agy'nin başlattığı süreçler bu hook'tan geçmez). Sözcük düzeyinde
// arama sıradan biçimleri kaçırdığı için ({agy}, -FilePath:agy, eval "agy", echo '…' | bash, codex'ten sonra
// gelen agy) ham komut metninde bağımsız bir sözcük olarak geçmesi yeter. Bilinen yanlış alarm: adı tırnak
// içinde anan komutlar (commit mesajı, rg agy); böyle metin dosyayla verilir (-F, --body-file).
// PowerShell tipografik tırnakları da tırnaktır.
const AGY_STRIP = /['"`^$\\{},\u2018\u2019\u201A\u201B\u201C\u201D\u201E]/g;
const AGY_MSG = 'agy (Antigravity) runs only through the task-author launcher (node claude/models/eval/author.cjs) or as agy --help / --version / models; a command that only mentions the name must pass that text through a file (-F, --body-file)';
// Tam komut yalnızca bir bilgi çağrısıysa (zincir, yönlendirme ya da başka argüman yok) izin verilir.
const AGY_INFO = /^\s*agy(?:\.exe)?[ \t]+(?:--help|-h|--version|models|help)[ \t]*$/i;
// cmd /cagy: cmd komutu /c, /k ya da /r'ye (/c'nin eski adı) bitişik de alır. Tırnakla bölünmüş ad (a"g"y)
// lexer'ın sözcüklerinde aranır. Kabuk genişletmesi ya da kaçış kodlamasıyla yazılan ad bilinen sınırdır (README).
const AGY_RE = /(?:^|[^A-Za-z0-9_.-]|\/[ckr])(?:agy|antigravity)(?:\.(?:exe|cmd|bat|ps1|com|js))?(?![A-Za-z0-9_.-])/i;
const NESTED_SHELLS = { bash: 'bash', sh: 'bash', zsh: 'bash', dash: 'bash', pwsh: 'ps', powershell: 'ps', cmd: 'cmd' };
// PowerShell bayrak öneki: -, --, /, ayrıca uzun tireler (– — ―); pwsh 7.6.9'da denendi.
const PS_DASH = String.raw`(?:[-–—―]{1,2}|\/)`;
const SCRIPT_FLAG = {
  // -c, -lc, -ec, -xc … İlk c'den önceki harfler c içermez: tek ayrıştırma yolu kalır, geri izleme
  // doğrusaldır (eski /^-[a-zA-Z]*c[a-zA-Z]*$/ uzun -ccc…=1 sözcüğünde karesel sürüp hook'u zaman aşımına sokuyordu).
  // + kümesindeki c de betik bayrağıdır (bash +c '…', +ec, sh +c; bash'te ölçüldü).
  bash: /^[-+][abd-zA-Z]*c[a-zA-Z]*$/,
  // -c, -com, -Command, -CommandWithArgs, -cwa (kısaltmalar dahil)
  ps: new RegExp(String.raw`^${PS_DASH}(?:c(o(m(m(a(n(d(withargs)?)?)?)?)?)?)?|cwa)$`, 'i'),
  cmd: /^[-/]{1,2}[ck]$/i, // /c, /k, Git Bash'te //c
};
// pwsh -ec / -enc… / -EncodedCommand: base64 betik, içi denetlenemez → engellenir. Kısa -e bilerek
// denetlenmez (grep/rg -e ile çakışır); bkz. README "Engelin kapsamı".
const PS_ENCODED = new RegExp(String.raw`^${PS_DASH}e(c|n(c(o(d(e(d(c(o(m(m(a(n(d)?)?)?)?)?)?)?)?)?)?)?)?)$`, 'i');
// pwsh -File: sonrası betik dosyası ve onun argümanlarıdır, pwsh bayrağı değildir.
const PS_FILE = new RegExp(String.raw`^${PS_DASH}f(i(le?)?)?$`, 'i');
const PS_OPTION = new RegExp(`^${PS_DASH}`);
// İki nokta üst üsteli PowerShell parametre öneki: -Command:"…" değeri önekten sonraki metindir.
const PS_PARAM_PREFIX = new RegExp(String.raw`^${PS_DASH}[A-Za-z]+:`);
// Lexer'ın yönlendirmeden ayrı verdiği dosya tanımlayıcı öneki (0<<<x, {ad}>x): argüman mı önek mi ayırt edilemez.
const FD_PREFIX = /^(?:\d+|\{[A-Za-z_][A-Za-z0-9_]*\})$/;
// PowerShell ifade çalıştırıcıları: sözcüğün içinde sınırlarıyla (iex("…") → iex$(…), {iex, modül nitelikli
// Microsoft.PowerShell.Utility\Invoke-Expression, tam tür adı [System.Management.Automation.ScriptBlock]::Create,
// $ExecutionContext.InvokeCommand.InvokeScript/NewScriptBlock). Fazla eşleşme yalnızca yanlış alarm üretir.
const PS_RUNNER = /(?:^|[^a-z0-9_-])(?:iex|invoke-expression)(?:$|[^a-z0-9_-])|scriptblock\]::create|\.(?:invokescript|newscriptblock)(?:$|[^a-z0-9_])/i;
// Üye operatöründen sonra boşluk, satır sonu ya da ters tırnak olabilir ([ScriptBlock]::⏎Create,
// $ExecutionContext.InvokeCommand. InvokeScript); sözcüklere bölünen bu biçimler ham metinde aranır.
// Üye adı tırnaklı da yazılabilir ([ScriptBlock]:: 'Create'(…), . "InvokeScript"(…)); PowerShell akıllı tırnakları
// da tırnak sayar (‘ ’ ‚ ‛ “ ” „).
const PS_RUNNER_SPACED = /\][\s`]*::[\s`]*['"\u2018-\u201E]?create(?![a-z0-9_])|\.[\s`]*['"\u2018-\u201E]?(?:invokescript|newscriptblock)(?![a-z0-9_])/i;
// <#…#> blok yorumlarını ve #… satır yorumlarını (CR, LF ya da CRLF'de biter) boşlukla değiştirir ([ScriptBlock]::#x⏎Create). indexOf ve tek
// geçişli replace ile doğrusal; kapanmayan blok yorum metnin sonuna kadar sürer. Dizgi içindeki # de atılır: bu
// kopya ham metinle birlikte (ya da) denendiği için yalnızca fazladan eşleşme, yani yanlış alarm üretebilir.
function stripPsComments(src) {
  let out = '';
  for (let i = 0; ;) {
    const a = src.indexOf('<#', i);
    if (a < 0) return (out + src.slice(i)).replace(/#[^\r\n]*/g, ' ');
    out += src.slice(i, a) + ' ';
    const b = src.indexOf('#>', a + 2);
    if (b < 0) return out.replace(/#[^\r\n]*/g, ' ');
    i = b + 2;
  }
}
// PowerShell here-string açılışı (lexer gövdeyi @HERESTRING ile değiştirir; çalıştırıcıya giden gövde ayrıca
// taranır). Kullanımda her seferinde yeni bir g nesnesi kurulur: iç içe taramalar lastIndex'i paylaşmasın.
const PS_HERE_OPEN = String.raw`@(['"])[ \t]*\r?\n`;
// Değer alan powershell.exe bayrakları: -File'ın konumsal argümandan önce olup olmadığına
// bakarken değerleri (örn. -ExecutionPolicy Bypass) konumsal argüman sayılmasın.
const PS_VALUE_FLAGS = new Set(['executionpolicy', 'ep', 'ex', 'exec', 'windowstyle', 'w', 'win', 'version', 'v',
  'psconsolefile', 'outputformat', 'o', 'of', 'inputformat', 'in', 'if', 'configurationname', 'config',
  'workingdirectory', 'wd', 'wo', 'settingsfile', 'custompipename']);
const psFlagName = w => w.replace(new RegExp(`^${PS_DASH}`), '').toLowerCase();
// Argümanlarını hiçbir zaman komut olarak çalıştırmayan saf metin araçları. Komut bunlardan biriyle
// başlıyorsa iç içe kabuk kuralları uygulanmaz ("rg -e pwsh …", "rg powershell \"codex …\"").
// git bilerek yok: "git rebase --exec" argümanını çalıştırır.
const TEXT_TOOLS = new Set(['rg', 'grep', 'egrep', 'fgrep', 'findstr', 'select-string', 'sls', 'echo', 'printf',
  'write-output', 'write-host', 'cat', 'type', 'head', 'tail', 'wc', 'less']);

// Bir kabuk komutundaki codex exec/review ve claude -p çağrılarını, kullandıkları model
// değerleriyle döndürür: [{ kind, models: [...], profile: bool }]
function invocations(rawCommand, shell = 'bash', depth = 0, out = [], visited = { keys: new Set(), chars: 0, steps: 0, work: 0, until: performance.now() + SCAN_MS }) {
  // Seçenek taramasının işini sayar ve iş SCAN_CLOCK_WORK'ü geçtikçe saate bakar (dar sınır: SCAN_MS, taramanın
  // başından). `until` taşımayan bir visited nesnesinde bu sınır yoktur (karşılaştırma hiçbir zaman doğru olmaz).
  const spend = units => {
    visited.work = (visited.work || 0) + units;
    if (visited.work < SCAN_CLOCK_WORK) return;
    visited.work = 0;
    if (performance.now() > visited.until) tooComplex();
  };
  // word: bu adımda taranan sözcük (varsa); uzunluğu işe eklenir.
  const step = word => {
    if (++visited.steps > SCAN_STEPS) tooComplex();
    spend(SCAN_STEP_WORK + (typeof word === 'string' ? word.length : 0));
  };
  // Aynı (kabuk, betik) çifti bir denetimde bir kez taranır; toplam taranan metin bütçeyle sınırlıdır.
  const src = String(rawCommand);
  // Anahtarın kurulması ve aranması metnin uzunluğuyla orantılıdır; aynı uzun sözcük her kabuk adında yeniden gelir.
  spend(src.length);
  const key = `${shell}\0${src}`;
  if (visited.keys.has(key)) return out;
  visited.keys.add(key);
  visited.chars += src.length;
  if (visited.chars > SCAN_BUDGET) tooComplex();
  // PowerShell akıllı tırnakları (‘ ’ ‚ ‛ tek, “ ” „ çift) ASCII tırnak gibi okur. Metin yerinde değiştirilmez:
  // iç içe bash/cmd betiklerinde bu karakterler sıradan harftir. ASCII'ye çevrilmiş kopya ek olarak taranır.
  if (shell === 'ps' && /[\u2018-\u201E]/.test(src)) {
    if (depth >= MAX_DEPTH) tooDeep();
    invocations(src.replace(/[\u2018-\u201B]/g, "'").replace(/[\u201C-\u201E]/g, '"'), 'ps', depth + 1, out, visited);
  }
  const lists = lex(src, shell);
  // PowerShell ifade çalıştırıcıları (iex, Invoke-Expression, [scriptblock]::Create) tek bir dizgiyi komut
  // olarak çalıştırır; dizgi çoğu zaman başka bir sözcük listesinden gelir ("…" | iex, iex ("…"),
  // $s = "…"; iex $s) ve lexer o bağı tutmaz. Komutta bir metin aracının argümanı olmayan bir çalıştırıcı
  // varsa komuttaki boşluk içeren her sözcük ayrıca PowerShell betiği olarak taranır (fazla tarama yalnızca
  // yanlış alarm üretir). -Command:"…" gibi iki nokta üst üsteli parametre öneki atılır. Lexer here-string
  // gövdelerini sözcüğe koymadığı için (@HERESTRING) gövdeler ham metinden ayrıca taranır. Üye operatöründen
  // sonra boşluk ya da yorum taşıyan çalıştırıcı (]:: Create, . InvokeScript) ham metinde aranır; orada metin
  // aracı ayrımı yapılmaz (yalnızca yanlış alarm üretir). Her sözcük ve gövde
  // bir kez taranır; ortak bütçe ve derinlik sınırı geçerlidir.
  if (shell === 'ps' && (lists.some(ws => !TEXT_TOOLS.has(baseName(commandWord(ws, shell))) && ws.some(w => { step(w); return PS_RUNNER.test(unmark(w)); }))
    || PS_RUNNER_SPACED.test(src) || PS_RUNNER_SPACED.test(stripPsComments(src)))) {
    if (depth >= MAX_DEPTH) tooDeep();
    for (const ws of lists) {
      for (const w of ws) {
        step(w);
        const t = unmark(w).replace(PS_PARAM_PREFIX, '');
        if (!/\s/.test(t)) continue;
        invocations(t, 'ps', depth + 1, out, visited);
      }
    }
    const open = new RegExp(PS_HERE_OPEN, 'g');
    for (let mm; (mm = open.exec(src));) {
      step();
      const close = '\n' + mm[1] + '@';
      const end = src.indexOf(close, open.lastIndex);
      const body = src.slice(open.lastIndex, end < 0 ? src.length : end);
      open.lastIndex = end < 0 ? src.length : end + close.length;
      invocations(body, 'ps', depth + 1, out, visited);
    }
  }
  for (const words of lists) {
    spendWork(SCAN_STEP_WORK * (1 + words.length));
    // Yönlendirme sözcüklerini (ve ayrı yazılmış hedeflerini) atlayıp j'den sonraki ilk argümanın yerini
    // verir. Kabuk yönlendirmeleri komutun argümanlarına girmez: bash -c > /dev/null '…' içinde betik
    // '…'dur. Heredoc işareti tek sözcüktür (gövdeyi lexer zaten okudu); <<< işleneni atlanır.
    // bash betik bayrağından sonra seçenek ayrıştırmayı sürdürür (bash -c -e '…', -c -o pipefail '…', -c -c '…',
    // -c -- '…'); betik ilk seçenek olmayan sözcüktür. Yol üstündeki her sözcük betik olarak taranır (seçenekler ve
    // değerleri yalnızca yanlış alarm üretebilir); belirsiz sayı ya da {ad} önekinde (0<<<x) yönlendirmeden sonraki
    // sözcük de aday olur. Yürüyüşün bittiği indeksi döndürür.
    // Bir seçenek kümesindeki her o ya da O sırayla bir değer alır (-co pipefail, -oo a b, -oe pipefail).
    const valueCount = w => (w.match(/[oO]/g) || []).length;
    // asOption: seçenek olarak işlenen indeksler. Orada başlayacak bir yürüyüş aynı durumla (bekleyen değer yok,
    // seçenekler açık) aynı yolu izlerdi; ek tarama bu bayrakları yeniden yürümez.
    const asOption = new Set();
    const walkScript = (k, nested, depth) => {
      asOption.add(k);
      spend(words[k].length);
      let s = nextArg(k + 1), opts = true, needValue = valueCount(words[k]);
      while (s < words.length) {
        const w = words[s];
        step(w);
        invocations(w, nested, depth + 1, out, visited);
        if (s + 1 < words.length && FD_PREFIX.test(w) && words[s + 1].includes(REDIR)) { s = nextArg(s + 1); continue; }
        if (needValue > 0) { needValue--; s = nextArg(s + 1); continue; }
        // Tek başına - seçenekleri -- gibi bitirir; tek başına + boş bir kümedir (bash -c - '…', -c + '…').
        if (opts && (w === '--' || w === '-')) { opts = false; s = nextArg(s + 1); continue; }
        if (opts && /^[-+][a-zA-Z]*$/.test(w)) { asOption.add(s); needValue = valueCount(w); s = nextArg(s + 1); continue; }
        // Tırnaksız bir genişletme ($x, ${x/…}, $(…)) boşa çıkıp sözcükle birlikte kaybolabilir; o zaman betik
        // sonraki sözcüktür (bash -c $x '…'). Sonraki sözcük de betik olarak taranır (fazla tarama yalnızca
        // yanlış alarm üretir).
        if (w.includes('$')) { s = nextArg(s + 1); continue; }
        break;
      }
      return s;
    };
    const nextArg = j => {
      while (j < words.length) {
        const w = words[j];
        step(w);
        if (!w.includes(REDIR)) break;
        j += w !== HEREDOC && redirTargetIsNext(w) ? 2 : 1;
      }
      return j;
    };
    // Bulunca tarama biter: sonraki bir ayrıştırma hatası bu engeli kaybettirmesin.
    if (words.some(w => AGY_RE.test(unmark(w)))) { const e = new Error('agy'); e.agy = true; throw e; }
    // Kabuk adı komutun neresinde geçerse geçsin aranır (sudo -u root sh -c, if …; then sh -c,
    // xargs -I {} sh -c, find -exec sh -c …). Yanlış alarm zararsızdır: yalnızca betikte onaysız
    // bir codex/claude çağrısı varsa engeller. Her kabuk türünün yalnızca ilk geçişi işlenir;
    // sonraki geçişler onun taradığı sözcüklerin içindedir, bu yüzden tarama doğrusal kalır.
    // İlke: bir betik tarandıktan sonra komutun kalanı atlanmaz (fazla tarama yalnızca yanlış alarm
    // üretir, eksik tarama onaysız modeli geçirir).
    const seen = {};
    let evalScanned = false;
    let ambScanned = false;
    const textTool = words.length > 0 && TEXT_TOOLS.has(baseName(commandWord(words, shell)));
    for (let i = 0; i < words.length; i++) {
      // bash eval argümanlarını boşlukla birleştirip komut olarak çalıştırır (eval "codex …", builtin eval,
      // command eval, then eval …). Yalnızca tam "eval" sözcüğü sayılır (claude/models/eval gibi yollar
      // değil); metin aracının argümanı sayılmaz. Birleştirilmiş metin ek olarak taranır: lexer'ın bash'ten
      // farklı okuduğu bir yer (ör. $'…') birleşik metinde sonraki çağrıyı gizleyebilir, bu yüzden listenin
      // kalanı da her zamanki gibi taranır (find -name eval -exec codex …). Liste başına yalnızca ilk eval
      // birleştirilir: sonrakiler zaten onun metnindedir; böylece tarama doğrusal kalır.
      if (shell === 'bash' && !textTool && !evalScanned && words[i] === 'eval') {
        evalScanned = true;
        const parts = [];
        for (let j = nextArg(i + 1); j < words.length; j = nextArg(j + 1)) parts.push(unmark(words[j]));
        if (parts[0] === '--') parts.shift();
        if (depth >= MAX_DEPTH) tooDeep();
        invocations(parts.join(' '), 'bash', depth + 1, out, visited);
        continue;
      }
      const name = baseName(words[i]);
      const nested = textTool || !Object.prototype.hasOwnProperty.call(NESTED_SHELLS, name) ? undefined : NESTED_SHELLS[name];
      if (nested) {
        if (seen[nested]) continue;
        seen[nested] = true;
        if (nested === 'ps') {
          let opaque = false;
          for (let j = i + 1; j < words.length; j++) {
            const w = words[j];
            step(w);
            if (SCRIPT_FLAG.ps.test(w) || PS_FILE.test(w)) break; // sonrası betik ya da betiğin argümanları
            if (PS_ENCODED.test(w)) { opaque = true; break; }
          }
          if (opaque) {
            out.push({ kind: 'opaque', reason: 'an encoded PowerShell command (-EncodedCommand) cannot be checked; pass the script as plain text' });
            break;
          }
        }
        // Betik bayrağı i'den sonra aranır (findIndex baştan tarardı: çok sözcükte karesel).
        // bash seçenek ayrıştırmayı ilk seçenek olmayan sözcükte bitirir; sonrası betik dosyası ve onun
        // argümanlarıdır ("find . -exec sh ./a.sh {} + -exec codex …" içindeki -exec bash bayrağı
        // değildir). bash'in değer alan seçeneklerinin değeri atlanır (-o pipefail, --rcfile x).
        // cmd ise /c ya da /k'yı öndeki sözcüklerden bağımsız kabul eder; orada sınır yok.
        let k = -1;
        // Lexer'ın ayırt edemediği sayı ya da {ad} öneki (0<<<x ile 0 <<<x) seçenek bölgesinde görüldüyse
        // hangi okumanın doğru olduğu bilinmez; aşağıda listedeki her betik bayrağından sonraki sözcük de taranır.
        let ambiguous = false;
        for (let j = i + 1; j < words.length; j++) {
          const w = words[j];
          step(w);
          // Yönlendirmeler seçenek ayrıştırmasını bitirmez (bash 2>/dev/null -c "…").
          if (w === HEREDOC) continue;
          if (w.includes(REDIR)) { if (redirTargetIsNext(w)) j++; continue; }
          if (SCRIPT_FLAG[nested].test(w)) {
            k = j;
            // bash tek tireli uzun seçenekleri de kabul eder (-norc, -restricted) ve bunlar da bu biçime uyar;
            // küme mi uzun seçenek mi ayırt edilmediği için asıl -c sonra gelebilir (-norc --rcfile f -c '…',
            // -restricted --rcfile f -c '…'). Her zaman belirsiz sayılır: listedeki her betik bayrağı taranır.
            if (nested === 'bash') ambiguous = true;
            break;
          }
          // Tırnaksız bir genişletme ($x, ${x/…}, $(…)) boşa çıkıp kaybolabilir (bash $x -c '…'): arama sürer.
          if (w.includes('$')) continue;
          if (nested === 'bash') {
            // bash 0<<<x -c '…': önek yönlendirmenin parçası sayılıp geçilir (öteki okumada 0 betik dosyasıdır).
            if (j + 1 < words.length && FD_PREFIX.test(w) && words[j + 1].includes(REDIR)) {
              ambiguous = true; j = nextArg(j + 1) - 1; continue;
            }
            const values = /^--?(?:rcfile|init-file)$/.test(w) ? 1 : /^[-+][a-zA-Z]+$/.test(w) ? valueCount(w) : 0;
            if (values > 0) {
              // Değer konumundaki sayı ya da {ad} yönlendirmenin öneki olabilir (-o 0<<<x pipefail: değer
              // pipefail) ya da değerin kendisi (--rcfile 0 <<<x -o pipefail: değer 0). Önekten sonraki
              // argüman bir seçenekse değer önektir, değilse o argümandır; öteki okuma aşağıdaki ek
              // taramayla kapsanır.
              // Kümedeki her o/O için bir değer atlanır (-oo pipefail errexit -c …). bash tek tireli uzun seçenekleri
              // de kabul eder (-login, -noprofile, -posix: değer almaz); bir küme mi uzun seçenek mi ayırt
              // edilmediği için atlanan bir değerden sonra her iki okuma da kapsansın: liste belirsiz sayılır ve
              // aşağıda her betik bayrağından sonraki sözcük ayrıca taranır (yalnızca yanlış alarm üretir).
              ambiguous = true;
              for (let n = 0; n < values && j < words.length; n++) {
                j = nextArg(j + 1);
                while (j + 1 < words.length && FD_PREFIX.test(words[j]) && words[j + 1].includes(REDIR)) {
                  ambiguous = true;
                  const v = nextArg(j + 1);
                  if (v >= words.length || /^[-+]/.test(words[v])) break;
                  j = v;
                }
              }
              continue;
            }
            if (!/^[-+]/.test(w)) break;
          }
        }
        // Belirsiz önekte her iki okuma da kapsansın: listedeki her betik bayrağından (ve --'den, art arda
        // öneklerden) sonraki sözcük betik olarak taranır. Liste başına bir kez: sonraki kabuklar zaten bu
        // taramanın içindedir; böylece doğrusal kalır. Fazla tarama yalnızca yanlış alarm üretir.
        // Yönlendirme hedefleri bayrak sayılmaz (> -c: iki okumada da hedeftir). Bir yürüyüşün seçenek olarak
        // işlediği bayrak yeniden yürünmez (asOption); değer olarak yutulan ya da -- sonrasında görülen bayrak
        // kendi yürüyüşünü alır (-norc -co pipefail '…', -norc --rcfile -- -c '…'). Adım bütçesi sınır koyar.
        if (ambiguous && !ambScanned) {
          ambScanned = true;
          if (depth >= MAX_DEPTH) tooDeep();
          for (let j = nextArg(i + 1); j < words.length; j = nextArg(j + 1)) {
            step(words[j]);
            if (asOption.has(j) || !SCRIPT_FLAG.bash.test(words[j])) continue;
            walkScript(j, 'bash', depth);
          }
        }
        // Betik bulunamadıysa sonraki aynı türden kabuk da işlensin (find … -exec sh ./a.sh +
        // -exec sh -c "…"); k araması ilk seçenek olmayan sözcükte durduğu için doğrusal kalır.
        if (k < 0 && nested === 'bash') seen.bash = false;
        if (k > 0 && nested === 'bash') {
          // bash: betik -c'den sonraki ilk sözcüktür ("-c --" ise ondan sonraki). Kalan sözcükler
          // $0, $1 … olur ama taranmaya devam edilir: "find … -exec sh -c : \; -exec codex …" ve
          // sh -c 'exec "$@"' _ codex … gibi biçimler orada gerçek çağrı taşır.
          // Betik bayrağından (ve --'den) sonraki yönlendirmeler betik değildir (bash -c > /dev/null '…').
          // Lexer sayıyı ya da {ad}'ı yönlendirmeden ayrı sözcük verir: bash -c 0<<<x '…' içinde betik '…',
          // bash -c 0 <<<x '…' içinde 0'dır; ayırt edilemediği için ikisi de taranır (walkScript).
          if (depth >= MAX_DEPTH) tooDeep();
          const s = walkScript(k, nested, depth);
          seen.bash = false; // sonraki "sh -c" de işlensin; i her seferinde ileri gittiği için doğrusal
          i = s - 1; // betik sözcüğü de dış taramada komut adı olarak denensin (yalnızca yanlış alarm üretir)
          continue;
        }
        let script = null;
        // PowerShell ve cmd: bayraktan sonraki tüm sözcükler birleştirilip betik olarak çalışır;
        // komutun kalanı zaten bu betiğin içinde taranır.
        if (k > 0) script = words.slice(k + 1).map(unmark).join(' ');
        else if (name === 'powershell') {
          // Windows PowerShell 5.1: bayraksız konumsal argüman -Command olarak çalışır (Start-Process
          // powershell -ArgumentList "…", sudo powershell "…" dahil). -File ancak ilk konumsal
          // argümandan önce geliyorsa geçerlidir; sonra gelirse betiğin argümanıdır. Bayraklar betikten
          // atılmaz (değerleri de betiğe karışabilir, zararsızdır).
          let p = i + 1;
          let fileFirst = false;
          while (p < words.length && PS_OPTION.test(words[p])) {
            step(words[p]);
            if (PS_FILE.test(words[p])) { fileFirst = true; break; }
            p += PS_VALUE_FLAGS.has(psFlagName(words[p])) ? 2 : 1;
          }
          if (!fileFirst && i + 1 < words.length) script = words.slice(i + 1).map(unmark).join(' ');
        }
        if (script !== null) {
          if (depth >= MAX_DEPTH) tooDeep();
          invocations(script, nested, depth + 1, out, visited);
          break;
        }
        continue; // betik yoksa sonraki sözcükler (örn. sudo sh codex …) taranmaya devam eder
      }
      if (name !== 'codex' && name !== 'claude') continue;
      // Bu sözcükten sonrakiler çağrının argümanlarıdır; komutun kalanı bir kez taranır.
      const end = words.length;
      if (name === 'codex') {
        // Kabuk yönlendirmeleri ve hedeflerini çıkarıp kalanı Codex'e verir (codex -c >log service_tier=fast exec …
        // Codex'e -c service_tier=fast olarak gider). Bayrak/değer çiftleri bu yüzden yönlendirmeler ayıklanmış
        // listede okunur; yoksa yönlendirme bir bayrağın değeri, hedefi de seçenek ya da alt komut sanılırdı.
        const cw = [];
        let fdAmbiguous = false;
        for (let j = i + 1; j < end; j++) {
          if (words[j] === HEREDOC || words[j].includes(REDIR)) {
            // Lexer heredoc/here-string önündeki sayıyı (0<<<x, 0 <<<x) ve {ad}> önekini her zaman ayrı sözcük verir:
            // yönlendirmenin parçası mı (kabuk siler) argüman mı (Codex'e gider) ayırt edilemez.
            const prev = j > i + 1 ? words[j - 1] : '';
            const here = words[j] === HEREDOC || words[j].startsWith(REDIR + '<' + REDIR + '<');
            if ((here && /^\d+$/.test(prev)) || /^\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(prev)) fdAmbiguous = true;
            if (words[j] !== HEREDOC && redirTargetIsNext(words[j])) j++;
            continue;
          }
          cw.push(words[j]);
        }
        let sub = null;
        for (let j = 0; j < cw.length; j++) {
          if (cw[j].startsWith('-')) { if (CODEX_VALUE_FLAGS.has(cw[j])) j++; continue; }
          sub = cw[j]; break;
        }
        // İlk konumsal sözcük her zaman alt komut değildir: çok değerli seçenekler (--enable, --disable, -i/--image; her
        // değer bir alt komut adı da olabilir) ve konumsal sözcükler exec'ten önce gelebilir (codex 0.172.0'da ölçüldü:
        // codex --disable apps plugins exec …, codex --image a.png login -m … exec …, codex hello exec …). Hangi sözcüğün
        // alt komut olduğu metinden güvenle çıkarılamaz: listede exec/e/review geçiyorsa çağrı her zaman Codex
        // çalıştırması sayılır. Bilinen yanlış alarmlar (güvenli taraf): codex help exec, codex resume --last review.
        if (!['exec', 'e', 'review'].includes(sub)) sub = cw.find(w => w === 'exec' || w === 'e' || w === 'review') ?? sub;
        if (fdAmbiguous && ['exec', 'e', 'review'].includes(sub)) out.push({ kind: 'opaque', reason: 'a number or {name} right before a heredoc, here-string or redirection of a codex call cannot be told apart from an argument; remove it or put the redirection after the codex arguments' });
        if (['exec', 'e', 'review'].includes(sub)) {
          // args: security rolündeki modelin çağrı sözleşmesi için (bkz. roleProblem).
          const inv = { kind: 'codex', sub, args: words.slice(i + 1, end), models: [], efforts: [], tiers: [], profile: false };
          for (let j = 0; j < cw.length; j++) {
            const w = cw[j];
            if (w === '--') break; // sonrası istem metni
            if (w === '-m' || w === '--model') inv.models.push(cw[++j] ?? '');
            else if (w.startsWith('--model=')) inv.models.push(w.slice(8));
            else if (/^-m[^-]/.test(w)) inv.models.push(w.slice(2).replace(/^=/, ''));
            else if (w === '-c' || w === '--config' || w.startsWith('--config=') || /^-c[^-]/.test(w)) {
              const kv = (w.startsWith('--config=') ? w.slice(9) : /^-c[^-]/.test(w) ? w.slice(2).replace(/^=/, '') : cw[++j] ?? '').match(/^\s*(review_model|model|model_reasoning_effort|service_tier)\s*=\s*([\s\S]*)$/);
              if (kv && kv[1] === 'model_reasoning_effort') inv.efforts.push(unquote(kv[2]));
              else if (kv && kv[1] === 'service_tier') inv.tiers.push(unquote(kv[2]));
              else if (kv) inv.models.push(unquote(kv[2]));
            } else if (w === '-p' || w === '--profile' || w.startsWith('--profile=')) inv.profile = true;
          }
          out.push(inv);
        }
      } else {
        const args = words.slice(i + 1, end);
        if (args.includes('-p') || args.includes('--print')) {
          const inv = { kind: 'claude', models: [], profile: false };
          for (let j = 0; j < args.length; j++) {
            if (args[j] === '--model') inv.models.push(args[++j] ?? '');
            else if (args[j].startsWith('--model=')) inv.models.push(args[j].slice(8));
          }
          out.push(inv);
        }
      }
      break;
    }
  }
  return out;
}

// Sondaki [..] ekini atar (claude-opus-5-5[1m] → claude-opus-5-5). Regex yerine doğrusal: uzun
// '[' dizisi taramayı karesel yapıp hook'u zaman aşımına (fail-open) sokmasın.
function stripSuffix(value) {
  if (!value.endsWith(']')) return value;
  const body = value.slice(0, -1);
  const j = body.indexOf('[', body.lastIndexOf(']') + 1);
  return j >= 0 ? value.slice(0, j) : value;
}

// Denemedeki onay (claude/models/README.md, "Karar kuralı" 3. adım): kayıtta trialUntil (YYYY-MM-DD,
// UTC, o gün dahil) varsa onay o günün sonunda biter. Biçimi bozuk ya da geçersiz bir tarih onayı
// kaldırır (fail-closed). Yalnızca onayı daraltır: güvenlik rolünün kısıtları süre dolsa da uygulanır.
const TRIAL_RE = /^\d{4}-\d{2}-\d{2}$/;
function trialActive(e, now = Date.now()) {
  if (!Object.prototype.hasOwnProperty.call(e, 'trialUntil')) return true;
  const t = e.trialUntil;
  if (typeof t !== 'string' || !TRIAL_RE.test(t)) return false;
  const end = Date.parse(t + 'T23:59:59.999Z');
  if (!Number.isFinite(end) || new Date(end).toISOString().slice(0, 10) !== t) return false;
  return now <= end;
}

function activeApproved(e) {
  return !!(e && e.status === 'approved' && trialActive(e));
}

function approvedCodex(registry, slug) {
  const e = registry && registry.codex && Object.prototype.hasOwnProperty.call(registry.codex, slug) && registry.codex[slug];
  return activeApproved(e);
}

function approvedClaude(registry, value) {
  const claude = (registry && registry.claude) || {};
  const id = stripSuffix(value); // claude-opus-5-5[1m] → claude-opus-5-5
  // Takma ad (fable, opus, …) ve default kayıtta hangi sürüme çözüldüğünü söylemez: denetlenen ailede
  // süresi dolmuş ya da tarihi bozuk bir deneme varsa takma ad da engellenir (fail-closed), yoksa
  // süresi dolan bir aday takma adla çağrılmaya devam ederdi.
  const endedTrial = inFamily => Object.entries(claude).some(([k, e]) => inFamily(k) && e && e.status === 'approved' &&
    Object.prototype.hasOwnProperty.call(e, 'trialUntil') && !trialActive(e));
  const family = f => !endedTrial(k => k.includes(`-${f}-`)) && Object.entries(claude).some(([k, e]) => activeApproved(e) && k.includes(`-${f}-`));
  if (CLAUDE_ALIASES.has(id)) return family(id);
  if (id === 'opusplan') return family('opus') && family('sonnet'); // planlamada Opus, uygulamada Sonnet
  if (id === 'default') return !endedTrial(() => true); // hesabın varsayılanı; ana oturum modeliyle aynı kural
  const e = Object.prototype.hasOwnProperty.call(claude, id) && claude[id];
  return activeApproved(e);
}

// Bir model değerini denetler; sorun varsa nedenini döndürür.
function problem(registry, kind, value) {
  if (DYNAMIC_RE.test(value)) return `model "${value.slice(0, 40)}" is not a literal; write the approved model slug directly`;
  const id = stripSuffix(value);
  if (!SLUG_RE.test(id)) return `model "${value.slice(0, 40)}" could not be parsed`;
  if (!registry) return `the model registry (${registryPath() || 'account home unknown'}) could not be read, so "${id}" cannot be checked`;
  const ok = kind === 'codex' ? approvedCodex(registry, id) : approvedClaude(registry, id);
  if (!ok) return `model "${id}" is not approved in the model registry. Unapproved models get no role; evaluate it first and update the registry (claude/models/README.md)`;
  return null;
}

// Onaylı bir Codex modelinin kaydında efforts listesi varsa çağrının eforu bu listeden olmalıdır.
// Efor verilmezse Codex config varsayılanını kullanır ve denetlenemez: modelsiz çağrı gibi engellenir.
// Birden çok değer verilirse hepsi denetlenir (Codex sonuncuyu kullanır).
// cache: aynı çağrıda aynı modele (son ekli yazımlar dahil: x[0], x[1]) çözülen değerler bir kez denetlenir;
// efforts listesi çağıran tarafından bir kez tekilleştirilir (modeller × eforlar karesel olmasın).
function effortProblem(registry, value, efforts, flag, cache) {
  const id = stripSuffix(value);
  if (cache.has(id)) return cache.get(id);
  const r = effortProblemUncached(registry, id, efforts, flag);
  cache.set(id, r);
  return r;
}

function effortProblemUncached(registry, id, efforts, flag) {
  const e = registry && registry.codex && Object.prototype.hasOwnProperty.call(registry.codex, id) && registry.codex[id];
  if (!e || e.status !== 'approved' || !Array.isArray(e.efforts)) return null;
  const list = e.efforts.join('|');
  if (!efforts.length) return `model "${id}" is called without an effort, so the Codex config default would be used and cannot be checked; pass ${flag} with one of the registry efforts: ${list}`;
  for (const v of efforts) {
    if (DYNAMIC_RE.test(v)) return `effort "${v.slice(0, 40)}" is not a literal; write one of the registry efforts for "${id}": ${list}`;
    if (!e.efforts.includes(v)) return `effort "${v.slice(0, 40)}" is not approved for model "${id}" in the model registry; use one of: ${list}`;
  }
  return null;
}

// Onaylı bir Codex modelinin kaydında serviceTier varsa çağrı katmanı açıkça ve bu değerle vermelidir (kota: fast
// katmanı kotayı çok daha hızlı tüketir). Katman verilmezse Codex config'deki (kullanıcı ya da repo .codex/config.toml)
// varsayılanı kullanır ve denetlenemez. Birden çok değer verilirse hepsi denetlenir (Codex sonuncuyu kullanır).
function tierProblem(registry, value, tiers) {
  const id = stripSuffix(value);
  const e = registry && registry.codex && Object.prototype.hasOwnProperty.call(registry.codex, id) && registry.codex[id];
  if (!e || e.status !== 'approved' || typeof e.serviceTier !== 'string' || !/^[a-z]+$/.test(e.serviceTier)) return null;
  const want = e.serviceTier;
  if (!tiers.length) return `model "${id}" is called without a service tier, so the Codex config default (which a repository can change) would be used; pass -c service_tier="${want}"`;
  for (const v of tiers) {
    if (DYNAMIC_RE.test(v)) return `service tier "${v.slice(0, 40)}" is not a literal; write -c service_tier="${want}" for "${id}"`;
    if (v !== want) return `service tier "${v.slice(0, 40)}" is not the registry tier for model "${id}"; use -c service_tier="${want}"`;
  }
  return null;
}

// security rolündeki model (örn. Daybreak) yalnızca kurallardaki salt okunur güvenlik incelemesi
// için onaylıdır: codex exec, açık -s read-only ve kayıttaki cyber programı. Sözleşme izin
// listesiyle denetlenir: listede olmayan her bayrak (örn. --approve-for-me, --full-auto, --add-dir, -o,
// --worktree,
// başka -c anahtarları) ve codex review / codex-rescue reddedilir; yeni CLI bayrakları da kapalı kalır.
// Bayrak listesi: codex-cli 0.167.0 `codex exec --help`.
const SEC_VALUE_FLAGS = new Set(['-m', '--model', '-c', '--config', '-s', '--sandbox', '-C', '--cd',
  '--cyber-access-program', '--color', '--disable']);
const SEC_BARE_FLAGS = new Set(['--no-subagents', '--skip-git-repo-check', '--ephemeral', '--json', '--strict-config', '--ignore-user-config', '--ignore-rules']);
const SEC_CONFIG_KEYS = new Set(['model', 'model_reasoning_effort', 'service_tier', 'sandbox_mode', 'windows.sandbox']);

// claude bloğunda role: security yalnızca gölge denemedir (claude/models/README.md, "Karar kuralı", tarihli istisna):
// model salt okunur bir claude -p incelemesiyle çalışır. Agent/Task çağrısı ona alt ajan tipinin araçlarını (kabuk,
// yazma) verirdi; deneme sürerken de engellenir. claude -p çağrısının biçimi burada denetlenmez (bilinen sınır).
function claudeShadowProblem(registry, value) {
  const id = stripSuffix(value);
  const e = registry && registry.claude && Object.prototype.hasOwnProperty.call(registry.claude, id) && registry.claude[id];
  if (!e || e.role !== 'security') return null;
  return `model "${id}" has the security role in the claude block (shadow trial): it runs only as the read-only claude -p review of its trial terms, never as a subagent`;
}

function securityEntry(registry, value) {
  const id = stripSuffix(value);
  const e = registry && registry.codex && Object.prototype.hasOwnProperty.call(registry.codex, id) && registry.codex[id];
  return e && e.status === 'approved' && e.role === 'security' ? { id, e } : null;
}

// Kabuğun genişletebileceği sözcük (değişken, ikame, ayraç, glob, PowerShell splat): değeri
// denetlenemez, çalışırken bayrağa dönüşebilir (örn. $F → --approve-for-me) → sözleşmede reddedilir.
const EXPANDABLE_RE = /[$`{}*?[\]%!]|^@/; // % ve !: cmd değişkenleri (%F%, !F!)

// Çağrı argümanlarında sözleşmeye aykırı ilk şeyi döndürür; uygunsa null. Alt komuttan sonra
// konumsal argüman olarak yalnızca '-' (istem stdin'den) kabul edilir: fork/resume, istem metni
// ve genişletilebilir sözcükler böylece tek kuralla kapanır.
// requireProgram: güvenlik rolü kayıttaki cyber programını ister; advisor rolü hiçbir cyber programına izin vermez.
function restrictedArgsProblem(args, program, requireProgram) {
  const sandboxes = [];
  const programs = [];
  let sawSub = false;
  let stdin = 0;
  for (let j = 0; j < args.length; j++) {
    let w = args[j];
    if (w === '--') return 'arguments after -- are not allowed; give the request on stdin with -';
    // Gerçek yönlendirme (lexer işaretli): operatör ve bitişik değilse hedefi (sonraki sözcük) argüman
    // değildir. Heredoc'un sınırlayıcısı zaten tüketildi, sonraki sözcük gerçek argümandır.
    if (w === HEREDOC) continue;
    if (w.includes(REDIR)) { if (redirTargetIsNext(w)) j++; continue; }
    if (EXPANDABLE_RE.test(w)) return `argument ${w.slice(0, 40)} can be expanded by the shell`;
    let value = null;
    const eq = w.startsWith('--') ? w.indexOf('=') : -1;
    if (eq > 0) { value = w.slice(eq + 1); w = w.slice(0, eq); }
    else if (/^-[mscC][^-]/.test(w)) { value = w.slice(2).replace(/^=/, ''); w = w.slice(0, 2); }
    if (w.startsWith('-') && w !== '-') {
      if (SEC_BARE_FLAGS.has(w) && value === null) continue;
      if (!SEC_VALUE_FLAGS.has(w)) return `option ${w.slice(0, 40)} is not allowed`;
      if (value === null) {
        value = args[++j] ?? '';
        if (EXPANDABLE_RE.test(value)) return `argument ${value.slice(0, 40)} can be expanded by the shell`;
      }
      if (w === '-s' || w === '--sandbox') sandboxes.push(value);
      else if (w === '--cyber-access-program') programs.push(value);
      else if (w === '--disable') { if (!/^(?:apps|plugins|multi_agent_v2)$/.test(value)) return `--disable ${value.slice(0, 40)} is not allowed`; }
      else if (w === '-c' || w === '--config') {
        // (?!\s): = sonrasındaki boşluk tümüyle tüketilir; yoksa \s* ile (.*) aynı boşluğu paylaşır ve
        // satır sonlu uzun değerde eşleşme karesel geri izler.
        const kv = value.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(?!\s)(.*)$/);
        if (!kv || !SEC_CONFIG_KEYS.has(kv[1])) return `config override ${value.slice(0, 40)} is not allowed`;
        if (kv[1] === 'sandbox_mode') sandboxes.push(unquote(kv[2]));
        if (kv[1] === 'windows.sandbox' && unquote(kv[2]) !== 'unelevated') return 'windows.sandbox must be unelevated';
      }
      continue;
    }
    if (!sawSub) { sawSub = true; continue; } // alt komut (exec / e)
    if (w === '-') { stdin++; continue; }
    if (w !== '-') return `positional argument ${w.slice(0, 40)} is not allowed; give the request on stdin with -`;
  }
  if (stdin !== 1) return 'give the request on stdin with exactly one -';
  if (sandboxes.length === 0 || sandboxes.some(v => v !== 'read-only')) return 'sandbox must be given as read-only';
  if (requireProgram) {
    if (!program || programs.length !== 1 || programs[0] !== program) return 'wrong or missing cyber program';
  } else if (programs.length) {
    return 'a cyber program is not allowed';
  }
  return null;
}
const securityArgsProblem = (args, program) => restrictedArgsProblem(args, program, true);
// advisor rolündeki modelin çağrısı: salt okunur danışma (codex exec, -s read-only, istek stdin'den, cyber programı yok).
const advisorArgsProblem = args => restrictedArgsProblem(args, null, false);

// security rolündeki modelin tek izinli çağrısı: ham komut metni bu kalıba harfiyen uymalıdır (lexer'a
// dayanmaz; kabuk sözdizimi ne kadar karmaşık olursa olsun kalıp dışı her şey reddedilir). Yollar boşluk,
// tırnak ve kabuk karakteri içermez ve '-' ile başlamaz.
const TPL_PATH = String.raw`[A-Za-z0-9_.:/\\][A-Za-z0-9_.:/\\-]*`;
// İstek ve çıktı dosyaları yalnızca Claude'un geçici klasöründe olabilir (kaynak dosyanın üstüne yazılmasın,
// PowerShell sağlayıcı yolu Env:… ya da /dev/tcp gibi özel hedefler kalıba uymasın). '..' segmenti yok.
const TPL_SEG = String.raw`[A-Za-z0-9_-][A-Za-z0-9_.-]*`;
// Ortamdan gelen kök yalnızca güvenli karakterlerden oluşuyorsa eklenir (komut bu değişkenleri değiştiremez:
// hook Claude Code'un ortamıyla çalışır).
function tmpRoots() {
  const roots = [String.raw`(?:[A-Za-z]:|/[a-z])/Users/[A-Za-z0-9_-][A-Za-z0-9_.-]*/AppData/Local/Temp`, '/tmp'];
  for (const v of [process.env.CLAUDE_CODE_TMPDIR, process.env.TEMP, process.env.TMP]) {
    const r = String(v || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (/^(?:[A-Za-z]:|\/)[A-Za-z0-9_./-]*$/.test(r) && !r.split('/').includes('..')) roots.push(r.replace(/[.]/g, '\\.'));
  }
  return roots;
}
// Linux ve macOS'ta Claude Code klasörü kullanıcıya göre adlandırır: claude-<uid>. Yalnızca hook'u çalıştıran
// kullanıcının uid'i kabul edilir; paylaşılan /tmp'de başka bir kullanıcının klasörü kalıba uymaz.
const claudeDir = () => (typeof process.getuid === 'function' ? `claude(?:-${process.getuid()})?` : 'claude');
const tplTmp = () => `(?:${tmpRoots().join('|')})/${claudeDir()}(?:/${TPL_SEG})*/`;
const reEscape = v => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// İnceleme çalıştırmalarında MCP sunucuları, uygulamalar (ChatGPT bağlayıcıları) ve eklentiler kapalı:
// incelenen koda gizlenmiş bir talimat GitHub'a yazamasın, dağıtım yapamasın. --ignore-user-config
// config.toml'u (MCP listesi dahil) yok sayar; Windows sandbox ayarı orada olduğu için açıkça verilir.
// --ignore-rules execpolicy .rules dosyalarını yükletmez: oradaki allow kuralları (git push, gh pr create)
// komutu sandbox dışında, onaysız çalıştırırdı.
const NO_MCP = '--ignore-user-config --ignore-rules --disable apps --disable plugins -c windows.sandbox="unelevated"';
const NO_MCP_RE = NO_MCP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function securityTemplates(slug, e) {
  const efforts = (Array.isArray(e.efforts) ? e.efforts : []).filter(x => /^[a-z]+$/.test(x));
  if (!e.cyberAccessProgram || !efforts.length || !/^[a-z_]+$/.test(e.cyberAccessProgram)) return [];
  const tier = /^[a-z]+$/.test(e.serviceTier || '') ? e.serviceTier : 'default';
  const call = `codex exec -m ${reEscape(slug)} --cyber-access-program ${e.cyberAccessProgram}` +
    ` ${NO_MCP_RE} -c model_reasoning_effort="(?:${efforts.join('|')})" -c service_tier="${tier}" -s read-only -C ${TPL_PATH} -`;
  const tmp = tplTmp();
  const req = `${tmp}${TPL_SEG}\\.txt`;
  const out = `${tmp}${TPL_SEG}\\.(?:md|log)`;
  return [
    new RegExp(`^${call} < ${req} > ${out} 2>&1$`), // Bash
    new RegExp(`^Get-Content -Raw ${req} \\| ${call} > ${out} 2>&1$`), // PowerShell
  ];
}

// advisor rolündeki modelin tek izinli çağrısı: MCP'siz, salt okunur, cyber programsız danışma; çalışma klasörü
// (-C), istek ve çıktı Claude'un geçici klasöründe: bir projenin .codex/config.toml'u (MCP sunucuları) yüklenmesin,
// -C ağ paylaşımına ya da ../ ile başka bir klasöre gitmesin (güvenlik rolündeki kalıbın eşi).
function advisorTemplates(slug, e) {
  const efforts = (Array.isArray(e.efforts) ? e.efforts : []).filter(x => /^[a-z]+$/.test(x));
  if (!efforts.length) return [];
  const tier = /^[a-z]+$/.test(e.serviceTier || '') ? e.serviceTier : 'default';
  const call = `codex exec -m ${reEscape(slug)} ${NO_MCP_RE} -c model_reasoning_effort="(?:${efforts.join('|')})" -c service_tier="${tier}"` +
    ` -s read-only(?: --skip-git-repo-check)? -C ${tplTmp().slice(0, -1)} -`;
  const tmp = tplTmp();
  const req = `${tmp}${TPL_SEG}\\.txt`;
  const out = `${tmp}${TPL_SEG}\\.(?:md|log)`;
  return [
    new RegExp(`^${call} < ${req} > ${out} 2>&1$`), // Bash
    new RegExp(`^Get-Content -Raw ${req} \\| ${call} > ${out} 2>&1$`), // PowerShell
  ];
}

// scene-author rolündeki modelin tek izinli çağrısı: advisor kalıbının aynısı (MCP'siz, salt okunur, cyber programsız;
// çalışma klasörü, istek ve çıktı Claude'un geçici klasöründe), artı --no-subagents --disable multi_agent_v2: model
// kendini başka bir eforla alt ajan olarak açamasın (multi_agent_v2 açıksa --no-subagents'in önüne geçer). Model proje
// dosyalarını istekte verilen mutlak yollarla okur (salt okunur sandbox okumayı sınırlamaz). Proje sınırı çağrının
// yolundan değil, Claude oturumunun proje klasöründen denetlenir (sceneDirProblem).
const SCENE_ROLE = 'scene-author';
function sceneTemplates(slug, e) {
  const efforts = (Array.isArray(e.efforts) ? e.efforts : []).filter(x => /^[a-z]+$/.test(x));
  if (!efforts.length) return [];
  const tier = /^[a-z]+$/.test(e.serviceTier || '') ? e.serviceTier : 'default';
  const call = `codex exec -m ${reEscape(slug)} ${NO_MCP_RE} --no-subagents --disable multi_agent_v2 -c model_reasoning_effort="(?:${efforts.join('|')})" -c service_tier="${tier}"` +
    ` -s read-only(?: --skip-git-repo-check)? -C ${tplTmp().slice(0, -1)} -`;
  const tmp = tplTmp();
  const req = `${tmp}${TPL_SEG}\\.txt`;
  const out = `${tmp}${TPL_SEG}\\.(?:md|log)`;
  return [
    new RegExp(`^${call} < ${req} > ${out} 2>&1$`), // Bash
    new RegExp(`^Get-Content -Raw ${req} \\| ${call} > ${out} 2>&1$`), // PowerShell
  ];
}

// Mutlak, '.'/'..' ve boş segmentsiz yolu / ile ve sonda / olmadan döndürür; uymazsa null. Windows yolları
// (sürücü harfli) büyük/küçük harf duyarsız karşılaştırılır.
// Ters bölü yalnızca Windows'ta ayırıcıdır; başka sistemlerde adın parçasıdır ve olduğu gibi kalır.
const winSep = v => (process.platform === 'win32' ? String(v).replace(/\\/g, '/') : String(v));
function normDir(v) {
  let d = winSep(v || '');
  if (d.length > 1) d = d.replace(/\/+$/, '');
  const win = /^[A-Za-z]:\//.test(d);
  if (!win && !d.startsWith('/')) return null;
  const segs = (win ? d.slice(3) : d.slice(1)).split('/');
  if (segs.some(x => x === '' || x === '.' || x === '..')) return null;
  return win ? d.toLowerCase() : d;
}

// Klasör listedeki bir girdiyle aynıysa ya da girdi '*' ile bitiyorsa aynı üst klasörde, adı girdinin ön ekiyle
// başlayan bir klasörse (örn. …/Proje-* → …/Proje-ozellik; worktree'ler) izinlidir. Düz ön ek eşleşmesi yoktur.
function dirListed(dir, entries) {
  for (const raw of entries) {
    if (typeof raw !== 'string') continue;
    if (raw.endsWith('*')) {
      let pre = winSep(raw.slice(0, -1));
      if (/^[A-Za-z]:\//.test(pre)) pre = pre.toLowerCase();
      const cut = pre.lastIndexOf('/');
      const parent = pre.slice(0, cut + 1);
      const head = pre.slice(cut + 1);
      const rootOk = parent === '/' || /^[a-z]:\/$/.test(parent);
      if (cut < 0 || !(rootOk || normDir(parent.slice(0, -1)) === parent.slice(0, -1))) continue;
      if (!dir.startsWith(parent)) continue;
      const name = dir.slice(parent.length);
      if (!name.includes('/') && name.length > head.length && name.startsWith(head) && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name)) return true;
    } else if (normDir(raw) === dir) return true;
  }
  return false;
}

function sceneDirProblem(slug, projectDir, local) {
  const entries = local && Array.isArray(local[SCENE_ROLE]) ? local[SCENE_ROLE] : [];
  const where = `the Claude Code project folder must be listed for the ${SCENE_ROLE} role in ~/.claude/models/project-roles.json`;
  const dir = normDir(projectDir);
  if (dir === null) return `model "${slug}" has the ${SCENE_ROLE} role; ${where} (no absolute project folder is known for this session)`;
  if (!dirListed(dir, entries)) return `model "${slug}" has the ${SCENE_ROLE} role; ${where} (${String(projectDir).slice(0, 80)} is not listed)`;
  // Bağlantı (symlink) listedeki bir adla başka bir klasöre gitmesin: gerçek yol da listede olmalıdır.
  let real = null;
  try { real = normDir(fs.realpathSync(projectDir)); } catch { return `model "${slug}" has the ${SCENE_ROLE} role; ${where} (${String(projectDir).slice(0, 80)} does not exist)`; }
  if (real !== dir && !(real && dirListed(real, entries))) return `model "${slug}" has the ${SCENE_ROLE} role; ${where} (${String(projectDir).slice(0, 80)} resolves outside the listed folders)`;
  return null;
}

// Ham komutta security ya da advisor rolündeki bir modelin adı geçiyorsa kalıba uymayan komut reddedilir.
function securityTemplateProblem(registry, command, only, tool, local, projectDir) {
  const codex = (registry && registry.codex) || {};
  for (const slug of restrictedSlugs(registry)) {
    // Ad tek başına yetmez: komutta codex de geçmeli (grep, commit mesajı, eval çalıştırıcısı serbest).
    if (only ? slug !== only : !(command.includes(slug) && /c\W*o\W*d\W*e\W*x/i.test(command))) continue;
    const e = codex[slug];
    const cmd = command.trim();
    const advisor = e.role === 'advisor';
    if (e.role === SCENE_ROLE) {
      const [sb, sp] = sceneTemplates(slug, e);
      const m = (sb && tool !== 'PowerShell' && sb.test(cmd)) || (sp && tool !== 'Bash' && sp.test(cmd.replace(/\\/g, '/')));
      if (m) { const dp = sceneDirProblem(slug, projectDir, local); if (dp) return dp; continue; }
      return `model "${slug}" has the ${SCENE_ROLE} role (read-only scene code, returned as text); it may only be called in exactly this form (one line, literal paths without spaces): ` +
        `codex exec -m ${slug} ${NO_MCP} --no-subagents --disable multi_agent_v2 -c model_reasoning_effort="<${(e.efforts || []).join('|')}>" -c service_tier="${e.serviceTier || 'default'}" ` +
        '-s read-only [--skip-git-repo-check] -C <Claude temp folder> - < <request-file.txt> > <output-file.md|.log> 2>&1' +
        ' (working folder, request and output files under the Claude temp folder; project files are read by absolute path given in the request; only in Claude Code sessions whose project folder is listed in ~/.claude/models/project-roles.json; PowerShell: Get-Content -Raw <request-file> | codex exec … - > <output-file> 2>&1). Any command that contains both this name and "codex" must have this form.';
    }
    const [bashTpl, psTpl] = advisor ? advisorTemplates(slug, e) : securityTemplates(slug, e);
    if (bashTpl && tool !== 'PowerShell' && bashTpl.test(cmd)) continue;
    if (psTpl && tool !== 'Bash' && psTpl.test(cmd.replace(/\\/g, '/'))) continue;
    if (advisor) return `model "${slug}" has the advisor role (read-only consultation); it may only be called in exactly this form (one line, literal paths without spaces): ` +
      `codex exec -m ${slug} ${NO_MCP} -c model_reasoning_effort="<${(e.efforts || []).join('|')}>" -c service_tier="${e.serviceTier || 'default'}" ` +
      '-s read-only [--skip-git-repo-check] -C <Claude temp folder> - < <request-file.txt> > <output-file.md|.log> 2>&1' +
      ' (request and output files under the Claude temp folder; PowerShell: Get-Content -Raw <request-file> | codex exec … - > <output-file> 2>&1). Any command that contains both this name and "codex" must have this form.';
    return `model "${slug}" has the security role; it may only be called in exactly this form (one line, literal paths without spaces): ` +
      `codex exec -m ${slug} --cyber-access-program ${e.cyberAccessProgram} ${NO_MCP} -c model_reasoning_effort="<${(e.efforts || []).join('|')}>" ` +
      `-c service_tier="${e.serviceTier || 'default'}" -s read-only -C <worktree> - < <request-file.txt> > <output-file.md|.log> 2>&1` +
      ' (request and output files under the Claude temp folder: …/AppData/Local/Temp/claude/…, /tmp/claude/… or /tmp/claude-<your uid>/…, no ..)' +
      ' (PowerShell: Get-Content -Raw <request-file> | codex exec … - > <output-file> 2>&1). Any command that contains both this name and "codex" must have this form.';
  }
  return null;
}

// Kabuğun çalışırken genişletebileceği argüman (değişken, ikame, ayraç, glob, splat) ek bayrağa dönüşebilir:
// E='-c model_reasoning_effort=low'; codex exec … $E → denetlenen değerden sonra onaysız efor ya da model.
// Codex çağrısında bu yüzden reddedilir (istek stdin'den '-' ile verilir). Yönlendirme hedefleri hariç;
// '--' sonrası istem metni de genişletilebilir, o yüzden onu da kapsar.
function expandableArg(args) {
  for (let j = 0; j < args.length; j++) {
    const w = args[j];
    if (w === HEREDOC) continue;
    if (w.includes(REDIR)) { if (redirTargetIsNext(w)) j++; continue; }
    if (w === '{' || w === '}') continue; // PowerShell/bash blok ayracı, genişletme değil
    if (EXPANDABLE_RE.test(w)) return `codex argument ${w.slice(0, 40)} can be expanded by the shell into extra options (model or effort) and cannot be checked; write the arguments literally and give the request on stdin with -`;
  }
  return null;
}

// Yalnızca yardım/sürüm isteyen çağrı: alt komut ve tek bir -h/--help/-V/--version, gerçek yönlendirmeler
// hariç başka sözcük yok (codex exec "task" > --help ya da codex exec -- -h yardım değildir).
function helpOnly(args) {
  const rest = [];
  for (let j = 0; j < args.length; j++) {
    const w = args[j];
    if (w === HEREDOC) return false;
    if (w.includes(REDIR)) { if (redirTargetIsNext(w)) j++; continue; }
    rest.push(w);
  }
  return rest.length === 2 && /^(?:-h|--help|-V|--version)$/.test(rest[1]);
}

function securitySlugs(registry) {
  const codex = (registry && registry.codex) || {};
  return Object.keys(codex).filter(k => codex[k] && codex[k].status === 'approved' && codex[k].role === 'security');
}

// Çağrı biçimi kalıpla sınırlanan roller: security, advisor ve scene-author (deneme süresi dolmuş olsa da kısıt kalır).
function restrictedSlugs(registry) {
  const codex = (registry && registry.codex) || {};
  return Object.keys(codex).filter(k => codex[k] && codex[k].status === 'approved' && (codex[k].role === 'security' || codex[k].role === 'advisor' || codex[k].role === SCENE_ROLE));
}

// advisor rolündeki model yalnızca salt okunur danışma içindir: devir (yazma), inceleme, codex-rescue ve cyber
// programı (güvenlik incelemesi yedeği) kapalıdır. Deneme süresi dolsa da kısıt kalkmaz (onay zaten kalkar).
function advisorEntry(registry, value) {
  const id = stripSuffix(value);
  const e = registry && registry.codex && Object.prototype.hasOwnProperty.call(registry.codex, id) && registry.codex[id];
  return e && e.status === 'approved' && e.role === 'advisor' ? { id, e } : null;
}

function advisorProblem(registry, inv, value) {
  const a = advisorEntry(registry, value);
  if (!a) return null;
  const why = `model "${a.id}" has the advisor role and is approved only for read-only consultation: codex exec -s read-only with the request on stdin and no cyber program`;
  if (inv === null) return `${why} (codex-rescue writes files by default)`;
  if (inv.sub === 'review') return `${why} (codex review is a review, not a consultation)`;
  if (!inv.advCache) inv.advCache = { p: advisorArgsProblem(inv.args) };
  return inv.advCache.p ? `${why} (${inv.advCache.p})` : null;
}

function sceneEntry(registry, value) {
  const id = stripSuffix(value);
  const e = registry && registry.codex && Object.prototype.hasOwnProperty.call(registry.codex, id) && registry.codex[id];
  return e && e.status === 'approved' && e.role === SCENE_ROLE ? { id, e } : null;
}

// scene-author: advisor gibi yalnızca salt okunur codex exec (devir, inceleme, codex-rescue ve cyber programı kapalı).
function sceneProblem(registry, inv, value) {
  const a = sceneEntry(registry, value);
  if (!a) return null;
  const why = `model "${a.id}" has the ${SCENE_ROLE} role and is approved only for read-only scene code returned as text: codex exec -s read-only with the request on stdin and no cyber program`;
  if (inv === null) return `${why} (codex-rescue writes files by default)`;
  if (inv.sub === 'review') return `${why} (codex review is a review, not scene authoring)`;
  if (!inv.advCache) inv.advCache = { p: advisorArgsProblem(inv.args) };
  return inv.advCache.p ? `${why} (${inv.advCache.p})` : null;
}

function roleProblem(registry, inv, value) {
  const adv = advisorProblem(registry, inv, value) || sceneProblem(registry, inv, value);
  if (adv) return adv;
  const s = securityEntry(registry, value);
  if (!s) return null;
  const why = `model "${s.id}" has the security role and is approved only for the read-only security review: ` +
    `codex exec -s read-only --cyber-access-program ${s.e.cyberAccessProgram || '<program>'}`;
  if (inv === null) return `${why} (codex-rescue writes files by default)`;
  if (inv.sub === 'review') return `${why} (codex review cannot set the cyber program)`;
  // Aynı çağrıda model kaç kez yazılırsa yazılsın argümanlar bir kez taranır (karesel iş olmasın).
  const key = s.e.cyberAccessProgram || '';
  if (!inv.secCache) inv.secCache = new Map();
  if (!inv.secCache.has(key)) inv.secCache.set(key, securityArgsProblem(inv.args, s.e.cyberAccessProgram));
  const p = inv.secCache.get(key);
  return p ? `${why} (${p})` : null;
}

// projectDir: Claude oturumunun proje klasörü (main: CLAUDE_PROJECT_DIR, yoksa girdinin cwd'si).
function check(input, registry, local = {}, projectDir = input && input.cwd) {
  const tool = input && input.tool_name;
  const ti = (input && input.tool_input) || {};
  const issues = [];
  if ((tool === 'Bash' || tool === 'PowerShell') && typeof ti.command === 'string') {
    // Süre sınırı buradan sayılır: aşağıdaki ön denetimler de süreden düşer (saat onlarda okunmaz).
    const started = performance.now();
    if (ti.command.includes(REDIR)) return ['the command contains a U+0001 control character and cannot be checked; remove it'];
    // Yalnızca bilgi çağrısı (agy --help, --version, models): komutun tamamı bu, başka bir şey çalışmaz.
    if (AGY_INFO.test(ti.command)) return [];
    // Ham metin ve tırnak/kaçış karakterleri atılmış hali taranır: a$'g'y, a`g`y (PowerShell), ca^gy (cmd),
    // a{g,}y gibi statik yazımlar da sayılır. Hemen döner: sonraki denetimler beklenmedik biçimde hata verirse
    // (main çağrıyı geçirir) bu engel kaybolmasın.
    if (AGY_RE.test(ti.command) || AGY_RE.test(ti.command.replace(AGY_STRIP, ''))) return [AGY_MSG];
    const tp = securityTemplateProblem(registry, ti.command, null, tool, local, projectDir);
    if (tp) return [tp];
    let invs;
    heredocWork = 0;
    scanWork = 0;
    scanUntil = started + SCAN_TOTAL_MS;
    try {
      invs = invocations(ti.command, tool === 'Bash' ? 'bash' : 'ps');
    } catch (e) {
      if (e && e.tooComplex) return ['the command is too large or too deeply nested to check in time; split or flatten it'];
      if (e && e.heredocUnclear) return ['a bash heredoc in this command cannot be read reliably (unusual delimiter, no terminator line, or << inside ${ }, $[ ] or (( ))) and codex, claude or agy text follows it; use a plain delimiter such as <<\'EOF\' with a matching terminator line'];
      if (e && e.agy) return [AGY_MSG];
      if (!e || !e.tooDeep) throw e;
      return [`the command nests $( ), backticks, parentheses or shell scripts more than ${MAX_DEPTH} levels deep and cannot be checked; flatten it`];
    } finally {
      scanUntil = Infinity;
    }
    const templateChecked = new Set();
    for (const inv of invs) {
      if (inv.kind === 'opaque') { issues.push(inv.reason); continue; }
      // Aynı model kaç kez yazılırsa yazılsın bir kez denetlenir (modeller × eforlar karesel olmasın).
      const checked = new Set();
      const effortCache = new Map();
      const efforts = inv.efforts ? [...new Set(inv.efforts)] : [];
      const tiers = inv.tiers ? [...new Set(inv.tiers)] : [];
      if (inv.kind === 'codex') { const x = expandableArg(inv.args); if (x) issues.push(x); }
      for (const v of inv.models) {
        if (checked.has(v)) continue;
        checked.add(v);
        const p = problem(registry, inv.kind, v) || (inv.kind === 'codex' ? roleProblem(registry, inv, v) || effortProblem(registry, v, efforts, '-c model_reasoning_effort="<effort>"', effortCache) || tierProblem(registry, v, tiers) : null);
        if (p) issues.push(p);
        // Ad komutta harfiyen geçmese de (tırnakla bölünmüş: gpt-x-"y"-latest) lexer'ın okuduğu değer
        // security modeliyse ham komut kalıba uymalıdır.
        const sec = inv.kind === 'codex' && (securityEntry(registry, v) || advisorEntry(registry, v) || sceneEntry(registry, v));
        // Kalıp denetimi tüm komutu tarar: aynı slug (son ekli ya da tırnakla bölünmüş yazımları dahil) bir
        // kez denetlenir, yoksa yazım sayısı × komut uzunluğu hook'u zaman aşımına sokar.
        if (sec && !templateChecked.has(sec.id)) { templateChecked.add(sec.id); const tp = securityTemplateProblem(registry, ti.command, sec.id, tool, local, projectDir); if (tp) issues.push(tp); }
      }
      if (inv.profile) issues.push('a Codex profile (-p/--profile) can set any model and cannot be checked; pass the approved model with -m instead');
      if (inv.kind === 'codex' && inv.models.length === 0 && !helpOnly(inv.args))
        issues.push(`codex ${inv.sub} without a model takes it from the config (or from arguments added at run time, e.g. xargs) and cannot be checked; pass the approved model with -m (exec) or -c review_model=… (review)`);
      // Model bayrağı çalışırken oluşsa da (F=-m; codex exec $F <slug>) security rolündeki modelin adı
      // çağrıda geçiyorsa sözleşme denetlenir. Bilinen yanlış alarm: istem metninde bu adı geçen başka çağrı.
      if (inv.kind === 'codex' && inv.args) {
        for (const slug of restrictedSlugs(registry)) {
          if (inv.models.some(v => stripSuffix(v) === slug)) continue;
          if (!inv.args.some(w => w.includes(slug))) continue;
          const p = roleProblem(registry, inv, slug);
          if (p) issues.push(p);
        }
      }
    }
  } else if (tool === 'Agent' || tool === 'Task') {
    if (typeof ti.model === 'string' && ti.model && ti.model !== 'inherit') {
      const p = problem(registry, 'claude', ti.model) || claudeShadowProblem(registry, ti.model);
      if (p) issues.push(p);
    }
    if (typeof ti.subagent_type === 'string' && /codex-rescue$/.test(ti.subagent_type) && typeof ti.prompt === 'string') {
      // Companion son değeri kullanır ve -m'yi --model sayar: her eşleşme denetlenir. -m yalnızca
      // değeri gpt- ile başlıyorsa model sayılır (istem metnindeki git commit -m … yanlış alarm vermesin).
      // Model ve efor verilmezse companion config varsayılanlarını kullanır (efor varsayılanı onaylı
      // listelerde olmayabilir) ve denetlenemez: ikisi de açıkça yazılmalıdır.
      const efforts = [...new Set([...ti.prompt.matchAll(/(?:^|\s)--effort(?:\s+|=)("[^"]*"|'[^']*'|\S+)/g)].map(m => unquote(m[1])))];
      const effortCache = new Map();
      const models = new Set();
      for (const m of ti.prompt.matchAll(/(?:^|\s)(--model|-m)(?:\s+|=)("[^"]*"|'[^']*'|\S+)/g)) {
        const v = unquote(m[2]);
        if (m[1] === '-m' && !/^gpt-/i.test(v)) continue;
        models.add(v);
      }
      if (!models.size) issues.push('a codex-rescue request without --model uses the Codex config default model and effort, which cannot be checked; pass --model <approved slug> --effort <registry effort>');
      for (const v of models) {
        const p = problem(registry, 'codex', v) || roleProblem(registry, null, v) || effortProblem(registry, v, efforts, '--effort <effort>', effortCache);
        if (p) issues.push(p);
      }
    }
  }
  return issues;
}

function main() {
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch {}
  const input = JSON.parse(raw || '{}');
  const issues = check(input, loadRegistry(), loadProjectRoles(), process.env.CLAUDE_PROJECT_DIR || input.cwd);
  if (!issues.length) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `model-guard: ${[...new Set(issues)].join('; ')}.`,
    },
  }));
}

if (require.main === module) {
  try { main(); } catch (e) {
    // Hook çökerse çağrıyı durdurma; yalnızca kullanıcıyı uyar.
    process.stdout.write(JSON.stringify({ systemMessage: `model-guard: denetim yapılamadı (${String(e && e.message).slice(0, 120)}); çağrı engellenmedi.` }));
  }
} else {
  module.exports = { check, invocations, lex, trialActive };
}
