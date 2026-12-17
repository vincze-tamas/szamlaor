# Számlaőr
Gmail-alapú, saját fiókban futó fizetésihatáridő-figyelő közüzemi számlákhoz és előfizetésekhez. Önálló prototípus; a tesztpéldák mesterséges adatokkal készültek.

## Gemini PDF-feldolgozás (0.4)
A `Gemini 3.5 Flash-Lite` alapértelmezésben közvetlenül az eredeti PDF-et olvassa, Google Dokumentummá alakítás nélkül. A modell a nyomtatott címkéket és értékeket strukturált JSON-ban adja vissza; a kód ellenőrzi a választ, és saját szabályai szerint képez belőle bizonylattípust, azonosítót, összeget és pénznemet. A hibás, félbehagyott vagy ellentmondó eredmény nem lesz automatikusan fizetendő tétel. A modell nem kap böngészési vagy fizetési eszközt.

**Projektbeállítások → Szkripttulajdonságok → Szkripttulajdonság hozzáadása:**
- Név: `GEMINI_API_KEY`; érték: a saját Gemini API-kulcsod. Ne tedd forráskódba, naplóba, képernyőképre, chatbe vagy GitHubra. Állítsd a kulcsot csak a Gemini API használatára, és csak megbízható szerkesztőnek adj projekt-hozzáférést.
- Opcionális `GEMINI_MODEL` beállítás: csak olyan Gemini-modellre cseréld, amely PDF-bemenetet és strukturált JSON-választ egyaránt támogat.

