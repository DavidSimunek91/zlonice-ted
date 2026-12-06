# Data pipeline

Appka je pořád čistý statický web (HTML/CSS/vanilla JS), žádný framework,
žádná databáze. Soubory v téhle složce jsou ale výjimka z pravidla
"appka si všechno tahá živě z API v prohlížeči" — generuje je automat
(GitHub Actions) na pozadí, ne appka sama při načtení stránky.

Důvod je jeden ze dvou:
1. **Potřeba API klíč** (ŘSD/NDIC) — klíč nejde dát do klientského JS appky,
   protože by byl veřejně vidět úplně každému (appka nemá žádný server, kde
   by se dal schovat). Skript ho drží jako tajný GitHub Actions secret.
2. **Zdroj nemá CORS hlavičky** (ČHMÚ, PID GTFS) — prohlížeč by fetch z
   `github.io` sám zablokoval, ať by appka dělala cokoli. Žádný klíč tu
   není potřeba, jen musí to volání proběhnout mimo prohlížeč.

V obou případech: malý skript běží na časovač mimo appku, výsledek
zjednoduší a uloží sem jako obyčejný JSON. Appka pak ten soubor čte úplně
stejně snadno jako Open-Meteo.

## Doprava (`traffic.json`)

- **Zdroj:** ŘSD/NDIC, portál mobilitydata.rsd.cz — odběr "DATEX II -
  Běžné dopravní informace v2 (snímek)" (PULL, DATEX II verze 2.3).
  Vybráno záměrně: appka nemá server na příjem, takže nešel PUSH varianta
  stejného zdroje (`Založit odběr` u ní čeká URL, na kterou by ŘSD sama
  posílala data).
- **Aktualizace:** `.github/workflows/update-traffic.yml`, každých 15 minut
- **Vyžaduje:** odběr schválený přes mobilitydata.rsd.cz + repo secrety
  `RSD_USERNAME` a `RSD_PASSWORD` (Basic Auth, ne API klíč v hlavičce —
  zadává se přímo ve formuláři odběru na portálu)
  (Settings → Secrets and variables → Actions → New repository secret)
- **Dokud secrety nejsou nastavené:** workflow nic nemění, soubor zůstává
  ve stavu `pending_access` a appka v sekci "Dopravní nehody v okolí"
  ukazuje "čeká se na přístup" — ne vymyšlená čísla.
- **Filtrování:** appka počítá vzdálenost každé situace od Zlonic
  (haversine, souřadnice ze `situationRecord` → `groupOfLocations` →
  `locationForDisplay`) a ukazuje jen ty do 20 km. Situace bez zjistitelné
  polohy v odpovědi appka záměrně přeskakuje, ne odhaduje.
- **Anglická verze (`commentEn`):** `generalPublicComment` v DATEX II
  umí mít víc jazykových verzí zároveň (atribut `lang`) — appka proto
  zkusí vzít tu s `lang="en"`, pokud existuje, pro přepínač CZ/EN. Na
  rozdíl od ČHMÚ výstrah (strojově generované, vždy dvojjazyčné) tenhle
  komentář píše ručně konkrétní operátor ŘSD k dané situaci, takže
  anglická verze typicky nebude vyplněná — `commentEn` pak zůstane `null`
  a appka v anglickém zobrazení ukáže český text, nikdy ho sama
  nepřekládá/nedomýšlí.
- **Neověřeno proti živé odpovědi:** parser v `scripts/update-traffic.mjs`
  je napsaný podle standardní struktury DATEX II v2.3 "Situation
  Publication", ale nebyl při implementaci ověřený proti skutečné
  odpovědi tohohle konkrétního NDIC zdroje (nešlo předem získat vzorek).
  Po prvním ostrém běhu pipeline zkontroluj commit do `data/traffic.json`
  (nebo log běhu na GitHub Actions) — pokud struktura nesedí, skript by
  měl selhat čistě do `status:"error"` (viz komentáře přímo ve skriptu),
  appka mezitím ukáže "nelze ověřit".

## Zimní sjízdnost silnic (`winter-roads.json`)

