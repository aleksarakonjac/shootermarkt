# Pogoci na meti — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Čuvati svaki SIUS pogodak (skor, x/y mm) po rezultatu i fazi, i nacrtati metu u detaljima rezultata.

**Architecture:** Nova tabela `result_shots` (PK `result_id, stage`, JSONB niz pogodaka). SIUS adapter uz svaki red rang liste nosi reference (`ShotRef`) potrebne za `POST /Athletes/shotgroups`. Modul `shots-sync.ts` posle upisa rezultata mapira SIUS redove na postojeće `results` redove i upisuje pogotke, ograničeno po pozivu. Isti modul pozivaju import commit, live cron i backfill skripta. UI: čista geometrija u `lib/target.ts`, SVG `TargetPlot`, lazy fetch kroz `GET /api/results/[id]/shots`.

**Tech Stack:** TypeScript, Next.js 15 App Router (`after()` iz `next/server`), Drizzle 0.45 + Postgres (Supabase), vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-pogoci-na-meti-design.md`

## Global Constraints

- SIUS baza: `https://shootingsportscloud.com:8594/api/v1`; shotgroups poziv: `POST /Athletes/shotgroups`, headeri `Authorization: Bearer null`, `Content-Type: application/json`, `Accept: application/json`; samo sa servera.
- **Jedan POST po strelcu po pod-fazi** — API sa više `athleteRunningIds` vraća samo prvog.
- `athleteRunningId` = `AthletesSeries[0].AthleteIdentifier.RunningId` (ne `.Identifier`).
- Koordinate `"x/y"` u mm, +y GORE; pri crtanju `cy = -y`. Null/prazne koordinate → `x`/`y` = null, pogodak se čuva, ne crta.
- `Shot = { n, g, s, w, i, x, y, t }` tačno ovim kratkim ključevima (spec).
- `stage` ∈ `'qual' | 'final' | 'elim'`.
- Relay (ODF), PDF, ISSF, Excel, mixed team, ESC Solo, sighting shots: van opsega.
- Greška pri povlačenju pogodaka nikad ne obara import/cron — loguje se i preskače.
- Pogoci se nikad ne vuku u rang/forma/profil upitima; samo kroz `/api/results/[id]/shots` i sync.
- Mapiranje strelca samo `kind === "exact"`; inače preskoči.
- SIUS ne vrati ništa → upiši red sa `shots = []`; ponovni pokušaj samo uz `force`.
- Limit po pozivu u cronu/posle importa: `40` rezultata.
- `.env.local` je PRODUKCIONA baza: `db:migrate` i skripte se ne pokreću bez eksplicitnog odobrenja korisnika.
- Skripte se pokreću kroz `pnpm --filter @shootermarkt/web <script>`, ne sirovi `npx`.

## Review Focus

1. **Kvalifikacija u dve pod-faze (SPW/RFPM precizna + brza) i zbirna lista uz partiju** — jedan strelac ima više `ShotRef`; očekuje se spoj bez duplikata (dedup po SIUS `shotId`) → test u Task 2 (`mergeShotGroups`).
2. **Ponovljen meč iste discipline (`ARM#2`, `competition_event` po datumu)** — pogoci drugog dana ne smeju pasti na prvi dan → test u Task 4 (`planShotTargets`).
3. **Imenjak / strelac bez ISSF ID-a u istom takmičenju** — samo `exact` poklapanje među strelcima koji već imaju rezultat u tom takmičenju/disciplini/kategoriji → test u Task 4.
4. **MultiStage (MK 3P: `stageResults`)** — sve serije svih stavova redom, `g` tekući → test u Task 2.
5. **Rezultat bez koordinata ili sa jednim pogotkom** — meta se crta bez rupa, MPI/grupa se ne računaju za < 2 tačke → test u Task 6.

---

### Task 1: Šema `result_shots` + migracija

**Files:**
- Modify: `packages/db/src/schema.ts` (posle `results` tabele, ~red 620)
- Create: `packages/db/drizzle/0061_*.sql` (generiše drizzle-kit)

**Interfaces:**
- Produces:
  ```ts
  export type ShotStage = "qual" | "final" | "elim";
  export type Shot = { n: number; g: number; s: number; w: number | null; i: boolean; x: number | null; y: number | null; t: string | null };
  export const resultShots // pgTable "result_shots": resultId (result_id int not null FK results.id on delete cascade),
                           // stage varchar(10) $type<ShotStage> not null, shots jsonb $type<Shot[]> not null,
                           // fetchedAt (fetched_at timestamp not null default now()); primaryKey({ columns: [resultId, stage] })
  ```

