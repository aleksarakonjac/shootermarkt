# Shootermarkt Relay — protokol za takmičenje

Relay (Tauri aplikacija na laptopu SIUS operatera) šalje rezultate iz SiusRank-a na shootermarkt.com.
**SiusRank je zvanični izvor rezultata i ima prednost nad svim ostalim.** Relay ga samo čita:
ne piše u njega, ne objavljuje na njegovom MQTT brokeru, ne dira njegove fajlove ni bazu.

## Izvori (od 0.3.0)

| Izvor | Šta daje | Kada | Uloga |
|---|---|---|---|
| **ODF** (port 4100) | rang liste kakve SiusRank prikazuje: grupa, status LIVE/UNOFFICIAL/OFFICIAL, DNS/DNF, Q oznaka | samo za grupu otvorenu u SiusRank-u, na ~10 s | **zvanično**: uvek pobeđuje kad je lista zvanična ili ima isto/više hitaca |
| **MQTT** `siusrank/exerciseviewdata` (port 1883) | svaki strelac posle svakog hica: zbir, serije, unutrašnje desetke, rang u grupi | uvek, za sve smene i grupe, bez obzira šta je otvoreno | **uživo**: dopunjuje strelce i hice koje ODF još nema |

MQTT ne kaže u kojoj je grupi strelac. Server grupu uzima redom:
1. iz ODF liste grupe u kojoj je strelac (ODF lista sadrži celu grupu, i one koji još nisu pucali; sajt je pamti do kraja takmičenja);
2. iz prijava (Excel/CSV) učitanih pre takmičenja: startni broj → grupa;
3. samo na takmičenju gde su svi u uzrasnim grupama (ODF „Regulars“ je prazan): iz godišta strelca u bazi;
4. inače se rezultat **ne upisuje** (pogrešna kategorija bi ostala u bazi) i operater dobija poruku u relay-u.

**Rang dok meč traje je predviđen**, da strelci kasnijih smena ne stoje na dnu: sajt za svakog računa očekivani
krajnji rezultat (dosadašnji zbir + preostali hici po proseku strelca, blago povučenom ka proseku liste) i uz ime
piše koliko je hitaca ispaljeno (npr. 20/60). Ko je završio, predviđanje mu je stvarni rezultat, pa na kraju ostaje
običan rang. Konačan rang uvek dolazi iz zvanične ODF liste.

**Hici uživo** (relay 0.5+): relay na 2–5 s šalje nove hice na `/api/relay/live`, a sajt ih preko Supabase Realtime-a
prosleđuje gledaocima otvorene discipline. U bazu ide samo `/api/relay/ingest`, na 30 s. Besplatni tier čuvaju najviše
150 gledalaca odjednom i 1,5M poruka mesečno (`apps/web/src/lib/live-viewers.ts`); ostali osvežavaju stranicu na minut.

**Pogoci** (položaj na meti) se čuvaju za svakog strelca i crtaju na sajtu. MQTT šalje samo tekuću seriju, pa relay
sakuplja ranije; zvanična ODF lista na kraju donosi sve hice.

## Pre takmičenja (jednom)

1. SiusRank → Settings: `OdfServerPort` 4100, `StartInternalMqttBroker` uključen (podrazumevano jeste).
2. Relay → Podešavanja: adresa sajta, token, SiusRank adresa `127.0.0.1`, ODF port 4100, MQTT port 1883.
3. Relay → izaberi takmičenje (ili „Napravi novo“).
4. Relay → **prevuci tabelu prijava** u polje „Prijave“ (isti fajl iz kog se prave startne liste). Može i admin na
   sajtu: Live relay → „Grupe iz prijava“. Fajl treba da ima kolonu sa startnim brojem (`Start Number`, `Startni broj`,
   `Bib`…) i kolonu sa grupom (`U16`, `U18`, `U21`, `Juniori`, `Seniori`…); listovi bez njih se preskaču. Relay odmah
   ispiše koliko strelaca ima grupu, kome grupa fali i ko nema profil na sajtu, pa se imena srede pre meča.

## Na dan takmičenja

1. Upali SiusRank, pa relay. Redosled nije bitan, relay se sam ponovo povezuje.
2. U SiusRank-u uključi dugmad **ODF** i **MQTT** u gornjoj traci (kad rade, postanu narandžasta, a piše „MQTT connected“).
   Proveri tri svetla u Relay-u: **SiusRank ODF**, **SiusRank uživo** i **Sajt** treba da budu zelena.
