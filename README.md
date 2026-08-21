# Lockstep

The spec is a claim under test. HTTP is the oracle.

Providers ask whether their spec and shipped clients agree with the wire.
Integrators ask whether they can trust the spec and which published client is safe.
Same machine. Two readers.

Lockstep runs the same scenarios through live HTTP and the clients you already ship. If the published Python SDK returns `email: null` while HTTP returns a string, the suite fails with a cause, a trace, and a leftover CI workflow.

Generation is machinery. Verification is the proof. Change impact is the evolve step.

```text
UNDERSTAND → GENERATE → VERIFY → EVOLVE
   IR           SDKs      HTTP vs       spec v1 vs v2
               CLI MCP    published     predicted, then observed
```

## Install

Node 22 or newer. pnpm via Corepack.

```bash
pnpm install
pnpm test
pnpm build
pnpm lockstep help
```

After `pnpm build`, `pnpm lockstep` is the product command. You do not need `node dist/src/cli.js` unless you are changing Lockstep itself.

To install Lockstep into another repository, pack it and add the tarball. See `docs/install.md`.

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

`lockstep.yaml` is the project file. After init, most commands can omit the spec path. Tokens come from `LOCKSTEP_TOKEN`. Do not put secrets in the yaml file.

`lockstep check` generates surfaces, starts a reference server from the IR, and compares generated TypeScript and Python to HTTP. That is not a published-client audit.

`lockstep trust` is the integrator command. It GETs the live API, judges the spec against the wire, and names published-SDK surface lag from the adapter registry. It writes a folder a stranger can read. No accounts.

`lockstep diff` is predicted. It exits 0. `lockstep diff --observe` is executed. Live `--base-url` exits 1 only when a predicted removal is gone on the wire.

See `docs/getting-started.md`, `docs/config.md`, `docs/generate.md`, `docs/verification.md`, `docs/ci.md`, `docs/security.md`, and `docs/limitations.md`.

Measured evidence lives in `experiments/`. Compile success is not API compatibility.

## What we do not do

We do not invent testimonials. We do not claim we catch Stripe drift. We do not hide the 20% detect rate on 70 unfiltered incidents (31% partial, 49% miss). We do not generate one MCP tool per HTTP endpoint. We do not treat a predicted 73-break report as equal to an observed break.

## License

MIT