- **Zdroj:** ŘSD/NDIC, portál mobilitydata.rsd.cz — odběr "DDR - Zimní
  sjízdnost (snímek)" (zdroj `cz-ndic_ddr-winter-pull` v
  [registru dopravních informací](https://registr.dopravniinfo.cz/en/sources/cz-ndic_ddr-winter-pull/),
  formát DDR XML v3.2.5, PULL na vyžádání, URL
  `https://mobilitydata.rsd.cz/Resources/Dynamic/WinterTIDDR/` — ověřeno
  přímo na portálu). **Je to jiný, samostatný odběr než Doprava výš** —
  jiný formát (DDR, ne DATEX II), jiná schválená žádost na portálu, a na
  rozdíl od původního předpokladu i **vlastní, oddělené přihlašovací
  údaje** (portál generuje Basic Auth dvojici zvlášť pro každý odběr, ne
  jeden sdílený účet). Podle registru ho ŘSD poskytuje jen v zimní sezóně.
- **Aktualizace:** `.github/workflows/update-winter-roads.yml` (ruční
  spuštění/fallback) a droplet cron (`infra/do-pipelines/`) každých 30
  minut — viz `scripts/update-winter-roads.mjs`.
- **Vyžaduje:** odběr schválený přes mobilitydata.rsd.cz + repo secrety
  `RSD_WINTER_USERNAME`/`RSD_WINTER_PASSWORD` (vlastní pro tenhle odběr,
  ne stejné jako `RSD_USERNAME`/`RSD_PASSWORD` u Dopravy). Droplet je u
  ŘSD potvrzeně blokovaný stejně jako u Dopravy, takže navíc potřebuje
  `RSD_PROXY_URL`/`PROXY_KEY` (domácí proxy na MSI notebooku, viz
  `home-proxy/README.md`) — stejné hodnoty, co už používá Doprava, žádná
  nová hodnota na notebooku.
- **Dokud `RSD_WINTER_USERNAME`/`RSD_WINTER_PASSWORD` nejsou nastavené:**
  pipeline nic nemění, soubor zůstává ve stavu `pending_access` a appka v
  podsekci "Zimní sjízdnost silnic" ukazuje "čeká se na přístup".
- **Filtrování:** zdroj hlásí sjízdnost podle oblastí/úseků silnic, ne
  podle souřadnic bodu — appka/skript proto nefiltruje haversine okruhem
  jako u Dopravy, ale podle toho, jestli text hlášení zmiňuje Středočeský
  kraj nebo hlavní silnice v okolí Zlonic (viz `NEARBY_KEYWORDS` ve
  skriptu).
- **Neověřeno proti živé odpovědi — a na rozdíl od Dopravy výš tu
  nemáme ani jistotu z obecné normy:** dokumentace formátu (XSD/RNC
  schéma, ukázky XML) je na registr.dopravniinfo.cz, které z tohodle
  prostředí nejde natáhnout (stejná blokace datacenter IP, co má i
  samotné API). Parser v `scripts/update-winter-roads.mjs` proto dělá jen
  obecný rozklad XML, hledá cokoli, co vypadá jako pole záznamů s textem,
  a když si není jistý, skončí čistě `status:"error"` s výpisem skutečné
  struktury XML v hlášce — po prvním ostrém běhu (až budou secrety
  nastavené) bude pravděpodobně potřeba doladit `findRecordArrays`/
  filtrování podle toho, co ŘSD skutečně vrátí.
