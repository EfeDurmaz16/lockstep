# Configuration

`lockstep.yaml` is the project file. After `lockstep init`, most commands can omit the spec path.

Do not put secrets in this file. Tokens come from the environment named in `api.tokenEnv`.

```yaml
name: Customer API
company: Customer
mode: live
includeGenerated: false

api:
  spec: ./openapi.yaml
  baseUrl: https://sandbox.example.com
  tokenEnv: LOCKSTEP_TOKEN

overlay:
  auth:
    kind: apiKey
    in: header
    name: X-API-Key
  servers:
    - https://sandbox.example.com
  operationIds:
    GET /ping: getPing
  refs:
    https://us22.example.test/schema/3.0/: ./schema/

generate:
  out: ./generated
  mcp: code
  fullDocs: true
  conventionalOrder: false
  blankLineRhythm: false

evolve:
  before: ./openapi.yaml
  after: ./openapi-next.yaml
  scenarios: ./scenarios/proposed.yaml

clients:
  - id: published-ts
    label: Published TypeScript
    language: ts
    path: ./adapters/typescript.ts
    className: CustomerClient
    kind: published

scenarios: ./scenarios/proposed.yaml
```

## Keys

| Key | Role | Default |
| --- | --- | --- |
| `name` | Audit title | unset |
| `company` | Buyer or reference label | unset |
| `mode` | `static`, `replay`, or `live` | `live` in the init template |
| `api.spec` | OpenAPI file for inspect, generate, check, propose, serve | required for those commands |
| `api.baseUrl` | Live host for audit. Not used by `diff --observe` unless you pass `--base-url` | unset |
| `api.tokenEnv` | Environment variable that holds the token | `LOCKSTEP_TOKEN` |
| `api.headers` | Extra headers on the HTTP oracle. Use for version pins such as `Api-Version-Date` | unset |
| `generate.out` | Directory for `lockstep generate` | `generated/` |
| `generate.mcp` | MCP surface: `code` is `search` plus `execute`, `classic` is one tool per operation and is refused above 15 operations | `code` |
| `generate.fullDocs` | Write spec descriptions, param text, and `@returns` | `true` |
| `generate.conventionalOrder` | Reorder methods to create, get, update, delete, list, action | `false` |
| `generate.blankLineRhythm` | Blank line between resource interface members | `false` |
| `python.floor` | Lowest Python the generated client must import on. `3.9` emits `Optional`/`Union`; `3.10` and above may emit `X \| None`. The async client needs `httpx` and is tested on this floor and on 3.13 | `3.9` |
| `evolve.before` / `evolve.after` | Spec pair for `diff` and `regenerate` | unset |
| `evolve.scenarios` | Path params for live observe | unset |
| `clients` | Published SDK adapters. Official clients are not auto-discovered | `[]` |
| `includeGenerated` | Compare generated clients to HTTP | `false` |
| `packages.npm` / `packages.pypi` | Record published package versions in the audit folder | unset |
| `redactExtraKeys` | Extra secret key names to redact on write | unset |
| `overlay.auth` | Replace declared auth. `kind` is `none`, `bearer`, `basic`, or `apiKey` | unset |
| `overlay.servers` | Replace servers / swagger host | unset |
| `overlay.operationIds` | Map `METHOD /path` to an operationId after local `$ref` files are inlined | unset |
| `overlay.refs` | Rewrite `$ref` URL prefixes to local directories next to the spec. Remote URLs are not fetched. A rewritten path that leaves the spec directory is refused | unset |
| `scenarios` | Audit scenario file or directory | unset |

`lockstep audit` defaults to `./lockstep.yaml`. `lockstep audit --demo` ignores this file and runs the Harbor reference before/after. `lockstep trust` and `lockstep diff --observe --base-url` GET live hosts. They do not POST. `lockstep trust --registry` selects the adapter registry file. Without it, trust reads `experiments/adapt/registry.json`.

`lockstep init` writes this file plus `adapters/`. `overlay` is optional and omitted by init. `lockstep adapt` can draft an official SDK adapter from a sandbox install; review it before `audit`. See `examples/jikan`.

Do not put a token value in this file. Harbor fixtures may name `token` for the local reference key only.
