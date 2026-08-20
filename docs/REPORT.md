# Lockstep report

2026-08-20, continued. `/Users/efebarandurmaz/oss/lockstep`.

## Product

The north star is no longer "generate SDKs from OpenAPI."

It is: given a company's API and existing clients, find where those clients disagree with live HTTP, explain why, and leave an executable regression suite.

The compiler still exists. HTTP is still the oracle. The deliverable is the audit folder.

## What is real now

- Parser, generation, Widget lie, corpus compile rates: unchanged from the morning report.
- Declarative scenarios, explicit normalization, traces, severity.
- Published clients can be loaded from a local TypeScript or Python path and compared to HTTP.
- Harbor reference sandbox: 12 scenarios, 4 published-Python findings, 0 after the fix. Tested in `test/harbor.test.ts`.
- Harbor also found a generator bug: TypeScript GET with query passed the query object as the fetch body. Fixed in `src/generate.ts`.
- `lockstep audit --config` writes README, EXECUTIVE, findings, matrix, traces, reproduce.sh, CI workflow, HTML.
- Wild incidents expanded to 70. Detect today: 14% yes, 31% partial, 54% no.
- No public killer case under the no-account rule. Documented in `experiments/research/case-studies.md`.
- Agent bakeoff: 20 Harbor tasks, discoverability only. No LLM was run.

## What is not real

- No paying customer. Polar sandbox reads ran. Polar is not a customer.
- We do not auto-load arbitrary npm or PyPI packages and call them.
- CLI and MCP are still not an agent measurement with a model.
- Compile rates are still not compatibility.

## Would a 10-person API team pay $22k?

Still no.

What changed: Harbor is still the failing published-client demo. Polar sandbox is a green Level 2 read suite against the official TypeScript client. That is coverage, not a Polar bug.

What would flip $22k to yes: the same folder, on their sandbox, failing their published client. Polar is now a green Level 2 read suite, not a failing customer audit.

## Decision

A. The $5k audit is the business. Stop adding generators. Take one sandbox.

## This afternoon

The research was enough to decide. Lockstep is a $5k conformance audit. The job is to get one sandbox.

Built for that job:

- Secret redaction on every written audit artifact. Harbor's fixture token no longer appears in traces, HTML, or `used.yaml`.
- Customer config: `lockstep.yaml` with `api.spec`, `api.baseUrl`, `api.tokenEnv`. `includeGenerated` defaults false.
- `lockstep propose` ranks IR scenarios. Humans replace `TODO_*` and fence deletes.
- `lockstep init` writes the customer template.
- Python runners pass the token through `LOCKSTEP_CLIENT_TOKEN`, not the script file.
- `MANUAL.md`, `docs/gtm/engagement.md`, sales metrics and finding-quality rubrics.
- First-sale targets and drafts in `experiments/sales/`. No email sent.

Still true:

- No paying customer. Polar sandbox reads ran. Polar is not a customer.
- 14% yes / 54% no on 70 public incidents. Do not market 14% as coverage.
- Official SDKs need a thin adapter. We do not import `@polar-sh/sdk` magically.

## This evening

Theses were reopened as competing documents, not as a rewrite.

Built:

- Semantic change impact (`src/impact.ts`). Harbor v1 → v2: email nullable, cancelled removed, country required. 3 breaking, 2 safe. Surfaces include published-client scenarios.
- `lockstep analyze`, `lockstep diff`, `lockstep demo-evolve`.
- Typed TypeScript query objects instead of `Record<string, string>`.
- Refused: public Lockstep API, auto npm install, new languages, MCP expansion, package split.

Living answer: `docs/product-thesis.md`.

Still true: no paying customer, no third-party sandbox, 14% / 54% on the unfiltered 70.

Night: Understand → Generate → Verify → Evolve is one system. Polar 20 is not 20 lists. `lockstep check` matches generated clients to a reference server. `diff --observe` marks country + cancelled as observed on Harbor v2. Generated SDKs namespace, throw `ApiError`, retry once, and expose `listAll`.

Pass 3 added wd-071..100 (30 public tickets, dates checked). 19 yes / 11 partial / 0 no. The batch skipped streams, webhooks, types-only, Go/Java/.NET, and missing-from-spec paths. Do not market the blended 29%. The new Partials are the product-shaped ones: Plaid, Square, Vercel, GitHub, DigitalOcean, Kubernetes, Anthropic published packages.

## Commands

```text
pnpm test && pnpm build
node dist/src/cli.js demo-harbor
node dist/src/cli.js audit --config examples/harbor/audit.json --base-url $URL --out lockstep-audit
node dist/src/cli.js demo-evolve
node dist/src/cli.js diff examples/harbor/openapi.yaml examples/harbor/openapi-v2.yaml --scenarios examples/harbor/scenarios/harbor.yaml --observe
node dist/src/cli.js propose examples/harbor/openapi.yaml --out /tmp/proposed.yaml
node dist/src/cli.js inspect examples/harbor/openapi.yaml
node dist/src/cli.js check examples/harbor/openapi.yaml
node dist/src/cli.js regenerate examples/harbor/openapi.yaml examples/harbor/openapi-v2.yaml
node dist/src/cli.js init --out /tmp/lockstep.yaml
```
