# Dogfood friction log

FRIC counted here. Wording is from the commands, not cleaned up afterwards. Classes: blocker, workaround, annoyance.

D3 notes: `D3-NOTES.md`. D4 notes: `D4-NOTES.md`.

## Count

| Class | n |
| --- | ---: |
| blocker | 13 |
| workaround | 4 |
| annoyance | 12 |
| **FRIC** | **29** |

## D3. Grain kit

### F01 Harbor instead of Grain

- Trying: inspect the Grain spec from the scratch directory using the house CLI.
- Command: `pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep inspect`
- Output:

```
Harbor 2026-08
12 operations · 4 resources · 11 schemas · bearer auth
```

- Class: **blocker**
- First-time user: trusts it. Generates Harbor. Never sees Grain.

### F02 Relative spec resolved from the compiler repo

- Trying: pass the spec that is in the scratch cwd.
- Command: `pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep inspect ./openapi.json`
- Output:

```
/Users/efebarandurmaz/oss/lockstep/openapi.json not found. Set api.spec in lockstep.yaml or pass the OpenAPI path.
```

- Class: **blocker**
- First-time user: believes the file is missing. The file is next to them.

### F03 Init writes a stub spec while openapi.json is already there

- Trying: `lockstep init --out scratch-kit/lockstep.yaml` after copying Grain to `openapi.json`.
- Command: `pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep init --out .../scratch-kit/lockstep.yaml`
- Output: wrote `openapi.yaml` titled Customer API, path `/things`, `listThings`. `lockstep.yaml` says `name: Customer API` and `spec: ./openapi.yaml`.
- Class: **blocker**
- First-time user: runs generate and compiles the stub.

### F04 Hand-edit required before generate

- Trying: point the project at Grain.
- Command: edit `scratch-kit/lockstep.yaml` `api.spec` to `./openapi.json` and `api.baseUrl` to `http://127.0.0.1:8788`.
- Output: none. Intervention 3.
- Class: **workaround**
- First-time user: does this only if they notice F03.

### F05 Node cannot import the kit it just installed

- Trying: import the generated client the way the README says (`pnpm add ./` then Node).
- Command:

```
pnpm add /Users/efebarandurmaz/oss/lockstep/experiments/dogfood/scratch-kit/generated
node --input-type=module -e "import { GrainGeneratedAPISeedClient } from 'grain-generated-api-seed'"
```

- Output:

```
SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript parameter property is not supported in strip-only mode
file:///.../generated/sdk.ts:292
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
```

- Class: **blocker**
- First-time user: stops. The package installed. It does not load.

### F06 README imports ./sdk.js

- Trying: follow the generated README TypeScript snippet.
- Command: `import { GrainGeneratedAPISeedClient } from "./sdk.js"`
- Output:

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '.../generated/sdk.js'
```

- Class: **annoyance**
- First-time user: copies the snippet, file is missing. package.json exports `./sdk.ts`.

### F07 tsx needed to run three tasks in TypeScript

- Trying: run `tasks.mjs` after F05.
- Command: `pnpm add -D tsx` then `./node_modules/.bin/tsx tasks.mjs`
- Output: three tasks succeeded (catalog 5, search 5, cart addtocart_7). `pnpm exec tsx` first failed with `ERR_PNPM_IGNORED_BUILDS` / esbuild.
- Class: **workaround**
- First-time user: may not know tsx. Python via `from sdk import ...` worked without this.

### F08 Check fails on dotted Python operation ids

- Trying: `lockstep check` on the Grain kit.
- Command: `pnpm lockstep check --config .../scratch-kit/lockstep.yaml`
- Output:

```
✗ Claim 1 SDK equals HTTP
  10 findings
  list-list / generated Python / list list: published client did not execute: no adapter for ProductCatalog.list
  list-list / generated Python async / list list: published client did not execute: no adapter for ProductCatalog.list
  create-addtocart / generated Python / create addtocart: published client did not execute: no adapter for ProductCatalog.addToCart
  ...
