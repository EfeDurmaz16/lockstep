# Polar Level 2

Executed 2026-08-20 against `sandbox-api.polar.sh`. Organization Access Token from local `.env` via `LOCKSTEP_TOKEN`. Token is not in this file.

Harbor is not evidence here.

## HTTP

18 read-only list operations plus `organizations:get` after capturing an id from the list. No creates, updates, deletes, refunds, or charges.

19/19 HTTP 2xx. Only `organizations` had items in this sandbox. Empty lists still returned `{ items, pagination }`.

Customer Portal and OAuth routes were not called. They need a different token type.

## Official TypeScript

Package: `@polar-sh/sdk@1.0.0-alpha.17` (`next`). Import: `@polar-sh/sdk/2026-04`. Client: `createPolar({ environment: "sandbox" })`.

`list` takes a query object. `get` takes a positional id. That map is explicit in `src/polar-official.ts`.

HTTP oracle sent `Polar-Version: 2026-04` so the comparison used the same API version as the published client.

19/19 official TypeScript values matched HTTP. Wire intercept on `globalThis.fetch` saw `Polar-Version` on every official call.

0 findings. Do not invent a Polar SDK bug.

Wire notes, not findings:

- Official GET sends `Content-Type: application/json` and `Polar-Version: 2026-04`.
- Lockstep-generated GET sends `user-agent: lockstep-generated/0.1` and no Polar-Version.
- Both bodies matched HTTP when the oracle used the matching version header (or the default, for generated TypeScript).

## Generated surfaces

`lockstep generate` on the public 2026-10 OpenAPI (186 operations) failed until two Lockstep bugs were fixed:

1. CLI `generate` defaulted to unsanitized ids, so Polar `organizations:list` became invalid Python/TypeScript. Default is now sanitize. `--no-sanitize` remains for corpus experiments.
2. Generated Python used the default urllib User-Agent. Polar returned 403. The same request with `User-Agent: lockstep-generated/0.1` returned 200. Generator now sets that header on TypeScript, Python, and Go.

After the fixes: generated TypeScript `organizations.list` matched live HTTP. Generated Python returned `{ items, pagination }` with one organization.

## Predicted evolve

`lockstep diff` on Polar 2026-04 vs 2026-10: 0 changes. The published OpenAPI files have the same 127 paths, 186 operations, and 1010 schema names. Different bytes, same shape. The dated SDK import is a `Polar-Version` pin, not a forked spec.

## Official Python

Two lines exist on the `polar-sdk` name.

| Package | Python | Client | Envelope vs HTTP | Polar-Version |
| --- | --- | --- | --- | --- |
| 0.32.0 (Speakeasy `polar_sdk`) | 3.9 | `Polar(server="sandbox")` | `{ next, result }` | absent |
| **1.0.0a17** (`polar.v2026_04`) | 3.11+ | `Polar(environment="sandbox")` | `{ items, pagination }` | present |

Preview `1.0.0a17` was executed on Python 3.11. 17/19 empty-list bodies matched HTTP. `organizations:list` and `organizations:get` did not.

HTTP Organization includes `bio`, `blog`, `company`, `location`, `twitter_username`, pledge fields, `notification_settings`, and `feature_settings.unit_based_pricing_enabled`. Polar OpenAPI 2026-04 `Organization` has 28 properties and names none of those. Official TypeScript `@next` keeps the extra keys because it returns JSON. Official Python drops them because the dataclass follows the spec.

Python also fills optional spec fields the wire omitted (`customer_portal_settings.customer`, `subscription.pause`).

Classification: spec lag plus typed-client defaults. **Not a current Polar SDK bug.** The 0.32.0 envelope mismatch is package history. The undocumented Organization fields remain on 1.0.0a17.

Deeper reads on the same sandbox: `limit=1` and `slug=` returned the same Organization shape. A missing UUID get was HTTP 4xx and the Python client raised.

Command: `lockstep polar-compare --python`. Requires `POLAR_PYTHON` pointing at 3.11+ with `polar-sdk==1.0.0a17`.
