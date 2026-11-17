# Changelog

All notable changes to the Lockstep package. Versions follow semver; 0.x minors may break.

## [Unreleased]

### Start in one line

- `npx lockstep init` is the documented start once the package is on npm. The npm name `lockstep` belongs to an unrelated package today, so the line stays a promise until a release note says the name is ours.
- The same start works now from a tarball: `npx --yes --package ./lockstep-0.2.0.tgz lockstep init`, then `generate` and `check`, with nothing installed first.
- `docs/install.md` leads with that line and lists every prerequisite in one table.

### Package

- The package is publishable: `private` is gone, `license` is MIT with a LICENSE file, `repository` is set for npm provenance, `publishConfig.access` is public.
- `exports` exposes only `./package.json`. Lockstep has no programmatic API yet, so internal files are not importable by accident.
- `examples/github`, `LICENSE` and `CHANGELOG.md` ship in the tarball. `docs/ci.md` already told users to copy `examples/github`.
- The package name and the command name are two constants in `src/product.ts`. `pnpm product:sync` writes them into package.json, and a test fails when the two disagree.
- `pnpm release:dry-run` proves the package without publishing: manifest fields, production dependency licenses, the packed file list, the zero-install start from that tarball in a clean directory with an empty npm cache, the registry name, and `npm publish --dry-run`. It works on Node 22.
- A `prepublishOnly` guard refuses `npm publish` from a checkout. `.github/workflows/release.yml` is the only publish path. It is manual, proves the package first, and its publish job (npm trusted publishing over OIDC, no token) is off unless both a manual input and a repository variable turn it on.

### Contributor suite

- `pnpm test` runs the default suite: green on Node 22 from a `git archive` export, about 3 minutes. It was 14.6 minutes with 23 failures.
- `pnpm test:slow` and `pnpm test:release` run the slow files and the pinned-toolchain archive proofs. `pnpm test:all` runs everything; CI runs that.
- Tests pack into a temp directory. A contributor's own `lockstep-<version>.tgz` in the checkout survives the suite.

## [0.2.0]

Private tarball release. Not published to npm.
