# Pojedinačni pogoci i crtanje mete — design

Datum: 2026-12-05 · Izvor istraživanja: `Shooting Analyzer/docs/research/sius-shots-and-target-drawing.md`

## Zašto

Sada čuvamo samo zbirove serija i ukupan rezultat. SIUS-ov javni API daje svaki pogodak: skor i x/y u mm.
Sa pogocima strelac i posetilac mogu da vide kako je meč stvarno izgledao: metu sa rupama, po seriji ili za ceo meč,
srednju tačku pogotka (MPI) i veličinu grupe. Kasnije se iz istih podataka radi i analiza kroz mečeve
(drift MPI-ja kroz sezonu, veličina grupe), pa su potrebni i stari mečevi. Zato ide backfill.

## Ciljevi

- Čuvati sve pogotke za svaki rezultat koji dolazi sa SIUS javnog API-ja (kvalifikacija, finale, eliminacija), za sve pojedinačne discipline.
- Pogoci se dopunjavaju automatski posle SIUS importa i live crona, a backfill skripta ih povlači za stara SIUS takmičenja u bazi.
- Rezultat sa pogocima u detaljima (`ResultDetailPanel`) prikazuje metu: ceo meč ili jedna serija, MPI i grupa.

## Ne-ciljevi

- ODF relay (domaća takmičenja sa laptopa operatera). ODF ne nosi koordinate, pa ostaje van ovog posla.
- PDF, ISSF i Excel izvori. Oni nemaju pogotke.
- Mešoviti timovi, ESC Solo i ekipe.
- Analiza kroz mečeve (agregati MPI/grupe po strelcu). To je sledeći korak, iz istih podataka.
- Probni pogoci (`sightingShots`). Na javnim rezultatima su uvek prazni.

## Anti-ciljevi

- Pogoci ne smeju da uspore ili obore postojeći import i cron. Greška pri povlačenju pogodaka se loguje i preskače, a rezultat se i dalje upisuje.
- Rang liste, forma i profili ne smeju vući pogotke. `results` ostaje iste veličine.
- Pogoci se nikad ne pripisuju pogrešnom strelcu. Ako mapiranje nije sigurno, preskače se.

## Ograničenja (provereno 2026-12-05 na ISSF World Cup Final)

- `POST /Athletes/shotgroups` sa više `athleteRunningIds` vraća pogotke **samo jednog** sportiste. Zato ide **jedan POST po strelcu**, ne po delu takmičenja (doc iz istraživanja tu greši).
- `athleteRunningId` = `AthletesSeries[0].AthleteIdentifier.RunningId`. Adapter sada čuva samo `.Identifier` (= ISSF ID), pa `RunningId` treba dodati.
- Kvalifikacija: `competitionGroups` = 6×10 (serije). Finale AR/AP: 9 grupa (5, 5, 2×7). MK 3P: `type: "MultiStage"` sa `stageResults`.
- `coordinates` = `"x/y"` u mm, +y gore. Može biti null: pogodak se čuva, ali se ne crta.
- Nezvaničan API, bez auth (`Authorization: Bearer null`), samo sa servera. Može se promeniti bez najave.
- `.env.local` je produkciona baza. Migracije i skripte idu svesno (vidi memoriju).

## Pristupi (razmotreno)

- **A — tabela `result_shots`, jedan red po rezultatu i fazi, pogoci kao JSONB niz.** ✅ Izabrano. `results` ostaje lagana, pogoci se učitavaju samo kad trebaju, a re-import menja ceo red.
- B — pogoci u postojećem `qual_detail`/`final_detail`. ✗ Svaki upit koji vuče detalje vukao bi i ~60–90 koordinata, a JSON tipovi bi se izmešali.
- C — jedan red po pogotku. ✗ Oko 100× više redova i sporiji upisi, a SQL agregate preko svih strelaca niko ne traži. Može se izvesti iz A kasnije.

## Dizajn

### Podaci

```sql
result_shots (
  result_id  int  references results(id) on delete cascade,
  stage      varchar(10)  -- 'qual' | 'final' | 'elim'
  shots      jsonb not null,   -- Shot[]
  fetched_at timestamp default now(),
  primary key (result_id, stage)
)
```

`Shot = { n: number; g: number; s: number; w: number | null; i: boolean; x: number | null; y: number | null; t: string | null }`:
`n` je redni broj, `g` indeks grupe/serije od 0 (kod MultiStage tekući kroz sve stage-ove), `s` decimalni skor,
`w` ceo prsten ako ga SIUS daje, `i` inner ten, `x`/`y` mm od centra (+y gore), `t` UTC timestamp.
Ključevi su kratki jer ih je mnogo. Eliminacija ima jednu rundu po rezultatu (`elim_round` je na `results`), pa joj je dovoljan `stage='elim'`.

### Povlačenje

1. `fetchSiusSeries` dodatno vraća `siusAthleteRunningId` i `subEventId` (za svaku fazu se zna iz koje je pod-faze došla).
2. Nova funkcija u adapteru: `fetchSiusShots(comp, event, subEvent, runningId, group)` vraća `Shot[]` ili `[]`. Parsiranje skora i koordinata je po istraživačkom doc-u. MultiStage se poravnava u jedan niz.
3. Novi modul `apps/web/src/lib/shots-sync.ts`: `syncCompetitionShots(competitionId, opts)`. Za takmičenje sa `sius_id`:
   - povlači SIUS podatke istim putem kao import (`fetchLiveSiusResults`, isto dodeljivanje mečeva i datuma),
   - svaki SIUS red mapira na postojeći red u `results` preko `(competition, disciplina, kategorija, competition_event po datumu meča, strelac)`. Strelac se nalazi istim `matchAthlete` pravilom kao u importu (prvo ISSF ID = `Identifier`), samo `exact` pogodak,
   - preskače redove koji u `result_shots` već postoje za tu fazu (osim uz `force`),
   - povlači pogotke sa malom paralelnošću (npr. 4) i upisuje sa `on conflict (result_id, stage) do update`.
   Rezultat se upisuje odvojeno od importa (dva koraka), pa ni import ni review UI ne moraju da nose SIUS ID-eve.