- [ ] **Step 1:** Dodaj tipove i tabelu u `schema.ts` (import `primaryKey` iz `drizzle-orm/pg-core`).
- [ ] **Step 2:** `pnpm --filter @shootermarkt/db db:generate` → nov fajl `0061_*.sql` sa `CREATE TABLE "result_shots"`, PK i FK `ON DELETE cascade`. Proveri da SQL ne dira druge tabele.
- [ ] **Step 3:** `pnpm --filter @shootermarkt/web exec tsc --noEmit` → bez grešaka.
- [ ] **Step 4:** **Ne pokretati `db:migrate`.** Zabeleži u izveštaju da migraciju primenjuje korisnik.
- [ ] **Step 5: Commit** `feat(db): add result_shots table`

---

### Task 2: Parsiranje i povlačenje pogodaka u adapteru

**Files:**
- Create: `packages/adapters/src/sius/shots.ts`
- Create: `packages/adapters/src/sius/__fixtures__/shotgroups-arm-qual.json`, `shotgroups-arm-final.json`
- Test: `packages/adapters/src/sius/shots.test.ts`
- Modify: `packages/adapters/package.json` (exports: `"./sius/shots": "./src/sius/shots.ts"`)

**Interfaces:**
- Consumes: `Shot` iz `@shootermarkt/db/schema`.
- Produces:
  ```ts
  export interface ShotRef { eventId: string; subEventId: string; runningId: string; shooterGroup: string; state: string }
  export interface SiusShotsResponse { type?: string; competitionGroups?: { shots: RawShot[] }[]; stageResults?: { stageName: string; competitionGroups?: { shots: RawShot[] }[] }[] }
  export function parseShotGroups(resp: SiusShotsResponse): (Shot & { id: string | null })[]   // id = SIUS shotId, samo za dedup
  export function mergeShotGroups(parts: (Shot & { id: string | null })[][]): Shot[]           // spaja delove po redu, dedup po id, renumeriše n (1..) i g (tekući kroz delove), skida id
  export async function fetchSiusShots(compUuid: string, ref: ShotRef): Promise<(Shot & { id: string | null })[]>
  ```

- [ ] **Step 1: Fixture-i.** Snimi pravi odgovor (ISSF World Cup Final 2026, AR muškarci) i skrati na prvog strelca:
  ```bash
  B=https://shootingsportscloud.com:8594/api/v1; C=c97647d7-e18d-471b-9611-4ee5adb2943e; E=34f6421f-b7eb-4a84-947d-2586fea0f8c2
  # qual P=2dcc3d66-8f0c-41c9-ba47-933e0a31a2a4, final P=3c46b9fe-80f1-4bc5-a333-55410135808c
  # 1) GET $B/pub/series?runningCompetitionId=$C&runningCompetitionEventId=$E&subEventId=$P&shooterGroup=Regulars&teamKind=Individual → uzmi Series-Individual[0].AthletesSeries[0].AthleteIdentifier.RunningId
  # 2) POST $B/Athletes/shotgroups {"runningCompetitionId":C,"runningCompetitionEventId":E,"subEventId":P,"shooterGroup":"Regulars","teamKind":"Individual","athleteRunningIds":[ID]}
  ```
  Qual ima 6 grupa × 10, final 9 grupa (5,5,2×7).
- [ ] **Step 2: Failing testovi** (`shots.test.ts`):
  - `parseShotGroups(qual)` → dužina 60; `[0]` = `{ n: 1, g: 0, s: 10.5, i: true, x: -0.97, y: 0.38 }` (+ `t` string); `[59].g === 5`.
  - `parseShotGroups(final)` → dužina 24; `g` poslednjeg = 8.
  - Skor: `scores: ["10x","10.6"]` → `s: 10.6, w: 10, i: true`; `scores: ["9"]` → `s: 9, w: 9, i: false`; `score: "10.1"`, bez `scores` → `s: 10.1, w: 10`.
  - Koordinate `null`, `""`, `"abc/1"` → `x: null, y: null`.
  - MultiStage: `{ type:"MultiStage", stageResults:[{stageName:"Kneeling",competitionGroups:[{shots:[a,b]}]},{stageName:"Prone",competitionGroups:[{shots:[c]}]}] }` → `g` = `[0,0,1]`, `n` = `[1,2,3]`.
  - `mergeShotGroups([[A1,A2],[A1,A2]])` (isti `id`, zbirna lista + partija) → 2 pogotka.
  - `mergeShotGroups([[P1..P30 g0..2],[R1..R30 g0..2]])` (precizna + brza, različiti `id`) → 60 pogodaka, `n` 1..60, `g` 0..5.
