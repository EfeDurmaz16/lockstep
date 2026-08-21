# Neden böyle karar verdik

2026-08-21. `DECISIONS.md` kısa kanundur. Bu dosya gerekçe, itiraz ve sınırdır.

Ölçülen generate gerçeği: `experiments/generation/REPORT.md` (lab 0.4). Teze karşı sav: `experiments/research/kill-thesis.md`. Kısa tez: `docs/product-thesis.md`.

Bu yazı bir satış broşürü değildir. Kararın neden o şekilde durduğunu, neden hâlâ SDK satmadığımızı, bir şirketin auditi neden kendi içinde yapabileceğini, bize güvenmek için neyin yeterli olmadığını, ikinci dilin neden kapalı olduğunu ve her sınırın nasıl açılacağını yazar.

## 1. Karar dosyası ne diyor

Tek cümle: **sadakat**. Üretilen her yüzey canlı HTTP ile ve birbirleriyle aynı işi yapar. TypeScript geçer, Python yalan söylerse ürün başarısızdır.

Satılan kapı: senin yayınladığın istemciyi senin HTTP’ine karşı çalıştıran **$5k audit**.

Kit komutu var. `lockstep generate` soğuk bir spec’ten sahip olunan klasörü yazar. Dört iddia referans sunucuda koşar. Bu, el yazması bir satıcı SDK’sını yendiğimiz anlamına gelmez. Kör panel 13 çiftin 11'inde satıcıyı seçer (MB 2/13). Linear ve Shopify resmi REST OpenAPI olmadığı için düştü. M3C 22/24 (30 operasyon veya daha küçük 24 spec), 18/23 (31–100 operasyon, 23 spec) ve 7/10 (100’ün üstü ilk 10 spec, deterministik örnek). Örnekte olmayan 41 spec var. $22k SOW bu klasörü ve bakım döngüsünü vaat eder, zevk zaferi vaat etmez.

Reddedilen bu evre: hosted control plane, hesap, fatura, dashboard, iniş sayfası için yeni dil, Harbor’ı müşteri logosu yapmak.

Döngü bir üründür, dört rakip ürün değil:

```text
OpenAPI → IR → generate → yayınlanmış istemci vs HTTP → predicted diff → observed diff → regenerate
```

Audit giriş. Generate altyapı. Verify otorite. Evolve tekrar satılacak şey.

## 2. Neden bu şekilde yazıldı

Karar “SDK üretmek istemiyoruz” diye yazılmadı. **SDK satarak var olamayız** diye yazıldı. Üç bağımsız sebep aynı kapıya çıktı.

### 2.1 Kategori kapandı, cümle dolu

Stainless yeni kaydı 2026-05-18 civarı kapadı. Anthropic aldı. Kalan ticari yer Speakeasy / Fern / liblab.

Speakeasy zaten SDK, CLI, MCP ve contract test satıyor. Fern dokuz dil ve test üretiyor. WorkOS, Stainless sonrası varsayılanı Speakeasy diye yazdı.

“TypeScript + MCP + harness” onların cümlesi. Aynı isim listesiyle $22k istemek, daha kötü bir SDK’yı daha pahalıya satmaktır.

Kaynak: `docs/research/competitors.md`, `experiments/research/kill-thesis.md`.

### 2.2 Üretilmiş istemciden nefret eski ve ödenmemiş

İnsanlar istemciden değil, derlenmeyen / dile benzemeyen / 80 tool döken çıktıdan nefret eder. OpenAPI Generator bu nefretin varsayılan nesnesidir. Speakeasy ve Fern bu boşluğu yıllardır satıyor.

Lockstep 0.4’te derlemeyi çözdü. Shape geçişi Stripe’ı `v1` çöplüğünden çıkardı. Bu, resmi Stripe istemcisinin yerini tutmaz. Pagination zevki, webhook verify, typed error, retry, idempotency, dil idiomi yok. Lab bunu “excellent SDK” diye yazmayı reddetti.

Alıcı generate istiyorsa Speakeasy alır. Alıcı “yayımladığım Python üç aydır TypeScript’in gerisinde, HTTP başka şey söylüyor” diyorsa henüz bir satıcı yok. O iş Lockstep.

Kaynak: `docs/research/pain.md`, `experiments/generation/REPORT.md`.

### 2.3 Kanıt yabancı bir sandbox değil

