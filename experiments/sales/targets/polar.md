# Polar

Checked: 2026-08-20. HTTP and registries only. No email sent. No invented field bugs.

## Company

Polar. Billing for developers. OSS. ~10-20 people. Stockholm.

- Site: https://polar.sh
- Docs: https://polar.sh/docs
- GitHub org: https://github.com/polarsource (verified org email `support@polar.sh`, X handle `polar_sh`)
- Careers: https://polar.sh/careers (200)

## Why them

Official OpenAPI. Official TypeScript and Python SDKs we can install today. A real sandbox host, not a test-mode flag. Small enough that a founder or SDK engineer can hand us a sandbox token.

## Verified facts

- OpenAPI 3.1.0, title Polar API, 127 paths: https://polar.sh/docs/openapi/2026-10.openapi.json (200). Also https://polar.sh/docs/openapi/2026-04.openapi.json (200).
- `https://api.polar.sh/openapi.json` and `https://api.polar.sh/v1/openapi.json` still return 404 JSON `{"detail":"Not Found"}`.
- Sandbox is a separate stack: https://sandbox.polar.sh/start and `https://sandbox-api.polar.sh`. Docs: https://polar.sh/docs/integrate/sandbox (200). Production tokens do not work there.
- Official TS docs say install `@polar-sh/sdk@next` and `createPolar` from `@polar-sh/sdk/2026-04`: https://polar.sh/docs/integrate/sdk/typescript (200).
- Official Python docs say `pip install --pre polar-sdk` and `from polar.v2026_04 import Polar`: https://polar.sh/docs/integrate/sdk/python (200).
- npm `@polar-sh/sdk` latest `0.49.0` (2026-07-20). dist-tag `next` is `1.0.0-alpha.17`.
- PyPI `polar-sdk` `0.32.0` (uploaded 2026-07-20).
- `polarsource/polar-go` exists and is archived: https://github.com/polarsource/polar-go (200).
- MCP hosts exist (production and sandbox) per https://polar.sh/docs/integrate/mcp. Not executed.

## What we must NOT claim

- We did not call Polar REST. No sandbox token was used.
- Do not claim `@polar-sh/sdk` 0.49.0 returns a wrong JSON field.
- Do not treat latest vs `@next` as a body lie. It is a packaging split.
- Do not claim the archived Go repo is a live runtime mismatch.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| Birk Jernström | CEO and founder | https://github.com/birkjernstrom ; https://www.linkedin.com/in/birknilson | No personal email published. Use org `support@polar.sh` on https://github.com/polarsource |
| François Voron | Founding / lead engineer | https://github.com/fvoron ; https://www.linkedin.com/in/fvoron | none found |
| Polar org | Support / DX | https://github.com/polarsource ; https://polar.sh/careers | `support@polar.sh` (GitHub org profile, 2026-08-20) |

X handle on the GitHub org profile: `polar_sh`. This environment could not fetch twitter.com.

## Technical hook (only verified)

Two public facts a Polar engineer already owns:

1. Docs and Mintlify copies still point people at API-host OpenAPI URLs that 404. Working specs live under https://polar.sh/docs/openapi/.
2. Docs tell you to install `@polar-sh/sdk@next`. npm `latest` is still 0.49.0.

Offer: run the same customer-state get through sandbox HTTP, published TS (`@next`), and published Python.

## Outreach draft

Subject: Polar sandbox HTTP vs @polar-sh/sdk@next vs polar-sdk

Birk / François,

Lockstep compares one API call through live HTTP and each official client. HTTP is the oracle.

I would start with `customers.getStateExternal` on https://sandbox-api.polar.sh using a sandbox OAT you create. Same call through `@polar-sh/sdk@next` and `polar-sdk`.

I am not claiming a field bug. I have not called your API. The public facts I can point at today are the 404s on `api.polar.sh/openapi.json` and the docs vs npm `latest` / `@next` split.

30 minutes. If you want a written report after a sandbox token, that is a $5k audit.

## First step we offer

Sandbox proof on one resource. Then a $5k audit if the matrix is worth writing down.

## Access path

They create a sandbox user and org at https://sandbox.polar.sh/start. In sandbox Settings → Developers they mint an Organization Access Token (same flow as https://polar.sh/docs/integrate/oat). They send us that token. We set `environment: "sandbox"` on both official SDKs. Production tokens must not be used.

## Fit score

5. Only name on this list with official TS + Python, a dedicated sandbox host, and a public OpenAPI we already parsed.

## Messaging variant

B drift. Docs, spec host, and npm tags are not one line.