- [ ] **Step 3:** `pnpm --filter @shootermarkt/adapters test shots` → FAIL (modul ne postoji).
- [ ] **Step 4:** Implementiraj `shots.ts`. Skor po pravilu iz spec-istraživanja (decimalni = deo sa `.`, ceo = bez `.`, sufiks `x` = inner; fallback `w = floor(s)`). `fetchSiusShots`: timeout 10 s, 1 retry na mrežnu grešku/5xx; vraća `[]` na 4xx ili prazan odgovor.
- [ ] **Step 5:** `pnpm --filter @shootermarkt/adapters test shots` → PASS.
- [ ] **Step 6: Commit** `feat(adapters): parse SIUS shotgroups`

---

### Task 3: `ShotRef` na SIUS redovima

**Files:**
- Modify: `packages/adapters/src/sius/public-adapter.ts` (`SiusLiveResult`, `RawAthleteSeries`, `fetchSiusSeries`, `dedupeQualRows`, `fetchLiveSiusResults`, `SiusLiveData`)
- Test: `packages/adapters/src/sius/public-adapter.test.ts`

**Interfaces:**
- Consumes: `ShotRef` iz Task 2.
- Produces:
  - `SiusLiveResult.shotRefs?: ShotRef[]` — popunjava `fetchSiusSeries` (jedan ref: `eventId`, `subEventId`, `runningId` iz `AthleteIdentifier.RunningId`, `shooterGroup` stvarno korišćene grupe, `state` pod-faze). Nema ref ako `RunningId` fali.
  - `fetchSiusSeries(compUuid, eventUuid, subEventUuid, opts & { state?: string })` — `state` se prosleđuje u ref.
  - `dedupeQualRows` zadržani red dobija `shotRefs` = unija refova svih duplikata, redom pojavljivanja (redosled pod-faza).
  - `SiusLiveData` nepromenjen osim što redovi nose `shotRefs`. Relay (`relayToSiusData`) ne postavlja `shotRefs` → sync ih prirodno preskače.

- [ ] **Step 1: Failing test:** `dedupeQualRows` sa dva reda istog `siusAthleteId` (refovi `sub-A`, `sub-B`) → jedan red, `shotRefs.map(r => r.subEventId)` = `["sub-A","sub-B"]`; postojeći testovi dedup-a i dalje prolaze.
- [ ] **Step 2: Failing test:** `fetchSiusSeries` (mock `fetch` sa minimalnim `Series-Individual` redom gde je `AthleteIdentifier: { Identifier: "SHNSRB...", RunningId: "run-1" }`) → `shotRefs[0]` = `{ eventId, subEventId, runningId: "run-1", shooterGroup: "Regulars", state: "Finished" }`.
- [ ] **Step 3:** `pnpm --filter @shootermarkt/adapters test` → nova dva FAIL.
- [ ] **Step 4:** Implementiraj. `pubSeries` treba da vrati i grupu koja je dala redove (Junior → Regulars fallback), da ref nosi pravu grupu. U `fetchLiveSiusResults` prosledi `state: sub.state` za qual, elim i final pozive.
- [ ] **Step 5:** `pnpm --filter @shootermarkt/adapters test` → PASS (svi).
- [ ] **Step 6: Commit** `feat(adapters): carry shot refs on SIUS rows`

---

### Task 4: `shots-sync` — mapiranje na rezultate i upis

**Files:**
- Create: `apps/web/src/lib/shots-sync.ts`
- Test: `apps/web/src/lib/shots-sync.test.ts`
- Modify: `apps/web/src/lib/sius-import.ts` — izvezi `splitEventCode` (bez promene ponašanja)