3. Radi kako inače radiš, sajt prikazuje sve grupe uživo. (Ako prijave nisu učitane: kad je startna lista unesena,
   otvori jednom rang listu svake grupe.)
4. Na kraju faze objavi zvanične liste (UNOFFICIAL/OFFICIAL) kao i inače. One zamenjuju žive podatke.

## Šta ako…

| Problem | Šta se dešava | Šta radiš |
|---|---|---|
| MQTT svetlo crveno | ODF radi kao do sada; uživo samo otvorena grupa | ništa hitno; proveri `StartInternalMqttBroker` posle takmičenja |
| ODF svetlo crveno | MQTT i dalje šalje uživo za grupe koje sajt već zna | proveri `OdfServerPort`; zvanične liste stižu kad se ODF vrati |
| Poruka „… strelaca bez grupe“ | ti strelci se ne prikazuju uživo | otvori rang listu njihove grupe jednom, ili dopuni grupu u prijavama i prevuci fajl ponovo; admin može i na sajtu: Live relay → „Strelci bez grupe“ |
| Sajt crven (nema interneta) | relay čuva poslednje stanje i šalje sve čim se veza vrati (na 30 s šalje sve iznova) | ništa |
| Relay se ugasi ili restartuje | sajt čuva sve strelce koje je već video | samo ga ponovo upali |
| Bilo šta drugo | relay se gasi bez uticaja na SiusRank | ugasi relay i nastavi takmičenje; rezultati se kasnije unose iz biltena |

## SiusData kao rezervni izvor (Relay 0.6.0+, prekidač na glavnom ekranu)

SiusRank vuče hice samo za aktivnu fazu. SiusData ima sve linije, pa Relay uz prekidač „SiusData (rezerva)“ sluša
njegov monitor port (`AuxMonPort` u `siusdata.ini`, podrazumevano 4000) — samo čita, nikad ništa ne šalje.
Podrazumevano je isključeno. Ako SiusRank ili SiusData počnu da koče, operater isključi prekidač: veza se zatvara
odmah, SiusRank (ODF, MQTT) radi kao i pre.

Na sajtu (`sdLaneRows`, `mqttUnits` u `apps/web/src/lib/relay.ts`):
- strelac se prepoznaje po startnom broju sa rang liste / MQTT-a ovog takmičenja; puška/pištolj sa mete mora da se
  slaže; nepoznat ili dvosmislen broj se ne upisuje i operater vidi poruku „otvori rang listu…“;
- SiusRank uvek ima prednost: hici koje već ima (možda ispravljene ili kažnjene) se ne prepisuju, a isto stanje se
  ne upisuje ponovo; SiusData dodaje samo novije hice. Kad SiusRank stigne do istog broja hitaca, njegov red važi;
- DNS/DNF/DSQ i ispravke dolaze samo iz SiusRank-a.

Format linija je proveren samo na SiusData simulatoru (2026-12-11): probni hitac = bit 32 u polju 9 ili `_GRPH`
polje 9 = 0. Poslednji uzorak sirovih linija se čuva u `relay_issues` (ključ `siusdata-sample`) za proveru na pravom
takmičenju.

## Rezervni putevi (bez koda u relay-u, za sada)

- **Exports folder** (`Exports/<disciplina>/<faza>/Shots/<broj>.csv`): SiusRank piše fajlove samo za aktivnu smenu,
  pa nije pouzdan za uživo.
- **Bilten (PDF) posle takmičenja**: admin import, kao i ranije.

Provera prijava na WYC 2026: svih 135 strelaca koje je SiusRank imao u uzrasnim grupama ima istu grupu u Excel-u.

Test na kom se zasniva ovaj protokol: replay WYC 2026 ARW u VM-u (2026-12-09), 3 smene, U16/U18/U21, bez
otvorenih lista. MQTT je pokrio svih 83 strelca odmah. ODF nije poslao nijednu grupu.

## Nova verzija Relay-a

Relay sam proverava da li postoji nova verzija i nudi dugme „Ažuriraj“; ništa ne instalira bez klika. Objavljivanje:

1. podigni verziju u `apps/sius-relay/src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` i `package.json`;
2. push na `main`, pa tag `relay-vX.Y.Z` (isti broj). GitHub napravi potpisanu instalaciju i objavi je.

Ključ za potpis: `~/.tauri/shootermarkt-relay.key` i GitHub tajna `TAURI_SIGNING_PRIVATE_KEY`. Bez njega instalirane
aplikacije ne mogu više da se ažuriraju same.
