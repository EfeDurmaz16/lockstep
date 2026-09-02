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
pnpm add -D /path/to/lockstep-0.2.0.tgz
pnpm exec lockstep init
# put OpenAPI in this directory or its parent, or edit api.spec
pnpm exec lockstep inspect
pnpm exec lockstep generate
pnpm exec lockstep check
```

`pnpm exec lockstep generate` writes the kit folder they own, including `ci/lockstep.yml`. It copies the selected input text to `openapi.yaml`, adding a final newline when needed, and writes `lockstep.yaml`. OpenAPI kits can generate again from that folder. A GraphQL kit must rename the copied SDL with a GraphQL extension, update `api.spec` after every generation, and pass the renamed path to generated commands and CI.

`pnpm exec lockstep check` is green on the stub spec `init` writes. It regenerates fresh temporary surfaces from the resolved spec and runs sampled checks against a local reference server. It does not read the kit under `generate.out` or its lockfile, and it is not exhaustive operation coverage or a published-client audit. Generated kit Python targets `python.floor` (default `3.9`); the temporary check surface currently uses the default floor.

`pnpm exec lockstep audit --demo` runs the Harbor reference before/after from the installed package and writes `harbor-demo.html`. Harbor is not a customer. It does not need Harbor files in your repo.

`lockstep init` writes `lockstep.yaml`, `adapters/`, and `scenarios/proposed.yaml`. It uses `openapi.yaml` or `openapi.json` from this directory or its parent. It writes a stub only when none exists.

The package is private. There is no npm latest tag yet. The tarball is the install we have tested from a clean directory. A source checkout or `pnpm add /path/to/lockstep` builds on first `lockstep` if `dist/` is missing. There is no public GitHub remote for this repository yet.

Do not put tokens in `lockstep.yaml`. If the spec declares authentication, use `LOCKSTEP_TOKEN`. Auth-free specs omit the token setting and token examples.

## pnpm 11 environment note

Some pnpm 11 releases write a `devEngines.packageManager.version` range during `pnpm init`, then reject that range during `pnpm add` because they expect one exact version. That file is produced by pnpm, not Lockstep. If installation fails with `Invalid package manager specification`, fix the generated package-manager version before installing the tarball.

External validation, not a customer: `examples/jikan` compares published `jikanpy` 4.3.2 to live HTTP.
