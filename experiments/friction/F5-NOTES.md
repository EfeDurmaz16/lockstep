# F5 re-run notes

Law: `docs/friction-campaign-prompt.md` F5. Counted the same way as `experiments/dogfood/FRICTION.md`. Only what this run hit. No tokens on disk.

Date: 2026-08-23. Compiler built first (`pnpm build`). Node 22.23.2. Scratch only under `experiments/friction/`. Default `experiments/adapt/registry.json` sha256 stayed `c9b0d9f28bd515a19be51cefbf5532c5ae3d3622d82f51bdce33f49f2d4b90c3`.

Product command from each scratch dir:

```
pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep …
```

`apple-asc` is `experiments/generation/specs/apple-asc.json` (252 ops) in `results.json`. File was present.

## Per spec (D3 kit)

Wall clock is first `inspect <spec>` through a Node 22 `import` of the generated package. Check is inside that clock. No hand-edits on the three kit flows.

### Harbor (`examples/harbor/openapi.yaml`, 12 ops)

- Minutes: 0.3 (about 18s inspect through first import)
- Interventions: 0
- Inspect first line: `Harbor 2026-08`
- Inspect counts: `12 operations · 4 resources · 11 schemas · bearer auth`
- Resources: customers, health, orders, shipments
- Check: FAIL (full, no limit, no timeout). Claims 2 to 4 passed. Claim 1: 2 Python findings on `unauthorized-list`. See N01. Isolated retry with `env -u LOCKSTEP_TOKEN` still FAIL, same two findings.
- Import: ok. `node --input-type=module -e "import { HarborClient } from './generated/sdk.ts'"` printed `import_ok function`. Consumer `pnpm add <generated>` then `import { HarborClient } from 'harbor'` also ok.

Inspect table:

```
| Resource | Op | Kind | Method | Path | Page |
| --- | --- | --- | --- | --- | --- |
| customers | listCustomers | list | GET | /v1/customers |  |
| customers | createCustomer | create | POST | /v1/customers |  |
| customers | getCustomer | get | GET | /v1/customers/{id} |  |
| customers | updateCustomer | update | PATCH | /v1/customers/{id} |  |
| health | getHealth | action | GET | /v1/health |  |
| orders | listOrders | list | GET | /v1/orders | cursor:cursor |
| orders | createOrder | create | POST | /v1/orders |  |
| orders | getOrder | get | GET | /v1/orders/{id} |  |
| orders | listOrderItems | list | GET | /v1/orders/{id}/items |  |
| orders | addOrderItem | create | POST | /v1/orders/{id}/items |  |
| shipments | createShipment | create | POST | /v1/shipments |  |
| shipments | getShipment | get | GET | /v1/shipments/{id} |  |
```

### Grain (`test/fixtures/grain-commerce.openapi.json`, 5 ops)

- Minutes: 0.1 (6.2s inspect through import)
- Interventions: 0
- Inspect first line: `Grain Generated API Seed 0.0.0`
- Inspect counts: `5 operations · 2 resources · 3 schemas · none auth`
- Resources: checkout, productCatalog (not addtocart / list / read)
- Check: FAIL (full). Claims 2 to 4 passed. Claim 1: 12 findings on checkout start and addToCart. See N02.
- Import: ok. `import { GrainGeneratedAPISeedClient } from './generated/sdk.ts'` and consumer `from 'grain-generated-api-seed'` both `typeof function`.

Inspect table (required quote):

```
Grain Generated API Seed 0.0.0
5 operations · 2 resources · 3 schemas · none auth
base http://127.0.0.1

| Resource | Op | Kind | Method | Path | Page |
| --- | --- | --- | --- | --- | --- |
| checkout | Checkout.start | action | POST | /__grain/resources/checkout/start |  |
| productCatalog | ProductCatalog.addToCart | action | POST | /__grain/resources/productcatalog/addtocart |  |
| productCatalog | ProductCatalog.list | list | GET | /__grain/resources/productcatalog/list |  |
| productCatalog | ProductCatalog.read | get | GET | /__grain/resources/productcatalog/read |  |
| productCatalog | ProductCatalog.search | action | GET | /__grain/resources/productcatalog/search |  |
```

Client fields are `checkout` / `productCatalog`. CLI help keys are the same. MCP catalog `addToCart` body includes `quantity`. Tool example is `client.productCatalog.list()`.

### apple-asc (`experiments/generation/specs/apple-asc.json`, 252 ops)

