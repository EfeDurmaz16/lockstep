# Getting started

```bash
pnpm install
pnpm test
pnpm build
```

## Reference demo

```bash
node dist/src/cli.js demo-harbor
node dist/src/cli.js demo-evolve
```

Harbor is a Lockstep reference environment. It is not a customer.

`demo-harbor` runs 13 scenarios against published TypeScript (PASS) and published Python 0.1.0 (4 findings), then the fixed Python (0 findings).

`demo-evolve` diffs Harbor 2026-08 against 2026-09, then probes breaking changes on a v2 reference server. Expect 3 breaking changes. Country and cancelled are observed. Email nullable stays predicted. Exit code 1.

## Your API

```bash
node dist/src/cli.js help
node dist/src/cli.js inspect openapi.yaml
node dist/src/cli.js generate openapi.yaml --out generated/api
node dist/src/cli.js regenerate openapi-old.yaml openapi.yaml
node dist/src/cli.js analyze openapi.yaml --out ir.json
node dist/src/cli.js propose openapi.yaml --out scenarios/proposed.yaml
node dist/src/cli.js check openapi.yaml
node dist/src/cli.js serve openapi.yaml
node dist/src/cli.js init --out lockstep.yaml
```

`check` generates SDKs, starts a local reference server from the model, and compares generated TypeScript and Python to HTTP. That is not a published-client audit.

`diff` is predicted impact. `diff --observe` starts the v2 reference server and marks which predicted breaks also fail at runtime.

Fill adapters for official SDKs. Set `LOCKSTEP_TOKEN`. Do not put the token in the yaml file.

```bash
LOCKSTEP_TOKEN=... node dist/src/cli.js audit --config lockstep.yaml --out lockstep-audit
node dist/src/cli.js diff openapi-old.yaml openapi.yaml --scenarios scenarios/proposed.yaml
```

Published clients are compared to HTTP. Generated replacements are off unless `includeGenerated: true`.

## What this is not

A Speakeasy replacement. A hosted control plane. A claim that we catch 54% of public SDK incidents. We miss those. See `/misses.html` and `experiments/research/taxonomy.md`.
