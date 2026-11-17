# Verification

HTTP is the oracle. Compile success is not conformance.

## Three commands

| Command | What it compares | Server |
| --- | --- | --- |
| `lockstep check` | Fresh temporary SDK=HTTP scenarios, selected temporary CLI=SDK calls, selected direct temporary `mcp.ts` dispatch=SDK calls, runnable fences inside the temporary generated README examples block | Local reference server from the spec |
| `lockstep audit` | Published clients you already ship | Live `api.baseUrl` |
| `lockstep trust` | Response and auth-class drift vs live GET, plus registry surface lag and explicit coverage | Live `--base-url` or the spec server |

`check` is the customer conformance command. It regenerates temporary surfaces from the resolved spec; it does not read the files under `generate.out` or the existing lockfile. By default, claim 1 covers up to 20 proposed runnable scenarios. Claims 2 and 3 cover selected representative calls. Claim 4 runs every runnable fence inside the generated README examples block, normally TypeScript and Python. `mcp.ts` has no JSON-RPC transport or server entrypoint. The command names which sampled check failed; it is not exhaustive operation coverage or a published-client audit.

`check --against <url>` probes every parameter-free GET and can use returned ids to seed GET-by-id calls. If the spec has no parameter-free GET, the oracle is not contacted and the result is inconclusive. If candidates exist but every probe returns no HTTP status, the command reports the oracle unreachable. Once any discovery probe returns a status, 404, 501, and individual transport errors are gaps. Temporary generated TypeScript, sync Python, and async Python clients must match the independent oracle on every covered operation. The generated reference server votes only on comparable parameter-free GETs; it abstains when auth prevents comparison or the two stores have different item counts. A reachable oracle with zero covered operations is inconclusive. Failed and inconclusive runs exit 1.

`trust` is for the integrator who does not own the API. GET only. The default is eight probes; `--limit` can lower or raise it, and every artifact names the probeable GETs not run. No accounts. Token from `LOCKSTEP_TOKEN` only, never written.

`audit` needs adapters. `lockstep adapt` can draft one from a throwaway npm or PyPI install. It does not install into the project. Review the draft, then point `clients[].path` at that file. The file does not have to be named `sdk.py`.

A live API is not reset between the HTTP run and the client run, so `audit` applies named normalization rules (minted ids on POST, write timestamps, Content-Type on bodiless requests, rate-limit counters) and records every waived difference. Findings carry a buyer severity and a confidence. See [audit.md](audit.md).

## What a finding contains

Cause, HTTP request vs client request, status, severity, confidence, wire trace, affected operation, suggested action.

Request differences are reported first. A client that 404s or 410s on the wrong path is a path finding, not only "client failed."

Envelope unwrap (published body equals one inner HTTP object) is informational. A path or method mismatch is not.

`examples/jikan` is the no-token published-client path miss. `examples/whop` is the official `@whop/sdk` / `whop-sdk` public GET. Pin `api.headers.Api-Version-Date` or HTTP returns the 2025-01-01 shape. Both are external validation. Not a customer. Not part of the 70-incident headline.

## Evolve

`lockstep diff` is predicted. Exit 0.

`lockstep diff --observe` probes the after-spec reference server.

`lockstep diff --observe --base-url` GETs the live host. It does not POST. Exit 1 only when a predicted removal is gone on the wire. Spec-ahead stays green.

See `docs/change-impact.md`.
