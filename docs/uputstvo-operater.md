# Shootermarkt Relay: uputstvo za operatera

Relay šalje rezultate iz SiusRank-a na shootermarkt.com. Samo čita podatke i ništa ne menja u SiusRank-u.

## Jednom, pre prvog takmičenja

1. Na laptopu sa SiusRank-om preuzmi i instaliraj: [Shootermarkt-Relay-setup.exe](https://github.com/aleksarakonjac/shootermarkt/releases/latest/download/Shootermarkt-Relay-setup.exe).
   Ako Windows upozori na nepoznat program: **More info → Run anyway**.
2. Otvori **Podešavanja**, upiši token koji ti je Aleksa poslao i klikni **Sačuvaj**.

## Na svakom takmičenju

1. Otvori takmičenje u SiusRank-u i uključi dugmad **ODF** i **MQTT**.
   ![ODF i MQTT u SiusRank-u](../apps/sius-relay/ui/siusrank-dugmad.png)
2. Otvori Relay. Izaberi takmičenje i klikni **Koristi**. Ako ga nema na listi, klikni **Napravi novo**.
3. Prevuci tabelu prijava (Excel ili CSV sa startnim brojevima i grupama) u polje **Prijave**.
4. Proveri lampice na vrhu. Treba da budu zelene. „SiusRank uživo“ postaje zelena tek kad krenu hici.
5. Ostavi Relay uključen dok se takmičenje ne završi.

**Kad se disciplina završi:** u SiusRank-u otvori rang listu svake grupe (*Documents → Rank List Others → Approved → Rank List*). Tako na sajtu postaje zvanična.

**Finala i miks:** otvori rang listu finala (za miks *Rank List Team*) posle svakog ispadanja i na kraju. Bez toga sajt može da stane na pola finala.

Uživo idu samo vazdušna puška i pištolj na 10 m, pojedinačno i miks.

## Ako nešto nije zeleno

| Lampica | Šta da uradiš |
|---|---|
| SiusRank ODF | Uključi dugme **ODF** u SiusRank-u. |
| SiusRank uživo | Uključi dugme **MQTT** u SiusRank-u. Pre prvog hica je žuta i to je u redu. |
| Sajt | Proveri internet, token i da li je izabrano takmičenje. |

Ako Relay ne reaguje, zatvori ga i otvori ponovo. SiusRank ne diraj.

**Nova verzija:** klikni **Ažuriraj** pre ili posle gađanja, ne usred meča.
