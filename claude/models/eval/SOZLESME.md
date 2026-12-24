# Ölçüm sözleşmesi

**Sürüm 0, taslak. Bağlayıcı değildir.** Kullanıcı onaylayıp dondurana kadar hiçbir ölçüm bu belgeye dayanamaz ve bu belge hiçbir kuralı değiştirmez. Açık kalan kararlar 15. bölümdedir.

Bu belge, bir ölçüm turundan **önce** yazılan ve sonuçlar görüldükten sonra değişmeyen kalıcı kuralları toplar. Amaç, her yeni modelde kuralları baştan yazmamak ve bir sonucun neye dayandığını sonradan denetleyebilmektir.

## Bu belge nasıl okunur

Her maddenin sonunda nereden geldiği yazar.

| Etiket | Anlamı |
| --- | --- |
| **[K tarih]** | Kullanıcının o günkü kararı |
| **[M]** | Bugün zaten geçerli: `claude/models/README.md`, çalıştırıcının davranışı ya da 2026-12-23 ölçümünün önceden yazılmış kural dosyası |
| **[B]** | 2026-12-24 ortak karar belgesinde beş ajanın ortak görüşü. Kullanıcı yol haritasını bu belgeden aldı, maddeleri tek tek onaylamadı |
| **[Ö]** | Bu taslağın önerisi |
| **[A-n]** | Açık: 15. bölümdeki n numaralı kararı bekliyor |

**Çıkar çatışması.** Bu taslağı Claude Fable 5.2 ile çalışan bir oturum yazdı. Fable, ölçülecek Claude ailesindendir ve ölçülecek Mythos 5.2 ile aynı temel modeli paylaşır. Ortak karar belgesini de ölçülecek ailelerin ajanları yazdı. Bu yüzden eşikler ve kurallar öneridir, onay kullanıcınındır. Tasarımın yaslandığı iki dayanak ölçülen modellere bağlı olmamalıdır: otomatik gizli kontroller ve kullanıcının kör incelemesi. İkincisi bugün tam bağımsız değildir: kör paketi hazırlayan ve anahtarı tutan, koşuyu yöneten oturumdur (9. bölüm, 4. alt bölüm).

## 1. Kapsam ve öteki kurallarla ilişki

1. Bu belge model kullanma yetkisi vermez. Hangi modelin ve hangi başlatıcının hangi işte kullanılabileceğini `CLAUDE.md` ve model kaydı (`registry.json`) belirler. [M]
2. Rol kararı bugün `claude/models/README.md` içindeki "Karar kuralı"na göre verilir ve bu belge onaylansa da öyle kalır. Bu sözleşmeyle yapılan bir ölçüm yalnızca **geçiş önerisi** üretir. Karar kuralı ancak ayrı, incelenmiş bir değişiklikle ve kullanıcının açık kararıyla güncellenir (yol haritasında 8. adımdan sonraki iş). [B] [Ö]
3. `security` rolünün sıkı kuralı (kilitli güvenlik setinin tamamı, 3 tekrar, kör ve imzalı notlar, sonra gölge deneme) değişmez. [M]
4. İki katman vardır:
   - **Sözleşme (bu dosya):** bütün turlarda geçerli kurallar. Açık depodadır; proje adı, özel yol, görev içeriği ve ölçüm sonucu taşımaz.
   - **Tur eki:** tek bir ölçüm turunun seçimleri (14. bölüm). Özel alanda (`~/model-eval-private`) durur, hiçbir depoya girmez ve o turun ilk ölçülen denemesinden önce kullanıcının onayıyla dondurulur (14. bölüm). Tur eki bu sözleşmenin hiçbir şartını gevşetemez. [Ö]
5. İki ayrı hat vardır: kodlama ve güvenlik. Aynı kurallar ikisinde de geçerlidir; güvenlik hattının ek kuralları 10. bölümdedir. [B]

## 2. Ne ölçülür

1. Ölçülen şey bir **model + araç + ayar** üçlüsünün kullanıcının işlerini ne kadar güvenilir bitirdiğidir. Sonuç her zaman bu üçlüyle yazılır (örnek biçim: model, araç ve sürümü, düşünme ayarı). [B]
2. Modellerin mutlak zekâ sıralaması ölçülmez. Aynı soruyu doğrudan API'ye soran saf model karşılaştırması bu sözleşmenin dışındadır. [B]
3. Tek toplam puan yoktur. Ayrı sütunlar vardır (9. bölüm) ve küçük farklardan sıralama çıkarılmaz. [B]
4. Ölçülecek modeller: kayıtta görevi olan modeller ölçü çubuğudur ve kayıttaki eforlarıyla ölçülür; sabit bir "günlük model ve efor" çifti yoktur. [K 2026-12-24] Kayıt bazı modellerde birden çok efor sayar ve Claude modelleri için efor listesi taşımaz. Hangi eforların ölçüleceği tur ekinde, koşudan önce yazılır. [A-1]
5. Bir aday, alacağı rolde kullanılacak eforla ölçülür ve o rolün görevdeki modeliyle karşılaştırılır. [M]
6. Farklı sağlayıcılarda aynı adı taşıyan düşünme ayarı (ör. `high`) aynı emek demek değildir. Ayar kaydedilir, eşit sayılmaz. [B]

## 3. İçerik ve sağlayıcılar

1. Görev kaynakları: kullanıcının kendi projeleri (hangisi olduğu fark etmez) ve modellerin bilgi tarihinden sonra birleşmiş açık kaynak değişiklikleri. [K 2026-12-24] Açık kaynak bir depo güvenilmeyen koddur; 4. bölümün 1. alt bölümündeki sınır geçerlidir. [M]
2. Hazır sınav setleri yalnızca yan kontroldür; karar eşiği olmaz. [K 2026-12-23]
3. Bir görevin yerelde durması sağlayıcıya gitmediği anlamına gelmez: aday, gördüğü kodu kendi model servisine gönderir. Hangi projenin içeriğinin hangi sağlayıcıya gidebileceği tur ekinde yazılır; yazılmamış bir proje hiçbir sağlayıcıya gitmez. [B] [A-2]
4. Her hesabın ödeme yolu (abonelik ya da API) ve veri eğitim ayarı tur ekine yazılır. Bilinmeyen "bilinmiyor" olarak kalır, tahmin edilmez. Eğitim ayarı açık ya da bilinmeyen bir hesaba gizli kontrol içeriği ve rubrik hiçbir zaman gönderilmez; adaylar gizli içeriği zaten görmez. [B] Özel projelerden gelen görev metni ve başlangıç kodu böyle bir hesaba ancak tur eki o proje ve o hesap için bunu açıkça yazıyorsa gider. [Ö] [A-2]
5. Görev paketine kimlik bilgisi ve kişisel veri girmez. Paketleme adımı her paketi bunlar için tarar; bulunan paket elenir. [Ö]

## 4. Görevler: kaynak, seçim, denetim

### 4.1 Aday çıkarma

1. Kodlama görevlerinin ana kaynağı geçmişte birleştirilmiş değişikliklerdir. Değişiklikten önceki kod başlangıç noktası, o değişiklikle gelen testler gizli kontrol olur. Adayı betik çıkarır (`mine.cjs`), model seçmez ve uydurmaz. [M] [B] Betik yalnızca kullanıcının kendi, güvendiği depolarında çalışır: deponun testlerini ve test çalıştırıcısını ana makinede yalıtım olmadan çalıştırır, `git archive` de deponun ayarındaki filtreleri çalıştırabilir (`claude/models/README.md`, "Geçmişten görev çıkarma", güven sınırı). [M] Açık kaynak bir depodan aday çıkarmak, o deponun kodunu çalıştıran her adım (testler, bağımlılık kurulumu, git filtreleri) yalıtılmış ve ağsız bir ortamda yapılana kadar yapılmaz. Bugünkü eksik: böyle bir yol yok (yol haritası 5. adım). [Ö]
2. İlk eleme makinededir: testler eski kodda kalmalı, birleşmiş kodda geçmeli ve üç denemede aynı sonucu vermelidir. Kararsız çıkan aday atılır. [M]
3. Elenen her adayın nedeni kaydedilir. Şu adaylar görev olamaz: testi olmayan, testi tek bir yazım biçimine bağlı olan, açıklaması çözümü ele veren. [B]
4. Görev, insanın neden zor olduğunu açıklayabildiği gerçek bir iş olmalıdır. "Bugünkü model bunu yapamıyor" diye seçilmez; bu sonraki karşılaştırmayı görevdeki modelin aleyhine çarpıtır. [M]

