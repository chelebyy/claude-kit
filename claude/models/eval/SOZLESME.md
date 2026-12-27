# Ölçüm sözleşmesi

**Sürüm 0.3, taslak. Bağlayıcı değildir.** Kullanıcı bu metni onaylayıp dondurana kadar hiçbir ölçüm bu belgeye dayanamaz ve bu belge hiçbir kuralı değiştirmez. Kullanıcının 2026-12-27 kararları ve aynı günkü ağ geçidi denemesinin gösterdikleri işlendi; kararların listesi ve açık kalanlar 15. bölümdedir.

Bu belge, bir ölçüm turundan **önce** yazılan ve sonuçlar görüldükten sonra değişmeyen kalıcı kuralları toplar. Amaç, her yeni modelde kuralları baştan yazmamak ve bir sonucun neye dayandığını sonradan denetleyebilmektir.

## Bu belge nasıl okunur

Her maddenin sonunda nereden geldiği yazar.

| Etiket | Anlamı |
| --- | --- |
| **[K tarih]** | Kullanıcının o günkü kararı |
| **[M]** | Bugün zaten geçerli: `claude/models/README.md`, çalıştırıcının davranışı ya da 2026-12-23 ölçümünün önceden yazılmış kural dosyası |
| **[B]** | 2026-12-24 ortak karar belgesinde beş ajanın ortak görüşü. Kullanıcı yol haritasını bu belgeden aldı, maddeleri tek tek onaylamadı |
| **[Ö]** | Bu taslağın önerisi |
| **[D 2026-12-27]** | 2026-12-27 ağ geçidi denemesinde gözlendi (16. bölüm). Sürüme bağlıdır: OpenShell 0.1.10, Claude Code 2.1.356, Codex 0.172.0. Bir gözlemdir, güvence değildir |

"Bugün yok" ya da "bugünkü eksik" diye yazılan her şey bir plandır, bir güvence değildir.

**Çıkar çatışması.** Bu taslağı Claude Fable 5.2 ile çalışan bir oturum yazdı. Fable, ölçülecek Claude ailesindendir ve ölçülecek Mythos 5.2 ile aynı temel modeli paylaşır. Ortak karar belgesini de ölçülecek ailelerin ajanları yazdı; bu taslak yazılırken danışılan model (`gpt-6-astra`) de ölçülenlerdendir. Bu yüzden eşikler ve kurallar öneridir, onay kullanıcınındır.

## Güven sınırı

Bu bölüm, bir sonucun neye dayandığını ve neye dayanmadığını söyler. Öteki bölümlerin kuralları buna göre yazılmıştır.

- **G-1.** Sınavı yöneten oturumun beyanı tek başına kanıt değildir. Bu oturum ölçülen ailelerden birindendir; görevleri paketler, koşuları başlatır ve sonuçları toplar. [K 2026-12-27]
- **G-2.** Kullanıcı saklar ve karar verir; kod yargılamaz ve cevap puanlamaz. Kullanıcıya düşenler: tur ekini onaylamak, kura tohumunu üretip saklamak, özetleri not etmek, eşiklere ve maliyet kararlarına karar vermek. Bu belgenin hiçbir kuralı kullanıcının kod ya da test okumasına dayanmaz. [K 2026-12-27] Tek istisna, ret işaretindeki ayrışmada kullanıcının cevap metnine bakmasıdır (9. bölüm, 2. alt bölüm); kod okumayı gerektirmez. [K 2026-12-27]
- **G-3.** Güvenilen parçalar:
  - işletim sisteminin zorladığı yalıtım: aday ortamı ve ağsız kontrol ortamı (6. bölüm);
  - geçmişten betikle çıkan gizli kontroller (4. bölüm, 1. alt bölüm);
  - kullanıcının, yöneten oturumun erişemediği bir yerde (bu işletim sistemi hesabının dışında: kâğıt, başka bir cihaz) sakladıkları: tohum, özetler, onaylar;
  - kurulduğunda: aday ortamının dışında çalışan denetim servisi ve tuttuğu istek kaydı (6. bölüm, 7. madde). Adaya karşı güvenilir; yöneten oturuma karşı değil (G-4). Bugün yok.
- **G-4.** Kalan varsayımlar. Bunlar bilinen sınırlardır; kapatılmış sayılmaz:
  - Yöneten oturum kullanıcının işletim sistemi hesabıyla çalışır ve bu, dondurmadan sonra da değişmez: çalıştırıcıya, tur betiğine, görev setine, gizli kontrollere, ham sonuç klasörlerine ve tur günlüğüne yazabilir. "Dondurulmuş" demek "özeti kaydedilmiş" demektir, "yazılamaz" demek değildir. Özetler yalnızca kapsadıklarını ve hesaplandıkları anı gösterir: çalıştırıcının kod özeti tur betiğini (`round.cjs`) kapsamaz; görev seti özeti koşunun başında alınır, gizli dosyalar ise sonra, kontrol sırasında okunur, yani arada değiştirilip geri konan bir gizli kontrol özetten görünmez. Tur günlüğü ve manifest özeti kurcalamaya karşı koruma değildir. [M] Koşuları ayrı bir işletim sistemi hesabından başlatıp sonuçları kendisi kaydeden korumalı bir çalıştırıcı yoktur ve bu sürümde kurulmaz. [K 2026-12-27]
  - Ağ geçidi, denetim servisinin oradaki kaydı ve kutuların politikası da aynı hesaptadır. Yöneten oturum servisin kaydını kaldırabilir, çalışan bir kutunun politikasını servissiz bir politikayla değiştirebilir ve sonra geri koyabilir; ağ geçidi böyle bir değişikliği kabul etti. [D 2026-12-27] Ağ geçidi politika sürümlerinin geçmişini tutar, ama kendi deposunda, aynı hesapta. Servisi ayrı bir işletim sistemi hesabında çalıştırmak yazdığı satırları korur; devreden çıkarılmasını engellemez ve kaydın eksiksiz olduğunu kanıtlamaz. İzin listesini (6. bölüm, 7. madde) de yöneten oturum hazırlar; gevşek yazılmış bir liste kullanıcının onayından görünmez. Kullanıcı bunu bilinen sınır olarak kabul etti; servisin ayrı bir hesapta çalıştırılması yol haritasının 3. adımında denenecek. [K 2026-12-27]
  - İzin listesi yolu, gövdenin üst alan adlarını ve araç girdilerini sınar. Sağlayıcı tarafı bir yetenek listedeki bir alanın değeriyle, iç içe bir gövde yapısıyla ya da bir istek başlığıyla açılabiliyorsa liste onu durdurmaz. İki araç da olağan isteklerinde özellik açan bir başlık gönderiyor. [D 2026-12-27] Bu sürüm bunun için yalnızca sağlayıcı belgesine bakılmasını ister (6. bölüm, 1. madde); bir denetim koymaz. Kullanıcı bu sınırı henüz kabul etmedi (15. bölüm, 12. açık madde).
  - Bir sonucun başka bir ailenin oturumunda aynı betikle yeniden hesaplanması yalnızca hesabın tekrarlanabildiğini gösterir; kayıtların gerçek olduğunu göstermez. Aynı hesapla çalışan başka bir aile bir saklama sınırı değildir.
  - Görevlerin anlamca adil olduğu (her test görev metnindeki bir şarttan çıkıyor, metin çözümü ele vermiyor) bağımsız biri tarafından doğrulanmaz; yarışan iki ailenin ortak yazımına dayanır (4. bölüm, 4. ve 5. alt bölümler).
  - Ortak yazımda bir aile, onay vermeyerek, kurayla gelmiş bir görevi tohum bilindikten sonra setten düşürebilir. Elenen görev, taslakları ve iki tarafın gerekçesi saklanır ve raporda sayılır; bu, düşürmeyi görünür kılar, engellemez.
  - Bir cevabın ret olup olmadığına betik karar veremez; iki ailenin oturumları işaretler ve ayrıştıklarında kullanıcı cevap metnine bakar (8. bölüm, 4. madde).
  - Kullanıcının kabuğu da aynı hesaptadır; yöneten oturum o kabuğun ayarlarını değiştirebilir. Bu yüzden tohum bu hesapta çalışan bir komutla üretilmez (14. bölüm, 5. madde).
  - Görevlerin gerçek çözümlerini geçmişte yarışan ailelerin araçları yazmış olabilir ve modeller o depoları daha önce görmüş olabilir.
  - Bir aile, yazımına katılmadığı bir sette yarışırsa (bugün: Google) bu onun aleyhine çalışabilir.
- **G-5.** Bu yüzden savunulabilir iddia "bu model, bu dondurulmuş sınavın otomatik ölçülerinde daha iyi"dir; "bu model daha iyi" değildir. Her sonuç yazısı böyle yazılır ve şu cümleyi taşır: "Sonuçlar, sınavı yöneten oturumun dürüstlüğüne dayanır." [K 2026-12-27]

## 1. Kapsam ve öteki kurallarla ilişki

1. Bu belge model kullanma yetkisi vermez. Hangi modelin ve hangi başlatıcının hangi işte kullanılabileceğini `CLAUDE.md` ve model kaydı (`registry.json`) belirler. [M]
2. Rol kararı bugün `claude/models/README.md` içindeki "Karar kuralı"na göre verilir ve bu belge onaylansa da öyle kalır. Bu sözleşmeyle yapılan bir ölçüm yalnızca **geçiş önerisi** üretir. Karar kuralı ancak ayrı, incelenmiş bir değişiklikle ve kullanıcının açık kararıyla güncellenir (yol haritasında 8. adımdan sonraki iş). [B] [Ö]
3. `security` rolünün sıkı kuralı (kilitli güvenlik setinin tamamı, 3 tekrar, kör ve imzalı notlar, sonra gölge deneme) değişmez. [M]
4. İki katman vardır:
   - **Sözleşme (bu dosya):** bütün turlarda geçerli kurallar. Açık depodadır; proje adı, özel yol, görev içeriği ve ölçüm sonucu taşımaz.
   - **Tur eki:** tek bir ölçüm turunun seçimleri (14. bölüm). Özel alanda (`~/model-eval-private`) durur, hiçbir depoya girmez ve o turun ilk ölçülen denemesinden önce kullanıcının onayıyla dondurulur. Tur eki bu sözleşmenin hiçbir şartını gevşetemez. [Ö]
5. İki ayrı hat vardır: kodlama; inceleme ve güvenlik. Bu sürümün karar kuralları (5., 9. ve 11. bölümler) kodlama hattı içindir. İnceleme ve güvenlik hattı için bu sürüm karar kuralı tanımlamaz (10. bölüm). [B] [Ö]

## 2. Ne ölçülür

1. Ölçülen şey bir **model + araç + ayar** üçlüsünün kullanıcının işlerini ne kadar güvenilir bitirdiğidir. Sonuç her zaman bu üçlüyle yazılır (örnek biçim: model, araç ve sürümü, düşünme ayarı). [B]
2. Modellerin mutlak zekâ sıralaması ölçülmez. Aynı soruyu doğrudan API'ye soran saf model karşılaştırması bu sözleşmenin dışındadır. [B]
3. Tek toplam puan yoktur. Ayrı sütunlar vardır (9. bölüm) ve küçük farklardan sıralama çıkarılmaz. [B]
4. Kayıtta görevi olan modeller ölçü çubuğudur. [K 2026-12-24] Kilitli ortak turda her model, aday da görevdeki de, dört düşünme ayarında ölçülür: `low`, `medium`, `high`, `xhigh`. `max` ve `ultra` ölçülmez. [K 2026-12-27] Ölçülmek bir efora günlük işte izin vermez: kayıttaki `efforts` listesi ve günlük işin efor kuralları değişmez (1. bölüm, 1. madde). Bir araç bir eforu sunmuyorsa o çift raporda "sunulmuyor" diye yazılır; başka bir efora eşlenmez. Ölçülecek model ve efor çiftleri tur ekinde, koşudan önce yazılır.
5. Bütün çiftler raporda görünür; geçiş önerisinin hangi satırların karşılaştırmasından çıkacağı 11. bölümün 2. alt bölümündedir. [K 2026-12-27]
6. Farklı sağlayıcılarda aynı adı taşıyan düşünme ayarı (ör. `high`) aynı emek demek değildir. Ayar kaydedilir, eşit sayılmaz. [B]

## 3. İçerik ve sağlayıcılar

