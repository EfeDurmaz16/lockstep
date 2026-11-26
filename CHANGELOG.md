# Changelog

All notable changes to the Lockstep package. Versions follow semver; 0.x minors may break.

## [Unreleased]

### lockstep check, audit and trust on the evidence engine (breaking)

- `lockstep check` judges the kit the project ships against the spec on real HTTP: cases and flows derived from the spec go through every surface of the kit and through a control sender, each recorded exchange is judged against the raw document, and a finding carries the exchange that proves it. JSON is `lockstep.check/v3`. Exit 0 pass, 1 a finding that fails the run, 2 cannot judge. See `docs/verification.md`.
- New: `check --base-url <url>` (alias `--against`) against a live API, read-only unless `--allow-writes <host>`; `--record` and `--replay`; `--self-test`; `--evolve` and `--evolve=gate`; `--report <file.html>`; `lockstep explain <code>`; `lockstep replay <case>`.
- Removed: the check before the engine and everything only it used. `check --legacy`, `--ir`, `--gen <dir>`, `--no-sweep`, `--require-oracle`, `--header` and `--mcp` exit 2 and name the replacement. The sampled SDK, CLI, MCP and README checks, the default of 20 scenarios, the raw-spec oracle summary and the stand-in's vote are gone.
- `check` no longer runs the README examples of a kit, and no longer runs on a GraphQL schema or a webhooks-only document (exit 2).
- `lockstep audit` and `lockstep trust` run on the same engine. The audit folder holds `report.json` (`lockstep.audit/v2`), `REPORT.md`, `report.html` and `repro/`. Not written any more: `EXECUTIVE.md`, `FINDINGS.md`, `EXPLAIN.md`, `normalization.md`, `traces/`, `regression-candidates.json`, `ci/lockstep.yml`. A live audit is read-only unless `live.allowWrites` names the target's host.
- `lockstep serve` starts the stand-in. It exits 2 on a GraphQL schema. Seed ids are no longer `customer_1` style: read an id from a list.
- `lockstep propose` writes the engine's planned flows in the scenario format.
- The package no longer exports `runHttp`, `runTs`, `runPython`, `compare`, `formatReport`, `executeScenario`, `proposeScenarios`, `coverageOf`, `runLocalCheck`, `runOracleCheck`, `formatOracleCheck`, `withEmulator` or `formatFailures`. It exports `openContract`, `planCheck` and `runCheck`.
- Known gap: `lockstep corpus-check` still asks for `check --legacy --json` and reads the four-claim verdict, so every document fails there until it is moved to `lockstep.check/v3`. The corpus gate's check stage runs the new check.

### Environment, tokens and network (breaking)

- `.env` and `.env.local` are no longer read. `--env-file <path>` reads one file; a line without `=` is an error, so a bare token line is never promoted. `LOCKSTEP_DISABLE_ENV_FILE` has no effect and is gone from the docs.
- `--token <value>` exits 2. Use `--token-env <NAME>` or `--token-stdin`.
- A token written into `lockstep.yaml`, the `--config` file, or a scenario file exits 2 with the file and line. Before, `audit` took `token:` from the config and from a scenario file.
- Lockstep and every process it starts see only allowlisted environment variables. `--pass-env <NAME>` adds one; `--explain-env` prints the allowed and the dropped names, never a value. `NODE_OPTIONS`, `PYTHONPATH` and the other names that make a child load code are never passed, from the shell or from a file.
- A URL on a private address needs `--allow-private-hosts`. Link-local and metadata addresses, `0.0.0.0`, and IPv6 forms of a non-public IPv4 address (`[::ffff:127.0.0.1]`, `[::ffff:169.254.169.254]`) are always refused, on the first URL and on every redirect. Loopback keeps working when the URL you gave is loopback. Each refusal prints `lockstep: refused <url>: <reason>`.
- `POLAR_ACCESS_TOKEN` is no longer copied into `LOCKSTEP_TOKEN`.
- A token over plain http to a host that is not loopback exits 2 before any request. A redirect to another origin drops every header that holds a registered token, not only `Authorization`.
- `routes` and `fleet` keep `npm:`, `pypi:` and `github:` sources in a cache (`--cache-dir`, default `~/.cache/lockstep`) with a 2 GiB quota per run and caps per download, unpacked archive and clone. Archives are unpacked by Lockstep with the caps checked while it writes; `git` runs with no user config, hooks or LFS. The `tar` and `unzip` children are gone.
- On Node 22 a tarball or zip that passes its unpack cap is refused as too large, not as unreadable.
- `--fetch-refs` judges addresses with the same classifier: `https://[::ffff:169.254.169.254]/` is now a metadata address, not a public one.

