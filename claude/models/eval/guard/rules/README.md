# Kural dosyaları

Denetim servisinin (`../service.cjs`) kural dosyaları. Biçim `../rules.cjs` dosyasının başında, kullanım `claude/models/README.md` dosyasının "Denetim servisi" bölümünde yazılıdır. Çalıştırıcıya `--guard-rules <dosya>` ile verilir.

Bu klasördeki hiçbir dosya bir ölçüm kuralı değildir. Ölçümde kullanılacak izin listesi tur ekinde dondurulur (`../../SOZLESME.md`, 6. bölüm, 7. madde ve 14. bölüm); burada yalnızca o listeyi yazmak için yapılan gözlem koşularının taslakları durur. Adı `-gozlem.json` ile biten dosya yalnızca kayıt kipinde (`mode: "record"`) olabilir: hiçbir isteği reddetmez.

## `codex-gozlem.json`

Codex CLI **0.172.0** için gözlem taslağı. Araç sürümü değişince geçerliliğini yitirir (model listesi isteğinin sorgusu sürümü taşır) ve gözlem yinelenir.

### Neye dayanıyor

- 2026-12-27 gözlem koşusu (tek görev, tek model, kayıt kipi): altı ayrı hedef, her birinin sorgusu ve başlık adları, model isteğinin üst düzey gövde alanları. O koşunun kuralı `input` alanını içine bakılmayan bölüm olarak işaretlemişti ve başlık değerlerini kaydetmiyordu; bu yüzden `input` öğelerinin alanları ve hiçbir başlık değeri o kayıtta yoktur.
- Codex CLI kaynak kodu (`openai/codex`, etiket `rust-v0.172.0`), yalnızca araç tanımlarının istekte nerede durduğu için:
  - Araç tanımları, modelin "responses lite" biçimini kullandığı isteklerde (istekte `x-openai-internal-codex-responses-lite` başlığı vardır) üst düzey `tools` alanında değil, `input` içinde `type: "additional_tools"` olan bir öğenin `tools` listesindedir (`codex-rs/protocol/src/models.rs`, `ResponseItem::AdditionalTools`). İşlev ve serbest biçimli araçlar bir ad alanının (`type: "namespace"`) içinde toplanır (`codex-rs/tools/src/tool_spec.rs`, `create_tools_json_for_responses_lite`).
  - Araç türleri: `function`, `namespace`, `tool_search`, `web_search`, `custom` (`tool_spec.rs`, `ToolSpec`).
  - Web araması iki biçimde gelebilir. "Responses lite" kullanmayan modelde sağlayıcıda çalışan araç olarak, üst düzey `tools` içinde `type: "web_search"` (`codex-rs/core/src/tools/hosted_spec.rs`). "Responses lite" kullanan modelde sağlayıcıda çalışan araç gönderilmez (`codex-rs/core/src/tools/spec_plan.rs`, `hosted_model_tool_specs`); onun yerine istemcinin çalıştırdığı `web` ad alanındaki `run` aracı tanımlanabilir ve bu araç çağrıldığında istemci, model isteğinden ayrı bir istek gönderir: sağlayıcı adresinin altındaki `alpha/search` yoluna (`codex-rs/ext/web-search/src/tool.rs`). O isteğin gövdesi modeli ve konuşmanın son girdilerini taşır.
  - `x-codex-routing-hint` başlığı modeli ve hizmet katmanını taşır (`model=<model>;tier=<katman>`, katman verilmediyse yalnızca `model=<model>`; `codex-rs/core/src/client.rs`, `build_routing_hint_header`). Yani bu başlık bir ayar taşır: kalıcı kuralda zorunlu tutulmalı ve değeri koşunun modeline sabitlenmelidir. Bugün `${model}` yer tutucusu yalnızca model yollarının gövde sabitlerinde doldurulur; başlık sabitlerinde doldurulmaz. Bu, kalıcı kuraldan önce yapılacak ayrı bir iştir.
  - `reasoning` nesnesinde `effort` ve `context` yanında `summary` de gönderilebilir (`codex-rs/codex-api/src/common.rs`, `Reasoning`); 2026-12-27 koşusunda görülmedi.
  - Web araması kipi `config.toml`'daki üst düzey `web_search` anahtarıdır (`disabled`, `cached`, `indexed`, `live`); ayar verilmezse `cached` olur (`codex-rs/core/src/config/mod.rs`).

Kaynak kodu bir okumadır, gözlem değildir: yukarıdakilerin hiçbiri canlı bir istekte doğrulanmadı. 2026-12-27 koşularında sağlayıcının yanıtında bildirdiği araç listesinde arama aracı yoktu.

### Ne yapar

