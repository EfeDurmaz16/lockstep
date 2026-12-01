# Fleet drift: SDK by SDK by docs, no spec needed

`lockstep routes` and `lockstep fleet` are for a team that has several
hand-written SDKs, public docs, and no OpenAPI file. They answer three
questions from source alone:

1. Which HTTP routes does each SDK actually call?
2. Where do the SDKs and the docs disagree?
3. Which SDK is behind, in code and in releases?

Nothing is installed, imported or executed. Sources are read as text.

## What it cannot tell you

Read this first.

- **It does not know which side is right.** When Python sends `GET /user/history`
  and Node sends `POST /user/history`, the report shows both call sites. One live
  request settles it. The report tells you where to look.
- **It reads call sites, not behavior.** A route built at run time from a value
  the source does not show is listed as *unparsed* with its file and line. It is
  never guessed, and it is not in the matrix. A column with unparsed sites can
  show a route as missing that the SDK does call; the report says so.
- **Every supported language is parsed; the old tokenizer still runs next to
  five of them.** TypeScript and JavaScript are read by the TypeScript compiler,
  Python, Go, Java, PHP, Ruby and C# by tree-sitter (table below). The old
  tokenizer (Go, PHP, Ruby, Java) and the old `python3` reader still read next to
  their frontends, and their facts are merged, because the frontends alone still
  miss requests the old readers read on some SDKs. Other languages are not read:
  such a source is not judged (`unsupported-language`).
- **The reader knows some vendors' call styles and not others.** An SDK whose
  style it does not know is not judged, with the reason, and left out of the
  comparison (see the measured table below). It is never judged on the few
  calls that happen to look familiar.
- **Docs are read from "VERB /path" text and curl samples.** A docs site that
  renders its content with JavaScript, or spreads it over many pages, is only
  partly seen from one URL. Pass a folder of saved pages or Markdown instead.
  A route mentioned in the middle of a sentence (a changelog line) is weaker
  evidence than a sample, heading or table row, and its findings are low.
  Credentials in samples (Authorization headers, basic auth, key and token
  query values) are replaced with `REDACTED` before anything is written.
- **Parameter names are compared only when both lists were read completely.** A
  spread, a computed key or a map filled in a loop marks the list as open and
  takes that SDK out of the comparison for that route.
- **Release lag is measured between the SDKs in the run,** not against the API's
  own change history, which the tool cannot see.

## lockstep routes

```
lockstep routes <path|npm:pkg|pypi:pkg|github:org/repo> [--language ts,py,go,php,rb,java,cs] [--json] [--out routes.json]
```

| Source | What is read |
| --- | --- |
| `./sdk` or `./sdk/client.py` | the folder or file in place |
| `npm:resend@6.9.2` | the published tarball from registry.npmjs.org |
| `pypi:jotform` | the sdist (or wheel) from files.pythonhosted.org |
| `github:org/repo#branch` | a shallow clone of a public repository |

Tests, examples, vendored dependencies, `.d.ts` files and build output next to
real source are skipped. A folder below the top level whose name an API may also
give a resource (`tests`, `samples`, `docs` and the like) is read after all when
the package's own code imports a module in it: a generated client keeps its
`tests` resource in such a folder. A bundle shipped as `.mjs` and `.cjs` is read
once. A Go repository with a `v2/` module is read at its newest major only.

For each call site: verb, path template, query and body parameter names, the
file and line, the SDK method that makes the call, and the transport it calls.

How each language is read (`src/read`, the same reader `lockstep read` and
`adapt` use):