`docs/product-thesis.md` hâlâ diyor: bir gerçek şirket sandbox vermedi. Harbor referans ortam. Polar, Jikan, Whop dış doğrulama, müşteri değil.

70 kamuya açık SDK olayında bugünkü harness **%14 evet, %54 hayır**. Streaming, webhook, belgesiz path, çalıştırmadığımız dil, sadece tip yalanı görünmez.

Beş satıcı dilimi (Stripe, Polar, Cloudflare, Square, Adyen) referans sunucuda claim 1–4 geçer. M3C 22/24 (≤30 ops), 18/23 (31–100 ops) ve 7/10 (100-plus örnek). Orta bant hâlâ daha kötü. Kör panel hâlâ çoğu çiftte satıcıyı yollar (MB 2/13). “El yazması SDK’yı yendik” demek yalan olur. Satış cümlesi hâlâ kanıt. Yabancı bir müşteri sandbox’ında yayınlanmış istemci yeşili ayrı kapıdır.

Sıra duruyor: önce audit, yayınlanmış istemci dürüst kırmızı veya yeşil, sonra kit klasörü. Kit önce, audit sonra değil.

### 2.4 Audit danışmanlığına da çökme

Dosya iki yasağı birden koyar: “başka bir SDK üreteci olma” ve “şirketi $5k audite indirgeme.”

Audit tek başına bir stüdyo bitirir. Tekrarlanmayan rapor, retainer yok, evolve yok. Üç gerçek auditten sonra yalnızca **üç kez tekrarlanan** adım ürünleşir. O zaman $22k konuşulur.

## 3. “Auditi şirket kendi içinde de yapabilir”

Evet. Yapabilir. Çoğu yapmıyor. Yapan da çoğu zaman yanlış şeyi ölçüyor.

### 3.1 İçeride zaten var sandıkları şey

| Onların elinde | Ne ölçer | Ne ölçmez |
| --- | --- | --- |
| OpenAPI + Schemathesis / Dredd / Portman | HTTP, spec’e uyar mı | Yayınlanmış `stripe` / `octokit` / `httpx` istemcisi aynı isteği mi atıyor |
| oasdiff / Bump | İki spec farkı | Hangi SDK metodu, hangi CLI fiili, hangi senaryo kırılır |
| SDK birim testi | Mock veya kendi fixture | Canlı HTTP gövdesi, path, auth, envelope |
| “TypeScript yeşil” CI | O dilin mutluluğu | Python’un üç ay geride `email: null` dönmesi |

Stripe bile, kendi yazdığı 2026-06-15 yazısında, API değişince SDK / CLI / referans / changelog’u kilitte tutmayı “significant challenge” diyor. İçeride yapabilecek olanlar da dağılıyor.

### 3.2 Neden dağılır

Spec’i yazan ekip ile istemciyi yayınlayan ekip ayrıdır. HTTP’yi işleten ekip üçüncüdür. Her biri kendi yeşiline bakar.

İç audit taraflıdır. İstemciyi yazan kişi “bu envelope kasıtlı” der. Karşılaştırma kuralı yoksa her fark ya gürültü ya din olur.

Lockstep’in burada sattığı şey “biz sizin API’nizi sizden iyi biliriz” değil. Sattığı şey:

1. Yayınlanmış istemciyi gerçekten çalıştırmak (çalışmayan istemci de finding).
2. Aynı senaryoyu HTTP ile yan yana koymak.
3. Gürültüyü elemek: query sırası değil, path encoding evet; envelope unwrap isimlendirilir, gizlenmez.
4. Auth’u spec’in dediği yerden göndermek (Bearer’a yığmamak).
5. Spec PR’sinde kırılan yüzeyi isimlendirmek (`diff` / `diff --observe`).

Oracle onların API’si. Güven “Lockstep’e inan” değil. Güven “işte istek, işte 410, işte resmi istemcinin vurduğu `/v3`.”

Jikan bunu dışarıda gösterdi: `jikanpy` 4.3.2 `/v3/anime/1` (410), canlı HTTP `/v4` (200). Bunu bir iç birim testi çoğu zaman mock’lar.

### 3.3 Neden bize güvenecek bir sebep zayıf hissediliyor

Çünkü **henüz zayıf.** Bunu gizleme.

