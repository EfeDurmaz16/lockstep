# D4 maintenance dogfood: pay-kit

Date: 2026-08-23. Target: `~/oss/pay-kit`. All writes under `experiments/dogfood/scratch-maint/`. pay-kit was read only. `CAMPAIGN.md` not edited. Default `experiments/adapt/registry.json` sha256 `c9b0d9f28bd515a19be51cefbf5532c5ae3d3622d82f51bdce33f49f2d4b90c3` unchanged.

pay-kit SDKs are payment-gate libraries (server + client), not HTTP clients of the playground REST API. Adapt cannot honestly map OpenAPI operations to PayKit methods. That is a Lockstep audit-path finding, not a pay-kit client defect.

## Spec

### Live GET

```
curl -sS -D scratch-maint/openapi-fetch.headers -o scratch-maint/openapi-fetch.body -w "http_code=%{http_code}\n" --max-time 20 https://402.surfnet.dev/openapi.json
```

Exact result:

```
url_effective=https://402.surfnet.dev/openapi.json
http_code=404
content_type=application/xml; charset=UTF-8
```

Body:

```
<?xml version='1.0' encoding='UTF-8'?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>
```

Headers: HTTP/2 404, `server: UploadServer` (GCS static site). The hosted playground UI proxies `/openapi.json` to a local API in dev (`playground/app/vite.config.ts`). The public host does not serve a spec.

No checked-in OpenAPI in pay-kit. Playground emits OAS 3.1 at runtime via `pay.openapiFromExpress(app)`.

### Built-package emitter (blocked)

`~/oss/pay-kit/typescript/packages/pay-kit` has `src/` and `node_modules`, no `dist/`. `package.json` exports `./dist/index.js`.

```
node scratch-maint/try-import-paykit.mjs
```

Exact output:

```
dist exists: false
import dist: Cannot find module '/Users/efebarandurmaz/oss/pay-kit/typescript/packages/pay-kit/dist/index.js' imported from /Users/efebarandurmaz/oss/lockstep/experiments/dogfood/scratch-maint/try-import-paykit.mjs
require @solana/pay-kit from package dir: Cannot find module '/Users/efebarandurmaz/oss/pay-kit/typescript/packages/pay-kit/dist/index.js'
```

Unblock: build pay-kit in that repo (forbidden here), or fetch a live `/openapi.json` from a running playground.

Python import from checkout `python/src` with system `python3` (3.9.6):

```
ImportError: cannot import name 'StrEnum' from 'enum' (/Applications/Xcode.app/Contents/Developer/Library/Frameworks/Python3.framework/Versions/3.9/lib/python3.9/enum.py)
```

pay-kit Python requires `>=3.11`. Existing venv `python/.venv/bin/python` (3.14.6) imports the editable install. Adapt does not use that interpreter; it calls bare `python3`.

### Synthesized spec (used)

`scratch-maint/emit-openapi.mjs` copies `buildOpenApiDocument` from `typescript/packages/pay-kit/src/openapi.ts` and the five always-on priced routes from `typescript/examples/playground-api/index.ts` (same five as `python/examples/playground_api/app.py` discovery). TS `/api/v1/feed` is omitted: it mounts only when `PLAN_ID` exists.

```
node scratch-maint/emit-openapi.mjs
```

Exact output:

```
wrote /Users/efebarandurmaz/oss/lockstep/experiments/dogfood/scratch-maint/openapi.json
paths /api/v1/fortune /api/v1/quote/{symbol} /api/v1/joke /api/v1/summarize /api/v1/stream
ops 5
```

Ops: GET fortune, GET quote/{symbol}, GET joke, POST summarize, GET stream. Offers copied from playground pricing (x-payment-info). No response schemas. That matches the real discovery builder.

```
pnpm lockstep inspect experiments/dogfood/scratch-maint/openapi.json
```

```
PayKit Playground 1.0.0
5 operations · 5 resources · 0 schemas · none auth
base http://127.0.0.1

| Resource | Op | Kind | Method | Path | Page |
| --- | --- | --- | --- | --- | --- |
| fortune | fortune_list_1 | list | GET | /api/v1/fortune |  |
| joke | joke_list_3 | list | GET | /api/v1/joke |  |
| quote | quote_get_2 | get | GET | /api/v1/quote/{symbol} |  |
| stream | stream_list_5 | list | GET | /api/v1/stream |  |
| summarize | summarize_create_4 | create | POST | /api/v1/summarize |  |
```

