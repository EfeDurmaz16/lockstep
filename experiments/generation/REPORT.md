# Lockstep generation quality

Benchmark: `generation-lab-0.3` (2026-08-20).
Corpus: 98 real OpenAPI documents in `experiments/generation/corpus/index.json`.
Machine-readable: `results.json`, `results.jsonl`.
First full run: `baseline.json`.

Scores: 0 unusable, 3 usable, 4 good, 5 excellent. Compile is not a 5. A 5 requires a local reference-server `check` pass. CLI, MCP, docs, and skills are mechanical unless noted. No live agent tasks were scored.

## Answer

If you give Lockstep a random bundled real-world OpenAPI file, it almost always produces TypeScript and Python that compile, plus a CLI, MCP catalog, README, and skills.

That is not the same as a shippable API product.

Small first-party or fixture APIs (Widget, Harbor, Jikan, Whop slice) look like a product. Stripe, Cloudflare, GitHub, and GitLab compile and cover every operation, then dump them into a few huge namespaces. A developer can call methods. They would not want this as the published SDK.

## 1. How many APIs were tested?

98. 96 produced operations. 2 stayed empty (n8n split `$ref` tree, Mailchimp remote `$ref` tree).

## 2. What types?

| Kind | Count |
| --- | --- |
| Official GitHub | 40 |
| Official docs URL | 35 |
| OpenAPI Directory copy | 18 |
| Local fixtures | 5 |

OpenAPI 3.1 (26), 3.0 (59), Swagger 2.0 (13). Categories include payments, cloud, infra, email, identity, AI, comms, public data, and ops. Sizes range from NASA APOD (1 operation) to Cloudflare (3334 operations, 23 MB).

Linear is GraphQL-first and was not added. No official OAS was invented for it.

## 3. Parse success

96 / 98 (98%). Baseline 95 / 98 (96.9%). The extra parse is Snyk: the unversioned `/rest/openapi` URL is a version catalog. The corpus now uses `https://api.snyk.io/rest/openapi/2026-03-25` (192 paths, 843 schemas).

## 4. IR survival

On parsed APIs, operation counts match: 25878 spec operations, 25878 IR operations.

Parser / IR scores: 68 at 4, 28 at 3, 2 at 0. Good+ (4) rose from 34.7% to 69.4% after header and cookie parameters entered the IR.

Remaining IR 3 is almost all discriminators (27 APIs) plus Square (60 remote `$ref`s). Header parameters are kept on 43 of 44 specs that actually declare them on operations.

## 5–6. TypeScript and Python generation

| | Baseline | Final |
| --- | --- | --- |
| TypeScript compile | 94 / 98 (95.9%) | 96 / 98 (98%) |
| Python compile | 92 / 98 (93.9%) | 96 / 98 (98%) |

Every API that parsed now compiles in both languages. The four baseline compile breaks were systemic:

- Client class names starting with a digit (`1PasswordConnectClient`)
- Duplicate Python namespace keys when `GET` and `/health` share a tag
- Duplicate path parameters (Asana / Okta, already fixed before this run)
- Required header arguments after optional query arguments

## 7. CLI

96 / 98 usable (score 3). 0 good+. Help text names the API, lists `--json` / `--jsonl`, and lists resources. The lab does not invoke `--help`. Stripe-class CLIs put hundreds of verbs on one resource (`v1`). A developer can script them. They cannot learn the CLI from help alone.

## 8. MCP

96 / 98 usable (score 3). 0 good+. Tools stay at or under 7 names (`list_resources`, `list`, `get`, `create`, `update`, `delete`, `run`). That matches the product cap of 15. Grouping is right. Argument schemas are generic (`resource`, `id`, `query`, `body`). An agent can list resources. It does not get per-operation required fields. No live agent task run was recorded.

## 9. Docs

96 / 98 good (score 4). Title, auth kind, SDK example, `LOCKSTEP_TOKEN`, and every resource name. Docs do not claim surfaces that were not generated. They also copy upstream description text (Cloudflare’s README is a marketing page plus a 3000-line verb list). Auth is the collapsed IR kind (`none` / `bearer` / `basic` / `apiKey`). Stripe is labeled `basic`.

## 10. Agent skills

84 score 4, 12 score 3, 2 score 0. One skill file per resource. They list HTTP methods and `--json`. They are command indexes, not workflows. Huge APIs get one skill with hundreds of lines.

## 11. How many artifacts are actually usable?

Compile-and-usable (score >= 3) is 96 / 98 on every generated surface.