| Güven üretir | Bugün var mı |
| --- | --- |
| Yabancı sandbox, yeşil veya dürüst kırmızı klasör | Yok. Harbor kendi spec’imiz |
| Tekrarlanabilir `pnpm lockstep audit` | Var. Polar/Jikan/Whop dış doğrulama |
| Kamuya açık miss oranı | Var. %14. Bunu saklamıyoruz |
| Müşteri logosu | Yok. Uydurulmayacak |
| Speakeasy’den bağımsız bir kategori cümlesi | Var. Onlar generate satıyor |

İlk audit’in ucuz olabilmesinin sebebi bu. $5k, “bize güven” fiyatı değil. “Kendi HTTP’inizde bir klasör üret, beğenmezsen kit yok” fiyatı. Analog. Teslimat henüz ölçülmedi.

Bize güvenmek için büyük sebep, vaat değil, **onların ağında oluşan kanıt** olacak. O kanıt yokken itiraz doğru.

### 3.4 İçeride yapsalar Lockstep ölür mü

Ölmez, dönüşür. Harness jenerik kalır. Üç audit sonra tekrarlanan adımlar CLI’ye gömülür. Retainer, spec her değişince `diff --observe` çalışsın diye vardır.

İçeride tam olarak bunu kuran takım Speakeasy almaz, bizi de almaz. O takım Stripe ölçeğidir. Wedge o ölçek değil: bir veya iki resmi istemci yayınlayan, testin HTTP olmadığını yeni fark eden takım.

## 4. Generate bu kadar işten sonra neden hâlâ “satılmıyor”

İki ayrı cümle karışıyor.

**Mümkün mü?** Evet. `lockstep generate` kit klasörünü yazar. M3 98/98/98 derleme. M3C 22/24 (≤30), 18/23 (31–100) ve 7/10 (100-plus örnek). MCP `search` + `execute`.

**Satılır mı, Speakeasy yerine resmi istemci olarak mı?** Hayır. “Bunu yayınla, resmi istemcin bu olsun” demiyoruz.

### 4.1 Derlemek ürün değil

0.3 lab’ı bunu kanıtladı: Stripe derleniyordu ve utandırıyordu. 0.4 kaynak ağacını düzeltti. İlk örnek hâlâ `client.accounts.GetV2CoreAccounts()`. Discriminator yok. GitHub spec `securitySchemes` yoksa `auth: none`. n8n ve Mailchimp 0 operasyon.

Alıcı resmi Stripe’ı bırakıp bunu yayınlamaz. Alıcı Speakeasy’ye bunu tercih etmez. Alıcı küçük bir iç API’de Harbor kadar temiz bir yüzey görür. O yüzey audit ve check içindir, mağaza vitrini için değil.

### 4.2 Generate altyapıdır çünkü verify generate’siz kördür

Yayınlanmış istemciyi çalıştırmak için adapter gerekir. Generate, aynı IR’den bir ikiz üretir. İkiz varsayılan kıyas değildir (`includeGenerated: false`). İkiz, “HTTP doğru, senin istemcin yanlış” demek için referans olur. Veya müşteri isterse ikinci dil taslağı olur.

Generate olmasa `check` yok, `regenerate` yok, `diff` yüzey listesi boş. Bu yüzden generate durdu. Bu yüzden generate vitrin değil.

### 4.3 Ne çözülürse satılır hale gelir

Sıra. Kit klasörü yazılır. “El yazması SDK’yı yendik” cümlesi hâlâ kapalı.

| Eksik | Neden satışı keser | Nasıl çözülür |
| --- | --- | --- |
| Fiil = raw operationId | Geliştirici `customers.list` arar | Path’ten kind + ayırt edici ad. Overlay `lockstep.yaml` |
| Discriminator yok | Webhook / union yalan | IR’de `oneOf` + discriminator. Lab 3’ten 4’e çıkar |
| Split / remote `$ref` | Mailchimp, n8n, Square | Yerel ağaç. Remote URL hâlâ güvenlik sınırı |
| Spec’te auth yok | GitHub `none` | Overlay veya canlı 401’den scheme |
| Agent işi ölçülmedi | MCP 4 = iki tool var | 10 canlı görev, model bakeoff |
| Yabancı yeşil suite | $22k yalan olur | Bir sandbox, yayınlanmış istemci, `audit` yeşil veya dürüst kırmızı |
| Speakeasy ile aynı cümle | Kategori savaşı kaybedilir | Satış cümlesi generate kalmaz. Verify + evolve kalır |