- Minutes: 0.2 (8.3s inspect through limited check; import instant after)
- Interventions: 0
- Inspect first line: `App Store Connect API 1.4.1`
- Inspect counts: `252 operations · 48 resources · 243 schemas · bearer auth`
- Resources (48): ageratingdeclarations, appcategories, appencryptiondeclarations, appinfolocalizations, appinfos, apppreorders, apppreviews, apppreviewsets, apppricepoints, appprices, apppricetiers, apps, appscreenshots, appscreenshotsets, appstorereviewattachments, appstorereviewdetails, appstoreversionlocalizations, appstoreversionphasedreleases, appstoreversions, appstoreversionsubmissions, plus 28 more
- Check: FAIL. Used `lockstep check --limit 5` (full 252-op check would be tens of minutes). Proposal: 5 scenarios, 5/48 resources. Claims 2 to 4 passed. Claim 1: 2 Python findings. See survivor F08.
- Import: ok. `import { AppStoreConnectClient } from './generated/sdk.ts'` and consumer `from 'app-store-connect-api'` both ok.
- Generate wrote 18 files. `ir.json omitted (12281800 bytes)` in `generated/ir.skipped.txt`. Not counted as a friction.

## DFK2

| | before D6 | after D6 (one spec) | Harbor | Grain | apple-asc |
| --- | ---: | ---: | ---: | ---: | ---: |
| minutes | 15 | 1 | <1 (0.3) | <1 (0.1) | <1 (0.2) |
| interventions | 8 | 0 | 0 | 0 | 0 |
| import | unreached | yes | yes | yes | yes |
| check | FAIL | PASS | FAIL | FAIL | FAIL (`--limit 5`) |

Kit import is reached on all three. Check at F5 was red on all three. That line is stale after `2c52ed6`.

## DFK2 remasure (after `2c52ed6`)

Same three scratches. Inspect → generate → check → Node 22 import. 0 hand-edits. Date 2026-08-23.

| | Harbor | Grain | apple-asc |
| --- | ---: | ---: | ---: |
| minutes | 0.16 | 0.09 | 0.36 |
| interventions | 0 | 0 | 0 |
| import | ok | ok | ok |
| check | **PASS** | FAIL (N02) | **PASS** (`--limit 5`) |

Harbor four claims green. apple-asc hyphen pick gone. Grain Claim 1 still fails on Checkout.start / addToCart. See `N02-DIAG.md`.

## Maintenance (D4 once)

Target: `experiments/dogfood/scratch-maint/openapi.json` copied to `experiments/friction/scratch-maint/openapi.json`. `--registry experiments/friction/scratch-maint/registry.json`. No write to `experiments/adapt/registry.json`.

F18 tree `--exports` (`f18-exports.json` with `cli.sessions.store.list`):

```
adapt @solana/pay-kit: 0/5 mapped
  suggested GET /api/v1/fortune → cli.sessions.store.list (low)
  suggested GET /api/v1/joke → cli.sessions.store.list (low)
  suggested GET /api/v1/quote/{symbol} → cli.sessions.store.get (low)
  suggested GET /api/v1/stream → cli.sessions.store.list (low)
published client covers 0 of 5 operations
```

Adapter has no `store.list` / `store.get`. Suggestions only, confidence low.

Honest PayKit (`experiments/dogfood/scratch-maint/static-exports-ts.json`):

```
adapt @solana/pay-kit: 0/5 mapped
published client covers 0 of 5 operations
  uncovered GET /api/v1/fortune fortune_list_1
  uncovered GET /api/v1/joke joke_list_3
  uncovered GET /api/v1/quote/{symbol} quote_get_2
  uncovered GET /api/v1/stream stream_list_5
  uncovered POST /api/v1/summarize summarize_create_4
```

Still 0/5. Expected. Not counted as a friction.

Relative `--spec ./openapi.json` from the scratch dir via `pnpm --dir <lockstep>` failed (survivor F02). Adapt and propose were rerun with absolute paths. That is the only D4 hand workaround. An accidental `scenarios/proposed.yaml` at the compiler root was deleted. Default registry hash unchanged.

Reference server on `http://127.0.0.1:18791`. Token in env only, redacted in the runner.

Honest empty-class adapters, `lockstep audit`:

```
PayKit Playground: harness could not drive this client, 5 scenarios, mode live
```

EXECUTIVE: `0 client, 0 spec, 10 harness`.

Init's classless `adapters/python.py` (comment only) was audited first and mislabeled four Python rows as client. See survivor F20.

## DFM2

Tool (honest empty adapters, reference server):

| client | spec | harness |
| ---: | ---: | ---: |
| 0 | 0 | 10 |

Headline: harness could not drive this client.