| Language | Reader | What is followed |
| --- | --- | --- |
| TypeScript, JavaScript | TypeScript compiler frontend, then the value evaluator | the path and verb through locals, constants, enums, default parameters, options objects, callbacks, helpers in other modules and fields set in a constructor, up to a reviewed sink row: `fetch`, axios, got, ky, superagent, undici, `node:http(s)`, the request package, and the Stainless, Speakeasy and stripe-node runtimes. The client graph from the package's exports names the public method of each request |
| Python | tree-sitter frontend and the evaluator; the old `ast` reader under `python3 -I` still runs next to it | requests, httpx and httpx2, aiohttp, urllib3, urllib.request and the SDK runtime rows (Stainless, Speakeasy, Fern, openapi-generator, AutoRest, stripe); f-strings, `+`, `%` and `.format`. Without `python3`, or when the old reader stops at its 45 s timeout, the frontend reads Python alone and the note says so (`adapt` still needs `python3` to map a Python SDK) |
| Go | tree-sitter frontend and the evaluator; the old tokenizer still runs next to it | net/http, go-retryablehttp, resty and the generator runtimes; `fmt.Sprintf`, `url.Parse` and `JoinPath`, an interface with one implementer |
| Java | tree-sitter frontend and the evaluator; the old tokenizer still runs next to it | openapi-generator and swagger-codegen `buildCall`, Spring RestTemplate, Apache HttpClient 4 and 5, OkHttp and `java.net.http` builders, Unirest; Retrofit, Feign and Refit-style annotations (the `annotation-route` table rule); `+`, `String.format`, `MessageFormat`, `StringBuilder`, switch and if chains on the verb |
| PHP | tree-sitter frontend and the evaluator; the old tokenizer still runs next to it | Guzzle, PSR-18, Symfony HttpClient, cURL handles and options arrays, and the Fern, openapi-generator, swagger-codegen and Speakeasy runtimes; `"{$var}"`, `.`, `sprintf`, `str_replace` and `strtr` |
| Ruby | tree-sitter frontend and the evaluator; the old tokenizer still runs next to it | Net::HTTP, Faraday, HTTParty, RestClient, Excon, HTTP.rb, OAuth2 and the openapi-generator, swagger-codegen and Speakeasy runtimes; `"#{x}"`, `+`, `format`, heredocs, `case`/`when` on the verb |
| C# | tree-sitter frontend and the evaluator (no old reader) | HttpClient `SendAsync` and the verb helpers, `System.Net.Http.Json`, RestSharp, `WebRequest`, and the openapi-generator and swagger-codegen runtimes; `$"..."`, `string.Format`, `UriBuilder`, switch on the verb |

Python, Go, Java, PHP and Ruby keep the old readers next to the frontend until
the frontend reads every request they read on the pinned SDKs (DECISIONS.md,
2026-11-22 and 2026-11-25); the facts of both are merged and counted once. Two more producers read any language:

- **Dialect packs** for generated SDKs. When the source's generator is
  detected (Speakeasy, Fern, Stainless, Castiron, openapi-generator,
  swagger-codegen, Kiota, Hey API, ogen, go-swagger, oapi-codegen, AutoRest,
  Stone), its pack reads the generator's request idiom. The answer key the
  generator ships with the SDK (an embedded spec, an endpoint table, a method
  reference, a `.stats.yml` count) is read too.
- **Route tables**: rows such as `"POST /orgs/{org}"`, `{ method, path }`
  records, `OperationData{HTTPMethod, Path}` and MCP tool records, five or more
  in one file (one is enough where the keys can name nothing but a route, such
  as `PathPattern` or `httpPath`).

### What counts as a call site

The frontends (every supported language) count a request only at a
sink row: a reviewed statement about one function that sends HTTP (`axios.get`
sends GET, `http.NewRequest(method, url, body)` takes its verb and URL from
those arguments). The evaluator follows the verb and the path from the public
method down to that call, through every helper in between. A call it cannot
bind, or a value it cannot read, is an unread site with the reason.

The old tokenizer and the `python3` reader (next to the Python, Go, Java, PHP
and Ruby frontends) follow one rule set (`src/routes/finalize.ts`):

