# Verification

HTTP is the oracle. Compile success is not conformance.

## Three commands

| Command | What it compares | Server |
| --- | --- | --- |
| `lockstep check` | Every operation called through each subject (the TypeScript, Python sync and async, and Go SDKs, the CLI, the MCP server), and what went over HTTP judged against the spec: the request, the answer, the attempts, the returned value | A local stand-in that answers from the spec, or a live `--base-url` (read-only unless `--allow-writes`) |
| `lockstep audit` | Published clients you already ship | Live `api.baseUrl` |
| `lockstep trust` | Response and auth-class drift vs live GET, plus registry surface lag and explicit coverage | Live `--base-url` or the spec server |

`check` is the customer conformance command. This page describes the engine it runs on since campaign 2 (`src/engine`). The engine before it is deleted; `check --legacy` exits 2 and says so.

## What `check` does

1. It reads the spec into a contract: the raw document for every schema decision, the model only to find operations, parameters and security. A GraphQL document exits 2 (REST judgments only). So does a spec with no operation, or with more omitted operations than `--max-omitted` allows (default 10%).
2. It picks the subjects. When `--kit <dir>`, the working directory, or the project's `generate.out` holds `surface-manifest.v2.json` (looked for in that order), that kit is checked as it is: what the project ships is what is judged. Otherwise, or with `--gen`, a kit is generated into scratch and removed afterwards. A kit that was generated from another revision of the spec is asked for each operation through the method that carries the same operationId, so a route the kit still calls by its old path fails the run instead of reading as "no binding". The subjects are `ts`, `python`, `python-async`, `go`, `cli` and `mcp`; `--subject` picks fewer. A control sender always runs first: it sends the request the spec describes, with no SDK in between.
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

With `--self-test` the object also has `selfTest` (below). With `--record`, when a finding fails the run, it also has `exported`: the tests written for those findings, each `{ kind, path, runWith }`.

## A finding, after the run

Every finding names a code. `lockstep explain <code>` prints what the code means, how to confirm it by hand, the usual causes, whether it can fail a run, and the fix. `lockstep explain` with no code lists every code.

A finding that came from a case carries `repro.command`: `lockstep replay <caseId> --subject <id>`. That command runs the one case again through the one subject and prints three things: the request the spec describes for the case's input, the request the subject sent, and the findings. The target is the local stand-in with the answer the case scripts, or with `--run <run dir>` the recording of that run. Nothing is sent to a live API. It exits 1 while the finding is there and 0 once it is gone. The case is found by its id: in `--cases <file>`, in the run directory, in `lockstep.cases.json` of the working directory, or in the cases the spec gives (cases are derived from the spec and a seed, so the same id names the same case).

`check --record <dir>` also writes one test per failing finding under `<dir>/exports`, a folder `generate` never writes to:

| Subject | File | How the SDK is driven |
| --- | --- | --- |
| TypeScript SDK of a kit | `<name>.test.ts` (vitest) | `ClientOptions.fetch` is a function in the test |
| Python SDK of a kit, sync or async | `test_<name>.py` (pytest) | `http_client` is an httpx client on `httpx.MockTransport` |
| Go SDK of a kit | `go_<name>/export_test.go` and a `go.mod` that points at the kit | `WithHTTPClient` gets a value with a `Do` method |
| Anything else (the CLI, the MCP server) | `<name>.curl.sh` | Not driven: the request the spec describes as a curl line, with the expectation and what was observed as comments |

A test starts no server and sends nothing. It gives the SDK the answer the case scripts, then asserts the request the spec describes (method, path, query, declared headers, body, number of requests) and the value that came back. It asserts what the case expects, not the wording of one finding, so it fails for as long as the SDK is wrong on that call and passes when it is right. There is no test in a language for a paged or streamed call, or for a Go call that takes query values; those get the curl file only.

`check --report <file.html>` writes the access report of the run: the scope (spec, target, policy, subjects), the requests sent and refused, the findings grouped by who is blamed with their evidence, what was not proven and why, and the cleanup of a live run. It is one static HTML file: no script, no image, no link, nothing loaded from anywhere, so it can be mailed or attached as it is.

## Forward compatibility: `check --evolve`

An API adds a field, or a value to an enum, long before every client is rebuilt. `--evolve` adds cases whose scripted answer is one step ahead of the spec: a field the spec does not have, a new enum value, an optional field left out, a union variant the spec does not list, an integer above 2^53. A subject that throws on such an answer gets `LS-DEC-FORWARD-COMPAT`; an integer that comes back changed gets `LS-DEC-VALUE-CHANGED`.

By default the forward-compat finding is advisory and the exit code does not change: an SDK that is strict about what it reads is a choice some teams make on purpose. `--evolve=gate` makes it fail the run. The cases exist on the stand-in only (a live API cannot be asked for a field it does not have), so `--evolve` with `--base-url`, `--emulate` or `--replay` exits 2.

## The self-test: `check --self-test`

A green run is only worth something if a wrong subject would have made it red. `--self-test` measures that. After the run it takes the first list, get, create, update and delete of up to five resources, and for each subject and each of those calls it plants known lies, one at a time, and judges the call again:

| Where | What is planted |
| --- | --- |
| The request | another path, another id in the path, a body field dropped, a number dropped, the body sent as a form, a list in the query joined into one value, the credential left out, the request sent twice, the request sent again after a 503 with no idempotency key |
| The answer | a required field renamed, a field with another type, a field set to null, a route that answers 404, a success status the spec does not declare |
| The returned value | another id, fewer rows, an empty object |