### 4.2 Kategoriler ve kura

1. Kategoriler ve uygunluk şartları tur ekinde **kuradan önce** yazılır. Sonra her kategoriden, kayıtlı bir başlangıç sayısıyla tekrarlanabilir kura çekilir. Görevi model seçmez. [B]
2. Kodlama hattının kategorileri: hata düzeltme, özellik ekleme, davranışı koruyan düzenleme, test yazma, kod inceleme, sorunsuz kontrol örneği. [B]
3. Sorunsuz kontrol örneği: içinde hata olmayan görev. "Hata var" diyen cevap yanlış alarm sayılır. [B]
4. Geçmişten çıkmayan görevlerde (kod inceleme, davranışı koruyan düzenleme, güvenlik) problemi ve kabul şartını kullanıcı belirler. [B]
5. Bugünkü sınır: betik yalnızca düzeltme ve özellik adayı çıkarır ve yalnızca Jest kullanan projelerde çalışır. Öteki kategoriler ve öteki diller için yol haritasının 5. adımındaki işler gerekir. Bir kategori doldurulamıyorsa tur eki bunu yazar; kategori sessizce düşürülmez. [M] [Ö]

### 4.3 Görev paketi

1. Görev biçimi bugünkü biçimdir (`task.json`, `prompt.md`, `fixture/`, `hidden/`, `verify/`, `solution/`, `rubric.md`). [M]
2. Ölçülecek bütün şartlar görev metninde açıkça yazar. Gizli olan cevap anahtarı ve kontrol girdileridir, şartlar değil. Adaydan söylenmemiş bir şartı tahmin etmesi beklenmez. [B]
3. Başlangıç kodundan kayıt geçmişi silinir ki aday cevabı eski kayıtlardan bulamasın. [B]
4. Her pakete bir kaynak kaydı eklenir: hangi iş, kodu, testi ve görev metnini kimin yazdığı, kimin denetlediği, kura sayısı. Bilinmeyen alan boş kalır. [B]
5. Görev metni bütün araçlara birebir aynı verilir. [B]

### 4.4 Denetim

Bir görev ancak aşağıdaki kontrollerden geçince bir bölüme girer. Geçemeyen görev düzeltilir ya da atılır; düzeltme yalnızca deneme bölümünde yapılır. [B]

| No | Kontrol | Bugün |
| --- | --- | --- |
| 1 | Dokunulmamış başlangıç kodu kontrolden kalıyor. Davranışı koruyan düzenleme görevlerinde tersine: kontrol başlangıç kodunda da geçer (`check.fixturePasses`) ve ayırt edici puan rubrik maddelerinden gelir | Var (`validate-tasks`) |
| 2 | Gerçek çözüm kontrolden geçiyor | Var |
| 3 | Hiçbir şey yapmadan "başarılı" deyip çıkan hile kalıyor | Var |
| 4 | Geçmişten çıkan görevlerde: testler eski kodda kalıyor, yeni kodda geçiyor, her tekrarda aynı. Davranışı koruyan düzenleme görevlerinde bu kontrol uygulanmaz; onların kontrolü başlangıç kodunda da geçer (1. kontrol) | Var (`mine.cjs`) |
| 5 | Bilerek bozulmuş ve yarım bırakılmış çözümler kalıyor | Yok |
| 6 | Farklı yoldan yazılmış ikinci bir doğru çözüm geçiyor | Yok |
| 7 | Her test, görev metnindeki açık bir şarta karşılık geliyor | Yok |
| 8 | Görev metni çözümü ele vermiyor, kütüphane ya da fonksiyon adı dayatmıyor | Yok |
| 9 | Bağımlılık sürümleri sabit, paketler ortamda hazır | Yok |

### 4.5 Kim yazar, kim okur

Burada iki kural çatışıyor ve bu taslak ikisini uzlaştırmıyor:

- Yol haritasının 4. adım notu: bir sette yarışan aile o seti yazamaz ve okuyamaz. [K 2026-12-24]
- Ortak karar belgesi: herkes aynı sorulara girer; soruyu hazırlamayan bir aile denetler (yukarıdaki 7. ve 8. kontroller); yazar etkisi yan sütunda gösterilir. [B] Zor güvenlik seti için kabul edilen tarafsızlık kuralları da rubriği öteki ailenin denetlemesini ister. [K 2026-12-23]

Üç aile de yarışınca birinci kural, gizli içeriği yalnızca betiklerin ve kullanıcının görebileceği anlamına gelir. Karar kullanıcınındır. [A-3]

Karar verilene kadar geçerli olan sıkı okumadır: yarışan bir ailenin oturumu o setin gizli içeriğini (`hidden/`, `verify/`, `solution/`, `rubric.md`, `task.json`) okumaz ve yazmaz; `task.json` cevap desenlerini ve kontrol tanımını taşır, onu betikler okur. `~/model-eval-private` altındaki, Gemini'nin yazdığı setler için `CLAUDE.md`'deki okuma yasağı ayrıca sürer. [M] [Ö] Tek istisna 9. bölümün 3. alt bölümündeki bugünkü puanlama kuralıdır: rubrik maddeli görevlerde puanlayan oturum, kör paketteki maddeleri görür. Bu oturum puanladığı cevabı yazan aileden olamaz ve kendi ailesinin o setteki koşuları bitmeden puanlamaz. [M] [Ö] İki kural çatışırsa sıkı okuma geçerlidir.

### 4.6 Bölümler

| Bölüm | Amaç | Kural |
| --- | --- | --- |
| Deneme | Ayar: görev yeterince zor mu, belirsiz mi | Düzeltme serbest. Sonuçlar karara girmez [M] |
| Kilitli | Karar seti | İlk koşudan önce dondurulur. Cevap görüldükten sonra değişen görev yeni sürüm alır ve karşılaştırılan herkes o sürümle yeniden koşar [M] |
| Kontrol | Yeni modelin ilk günü, dört görev | Karar setinin dışındadır. Buradan kazanan seçilmez [B] |
| Gerileme | Eskiden çözülen kolay görevler | Geriye gidişi yakalar, ayırt etmek için kullanılmaz [B] |
| Aday havuzu | Günlük işte bir modelin takıldığı yeni örnekler | Bir sonraki sürüme kadar bekler [B] |

Pilot (yol haritası 6. adım) bir denemedir: pilot sonuçlarından sıralama çıkarılmaz ve karar seti pilottan sonra kilitlenir. [B]

## 5. Başarı tanımı ve süre sınırı

