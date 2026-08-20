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

| Key | Role |
| --- | --- |
| `api.spec` | OpenAPI file for inspect, generate, check, propose, serve |
| `api.baseUrl` | Live host for audit. Not used by `diff --observe` unless you pass `--base-url` |
| `api.tokenEnv` | Environment variable that holds the token. Default `LOCKSTEP_TOKEN` |
| `api.headers` | Extra headers on the HTTP oracle. Use for version pins such as `Api-Version-Date` |
| `generate.out` | Directory for `lockstep generate`. Default `generated/` |
| `evolve.before` / `evolve.after` | Spec pair for `diff` and `regenerate` |
| `evolve.scenarios` | Path params for live observe |
| `clients` | Published SDK adapters. Official clients are not auto-discovered |
| `includeGenerated` | Compare generated clients to HTTP. Default false |
| `overlay.auth` | Replace declared auth. `kind` is `none`, `bearer`, `basic`, or `apiKey`. Default unset |
| `overlay.servers` | Replace servers / swagger host. Default unset |
| `overlay.operationIds` | Map `METHOD /path` to an operationId after local `$ref` files are inlined. Default unset |
| `overlay.refs` | Rewrite `$ref` URL prefixes to local directories next to the spec. Remote URLs are not fetched. A rewritten path that leaves the spec directory is refused. Default unset |
| `scenarios` | Audit scenario file or directory |

`lockstep audit` defaults to `./lockstep.yaml`. `lockstep diff --observe --base-url` is the only live GET probe. It does not POST.

`lockstep init` writes this file plus `adapters/`. `overlay` is optional and omitted by init. `lockstep adapt` can draft an official SDK adapter from a sandbox install; review it before `audit`. See `examples/jikan`.
