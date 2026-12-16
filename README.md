# J2 Leadsfinder

En liten webbapp för att hitta potentiella kunder till J2 Digital i **SCB:s allmänna företagsregister** (AFR API, https://apiafr.scb.se/).

## Enklast: webbsidan (ingen server)

Öppna `j2-leadsfinder.html` i en webbläsare (dubbelklicka), eller lägg upp filen på valfritt webbhotell. Ange API-nyckeln när sidan frågar. Nyckeln och sparade leads lagras bara i den webbläsaren, så använd **Mina leads → Backup/Importera** för att flytta dem mellan datorer. Bygg om filen efter ändringar med `python3 web/build.py`.

## Webbanalys (bara i webbsidan)

- **Steg 1, hitta webbplatsen:** domänen hämtas från företagets e-postadress (`info@foretaget.se` ger `foretaget.se`). Gmail, Hotmail, Telia och liknande räknas som **Ingen egen domän**, vilket i sig är en signal. Ett **?** betyder att domänen inte liknar företagsnamnet, t.ex. för att den tillhör redovisningsbyrån. Kontrollera den i detaljvyn, där du också kan skriva in eller rätta domänen.
- **Steg 2, analysera:** knappen **Analysera webb** kör Google PageSpeed Insights (mobil) på markerade rader, eller på raderna på den aktuella sidan (max 40 per omgång). Resultatet blir ett **webbbehov 0–100** (högre betyder större förbättringsbehov) med säljargument: långsam mobil, ingen HTTPS, inte mobilanpassad, svag SEO, brister i tillgänglighet, saknad metabeskrivning och CMS (t.ex. WordPress). En sajt som inte svarar markeras **Svarar inte**.
- **Google API-nyckel:** gratis via Google Cloud Console. Aktivera *PageSpeed Insights API*, skapa en nyckel och klistra in den under **Inställningar**. Utan nyckel tar den delade gratiskvoten snabbt slut.
- Analyser cachas i webbläsaren i 14 dagar. Domän, webbbehov och problem följer med i CSV-exporten.

## Jobbannonser (bara i webbsidan)

Data hämtas från Arbetsförmedlingens öppna annons-API (JobTech JobSearch). Ingen nyckel behövs.

- **Signal i resultatet:** efter varje sökning matchas företagen (via organisationsnummer) mot aktuella annonser inom marknadsföring, digitalt/sociala medier och webb/e-handel. Träffar får taggen **Söker: …** och +15 i leadspoäng. Filtrera med **Signal → Söker digital kompetens nu**.
- **Inställningar i filterpanelen:** under **Jobbannonser** väljer du läge (Använd inte / Visa som signal / Bara företag som annonserar nu), annonsområden (marknadsföring, digitalt, webb, grafisk design, sälj) och egna sökord som söks i hela annonstexten, t.ex. *Fortnox*. I läget *Bara företag som annonserar nu* utgår sökningen från annonserna i valt län eller vald kommun. Övriga filter gäller också. Rekryterings- och bemanningsföretag (SNI 78) räknas bort, men konsult- och IT-bolag kan vara konkurrenter, så filtrera på bransch vid behov.
- **Detaljvyn** visar företagets alla aktuella annonser i Platsbanken.
- Sökorden och kategorierna finns i `CATS` i `web/jobs.js`. Annonserna cachas i 6 timmar.

## Ekonomi från Bolagsverket (bara i webbsidan)

Senaste digitalt inlämnade årsredovisningen (från 2020, K2/K3) hämtas från Bolagsverkets gratis API för värdefulla datamängder. Ur den läses nettoomsättning och tillväxt mot föregående år, rörelseresultat, årets resultat, medelantal anställda, soliditet och eget kapital.

- **Detaljvyn** visar ekonomin. **Hämta ekonomi** hämtar för markerade rader eller sidan, max 30 åt gången (Bolagsverket tillåter 60 anrop per minut).
- Tillväxt på minst 10 % ger +10 i leadspoäng. Filtrera med **Signal → Växer**. Siffrorna följer med i CSV-exporten.
- **Uppsättning (en gång):** API:t kräver en hemlig klientnyckel som inte får ligga i webbsidan. Därför finns en liten gratis token-tjänst i `worker/`. Följ `worker/README.md`: skicka kundanmälan till Bolagsverket, publicera tjänsten på Cloudflare och klistra in adressen under **Inställningar**.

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
- **Webbehov i poängen (webbsidan):** stort webbbehov (50+) eller sajt som inte svarar +15, visst webbbehov (25–49) +8, ingen egen domän +10. Räknas in när webbplatsen är analyserad (ingen egen domän syns direkt). Ändra i `rescore()` i `web/app.js`.
- **Hjälp:** knappen *Hjälp* uppe till höger och **?** vid kolumnerna Poäng och Webb förklarar leadspoängen, webbehovet och "mobil 38".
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
