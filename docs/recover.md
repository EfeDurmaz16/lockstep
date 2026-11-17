# Recover: a draft OpenAPI spec when there is none

`lockstep record`, `lockstep import` and `lockstep recover` are for a team that
has an API, SDKs, maybe a Postman workspace and docs, but no OpenAPI file. They
turn what the team already has into one draft OpenAPI 3.1 document that
`lockstep generate` and `lockstep check` read unchanged.

The draft is a draft. Every operation, parameter, request body, response and
schema property carries `x-lockstep-source`: which evidence supports it, how
many samples were seen and how sure the guess is. A review report lists every
place two sources disagree and every guess worth a look, most important first.
The customer reviews the guesses; nothing is invented silently.

## What it cannot tell you

Read this first.

- **Traffic only recovers what was exercised.** An endpoint your tests never
  call, a field they never send, an error they never trigger is not in the
  draft from traffic. SDK source and docs add routes and field names that were
  never seen on the wire; those carry low or medium confidence and a note.
- **Required means "always seen", not "documented as required".** A response
  field present in every sample is marked required. A field your server always
  sends as `null` on the last page (`next_cursor`) is required and nullable,
  even when a hand-written spec calls it optional.
- **Enums close only on enough samples.** A string field becomes an enum when at
  least 6 values were seen, at least 2 per distinct value, at most 12 distinct
  values, and the field is not named like an id, a name, a tag or a label. A
  value the recording never saw will later read as drift. The review report
  lists every enum it closed, with the observed counts.
- **Without traffic, responses are unknown.** SDK source gives routes, query
  and body names. It does not give response shapes or the auth scheme. The
  review report says so (`not-observed`, `auth`).
- **It does not know which source is right when the wire cannot tell.** When
  Python sends `GET /user/history` and Node sends `POST /user/history` and
  nothing was recorded, both operations stay in the draft and a high review
  item names both call sites. One live request settles it.
- **Readable ids are only folded when the pattern is clear.** A login or a slug
  (`/v1/users/octocat`) matches no id shape. Three or more sibling paths that
  differ in one segment after a collection name and answer the same shape are
  folded into one route (`/v1/users/{user}`) at low confidence, with the values
  in a review item. Two siblings stay apart with a review item; siblings that
  differ in two segments (`/repos/octocat/hello-world`, `/repos/torvalds/linux`)
  are not folded at all.
- **An untested route is kept, not judged.** A route an SDK names but the tests
  never called stays in the draft at low confidence. It is left out only when
  the API answered it 404 or 405, or when another source names a route one
  letter or one plural away that the API answered and the first source does not.
- **Redaction is by name and by shape.** Values next to a credential name
  (password, pin, otp, cvc, token, session, csrf and more) and values shaped like
  a token (a bot token, a JWT, a vendor key) are removed wherever they appear. A
  secret under an innocent name that is never sent as a credential would
  survive; pass `--redact name`.
- **Docs are read from "VERB /path" text and curl samples** (the same reader as
  `lockstep fleet`). A docs site that renders with JavaScript is only partly
  seen from one URL. Pass a folder of saved pages or Markdown.

## The three ways in

```
# 1. You have integration tests: record them, then recover.
lockstep record --target https://api.example.com --env API_URL --out traffic.har -- npm test
lockstep recover --har traffic.har --sdk github:example/example-node --out recovered

# 2. You have a browser HAR export or a Postman collection.
lockstep import har session.har --out openapi.json
lockstep import postman "Example API.postman_collection.json" --out openapi.json

# 3. You have only SDKs and docs.
lockstep recover --sdk python=github:example/example-python --sdk node=npm:example \
  --docs https://example.com/docs/ --out recovered

# Then, in every case:
lockstep generate recovered/openapi.json
lockstep check recovered/openapi.json
```

All sources combine. `recover` takes any number of `--sdk`, `--har`,
`--postman` and `--docs`; more evidence raises confidence and surfaces more
conflicts.

## lockstep record

```
lockstep record --target <api-url> [--out traffic.har] [--port N] [--env NAME] [--redact name]... [--max-body bytes] [-- <test command>]
```

A local reverse proxy. It forwards every request to `--target` and writes each
exchange to a HAR 1.2 file. With a command after `--`, it starts the proxy,
runs the command with `NAME` (and always `LOCKSTEP_RECORD_URL`) set to the
proxy URL, stops when the command exits and exits with its code. Without a
command it records until Ctrl-C. Flags after `--` belong to the test command:
`-- pytest -h` runs pytest.

Each exchange is redacted once and appended to `<out>.journal.ndjson` as it
happens; the HAR is written once when recording stops, and the journal is
removed. If the run is killed, `lockstep recover --har <out>.journal.ndjson`
reads what was recorded. Bodies over `--max-body` (default 65536 bytes) are
forwarded but not stored, and the count is printed. A redirect back into the
API is rewritten to the proxy so the client stays recorded; the HAR keeps the
API's own `Location`. Responses that link to the API's own origin (a `next`
URL) are counted: a client that follows them bypasses the recorder.

