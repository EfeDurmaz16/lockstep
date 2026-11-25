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
               CLI mcp.ts published     predicted, then observed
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

`lockstep generate` writes the kit: TypeScript, Python, CLI, an `mcp.ts` dispatch module, docs, skills, `ci/lockstep.yml`, `package.json`, `dist/`, `src/<import>/py.typed`, `lockstep.lock` (format 2: each operation's name pinned on all six targets), `graph.ndjson`, `surface-manifest.v2.json`, `surface-contract.json`, and `lockstep.yaml`. It copies the selected input text to `openapi.yaml` for OpenAPI or `schema.graphql` for GraphQL, adding a final newline when needed, and points `lockstep.yaml` at that copy; it does not emit that file from the IR. A stranger can run `lockstep generate` again from the folder. `lockstep polish` may improve doc comments once; later generates read the lockfile. `lockstep upgrade` applies a naming bump only to accepted units.

`lockstep check` regenerates fresh temporary surfaces from the resolved spec and runs four sampled checks against a reference server built from that spec. It does not read the files under `generate.out` or the existing `lockstep.lock`:

- Proposed runnable scenarios, up to `--limit` (default 20), compare generated TypeScript, sync Python, and async Python with HTTP
- Selected CLI `--json` calls match `JSON.stringify` of the generated SDK
- Selected direct `mcp.ts` dispatch calls match the generated SDK; `mcp.ts` has no JSON-RPC transport or server entrypoint
- Runnable fences inside the generated README examples block match their documented JSON, normally one TypeScript and one Python example

That is not exhaustive operation coverage or a published-client audit.

`lockstep check --against <url>` probes every parameter-free GET. If none exists, the result is inconclusive without contacting the oracle. If candidates exist but none returns an HTTP status, the oracle is reported unreachable. Once any discovery probe responds, 404, 501, and individual transport errors are gaps. The three temporary generated clients vote on covered GETs, including GET-by-id calls seeded from returned ids. The generated reference server votes only on comparable parameter-free GETs and can abstain on auth or different data populations. A reachable oracle with zero covered operations is inconclusive. Failed and inconclusive runs exit 1.

M3C is 24/24 on the 24 corpus specs with 30 or fewer operations, 23/23 on the 23 specs with 31 to 100 operations, and 51/51 on every corpus spec over 100 operations. The old 7/10 cell was a sample of the first ten of those 51. Five vendor slices (Stripe, Polar, Cloudflare, Square, Adyen) pass the sampled checks on a 16-operation slice. A blind panel still ships the vendor on most pairs. Earlier MB is 2/13 after K15, parity MB2 0/5, family 3 0/2. Those used a mismatched picker. After a shared-resource picker, MBF is 0/7. Mapped B-model vs Stainless, Speakeasy, and Fern is 47/48 vs 47/48, a tie. We do not claim we beat a commercial generator on taste. Pages: `experiments/parity/REPORT.md`, `experiments/rival/SCORECARD.md`.

Generated kit Python targets `python.floor` (default `3.9`). Sync is the default import and the async client uses httpx. A fresh temporary check generation represents both clients at the default floor; `lockstep check` does not read the emitted kit. Go is a typed module in `go/`, gated by gofmt, go vet, go build, and go test at generation and replayed by `lockstep check` when a Go toolchain is installed.

`lockstep trust` is the integrator command. It GETs the live API, judges response schemas and declared auth classes against the wire, and names published-SDK surface lag from the adapter registry. It defaults to eight GETs; `--limit` can lower or raise coverage, and every report names what was not probed. It writes a folder a stranger can read. No accounts.

`lockstep read <path|npm:pkg|pypi:pkg|github:org/repo>` reads an SDK, CLI or MCP server a company already ships, without running it: every request it sends, how each verb and path was read, and whether the source is judged. A source the reader cannot judge says why and exits 2; it is never a pass. `--claims --spec openapi.yaml` names what the source sends differently, and calls an operation absent only with a proof. `lockstep routes` and `lockstep fleet` compare several SDKs and the docs with the same reader. See `docs/cli.md` and `docs/fleet.md`.

`lockstep diff` is predicted. It exits 0. `lockstep diff --observe` is executed. Live `--base-url` exits 1 only when a predicted removal is gone on the wire.

See `docs/getting-started.md`, `docs/config.md`, `docs/generate.md`, `docs/verification.md`, `docs/ci.md`, `docs/security.md`, and `docs/limitations.md`. `docs/corpus.md` explains the nightly acceptance gate over 100 public specs and where its dated tables live.

Measured evidence lives in `experiments/`. Compile success is not API compatibility.

## No spec: what a company already ships

```bash
pnpm lockstep org jotform --out report
```

`lockstep org` takes an org name, a domain, a package (`npm:postmark`) or a docs URL and finds the company's SDKs, CLIs and MCP servers on GitHub and the package registries. It reports facts with two links each: which API version each SDK targets, which spec hash each answer key records, what one SDK lists and another does not, how long since the last release and how many code commits followed it, packages still installable from archived repositories. No judgment words, no score. `--probe` adds at most 25 GET requests to the live API, without credentials, to see which routes answer that they are deprecated. Without a GitHub token, GitHub allows about one org an hour. See `docs/org.md`.

## What we do not do

We do not invent testimonials. We do not claim we beat a hand-written vendor SDK. We do not claim we catch Stripe drift. We do not hide the 43% detect rate on 70 unfiltered incidents (30% partial, 27% miss). M3C is 24/24 on the easy band, 23/23 on the 31 to 100 band, and 51/51 on every spec over 100 operations. Default code mode exposes two tool definitions over the full catalog, not one per endpoint. Opt-in classic mode exposes one definition per modeled operation and refuses more than 15 modeled operations. We do not treat a predicted 73-break report as equal to an observed break.

## License

MIT