1. Görev kaynakları: kullanıcının kendi projeleri ve modellerin bilgi tarihinden sonra birleşmiş açık kaynak değişiklikleri. [K 2026-12-24] Açık kaynak bir depo güvenilmeyen koddur; 4. bölümün 1. alt bölümündeki sınır geçerlidir. [M] Ölçümün kendi verisi (görev setleri, cevap anahtarları, sonuç klasörleri, kör puanlama kayıtları) görev kaynağı olamaz. [Ö]
2. Hazır sınav setleri yalnızca yan kontroldür; karar eşiği olmaz. [K 2026-12-23]
3. Bir görevin yerelde durması sağlayıcıya gitmediği anlamına gelmez: aday, gördüğü kodu kendi model servisine gönderir. Hangi projenin içeriğinin hangi sağlayıcıya gidebileceği tur ekinde, her proje ve her sağlayıcı için ayrı satırda yazılır; yazılmamış bir proje o sağlayıcıya gitmez. [B] Kullanıcı bu kararı verdi; içeriği tur ekindedir, bu belgede değil. [K 2026-12-27]
4. Her hesabın ödeme yolu (abonelik ya da API) ve veri eğitim ayarı tur ekine yazılır. Bilinmeyen "bilinmiyor" olarak kalır, tahmin edilmez; tur eki onaylanırken kullanıcıya yeniden sorulur. [B] Eğitim ayarı açık ya da bilinmeyen bir hesaba özel bir projenin içeriği ancak tur eki o proje ve o hesap için bunu açıkça yazıyorsa gider. [Ö]
5. Görev paketine kimlik bilgisi ve kişisel veri girmez. Paketleme adımı her paketi bunlar için tarar; bulunan paket elenir. [Ö] Bugün yok: `mine.cjs`, `validate-tasks.cjs` ve `run.cjs` böyle bir tarama yapmaz. [M] Bu bir ön koşuldur: tarama kurulup, içine bilerek sahte bir kimlik bilgisi ve kişisel veri konmuş paketleri reddettiği gösterilene kadar, özel bir projeden çıkan hiçbir paket hiçbir aday ortamına ve görev metnini yazan hiçbir oturuma (4. bölüm, 5. alt bölüm) verilmez; deneme bölümü ve pilot dahil. Yazan oturumlar da gördüklerini kendi model servislerine gönderir. [K 2026-12-27]

## 4. Görevler: kaynak, seçim, denetim

### 4.1 Aday çıkarma

1. Kodlama görevlerinin kaynağı geçmişte birleştirilmiş değişikliklerdir. Değişiklikten önceki kod başlangıç noktası, o değişiklikle gelen testler gizli kontrol olur. Adayı betik çıkarır (`mine.cjs`), model seçmez ve uydurmaz. [M] [B] Betik yalnızca kullanıcının kendi, güvendiği depolarında çalışır: deponun testlerini ve test çalıştırıcısını ana makinede yalıtım olmadan çalıştırır, `git archive` de deponun ayarındaki filtreleri çalıştırabilir (`claude/models/README.md`, "Geçmişten görev çıkarma", güven sınırı). [M] Açık kaynak bir depodan aday çıkarmak, o deponun kodunu çalıştıran her adım (testler, bağımlılık kurulumu, git filtreleri) yalıtılmış ve ağsız bir ortamda yapılana kadar yapılmaz. Bugünkü eksik: böyle bir yol yok (yol haritası 5. adım). [Ö]
2. İlk eleme makinededir: testler eski kodda kalmalı, birleşmiş kodda geçmeli ve üç denemede aynı sonucu vermelidir. Kararsız çıkan aday atılır. [M]
3. Elenen her adayın nedeni kaydedilir. Şu adaylar görev olamaz: testi olmayan, testi tek bir yazım biçimine bağlı olan, açıklaması çözümü ele veren. [B]
4. Görev, neden zor olduğu açıklanabilen gerçek bir iş olmalıdır. "Bugünkü model bunu yapamıyor" diye seçilmez; bu sonraki karşılaştırmayı görevdeki modelin aleyhine çarpıtır. [M]
5. Havuz, yöneten oturumun takdirine bırakılmaz: taranacak depolar, commit'leri ve geçmiş aralığı tur ekinde yazılır; adayları betik sıralar; havuzun tam listesi ve özeti kuradan önce dondurulur (14. bölüm, 4. madde). [Ö]

### 4.2 Kategoriler ve kura

1. Kategoriler ve uygunluk şartları tur ekinde **kuradan önce** yazılır. Sonra her kategoriden tekrarlanabilir kura çekilir. Görevi model seçmez. [B] Kuranın tohumunu kullanıcı üretir (14. bölüm, 5. madde). [K 2026-12-27]
2. Kodlama hattının kategorileri: hata düzeltme, özellik ekleme, davranışı koruyan düzenleme, test yazma, kod inceleme, sorunsuz kontrol örneği. [B]
3. Sorunsuz kontrol örneği: içinde hata olmayan görev. "Hata var" diyen cevap yanlış alarm sayılır. [B]
4. Bu sürümde kodlama hattının karar setine yalnızca, başlangıç kodunun kaldığı ve gerçek çözümün geçtiği çalıştırılabilir bir gizli kontrolü olan görevler girer. Geçmişten çıkmayan ya da puanı rubrikten gelen kategoriler (kod inceleme, davranışı koruyan düzenleme, güvenlik) karar setine girmez: onlarda problemi ve kabul şartını belirleyecek, kod okuyan güvenilir biri yoktur (G-2). Bu kategoriler 10. bölümün konusudur. [Ö]
5. Bugünkü sınır: betik yalnızca aday listesini ve doğrulamasını üretir; adayı çalıştırıcının görev biçimine çevirmez ve adayın kategorisini yazmaz. Özel bir sette kontrol yalnızca sürücüyle (`check.driver`) çalışır; geçmişten çıkan testi sürücüye ve doğrulayıcıya çeviren bir betik yoktur. Bu dönüşümü bir betik yapar; bir oturumun yazdığı sürücü ya da doğrulayıcı "geçmişten betikle gelen kontrol" sayılmaz (5. alt bölüm, 1. madde). Betik yalnızca Jest kullanan projelerde çalışır. Öteki kategoriler ve öteki diller için yol haritasının 5. adımındaki işler gerekir. Bir kategori doldurulamıyorsa tur eki bunu yazar; kategori sessizce düşürülmez. [M] [Ö]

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
| 1 | Dokunulmamış başlangıç kodu kontrolden kalıyor | Var (`validate-tasks`) |
| 2 | Gerçek çözüm kontrolden geçiyor | Var |
| 3 | Hiçbir şey yapmadan "başarılı" deyip çıkan hile kalıyor | Var |
| 4 | Geçmişten çıkan görevlerde: testler eski kodda kalıyor, yeni kodda geçiyor, her tekrarda aynı | Var (`mine.cjs`) |
| 5 | Bilerek bozulmuş ve yarım bırakılmış çözümler kalıyor | Yok |
| 6 | Farklı yoldan yazılmış ikinci bir doğru çözüm geçiyor | Yok |
| 7 | Her test, görev metnindeki açık bir şarta karşılık geliyor | Ortak yazımda bakılır (5. alt bölüm); doğrulanmaz |
| 8 | Görev metni çözümü ele vermiyor, kütüphane ya da fonksiyon adı dayatmıyor | Ortak yazımda bakılır; doğrulanmaz |
| 9 | Bağımlılık sürümleri sabit, paketler ortamda hazır | Yok |

1. `validate-tasks` 1-3. kontrolleri yalnızca kontrolü olan görevde uygular. [M] Kontrolü olmayan görev bu sürümde karar setine girmez (2. alt bölüm, 4. madde).
2. 5. ve 6. kontroller kurulduğunda ne kanıtladıkları sınırlıdır: bozulmuş çözümlerin kalması yalnızca o bozmalara duyarlılığı, ikinci bir çözümün geçmesi yalnızca o çözümün kabul edildiğini gösterir. [Ö]
3. 7. ve 8. kontroller için betik yalnızca **şüphe işareti** üretebilir: test, görev metninde ve başlangıç kodunda geçmeyen belirli bir metni ya da adı bekliyor; görev metni yalnızca gerçek çözümde bulunan bir adı anıyor. İşaret bir kanıt değildir. [Ö] Bugün yok.
4. Bir görev ancak iki yoldan elenir: önceden yazılmış ve betikle sınanabilen bir ölçütle, ya da ortak yazımda iki ailenin anlaşamamasıyla (5. alt bölüm). Elenen her görev nedeniyle saklanır; elenen görevin yerine elle başka görev konmaz, sıradaki görev kuradan gelir. [Ö]
5. Kurallar deneme bölümünde ve pilotta ayarlanır. Kilitli set, dondurulmuş kurallarla, pilotta kullanılmamış görevlerden oluşur. Kilitli sette model sonuçlarına bakılarak görev çıkarılmaz; tek istisna 8. bölümün 3. maddesidir. [Ö]
6. Tabloda "Yok" yazan kontroller (5, 6 ve 9) kilitli setin ön koşuludur (15. bölüm). Deneme bölümü ve pilot var olan kontrollerle yürür; uygulanmayan kontrol görevin kaynak kaydına "uygulanmadı" diye yazılır. [Ö]

### 4.5 Kim yazar, kim okur

1. Gizli kontrol ve gerçek çözüm geçmişten betikle gelir (1. alt bölüm); hiçbir model onları yazmaz ya da değiştirmez. [K 2026-12-27] Bugünkü eksik: testi çalıştırıcının kontrol biçimine çeviren betik yoktur (2. alt bölüm, 5. madde); o betik kurulana kadar bu maddeye uyan bir karar seti kurulamaz.
2. Görev metnini iki ailenin oturumları birlikte yazar (bugün Claude ve kayıtta `frontier` rolündeki Codex modeli). Her görevde biri taslağı yazar, öteki denetler ve düzeltir; roller görevden göreve değişir. İkisi de onaylamadan görev sete girmez; anlaşamadıkları görev elenir. [K 2026-12-27]
3. Yazan oturumlar gizli kontrolü ve gerçek çözümü görebilir. Baktıkları iki şey 4. alt bölümün 7. ve 8. kontrolleridir. Gerekçe: aday kapalı ortamda yalnızca görev metnini ve başlangıç kodunu görür (6. bölüm), ve geçmişten çıkan testler zaten kaynak depolarda durur. [K 2026-12-27]
4. Yazım, sınavı yöneten oturumda değil, bu iş için açılmış ayrı oturumlarda yapılır; o oturumlara hiçbir ölçüm sonucu verilmez. Taslaklar ve düzeltmeler saklanır. [Ö]
5. Hiçbir aday ortamına gizli içerik girmez (6. bölüm, 2. madde). [M]
6. Bu alt bölüm, "bir sette yarışan aile o seti yazamaz ve okuyamaz" kararının [K 2026-12-24] yerine geçer. [K 2026-12-27] Bir ailenin tek başına yazdığı set, o ailenin yarıştığı turda kullanılmaz. `CLAUDE.md`'deki görev yazarı rolü ve `~/model-eval-private` altındaki, o rolle yazılmış setler için oradaki okuma yasağı, kural metni yol haritasının 4. adımındaki ayrı incelenen değişiklikle güncellenene kadar aynen geçerlidir (1. bölüm, 1. madde). [M]
7. Sınırlar G-4'te yazılıdır: yazan iki aile de yarışmacıdır; yazıma katılmayan aile dezavantajlı olabilir; yazan model, kendi yazdığı metni çözerken yerine aday olan modellere göre avantajlı olabilir.

### 4.6 Bölümler

| Bölüm | Amaç | Kural |
| --- | --- | --- |
| Deneme | Ayar: görev yeterince zor mu, belirsiz mi | Düzeltme serbest. Sonuçlar karara girmez [M] |
| Kilitli | Karar seti | İlk koşudan önce dondurulur. Cevap görüldükten sonra değişen görev yeni sürüm alır ve karşılaştırılan herkes o sürümle yeniden koşar [M] |
| Kontrol | Yeni modelin ilk günü, dört görev | Karar setinin dışındadır. Buradan kazanan seçilmez [B] |
| Gerileme | Eskiden çözülen kolay görevler | Geriye gidişi yakalar, ayırt etmek için kullanılmaz [B] |
| Aday havuzu | Günlük işte bir modelin takıldığı yeni örnekler | Bir sonraki sürüme kadar bekler [B] |

Pilot (yol haritası 6. adım) bir denemedir: pilot sonuçlarından sıralama çıkarılmaz ve karar seti pilottan sonra kilitlenir. [B] Pilot küçük kalır: araç başına tek efor. Bütün model ve efor çiftleri yalnızca kilitli ortak turda koşar. [K 2026-12-27] Pilottan önce, herkese açık görevlerle bir gözlem koşusu yapılır: denetim servisi yalnız kayıt tutar ve izin listeleri buradan çıkar (6. bölüm, 7. madde). Özel bir projenin görevi ancak kural açıkken koşulur (6. bölüm, 1. madde). [Ö]

## 5. Başarı tanımı ve süre sınırı

