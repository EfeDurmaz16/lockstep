# Verification

HTTP is the oracle. Compile success is not conformance.

## Three commands

| Command | What it compares | Server |
| --- | --- | --- |
| `lockstep check` | Fresh temporary SDK=HTTP scenarios, selected temporary CLI=SDK calls, selected direct temporary `mcp.ts` dispatch=SDK calls, runnable fences inside the temporary generated README examples block | Local reference server from the spec |
| `lockstep audit` | Published clients you already ship | Live `api.baseUrl` |
| `lockstep trust` | Response and auth-class drift vs live GET, plus registry surface lag and explicit coverage | Live `--base-url` or the spec server |

`check` is the customer conformance command. It regenerates temporary surfaces from the resolved spec; it does not read the files under `generate.out` or the existing lockfile. By default, claim 1 covers up to 20 proposed runnable scenarios. Claims 2 and 3 cover selected representative calls. They pass path arguments only, so they pick operations with no required query or header input. When a spec has no such operation (every read needs a query value), they fall back to the first read; the oracle's complaint about an input the generated SDK does take is then listed under `excused` and not counted, because check built that request, not the kit. A parameter the IR does not model stays a violation. Claim 4 runs every runnable fence inside the generated README examples block, normally TypeScript and Python. `mcp.ts` has no JSON-RPC transport or server entrypoint. The command names which sampled check failed and reports per-operation coverage (below); claims 2 to 4 stay sampled, and it is not a published-client audit.

## Coverage, not all or nothing

`check` runs on every operation the compiler modeled and says what it did not cover. Each operation the spec declares gets exactly one status, and the counts add up to the declared total.

| Status | Meaning |
| --- | --- |
| `proven` | A sampled scenario ran its success path: HTTP answered 2xx, generated TypeScript, Python and async Python each matched it, and the raw-spec oracle accepted the requests. An operation a scenario reached only on an error path (an expected 404, an unauthorized probe) is not proven; it stays eligible for the sweep, and if nothing reaches a success it is skipped with the cause `only an error path ran` |
| `swept` | No scenario reached it. One synthesized call through the generated TypeScript SDK matched HTTP and passed the oracle. Python is not run in the sweep |
| `failed` | A client disagreed with HTTP, or the oracle rejected a request the spec would not accept |
| `skipped` | Modeled and generated, not exercised. The cause is printed: an input the proposer could not synthesize, a streaming or GraphQL operation, a synthesized call the reference server answered with an error, a path the reference server could not route, or a reference-server answer that did not satisfy the response schema |

In the sweep, skip versus fail is decided from the HTTP side, never from the client's error text. When the reference server's own answer fails the response schema, the call proves nothing and the operation is skipped. When the answer is valid and the generated SDK threw, returned another shape, or dropped a field, the operation is failed.
| `omitted` | Declared by the spec, not modeled by the compiler. Never verified, never counted in the coverage percent |

The coverage percent is `(proven + swept) / declared`. Omitted operations are always listed. They fail the run only when the unwaived ones exceed `--max-omitted`, which takes a count (`3`) or a share of declared operations (`10%`, the default). `--max-omitted 0` is the old strict gate. Operations named in `overlay.waiveOmissions` are listed as waived and do not count against the threshold. `--no-sweep` turns the sweep off; unsampled operations are then reported as skipped.

A pass therefore means: the four sampled checks held on what was exercised, the oracle saw no violation, and omissions are within the threshold. It does not mean every declared operation was verified; the `Coverage` block and the summary line say how many were.

## The raw-spec oracle

The reference server is compiled from the same IR as the kit. If the parser drops a construct, the SDK does not send it and the server does not ask for it, so the two agree and prove nothing. Swagger 2 `formData` was the measured case: `login()` sent no credentials, `uploadAttachment(id)` sent no file, and `check` passed.

The oracle closes that loop. It reads the OpenAPI or Swagger document directly (`src/raw-oracle.ts` never imports the IR) and validates every request the reference server receives, from the HTTP harness and from every generated client:

| Rule | Violation kind |
| --- | --- |
| The path and method are declared. Literal segments are compared percent-decoded, so `/a%20b/1` matches `/a b/{id}` and `/users/1%3Aactivate` matches `/users/{id}:activate` | `route` |
| A credential the operation's `security` requires is present (API key header, query or cookie; `Authorization: Bearer` or `Basic`; any `Authorization` for OAuth 2 and OpenID Connect) | `auth` |
| Required query, header and cookie parameters are sent, and a required query value is not empty (`?account_id=`) unless the parameter sets `allowEmptyValue` | `parameter` |
| A required request body is sent. A body the document leaves optional counts as required when every declared encoding requires fields inside it (Adyen Checkout marks 1 of 24 bodies required; 22 of the rest require fields) | `body-missing` |
| The content type is one the operation declares | `content-type` |
| A JSON body parses | `body-malformed` |
| Required JSON fields (nested, through `allOf`, `oneOf`, `anyOf`; `readOnly` skipped; in OpenAPI 3.1 also a `required` list beside a `$ref`), required form fields, required multipart parts, and non-empty file parts are present. A JSON `null`, array or string where an object with required fields belongs misses all of them. A file part sent with no filename is not judged: check synthesizes a string for a binary field, so its own runs send one | `body-field` |
| A GET or HEAD carries no body the document does not declare | `body-unexpected` |

