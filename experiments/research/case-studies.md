# Killer case studies

Retrieved 2026-08-20. Public HTTP, public issues, and package registries only. No accounts created. No terms accepted.

Question: is there a public API where all of these are true?

1. Official OpenAPI is public.
2. A published SDK exists (npm, PyPI, or similar).
3. A real mismatch is documented.
4. We can reproduce it without creating an account or accepting terms.
5. A technical buyer would care (block a release, open tickets, or lose data).

## Verdict

**None.** Under those five constraints, no killer case exists.

Wild drift is real (`wild-drift.md`). Almost all of it needs an API key, a sandbox account, a compile step, or a surface Lockstep does not run. Public no-auth APIs are demos. Their documented bugs do not sell a $5k audit.

## Closest misses

These hit most of the list. Each fails at least one constraint.

| Company | API | SDKs | Evidence URL | Potential finding | Lockstep reproduction | Confidence | Buyer value |
| --- | --- | --- | --- | --- | --- | --- | --- |
| PokeAPI | `GET /api/v2/pokemon/{id}` | Official wrappers: `pokedex-promise-v2` 4.2.3, `pokeapi-js-wrapper` 2.0.2, `pokebase` 1.4.1 | https://github.com/PokeAPI/pokeapi/issues/1247 (held_items type, closed 2025-05-31). https://github.com/PokeAPI/pokeapi/issues/1536 (past_stats vs spec, closed 2026-06 after regen) | Spec lagged live JSON. `held_items` was not an array in the spec. `past_stats` on live `pokemon/1` did not match the then-current spec. | **No** for a body mismatch. Live HTTP still returns `held_items` and `past_stats` as arrays. Current `openapi.yml` now documents both as arrays. Thin generated clients and HTTP would agree. Extra live fields do not fail JSON compare. | High | none |
| Vercel | REST API, spec at https://openapi.vercel.sh/ | Official `@vercel/sdk` 1.28.19 | https://github.com/vercel/community/discussions/646 (2022-06 to 2024-07) | Users could not generate clients. OpenAPI Generator reported 24 validation errors (missing path params, unexpected keywords). Staff pointed at the public spec. | **No** as a live SDK vs HTTP finding. The report is spec lint, not a JSON body lie. Calling Vercel REST needs a token. We did not rerun the generator. Corpus run 2 compiled this spec after identifier sanitize. | Medium | tickets |
| Polar | Polar API | Official `@polar-sh/sdk` (latest 0.49.0, docs say `@next` 1.0.0-alpha.17), `polar-sdk` 0.32.0 | https://polar.sh/docs/llms.txt vs `https://api.polar.sh/openapi.json` and `/v1/openapi.json`. Mintlify copy still cites the API-host URL. | Spec host 404. Docs and a Mintlify clone point at URLs that return `{"detail":"Not Found"}`. Working specs live under `https://polar.sh/docs/openapi/`. Rechecked 2026-08-20: both API-host URLs still 404. | **No** for SDK vs HTTP. We can reproduce the 404 without an account. We cannot call Polar REST without a token. | High | tickets |
| GitHub | REST, unauth `GET /users/octocat`, `/emojis`, `/zen` | Official `octokit` 5.0.5, `@octokit/rest` 22.0.1 | https://github.com/octokit/plugin-paginate-rest.js/issues/498 | `@octokit/types` and plugin packages drifted after an OpenAPI bump. Compile-time `TS2339`. | **No**. Types are not compared. Unauth GETs work (60 req/hour). Bodies would likely match. GitHub spec failed TypeScript compile in corpus run 2. | High | tickets |
| Open-Meteo | Forecast `GET /v1/forecast` | Official `openmeteo` 1.2.3 (npm), `openmeteo-requests` 1.7.5, `openmeteo-sdk` 1.28.0 (PyPI) | https://github.com/open-meteo/open-meteo/pull/1862. https://github.com/open-meteo/sdk/commit/d18fb2b | Spec files were outdated and later split. SDK docs used wrong field names (`start`/`end` vs `time`/`time_end`). Official weather SDK is FlatBuffers, not JSON. | **No** as a published-SDK vs JSON finding. Live JSON works without a key. Lockstep live lab already found **our** TypeScript client returned undefined. That is a generator bug, not a published-SDK mismatch. | High | none |

## Requested APIs, checked

| API | Why it is not a killer case |
| --- | --- |
| JSONPlaceholder | Unofficial spec. No official SDK. Live lab: HTTP, TS, and Python agreed on `GET /posts/1`. |
| httpbin | Public spec. No official SDK. Live lab: header echo, not a product bug. |
| Swagger Petstore 3 | Demo. No company SDK a buyer owns. Live lab: our TypeScript missed a method. `GET /pet/1` returned 404 today. Fixture, not a sale. |
| PokeAPI | See table. Spec-vs-live history is real. Buyer value is none. Current spec matches the fields we checked. |
| Open-Meteo | See table. No-auth JSON is useful as a Lockstep demo, not as a customer story. |
| GitHub | Unauth reads work. Writes need a token. Documented Octokit drift is types, not bodies. Do not write without auth. |
| Stripe / PayPal / Adyen | Official OpenAPI and official SDKs. Documented language and CLI lag exists (`wild-drift.md`). Test and sandbox HTTP need an account. Did not create one. `stripe-mock` is a local mock, not live Stripe. |
| Polar | See table. URL drift is real. REST needs a token. Sandbox needs a separate signup. |
| incident.io | Official OpenAPI is public and unauthenticated (`GET /v1/openapiV3.json` returned 200). No official REST SDK found. Sandbox is an Enterprise org, not a public test API. |
| Notion | Official OpenAPI and `@notionhq/client`. Official REST needs an integration token. Public pages are not the official API. |

## What this means

Do not pitch a public "we caught a lying Stripe SDK" report. That report does not exist under the no-account rule.

What we can show without an account:

- Lockstep generated clients vs HTTP on JSONPlaceholder (already green).
- Lockstep generated clients vs HTTP on Open-Meteo, PokeAPI, and Petstore (already red, our bugs).
- Docs and spec URL mistakes (Polar 404, Customer.io 3.0 vs 3.1 files). Those are tickets. They are not harness failures.

A buyer-grade finding still needs someone else's sandbox key, or a published SDK we run as a third surface. We do not run that test today.
