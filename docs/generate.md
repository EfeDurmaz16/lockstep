# Generation

`lockstep generate` writes the kit folder from the IR. The customer owns that folder.

```bash
pnpm lockstep generate
```

Uses `api.spec` and `generate.out` from `lockstep.yaml`. Default out is `generated/`.

| File | Role |
| --- | --- |
| `sdk.ts` | TypeScript client. Named interfaces, `request<T>`, typed `paginate`; `listAll` collects every row into one array |
| `sdk.py` | Python client. TypedDicts and return annotations |
| `sdk.go` | Go client. Generated output only. Not executed |
| `cli.ts` | Resource-oriented CLI |
| `mcp.ts` | MCP-shaped dispatch module. No JSON-RPC transport or server entrypoint. Code mode exposes `search` plus `execute`; classic mode exposes one tool descriptor per operation through `listTools` and dispatches it through `callTool`. Cap 15 tools |
| `adapter.ts` / `adapter.py` | Catalog of operation ids for published-SDK wrappers |
| `README.md` | Ownership, regenerate, maintenance, and human docs |
| `AGENTS.md` | Agent commands: check, generate, upgrade, diff, audit |
| `ci/lockstep.yml` | Customer-kit workflow: `lockstep inspect`, `lockstep generate`, `lockstep check` |
| `openapi.yaml` | Copy of the OpenAPI input when generate is given an OpenAPI file |
| `schema.graphql` | Copy of the GraphQL SDL when generate is given a GraphQL file |
| `lockstep.yaml` | Project file pointed at the preserved source so `lockstep generate` works from the kit folder |
| `package.json` | `exports`, `types`, `sideEffects`, `engines.node`. Points at `./sdk.ts` |
| `py.typed` | PEP 561 marker next to `sdk.py` |
| `pyproject.toml` | Python package metadata and setuptools build |
| `lockstep.lock` | Frozen names and doc comments. Generate reads it. A model never runs here |
| `webhooks.ts` / `webhooks.py` | Inbound. Event payload types, plus an HMAC verifier when `webhooks.signature` is declared. Written only when the spec declares OpenAPI 3.1 `webhooks` |
| `skills/` | Agent skills that match CLI `resource verb` names |

Sanitize operation ids by default. Pass `--no-sanitize` only when you need the raw OpenAPI ids.

`lockstep adapt` writes a draft that calls the official package. Review it before audit. That is not this generate output.

`lockstep polish` writes prose-only doc comments into `lockstep.lock`. Re-run generate after polish. `lockstep upgrade` applies a naming bump to frozen units only after `--accept`. Same spec plus same lockfile is identical bytes.

Generation is not verification. `lockstep check` compares generated TypeScript and Python to a local reference server. `lockstep audit` compares the clients you already ship to live HTTP.

## Webhooks

OpenAPI 3.1 declares inbound deliveries under a root `webhooks` map. Lockstep reads them into `ApiIR.webhooks`, separate from `resources`, because the customer receives a webhook and never calls it. Nothing that walks operations, a client method, a CLI verb, an MCP catalog entry, or a wire comparison, applies to one.

OpenAPI has no signature scheme, so the scheme comes from `webhooks.signature` in `lockstep.yaml`. It is never guessed per vendor. Without that block the kit ships payload types and no verifier.

The verifier fails closed. A missing signature, a missing secret, a prefix that names another algorithm, a missing, unreadable, or stale timestamp, and a digest that does not match are all rejections. The comparison is constant time (`timingSafeEqual` in TypeScript, `hmac.compare_digest` in Python). Neither the secret nor the signature is ever logged. Pass the raw request body: a re-serialized object is not the bytes that were signed.

Go gets no verifier. Go is generated output outside the conformance guarantee, and a signature check we do not execute is not proof.

Do not add a language because it looks good on a landing page. TypeScript and Python execute. Go stays generated output.