### lockstep org

- New: `lockstep org <name | domain | npm:pkg | docs url>` reports facts about a company's SDKs, CLIs and MCP servers from public data, each with two links, as text, JSON and one static HTML file; `--probe` sends at most 25 GET requests without credentials, and `init` without a spec and `run` on a docs page now name `lockstep org`, `lockstep fleet` and `lockstep recover`. See `docs/org.md`.
- A fact is held back when the registry names another repository as the package's source, when semantic-release or a `0.0.0` placeholder explains a version difference, or when the registry's default is a prerelease. A surface whose own files disagree is left out of the comparison. Generator inputs compare only within one scope and one kind of file. See "What a fact needs before it is shown" in `docs/org.md`.
- A part of a monorepo takes the generator, confidence, version and provenance of its own folder.
- Commits since a release are counted over the whole commit graph; the shallow walk lost commits of a branch merged after the tag. A walk that stops at 200 commits says "at least". A tag that names the package wins over a version-only tag, and a version-only tag in a repository of several packages is not taken as the release.
- Held back after the 200-fact hand check of 2026-11-22: a package whose registry names no source repository, a release lag whose default version has a later version after it, a repository ahead whose version the registry lists. PyPI versions compare by PEP 440. A Gradle version set in code is not read from gradle.properties, and a version read there names that file. A README deprecation must name the SDK itself, and a quote is never a word the line does not hold. A package published from a folder below a surface, or the root of a multi-project Gradle build, is never "not published". When deps.dev names no source repository the registry's own metadata is asked, and a Maven version's publish time is its POM's Last-Modified on repo1.

- Fixed after the review of 2026-11-25: a Gradle `group` inside a task block was read as the Maven group, and seven published Java SDKs were called not published. "Not published" now also needs no package under the repository's own name on the registry, no dev-tooling-only manifest, no unread-registry manifest in the folder, and deps.dev to tie no package to the repository. A pin whose range admits the SDK's default version, and the release lag of a Go pseudo-version, are held back. Prerelease versions order by their numbers (`dev.13` after `dev.3`).
- A NuGet default that deps.dev names but nuget.org does not list (Intuit's `999.9.9.9`) is replaced by the newest listed version, read from the registration index.
- A published oclif plugin (an `oclif` block that names commands, no bin of its own) is a CLI surface (`salesforcecli/plugin-api`). A repository name that joins the company's name and a language word (`datadogpy`) counts as the company's library.
- Discovery finds more of a company's own surfaces from the name alone: a repository named for the company and a language (`cronofy-ruby`, `posthog-python`), a CLI the listing names (`netlify/cli`, `planetscale/cli`, a monorepo CLI package whose bin is the company's name), every package of a monorepo with no published package at its root in its own folder, and the SDK, CLI and MCP packages of a monorepo that is not itself a surface (`netlify/build`'s `packages/js-client`). Repositories named for the company rank first under the raw-read budget. An organization with two public repositories or fewer takes the login two or more registries' namesake packages lead to (`postmark` finds `ActiveCampaign`). README API origins are read only with `--probe`, a hand-written repository costs fewer raw reads, and a path the commit's tree does not list costs none. A Gradle or Maven build of modules stays one SDK; cookbook, playground and course repositories are examples; a `setup.py` that names the package through a module constant is read.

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
