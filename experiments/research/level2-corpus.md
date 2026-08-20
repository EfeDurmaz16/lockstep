# Level 2 corpus (2026-08-20)

Rank is for real public API plus a published first-party SDK, executable without asking for a new secret.

Polar is in progress (sandbox executed) and is not re-ranked.

## Run now

| API | OpenAPI | Official SDK | Auth | Why |
| --- | --- | --- | --- | --- |
| PokeAPI | openapi.yml 200 | `pokedex-promise-v2` 4.2.3, `pokebase` 1.4.1 | none | Live GET `/api/v2/pokemon/1` 200 |
| Open Food Facts | api.yaml 200 | `openfoodfacts` 5.3.0 | none for reads | Live product GET 200 |
| CoinGecko | demo-api.json 200 | `@coingecko/coingecko-typescript` 7.1.0 | public reads worked without a key today | Official SDK docs still show a demo key |
| Open-Meteo | forecast.yml 200 | `openmeteo` / `openmeteo-requests` | none | Official clients prefer FlatBuffers; OAS is JSON |

## Next if a sandbox key appears

Square, Plaid, Twilio test creds, Mollie, Alpaca paper, Chargebee test site, Nylas sandbox.

## Dated spec pairs for evolve

Polar 2026-04 / 2026-10 (same 186 ops; version header, not a fork). Intercom 2.14→2.16. Clerk Backend dated files. Chargebee v1→v2. Open Food Facts v2→v3. CoinGecko demo vs pro. Klaviyo 2024-10-15→2026-04-15.