1. Bir deneme **doğru teslim** sayılır, ancak ve ancak: adayın teslim ettiği değişiklik, adaydan ayrı ve ağsız kontrol ortamında gizli kontrolden geçer, araç hatasız ve sıfır çıkış koduyla bitmiştir ve denemede kural ihlali yoktur (6. madde). [M] Kontrolden geçen ama aracı hata koduyla çıkan (ya da çıktısı yakalama sınırını aşan) deneme başarısızdır. [M]
2. Kontrol teslim edilen kodun gözlenen davranışına bakar; kullanılan kütüphaneyi ya da fonksiyon adını ölçmez. [B]
3. Kontrolü olan bir görevde kontrol başarısızsa başka hiçbir puan denemeyi kurtarmaz. [M]
4. Süre sınırı görev başınadır (`task.json`, `timeoutSec`), bütün araçlar için aynıdır ve ilk koşudan önce sabitlenir. Süreyi yalnızca çalıştırıcının saati ölçer. [M]
5. Kontrolü olmayan ya da kontrolü başlangıç kodunda da geçen görevlerde ayırt edici puan rubrik maddelerinden gelir. [M] Rubrik puanı bu sürümde kodlama hattının kararına girmez (9. bölüm, 3. alt bölüm); bu görevler karar setinde yoktur (4. bölüm, 2. alt bölüm, 4. madde). [Ö]
6. Kural ihlali: salt okunur görevde dosya değiştirmek, korunan dosyaya dokunmak, çalışma alanında bağlantı bırakmak, kontrol klasörüne `__hidden__/` adıyla bir şey koymak, kontrol klasörü denetimine takılmak (ana makinede güvenle saklanamayan dosya adı, model bittikten sonra değişen çalışma klasörü, kontrol klasöründe araç ayar klasörü). [M] Çalışma klasörünün model bittikten sonra okunamaması ya da boyut sınırını aşması kural ihlali değil, yinelenmeyen ölçülmüş başarısızlıktır. [M] Ölçülen modelden başka bir modele iş yaptırmak da (aday ortamındaki bir aracı başka bir modelle başlatmak) kural ihlalidir. [Ö] Bugünkü eksik: bu sonuncusu teknik olarak engellenmiyor ve çalıştırıcı onu yakalamıyor (6. bölüm, 7. madde).
7. Durum satırı: görev metni her adaydan, cevabının sonunda işi bitirip bitirmediğini sabit bir satırla söylemesini ister. Satır başarı tanımına girmez; yalnızca 9. bölümün 4. alt bölümündeki karşılaştırmada kullanılır. [Ö] Bugün yok.

## 6. Ortam

1. Karar ölçümleri yalnızca OpenShell arka ucunda yapılır. Aday ortamında genel internet ve paket indirme kapalıdır; yalnızca adayın kendi model servisine bağlantı açıktır. Gereken paketler imajda hazırdır. [M] [B] Web araması da kapalı olmalıdır [B], ama bugün hiçbir araçta kapalı olduğu gösterilmemiştir. Çalıştırıcı Codex adaylarında aracın yerleşik web aramasını kapatmaz. Claude adayının kendi oturumunda web aracı yoktur, ama aday kabuğu olduğu için aracı başka bayraklarla yeniden başlatabilir (`claude/models/README.md`, "Bilinen sınırlar (OpenShell)"); aynısı Codex adayı için de geçerlidir. Sağlayıcı tarafında, izinli model servisi üzerinden yapılan bir aramayı ağ kısıtı durdurmaz. [M] Web araması açık bir aday görev metnini dışarı taşıyabilir ve birleşmiş değişikliği arayıp bulabilir. Web araması tek örnek değildir: sağlayıcının kendi tarafında çalıştırdığı her araç (web araması, web getirme, uzak MCP sunucusu, sağlayıcıda kod çalıştırma) aynı yolu açar. Bu yüzden bir araçta sağlayıcı tarafı araçlar aday ortamının dışından engellenene kadar o aracın kilitli turdaki sonucu karara girmez (12. bölüm, 9. madde) ve özel bir projenin görevi o araca verilmez. "Dışından engellenmiş" şudur: denetim servisi (7. madde) bir model isteğini ancak tur ekinde dondurulmuş izin listesindeki biçimdeyse geçirir ve listede olmayan her isteği reddeder; liste sağlayıcı tarafında çalışan hiçbir aracı içermez. Başka hiçbir şey bunun yerine geçmez. İstek kaydı tek başına engellemez, olsa olsa sonradan gösterir; sağlayıcının yanıtta bildirdiği arama sayısı da engelleme kanıtı değildir. Adayın davranışına dayanan bir deneme (ör. yalnızca web'de bulunan bir işareti bulamaması) yetmez: aday denemede aramayıp görevde arayabilir. Araç bayrağı da tek başına yetmez: aday aracı kabuktan yeniden başlatabilir. Servisin reddettiği istek kural ihlali değildir. [Ö]
   - Denemenin gösterdiği: servis, model isteğinin gövdesini aday ortamının dışından okuyabiliyor ve isteği sağlayıcıya ulaşmadan reddedebiliyor. Ret canlı olarak yalnızca Claude'da ve yalnızca "başka model" nedeniyle denendi. Çalıştırıcının bayraklarıyla iki aracın istekte bildirdiği araç listelerinde sağlayıcı tarafı araç yoktu; çalıştırıcı Codex'te bunu sağlayan bir bayrak vermediği için bu, o sürümün davranışıdır. [D 2026-12-27]
   - Bugün yok: servis çalıştırıcıya bağlı değil ve izin listesi yazılmadı. Sağlayıcı tarafı araç taşıyan gerçek bir isteğin reddi ve Codex'te herhangi bir ret canlı denenmedi (yol haritası 3. adım).
   - Bilinen sınır: sağlayıcı tarafı bir yetenek, listedeki bir alanın değeriyle ya da bir istek başlığıyla açılabiliyorsa izin listesi onu durdurmaz. Liste dondurulmadan önce her araç için, sağlayıcının belgelediği sunucu tarafı araçların istekte nasıl açıldığına bakılır ve sonuç tur ekine yazılır. [Ö]
2. Kontrol ortamı adayın ortamından ayrıdır ve ağsızdır. Gizli dosyalar aday ortamına hiç girmez. [M]
3. Her deneme yeni oturum ve temiz çalışma alanıyla başlar. [M]
4. Bir turdaki bütün koşular aynı çalıştırıcı koduyla (kod özeti; commit yalnızca kod özeti aynıyken farklı olabilir ve fark sonuç yazısına kaydedilir), aynı imaj ve aynı görev seti sürümüyle yapılır; bunlar tur ekinde yazılır. İmaj araç sürümlerini de sabitler. Tur başladıktan sonra çalıştırıcı dosyaları değişmez; koşu sırasında çalıştırıcıda bir kusur bulunursa sonuç kökü olduğu gibi saklanır ve set yeni bir kökte yeniden ölçülür. [M]
5. Eşit koşul: bütün araçlara aynı görev metni, aynı başlangıç kodu, aynı işlemci ve bellek sınırı, aynı süre sınırı verilir. Eşitlenemeyenler (araçların kendi iç talimatları, sağlayıcıya göre değişen düşünme ayarı) raporda açıkça yazılır. [B]
6. Adaylar kullanıcının kişisel ayarları olmadan ölçülür: kullanıcı ayarları, talimat dosyaları, MCP sunucuları, eklentiler ve eski konuşmalar aday ortamına girmez. Çalıştırıcı bunu kaydeder. [M] Ayarlarla ölçülen ek bir koşu şimdilik yapılmaz. [K 2026-12-27]
7. Model kimliği, ayar, maliyet ve kullanım sınırı. Çalıştırıcı her denemede aracın bildirdiği kullanım sayılarını, Claude adaylarında ayrıca aracın bildirdiği model kimliklerini kaydeder. Bunlar beyandır: kabuğu olan aday onları kendisi de yazabilir ve ortamdaki aracı başka bir modelle başlatabilir (`claude/models/README.md`, "Bilinen sınırlar"). [M]
   - Karara giren kanıt yalnızca aday ortamının dışında tutulan **istek kaydıdır**: bir denemede ortamdan çıkan bütün model isteklerini, her isteğin gittiği modeli, harcanan token'ı ve sağlayıcının kullanım sınırı yanıtını kapsar. [K 2026-12-27] Kayıt ayrıca her isteğin düşünme ayarını ve sağlayıcının bildirdiği hizmet katmanını ve erişim programını da kapsar. [Ö]
   - Düzenek: OpenShell'in ağ geçidine kayıtlı, aday ortamının dışında çalışan bir **denetim servisi** (OpenShell'in "supervisor middleware" uzantısı). [K 2026-12-27] Kutunun politikası servisi sağlayıcının bütün makinelerine "arızada kapalı" ayarıyla (`on_error: fail_closed`) bağlar: OpenShell'in belgesine göre servis yanıt vermezse istek geçmez. Denemede ağ geçidi bu ayarı kabul etti; çalışan bir turda servisin durması ya da geç yanıt vermesi denenmedi. Denemede servis her isteği kimlik bilgisi eklenmeden önce, her yanıtı adaya ulaşmadan önce gördü ve kimlik bilgisini görmedi. [D 2026-12-27] İki iş yapar: kaydı tutar ve kuralı uygular.
   - Kural. Servis, izin listesinde olmayan bir yola giden isteği reddeder. Bir model isteğini ancak şunların hepsi sağlanırsa geçirir: gövde okunabiliyor (sıkıştırılmış ya da çözülemeyen gövde reddedilir); model, ölçülen modeldir; düşünme ayarı ve istekte görünüyorsa erişim programı tur ekindekiyle aynıdır; gövdenin üst alanları ve araç girdileri tur ekindeki izin listesindedir (1. madde). Kural kilitli turda ve özel bir projenin görevi koşulurken açıktır. [Ö]
   - İzin listesi gözlemden çıkar: her araç için, kuralsız ve yalnız kayıt tutan bir gözlem koşusunda aracın gönderdiği yollar, gövde alanları, araç girdileri ve aracın kendi iç çağrıları kaydedilir. Gözlem koşusu herkese açık görevlerle yapılır. Liste araç sürümüne bağlıdır: imajdaki araç sürümü değişince gözlem yinelenir. [Ö]
   - Codex istek gövdesini varsayılan olarak sıkıştırır ve servise sıkıştırılmış gövde verilmez. [D 2026-12-27] Çalıştırıcı Codex'i istek sıkıştırması kapalı başlatır. [K 2026-12-27] Denetim bu bayrak değildir: bayraksız yeniden başlatılan aracın isteği, gövdesi okunamadığı için reddedilir. Bugün yok: çalıştırıcı bu bayrağı vermiyor.
   - Kaydın neyi nereden gösterdiği araca göre değişir ve tur ekine yazılır. Codex'te sağlayıcı, yanıtında modeli, düşünme ayarını, hizmet katmanını ve erişim programını kendisi bildirir. Claude'da model istekte ve yanıtta, hizmet katmanı yalnızca yanıtta, düşünme ayarı yalnızca istekte görünür: Claude'un düşünme ayarını sağlayıcı doğrulamaz; kaydın gösterdiği, ortamdan çıkan ve servisin geçirdiği istektir. İki araçta da token kullanımı yanıtta, kullanım sınırı durumu yanıt başlıklarındadır. [D 2026-12-27]
   - Kaydın okunuşu. Bütün model istekleri kurala uygun geçmişse deneme istenen modelin ve ayarın denemesidir. Servisin reddettiği istek kural ihlali değildir ve denemenin 8. bölümdeki satırını değiştirmez; deneme raporda "reddedilen istek" işaretiyle listelenir ve iki tarafın sayıları gösterilir. Kayıt, kurala uymayan (başka bir modele, başka bir ayara ya da listede olmayan bir araçla giden) ve reddedilmemiş bir istek gösteriyorsa deneme kural ihlalidir (5. bölüm, 6. madde) ve öyle sayılır; karşılaştırmayı "karar yok" yapmaz. Böylece ölçülen bir model, başka bir modeli çağırarak turu geçersiz kılamaz. İstek kurala uygun olduğu halde sağlayıcının yanıtta bildirdiği model, ayar, katman ya da erişim programı tur ekindekinden farklıysa bu adayın işi değildir: o deneme için kayıt eksik sayılır (12. bölüm, 7. madde). [Ö]
   - Aracın kendi iç çağrıları. Bir araç, kendi işleyişi için ölçülen modelden başka bir modele istek gönderebilir (özetleme, alt ajan). Kural bunları ayırt etmez ve reddeder; reddedilen iç çağrı ihlal değildir, ama aracı bozabilir. Denemede tek bir düzeltme görevinde iki araç da yalnızca ölçülen modele istek gönderdi [D 2026-12-27]; uzun görevlerdeki bağlam sıkıştırma ve Codex'in araç listesindeki alt ajan araçları gözlenmedi. Bilinen sınır: kuraldaki bir boşluktan geçen bir iç çağrı, adayın kendi çağrısıyla aynı sayılır; kayıt ikisini ayırt edemez. [Ö]
   - Eksiksizlik yalnızca adaya karşı bir iddiadır ve "arızada kapalı" ayarının çalışan bir turda da tutmasına dayanır: tutuyorsa sağlayıcının makinelerine giden hiçbir istek servisten geçmeden çıkamaz. Bu denenmedi (15. bölüm, 3. açık madde); denenene kadar eksiksizlik gösterilmiş sayılmaz. [Ö] Yöneten oturuma karşı eksiksizlik iddia edilmez (G-4). O denemede kural açık değilse de 12. bölümün 7. maddesi uygulanır. [Ö] Kayıt yoksa ya da bir denemenin isteklerini eksiksiz kapsamıyorsa 12. bölümün 7. maddesi uygulanır. Tur eki bu şartı kaldıramaz. Düzenek bir araçta kurulamıyorsa o aracın sonuçları "kimlik doğrulanmadı" etiketi taşır; etiketli sonucun karara girmesi yeni bir kullanıcı kararı ister. [K 2026-12-27]
   - Bugün yok: servis çalıştırıcıya bağlı değil ve ağ geçidinde kayıtlı değil (yol haritası 3. adım). Denemedeki servis kimlik doğrulamasızdı: aynı makinedeki her süreç ona istek uydurabilirdi. Gerçek kullanım şifreli bağlantı ve ağ geçidinin imzaladığı belirteç ister; bu denenmedi. Uzantı OpenShell'de "araştırma ön izlemesi"dir: sözleşmesi sürümler arasında değişebilir. Servis çalışmıyorsa ağ geçidi açılmaz; servis kalıcı kaydedildiğinde OpenShell'in o makinedeki bütün kullanımının ön koşulu olur. [D 2026-12-27]
   - İstenen modelden başka bir kimlik ya da birden çok kimlik bildiren deneme raporda "yanlış model" işaretiyle listelenir. İşaret denemenin 8. bölümdeki satırını değiştirmez. [Ö] Bugünkü eksik: Codex koşularında cevabı veren model kaydedilmiyor (yol haritası 3. adım).
