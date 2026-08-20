# Lockstep generation quality

Benchmark: `generation-lab-0.6` (2026-08-21).
Corpus: 98 real OpenAPI documents in `experiments/generation/corpus/index.json`.
Machine-readable: `results.json`, `results.jsonl`, `delta.json`.
Previous full run: `results.prev.json` (0.5), plus 0.4 and `baseline.json` (0.3).

Scores: 0 unusable, 3 usable, 4 good, 5 excellent. Compile is not a 5. A 5 requires a local reference-server `check` pass.

This run closed the product-shape loop: shape the IR, emit code-mode MCP, compare to the last lab, fix what the delta named, rerun.

## Answer

If you give Lockstep a bundled real-world OpenAPI file, it still compiles TypeScript and Python. It now also groups operations into real resources, sends api keys and basic auth on the wire the spec named, and gives agents two MCP tools instead of a CRUD catalog.

Stripe is 219 resources. Largest is `refunds` at 13 of 621 operations. It is no longer `client.v1.GetAccountsAccount`. Cloudflare is 535 resources, not one dump. GitHub is 47 resources, largest `repos`.

That is still not a Stainless-grade SDK. Verbs on a busy resource still fall back to operation ids (`client.accounts.GetV2CoreAccounts()`). Discriminators are on the IR: 25 of 27 specs that declare them score parser 4. Discord still drops 3. GitHub still shows `auth: none` when the spec omits schemes. n8n is 98 operations on a vendored sibling `$ref` tree. Mailchimp Root and Ping compile after an overlay remaps official remote `$ref` URLs onto local files. Leftover remotes are still not fetched.

## 1. How many APIs were tested?

98. 98 produced operations. Same corpus as 0.3. The two empty rows (n8n, Mailchimp) now parse.

## 2. What the loop changed

Compiler, not a post-pass and not Tree-sitter.

1. Shape pass in `src/shape.ts`. Skip version and noise path segments (`v1`, dates, `api`). Use a tag only when it looks like a resource and does not cover most of a large API.
2. `AuthScheme` on the IR. Generated TS, Python, Go, the HTTP oracle, and the reference server send api keys, basic, or bearer as declared.
3. MCP is code mode: `search` plus `execute`. The agent writes JavaScript against the catalog and the generated client. Cap stays 2 tools. Catalog stays out of the model context.
4. Large APIs get one `skills/code-mode/SKILL.md` instead of one skill per resource. Docs list verb counts instead of every path when operations exceed 80.
5. Lab 0.4 scores grouping, CLI, and MCP from that shape. A full run writes `results.prev.json` and `delta.json`.
6. Lab 0.5 models `oneOf` + `discriminator` on the IR. Generated TypeScript unions and Python Literals carry the mapped tag. A fetch-failed full run writes `results.degraded.json` instead of clobbering the scored corpus.
7. Lab 0.6 applies a `lockstep.yaml` overlay (auth, servers, operationIds, local `$ref` remaps) and vendors the n8n sibling tree plus Mailchimp Root/Ping. Remote `$ref` URLs are still refused.

First 0.4 pass: grouping 95 good, 3 marked version because leftover `/api` resources existed; runtime 8 because apiKey clients no longer sent Bearer and the server still required it. Second pass fixed scoring and the oracle. Settled. 0.5: parser good 68 to 93. 0.6: parsed 96 to 98. parser good 93 to 94 (n8n). Mailchimp stays parser 3 because the source document still names remote `$ref`s. Discord still drops 3 discriminators. customer-io-track stays 3 on a dropped header param.

## 3. Parse and compile

98 / 98 parsed (100%). Every parsed API compiles in TypeScript and Python.

## 4. Resource grouping

On parsed APIs: 98 good, 0 dump, 0 version.

| API | Ops | Resources (0.3) | Resources (0.4) | Largest now |
| --- | --- | --- | --- | --- |
| Stripe | 621 | ~2 (`v1`) | 219 | refunds (13) |
| Cloudflare | 3334 | first-segment dump | 535 | brand-protection (52) |
| GitHub | 1220 | tags / first segment | 47 | repos (203) |
| GitLab | 1752 | | 169 | integrations (168) |
| Kubernetes | 1190 | | 65 | core-v1 (236) |

