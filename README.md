# Lockstep

Your API is the source of truth. Your clients should agree with it.

Lockstep runs the same scenarios through live HTTP and the clients you already ship. If the published Python SDK returns `email: null` while HTTP returns a string, the suite fails with a cause, a trace, and a leftover CI workflow.

Generation is machinery. Verification is the proof. Change impact is the evolve step.

```text
UNDERSTAND → GENERATE → VERIFY → EVOLVE
   IR           SDKs      HTTP vs       spec v1 vs v2
               CLI MCP    published     surface hit list
```

## Install

```bash
pnpm install
pnpm test
pnpm build
pnpm demo:harbor
```

`demo:harbor` starts the Harbor reference API (not a customer), runs 13 scenarios against the published TypeScript and lying Python SDKs, writes `lockstep-audit/harbor-before`, patches Python, and writes `lockstep-audit/harbor-after`.

## CLI

```bash
pnpm build
node dist/src/cli.js help
node dist/src/cli.js demo-harbor
node dist/src/cli.js demo-evolve
node dist/src/cli.js inspect examples/harbor/openapi.yaml
node dist/src/cli.js generate examples/harbor/openapi.yaml --out generated/harbor
node dist/src/cli.js propose examples/harbor/openapi.yaml --limit 20
node dist/src/cli.js check examples/harbor/openapi.yaml
node dist/src/cli.js serve examples/harbor/openapi.yaml
node dist/src/cli.js diff examples/harbor/openapi.yaml examples/harbor/openapi-v2.yaml --scenarios examples/harbor/scenarios/harbor.yaml
node dist/src/cli.js audit --config examples/harbor/audit.json --base-url http://127.0.0.1:8788 --out lockstep-audit
```

`lockstep check` generates surfaces, starts a reference server from the IR, and compares generated TypeScript and Python to HTTP.

See `docs/getting-started.md`. Historical thesis scores: `docs/product-theses/`.

Measured evidence lives in `experiments/`. Compile success is not API compatibility.

## What we do not do

We do not invent testimonials. We do not claim we catch Stripe drift. We do not hide the 14% detect rate. We do not generate one MCP tool per HTTP endpoint.

## License

MIT