Manual leftovers from D4, still true, listed separately and not added to FRIC2:

- F14: `GET https://402.surfnet.dev/openapi.json` → `http_code=404` body `NoSuchKey` `content_type=application/xml; charset=UTF-8`
- Languages not covered (not re-run): Rust, Go, Ruby, PHP, Lua, Kotlin, Swift

## FRIC2

| Class | n |
| --- | ---: |
| blocker | 5 |
| workaround | 1 |
| annoyance | 1 |
| **FRIC2** | **7** |

Baseline was 29 (13/4/12).

### N01 Harbor Python reads ambient LOCKSTEP_TOKEN

- Trying: full `lockstep check` on the Harbor kit.
- Command: `cd experiments/friction/scratch-harbor && pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep check`
- Output (bearer value redacted):

```
✗ Claim 1 SDK equals HTTP
  2 findings
  unauthorized-list / generated Python / list without token: authorization: expected absent, observed Bearer <redacted>
  unauthorized-list / generated Python async / list without token: authorization: expected absent, observed Bearer <redacted>
✓ Claim 2 CLI equals SDK
✓ Claim 3 MCP execute equals SDK
✓ Claim 4 documented examples run
Result: FAIL
```

- Class: **blocker**
- Generated Python sets `self.token = token if token is not None else os.environ.get("LOCKSTEP_TOKEN")`. The harness passes `None` for unauthorized-list. TypeScript does not fall back. Check printed the ambient bearer value to stdout.

### N02 Grain check fails on action responses

- Trying: full `lockstep check` on the Grain kit.
- Command: `cd experiments/friction/scratch-grain && pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep check`
- Output:

```
✗ Claim 1 SDK equals HTTP
  12 findings
  action-checkout-Checkout-start / generated TypeScript / Checkout start: generated TypeScript failed while HTTP succeeded: Checkout start.id: missing required field
  action-checkout-Checkout-start / spec / Checkout start: spec: $.id: missing required field
  action-checkout-Checkout-start / spec / Checkout start: spec: $.user_id: missing required field
  action-checkout-Checkout-start / spec / Checkout start: spec: $.status: missing required field
  action-checkout-Checkout-start / spec / Checkout start: spec: $.created_at: missing required field
  action-checkout-Checkout-start / spec / Checkout start: spec: $.ok: extra field not in spec
  action-productCatalog-ProductCatalog-addToCart / generated TypeScript / ProductCatalog addToCart: generated TypeScript failed while HTTP succeeded: ProductCatalog addToCart.cart: missing required field
  action-productCatalog-ProductCatalog-addToCart / spec / ProductCatalog addToCart: spec: $.cart: missing required field
Result: FAIL
```

- Class: **blocker**
- After D6 this Grain check was PASS. The reference server body does not satisfy the Cart / CartAddResult required fields and adds `ok`.

### Survivor F02 Adapt and propose still resolve from the compiler cwd

- Trying: adapt the playground spec from the scratch dir the same way inspect worked.
- Command: `cd experiments/friction/scratch-maint && pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep adapt @solana/pay-kit --spec ./openapi.json --exports ./f18-exports.json --out ./adapters/typescript.f18.ts --registry ./registry.json`
- Output:

```
/Users/efebarandurmaz/oss/lockstep/openapi.json not found. Set api.spec in lockstep.yaml or pass the OpenAPI path.
```

- Also: `lockstep propose ./openapi.json --out ./scenarios/proposed.yaml` wrote `/Users/efebarandurmaz/oss/lockstep/scenarios/proposed.yaml` (deleted). `inspect ./openapi.yaml` and `generate` from the kit scratches used INIT_CWD correctly.
- Class: **blocker**
- First-time user: adapt looks like the spec is missing. The file is in the scratch dir.

### Survivor F08 Hyphenated Python operation ids miss pick()

- Trying: `lockstep check --limit 5` on apple-asc.
- Command: `cd experiments/friction/scratch-apple-asc && pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep check --limit 5`
- Output:

```
✗ Claim 1 SDK equals HTTP
  2 findings
  unauthorized-list / generated Python / list without token: published client did not execute: no adapter for appCategories-get_collection
  unauthorized-list / generated Python async / list without token: published client did not execute: no adapter for appCategories-get_collection
Result: FAIL
```

- Class: **blocker**
- Generated method is `appCategories_get_collection`. `pick()` still replaces `:` and `.` only. Dots are gone (Grain). Hyphens returned.

### Survivor F20 Init classless Python adapter is a client finding

