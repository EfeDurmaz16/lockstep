# Friction clusters

Law: `docs/friction-campaign-prompt.md` F1. Source: `experiments/dogfood/FRICTION.md`. Grouped by root cause, not by class or symptom.

Every id is in exactly one cluster. D6 closed five blockers. They still sit in their clusters so the re-run can prove they stay gone.

## Arithmetic

| Cluster | Count | Ids |
| --- | ---: | --- |
| C1 Invocation cwd | 2 | F01 F02 |
| C2 Init template | 3 | F03 F04 F13 |
| C3 TypeScript delivery | 3 | F05 F06 F07 |
| C4 Shape pass | 4 | F09 F25 F26 F29 |
| C5 Python package identity | 1 | F11 |
| C6 MCP catalog | 2 | F12 F28 |
| C7 Adapt mapping confidence | 3 | F18 F19 F20 |
| C8 Adapt load path | 3 | F15 F16 F17 |
| C9 Generated CI | 1 | F10 |
| C10 Trust, propose, check wording | 4 | F21 F22 F23 F24 |
| C11 Hosted spec | 1 | F14 |
| C12 House gitignore | 1 | F27 |
| C13 Harness pick | 1 | F08 |
| **Total** | **29** | 2+3+3+4+1+2+3+3+1+4+1+1+1 = 29 |

Ids present: F01–F29 once each.

## Where this differs from the prompt hint

The prompt expected: working directory and spec resolution; init stubs; TypeScript delivery; resource naming; Python env and module naming; adapt mapping confidence; scenario and trust quality.

1. Adapt is two clusters. F18 F19 F20 are confidence and finding class (C7). F15 F16 F17 are load and install (C8). Same command, different defect.
2. F08 is harness `pick()`, not naming. D6 closed the lookup. F3 still owns the naming half of F24–F29 that is actually naming.
3. F10 is the generated CI template, not cwd. After D6, F01 and F02 are the cwd pair. The leftover is `renderCi()` assuming this repo.
4. MCP catalog is its own cluster (F12 F28). The Harbor example is a static string, not a shape-pass collapse.
5. F14 is a host 404. Not a Lockstep defect.
6. F27 is this repo's `.gitignore`. A first-time user never hits it.
7. F24 is check-versus-audit wording, not naming.
8. F29 enabled F18 (collection GET → kind `list` → leaf `list` scores 3). The kind rule lives in the shape pass (C4). The write-into-adapter rule lives in C7. C7 is first.

Fix order after this page: C7, then C4, then remaining by count (C2 C3 C8 C10 at 3–4, then the singles).

## Clusters

### C1 Invocation cwd

Defect: the CLI used the compiler process cwd, so `pnpm --dir lockstep` from a kit printed Harbor and resolved `./openapi.json` against this repo.

Ids: F01, F02.

Code: `src/project.ts` `invocationCwd`, `resolveProject`, `resolveUserPath`, `isCompilerTree`. Wired from `src/cli.ts` `projectOf`.

D6 closed both. Re-run must keep them closed.

### C2 Init template

Defect: `init` copies `examples/customer` (Customer API, `example-sdk`, `includeGenerated: false`) and, before D6, wrote a stub yaml even when `openapi.json` was already there.

Ids: F03, F04, F13.

Code: `src/init.ts` (`ALWAYS` / `IF_MISSING`). Template: `examples/customer/lockstep.yaml`.

F03 is closed (keeps `openapi.json`, rewrites `api.spec`). F04 was the hand-edit that F03 forced. F13 leftover published-client stubs are still open.

### C3 TypeScript delivery

Defect: the kit is source-only (`exports` → `./sdk.ts`). Node 22 strip-types rejected parameter properties. The README still imports `./sdk.js`. Tasks needed `tsx`.

Ids: F05, F06, F07.

Code: `src/generate.ts` `generatePackageJson`, constructor emit, README snippet, CLI/MCP `./sdk.js` import. PKG-01 in `src/dx-score.ts` only checks that an exports map exists.

F05 is closed (plain constructor). F4 must pick source-only versus built output and make PKG-01 test that decision.

### C4 Shape pass

Defect: two naming passes disagree, and collection GETs become kind `list` when the last segment is not `{id}`. IR grouping uses the last static segment (`addtocart`, `list`, `read`). Client namespaces camel-join the whole path (`grainResourcesProductcatalogList`). JSDoc and CLI help keys use the IR word. Dispatch uses the surface name.

Ids: F09, F25, F26, F29.

Code:

- `src/parse.ts` `inferKind`
- `src/shape.ts` `resourceName`, `pathResourceName`
- `src/semantic-classify.ts` `classify`, `roleFromHttp`
- `src/semantic-name.ts` `joinResource`, `nameOperation`
- `src/generate.ts` `surfaceNs`, pager JSDoc (`resource.name` vs `surfaceNs`), `RESOURCE_HELP` keys