1. Futtasd a `testGeminiConnection` függvényt: ellenőrzi a kulcsot és a modell elérését. PDF-et nem küld és a Gmailt sem olvassa.
2. Ha a modell elérhető, a `previewPdfIngestion` legfeljebb 12 friss PDF-es Gmail-találatot vizsgál. **Az eredeti PDF-ek a Gemini API-hoz kerülnek**, ezért ez API-használatot és esetleges költséget jelent. Valódi számlához olyan Google Cloud projektet használj, amelyen a szervezeted adatkezelési követelményeinek megfelelő szolgáltatás és számlázás van beállítva. Lásd a [Gemini API feltételeit](https://ai.google.dev/gemini-api/terms).
3. A PDF-próba sem a táblázatot, sem az értesítéseket nem módosítja. A `decoder: gemini-pdf-v1` az új útvonalat azonosítja. A `pdfFindings` csak előre rögzített hibakódokat és darabszámokat tartalmaz. Kulcs és teljes számlaszöveg nem kerül a naplóba.

## Mi működik a pilotban?
- Az elmúlt 14 napban érkezett Gmail-levelek között automatikusan keres magyar és angol számlajelzésekre a tárgyban, csatolmány nevében és levélszövegben. A találatokat tovább szűri: például a fizetési visszaigazolás és a kibocsátó regisztrációjának törlése nem új számla. Nem kell címkézni és Gmail-szűrőt létrehozni. Nem jelöl olvasottnak, nem archivál és nem töröl levelet.
- A felismert összeget, pénznemet, határidőt, azonosítót, típust és az eredeti levél linkjét egy saját Google Táblázatba írja. Az eredeti PDF a levélben marad, nincs külön, állandó másolat.
- A legfeljebb 2 MiB-os PDF-eket a Gemini közvetlenül kapja meg. A kód nem hoz létre átmeneti Google Dokumentumot. Jelszóvédett, többfájlos, linkes vagy nem olvasható esetben emberi ellenőrzés szükséges. A script nem nyit meg e-mailben kapott linket.
- Nem hoz létre második automatikus fizetési felszólítást, ha a PDF lenyomata vagy a feladó és a számlaszám ismétlődést jelez. A másolat ellenőrizendőként jelenik meg. A díjbekérő külön típus, nem könyvelt számla. A csoportos beszedésre, automatikus terhelésre, fizetésre és jóváírásra utaló levelek szintén kézi ellenőrzésre kerülnek.
- A napi összesítő a tulajdonosnak szól: lejárt, aznap esedékes, három napon belül esedékes és ellenőrizendő tételek. Nincs bankkapcsolat és nincs automatikus fizetett státusz. A `FIZETVE` és a `NEM_FIZETENDŐ` státuszt a felhasználó állítja be.

## Telepítés a saját Google-fiókodban
1. Válassz egy Google-fiókot. Közüzemi próbához a személyes fiók a jobb, ha arra érkeznek a közüzemi számláid. Nem kell kiválogatnod vagy megjelölnöd a leveleket.
2. Hozz létre egy önálló Google Apps Script projektet a [script.google.com](https://script.google.com/) oldalon. Hozz létre három szkriptfájlt `Core`, `InvoicePdf` és `Main` néven, és másold be a megfelelő `src/` fájlok tartalmát. A projektbeállításokban jelenítsd meg az `appsscript.json` manifestet, majd másold be a repóból. Ha saját Google Cloud projektet használsz, engedélyezd benne a Gmail API-t is, és konfiguráld a Gemini API projektjét. A manifest a nyers Gmail REST-válasz olvasásához UrlFetch-engedélyt kér; a kód ezt csak a fix Google Gmail és Gemini API végpontokra használja, letiltott átirányítással. A Gmail-hozzáférés továbbra is csak olvasási.
3. Futtasd a `setupSzamlaor` függvényt és nézd át a kért engedélyeket. A futási naplóban megkapod a létrehozott táblázat linkjét. Ellenőrizd, hogy valóban a választott Gmail-fiók van megnyitva.
4. A PDF-elemzéshez állítsd be a `GEMINI_API_KEY`-t a fentiek szerint. Ha nem akarod a számla-PDF-eket a Gemininek továbbítani, a `disablePdfOcr` kikapcsolja ezt a lépést. Az `enablePdfOcr` visszakapcsolja. A korábban importált sorokat a program nem olvassa újra automatikusan, nehogy felülírja a kézi állapotot.
5. Futtasd a `previewSzamlaor` műveletet. Ez a saját teszttáblába ír, de nem küld e-mailt. Az összeget és a határidőt vesd össze pár ismert, friss számláddal. Az első 14 napban talált régi tételek egy része már rendezett lehet: a napi jelzés bekapcsolása előtt ezt nézd át. A második futás nem duplázhatja ugyanazt a levelet.
6. Ha rendben a minta, futtasd az `enableSzamlaor` műveletet. Ez naponta egyszer, budapesti idő szerint a 8 órai sávban futtatja a figyelőt. A `dailySzamlaor` kézi futtatása is küldhet összesítőt, ezért csak próbajelzéshez használd. A `disableSzamlaor` leállítja a napi futást. A második fiókhoz külön projektet hozz létre ugyanebből a forrásból.

## Formázott e-mail és zöld számlasorok
- A napi összesítőben a sor színe és felirata jelzi az állapotot. A számla megnevezése a `Számlák` munkalap megfelelő sorát nyitja meg; a sima szöveges levélben soronként szerepel a link. A rendezett tételek nem jelennek meg az emlékeztetőben.
- A `FIZETVE` és a `NEM_FIZETENDŐ` tételek teljes sora világoszöldre vált. Ha módosítod a státuszt, a szín rögtön követi. A `setupSzamlaor` a meglévő táblázatra is felteszi a szabályt, számlaimport és levélküldés nélkül. A napi futás szükség esetén szintén telepíti a szabályt. Nem kell hozzá új jogosultság vagy új időzítő.
- A Sheets-link a küldéskori sorra mutat. Régi levélből ne hagyatkozz a sorlinkre, ha azóta fizikailag átrendezted a táblázatot, vagy a sor fölé beszúrtál vagy onnan töröltél: ellenőrizd a tárgyat és a számlaszámot. Nézethez a forrássorokat nem mozgató szűrőnézetet használd.
- Meglévő Gemini-alapú telepítésnél ehhez a változáshoz elég lecserélni a `Main.gs` tartalmát a friss `src/Main.js` fájlra. A `setupSzamlaor` futtatásával a zöld jelölés a következő napi futás előtt is bekapcsolható.

## Ha a próba hibákat jelez
Ha a futásban `failed` nem nulla, nézd meg az `errors` mezőt. Az szakaszonként és hibakódonként összesít (például `GMAIL_GET:PERMISSION`, `MESSAGE_DECODE:DECODE`, `SHEET_WRITE:SHEET_RULE` vagy `GMAIL_LIST:TEMPORARY`). A `partial: false` csak azt jelenti, hogy a futás nem állt meg a feldolgozási korlátnál, nem azt, hogy minden sikerült. Hibajelentéshez az `errors` mező elegendő; a futás a levéltartalmat, a szolgáltató nyers hibaüzenetét és a számlaadatokat nem írja a naplóba. A napi emlékeztetést akkor kapcsold be, ha a próba eredménye megfelel a mintaszámláknak.

## Adat és határok
A Google hozzájárulásban kért Gmail-jog olvasási, fiókszintű; a script számlajelzésekre és a legutóbbi 14 napra szűkít. A táblázat szintén fiókjogot kér, a kód csak a saját maga létrehozta táblát használja. A Gemini az eredeti PDF-et inline kapja meg, és nem kap Gmail-jogot vagy táblázathozzáférést. Értesítést csak a futtató Gmail-fiók saját címére küld. Nem kér banki hozzáférést vagy jelszót. A Gemini-kulcs a projekt szkripttulajdonságaiban marad. A szolgáltató neve és egy PDF egyezése nem fizetési bizonyíték. Fizetés előtt a számlát a megszokott szolgáltatói felületen ellenőrizd.

A felismerés magyar és angol címkékből, néhány dátum- és összegformátumból dolgozik. Ha nincs biztos találat, nem találja ki. A keresőmintákon kívüli, régebbi és nem Gmailen érkező számlákat nem biztos, hogy észreveszi. A rendezett állapotot nem következteti ki e-mailből. A nyitott sorok a keresési ablak lejárta után is emlékeztethetők. Ha sok tétel gyűlik össze vagy egy import hibázik, az összesítő figyelmeztet; a következő futás a már beírt leveleket átugorja. Előfizetés tervezett következő díjfizetése nem ugyanaz, mint egy ténylegesen beérkezett számla, ezért a pilot nem talál ki ismétlődő határidőt.

## Banki fizetési egyeztetés: csak olvasó előnézet

A Node-os előnézet egyetlen bankszámla már lekért, könyvelt tételeit veti össze a `Számlák` munkalap soraival. Nem fut a napi Apps Scriptben, nem kapcsolódik a bankhoz, nem ír a táblázatba, és nem küld értesítést. Az éles hitelesítés és az adatátadás külön bekötés.

```bash
node scripts/preview-bank-matches.cjs < szintetikus-bemenet.json
```

A JSON mezői: `invoiceValues` (táblázatsorok a fejléccel együtt, nyers numerikus cellaértékekkel), `transactions` (egy bankszámla összes lekért tranzakcióoldalának tételei), `dateFrom`, `dateTo` (ISO dátum, mindkét határ beleszámít, legfeljebb 30 nap). Hiányos vagy sikertelen lekérést ne adj át kész egyeztetésként. Valódi futáskor az olvasó folyamat memóriából, csövön adja át a választ; ne készüljön banki JSON-fájl, és ne kerüljön nyers bemenet naplóba, chatbe vagy GitHubra.

- `PAID_CANDIDATE`: egyetlen pozitív, nyitott számlához pontosan egy könyvelt terhelés tartozik, azonos összeggel és pénznemmel, valamint teljes számlaszámmal a fizetési hivatkozásban vagy a közleményben. Nem automatikus `FIZETVE` jelölés.
- `REVIEW`: több számla vagy terhelés verseng, nincs stabil banki azonosító, azonos azonosítóhoz eltérő tétel tartozik, illetve a terhelés mellett egyező jóváírás is van. Az összeget önmagában nem tekinti egyezésnek.
- A kimenet csak számlasor-azonosítót, javaslatot és egyezés esetén könyvelési dátumot tartalmaz. Az ugyanazzal a banki azonosítóval ismételten érkező azonos tétel egyszer számít; ugyanarra a bemenetre ugyanaz a javaslat jön. Táblázatba írás és tartós javaslattárolás nincs.
- Ha nincs javaslat, az **nem bizonyítja**, hogy a számla nincs kifizetve. A másik bankszámláról fizetett, eltérő közleményű, összevont, részletekben fizetett vagy az időablakon kívüli számla nem párosítható ezzel a szabállyal. Banki sor csak akkor rendelhető hozzá, ha a teljes számlaszám tényleg szerepel a banki adatban.

## Tesztek
`node --test` (Node.js 20+). A PDF parser, a külön PDF-próba és a Gmail → táblázat → értesítés útvonal tesztjei szintetikus példákkal, helyettesített Google-szolgáltatásokkal futnak. A valódi Apps Script engedélyezését, az OCR minőségét és a tényleges e-mail-kézbesítést a felhasználói pilotban kell ellenőrizni.

## Termékirány
A fizetések állapota és a határidők egy helyen: nem újabb levelező és kezdetben nem fizetési szolgáltató. Először a saját, valódi számláiddal mérd: hány releváns levél maradt ki, hány határidőt talált el, mennyi kézi ellenőrzés kellett, volt-e dupla jelzés. A következő közös tesztkörben szolgáltatónként több eltérő sablon is kell.

Több levelezőhöz a `Core.js` szabályai a Gmailtől függetlenek. A pilotban a `Main.js` a Gmail és a Google Táblázat adaptere. A következő lépés egy egyedi befogadó cím kontrollált e-mail-továbbítással, majd igény alapján külön Gmail és Microsoft Graph csatlakozó. A továbbított levél eredeti szolgáltatói feladóját nem szabad automatikusan hitelesnek tekinteni. Központi tárhely nélkül kezdd a saját fiókos pilottal; csak akkor tervezz SaaS-adatkezelést, ha a pilot igazolja az igényt. Gmail OAuth esetén időben számolj a [korlátozott hozzáférés ellenőrzésével](https://developers.google.com/workspace/gmail/api/auth/scopes). Banki rendezés, ahol van rá igény, először külön, csak olvasó párosítás legyen, ne automatikus utalás.