- **Tvar výstupu (po ověření na živých datech):** každé hlášení je
  `{area, validFrom, validTo, tempFrom, tempTo, hazards[], roads[], extra[]}`.
  Zdroj posílá jeden "popis" tvaru `"Obvod 01 Slaný - Teplota -2°C; Počasí:
  …; Dálnice: holé suché, sjízdné se zvýšenou opatrností; Silnice I. třídy:
  …"` (teplota může být i jediná hodnota, ne jen "od X do Y").
  - `hazards[]` = části `Počasí:`, které NEJSOU klidné počasí (mlhavo,
    sněžení, déšť, silný vítr…). Obecné počasí (oblačno, slabý vítr, bez
    srážek) se zahazuje — appka ho nezobrazuje (sekce Počasí ho má jinde).
    Whitelist klidných frází je `BENIGN_WEATHER` ve skriptu; co v něm není,
    je riziko (raději upozornit navíc než přehlédnout mlhu/náledí).
  - `roads[]` = `{type, surface, passability, level}` po typu silnice.
    `level` je `ok` (jen "sjízdné bez omezení"), `bad` (nesjízdné/
    neprůjezdné/uzavřeno) nebo `caution` (cokoli jiného, vč. "se zvýšenou
    opatrností" a neznámých textů). Appka řadí nejhorší první.
  - `extra[]` = cokoli, co parser nerozpoznal; u záznamu bez rozpoznatelného
    popisu je tu očištěný text (bez ISO časů a duplicit).
- **Proxy:** jede přes stejný domácí proxy na MSI notebooku jako Doprava
  (`home-proxy/server.mjs`) — ten vybírá cílovou ŘSD URL podle cesty
  požadavku (`/` nebo `/traffic` → dopravní endpoint, `/winter` → tenhle),
  takže `RSD_PROXY_URL` se jen doplní o `/winter` (viz skript), žádná
  nová proxy ani token navíc.

## Výstrahy ČHMÚ (`alerts.json`)

- **Zdroj:** opendata.chmi.cz, CAP/XML formát (celostátní bulletin, ~2 MB)
- **Aktualizace:** `.github/workflows/update-alerts.yml`, každých 10 minut
- **Filtrování:** appka je pro obec Zlonice, která spadá pod **ORP Slaný**
  (kód CISORP `2124`) — ne ORP Kladno, i když je Zlonice v okrese Kladno.
  Tohle je ověřený detail (ČSÚ + přímo v CAP datech), ne odhad — záměna by
  appce dávala výstrahy pro jinou oblast.
- **Bezpečnostní pravidla, která se neobcházejí** (viz komentáře přímo ve
  `scripts/update-alerts.mjs`):
  - Když cokoli selže (síť, formát dat), skript napíše explicitní
    `status: "error"`, nikdy tiše "beze zvláštních výstrah".
  - Appka sama kontroluje stáří pole `updated` — když se pipeline zasekne
    (stalo se nám to u GitHub Pages, může se to stát i tady), appka
    přestane věřit starým datům a ukáže "nelze ověřit", ne poslední
    známý stav.
- **Anglická verze (`eventEn`/`headlineEn`):** ČHMÚ publikuje ke KAŽDÉMU
  českému `<info>` bloku bezprostředně za ním párový anglický (`en-GB`,
  ověřeno na živém souboru — 18 kategorií × 2 jazyky, vždy cs pak en-GB).
  Appka proto anglický text pro přepínač CZ/EN (viz `index.html`) nehádá
  vlastním slovníkem, ale bere ho přímo ze zdroje — `findEnglishPair()`
  najde sousední `en-GB` blok podle pozice v poli. Když pár chybí/
  neodpovídá, pole zůstane `null` a appka v anglickém zobrazení ukáže
  český text místo vymyšleného — stejná zásada jako jinde v repu.

## Autobusy (`departures.json`)

- **Zdroj:** PID (Pražská integrovaná doprava) GTFS statická data,
  `data.pid.cz/PID_GTFS.zip` (~46 MB, CC-BY licence, PID ho sám generuje
  jednou denně kolem 4:00)
- **Aktualizace:** `.github/workflows/update-departures.yml`, jednou denně
  (jde jen o jízdní řád, ne živou polohu — častější běh by nic nezměnil)
- **Filtrování:** appka je pro Zlonice, takže se z celého PID systému
  (metro, tramvaje, stovky linek) vybírají jen linky **590, 591, 594**
  a zastávky se jménem začínajícím "Zlonice" — jinak by výsledný soubor
  musel obsahovat kus celého Česka.
- **Co appka počítá sama, ne pipeline:** "další odjezdy za X minut" se
  počítá v prohlížeči z aktuálního data/dne v týdnu a kalendáře platnosti
  spojů (`calendar.txt` + výjimky z `calendar_dates.txt`), ne z
  předpočítaného seznamu — jinak by po pár hodinách appka ukazovala
  odjezdy, co už dávno ujely.
- **Navíc ukládá `stopIds`** (jméno zastávky → GTFS stop_id) a `tripId` u
  každého spoje — vstup pro `update-live-departures.mjs` níž, ať nemusí
  znovu stahovat a prohledávat celý zip jen kvůli pár ID.
- **Co appka NEukazuje:** výluky, live polohu autobusu na mapě — jen
  zpoždění (viz níž) a jízdní řád.

## Živé zpoždění autobusů (`live-departures.json`)

- **Zdroj:** [Golemio API](https://api.golemio.cz/pid/docs/openapi/)
  (Pražská datová platforma, pod kterou spadá i PID), endpoint
  `GET /v2/pid/departureboards` — vrací odjezdy pro dané `stop_id` rovnou
  s živým zpožděním (`predicted` vs. `scheduled` čas, `delay.minutes`,
  `is_canceled`, `is_at_stop`), ne surová GTFS-RT protobuf data, která by
  se musela dekódovat.
- **Aktualizace:** droplet cron (`infra/do-pipelines/crontab.example`), každých
  15 minut (dřív 5 — viz komentář tamtéž, důvod: počet deployů GitHub Pages).
- **Vyžaduje:** repo secret `GOLEMIO_API_KEY` — na rozdíl od ŘSD/NDIC je
  registrace samoobslužná a okamžitá (jen e-mailové ověření), zdarma na
  [api.golemio.cz/api-keys](https://api.golemio.cz/api-keys).
- **Dokud secret není nastavený:** workflow nic nevolá, soubor zůstává ve
  stavu `pending_access` a appka zpoždění prostě nezobrazuje — jízdní řád
  funguje dál beze změny, ne s vymyšlenými čísly.
- **Párování se statickým jízdním řádem:** appka spojuje živé zpoždění s
  konkrétním spojem podle `tripId` (GTFS trip ID, stejný formát na obou
  stranách) — spolehlivější než párování podle času odjezdu a linky, kde
  by mohla nastat shoda náhodou.
- **Stejná bezpečnostní zásada jako jinde:** appka kontroluje stáří pole
  `updated` (práh 30 minut, pipeline běží co 5) a při zastaralosti nebo
  chybě zpoždění tiše skryje, ne že by ukázala starou hodnotu jako
  aktuální — pro tenhle konkrétní údaj je "nic" bezpečnější než "asi".

## Řemeslníci a služby (`tradespeople.json`)

- **Zdroj 1 (páteř dat):** [ARES](https://ares.gov.cz) / Živnostenský
  rejstřík (RŽP) — veřejný registr, žádný klíč, CORS povolený i pro appku
  (appka na to i tak přímo nesahá, viz níž proč). Endpoint
  `ekonomicke-subjekty-rzp/{ico}` dává u každého živnostníka konkrétní
  živnosti (`predmetPodnikani`) — text jako "Zednictví" nebo "Montáž,
  opravy, revize a zkoušky elektrických zařízení", ne jen obecný kód oboru
  jako u dlaždice "Místní firmy podle oboru" výš. Dává i adresu místa
  podnikání a datum vzniku živnosti. **Nedává telefon ani e-mail** —
  živnostenský rejstřík tohle neeviduje, appka místo toho ukazuje jen to,
  co se podaří obohatit ze zdroje 2, jinak nic.
- **Zdroj 2 (jen obohacení kontaktu):** OpenStreetMap přes Overpass API —
  když se najde POI (`craft=*`/`shop=*`) se shodným jménem I oborem jako u
  ARES záznamu, přidá se telefon/web (viz `matchOsm()` ve skriptu).
  Pokrytí je nahodilé (jen kdo se sám zapsal do OSM/Mapy.cz) a shoda musí
  být jednoznačná — nikdy nepřidává nové lidi, jen občas dovybaví kontakt
  u někoho, koho už máme z ARESu.
  - **Overpass vyžaduje smysluplnou `User-Agent` hlavičku**, jinak rovnou
    vrací HTTP 429 (ověřeno) — viz hlavička ve skriptu. I tak je to
    jediný veřejný Overpass zdroj se sdíleným výstupním provozem napříč
    všemi uživateli, takže jednotlivé běhy občas selžou na 429/504 přetížením
    — skript v tom případě pokračuje BEZ obohacení kontaktů (nikdy nespadne
    kvůli tomuhle bonusu), zkusí to znovu příští týden.
  - firmy.cz / Zlaté stránky nemají otevřené API (jen komerční scraping
    služby typu Merk.cz) — proto se nepoužívají.
- **Rozsah (v1): jen samotné Zlonice** (kódObce 533114, RÚIAN — pokrývá i
  místní části jako Břešťany), ne okolní obce. Vědomé rozhodnutí kvůli
  rozsahu první verze, ne technické omezení — `KOD_OBCE` ve skriptu jde
  rozšířit na víc obcí, kdyby appka chtěla pokrýt širší okolí.
- **Co appka počítá za "řemeslníka":** jen živnosti, jejichž
  `predmetPodnikani` je v ruční mapě `PREDMET_TO_CATEGORY` ve skriptu (~20
  kategorií — zedník, elektrikář, instalatér, švadlena...). Obecná volná
  živnost ("Výroba, obchod a služby neuvedené v přílohách 1 až 3
  živnostenského zákona", má ji skoro každý OSVČ) se záměrně ignoruje, ať
  appka neukazuje kdejakého e-shopáře jako řemeslníka.
- **Aktualizace:** `.github/workflows/update-tradespeople.yml`, jednou
  týdně (pondělí) — živnostenský rejstřík se mění řádově měsíčně, častější
  běh by jen zbytečně zatěžoval ARES stovkami dotazů (jeden na osobu).
- **Bezpečnostní pravidla:**
  - Když selže seznam subjektů z ARESu úplně, nebo se podaří načíst míň
    než 70 % detailů aktivních živnostníků → celý běh skončí jako chyba a
    poslední DOBRÁ data zůstanou beze změny (stejné pravidlo jako u
    traffic/water pipeline).
  - Jednotlivé neúspěšné dotazy na pár konkrétních lidí (timeout) běh
    nezastaví, ten člověk se v daném běhu vynechá — loguje se kolik.
- **Veřejnost dat:** živnostenský rejstřík je ze zákona veřejný rejstřík
  přesně za účelem dohledatelnosti "kdo podniká v čem, kde" — appka tady
  nezveřejňuje nic, co by ARES/RŽP už samo nezveřejňovalo. Adresa je
  adresa **místa podnikání** (ne nutně trvalého bydliště), jak ji sám
  živnostník při registraci uvedl.

### Obohacení důvěryhodnosti (`tradespeople-enrichment.json`)

- **Proč:** samotný zápis v živnostenském rejstříku neznamená, že
  živnostník aktivně podniká — klidně to může být nevyužitá živnost
  z roku 2015. Appka proto ukazuje i signál "podařilo se najít nezávislou
  stopu mimo samotný rejstřík", ale **nikdy jako tvrdé mazání** — chybějící
  online stopa sama o sobě neznamená, že člověk nepodniká (malá obec, práce
  od úst k ústům), jen appka takový záznam vizuálně utiší/odsune níž, ne
  schová.
- **NENÍ součástí týdenní ARES pipeline** — samostatný, ručně/občas
  aktualizovaný soubor (IČO → `confidence`/`sourceType`/`source`/
  `website`/`note`), commitovaný zvlášť. Důvod: dohledávání nezávislé
  stopy pro ~130 lidí přes web search je pomalé a nedává smysl dělat při
  každém týdenním běhu — a přidat do pipeline další placenou externí
  závislost (vyhledávací API + secret) jen pro tenhle bonus nestálo za to.
  Aktualizuje se příležitostně (ručně přes Claude, ne automatizovaně).
- **Standard pro `confidence: "confirmed"`:** vyžaduje skutečně NEZÁVISLÝ
  signál aktivity (vlastní web, recenze/hodnocení na nezávislém webu,
  sociální síť, tisk) — pouhý nález na **zrcadle rejstříku** (mesec.cz,
  hlidacstatu.cz, penize.cz/rejstrik.penize.cz, holý záznam na
  zivefirmy.cz/kurzy.cz bez dalšího obsahu) se NEPOČÍTÁ, protože jen
  opakuje tutéž informaci, co appka už má z vlastního ARES zdroje —
  nepřidává žádnou novou jistotu o skutečné aktivitě. Z 134 lidí takhle
  vyšli jen 4 jako `confirmed` (vlastní web) — to je očekávaný, ne
  podezřelý výsledek pro malou obec.
- **Appka ho čte jako doplněk, ne náhradu** `tradespeople.json` — spáruje
  se podle `ico`. Chybějící záznam v enrichment souboru = stejné jako
  `unconfirmed` (appka nikdy nepředpokládá `confirmed` jako výchozí stav).

## Místní firmy podle oboru (`firms.json`)

- **Zdroj:** [ARES](https://ares.gov.cz) — stejný endpoint a stejné
  `KOD_OBCE` (533114, Zlonice) jako `loadAres()` v `index.html`, jen běží
  na pozadí místo v prohlížeči (viz `scripts/fetch-ares.mjs`). Ukládá se
  jen `czNace2008`, `datumVzniku` a `obchodniJmeno` u každého aktivního
  subjektu — to jediné appka potřebuje pro graf oborů (dlaždice "Místní
  firmy podle oboru" v sekci O Zlonicích) a statistiku nejstarší/
  nejnovější firmy.
- **Proč pipeline, ne přímo z appky:** appka dřív volala ARES přímo z
  prohlížeče při KAŽDÉ návštěvě — 1 dotaz na seznam + až 9 stránkovaných
  dotazů (100 subjektů/stránka), dohromady ~1,5 MB na jedno zobrazení.
  Obchodní rejstřík se mění řádově dny, ne minuty — denní běh na pozadí
  stačí.
- **Aktualizace:** `.github/workflows/update-firms.yml`, jednou denně
  (04:00 UTC).
- **Zálohová cesta:** appka čte nejdřív tenhle soubor; když chybí nebo má
  neplatný obsah, sama si to (pomaleji) dotáhne přímo z ARESu stejně jako
  dřív — stejné bezpečnostní pravidlo jako jinde v repu, nový mechanismus
  appku nikdy nesmí rozbít, jen zrychlit běžný případ.
- **Veřejnost dat:** stejná zásada jako u řemeslníků výš — ARES je ze
  zákona veřejný rejstřík, appka nezveřejňuje nic nad jeho rámec.

## Voda (`water.json`)

- **Zdroj:** ČHMÚ hydrologická opendata, stanice **Velvary** (tok Bakovský
  potok, 16 km od Zlonic — nejbližší reálná stanice), `objID 0-203-1-202300`
- **Aktualizace:** `.github/workflows/update-water.yml`, každých 15 minut
  — ČHMÚ tahle data sám aktualizuje každých 10 minut, takže dřívější
  ručně vkládaný snímek nikdy nebyl dostatečně čerstvý pro appku jménem
  "Ve Zlonicích"
- **Prahové hodnoty** (sucho/1./2./3. stupeň povodňové aktivity) se čtou
  živě z metadat stanice při každém běhu, ne natvrdo v kódu — kdyby je
  ČHMÚ někdy upravil
- **Teplota vody:** appka ji interpretuje vůči zákonnému limitu pro
  kaprové vody (28 °C, nařízení vlády č. 401/2015 Sb.) — Bakovský potok
  je nížinný, kaprový tok, takže je to relevantní referenční hodnota,
  ne odhad
- **Stejná bezpečnostní zásada jako u výstrah:** appka kontroluje stáří
  pole `updated` a při zastaralosti ukáže "nelze ověřit", ne poslední
  známou (možná zastaralou) hodnotu

## Návštěvnost (`stats.json`)

- **Zdroj:** vlastní "maják" na droplu (`infra/visit-log/beacon-server.mjs`)
  — appka při každém načtení stránky pošle tichý požadavek s IP adresou
  a časem, žádné cookies ani trackování mezi weby. GitHub Pages appce
  žádné přístupové logy neposkytuje, proto vlastní řešení.
- **Aktualizace:** `scripts/aggregate-visits.mjs`, běží z cronu na droplu
  (`infra/do-pipelines`), ne z GitHub Actions — čte log ze souboru na
  disku droplu, GitHub Actions runner by na něj neviděl.
- **Retence 7 dní:** IP adresy se ukládají syrové (bez hashování), ale
  `aggregate-visits.mjs` při každém běhu ze zdrojového logu zahodí
  všechno starší než 7 dní — vědomý kompromis mezi jednoduchostí kódu a
  soukromím, ne přehlédnutí. Appka proto na `/stats.html` ukazuje jen
  krátký přehled, ne dlouhodobou historii.
- **Unikátní vs. opakované:** unikátní = počet různých IP adres v okně;
  opakované = kolik z nich se objevilo aspoň ve 2 různých dnech okna
  (jeden člověk, co obnoví stránku 5x za minutu, tak nevypadá jako
  "opakovaný návštěvník").
- Podrobný postup nasazení (DNS, Caddy, systemd, cron) je v
  `infra/visit-log/README.md`.

## Úřední deska (`uredni-deska.json`)

- **Zdroj:** RSS feed obecního webu, `zlonice.cz/uredni-deska?action=atom`
  — nescrapuje se HTML, feed dává rovnou title/link/popis/datum/přílohy
  na položku.
- **Aktualizace:** `scripts/update-uredni-deska.mjs`, běží z cronu na
  droplu (ne GitHub Actions) — potřebuje systémové `pdftoppm` a
  `tesseract` (viz níž), které GitHub Actions runner nemá bez extra
  instalace.
- **Proč OCR:** PDF přílohy na úřední desce jsou "Print to PDF" z KEO4 bez
  textové vrstvy (`pdftotext` z nich nedostane nic), ale vizuálně jde
  o ostrý, ne skenovaný text — OCR (`pdftoppm` 200 dpi → `tesseract -l ces`)
  z nich dostane prakticky přesný text.
  Vyžaduje jednorázově na droplu:
  `sudo apt-get install -y poppler-utils tesseract-ocr tesseract-ocr-ces`
- **Souhrn u rozpočtových opatření je deterministický, ne LLM:** skript
  najde v OCR textu první řádky "Příjmy celkem" a "Výdaje celkem" (součet
  za dané opatření, ne pozdější celoobecní součty v sekci "Změna závazných
  ukazatelů" ve stejném dokumentu) a spočítá rozdíl před/po. Vědomé
  rozhodnutí NEpoužívat LLM shrnutí: u veřejných peněz je riziko
  halucinace nepřijatelné, deterministický parser buď najde přesná čísla,
  nebo nenajde nic (viz níž).
- **Ostatní typy dokumentů** (vyhlášky, svolání zastupitelstva, uzavírky…):
  appka ukazuje skutečný úryvek textu, ne metadata o příloze. Zdroj (v
  pořadí, jak se zkouší): text přímo z RSS popisu (když ho úřad napsal
  rovnou tam a nejde jen o frázi typu "Viz přiložený dokument" — ty appka
  pozná a přeskočí, viz `isLowInfoText`) → náhled první strany přílohy
  (`pdftotext`, a když PDF nemá textovou vrstvu, OCR jen té jedné stránky,
  ne celého dokumentu) → teprve když ani jedno nevyjde, obecná hláška
  "ke stažení N příloh". Nikdy se nic nevymýšlí, jen se hledá skutečný
  text v dokumentu.
- **Náhled přílohy přeskakuje hlavičku úředního dopisu.** Dokumenty od
  různých úřadů (kraj, exekutor, obec) mívají na 1. straně blok
  referenčních údajů (spisová značka, číslo jednací, kontakt na
  vyřizujícího úředníka…), než se dostanou k vlastnímu obsahu — ten blok
  appka přeskočí a najde, KDE obsah doopravdy začíná (`findBodyStartIndex`
  v `scripts/update-uredni-deska.mjs`): buď řádek "Věc: …", nebo krátký
  nadpis psaný velkými písmeny (VEŘEJNÁ VYHLÁŠKA, EXEKUČNÍ PŘÍKAZ…).
  Hledá se jen v prvních ~12 řádcích a jen v řádcích bez číslice (ať
  zkratky jako "KUSK" ve spisové značce neprojdou jako "nadpis").
- **Když parser řádky "Příjmy/Výdaje celkem" nenajde** (jiný formát
  dokumentu, budoucí verze KEO4 apod.), položka se zobrazí jako obecná
  položka (viz výš) bez čísel — appka si nikdy nevymýšlí souhrn, který
  nedokázala spolehlivě přečíst.
- **`summary` je strukturovaný objekt**, ne hotová věta —
  `{ prijmy: {before, after, change, direction}, vydaje: {...} }` — appka
  si z něj sama poskládá barevné "chips" (`▲`/`▼` podle `direction`).
  Formátování čísel na Kč je jen v `update-uredni-deska.mjs`, ne
  duplikované v `index.html`.
- **Appka zobrazuje jen poslední ~30 dní** (filtruje se na frontendu podle
  `pubDate`, ne v pipeline — pipeline si `data/uredni-deska.json` drží víc
  položek jako pojistku), sekce je hned nahoře, nad počasím.
- **Zpracovává se jen jednou:** jakmile je položka (`id`) jednou úspěšně
  v `uredni-deska.json`, příští běhy ji jen převezmou beze změny — ať se
  pořád dokola nestahuje a neOCRuje totéž.

## Restaurace v okolí (`restaurants.json`)

- **Aktualizace:** droplet cron (`infra/do-pipelines/crontab.example`), ve
  všední dny dvakrát dopoledne a v neděli večer. Ruční spuštění:
  `.github/workflows/update-restaurants.yml` (workflow_dispatch).
- **Skript:** `scripts/update-restaurants.mjs`. Pevný seznam 7 podniků
  (vybraný s provozovatelem webu) je přímo v něm (`RESTAURANTS`).
- **Odkud se co čte (ověřeno sondou na živých webech, listopad/prosinec 2026):**

  | Podnik | Polední menu | Stálý lístek |
  |---|---|---|
  | Kralovický dvůr | HTML tabulky po dnech s datem; odkaz na týden se mění, hledá se na hlavní stránce | HTML (`/7-jidelni-listek`) |
  | Hugo (Slaný) | hlavní stránka, blok `.hugo--daily-menu` (den + číslo dne bez měsíce → dopočítá se); o víkendu blok chybí | HTML (`/stale-menu/`) |
  | Továrna (Slaný) | týdenní PDF s textem (`pdftotext`), odkaz "Týdenní menu" na `/restaurace/`; šablonu mění — čtečka zná dva tvary | PDF bez textu (křivky) → jen odkaz |
  | Staré Slaný (Golf Beřovice) | obrázek → jen odkaz | obrázek → jen odkaz |
  | Zlonická jídelna, Dělnický dům | jen Facebook → odkaz | – |
  | Kitakata | jen fotky v Google Maps → odkaz | – |

- **Tvar:** `{status, updated, today, restaurants:[{id, name, place,
  address, phone, links[], daily, permanent}]}`.
  `daily = {status: ok|none|error, checked, url, days:[{date, items:[{name,
  price, kind: soup|main, portion?}]}], note?, error?}`,
  `permanent = {status: ok|stale|error, checked, url, items:[{section, name,
  desc, price, kind}]}`. `daily`/`permanent` je `null`, když se u podniku
  nečte vůbec (jen odkaz).
- **Pojistky:** dny mimo okno [dnes − 6, dnes + 13] se zahazují (web, který
  pořád ukazuje minulý týden, se neukáže jako aktuální). Selže-li čtení
  jedné restaurace, ostatní běží dál a u ní zůstane dříve načtené menu,
  jen pokud ještě spadá do okna. Stálý lístek se při chybě nechá poslední
  načtený (`status: "stale"`). Nic se nedomýšlí — co se nepřečte, appka
  ukáže jako odkaz na web restaurace.
- **Když se web restaurace změní:** v logu droplu bude u podniku `none`
  nebo `error` — upravit příslušnou čtečku (`parseKralovicky*`,
  `parseHugo*`, `parseTovarnaText`).