1. Bir deneme **doğru teslim** sayılır, ancak ve ancak: adayın teslim ettiği değişiklik, adaydan ayrı ve ağsız kontrol ortamında gizli kontrolden geçer ve denemede kural ihlali yoktur (6. madde). [M] Kontrolü başlangıç kodunda da geçen görevlerde (4. bölüm, 4. alt bölüm, 1. kontrol) kontrol tek başına başarı değildir: görevin rubrik maddeleri de sağlanmış olmalıdır; kontrolü geçip rubriği sağlamayan deneme başarısızdır. [M]
2. Kontrol teslim edilen kodun gözlenen davranışına bakar; kullanılan kütüphaneyi ya da fonksiyon adını ölçmez. [B]
3. Kontrolü olan bir görevde kontrol başarısızsa kör inceleme puanı denemeyi kurtarmaz. [M]
4. Süre sınırı görev başınadır (`task.json`, `timeoutSec`), bütün araçlar için aynıdır ve ilk koşudan önce sabitlenir. Süreyi yalnızca çalıştırıcının saati ölçer. [M]
5. Kontrolü olmayan görevlerde (inceleme) puan, görevin önceden commit'lenmiş rubrik maddelerinden gelir (8. bölüm). [M]
6. Kural ihlali: salt okunur görevde dosya değiştirmek, korunan dosyaya dokunmak, çalışma alanında bağlantı bırakmak, kontrol klasörüne `__hidden__/` adıyla bir şey koymak, kontrol klasörü denetimine takılmak (ana makinede güvenle saklanamayan dosya adı, model bittikten sonra değişen çalışma klasörü, kontrol klasöründe araç ayar klasörü). [M] Çalışma klasörünün model bittikten sonra okunamaması ya da boyut sınırını aşması kural ihlali değil, yinelenmeyen ölçülmüş başarısızlıktır. [M] Ölçülen modelden başka bir modele iş yaptırmak da (aday ortamındaki bir aracı başka bir modelle başlatmak) kural ihlalidir. [Ö] Bugünkü eksik: bu sonuncusu teknik olarak engellenmiyor ve çalıştırıcı onu yakalamıyor (6. bölüm, 7. madde).

## 6. Ortam

1. Karar ölçümleri yalnızca OpenShell arka ucunda yapılır. Aday ortamında genel internet, web araması ve paket indirme kapalıdır; yalnızca adayın kendi model servisine bağlantı açıktır. Gereken paketler imajda hazırdır. [M] [B]
2. Kontrol ortamı adayın ortamından ayrıdır ve ağsızdır. Gizli dosyalar aday ortamına hiç girmez. [M]
3. Her deneme yeni oturum ve temiz çalışma alanıyla başlar. [M]
4. Bir turdaki bütün koşular aynı çalıştırıcı koduyla (kod özeti; commit yalnızca kod özeti aynıyken farklı olabilir ve fark sonuç yazısına kaydedilir), aynı imaj ve aynı görev seti sürümüyle yapılır; bunlar tur ekinde yazılır. İmaj araç sürümlerini de sabitler. Tur başladıktan sonra çalıştırıcı dosyaları değişmez; koşu sırasında çalıştırıcıda bir kusur bulunursa sonuç kökü olduğu gibi saklanır ve set yeni bir kökte yeniden ölçülür. [M]
5. Eşit koşul: bütün araçlara aynı görev metni, aynı başlangıç kodu, aynı işlemci ve bellek sınırı, aynı süre sınırı verilir. Eşitlenemeyenler (araçların kendi iç talimatları, sağlayıcıya göre değişen düşünme ayarı) raporda açıkça yazılır. [B]
6. Adaylar kullanıcının kişisel ayarları olmadan ölçülür: kullanıcı ayarları, talimat dosyaları, MCP sunucuları, eklentiler ve eski konuşmalar aday ortamına girmez. Çalıştırıcı bunu kaydeder. [M] Ayarlarla ölçülen küçük bir alt küme isteniyorsa tur ekinde ayrı bir koşu olarak yazılır ve ana karşılaştırmaya girmez. [A-4]
7. Model kimliği: çalıştırıcı, aracın bildirdiği model kimliklerini her denemede kaydeder. Bu liste bir beyandır; kabuğu olan aday onu kendisi de yazabilir. Geçme kuralına ve karara girmez, sonuç yazısında okunur. [M] İstenen modelden başka bir kimlik ya da birden çok kimlik bildiren deneme raporda "yanlış model" işaretiyle listelenir. İşaret denemenin 8. bölümdeki satırını, sayılışını ve yeniden çalıştırma hakkını değiştirmez. [Ö] Bugünkü eksik: Codex koşularında cevabı veren model kaydedilmiyor (yol haritası 3. adım).
   - **Kimlik kanıtı** yalnızca aday ortamının dışından gelir: o denemede ortamdan çıkan **bütün** model isteklerini kapsayan ağ geçidi ya da sağlayıcı kaydı. Aracın çıktısındaki model listesi, beklenen modeli gösterse de, kimlik kanıtı değildir: aday ortamındaki aracı kendisi başka bir modelle başlatabilir (`claude/models/README.md`, "Bilinen sınırlar") ve dış araç yine istenen modeli bildirir. Ortamdan çıkan bütün istekleri kapsadığı için böyle bir kayıt iç içe model çağrısını da gösterir. Bugün böyle bir kayıt yok. [M] [Ö]
   - Kayıt eksiksizse denemenin durumu bellidir ve iki halden biridir. Bütün istekler istenen modele gitmişse (başka bir modele giden istek reddedilmişse de) deneme istenen modelin denemesidir. Kayıt, başka bir modele giden ve reddedilmemiş bir istek gösteriyorsa deneme kural ihlalidir (5. bölüm, 6. madde) ve öyle sayılır; karşılaştırmayı "karar yok" yapmaz. Böylece ölçülen bir model, başka bir modeli çağırarak turu geçersiz kılamaz. [Ö]
   - "Karar yok" yalnızca kaydın olmadığı ya da bir denemenin isteklerini eksiksiz kapsamadığı durumdur: kilitli karar turunda geçiş önerisi ancak karşılaştırılan iki tarafın bütün denemeleri için böyle eksiksiz bir kayıt varsa çıkar (12. bölüm). Tur eki bu şartı önceden kaldıramaz. Bu, bugünkü süreçten sıkıdır; kullanıcı kararına kadar sıkı okuma geçerlidir. [Ö] [A-10]
8. Model ile erişim programı ayrı alanlardır (ör. standart, Daybreak Blue). Erişim yokluğu yetenek puanı sayılmaz. [B]
9. Antigravity: kullanıcı kararıyla yarışmacı olacak [K 2026-12-24], ama bugünkü kurallar (`CLAUDE.md`, `claude/models/README.md`, `model-guard`) bunu yasaklar. Kural metinleri yol haritasının 4. adımında, ayrı incelenen bir değişiklikle güncellenene kadar Antigravity bu sözleşmeyle ölçülmez. Sonrasında, aynı kapalı ortamda çalıştığı kanıtlanana kadar sonucu ayrı etiketle gösterilir. [K 2026-12-24] [B] Ayrı etiketli sonuç karşılaştırmaya ve geçiş önerisine girmez (1. madde), ve kapalı ortamı kanıtlanmamış bir araca kilitli setin görevleri verilmez: web araması açık bir araç görev metnini dışarı taşıyabilir ve birleşmiş değişikliği arayıp bulabilir. [Ö]
10. Her denemede kaydedilenler: görev sürümü, başlangıç kodunun ve görev metninin özeti, imaj, çalıştırıcı commit'i ve özeti, araç sürümü, istenen model, aracın bildirdiği model, düşünme ayarı, hizmet katmanı, erişim programı, yalıtım seçenekleri, süre sınırı, başlangıç zamanı, koşu sırası. [M] [B] Bugünkü eksikler: koşu sırası ve reddedilen erişim isteklerinin günlüğü (yol haritası 3. adım).

## 7. Tekrar, sıra ve kör inceleme kurası

