# Fleet: SDKs, CLIs and MCP servers judged against a spec or the docs

`lockstep routes` reads the HTTP requests one SDK's source sends. `lockstep fleet`
takes the SDKs, CLIs and MCP servers you name, reads each one, and judges them
against a spec, the docs, or what the SDKs agree on. It is the same judged
pipeline as `lockstep org --depth judged` (docs/org.md); fleet is the door where
you type the sources instead of naming a GitHub org.

Nothing is installed, imported or executed by either command. Sources are read as
text. `lockstep fix --prove` (docs/fix.md) is the one step that runs a published
package, and only inside a container with no network.

## What it cannot tell you

Read this first.

- **Most findings are held back today.** A finding is shown only when its kind
  has cleared a measured precision bar: enough labeled findings of that kind,
  with a lower bound of the share that were real defects at or above the bar.
  The labels for the kinds the reader produces (an SDK lacks an operation, a verb
  or path differs, an SDK sends an operation the reference does not list) are
  not committed yet, so these findings are in `report.json` as hidden, with the
  reason `kind-not-reliable`, and the page shows none of them. This is on
  purpose: a finding nobody has measured is not stated.
- **It does not know which side is right.** When one SDK sends `POST
  /user/history` and the others send `GET`, the finding names both lines. One
  live request settles it.
- **It reads call sites, not behavior.** A route built at run time from a value
  the source does not show is an unread site. A source with too many unread
  sites is not judged (see `lockstep routes` below) and gives no finding; it is
  listed with the reason.
- **An absence is stated only when it is proven.** An SDK lacks an operation
  only when no request for it was read and no string in its source names the
  route, and the matrix says `lacks` only when that finding is shown or a fact
  row (or hidden only by a root-cause group, the baseline or `--min-severity`).
  Otherwise the operation is "not confirmed absent", counted in the matrix,
  and never a finding.
- **Thin docs are not a reference.** Docs that name fewer than 20 operations do
  not decide what is documented. With no spec, the reference is the operations
  at least two judged SDKs send (the consensus); one SDK alone is compared with
  nothing.
- **Release facts come from the registries,** as in `lockstep org`: the version
  a registry serves next to the version in the manifest. `--no-registry` turns
  them off.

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
lockstep fleet <label=source>... [--spec file]... [--docs url|dir] [--title text] [--no-registry] [--json] [--out dir] [--prove] [--baseline file]
              [--min-severity high|medium|low] [--sandbox-base-url url [--sandbox-token-env NAME]]
```

`--min-severity` hides shown findings under it (default low). `--sandbox-base-url`
runs the evidence engine read-only against a sandbox or staging URL, with the
credential named by `--sandbox-token-env` (never a value on the command line).
Only a local folder source is run against the sandbox; a source Lockstep
fetched (`github:`, `npm:`, `pypi:`) is listed as not judged for that probe,
because a fetched SDK never runs on this machine. The sandbox run needs a
`--spec` file on disk.

Each source is a local folder, `github:org/repo` (with `#ref`), `npm:pkg` or
`pypi:pkg`, optionally written `label=source`. The label names the column; with
no label the package name from the manifest is used. Two sources that end with
the same label get the language, then the source, after it. A local folder
inside a git checkout whose origin is on GitHub takes the id the org door gives
it (`owner/repo#folder`), so a report from a checkout and one from `lockstep org`
name the same surface the same way. A folder with a change git has not committed
(a modified, staged or untracked file under it) stays a local surface with no
commit link, because the commit does not hold what was read.

```
lockstep fleet node=./sdks/node python=./sdks/python cli=./cli \
  --spec openapi.yaml --docs ./docs --out fleet-report
```

### What a run does

1. The sources become one API family of an inventory, the same shape
   `lockstep org` builds. A folder that cannot be read is listed and the run is
   partial (exit 2).
2. Each surface is read once by the reader (`src/read`): judged, or not judged
   with a typed reason.
3. The reference is chosen: every `--spec` file, else the docs when they name at
   least 20 operations, else the consensus of the judged SDKs.
4. Each judgment (an SDK lacks an operation, a verb or path differs, an SDK sends
   an operation the reference does not list, an SDK still calls a deprecated
   operation, a docs sample differs, a hand-built CLI or MCP tool differs) is a
   candidate with evidence: file and line on each side.
5. Each candidate gets its disposition: shown when its kind clears the measured
   bar, a fact row when it is true and not a defect (an owner annotation says the
   endpoint is internal, for example), hidden with the reason otherwise.
6. Each shown finding gets a fix plan (docs/fix.md). The thirteen checks are
   evaluated and scored; the score is in the JSON and printed only when asked.

### Output

- stdout: the text report, or with `--json` the `lockstep.fleet/v1` view.
- `--out dir`: `fleet.json` (the view), `report.json` (the judged report,
  `lockstep.org-report/v2`, which `lockstep fix` and `lockstep dashboard` read)
  and `report.html` (one self-contained page: no scripts, no external requests,
  marked private and noindex). Without `--out` nothing is written.

The view holds what the report shows: one row per shown finding kind and
operation shape, with the surfaces on the wrong side, the evidence per side, the
kernel findings it stands for and their fingerprints; one `not-judged` row per
surface that could not be read; the operation by surface matrix (present,
missing, not confirmed absent); and a summary with the verdict and the exit
code. Hidden findings and fact rows stay in `report.json`, each with its reason.

### Owner annotations

An owner can say a surface is out of scope, or a finding is true but intended, in
`.lockstep/annotations.yml` (or `.yaml`, `.json`) at the root of the surface's
repository. docs/org.md lists the reasons. In a fleet run the file is read from
each local folder or checkout.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | no shown finding is high or critical, and the run could judge every source or shows a finding |
| 1 | a shown finding is high or critical |
| 2 | a source could not be read, no family could be judged (one SDK and no reference), a source is not judged and no finding is shown, no finding is shown while the show rule or the evidence check held some back (in both cases the run cannot say "no drift"), or a flag is wrong |

The exit code is the one `fleet.json` states in `summary.exit`, and the verdict
matches it: `cannot-judge` for exit 2. A typed source that cannot be read is a
`not-judged` row of the view that names it, and the report says it is partial.

### Flags that are gone

The old fleet engine (`buildFleet`, PR 10 removed it) had `--stale-days` and
wrote `fleet.md`. Release lag is now the `lockstep org` release facts, and the
Markdown file is gone: `report.html` is the page and `fleet.json` the data.

## In CI

```yaml
# Install the lockstep CLI first. See docs/install.md (it is not on npm yet).
- run: lockstep fleet node=sdks/node python=sdks/python --spec openapi.yaml --out fleet-report
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: fleet-report
    path: fleet-report
```

The step fails on a shown finding at high (exit 1) and on a source it cannot
read (exit 2). docs/fix.md has the workflow that keeps the dashboard issue.
