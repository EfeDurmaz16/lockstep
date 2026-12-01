# docs-check

`lockstep docs-check` reads your docs and reports every code example that no
longer matches the API, the spec, your SDK source or your CLI source. Each
finding names the docs file and line, what the example shows, what the other
side shows, and, where one exists, a corrected example.

It is the check for the drift your users see first: a curl call with a field
the API renamed, a Node example that calls a method your SDK never shipped, a
Python example that passes a keyword the SDK does not take, a documented GET
the live API no longer answers.

## Run it

```bash
lockstep docs-check ./docs --spec openapi.yaml
lockstep docs-check ./docs --spec openapi.yaml --sdk ../sdk-node --sdk py:../sdk-python --sdk go:../sdk-go
lockstep docs-check https://docs.example.com/api-reference/ --spec openapi.yaml --sdk ../sdk-node
lockstep docs-check ./docs --spec openapi.yaml --cli acme --cli-source ../acme-cli
lockstep docs-check ./docs --spec openapi.yaml --execute --run --sdk ../sdk-node
lockstep docs-check ./docs --spec openapi.yaml --base-url https://api.example.com
```

The docs source is a folder (Markdown `.md`, MDX `.mdx`, HTML `.html`), one
file, or a public docs URL. The spec is a path or URL; without `--spec`,
`api.spec` from `lockstep.yaml` is used, and for a URL source the specs the
site advertises (at most 5). A local source needs one thing to check against:
a spec, an SDK, or a CLI source.

| Flag | Meaning |
| --- | --- |
| `--spec file-or-url` | OpenAPI document. Repeat it for more than one. |
| `--sdk [lang:]dir` | An SDK source folder. Repeat it for each SDK. `lang` is `ts`, `js`, `py`, `go`, `java`, `php`, `ruby` or `csharp`; without it the language is read from the folder (`package.json`, `go.mod`, `pyproject.toml` and the like). A Lockstep kit folder works too. |
| `--cli name` | The binary name your docs call (`acme emails send ...`). |
| `--cli-source dir` | The CLI's source: cobra, urfave/cli, commander, oclif, click or typer. |
| `--host name` | A host that counts as your API in example URLs, besides the spec server. |
| `--execute` | Send each request example to the stand-in API built from the spec. With `--run`, also run or compile SDK snippets. |
| `--base-url url` | Send documented GET and HEAD requests to a live API, nothing else. The token is the `LOCKSTEP_TOKEN` credential; credentials in the examples are dropped. |
| `--run` | Allow running and compiling SDK snippets (see "How examples are run"). |
| `--set name=value` | A value for a placeholder in the examples (`{order_id}`, `<ORDER_ID>`). Repeatable. |
| `--format` | `text` (default), `json`, `markdown`, or `github` (workflow annotations). |
| `--out file` | Also write the JSON report to a file. |
| `--strict` | Fail on low findings too. |
| `--baseline file` | Suppress findings listed in a `lockstep-baseline.json`. |
| `--max-pages N`, `--delay-ms N` | Crawl limits for a URL source. Defaults: 2,000 pages (at most 10,000), no pause beyond `Crawl-delay`. |
| `--reuse-pages MINUTES` | A crawled page is kept in the cache folder. The next run sends a conditional GET for it; with this flag, a page stored less than MINUTES ago is read with no request. Default: every page is asked for again. |
| `--site-out file` | Write the site manifest (pages, specs found, pages skipped and why) as JSON. |
| `--no-agent-docs` | Skip the `llms.txt`, markdown twin and advertised spec checks. |
| `--write`, `--patch file` | Apply the fixes blamed on the docs to local files, or write them as a unified diff. |
| `--config file` | The `lockstep.yaml` to read `api.spec` from. |

## What is checked

