# Install

In your API repository, with or without an OpenAPI file, start from a Lockstep tarball with nothing installed first (see "Make a tarball" below):

```bash
npx --yes --package ./lockstep-0.2.0.tgz lockstep init
npx --yes --package ./lockstep-0.2.0.tgz lockstep generate
npx --yes --package ./lockstep-0.2.0.tgz lockstep check
```

`pnpm release:dry-run` runs those three lines from a fresh tarball in a clean directory with an empty npm cache and prints the seconds each took.

After the first npm release the start becomes one line, `npx lockstep init`. Do not run it yet. Lockstep is not on npm, and today the npm name `lockstep` belongs to an unrelated package: the line fails now, and would run that package's code if it ever adds a `lockstep` command. The package name and command live in one place (`src/product.ts`) and may still change; Once the name is ours, set `REGISTRY_START_LIVE` there to true and the release dry run requires this page and the README to lead with the registry line.

## Prerequisites

| Need | For | Check |
| --- | --- | --- |
| Node 22 or newer, with npm | everything | `node --version` |
| Python 3.9 or newer | `check` runs the generated Python client | `python3 --version` |
| Python `build` and `venv` | `publish` builds a wheel and an sdist | `python3 -m pip install build==1.3.0` |
| `twine` | `publish --pypi` checks the archives | `python3 -m pip install twine` |

`publish` checks all of these before it builds anything and names every missing one in a single message. A dry run works on any Node 22 or newer. A live upload also needs the pinned release toolchain (Node 26.7.0, npm 11.19.0) so the archives are byte-reproducible.

## Keep it in the repository

A dev dependency pins the version for everyone on the team and for CI:

```bash
pnpm add -D ./lockstep-0.2.0.tgz
pnpm exec lockstep init
# put OpenAPI in this directory or its parent, or edit api.spec
pnpm exec lockstep inspect
pnpm exec lockstep generate
pnpm exec lockstep check
```

Use `pnpm exec` with a local install. Plain `npx lockstep` falls back to the registry when the local bin is missing, and the registry name is not ours yet.

## What the commands write

`lockstep init` writes `lockstep.yaml`, `adapters/`, and `scenarios/proposed.yaml`. It uses `openapi.yaml` or `openapi.json` from this directory or its parent. It writes a stub only when none exists.

`lockstep generate` writes the kit folder they own, including `ci/lockstep.yml`. It copies the selected input text to `openapi.yaml` for OpenAPI or `schema.graphql` for GraphQL, adding a final newline when needed, and writes `lockstep.yaml` pointed at that copy. A stranger can generate again from that folder.

`lockstep check` is green on the stub spec `init` writes. It regenerates fresh temporary surfaces from the resolved spec and runs sampled checks against a local reference server. It does not read the kit under `generate.out` or its lockfile, and it is not exhaustive operation coverage or a published-client audit. Generated kit Python targets `python.floor` (default `3.9`); the temporary check surface currently uses the default floor.

`lockstep audit --demo` runs the Harbor reference before/after from the installed package and writes `harbor-demo.html`. Harbor is not a customer. It does not need Harbor files in your repo.

Do not put tokens in `lockstep.yaml`. If the spec declares authentication, use `LOCKSTEP_TOKEN`. Auth-free specs omit the token setting and token examples.

## Make a tarball

From a Lockstep checkout:

```bash
pnpm install
pnpm release:dry-run
pnpm pack --pack-destination ..
```

`pnpm release:dry-run` proves the package without publishing: package.json fields, the license of every production dependency, the packed file list, the zero-install start above from that tarball in a clean directory with an empty npm cache, the registry name, and `npm publish --dry-run`. Add `-- --spec path/to/openapi.yaml` to run the start against your own spec instead of the stub. It exits 0 when the package is publishable.

Pack outside the checkout (`--pack-destination`), or move the tarball, before you run the test suite.

## This repository

```bash
pnpm install
pnpm build
pnpm lockstep help
pnpm test
```

That is the development install. You do not need `node dist/src/cli.js`.

| Script | Runs | Needs |
| --- | --- | --- |
| `pnpm test` | the default suite, about 3 minutes | Node 22, Python 3 |
| `pnpm test:slow` | files that start servers, compile whole kits, or spawn Python, 5 seconds or more each | Node 22, Python 3 |
| `pnpm test:release` | byte-reproducible release archive proofs | Node 26.7.0, npm 11.19.0, Python `build` 1.3.0 |
| `pnpm test:all` | all three; CI runs this | the release toolchain |

`test/suites.ts` names the slow and release files. `pnpm test:release` refuses to start on another toolchain and lists what to install.

Releases are meant to go out from `.github/workflows/release.yml`, a manual workflow whose publish job is off by default and runs only on `main`. A plain `npm publish` from a checkout is stopped by a `prepublishOnly` guard, but `npm publish --ignore-scripts` and a tarball publish (`npm publish ./lockstep-0.2.0.tgz`) run no lifecycle scripts and bypass it. The real protection is on npm: 2FA for maintainers and trusted publishing for the workflow. Before enabling trusted publishing, restrict the repository's `npm` environment to the `main` branch and add a required reviewer.

## pnpm 11 environment note

Some pnpm 11 releases write a `devEngines.packageManager.version` range during `pnpm init`, then reject that range during `pnpm add` because they expect one exact version. That file is produced by pnpm, not Lockstep. If installation fails with `Invalid package manager specification`, fix the generated package-manager version before installing the tarball.

External validation, not a customer: `examples/jikan` compares published `jikanpy` 4.3.2 to live HTTP.
