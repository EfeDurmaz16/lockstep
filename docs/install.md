# Install

Node 22 or newer. Python 3 if you will run generated Python or the Harbor demo. pnpm via Corepack.

## This repository

```bash
pnpm install
pnpm build
pnpm lockstep help
```

That is the development install. You do not need `node dist/src/cli.js`.

## Another project

From a built Lockstep checkout:

```bash
pnpm pack
```

Then in the API repository:

```bash
pnpm add -D /path/to/lockstep-0.1.0.tgz
pnpm exec lockstep init
# put OpenAPI at ./openapi.yaml, or edit api.spec
pnpm exec lockstep inspect
pnpm exec lockstep generate
pnpm exec lockstep check
```

`pnpm exec lockstep generate` writes the kit folder they own, including `ci/lockstep.yml`. When you pass a spec file it also writes `openapi.yaml` and `lockstep.yaml` so a stranger can generate again from that folder.

`pnpm exec lockstep check` is green on the stub spec `init` writes. That is four claims vs a local reference server, not a published-client audit. Generated Python targets `python.floor` (default `3.9`).

`pnpm exec lockstep audit --demo` runs the Harbor reference before/after from the installed package and writes `harbor-demo.html`. Harbor is not a customer. It does not need Harbor files in your repo.

`lockstep init` writes `lockstep.yaml`, `adapters/`, a stub `openapi.yaml` if you do not already have one, and `scenarios/proposed.yaml`.

The package is private. There is no npm latest tag yet. The tarball is the install we have tested from a clean directory. A source checkout or `pnpm add /path/to/lockstep` builds on first `lockstep` if `dist/` is missing. There is no public GitHub remote for this repository yet.

Do not put tokens in `lockstep.yaml`. Use `LOCKSTEP_TOKEN`.

External validation, not a customer: `examples/jikan` compares published `jikanpy` 4.3.2 to live HTTP.
