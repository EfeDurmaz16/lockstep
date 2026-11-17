# adapt: map a published SDK by route, write its adapter

`lockstep adapt` answers "which of our SDKs is stale, and where?" for a team that
already has an OpenAPI file and hand-written SDKs. For each spec operation it
names the SDK method that sends that operation's verb and path, says how sure it
is and why, lists what the SDK does not cover, and writes an adapter that lets
`lockstep audit` run the SDK against an HTTP server with no hand edits.

```
lockstep adapt resend                        # npm and PyPI in one run
lockstep adapt npm:resend                    # one registry
lockstep adapt resend --language py          # same thing for PyPI
lockstep adapt --from-dir ./sdks/node        # a local checkout, TS or plain JS
lockstep adapt --from-dir ./sdks/python      # a local Python package or one file
lockstep audit --base-url http://127.0.0.1:4010
```

## What it cannot tell you

Read this first.

- **It reads source, not behavior.** A route built at run time from values the
  source does not show is listed as unread with its file and line. When such a
  method has a fitting name it is mapped *by name* and labeled `low`; nothing
  else is ever mapped by name.
- **A missing operation is "no method sends this route", not "the API lacks
  it".** On resend npm 6.38.1 the four `/audiences` operations are missing
  because `audiences.*` is an alias that sends `/segments`. The report names the
  method that drifted so you can decide which side is wrong.
- **TypeScript, JavaScript and Python only.** Go, PHP, Ruby and Java SDKs are
  read by `lockstep fleet` (call sites only, no adapter).
- **The adapter imports the SDK at audit time.** Mapping never imports or runs
  SDK code; npm installs run with lifecycle scripts off. Running `audit` does run
  the SDK, against the base URL you give it.
- **An SDK that cannot be pointed at another base URL cannot be audited.** The
  adapter says so in a note (`FileType.__init__ takes no base URL argument`).

## How a mapping is decided

1. The SDK is read with `src/routes`: every call site, its verb and path
   template, the method that holds it, and the parameters each path hole, the
   query and the body come from. Same-class delegation is followed
   (`batch.send` reaches `POST /emails/batch` through `create`), and so are path
   helpers (`buildPaginationUrl(base, options)`, `inbox_path(inbox_id)` in
   another file).
2. The client graph comes from the entry point: `this.emails = new Emails(this)`
   in a constructor, `this.audiences = this.segments` aliases, Python
   `self.notes = Notes(...)`, nested resource classes (`Automations.Runs`) and
   class-level aliases (`Attachments = Attachments`). Python classes are keyed by
   file and dotted name, so `InboxThreads.Emails` does not replace `Emails`.
3. An operation maps to the method that sends its verb and path.

| Confidence | When |
| --- | --- |
| high | The method sends the operation's verb and path, and its resource words agree with the path. |
| medium | The method sends the route, but another method sends it too and scores the same, the method is an alias of another property, or its resource words disagree with the path (`widgets.fetchAll` sending `GET /gadgets`). |
| low | Name only: the method's route could not be read and its name fits. Unverified. |

Every row carries its reasons (`sends GET /automations at dist/index.mjs:205`,
`through create`, `alias: audiences is segments under another name`). A method
whose route is known is never mapped by name to a different route, and a pair
whose resource words disagree with the path is never `high`.

## What it writes

| File | What |
| --- | --- |
| `adapters/<pkg>_<lang>.ts` or `.py` | A class with one method per operation. It builds the client from the SDK's entry point (`new Resend(token, { baseUrl })`, `Client(api_key=..., base_url=...)`, or module globals such as `resend.api_key`), passes path, query and body in the SDK's own argument shapes and key spelling, and unwraps `{data, error}` and `{data, headers, status}` envelopes, throwing on `error`. |
| `.lockstep/registry.json` | One entry per language, package and version. `audit` reads it before the package copy. |
| `.lockstep/adapt/<id>.md` and `.json` | The review table and the machine-readable report: coverage, every mapping with reasons, call sites, alternatives and the call plan. |
| `.lockstep/sdks/` | SDK installs. Git-ignored through `.lockstep/.gitignore`. |
| `lockstep.yaml` | The `clients:` entry for the adapter, added once and updated in place. |

An operation the adapter cannot plan a call for throws with the reason instead
of guessing. Re-run `adapt` instead of editing an adapter.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | At least one SDK was read and mapped (missing operations are findings, not failures). |
| 2 | No SDK could be read, or the arguments are wrong (`--language go`). |

## Measured

resend npm 6.38.1 against resend-openapi 1.5.1 (142 operations), graded against
wire truth: each method called against a localhost recorder, plus eight
hand-labeled source lines the recorder could not reach
(`experiments/adapt-v2/`).

| | v1 (names) | v2 (routes) |
| --- | ---: | ---: |
| Operations mapped | 107 | 138 |
| High-confidence rows that call a different route | 39 of 97 | 0 of 138 |
| Called missing although the SDK sends them | 35 | 0 |
| Truly missing (`/audiences`, the SDK sends `/segments`) | not reported | 4 |

resend PyPI 2.51.0: 137 of 142 mapped, all by route. Notes flat Python client:
7 of 7 (v1: 0 of 7). Notes plain JavaScript SDK: accepted (v1 refused it), and
`PATCH /notes/{id}` is reported missing with `updateNote sends PUT /notes/{id}`.
Harbor's TypeScript and Python clients: the generated adapters run against
`lockstep serve` and `audit` reports the same 3 findings over 13 scenarios as
the hand-written adapters.

Reproduce:

```
lockstep adapt npm:resend --spec openapi.yaml
node experiments/adapt-v2/grade.mjs .lockstep/adapt/resend-ts.json experiments/adapt-v2/resend-npm-6.38.1.truth.json
```