**Interfaces:**
- Consumes: `fetchLiveSiusResults`, `parseSiusMatchKey`, `SiusLiveData` (adapter); `fetchSiusShots`, `mergeShotGroups`, `ShotRef` (Task 2); `resultShots`, `Shot`, `ShotStage` (Task 1); `matchAthlete` iz `@shootermarkt/db/name-match`; `matchEventName` iz `@/lib/match-name`; `splitEventCode` iz `@/lib/sius-import`.
- Produces:
  ```ts
  export interface ResultCandidate { resultId: number; shooterId: number; disciplineCode: string; category: string; competitionEventName: string | null;
                                     firstName: string; lastName: string; nationality: string | null; issfId: string | null; previousLastNames?: string[] | null; previousFirstNames?: string[] | null }
  export interface ShotTarget { resultId: number; stage: ShotStage; refs: ShotRef[] }
  /** Čista funkcija: SIUS podaci + postojeći rezultati takmičenja → šta treba povući. Samo exact poklapanja, samo refovi sa state "Finished" kad je onlyFinished. */
  export function planShotTargets(siusData: Map<string, SiusLiveData>, candidates: ResultCandidate[], opts?: { onlyFinished?: boolean }): ShotTarget[]
  export async function syncCompetitionShots(competitionId: number, opts?: { siusData?: Map<string, SiusLiveData>; limit?: number; force?: boolean; onlyFinished?: boolean; dryRun?: boolean }):
    Promise<{ planned: number; fetched: number; empty: number; skipped: number; errors: number }>
  ```
  Pravila `planShotTargets`: ključ SIUS mape → `parseSiusMatchKey` → `splitEventCode` daje `{ code, category }`; ime meča = `matchEventName(match, data.date)` kad je `(data.matchCount ?? 1) > 1 && data.date`, inače `null`. Kandidati se filtriraju na isti `disciplineCode`, `category` i `competitionEventName`, pa `matchAthlete(r.siusAthleteId, r.firstName, r.lastName, r.nation, filtrirani.map(c => ({ ...c, id: c.shooterId })))` — samo `exact`; vraćeni `id` (shooterId) → `resultId` tog kandidata. `qual` → `stage:'qual'`, svaki `elim[].results` → `'elim'`, `final` → `'final'`. Red bez `shotRefs` se preskače.
  `syncCompetitionShots`: učitaj takmičenje (`siusId`; bez njega vrati nule), kandidate (join `results`→`shooters`→`disciplines`→`competition_events`), `siusData` (ako nije prosleđen: `fetchLiveSiusResults(siusId, svi SIUS kodovi kandidata)` — kodove pravi `siusEventCodes(code, category)` iz `@/lib/sius-event-code`); izbaci mete koje već imaju red u `result_shots` (osim `force`); uzmi prvih `limit`; za svaku: `mergeShotGroups(await Promise.all(refs.map(fetchSiusShots)))`, paralelno najviše 4 mete; upsert `onConflictDoUpdate` na `(resultId, stage)` sa `shots`, `fetchedAt = now()`. Greška po meti → `errors++`, `console.error`, nastavi.

- [ ] **Step 1: Failing testovi** za `planShotTargets` (bez baze):
  - jedan ARM kval. red sa `siusAthleteId: "SHNSRB1"`, kandidat sa `issfId: "SHNSRB1"`, `competitionEventName: null` → `[{ resultId, stage: "qual", refs }]`.
  - `ARM#2` sa `matchCount: 2, date: "2026-11-02"` mapira se samo na kandidata čiji je `competitionEventName === matchEventName(2, "2026-11-02")`, ne na kandidata prvog dana.
  - dva kandidata sa istim imenom, oba bez `issfId`, SIUS red bez ID-a → poklapanje nije `exact` → `[]`.
  - kandidat iz druge kategorije (`junior` za `ARMJ`) ne prima seniorske pogotke.
  - `onlyFinished: true` i ref sa `state: "InCompetition"` → meta izostavljena.
  - red bez `shotRefs` (relay) → `[]`.
- [ ] **Step 2:** `pnpm --filter @shootermarkt/web test shots-sync` → FAIL.
- [ ] **Step 3:** Implementiraj `planShotTargets`, pa `syncCompetitionShots`.
- [ ] **Step 4:** `pnpm --filter @shootermarkt/web test shots-sync` → PASS; `pnpm --filter @shootermarkt/web exec tsc --noEmit` → čisto.
- [ ] **Step 5: Commit** `feat(web): sync SIUS shots into result_shots`

---

### Task 5: Pozivi — import commit, live cron, backfill skripta

**Files:**
- Modify: `apps/web/src/app/api/admin/import/commit/route.ts`
- Modify: `apps/web/src/lib/live-process.ts` (posle upserta rezultata, SIUS grana)
- Create: `apps/web/scripts/backfill-shots.ts`
- Modify: `apps/web/package.json` (`"db:backfill-shots": "tsx --env-file=../../.env.local scripts/backfill-shots.ts"`)