CLI help is learnable on those APIs. Stripe CLI is `customers list`, not `v1 GetAccountsAccount`.

## 5. Auth

Stripe docs say `basic (LOCKSTEP_TOKEN is the key; empty password)`. The client sends `Authorization: Basic`. apiKey specs send the named header, query, or cookie. The reference server and HTTP oracle use the same scheme. That brought NASA APOD and CircleCI v1 check scores back to 5.

GitHub still reports `auth: none` when `securitySchemes` are missing. A caller-supplied token is still sent as Bearer.

## 6. MCP (code mode)

98 / 98 good (score 4). 2 tools: `search`, `execute`. 0 APIs over the 15-tool cap.

This follows Cloudflare Code Mode: do not describe 2500 operations to the model. Let the model write a short function against a typed catalog and SDK, run it in a sandbox (`node:vm`, 4s timeout), and return only the rows it needs.

Lockstep does not ship a Workers isolate. The generated server is local. Progressive discovery is the same idea.

## 7. CLI, docs, skills

| Surface | Usable (>=3) | Good+ (>=4) | Excellent (5) |
| --- | --- | --- | --- |
| CLI | 98 | 98 | 0 |
| MCP | 98 | 98 | 0 |
| Docs | 98 | 98 | 0 |
| Skills | 98 | 96 | 0 |

Skills 3 on CircleCI v1 and PayPal: one resource is only a GET-less action, so the HTTP-method heuristic misses a file. Not a product block.

## 8. TypeScript and Python scores

Excellent (5) is still 10 / 98: Widget, Harbor, Customer, Jikan, Whop, NASA APOD, CircleCI v1, ExchangeRate, REST Countries, SendGrid.

Of 23 APIs with <= 30 operations, 10 pass local check and 13 fail. Same class of propose/materialize failures as 0.3 (placeholder strings vs integer ids). That is check/propose, not missing methods.

## 9. What remains weak

- Busy resources still emit raw operation ids as verbs (`GetV2CoreAccounts`)
- Twilio-style leftover version tokens in a last path segment (`api20100401address`)
- Discriminators / `oneOf` (IR 3 on 27-class APIs)
- Remote `$ref` that have no local overlay map (Square). Mailchimp leftover remotes stay unresolved. n8n needs the vendored sibling tree.
- GitHub-class specs with no `securitySchemes`
- `node:vm` is not a Cloudflare isolate. Do not treat generated execute as multi-tenant safe
- Go is generated and not scored

## 10. How to rerun the loop

```bash
pnpm build
pnpm lockstep generation-lab
```

A full run overwrites `results.json`, copies the previous file to `results.prev.json`, and writes `delta.json`. `--only` and `--limit` write `results.partial.json` and do not clobber the scored 98.

Lab command stays behind `lockstep help --all`.

## Surface table (final, 98 APIs)

| Surface | Compile | Usable (>=3) | Good+ (>=4) | Excellent (5) |
| --- | --- | --- | --- | --- |
| Parser / IR | 100% parsed | 100% | 95.9% parser good (94/98) | 0% |
| TypeScript | 100% | 100% | 10.2% | 10.2% |
| Python | 100% | 100% | 10.2% | 10.2% |
| CLI | 100% | 100% | 100% | 0% |
| MCP | 100% | 100% | 100% | 0% |
| Docs | 100% | 100% | 100% | 0% |
| Skills | 100% | 100% | 98.0% | 0% |

## Delta vs 0.3

| Metric | 0.3 | 0.4 |
| --- | --- | --- |
| Parsed | 96 | 96 |
| TS / Python compile | 96 | 96 |
| Stripe resources | ~2 | 219 |
| Grouping dump / version (parsed) | common on large APIs | 0 / 0 |
| CLI good+ | 0 | 96 |
| MCP good+ | 0 | 96 |
| Runtime check pass | 10 | 10 |