Excellent (score 5) is 10 / 98 TypeScript and Python: Widget, Harbor, Customer, Jikan, Whop, NASA APOD, CircleCI v1, ExchangeRate, REST Countries, SendGrid. Those are the APIs with <= 30 operations whose local `check` passed.

Of 23 APIs small enough for a local check, 10 passed and 13 failed. JSONPlaceholder is typical: generate compiles; proposed create bodies use string placeholders while the schema wants integer `id`. That is check / propose, not a missing method.

## 12. Top failure modes

| Category | Count | Meaning |
| --- | --- | --- |
| Discriminators unmodeled | 27 | IR score stays 3 even when counts match |
| Local check fail | 13 | Small APIs, generate compiled |
| Remote `$ref` | 2 | Mailchimp, Square (Square still has local ops) |
| Split spec without a tree | 1 | n8n paths are sibling files |
| Auth collapsed | common | OAuth becomes bearer; many GitHub-class specs show `auth: none` |
| Resource grouping | large APIs | First tag or first path segment becomes the namespace |

## 13. Systemic fixes that moved the numbers

1. Unique identifiers after sanitize; reserved TypeScript / Python type names; duplicate path-parameter merge.
2. Client class names that start with a digit (`Api1PasswordConnectClient`).
3. Unique resource aliases when `get` and a `/health` action would both emit `get=`.
4. Header and cookie parameters in the IR and in generated TS / Python / CLI.
5. Header / cookie arguments always optional so they never follow a defaulted query argument.
6. Snyk corpus URL pointed at a real versioned spec.
7. Lab inventory no longer counts `securitySchemes` as header parameters.

## 14. What remains weak

- Discriminators, `oneOf` / `anyOf` fidelity beyond unions
- Resource naming on tag-poor specs (Stripe `v1`, Cloudflare hundreds of skills)
- Auth: token always sent as `Authorization: Bearer`, including `apiKey` APIs
- Remote `$ref` and split trees without files on disk
- CLI / MCP human and agent scores (mechanical 3, not invoked)
- Local `check` on proposed write scenarios
- Go is generated and not scored

## 15. Unsupported API classes

- GraphQL-only (Linear)
- OpenAPI whose paths are only remote `$ref`s (Mailchimp)
- Multi-file OpenAPI downloaded as a single file (n8n). DigitalOcean split-on-disk does parse
- Specs that are version catalogs or HTML, not OAS
- Callbacks, webhooks, and links are counted, not generated as surfaces

## 16. Customer experience

Give Lockstep Harbor or a small official OAS: inspect, generate, and `check` work. The SDK, CLI, and README are understandable.

Give it Stripe or Cloudflare: generation finishes (Stripe generate 5.0s, Cloudflare parse 228ms / generate 388ms). The output compiles. It is a method dump. Auth advice is incomplete. Official SDKs remain better to ship.

Give it Mailchimp’s official Swagger: 0 operations. That is a documented limit, not a silent skip.

## 17. What to improve next

Do not put these compile rates on the website as “excellent SDKs.”

The next generate work that would change a customer’s week is **resource grouping** (real resources, not `v1` / first tag) and **discriminators in the IR**. The next product decision is whether Lockstep sells those generated surfaces or keeps generation as infrastructure for the understand / verify / evolve loop.

## Surface table (final, 98 APIs)

| Surface | Compile | Usable (>=3) | Good+ (>=4) | Excellent (5) |
| --- | --- | --- | --- | --- |
| Parser / IR | 98% parsed | 98.0% | 69.4% | 0% |
| TypeScript | 98.0% | 98.0% | 10.2% | 10.2% |
| Python | 98.0% | 98.0% | 10.2% | 10.2% |
| CLI | 98.0% | 98.0% | 0% | 0% |
| MCP | 98.0% | 98.0% | 0% | 0% |
| Docs | 98.0% | 98.0% | 98.0% | 0% |
| Skills | 98.0% | 98.0% | 85.7% | 0% |

Empty cells were not used. Excellent is only awarded when a local HTTP check passed.

## Delta vs first lab run

| Metric | Baseline | Final |
| --- | --- | --- |
| Parsed | 95 | 96 |
| TS compile | 94 | 96 |
| Python compile | 92 | 96 |
| IR score 4 | 34 | 68 |
| Header param loss flags | 55 | 1 |
| Runtime check pass | 10 | 10 |

## How to rerun

```bash
pnpm build
pnpm lockstep generation-lab
```

Lab command stays behind `lockstep help --all`. Generated trees stay in `experiments/generation/out/` (gitignored). Spec downloads stay in `experiments/generation/specs/` (gitignored). Fixtures for the compiler bugs live in `experiments/generation/fixtures/`.
