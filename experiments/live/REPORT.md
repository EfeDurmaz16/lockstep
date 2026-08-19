# Live HTTP lab

Public APIs only. No stolen credentials.

Hypothesis: generated TypeScript and Python clients can call a live public API and match the HTTP oracle.

| API | Generated | HTTP | TS | Python | Conformant | Detail |
| --- | --- | --- | --- | --- | --- | --- |
| JSONPlaceholder GET /posts/1 | yes | ok | ok | ok | yes | Bodies agreed |
| httpbin GET /get | yes | ok | ok | ok | no | Echoes request headers. Clients send `Accept: application/json`. Direct HTTP sent `*/*`. |
| Open-Meteo forecast | yes | ok | fail | ok | no | TypeScript call returned undefined (query / method name) |
| Petstore 3 GET /pet/1 | yes | ok | fail | ok | no | Python matched HTTP after URL-join fix. TypeScript still missed the method |
| PokeAPI pokemon 1 | yes | ok | fail | fail | no | HTTP succeeded. Clients failed (schema validate or path) |

## What we learned

1. One third-party API (JSONPlaceholder) is fully conformant. That is the first non-Widget HTTP proof.
2. Byte-equal compare is too strict for echo APIs. httpbin reports header drift that is not a product bug.
3. `new URL("/pet/1", baseWithPath)` drops `/api/v3`. Python concatenation does not. Fixed in the generator and harness.
4. Execution is not the same as compile. Several compiled SDKs still fail a live call.

## Action

Keep HTTP equality for body-shaped resources. Ignore volatile headers. Treat JSONPlaceholder as the public demo next to Widget.
