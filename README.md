# Lockstep

One API. Every surface. One conformance suite.

Lockstep turns an OpenAPI document into an SDK, CLI, MCP server, docs, and agent skills from one intermediate representation. Then it runs the same scenarios through HTTP and every generated surface. If TypeScript works and Python lies, the harness fails with a cause, not a shrug.

This is a studio kit first. The reusable piece is the harness.

```text
OpenAPI → IR → SDK / CLI / MCP / docs
                ↓
         HTTP oracle
                ↓
         conformance report
```

## Install

```bash
pnpm install
pnpm test
pnpm build
pnpm demo:lies
```

`demo:lies` starts the Widget fixture, generates a correct client and a Python client that nulls `email`, and proves the harness catches it.

## CLI

```bash
pnpm build
node dist/src/cli.js ingest examples/widget/openapi.yaml --out ir.json
node dist/src/cli.js generate examples/widget/openapi.yaml --out generated/widget
node dist/src/cli.js stats examples/widget/openapi.yaml
node dist/src/cli.js run examples/widget/openapi.yaml
node dist/src/cli.js campaign --sanitize
node dist/src/cli.js drift
node dist/src/cli.js live
```

Measured evidence lives in `experiments/`. Do not read the landing page as occupancy.

## What we do not do

We do not invent testimonials. We do not compete with Mintlify on docs taste. We do not claim Stainless is still taking signups. We do not generate one MCP tool per HTTP endpoint.

## Repo

- `src/` compiler, CLI, harness
- `examples/widget/` fixture API
- `docs/research/` sourced market work
- `docs/gtm/` pricing, playbook, prospects
- `apps/web/` product site

## License

MIT
