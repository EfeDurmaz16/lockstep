# Public sandboxes

Retrieved 2026-08-20. Docs and public HTTP only. No accounts created.

Lockstep can execute a scenario only when a live HTTP server answers. Compile is not execute.

## What we can run today (no account)

| Target | Official test env? | Account needed? | What Lockstep can run now |
| --- | --- | --- | --- |
| JSONPlaceholder | Public fake REST. Not a vendor sandbox. | No | Already ran. `GET /posts/1` conformant. Keep as the public demo. |
| httpbin | Public echo. | No | Already ran. Header compare is noise. Do not use as a buyer demo. |
| Open-Meteo forecast | Public API. No sandbox product. | No | Already ran. HTTP 200. Our TypeScript client failed. Useful as a generator bug, not as a customer. |
| PokeAPI | Public read-only. | No | Already ran. HTTP 200. Generated clients failed. Same as Open-Meteo. |
| Swagger Petstore 3 | Public demo. | No | Already ran. Today `GET /api/v3/pet/1` returned 404. Do not treat as stable. |
| REST Countries | Public data. Spec is unofficial. | No | Spec compiled in corpus run 2. Live HTTP not run in this pass. |
| GitHub REST | No official sandbox. Production API only. | No for public GET. Yes for write. | Unauth `GET /zen`, `/emojis`, `/users/octocat` returned 200. Limit is 60 req/hour per IP. Spec compile failed in run 2 (TypeScript and Go). Do not write. |
| incident.io OpenAPI download | Not a sandbox. `GET /v1/openapiV3.json` is a public utility. | No for the spec file. Yes for the product API. | Spec fetch only. Resource calls need an API key. |
| Polar spec URLs | Separate sandbox host exists. | Yes for REST. | We can fetch docs-host OpenAPI. `api.polar.sh/openapi.json` and `/v1/openapi.json` still 404. |

## Official test environments we cannot use without signup

| Vendor | What exists | Account? | Notes | Lockstep today |
| --- | --- | --- | --- | --- |
| Stripe | Dashboard sandbox / test keys (`sk_test_`, `pk_test_`). Keys are created when you sign up. | Yes | Official docs: every request needs a key. Test mode is not anonymous. | Not run. No secret used. |
| stripe-mock | Official local mock, driven by Stripe OpenAPI. | No (local binary) | Stripe says it is for sanity checks, not realistic behavior. Product rule: HTTP is the oracle. Do not treat this as Stripe. | Could start locally. Would not be a third-party proof. |
| PayPal | `https://api-m.sandbox.paypal.com`. Docs also say you can try REST in Postman without a developer account. | Yes for API tokens. Postman path not used (would accept their flow). | Sandbox accounts live in the Developer Dashboard. | Spec compile only. |
| Adyen | Test Customer Area and `*-test.adyen.com` hosts. Official OpenAPI on GitHub. Official Node `@adyen/api-library` 32.0.0, Python `Adyen` 15.0.2. | Yes | Test signup is a company/developer account. No public anonymous checkout API. | Spec compile only. |
| Polar | `https://sandbox.polar.sh` and `https://sandbox-api.polar.sh`. Official SDKs take `environment: "sandbox"`. | Yes | Sandbox is a separate user and org. Production tokens do not work there. | Spec compile only. |
| incident.io | Sandbox org on the Enterprise plan. Test incidents inside a real workspace. | Yes | Not a public API sandbox. | Spec compile only. |
| Notion | No public sandbox. Official REST needs an integration token. | Yes | Public pages are not the official API. | Spec compile only. |
| Vercel | No public REST sandbox. `@vercel/sdk` talks to the live API with a token. | Yes | | Spec compile only. |
| OpenAI | No unauthenticated REST. | Yes | | Spec compile only. |
| Attio / Buttondown / Kit / Column / Customer.io | Product APIs. No anonymous test host found. | Yes | Column docs tell you to generate clients. Buttondown says they will not ship SDKs. | Spec compile only. |

## GitHub in more detail

There is no GitHub REST sandbox.

Unauthenticated public reads work. We confirmed three of them. The rate limit is 60/hour. Writes and private data need a token. Do not create a token in this pass.

Third-party GitHub mocks exist (FetchSandbox, Beeceptor, local emulators). They are not GitHub. Do not use them as the oracle.

## What to run next if someone hands us a key

Order by how close we already are:

1. Polar sandbox token. Spec parses. Official TS and Python SDKs exist. We could compare generated clients to HTTP, and later to `@polar-sh/sdk`.
2. Customer.io test workspace. Spec parses. Official Node and Python exist.
3. Stripe test key. Spec is a stress test (621 ops). Do not sell this as a customer.
4. PayPal or Adyen test credentials. Small specs. Good fixtures, not a sale.

Until a key exists, the only honest live proof is JSONPlaceholder plus the public-data failures we already have.
