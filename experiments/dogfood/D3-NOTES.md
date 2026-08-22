# D3 kit dogfood: Grain commerce seed

Date: 2026-08-23. Spec copy in `scratch-kit/openapi.json` from `~/Documents/grain/crates/grain_codegen/tests/fixtures/fullstack_commerce.openapi.json.golden`. Grain was not modified.

Attempt: generate a kit, import it the way an owner would, run three tasks against `lockstep serve`, run `lockstep check`, install the generated CI file, and run MCP with a subagent that only had search/execute.

DFK clock started at unix 1787438104. Last timed command: 862s (~14 min). Plus inspect/init/generate from the start of the gate (~1 min). **About 15 minutes.** The owner would not import this kit. DFK is unreached.

## Interventions

| # | What I had to do | Why |
| --- | --- | --- |
| 1 | Pass `--config scratch-kit/lockstep.yaml` | `pnpm --dir <lockstep> lockstep inspect` inspected Harbor |
| 2 | Pass an absolute OpenAPI path | `./openapi.json` resolved to `/Users/efebarandurmaz/oss/lockstep/openapi.json` |
| 3 | Hand-edit `api.spec` to `./openapi.json` and `api.baseUrl` to `http://127.0.0.1:8788` | `init` wrote a Customer API stub pointing at `./openapi.yaml` |
| 4 | `pnpm add -D tsx` in a throwaway consumer | `pnpm add ./generated` then `node` could not load `sdk.ts` |
| 5 | Transpile `sdk.ts` / `mcp.ts` / `cli.ts` with the compiler's TypeScript | package.json still exports `./sdk.ts` even after `sdk.js` exists |
| 6 | `python3 -m venv` then `pip install generated` | system `pip install --user` built `UNKNOWN-0.0.0` and died on permissions |
| 7 | `lockstep serve --port 8788` | yaml baseUrl was hand-set to 8788; default serve picks port 0 |
| 8 | Write `mcp-run.mjs` and compile `mcp.ts` | generate does not ship a runnable MCP binary |

## What ran

Three tasks against the reference server (list catalog, search, add to cart):

- Python via `sys.path` + `from sdk import GrainGeneratedAPISeedClient`: success. 5 / 5 / cart `addtocart_6`.
- Python after venv pip: package name `grain-generated-api-seed` installs. `import grain_generated_api_seed` fails. `from sdk import ...` works.
- TypeScript via `pnpm add <generated>` + `node`: fail. Exact error below.
- TypeScript via `tsx tasks.mjs`: success. cart `addtocart_7`.
- TypeScript via compiled `sdk.js` file import: success. cart `addtocart_8`. Package export still fails.

`lockstep check --config scratch-kit/lockstep.yaml`: **FAIL**. Claims 2-4 passed. Claim 1: 10 Python findings, `no adapter for ProductCatalog.list` (and addToCart, read, search). Generated Python methods are `ProductCatalog_list`. The harness `pick()` replaces `:` not `.`.

CI: copied `generated/ci/lockstep.yml` to `scratch-kit/.github/workflows/lockstep.yml`. From the scratch cwd, `pnpm lockstep inspect` printed Harbor 2026-08. The workflow assumes this repository.

MCP subagent: search returned five mashed resource names. List and search worked. Add-to-cart 422 `{ error: 'invalid', field: 'quantity' }` because the catalog has no body schema. Retry with `quantity: 1` succeeded (`addtocart_9`).

## Verbatim

### Harbor instead of Grain

```
pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep inspect
```

```
Harbor 2026-08
12 operations · 4 resources · 11 schemas · bearer auth
```

No error. Silent wrong API.

### Relative spec

```
pnpm --dir /Users/efebarandurmaz/oss/lockstep lockstep inspect ./openapi.json
```

```
/Users/efebarandurmaz/oss/lockstep/openapi.json not found. Set api.spec in lockstep.yaml or pass the OpenAPI path.
```

The file was in the scratch directory.

### Init stub

`lockstep init --out scratch-kit/lockstep.yaml` wrote `openapi.yaml` (title Customer API, path `/things`) and pointed `api.spec` at it. Scratch already had `openapi.json`. Init does not look for that name.

### Node import after `pnpm add`

```
pnpm add /Users/efebarandurmaz/oss/lockstep/experiments/dogfood/scratch-kit/generated
node --input-type=module -e "import { GrainGeneratedAPISeedClient } from 'grain-generated-api-seed'"
```

```
SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript parameter property is not supported in strip-only mode
    at ...
file:///.../generated/sdk.ts:292
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
```

README says `import { GrainGeneratedAPISeedClient } from "./sdk.js"`. There is no `sdk.js` until we transpile.

### Check

```
LOCKSTEP CHECK
...
✗ Claim 1 SDK equals HTTP
  10 findings
  list-list / generated Python / list list: published client did not execute: no adapter for ProductCatalog.list
  ...
✓ Claim 2 CLI equals SDK
✓ Claim 3 MCP execute equals SDK
✓ Claim 4 documented examples run
Result: FAIL
```

### Pip (system 3.9, no venv)

```
Building wheels for collected packages: UNKNOWN
  Created wheel for UNKNOWN: filename=UNKNOWN-0.0.0-py3-none-any.whl size=964
ERROR: Could not install packages due to an OSError: [Errno 1] Operation not permitted: '.../UNKNOWN-0.0.0.dist-info'
```

### Generated CI from scratch

```
cd experiments/dogfood/scratch-kit && pnpm lockstep inspect
```

```
Harbor 2026-08
12 operations · 4 resources
```

## Would the owner import this?

No. TypeScript `pnpm add ./` does not load under Node 22. Resource names are `grainResourcesProductcatalogList`. Check is red. Python import name is `sdk`, not the package name.