Son satır kritik. Generate mükemmel olsa bile **ürün cümlesi generate olmamalı.** Mükemmel generate Speakeasy’nin evinde oynar.

## 5. Neden ikinci dil yok

Yasak “Go çirkin” diye konmadı. **Çalıştırmadığımız dil yalan söyleyebilir ve biz göremeyiz.**

### 5.1 Dil eklemek ne demek

IR’den string basmak ucuz. Lockstep’te dil demek:

- O dilde istemci üret
- O dilde çalıştır (harness)
- Wire’ı kaydet (httpx, requests, urllib… Go’da net/http)
- Gövdeyi HTTP ile karşılaştır (Pydantic dump, extra field)
- Adapter: resmi paket `kwargs` mı, method mu
- Check / audit / CI yolu

Go bugün üretilir, çalıştırılmaz. Landing page’de “üç dil” yazmak yalan olur.

### 5.2 Neden TS + Python dondu

Audit’in çoğunda yayınlanmış istemci bu iki dilde. Polar TS, Jikan Python, Whop ikisi. İkinci dil $42k kitin parçası olarak fiyatlandı. Müşteri istemeden inşa etmek, iniş sayfası için dil eklemektir. Dosya bunu yasaklıyor.

Java / Ruby / Kotlin / Swift, bir ödeyen takım o resmi istemciyi doğrulatana kadar kapalı. Speakeasy burada 9 dil satıyor. Onlarla dil sayısı yarışı yok.

### 5.3 Ne zaman açılır

Bir müşteri “şu Go paketini HTTP’ye vur” der ve öder. O zaman Go execution yazılır. Lab Go’yu skorlamaya başlar. Üçüncü dil yok.

### 5.4 Neden Python sync önce

K5 sync önce geldi. K13 her iki istemciyi de yazdı: sync `urllib` varsayılan import, async `httpx`. İkisi aynı tipleri paylaşır. `lockstep check` ikisini de HTTP’ye vurur.

Gerekçe: ikinci istemciyi çalıştırmadan üretmek PY-02 yalanıdır. Agent runtime’lar çoğunlukla async.

## 6. Sınır haritası

Ne kısıtlıyor, ne yalan, ne açılır.

```text
                    ┌─────────────┐
                    │  OpenAPI    │  eksik, yalan, split, remote $ref
                    └──────┬──────┘
                           │ parse
                    ┌──────▼──────┐
                    │     IR      │  discriminator, auth, pagination zayıf
                    └──────┬──────┘
              ┌────────────┼────────────┐
              ▼            ▼            ▼
         generate      adapter      impact
         (şekil)    (yayınlanmış)  (predicted)
              │            │            │
              └────────────┼────────────┘
                           ▼
                    HTTP oracle
                    (canlı, mock yok)
                           │
              ┌────────────┼────────────┐
              ▼            ▼            ▼
           check        audit         observe
        (üretilen)  (yayınlanan)   (kırıldı mı)
```

| Sınır | Tür | Bugün | Çözüm | Çözüm değil |
| --- | --- | --- | --- | --- |
| Speakeasy aynı cümle | pazar | Onlar generate satıyor | Audit + observed impact | Daha çok dil, daha parlak README |
| Yabancı sandbox yok | kanıt | Harbor / Polar / Jikan / Whop | Bir takım, bir token, bir klasör | 200 spec daha lab’a |
| Harness %14 | kapsam | Stream, webhook, belgesiz path | Adapter + yayınlanmış istemci; miss listesi açık | Miss’i gizlemek |
| Generate şekli | derleyici | Fiil, discriminator, overlay | Shape + IR + `lockstep.yaml` | Tree-sitter, generate sonrası LLM rename |
| Auth yalan spec | girdi | GitHub `none` | Overlay; 401’den scheme | Her token’ı Bearer yapmak |
| Remote `$ref` | güvenlik | Bilerek fetch yok | Müşteri ağacı diskte | Kör URL takibi |
| MCP isolate | güvenlik | `node:vm`, 4s | Yerel generate. Hosted yok | Workers klonu, 16. tool |
| İkinci dil | kapasite | TS+Py çalışır, Go basılır | Ödeyen çağıran | Landing page |
| İç audit yeter | satış | İtiraz doğru, kanıt yok | Onların HTTP’inde klasör | “Bize güven” copy |
| $22k erken | fiyat | Analogue, teslimat ölçülmedi | Üç tekrarlanan adım | Broşürdeki kit |

