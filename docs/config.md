# Configuration

`lockstep.yaml` is the project file. After `lockstep init`, most commands can omit the spec path.

Do not put secrets in this file. Tokens come from the environment. Lockstep's own commands read the variable named in `api.tokenEnv`. A generated kit reads exactly one credential name and one base URL name on every surface (see [Kit env names](#kit-env-names)).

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

publish:
  version: 1.2.3
  license: MIT
  repository: https://github.com/customer/customer-sdk
  npm:
    name: "@customer/api"
    access: public
    bin: customer
  pypi:
    distribution: customer-api
    import: customer_api

evolve:
  before: ./openapi.yaml
  after: ./openapi-next.yaml
  scenarios: ./scenarios/proposed.yaml

webhooks:
  signature:
    algorithm: hmac-sha256
    header: X-Customer-Signature
    timestampHeader: X-Customer-Timestamp
    prefix: "sha256="
    signedPayload: "{timestamp}.{body}"
    toleranceSeconds: 300
    secretEnv: CUSTOMER_WEBHOOK_SECRET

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
| `name` | Project title. Also names GraphQL IR because SDL has no title field | unset |
| `company` | Buyer or reference label | unset |
| `mode` | `static`, `replay`, or `live` | `live` in the init template |
| `api.spec` | OpenAPI file or GraphQL SDL for inspect, generate, check, propose, serve. A path relative to this file, or an `http(s)` URL fetched without credentials. A URL here must be on a public host: loopback, private, and link-local addresses, and redirects to them, exit 2 unless `--allow-private-spec-url`, so a `lockstep.yaml` in a pull request cannot make CI read an internal service. A positional input overrides it | required for those commands |
| `api.stub` | Set by `lockstep init` when it found no spec and wrote the placeholder. While `true`, `check`, `audit`, and `trust` on `api.spec` exit 2 unless `--allow-stub`. Delete it once `api.spec` names your real spec | unset |
| `api.baseUrl` | Live host for audit. Not used by `diff --observe` unless you pass `--base-url` | unset |
| `api.tokenEnv` | Environment variable that holds the token for Lockstep's own commands. When it is not a `LOCKSTEP_` name it is also the kit's one credential name, on every surface. Otherwise the kit reads `<PREFIX>_API_KEY` | `LOCKSTEP_TOKEN` |
| `api.headers` | Extra headers on the HTTP oracle. Use for version pins such as `Api-Version-Date`. Every configured name is redacted by key on write, so a benign pin never becomes a global redaction needle | unset |
| `generate.out` | Directory for `lockstep generate` | `generated/` |
| `generate.mcp` | Still parsed (`code` or `classic`) and recorded in `surface-manifest.v2.json`; it changes nothing the kit does. The `mcp.ts` module it chose a mode for was removed in campaign 2 PR 7. Use `mcp.mode` | `code` |
| `mcp` | Settings for the generated MCP server: `mode` (`auto`, `tools` or `search`), `serverName`, `title`, `instructions`, `allowDestructive` (operations that run without a human's approval), `authorization` (the bearer token check of the HTTP transport), `maxResultTokens`, `auth` (`bearer`, `header:<Name>` or `none`: read as `auth.fallback` for every surface; `auth.fallback` wins when both are set). `searchThreshold`, `destructive`, `groups`, `envPrefix`, `tokenEnv` and `websiteUrl` are still parsed and not read by the server: the token budget picks the mode, `safety:` sets an operation's class, and the server reads the kit's own env names. An unknown key is an error. See [mcp-server.md](mcp-server.md) | `mode: auto`; money and destructive calls wait for approval |
| `generate.fullDocs` | Write spec descriptions, param text, and `@returns`. The SDKs write one-line method docs and ignore it | `true` |
| `generate.conventionalOrder` | Reorder methods to create, get, update, delete, list, action. The SDKs ignore it | `false` |
| `generate.blankLineRhythm` | Blank line between resource interface members. The SDKs ignore it | `false` |
| `publish.envPrefix` | The `<PREFIX>` of every env name the kit reads, in upper snake case, such as `ACME` | from the spec title |
| `publish.version` | Exact SDK semantic version. Local generation may derive a version, but live publish requires this field | derived locally |
| `publish.license` | SPDX license expression written to both package manifests | unset |
| `publish.repository` | Public HTTPS source repository. Live publish requires it and refuses credentials, query strings, and fragments | unset |
| `publish.npm.name` | Exact npm package identity. Live npm publish requires it | derived locally |
| `publish.npm.access` | npm package access, `public` or `restricted` | npm default, except generated scoped release workflows use `public` |
| `publish.npm.bin` | Installed command name for the generated CLI | derived locally |
| `publish.pypi.distribution` | Exact PyPI distribution identity. Live PyPI publish requires it | derived locally |
| `publish.pypi.import` | Exact dotted Python import path. Live PyPI publish and artifact proof require it | derived locally |
| `python.floor` | Lowest Python the generated client must import on. `3.9` emits `Optional`/`Union`; `3.10` and above may emit `X \| None`. The async client needs `httpx` and is tested on this floor and on 3.13 | `3.9` |
| `webhooks.signature` | How inbound deliveries are signed. OpenAPI cannot say this, so the project file does. Without it a spec with webhooks generates payload types and no verifier | unset |
| `webhooks.signature.algorithm` | `hmac-sha256` or `hmac-sha512`. Any other value is refused | `hmac-sha256` |
| `webhooks.signature.header` | Header that carries the hex digest | required |
| `webhooks.signature.timestampHeader` | Header that carries the signed unix timestamp. Required: a signature over the body alone replays forever | required |
| `webhooks.signature.prefix` | Literal prefix the header value must carry, such as `sha256=`. A delivery with any other prefix is rejected | unset |
| `webhooks.signature.signedPayload` | Template over the signed bytes. Must name `{timestamp}` and `{body}` | `{timestamp}.{body}` |
| `webhooks.signature.toleranceSeconds` | Accepted clock skew in either direction | `300` |
| `webhooks.signature.secretEnv` | Environment variable that holds the shared secret. Never the secret itself | required |
| `evolve.before` / `evolve.after` | Spec pair for `diff` and `regenerate` | unset |
| `evolve.scenarios` | Path params for live observe | unset |
| `clients` | Published SDK adapters. Official clients are not auto-discovered | `[]` |
| `clients[].pythonRuntime` | Exact Python minor used to execute a published Python adapter. This does not change the generated SDK floor. The emitted regression workflow installs the locked environment for that minor, so `regressionCi.pythonVersion` must be a patch of it | `3.9` |
| `clients[].provenance` | Exact adapter artifact. For `pypi`, `artifact` is the complete installed import root and `lockfile` must pin and hash every distribution in it. Published Python runs without ambient packages | required for published Python |
| `clients[].capabilities` | What the client hands back, when its file does not export `capabilities` itself: `responseMap` (`identity` when the value is the response body), `bodyComplete`, `pager`. Returned values are compared only when `responseMap` is declared, and page walks only with `pager: walks` | none |
| `live.allowWrites` | Hosts a live audit may write to. Without the target's own host here the run sends only GET and HEAD | `[]` |
| `includeGenerated` | Also run the generated TypeScript and Python kit subjects | `false` |
| `packages.npm` / `packages.pypi` | Record published package versions in the audit folder | unset |
| `redactExtraKeys` | List of extra payload field names to blank on write. A list of strings; a scalar is refused. Names your API's fields, not Lockstep's report structure, and naming a stable-identity field such as `id`, `step`, or `class` is refused before the audit runs | unset |
| `names.nesting` | `flat` (one resource per collection, `inboxes.listThreads`) or `nested` (`inboxes.threads.list`). A nested kit keeps the flat spelling as a deprecated alias for one major. A kit with a `lockstep.lock` keeps the style its lock was written in until this is set. See [naming](naming.md) | `nested` for a new kit |
| `names.maxDepth` | Nested only: deepest resource chain. Segments past it join into the last one | `4` |
| `names.verbs` | House word for an inferred CRUD verb: `list`, `get`, `create`, `update`, `delete` to one word each | unset |
| `names.operations` | Per operation name, keyed by operationId or `METHOD /path`. A string `resource.method` or bare `method`, or `{ resource, method }`. An unknown `names` key is refused | unset |
| `hints` | `off` stops reading names and paging that other generators wrote into the spec (`x-fern-*`, `x-speakeasy-*`, `x-stainless-*`). See [naming](naming.md) | `on` |
| `safety` | The class of an operation where the word rule is wrong, keyed by operationId or `METHOD /path`: `read`, `write`, `destructive` or `money` | unset |
| `pagination` | How an operation pages, keyed by operationId or `METHOD /path`. Outranks what the spec declares or implies. Keys: `scheme` (`cursor`, `afterId`, `page`, `offset`, `linkHeader` or `nextUrl`), `param` (a name, or `{ in: query\|body\|header, name }`), `next`, `done`, `id`, `hasMore`, `start` (`0` or `1`), `current`, `totalPages`, `total`, `items`, `limit`. Paths are dotted; digits are indexes | unset |
| `idempotency.mint` | `never`: the caller passes the idempotency key. `when-declared`: a generated client makes one when the operation declares the header | `never` |
| `idempotency.header` | The idempotency header name when the spec does not declare one | unset |
| `auth.fallback` | What a client sends when the spec declares no security scheme: `bearer` (`Authorization: Bearer <credential>`, only when the credential is set), `none`, or `{ header: <Name> }` | `bearer` |
| `sdk.apiVersion` | The API version header the SDKs send on every call: `{ header, value }`, or `false` to send none. A caller overrides the value with the `apiVersion` client option | lifted from a one-value required header the spec puts on every operation |
| `sdk.requestIdHeaders` | Header names the SDKs read the request id from, before the runtime's own list | unset |
| `sdk.platformHeaders` | Send `x-<slug>-client-lang`, `-package-version`, `-os`, `-arch`, `-runtime` and `-runtime-version` | `true` |
| `sdk.streamDialect` | How event streams end and report errors: `default`, `openai` or `anthropic` | `default` |
| `sdk.errorDocUrl` | An http(s) URL the SDK errors link to | unset |
| `sdk.otel` | Write the OpenTelemetry bridge (Go `go/otel` module). Off means no file, no import, no dependency | `false` |
| `sdk.int64` | TypeScript int64 outputs: `string-when-unsafe` or `bigint-when-unsafe` | `string-when-unsafe` |
| `sdk.strictResponses` | Python: validate responses strictly and raise `ValidationError` | `false` |
| `sdk.tests` | Write the per-method and mechanics tests into the kit | `true` |
| `overlay.auth` | Replace declared auth. `kind` is `none`, `bearer`, `basic`, or `apiKey` | unset |
| `overlay.servers` | Replace servers / swagger host | unset |
| `overlay.operationIds` | Map `METHOD /path` to an operationId after local `$ref` files are inlined | unset |
| `overlay.refs` | Rewrite `$ref` URL prefixes to local directories next to the spec. Remote URLs are not fetched unless the command is run with `--fetch-refs`, and a mapped prefix is never fetched. A rewritten path that leaves the spec directory is refused | unset |
| `overlay.waiveOmissions` | Accept named compiler omissions as `METHOD /path`. A waived omission lets `audit` and `trust` run and is named as waived in the report. An omission not named here still refuses those runs. Only operation rows (`ir.omitted`) refuse; `degraded` and `info` rows never do. See `docs/omissions.md`. `check` runs either way: it verifies the modeled operations, lists every omission, and a waived one does not count against `--max-omitted`. `diff` is predicted and never refuses: it names every omission, waived or not, and reports a removed or changed omitted operation as a finding | unset |
| `scenarios` | Audit scenario file or directory | unset |

## SDK settings

The `sdk:` block tunes the TypeScript, Python and Go SDKs together. Every key is optional, and an unknown key or a wrong type is an error.

```yaml
sdk:
  platformHeaders: false
  apiVersion: { header: Api-Version, value: "2026-01-01" }
  otel: true
```

The runtimes themselves are not configured here: their retry, timeout, redaction and error names live in `runtime/contract.json`, the same for every kit. See [typescript-sdk.md](typescript-sdk.md), [python-sdk.md](python-sdk.md) and [go-sdk.md](go-sdk.md).

## Kit env names

A kit reads one credential name and one base URL name, and every surface reads the same two: the TypeScript and Python SDKs, the Go module, the CLI, the MCP server and the README. They are `<PREFIX>_API_KEY` and `<PREFIX>_BASE_URL`. `<PREFIX>` is up to three words of the spec title in upper snake case, without noise words such as `API` (`Harbor` gives `HARBOR`, `Customer API` gives `CUSTOMER`), or `publish.envPrefix`. `api.tokenEnv`, when it is not a `LOCKSTEP_` name, replaces the credential name. No second name is accepted. A scheme that must be sent together with the first one (an AND requirement) gets `<PREFIX>_<SCHEME>`.

## Generate

`lockstep generate` prints, per target, how many constructs the kit keeps, degrades or omits. `lockstep generate --strict` exits 1 and writes nothing when a target omits something the spec declares, and lists those rows.

After writing, `generate` checks the kit and exits 1 when a check fails. Three levels; each runs what the one before it runs:

| Flag | What runs |
| --- | --- |
| none (default) | Offline; no package is downloaded and no generated code runs. TypeScript: strict tsc over `sdk/**`, `sdk.ts` and `tests/ts` with the kit's `tsconfig.sdk.json` settings (`tsc-strict`) and a strict compile of `agent/cli.ts` and `agent/mcp-server.ts` with the kit runtime they load (`kit-surfaces`). Python: every import of the package must name a module the kit wrote and a name that module defines (`py-links`), and every module must compile (`py-compile`, the `python.floor` interpreter through `uv run --offline`, nothing installed; skipped when that interpreter is not installed). Go: `gofmt -l`, `go vet` and `go build` (`GOPROXY=off`) |
| `--gate=fast` | Also the import of every Python module through uv with pinned `httpx`, `pydantic` and `typing-extensions` (`py-import`; uv may download them into its cache, `UV_OFFLINE=1` stays offline) |
| `--gate=full` | Also `node --test`, pyright, pytest and `go test` |

`--skip-gates` skips every language, `--skip-gates=ts,python,go` the languages named, and `--skip-go-gate` is `--skip-gates=go`. A TypeScript failure is written to `COMPILE.md` in the kit.

Besides the SDKs, CLI, MCP and docs, a kit holds:

| File | What it is |
| --- | --- |
| `graph.ndjson` | The spec as Lockstep read it: one record per line, a format tag first and a digest last. It replaces `ir.json` and `ir.skipped.txt`. `check --ir` reads it, and `analyze --out` writes it |
| `surface-manifest.v2.json` | How each operation is called on each surface (TypeScript, Python, Go, CLI, MCP) |
| `surface-contract.json` | The public surface as data: names per target, fields, env names, packages |
| `lockstep.lock` | Lock format 2: for every operation, type and resource, the name it was given on each of the six targets |

`lockstep.lock` format 1 kept TypeScript and Python names only. The first `generate` after an upgrade of Lockstep reads a format 1 lock, prints what it carried over, and writes format 2. Every name the kit shipped is kept, on every target, and so are polished docs. The release manifests keep `format: 1`; their `irSha256` is now the graph digest, marked `irFormat: 2`, and the release check accepts that change once under the same version.

`lockstep audit` defaults to `./lockstep.yaml`. `lockstep audit --demo` ignores this file and runs the Harbor reference before/after. `lockstep trust` and `lockstep diff --observe --base-url` GET live hosts. They do not POST. `lockstep trust --registry` selects the adapter registry file. Without it, trust reads `experiments/adapt/registry.json`.

`lockstep artifact-proof` checks the exact npm tarball, wheel, and sdist; fresh ESM, CommonJS, CLI, MCP, Python, and type consumers; quickstarts; generated smoke tests; version, tag, and changelog authority. Pass `--previous-manifest` to prove an IR change did not reuse a version. For the first release only, pass `--initial-release` explicitly. `lockstep publish` runs the same proof before any dry run or live upload.

`lockstep publish` first checks Node 22 or newer, npm, python3, the Python `build` and `venv` modules, and `twine` when PyPI is a target, and names every missing one in one refusal. On the pinned release toolchain (Node 26.7.0, npm 11.19.0) the proved archives are byte-reproducible and land in the kit's immutable `release/` folder. On any other toolchain a dry run still proves every archive's contents, says the bytes are not reproducible, and checks the archives in a temp directory without writing `release/`. A `--live` upload refuses anything but the pinned toolchain.

The generated CI also refuses to infer a first release. When Git history has no previous `release-manifest.json`, review and commit `.lockstep-initial-release.json` with `format: 1`, `initialRelease: true`, and the exact `version` and `irSha256` values from the generated release manifest. The generated README contains the complete JSON for its current IR. Once history contains a release manifest, CI uses that previous authority and ignores the attestation.

`lockstep init` writes this file plus `adapters/`. `overlay` is optional and omitted by init. `lockstep adapt` can draft an official SDK adapter from a sandbox install; review it before `audit`. See `examples/jikan`.

Do not put a webhook secret in this file either. `webhooks.signature.secretEnv` names the environment variable; the generated verifier reads it at call time and never logs it.

Do not put a token value in this file. Harbor fixtures may name `token` for the local reference key only.