Parser marks collection GETs as `list`. Stream is not marked SSE (discovery has no content-type).

## Adapt (TS and Python only)

`--registry experiments/dogfood/scratch-maint/registry.json`. Default registry not written.

### TS `--from-dir` checkout

```
pnpm lockstep adapt @solana/pay-kit --spec scratch-maint/openapi.json --language ts --from-dir ~/oss/pay-kit/typescript/packages/pay-kit --out scratch-maint/adapters/typescript.from-dir.ts --registry scratch-maint/registry.json
```

exit 1.

```
Error: Cannot find module '/Users/efebarandurmaz/oss/pay-kit/typescript/packages/pay-kit/dist/index.js'
    ...
  code: 'MODULE_NOT_FOUND',
  path: '/Users/efebarandurmaz/oss/pay-kit/typescript/packages/pay-kit/package.json'
```

No adapter written.

### Python `--from-dir` `python/src`

```
pnpm lockstep adapt solana-pay-kit --spec scratch-maint/openapi.json --language py --from-dir ~/oss/pay-kit/python/src --import solana_pay_kit --out scratch-maint/adapters/python.from-dir.py --registry scratch-maint/registry.json
```

exit 1.

```
ImportError: cannot import name 'StrEnum' from 'enum' (.../Python3.9/.../enum.py)
```

`python3` at adapt time: `/usr/bin/python3` 3.9.6. No adapter written.

### TS/Python `--exports` (static PayKit surface, no HTTP client methods)

Exports taken from `typescript/packages/pay-kit/src/index.ts` + PayKit instance verbs, and `python/src/solana_pay_kit/__init__.py`.

```
pnpm lockstep adapt @solana/pay-kit --spec ... --language ts --exports scratch-maint/static-exports-ts.json --out scratch-maint/adapters/typescript.ts --registry scratch-maint/registry.json
```

```
adapt @solana/pay-kit: 0/5 mapped
published client covers 0 of 5 operations
  uncovered GET /api/v1/fortune fortune_list_1
  uncovered GET /api/v1/joke joke_list_3
  uncovered GET /api/v1/quote/{symbol} quote_get_2
  uncovered GET /api/v1/stream stream_list_5
  uncovered POST /api/v1/summarize summarize_create_4
wrote .../adapters/typescript.ts
```

Every mapping: `target: ""`, confidence `medium`.

```
pnpm lockstep adapt solana-pay-kit --spec ... --language py --exports scratch-maint/static-exports-py.json --import solana_pay_kit --ctor PayCore --out scratch-maint/adapters/python.py --registry scratch-maint/registry.json
```

```
adapt solana-pay-kit: 0/5 mapped
published client covers 0 of 5 operations
  uncovered GET /api/v1/fortune fortune_list_1
  ... same five ...
wrote .../adapters/python.py
```

Same empty targets, confidence `medium`. TS adapter is an empty class. Python adapter still does `from solana_pay_kit import PayCore` and `self.client = PayCore()` with no methods.

This 0/5 is the honest map: PayKit exports `createPayKit` / `requirePayment` / `configure`, not `fortune.list`.

### First-time install path (no `--from-dir`)

TS, npm into `scratch-maint/npm-ts` (published `@solana/pay-kit@0.8.0`):

```
adapt @solana/pay-kit: 4/5 mapped
  GET /api/v1/fortune → cli.sessions.store.list (medium)
  GET /api/v1/joke → cli.sessions.store.list (medium)
  GET /api/v1/quote/{symbol} → store.get (medium)
  GET /api/v1/stream → cli.sessions.store.list (medium)
published client covers 4 of 5 operations
  uncovered POST /api/v1/summarize summarize_create_4
```

False maps. `store.list` / `store.get` are replay-store internals. They match because fortune/joke/stream were parsed as `list` and quote as `get`. Not playground HTTP methods. Adapter written to `adapters/typescript.npm.ts`.

Python, pip wheels into `scratch-maint/pip-py`:

```
ERROR: Could not find a version that satisfies the requirement solana-pay-kit (from versions: none)
ERROR: No matching distribution found for solana-pay-kit
```

exit 1. PyPI has no `solana-pay-kit` wheel. Local package name is `solana-pay-kit` 0.6.0 (`python/pyproject.toml`); venv metadata says 0.5.0 editable.

Sandbox-without-network first try: npm `ENOTFOUND registry.npmjs.org`; pip `No matching distribution`. Logged in `scratch-maint/logs/adapt-install.log`.

