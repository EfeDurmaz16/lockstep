/** Help for `lockstep docs-check`. Kept apart so `help.ts` does not load the checker. */
export const DOCS_CHECK_HELP = `lockstep docs-check <docs-dir|file|url> [--spec openapi] [--sdk dir]... [--cli name --cli-source dir]
                   [--execute | --base-url url] [--format text|json|markdown|github] [--out report.json]
                   [--max-pages N] [--delay-ms N] [--host api.example.com]... [--strict]

Find docs examples that no longer match the API or the SDKs.

Reads Markdown, MDX and HTML from a folder, or crawls a public docs URL
(same origin and path prefix, robots.txt obeyed, llms.txt index preferred,
one request at a time, 500 ms apart, 50 pages unless --max-pages).

Each code block is checked by what it is:
  curl, HTTP, fetch, axios,      endpoint, verb, query params, required fields,
  requests, httpx                enum values and field names vs the spec
  TypeScript and JavaScript SDK  typechecked against the --sdk source (methods,
                                 argument names, required fields, literal values,
                                 fields read from the result)
  Python SDK                     calls, keyword args, TypedDict keys and
                                 Literal values vs the --sdk source (static)
  CLI (--cli name)               commands and flags vs a commander source
  JSON response samples          field names vs the operation's response schema
Parameter tables, Mintlify <ParamField>/<ResponseField> and endpoint names in
prose are checked against the spec too.

--sdk dir         a TS/JS SDK (package.json, src/index.ts, or a Lockstep kit)
                  or a Python package; prefix ts: or py: to force the language.
--spec            OpenAPI file or URL; defaults to api.spec in lockstep.yaml.
--execute         also send matched curl and HTTP examples to the reference
                  server built from the spec.
--base-url url    send them to a live API instead: GET, HEAD and OPTIONS only;
                  token from LOCKSTEP_TOKEN; example credentials are dropped.
--format          text (default), json, markdown, or github annotations.

Exit 0: everything checked matched. 1: drift found (warnings too with --strict).
2: bad input, or nothing could be checked (with --strict, also when most
requests call a host no spec server names; --host adds it).
`;