- The call has a verb: a literal at the call (`"GET"`, `method: "POST"`,
  `http.MethodGet`, `:patch`) or a callee that is exactly a verb (`get`,
  `delete`). A verb taken from the words of a longer name (`postForm`,
  `executeGetRequest`) is a name guess (see below).
- One argument reduces to a path template. A path with a leading slash or a host
  is taken as is. A path without one (`user/forms`) is taken only when the callee
  reads like a transport, so `params.put("offset", x)` and `cache.get("a/b")` are
  never routes.
- A call whose path argument is just a parameter of the enclosing function is a
  pass-through wrapper. It is not a call site; the calls into it are.
- A call to a function that produced routes elsewhere, whose path could not be
  read, is listed under unparsed with the reason. So is a call that says it is
  HTTP by itself (a verb literal, a request-named callee, a verb on a transport
  receiver, a request object handed to `transporter->request($payload)`), even
  when that transport never produced a route.
- Never a route: a bare verb on a data receiver (`request_options.get("api_key")`,
  `apiCache.get(...)`, `kwargs.get(...)`; receiver words are matched whole), a
  one-segment relative path on a bare verb unless the same transport reached a
  full path elsewhere, and server route registration (`app.get("/health", handler)`).

Whether a source is judged is one rule, the reader's (`src/read/judge.ts`), the
same for `routes`, `fleet`, `adapt` and `read`:

- **Judged** when at least 80% of the sites that look like requests were read
  (graph share: read sites over read sites, unread sites and path literals that
  no read request accounts for), or when the answer key the source ships (an
  embedded spec, an endpoint table) is read at 90% or more. For TypeScript and
  JavaScript, once the client graph reaches a request, the read sites are the
  requests a public method reaches; a request only an example or an unused
  helper sends stays in the list and is named in a note.
- Otherwise **not judged**, with a typed reason: `graphql`, `generic-client`
  (it takes raw URLs), `dynamic-dispatch`, `binary-distribution` (compiled
  artifacts only), `no-source-in-repo`, `build-time-generated`,
  `unsupported-language`, `call-style-unread`, `no-http-sites`, `timeout` or
  `reader-failed`. A source with nothing read never ends without a reason. Not
  judged is cannot judge: nothing is claimed about the source, `read` and
  `adapt` exit 2 for it, and `fleet` cannot say "no drift" while it is in the
  run.
- A verb or path guessed from the words of a name is kept and marked, counted as
  an unread site, and never a call site, a match or a finding.

`routes` prints the judgment instead of a confidence percentage:
`Judged: 412 of 430 sites read.` or `Not judged (call-style-unread): ...`. The
`confidence.level` of the JSON is `high` when judged with 95% or more read,
`medium` when judged below that, `low` when not judged; there is no method ratio.

Measured on public SDKs (2026-11-17, `lockstep routes <source> --json`), with
the two-part confidence (read ratio and public-method ratio) that the judgment
above replaced; kept for the record of what each call style reads. The second
vendor per language is the honest number; the reader was not tuned for the low
ones.

| Source | Call sites | Unparsed | Read ratio | Methods reached | Level |
| --- | --- | --- | --- | --- | --- |
| `npm:resend@6.9.2` | 72 | 2 | 97% | 68 of 75 | high |
| `npm:openai` (Stainless) | 389 | 15 | 96% | 399 of 653 | high |
| `npm:@anthropic-ai/sdk` (Stainless) | 326 | 16 | 95% | 340 of 513 | high |
| `github:resend/resend-go` | 111 | 8 | 93% | 260 of 292 | medium |
| `github:resend/resend-java` | 178 | 7 | 96% | 139 of 417 | low |
| `github:resend/resend-ruby` | 82 | 54 | 60% | 132 of 156 | low |
| `pypi:resend` | 162 | 114 | 59% | 280 of 295 | low |
| `npm:loops` | 39 | 33 | 54% | 72 of 72 | low |
| `pypi:stripe` | 1967 | 1501 | 57% | 76% | low |
| `github:resend/resend-php` | 0 | 139 | 0% | 141 of 176 | low |
| `github:mailgun/mailgun-go` | 0 | 50 | 0% | 50 of 232 | low |
| `npm:lob` | 0 | 43 | 0% | 43 of 43 | low |
| `npm:twilio` | 0 | 3585 | 0% | 1604 of 5025 | low |
| `github:sendgrid/sendgrid-python` | 0 | 1 | 0% | 1 of 52 | low |