✓ Claim 2 CLI equals SDK
✓ Claim 3 MCP execute equals SDK
✓ Claim 4 documented examples run
Result: FAIL
```

- Class: **blocker**
- First-time user: thinks Python is broken or adapters are missing. Generated methods are `ProductCatalog_list`. The harness replaces `:` not `.`. The words say "published client".

### F09 Resource names from the last path segment

- Trying: read inspect and then use the client.
- Command: `lockstep inspect` (absolute spec)
- Output:

```
Grain Generated API Seed 0.0.0
5 operations · 5 resources · 3 schemas · none auth
```

Resources: `addtocart`, `list`, `read`, `search`, `start`. Client fields: `grainResourcesProductcatalogList`. `ProductCatalog.read` is kind `list`.
- Class: **annoyance**
- First-time user: would not show this client to anyone.

### F10 Generated CI inspects Harbor

- Trying: install `generated/ci/lockstep.yml` into the scratch copy and run the first job command from that folder.
- Command: `cd experiments/dogfood/scratch-kit && pnpm lockstep inspect`
- Output:

```
Harbor 2026-08
12 operations · 4 resources
```

- Class: **blocker**
- First-time user: greens CI on the wrong API. Same root as F01.

### F11 pip on system 3.9 builds UNKNOWN

- Trying: `python3 -m pip install --user scratch-kit/generated`
- Command: same
- Output:

```
Building wheels for collected packages: UNKNOWN
  Created wheel for UNKNOWN: filename=UNKNOWN-0.0.0-py3-none-any.whl size=964
ERROR: Could not install packages due to an OSError: [Errno 1] Operation not permitted: '.../UNKNOWN-0.0.0.dist-info'
```

- Class: **workaround**
- First-time user: a venv + newer pip installed `grain-generated-api-seed`. Then `import grain_generated_api_seed` failed. `from sdk import GrainGeneratedAPISeedClient` worked.

### F12 MCP catalog has no body fields

- Trying: MCP execute add-to-cart from catalog names only.
- Command:

```
node mcp-run.mjs execute "async () => { return await client.grainResourcesProductcatalogAddtocart.create({ productId: 'list_1' }); }"
```

- Output: `BadRequestError: 422` body `{ error: 'invalid', field: 'quantity' }`
- Class: **annoyance**
- First-time user / agent: retries after the 422. Catalog `pathParams` is `[]`. Tool example is `client.customers.list()`.

### F13 Init leftover published adapters

- Trying: use the project file init wrote.
- Command: read `scratch-kit/lockstep.yaml`
- Output: `includeGenerated: false`, `clients` pointing at `example-sdk` / `CustomerClient`.
- Class: **annoyance**
- First-time user: audit would load empty example adapters.

## D4. pay-kit

### F14 Hosted playground spec is 404

- Trying: GET a machine-readable spec without writing in pay-kit.
- Command: `curl ... https://402.surfnet.dev/openapi.json`
- Output: `http_code=404` body `NoSuchKey` `server: UploadServer`
- Class: **blocker**
- First-time user: README points at that host. There is no checked-in OpenAPI.

### F15 adapt --from-dir needs dist/

- Trying: adapt the local TypeScript checkout.
- Command: `pnpm lockstep adapt @solana/pay-kit --from-dir ~/oss/pay-kit/typescript/packages/pay-kit ...`
- Output: `Error: Cannot find module '.../pay-kit/dist/index.js'` `MODULE_NOT_FOUND`
- Class: **blocker**
- First-time user: runs `pnpm build` inside pay-kit, which this campaign forbids, or gives up.

### F16 adapt Python uses bare python3 3.9

- Trying: `--from-dir ~/oss/pay-kit/python/src`
- Command: `pnpm lockstep adapt solana-pay-kit --language py --from-dir .../python/src --import solana_pay_kit`
- Output: `ImportError: cannot import name 'StrEnum' from 'enum' (.../Python3.9/.../enum.py)`
- Class: **blocker**
- First-time user: package requires `>=3.11`. Adapt does not say that.

### F17 pip has no solana-pay-kit

- Trying: first-time `lockstep adapt solana-pay-kit` (install path).
- Command: same, no `--from-dir`
- Output: `ERROR: No matching distribution found for solana-pay-kit (from versions: none)`
- Class: **blocker**
- First-time user: stops. Local name is `solana-pay-kit`. It is not on PyPI as a wheel.

