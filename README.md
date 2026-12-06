# Lockstep

The spec is a claim under test. HTTP is the oracle.

Providers ask whether their spec and shipped clients agree with the wire.
Integrators ask whether they can trust the spec and which published client is safe.
Same machine. Two readers.

Lockstep runs the same scenarios through live HTTP and the clients you already ship. If the published Python SDK returns `email: null` while HTTP returns a string, the suite fails with a cause, a trace, and a leftover CI workflow.

Generation writes a folder they own. Verification supplies scoped evidence. Change impact is the evolve step.
That folder is not a taste win against a hand-written SDK.

```text
UNDERSTAND → GENERATE → VERIFY → EVOLVE
   IR           SDKs      HTTP vs       spec v1 vs v2
               CLI MCP    published     predicted, then observed
```

## Install

Node 22 or newer. Lockstep is not on npm yet, so start from a tarball (`docs/install.md` says how to make one), with nothing installed first:

```bash
npx --yes --package ./lockstep-0.2.0.tgz lockstep init
```

After the first npm release this becomes `npx lockstep init`. Do not run that yet: the npm name `lockstep` belongs to an unrelated package today.

To keep it in an API repository, install the tarball (pnpm via Corepack):

```bash
pnpm add -D /path/to/lockstep-0.2.0.tgz
pnpm exec lockstep init
pnpm exec lockstep inspect
pnpm exec lockstep generate
pnpm exec lockstep check
```

See `docs/install.md` for the full consumer path.

If you are changing Lockstep itself:

```bash
pnpm install
pnpm test
pnpm build
pnpm lockstep help
```

After `pnpm build`, `pnpm lockstep` is the product command. You do not need `node dist/src/cli.js` unless you are changing Lockstep itself.

```bash
pnpm lockstep audit --demo
```

`lockstep audit --demo` starts the Harbor reference API (not a customer), runs the published TypeScript and lying Python SDKs, writes `lockstep-audit/harbor-before` and `harbor-after`, and writes `harbor-demo.html` from that run's finding counts. `demo-harbor` is the same run.

## Your API

```bash
pnpm lockstep init
# edit lockstep.yaml: api.baseUrl
pnpm lockstep inspect
pnpm lockstep generate
pnpm lockstep adapt <npm-or-pypi-package>
pnpm lockstep check
pnpm lockstep propose
pnpm lockstep diff --observe
pnpm lockstep audit
pnpm lockstep trust
```

`lockstep.yaml` is the project file. After init, most commands can omit the spec path. If the spec declares authentication, Lockstep's own commands read the token from `LOCKSTEP_TOKEN`. A generated kit reads one credential name on every surface, `<PREFIX>_API_KEY`, and one base URL name, `<PREFIX>_BASE_URL` (see `docs/config.md`). Do not put secrets in the yaml file.

