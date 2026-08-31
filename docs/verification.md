# Verification

HTTP is the oracle. Compile success is not conformance.

## Three commands

| Command | What it compares | Server |
| --- | --- | --- |
| `lockstep check` | Four claims: SDK=HTTP, CLI=SDK, MCP execute=SDK, docs run | Local reference server from the spec |
| `lockstep audit` | Published clients you already ship | Live `api.baseUrl` |
| `lockstep trust` | Response and auth-class drift vs live GET, plus registry surface lag and explicit coverage | Live `--base-url` or the spec server |

`check` is the customer conformance command. It names which claim failed. It is not a published-client audit.

`trust` is for the integrator who does not own the API. GET only. The default is eight probes; `--limit` can lower or raise it, and every artifact names the probeable GETs not run. No accounts. Token from `LOCKSTEP_TOKEN` only, never written.

`audit` needs adapters. `lockstep adapt` can draft one from a throwaway npm or PyPI install. It does not install into the project. Review the draft, then point `clients[].path` at that file. The file does not have to be named `sdk.py`.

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
