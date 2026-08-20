# Whop published clients vs HTTP

External validation. Not a customer. Not added to the 70-incident headline.

Executed 2026-08-20. GET only. No writes. No real `WHOP_API_KEY` in this repo.

## Answer

We can run Lockstep on the public slice. We cannot run "all Whop API + every SDK + every MCP tool" from this checkout.

The surface is open on GitHub. The published OpenAPI is not. `whopio/docs` `api-reference/openapi.json` is a Mintlify plant-store stub.

## What is actually public

| Surface | Package / URL | Lockstep | Result |
| --- | --- | --- | --- |
| REST | `https://api.whop.com/api/v1` | HTTP oracle | Public `GET /users/j` is 200 |
| TypeScript SDK | `@whop/sdk` 0.0.42 | Executed | Matched HTTP when `Api-Version-Date: 2026-07-20` |
| Python SDK | `whop-sdk` 0.0.41 | Executed | Same, after Lockstep dumped the Pydantic model |
| Ruby SDK | `whopsdk-ruby` | Inventory only | Ruby is not a Lockstep execute language |
| Local MCP | `@whop/mcp` 0.0.42 | Inventory | Code-mode: docs search + sandboxed SDK code. 287 method entries |
| Hosted MCP | `https://mcp.whop.com/mcp` | Inventory | OAuth, admin scope. Do not write through it |
| Docs MCP | `https://docs.whop.com/mcp` | Inventory | Docs search. Not HTTP conformance |
| CLI | `@whop/cli` / `whop-public-cli` | Inventory | Includes `whop mcp`. Do not create products or payouts |
| Swift / checkout | `whopsdk-elements-swift`, `whopsdk-checkout-swift` | Inventory | Not executed |
| Archived SDKs | `whop-javascript-sdk`, `whop-python-sdk`, `whop-go-sdk` | Ignore | Old, archived |

Stainless `.stats.yml` says 285 configured endpoints. That matches `api.md`.

The real OpenAPI is in `whopio/whop-mcp-server` `packages/server/inputs/openapi.json` (6.1 MB, OpenAPI 3.1). Lockstep inspect: **389 operations, 79 resources, 420 schemas, bearer auth**. That file is gitignored here. It is larger than the published SDKs.

## Live compare

Public user used by Whop's own docs: `GET /api/v1/users/j`.

Official SDKs require an api key at construct. The public GET accepts a dummy Bearer. `--token unused` is not a secret.

| Run | HTTP header | SDK header | Findings |
| --- | --- | --- | --- |
| `examples/whop` | `Api-Version-Date: 2026-07-20` | `2026-07-20` | 0. TS and Python matched HTTP |
| `experiments/whop/lockstep-no-version.yaml` | omitted (2025-01-01 shape) | `2026-07-20` | 2 high: `total_usd: missing field` on both SDKs |

Independent curl:

| `Api-Version-Date` | Extra vs pinned |
| --- | --- |
| omitted / `2025-01-01` / `2026-07-01` | `balances`, `total_usd`. No `balance` |
| `2026-07-08-1` (Python default) | `balance`. No `balances` / `total_usd` |
| `2026-07-20` (TypeScript default) | Same public keys as `2026-07-08-1` |

This is version pin, not an SDK path lie. Omit the header and Lockstep HTTP sees a different object than the official clients.

`check` on the thin spec PASSES against the local reference server.

## How to rerun

```bash
cd examples/whop
npm install
python3 -m pip install --target .pydeps 'whop-sdk==0.0.41'
cd ../..
pnpm lockstep inspect --config examples/whop/lockstep.yaml
pnpm lockstep generate --config examples/whop/lockstep.yaml
pnpm lockstep check --config examples/whop/lockstep.yaml
pnpm lockstep audit --config examples/whop/lockstep.yaml --token unused --out lockstep-audit/whop
pnpm lockstep inspect experiments/whop/catalog.yaml
```

Do not POST. Do not create checkouts, transfers, or payouts.

Authenticated GETs (`/accounts/me`, payments, memberships) need `WHOP_API_KEY`. This run did not have one.

## MCP

`@whop/mcp` is not one tool per REST path. Agents search docs, then write TypeScript against `@whop/sdk` in a sandbox. The sandbox has no web. That is not an HTTP-oracle suite.

Hosted `mcp.whop.com` uses browser OAuth and currently requests the MCP admin scope. Consequential calls are prepare-then-confirm. Treat that as a write surface. Lockstep did not call it.

## What this is not

Not a customer. Not a sandbox we own. Not a Whop bug. Not part of the 70-incident headline.