Credentials never reach the file. Bodies are read by what they hold, not by the
content type they claim: JSON labeled as a form (`curl -d '{...}'`) or as
`text/plain` is redacted as JSON, and XML or plain text loses every value next
to a credential name. Before anything is stored:

| What | What is kept |
| --- | --- |
| `Authorization`, `Proxy-Authorization` | the scheme word: `Bearer [REDACTED]` |
| `Cookie`, `Set-Cookie` | cookie names: `session=[REDACTED]` |
| `X-Api-Key`, `Api-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Auth*`, `X-Session*`, `X-Csrf*`, `X-Xsrf*` | the header name |
| query parameters named `api_key`, `token`, `access_token`, `signature`, `client_secret`, `password` and similar whole names | the parameter name (`sort_key`, `page_token`, `keyword` keep their values) |
| JSON, form, multipart and XML fields named like `password`, `pwd`, `pass`, `pin`, `otp`, `cvc`, `secret`, `token`, `api_key`, `session`, `csrf`, and `card.number` | the field name and its JSON type; a whole object under such a name keeps its shape |
| a URL path segment shaped like a credential (`/bot123456:AAF.../getMe`, a JWT, `sk_live_...`) | `[REDACTED]`, read by `recover` as a `{token}` parameter with a high review item |
| any value above, wherever else it appears (a response that echoes it raw, JSON-escaped or percent-encoded; the password inside Basic auth) | nothing |
| names you pass with `--redact name` | the name |

The scheme word and the names are what inference needs to say "bearer auth"
or "API key in header X-Api-Key"; the values are what an attacker needs.

Exit: the test command's exit code, or 2 when nothing was recorded. If the
target is down, the proxy answers 502 and records nothing for that request.

## lockstep import

```
lockstep import har <file.har> [--out openapi.json] [--title text] [--base-url url] [--force]
lockstep import postman <collection.json> [--out openapi.json] [--title text] [--base-url url] [--force]
```

One recording or one collection to OpenAPI 3.1, with `x-lockstep-source` on
every element. Prints the document when `--out` is omitted. For the review
report, or to combine sources, use `recover`.

**HAR 1.2 (browser DevTools export, `lockstep record`).** Scripts,
styles, images, fonts, CORS preflights, beacons, incomplete requests and
other hosts than the API's are skipped. The API host is the one the docs name;
otherwise telemetry hosts (Sentry, Segment, Datadog RUM, Amplitude and others)
are set aside and the host with the most route shapes wins. When a second host
comes close, a high review item names both and `import` warns on stderr.
Base64 bodies are decoded, repeated
query keys become arrays, multipart file parts become binary fields.
Credentials are redacted on read with the table above, before inference sees
anything.

**Postman v2.1.** Folders are walked recursively, `{{baseUrl}}` and other
variables resolve from collection and folder variables, `:id` and whole-segment `{{id}}`
become path parameters, collection and folder auth is inherited unless a
request or folder overrides it (`noauth` included), saved examples type the
responses (error examples too), and disabled query parameters stay as
optional parameters. The saved request counts as evidence of its own, so its
query parameters and body are kept even when every saved example sent fewer.
Variable values that look like secrets are never written, and a secret-named
variable inside a path segment (`bot{{botToken}}`) makes that segment a
parameter (`/{botToken}/getMe`).

A path segment becomes a parameter when a source states the template (Postman
`:id`), when it looks like an id (UUID, `cus_123`, long numbers, hashes), or
when the same value appears as an `id` in a response body. Version and date
prefixes (`/v1`, `/2024-01-01`) stay static.

Refuses to overwrite a file it did not write, unless `--force`.

## lockstep recover

```
lockstep recover [--sdk <path|npm:pkg|pypi:pkg|github:org/repo>]... [--har traffic.har]...
                 [--postman collection.json]... [--docs url|dir|file]...
                 [--out dir] [--title text] [--base-url url] [--redact name]... [--force] [--json]
```

`--sdk` accepts anything `lockstep routes` reads; prefix it with a label to
name it in provenance: `--sdk python=github:jotform/jotform-api-python`.

### How sources are merged

1. **An operation exists when any source names it**, keyed by verb and path
   shape. SDK call sites, docs, Postman requests and recorded exchanges all
   count.
2. **The wire picks the base path when it is clear.** When 80% of recorded
   paths share one version prefix, or none has one, every SDK's routes are
   aligned to it. Mixed traffic decides nothing and no source is rewritten.
3. **Traffic settles disputes it can see, and only those.** A route is left
   out of the draft, with a high review item naming the call site, when the
   API answered it only 404 or 405 next to a near twin it answered with 2xx, or
   when it was never requested, another source names the answered twin, the
   sources that name it do not, and the two differ by a plural or one letter
   (`POST /v1/shipment` in Python against `POST /v1/shipments` in TypeScript and
   on the wire). Any other near miss stays in the draft at low confidence with
   a medium review item, or low when one source names both routes
   (`/v1/user` and `/v1/users`).
