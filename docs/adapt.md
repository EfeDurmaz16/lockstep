# adapt: map a published SDK by route, write its adapter

`lockstep adapt` answers "which of our SDKs is stale, and where?" for a team that
already has an OpenAPI file and hand-written SDKs. For each spec operation it
names the SDK method that sends that operation's verb and path, says how sure it
is and why, lists what the SDK does not cover, and writes an adapter that lets
`lockstep audit` run the SDK against an HTTP server with no hand edits.

```
lockstep adapt resend                        # npm and PyPI in one run
lockstep adapt npm:resend                    # one registry
lockstep adapt resend@6.38.1                 # an exact version (pypi:resend==2.51.0 for pip)
lockstep adapt resend --language py          # same thing for PyPI
lockstep adapt --from-dir ./sdks/node        # a local checkout, TS or plain JS
lockstep adapt --from-dir ./sdks/python      # a local Python package or one file
lockstep adapt --restore                     # reinstall the recorded versions (CI)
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
- **Missing needs a proof.** An operation with no route is listed as missing
  only when the reader proves the absence: the package is judged, the part of
  it that would hold the operation is fully read, no string literal anywhere in
  the package names its path segments (other than the path of a request read
  for another route), and the answer key the package ships, if any, omits it. Every other operation with no route is *not confirmed absent*
  (`unproven` in the JSON), never missing. A route the SDK sends with another
  verb (its path literal names the operation) is one of these.
- **An SDK the reader does not judge is called unreadable, never missing.** The
  judgment is the reader's, on the whole package, not a ratio inside the client
  class adapt picked: a client whose own methods all read can sit in a package
  whose other modules send requests nobody read (stripe on PyPI). When fewer
  than 80% of the package's request sites were read and no answer key it ships
  was read at 90% (jikanpy builds every URL in `utils` and sends through `_get`
  and `_request`), the report says "could not read this SDK, not judged:
  <reason>", lists the rest as *unknown*, and adapt exits 2 (cannot judge).
  Methods that reach a send through helpers are unread, so the name fallback can
  still map them, `low`.
- **Some body keys may be sent as given.** When the SDK reshapes a value
  through code the reader cannot follow (resend's `renameFields(step.config,
  TABLE)`), the row says which keys and is `medium`: audit could then report a
  field the SDK did send under another key as dropped.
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
2. The client graph starts at the class the package entry exports (`OpenAI`,
   `WhopClient`, `Jikan`) and follows what hand-written and generated SDKs emit:
   `this.emails = new Emails(this)` in a constructor, Stainless class fields
   (`completions = new API.Completions(this)` through a namespace import), Fern
   lazy getters compiled to ES2017 (`(_a = this._users) !== null && ... :
   (this._users = new UsersClient(o))`), `this.audiences = this.segments`
   aliases, Python `self.notes = Notes(...)`, `@cached_property` resources,
   nested resource classes (`Automations.Runs`) and class-level aliases. Classes
   are keyed by file and resolved through imports, so two classes named
   `Completions` (openai) or `FeesClient` (Fern) stay apart. Private methods are
   followed too (Fern's `retrieve` only calls `this.__retrieve`).
3. An operation maps to the method that sends its verb and path. A name stands
   in only for a method whose route could not be read, only when its leaf verb
   does not contradict the operation (`orders.get` is never `DELETE`), and only
   for one operation per method. When no client graph can be read but the
   package ships type declarations, the declared names are matched the v1 way,
   every row `low`.

| Confidence | When |
| --- | --- |
| high | The method sends the operation's verb and path, every resource word of the method is in the path, and the path's last segment is named by the method. |
| medium | The method sends the route, but another method sends it too and scores the same; the method is an alias; it names a resource the path lacks (`emails.attachments.list` sending `GET /emails`); the path ends in a word the method does not say (`emails.get` sending `GET /emails/{id}/attachments`); or part of its body is sent as given. |
| low | Name only: the method's route could not be read and its name fits. Unverified, and not counted as mapped. |

Every row carries its reasons (`sends GET /automations at dist/index.mjs:205`,
`through create`, `alias: audiences is segments under another name`). A method
whose route is known is never mapped by name to a different route, and a pair
whose resource words disagree with the path is never `high`; one shared word is
not agreement.

A missing operation names a drift only when the SDK plausibly meant it: the
same path with another verb (`updateNote sends PUT` where the spec says
`PATCH`), or a path one static segment off with the same verb and a fitting name
(`createShipment sends POST /v1/shipment`). A method that already serves another
operation by route is never offered as drift, and a missing row without drift
has no call in the adapter.

## What it writes

| File | What |
| --- | --- |
| `adapters/<pkg>_<lang>.ts` or `.py` | A class with one method per operation. It builds the client from the SDK's entry point (`new Resend(token, { baseUrl })`, `Client(api_key=..., base_url=...)`, or module globals such as `resend.api_key`), passes path, query and body in the SDK's own argument shapes and key spelling (nested keys and array elements included: `attachments[].content_type` becomes `contentType`), and unwraps `{data, error}` and `{data, headers, status}` envelopes, throwing on `error`. A Python keyword filled from the body is passed only when the caller gave that field. |
| `.lockstep/registry.json` | One entry per language, package and version. `audit` and `trust` read it together with the package copy; the project's entry wins for the same key. |
| `.lockstep/adapt/<id>.md` and `.json` | The review table and the machine-readable report: coverage (missing with a proof, not confirmed absent), the reader's judgment, every mapping with reasons, call sites, alternatives and the call plan. |
| `.lockstep/sdks/` | SDK installs. Git-ignored through `.lockstep/.gitignore`. Restored with `lockstep adapt --restore`. |
| `lockstep.yaml` | The `clients:` entry for the adapter, added once and updated in place. Other entries and their comments are left as they are. It records the exact version and `source: { ecosystem, install }`; a PyPI install also gets `provenance.installedFrom: pypi`, so audit binds it to the registry entry for that version. |

An operation the adapter cannot plan a call for throws with the reason instead
of guessing; a Python call that would leave a required parameter unfilled is
left unplanned. Re-run `adapt` instead of editing an adapter.

## --sandbox

`--sandbox <dir>` installs into a folder you name instead of
`.lockstep/sdks/<ecosystem>/<pkg>`. Lockstep only removes what it wrote: the
folder is used when it is empty or carries the `.lockstep-sandbox.json` marker
from an earlier run, and then only the entries that marker lists are replaced.
A folder with anything else in it is refused with exit 2 and left untouched.

## In CI

The adapters, the registry and `lockstep.yaml` are committed; the installs are
not. Reinstall the recorded versions before audit, so CI runs the reviewed
mapping against the reviewed release and not whatever is latest:

```yaml
- run: npx lockstep adapt --restore
- run: npx lockstep audit --base-url "$API_BASE_URL"
```

`--restore` reads every client with a `source` entry, installs exactly its
version into its folder and fails when the registry installs another one. A
generated adapter whose install is missing throws `run lockstep adapt
--restore` instead of a bare module-not-found error.

An operation the adapter cannot plan a call for throws with the reason instead
of guessing. Re-run `adapt` instead of editing an adapter.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Every requested SDK was read, judged and mapped (missing operations are findings, not failures). A bare name that is on only one registry still counts. |
| 1 | At least one SDK was mapped, but another failed (an install error, no client). |
| 2 | Cannot judge: the reader did not judge an SDK it mapped (`not judged: <reason>`, nothing called missing), no SDK could be mapped, the arguments are wrong (`--language go`, `--import` without `--exports`), or `--sandbox` names a folder lockstep did not write. |

## Measured

resend npm 6.38.1 against resend-openapi 1.5.1 (142 operations), graded against
wire truth: each method called against a localhost recorder, plus eight
hand-labeled source lines the recorder could not reach
(`experiments/adapt-v2/`).

| | v1 (names) | v2 (routes) |
| --- | ---: | ---: |
| Operations mapped | 107 | 138 |
| High-confidence rows that call a different route | 39 of 97 | 0 of 136 |
| Called missing although the SDK sends them | 35 | 0 |
| Truly missing (`/audiences`, the SDK sends `/segments`) | not reported | 4 |

Of the 138, 136 are high and 2 are medium because part of their body goes
through code the reader does not follow. Calling every generated resend npm
method against a local recorder (`test/adapt-v2-review.test.ts`): 138 of 138
send the operation's verb and path, and renamed body fields arrive under their
wire names.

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
