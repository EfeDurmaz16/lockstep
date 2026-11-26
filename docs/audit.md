# Audit: published clients against real HTTP

`lockstep audit` asks one question of the clients you already ship: when a caller uses this
client, does the request it sends and the value it hands back agree with the spec and with what
the API answered?

Since campaign 2 it runs on the same engine as `lockstep check` ([verification.md](verification.md)).
This page says what is different for an audit.

## What runs

- **Config.** `lockstep.yaml` or `audit.json`: the spec, the clients, the scenarios
  ([config.md](config.md)).
- **Clients.** Each configured client is a subject behind its adapter. `lockstep adapt` drafts an
  adapter for a published SDK. `includeGenerated: true` adds the generated TypeScript and Python
  kit subjects.
- **Scenarios.** A scenario file is run as authored flows. With none, the engine plans its own
  reads (and, where writes are allowed, one create, read, update and delete per resource).
- **Target.** `--base-url <url>`, or `mode: live` with `api.baseUrl`: a live API behind the
  admission policy. With no URL the target is the stand-in, a local server that answers from the
  spec.
- **Control.** Every call is also sent by the engine's own sender, built from the spec alone. A
  finding against a client needs the control to have been accepted for the same call.

## Read-only by default

A live audit sends only GET and HEAD. It writes only when `live.allowWrites` names the target's
own host. Then each sender creates what the plan needs, and everything the run created is removed
at the end from the run's ledger; a removal that was refused is reported.

No client process holds the real credential. A client is constructed with a placeholder, and the
proxy swaps it for the real value only on requests it admits to the target. The token is checked
for in every file before it is written.

## The folder

`--out <dir>` (default `lockstep-audit`):

| File | What it holds |
| --- | --- |
| `report.json` | Schema `lockstep.audit/v2`: the verdict, the findings (the same finding shape `check` prints), the clients, what was not compared |
| `REPORT.md` | The same as text |
| `report.html` | One static page: no script, no outside request |
| `repro/` | `audit.sh` to run the audit again, and one file per finding that fails the run |

The folders written before campaign 2 (`EXECUTIVE.md`, `FINDINGS.md`, `EXPLAIN.md`,
`normalization.md`, `traces/`, `regression-candidates.json`, `ci/lockstep.yml`) are not written
any more. There are no named normalization rules: a client is not compared with a second HTTP
run, it is judged against the spec and against the response it received itself.

## Findings

A finding has a code (`LS-REQ-...` for the request, `LS-RES-...` for the response, `LS-ATT-...`
for attempts, `LS-DEC-...` for the returned value), the artifact it is blamed on (a client, the
API, the spec), a confidence, and the recorded exchange as evidence. One cause is one finding: a
field the API renamed is reported once, "seen on N operations", not once per client and
operation. `lockstep explain <code>` and `audit --explain` say what a code means and how to
confirm it by hand.

A finding fails the run when it is blamed on a client or the API, its confidence is certain or
high, its code is one that gates, and it is not in the baseline. Findings blamed on the engine's
own input, the stand-in or the sender are shown apart and never fail a run.

## What is compared for a client

- **Requests** are always judged: route, credential placement, parameters, body.
- **Returned values** are compared only when the client says how its value relates to the
  response: an exported `capabilities` (`CAPABILITIES` in Python) in the client file, or
  `clients[].capabilities` in the config. Without it, only a result that is empty, or that holds
  fewer rows than the pages did, is reported.
- **Page walks** are compared only for a client that declares `pager: walks`. Otherwise the
  report says "pagination not compared" for that client.

## Exit codes

| Exit | Meaning |
| --- | --- |
| 0 | The run judged and nothing fails it |
| 1 | At least one finding fails the run |
| 2 | The run could not judge: see `docs/cli.md`. A run that passes with no client configured is also 2, because no client was compared |

A folder is written in all three cases.

## Limits

- A request to a path the spec does not route is refused by the proxy on a live target and is
  not judged, so a client that calls a stale path is found on the stand-in and not on a live API.
- A 401 or 403 the control also got on a live API is reported as an API finding, not as a
  credential problem, unless every answer is 401 or 403.
- `api.headers` reach the clients that take them; the control does not send them.
- `trust` runs the project's configured clients; a registry row with no installed artifact is
  listed in the SDK table and is not a subject.
- Zero-input audits of a published package (no adapter) are not built.
