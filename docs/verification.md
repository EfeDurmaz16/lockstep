# Verification

HTTP is the oracle. Compile success is not conformance.

## Three commands

| Command | What it compares | Server |
| --- | --- | --- |
| `lockstep check` | Every operation called through each subject (the TypeScript, Python sync and async, and Go SDKs, the CLI, the MCP server), and what went over HTTP judged against the spec: the request, the answer, the attempts, the returned value | A local stand-in that answers from the spec, or a live `--base-url` (read-only unless `--allow-writes`) |
| `lockstep audit` | Published clients you already ship | Live `api.baseUrl` |
| `lockstep trust` | Response and auth-class drift vs live GET, plus registry surface lag and explicit coverage | Live `--base-url` or the spec server |

`check` is the customer conformance command. This page describes the engine it runs on since campaign 2 (`src/engine`); `check --legacy` runs the engine before it until its modules are deleted.

## What `check` does

1. It reads the spec into a contract: the raw document for every schema decision, the model only to find operations, parameters and security. A GraphQL document exits 2 (REST judgments only). So does a spec with no operation, or with more omitted operations than `--max-omitted` allows (default 10%).
2. It picks the subjects. When the working directory (or `--kit <dir>`) holds `surface-manifest.v2.json`, that kit is checked as it is. Otherwise a kit is generated into scratch and removed afterwards. The subjects are `ts`, `python`, `python-async`, `go`, `cli` and `mcp`; `--subject` picks fewer. A control sender always runs first: it sends the request the spec describes, with no SDK in between.
3. Static checks come first: the TypeScript surfaces are typechecked under strict, and the return types of the SDK are read against the response schemas.
4. Every subject gets its own recording proxy on loopback. Each call is recorded there, on a real socket.
5. Cases: one or more calls per operation, with inputs the contract accepts (checked before they are sent). On the stand-in each case has a scripted answer. The control sends each case first.
6. Flows: list then get with an id the target returned, and create, read back, update, delete. Each subject runs every flow with the values its own calls returned.
7. Faults, on the stand-in only: a 429 with Retry-After, a 503 and an answer that never comes, on the list, get and create of the first resource.
8. Each call is judged in stages: route, security, headers, query, body, status, content type, response body, attempts, returned value. A later stage is skipped when an earlier one already failed.

## Coverage, not all or nothing

Every operation the spec declares gets one row, with one cell per subject.

| Cell | Meaning |
| --- | --- |
| `proven` | The subject made at least one call that got a 2xx answer, every stage passed, and the value it returned was judged against the answer it received |
| `failed` | A call of the subject has a finding blamed on an SDK, the CLI, the MCP server, the docs or the API |
| `error-path-only` | Every judged call ended in a declared error answer |
| `not-implemented` | The subject has no method, command or tool for the operation |
| `not-provable` | With the reason: `toolchain-missing`, `load-failed`, `unsupported-mode`, `unsupported-media`, `no-input`, `write-blocked`, `needs-value`, `replay-miss`, `budget`, `streaming-live` |
| `not-run` | No call was planned for the pair in this run |

An operation is `proven` only when every subject of the run is proven for it. With any other mix it is `partial`, `failed` or `not-provable`. An operation the compiler does not model is `omitted`. One missing toolchain therefore leaves every operation short of proven, and the report says so. The text says "verified" and "100%" only when every row is proven and the run passes; otherwise it prints "N of M operations proven on every subject" and one line per reason something was not proven.

## Blame, and what fails a run

Every finding is blamed on one party: `sdk`, `cli`, `mcp`, `docs`, `api`, `spec`, `input`, `standin`, `lockstep` or `ambiguous`.

A finding fails the run (exit 1) only when all of these hold: the blame is `sdk`, `cli`, `mcp`, `docs` or `api`; the confidence is certain or high; the code is a gating code; the control was accepted for the same call, or the target always gives the same answer; and the finding is not in the baseline. Findings blamed on `input`, `standin` or `lockstep` are the engine's own health: they are counted under "engine health" and never fail a run. A value the engine made up can only be blamed on `input`. A subject is not judged on what it did with an answer that itself breaks the contract.

Exit 0 means no finding fails the run. Operations that could not be proven are listed and do not fail it. Exit 2 means nothing could be judged: a bad flag, no subject loads, the target does not answer, or the spec is refused.

## A live target

`--base-url <url>` (alias `--against`) checks a real API. Every request passes one admission function before it is sent.

