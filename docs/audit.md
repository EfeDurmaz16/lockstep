# Audit: published clients against live HTTP

`lockstep audit` runs your scenarios twice: once as plain HTTP (the oracle), once through
each published client you configured. Every difference between the two is a candidate
finding. This page says which differences become findings, how severe they are, and how
much to trust each one.

## Why the audit normalizes

`check` compares generated clients with a reference server that it resets between
surfaces, so every value must match exactly. `audit` talks to a live API it does not
reset. HTTP and each client run the scenario separately, so:

- the server mints a new id for each POST (`email_8` for HTTP, `email_9` for the client),
- each write is stamped with its own time,
- rate-limit counters move between the two runs,
- published SDKs send headers the HTTP baseline does not (resend npm sets
  `Content-Type: application/json` on every GET).

Before this layer existed, the first audit of resend npm 6.38.1 gave 4 findings, 3 rated
high, all false. A second audit gave 8 findings: 2 real, 6 noise rated high. A buyer who
checks one false high stops reading.

## Normalization rules

Each rule is named, removes one kind of false positive, and must not hide a named true
positive. Every time a rule waives a difference, the audit records the rule, the step,
the client, the path, and both values. `normalization.md` in the audit folder lists every
application; `report.json` has them under `normalization.applications`.

| Rule | Removes | Never hides |
| --- | --- | --- |
| `header.bodiless-content-type` | A request Content-Type when neither side sent a body (resend sets it on GET). | Any request with a body: a missing or different Content-Type still fires. |
| `header.json-charset` | `application/json` against `application/json; charset=utf-8`. | Another media type, or a charset other than UTF-8. |
| `header.transport-noise` | User-Agent, Accept-Encoding, Content-Length, Host, Connection; an absent, JSON-equivalent or event-stream Accept; Date, Server, ETag and request-id response headers. | Accept of another media family (text/html), and every other request header HTTP sent, cookies included. |
| `volatile.minted-id` | On a POST, the id of the resource the POST made (the top-level `id`, `uuid` or `guid`, or a path the scenario captures from that step), when both ids have the same shape (type, prefix, character class). | Ids on reads, ids the request carried, a nulled, dropped, retyped or reshaped id (`email_8` against `order_9`), an id of 0, and every other id in a POST response: foreign keys (`author_id`) and ids in arrays or nested objects. |
| `volatile.write-timestamp` | A date-time under a time field name (`created_at`, `updatedAt`, `expires_at`) when the scenario wrote at or before the step, both sides use one format, and the two are no further apart than the run took plus 5 seconds. | Timestamps on scenarios with no earlier write, timestamps the request carried, any format change (ISO to epoch, `Z` to an offset), date-only values, date-times under other field names, and two times further apart than the run (a timezone shift that keeps `Z`, another day). |
| `volatile.request-id` | `request_id`, `trace_id`, `correlation_id` values in bodies. | A request id the client drops, nulls or retypes. |
| `volatile.rate-limit` | Rate-limit remaining, reset and used counters, and Retry-After, when the format matches. | A rate-limit header the client response lacks, a format change, and every limit header. |
| `ordering.query` | Different query parameter names in another order. | A missing, extra or changed parameter, repeated keys against a comma-joined value, and repeated values of one name in another order (`sort=name&sort=created_at`, medium). |
| `scenario.ignore` | Fields the scenario lists under `ignore:`. | Every other field. Each skipped difference is still recorded. |

Fixing a waived header no longer hides what comes after it. On main, a Content-Type
finding ended the step, so the response body was never compared.

## Cause lines

A cause line names the path and both sides:

```text
$.status renamed to $.state, value "draft" on both sides
$.email: HTTP <string, 15 chars>, client null
request path: HTTP /audiences/audience_1, client /segments/audience_1; client got 404
request query cursor: HTTP "2", client missing
```

Cause lines go to stdout, `FINDINGS.md`, `EXPLAIN.md`, `normalization.md` and
`report.json`, and from there into CI logs. So only values that cannot be personal data
print as they are: booleans, null, numbers under 9 digits, epoch times under a time field
name, and short tokens (ids, enum members, timestamps, UUIDs). Everything else prints as
its shape (`<string, 16 chars>`, `<number, 11 digits>`):

- long or free-text strings, emails, URLs and IPv4 addresses,
- 9 or more digits, in a row or with spaces, dashes, dots or parentheses between them
  (card, phone, SSN and account numbers),
- any value under a field name with a personal word in it: name, email, phone, address,
  city, zip, postal, ssn, dob, birthday, passport, iban, card, number, code, ip, url and
  a few more (`first_name`, `postalCode`, `card_number`).

A field whose name marks a credential, a field named in `redactExtraKeys`, a configured
header, and any value containing this run's token print `[REDACTED]`. There is no switch
to print more; add field names to `redactExtraKeys` to print less.

