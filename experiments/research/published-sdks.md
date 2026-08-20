# Published SDK versions

Retrieved 2026-08-20 from registry.npmjs.org and pypi.org. Versions and upload times are what the registries reported that day.

Official means first-party, linked from the vendor docs or the vendor GitHub org. Community packages are marked.

| API | Official npm | npm latest | npm published | Official PyPI | PyPI latest | PyPI published | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Attio | none for REST | `attio` 1.0.0 is the App CLI (2026-08-11) | 2026-08-11 | none | `attio` 0.23.0 is community (`elviskahoro`) | 2026-08-13 | Docs ship an App SDK and OpenAPI. No official REST client. |
| Buttondown | none | `buttondown` 1.1.2 is community (2021-10-03) | n/a | none | none found | n/a | Product page: they do not ship an official SDK. |
| Notion | `@notionhq/client` | 5.25.2 | 2026-08-13 | none | `notion-client` 3.1.0 is community (`ramnes`) | 2026-05-12 | Docs say "SDKs". First-party REST client verified: JavaScript only. |
| Kit | none | `convertkit-node` 2.0.0 is community (2021-04-14). `kit` on npm is unrelated. | n/a | none | `convertkit` 0.4 is community (2016-01-26). `kit` on PyPI is unrelated. | n/a | Docs show curl and raw HTTP. |
| Customer.io | `customerio-node` | 5.2.0 | 2026-07-15 | `customerio` | 3.2.0 | 2026-07-24 | Also `@customerio/cdp-analytics-node` 0.5.9 (2026-07-30) and `@customerio/cli` 0.0.21 (2026-08-13). |
| Column | none | none found | n/a | none | none found | n/a | Docs tell you to generate from OpenAPI. |
| Vercel | `@vercel/sdk` | 1.28.19 | 2026-08-18 | not confirmed as REST | `vercel` 0.10.0 | 2026-08-12 | npm package is the REST SDK. PyPI `vercel` is platform helpers (blob, functions, sandbox), not a documented REST client. |
| Polar | `@polar-sh/sdk` | latest 0.49.0; `next` 1.0.0-alpha.17 | 2026-07-20; `next` 2026-08-19 | `polar-sdk` | 0.32.0 | 2026-07-20 | Docs say install `@polar-sh/sdk@next`. Latest and preview are different lines. |
| incident.io | none | none found | n/a | none | none found | n/a | Official CLI is `inc`. Docs point at OpenAPI download. |
| Stripe | `stripe` | 22.5.0 | 2026-08-10 | `stripe` | 15.5.1 | 2026-08-18 | Version numbers are not aligned across languages. |
| PayPal | `@paypal/paypal-server-sdk` | 2.4.0 | 2026-06-05 | `paypal-server-sdk` | 2.3.0 | 2026-06-05 | Legacy `@paypal/checkout-server-sdk` 1.0.3 (2021-09-21) is still on npm. |
| GitHub Octokit | `octokit`, `@octokit/rest` | 5.0.5, 22.0.1 | 2025-10-31, 2025-10-31 | none | `PyGithub` 2.10.0 is community | 2026-08-20 | `@octokit/core` 7.0.7 and `@octokit/types` 17.0.0 published 2026-08-01. The metapackage `octokit` last latest publish is older. |
| OpenAI | `openai` | 7.5.0 | 2026-08-17 | `openai` | 3.3.1 | 2026-08-19 | Official on both registries. |

## Extra official packages seen while checking sandboxes

| API | Registry | Package | Version | Published |
| --- | --- | --- | --- | --- |
| Adyen | npm | `@adyen/api-library` | 32.0.0 | 2026-07-15 |
| Adyen | PyPI | `Adyen` | 15.0.2 | 2026-06-01 |

## How to read this

Several prospect APIs publish OpenAPI and no REST SDK: Attio, Buttondown, Kit, Column, incident.io. That is a kit wedge, not a published-SDK mismatch.

Polar's docs and npm tags disagree (`latest` vs `@next`). That is packaging, not a live JSON lie.

Stripe Node 22 and Stripe Python 15 are both current on 2026-08-20. Different numbers do not mean one is stale. Check the API version each package pins before claiming lag.
