# Changelog

All notable changes to the Lockstep package. Versions follow semver; 0.x minors may break.

## [Unreleased]

### SDKs on native runtimes (breaking)

- The TypeScript, Python and Go SDKs are now thin code over a runtime that each kit vendors byte for byte (`sdk/core`, `src/<pkg>/_runtime`, `go/internal/runtime`), stamped in `.lockstep/runtime.json`. Each method is one operation descriptor and one runtime call. Retries, timeouts, redirects, decode, pagination, streams, uploads, errors, logging, hooks and the tracer bridge behave the same in the three languages, checked by the shared vectors in `runtime/vectors`. See `docs/typescript-sdk.md`, `docs/python-sdk.md` and `docs/go-sdk.md`.
- Python results are pydantic models, not dicts. Code that indexed a result (`result["id"]`) uses attributes (`result.id`) or `result.to_dict()`. Unknown fields are kept. There is no dict mode.
- Python clients take keyword arguments only (`HarborClient(api_key=..., base_url=...)`), and a misspelled keyword raises `TypeError` instead of being taken as a credential. `token=`, `auth=`, `last_response`, `last_request`, `AuthProviderError` and the flat `client.raw` methods are gone; use `with_raw_response`.
- Go no longer makes an `Idempotency-Key` by default. An unsafe call is retried only when the caller passes `WithIdempotencyKey`, as TypeScript and Python already did. `idempotency.mint: when-declared` in `lockstep.yaml` makes all three SDKs mint `<slug>-retry-<uuid>` for operations that declare the header. `generate` prints one line when the spec declares the header and the kit mints nothing.
- Go: `NewClient` returns one value and keeps a construction error on `client.Err()`; `WithQueryParam` is `WithQuery`; `Nullable` is `Opt[T]` with `Some` and `Null`; response structs keep undeclared members in `ExtraFields`; errors are one `*APIError` with a `Kind`, tested with predicates such as `IsNotFound`.
- TypeScript: the client takes `apiKey`, `defaultHeaders` and `credentials` (no `token` or `auth`); a method takes its path values, then one params object, then `RequestOptions`. `validate: true` response validation and the `ok: false` LogicalError are gone. `sdk.ts` and `sdk.py` are re-exports of the module trees.
- Defaults now come from `runtime/contract.json`: 60 s per attempt (was 80 s), backoff from 500 ms (was 1 s) with 25 percent jitter, a 120 s cap on waiting per call, and a client-wide retry budget. `Retry-After` above 60 s waits 60 s.
- When the API requires auth and no credential resolves, the client constructor raises `MissingCredentialError`. A spec with no security scheme gets the credential sent as a bearer when it is set (`auth.fallback: none` turns it off), with one `generate` notice.
- Platform headers (`x-<slug>-client-lang` and five more) are sent by default; `sdk.platformHeaders: false` turns them off. The new `sdk:` block in `lockstep.yaml` holds this and the other SDK settings (`docs/config.md`).
- `generate` runs each SDK's gate offline: strict tsc for TypeScript (the kit surfaces too), for Python every import resolved against the files the kit wrote and every module compiled (`uv --offline`, nothing installed), gofmt, vet and build for Go. It downloads nothing and runs no generated code. `--gate=fast` adds the import of every Python module with pinned `httpx`, `pydantic` and `typing-extensions` (uv may download them into its cache). `go test` is no longer in the default Go gate; `--gate=full` adds it and the other kit tests (pyright, pytest, `node --test`). `--skip-gates` or `--skip-gates=ts,python,go` skips them. No gate writes bytecode into the kit.
- A spec whose names a language cannot declare now makes `generate` exit 1 with the name, where it crashed with exit 2.
- Each kit's `api.md` has one section per SDK, and `.lockstep.stats.yml` records the endpoint count and the runtime version.
- GraphQL kits: each operation descriptor carries its document; TypeScript and Python send `{ query, variables }` and return `data.<field>`, raising `ApiError` when `errors` is not empty. Go omits GraphQL operations, as before (capability ledger).
- A declared JSON answer with no schema is returned as unknown JSON (TypeScript `unknown`, Python `object`, Go `any`), where it was dropped.
- A basic scheme on the kit's main variable takes `apiKey` (TypeScript), `api_key` (Python) or `WithAPIKey` (Go) as `user:pass`, or a bare value as the user name with an empty password, as the earlier kits did.
- A kit's `ci/lockstep.yml` nightly job reads the kit's own variables (for example `HARBOR_API_KEY` and `HARBOR_BASE_URL`, from secrets of the same names), not `LOCKSTEP_TOKEN` and `LOCKSTEP_BASE_URL`. `lockstep trust` reads the token from the project's `api.tokenEnv` when `LOCKSTEP_TOKEN` is not set. Rename the repository secrets of a kit you already ship.
- When a declared stream event has a member named `error`, the kit's stream dialect no longer treats that member as an in-stream error; an `error` event still raises `StreamError`.
- A schema type never takes the name of a resource class or Go service type (Cloudflare's `workers_service` and the `Workers` resource), so such a type is spelled with the planner's next name.
- `pyproject.toml` carries the license and repository the project declares, as `package.json` does.

### Source reader (breaking for scripts that read routes, fleet or adapt output)

- `lockstep read <path|npm:pkg|pypi:pkg|github:org/repo>` prints every request an SDK, CLI or MCP source sends: verb, path template, the method that sends it, the file and line, and how each field was read. `--spec` or `--docs` gives a reference and `--claims` compares against it; `--lang`, `--kind sdk|cli|mcp`, `--sibling`, `--deadline`, `--json` and `--out` are the other flags. Exit 0 read, 1 a high or medium finding, 2 not judged or not resolved.
- `read`, `routes`, `fleet` and `adapt` share one reader and one judgment: a source is judged when at least 80% of its request sites were read or the answer key it ships is read at 90% or more, else it is not judged with a typed reason (`graphql`, `generic-client`, `call-style-unread`, `timeout` and the rest). `routes` prints `Judged: N of M sites read.` or the reason where it printed a confidence percentage, `fleet` marks such a surface `not judged: <reason>` instead of comparing it against the fleet median, and the public-method ratio is gone. `adapt` exits 2 for an SDK it does not judge, where it exited 0 or 1.
- An operation is missing only with an absence proof: the source is judged, the part that would hold it is fully read, no string literal in the source names its path, and the answer key, if any, omits it. Every other gap is "not confirmed absent" (`coverage.unproven` in adapt, one `low-confidence` line per SDK in fleet), never drift. A verb or path drift pairs a request only with an operation whose segments line up (a hole against a hole, a literal against the same literal).
- A folder skipped by name below the top level (`tests`, `samples`, `docs`) is read when the package's own code imports a module in it, so a generated client's `tests` resource is not called absent. Without `python3`, Python is read by its frontend alone instead of counting every Python file as unread.
- A verb or path guessed from the words of a name is kept and marked, and never becomes a call site, a match or a finding. `routes` shows fewer call sites on SDKs that relied on such guesses.
- TypeScript and JavaScript are read by the TypeScript compiler and a value evaluator that follows verbs and paths through locals, constants, helpers in other modules and constructor fields to a reviewed list of HTTP calls. The old TypeScript extractors are deleted. Python and Go are read by tree-sitter frontends; the old Python and Go readers still run next to them until the frontends read as much.
- Generated SDKs are read with their generator's idiom (13 dialect packs, Speakeasy to Stone) and judged against the answer key they ship (an embedded spec, an endpoint table, a method reference). CLIs and MCP servers are read from their route tables and command trees, and `--sibling` follows their calls into the company's SDK. `fleet` with no `--spec` and no `--docs` proves absences against the consensus of two or more judged SDKs.
- Each source is read in a worker with a deadline (default 60 s) and a 1 GB heap, so a source that hangs or runs out of memory is not judged (`timeout`, `reader-failed`) instead of stopping the run.
- New dependency, exact-pinned: `web-tree-sitter` 0.27.2. The Python and Go grammars (`tree-sitter-python` 0.25.0 and `tree-sitter-go` 0.25.0) ship as two vendored WebAssembly files with their licenses, not as packages, so installing the tarball runs no native build. Every WebAssembly file is loaded only after a sha256 check.
- A transport that branches on its caller's verb (`if method == "GET"` with else-if arms, a switch on string cases) sends only the branch the caller's literal selects; before, each public method got every verb of the transport. `fetch(url, options)` with the caller's options is a verb-unknown unread site, never the default GET. A stats file's count never judges a source by itself. A CLI or MCP server (or a package with commands or tools of its own) that calls its company's SDK without a `--sibling` counts those calls as unread sites, so nothing is proven absent from what was not read.
- The compiled npm builds of `openai` and `stripe` are read: the generator header is found past the re-export stubs a published build starts with, and stripe's untyped `_requestSender` field binds to its transport row.
- The Python frontend and the evaluator read request objects built by a package constructor and sent by their own method (resend's `Request(path=p, verb="get").perform()`), module constants reached through `import pkg` (and through the package's own name when the read folder is the package), `os.environ.get` defaults, `d.get("key")`, tuple unpacking, `**params` handed to an HTTP call, and urllib `Request` objects with the verb `get_method` gives. An assignment in an `if method == "GET"` arm is skipped when the caller passed another verb. resend PyPI now reads `GET /segments/{segment_id}/contacts` and the other branches of its contact paths.
- A TypeScript default import of a class (`import Request from "./request"` with `export default class CIORequest`) binds that class, and a field whose constructor sites pass classes of one hierarchy binds to their common class.
- A source written only in a language whose grammar is missing abstains `unsupported-language`. A client built on `openapi-client-axios` (methods made from a spec at run time) abstains `dynamic-dispatch` instead of reporting nothing that sends.
- `adapt` no longer marks a correct mapping for review because of a namespace that only groups others (openai's `admin` and `beta`), and Stainless multipart uploads bind their body to the method's own argument.
- Not read yet: query and body names declared only in TypeScript interface types, and C#.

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
