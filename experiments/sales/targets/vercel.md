# Vercel

Checked: 2026-08-20. HTTP and registries only. No email sent. No invented field bugs.

## Company

Vercel. Large platform company. Official REST SDK and public OpenAPI.

- REST docs: https://vercel.com/docs/rest-api
- SDK docs: https://vercel.com/docs/rest-api/sdk (200)
- Spec: https://openapi.vercel.sh/ (200)
- Tokens: https://vercel.com/docs/accounts/access-tokens (200)
- Careers: https://vercel.com/careers

## Why them

Official OpenAPI 3.0.3. Official `@vercel/sdk` we can run. They can mint a project-scoped token.

They are a later target. Large DX org. No public REST sandbox. A public 2022-2024 generator thread exists. We did not rerun it.

## Verified facts

- Spec: https://openapi.vercel.sh/ (200), OpenAPI 3.0.3, title Vercel API.
- Official SDK: `@vercel/sdk` 1.28.19 on npm (2026-08-18). Source: https://github.com/vercel/sdk
- Token create: https://vercel.com/account/tokens. Project-scoped tokens documented. Prefix `vcp_` for personal access tokens per that page.
- Public thread: https://github.com/vercel/community/discussions/646. Staff pointed at `openapi.vercel.sh`. Later comments report OpenAPI Generator validation errors. We confirmed the spec URL returns 200. We did not rerun the generator today.
- CLI and hosted MCP exist. Not executed.
- PyPI `vercel` is platform helpers, not the documented REST client.

## What we must NOT claim

- We did not call api.vercel.com.
- Do not say we reproduced the 24 generator errors. That thread is old. Codegen was not rerun.
- Do not claim `@vercel/sdk` 1.28.19 returns a wrong field.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| Vercel Community | API / schema thread | https://github.com/vercel/community/discussions/646 | No public personal email found |
| Vercel Careers / DX | Platform | https://vercel.com/careers | none found |

Do not mail unnamed engineers. Use the community thread or an official partner/DX form if they publish one.

## Technical hook (only verified)

Public spec plus official TS SDK. First resource: `GET /v9/projects` with a project-scoped token, through HTTP and `@vercel/sdk`.

## Outreach draft

Subject: Vercel REST HTTP vs @vercel/sdk on one project list

Vercel SDK team,

You publish https://openapi.vercel.sh/ and `@vercel/sdk`. Lockstep would run one project list through live HTTP and that package. HTTP is the oracle.

I am not claiming a bug. I have not called your API. I am not rerunning the 2022 OpenAPI Generator thread as if it were current.

If you mint a project-scoped token at https://vercel.com/account/tokens, I can send a short report. $5k audit. This is probably a later conversation, not a first sale.

## First step we offer

30-min review only if they ask. Do not discount. Do not chase.

## Access path

They create a project-scoped token on https://vercel.com/account/tokens and send it. We send `Authorization: Bearer`. Scope the job to that one project.

## Fit score

2. Runnable official client and a spec. Too large, no sandbox, and the public generator story is stale unless we rerun it.

## Messaging variant

B drift. Spec vs generated clients is the historical ticket. Do not sell it as a live finding until we rerun.
