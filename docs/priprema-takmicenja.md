# Priprema takmičenja za live rezultate

Šablon koji se ponavlja za svako domaće takmičenje koje ide uživo preko Shootermarkt Relay-a.
Cilj: ujutru operater samo upali Relay, a sajt već zna ko gađa, u kojoj disciplini i kategoriji.

Mesto na sajtu: **Admin → Live relay → Priprema takmičenja**.

---

## 1. Šta dobijamo od SIUS operatera

Folder takmičenja iz SiusRank-a (npr. `GP BG 2026/`). Potreban je samo **`Exports/`**.

| Fajl | Šta je | Da li ga koristimo |
|---|---|---|
| `Exports/10m/<EV>/3_QUAL/<EV>.Q.stl.csv` | startna lista događaja (startni broj, prezime, ime, nacija, klub, smena, mesto) | **DA**: jedini fajl koji sajt čita |
| `Exports/10m/<EV>/5_FINAL/` | događaj ima finale | samo informacija u pregledu |
| `Exports/10m/<EV>/ShootEventDescriptor.txt` | naziv i kod događaja, pol, status | ne (kod je već u imenu fajla) |
| `Exports/10m/<EV>/3_QUAL/Q…<EV>.0.001.odf.xml/.csv/.pdf` | ista startna lista u ODF/CSV/PDF obliku | ne |
| `Exports/ChampionshipDescriptor.txt` | naziv, mesto, datumi, verzija SiusRank-a | ne |
| `*.srkl`, `*.srkl-wal`, `*.srkl-shm` | SiusRank baza | **NE**: ne dira se, ne šalje se |
| `SiusRank.License.*.xml` | licenca operatera (sadrži mejl) | **NE**: nikad se ne šalje |
| Excel/PDF/DOC prijave i program | ručne tabele organizatora | samo rezerva (Excel), PDF/DOC ne |

`<EV>` je kod događaja: `A` + `R` (puška) / `P` (pištolj) + `J` (juniori, opciono) + `M`/`W`.
Primer: `ARJM` = vazdušna puška, juniori. Sajt iz koda dobija disciplinu (ARM) i kategoriju (JUNIORI).

Sajt čita samo 10m vazdušno oružje. Ostale događaje (50m, 25m…) preskače.

## 2. Šta sajt radi sa startnim listama

- Svaka `<EV>.Q.stl.csv` menja **samo svoj događaj**. Redosled učitavanja nije bitan, a ponovno učitavanje ništa ne kvari.
- Junior gađa i junior i senior događaj (ARJM + ARM). Pamte se oba, grupa je JUNIORI i strelac je uživo na obe liste.
- Strelac u **dve discipline** (npr. puška i pištolj) nema jednu disciplinu. SiusData rezerva ga ne svrstava sama;
  na adminu se javi upozorenje ako zatreba.
- Imena se porede sa profilima na sajtu. Ko nema siguran profil, dobija nov na prvom hicu, zato se imena srede **pre** meča.
- Grupe koje je admin ručno dodelio ostaju.

## 3. Takmičenje sa više dana (mečevi po danu)

Takmičenje koje traje više dana (datum od–do na sajtu) je **jedno takmičenje sa mečem po danu**, kao WYC i H&N Cup:
subota je „1. meč · 12.12.", nedelja „2. meč · 13.12.". Na profilu strelca to su dva nastupa sa svojim datumima,
i oba ulaze u formu posebno.

**Nazivi mečeva**: u Pripremi takmičenja, za višednevno takmičenje, upiši naziv svakog dana (npr. subota
„Trofej Beograda", nedelja „Velika nagrada Beograda"). Meč se vezuje za datum, pa naziv može da se menja i posle,
i rezultati ostaju uz njega. Prazno = „1. meč · 12.12.".

Kako sajt razlikuje dane (Relay sam ne zna za dane):
- dan = datum po beogradskom vremenu kada podaci stignu; pre prvog dana važi prvi meč, posle poslednjeg poslednji;
- liste i MQTT od ranijeg dana se ne koriste za današnji meč (iste jedinice ARM, ARJM… ne prepisuju jučerašnje rezultate);
- ODF lista napravljena ranijeg dana (Relay je drži u memoriji i ponovo šalje) se odbacuje.

Šta to traži od nas:
- **Startne liste drugog dana** učitaj tek kad se prvi dan završi (nova lista događaja zamenjuje staru).
- Ujutru drugog dana operater **restartuje Relay** (ili klikne Ažuriraj) i ne ostavlja otvorene jučerašnje rang liste u SiusRank-u.
- Miks ekipe još nemaju meč po danu (domaća višednevna takmičenja ih nemaju).

Ako je dan stvarno posebno takmičenje (drugi naziv, drugi organizator), napravi posebno takmičenje na sajtu; tada sajt
odbija podatke poslate na takmičenje drugog dana („Danas je … — izaberi njega u Relay-u").

## 4. Workflow

### Dan pre (admin)

1. **Takmičenje postoji na sajtu**: naziv, datum, mesto, nivo, bez ISSF/SIUS ID-a.
   Više dana = jedno takmičenje sa datumom od–do; svaki dan je meč (vidi 3).
   Relay vidi takmičenje od 2 dana pre do 2 dana posle datuma.
2. **Uzmi folder takmičenja** od operatera (može zip; raspakuj).
3. **Admin → Live relay → Priprema takmičenja**: izaberi takmičenje, pa **Izaberi Exports folder**.
   Pregled pokaže pronađene startne liste; klikni **Učitaj**.
4. **Proveri pregled**:
   - broj strelaca po događaju odgovara startnoj listi;
   - **Bez profila**: sredi imena (spoji sa postojećim profilom ili ostavi da se napravi nov);
   - **Dve discipline**: informacija; obično ne traži ništa.
5. Ako se startna lista promeni (dodat strelac, promena smene), ponovo učitaj folder. Menja se samo ono što se promenilo.

### Jutro takmičenja (operater)

1. Pokreni Shootermarkt Relay i klikni **Ažuriraj** ako nudi novu verziju.
2. Izaberi takmičenje (dana).
3. SiusRank radi normalno; Relay samo sluša. Prekidač **SiusData (rezerva)** može da bude uključen; ako SiusRank koči, isključi ga.
4. Ako admin nije učitao startne liste: prevuci `<EV>.Q.stl.csv` u polje **Prijave** u Relay-u, jednu po jednu
   (ili javi adminu da učita folder sa sajta).

### Tokom i posle (admin)

- Live relay: da li agent šalje, liste po događajima, poruke o strelcima.
- **Ispravi rezultate** na takmičenju za pogrešnu grupu, strelca, skor ili oznaku.

## 5. Kontrolna lista (kopiraj za svako takmičenje)

```
[ ] Takmičenje na sajtu (datum od–do tačan, bez ISSF/SIUS ID)
[ ] Višednevno: nazivi mečeva upisani
[ ] Višednevno: startne liste sledećeg dana učitane posle kraja prethodnog
[ ] Folder takmičenja od operatera
[ ] Exports folder učitan u Priprema takmičenja
[ ] Broj strelaca po događaju proveren
[ ] Imena bez profila sređena
[ ] Operater: Relay ažuriran, takmičenje izabrano
```
