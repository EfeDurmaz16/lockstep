# Verification

HTTP is the oracle. Compile success is not conformance.

## Two commands

| Command | What it compares | Server |
| --- | --- | --- |
| `lockstep check` | Generated TypeScript and Python | Local reference server from the spec |
| `lockstep audit` | Published clients you already ship | Live `api.baseUrl` |

`check` is a generator smoke test. It is not a published-client audit.

`audit` needs adapters. Official SDKs are not auto-imported from npm or PyPI. Point `clients[].path` at a thin class that exposes operation ids.

## What a finding contains

Cause, expected vs observed, severity, confidence, wire trace, affected operation, suggested action.

Envelope unwrap (published body equals one inner HTTP object) is informational. A path or method mismatch is not.

## Evolve

`lockstep diff` is predicted. Exit 0.

`lockstep diff --observe` probes the after-spec reference server.

`lockstep diff --observe --base-url` GETs the live host. It does not POST. Exit 1 only when a predicted removal is gone on the wire. Spec-ahead stays green.

See `docs/change-impact.md`.
