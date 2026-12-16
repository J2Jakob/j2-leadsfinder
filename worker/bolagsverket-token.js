// Token-tjänst för Bolagsverkets API för värdefulla datamängder.
// Håller klientnyckeln hemlig och lämnar ut korttidsbiljetter (access tokens) till godkända webbadresser.
// Hemligheter (sätts med `wrangler secret put`): BV_CLIENT_ID, BV_CLIENT_SECRET
// Variabler (wrangler.toml): ALLOWED_ORIGINS, BV_TOKEN_URL

let cached = null; // { token, exp }

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const ok = allowed.includes(origin);
    const cors = {
      'Access-Control-Allow-Origin': ok ? origin : 'null',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
      'Cache-Control': 'no-store',
    };
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
    if (!ok) return json(403, { error: 'origin_not_allowed', error_description: `Lägg till ${origin || '(okänd)'} i ALLOWED_ORIGINS.` });
    if (!env.BV_CLIENT_ID || !env.BV_CLIENT_SECRET) return json(500, { error: 'not_configured', error_description: 'BV_CLIENT_ID/BV_CLIENT_SECRET saknas.' });

    if (cached && Date.now() < cached.exp) {
      return json(200, { access_token: cached.token, expires_in: Math.floor((cached.exp - Date.now()) / 1000) });
    }
    const res = await fetch(env.BV_TOKEN_URL || 'https://portal.api.bolagsverket.se/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: env.BV_CLIENT_ID,
        client_secret: env.BV_CLIENT_SECRET,
        scope: 'vardefulla-datamangder:read vardefulla-datamangder:ping',
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      return json(502, { error: 'token_failed', error_description: body.error_description || body.error || `Bolagsverket svarade ${res.status}` });
    }
    const life = Math.max(60, Number(body.expires_in) || 3600);
    cached = { token: body.access_token, exp: Date.now() + (life - 60) * 1000 };
    return json(200, { access_token: body.access_token, expires_in: life - 60 });
  },
};