- Read-only is the default: only GET and HEAD are sent, and never a GET the spec marks as having a side effect. A write is refused before it leaves, and its operation is `not-provable: write-blocked`.
- At most 500 requests and 2 per second (`--max-requests`, `--rps`); 100 per second to a loopback address.
- Each request carries `x-lockstep-run` and a user-agent suffix naming the run and the subject, so the owner of the API can find every request (`--no-tag` turns that off).
- `--allow-writes <host>` opens writes to that host. A lifecycle flow then creates one resource per subject and removes it. Deletes are only sent for resources the run created; they are recorded in `ledger.ndjson`, and `check --teardown <run dir>` removes what an unfinished run left.
- On a live target a case is sent only when it writes nothing and names no path value: an id the engine made up addresses nothing. Operations with a path value are reached by flows, with ids the target returned.
- The credential is read from the environment (`--token-env`, default `LOCKSTEP_TOKEN`). No subject process holds it: subjects are configured with a placeholder, and the proxy swaps it for the secret only on requests it admits to the target, and only at the places the spec's security schemes name. `--trust-subjects` hands the secret to kit subjects, for signing schemes a placeholder cannot serve.
- When the control's contract-valid request is rejected, it is sent once more with other values before the API is blamed.

## The run directory

`--record <dir>` keeps it; without the flag it lives in scratch and is removed.

| File | Holds |
| --- | --- |
| `run.json` | The manifest: subjects, target, policy, request counts, file hashes |
| `exchanges.ndjson` | One recorded exchange per line, with the subject and the call it belongs to |
| `outcomes.ndjson` | One line per call: what was asked and what the subject returned |
| `cases.json` | The cases of the run (`lockstep.cases/v1`) |
| `findings.json`, `coverage.json` | The verdict |
| `ledger.ndjson`, `teardown.json` | What the run created on a live target, and what was removed |

The judges are pure functions over those files: judging the directory again gives the same findings, byte for byte. `--replay <dir>` answers a later run from the recording. A live run stores shapes and salted hashes of bodies, not values, unless `--keep-values` is given; such a directory cannot be judged again. No file holds the credential.

## `check --json`

Schema tag `lockstep.check/v3`. Exit code 0 when `result` is `pass`, 1 when `fail`, 2 when `cannot-judge`.

| Field | Type | Meaning |
| --- | --- | --- |
| `schema` | `"lockstep.check/v3"` | Shape version |
| `result`, `ok` | `"pass"`, `"fail"` or `"cannot-judge"`; boolean | The verdict |
| `findings` | array | Kernel findings, the ones that fail the run first: `code`, `kind`, `claim`, `blame`, `subject`, `operationKey`, `evidence` (the recorded exchange, the returned value, the place in the spec), `severity`, `confidence`, `fingerprint`, `repro`, `fix` |
| `gating` | array of strings | Fingerprints of the findings that fail the run |
| `quarantined` | array | Findings blamed on `input`, `standin` or `lockstep` |
| `baselined`, `expired` | arrays | Findings the baseline hides, and ones whose entry expired |
| `operations` | array | One row per declared operation: `{ operation, operationId?, status, provability, subjects: [{ subject, status, judged, cases, proven, reason? }] }` |
| `coverage` | object | `operations`, `proven`, `partial`, `failed`, `notProvable`, `omitted`, `provabilityIndex`, `bySubject` |
| `budget` | object | `pairsJudged`, `quarantined`, `ambiguous`, `ambiguousShare`, `degraded` |
| `run` | object | The run manifest |
| `notes` | array of strings | What was not proven and why |
| `cannotJudge` | string | Present when `result` is `cannot-judge` |

One finding per cause: the same schema keyword broken on six operations through six subjects is one finding that says "seen on 6 operations". A finding's fingerprint does not change when the same cause shows on another operation, so `lockstep-baseline.json` can name it.

`trust` is for the integrator who does not own the API. GET only. The default is eight probes; `--limit` can lower or raise it, and every artifact names the probeable GETs not run. No accounts. Token from `LOCKSTEP_TOKEN` only, never written.

`audit` needs adapters. `lockstep adapt` writes one from an npm or PyPI install (or `--from-dir`), maps every operation by the route the SDK sends and adds the `clients[]` entry. The install goes to the git-ignored `.lockstep/sdks/`; in CI, `lockstep adapt --restore` reinstalls the recorded versions before `audit`. Review the mapping table in `.lockstep/adapt/`. The adapter file does not have to be named `sdk.py`.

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
