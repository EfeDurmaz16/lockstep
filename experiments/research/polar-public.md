# Polar public spec (2026-08-20)

## Lockstep on this spec (2026-08-20, night)

`lockstep analyze` on the 2026-10 file:

| Field | Value |
| --- | --- |
| name | Polar API |
| version | 2026-10 |
| openapi | 3.1.0 |
| paths | 127 |
| operations | 186 |
| resources | 27 |
| schemas | 1010 |
| auth | bearer |

`lockstep propose` first returned 20 list-only scenarios because rank+slice starved create/get. Quotas mixed kinds but still favored early resources. Coverage-atom selection now returns, at limit 20: 1 auth, 17 lifecycles, 1 pagination, 1 list (18/27 resources). At 50 it covers all 27 resources. Page lists use `page`, not `next_cursor`. No Polar REST call was made. No sandbox token.

Public HTTP and registries only. No Polar token. No call to `sandbox-api.polar.sh` beyond reading this spec. No REST resource call.

## Fetch status

| URL | Status | Body |
| --- | --- | --- |
| https://polar.sh/docs/openapi/2026-10.openapi.json | 200 | OpenAPI JSON, 2,691,335 bytes, `content-type: application/json`. `Last-Modified: Thu, 20 Aug 2026 09:29:26 GMT`. Served from Mintlify on Vercel. |
| https://polar.sh/docs/openapi/2026-04.openapi.json | 200 | HEAD only. Not used as the source. 2026-10 succeeded, so this was a check, not a fallback. |
| https://api.polar.sh/openapi.json | 404 | `{"detail":"Not Found"}` (22 bytes, `application/json`) |
| https://api.polar.sh/v1/openapi.json | 404 | Same JSON body. Extra check. Not requested as the primary URL. |

Source for the numbers below: the 2026-10 file from the docs host.

## Spec summary

| Field | Value |
| --- | --- |
| OpenAPI | 3.1.0 |
| Title | Polar API |
| Version | 2026-10 |
| Summary | Polar HTTP and Webhooks API |
| Paths | 127 |
| Operations | 186 (GET 93, POST 48, PATCH 26, DELETE 18, PUT 1). Every operation has an `operationId`. |
| Webhooks | 41 named events |
| Servers | `https://api.polar.sh` (production), `https://sandbox-api.polar.sh` (sandbox) |

It is OpenAPI 3.1.

## Auth schemes

`components.securitySchemes` has five entries. There is no root `security` array. Ops set security themselves.

| Name | Type | Notes in the spec |
| --- | --- | --- |
| `oidc` | `openIdConnect` | `openIdConnectUrl` is `/.well-known/openid-configuration` (relative). |
| `pat` | HTTP bearer | Personal Access Token from settings. |
| `oat` | HTTP bearer | Organization Access Token from org settings. |
| `customer_session` | HTTP bearer | Customer session tokens. |
| `member_session` | HTTP bearer | Member session tokens. |

Counts of operations that list each scheme: oidc 133, pat 132, oat 125, member_session 40, customer_session 36. Thirteen operations omit `security`.

Org-level customer reads take `oidc` / `pat` / `oat` with scopes `customers:read` and `customers:write`.

## Pagination

Default list style is page and limit, not a cursor query param.

- 38 operations take query `page` (integer, default 1) and `limit` (integer, default 10, max 100).
- Typical 200 body is `ListResource_*`: `{ items, pagination }`.
- `Pagination` is `{ total_count, max_page }`. 53 list schemas use it.
- No query parameter named `cursor` appears in this spec.
- `GET /v1/events/` still takes `page` and `limit`. Its 200 schema is `anyOf` `ListResource_Event_` or `ListResourceWithCursorPagination_Event_`. The cursor variant's `pagination` is `CursorPagination`: `{ has_next_page }` only.

## `customers.getStateExternal`

The TypeScript docs call `polar.customers.getStateExternal(...)`. That exact string is not an `operationId`.

The matching public operation is:

| Field | Value |
| --- | --- |
| Exists | Yes, as HTTP and as `operationId` `customers:get_state_external` |
| Method / path | `GET /v1/customers/external/{external_id}/state` |
| Summary | Get Customer State by External ID |
| Speakeasy name | `get_state_external` |
| Auth | `oidc` / `pat` / `oat` with `customers:read` or `customers:write` |
| 200 | `CustomerState` |
| Errors | 404 `ResourceNotFound`, 422 `HTTPValidationError` |

Related ops in the same spec:

- `customers:get_state` → `GET /v1/customers/{id}/state`
- `customers:get_external` → `GET /v1/customers/external/{external_id}` (the customer record, not state)

`CustomerState` is a `oneOf` of `CustomerStateIndividual` and `CustomerStateTeam`, discriminator `type` (`individual` / `team`).

This pass did not call that endpoint.

## Packaging split (docs vs registry)

Checked 2026-08-20 against public docs and registries. No package was installed.

### What the docs say

- TypeScript (https://polar.sh/docs/integrate/sdk/typescript, 200): "The new SDK is currently in public preview." Install `@polar-sh/sdk@next`. Example imports `createPolar` from `@polar-sh/sdk/2026-04` and calls `polar.customers.getStateExternal`.
- Python (https://polar.sh/docs/integrate/sdk/python, 200): "Install the pre-release explicitly." `pip install --pre polar-sdk` or `uv add polar-sdk --prerelease allow`. Example imports `Polar` from `polar.v2026_04` and calls `polar.customers.get_state_external`.

Both examples pin the **2026-04** client path, not 2026-10.

### What npm reports (`GET https://registry.npmjs.org/@polar-sh/sdk`, 200)

| dist-tag | Version | Published | Repo on that version | Versioned exports |
| --- | --- | --- | --- | --- |
| `latest` | 0.49.0 | 2026-07-20T08:36:07.047Z | `polarsource/polar-js` | `.` and `./*` only. No `./2026-04` or `./2026-10`. |
| `next` | 1.0.0-alpha.17 | 2026-08-19T12:01:38.951Z | `polarsource/polar` | `./2026-04` and `./2026-10` are present. |

161 versions on the package. This is two lines on one name, not a claim that 0.49.0 returns a wrong JSON field.

### What PyPI reports (`GET https://pypi.org/pypi/polar-sdk/json`, 200)

| Line | Version | Uploaded |
| --- | --- | --- |
| Default / `info.version` (what `pip install polar-sdk` gets) | 0.32.0 | 2026-07-20T08:12:47Z |
| Newest file on the project | 1.0.0a17 | 2026-08-19T12:00:49Z |

`pip install --pre polar-sdk` is what the docs tell you to run. That is the preview line.

## What this does not prove

- No Polar REST call was made.
- Production and sandbox hosts were not used with a token.
- We did not install `@polar-sh/sdk`, `@polar-sh/sdk@next`, or `polar-sdk`.
- Docs vs `latest` is a packaging split. Do not treat it as a body lie.