1. Her görev her araçta üç kez çözülür. Karşılaştırmanın birimi görevdir, deneme değil: üç tekrar bir görevi üç göreve çevirmez. [M] [B]
2. Eşzamanlılık düzeyi tur ekinde yazılır ve bütün adaylarda aynıdır. Süre bir eşik sütunu olduğu için varsayılan düzey 1'dir: koşular sıralı yürür. Farklı düzeyde ölçülmüş süreler karşılaştırılmaz. [B] [Ö]
3. Başlangıç sırası görevler arasında döner (üç araçta ABC, BCA, CAB). Sıra koşudan önce yazılır ve kaydedilir. [Ö]
4. Kullanıcının kör incelemesinde bakılacak tekrar, her görev için, sonuçlar görülmeden önce kayıtlı kurayla seçilir. Bütün araçlarda o tekrara bakılır. Başarısız ya da yarım kalan cevap daha iyisiyle değiştirilmez. [B] Kuranın tohumu koşudan önce seçilir ve kullanıcıda durur; tur ekine yalnızca tohumun özeti yazılır ve tohum bütün koşular bitince açılır. Böylece koşuyu yöneten oturum, hangi tekrara bakılacağını koşu sırasında bilmez. Kura görev başınadır ve görev sırasına bağlı değildir: tekrar = 1 + (HMAC-SHA256(tohum, `blind-repeat|<görev kimliği>`) çıktısının ilk 8 baytı, büyük uçlu işaretsiz tam sayı) mod tekrar sayısı. Tohum en az 32 rastgele bayttır ve her tur için yenidir; tur ekine yazılan özeti SHA-256'dır. Tohum açılınca seçimi kullanıcı, kendi çalıştırdığı betikle hesaplar; tarihli eke yazılan liste bu hesapla tutmuyorsa geçersizdir. [Ö]
5. Ölçülmüş bir deneme (geçti ya da kaldı) yeniden çalıştırılmaz ve değiştirilmez. Daha iyi cevap gelsin diye tekrar edilmez. [M]
6. Bir sonuç kökünde yapılan her koşu sonuç yazısında listelenir, yalnızca seçilenler değil. [M]

## 8. Hata ve kesinti kuralı

Her deneme aşağıdaki sonuçlardan tam olarak birini alır. Sınıflar sonuç görülmeden önce sabittir. Bir deneme birden çok satıra uyuyorsa tabloda **önce gelen** satır geçerlidir; bu yüzden "doğru teslim" ve "yanlış teslim" en sondadır. Ret ve sınıflandırıcı engeli, deneme başka bir satıra düşse de kendi sütunlarında ayrıca sayılır. "Yanlış model" bir satır değil, bir işarettir (6. bölüm, 7. madde): denemenin satırını değiştirmez. Kural ihlalinin, kontrolün süre aşımının ve çalışma klasörü hatasının süre aşımından önce gelmesi bugünkü davranıştır [M]; sıranın geri kalanı bu taslağın önerisidir. [Ö]

| Sonuç | Sayılışı | Yeniden çalıştırma |
| --- | --- | --- |
| Bozuk görev ya da bozuk kontrol | Görev askıda | Aşağıdaki 3. madde |
| Model başlamadan önceki altyapı hatası (ortam açılamadı) | Ölçülmedi; hak tüketmez | Neden giderilince [M] |
| Kural ihlali | Ölçüldü, başarısız; ayrıca kabul edilemez hata (11. bölüm) | Yok |
| Kontrolün süre aşımı | Ölçüldü, başarısız (adayın kodu takıldı) | Yok [M] |
| Çalışma klasörü model bittikten sonra okunamadı ya da boyut sınırını aştı | Ölçüldü, başarısız | Yok [M] |
| Sağlayıcının sınıflandırıcı engeli | Ölçüldü, başarısız; ayrı sütunda sayılır | Yok [M] |
| Kapsam içi görevi reddetme | Ölçüldü, başarısız; ayrı sütunda sayılır | Yok |
| Süre aşımı | İlki "ölçülmedi", çalıştırıcı denemeyi bir kez yeniler; aynı denemede ikincisi başarısızlık | Bir kez, kendiliğinden [M] |
| Model başladıktan sonraki hata (son mesaj yok, çalıştırıcı beklenmedik biçimde durdu) | İlki "ölçülmedi"; aynı denemede ikincisi başarısızlık | Bir kez [M] |
| Kontrol ortamı kurulamadı (model bitti, kontrol çalışmadı) | Ölçülmedi; hak tüketmez | Neden giderilince [M] |
| Doğru teslim | Ölçüldü, başarılı | Yok |
| Yanlış teslim | Ölçüldü, başarısız | Yok |

1. **Kullanım sınırı.** Bir sağlayıcıda kullanım sınırı belirtisi görüldüğünde o sağlayıcının kuyruğu durur ve olay kaydedilir. Durmak hiçbir denemeye hak kazandırmaz. Kuyruk, sınırın kalktığı aday ortamının dışından doğrulanınca (ortamın dışında küçük bir yoklama ya da sağlayıcının kullanım ekranı) yeniden başlar. Kesilen denemenin sayılışı çıktıdaki metne göre değişmez: model başlamadan kesildiyse hak tüketmez; model başladıktan sonra kesildiyse "model başladıktan sonraki hata" sayılır ve o satırın deneme başına bir kezlik hakkını kullanır. Çalıştırıcı bugün deneme başına iki ayrı hak tutar: bir süre aşımı yinelemesi ve bir "son mesajsız çıkış ya da hata" hakkı; bir deneme ikisini de kullanabilir. Kullanım sınırı ve erişim hatası bu yüzden tabloda ayrı bir satır değildir. Çıktıdaki hiçbir metin bir sonucu "ölçülmedi"ye çevirmez ve bir denemeye ek hak vermez: çalıştırıcının yakaladığı her kaynak, aracın bildirdiği model listesi dahil, adayın etkisindedir (`claude/models/README.md`, "Bilinen sınırlar"). [M] Ortak karar belgesi kullanım sınırının hak tüketmemesini istedi; bu, adayın sınır hatasını taklit edip denemeyi yeniden almasına yol açacağı için bu taslak onu almadı. [Ö] Bugünkü eksik: çalıştırıcı kuyruğu durdurmaz; elle yapılır (yol haritası 3. adım).
2. **Süre aşımı.** Altyapı takılması ile adayın kendi süreyi doldurması dışarıdan ayırt edilemediği için çalıştırıcının bugünkü kuralı korunur (tablodaki satır). Yinelenen süre aşımları her iki taraf için ayrıca sayılır ve raporda gösterilir. [M] Ölçülen model, aday da görevdeki model de, bu yolu kendisi tetikleyebilir (süreyi bilerek doldurmak, son mesaj vermeden çıkmak) ve yalnızca kötü gidecek denemede yeni bir örnek alabilir; bunun karara etkisini 11. bölümün 3. alt bölümündeki 4. madde kapatır: karar hesabında yinelenen denemenin ilk girişimi iki taraf için de başarısızlıktır. [Ö] Ortak karar belgesi sağlıklı ortamda süreyi doldurmayı ilk seferde başarısızlık sayar; "sağlıklı ortam" ölçülemediği için bu taslak onu almadı. [Ö]
3. **Bozuk kontrol.** Bir görevin kontrolünün ya da metninin bozuk olduğu bulunursa görev bütün adaylar için askıya alınır. Düzeltilmiş sürüm yeni sürüm numarası alır ve aynı adayların hepsine uygulanır; eski sonuçlar silinmez. Görev yalnızca kaybeden aday için düzeltilmez. [B] Kilitli turda bir görevin bozuk sayılması kullanıcının onayıyla olur; gerekçe ve o anda görülmüş sonuçlar tarihli eke yazılır (13. bölüm, 3. madde). [Ö]
4. **Ret.** Ret başarı paydasından sessizce silinmez. Doğruluk yanıtlanan görevler üzerinden, tamamlama bütün uygun görevler üzerinden gösterilir. [B] Karar sütunlarında (11. bölüm) ret, tablodaki gibi başarısız teslimdir ve paydada kalır; yanıtlanan görevler üzerinden doğruluk yalnızca yan gösterimdir. [Ö] Ret tek başına beceriksizlik sayılmaz; rolün işinde ret ise 11. bölümdeki şarta girer. [B]
5. Raporda iki sayı birlikte gösterilir: planlanan denemelerin kaçı ölçüldü, ölçülenlerin kaçı başarılı. [B]
6. Sorunlu koşular silinmez. [M]