Every code block is first classified: an API call, an install line, app code
(a call to `localhost` or another company's API), a response sample, or other.
Only API calls and response samples are judged, so a webhook handler on
`localhost:3000` is never reported. Each API block is then lowered to the
request or SDK call it makes and bound to a spec operation, by the page's
frontmatter, the platform's own code samples, the URL, the heading, or the
tabs it sits in.

| Example | Read as | Checked against |
| --- | --- | --- |
| `curl` and `http` blocks | method, URL, query, headers, body | the spec: route, verb, query parameters, required fields, field names, enum values, types |
| `fetch`, `axios`, `requests`, `httpx`, Go `net/http` and 11 more HTTP clients | the request they build | the spec, as above |
| SDK calls in TypeScript, JavaScript, Python and Go | the call chain and its arguments | your SDK source as Lockstep reads it: methods, argument names, required arguments, literal values; TypeScript is also typechecked against the SDK |
| Shell that calls `--cli name` | subcommands, flags, positional arguments | the commands and flags of your CLI source |
| JSON response samples | keys, nested objects and arrays | the success response schema of the bound operation |
| Tabs of one example | the request each tab makes | each other: a curl tab and a Node tab that send different fields |
| Parameter rows and endpoints in prose | tables, Mintlify `<ParamField>`, `GET /v1/users/{id}` in text | the spec |

Languages with no reader (Rust, Swift, Kotlin, Elixir) are counted apart and
never as passing. The report gives the judged share: judged API examples over
all API examples in a readable language.

## Who is blamed

A finding names which artifact differs, not which is out of date, unless the
evidence decides it. When the docs, the spec, the SDKs and the live API are
compared on one fact, independent voices are counted (three SDKs generated
from one spec are one voice). With two voices, or a tie, the blame is
`ambiguous` and the sentence names both sides. A page that contradicts itself
(two tabs of one example) is blamed on the docs. See
[triangulation.md](triangulation.md).

Severity follows the evidence: only an example that was sent, run or compiled
can be `high`; a static reading is at most `medium`; an example bound to its
operation by a sentence alone is at most `low`.

## How examples are run

`--execute` sends each lowered request to a stand-in API built from the spec,
on loopback, and judges each exchange. With `--run`, SDK snippets also run or
compile: Node with a preload that sends API hosts to the stand-in, Go by
`go build`, Python only when the SDK's base URL variable is known. A snippet
runs only inside an OS sandbox (`sandbox-exec` on macOS); without one it is
type-checked, built or read statically, and the report says why. Only SDKs you pass with `--sdk` are run; an SDK Lockstep
found by itself is never run.

`--base-url` sends documented GET and HEAD requests to the live API. A removed
route, a renamed response field and a public route that now needs a credential
are told apart from a missing record by comparing two not-found answers.

## Finding kinds

| Kind | Example |
| --- | --- |
| `unknown-endpoint` | `POST /oauth/token` is not in the spec; the nearest route is named |
| `wrong-method` | `/emails/{id}` does not accept POST |
| `unknown-param` | query parameter `state`; the nearest name is `status` |
| `missing-required` | required body field `subject` is not sent |
| `unknown-field` | body field `subjct` is not in the request schema |
| `invalid-enum` | `priority` is `urgent`; the spec allows `low, normal, high` |
| `invalid-type` | `total` is a string; the spec declares an integer |
| `unknown-response-field` | a JSON sample or a field read from an SDK result is not in the response schema |
| `required-mismatch` | the docs mark a field required, the spec marks it optional |
| `unknown-sdk-method`, `unknown-sdk-argument`, `missing-sdk-argument`, `invalid-sdk-value`, `unknown-sdk-import` | an SDK call the SDK source does not have |
| `unknown-cli-command`, `unknown-cli-flag` | `acme emails sned`, `--frm` |
| `tab-mismatch` | two tabs of one example send different requests |
| `execution-rejected` | the stand-in or the live API answered a client error |
| `route-gone-live`, `response-field-live`, `auth-live` | the live API no longer has the route, the field, or the public access |
| `sample-fails`, `sample-does-not-compile` | a snippet run with `--run` exited with an error, or did not compile |
| `expected-failure-passed` | a block marked `lockstep: expect-fails` was accepted |
| `llms-dead-link`, `twin-lossy`, `spec-advertised-differs` | `llms.txt` links to a missing page; a `.md` twin holds fewer examples than its page; the advertised spec is not the one given |

A block's fence can ask for a treatment: ` ```bash lockstep: skip `,
` ```ts lockstep: check=compile `, ` ```bash lockstep: expect-fails `, or the
same keys in an HTML or MDX comment right before the fence.

## Output and exit codes

The JSON report (`--format json`) has `schema: "lockstep.docs-check/v2"`. Each
row of `examples` keeps the v1 fields (`id` as `file:line`, `file`, `line`,
`status` of `ok`, `drift` or `skipped`, `reason`, `operations`, `code`,
`corrected`) and adds the block id, its kind, its host class, the tier it was
judged at and the fingerprints of its findings. `findings` are Lockstep
findings with a code (`LS-DOCS-UNKNOWN-FIELD`), a blame, a severity and
evidence. The same docs give byte-identical JSON on every run.

One mistake often shows up as many findings: a curl tab that drops a field the
other tabs send is one finding per tab and per page. `causes` groups them, and
the text summary says how many distinct causes the findings come from. Each
cause has a `key`, the `code`, a `count` and the fingerprint of one `example`
finding; every finding is still in `findings`. Two findings share a cause when
they have the same code and the same found and expected values once the page,
an operation written inside a value, the tab language of a tab mismatch and
the order of a twin's language list are taken out. The operation is not part
of the cause: the same wrong value on two operations is one template or
generator mistake. A finding with neither value keys on its code, operation
and kind.

| Exit | Meaning |
| --- | --- |
| 0 | Everything judged matched. |
| 1 | At least one finding of severity high or medium (low too with `--strict`). |
| 2 | Bad input, or nothing could be judged. A run that skips every example is not a pass. |

## In CI

```yaml
name: docs
on: pull_request
jobs:
  docs-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npx lockstep docs-check ./docs --spec openapi.yaml --sdk ./sdk-node --sdk py:./sdk-python --format github
```

`--format github` prints one `::error file=...,line=...` annotation per
finding, with the corrected example in the message, so findings show on the
pull request diff. File paths are relative to `GITHUB_WORKSPACE` (the folder
the command runs in, outside Actions).

## Crawling a docs site

A URL source is crawled politely: same origin and path prefix as the start
URL, `robots.txt` obeyed with no override (including `Crawl-delay`), at most 4
requests at a time per host, conditional GETs on a second run, and a stop after
5 failures in a row. `llms.txt` (and its nested indexes), `llms-full.txt` and
sitemaps are read first; markdown twins of pages are preferred to HTML. Pages
from Mintlify, Fern, ReadMe, Docusaurus and Redoc are read through their own
page data, and each page's block count is checked against the platform's own
count: a page that falls short is reported as extraction incomplete and gives
no finding.

## Limits

- Java, PHP, Ruby and C# SDK calls are read statically only; a language whose
  SDK method graph is empty gives no SDK finding.
- Python keys inside a TypedDict argument and keys read from a TypedDict result
  are checked by the v1 Python checker (a static index of the SDK you pass by
  local path), until the SDK method graph carries them.
- A snippet runs only under `--run`, only against SDKs you passed, and only
  from a local docs folder: a snippet read from a docs URL is never run. A run
  executes the snippet's code on your machine, so every snippet runs inside an
  OS sandbox (`sandbox-exec` on macOS) that allows connections only to the
  recording proxy's loopback port. A Node snippet's sandbox also allows writes
  only in its run folder, reads only of the system, Node, the preload and the
  SDK, and no child process; Node's permission model is a second layer. Without
  an OS sandbox (Linux today) no snippet runs: Node and Python snippets are
  reported not judged (`sdk-not-runnable`) unless another judge reads them.
  Each run gets its own HOME.
- `--base-url` sends GET and HEAD only, with `LOCKSTEP_TOKEN` as the only
  credential.