`lockstep generate` writes the kit: TypeScript, Python, Go, a CLI and an MCP server (`bin/<name>.mjs` and `bin/<name>-mcp.mjs` over the kit table in `agent/`), docs, examples, skills, `ci/lockstep.yml`, `package.json`, `dist/`, `src/<import>/py.typed`, `lockstep.lock` (format 2: each operation's name pinned on all six targets), `graph.ndjson`, `surface-manifest.v2.json`, `surface-contract.json`, and `lockstep.yaml`. It copies the selected input text to `openapi.yaml` for OpenAPI or `schema.graphql` for GraphQL, adding a final newline when needed, and points `lockstep.yaml` at that copy; it does not emit that file from the IR. A stranger can run `lockstep generate` again from the folder. `lockstep polish` may improve doc comments once; later generates read the lockfile. `lockstep upgrade` applies a naming bump only to accepted units.

`lockstep check` judges a kit against the spec on real HTTP. The kit is the one the project ships (`--kit <dir>`, the working directory, or the folder at `generate.out`); when there is none, or with `--gen`, a fresh kit is generated into scratch. Cases and flows are derived from the spec and sent through every surface of the kit (TypeScript, sync Python, async Python, Go, the CLI and the MCP server) and through a control sender. A local proxy records every exchange, and each one is judged against the raw document:

- the request each surface sent: route, credential placement, parameters and body
- the response it received: status, media type and schema
- how many times it sent, and what a retry carried
- the value the surface handed back to the caller

The default target is the stand-in, a local server that answers from the spec. `lockstep check --base-url <url>` (alias `--against`) checks a live API instead: read-only unless `--allow-writes <host>` names the host, at most 500 requests, and no subject process holds the real credential. An operation is proven only when every subject of the run is proven for it; operations that could not be proven are listed and do not fail the run. Exit 0 is a pass, 1 is a finding that fails the run, 2 is a run that could not judge. `lockstep explain <code>` says what a finding code means and `lockstep replay <case>` sends one case again. See `docs/verification.md`.

That is not a published-client audit; `lockstep audit` is.

M3C is 24/24 on the 24 corpus specs with 30 or fewer operations, 23/23 on the 23 specs with 31 to 100 operations, and 51/51 on every corpus spec over 100 operations. The old 7/10 cell was a sample of the first ten of those 51. Five vendor slices (Stripe, Polar, Cloudflare, Square, Adyen) pass the sampled checks on a 16-operation slice. A blind panel still ships the vendor on most pairs. Earlier MB is 2/13 after K15, parity MB2 0/5, family 3 0/2. Those used a mismatched picker. After a shared-resource picker, MBF is 0/7. Mapped B-model vs Stainless, Speakeasy, and Fern is 47/48 vs 47/48, a tie. We do not claim we beat a commercial generator on taste. Pages: `experiments/parity/REPORT.md`, `experiments/rival/SCORECARD.md`.

Generated kit Python targets `python.floor` (default `3.9`). Sync is the default import and the async client uses httpx. `lockstep check` runs both Python clients of the kit it judges. Go is a typed module in `go/`, gated by gofmt, go vet, go build, and go test at generation and run by `lockstep check` when a Go toolchain is installed.

`lockstep trust` is the integrator command. It GETs the live API, judges response schemas and declared auth classes against the wire, and names published-SDK surface lag from the adapter registry. It defaults to eight GETs; `--limit` can lower or raise coverage, and every report names what was not probed. It writes a folder a stranger can read. No accounts.

`lockstep read <path|npm:pkg|pypi:pkg|github:org/repo>` reads an SDK, CLI or MCP server a company already ships, without running it: every request it sends, how each verb and path was read, and whether the source is judged. A source the reader cannot judge says why and exits 2; it is never a pass. `--claims --spec openapi.yaml` names what the source sends differently, and calls an operation absent only with a proof. `lockstep routes` and `lockstep fleet` compare several SDKs and the docs with the same reader. See `docs/cli.md` and `docs/fleet.md`.

## Change and release

```bash
pnpm lockstep diff old.yaml new.yaml          # the ChangeSet: causes, surface changes, versions, verdict
pnpm lockstep pr-check openapi.yaml --base main
pnpm lockstep bump --base main --write        # then: pnpm lockstep generate
pnpm lockstep verify
pnpm lockstep sync --write                    # one rolling pull request per SDK repository
pnpm lockstep doctor
```

One ChangeSet drives `diff`, `pr-check`, `bump` and `sync`. Wire changes come from oasdiff 1.38.0, pinned by sha256: Lockstep uses `LOCKSTEP_OASDIFF`, else its cached copy, else downloads the release from GitHub and checks it. When none of that works it runs its own graph differ, and the first line says `REDUCED WIRE COVERAGE`; a run that would pass on that fallback exits 3 and its check is neutral. `--engine native` chooses the native differ on purpose and drops the warning. Wire rows are grouped into causes with stable fingerprints, and each cause is joined to the CLI and MCP symbols it changes. Swagger 2.0 and GraphQL always use the native differ, which is reduced coverage too. oasdiff never reads a `$ref` that leaves the document.

- `lockstep diff` prints the ChangeSet (`--json` for the document, `--files` for the generated files that change per package). It exits 0 on a predicted break, 1 only with `--fail-on-predicted` or a failed `--observe` probe, 2 when the engine is refused or fails, 3 on the reduced fallback. `--observe` probes the stand-in of the new spec; results against the stand-in are labeled stand-in, never observed.
- `lockstep pr-check` reports each breaking change on its spec line, the version each package needs, and whether the kit's `.lockstep/release.json` already proposes it. With `--write` it keeps one comment per spec file, edited in place, and a check run. The `lockstep:breaking-ok` label (read from GitHub, so a label added after the event counts) and `--allow-breaking` approve one run; `--approve <fingerprint> --reason <text>` writes a lasting approval to `lockstep-baseline.json`.
- `lockstep bump --write` records the release in the kit's `.lockstep/release.json`. A second run on the same spec pair writes nothing. `lockstep generate` then renders `CHANGELOG.md` and `MIGRATION.md` from that record. `generate --previous` is retired.
- `lockstep verify` checks every kit file against `artifact-manifest.json` (format 2: each file's hash and the Lockstep build that wrote it) and against a fresh generation in memory. A file is stale, edited, missing, orphaned, untracked, conflict or unreadable; a hand edit `generate` sealed is custom, not drift. Exit 0 for clean, custom or a generator upgrade (1 with `--strict`), 1 for drift, 2 without a usable record. `--published npm|pypi` compares the package on the registry with the kit file by file.
- `lockstep generate` keeps hand edits: it merges a changed generated file with your edit and seals it in `.lockstep/custom.json`, keeps a file you deleted deleted, and leaves a real overlap as a conflict (exit 1). `--dry-run` lists what it would write. `--pristine` drops every sealed edit and writes the kit as generated. See `docs/custom-code.md`.
- `lockstep sync` is the release train (`.lockstep/train.yml`, see `docs/train.md`). A generated target gets one rolling pull request on `lockstep/<id>`, regenerated at its next version with sealed edits kept; a hand-written target gets one issue with the file and line of each affected call. A rerun with no new change sends no write. It never writes under `.github/workflows`.
- `lockstep doctor` says whether this machine can generate, verify and publish: Node, npm, git, Python, uv, Go, the Python build module, the cached differ, and whether a kit's recorded generator matches the running one. `--online` adds read-only checks that the registries and GitHub answer. Exit 1 when a required tool is missing.

The GitHub Action installs the exact Lockstep build a kit's record names and refuses a package whose tree digest differs (`docs/ci.md`). Releases ship a tree digest, `SHA256SUMS` and an SBOM (`docs/release.md`). `canary/` runs the whole loop against a GitHub fake (`canary/README.md`).


See `docs/getting-started.md`, `docs/config.md`, `docs/generate.md`, `docs/verification.md`, `docs/ci.md`, `docs/release.md`, `docs/custom-code.md`, `docs/train.md`, `docs/security.md`, and `docs/limitations.md`. `docs/corpus.md` explains the nightly acceptance gate over 100 public specs and where its dated tables live.

Measured evidence lives in `experiments/`. Compile success is not API compatibility.

## No spec: what a company already ships

```bash
pnpm lockstep org jotform --out report
```

`lockstep org` takes an org name, a domain, a package (`npm:postmark`) or a docs URL and finds the company's SDKs, CLIs and MCP servers on GitHub and the package registries. It reports facts with two links each: which API version each SDK targets, which spec hash each answer key records, what one SDK lists and another does not, how long since the last release and how many code commits followed it, packages still installable from archived repositories. No judgment words, no score. `--probe` adds at most 25 GET requests to the live API, without credentials, to see which routes answer that they are deprecated. Without a GitHub token, GitHub allows about one org an hour. See `docs/org.md`.

## What we do not do

We do not invent testimonials. We do not claim we beat a hand-written vendor SDK. We do not claim we catch Stripe drift. We do not hide the 43% detect rate on 70 unfiltered incidents (30% partial, 27% miss). M3C is 24/24 on the easy band, 23/23 on the 31 to 100 band, and 51/51 on every spec over 100 operations. The generated MCP server lists one tool per operation only while that list fits a 12,000 token budget; above it, a default client gets four search tools. A money or destructive call waits for a human's approval, and we do not claim that stops a local process that can read the API key. We do not treat a predicted 73-break report as equal to an observed break.

## License

MIT