A violation fails the claim whose calls produced it and names the operation, the rule and who sent the request. The oracle checks presence, not values: it does not validate types, enums or formats, it does not check responses, and it stays silent on what it cannot judge (an unresolved `$ref`, mutual TLS, an unknown scheme type). It runs for OpenAPI 3.x and Swagger 2 documents. For a GraphQL source the report says the oracle did not run.

One known gap: the oracle accepts a path with or without the document's server prefix (`basePath`, the path of `servers[].url`), because the reference server serves the IR paths at its root and the generated clients are pointed there. A client that drops the prefix is therefore not caught by `check`; `audit` against the live API is where that shows.

## `check --json`

Schema tag `lockstep.check/v2`. Exit code 0 when `ok` is true, 1 otherwise.

| Field | Type | Meaning |
| --- | --- | --- |
| `schema` | `"lockstep.check/v2"` | Shape version |
| `ok` | boolean | All claims held, zero oracle violations, omissions within the threshold, and with `--require-oracle` the oracle ran |
| `result` | `"PASS"` or `"FAIL"` | Same verdict as text |
| `summary` | string | One line: proven (over `runnable of proposed` scenarios), swept, sampled, skipped, omitted, oracle |
| `coverage` | object | `declared`, `modeled`, `proven`, `swept`, `failed`, `skipped`, `omitted` (unwaived), `waived`, `percent`, `omittedPercent`, `threshold`, `withinThreshold`. `proven + swept + failed + skipped + omitted + waived = declared` |
| `claims` | array | `{ id: "1".."4", title, ok, detail }`, unchanged from the earlier shape |
| `oracle` | object | `status` (`pass`, `fail`, `unavailable`), `dialect` (`openapi`, `swagger`), `requests`, `operationsObserved`, `reason` when unavailable, `required: true` when `--require-oracle` was given, and `violations`: `{ operation, operationId?, kind, message, parameter?, phase, agents, count }`. `parameter` is `{ in, name }` on `parameter` violations. `phase` is `scenarios`, `sweep`, `cli and mcp` or `docs`. `excused`, when present, lists violations check provoked itself (same shape plus `reason`); they do not count |
| `operations` | array | One row per declared operation: `{ operation, operationId?, resource?, status, languages, oracle, causes, waived? }`. `status` is one of the five above. `oracle` is `pass`, `fail`, `not-observed` or `unavailable` |
| `omissions` | array | `{ path, method?, reason }` for every omitted operation, unchanged |
| `waived` | array of strings | Present only when the overlay waived omissions |

```json
{
  "schema": "lockstep.check/v2",
  "ok": false,
  "result": "FAIL",
  "coverage": { "declared": 7, "modeled": 7, "proven": 4, "swept": 1, "failed": 2, "skipped": 0, "omitted": 0, "waived": 0, "percent": 71.4, "omittedPercent": 0, "threshold": "10%", "withinThreshold": true },
  "oracle": {
    "status": "fail",
    "dialect": "swagger",
    "requests": 49,
    "operationsObserved": 7,
    "violations": [
      { "operation": "POST /login", "operationId": "login", "kind": "body-missing", "message": "no request body was sent; the spec requires one (application/x-www-form-urlencoded) with username, password", "phase": "scenarios", "agents": ["HTTP harness", "generated client"], "count": 4 }
    ]
  },
  "operations": [
    { "operation": "POST /login", "operationId": "login", "resource": "login", "status": "failed", "languages": ["typescript", "python", "python-async"], "oracle": "fail", "causes": ["oracle: no request body was sent; the spec requires one (application/x-www-form-urlencoded) with username, password"] }
  ]
}
```

`check --against <url>` probes every parameter-free GET and can use returned ids to seed GET-by-id calls. If the spec has no parameter-free GET, the oracle is not contacted and the result is inconclusive. If candidates exist but every probe returns no HTTP status, the command reports the oracle unreachable. Once any discovery probe returns a status, 404, 501, and individual transport errors are gaps. Temporary generated TypeScript, sync Python, and async Python clients must match the independent oracle on every covered operation. The generated reference server votes only on comparable parameter-free GETs; it abstains when auth prevents comparison or the two stores have different item counts. A reachable oracle with zero covered operations is inconclusive. Failed and inconclusive runs exit 1.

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
