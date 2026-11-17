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
- **Go, PHP, Ruby and Java are tokenized, not parsed.** Calls shaped like
  `transport(verb, path)` and `verbNamedHelper(path)` are read. Builder chains
  (`new Request.Builder().url(...).post(...)`) and request objects assembled far
  from the send call are not.
- **Docs are read from "VERB /path" text and curl samples.** A docs site that
  renders its content with JavaScript, or spreads it over many pages, is only
  partly seen from one URL. Pass a folder of saved pages or Markdown instead.
- **Parameter names are compared only when both lists were read completely.** A
  spread, a computed key or a map filled in a loop marks the list as open and
  takes that SDK out of the comparison for that route.
- **Release lag is measured between the SDKs in the run,** not against the API's
  own change history, which the tool cannot see.

## lockstep routes

```
lockstep routes <path|npm:pkg|pypi:pkg|github:org/repo> [--language ts,py,go,php,rb,java] [--json] [--out routes.json]
```

| Source | What is read |
| --- | --- |
| `./sdk` or `./sdk/client.py` | the folder or file in place |
| `npm:resend@6.9.2` | the published tarball from registry.npmjs.org |
| `pypi:jotform` | the sdist (or wheel) from files.pythonhosted.org |
| `github:org/repo#branch` | a shallow clone of a public repository |

Tests, examples, vendored dependencies, `.d.ts` files and build output next to
real source are skipped. A bundle shipped as `.mjs` and `.cjs` is read once. A Go
repository with a `v2/` module is read at its newest major only.

For each call site: verb, path template, query and body parameter names, the
file and line, the SDK method that makes the call, and the transport it calls.

How each language is read:

| Language | Reader | Call styles covered by tests |
| --- | --- | --- |
| TypeScript, JavaScript | TypeScript compiler API | `client.get("/x")`, verb-prefixed helpers (`postForm`), `request("GET", "/x")`, `fetch(url, { method })`, template literals, `+` concatenation, a conditional `url` variable, path helper functions, module constants, prototype methods in plain CommonJS |
| Python | `ast` under `python3 -I` | `fetch_url(path, params, "GET")`, `method=` keyword, `session.get(...)`, f-strings, `+`, `%` and `.format` |
| Go | tokenizer | `transport(path, params, "GET")`, `http.NewRequest(http.MethodDelete, ...)`, `fmt.Sprintf` through a local, `strconv` concatenation |
| PHP | tokenizer | `executeGetRequest("form/{$id}")`, `$var` interpolation, `.` concatenation, `sprintf`, `request('PUT', ...)` with an options array |
| Ruby | tokenizer | `"form/#{id}"`, `+` with `to_s`, calls without parentheses, `@conn.delete(...)`, symbol verbs, `Net::HTTP::Delete.new` |
| Java | tokenizer | `+` concatenation, `String.format`, `String.valueOf`, `new HttpGet(...)`, verb-named helpers |

### What counts as a call site

One rule set for every language (`src/routes/finalize.ts`):

- The call has a verb: a literal at the call (`"GET"`, `method: "POST"`,
  `http.MethodGet`, `:patch`) or the called function's name (`get`, `postForm`,
  `executeGetRequest`).
- One argument reduces to a path template. A path with a leading slash or a host
  is taken as is. A path without one (`user/forms`) is taken only when the callee
  reads like a transport, so `params.put("offset", x)` and `cache.get("a/b")` are
  never routes.
- A call whose path argument is just a parameter of the enclosing function is a
  pass-through wrapper. It is listed under wrappers and is not a call site.
- A call to a function that produced routes elsewhere, whose path could not be
  read, is listed under unparsed with the reason.

Extraction confidence is `extracted / (extracted + unparsed)`: high at 95% or
more, medium at 80%, low below.

Exit codes: 0 when call sites were found, 2 when none were or the source could
not be read.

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
  "wrappers": ["Client.get", "Client.postForm"],
  "confidence": { "ratio": 1, "level": "high", "extracted": 49, "unparsed": 0 },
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

### Findings

| Kind | Meaning | Severity |
| --- | --- | --- |
| `verb-drift` | Two surfaces reach the same path with different verbs, and no surface has both | high |
| `prefix-drift` | One surface writes `/v1/x` where the others write `/x`, and it is not that surface's base path | high (low when only the docs do it) |
| `missing-in-sdk` | In the reference, absent from one or more SDKs. Grouped by resource | high when no SDK has it, else medium |
| `undocumented` | Called by SDKs, absent from the reference | medium |
| `sdk-only` | In exactly one SDK and nowhere else | low |
| `param-drift` | Parameter names differ between SDKs whose lists were read completely | medium |
| `unreleased-changes` | Last commit is more than 30 days after the latest registry release | medium |
| `stale-release` | Latest release is more than `--stale-days` (default 365) behind the newest release in the fleet | low, medium past twice the threshold |
| `not-published`, `low-confidence` | The registry has no such package; some call sites were unread | info, does not affect the exit code |

Every route finding carries `file:line` evidence for each side.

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
| 2 | Cannot judge: fewer than two surfaces produced routes, one surface produced none, or a source could not be read |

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
      "confidence": { "ratio": 1, "level": "high", "extracted": 49, "unparsed": 0 }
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