4. Pozivi:
   - posle commit-a SIUS importa (admin), ne blokirajući: greška se loguje,
   - u live cronu, samo za faze čiji je SIUS state `Finished`, i samo za one koji još nemaju pogotke. Tako live ne pravi stotine POST-ova svakih par minuta,
   - skripta `apps/web/scripts/backfill-shots.ts` (`pnpm --filter @shootermarkt/web db:backfill-shots`): sva takmičenja sa `sius_id`, od najnovijeg ka najstarijem, sa pauzom između takmičenja, i opcijama `--competition <id>` i `--dry-run`.

### Prikaz

- Komponenta `TargetPlot` (SVG u mm) po istraživačkom doc-u: prstenovi, crni krug, rupe veličine kalibra, `cy = -y`, auto-zoom, MPI krst i krug grupe. Boja rupe zavisi od skora.
- Geometrija mete postoji za vazdušnu pušku, vazdušni pištolj i MK pušku 50 m. Za ostale discipline (25 m, 50 m pištolj) pogoci se čuvaju, ali se meta ne crta dok ne dodamo spec.
- U `ResultDetailPanel`, ako rezultat ima pogotke: meta za fazu (kvalifikacija / finale) sa izborom "ceo meč" ili serija 1…N. Uz metu idu MPI pomak (levo/desno/gore/dole u mm) i veličina grupe.
- Pogoci se učitavaju tek kad se panel otvori (route `GET /api/results/[id]/shots`), jer istorija ima mnogo redova i ne sme sve unapred da vuče.

### Odluke posle recenzije (moje, za proveru)

- **Kvalifikacija u više pod-faza** (25 m precizna + brza, SPW/RFP): POST ide za svaku pod-fazu u kojoj se strelac pojavljuje, pa se nizovi spajaju po redosledu pod-faza. `g` i `n` teku dalje. Adapter zato vraća listu `subEventId`-eva po fazi, ne jedan.
- **Vercel vremenski limit / CPU**: delimičan sync je u redu. U cronu i posle importa sync radi najviše N rezultata po pozivu (npr. 40), preko `after()`. Pošto preskače rezultate koji već imaju pogotke, sledeći poziv nastavlja gde je prethodni stao. Veliki posao radi backfill skripta lokalno.
- **SIUS ne vrati ništa** (uklonjeno takmičenje, strelac bez pogodaka): upisuje se red sa praznim `shots` i `fetched_at`, da se isti rezultat ne pokušava stalno. Ponovo se pokušava samo uz `--force`. UI prazan niz tretira kao "nema pogodaka".

## Ostavljeno builder-u

Tačan izgled kontrola mete i boje, paralelnost i pauze u backfillu, keširanje route-a, i da li `result_shots` treba indeks pored PK.

## Dopuna 2026-12-05: live pogoci na zahtev

Odobreno posle prve implementacije.

- **Dok faza traje** cron ne povlači pogotke. Uz rezultat upisuje `refs` (ShotRef[]) i `live_key`: otisak strelca sa rang liste (zbir | serije | unutrašnje desetke), samo kad se promeni. Ne pravi nijedan dodatni SIUS poziv.
- **Kad neko otvori strelca** (`GET /api/results/[id]/shots`), za fazu koja nije `complete`:
  - `shots_key === live_key` → vraćaju se sačuvani pogoci, bez SIUS poziva;
  - inače se pogoci povlače za tog strelca, upisuju se sa `shots_key = live_key` i vraćaju.
  Meta zato nikad ne ide ispred rang liste.
- **Kad se faza završi** (sve pod-faze `Finished`, za kvalifikaciju i `qualComplete`), cron u `after()`, sa budžetom, povuče sve strelce te faze i upiše `complete = true`. Posle toga se sve čita iz baze, sa dugim kešom.
- **Pravilo preskakanja** je sada „preskoči ako je `complete`" (ranije „ako red postoji"). Delimični pogoci se više ne zamrzavaju.
- **Klijent** osvežava metu na 30 s dok je otvorena i dok bar jedna faza nije `complete`.
- **Prikaz:**
  - **stranica takmičenja, detalji strelca (sheet/panel):** meta uvek vidljiva;
  - **stranica takmičenja, rašireni red:** dugme sa ikonicom mete (lucide `Target`) dodatno raširi red i tek tada učita metu;
  - **profil strelca, rašireni red:** meta podrazumevano prikazana, dugme je sakriva.
- **Šema:** `result_shots` dobija `refs jsonb not null default '[]'`, `live_key varchar(120)`, `shots_key varchar(120)` i `complete boolean not null default false`. Migracija 0061 još nije primenjena, pa se regeneriše.
- **Ograničenje** (ponytail): promašaj (0) ne menja zbir ni serije, pa ne menja otisak. Takav pogodak se pojavi tek sa sledećim pogotkom ili na kraju faze.
