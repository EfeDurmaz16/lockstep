# Loops

Checked: 2026-08-20. HTTP and registries only. No email sent. No invented field bugs.

## Company

Loops. Email for software companies. YC W22. About 10 people. Washington, DC.

- Site: https://loops.so
- API intro: https://loops.so/docs/api-reference/intro (200)
- YC: https://www.ycombinator.com/companies/loops (200)
- Careers: listed on the YC page (Product Educator role)

## Why them

Official OpenAPI. Official JavaScript client we can run. No official Python. They publish a contact email on the API docs. Small team. An API key is one settings page.

Replaces Column on this list: Column has OpenAPI and no official client, and it is a bank. Loops has a client we can actually execute.

## Verified facts

- OpenAPI 3.1.0, title Loops OpenAPI Spec, version 1.21.7, 43 paths: https://app.loops.so/openapi.json (200). YAML: https://app.loops.so/openapi.yaml (200).
- Official SDKs on the same intro page: Go, JavaScript/TypeScript, Nuxt, PHP, Ruby. Python examples on that page use raw `requests`.
- Submit-an-SDK mailto on that page: `dan@loops.so`.
- npm `loops` 7.2.0 (2026-08-10). Source: https://github.com/loops-so/loops-js
- API key: Settings → API at https://app.loops.so/settings?page=api. Bearer token. Ping: `GET https://app.loops.so/api/v1/api-key`.
- Closed JS issues (not claimed as current bugs): https://github.com/loops-so/loops-js/issues/6 (createContact throws instead of ErrorResponse), https://github.com/loops-so/loops-js/issues/8 (findContact throws). Both closed.
- Founders on YC: Chris Frantz, Adam Kaczmarek.

## What we must NOT claim

- We did not call Loops HTTP.
- Do not reopen closed JS issues as live findings.
- Do not say they have an official Python SDK. Docs show raw HTTP for Python.
- No separate sandbox host was found.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| Dan (SDK inbox) | SDK submissions / API docs contact | https://loops.so/docs/api-reference/intro (200) | `dan@loops.so` (mailto on that page) |
| Chris Frantz | Founder | https://www.ycombinator.com/companies/loops | none found |
| Adam Kaczmarek | Founder | same YC page | none found |

In-app support form: https://app.loops.so/settings?page=support (linked from the API intro).

## Technical hook (only verified)

Official JS exists. Official Python does not. OpenAPI is public. The first resource is `GET /v1/api-key` or a test contact create, then the same call through `loops` on npm.

## Outreach draft

Subject: Loops OpenAPI vs official JS on one contact call

Dan,

You publish OpenAPI and an official JS client. There is no official Python client on https://loops.so/docs/api-reference/intro.

Lockstep would run one contact create/get through live HTTP and the `loops` npm package. HTTP is the oracle.

I am not claiming a bug. I have not called your API. If you mint a key in Settings → API, I can send a short report. 30 minutes to scope. $5k if you want the writeup.

## First step we offer

30-min review. Then a sandbox proof: HTTP vs official JS on one contact. Optional: generate a Python client from their spec and compare that too, labeled as generated, not official.

## Access path

They generate a named API key at https://app.loops.so/settings?page=api and send it. We only touch a test contact they name.

## Fit score

4. Official JS we can run. OpenAPI parses. Public email. Small. No isolated sandbox, and no official Python, so the $5k is a kit-plus-JS-check, not a two-language published-client audit.

## Messaging variant

C support burden. Community and unofficial SDKs will keep asking for Python. A green JS-vs-HTTP suite is the first answer.