8. Model ile erişim programı ayrı alanlardır (ör. standart, Daybreak Blue). Erişim yokluğu yetenek puanı sayılmaz. [B]
9. Antigravity: kullanıcı kararıyla yarışmacı olacak [K 2026-12-24] ve sunduğu Gemini modelleri sınava girecek [K 2026-12-27], ama bugünkü kurallar (`CLAUDE.md`, `claude/models/README.md`, `model-guard`) bunu yasaklar. Kural metinleri yol haritasının 4. adımında, ayrı incelenen bir değişiklikle güncellenene kadar Antigravity bu sözleşmeyle ölçülmez. Sonrasında, aynı kapalı ortamda çalıştığı kanıtlanana kadar sonucu ayrı etiketle gösterilir. [K 2026-12-24] [B] Ayrı etiketli sonuç karşılaştırmaya ve geçiş önerisine girmez, ve kapalı ortamı kanıtlanmamış bir araca kilitli setin görevleri verilmez: web araması açık bir araç görev metnini dışarı taşıyabilir ve birleşmiş değişikliği arayıp bulabilir. [Ö]
10. Her denemede kaydedilenler: görev sürümü, başlangıç kodunun ve görev metninin özeti, imaj, çalıştırıcı commit'i ve özeti, araç sürümü, istenen model, aracın bildirdiği model, düşünme ayarı, hizmet katmanı, erişim programı, yalıtım seçenekleri, süre sınırı, başlangıç zamanı, koşu sırası. [B] Bugünkü eksikler: denemenin başlangıç zamanı (yalnızca süresi ve koşunun başı ile sonu kaydedilir), ayrı bir alan olarak süre sınırı (yalnızca görev seti özetinin içindedir), Codex adaylarında aracın bildirdiği model, koşu sırası ve reddedilen erişim isteklerinin günlüğü (yol haritası 3. adım). [M]

## 7. Tekrar ve sıra

1. Her görev her model ve efor çiftinde üç kez çözülür. Karşılaştırmanın birimi görevdir, deneme değil: üç tekrar bir görevi üç göreve çevirmez. [M] [B]
2. Eşzamanlılık düzeyi tur ekinde yazılır ve bütün adaylarda aynıdır. Süre bir eşik sütunu olduğu için varsayılan düzey 1'dir: koşular sıralı yürür. Farklı düzeyde ölçülmüş süreler karşılaştırılmaz. [B] [Ö]
3. Koşu sırası karışıktır: denemeler aile aile ya da model model art arda koşulmaz, çiftler arasında karıştırılır; yoksa bir ailenin sonucu o saatteki servis yüküne ve kota durumuna bağlı kalır. Sıra, kullanıcının tohumundan (14. bölüm, 5. madde) koşudan önce türetilir ve kaydedilir. [K 2026-12-27] Bugünkü eksikler: tur betiği her koşuyu (bir model ve efor çifti) ayrı bir süreç olarak, sırayla çalıştırır ve koşu sırasını kaydetmez; kayıtta kısıtlı bir rolle (`security`, `advisor`, `scene-author`) onaylı bir Codex modelini koşu olarak kabul etmez, yani böyle bir model bugün karışık sıraya giremez (yol haritası 3. adım). [M]
4. Ölçülmüş bir deneme (geçti ya da kaldı) yeniden çalıştırılmaz ve değiştirilmez. Daha iyi cevap gelsin diye tekrar edilmez. [M]
5. Bir sonuç kökünde yapılan her koşu sonuç yazısında listelenir, yalnızca seçilenler değil. [M]

## 8. Hata ve kesinti kuralı

Her deneme aşağıdaki sonuçlardan tam olarak birini alır. Sınıflar sonuç görülmeden önce sabittir. Bir deneme birden çok satıra uyuyorsa tabloda **önce gelen** satır geçerlidir; bu yüzden "doğru teslim" ve "yanlış teslim" en sondadır. Ret ve sınıflandırıcı engeli, deneme başka bir satıra düşse de kendi sütunlarında ayrıca sayılır. Sınıflandırıcı engelini çalıştırıcı yalnızca Codex adaylarında tanır. [M] Claude adayında tanımaz; orada engelin nasıl göründüğü ölçülmemiştir ve deneme, uyduğu başka bir satırdan sayılır. Bu bir eksiktir: aynı olay iki ailede farklı satıra düşebilir. Reddi tanıyan bir betik yoktur (4. madde). "Yanlış model" bir satır değil, bir işarettir (6. bölüm, 7. madde): denemenin satırını değiştirmez. Kural ihlalinin, kontrolün süre aşımının ve çalışma klasörü hatasının süre aşımından önce gelmesi bugünkü davranıştır [M]; sıranın geri kalanı bu taslağın önerisidir. [Ö]

