/** Help for `lockstep docs-check`. Kept apart so `help.ts` does not load the checker. Moved from v1 docs-check help-text.ts. */
export const DOCS_CHECK_HELP = `lockstep docs-check <docs-dir|file|url> [--spec file|url]... [--sdk [lang:]dir]... [--cli name [--cli-source dir]]
                   [--host api.example.com]... [--execute | --base-url url] [--run] [--set name=value]...
                   [--format text|json|markdown|github] [--out report.json] [--strict] [--baseline file]
                   [--max-pages N] [--delay-ms N] [--reuse-pages MINUTES] [--site-out manifest.json] [--no-agent-docs] [--write | --patch file]

Find docs examples that no longer match the API, the spec, the SDKs or the CLI.

Reads Markdown, MDX and HTML from a folder or one file, or crawls a public docs
URL: same origin and path prefix, robots.txt obeyed, llms.txt and sitemaps
preferred, at most 4 requests at a time per host, 2,000 pages unless --max-pages.
Pages are kept in the cache folder; the next run asks with a conditional GET, and
--reuse-pages MINUTES reads pages stored less than that long ago with no request.

Each code block is classified (API call, install line, app code, response
sample), lowered to the request or SDK call it makes, bound to an operation,
and judged by what it is:
  curl, HTTP, fetch, axios, requests, httpx, Go net/http and 11 more clients
                                 route, verb, query, headers, body fields,
                                 enum values and types vs the spec
  SDK calls (ts, js, py, go)     methods, arguments, required arguments and
                                 literal values vs the --sdk source; TypeScript
                                 is also typechecked against it
  CLI calls (--cli name)         commands and flags vs the --cli-source
  JSON response samples          field names vs the operation's response schema
  tabs of one example            curl, Node and Python tabs that disagree
Parameter tables and endpoints named in prose are checked against the spec.
Blocks calling localhost or another company's API are not judged.

--spec            OpenAPI file or URL, repeatable; defaults to api.spec in
                  lockstep.yaml, else the specs the docs site advertises.
--sdk [lang:]dir  an SDK source; lang is ts, js, py, go, java, php, ruby or
                  csharp; without it the language is read from the folder.
--execute         send each request example to the stand-in API built from the
                  spec; with --run also run or compile SDK snippets.
--base-url url    send documented GET and HEAD requests to a live API, nothing
                  else; the token is the LOCKSTEP_TOKEN credential.
--set name=value  a value for a placeholder in the examples ({id}, <ORDER_ID>).
--baseline file   suppress findings listed in a lockstep-baseline.json.
--site-out file   write the site manifest (pages, specs, skipped) as JSON.
--write, --patch  apply the fixes to local docs files, or write them as a diff.
--format          text (default), json, markdown, or github annotations.

Exit 0: everything judged matched. 1: drift of severity high or medium found
(low too with --strict). 2: bad input, or nothing could be judged.
`;
