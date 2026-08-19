# Lockstep report

2026-08-20. `/Users/efebarandurmaz/oss/lockstep`.

## Product

A compiler and a conformance harness. OpenAPI becomes an IR. The IR emits TypeScript, Python, Go, CLI, MCP, docs, and skills. HTTP is the oracle.

Dominant property: fidelity.

## What is real

- Parser: OpenAPI 3 and Swagger 2 (host, definitions, path params, body params).
- 54 public specs fetched. 53 usable path sets. Mailchimp is a remote-`$ref` index (0 operations).
- Generation of TS, Python, Go, CLI, MCP, docs, skills.
- Widget HTTP + TS + Python conformance. Injected Python `email: null` still detected.
- Drift lab: 10 client mutations, 8 detected, 0 false positives. Missed: dropping Content-Type on GET.
- Live HTTP: JSONPlaceholder GET `/posts/1` agreed across HTTP, TypeScript, and Python.
- Website analyzer uses the real parser.

## Improvement loop (actual numbers)

| Run | TS compile | Python compile |
| --- | --- | --- |
| 1 raw identifiers | 30/54 (55.6%) | 29/54 (53.7%) |
| 2 sanitized IDs | 49/54 (90.7%) | 51/54 (94.4%) |

Stripe generate failed run 1 (`Invalid string length`). Passed run 2 after omitting huge `ir.json`.

## What is not real

- No sandbox credentials. No paid customer.
- CLI and MCP are compiled files, not an agent bakeoff.
- Generated clients are thin HTTP wrappers.
- Skills and `--json` were not measured with a real agent.
- 462 prospects are docs-URL scored. Top 10 were HTTP-checked; only some have OpenAPI.

## Kill thesis (kept)

Speakeasy already sells the kit. The current harness would have missed 12 of 16 wild drift incidents we scored. One Widget lie plus compile rates is not a company. See `experiments/research/kill-thesis.md`.

The remaining wedge is still: generated surfaces plus behavioral compare against live HTTP. Compile success is not that wedge.

## Would a 10-person API team pay $22k?

Not yet.

The artifact that would change the answer to yes: a green suite on *their* sandbox that fails when a published client lies, plus TypeScript and MCP they can run in CI.

What keeps the answer no: thin wrappers, no live run on their API, Speakeasy already ships the kit, Mailchimp-class specs still yield 0 operations.

The $5k audit is the thing we can actually deliver this week. Ten of those reports are in `experiments/audits/`.

## Pricing (hypothesis)

Audit $5k. Wedge $22k. Full kit $42k. Retainer $6–8k / month. Analogues, not measured delivery cost.

## Commands

```text
pnpm test && pnpm build
node dist/src/cli.js campaign --sanitize
node dist/src/cli.js drift
node dist/src/cli.js live
node dist/src/cli.js demo-lies
node dist/src/cli.js run https://example.com/openapi.yaml
```
