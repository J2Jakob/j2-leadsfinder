# J2 Leadsfinder

En liten webbapp för att hitta potentiella kunder till J2 Digital i **SCB:s allmänna företagsregister** (AFR API, https://apiafr.scb.se/).

## Enklast: webbsidan (ingen server)

Öppna `j2-leadsfinder.html` i en webbläsare (dubbelklicka), eller lägg upp filen på valfritt webbhotell. Ange API-nyckeln när sidan frågar. Nyckeln och sparade leads lagras bara i den webbläsaren, så använd **Mina leads → Backup/Importera** för att flytta dem mellan datorer. Bygg om filen efter ändringar med `python3 web/build.py`.

## Alternativ: med Node-server

Kräver Node.js 18 eller senare. Inga paket behöver installeras.

1. Kopiera `.env.example` till `.env` och fyll i `SCB_API_KEY`.
2. Starta: `npm start`
3. Öppna http://localhost:3000

API-nyckeln stannar på servern och skickas aldrig till webbläsaren.
Om datorn går via en proxy (vanligt i företagsnät), starta med `NODE_USE_ENV_PROXY=1 npm start` (Node 22.21+).

## Funktioner

- **Filter:** bransch (SNI 2025, sök på text, kod, kodprefix som `56` eller avdelning `A–U`), län, kommun, antal anställda, omsättning, bolagsform, startdatum och namn.
- **Snabbval** för vanliga målgrupper (restauranger, hantverkare, skönhet och hälsa, mäklare, byråer, e-handel, nystartade AB m.m.). Ändra dem i `PRESETS` i `public/app.js`.
- **Leadspoäng 0–100** utifrån storlek, omsättning, kontaktuppgifter, arbetsgivarstatus, bolagsform och hur nystartat företaget är. Håll muspekaren över poängen för att se varför. Ändra viktningen i `scoreLead()` i `server.js`.
- **Detaljvy** med alla branscher, arbetsställen och snabblänkar (Google för att hitta webbplats, Allabolag, LinkedIn, karta).
- **Mina leads:** spara leads, sätt status (Ny → Kontaktad → Möte bokat → Offert skickad → Kund / Ej intresserad), webbplats, kontaktperson och anteckningar. Sparas i `data/leads.json`.
- **CSV-export** (semikolonseparerad med BOM, så den öppnas rätt i svensk Excel).

## Så fungerar sökningen

SCB:s API kan bara filtrera på **en** dimension per anrop (t.ex. bransch *eller* kommun). Appen räknar därför först hur många företag varje valt filter ger, hämtar den minsta mängden (5 000 åt gången) och filtrerar resten lokalt. Ju smalare urval (en kommun och några branscher), desto snabbare. Om urvalet är större än "Max poster" visas en varning om att bara en del gåtts igenom.

SCB spärrar nyckeln en stund vid för många anrop (HTTP 429). Därför gör appen ett anrop i taget med en kort paus, cachar svar i 6 timmar och kodtabeller i 7 dagar.

API:t uppdateras varje natt 04:00–04:30 och är då inte tillgängligt.

## Regler att följa vid kontakt

- Filtret **Exkludera reklamspärrade** är på som standard. Företag som frånsagt sig reklam ska inte få direktreklam.
- Spärr för telefon (telemarketing/NIX) och e-post visas som röda taggar. Respektera dem.
- **Enskilda firmor** (bolagsform 10) är fysiska personer, så uppgifterna är personuppgifter enligt GDPR. Tänk på laglig grund, informationsplikt och gallring om ni bearbetar dem.
- Följ SCB:s användarvillkor för API:t.