**Interfaces:**
- Consumes: `syncCompetitionShots` (Task 4); `after` iz `next/server`.

- [ ] **Step 1: Commit route.** Posle uspešnog `commitImportReview`, ako je `payload.source === "sius_import"`: `after(() => syncCompetitionShots(result.competitionId, { limit: 40 }).catch(console.error))`. Odgovor se ne menja.
- [ ] **Step 2: Live cron.** U `processCompetition`, samo kad je korišćen SIUS (ne `relayUnits`) i posle upserta: `await syncCompetitionShots(competitionId, { siusData, limit: 40, onlyFinished: true }).catch(e => console.error("[cron] shots", e))` — prosleđuje već povučen `siusData`, bez novih GET-ova rang lista.
- [ ] **Step 3: Backfill skripta.** Argumenti: `--competition <id>`, `--force`, `--dry-run`, `--limit <n>` (default bez limita). Bez `--competition`: sva takmičenja sa `scius_id IS NOT NULL`, `ORDER BY date DESC`, 2 s pauze između takmičenja; po takmičenju štampa `planned/fetched/empty/skipped/errors`. Pre rada štampa host iz `DATABASE_URL` i u ne-`--dry-run` režimu traži potvrdu `y` na stdin.
- [ ] **Step 4: Provera.** `pnpm --filter @shootermarkt/web exec tsc --noEmit` čisto; `pnpm --filter @shootermarkt/web test` prolazi. Skriptu **ne pokretati** nad bazom — pokretanje je korisnikov korak posle primene migracije (`--dry-run` jednog takmičenja je prvi predlog).
- [ ] **Step 5: Commit** `feat(web): fetch shots after import, in cron, and via backfill`

---

### Task 6: Geometrija mete (čista logika)

**Files:**
- Create: `apps/web/src/lib/target.ts`
- Test: `apps/web/src/lib/target.test.ts`

**Interfaces:**
- Consumes: `Shot` (Task 1).
- Produces:
  ```ts
  export interface TargetSpec { tenMm: number; stepMm: number; blackMm: number; caliberMm: number; innerTenMm: number | null; minViewRing: number }
  export function targetSpecFor(disciplineCode: string): TargetSpec | null   // AR* → air_rifle; AP* → air_pistol; R3P*/RPR* bez "300" → smallbore; ostalo null
  export function ringRadiusMm(s: TargetSpec, ring: number): number          // (tenMm + (10 - ring) * stepMm) / 2
  export function viewRadiusMm(s: TargetSpec, extentMm: number): number      // najmanji ceo prsten sa r ≥ extent*1.3, ne uži od minViewRing, max ring 1
  export function groupStats(shots: Shot[]): { mpi: { x: number; y: number }; groupMm: number } | null  // null kad < 2 tačke sa koordinatama
  export function scoreBand(s: number, decimals: boolean): "top" | "ten" | "nine" | "low"
  ```
  Vrednosti specova (spec tabela): air_rifle `{0.5, 5, 30.5, 4.5, null, 9}`, air_pistol `{11.5, 16, 59.5, 4.5, 5.0, 9}`, smallbore `{10.4, 16, 112.4, 5.6, 5.0, 9}`.
  `scoreBand`: decimalno `≥10.5 top`, `10.0–10.4 ten`, `9.x nine`, `<9 low`; celo `10 top`, `9 nine`, `<9 low`.

- [ ] **Step 1: Failing testovi:** `ringRadiusMm(airRifle, 10) === 0.25`, `ringRadiusMm(airRifle, 1) === 22.75`; `ringRadiusMm(airPistol, 10) === 5.75`; `viewRadiusMm(airRifle, 0.1)` = `ringRadiusMm(airRifle, 9)`; `viewRadiusMm(airRifle, 100)` = `ringRadiusMm(airRifle, 1)`; `groupStats` na `[(0,0),(3,4)]` → `mpi {1.5, 2}`, `groupMm 5`; `groupStats` sa jednim pogotkom ili svim `x: null` → `null`; `targetSpecFor("SPM") === null`, `targetSpecFor("R3P300M") === null`, `targetSpecFor("ARW")` = air_rifle; `scoreBand(10.5,true)="top"`, `(10.4,true)="ten"`, `(9.9,true)="nine"`, `(10,false)="top"`.
- [ ] **Step 2:** `pnpm --filter @shootermarkt/web test target` → FAIL.
- [ ] **Step 3:** Implementiraj.
- [ ] **Step 4:** `pnpm --filter @shootermarkt/web test target` → PASS.
- [ ] **Step 5: Commit** `feat(web): target geometry helpers`