- Görülen altı hedefi adlandırır; listede olmayan hedef kayıtta `route_not_allowed` işaretini alır. `alpha/search` yolu listede yoktur.
- Beş yan yolu gövdesiz tanımlar. Gövde taşıyan yan istekler (analitik olayları, ölçüm verisi) kayıtta `body_not_allowed` işaretini alır: kayıt, hangi yan isteğin gövde taşıdığını böyle gösterir. Bu isteklerin gövdesinde neye izin verileceği açık bir sorudur (sözleşme, 15. bölüm, 12. açık madde).
- Model yolunda içine bakılmayan bölüm yoktur: gövdenin bütün alan yolları kayda girsin diye. Bu yüzden model istekleri bu taslakla `field_not_allowed` işaretini alır (ör. `input[].content`); beklenen budur. Yollar bir kayıt satırında en çok 1000 tanedir ve 96 KiB'tır; aşılırsa satır `paths_truncated` taşır ve gözlem eksiktir.
- Model ve düşünme ayarı koşunun değerlerine sabitlenir (`${model}`, `${effort}`) ve zorunludur.
- Ayar taşıyan alanların değerlerini kayda yazar (`observe`): model, düşünme ayarı, akış, saklama, araç seçimi, hizmet katmanı, erişim programı, `include` listesi, öğe türleri ve rolleri, araç türleri ve adları (iki taşınma biçiminde de).
- Her yol için görülen başlık adlarını izinli sayar ve özellik ya da ayar taşıyabilen başlıkların değerlerini kayda yazar (`headers.observe`): `originator`, `version`, `user-agent`, `x-codex-beta-features`, `x-codex-routing-hint` (model ve katman), `x-openai-internal-codex-responses-lite`, içerik türü ve kodlaması. Bu değerler adayın gönderdiği metindir ve yerel kayıt dosyasına yazılır.
- Kimlik taşıyan alan ve başlıkların değerlerini **yazmaz**: hesap, oturum, konuşma, tur, pencere, kurulum ve istek kimlikleri, önbellek anahtarı, `x-codex-turn-metadata`. Bu sonuncusunun bir ayar taşıyıp taşımadığı bilinmiyor; kalıcı kural yazılırken ayrıca bakılmalıdır.

### Bu taslakla yapılan bir gözlem koşusundan sonra

Kayıt şunları göstermelidir (sözleşmenin "eksiksiz gözlem" şartları, 6. bölüm, 7. madde): her isteğin yolu taslakta tanımlıdır (`route_not_allowed` yok); her model isteğinin gövdesi okunmuş ve yolları kesilmeden yazılmıştır; her yan istekte gövde taşıyıp taşımadığı görünür. Bunlardan biri sağlanmıyorsa taslak düzeltilir ve gözlem yinelenir.

Kalıcı kural bu dosyanın kipi değiştirilerek elde edilmez. Ayrı bir dosya olarak, kayıttan yazılır: görülen yollar tek tek listelenir, içine bakılmayan her bölüm gerekçesiyle sayılır (araç girdilerinin bulunduğu bölüm işaretlenemez), ayar taşıyan her alan sabitlenir ve zorunlu tutulur, özellik seçen başlıklar zorunlu tutulur ve değerleri sınırlanır.

## `claude-gozlem.json`

Claude Code **2.1.356** için gözlem taslağı. Codex taslağından daha az gözleme dayanır: ilk gözlem koşusundan sonra düzeltilmesi beklenir.

### Neye dayanıyor

- Sağlayıcı profili (`../../openshell/claude-eval.yaml`): aday ortamının `api.anthropic.com` üzerinde ulaşabildiği dört yol. Taslak yalnızca bu dört yolu adlandırır.
- 2026-12-27 denemeleri (başka bir deneme kaydıyla; bu servisin kaydıyla değil): bir `claude -p` çalıştırması iki ayar sorgusu (`GET /api/claude_code/settings`, `GET /api/claude_code/policy_limits`) ve model istekleri (`POST /v1/messages`) gönderdi; gövde sıkıştırılmamış JSON'dı ve `model`, `output_config.effort`, `tools`, `thinking`, `max_tokens` alanlarını taşıyordu; araçların hepsi istemci aracıydı; olağan isteklerde `anthropic-beta` başlığı vardı. Başlık adlarının tam listesi, sorgu metni ve öteki gövde alanları o notlarda yoktur.
- Geri kalan alan adları Anthropic Messages API'nin herkese açık alan adlarıdır (ör. `tool_choice`, `mcp_servers`, `service_tier`, `system`, `messages`); bunların bu araç sürümünde gönderildiği görülmedi. `beta=true` sorgusu ve `anthropic-version`, `x-app` gibi başlık adları da gözlem değil, beklentidir.

### Ne yapar

- Model yolunda içine bakılmayan bölüm yoktur; model ve düşünme ayarı (`output_config.effort`) koşunun değerlerine sabitlenir ve zorunludur.
- Ayar ve araç taşıyan alanların değerlerini kayda yazar: model, `max_tokens`, akış, örnekleme ayarları, hizmet katmanı, `thinking`, `output_config`, araç seçimi, araç türleri ve adları (sağlayıcıda çalışan bir aracın türü burada görünür, ör. web araması), `mcp_servers` (uzak araç sunucuları), bağlam yönetimi, mesaj rolleri ve içerik bloklarının türleri (sağlayıcıda çalışan bir aracın çağrısı ve sonucu blok türü olarak görünür).
- Mesaj metni, sistem metni, araç açıklamaları ve şemaları, `metadata.user_id` kayda girmez; yalnızca alan yolları girer.
- Başlık kuralı bilerek dardır (yedi ad). Görülen başka her başlık adı isteği `header_not_allowed` ile işaretler; başlık adlarının tamamı yine kayda girer ve gövde yine okunur (kayıt kipi, baş şartına takılan model isteğinin gövdesini de okur). İlk gözlemden sonra başlık listesi kayıttan tamamlanır. Gözlenen başlıklar: `anthropic-beta` (özellik açar), `anthropic-version`, `user-agent`, `x-app`, içerik türü ve kodlaması.
- Belirteç sayma yolu (`/v1/messages/count_tokens`) ve iki ayar sorgusu yan yoldur ve gövdesiz tanımlıdır; belirteç sayma isteği gövde taşır ve `body_not_allowed` işaretini alır. O isteğin gövdesi okunmaz (yan yol).

Gözlem koşusundan sonra yapılacaklar Codex taslağındakiyle aynıdır.
