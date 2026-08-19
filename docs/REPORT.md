# Lockstep report

2026-08-20. Built in `/Users/efebarandurmaz/oss/lockstep`.

## Product

A compiler and a conformance harness. OpenAPI becomes an IR. The IR emits TypeScript SDK, Python SDK, CLI, MCP tool list, docs, and skill packs. The harness runs the same job through HTTP, TypeScript, and Python. HTTP is the oracle.

Commercial shape: studio kit plus retainer. The harness is what becomes software. Not a Speakeasy clone.

## Architecture

See `docs/gtm/architecture.md` and `DECISIONS.md`.

Dominant property: fidelity.

## Generated surfaces

For the Widget fixture: `sdk.ts`, `sdk.py`, `cli.ts`, `mcp.ts`, `README.md`, `skills/users/SKILL.md`.

MCP emits at most 15 tools.

## Conformance

Measured, not claimed.

```text
clean run
oracle: http
ok: true

python lie
PY: FAIL
  step: get user
  cause: email: expected string, observed null
```

The lie is an injected Python deserializer that sets `email` to `None`. The suite catches it. Repair is regenerating without `--python-lie`.

`spawnSync` cannot drive a client against a Node server in-process. Python runs with async `spawn`.

## Benchmarks

| Item | Measurement |
|---|---|
| Parser + generate unit tests | 5 passed, 5ms |
| Conformance (HTTP + TS + Py × 2) | 1 passed, 240ms |
| Full suite | 6 passed, 941ms (before corpus files) |
| Widget ingest | 2 paths, 5 operations, 1 resource |
| PayPal Orders parse | 8 paths, 9 operations, 3 resources, 210 schemas |
| Adyen Checkout parse | 26 paths, 28 operations, 7 resources, 261 schemas |
| PayPal spec size | 971 KB |
| Adyen spec size | 936 KB |

No invented occupancy or customer counts.

## Corpus

Manifest: `corpus/manifest.json`. Downloaded and parsed: Widget, PayPal Orders, Adyen Checkout. GitHub and Cloudflare left as URL-only. They are too large to treat as the first generate target.

## Agent experiments

Not run against an external coding agent in this pass. What the code already encodes from sourced research: `--json` / `--jsonl`, skill packs per resource, MCP cap 15, HTTP as oracle.

## Market

Stainless closed new signups on 2026-05-18. Speakeasy is the generator to watch. Fern is inside Postman. The gap is cross-language behavioral conformance plus repair, not another docs site.

Sources: `docs/research/competitors.md`, `pain.md`, `pricing.md`, `mcp-ergonomics.md`.

## Positioning

Keep the name Lockstep.

Line: **One API. Every surface. One conformance suite.**

## Pricing

Audit $5k. Wedge $22k. Full kit $42k. Retainer $6–8k / month.

## Sales

Playbook, pitch, SOW, outbound angles: `docs/gtm/`.

Prospects: seed + `prospects-250.md`. Combined unique count recorded as 462. No fabricated emails. First pitches: Attio, Calendly, Buttondown. See `docs/gtm/top-25.md`.

## Website

`apps/web`. Conformance ledger as the hero. In-browser OpenAPI analyze using the real parser.

## Productization

Service: kit delivery, OpenAPI cleanup, MCP tool design.

Software: `lockstep ingest | generate | check | demo-lies`.

Do not build a hosted AI control plane.

## Risks

- Speakeasy adds cross-client conformance.
- Generated TS/Python is still a thin HTTP wrapper, not a Stripe-grade SDK.
- 250-company list is docs-URL verified, not buyer-verified.
- Corpus generate on GitHub/Cloudflare will need pagination and auth work.

## Next

1. Send the wedge SOW to one top-25 company Efe already can email.
2. Generate TypeScript+Python for PayPal Orders and run one sandbox scenario.
3. GitHub Action that opens a repair PR from a mismatch.
4. Ship the website.
