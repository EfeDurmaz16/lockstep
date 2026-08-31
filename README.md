# Lockstep

The spec is a claim under test. HTTP is the oracle.

Providers ask whether their spec and shipped clients agree with the wire.
Integrators ask whether they can trust the spec and which published client is safe.
Same machine. Two readers.

Lockstep runs the same scenarios through live HTTP and the clients you already ship. If the published Python SDK returns `email: null` while HTTP returns a string, the suite fails with a cause, a trace, and a leftover CI workflow.

Generation writes a folder they own. Verification is the proof. Change impact is the evolve step.
That folder is not a taste win against a hand-written SDK.

```text
UNDERSTAND → GENERATE → VERIFY → EVOLVE
   IR           SDKs      HTTP vs       spec v1 vs v2
               CLI MCP    published     predicted, then observed
```

## Install

Node 22 or newer. pnpm via Corepack.

For an API repository, pack Lockstep from a built checkout, then install the tarball:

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

`lockstep.yaml` is the project file. After init, most commands can omit the spec path. If the spec declares authentication, tokens come from `LOCKSTEP_TOKEN`. Do not put secrets in the yaml file.

`lockstep generate` writes the kit: TypeScript, Python, CLI, code-mode MCP, docs, skills, `ci/lockstep.yml`, `package.json`, `py.typed`, `lockstep.lock`, and (when you pass a spec) `openapi.yaml` plus `lockstep.yaml`. A stranger can run `lockstep generate` again from that folder. `lockstep polish` may improve doc comments once; later generates read the lockfile. `lockstep upgrade` applies a naming bump only to accepted units.

`lockstep check` proves four claims against a reference server built from the spec: SDK equals HTTP, CLI `--json` equals the SDK, MCP execute equals the SDK, and documented examples match that JSON. That is not a published-client audit.

M3C is 24/24 on the 24 corpus specs with 30 or fewer operations, 23/23 on the 23 specs with 31 to 100 operations, and 51/51 on every corpus spec over 100 operations. The old 7/10 cell was a sample of the first ten of those 51. Five vendor slices (Stripe, Polar, Cloudflare, Square, Adyen) pass those claims on a 16-operation slice. A blind panel still ships the vendor on most pairs. Earlier MB is 2/13 after K15, parity MB2 0/5, family 3 0/2. Those used a mismatched picker. After a shared-resource picker, MBF is 0/7. Mapped B-model vs Stainless, Speakeasy, and Fern is 47/48 vs 47/48, a tie. We do not claim we beat a commercial generator on taste. Pages: `experiments/parity/REPORT.md`, `experiments/rival/SCORECARD.md`.

Generated Python targets `python.floor` (default `3.9`). Sync is the default import. The async client uses httpx and is covered by `lockstep check`. Go is generated only and is not executed.

`lockstep trust` is the integrator command. It GETs the live API, judges response schemas and declared auth classes against the wire, and names published-SDK surface lag from the adapter registry. It defaults to eight GETs; `--limit` can lower or raise coverage, and every report names what was not probed. It writes a folder a stranger can read. No accounts.

`lockstep diff` is predicted. It exits 0. `lockstep diff --observe` is executed. Live `--base-url` exits 1 only when a predicted removal is gone on the wire.

See `docs/getting-started.md`, `docs/config.md`, `docs/generate.md`, `docs/verification.md`, `docs/ci.md`, `docs/security.md`, and `docs/limitations.md`.

Measured evidence lives in `experiments/`. Compile success is not API compatibility.

## What we do not do

We do not invent testimonials. We do not claim we beat a hand-written vendor SDK. We do not claim we catch Stripe drift. We do not hide the 43% detect rate on 70 unfiltered incidents (30% partial, 27% miss). M3C is 24/24 on the easy band, 23/23 on the 31 to 100 band, and 51/51 on every spec over 100 operations. We do not generate one MCP tool per HTTP endpoint. We do not treat a predicted 73-break report as equal to an observed break.

## License

MIT
