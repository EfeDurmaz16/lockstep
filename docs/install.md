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
# init finds the OpenAPI, Swagger, or SDL file in this repo; it says so when it finds none
pnpm exec lockstep inspect
pnpm exec lockstep generate
pnpm exec lockstep check
```

`pnpm exec lockstep generate` writes the kit folder they own, including `ci/lockstep.yml`. It copies the selected input text to `openapi.yaml` for OpenAPI or `schema.graphql` for GraphQL, adding a final newline when needed, and writes `lockstep.yaml` pointed at that copy. A stranger can generate again from that folder.

`pnpm exec lockstep check` refuses the placeholder spec `init` writes when it finds no spec (exit 2, `--allow-stub` runs it anyway). On a real spec it regenerates fresh temporary surfaces from the resolved spec and runs sampled checks against a local reference server. It does not read the kit under `generate.out` or its lockfile, and it is not exhaustive operation coverage or a published-client audit. Generated kit Python targets `python.floor` (default `3.9`); the temporary check surface currently uses the default floor.

`pnpm exec lockstep audit --demo` runs the Harbor reference before/after from the installed package and writes `harbor-demo.html`. Harbor is not a customer. It does not need Harbor files in your repo.

`lockstep init` writes `lockstep.yaml`, `adapters/`, and `scenarios/proposed.yaml`. It reads every YAML, JSON, and SDL file in this directory, its spec folders (`spec/`, `api/`, `openapi/`, `docs/`, and others), and its parents up to the git root, and takes `name` and `api.baseUrl` from the spec it picks. When it finds none it says so, writes a placeholder `openapi.yaml`, and sets `api.stub: true`. See `docs/cli.md` for the search order and the exit codes.

The package is private. There is no npm latest tag yet. The tarball is the install we have tested from a clean directory. A source checkout or `pnpm add /path/to/lockstep` builds on first `lockstep` if `dist/` is missing. There is no public GitHub remote for this repository yet.

Do not put tokens in `lockstep.yaml`. If the spec declares authentication, use `LOCKSTEP_TOKEN`. Auth-free specs omit the token setting and token examples.

## pnpm 11 environment note

Some pnpm 11 releases write a `devEngines.packageManager.version` range during `pnpm init`, then reject that range during `pnpm add` because they expect one exact version. That file is produced by pnpm, not Lockstep. If installation fails with `Invalid package manager specification`, fix the generated package-manager version before installing the tarball.

External validation, not a customer: `examples/jikan` compares published `jikanpy` 4.3.2 to live HTTP.