What the low ones use: resend-ruby and pypi:resend build list paths through a
pagination helper (`build_paginated_path("api-keys", params)`); npm:loops sends
GETs through `_makeQuery({ path })` with the verb defaulted inside the
transport; resend-php hands `Payload::list('emails')` objects to the
transporter; mailgun-go builds `newHTTPRequest(generateApiUrl(...))` objects;
pypi:stripe and npm:twilio compute paths from class URLs; sendgrid-python chains
attribute access (`sg.client.mail.send.post()`); resend-java declares many
public builder methods, which lowers its method ratio while its read ratio is
high.

Exit codes: 0 when call sites were found (a source that is not judged says so
in its basis line), 2 when none were or the source could not be read.

### routes JSON (`lockstep.routes/v1`)

```jsonc
{
  "schema": "lockstep.routes/v1",
  "source": "github:jotform/jotform-api-nodejs",
  "label": "jotform",
  "languages": ["ts"],
  "filesScanned": 20,
  "package": { "registry": "npm", "name": "jotform", "declaredVersion": "1.0.1", "manifest": "package.json" },
  "lastCommit": "2025-12-15T11:38:30+03:00",       // only for git checkouts
  "callSites": [
    {
      "verb": "POST",
      "path": "/user/history",                      // named template
      "shape": "POST /user/history",                // holes anonymized; the join key
      "pathParams": [],
      "query": [],
      "body": ["action", "date", "sortBy", "startDate", "endDate"],
      "paramsEvidence": "type",                     // literal | type | helper | scope | none
      "paramsOpen": false,                          // true: the lists may be incomplete
      "encoding": "form",                           // optional: form | json | multipart
      "file": "lib/user.ts",
      "line": 137,
      "method": "User.getHistory",
      "callee": "client.postForm",
      "confidence": "high",                         // high | medium | low
      "language": "ts"
    }
  ],
  "operations": [{ "verb": "POST", "path": "/user/history", "shape": "POST /user/history", "sites": [/* call sites */] }],
  "unparsed": [{ "file": "lib/x.ts", "line": 9, "callee": "client.get", "method": "X.raw", "reason": "dynamic-path", "snippet": "build()", "language": "ts" }],
  "wrappers": [],                                   // kept for the schema; always empty
  "coverage": { "publicMethods": 52, "reached": 49, "ratio": 0.9423, "unreached": [], "silentFiles": [] },  // from the client graph
  "confidence": { "ratio": 1, "level": "high", "extracted": 49, "unparsed": 0, "readRatio": 1, "basis": "Judged: 49 of 49 sites read." },
  "notes": []
}
```

`paramsEvidence: "none"` means the names are unknown, not that there are none.

## lockstep fleet

```
lockstep fleet <sdk>... [--docs url|dir|file] [--spec openapi] [--out dir] [--title text] [--stale-days N] [--no-registry] [--json]
```

Each `<sdk>` is a routes source, optionally written `label=source`:

```
lockstep fleet \
  node=github:jotform/jotform-api-nodejs \
  python=github:jotform/jotform-api-python \
  php=github:jotform/jotform-api-php \
  --docs https://api.jotform.com/docs/ \
  --title "Jotform SDK fleet"
```

It writes three files to `--out` (default `lockstep-fleet/`):