## 7. İtirazlar, düz cevap

**“O zaman neden generate’e bu kadar zaman harcadık?”**

Verify’nin malzemesi olduğu için. 0.4 olmasa Stripe/CLI/MCP utanç olarak dururdu. Audit’te “isterseniz ikiz de üretiriz” utandırmasın diye şekil düzeltildi. Bu, ikizi satmak değildir.

**“Audit commoditized, Schemathesis bedava.”**

Schemathesis spec’e HTTP vurur. Lockstep senin **yayınladığın paketi** vurur. Jikan `/v3` vs `/v4` Schemathesis’te görünmez, çünkü spec zaten `/v4` der.

**“Neden $5k? İçeride bir mühendis iki haftada yazar.”**

Yazar. Yazmıyor. Yazsa bile karşılaştırma kuralları (path encoding, envelope, auth scheme, çalışmayan istemci) bir kerelik script olur. $5k, o scriptin ve raporun bir kez, senin API’nde, token’ın bizde dosyaya düşmeden üretilmesidir. Beğenilmezse kit yok.

**“Neden bize güvensinler?”**

Bugün güvenmesinler. İlk iş token’ı `LOCKSTEP_TOKEN` ile onların sandbox’ında çalıştırmak. Rapor onların isteğini gösterir. Logo uydurulmaz. %14 miss görünür.

**“Generate yeterince iyi olunca Speakeasy oluruz.”**

O kapı bilinçli kapalı. Generate yeterince iyi olunca **daha iyi altyapı** oluruz. Satış cümlesi değişmez. Değişirse kill thesis kazanır.

**“İkinci dil olmayınca ciddi durmayız.”**

Ciddi durmak, çalıştırdığımız iki dilde yalanı yakalamaktır. Üçüncü dilde sessiz yalan, ciddi değil.

**“Hosted plane lazım.”**

Gram orada oturuyor. Hesap ve fatura bu evrede tezi yeniden açar. Red.

## 8. Ne olursa karar değişir

Karar dondurulmuş dogma değil. Kapı yazılı.

| Karar | Açılır eğer | Açılmaz eğer |
| --- | --- | --- |
| $22k kit sat | Bir yabancı suite yeşil veya dürüst kırmızı, müşteri remediation + CI istiyor | Lab 5 oranı yükseldi diye |
| Generate’i vitrin yap | Üç müşteri ikizi yayınladı ve resmi istemciden şikayet etmedi | Stripe 219 kaynak oldu diye |
| Yeni dil | Ödeyen takım o resmi paketi doğrulatıyor | Rakip 9 dil sayıyor |
| Remote `$ref` fetch | Müşteri ağacı ve allowlist | “Mailchimp 0 ops kötü duruyor” |
| Hosted API | İkinci gerçek çağıran | Tek demo hesabı |
| Audit’i bırak | Üç kez tekrarlanan adım ürüne gömüldü, kimse audit demiyor | İlk müşteri zor geldi diye |

## 9. Önümüzdeki somut sıra

Karar dosyasıyla çelişmeyen sıra. Hepsi bu yazıdaki sınırdan geliyor.

1. Bir yabancı sandbox. Audit klasörü. Logo yok, kanıt var.
2. Fiil üretimi. `customers.list`. Utanç eşiğini düşür.
3. Discriminator. IR 3 kalanlarını kapat.
4. Müşteri spec sınıfı: overlay, split ağaç, yalan auth.
5. İkinci ve üçüncü audit. Yalnızca tekrarlananı kit yap.
6. Agent bakeoff ancak biri agent işi istediyse.

200 spec daha, Rust, Java, dashboard: sınır açılmaz, dikkat dağılır.

## 10. Tek paragraf

Karar dosyası korkak olduğu için değil, **Speakeasy evinde kaybedeceğimiz ve henüz kimsenin HTTP’sinde kanıtımız olmadığı** için öyle. Generate mümkün. Satılmıyor. Audit mümkün. Güven henüz yok; güven onların isteğinin yanında duran 410 ile doğar. İkinci dil yok çünkü çalıştırmadığımız dil yalanını öderiz. Çözüm daha çok yüzey değil. Bir takım, bir token, bir klasör, sonra yalnızca üç kez tekrarlanan adım.
