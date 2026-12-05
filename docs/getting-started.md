# Getting started

Prerequisites: Node 22+, Python 3 for the generated Python client, pnpm via Corepack.

## Your API repository

Pack Lockstep from a built checkout, then install the tarball in your API repository:

```bash
pnpm add -D /path/to/lockstep-0.2.0.tgz
pnpm exec lockstep init
pnpm exec lockstep inspect
pnpm exec lockstep generate
pnpm exec lockstep check
```

See `docs/install.md` for the full consumer path.

## This repository

```bash
pnpm install
pnpm test
pnpm build
pnpm lockstep help
```

`pnpm lockstep` runs the built CLI. That is the development path for this repository.

## Reference demo

```bash
pnpm lockstep audit --demo
pnpm lockstep demo-evolve
```

Harbor is a Lockstep reference environment. It is not a customer.

`lockstep audit --demo` runs the published TypeScript (PASS) and published Python 0.1.0 (findings from that run), then the fixed Python (0 findings on the last run). It writes `harbor-demo.html` from those counts. `demo-harbor` is the same run.

`demo-evolve` diffs Harbor 2026-08 against 2026-09, then probes breaking changes on a v2 reference server. Country and cancelled are observed. Email nullable stays predicted. Exit code 1 because the reference probes failed.

This repository already has a Harbor `lockstep.yaml`. From the repo root:

```bash
pnpm lockstep inspect
pnpm lockstep generate
pnpm lockstep check
pnpm lockstep diff --observe
```

## Your API

```bash
pnpm lockstep init
```

`init` finds the OpenAPI, Swagger, or SDL file in the project (any name, the usual spec folders, parents up to the git root) and takes `name` and `api.baseUrl` from it. When it finds none it says so and writes a placeholder that `check`, `audit`, and `trust` refuse until `api.spec` names your spec. Fill `api.baseUrl` if the spec has no absolute server URL. Draft official SDK adapters with `lockstep adapt <package>` and review them. If the spec declares authentication, set `LOCKSTEP_TOKEN`. Do not put the token in the yaml file.

Finished adapters live in `examples/jikan` and `examples/whop`. Both are external validation, not customers.

```bash
pnpm lockstep inspect
pnpm lockstep generate
pnpm lockstep polish
pnpm lockstep upgrade
pnpm lockstep propose
pnpm lockstep check
pnpm lockstep serve
LOCKSTEP_TOKEN=... pnpm lockstep audit --out lockstep-audit
pnpm lockstep trust --out lockstep-trust
pnpm lockstep diff --observe
```

`generate` writes the kit folder: SDKs, a CLI and an MCP server over one kit table, docs, examples, CI, `package.json`, `dist/`, `src/<import>/py.typed`, `lockstep.lock`, and a README that says how to regenerate. The MCP server runs over stdio or Streamable HTTP; see [mcp-server.md](mcp-server.md). `polish` writes prose-only comments into that lockfile. `upgrade` applies a naming bump to frozen units only after `--accept`. That folder is theirs. It does not claim to beat a hand-written SDK.

`check` judges the kit the project ships (or a fresh one when there is none) against the spec: it sends cases derived from the spec through every surface of the kit and through a control sender, records each exchange, and judges it against the raw document. The default target is the stand-in, a local server that answers from the spec. Operations it could not prove are listed. That is not a published-client audit. M3C is 24/24 on the 24 corpus specs with 30 or fewer operations, 23/23 on the 23 specs with 31 to 100 operations, and 51/51 on every corpus spec over 100 operations. The old 7/10 cell was a sample of the first ten of those 51. Five vendor slices pass the sampled checks. A blind panel still ships the vendor on most pairs. Earlier MB is 2/13 after K15. After a shared-resource picker, MBF is 0/7. Mapped B-model vs Stainless, Speakeasy, and Fern is 47/48 vs 47/48.

`trust` is the integrator command. It GETs the live base URL, judges response schemas and declared auth classes against the wire, and names published-SDK lag from the adapter registry. It defaults to eight probes; `--limit` can lower or raise coverage, and reports name what was not probed. No accounts.

`diff` is predicted impact. Exit 0. `diff --observe` starts the v2 reference server and marks which predicted breaks also fail at runtime. `diff --observe --base-url` GETs a live host. It does not POST. It exits 1 only when a predicted removal is gone.

Published clients are compared to HTTP. Generated replacements are off unless `includeGenerated: true`.

See `docs/config.md`, `docs/cli.md`, `docs/generate.md`, `docs/verification.md`, `docs/ci.md`, `docs/security.md`, and `docs/limitations.md`.

## What this is not

A Speakeasy replacement. A hosted control plane. A claim that we catch most public SDK incidents. On 70 unfiltered cases we catch 43%, partial 30%, miss 27%. See `/misses.html` and `experiments/research/taxonomy.md`.