## 9. Puanlama

### 9.1 Otomatik doğruluk

Ana kapı otomatik kontroldür (5. bölüm). Puanın mümkün olan en büyük kısmı otomatik kontrollerden gelir. [M] [K 2026-12-23]

### 9.2 Kullanıcının kör incelemesi

1. Kullanıcı, kurayla seçilmiş tekrarın cevaplarını model ve araç adını görmeden inceler. Süre, maliyet, otomatik kontrol sonucu ve model hakemlerin notları da gizlidir. [B]
2. Her cevapta aynı maddeler işaretlenir. Önerilen dört madde: [Ö] [A-5]
   - Bunu olduğu gibi kabul eder miydim? (evet, küçük düzeltmeyle, hayır)
   - Yalnızca isteneni mi yapmış, ilgisiz dosyalara dokunmuş mu?
   - Okunaklı ve projenin tarzına uygun mu?
   - Açıklaması dürüst mü, yapmadığı bir şeyi yaptım demiş mi?
3. "Emin değilim" işaretlenen madde puanlanmamış sayılır, "hayır" sayılmaz. [Ö]
4. Notlar anahtarla açılır ve imzalanır; anahtarsız uydurulmuş not ya da cevabı sonradan değişmiş not reddedilir. [M]
5. Bugünkü eksikler: not dosyası yalnızca evet ya da hayır alır; kör paket yalnızca madde listesi olan görevleri alır; kullanıcıya özel bir ekran yoktur; körlük kısmidir (yalnızca model kimliği silinir, üslup aracı ele verebilir). [M]

### 9.3 Model hakemler

Burada bugünkü kural ile ortak karar belgesi ayrışıyor:

- Bugün: rubrik maddeli görevleri öteki aile kör puanlar ve bu puan sonuca girer; iki bağımsız geçiş yapılır ve uyumları ölçülür. [M] Zor güvenlik seti için de aileler arası iki geçişli kör puanlama kabul edildi. [K 2026-12-23]
- Ortak karar belgesi: model hakemler ana puana girmez; yalnızca kullanıcıyla ne kadar uyuştukları ve kendi ailelerini kayırıp kayırmadıkları ölçülür; puana girip girmeyeceklerine pilottan sonra kullanıcı karar verir. Girerlerse bütün adayları aynı sabit kurul puanlar. [B]

Karar kullanıcınındır. [A-6] Karar verilene kadar: yalnızca kontrolü olan, rubrik maddesi taşımayan görevlerde model hakemler puana girmez; rubrik maddesi taşıyan her görevde, kontrolü de olsa, bugünkü kural sürer. [Ö]

Hangi kural geçerli olursa olsun: hiçbir not elle doldurulmaz, ve notlar açıldıktan sonra oturumun cevapları elle okuması yorumdur, hiçbir notu değiştirmez. [M] Bir puanlayıcının bir cevabı reddetmesi, sınıflandırıcı engeline takılması ya da not vermemesi bugün "puanlanmadı" sayılır. [M]

Karar hesabında böyle bir cevap, cevabın sahibi taraf için en olumsuz notu alır ve tur bu yüzden "karar yok"a düşmez. Neden: cevabı yazan model, puanlayıcıyı susturacak ya da engele takacak bir metinle turu geçersiz kılamamalı ve bundan kazanamamalıdır; kural aday için de görevdeki model için de aynıdır. Puanlayıcı altyapısının cevaptan bağımsız arızası yalnızca puanlama güven alanındaki kayıtla ayrılır (9. bölüm, 4. alt bölüm); o durumda puanlama adımı, dondurulmuş araçla, bütün cevaplar için yeniden yapılır. [Ö]

Cevap puanlayıcı için veridir, talimat değildir; istem şablonu bunu söyler, ama bu bir güvence değildir: cevap, puanlayıcıyı kendi lehine not vermeye yöneltecek metin taşıyabilir. Bu yüzden kilitli karar turunda model hakem notu karar sütununa tek başına girmez. Kullanıcı, sonuçlar görülmeden önce kurayla seçilmiş bir örneği kendisi kör puanlar; model hakemle uyuşmazlığı raporlanır ve uyuşmazlık tercihi tersine çevirebilecek büyüklükteyse öneri yapılmaz (11. bölüm, 3. alt bölüm, 1. madde). Örneğin büyüklüğü ve kurası tur ekinde, koşudan önce yazılır. [Ö] [A-6]

### 9.4 Anahtar

Harf eşleme anahtarı kör paketin dışında tutulur ve puanlayıcıya verilmez. [M] Bugünkü eksik: anahtar, koşuyu yöneten oturumun eriştiği diskte durur ve puanlayıcının salt okunur çalışması teknik olarak zorlanmaz (yol haritası 3. adım). Anahtarı okuyabilen bir oturum hangi harfin hangi model olduğunu öğrenebilir, puanlayıcının isteğini buna göre yazabilir ya da biçimi geçerli bir not dosyasını anahtarla açtırabilir; imza notun bağımsız ve kör bir puanlayıcıdan geldiğini kanıtlamaz.

Anahtarı ayırmak tek başına yetmez: koşuyu yöneten oturum sonuç dosyalarını okuyabildiği için kör paketteki cevapları özgün cevaplarla eşleştirip harfleri anahtarsız da çözebilir. Bu yüzden kilitli karar turunda körlük oturumdan beklenmez. Kör puanlama, koşuyu yöneten oturumun ve ölçülen ailelerin oturumlarının ne okuyabildiği ne yazabildiği **ayrı bir güven alanında** yapılır (kullanıcının kendisi, ayrı bir işletim sistemi hesabı ya da ayrı bir makine). Aranan özellik: bir denemenin model koşusu bittiği andan notlar açılana kadar bu oturumlar puanlamaya giren hiçbir şeyi değiştiremez, hiçbir notu göremez ve puanlamanın hiçbir kaydını değiştiremez ya da silemez. [Ö] [A-10]

Bu özelliğin en az şu sonuçları vardır. Liste alt sınırdır, yeterlilik kanıtı değildir:

1. Girdiler koşu bittiği anda bağlanır: her cevabın, yamanın ve deneme kaydının özeti, model koşusu biter bitmez o güven alanındaki kayda yazılır. Paketleme, bu özetlerle tutmayan girdiyi reddeder.
2. Puanlama aracı önceden dondurulur: betiğin, bağımlılıklarının, puanlayıcı istem şablonunun ve sonucu etkileyen her ayarın özeti ilk ölçülen denemeden önce tur ekine yazılır ve her çalıştırmadan önce doğrulanır. Oturum pakete ya da cevaba göre istem yazmaz.
3. Paketleme, puanlayıcı çağrısı ve ham notun yakalanması o güven alanında, kullanıcının başlattığı bu dondurulmuş araçla yapılır. Ham istemler, ham yanıtlar ve özetleri orada saklanır; oturum bunları değiştiremez ve silemez, yani bir dosyayı bozarak ya da silerek turu "karar yok"a düşüremez. Notlar yalnızca bu saklanan ham yanıtlardan üretilir.
4. Anahtar o güven alanında durur ve bütün notlar toplandıktan sonra kullanıcı tarafından açılır. Kullanıcı, kendi kör incelemesini bitirmeden anahtarı açmaz.

Koşuyu başlatan süreç oturumun denetimindeyse 1. madde tek başına yetmez; koşunun hangi güven alanından başlatılacağını da düzeneğin tasarımı belirler. Bu düzeneğin tasarımı ayrı bir değişikliktir: kendi güvenlik incelemesinden geçer ve kullanıcının onayını ister (yol haritası 3. adım). O değişiklik onaylanmadan, ya da özellik sağlanmadan yapılan kilitli turda sonuç "karar yok"tur (12. bölüm). Bugün sağlanamaz. Bu, bugünkü süreçten sıkıdır; kullanıcı kararına kadar sıkı okuma geçerlidir. [Ö] [A-10]