- `fleet.html`: one self-contained page (no scripts, no external requests) for
  someone who has two minutes: verdict, four numbers, the surfaces with release
  dates, findings ranked by importance, then the full matrix.
- `fleet.md`: the same content for a pull request or an issue.
- `fleet.json`: the data, schema below.

### How surfaces are compared

1. Every surface is reduced to routes keyed by verb and path shape
   (`GET /form/{}/webhooks`), so `formId`, `formID` and `:id` compare equal.
2. A `/v1` or `/api` prefix shared by 80% of one surface's routes is that
   surface's base path and is removed before comparing.
3. A docs sample with an example value (`/label/0196f1f4...`,
   `/system/plan/FREE`) is joined to the SDK route that has a parameter in that
   position, when exactly one fits.
4. The reference is the spec if given, else the docs, else the majority of SDKs.
   With neither `--spec` nor `--docs` and at least two judged SDKs, the
   operations at least two of them send, plus those one SDK's own answer key
   lists, are the consensus reference that absences are proved against (rule 6) and
   the coverage rule checks (rule 7). The report and the text output name it in
   one line: `Consensus reference: N operation(s) sent by at least Q of the M
   judged SDKs (members) ...`. The matrix itself still compares by majority.
5. A surface is **not judged** when the reader does not judge it (the rule
   under `lockstep routes`) or when nothing was read from it; it is marked
   `not judged: <reason>`. Its column stays in the matrix with the reason, but
   no missing, only-in, verb or parameter finding is built from it. Drift
   between the judged surfaces is still drift (exit 1); "no drift" needs every
   surface judged, otherwise the verdict is cannot judge (exit 2). The fleet
   median no longer decides: a small SDK the reader read well is judged.
