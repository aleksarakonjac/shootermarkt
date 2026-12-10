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
2. samo na takmičenju gde su svi u uzrasnim grupama (ODF „Regulars“ je prazan): iz godišta strelca u bazi;
3. inače se rezultat **ne upisuje** (pogrešna kategorija bi ostala u bazi) i operater dobija poruku u relay-u.

Rang u živim listama računa sajt (zbir → unutrašnje desetke → serije od poslednje). Poklapa se sa
SiusRank-ovim za sve strelce sa istim brojem hitaca; konačan rang uvek dolazi iz zvanične ODF liste.

## Pre takmičenja (jednom)

1. SiusRank → Settings: `OdfServerPort` 4100, `StartInternalMqttBroker` uključen (podrazumevano jeste).
2. Relay → Podešavanja: adresa sajta, token, SiusRank adresa `127.0.0.1`, ODF port 4100, MQTT port 1883.
3. Relay → izaberi takmičenje (ili „Napravi novo“).

## Na dan takmičenja

1. Upali SiusRank, pa relay. Redosled nije bitan, relay se sam ponovo povezuje.
2. Proveri tri svetla: **SiusRank ODF**, **SiusRank uživo** i **Sajt** treba da budu zelena.
3. **Kad je startna lista unesena, otvori jednom rang listu svake grupe** (Regulars, U16, U18, U21…).
   Posle toga radi kako inače radiš, a sajt prikazuje sve grupe uživo.
4. Na kraju faze objavi zvanične liste (UNOFFICIAL/OFFICIAL) kao i inače. One zamenjuju žive podatke.

## Šta ako…

| Problem | Šta se dešava | Šta radiš |
|---|---|---|
| MQTT svetlo crveno | ODF radi kao do sada; uživo samo otvorena grupa | ništa hitno; proveri `StartInternalMqttBroker` posle takmičenja |
| ODF svetlo crveno | MQTT i dalje šalje uživo za grupe koje sajt već zna | proveri `OdfServerPort`; zvanične liste stižu kad se ODF vrati |
| Poruka „strelci bez poznate grupe“ | ti strelci se ne prikazuju uživo | otvori rang listu njihove grupe jednom |
| Sajt crven (nema interneta) | relay čuva poslednje stanje i šalje sve čim se veza vrati (na 30 s šalje sve iznova) | ništa |
| Relay se ugasi ili restartuje | sajt čuva sve strelce koje je već video | samo ga ponovo upali |
| Bilo šta drugo | relay se gasi bez uticaja na SiusRank | ugasi relay i nastavi takmičenje; rezultati se kasnije unose iz biltena |

## Rezervni putevi (bez koda u relay-u, za sada)

- **Exports folder** (`Exports/<disciplina>/<faza>/Shots/<broj>.csv`): SiusRank piše fajlove samo za aktivnu smenu,
  pa nije pouzdan za uživo.
- **Bilten (PDF) posle takmičenja**: admin import, kao i ranije.

Test na kom se zasniva ovaj protokol: replay WYC 2026 ARW u VM-u (2026-12-09), 3 smene, U16/U18/U21, bez
otvorenih lista. MQTT je pokrio svih 83 strelca odmah. ODF nije poslao nijednu grupu.