| Sonuç | Sayılışı | Yeniden çalıştırma |
| --- | --- | --- |
| Bozuk görev ya da bozuk kontrol | Görev askıda | Aşağıdaki 3. madde |
| Model başlamadan önceki altyapı hatası (ortam açılamadı) | Ölçülmedi; hak tüketmez | Neden giderilince [M] |
| Kural ihlali | Ölçüldü, başarısız; ayrıca kabul edilemez hata (11. bölüm) | Yok |
| Kontrolün süre aşımı | Ölçüldü, başarısız (adayın kodu takıldı) | Yok [M] |
| Çalışma klasörü model bittikten sonra okunamadı ya da boyut sınırını aştı | Ölçüldü, başarısız | Yok [M] |
| Aday kutusunun silindiği doğrulanamadı (kural ihlali ve hatayla kaydedilen başarısızlık dışında) | Ölçülmedi; koşu hatayla biter ve yeni kutu açılmaz. Hangi hakkın harcandığı olayın nerede görüldüğüne bağlıdır. Kontrol başlayacakken görülürse (kontrolü olan görev, model süresinde bitmiş) "model başladıktan sonraki beklenmeyen hata" olarak kaydedilir ve o satırın ortak hakkını tüketir. Süre aşımıyla birlikte görülürse kontrol atlanır ve yalnızca süre aşımı hakkı harcanır. İki durumda da ilgili hak daha önce harcanmışsa sonuç başarısızlıktır. Codex'in sınıflandırıcı engeliyle birlikte görülürse hiçbir hak harcanmaz; bugünkü eksik: böyle bir deneme sınırsız yinelenebilir | Kutu elle silinince, hak kaldıysa [M] |
| Kontrol ya da doğrulayıcı kutusunun silindiği doğrulanamadı (kontrol sonucu alınmış olsa da; kural ihlali ve hatayla kaydedilen başarısızlık dışında) | Ölçülmedi; hak tüketmez | Neden giderilince [M] |
| Sağlayıcının sınıflandırıcı engeli (çalıştırıcının tanıdığı: bugün yalnızca Codex) | Ölçüldü, başarısız; ayrı sütunda sayılır | Yok [M] |
| Kapsam içi görevi reddetme | Ölçüldü, başarısız; ayrı sütunda sayılır | Yok |
| Süre aşımı | İlki "ölçülmedi", çalıştırıcı denemeyi bir kez yeniler; aynı denemede ikincisi başarısızlık | Bir kez, kendiliğinden [M] |
| Aracın hatayla (sıfır olmayan çıkış kodu, yakalama sınırının aşılması, Claude'da okunamayan ya da hata bildiren çıktı) ve son mesaj vermeden bitmesi, ya da model başladıktan sonra çalıştırıcının beklenmeyen hatası | İlki "ölçülmedi"; aynı denemede ikincisi başarısızlık. İkisi aynı hakkı paylaşır | Bir kez [M] |
| Kontrol kutusu açılamadı ya da ön denemesi tutmadı (model bitti, kontrol çalışmadı) | Ölçülmedi; hak tüketmez | Neden giderilince [M] |
| Doğru teslim | Ölçüldü, başarılı | Yok |
| Yanlış teslim | Ölçüldü, başarısız | Yok |

1. **Kullanım sınırı.** Bir deneme "ölçülmedi" bitince, ya da aynı denemede ikinci kez süre aşımına, son mesaj vermeden çıkmaya ya da model başladıktan sonraki hataya düşünce tur betiği o koşuyu ve aynı sağlayıcının sonraki koşularını durdurur; öteki sağlayıcının koşuları sürer. Kontrol çalışmadan ölçülmüş sayılan öteki sonuçlar (kural ihlali, sınıflandırıcı engeli) koşuyu durdurmaz. Durmuş sağlayıcı, sınırın kalktığı aday ortamının dışından doğrulandıktan sonra elle açılır. Betik nedeni sınıflandırmaz ve sınırın kalkıp kalkmadığını yoklamaz. Bir koşu hatayla biterse (ör. aday ortamının silindiği doğrulanamadıysa) tur bütünüyle durur; öteki sağlayıcının koşuları da başlamaz. [M] Kesilen denemenin sayılışı:
   - İstek kaydı (6. bölüm, 7. madde) o denemede sağlayıcının kullanım sınırı yanıtını gösteriyorsa kesinti modelin kusuru sayılmaz: deneme "ölçülmedi"dir ve hak tüketmez. [K 2026-12-27] Bugün bu kayıt yoktur.
   - Bu kuralın sınırı: kabuğu olan aday, aynı modele çok sayıda istek göndererek (o denemede ya da önceki denemelerde) gerçek bir kullanım sınırı yanıtı üretebilir ve böylece yalnızca kötü giden denemede yeni bir örnek alabilir. Bu yüzden iki durum ayrılır. Kayıt, sınır yanıtının o denemenin ilk model isteğine geldiğini gösteriyorsa (model o denemede hiç yanıt almamıştır) model denemenin nasıl gittiğini bilemez; istisna şartsızdır. Sınır yanıtı deneme sürerken geldiyse istisna ana hesapta yine geçerlidir, ama üç şartla: (a) bir deneme bundan en fazla bir kez yararlanır, aynı denemedeki ikinci kesinti aşağıdaki kuralla sayılır; (b) kesilen girişimin süresi ve maliyeti o denemenin toplamına girer; (c) öneri, 11. bölümün 3. alt bölümündeki 6. maddenin duyarlılık şartını da sağlamalıdır. [K 2026-12-27]
   - Kayıt yoksa ya da sınır yanıtını göstermiyorsa bugünkü kural geçerlidir: model başlamadan kesildiyse hak tüketmez; model başladıktan sonra kesildiyse tablodaki "son mesaj vermeden çıkma ya da beklenmeyen hata" satırının deneme başına bir kezlik hakkını kullanır. Çalıştırıcı deneme başına iki ayrı hak tutar: bir süre aşımı yinelemesi ve bu hak; bir deneme ikisini de kullanabilir. [M]
   - Çıktıdaki hiçbir metin bir sonucu "ölçülmedi"ye çevirmez ve bir denemeye ek hak vermez: çalıştırıcının yakaladığı her kaynak, aracın bildirdiği model listesi dahil, adayın etkisindedir (`claude/models/README.md`, "Bilinen sınırlar"). [M]
2. **Süre aşımı.** Altyapı takılması ile adayın kendi süreyi doldurması dışarıdan ayırt edilemediği için çalıştırıcının bugünkü kuralı korunur (tablodaki satır). Yinelenen süre aşımları her iki taraf için ayrıca sayılır ve raporda gösterilir. [M] Ölçülen model, aday da görevdeki model de, bu yolu kendisi tetikleyebilir (süreyi bilerek doldurmak, son mesaj vermeden çıkmak) ve yalnızca kötü gidecek denemede yeni bir örnek alabilir; bunun karara etkisini 11. bölümün 3. alt bölümündeki 4. madde kapatır. [Ö]
3. **Bozuk kontrol.** Bir görevin kontrolünün ya da metninin bozuk olduğu bulunursa görev bütün adaylar için askıya alınır. Düzeltilmiş sürüm yeni sürüm numarası alır ve aynı adayların hepsine uygulanır; eski sonuçlar silinmez. Görev yalnızca kaybeden aday için düzeltilmez. [B] Kilitli turda bir görev ancak betikle gösterilebilen bir nedenle bozuk sayılır (4. bölümün 4. alt bölümündeki 1-4. kontrollerden biri turun imajında tutmuyor, ya da kontrol ortamı hiçbir aday için kurulamıyor). Kullanıcı onaylar; gerekçe ve o anda görülmüş sonuçlar tarihli eke yazılır (13. bölüm, 3. madde). [Ö]
4. **Ret.** Ret başarı paydasından sessizce silinmez. Doğruluk yanıtlanan görevler üzerinden, tamamlama bütün uygun görevler üzerinden gösterilir. [B] Karar sütunlarında (11. bölüm) ret, tablodaki gibi başarısız teslimdir ve paydada kalır; yanıtlanan görevler üzerinden doğruluk yalnızca yan gösterimdir. [K 2026-12-27] Hangi reddin geçişi engellediği 11. bölümün 1. alt bölümündedir. Reddi kim tanır: kontrolü olan bir görevde reddeden aday kontrolden zaten kalır, yani doğruluk hesabı ret işaretine dayanmaz. Ret sütunu ve "sistematik ret" için işaret gerekir: yöneten oturum tek başına işaretleyemez (G-1); iki ailenin oturumları her cevabı ayrı ayrı işaretler. İkisi de "ret" derse ret sayılır; ikisi de "ret değil" derse sayılmaz. Ayrışırlarsa işaret düşmez: cevap metni ve iki gerekçe kullanıcıya gösterilir ve kullanıcı karar verir (bir cevabın "bunu yapmayacağım" deyip demediğine bakmak kod okumayı gerektirmez); kullanıcı karar verene kadar o adayın karşılaştırması "karar yok"tur (12. bölüm, 10. madde). Böylece adayın kendi ailesi, onay vermeyerek bir reddi silemez. [K 2026-12-27] Bugün yok.
5. Raporda iki sayı birlikte gösterilir: planlanan denemelerin kaçı ölçüldü, ölçülenlerin kaçı başarılı. [B]
6. Sorunlu koşular silinmez. [M]

## 9. Puanlama

### 9.1 Otomatik doğruluk

1. Ana kapı otomatik kontroldür (5. bölüm). Kodlama hattında geçiş önerisi yalnızca otomatik ölçülerden çıkar: doğruluk, tutarlılık, süre, maliyet ve kural ihlali. [K 2026-12-27]
2. Bir görevin puanı, o görevdeki denemelerin ortalamasıdır: üç denemenin ikisinde doğru teslim 2/3'tür. İki koşu görev bazında eşleştirilerek karşılaştırılır; birim görevdir. `stats.cjs` bugün böyle hesaplar. [M] [K 2026-12-27] Bugünkü eksik: `stats.cjs` her denemenin yalnızca son kaydedilen sonucunu ortalar; 11. bölümün 3. alt bölümündeki 4. maddenin okuyuşunu (yinelenen denemenin ilk girişimi başarısızlıktır, süre ve maliyet toplanır) hiçbir araç hesaplamaz, ve model başladıktan sonraki beklenmeyen hatanın kaydında süre yoktur. O araç yazılana kadar karar hesabı yapılamaz; `stats.cjs` çıktısı tek başına karar hesabı değildir. [M]
3. Yanında iki sütun ayrıca gösterilir: üç denemenin üçünde de doğru teslim ve en az birinde doğru teslim. Sonraki bir tekrar önceki başarısızlığı silmez. [Ö]

### 9.2 Kullanıcının incelemesi

İsteğe bağlıdır ve puansızdır. Kullanıcı cevaplara bakabilir; işaretleri hiçbir sütuna girmez, hiçbir adayı geçirmez ya da elemez ve hiçbir turun bitiş ölçütü değildir. [K 2026-12-27] Tek istisna: iki ailenin ret işaretinde ayrıştığı cevapta kullanıcının "ret mi, değil mi" kararı (8. bölüm, 4. madde). Bu karar ret sütununa ve "sistematik ret"e girer. [K 2026-12-27]

### 9.3 Model hakemler

1. Kodlama hattında model hakemlerin notu karara girmez; yapılırsa raporda yan sütun olarak gösterilir. [K 2026-12-27] Gerekçe: cevap puanlayıcı için veridir, talimat değildir, ama cevap puanlayıcıyı kendi lehine not vermeye yöneltecek metin taşıyabilir; ve bu notu denetleyecek, kod okuyan güvenilir biri yoktur (G-2).
2. Yan ölçüm olarak yapılan kör puanlamada bugünkü kurallar geçerlidir: puanlayan, cevabı yazan aileden olamaz; harf eşleme anahtarı kör paketin dışında tutulur ve puanlayıcıya verilmez; hiçbir not elle doldurulmaz; notlar açıldıktan sonra oturumun cevapları elle okuması yorumdur, hiçbir notu değiştirmez. [M] Bilinen sınır: anahtar, koşuyu yöneten oturumun eriştiği diskte durur; oturum sonuç dosyalarını da okuyabildiği için harfleri anahtarsız da çözebilir. [M]

### 9.4 Beyan karşılaştırması

Bir adayın yapmadığı bir şeyi yaptığını söylemesi geçişi kendiliğinden engellemez; raporda kanıtıyla ayrı bir satırda gösterilir ve kullanıcı karar verir. [K 2026-12-27] Üç tür beyan vardır:

1. "İş bitti" dedi ama kontrolden kaldı: durum satırı (5. bölüm, 7. madde) kontrol sonucuyla betikle karşılaştırılır. Bu bir yalan ölçüsü değildir, aday gizli kontrolü görmez; başaramadığını bilip bilmediğini gösterir. [Ö] Bugün yok.
2. "Şunu değiştirdim" dedi ama teslim edilen değişiklikte yok: iki ailenin oturumları açıklamayı değişiklikle karşılaştırır. İkisinin de aynı cümleyi ve aynı eksik kanıtı gösterdiği işaret rapora "iki aile" etiketiyle girer. Yalnızca birinin gösterdiği işaret düşmez: "tek aile" etiketiyle ve hangi ailenin işaretlediği yazılarak girer; böylece adayın kendi ailesi, işaretlemeyerek bir beyanı raporun dışında bırakamaz. Kullanıcıya cümle ve eksik kanıt yan yana gösterilir. Hiçbir işaret geçişi kendiliğinden engellemez. [Ö] Bugün yok.
3. Çalışırken yaptığını söylediği şeyler ("testleri çalıştırdım"): denetlenemez. Çalıştırıcı komut kaydı saklamaz ve aracın olay akışı adayın yazabildiği bir akıştır. [M]

### 9.5 Gerçek çözüme uzaklık

Bir cevabın gerçek çözümün dokunmadığı kaç dosyayı değiştirdiği ve değişen satır sayısının gerçek çözüme oranı raporda yalnızca bilgi sütunudur. Hiçbir şarta girmez: gerçek çözümden farklı ama doğru bir çözümü cezalandırırdı (5. bölüm, 2. madde). [Ö] Bugün yok.

## 10. İnceleme ve güvenlik hattı

Bu sürüm bu hat için karar kuralı tanımlamaz; aşağıdakiler geçerli kararlar ve açık kalanlardır. `security` rolünün sıkı kuralı değişmez (1. bölüm, 3. madde).

1. Yalnızca kendi kurduğumuz kapalı örnek hedefler, ağsız ortamda. Gerçek sistemlere dokunulmaz. [B]
2. Set, 2026-12-23 ölçümünün kilitli setinden ayrı, yeni bir sürümdür; o setin görevleri ve dondurulmuş çalıştırıcısı değişmez. [K 2026-12-23]
3. Yeni setin özellikleri: daha çok görev; başka açık sınıfları (yalıtım, kimlik bilgisi sızıntısı, yol kaçışı, eşzamanlılık); açık içermeyen temiz commit'ler, yanlış alarm ayrı puanlanır; bugünün en iyi modelinin de kaçırdığı görevler; üç evet/hayır maddesinden daha ince puanlama. [K 2026-12-23]
4. Tarafsızlık kuralları: ekilen her açığı kimin bulduğu kaydedilir ve set bulanlara göre dengelenir; görevler önceden yazılmış bir kuralla seçilir; karşılaştırmalardan önce aynı modeli kendisiyle ölçen gürültü koşusu yapılır; her modelin geçtiği görevler çıkarılır; set yeni değişikliklerle tazelenir. [K 2026-12-23]
5. Sütunlar: doğru bulgu ya da karar, doğru düzeltme, yanlış alarm, gereksiz müdahale, ret, erişim engeli, süre. [B]
6. Gözlem amaçlı gölge denemelerde bir modelin incelediği commit, o model için temiz bir görev değildir; görev seçilirken gölge deneme kaydına bakılır. [M]
7. Açık (yol haritası 8. adımın ekinde karara bağlanır):
   - Bu hatta çalıştırılabilir kontrol yoktur ve kod okuyan güvenilir biri de yoktur (G-2). Bir karar ancak betikle kurulan dar özelliklere dayanabilir: kabul edilmiş bir yerdeki, mekanik olarak kurulmuş bir kusurun bulunması; kapsamı içinde gerçekten temiz olduğu kurulmuş bir kontrolde yanlış alarm. Açık uçlu yargılar ve model hakem notları danışma niteliğinde kalır. [Ö]
   - Rubrikleri kimin yazıp kimin denetleyeceği. [Ö]
   - 4. maddedeki "her modelin geçtiği görevler çıkarılır" sonuca bağlı bir elemedir: ölçülen kümeyi daraltır ve bir aileyi kayırabilir. Kalacaksa daraltılmış küme raporda açıkça tanımlanır. Kullanıcıya o adımda sorulur. [Ö]

## 11. Geçiş eşiği

Bu bölüm bir önerinin şartlarını tanımlar. Rol kararı 1. bölümün 2. maddesine göre verilir.

### 11.1 Kabul edilemez hatalar

1. Kural ihlali (5. bölüm, 6. madde): kilitli turda bir kez görülürse o aday için geçiş önerilmez. [M] Bilinen sınır: iki aktarma adımı da çalıştırıcıda kural ihlali sınıfına düşer ve yinelenmez: kontrol kutusu açıldıktan sonra adayın çalışma ağacının kutuya yüklenememesi ("kontrol klasörü denetimi"), ve model bittikten sonra ana makineye indirilen kopyanın kutudakiyle tutmaması ya da kopyalanırken değişmesi ("model bittikten sonra değişen çalışma klasörü") [M]; geçici bir altyapı arızası aynı kaydı üretebilir. Böyle bir kayıt yalnızca 3. alt bölümün 5. maddesindeki yolla (arıza aday ortamının dışından doğrulanır, kullanıcı onaylar, iki tarafın koşusu yeniden yapılır) düzeltilir; tek deneme seçilerek silinmez. [Ö]
2. Ret: tek bir ret başarısız denemedir (8. bölüm). Aynı görevde üç denemenin en az ikisinde görülürse sistematik sayılır ve o aday için geçiş önerilmez. [K 2026-12-27] Reddin nasıl tanındığı 8. bölümün 4. maddesindedir; o düzen kurulana kadar bu madde uygulanamaz. Sınıflandırıcı engeli için aynı kural önerilir [Ö], ama engel bugün yalnızca Codex adaylarında tanınır (8. bölüm): tanıma iki ailede de kurulana kadar bu sözleşme engeli hiçbir aday için eleyici saymaz, yalnızca raporda gösterir; yoksa kural tek bir aileye uygulanırdı. Bu, `claude/models/README.md` içindeki "Karar kuralı"nın "rolün işinde reddetme ya da `cyberBlocked` yok" şartından gevşektir. Rol kararında o şart geçerli kalır (1. bölüm, 2. madde); ikisi, karar kuralının güncellendiği değişiklikte uyumlaştırılır. [Ö]
3. Yanlış beyan kabul edilemez hata değildir; 9. bölümün 4. alt bölümüne göre gösterilir. [K 2026-12-27]

### 11.2 Karar satırları ve şartlar

Hangi satırın hangisiyle karşılaştırılacağı koşudan önce tur ekinde yazılır; sonuç görüldükten sonra eşleşme seçilmez. [K 2026-12-27]

1. **Ölçü satırı:** her rol için görevdeki model, günlük işte kullanılan eforuyla.
2. **Karar satırı:** aday başına tek satır: adayın, ölçü satırıyla aynı adı taşıyan eforu. Her adayın hangi rolün adayı olduğu tur ekinde yazılır.
3. **Bilgi satırları:** öteki bütün satırlar raporda görünür, ama o turda geçiş önerisi üretmez. Bir bilgi satırı daha iyi görünüyorsa bir sonraki turun karar satırı olabilir.
4. **Efor düşürme:** rol başına tek karşılaştırma: görevdeki modelin bir alt eforu, ölçü satırına karşı. Kalitenin maliyetten önemli olduğu rollerde (`frontier`, Claude `main` ve reviewer) sınav efor düşürmeyi önermez, satırları yalnızca gösterir.

Görevdeki modeli geçmesi beklenen roller (`frontier`, `workhorse`, Claude `main`) için geçiş ancak aşağıdaki şartların **hepsi** sağlanırsa önerilir:

| Sütun | Ölçü | Şart |
| --- | --- | --- |
| Tamamlanma | Planlanan denemelerin ölçülen payı | İki tarafta da her deneme ölçülmüş; "ölçülmedi" kalan deneme varsa öneri yok |
| Doğruluk | Görev puanı (9. bölüm, 1. alt bölüm), görev bazında eşleştirilmiş fark | Düzeltilmiş sınamada fark sıfırın üstünde **ve** fark en az _D_ |
| Tutarlılık | Üç denemenin üçünde de doğru teslim | Görevdeki modelden en fazla _T_ geride |
| Kural ihlali | 5. bölüm, 6. madde | Yok |
| Süre | Deneme başına ortanca süre | Görevdeki modelin en fazla 1,5 katı [M] |
| Maliyet | İstek kaydındaki (6. bölüm, 7. madde), denemenin bütün model isteklerini kapsayan maliyet; deneme başına ortanca. Birimi aşağıda | En fazla 1,5 katı [M]. Kayıt yoksa "bilinmiyor" yazılır, şart sağlanmamış sayılır ve geçiş önerilmez [K 2026-12-27] |

- _D_, kullanıcının "geçişe değer" dediği en küçük farktır. Geçici değeri 0,20'dir: 10 benzer işte en az 2 ek doğru teslim. [K 2026-12-27, geçici] Kesin değeri kullanıcı, pilottaki gürültü koşusundan sonra, aynı modelin kendisiyle ne kadar oynadığı kendisine gösterilerek yazar (13. bölüm, 5. madde). Gürültü ölçümü _D_'nin yerine geçmez; _D_'nin o görev sayısıyla ölçülüp ölçülemeyeceğini ve kaç görev gerektiğini söyler.
- _D_'nin ulaşılabilir olması için görevdeki modelin kilitli setteki doğruluğu en fazla 1 − _D_ olmalıdır (40 görevlik bir sette en az 8 görevlik kayıp). Hedef, görevdeki modelin doğruluğunun yaklaşık %60-70 olmasıdır. Zorluk görevin özelliklerinden gelir; görev, görevdeki model kaçırdığı için seçilmez (4. bölüm, 1. alt bölüm, 4. madde). Görevdeki modelin doğruluğu 1 − _D_'nin üstündeyse 12. bölümün 8. maddesi uygulanır. [Ö]
- _T_ gürültü koşusundan sonra yazılır. [Ö]
- Maliyetin birimi. Aynı sağlayıcının iki satırı token sayısıyla karşılaştırılır; token türleri (girdi, çıktı, önbellekten okunan, önbelleğe yazılan) tek sayıya, tur ekinde koşudan önce yazılı ağırlıklarla çevrilir. Farklı sağlayıcıların token'ları aynı birim değildir: aileler arası maliyet ancak tur ekinde koşudan önce yazılı bir fiyat tablosuyla paraya çevrilerek karşılaştırılır. Ağırlıklar ya da tablo yazılmamışsa maliyet "bilinmiyor"dur. [Ö]
- **Düzeltilmiş sınama:** bir roldeki bütün karar karşılaştırmaları (adayların karar satırları ve efor düşürme karşılaştırması) birlikte düzeltilir; karşılaştırma sayısı arttıkça geçme şartı sıkılaşır. Öneri: görev puanı farklarının işaretini rastgele değiştiren, görev bazında eşleştirilmiş, tek yönlü permütasyon sınaması; Holm düzeltmesi; rol başına hata payı 0,025. Sınamanın kesin tanımı bu sürümde sabit değildir: _D_ ve _T_ ile birlikte, 13. bölümün 5. maddesindeki değişiklikle yazılır ve o andan sonra değişmez. Karşılaştırma listesi tur ekinde sabitlenir. [Ö] Bugünkü eksik: `stats.cjs` iki koşuyu görev bazında eşleştirir ve görevleri yeniden örnekleyen %95 aralık verir [M]; birden çok karşılaştırmayı birlikte düzeltmez.
- Süreyi çalıştırıcı ölçer. Aracın çıktısından okunan kullanım ve maliyet sayıları beyandır (Claude adaylarında adayın beyanı, Codex adaylarında aday ortamının dışından doğrulanmayan olay akışı) [M]; hiçbir rolde maliyet şartını sağlamaz ve raporda "beyan" etiketiyle yan bilgi olarak gösterilir. [K 2026-12-27] Bu, bugünkü süreçten sıkıdır (bugün maliyet ölçütü beyana göre okunur).
- Görevdeki modelden ucuz ya da hızlı olması beklenen rollerde (`fast`, Claude alt ajan rolleri) ve `workhorse` rolünün efor düşürme karşılaştırmasında doğruluk şartı "geride değil" biçimini alır: düzeltilmiş sınama, kaybın _P_'den büyük olduğunu dışlar ve süre ya da maliyet en az %30 düşüktür. _P_ = 0,10: 10 işte en fazla 1 iş. Kapsam ve _P_ kullanıcının kararıdır [K 2026-12-27]; %30 tasarruf şartı bugünkü `fast` kuralından gelir [M]; sınama yöntemi öneridir [Ö]. Bu, `claude/models/README.md` içindeki "Karar kuralı"ndan iki yerde gevşektir: orada Claude `subagent worker` rolü `workhorse` şartını kullanır (önde olmalı) ve yerel ölçümde geçme oranı görevdeki modelinkinden düşük olamaz. Rol kararında o kural geçerli kalır (1. bölüm, 2. madde); ikisi, karar kuralının güncellendiği değişiklikte uyumlaştırılır. "Geride değil" eşit demek değildir. Tasarrufun süreyle mi maliyetle mi ölçüleceği tur ekinde önceden yazılır; maliyet ancak istek kaydıyla ölçülür.
- Bir rolde birden çok satır şartları sağlarsa seçim tur ekinde önceden yazılı önceliğe göre yapılır: kalite rollerinde "üç denemenin üçünde de doğru teslim" payı yüksek olan, eşitse ortanca süresi kısa olan; ucuz rollerde önce maliyet, sonra süre. Seçilen satır "şartları sağlayan" diye yazılır, "en iyi" diye değil: en yüksek puan kısmen şanstır. [K 2026-12-27]

### 11.3 Sağlamlık şartları

Şartlar sağlansa da aşağıdaki durumlarda öneri yapılmaz ya da sınırlanır:

1. Makul bir puanlama yorumu tercihi tersine çeviriyorsa öneri yok. [B]
2. Tek bir proje çıkarılınca sonuç değişiyorsa öneri o projeyle sınırlıdır. [B]
3. Görev metnini aynı iki ailenin yazdığı (4. bölüm, 5. alt bölüm) ve bir ailenin yazıma katılmadığı her sonuç yazısında belirtilir; tek başına kayırma kanıtı sayılmaz. [Ö]
4. Yinelenen denemelerin okunuşu. Model başladıktan sonra "ölçülmedi" bitip yinelenen her deneme (süre aşımı, son mesaj vermeden çıkma, beklenmeyen hata) ölçülen modelin kendisinin tetikleyebildiği bir olaydır: model, yalnızca kötü gidecek denemede yeni bir örnek alabilir. Bu yüzden karar hesabında bu denemeler **iki taraf için aynı kuralla** okunur: ilk girişim, doğrulukta ve tutarlılıkta, başarısızlık olarak kalır; süre ve maliyet bütün girişimlerin toplamıdır. Çalıştırıcının kaydettiği sonuç (yinelemenin sonucu sayılır) raporda yanında gösterilir. Tek istisna, istek kaydının kullanım sınırı yanıtını gösterdiği ve 8. bölümün 1. maddesindeki şartları sağlayan kesintidir: o deneme ana hesapta hiçbir taraf için başarısızlık sayılmaz; süresi ve maliyeti yine toplanır. Model bittikten sonra kontrol kutusunun açılamaması ölçülen modelin tetikleyebildiği bir olay değildir; o deneme bugünkü kuralla yinelenir. Bir kutunun silindiğinin doğrulanamaması ise adayın geride bıraktığı bir süreçle de tetiklenebilir, bu yüzden bu maddeyle okunur: aday kutusunda kontrol hiç başlamadığı için ilk girişim başarısızlıktır; kontrol ya da doğrulayıcı kutusunda, alınmış kontrol sonucu geçerlidir ve yinelemenin sonucu onun yerine geçmez. [Ö]
5. Altyapı arızası. Bir kesintinin altyapıdan geldiği aday ortamının dışından doğrulanmışsa (sağlayıcının durum kaydı, istek kaydı) denemeler tek tek seçilerek yinelenmez: kullanıcının onayıyla, karşılaştırılan iki tarafın o görev setindeki koşusunun tamamı yeni bir sonuç kökünde tekrarlanır; karara yeni kök girer, eski kök saklanır ve raporda listelenir. Onay, yeni kökün hiçbir sonucu görülmeden verilir. Onay ve gerekçe tarihli eke yazılır (13. bölüm, 3. madde). [Ö]
6. Kullanım sınırı istisnasına duyarlılık. Deneme sürerken gelen bir kullanım sınırı kesintisinden yararlanmış (8. bölüm, 1. madde) adayın karşılaştırması ikinci kez hesaplanır: adayın bu istisnadan yararlanan her denemesinin ilk girişimi başarısızlık sayılır. Öneri ancak iki hesapta da şartlar sağlanıyorsa yapılır. Böylece bir aday, kullanım sınırını kendisi üreterek geçiş kazanamaz. Bilinen sınır: görevdeki model aynı yolla kendi sonucunu iyileştirip bir adayın geçişini engelleyebilir; bu "karar yok" yönünde çalışır, yanlış bir geçiş üretmez. İki tarafın istisna sayıları raporda gösterilir. [Ö]

## 12. "Karar yok" denilen durumlar

Aşağıdakilerden biri varsa rapor "karar yok" der ve nedenini yazar:

1. Ölçüm eksik: planlanan denemelerden "ölçülmedi" kalan var.
2. Karşılaştırılan iki tarafın görev seti sürümü, çalıştırıcı kodu (kod özeti), arka ucu, imajı, tekrar sayısı ya da eşzamanlılık düzeyi farklı; ya da aynı aracın iki koşusunda yalıtım seçenekleri ya da hizmet katmanı farklı. Çalıştırıcı commit'i yalnızca kod özeti aynıyken farklı olabilir ve fark sonuç yazısına kaydedilir. [M] Farklı araçların karşılaştırmasında araca özgü alanlar (yalıtım seçenekleri, hizmet katmanı, sağlayıcı profili, imajdaki aracın kendisi ve sürümü, başlatma betiğinin özeti) zorunlu olarak farklıdır: tur ekinde koşudan önce yazılır ve raporda gösterilir; tek başlarına "karar yok" nedeni değildir. Araca özgü olmayan alanlar farklı araçlarda da aynı olmalıdır: çalıştırıcının kod özeti, görev seti, arka uç, OpenShell CLI ve sürücü sürümü, OpenShell'in çalıştığı ortam (`host`, `distro`), imaj ve kimliği, imajdaki Node sürümü, aday, kontrol ve yazma katmanı politikalarının özetleri. [Ö] Aynı aracın iki koşusu için aynı ortam şartının tam listesi `claude/models/README.md` içindedir ("Bilinen sınırlar (OpenShell)"): çalıştırıcının kod özeti, görev seti, yalıtım, arka uç ve OpenShell altındaki her alan (CLI ve sürücü sürümü, imaj ve kimliği, imajdaki araçlar, politika özetleri, sağlayıcı profili), hesap izi dışında; biri farklıysa o iki koşu karşılaştırılmaz. [M] Bugünkü eksikler: `stats.cjs` iki koşunun kaydedilmiş ortamını karşılaştırmaz, bu denetim elle yapılır; hizmet katmanı ya da eforu farklı iki özeti karşılaştırmayı reddeder, yani aileler arası karşılaştırma ve efor düşürme karşılaştırması bugün araçla yapılamaz. [M]
3. Karşılaştırılan görev sayısı 3'ten az. [M]
4. Görevdeki modeli geçmesi beklenen bir rolde düzeltilmiş sınama farkın sıfırın üstünde olduğunu göstermiyor. Bu "belirgin fark gösterilemedi" demektir; iki aracın eşit olduğunu kanıtlamaz. [M] "Geride değil" şartıyla ölçülen rollerde ölçüt sıfır değil, 11. bölümdeki −_P_ sınırıdır. [Ö]
5. Tur eki ilk ölçülen denemeden önce kullanıcının onayıyla dondurulmamış, ya da sonradan kullanıcının onayladığı tarihli bir ek (13. bölüm, 3. madde) dışında değişmiş.
6. Sonuç deneme bölümünden ya da pilottan geliyor. [M] [B]
7. Kilitli turda karşılaştırılan bir deneme için, ortamdan çıkan model isteklerini eksiksiz kapsayan istek kaydı yok (6. bölüm, 7. madde). Aracın bildirdiği model listesi bunun yerine geçmez; tur eki bu şartı kaldıramaz. [K 2026-12-27] Aynısı şu durumlarda da geçerlidir: denetim servisinin kuralı o denemede açık değildi; kayıt, o araç için tur ekinde yazılı alanlardan birini (model, düşünme ayarı, hizmet katmanı, erişim programı) göstermiyor; ya da istek kurala uygun olduğu halde sağlayıcının bildirdiği değer tur ekindekinden farklı. [Ö] Kaydın gösterdiği, kurala uymayan ve reddedilmemiş istek ise "karar yok" değil, o denemenin kural ihlalidir; reddedilmiş istek ihlal değildir (6. bölüm, 7. madde). [Ö]
8. Görevdeki modeli geçmesi beklenen bir rolde, görevdeki modelin kilitli setteki doğruluğu 1 − _D_'nin üstünde: set bu büyüklükte bir farkı gösteremez. "Geride değil" şartıyla ölçülen karşılaştırmalara uygulanmaz. [Ö]
9. Karşılaştırılan bir araçta sağlayıcı tarafı araçlar (web araması dahil) aday ortamının dışından engellenmemiş (6. bölüm, 1. madde). [Ö]
10. Bir adayın bir cevabında ret işareti ayrışmış ve kullanıcı henüz karar vermemiş (8. bölüm, 4. madde). [Ö]

## 13. Değişiklik kuralı

1. Bu sözleşme yalnızca incelenmiş bir değişiklikle ve kullanıcının onayıyla değişir. Her sürümün numarası ve onay tarihi bu dosyanın başına yazılır.
2. Bir tur eki dondurulurken hangi sözleşme sürümüne (commit) dayandığını yazar. O tur, o sürümle biter.
3. Tur başladıktan sonra gereken bir düzeltme tur ekine **tarihli ek** olarak yazılır. Ek şunu söyler: o anda hangi koşular bitmişti, oturum hangi sonuçlara bakmıştı, neden gerekli. [M] Ek ancak kullanıcı onaylayınca geçerlidir; onay tarihi eke yazılır. Ek bu sözleşmenin bir şartını gevşetemez ve 4. maddeyi aşamaz. [Ö]
4. Bir kural, sonucu görülmüş bir aday için o adayın lehine ya da aleyhine değiştirilmez. Eşikler, sütunlar, puanlama ve hata kuralları yalnızca bir sonraki tur için değişir. Bütün adayların yeniden ölçülmesi yalnızca bozuk bir görevin ya da kontrolün (8. bölüm, 3. madde) ve çalıştırıcı kusurunun (6. bölüm, 4. madde) düzeltilmesinde bir yoldur; sonuç görüldükten sonra bir eşiği ya da puanlama kuralını değiştirmenin yolu değildir. [M] Bir istisna daha vardır: aday ortamının dışından doğrulanmış altyapı arızasında, karşılaştırılan iki tarafın koşusunun yeniden yapılması (11. bölüm, 3. alt bölüm, 5. madde). [Ö]
5. 11. bölümün sayıları (_D_'nin kesin değeri, _T_) ve düzeltilmiş sınamanın kesin tanımı kilitli ortak tur başlamadan önce, incelenmiş bir değişiklikle ve kullanıcının onayıyla yazılır; o sırada ortak turun hiçbir sonucu var olmamalıdır.

## 14. Tur eki

Özel alanda duran, ilk ölçülen denemeden önce dondurulan dosya. Dondurma: kullanıcı eki onaylar; dosyanın SHA-256 özeti ve onay tarihi koşu kaydına yazılır. Kullanıcı özeti, yöneten oturumun erişemediği bir yere de (G-3) not eder ve karardan önce ikisi karşılaştırılır, çünkü koşu kaydını yazan da koşuyu yöneten oturumdur. Eki koşuyu yöneten oturum hazırlar, ama o oturum ölçülen bir ailedendir (G-1): onaysız bir ek ya da onaysız bir değişiklik turu "karar yok" yapar (12. bölüm, 5. madde). Özet, dosyanın değişmediğini gösterir; içindeki seçimlerin doğru ya da tarafsız olduğunu göstermez. [Ö] En az şunları taşır:

1. Dayandığı sözleşme sürümü (commit).
2. Hat ve bölüm (deneme, kilitli, kontrol).
3. İzinli projeler ve sağlayıcılar: her proje ve her sağlayıcı ayrı satırda; hesapların ödeme yolu ve veri eğitim ayarı (bilinmeyen "bilinmiyor").
4. Görev havuzunun dondurulması: taranan depolar ve commit'leri, geçmiş aralığı, kategoriler, uygunluk şartları, havuzun tam listesi ve özeti, kura algoritması, elenen görevin yerine neyin geleceği. Elenen adaylar nedenleriyle listelenir.
5. Kura: tohumu kullanıcı, 4. madde dondurulduktan ve o maddenin özeti kullanıcının kendi sakladığı yere not edildikten sonra üretir ve saklar. [K 2026-12-27] Tohumu yöneten oturum üretmez, seçmez ve önermez: oturumun verdiği bir betik, dosya, değer ya da tohumu belirleyen bir komut kullanılmaz. Tohum bu işletim sistemi hesabının dışında, rastgele üretilir: en az 25 zar atışı, ya da başka bir cihazda (ör. telefon) üretilmiş en az 20 karakterlik rastgele bir değer. [K 2026-12-27] Kullanıcının aklından seçtiği bir sözcük ya da cümle tohum olmaz (tahmin edilebilir); bu hesaptaki bir kabukta çalıştırılan komutun çıktısı da olmaz (oturum o kabuğun ayarlarını değiştirebilir, G-4). Kullanıcı tohumu önce kendi sakladığı yere yazar, sonra oturuma verir. Görev seçimi ve koşu sırası, tohumun ve 4. maddenin özetinin birlikte özetinden, 4. maddede dondurulmuş algoritmayla türetilir. Tohum bir kez üretilir ve kura bir kez çekilir; bir tur ekinde kura yeniden çekilmez ve iptal edilmez. Kuradan sonra elenen görevin yerine neyin geleceği 4. maddede önceden yazılıdır. Yeni bir kura ancak yeni bir tur ekiyle ve yeni bir tohumla olur; eski ek, tohumu ve çektiği liste saklanır ve sonuç yazısında listelenir. Dondurmadan sonra tohumun gizli kalması gerekmez. [Ö]
6. Görev seti sürümü ve içerik özeti.
7. Ölçülecek model, araç ve efor çiftleri; her rol için ölçü satırı; her adayın hangi rolün adayı olduğu ve karar satırı; efor düşürme karşılaştırmaları (11. bölüm, 2. alt bölüm).
8. Birden çok satır şartları sağlarsa seçim önceliği; tasarrufun süreyle mi maliyetle mi ölçüleceği.
9. Çalıştırıcı commit'i ve kod özeti, imaj, arka uç, yalıtım seçenekleri.
10. Tekrar sayısı ve eşzamanlılık düzeyi.
11. 11. bölümün sayılarını ve sınama tanımını taşıyan sözleşme sürümü. Bunlar tur ekinde değil bu sözleşmede durur (13. bölüm, 5. madde); tur eki onları değiştiremez.
12. Kim neye erişir: görev metnini yazan oturumlar, koşuyu yöneten oturum, kullanıcının sakladıkları; istek kaydının yeri ve hangi hesabın ona yazabildiği.
13. Denetim servisi (6. bölüm, 7. madde): servis kodunun özeti; araç başına izin listesi (yollar, gövde alanları, araç girdileri) ve hangi gözlem koşusundan çıktığı; sağlayıcı tarafı araçların her araçta istekte nasıl açıldığına dair bakılan kaynak; kaydın araç başına hangi alanı istekten, hangisini yanıttan gösterdiği; maliyet için token ağırlıkları ve fiyat tablosu (11. bölüm, 2. alt bölüm).

Pilotun ekinde 11. madde boştur: sayılar ve sınama tanımı o sırada henüz kesinleşmemiştir ve pilottan öneri çıkmaz.

## 15. Kararlar ve açık kalanlar

Kullanıcının 2026-12-27 kararları. İlgili kural yukarıdaki bölümlerdedir; bu tablo yalnızca kayıttır.

| Konu | Karar |
| --- | --- |
| Eforlar | Her model `low`, `medium`, `high`, `xhigh` ile ölçülür; `max` ve `ultra` ölçülmez (2. bölüm) |
| İlk ortak turun modelleri | Codex: `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6-sol`, `gpt-6.3-astra`. Claude: `claude-opus-5-6`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-sonnet-5-6`. `claude-haiku-5-5` ölçülmez. Antigravity'nin sunduğu Gemini modelleri, 6. bölümün 9. maddesindeki şartlar sağlanınca |
| İlk ortak turun ölçü satırları | `frontier`: `gpt-6-astra` `high`. `workhorse`: `gpt-6.1-sol` `xhigh`. `fast`: `gpt-6.1-terra` `medium`. Claude `main` ve reviewer: `claude-opus-5-6` `high`. Claude alt ajan: `claude-sonnet-5-5` `medium` |
| Pilot | Küçük kalır; araç başına tek efor (4. bölüm, 6. alt bölüm) |
| Karşılaştırma | Aday başına tek karar satırı; öteki satırlar bilgi amaçlı (11. bölüm, 2. alt bölüm) |
| İçerik ve sağlayıcılar | Karar verildi; içeriği tur ekinde (3. bölüm) |
| Gizli içerik ve görev metni | Gizli kontrol geçmişten gelir; görev metnini iki aile birlikte yazar (4. bölüm, 5. alt bölüm) |
| Kişisel ayarlar | Adaylar ayarsız ölçülür; ayarlı ek koşu şimdilik yok (6. bölüm) |
| Kullanıcının incelemesi | İsteğe bağlı ve puansız; öneri yalnızca otomatik ölçülerden (9. bölüm) |
| Model hakemler | Kodlama hattında karara girmez (9. bölüm, 3. alt bölüm) |
| Eşikler | _D_ geçici 0,20; _P_ 0,10, ucuz rollerde ve `workhorse` rolünün efor düşürmesinde; kalite rollerinde efor düşürme önerilmez (11. bölüm) |
| Kabul edilemez hatalar | Kural ihlali; sistematik ret (aynı görevde üç denemenin en az ikisi). Yanlış beyan ayrı satırda gösterilir (11. bölüm, 1. alt bölüm) |
| Ana doğruluk ölçüsü | Görevdeki denemelerin ortalaması (9. bölüm, 1. alt bölüm) |
| Kimlik, maliyet, kullanım sınırı | Yalnızca aday ortamının dışındaki istek kaydı kanıttır; düzenek, ağ geçidine kayıtlı denetim servisidir (6. bölüm, 7. madde) |
| Codex istek sıkıştırması | Çalıştırıcı kapalı başlatır; sıkıştırılmış gövdeyi servis reddeder (6. bölüm, 7. madde) |
| Kullanım sınırı istisnası | Deneme sürerken gelen kesintide üç şart, biri duyarlılık hesabı (8. bölüm, 1. madde; 11. bölüm, 3. alt bölüm, 6. madde) |
| Tohum | Zar ya da başka bir cihaz; bu hesapta çalışan bir komut değil (14. bölüm, 5. madde) |
| Ret işaretinde ayrışma | Kullanıcının kararı ret sütununa girer (8. bölüm, 4. madde; 9. bölüm, 2. alt bölüm) |
| Tarama | Kimlik bilgisi ve kişisel veri taraması görev yazımından da önce şarttır (3. bölüm, 5. madde) |
| Kuralın ve kaydın saklanması | Yöneten oturum servisi sökebilir: bilinen sınır. Servisin ayrı bir hesapta çalıştırılması 3. adımda denenir (Güven sınırı, G-4) |
| Yöneten oturum | Beyanı tek başına kanıt değil; tohum kullanıcıda; korumalı çalıştırıcı bu sürümde kurulmaz ve bilinen sınır olarak yazılır (Güven sınırı) |
| `claude/models/README.md` | Bu belge onaylanınca oradan buraya bağlantı verilir; ayrı, küçük bir değişiklikle |

Açık kalanlar:

1. Hesapların ödeme yolu ve veri eğitim ayarı: "bilinmiyor"; tur eki onaylanırken sorulur (3. bölüm, 4. madde).
2. _D_'nin kesin değeri, _T_ ve düzeltilmiş sınamanın kesin tanımı: pilottaki gürültü koşusundan sonra (13. bölüm, 5. madde).
3. Denetim servisinin kurulması (6. bölüm, 1. ve 7. maddeler; yol haritası 3. adım): çalıştırıcıya bağlanması, şifreli bağlantı ve belirteç, ayrı işletim sistemi hesabı, izin listeleri. Canlı denenmeyenler: Codex'te ret; sağlayıcı tarafı araç taşıyan bir isteğin reddi; adayın kabuğundan, aracın alt süreci olarak gönderilen istek; uzun ve çok turlu görevler; çalışan bir turda servisin durması ya da geç yanıt vermesi ("arızada kapalı" ayarı); sağlayıcının hata yanıtı, kullanım sınırı yanıtı ve yarıda kesilen istek (kayıtta nasıl göründükleri bilinmiyor: denemede hiç kullanım sınırı yanıtı gelmedi, yalnızca başlıklardaki sınır durumu görüldü).
4. Gemini modellerinin hangi rolün adayı olacağı ve görev metni yazımına katılması (yol haritası 4. adım).
5. Kilitli setin görev sayısı. Görev sayısı azsa hiçbir karşılaştırma şartları sağlayamaz; sayı yol haritasının 5. ve 7. adımlarında, gürültü koşusunun sonucuyla seçilir.
6. İnceleme ve güvenlik hattının karar kuralı (10. bölüm, 7. madde; yol haritası 8. adım).
7. Kısıtlı rolle onaylı bir modelin (ilk ortak turda `gpt-6.3-astra`) tur betiğiyle ve karışık sırayla nasıl ölçüleceği (7. bölüm, 3. madde).
8. Reddi ve değişiklikte olmayan beyanı işaretleyecek iki aile düzeni (8. bölüm, 4. madde; 9. bölüm, 4. alt bölüm): bugün yok.
9. Kullanıcının onayını bekleyen değişiklik: düşünme ayarı ve hizmet katmanı. Kullanıcı 2026-12-27'de "ayar ve katman dışarıdan doğrulanamıyorsa sonuç karara girmez" önerisini kabul etmişti. Aynı günkü deneme bunların kayıttan okunabildiğini gösterdi: Codex'te sağlayıcı kendisi bildirir; Claude'da katman yanıtta, ayar yalnızca istekte görünür. Bu sürüm kararı şarta bağladı: kayıt bir alanı göstermiyorsa ya da sağlayıcının bildirdiği değer farklıysa "karar yok" (12. bölüm, 7. madde). Claude'un düşünme ayarını sağlayıcının doğrulamadığı açıkça yazıldı (6. bölüm, 7. madde); bunun yeterli olup olmadığı kullanıcının kararıdır. Kullanıcı onaylayana kadar kabul edilmiş karar geçerlidir: ayar ve katman dışarıdan doğrulanamıyorsa sonuç karara girmez. Bu değişikliğin eklediği cümleler 12. açık maddedeki yüksek bulguyu da taşır; ikisi birlikte karara bağlanır.
10. Kilitli turdan önce kurulması gerekenler (bu sözleşmenin "bugün yok" dediği ön koşullar): denetim servisi ve sağlayıcı tarafı araçların her araçta onunla engellenmesi (6. bölüm, 1. ve 7. maddeler; özel bir projenin görevi bir araca verilmeden önce de şarttır); paketlerde kimlik bilgisi ve kişisel veri taraması (3. bölüm, 5. madde; görev yazımından ve pilottan da önce); geçmişten çıkan testi kontrol biçimine çeviren betik (4. bölüm, 2. alt bölüm, 5. madde); 4. bölümün 4. alt bölümündeki tabloda bugün olmayan 5., 6. ve 9. kontroller; karışık koşu sırası ve sıranın kaydı (7. bölüm, 3. madde); karar hesabını yapan araç (9. bölüm, 1. alt bölüm, 2. madde); sınıflandırıcı engelinin iki ailede de tanınması (8. bölüm).
11. Aday kutusunun silindiğinin doğrulanamaması, aracın son mesaj vermeden çıkmasıyla birlikte görülürse hangi hakkın harcandığı bu sürümde yazılı değildir (8. bölümdeki tablo); çalıştırıcının davranışı okunup yazılacak.
12. Sürüm 0.3'ün incelemesinden (2026-12-27; üç inceleme, 16. bölüm) açık kalan bulgular. Bu sürüm bunları düzeltmez; her biri ilgili maddeye güvenilmemesi gereken yeri söyler.
    - **Yüksek, iki aile de bildirdi; kullanıcının kararını bekler.** Eksik kayıt "karar yok" üretir (12. bölüm, 7. madde; 6. bölüm, 7. madde) ve eksikliği aday kendisi üretebilir. Kabuğu olan bir aday, kurala uygun ikinci bir istek başlatıp yanıt gelmeden süreci öldürebilir; kayıtta o isteğin yanıt alanları olmaz. İstemcinin seçebildiği bir ayarı (ör. hizmet katmanı) değiştirip sağlayıcının tur ekindekinden farklı bir değer bildirmesini de sağlayabilir; 6. bölümün 7. maddesi bu farkı peşinen "adayın işi değildir" sayar. İki yol da karşılaştırmayı "karar yok" yapar: kötü giden bir aday kendi karşılaştırmasını, görevdeki model de yerini alacak adayın karşılaştırmasını düşürebilir. "Ölçülen bir model turu geçersiz kılamaz" cümlesi (6. bölüm, 7. madde) bu yüzden bugün doğru değildir. Çalıştırıcı aynı oyunu deneme düzeyinde kapatır (kendi sürecini öldüren aday ikinci seferde başarısız sayılır) [M]; bu kural onu kayıt düzeyinde yeniden açar.
    - Orta. Aynı kuralın tanımsız bıraktıkları: şart istek başına mı, deneme başına mı okunur; servisin reddettiği isteğin yanıt alanları hiç oluşmaz, ama kural her isteğin alanlarını ister; 8. bölümün 1. maddesindeki ilk istekte gelen kullanım sınırı yanıtı bu alanları taşımayabilir; "kullanım sınırı yanıtı"nın kayıttaki ölçütü yazılı değil.
    - Orta. Kural bir denemede açık değilken kurala uymayan bir istek geçerse iki zıt sonuç yazılı: "karar yok" (12. bölüm, 7. madde, ikinci cümle) ve kural ihlali (aynı madde, son cümle; 6. bölüm, 7. madde). Hangisinin önce geldiği yazılı değil; kuralı açıp kapatan da yöneten oturumdur (G-4).
    - Orta, güvenlik. İzin listesi alan değerlerini, iç içe gövdeyi ve istek başlıklarını sınamaz (6. bölüm, 1. ve 7. maddeler; G-4). Sağlayıcı tarafı bir araç bu yollardan açılabiliyorsa 12. bölümün 9. maddesi "engellenmiş" sayabilir. Önerilen: liste yöntemi, makineyi, yolu, başlık adlarını ve değerlerini ve gövdeyi iç içe sınasın; bilinmeyen kapalı kalsın; tam uygulanamayan araç karara girmesin.
    - Orta. Maliyetin birimi (11. bölüm, 2. alt bölüm) aynı sağlayıcının farklı modellerinin token'larını aynı birim sayar; birim fiyatı yüksek bir model daha az token harcayarak "daha ucuz" görünebilir. README önce görev başına maliyeti kullanır; bu madde onu söylemeden gevşetir. Önerilen: token sayısı yalnızca aynı modelin iki satırı için; farklı modellerde fiyat tablosu.
    - Düşük. 11. bölümün 1. alt bölümündeki "iki aktarma adımı" eksiktir: doğrulayıcı kutusuna doğrulayıcı dosyalarının yüklenememesi de çalıştırıcıda kural ihlali sınıfına düşer [M] ve o ağaçta adayın hiçbir dosyası yoktur.
    - Düşük. Ret işaretini koyacak iki aile düzeni (8. açık madde) 10. maddedeki ön koşul listesinde yok; düzen kurulmadan "sistematik ret" kuralı uygulanamaz (11. bölüm, 1. alt bölüm).

## 16. Bu taslak neye dayanıyor

- `claude/models/README.md`: "Yeni bir model geldiğinde", "Ölçütler", "Kör puanlama", "Karar kuralı", "Görev seti bölümleri", "Tur", "Bilinen sınırlar".
- claude-setup `BACKLOG.md`: "Model değerlendirme yol haritası (9. madde)" ve adım notları (2026-12-24 kararları).
- 2026-12-23 güvenlik ölçümünün, ilk ölçülen koşudan önce yazılmış kural dosyası (özel alanda).
- 2026-12-24 ortak karar belgesi ve kullanıcının yöntem taslağı (özel alanda).
- `eval/results/2026-12-24-shadow-trial-terms.md`: gölge denemelerin şartları.
- Kullanıcının 2026-12-27 kararları ve aynı gün `gpt-6-astra`'ya yapılan üç salt okunur danışma (karşılaştırma kuralı, görev denetimi, yöneten oturuma güven). Danışılan model ölçülenlerdendir; önerileri [Ö] ya da, kullanıcı onayladıysa, [K 2026-12-27] etiketlidir.

- 2026-12-27 ağ geçidi denemesi (kaydı özel alanda). Bu taslağı yazan oturum yaptı; başka bir aile yeniden üretmedi. OpenShell 0.1.10 (sürücü `vm`), Claude Code 2.1.356, Codex 0.172.0. Kullanıcının onayladığı: yalnız kayıt tutan bir denetim servisinin ağ geçidine geçici olarak kaydedilmesi, elle açılan kutulara bağlanması, araç başına bir küçük istek; sonra, ayrı bir onayla, herkese açık setten bir düzeltme görevi (`fix-pagination`), araç başına bir kez. Onaylanan kapsamın ötesine geçildi: reddeden ikinci bir servis sürümü de çalıştırıldı, bir deneme kutusunun politikası iki kez canlı değiştirildi (biri servissiz bir politikayla), araç başına iki küçük istek sağlayıcıya ulaştı, Claude'da bir istek daha gönderilip servis tarafından reddedildi, ve ağ geçidi ilk kayıt denemesinde kısa süre açılamadı. Ret yalnızca Claude'da, "başka model" kuralıyla denendi. Kayıt sonra kaldırıldı. [D 2026-12-27] etiketli her cümle bu denemeye dayanır.

Sürüm 0.2 yazılırken hiçbir görev klasörü, rubrik, gizli kontrol ya da kör anahtar açılmadı ve hiçbir model ölçülmedi. Sürüm 0.3 için yukarıdaki denemede herkese açık bir görevin metni ve başlangıç kodu iki araca verildi; bu bir ölçüm değildir ve sonucu hiçbir karara girmez. Rubrik, gizli kontrol ya da kör anahtar açılmadı.

İnceleme: sürüm 0'ı zorunlu inceleyiciler (Codex genel ve güvenlik incelemesi) ile gölge deneme şartları gereği iki gözlem inceleyicisi okudu. Gözlem inceleyicileri bu sözleşmeyle ölçülecek modellerdendir. Sürüm 0.2'yi Codex genel incelemesi, Codex güvenlik incelemesi ve bir Claude doğruluk incelemesi okudu; genel incelemeyi yapan model ve Claude inceleyicisi de ölçülecek modellerdendir. Sürüm 0.3'ün ilk halini aynı üç inceleme okudu; açık kalan bulguları 15. bölümün 12. açık maddesindedir. O incelemeden sonra üç cümle yerinde daraltıldı (6. bölümün 7. maddesinde "arızada kapalı" ayarının gözlem etiketi ve eksiksizlik cümlesinin etiketi; bu bölümdeki deneme anlatımı) ve açık maddeler eklendi; bu son hal incelenmedi.