6. An SDK lacks a reference operation (`missing-in-sdk`) only when the absence
   is proven: the source is judged, the region that would hold the operation is
   fully read (no unread site could hold it), no string literal anywhere in the
   source names its path segments (other than the path of a request read for
   another route), and the answer key the source ships, if any, omits it. The other gaps are
   counted in one `low-confidence` line per SDK ("N operation(s) not confirmed
   absent"), never reported as drift.
7. With docs (or SDK consensus) as the reference, `undocumented` and `sdk-only`
   are reported only when the reference lists at least 80% as many operations
   as the judged SDKs send distinct requests. One landing page naming one route
   does not make the rest of an SDK undocumented.
8. Two SDKs with the same package name get their language in the label
   (`jotform (ts)`, `jotform (python)`), and their source when that is not enough.

### Findings

| Kind | Meaning | Severity |
| --- | --- | --- |
| `verb-drift` | Two surfaces reach the same path with different verbs, and no surface has both | high |
| `prefix-drift` | One surface writes `/v1/x` where the others write `/x`, and it is not that surface's base path | high (low when only the docs do it) |
| `missing-in-sdk` | In the reference, absent from one or more SDKs. Grouped by resource | high when no SDK has it, else medium; low when the docs only mention it mid-sentence |
| `undocumented` | Called by SDKs, absent from the reference | medium |
| `sdk-only` | In exactly one SDK and nowhere else | low |
| `param-drift` | Parameter names differ between SDKs whose lists were read completely | medium |
| `unreleased-changes` | Last commit is more than 30 days after the latest registry release | medium |
| `stale-release` | Latest release is more than `--stale-days` (default 365) behind the newest release in the fleet | low, medium past twice the threshold |
| `not-published`, `low-confidence` | The registry has no such package; operations not confirmed absent in an SDK | info, does not affect the exit code |

Every route finding carries `file:line` evidence for each side. Evidence from
an HTML docs page names the nearest heading or id (`api.html #create-user`)
instead, because a minified page puts everything on one line.

### Release data

Package identity comes from the manifest in the source (`package.json`,
`pyproject.toml` or `setup.py`, `composer.json`, a `.gemspec`, `pom.xml`,
`go.mod`). The latest version and its date come from one unauthenticated GET per
SDK:

| Registry | Endpoint |
| --- | --- |
| npm | `https://registry.npmjs.org/<name>` |
| PyPI | `https://pypi.org/pypi/<name>/json` |
| Packagist | `https://repo.packagist.org/p2/<vendor>/<name>.json` (then `~dev.json`) |
| RubyGems | `https://rubygems.org/api/v1/gems/<name>.json` |
| Maven Central | `https://search.maven.org/solrsearch/select?q=g:<group>+AND+a:<artifact>` |
| Go proxy | `https://proxy.golang.org/<module>/@latest` |

A failed lookup is shown as a status in the report; it never fails the run.
`--no-registry` skips the lookups.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | No drift |
| 1 | Drift: at least one high, medium or low finding |
| 2 | Cannot judge: fewer than two surfaces can be judged, a surface was not judged and the judged ones agree, or a source could not be read |

### fleet JSON (`lockstep.fleet/v1`)

```jsonc
{
  "schema": "lockstep.fleet/v1",
  "title": "Jotform SDK fleet",
  "generatedAt": "2026-11-17T00:00:00.000Z",
  "reference": "docs",                              // spec | docs | majority
  "surfaces": [
    {
      "id": "sdk:node", "kind": "sdk", "label": "node", "source": "github:jotform/jotform-api-nodejs",
      "languages": ["ts"], "operations": 49,
      "basePath": "/v1",                            // only when a shared prefix was removed
      "package": { "registry": "npm", "name": "jotform", "declaredVersion": "1.0.1", "manifest": "package.json" },
      "release": { "registry": "npm", "name": "jotform", "status": "ok", "latestVersion": "1.0.1", "releasedAt": "2023-12-27T14:06:49.320Z", "url": "https://registry.npmjs.org/jotform" },
      "lastCommit": "2025-12-15T11:38:30+03:00",
      "releaseLagDays": 0,                          // behind the newest release in the fleet
      "releaseAgeDays": 1056,                       // behind the report date
      "unreleasedDays": 719,                        // commits after the latest release
      "confidence": { "ratio": 1, "level": "high", "extracted": 49, "unparsed": 0, "readRatio": 1, "basis": "Judged: 49 of 49 sites read." },
      "judged": true                                // false with "notJudged": "not judged: <reason>" when left out
    }
  ],
  "matrix": [
    {
      "verb": "GET", "path": "/user/history", "shape": "GET /user/history",
      "presentIn": ["sdk:python", "docs"], "missingIn": ["sdk:node"],
      "cells": {
        "sdk:python": { "present": true, "path": "/user/history", "evidence": [{ "surface": "sdk:python", "file": "jotform.py", "line": 231, "where": "JotformAPIClient.get_history" }], "query": ["action", "date"], "body": [], "paramsKnown": true },
        "sdk:node": { "present": false, "evidence": [], "query": [], "body": [], "paramsKnown": false }
      }
    }
  ],
  "findings": [
    {
      "id": "F02", "kind": "verb-drift", "severity": "high", "rank": 3508,
      "title": "/user/history: python, php, go, ruby, java and docs send GET, node sends POST",
      "detail": "...",
      "operations": ["GET /user/history", "POST /user/history"],
      "surfaces": ["sdk:node"],                     // the minority side
      "evidence": [{ "surface": "sdk:node", "file": "lib/user.ts", "line": 137, "where": "User.getHistory" }]
    }
  ],
  "summary": { "verdict": "drift", "reason": "...", "operations": 67, "inEverySurface": 18, "findings": { "high": 5, "medium": 16, "low": 7, "info": 0 } },
  "notes": ["..."]
}
```

## In CI

```yaml
- run: npx lockstep fleet sdks/node sdks/python sdks/php --docs docs/api --out fleet-report
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: fleet-report
    path: fleet-report
```

The step fails on drift (exit 1) and on a source it cannot read (exit 2).