Grain fixture to commit: `experiments/dogfood/scratch-kit/openapi.json` (copy of Grain `fullstack_commerce.openapi.json.golden`). `x-grain-resource` is ignored.

F08 is not in this cluster. Prompt F3 listed it with naming. The failing message was `no adapter for ProductCatalog.list` because `pick()` replaced `:` not `.`. That is C13.

### C5 Python package identity

Defect: the wheel name is the slug (`grain-generated-api-seed`). The import module is `sdk`. Old system pip built `UNKNOWN-0.0.0`. `import grain_generated_api_seed` fails.

Ids: F11.

Code: `src/generate.ts` `generatePyProject` (`py-modules = ["sdk"]`).

F4 decides the convention.

### C6 MCP catalog

Defect: the catalog lists `pathParams` and never body or query fields. The execute tool and skill example is hardcoded `client.customers.list()`.

Ids: F12, F28.

Code: `src/generate.ts` MCP catalog rows and execute schema. `pickExample` exists and is unused for that string.

### C7 Adapt mapping confidence

Defect: a score of 3 from path or verb similarity is written into the adapter at `medium`. Audit then prints every adapter miss and import error as a client/API mismatch.

Ids: F18, F19, F20.

Code:

- `src/adapt.ts` `scoreTarget`, `mapOpsToExports` (accept at score >= 3; `medium` below 6)
- `src/adapt.ts` `emitTypescriptAdapter` / `emitPythonAdapter` (empty class when nothing maps)
- `src/harness.ts` `clientDidNotRun` (import / no adapter → "published client did not execute")
- `src/audit.ts` `renderExecutive` (`N client/API mismatches`, no class split)

F18: `GET /api/v1/fortune` → `cli.sessions.store.list` (medium). Leaf `list` matches kind `list`.
F19: honest PayKit exports map 0/5. That is the truth. The defect is presenting a false 4/5 as coverage, then presenting the empty adapter as a client lie.
F20: EXECUTIVE.md "10 client/API mismatches" on empty adapters and `ModuleNotFoundError`.

This cluster is first. Third time a harness failure was sold as someone else's defect.

### C8 Adapt load path

Defect: `--from-dir` follows package `exports` to `dist/index.js` and Python introspection uses bare `python3`. The install path assumes a registry name that may not exist.

Ids: F15, F16, F17.

Code: `src/adapt.ts` `runtimeNpmTree`, `introspectPython` (`spawnSync("python3")`), `installPublished`. Contrast: harness `spawnPython` uses `uv run --python <floor>` (`src/python-floor.ts`).

F17 (`pip` has no `solana-pay-kit`) is also an upstream fact. Stay here because adapt has no local-name fallback once `--from-dir` is the intended path.

### C9 Generated CI

Defect: `renderCi()` emits this repo's loop (`pnpm install`, `pnpm build`, `pnpm lockstep …`). A copied kit has no `pnpm lockstep`.

Ids: F10.

Code: `src/ci-workflow.ts`. Emitted from `src/generate.ts` and `src/audit.ts`.

Dogfood logged Harbor on `cd scratch-kit && pnpm lockstep inspect`. That command still uses the house workspace. After D6, a kit with `lockstep.yaml` should inspect itself when `INIT_CWD` is the kit. The remaining product defect is the yaml contents.

### C10 Trust, propose, check wording

Defect: trust always reads `experiments/adapt/registry.json`, labels any failed GET "auth or missing", propose fills path params with `TODO_*`, and check stdout does not say the green is generated kit versus HTTP.

Ids: F21, F22, F23, F24.

Code:

- `src/trust.ts` `runTrust` / `trustVerdict` / `defaultRegistryPath`
- `src/propose.ts` `todoArgs`
- `src/check.ts` skips `needsHuman` other than `body`; report has no "not a published-client audit" line
- Help already says it (`src/help.ts` check)

### C11 Hosted spec

Defect: `GET https://402.surfnet.dev/openapi.json` is 404 `NoSuchKey`. The pay-kit README points at that host. There is no checked-in OpenAPI.

Ids: F14.

Not Lockstep. Written reason at F4/F7: we do not own the host. Fixing it means writing in pay-kit, which is blocked. Scratch already synthesizes the playground spec.

### C12 House gitignore

Defect: this repo's `.gitignore` has `generated/`, so dogfood evidence needed `git add -f`.

Ids: F27.

A first-time user generating into their own repo does not hit this. Cost of a one-line exception is small. Still assigned so the id is not lost.

### C13 Harness pick

Defect: generated Python methods are `ProductCatalog_list`. The harness replaced `:` and not `.`, then said "published client did not execute".

Ids: F08.

Code: `src/adapter.ts` / Python runner `pick()`. D6 closed the lookup. The "published client" wording on a generated check is C10/F24.

## Already closed (D6)

| Id | Cluster | Still true? |
| --- | --- | --- |
| F01 | C1 | must stay closed |
| F02 | C1 | must stay closed |
| F03 | C2 | must stay closed |
| F05 | C3 | must stay closed |
| F08 | C13 | must stay closed |
