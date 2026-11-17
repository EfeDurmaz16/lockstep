# docs-check

`lockstep docs-check` reads your docs and reports every code example that no
longer matches the API spec, your SDK source, or your CLI source. Each finding
names the docs file and line, what is wrong, and a corrected example.

It is the check for the drift your users see first: a curl call with a field
the API renamed, a Node example that calls a method your SDK never shipped, a
Python example that passes a keyword the SDK does not take.

## Run it

```bash
lockstep docs-check ./docs --spec openapi.yaml
lockstep docs-check ./docs --spec openapi.yaml --sdk ../sdk-node --sdk ../sdk-python
lockstep docs-check https://docs.example.com/api-reference/ --spec openapi.yaml --sdk ../sdk-node
lockstep docs-check ./docs --spec openapi.yaml --cli acme --cli-source ../acme-cli/src
```

The docs source is a folder (Markdown `.md`, MDX `.mdx`, HTML `.html`), one
file, or a public docs URL. The spec is a path or URL; without `--spec`,
`api.spec` from `lockstep.yaml` is used. Every input is optional except one
thing to check against: a spec, an SDK, or a CLI source.

| Flag | Meaning |
| --- | --- |
| `--spec file-or-url` | OpenAPI document. Used for curl, HTTP, fetch, axios, requests, httpx, JSON response samples, parameter rows, and endpoints named in prose. |
| `--sdk dir` | An SDK source folder. Repeat it for each SDK. A folder with `package.json`, `src/index.ts` or `sdk.ts` is TypeScript or JavaScript; a folder with a Python package is Python. Prefix `ts:` or `py:` to force it. A Lockstep kit folder works too. |
| `--cli name` | The binary name your docs call (`acme emails send ...`). |
| `--cli-source dir` | The CLI's source, built with commander. |
| `--execute` | Also send each matched curl and HTTP example to the reference server built from the spec. |
| `--base-url url` | Send them to a live API instead. Only GET, HEAD and OPTIONS are sent. The token comes from `LOCKSTEP_TOKEN`; credentials in the examples are dropped. |
| `--format` | `text` (default), `json`, `markdown`, or `github` (workflow annotations). |
| `--out file` | Also write the JSON report to a file. |
| `--max-pages N`, `--delay-ms N` | Crawl limits for a URL source. Defaults: 50 pages, 500 ms between requests. |
| `--host name` | A host that counts as your API in example URLs, besides the spec server. |
| `--strict` | Fail on warnings too. |

## What is checked