---

### Task 7: API route, `TargetPlot` i prikaz u `ResultDetailPanel`

**Files:**
- Create: `apps/web/src/app/api/results/[id]/shots/route.ts`
- Create: `apps/web/src/components/result-display/TargetPlot.tsx` (`"use client"`)
- Create: `apps/web/src/components/result-display/ResultShots.tsx` (`"use client"`, fetch + izbor faze/serije)
- Modify: `apps/web/src/components/result-display/ResultDetailPanel.tsx` (novi opcioni prop `resultId?: number`; renderuje `<ResultShots>` kad ga ima)
- Modify: `apps/web/src/components/result-display/ResultsHistoryTable.tsx:340` (prosledi `resultId={r.id}`)
- Modify: globalni CSS koji već nosi teme (tokeni `--target-card`, `--target-ink`, `--target-dim`, klase `.target__*` iz spec-istraživanja; svetla i tamna tema)
- Test: `apps/web/src/components/result-display/TargetPlot.test.tsx`

**Interfaces:**
- Consumes: `resultShots`, `Shot`, `ShotStage` (Task 1); `targetSpecFor`, `ringRadiusMm`, `viewRadiusMm`, `groupStats`, `scoreBand` (Task 6).
- Produces:
  - `GET /api/results/[id]/shots` → `200 { stages: { stage: ShotStage; shots: Shot[] }[] }` (prazni nizovi izostavljeni; nepostojeći rezultat → `{ stages: [] }`); `Cache-Control: public, s-maxage=86400, stale-while-revalidate=604800`. Nevalidan `id` → 400.
  - `TargetPlot({ shots: Shot[]; disciplineCode: string; decimals: boolean; showGroup?: boolean })` — `null` kad `targetSpecFor` vrati `null`.
  - `ResultShots({ resultId: number; disciplineCode: string; decimals: boolean })` — fetch pri mount-u; ništa ne renderuje dok nema pogodaka ili kad nema speca; tabovi faza (Kvalifikacija/Finale/Eliminacija, samo postojeće) i dugmad „Ceo meč" + „1…N" po `g`; ispod mete MPI pomak u mm (levo/desno, gore/dole) i grupa u mm.

- [ ] **Step 1: Failing testovi** (`TargetPlot.test.tsx`, Testing Library):
  - AR, 3 pogotka sa koordinatama → 3 `circle.target__hole`; `cy` prvog = `-y` (npr. `y: 0.38` → `cy="-0.38"`).
  - pogodak sa `x: null` se ne crta (2 sa koordinatama + 1 null → 2 rupe).
  - `disciplineCode="SPM"` → komponenta ne renderuje ništa.
  - `showGroup` sa ≥ 2 pogotka → postoji element `.target__group`; sa 1 pogotkom → ne postoji.
- [ ] **Step 2:** `pnpm --filter @shootermarkt/web test TargetPlot` → FAIL.
- [ ] **Step 3:** Implementiraj route, `TargetPlot` (SVG viewBox u mm po spec-istraživanju: karton, crni krug, prstenovi sa brojevima, inner ten isprekidano za pištolj/MK, rupe `r = caliberMm/2`, MPI krst + krug grupe), `ResultShots`, prop u panelu i prosleđivanje `r.id`. `aria-label` na SVG-u (npr. „Meta: 60 pogodaka").
- [ ] **Step 4:** `pnpm --filter @shootermarkt/web test` → PASS (sve, uključujući `best-series.test.tsx` — `resultId` je opcion).
- [ ] **Step 5: Vizuelna provera.** Posle primene migracije i backfilla jednog takmičenja (korisnikov korak), otvori profil strelca sa SIUS rezultatom u browser pane-u, raširi red: meta se vidi, „Ceo meč"/serije menjaju rupe, tamna tema čitljiva. Ako baza još nema pogotke, preskoči i navedi u izveštaju.
- [ ] **Step 6: Commit** `feat(web): draw shots on target in result details`

---

## Redosled i zavisnosti

Task 1 → 2 → 3 → 4 → 5 su lanac. Task 6 zavisi samo od Task 1; Task 7 od 1 i 6. Primena migracije `0061` i pokretanje backfilla su korisnikovi koraci (produkciona baza).