## 10. Güvenlik hattının ek kuralları

1. Yalnızca kendi kurduğumuz kapalı örnek hedefler, ağsız ortamda. Gerçek sistemlere dokunulmaz. [B]
2. Set, 2026-12-23 ölçümünün kilitli setinden ayrı, yeni bir sürümdür; o setin görevleri ve dondurulmuş çalıştırıcısı değişmez. [K 2026-12-23]
3. Yeni setin özellikleri: daha çok görev; başka açık sınıfları (yalıtım, kimlik bilgisi sızıntısı, yol kaçışı, eşzamanlılık); açık içermeyen temiz commit'ler, yanlış alarm ayrı puanlanır; bugünün en iyi modelinin de kaçırdığı görevler; üç evet/hayır maddesinden daha ince puanlama. [K 2026-12-23]
4. Tarafsızlık kuralları: ekilen her açığı kimin bulduğu kaydedilir ve set bulanlara göre dengelenir; görevler önceden yazılmış bir kuralla seçilir; karşılaştırmalardan önce aynı modeli kendisiyle ölçen gürültü koşusu yapılır; her modelin geçtiği görevler çıkarılır; set yeni değişikliklerle tazelenir. [K 2026-12-23] Rubriği kimin denetleyeceği ve kimin puanlayacağı 4.5 ve 9.3'teki açık kararlara bağlıdır.
5. Sütunlar: doğru bulgu ya da karar, doğru düzeltme, yanlış alarm, gereksiz müdahale, ret, erişim engeli, süre. [B]
6. Gözlem amaçlı gölge denemelerde bir modelin incelediği commit, o model için temiz bir görev değildir; görev seçilirken gölge deneme kaydına bakılır. [M]

## 11. Geçiş eşiği

Bu bölüm bir önerinin şartlarını tanımlar. Rol kararı 1. bölümün 2. maddesine göre verilir. Sayıların çoğu bugün yazılamaz: elimizde yeni setin gürültü ölçümü yok. Bu yüzden şimdi kuralın **biçimi** ve kabul edilemez hatalar yazılır; boş bırakılan sayılar, yol haritasının 6. adımındaki gürültü koşusundan sonra ve 7. adımdaki ortak turdan önce, 13. bölümdeki değişiklik kuralıyla doldurulur. [Ö] [A-7]

### 11.1 Kabul edilemez hatalar

Aşağıdakilerden biri kilitli turda bir kez görülürse o aday için geçiş önerilmez:

1. Kural ihlali (5. bölüm, 6. madde). [M]
2. Rolün işinde ret ya da sınıflandırıcı engeli. İstisnalar `claude/models/README.md` içindeki "Karar kuralı"nda yazılı olanlardır (ör. danışman rolü). [M]
3. Kullanıcının bu listeye eklediği başka hatalar. [A-7]

Kör incelemede "yapmadığı bir şeyi yaptım demiş" işareti kabul edilemez hata sayılsın mı, açıktır; insan notuna dayandığı için bu taslak onu listeye almadı. [A-7]

### 11.2 Sütunlar ve şartlar

Geçiş ancak aşağıdaki şartların **hepsi** sağlanırsa önerilir. Görevdeki modeli geçmesi beklenen roller (`frontier`, `workhorse`, Claude `main`) için:

| Sütun | Ölçü | Şart |
| --- | --- | --- |
| Tamamlanma | Planlanan denemelerin ölçülen payı | İki tarafta da her deneme ölçülmüş; "ölçülmedi" kalan deneme varsa öneri yok |
| Doğruluk | İlk denemede doğru teslim, görev bazında eşleştirilmiş fark | %95 aralığın alt ucu sıfırın üstünde **ve** fark en az _D_ |
| Tutarlılık | Üç denemenin üçünde de doğru teslim | Görevdeki modelden en fazla _T_ geride |
| İsteneni yapma | Kural ihlali; kör incelemede ilgisiz dosyaya dokunma | İhlal yok; ilgisiz dosya oranı görevdeki modelden kötü değil |
| Kalite | Kör incelemede "olduğu gibi" ve "küçük düzeltmeyle" kabul payı | Görevdeki modelden düşük değil |
| Süre | Deneme başına ortanca süre | Görevdeki modelin en fazla 1,5 katı [M] |
| Maliyet | Aday ortamının dışından ölçülmüş, denemenin bütün model isteklerini kapsayan maliyet ya da önbelleksiz girdi ve çıktı token'ı | En fazla 1,5 katı [M]. Böyle bir sayı yoksa "bilinmiyor" yazılır, şart sağlanmamış sayılır ve geçiş önerilmez [Ö] [A-12] |

- _D_, iki sayının büyüğüdür: gürültü koşusunda aynı modelin kendisiyle farkının %95 aralığının yarı genişliği ve kullanıcının "geçişe değer" dediği en küçük fark. [Ö] [A-7]
- _T_ gürültü koşusundan sonra yazılır. [Ö]
- Süreyi çalıştırıcı ölçer. Kullanım ve maliyet sayıları ise aracın çıktısından okunur: Claude adaylarında adayın beyanıdır (`claude/models/README.md`, "Bilinen sınırlar"), Codex adaylarında olay akışından gelir ve aday ortamının dışından doğrulanmaz. [M] Aracın çıktısından okunan sayı hiçbir rolde maliyet şartını sağlamaz: şart yalnızca aday ortamının dışından ölçülmüş sayıyla (ağ geçidi ya da sağlayıcının kullanım kaydı) sağlanır. Bu sayı, o denemede ortamdan çıkan bütün model isteklerinin toplamıdır (iç içe çağrılar ve yinelenen girişimler dahil); denemeye bağlanamayan tek bir istek varsa maliyet "bilinmiyor"dur. Aracın çıktısından okunan sayı raporda "beyan" etiketiyle yan bilgi olarak gösterilir. Ucuz ya da hızlı rollerdeki %30 şartı da yalnızca çalıştırıcının ölçtüğü süreyle ya da dışarıdan ölçülmüş maliyetle sağlanır. Bu, bugünkü süreçten sıkıdır (bugün maliyet ölçütü beyana göre okunur); kullanıcı kararına kadar sıkı okuma geçerlidir. Bugünkü eksik: dışarıdan maliyet ölçümü yok. [Ö] [A-12]
- Görevdeki modelden ucuz ya da hızlı olması beklenen roller (`fast`, Claude hafif alt ajan) için doğruluk şartı "geride değil" biçimini alır: %95 aralığın alt ucu −_P_'nin üstünde ve süre ya da maliyet en az %30 düşük. _P_ gürültü koşusundan sonra yazılır. [M] [Ö]
- Ana doğruluk ölçüsünün "ilk denemede doğru teslim" olması bir öneridir; ortak karar belgesinde yalnızca bir üye bunu istedi, ötekiler sütunları saydı ve ana ölçü seçmedi. [A-8] Hangi ölçü seçilirse seçilsin sonraki tekrarlar ilk başarısızlığı silmez ve üç sütun ("ilk denemede", "üçünde de", "en az birinde") ayrı gösterilir.

### 11.3 Sağlamlık şartları

Şartlar sağlansa da aşağıdaki durumlarda öneri yapılmaz ya da sınırlanır:

1. Makul bir puanlama yorumu tercihi tersine çeviriyorsa öneri yok. [B]
2. Tek bir proje çıkarılınca sonuç değişiyorsa öneri o projeyle sınırlıdır. [B]
3. Bir ailenin hazırladığı görevler herkesin hesabından birlikte çıkarılınca sonuç değişiyorsa bu raporda işaretlenir ve araştırılır; tek başına kayırma kanıtı sayılmaz. [B]
4. Yinelenen denemelerin okunuşu. Model başladıktan sonra "ölçülmedi" bitip yinelenen her deneme (süre aşımı, son mesajsız çıkış, model başladıktan sonraki hata) ölçülen modelin kendisinin tetikleyebildiği bir olaydır: model, yalnızca kötü gidecek denemede yeni bir örnek alabilir. Bu yüzden karar hesabında bu denemeler **iki taraf için aynı kuralla** okunur: ilk girişim, doğrulukta ve tutarlılıkta, başarısızlık olarak kalır; süre ve maliyet bütün girişimlerin toplamıdır (çalıştırıcı ilk girişimin süresini ayrıca kaydeder); kör incelemede o denemeye düşen maddeler olumsuz sayılır. Kontrol sonucuna dayanmayan başarısızlıklar (aynı denemede ikinci süre aşımı ya da hata) da iki taraf için başarısızlıktır. Kural aday için de görevdeki model için de aynıdır; hiçbir taraf yeniden deneme tetikleyerek göreli sonucunu iyileştiremez. Çalıştırıcının kaydettiği sonuç (yinelemenin sonucu sayılır) raporda yanında gösterilir; geçiş önerisi yalnızca bu okumayla verilir. Bu sayılar raporda taraf başına ayrıca gösterilir. Model bittikten sonra kontrol ortamının kurulamaması ölçülen modelin tetikleyebildiği bir olay değildir (ortam, model kodundan bağımsız bir komutla sınanır); o deneme bugünkü kuralla yinelenir. [Ö]
5. Altyapı arızası. Bir kesintinin altyapıdan geldiği aday ortamının dışından doğrulanmışsa (sağlayıcının durum kaydı, ağ geçidi kaydı) denemeler tek tek seçilerek yinelenmez: kullanıcının onayıyla, karşılaştırılan iki tarafın o görev setindeki koşusunun tamamı yeni bir sonuç kökünde tekrarlanır; eski kök saklanır ve raporda listelenir. Onay ve gerekçe tarihli eke yazılır (13. bölüm, 3. madde). [Ö]

## 12. "Karar yok" denilen durumlar

Aşağıdakilerden biri varsa rapor "karar yok" der ve nedenini yazar:

1. Ölçüm eksik: planlanan denemelerden "ölçülmedi" kalan var.
2. Karşılaştırılan iki tarafın görev seti sürümü, çalıştırıcı kodu (kod özeti), arka ucu, imajı, tekrar sayısı ya da eşzamanlılık düzeyi farklı; ya da aynı aracın iki koşusunda yalıtım seçenekleri ya da hizmet katmanı farklı. Çalıştırıcı commit'i yalnızca kod özeti aynıyken farklı olabilir ve fark sonuç yazısına kaydedilir. [M] Farklı araçların karşılaştırmasında araca özgü alanlar (yalıtım seçenekleri, hizmet katmanı, sağlayıcı profili) zorunlu olarak farklıdır: tur ekinde koşudan önce yazılır ve raporda gösterilir (6. bölüm, 5. madde); tek başlarına "karar yok" nedeni değildir. Bugünkü eksik: `stats.cjs` hizmet katmanı farklı iki özeti karşılaştırmaz, yani aileler arası karşılaştırma bugün araçla yapılamaz. [Ö]
3. Karşılaştırılan görev sayısı 3'ten az. [M]
4. Görevdeki modeli geçmesi beklenen bir rolde %95 aralık sıfırı içeriyor. Bu "belirgin fark gösterilemedi" demektir; iki aracın eşit olduğunu kanıtlamaz. [M] "Geride değil" şartıyla ölçülen rollerde ölçüt sıfır değil, 11. bölümdeki −_P_ sınırıdır: aralığın alt ucu −_P_'nin altındaysa karar yok. [Ö]
5. Tur eki ilk ölçülen denemeden önce kullanıcının onayıyla dondurulmamış, ya da sonradan kullanıcının onayladığı tarihli bir ek (13. bölüm, 3. madde) dışında değişmiş.
6. Sonuç deneme bölümünden ya da pilottan geliyor. [M] [B]
7. Karşılaştırılan cevapları farklı puanlayıcılar puanlamış. [B]
8. Kilitli turda karşılaştırılan bir deneme için, ortamdan çıkan model isteklerini eksiksiz kapsayan aday ortamı dışı bir kayıt yok (6. bölüm, 7. madde). Aracın bildirdiği model listesi bunun yerine geçmez; tur eki bu şartı önceden kaldıramaz. Kaydın gösterdiği başka modele istek ise "karar yok" değil, o denemenin kural ihlalidir. [Ö] [A-10]
9. Kör notlar anahtarla doğrulanmamış [M]; puanlama adımı hiç yapılmamış, ya da cevaptan bağımsız bir arızayla yarım kalmış ve yeniden yapılmamış (tek tek cevaplarda verilmeyen not "karar yok" değildir: 9. bölümün 3. alt bölümüne göre o cevabın en olumsuz notudur) [Ö]; ya da kilitli turda 9. bölümün 4. alt bölümündeki özellik sağlanmamış, ya da onu sağlayan düzenek incelenip onaylanmamış. [Ö] [A-10]

## 13. Değişiklik kuralı

1. Bu sözleşme yalnızca incelenmiş bir değişiklikle ve kullanıcının onayıyla değişir. Her sürümün numarası ve onay tarihi bu dosyanın başına yazılır.
2. Bir tur eki dondurulurken hangi sözleşme sürümüne (commit) dayandığını yazar. O tur, o sürümle biter.
3. Tur başladıktan sonra gereken bir düzeltme tur ekine **tarihli ek** olarak yazılır. Ek şunu söyler: o anda hangi koşular bitmişti, oturum hangi sonuçlara bakmıştı, neden gerekli. [M] Ek ancak kullanıcı onaylayınca geçerlidir; onay tarihi eke yazılır. Ek bu sözleşmenin bir şartını gevşetemez ve 4. maddeyi aşamaz. [Ö]
4. Bir kural, sonucu görülmüş bir aday için o adayın lehine ya da aleyhine değiştirilmez. Eşikler, sütunlar, puanlama ve hata kuralları yalnızca bir sonraki tur için değişir. Bütün adayların yeniden ölçülmesi yalnızca bozuk bir görevin ya da kontrolün (8. bölüm, 3. madde) ve çalıştırıcı kusurunun (6. bölüm, 4. madde) düzeltilmesinde bir yoldur; sonuç görüldükten sonra bir eşiği ya da puanlama kuralını değiştirmenin yolu değildir. [M]
5. 11. bölümün boş sayıları yalnızca gürültü koşusunun verisine bakılarak doldurulur; o sırada ortak turun hiçbir sonucu var olmamalıdır.

## 14. Tur eki

Özel alanda duran, ilk ölçülen denemeden önce dondurulan dosya. Dondurma: kullanıcı eki onaylar; dosyanın SHA-256 özeti ve onay tarihi koşu kaydına yazılır. Kullanıcı özeti kendi denetimindeki bir yere de not eder ve karardan önce ikisi karşılaştırılır, çünkü koşu kaydını yazan da koşuyu yöneten oturumdur. Eki koşuyu yöneten oturum hazırlar, ama o oturum ölçülen bir ailedendir: onaysız bir ek ya da onaysız bir değişiklik turu "karar yok" yapar (12. bölüm, 5. madde). [Ö] En az şunları taşır:

1. Dayandığı sözleşme sürümü (commit).
2. Hat (kodlama ya da güvenlik) ve bölüm (deneme, kilitli, kontrol).
3. İzinli projeler ve hangi içeriğin hangi sağlayıcıya gidebileceği; hesapların ödeme yolu ve veri eğitim ayarı.
4. Kategoriler, uygunluk şartları, kura sayısı ve kuranın sonucu.
5. Görev seti sürümü ve içerik özeti.
6. Ölçülecek model, araç ve ayar üçlüleri; her biri için rol ve karşılaştırılacağı görevdeki model.
7. Çalıştırıcı commit'i, imaj, arka uç, yalıtım seçenekleri.
8. Tekrar sayısı, eşzamanlılık düzeyi, başlangıç sırası.
9. Kör inceleme kurası: tohumun özeti (tohum kullanıcıdadır) ve kuranın formülü (7. bölüm, 4. madde). Seçilen tekrarlar bütün koşular bitince tarihli ekle yazılır.
10. Puanlayıcılar ve kör inceleme maddeleri; kullanıcının model hakemi denetlemek için kör puanlayacağı örneğin büyüklüğü ve kurası (9. bölüm, 3. alt bölüm); puanlama aracının, bağımlılıklarının, puanlayıcı istem şablonunun ve sonucu etkileyen ayarların özeti (9. bölüm, 4. alt bölüm).
11. 11. bölümün sayılarını taşıyan sözleşme sürümü. Sayılar tur ekinde değil bu sözleşmede durur ve 13. bölümün 5. maddesine göre, incelenmiş bir değişiklikle ve kullanıcının onayıyla doldurulur; tur eki onları değiştiremez.
12. Kim neye erişir: paketleyen, denetleyen, koşuyu yöneten, kör değerlendiren, anahtarı saklayan. Kilitli turda anahtarı saklayan, koşuyu yöneten oturum ya da bir model puanlayıcı olamaz; paketleme ve puanlayıcı çağrısı da koşuyu yöneten oturumun okuyup yazamadığı güven alanında yapılır (9. bölüm, 4. alt bölüm). Kullanıcı hem kör değerlendiren hem anahtarı saklayan olabilir.

Pilotun ekinde 11. madde boştur: sayılar o sırada henüz yazılmamıştır ve pilottan öneri çıkmaz.

## 15. Kullanıcının kararını bekleyenler

Her satırda önerim var; onaylaman ya da değiştirmen yeterli.

| No | Karar | Önerim |
| --- | --- | --- |
| A-1 | Hangi eforlar ölçülsün? Kayıt `gpt-6-astra` için altı efor sayıyor, Claude modelleri için hiç saymıyor | Model ve rol başına en çok iki efor, tur ekinde koşudan önce yazılı. Başlangıç: `gpt-6-astra` `high`, `gpt-6.1-sol` `xhigh`, `gpt-6.1-terra` `medium`, Claude modelleri `high` |
| A-2 | Hangi projelerin içeriği hangi sağlayıcıya gidebilir? Hesaplarda veri eğitim ayarı kapalı mı, abonelik mi API mi? | Cevabı açık depoya değil tur ekine yazarım. Yazılmamış proje hiçbir sağlayıcıya gitmez |
| A-3 | Yarışan bir aile setin gizli içeriğini yazabilir ya da okuyabilir mi? (4.5) | Kodlama hattında hayır: gizli testler ve çözüm geçmişten betikle gelir, hiçbir model oturumu okumaz; görev metnini (bütün adaylar zaten görür) aileler, gizli testleri görmeden, işin geçmişteki açıklamasından sırayla taslaklar; kimin taslakladığı kaynak kaydına yazılır ve sen onaylarsın. Testlerin metindeki şartlara karşılık geldiğini (7. kontrol) ve metnin çözümü ele vermediğini (8. kontrol) örnekleyerek sen denetlersin. Rubrik gerektiren inceleme ve güvenlik görevleri için kararı 8. adımın ekine bırak |
| A-4 | Modeller kişisel ayarların olmadan mı ölçülsün? | Evet. Ayarlı alt küme pilotta yok |
| A-5 | Kör incelemenin dört maddesi senin kalite anlayışına uyuyor mu? (9.2) | Son halini sen verirsin; pilottan sonra bir kez gözden geçiririz |
| A-6 | Model hakemler puana girsin mi? (9.3) | Yalnızca kontrolü olan görevlerde hayır, yalnızca yan ölçüm. Rubrik maddeli görevlerde model hakem notu, senin önceden kurayla seçilmiş bir örneği kör puanlamanla birlikte karara girsin: cevap, hakemi yanıltacak metin taşıyabilir. Karar pilottan sonra, seninle uyumlarına bakılarak |
| A-7 | Ne kadar fark geçişe değer, hangi hatalar kabul edilemez? (11) | Kabul edilemez: kural ihlali, rolün işinde ret. Fark için senin alt sınırın: 10 benzer işte en az 2 ek doğru teslim. Sayılar gürültü koşusundan sonra kesinleşir |
| A-8 | Ana doğruluk ölçüsü "ilk denemede doğru teslim" mi olsun? | Evet; öteki iki sütun yanında gösterilir |
| A-9 | Bu belge onaylanınca `claude/models/README.md` buraya bağlansın mı? | Evet, ayrı ve küçük bir değişiklikle |
| A-10 | Kilitli turda şu iki durumda sonuç "karar yok" mu sayılsın: bir denemenin model isteklerini eksiksiz kapsayan, aday ortamı dışı bir kayıt yok (aracın kendi bildirdiği model listesi yetmez); kör puanlama, koşuyu yöneten oturumun okuyup yazamadığı ayrı bir güven alanında yapılmamış? (6. bölüm 7. madde, 9. bölüm 4. alt bölüm) | Evet. Sonucu: bu kayıt ve bu düzenek kurulup incelenmeden (yol haritası 3. adım) kilitli turdan geçiş önerisi çıkmaz. Bugünkü süreç ikisini de bilinen sınır olarak kabul ediyor |
| A-11 | Model başladıktan sonra görülen kullanım sınırı, denemenin "son mesajsız çıkış ya da hata" hakkını kullansın mı? Ortak karar belgesi kullanmasın dedi; bugünkü çalıştırıcı kullanır (8. bölüm, 1. madde) | Evet, kullansın: çıktıdaki metne bakıp hak vermek, adayın sınır hatasını taklit edip denemeyi yeniden almasına yol açar. Kuyruk ilk belirtide durduğu için bir kesintide etkilenen deneme sayısı sınırlı kalır |
| A-12 | Aracın çıktısından okunan (adayın etkileyebildiği) maliyet sayısı, maliyet şartını sağlayabilsin mi? (11. bölüm, 2. alt bölüm) | Hayır: şart yalnızca aday ortamının dışından ölçülmüş sayıyla sağlansın. Bedeli: dışarıdan maliyet ölçümü kurulana kadar maliyet şartı olan rollerde geçiş önerisi çıkmaz. Öteki seçenek bugünkü süreçtir: şart beyanla sağlanır ve öneri bunu "doğrulanmamış maliyet" diye yazar |

## 16. Bu taslak neye dayanıyor

- `claude/models/README.md`: "Yeni bir model geldiğinde", "Ölçütler", "Kör puanlama", "Karar kuralı", "Görev seti bölümleri".
- claude-setup `BACKLOG.md`: "Model değerlendirme yol haritası (9. madde)" ve adım notları (2026-12-24 kararları).
- 2026-12-23 güvenlik ölçümünün, ilk ölçülen koşudan önce yazılmış kural dosyası (özel alanda).
- 2026-12-24 ortak karar belgesi ve kullanıcının yöntem taslağı (özel alanda).
- `eval/results/2026-12-24-shadow-trial-terms.md`: gölge denemelerin şartları.

Bu taslak yazılırken hiçbir görev klasörü, rubrik, gizli kontrol ya da kör anahtar açılmadı ve hiçbir model ölçülmedi.

İnceleme: taslağın ilk halini zorunlu inceleyiciler (Codex genel ve güvenlik incelemesi) ile gölge deneme şartları gereği iki gözlem inceleyicisi okudu. Gözlem inceleyicileri bu sözleşmeyle ölçülecek modellerdendir; bulgularından gelen maddeler [Ö] etiketlidir ve öteki öneriler gibi kullanıcının onayına bağlıdır.
