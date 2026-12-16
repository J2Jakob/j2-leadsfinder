# Token-tjänst för Bolagsverket

Bolagsverkets API kräver inloggning med en hemlig klientnyckel, och deras inloggningstjänst går inte att anropa direkt från en webbsida. Den här lilla Cloudflare Worker-tjänsten håller nyckeln hemlig och lämnar bara ut korttidsbiljetter till er sida. Datan hämtas sedan direkt från Bolagsverket i webbläsaren.

## 1. Skaffa nycklar från Bolagsverket (gratis)

Fyll i **Kundanmälan till API för värdefulla datamängder** på bolagsverket.se (sök på "API för värdefulla datamängder"). Du anger e-post och telefonnummer och får ett `client_id` och ett `client_secret`.

## 2. Publicera tjänsten på Cloudflare (gratis)

Kräver ett Cloudflare-konto och Node.js.

```bash
cd worker
npx wrangler login
npx wrangler secret put BV_CLIENT_ID
npx wrangler secret put BV_CLIENT_SECRET
npx wrangler deploy
```

`deploy` skriver ut en adress, t.ex. `https://j2-bolagsverket-token.<ditt-konto>.workers.dev`.

## 3. Koppla in i Leadsfindern

Öppna **Inställningar** och klistra in adressen i fältet **Token-tjänst för Bolagsverket**.

Kontrollera att `ALLOWED_ORIGINS` i `wrangler.toml` innehåller er webbadress (t.ex. `https://j2jakob.github.io`). Ändrar du den kör du `npx wrangler deploy` igen.