### F18 npm adapt false-maps 4/5 to store.list

- Trying: `lockstep adapt @solana/pay-kit` against the playground spec.
- Command: adapt with a sandbox npm install of `@solana/pay-kit@0.8.0`
- Output:

```
adapt @solana/pay-kit: 4/5 mapped
  GET /api/v1/fortune → cli.sessions.store.list (medium)
  GET /api/v1/joke → cli.sessions.store.list (medium)
  GET /api/v1/quote/{symbol} → store.get (medium)
  GET /api/v1/stream → cli.sessions.store.list (medium)
published client covers 4 of 5 operations
```

- Class: **blocker**
- First-time user: believes the official SDK covers fortune/joke/quote/stream. Those targets are replay-store internals.

### F19 Honest PayKit surface maps 0/5

- Trying: adapt from the real PayKit exports (`createPayKit`, `requirePayment`, `configure`).
- Command: `lockstep adapt @solana/pay-kit --exports scratch-maint/static-exports-ts.json`
- Output: `adapt @solana/pay-kit: 0/5 mapped` all five uncovered.
- Class: **blocker**
- First-time user: this is the truth. PayKit is not an HTTP client of the playground.

### F20 Audit labels empty adapters as client defects

- Trying: `lockstep audit` with the honest adapters.
- Command: `pnpm lockstep audit --config scratch-maint/lockstep.yaml --base-url http://127.0.0.1:18789`
- Output:

```
PayKit Playground: 10 findings, 5 scenarios, mode live
  high F01 published client did not execute: no adapter for fortune_list_1 (fortune.list)
  high F02 published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
  ...
```

EXECUTIVE.md: "10 client/API mismatches".
- Class: **blocker**
- First-time user: files bugs against pay-kit.

### F21 Trust ignores the scratch registry

- Trying: `lockstep trust` after writing `--registry scratch-maint/registry.json`.
- Command: `pnpm lockstep trust scratch-maint/openapi.json --base-url http://127.0.0.1:18789`
- Output: `No published SDK in the adapter registry matched this spec.`
- Class: **annoyance**
- First-time user: thinks adapt did not take.

### F22 Trust calls a 402 "auth or missing"

- Trying: probe `GET /api/v1/quote/{symbol}` on the reference server.
- Command: trust (same as F21)
- Output: `Live GET failed on 1 path (auth or missing).` Quote returned 402. Spec has 402, no 404.
- Class: **annoyance**
- First-time user: looks for a token. The 402 is Payment Required.

### F23 Quote scenario is TODO_symbol

- Trying: propose + check the playground spec.
- Command: `lockstep propose` then check
- Output: `Replace TODO_* values.` Quote skipped (`needs human: path.symbol`).
- Class: **workaround**
- First-time user: check still PASSed on the other four generated scenarios. They think published pay-kit was proven. It was not.

### F24 Check green is the generated kit

- Trying: prove four claims on pay-kit.
- Command: `pnpm lockstep check experiments/dogfood/scratch-maint/openapi.json`
- Output: `Result: PASS` TypeScript, Python, async Python matched HTTP.
- Class: **annoyance**
- First-time user: same as F23. The green is Lockstep versus Lockstep.

## Small humiliating ones (still counted above or here)

### F25 CLI help uses addtocart, client uses grainResourcesProductcatalogAddtocart

- Trying: run the generated CLI from `--help`.
- Class: **annoyance**

### F26 JSDoc says `client.list.listAll()`

- Trying: read `sdk.ts` paginate docs.
- Class: **annoyance**

### F27 generated/ is gitignored

- Trying: keep the scratch kit as evidence.
- Class: **annoyance**
- First-time user: does not care. The author had to `git add -f`.

### F28 MCP tool example is customers.list

- Trying: execute from the tool description only.
- Class: **annoyance**

### F29 Collection GETs become list, which enabled F18

- Trying: inspect the synthesized playground spec.
- Output: fortune/joke/stream kind `list`. Stream is SSE in the app.
- Class: **annoyance**
