# Agent notes

Lockstep is a compiler plus a conformance harness. The product is an opinionated agent-readiness kit: MCP, typed SDKs, CLI, docs, and a skills pack from one model, owned by the customer. Generation alone is not for sale. Surfaces must prove four claims: SDK equals HTTP, CLI equals SDK JSON, MCP execute agrees with the SDK, and documented examples run.

- OpenAPI is input. `src/ir.ts` is the source of truth. Resource names come from a compiler shape pass, not the first path segment. Version prefixes and noise tags are skipped.
- Do not collapse Lockstep into an SDK generator, an audit consultancy, or a hosted control plane. Understand, generate, verify, and evolve are one loop. One house style, configurable at the edges. Do not clone a customer's chosen SDK style.
- Do not add a language because it looks good on a landing page. TypeScript and Python execute. Go is generated output only and sits outside the conformance guarantee. No new language until a customer requires one.
- OpenAPI 3.1 `webhooks` are inbound. They live in `ApiIR.webhooks`, never in `resources`, because the customer receives them and never calls them. The signature scheme is declared in `lockstep.yaml` under `webhooks.signature` and is never guessed per vendor. The generated verifier fails closed, compares in constant time, and never logs the secret or the signature. TypeScript and Python get one. Go does not.
- MCP has two modes and code mode is the default: `search` plus `execute` over the generated SDK. Classic mode is opt in through `generate.mcp: classic` or `--mcp classic` and emits one tool per operation. Code mode is right when a flat tool list would drown the model, classic is right when the API is small enough that a plain list is the more direct call. Cap remains 15 in both. Classic refuses a spec above the cap instead of truncating it.
- Harbor is a reference environment, not a customer. Polar, Jikan, and Whop are external validation, not customers.
- The method list is `HTTP_METHODS` in `src/ir.ts`. Nothing else keeps its own copy. A path item entry the compiler refuses is recorded on `ir.omitted` and named by `inspect`, `check`, and the generated README. Do not drop an operation in silence.
- Never write tokens into reports, traces, logs, or screenshots. Use `LOCKSTEP_TOKEN`.
- Customer audits compare published clients to HTTP. Do not default-compare generated replacements.
- No em dashes in product copy.
- No Cursor co-author trailers.
- Tests must call a real HTTP server for conformance. Do not mock the oracle.
- `lockstep.yaml` is the project file. After `lockstep init`, inspect, generate, polish, upgrade, check, propose, serve, diff, regenerate, and audit can omit paths that the file already names.
- Product command is `pnpm lockstep` after `pnpm build`. Do not tell a stranger to run `node dist/src/cli.js`. Default `lockstep` and `lockstep help` show the product loop. Lab commands stay behind `help --all`. `generation-lab` is a loop: a full run writes `results.json`, `results.prev.json`, and `delta.json`. `--only` and `--limit` write `results.partial.json` and must not clobber the scored corpus.
- `lockstep adapt <package>` drafts a published-SDK adapter from a throwaway sandbox install. Remote URLs are refused. Review the draft before audit. Mappings accumulate in `experiments/adapt/registry.json`.
- Local loop: `inspect`, `generate`, `polish`, `upgrade`, `check`, `propose`, `serve`, `diff --observe`, `regenerate`, `adapt`. `audit` and `diff --observe` are the maintenance package. `trust` and `patrol` stay lab. `diff` is predicted and exits 0. `patrol` is GET only. Dated folders under `experiments/patrol/`. `diff --observe` is executed against the after-spec reference server. `diff --observe --base-url` probes live GET field removals and removed GETs (404 vs 200) and exits 1 only when a predicted removal is gone. `--scenarios` fills path params. It does not POST.