## Severity

Severity follows what goes wrong for your users, not the kind of check.

| Difference | Severity | Why |
| --- | --- | --- |
| Client returns null where the API returned a value | critical | Data loss on every read |
| Client calls another path and the call fails | critical | Users cannot do this at all |
| Client fails with 401, 403 or 404 where HTTP succeeds | critical | Call blocked |
| Different HTTP method | critical | Wrong operation |
| Client calls another host than HTTP did | critical | The configured base URL is not used |
| Client authenticates differently | critical | Calls are refused |
| Field dropped, renamed, retyped, or a different value | high | Data loss or wrong value |
| Different number of items, or pagination returns other rows | high | Rows lost or repeated |
| Query parameter dropped or changed | high | Wrong or incomplete data |
| Request body or its encoding differs, or the client sends no body where HTTP sent one | high | Wrong value written |
| Different request header (Content-Type with a body, Accept family, custom, dispatch) | high | Server parses or routes differently |
| Client calls another path that still answers | high | Works only while the alias lives |
| Client throws on another error, or hides an HTTP error | high | Users see the wrong outcome |
| Different status, both successful | medium | Branches on status go wrong |
| Repeated query values in another order | medium | Sort precedence can change |
| Different response header | medium | Retry or paging logic misreads |
| Credential sent to an endpoint that needs none | medium | Key reaches more places |
| Client adds a field | low | Cosmetic |
| Client unwraps an envelope | informational | Representation only |

## Confidence

Every finding has `confidence` (`high`, `medium`, `low`) and the reasons that set it.

- `high`: both requests were recorded on the wire, and no earlier write in the scenario
  could make HTTP and the client read different server state.
- `medium`: this step or an earlier one wrote, so HTTP and the client may hold different
  server state, or the client request comes from the client's own record instead of the
  wire.
- `low`: no client request was recorded (the request shown is the plan), or the harness
  could not run the client.

The CLI prints `(confidence medium)` or `(confidence low)` after the cause line.

## `--explain`

```bash
lockstep audit --config lockstep.yaml --out ./lockstep-audit --explain
```

prints, for each finding: the cause, where it is, both sides, why it has its severity,
its impact, its confidence reasons, other differences on the same step, and what was
waived on that step. Then every waived difference, grouped by rule. The same text is
written to `EXPLAIN.md` in the audit folder.

## Regression corpus

`test/fixtures/audit-corpus/` holds the cases that keep this honest:

- `cases.json`: for every rule, the false positive it removes and at least one true
  positive it must keep, built from the 2026-11-17 Resend traces and the Harbor lie
  classes. A test fails if a rule loses either side. `strictFires` records whether the
  strict compare on main flagged the removed case.
- `resend.yaml`, `resend-cold-start.yaml`, `resend-published-sdk.yaml` and
  `resend-6.38.1-wire.ts`: both Resend audits replayed end to end against the reference
  server, with a client that reproduces resend npm 6.38.1 on the wire. Expected: 0
  findings for the cold start, exactly the 2 `audiences` to `/segments` path findings
  for the published-SDK run.
- Harbor (`examples/harbor`): the lying published Python SDK must still report its 5
  findings, and 0 after the fix.

## Not compared

These are not waivers: no rule fires on them, so they are not counted per call.
`normalization.md` and `report.json` (`normalization.notCompared`) list them too.

- JSON object key order. Parsing a JSON body loses it; JSON objects are unordered
  (RFC 8259). Array order is always compared.
- Percent-encoding of query values: `%20` against `+` for the same value. Values are
  compared decoded.
- Request headers set by the HTTP stack (Accept-Encoding, Content-Length, Host,
  Connection), and framing response headers (Connection, Keep-Alive, Content-Length,
  Transfer-Encoding).
- Requests after the first one a client sends for a step (a token fetch, a retry).

## Limits

- The write-timestamp window is the wall-clock time from the first HTTP request to the
  end of that client's run. A replay or a direct `compare()` call has no measured run,
  so it uses 5 minutes.

- A POST that answers a top-level id is treated as a create: a POST search that answers
  `{"id": "search_1", "data": [...]}` has its search id waived by shape. The rows in
  `data` are compared by value.
- Other ids in a POST response (foreign keys, line items) are compared by value and
  reported at medium confidence: HTTP and the client each wrote, so a minted line-item
  id differs on every run. List such fields under `ignore:` in the scenario, or capture
  the id when a later step reads it.
- A missing request body is reported only when the client request was recorded on the
  wire and the wire saw no body length. A body the recorder could not decode is not a
  finding.
- Only the first request a client sends for a step is compared. An SDK that first fetches
  a token from another host is compared on that token request, and reported.
- A list read after a write in the same scenario sees the client's extra row. That is
  reported, at medium confidence, not waived.
- Normalization is audit only. `check` and the live oracle keep their strict compare.