4. **Disputes traffic cannot see keep both sides.** Two SDKs with different
   verbs, prefixes or parameter names: both stay in the draft, the review item
   lists both call sites.
5. **Query parameters** are every name seen on an accepted request, credentials
   excluded. A parameter is required only on proof: every accepted request
   sent it and the API refused one that did not.
6. **Request bodies** are inferred from the JSON or form bodies of accepted
   requests. A rejected request may be invalid on purpose, so it shapes
   nothing. Body names an SDK sends that the wire never showed become optional
   fields with a low-confidence note. Form values are strings on the wire and
   are typed like query values.
7. **Responses** are inferred from every observed body per status: a property
   is required when every sample had it, nullable when `null` was seen beside a
   type, typeless when only `null` was seen, `number` when integers and
   decimals mix, `anyOf` for other mixes (and a `type-conflict` review item),
   a map when the keys look like ids, and a `format` (`date-time`, `date`,
   `email`, `uri`, `uuid`) only when every value matched it.
8. **Entities.** Objects with the same property names in different responses
   become one named component (`Customer`, `Order`), so the generated SDK has
   one type, not one per endpoint.
9. **Auth.** The scheme most requests used is the default security scheme
   (bearer, basic, or an API key in a header, query or cookie). Operations that
   answered 2xx without credentials are public (`security: []`).
10. **Names.** SDK method names first (`HarborClient.getCustomer` becomes
    `getCustomer`), then Postman item titles, then a verb plus resource guess.

### Provenance

```json
"x-lockstep-source": {
  "sources": ["sdk:typescript", "sdk:python", "har:traffic.har"],
  "samples": 6,
  "confidence": "high",
  "note": "3 successful response(s) observed, called by typescript and python",
  "evidence": ["sdk.ts:38", "sdk.py:50", "traffic.har#8", "traffic.har#9", "traffic.har#10"]
}
```

`samples` counts exchanges, call sites and documented mentions for an
operation, and observed values for a property. `confidence` is `high` from 5
samples, `medium` from 2, `low` from 1. A field named by an SDK or docs but
never seen on the wire is `low` with a note saying so. A closed enum also
carries `observedValues` with the count of each value. `generate` and `check`
do not need the extension; strip it before publishing if you like.

### Output

`--out` (default `lockstep-recover/`) gets three files:

- `openapi.json`: the draft. Ready for `lockstep generate` and `lockstep check`.
- `review.md`: sources, review items (most important first), and one row per
  operation with its confidence and why.
- `recover.json`: the same as machine-readable JSON (`lockstep.recover/v1`).
  `--json` prints it.

Review item kinds: `verb-mismatch`, `prefix-mismatch`, `path-mismatch`,
`param-mismatch`, `encoding-mismatch`, `type-conflict`, `not-observed`,
`excluded`, `auth`, `enum-closed`, `base-url`, `untyped-response`, `redacted`
(a credential sat where a name belongs: a path segment, or a property named
`[REDACTED]`), `folded`.

Rerunning on the same inputs writes the same bytes. `recover` refuses to
overwrite an `openapi.json` it did not write, unless `--force`.

Exit: 0 draft written, 2 nothing could be recovered or bad input.

## Worked example: Harbor

Harbor (`examples/harbor`) has a spec, so the draft can be graded against it.
The spec is used only for grading.

```
lockstep record --target http://127.0.0.1:8788 --env HARBOR_BASE_URL --out traffic.har \
  -- node examples/harbor/customer-tests.mjs
lockstep recover --har traffic.har \
  --sdk typescript=examples/harbor/clients/typescript \
  --sdk python=examples/harbor/clients/python --title Harbor --out recovered
lockstep generate recovered/openapi.json --out kit
lockstep check recovered/openapi.json
lockstep diff examples/harbor/openapi.yaml recovered/openapi.json
```

Result: 12 of 12 operations with the original operation ids, bearer auth with
`/v1/health` public, the Python client's `POST /v1/shipment` typo left out and
reported as R1, `Order.status` closed to its four observed values. `check`
passes. `check --against` the live Harbor server gives the same verdict for the
draft as for the original spec. `diff` against the original shows what the
tests never exercised (the `email` field of a customer update) and what the
wire says more strictly than the spec (`Customer.phone` and
`OrderPage.next_cursor` are always sent, so they are required and nullable).

## Worked example: Jotform, public sources only

Jotform publishes ten SDKs and a docs page, and no spec.

```
lockstep recover --sdk python=github:jotform/jotform-api-python \
  --sdk node=github:jotform/jotform-api-nodejs \
  --docs https://api.jotform.com/docs/ --title Jotform --out jotform
```

The draft has every route of both SDKs (47 and 49 route shapes), the labels
API that only the docs name (8 operations at low confidence), and
`x-lockstep-source` on all 296 elements. The review lists `/user/history`
(GET in Python and docs, POST in Node), the lone `/v1/user/logout`, three
parameter-name disagreements, and that auth and all response shapes are
unknown until traffic is recorded.