## Four claims / audit / trust

### `lockstep check` (generated kit vs reference HTTP)

```
pnpm lockstep check experiments/dogfood/scratch-maint/openapi.json
```

```
LOCKSTEP CHECK
...
✓ Claim 1 SDK equals HTTP
  4 scenarios, TypeScript, Python, and async Python matched HTTP
✓ Claim 2 CLI equals SDK
  2 CLI --json calls matched JSON.stringify of the SDK
✓ Claim 3 MCP execute equals SDK
  2 execute calls matched the SDK
✓ Claim 4 documented examples run
  2 examples matched documented JSON
Result: PASS
```

exit 0. This is the generated kit, not published pay-kit. Quote scenario skipped (`needs human: path.symbol`). Generate wrote 22 files to `scratch-maint/generated`. Propose: 5 scenarios, 4 runnable, 1 human (`TODO_symbol`).

### `lockstep serve` + `trust` + `audit`

Reference server from the copied spec on `http://127.0.0.1:18789`. Token in env only, redacted in `logs/serve.redacted.log`.

```
pnpm lockstep trust scratch-maint/openapi.json --base-url http://127.0.0.1:18789 --out scratch-maint/trust
```

exit 0.

```
LOCKSTEP TRUST

PayKit Playground 1.0.0
base http://127.0.0.1:18789
GET probes 4
spec-vs-wire 0

Live GET failed on 1 path (auth or missing). Spec-vs-wire ran on the responses that returned.
```

Probes: fortune 200, joke 200, stream 200, quote/{symbol} **402**. Surface lag: "No published SDK in the adapter registry matched this spec." Trust reads `experiments/adapt/registry.json`, not `--registry`. Quote 402: spec lists 402 as the only 4xx; reference `notFoundStatus` uses first 4xx when 404 is absent; trust labels that "auth or missing". Discovery 402 means Payment Required, not missing id.

```
pnpm lockstep audit --config scratch-maint/lockstep.yaml --base-url http://127.0.0.1:18789 --out scratch-maint/audit
```

exit 1.

```
PayKit Playground: 10 findings, 5 scenarios, mode live
  high F01 published client did not execute: no adapter for fortune_list_1 (fortune.list)
  high F02 published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
  high F03 published client did not execute: no adapter for summarize_create_4 (summarize.create)
  high F04 published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
  high F07 published client did not execute: no adapter for joke_list_3 (joke.list)
  high F08 published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
  high F09 published client did not execute: no adapter for stream_list_5 (stream.list)
  high F10 published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
  medium F05 published client did not execute: no adapter for quote_get_2 (quote.get)
  medium F06 published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
```

EXECUTIVE.md: "10 client/API mismatches". They are not. TS adapter has no methods (0/5 map). Python adapter imports `solana_pay_kit` on system 3.9 and dies before any call. HTTP column: fortune/joke/stream/summarize 200; quote fail (`TODO_symbol` → `{error: not_found}`). Audit surface-lag also missed the scratch registry.

Go in the generated kit is not executed (NOT COVERED).

## DFM

| # | Class | Finding |
| --- | --- | --- |
| C0 | client | 0. pay-kit is not an HTTP client of this API. No client defect scored. |
| S1 | spec | No checked-in OpenAPI. Discovery is runtime only. |
| S2 | spec | `GET https://402.surfnet.dev/openapi.json` → 404 GCS NoSuchKey. |
| S3 | spec | Discovery has no response schemas and no content-type. Stream is SSE in the app, generic 200 in the spec. |
| S4 | spec | 402 means Payment Required. Spec has no 404. |
| H1 | harness | Adapt maps path/verb onto HTTP-client methods. PayKit is a payment-gate library. Honest exports: **0/5** mapped. |
| H2 | harness | npm `@solana/pay-kit@0.8.0` adapt **false-maps 4/5** to `cli.sessions.store.list` / `store.get` (medium). |
| H3 | harness | `--from-dir` TS requires `dist/` (`MODULE_NOT_FOUND`). |
| H4 | harness | `--from-dir` PY uses bare `python3` (3.9.6 here). Package needs 3.11+ (`StrEnum`). |
| H5 | harness | `pip install solana-pay-kit` (wheels only): no PyPI distribution. |
| H6 | harness | Audit reports empty adapter / `ModuleNotFoundError` as **published-client** findings (10). |
| H7 | harness | Trust and audit surface-lag ignore `--registry`; they read `experiments/adapt/registry.json`. |
| H8 | harness | Reference `notFoundStatus` uses first 4xx (402). Trust prints "auth or missing". |
| H9 | harness | Collection GETs inferred as `list`, which enables H2. |