| Example | Read as | Checked against |
| --- | --- | --- |
| `curl` in a shell block | method, URL, query, headers, `-d`/`--json`/`-F` body, `\| jq` paths | spec: route exists, verb, query params and their integer, number and boolean types, required params, fields and header params, enum values, field names, JSON types, response field names |
| `http` block | request line, `Host`, headers, body | spec, as above |
| `fetch()` and `axios` in TS or JS | URL (template literals become `{param}`), method, `JSON.stringify({...})` body, `params` | spec, as above |
| `requests` and `httpx` in Python | URL, `json=`, `data=`, `params=` | spec, as above |
| TS or JS that imports your SDK | the whole block | your SDK source, by the TypeScript compiler: imported names, methods, argument names, required fields, literal values, fields read or destructured from the result (`const { data, error } = await ...`). Only errors on SDK imports, inside SDK calls, or on SDK results count, so an undeclared `req` or a JSX component in a snippet is ignored. |
| Python that imports your SDK | imports, client attributes, call chains, keyword arguments, dict arguments | a static index of your package: `def` signatures, `self.x = Resource(self)`, `@cached_property`, nested classes, TypedDict keys (functional form included), `Literal[...]` values, result keys |
| Shell that calls `--cli name` | subcommands, flags, positional args | your commander source: `new Command`, `.command`, `.option`, `.requiredOption`, `addOption(new Option(...))` (with `makeOptionMandatory`), `.argument`, `.alias`, `addCommand` (followed through imports), default subcommands, global flags |
| JSON response sample | keys, nested objects and arrays | the success response schema of the request on the same page |
| Parameter rows | Markdown and HTML tables, Mintlify `<ParamField>` and `<ResponseField>`, `**name** \`type\` *required*` lines | the operation the page documents (frontmatter `api:`/`openapi:`, a heading like `## GET /users`, or the one request the page's examples make) |
| Endpoints in prose | `GET /v1/users/{id}` in text, headings and inline code | spec routes |

Languages without a checker (Go, PHP, Ruby, Java, C#, Rust) are listed as
skipped with that reason, never counted as passing. So is a block whose
interesting part could not be read: a curl body from a file or a heredoc, a
Python call chained on a constructor, or a Python call that passes `**params`.

Objects that declare `additionalProperties` (true or a schema) accept extra
keys wherever they appear: components, inline request and response schemas,
nested properties and `allOf` merges.

Every `servers` entry counts as this API. A templated host such as
`https://{region}.api.acme.com` matches by its variables' `enum` and `default`
values. When the spec names no literal host, or one other host takes more than
half of the curl and HTTP examples, the report names that host and the
`--host` flag to add; with `--strict` that run exits 2.

## Finding kinds

| Kind | Example |
| --- | --- |
| `unknown-endpoint` | `POST /oauth/token` is not in the spec; the closest route is named. A warning when a word fills a path parameter (`/emails/sending` as `/emails/{email_id}`) beside literal routes, or against a uuid, date or integer format |
| `wrong-method` | `/emails/{id}` does not accept POST |
| `unknown-param` | query parameter `state`; did you mean `status`? |
| `missing-required` | required body field `subject` is missing; a CLI call without a `requiredOption`; a curl without a required header parameter (warning) |
| `unknown-field` | body field `subjct` is not in the request schema |
| `invalid-enum` | `priority` is `urgent`; the spec allows `low, normal, high` |
| `invalid-type` | `total` is a string; the spec wants an integer |
| `unknown-response-field` | a JSON sample, a `jq` path, or a field read from an SDK result is not in the response schema |
| `required-mismatch` (warning) | the docs mark a field required, the spec marks it optional |
| `unknown-sdk-method` | `resend.segments.metrics` does not exist in the SDK source; `import { Resent } from "resend"`; a default import of a package with no default export |
| `unknown-sdk-argument` | `Contacts.list(limit=50)`: the SDK has no `limit` parameter |
| `missing-sdk-argument` | `messages.get()` requires `message_id` |
| `invalid-sdk-value` | a string literal the SDK type does not allow |
| `unknown-cli-command`, `unknown-cli-flag` | `acme emails sned`, `--frm` |
| `execution-rejected` | the reference server (or live API) answered 400, 405, 415 or 422. 401, 403, 404, 429, 5xx and redirects are recorded, not counted |

Where a fix is mechanical (a renamed field, method, flag or path, a missing
required field, a wrong verb) the report prints the example with every fix
applied.

## Output and exit codes

```text
2 pages, 11 code blocks: 10 checked (7 ok, 3 drift), 1 skipped. 2 parameter rows checked.
4 errors, 0 warnings.

DRIFT guides/messages.mdx:41 curl POST /messages
  error unknown-field line 43: body field subjct is not in the POST /messages request schema; did you mean subject?
  error invalid-enum line 43: body field priority is "urgent"; the spec allows low, normal, high
  example:
    | curl https://api.parcel.test/v1/messages \
    |   -H "Authorization: Bearer pk_test_123" \
    |   -d '{"to": "ada@example.com", "subjct": "Hello", "priority": "urgent"}'
  suggested:
    | curl https://api.parcel.test/v1/messages \
    |   -H "Authorization: Bearer pk_test_123" \
    |   -d '{"to": "ada@example.com", "subject": "Hello", "priority": "low"}'
```

| Exit | Meaning |
| --- | --- |
| 0 | Everything checked matched. |
| 1 | At least one error finding (warnings too with `--strict`). |
| 2 | Bad input, or nothing could be checked. A run that skips every example is not a pass. With `--strict`, also when most requests call a host no spec server names. |

## In CI

```yaml
- run: npx lockstep docs-check ./docs --spec openapi.yaml --sdk ./sdk-node --sdk ./sdk-python --format github
```

`--format github` prints one `::error file=...,line=...` annotation per
finding, with the corrected example in the message, so findings show on the
pull request diff. File paths are relative to `GITHUB_WORKSPACE` (the folder
the command runs in, outside Actions), so `./docs/guides/a.mdx` is annotated as
`docs/guides/a.mdx` whatever docs folder you pass.

## Crawling a docs site

A URL source is crawled politely: same origin and path prefix as the start URL
only, re-checked on every redirect hop (at most five, and a redirect that leaves
the scope is not followed), `robots.txt` obeyed (including `Crawl-delay`), one
request at a time with a pause, a page cap, a request budget of twice the page
cap plus five, and a 2 MB byte cap per page enforced while the body streams in,
user agent `lockstep-docs-check/0.2`. If the site serves an `llms.txt` index (Mintlify
and ReadMe sites do), its links are used instead of following HTML links, and
`.md` renditions are read directly.

## Limits

- The TypeScript check needs the SDK's source or type declarations on disk; an
  SDK whose client type resolves to `any` is skipped with that reason.
- The Python index is static. Members built at runtime (`__getattr__`, bases
  outside the package) make the checker stay silent rather than guess.
- CLI checks read commander sources only.
- Go, PHP, Ruby, Java, C# and Rust examples are not checked.
- SDK calls are checked against the SDK, not mapped back to spec operations,
  so a value the SDK types loosely but the API rejects is only caught by the
  curl or HTTP example.
- Execution uses the spec-derived reference server; it proves the request is
  well formed for the spec, not that the live API agrees. `--base-url` sends
  GET, HEAD and OPTIONS only, with `LOCKSTEP_TOKEN` as the only credential:
  example `Authorization`, `Cookie`, undeclared headers and credential-looking
  query keys are dropped.
- A word in a path parameter slot (`/messages/search` as
  `/messages/{message_id}`) is only flagged when the spec has a literal route
  beside it or the parameter has a uuid, date or integer format. Otherwise it
  matches, and the report names the match (`matched with message_id=search`).
- Not checked yet: required keys of a Python TypedDict passed through an
  annotated variable, keys read from `r.json()` in a `requests` example, numeric
  enums (the IR carries none), and headers in scripts (they may be built at
  runtime). Heredoc curl bodies are skipped, not parsed.