A lie is planted only on a call the subject really made and the judge proved with nothing planted: a request on the wire, a 2xx answer, a returned value. A subject that sends no request gets no lie, has no kill rate, and is printed as `NOT MEASURED`. A lie is caught when the judged call has a finding that fails the run on that operation and that comes from the subject's own call: a finding that names the subject, or, for a lie in the answer (which is blamed on the API), a finding whose evidence holds an exchange of that subject. A finding the control's exchange alone would raise does not count. The report gives the share caught per subject and per kind of lie, and names every lie that was missed. A lie that changes nothing when it is applied is an error in the list of lies; it is reported and not counted.

How the three places are planted. A lie in the answer is real: the subject makes the call again and receives the changed answer, and so does the control, which is how the engine knows the answer and not the subject is at fault. A lie in the returned value changes what the subject's host process handed back before the judge reads it. A lie in the request rewrites the request the subject really sent, after it was recorded; the answer the subject got is the one to its original request. So for the request and the returned value the subject's code does not run again: those two rows measure the judges on that subject's recorded traffic, not the subject.

What the number means. It measures the judges, on each subject's own traffic, and for lies in the answer the wiring to the subject. It does not show that a subject is correct: a kit that is wrong in a way none of the planted lies resembles still passes. Every lie that is missed is named in the report, every time. On the Harbor example no planted lie is missed.

Two things decide what can be caught in a returned value. A subject whose return value is known to hold the body it received (every surface of a Lockstep kit, the MCP server included) is compared field by field. A client whose mapping is not known (a published SDK with no declared mapping) is only checked for an empty result and for fewer rows than the pages held; a changed field there is held at medium confidence and does not fail a run.

`--self-test` never touches a live target: it runs on its own stand-in whatever the target of the run is.

## What `check` proves, and what it does not

It proves, per operation and subject, that a call made through the subject sent the request the spec describes for the input it was given, that the answer fit the spec, that the call was sent as often as it should be, and that the value handed back holds what the answer held. Each of those is one recorded exchange you can read.

It does not prove these, and the report says so where it applies:

1. A read-only run proves no write. On a live target without `--allow-writes`, every write operation is `not-provable: write-blocked`.
2. When a live API and the spec disagree, the engine blames `api` if the control saw the same answer. It cannot know which of the two the owner intends, so the finding names both fixes.
3. A subject whose returned value is not known to mirror the answer (a configured client with no declared mapping) is judged on empty results and dropped rows only. Fewer false findings, and less proven.
4. The self-test measures the judges on each subject's traffic, not the subject. A share of 100 percent does not mean the kit is right, and a request or result lie never passes through the subject's code.
5. Writing to a real staging API (`--allow-writes`) has been run against local servers only. It is not claimed for a customer environment until one has run it.
6. On a very large spec the engine and the kit generator are measured apart: the engine alone on the Stripe spec stays under 1 GB. A spec with 500 operations or more gets its kit from a child process, so the generator's memory leaves with it (measured 2026-11-26 on Stripe: the check process peaks at 1.6 GB, the generator child at 1.7 GB under a 1536 MB heap ceiling, the Go host build at 1.65 GB under its 1536 MiB soft limit with two backend workers; a full check ends in about a minute and its largest process stays near 1.7 GB).
7. A read-only run against a live API sees what a read shows. Of the eight drifts the bench plants on its Harbor script it reports five as failing: a field the spec does not declare is advisory (`LS-RES-FIELD-UNDECLARED`, the spec may simply be behind), an optional cursor that stops coming back breaks no rule of the spec, and a changed status of a write is never seen because no write is sent. Do not read a green read-only run as "no drift".
8. The kit's own guards are switched off for the subject under test, because the proxy's admission policy is what protects a live API: the MCP server runs with a result budget nothing reaches and with destructive tools enabled, and the CLI is passed `--yes`. What those guards do for a person is not judged here.
9. A deepObject array (`expand` on Stripe) has no single spelling in OpenAPI. `a[0]=x`, `a[]=x` and `a=x` are read as the same value, in a query and in a form body; the value is compared, the spelling is not. The same holds for the other spellings the document leaves open: a boolean written `True`, an array of objects in a form written without its index, an object sent as bracket-named multipart parts or as one JSON part, an empty object a subject leaves out of a multipart body. The value is judged; the spelling is shown once, as the advisory `LS-REQ-TEXT-SPELLING` (some servers refuse it: Stripe answers "Invalid boolean" for `True`). A value the wire lost, such as `[object Object]`, still fails the run.
12. A declared input the subject has no argument for (a Go params struct without the field) is shown as the advisory `LS-KIT-CONSTRUCT-DROPPED` with the host's words, not failed: the kit lowered the construct away, as `generate` reports for constructs kept with reduced fidelity.
10. An SDK error with no request on the wire fails the run (`LS-REQ-NOT-SENT`) only for an input the spec accepts. A CLI that exits with its usage code, or an MCP server that answers invalid arguments, is shown as advisory (`LS-REQ-INPUT-REFUSED`): the surface says itself that it does not take that input.
11. Flow steps expect two things only: a status an author wrote in a scenario (`LS-FLOW-STATUS`, fails the run) and a 404 or 410 on the read after the flow's own delete (`LS-FLOW-NOT-GONE`, advisory). "Reads back what was written" and "shows in the list" are not judged: a real API normalizes what it stores and pages its lists.

Other limits of the engine are in [limitations.md](limitations.md).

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