Counts: **client 0 / spec 4 / harness 9**. Audit folder 10 findings: all H6, not client.

## NOT COVERED languages

From `~/oss/pay-kit/README.md` table (confirmed dirs exist):

| Language | Server | Client | Status |
| --- | --- | --- | --- |
| TypeScript | yes | yes | adapt + check attempted |
| Python | yes | yes | adapt + check attempted |
| Rust | yes | yes | NOT COVERED |
| Go | yes | yes | NOT COVERED (generated Go exists in kit, not executed) |
| Ruby | yes | no | NOT COVERED |
| PHP | yes | no | NOT COVERED |
| Lua | yes | no | NOT COVERED |
| Kotlin | no | yes | NOT COVERED |
| Swift | no | yes | NOT COVERED |

**7 NOT COVERED:** Rust, Go, Ruby, PHP, Lua, Kotlin, Swift.

## Verbatim friction

| Command | Exact message | Class |
| --- | --- | --- |
| `GET https://402.surfnet.dev/openapi.json` | `http_code=404` `NoSuchKey` | blocker |
| `node try-import-paykit.mjs` | `Cannot find module '.../pay-kit/dist/index.js'` | blocker |
| `lockstep adapt @solana/pay-kit --from-dir <checkout>` | `Cannot find module '.../dist/index.js'` `MODULE_NOT_FOUND` | blocker |
| `lockstep adapt solana-pay-kit --from-dir <python/src>` | `ImportError: cannot import name 'StrEnum' from 'enum' (... Python3.9 ...)` | blocker |
| `lockstep adapt solana-pay-kit` (pip) | `No matching distribution found for solana-pay-kit` `(from versions: none)` | blocker |
| `lockstep adapt @solana/pay-kit` (npm 0.8.0) | `4/5 mapped` `GET /api/v1/fortune → cli.sessions.store.list (medium)` | blocker |
| `lockstep adapt ... --exports` (honest surface) | `0/5 mapped` all five uncovered | blocker |
| `lockstep audit` | `10 findings` `published client did not execute: no adapter for fortune_list_1` | blocker |
| `lockstep audit` | `ModuleNotFoundError: No module named 'solana_pay_kit'` | blocker |
| `lockstep trust` | `No published SDK in the adapter registry matched this spec.` (scratch registry ignored) | annoyance |
| `lockstep trust` | `Live GET failed on 1 path (auth or missing)` (quote 402) | annoyance |
| `lockstep propose` | `Replace TODO_* values.` quote `symbol: TODO_symbol` | workaround |
| `python3 --version` during adapt | `Python 3.9.6` while package is `requires-python >=3.11` | blocker |
| `lockstep check` | `Result: PASS` on generated kit only | annoyance |

## What a first-time user would have done

1. Open pay-kit. Search for `openapi.yaml`. None. README points at [402.surfnet.dev](https://402.surfnet.dev).
2. `curl https://402.surfnet.dev/openapi.json`. 404.
3. Try `cd playground && pnpm install && pnpm dev` to get `/openapi.json` from `:3000`. That writes inside pay-kit. This run refused that and synthesized the spec in scratch instead.
4. `lockstep init`, paste a spec if they got one.
5. `lockstep adapt @solana/pay-kit`. npm installs 0.8.0 and reports 4/5 mapped to `store.list`. Looks like coverage. It is not.
6. `lockstep adapt solana-pay-kit`. PyPI miss. Stop or point `--from-dir` at `python/src` and hit Python 3.9 `StrEnum`.
7. `lockstep check`. Green. They think the product works. That green is the generated kit against a spec-derived server.
8. `lockstep audit` after wiring empty or false adapters. Ten "client" findings. They would file bugs against pay-kit or against Lockstep. The correct class is harness: this audit path assumes published SDKs are HTTP clients of the spec.

## Evidence

`experiments/dogfood/scratch-maint/`: `openapi.json`, `emit-openapi.mjs`, `try-import-paykit.mjs`, `static-exports-*.json`, `adapters/`, `registry.json`, `lockstep.yaml`, `generated/`, `scenarios/proposed.yaml`, `audit/`, `trust/`, `logs/`. Token never written.