- Trying: `lockstep audit` after init, before writing a Python class. Honest TS adapter was the empty class. Init Python file was only the comment `# Empty adapter.`
- Command: `lockstep audit --config …/scratch-maint/lockstep.yaml --base-url http://127.0.0.1:18791`
- Output:

```
PayKit Playground: 9 findings, 5 scenarios, mode live
  high F01 published client did not execute: no adapter for fortune_list_1 (fortune.list)
  high F02 Published Python (solana-pay-kit) failed while HTTP succeeded: AttributeError: adapter does not define class PayKitPlaygroundPublished; found: no classes. Set clients[].className in lockstep.yaml.
```

- EXECUTIVE on that run: `4 client/API mismatches` and `4 client, 0 spec, 5 harness`. Headline was not "harness could not drive this client".
- Class: **blocker**
- After writing an empty `PayKitPlaygroundPublished` class (no PayCore import), the headline and 0/0/10 class counts were correct. Init's comment-only file is the leftover.

### Survivor F23 Quote scenario is still TODO_symbol

- Trying: `lockstep propose` on the playground spec.
- Command: `lockstep propose <abs>/openapi.json --out <abs>/scenarios/proposed.yaml`
- Output:

```
proposed 5 scenarios
resources 5/5
operations 5/5
list 3, create 1, retrieve 1
runnable 4, needs human 1, destructive 0
Replace TODO_* values. Review delete steps. Do not run them on a shared sandbox without a human.
```

- Scenario `get-quote` has `symbol: TODO_symbol` and `Needs human: path.symbol`. Trust then: `Live GET failed on 1 path (404 missing)`.
- Class: **workaround**

### Survivor F29 Collection GETs stay kind list

- Trying: inspect the synthesized playground spec.
- Command: `lockstep inspect <abs>/openapi.json`
- Output: fortune / joke / stream kind `list`. Stream is SSE in the app. Same table as D4.
- Class: **annoyance**
- This is why F18 still *suggests* `cli.sessions.store.list` (low). The write-into-adapter half did not return.

## Closed here (hit the old step, the old friction did not return)

- F01: `inspect` with no args from Grain/Harbor/apple-asc scratch prints `Need an OpenAPI file`, not Harbor.
- F03: init kept the copied spec. Harbor `kept openapi.yaml`. Grain/apple-asc `spec: ./openapi.json`. No Customer API stub.
- F05 / F06 / F07: `exports` is `./sdk.ts`. README imports `./sdk.ts`. Node 22 imported the package without tsx.
- F09 / F25 / F26 / F28 / F12: Grain is productCatalog / checkout. MCP body has `quantity`. Example is `client.productCatalog.list()`.
- F13: init kit yaml has no `example-sdk` clients.
- F18 write: 0/5 mapped, suggestions only, no `store.list` in the adapter.
- F24 wording: check prints `That is not a published-client audit. Use audit for that.`
- F10 / F11 / F15 / F16 / F17 / F21 / F22 / F27: not reproduced or not re-run. F21's old message appears on trust/audit surface-lag because honest mappings have empty targets (`matchingRegistryPackages` requires a mapped target). `--registry` was passed and used.

## Survivors named

F02, F08, F14 (leftover, not in FRIC2), F20, F23, F29.

New: N01, N02.

## Leftover patches after F5

Closed on the same steps, with a test that fails if the fix is removed:

| Id | Patch | Test |
| --- | --- | --- |
| N01 | Generated Python treats `""` as no token. Harness passes `""` and clears child `LOCKSTEP_TOKEN`. Check redacts bearer text. | `test/check.test.ts` Harbor with ambient `LOCKSTEP_TOKEN`; `test/sdk-py-behavior.test.ts` |
| F02 | `resolveInvocationOut` writes missing `--out` into `INIT_CWD` when the process cwd is this compiler. Adapt `--spec` / `--exports` / `--from-dir` use `resolveUserPath`. | `test/project.test.ts` |
| F08 | Python `pick()` also replaces `-`. | `test/fixtures/hyphen-opid.yaml` + `test/check.test.ts` |
| F20 | `does not define class` / `no classes` classify as harness. | `test/audit-class.test.ts` |

Still open from this count after leftover `2c52ed6`: N02, F23, F29. F14 stays leftover, not in FRIC2. Product commit `2c52ed6`.

## N02 remasure

Action fallback now calls `shapeSuccess`. Kinds-loop guard in `test/serve.test.ts`. Grain check after the fix:

```
pnpm lockstep check --config experiments/friction/scratch-grain/lockstep.yaml
```

Result: PASS. 0.07 min. Claims 1 to 4 green. Harbor and apple-asc stay PASS from the post-`2c52ed6` remasure.

