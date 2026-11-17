# Changelog

All notable changes to the Lockstep package. Versions follow semver; 0.x minors may break.

## [Unreleased]

### Start in one line

- The start works now from a tarball: `npx --yes --package ./lockstep-0.2.0.tgz lockstep init`, then `generate` and `check`, with nothing installed first. README and `docs/install.md` lead with that line, and `docs/install.md` lists every prerequisite in one table.
- `npx lockstep init` becomes the start after the first npm release. The npm name `lockstep` belongs to an unrelated package today, so the docs mention that line second and say not to run it. `REGISTRY_START_LIVE` in `src/product.ts` flips the order once the name is ours, and the release dry run fails when a page leads with anything else or starts another package.

### Package

- The package is publishable: `private` is gone, `license` is MIT with a LICENSE file, `repository` is set for npm provenance, `publishConfig.access` is public.
- `exports` exposes only `./package.json`. Lockstep has no programmatic API yet, so internal files are not importable by accident.
- `examples/github`, `LICENSE` and `CHANGELOG.md` ship in the tarball. `docs/ci.md` already told users to copy `examples/github`.
- The package name and the command name are two constants in `src/product.ts`. `pnpm product:sync` writes them into package.json, and a test fails when the two disagree.
- `pnpm release:dry-run` proves the package without publishing: manifest fields, production dependency licenses, the packed file list, the zero-install start from that tarball in a clean directory with an empty npm cache, the registry name, and `npm publish --dry-run`. It works on Node 22.
- A plain `npm publish` from a checkout is stopped by a `prepublishOnly` guard. `--ignore-scripts` or a tarball publish bypass it, so protection rests on npm 2FA and trusted publishing.
- `.github/workflows/release.yml` is the intended publish path. It is manual, proves the package first, publishes only from `main`, and its publish job (npm trusted publishing over OIDC, no token) is off unless both a manual input and a repository variable turn it on. Both modes upload the exact tarball whose sha256 the dry run recorded.

### Kit publish

- `lockstep publish` dry runs work on Node 22. It checks Node, npm, python3, Python `build`, `venv` and (for PyPI) `twine` before building anything, and names every missing one in one message.
- On a toolchain other than the pinned one (Node 26.7.0, npm 11.19.0) a dry run proves archive contents and says the bytes are not reproducible. It writes those archives to a temp directory, never into the kit's immutable `release/` folder. A live upload still requires the pinned toolchain.
- npm 12 prints `npm pack --json` as an object keyed by package name; npm 11 printed an array. Both are read.

### Contributor suite

- `pnpm test` runs the default suite: green on Node 22 from a `git archive` export, about 3 minutes. It was 14.6 minutes with 23 failures.
- `pnpm test:slow` and `pnpm test:release` run the slow files and the pinned-toolchain archive proofs. `pnpm test:all` runs everything; CI runs that.
- Tests pack into a temp directory. A contributor's own `lockstep-<version>.tgz` in the checkout survives the suite.

## [0.2.0]

Private tarball release. Not published to npm.
