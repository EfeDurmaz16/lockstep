# Decisions

Dominant property, written first: **fidelity**. Every generated surface must agree with the live HTTP API and with the other surfaces. If TypeScript works and Python lies, the product failed.

Why the wedge, why generate is infrastructure, why a company can audit itself, and what would flip each rule: `docs/why-these-decisions.md`.

## North star (2026-08-20, night)

Lockstep understands an API, generates developer and agent surfaces, verifies the clients you ship, and names what a spec change breaks.

Understand, generate, verify, and evolve are stages of one system. They are not competing products.

Do not sell "another SDK generator." Do not collapse the company to a $5k audit. The audit is an entry. Generation is infrastructure.

Rejected this phase: hosted control plane, accounts, billing, dashboards.

## Wedge (revised)

Do not sell "TypeScript + MCP + harness." That is a Speakeasy sentence.

Sell the $5k API/client conformance audit. $22k is not for sale until a real customer asks for remediations and CI after a live suite is green.

## Integrated system (2026-08-20, night)

The $5k audit is the current paid entry. The technical product is the loop:

```text
canonical model → generate → verify (HTTP + published clients) → predicted impact → observed impact → regenerate
```

A public Lockstep API is refused until a second real caller exists. Agent-native surfaces stay generated outputs, not the category.

`lockstep diff` is predicted impact. `diff --observe` probes breaking changes on the v2 reference API. Harbor 2026-08 → 2026-09: 3 breaking, 2 safe. Country and cancelled are observed. Email nullable stays predicted. Spec we wrote.

## One sandbox (2026-08-20, evening)

The phase goal is one real API team, one sandbox, one published-client audit.

Do not reopen the thesis. Do not add languages. Do not add MCP features. Do not treat Harbor as a customer.

Languages frozen: TypeScript and Python execution. Go remains a generated output only. No Java, Ruby, Kotlin, Swift, Elixir, Zig unless a paying customer requires one.

Secret handling: tokens live in the environment. Written reports, traces, HTML, and copied scenarios are redacted before they hit disk.

Customer audits compare published clients to HTTP. `includeGenerated` is false unless they ask to compare Lockstep-generated twins.

After three real audits, productize only the steps we repeated three times.

## Harbor

Harbor is the reference environment. It is labeled as such. It is not a customer logo.

## Stack

The authority is the harness, not the generator language. OpenAPI parsers, the MCP SDK, the website, and the TypeScript client live in one toolchain. That chose TypeScript for the compiler. Python and later Go are *outputs*, not the compiler.

Generated TypeScript `request<T>` returns `Promise<T>`, not `any`. Resource namespaces are declared on the client class. `paginate` yields the item type. `listAll` remains a deprecated alias for one version. Identifiers in generated interfaces are unquoted when legal.

Component schemas keep their names on object IR. Generated TypeScript emits those names as interfaces and uses them in method signatures. Generated Python emits TypedDicts and return annotations. A recursive `$ref` compiles as `child?: Node` instead of inlining until collapse.

Rejected: a Rust compiler first. Correctness is proven by comparing normalized observations to HTTP, not by the generator's memory safety. A Rust rewrite is allowed only if generation time or IR size becomes the bottleneck.

Rejected: OpenAPI as the execution model. OpenAPI is input. The IR is ours.

Relative `$ref` files next to the entry spec are inlined. `#/` refs stay in-document. Remote `$ref` URLs are not fetched. A `$ref` that leaves the spec directory is refused.

HTTP responses are judged against the IR success schema. Missing required fields and type or nullability lies are findings. Extra fields are informational when the object forbids additional properties. Extra keys on `additional: true` objects are allowed.

The adapt registry is the published-client surface. An audit names coverage as "published client covers N of M operations" and lists uncovered method+path pairs. That is surface lag, not a body mismatch.

Request compare: raw path encoding is significant. Query order is not. Repeated query keys versus a comma-joined value is a lie. A JSON Content-Type with a form-urlencoded body is a lie even if the parsed keys match. Recorded response content-type, pagination, and rate-limit headers are compared when both traces have response headers.

Request differences are reported before response or ok-mismatch. A published client that hits `/v3` and 410s while HTTP is `/v4` 200 is a path finding. Python adapters load from the configured file path. They do not have to be named `sdk.py`. Published Python returns that are Pydantic models are dumped before compare. `lockstep init` writes adapters, a stub OpenAPI if missing, and a scenario file. It does not overwrite an existing OpenAPI file.

If the published body equals one inner object of the HTTP JSON, compare names `envelope unwrap` and scores it informational. Do not pre-unwrap official returns before compare. Open Food Facts `openfoodfacts` 5.3.0 product get is the live case.

Python wire records httpx, urllib, aiohttp, and `requests.Session.send`. urllib Authorization lives in `unredirected_hdrs`. JSON request bodies are parsed before compare. Stripe's sync client uses requests. Empty `serialize()` means `save()` never POSTs.

The HTTP oracle sends `User-Agent: lockstep/0.1`. A published client that never executes is a finding, even if HTTP also failed.

Default `lockstep` and `lockstep help` show the product loop. Lab commands stay behind `help --all`.

`lockstep.yaml` is the project file. After `pnpm build`, the product command is `pnpm lockstep`. `diff` is predicted and exits 0. `diff --observe --base-url` exits 1 only when a predicted removal is gone. Spec-ahead is not a live break.

`lockstep adapt` installs an npm or PyPI package in a throwaway sandbox, maps exports to IR operations by path and verb, and writes a draft adapter plus a versioned registry. It does not install into the project. Humans review the draft before audit. Customer audits still compare published clients to HTTP.

`lockstep patrol` is a lab command. It GETs the existing external targets, writes dated folders under `experiments/patrol/`, redacts tokens, and diffs new vs known. It does not POST.

`pnpm pack` is the tested install into another project. Harbor demo fixtures load from the package root. The website sample HTML is copied only when `apps/web` exists. The tarball ships `dist/src` and fixtures, not compiled tests. `bin/lockstep.mjs` builds `dist/` on first run when source is present and `dist/` is missing.

Generated CLI help is grouped by resource. A single-action GET resource uses `get`, not the raw operation id. Python string enums emit `Literal[...]`. Docs and skills use the same `resource verb` names as the CLI.

Resource names come from a compiler shape pass, not the first path segment. Version prefixes (`v1`, dates) and noise tags (`core`, `api`) are skipped. A tag that covers most of a large API is ignored. OpenAPI stays input. The IR stays the public shape.

Generated MCP is code mode by default: `search` plus `execute`. The agent writes JavaScript against the catalog and the generated client. Cap remains 15. Job-grouped CRUD tools (`list_resources`, get, list, create, update, delete, run) were rejected for large APIs after Cloudflare Code Mode: a 2500-endpoint catalog is about a million tokens. One tool per endpoint is refused above the cap. Under it, see classic mode below.

`diff --observe` without a base URL probes request failures on the after-spec reference server. `diff --observe --base-url` GETs predicted `field-removed` and removed GET operations. Path params come from `--scenarios`. Live field checks walk the change path (`categories[].allowed_tags`), not the last segment alone. A sibling `name` is not `required_tag_groups[].name`. A removed GET is observed on 404 and spec-ahead on 200. 401 is uncertain. It does not POST. It does not send `LOCKSTEP_TOKEN` unless `--token` is set.

## Shape

Hybrid studio, not a Speakeasy clone.

- Sell a kit plus a retainer.
- Keep the harness generic from customer one.
- Do not compete on docs taste, Postman workspaces, or 50 languages.

Positioning: **One API. Every surface. One conformance suite.**

Name: keep **Lockstep**.

## Smallest product that is real

1. Ingest OpenAPI 3 into IR.
2. Generate TypeScript SDK, Python SDK, CLI, MCP, docs, skill pack.
3. Run the same scenarios through HTTP, TS, Python, CLI.
4. Detect an injected Python lie. Patch. Rerun.
5. A website that shows that report, not a fake metric.

## Surfaces

CLI is resource-oriented: `lockstep <resource> <verb>`. JSON and JSONL are first-class.

MCP is code mode by default: `search` and `execute` over the generated SDK. Classic mode, one tool per operation, is opt in. Cap remains 15 in both.

## Depth phase (2026-08-21)

The product is redefined as a two-sided truth engine. One machine answers both sides: the provider asks "do my spec and my shipped clients agree with my wire", the integrator or agent asks "can I trust this API's spec and which published client is safe". Same folder, two readers.

The spec is no longer trusted input. It is a claim under test. HTTP stays the only oracle. Three comparison axes: published client vs wire (built), spec vs wire (build now; closes the thin-client blind spot), surface lag via adapt's unmapped operations (build now; catches SDK-behind-API).

Order for the next weeks: technical depth first, adoption second, revenue third. Target: 40 percent full detection on the 70-incident corpus, every point with a runnable repro. Streaming is in scope this phase. Webhooks were out here; the webhook section dated 2026-08-24 revisits and reverses that.

Distribution stays closed for now. Full OSS is not decided; the open question is core-OSS with the corpus and adapter registry kept private. Revisit when the depth phase ends. npm stays unpublished.

The 15-conversation sales test is deferred by choice, not cancelled. It runs after depth. Founder is full-time on Lockstep for this phase.

## Kit phase (2026-08-21, evening). This reverses part of the wedge section

Earlier this file said: do not sell generation, that sentence belongs to Speakeasy. That reasoning held for generation alone. It does not hold for generation plus proof plus taste. The product is now an opinionated agent-readiness kit whose generated surfaces are proven against live HTTP and against each other.

What we sell: **make your software agent ready.** MCP, typed SDKs, CLI, docs, and a skills pack, generated from one model, delivered as code the customer owns, with an executable conformance suite that proves every surface agrees. Human DX is the foundation, agent readiness is the headline. Both sentences ship.

Why this is not the Speakeasy sentence: they generate and hope. We generate, then prove. Four executable claims, not one marketing line.

- SDK equals HTTP on the wire.
- CLI equals SDK, JSON output byte for byte.
- MCP catalog is real and execute agrees with the SDK.
- Every documented example compiles, runs, and produces the output the docs claim.

Delivery: the customer owns the generated code in their own repository. No vendor lock on a public artifact. Recurring revenue is the maintenance package, not the codegen: regenerate plus conformance plus drift on every spec change.

Taste becomes rules. A written DX specification is derived from studying real exemplars (Stripe, Vercel, Polar, Metronome, Autumn, Cloudflare and others) and every rule in it must be checkable. One house style, configurable at the edges. We do not clone a customer's chosen exemplar; that multiplies the matrix and kills the conformance guarantee.

Language freeze holds. TypeScript and Python execute. Go stays generated only and is labeled outside the conformance guarantee. We sell proof, and there is no proof in a language we do not run.

The verification work built to date is not discarded. `audit` and `diff --observe` become the maintenance package. `trust` and patrol stay lab and evidence. The 70-incident corpus is repurposed as the generator's regression suite: every wild failure becomes a rule our generated output must not violate. A competitor's generator has not been tested against those traps.

Still refused: hosted control plane, accounts, billing, dashboards, new execution languages, cloning a customer style, selling a kit whose conformance suite does not run.

## Generated Python is sync first (2026-08-21, kit K5)

Generated Python ships both a sync `urllib` client and an async `httpx` client from the same IR. Sync is the default import. Both share types and both execute against HTTP. A second Python client we do not run is PY-02's type-only lie.

TypeScript is already async (`fetch`). Python is the second language the harness already executes.

## Python floor is 3.9 (2026-08-21, kit K10.5)

Generated Python targets the floor in `python.floor` (default `3.9`). On 3.9 the generator emits `Optional[X]` and `Union[...]` at every evaluation site and every annotation. `from __future__ import annotations` is not enough: `typing.get_type_hints` re-evaluates those strings. Module-level aliases and functional `TypedDict(...)` are evaluated at import time and must not use PEP 604 `|`. Object TypedDicts are emitted before aliases so a name such as `BenefitCustom` exists before `Benefit = Union[...]`.

On a 3.10+ floor the generator may emit `X | None`. The generated `pyproject.toml` sets `requires-python` to that floor.

Verification never calls bare `python3`. It runs `uv run --python <floor>` (and the high end of the range when the lab asks for both). A parse-only check does not count as compile.

## Python async (2026-08-21, human decision)

Efe decided: the kit ships both a sync and an async Python client, and both are proven against live HTTP. The product sentence is agent readiness, and Python agent runtimes (FastAPI, MCP servers, orchestration frameworks) are predominantly async. A kit that cannot be awaited is not agent ready in Python.

This supersedes the K5 "sync only" line. Sync shipped first and stays. Async is a gate, not an option: no async surface ships without the same wire tests the sync surface passes. The language freeze is untouched; this is one language, two call styles.

## Pricing (from sourced analogues, 2026-08-20)

- Audit: $5k
- Wedge kit (TS + MCP + harness): $22k
- Full kit (+ CLI + second language): $42k
- Retainer: $6k–$8k / month

## Rejected

- Hosted AI control plane (Gram already sits there).
- Fabricated testimonials.
- Competing with Mintlify on docs.
- Treating Stainless as a live vendor. New signups closed 2026-05-18.

## Polish freeze (2026-08-22)

A model may improve generated surfaces, under a freeze. It never runs in the build path. It runs once per unit, its output is committed to `lockstep.lock`, and every later generate reads the lockfile. Same spec plus same lockfile produces identical bytes. Without the lockfile the output is the unpolished deterministic form, which is a documented difference, not a defect.

The model may only change prose: doc comments and descriptions. It may never change a signature, a type, a name, a body, a file layout, or anything the four claims test. Names are frozen by the same lockfile but are produced by the deterministic naming policy, not by the model.

The lockfile records, per unit, the source hash, the polish version, the model id, and the prompt hash. A unit whose source hash is unchanged is reused verbatim and is immutable. A changed unit is re-polished alone. Upgrading the polish version is opt-in and produces a reviewable diff.

The model is never shown a competitor's source, comments, or documentation prose. It is shown our own IR, our own dx-spec rules, and statistics derived from the naming corpus. Lessons, never text.

## Source-only TypeScript kits (2026-08-23)

Generated kits ship `sdk.ts` as the public entry. The `package.json` `exports` map points `types` and `default` at `./sdk.ts`. Node 22+ strip-types is the supported consumer. There is no kit `dist` and no `tsx` dependency. PKG-01 scores that contract: the export path is `./sdk.ts`, and the constructor does not use parameter properties.

## Python import name is sdk (2026-08-23)

The wheel and project name is the slug. The import name is `sdk`. That is intentional: the import stays stable when the title or slug changes. `generatePyProject` keeps `py-modules = ["sdk"]`. Do not rename `sdk.py` to the slug. Generated README and examples say `from sdk import ...`. The README names the pip slug and the import.

## Classic MCP mode is opt in (2026-08-24). This narrows the code mode rule

Earlier this file said code mode is the mode. That reasoning came from a 2500-endpoint vendor, where a flat tool list is about a million tokens before the agent has done anything. It does not hold for a twelve-operation API. There, a plain tool list is the more direct call: the model reads the tools it already has instead of writing JavaScript to find them.

Code mode stays the default. Classic mode is selected explicitly, by `generate.mcp: classic` in the project file or `--mcp classic` on generate. The generated kit records the mode in its own `lockstep.yaml`, so a stranger regenerating from that folder gets the surface that shipped.

The cap decides which mode an API may use. Classic mode refuses a spec with more than 15 operations at generation time and names the count and the cap. It does not truncate: a kit that quietly drops operations is a lie about the SDK. Above the cap, code mode is the only mode.

Classic tools are real tools. Input schemas come from the IR, with path, query, header, and cookie params at the top level and the request body under `body`. Every tool calls the same generated SDK method the CLI and code mode call. Claim 3 follows the mode: on a classic kit, `lockstep check` compares tool JSON to SDK JSON.

## Generated streams do not reconnect (2026-08-24)

Generated SSE clients read the live response incrementally and record the last
dispatched event id. They do not reconnect after a drop. Retry policy depends on
whether the caller can tolerate a replayed event, and a generated client cannot
know that. Resume state is explicit per call: TypeScript accepts
`RequestOptions.lastEventId`, and Python accepts `last_event_id`. The recorded
client property is observational and is never applied to another stream
automatically. A GET SSE operation with a request body is rejected during
generation because the TypeScript fetch transport cannot send it without
breaking cross-surface fidelity.

The async Python client opens its stream with `send(stream=True)` and closes the
response and session itself. `httpx.AsyncClient.stream` was rejected: its cancel
scope must be exited by the task that entered it, which an abandoned async
generator cannot promise. Python `stream()` objects must be consumed inside
`with` or `async with`; `iterate()` supplies that managed scope for callers.

## GraphQL is a second input format, and it stops before generation (2026-08-24)

OpenAPI stays input. So is GraphQL SDL now. The IR stays the public shape: `src/graphql.ts`
reads SDL and produces the same `ApiIR` the OpenAPI front end produces. There is no second
IR and there will not be one.

What landed: SDL to IR, naming, Relay pagination read into `Pagination`, and a reference
server that answers a single POST. What did not land: generation. `lockstep generate` refuses
a `.graphql` file by name rather than failing as a YAML parse error. The two vendors that
were skipped for being GraphQL-only, Linear and Shopify, are still skipped, because a
published-client audit needs a kit and there is no kit.

### The one IR extension

`Operation.graphql` is `{ document, field }`. It is the only field added, and it is added
because the IR could not express the thing that makes GraphQL GraphQL: the request is a
document, not a route. Everything else bent without breaking.

- `resource` fits. It is read off the type graph, not off the field name.
- `operation` fits. Method is `post`, path is the endpoint, kind comes from the shape pass.
- `Schema` fits. Non-null is `nullable: false`, a list is an array, an input object is an
  object, a union is a union with `__typename` as the discriminator.
- `Pagination` half fits. See below.

The document could have been smuggled in as a body property typed with a one-value enum.
That was rejected: it makes the caller pass the query text, which is a bend, not a fit.

### Selection depth is one, and the document and the schema come from one walk

A GraphQL response carries exactly the fields the document asked for. The response type is
therefore a property of the document, not of the schema. So the compiler emits both from one
walk: scalars and enums are selected, a nested entity is selected by `id`, and a nested
connection is left alone. Every operation that touches a type sees the same shape, so the
shape keeps the type's name and lands in `ir.schemas` once. `Issue.children` is dropped from
the canonical `Issue`, because selecting it reopens the cycle through a page of issues.

Objects are `additional: false`. A GraphQL response cannot carry a field nobody asked for.

The cost is real and is not hidden: `IssuePayload.issue` is `{ id }`, so a create tells you
what it made but not what it looks like. A selection depth knob is the next lever, not a
second IR.

### Naming reads the type graph, then falls back to the shape pass

A resource is named after the entity a field returns. A connection is read through to its
node type, and a mutation payload is read through to the one entity it wraps, so `issues`,
`issue`, and `issueCreate` all land on the `issues` resource. Only a payload that carries
nothing but `success` has no entity, and only then does the field name decide.

When the field name decides, the shape pass peels the verb the way it peels a verb leaf off
a path, and then reads the head from the front. That direction is the difference between the
two formats: a REST path runs parent to child left to right, so its entity is the last
segment, while a GraphQL field runs `entityQualifierVerb`, so its entity is the first.
`organizationCancelDelete` is an organization operation. Reading it from the back produced a
resource called `cancels`. On Linear's full published schema this rule is the difference
between 183 resources and 118.

### Relay pagination fits the request and not the response

`Pagination` records a Relay connection without a new style: `style: "cursor"`,
`param: "after"`, `limitParam: "first"`, `itemsPath: "$.nodes"`,
`cursorPath: "$.pageInfo.endCursor"`. The fields are right. The consumer is not, and three
things break, all in `src/paginate.ts`:

1. `itemsFromPage` matches a fixed list of envelope keys and ignores any other `itemsPath`,
   so `$.nodes` reads as zero items and a first page looks like the last one.
2. `pageExhausted` stops when the cursor is empty. A Relay `endCursor` stays non-null on the
   final page. The stop condition is `pageInfo.hasNextPage`, which the IR has no field for.
3. `nextPageUrl` writes the cursor into the query string. A GraphQL cursor is a variable in
   the request body, and a query string cursor is ignored by the server.

So: cursor is the right style, and the second style is not needed. What is needed is a
termination signal on `Pagination` (a `donePath`, read as "more pages" rather than "cursor
present") and a pager that puts the cursor where the transport says. An `edges`-only
connection is a fourth gap: its items sit at `$.edges[].node`, and `itemsPath` is a dotted
string that cannot say that.

### The reference server dispatches on the body

`matchOp` reads method and path. Every GraphQL operation is `POST /graphql`, so on a GraphQL
IR the server reads the document's root field instead, with the same lexer the parser uses,
and answers 200 with `errors` for an unknown field the way a GraphQL server does. Transport
failures stay transport failures: no token is 401, wrong route is 404, unparseable body is
400. The REST path is untouched.

SDL declares no endpoint and no security scheme. The endpoint defaults to `/graphql` and auth
defaults to `bearer`. Both are defaults, not readings, and both are options.

### The four claims

Three of the four are reachable and one is not, and none of them are claimed today, because
none of the generated surfaces send a GraphQL request. The blocker is one shape: every
emitter builds `method, path, body` and sends `body` as the whole payload, where GraphQL
needs `{ query: document, variables: body }` on the way out and `data[field]` on the way
back. Until TypeScript, Python, the CLI, and MCP all do that, "SDK equals HTTP" has nothing
to compare.

"Documented examples run" is the one that does not simply fall out. A GraphQL error arrives
as HTTP 200 with an `errors` array and a partial `data`, so an example that "ran" and an
example that failed are the same status code. Either the generated clients raise on `errors`,
which is a house rule the four claims must then state, or the docs check has to read the body.

Generated GraphQL surfaces sit where Go sits until that work is done: outside the conformance
guarantee. Naming that is better than shipping a kit whose suite does not run.

### No parser dependency

`graphql-js` was not added. The type system grammar is small, this repository keeps two
runtime dependencies, and a lockfile change is not worth a second front end. `src/graphql.ts`
carries its own lexer and parser and reads Linear's full published schema, 51k lines and
1.28 MB, into 541 operations and 118 resources in under 100 ms. If executable documents or
schema directives ever have to be interpreted rather than skipped, that is when the
dependency earns its weight.

## Webhooks are in the IR (2026-08-24). This reverses the depth-phase line

The depth phase said webhooks stay out until a decision revisits them. This is that decision: the owner asked for inbound webhooks and a generated signature verifier, so the deferral ends.

A webhook inverts direction. The customer receives it. So it is not an `Operation` and it does not live under `resources`. `ApiIR.webhooks` is a separate field holding `events` and an optional `signature`. Every pass that walks operations, method emission, CLI verbs, the MCP catalog, pagination, scenarios, and wire compare, assumes something callable, and every one of them would be wrong on a webhook. A separate field keeps them correct by construction instead of by a guard in each. Webhooks are not counted in `source.operationCount`.

OpenAPI describes no signature scheme, so `lockstep.yaml` declares it under `webhooks.signature` and the compiler never guesses per vendor. The project file already holds every fact OpenAPI cannot express, and the secret's environment variable name is a deployment fact rather than an API description. A customer spec is a claim under test; we do not read a security contract out of it. A spec extension was rejected for the same reason it would need a per-vendor allowlist, which is the guessing this rule forbids. The generated kit's `lockstep.yaml` round trips the block so a regenerate from the kit folder keeps the verifier.

The verifier fails closed and never returns a value that means unverified. Missing signature, missing secret, a prefix naming another algorithm, a missing or unreadable or stale or future-skewed timestamp, a digest of the wrong shape, and a digest that does not match are all rejections. Comparison is constant time. The secret and the signature are never logged, and the emitted config carries only the environment variable name.

A signed timestamp is required, not optional. `signedPayload` must name `{timestamp}` and `{body}`. A signature over the body alone replays forever, and a kit whose verifier can be replayed is not proof. GitHub's timestamp-free scheme therefore cannot be expressed today; that opt-out is added when a customer with a fixed legacy scheme asks, not before.

Hex digests only, and one signature per delivery header. Stripe-style structured headers that pack `t=` and several versioned signatures into one value need a per-vendor grammar and are refused rather than half-parsed. Base64 was dropped for the same reason as any unused knob.

TypeScript and Python get a verifier. Go does not. The language freeze is untouched: there is no proof in a language we do not run, and an unexecuted constant-time comparison in a security path is worse than an absent one.

## HTTP QUERY, and no operation is dropped in silence (2026-08-24)

The compiler models six methods: get, post, put, patch, delete, and query. OpenAPI 3.2
names `query` as a path item operation, and QUERY is a safe, idempotent read that carries
a request body. That is one method, not a new language and not a new surface, so the
language freeze is untouched.

QUERY ships across every surface or not at all. A QUERY operation executes on the reference
server, the generated TypeScript client, both generated Python clients, Go, the CLI `--body`
flag, and MCP execute. `test/http-query.test.ts` proves TypeScript, sync Python, async
Python, the CLI, and MCP execute all agree with HTTP for one QUERY call against a real
server. The generated transports treat QUERY as safe: it carries no idempotency key,
because a key on a read is a claim about a write that never happens.

A QUERY operation classifies as an action. Pagination is not attached to it, `diff --observe`
does not probe it, and `trust` does not auto-probe it, because all three would have to send a
body to read. GET keeps that ground. That is fail closed, not a gap we hid.

Every path item entry the compiler refuses is recorded on the IR as `omitted` and printed by
`inspect`, by `check`, and in the generated README. `head`, `options`, and `trace` stay
unsupported, and now they are named. A kit that silently covers less than the spec is a
fidelity failure, and fidelity is the dominant property.

## An idempotency key is the caller's, never the client's (2026-08-25)

Generated clients used to mint a UUID when a write carried no key. That is worthless and it is
worse than nothing. A key the SDK invents dies with the process, so the retry that matters, the
one after a crash or a lost response, arrives with a fresh key and buys a second payment. It also
converted a server that would have refused a keyless write into one that quietly executed it
twice. On top of that the lookup was case sensitive, so a caller passing the spelling the spec
declares, `Idempotency-Key`, got a second header appended next to it. In Python that was worse:
urllib capitalizes header names, both spellings collapsed to one slot, and the caller's key
disappeared entirely.

The rule now, written once in `src/generate.ts` and emitted into both languages: find the key the
caller supplied under any casing, remove that entry, and write it back under one canonical
`idempotency-key`. With no key, send none and let the server fail closed.

Retries follow from the same rule. Without a key an ambiguous failure on a POST or PATCH must not
be replayed by us, so the default retry budget for a keyless unsafe request is zero. Methods the
spec declares idempotent, PUT and DELETE, keep theirs: repeating them is safe by definition.

Not done, and deliberately: making the key a required parameter rather than a required member of
an optional bag, the way Fern does it. It would catch the omission at compile time, and on the
Natural spec `Idempotency-Key` is required on 42 of 58 write operations. The cost is not the type.
It is that `headers` sits after the optional `query` slot in both emitted signatures, so a spec
with both would emit a required parameter after an optional one, which is illegal in TypeScript
and in Python. Fixing that means reordering the generated contract, which moves every positional
call the CLI, MCP classic, the pagination wrappers, the scenario runner, and the docs examples
construct. And the surfaces would have to follow: `lockstep check` proves the CLI equals the SDK,
so a CLI that can still run a keyless write would break claim 2. Revisit as a contract change with
its own conformance pass, not as a rider on a transport fix.

## A cursor may live inside an envelope, and hasMore is not this fix (2026-08-25)

`meta.pagination.nextCursor` is a shipped fintech shape. Both halves of the reader missed it:
`listCursorPath` never descended into an envelope, so the IR carried no cursor path, and the
emitted fallbacks (`looseNext`, `_loose_cursor`) had the identical blind spot, so neither half
could catch the other. Every paginated list in such a kit ended after page one, with no
exception and no warning. That is a money bug: a remediation loop that lists payments to see
whether one landed cannot see a payment on page two, concludes it never happened, and resends.

`CURSOR_ENVELOPES` (`""`, `meta`, `data`) is now the one list of holders a `pagination` block may
hang under, exported next to `CURSOR_KEYS` and read by the parser, by the harness walker, and by
both emitted fallbacks. Adding a fourth wire shape means adding a name to that list, not a fourth
branch in four files.

`hasMore` is deliberately not read. The bug is a reader that never finds the cursor, and a
stronger termination signal does not fix that; shipping both at once would make the row count
unattributable. A declared boolean also changes when a loop stops, and a spec that declares
`hasMore` while the wire omits it would end the walk on page one, which is the same money bug
from the other side. Fail closed there means "keep walking", which makes the field advisory, and
an advisory field does not earn an IR field plus four emitters plus a reference server field.
If it lands later it is `Pagination.morePath`, filled by a `MORE_KEYS` scan over the same
`CURSOR_ENVELOPES` holders, breaking only on an explicit `false`, emitted by the reference server
and read by `pageExhausted` so the oracle and the client agree.

## The request body carries its content-type, and an unencodable body is refused (2026-08-25)

Parsing collapsed every request body to `op.body` with no encoding, so a spec whose body is
`application/x-www-form-urlencoded` still emitted `JSON.stringify` with `content-type:
application/json` in every client. The reference server read the same JSON, so the four claims
passed on the wrong wire: a closed-loop miss where two spec-derived surfaces agreed on a format no
real Stripe or Twilio endpoint accepts, and the generated client could not make one write call.

`Operation.bodyEncoding` (`json` or `form`, absent means json) is the one decision, produced by
`bodyEncodingForContentType` in `src/ir.ts` next to `HTTP_METHODS`. The parser reads it, and every
surface that sends a body reads it once: TypeScript with `URLSearchParams`, both Python clients and
the harness oracle with `urllib.parse.urlencode`, Go with `url.Values`, and the CLI and MCP through
the same generated method. The reference server parses a request by its incoming `Content-Type`, so
a form write round-trips as form fields instead of one garbage JSON key. `test/form-encoding.test.ts`
drives HTTP, TypeScript, both Python clients, and the CLI against a real server and asserts the form
Content-Type on the wire, not just that the surfaces agree.

`multipart/form-data` bodies are sent as text parts (a binary field is stringified, not streamed),
and a string-only body is comparable across every surface because form marshaling returns it
unchanged. `application/octet-stream` stays on `ir.omitted`, named by `inspect`, `check`, and the
generated README, never sent as JSON. The silent JSON fallback was half the bug.

Flat form fields only. Stripe sends deep bracket notation (`card[number]=x`, `items[0][price]=y`),
and a flat `urlencode` of a nested object serializes to `[object Object]`, which is a silent wrong
wire, worse than a named gap. So a form body with any non-scalar field is refused into `ir.omitted`
with that reason rather than flat-encoded wrong. Bracket-nested encoding is the follow-up: it needs
a recursive encoder shared by the emitters and the harness oracle, a matching parser on the
reference server, and its own conformance test proving the nested round trip against a real Stripe
sandbox before any nested form op is generated again.

## An independent oracle breaks the spec-shared blind spot (2026-08-25)

The four claims prove the client against a reference server we generate from the same spec that
generated the client. That is a closed loop: a spec misread lands on both sides, both misread it
the same way, and `compare` scores it green. This shipped. A paginator and the reference server
shared one blind spot, both stopped at page one, and the run was green. A server written by humans
from the real API, not derived from the spec, is the tie-breaker.

`check --against <url>` proves the claims against that independent oracle. `check --emulate
<service>` drives the optional `emulate` peer (github.com/vercel-labs/emulate) to stand one up; it
is a peer, never a hard dependency, because it is fourteen services and heavy, and when it is not
installed the flag fails with a message pointing at `--against`.

Two phases. Phase one discovers coverage: the oracle implements only a subset of the spec, so we
probe which operations it answers. A 404 or 501 (or a transport error against an otherwise
reachable oracle) is an emulator gap, recorded, out of the vote, and unable to fail the run. This
is the load-bearing safety: the oracle's incompleteness must never cause a false red. The whole
oracle being unreachable is the one hard error, so a dead URL fails loudly instead of passing
green on zero covered operations.

Phase two votes on covered operations across three sources: the generated client (SDK), the
generated reference server, and the independent oracle. The oracle is the heavier vote because it
is written from real behavior and we are new.

| client vs oracle | reference server vs oracle | verdict |
| --- | --- | --- |
| agree | agree | green |
| agree | disagree | red, our reference-server bug |
| disagree | (either) | red, client bug |

The generated server alone can never outvote the independent oracle on a covered operation: when
the client agrees with the oracle and the server disagrees, the server is wrong, not the oracle.
When the client agrees with the generated server but both disagree with the oracle, the oracle
still wins and it is a client bug.

Scope held deliberately: the vote runs GET operations only. Reads are where the oracle-as-truth
matters and a read never mutates the caller's live oracle, matching the GET-only rule `patrol` and
`diff --observe` already follow. The vote reuses `harness.compare`, twice over the same oracle
observations (client as other, then reference server as other), rather than a second comparator.
Spec-vs-oracle schema findings are reported informational, not a vote: they are a spec problem, not
one of the three sources disagreeing. Claims 2 through 4 (CLI, MCP, docs) are unchanged and stay on
the local check; the independent oracle changes what claim one calls truth, which is the claim the
blind spot lived in.

## The strict typecheck runs where the kit is consumed, and an unrunnable gate is a FAIL (2026-08-25)

PR #9 made claims 2 and 3 strict typecheck the generated `sdk.ts`, `cli.ts`, and `mcp.ts` as one
program instead of transpiling them. It shipped with a hole: `strictTypeErrors` returns undefined
when node's ambient types do not resolve, and `runLocalCheck` read that as an empty error list. So
the gate protected the development checkout and nobody else. After `pnpm pack`, `@types/node` was a
devDependency, resolved from neither the installed package nor the consumer root, and a clean
install reported four green claims with the typecheck never run. Twenty-two `Cannot find name
'process'` and one unresolved `node:vm` are the whole missing surface; the gate saw none of it
because it never started.

Two changes, and both are needed. `@types/node` is a dependency now, so the anchor at
`import.meta.url` resolves it out of lockstep's own tree in a packed install and the gate runs
where the kit is actually consumed. And undefined fails closed: claims 2 and 3 report `strict
typecheck unavailable`, the result is FAIL, and the command exits 1. `generation-lab.ts` already
treated undefined that way. `check.ts` was the one caller that did not, which is why the false
green existed at all.

Only the dependency would have been a narrower hole, not a closed one: a vendored install, a
bundler, or a stripped tree still yields undefined, and undefined would still have read as clean.
Only the loud skip would have left every packed install permanently reporting an unknown, which
trains a reader to scroll past the one line that matters. Together the skip is rare and honest.

Shipping our own ambient declarations was refused. The missing surface is not only `process`: the
generated MCP imports `node:vm` and the generated webhook verifier imports `createHmac` and
`timingSafeEqual` from `node:crypto`. Hand-writing those means hand-writing `Buffer`, in the one
path where a constant-time comparison has to be right, and a declaration we wrote wrong makes a
genuinely wrong call typecheck clean. That is the disease the gate exists to cure, reintroduced
one layer down, and it drifts every time the generator emits a node import nobody added to the
shim.

The cost is real and is written in `docs/limitations.md`: every consumer installs `@types/node`,
and under npm's flat layout that can hoist node globals into a project that declared none. Under
pnpm it stays inside lockstep's own tree. That is the price of a gate that runs.

Claims 2 and 3 now say `strict typecheck clean` when the gate ran. `test/install.test.ts` asserts
that string in the packed-install output, so a future change that quietly stops typechecking a
consumer's kit turns that test red instead of passing.

Claim 4 was the third site of the same disease. `src/docs-run.ts` transpiled each documented
TypeScript example and ran it, so an example with wrong annotations printed the documented JSON
and scored green. It typechecks now, against the generated `sdk.ts`, before it runs. Errors inside
`sdk.ts` are filtered out and left to claims 2 and 3, so one known generator bug is reported by one
gate rather than by three. `strictTypeErrors` moved to `src/typecheck.ts` for that, because
`check.ts` already imports `docs-run.ts` and the alternative was an import cycle.

## A GraphQL `errors` array is a failure, and it carries its partial data (2026-08-25)

The GraphQL entry left one question that the transport work does not answer on its own. A GraphQL
failure is HTTP 200 with an `errors` array and possibly a usable `data`, so an operation that ran
and an operation that failed arrive with the same status, and claim 4 has nothing to read.

The rule: a non-empty `errors` array is a failure on every surface, whatever the status code and
whatever `data` came with it, and the failure carries the partial `data`. `src/graphql.ts` holds
the one reader, `readGraphqlResponse(body, field)`. It returns `data[field]` or throws
`GraphqlError`, which carries `errors` and whatever `data` arrived. A `data[field]` of `null` that
nobody complained about is a value. A `data[field]` that never arrived is a failure. Non-2xx never
reaches the reader: a transport failure stays a transport failure, as already written.

### Why not leave the client conventional and have the harness read the body

That puts the knowledge in the thing we run and not in the thing the customer runs. The four
claims exist to test a surface, not to compensate for one. Two of them, "CLI equals SDK JSON" and
"MCP execute agrees with the SDK", compare surfaces to each other and never see the docs check, so
a rule that lives only in the harness does not reach them at all. And a shipped client that returns
a value from a call the server complained about is the quiet lie the rest of this compiler exists
to prevent. Fidelity is the dominant property. It is not a property of the test bench.

### Why not raise only when the requested field's data is absent

It reads well and it does not survive contact with the code.

The IR cannot answer the question. `wrapLike` re-applies a non-null wrapper only to a schema that
carries `nullable`, and a named composite compiles to `{ kind: "ref", name }`, which does not. So
`issue: Issue!` and a nullable `issue: Issue` produce the same `success` schema, and the reference
server answers a missing entity with `data: { issue: null }` where the spec's null propagation
wants `data: null`. A verdict that turns on that difference needs a nullability the IR does not
carry and a propagation the server does not do. That is true on our own server before it is true
on a customer's.

The data does not carry the answer either. `test/graphql.test.ts` arms a resolver failure on
`Issue.assignee` and compares the two bodies over real HTTP: the `data` is identical, because a
nullable field reads null whether nobody was assigned or the resolver threw. Only `errors` differs.
Separating the two means walking `errors[].path` against the emitted selection in four surfaces to
answer what `errors.length` already answered.

And it invents a third outcome. The CLI has an exit code and a JSON document. MCP execute has a
result or an error. Carrying value-with-complaint across four surfaces means a GraphQL-only
envelope, and then "CLI equals SDK JSON" is comparing a shape that exists for one input format.

Its motive was right and is kept. The data is not discarded, it rides on the error as
`GraphqlError.data`.

### Raising is not the odd choice it looked like

The premise that raising diverges from the ecosystem is wrong. `graphql-request` throws
`ClientError` when `result.errors` is a non-empty array and hands the whole response, partial
`data` included, to the error. Apollo Client's default `errorPolicy` is `none`, which discards the
partial data and reports the error; keeping it is the opt-in `all`. Python `gql` raises
`TransportQueryError` carrying both. Returning partial data on a complaint is the configured
behavior, not the default.

### What stage five must do to honor it

1. Every emitter sends `{ query: document, variables: body }` and unwraps through one reader per
   language, not four hand-written unwrappers.
2. TypeScript and Python get the `GraphqlError` equivalent, carrying `errors` and the partial
   `data`. The CLI exits non-zero and prints both. MCP execute returns an error result carrying
   both.
3. `errors` is never mapped onto a synthetic HTTP status. Retries key off status, 200 does not
   retry, and a resolver failure dressed up as a 500 puts a mutation back on the wire. A lost read
   is recoverable. A repeated `issueCreate` is not.
4. "Documented examples run" needs no GraphQL branch. `runDocsExamples` reads the example process's
   exit status, and under this rule an example that met `errors` exits non-zero.

The reference server already answers the three shapes to test against: `errors` with no `data` for
a document it refuses, `errors` with the field null for a missing entity, and `errors` beside
usable data through `armFieldError`, which is fault injection in the same style as `armRateLimit`
and `armConflict` because a resolver failure has no other way to happen on a server with no
failing resolvers.

## Code-mode MCP runs untrusted execute out of process (2026-08-25)

The generated code-mode MCP evaluated caller JavaScript with `node:vm` and `timeout: 4000`,
handing the code a live `client`, the `Client` class, and an `options` object that carried the
bearer token. That is not a sandbox. Three reachable paths returned the token for the kit's live
payments API: `options.token` and `client.options.token` were in the sandbox directly (TypeScript
`private` is erased at runtime, and the field is enumerable, so `JSON.stringify(client)` leaked it
too), and `this.constructor.constructor('return process')().env.LOCKSTEP_TOKEN` walked the
sandbox global's host prototype to the host `Function` and read the environment. The timeout
bounded duration, not access, and does not even bound async work: an escaped `async` function
returns immediately.

`node:vm` cannot be made a boundary while the sandbox holds a live client. In-vm literals are
confined to the vm realm, but any host object placed in the sandbox reopens the host realm through
`x.constructor.constructor`, and code mode exists to hand the code a live `client`. A membrane over
every reachable object is the abandoned `vm2` design; blocking the one quoted escape while leaving
`options.token` readable would look fixed and not be.

Rejected: keep `vm` and remove the token from the same realm. False. Even with the token gone from
the sandbox, the host escape yields the whole `process` (`fs`, `net`, `child_process`), which is
worse than the token, so an in-process design cannot survive an attacker who knows it.

Rejected: drop the sandbox and make `execute` refuse arbitrary source for a constrained call form
the server validates against the IR. That gives up the composition that makes code mode worth
having, and AGENTS.md holds code mode as a mode. Classic mode already is the validated-call answer
and stays opt in.

Chosen: run `search` and `execute` in a `worker_threads` worker whose environment carries no token.
The worker's `fetch` is forwarded to the parent, which holds the token, attaches auth only when the
request origin is the API's own, and performs the call. The default client is constructed with a
public ambient marker (`__lockstep_ambient_credential__`) that the parent swaps for the real token;
a client the caller builds without a token carries no marker and stays unauthenticated, so a
deliberate 401 is still reachable and claim 3 still holds on the wire. An escape reaches a worker
whose env and realm hold no credential, and the origin gate stops an escaped call from posting even
the marker to another host. The environment is read per call, not at import, so the token is never
captured in a module constant. The worker is created with `eval: true` from a static source and
imports the generated `./sdk.ts`; the kit adds no dependency.

Residual, stated plainly: the worker is a full Node realm, so escaped code can still read the
machine's disk and open sockets under the same user, and can drive same-origin authenticated
requests through the proxy during the 4s window. What it cannot do is read or exfiltrate the bearer
token, which is the asset that moves money and persists. Containing filesystem and network reach
needs OS-level sandboxing a portable generated kit cannot assume. A per-call worker costs a spawn
plus an SDK import; a pool is the upgrade if throughput matters. SSE inside `execute` is buffered by
the proxy, which the 4s cap already precluded for long streams. Classic mode never evaluated caller
source and is unchanged.

## Every shape gets a name, and the two truncation caps are gone (2026-08-25)

`tsType` inlined every object into one expression, so it carried two caps whose only job
was to stop that expression exploding: anything past depth 8 became `unknown`, and an object
with more than 48 properties became `Record<string, unknown>`. Neither had a test. They were
not two decisions, they were one design choice showing twice. On Adyen's Checkout spec the
second cap turned `CreateCheckoutSessionRequest`, a 63 property payment body, into an open
map. That is not a style problem, that is the request body of a payment being untyped.

An object with at least one property now registers its rendered body in the emitter's type
registry and returns the name. The root is the surface namespace, plus the method alias,
plus `Response`, `Body`, `Params`, or `Error`; each step down appends the property name, or
`Item` through an array, or the status code under `Error`. `PaymentsListResponseDataItem`
is ugly and unambiguous, which is what a lockfile based product needs.

Names come from the position, never from a counter over the file. The namespace and alias
pair is unique by construction where the resource name was not, so the
`TransfersCreateBody_2` family is retired: two writes in one shape pass resource under two
namespaces now read `CancelsCreateBody` and `RefundsCreateBody`. A suffix that moved when an
unrelated operation was added would have broken `lockstep.lock` and `diff`. Suffixes that
remain come from two component schemas in the spec sharing a base name, which we keep,
because merging them would be a lie about two different types.

Recursion terminates on schema identity rather than on a depth counter. A schema already
open on the path closes on its own name, so a cycle compiles as a recursive interface
instead of being cut to `unknown` at an arbitrary depth.

Union variants are not hoisted. A member of a `oneOf` has no property name to be named
after, and a positional name would move when the spec reorders the union.

Python is the same layer, not a second one. `pyType` takes the same context and registers a
TypedDict under the same name, so both kits name one shape one way. Placement is not order
sensitive: a class body annotation is a string under `from __future__ import annotations`,
and the functional `TypedDict(...)` form, which is evaluated at import, quotes what it names.

Two things follow only because each shape is now written once. `Operation.errorBodies` holds
the declared 4xx, 5xx, and `default` schemas, so `ApiError.body: unknown` has a name to be
cast to, and property prose from the spec is emitted as field doc comments. Both would have
been copied at every use site under the old design. Python gets the error alias and not the
prose: a TypedDict field has nowhere to put a docstring.

## Types render from a TypeNode layer, and generation proves it compiles (2026-08-25)

Six independent-emulator diagnostics showed the generator emitting TypeScript that does not compile: duplicate-identifier interfaces, cursor typing slips, required params defaulted to `{}`. These were not random. They are the `Schema` to string collapse done ad hoc at sixteen call sites in three languages, where two string builders can contradict each other and a sanitized name can silently collapse two distinct parameters into one.

Two decisions, taken with the owner through a decision session.

First, a canonical rendered-type layer, `TypeNode` (`src/typenode.ts`), sits between the input `Schema` and the emitted string. `Schema` stays the parser's output, faithful to the spec, untouched. A type is built once as data and rendered once, so a call site moves onto `TypeNode` one at a time. An object node keys its fields by wire name, which makes a whole bug class unrepresentable: three range filters `DateCreated`, `DateCreated<`, `DateCreated>` no longer sanitize onto one identifier, they render as three distinct properties (quoted when not a plain identifier) and each reaches the wire. `Schema` extension was rejected: it would mix the input model with render concerns and dirty parsing. A big-bang emitter rewrite was rejected: no compile gate to catch a regression, which is exactly the failure this fixes.

Second, generation proves the kit it wrote compiles. `generate` strict-compiles the emitted surfaces and says so: a clean kit prints so, a broken one writes `COMPILE.md` naming the count and top codes and exits non-zero. This is the loud-flag half. The census keeps the hard zero-error gate; the customer path stays loud rather than fail-closed until the census reaches zero, because most current errors are cosmetic pagination slips and refusing the kit would make the tool unusable on real specs today. It tightens to fail-closed once the census is green.

## Logical-error response envelopes throw, and versioned Accept is echoed (2026-08-25)

Two response-semantics bugs, both fixed by reading what the spec already declares.

**S5, logical errors swallowed.** Some APIs return HTTP 200 with a body that itself
reports failure (Slack: `{ "ok": false, "error": "..." }`). Checking only the HTTP status
hands a failed body back as success. The spec declares the discriminator: a 200 response
whose schema is an object with a **required boolean property `ok` or `success`**. When it is
present, the generated client parses the body, and if that discriminator is literally
`false` it throws a typed `LogicalError` instead of returning. Detected from the spec, never
hardcoded to Slack: `logicalErrorDiscriminator` in `src/generate.ts` reads `Operation.success`.

The detection rule was loosened from the "required boolean `ok`/`success` **plus** an
`error`/`errors` field" heuristic to just the required boolean discriminator, because
slack.json declares `required: ["ok"]` with `ok` a boolean (`enum: [true]`) on every one of
its 174 success templates and carries **no** `error` property on the success schema (the
error string only appears on the failure body at runtime). Requiring the error field would
match zero Slack operations. A required boolean `ok`/`success` on a 2xx response is itself a
strong, machine-detectable signal; the runtime throw fires only when the value is `false`,
so an honest `{ ok: true }` still returns. Specs that do not declare the discriminator get
the unchanged status-only behavior.

**S6, versioned Accept header.** Some APIs serve success under a versioned vendor JSON media
type (MongoDB Atlas: `application/vnd.atlas.YYYY-MM-DD+json`) and reject bare
`application/json`. `successFromResponses` in `src/parse.ts` now detects such a key in the
response content map (a media type ending `+json` that is not plain `application/json`),
records it on `Operation.successMediaType` (newest dated version wins, ISO dates sort
lexically), and the client sends that exact media type in the Accept header. Bare-JSON
operations are unaffected.

One latent crash surfaced on the way: `asObject` (`src/schema.ts`) recursed forever on a
ref cycle through union variants. It never terminated on large specs like Atlas; a seen-set
cycle guard closes it, which is what lets the Atlas kit generate at all.

## GraphQL generation landed, and the errors follow GraphQL's own semantics (2026-08-26)

The 2026-08-24 boundary ("GraphQL stops before generation") is deleted. The emitters honor
`Operation.graphql`: the client sends `POST {query, variables}` from a per-operation document
table, unwraps `data[field]`, and the four claims run against the GraphQL reference server.
Linear and GitHub full schemas strict-compile; the Linear slice passes all four claims.

Error semantics match GraphQL, not REST: a response with `errors` beside usable partial
`data` RETURNS the data and attaches the errors to `lastResponse.graphqlErrors`; only a
response with no usable data throws the typed `GraphqlError`. Chosen over throw-on-any-error
because partial data is a first-class GraphQL outcome, and over returning an envelope
because it would change every method's return type.

Naming comes from the type graph and the field, never the route: every GraphQL op shares
POST /graphql, so the path classifier cannot tell them apart. The SDL front end's resource
grouping wins, and the field name is the method. A variables object with no required keys
makes the body optional, so the documented no-argument call compiles and runs.

## A page can carry its own id (2026-08-28). This narrows the identity rule

`carriesIdentity` answered "record" for any object with an `id` property, and eight corpus
list sites were envelopes that carry one: their itemsPath collapsed to `$`, the reference
server served one record with stub rows, and the harness and the emitted pager counted a
page's rows differently. Two tie-breaks now break toward "page". In `carriesIdentity`
itself, an array under a `LIST_ITEM_KEYS` key beats identity: britbox's ItemList carries
`id` beside `items` and is a page, while its Account carries `id` beside `entitlements`,
no list key, and stays a record. And an operation with declared pagination computes its
itemsPath page-first (`listItemsPath` with `paginated`), because a paginated response is a
page whatever keys it carries: callfire's history keeps `$.calls` under an `id`. The
server's row shaper and seeder follow the declared itemsPath the same way, so rows shape
against the item type, not the envelope.

Where the itemsPath still ends at `$`, both row readers now read one list: the harness
`itemsFromPage` fallback keys are `LOOSE_ROW_KEYS`, exported next to `CURSOR_KEYS`, and
the emitted TypeScript and Python pagers read the same keys through an emitted
`looseRows`/`_loose_rows` instead of returning zero rows on any object-bodied page.

Known ceiling, stated rather than fixed: a record keyed only by `uuid`, `key`, or `name`,
with no `id` property, still reads as an envelope; that class predates this rule and stays
open until a corpus site pays for it.

## An offset pager advances itself, and a pager that finds no rows says so (2026-08-28)

Three decisions, one bug class: a paginated walk that ends silently. Reconfirmed live on
Jotform, whose list success is an envelope with offset and limit params and every row under
an untyped `content` field: the direct list returned the envelope while the generated
`paginate` yielded zero rows with no error.

First, offset style gets its own emitted pager. The old fallthrough treated `offset` as a
cursor, read no cursor off the wire, and ended every walk on page one even when the rows
were readable. The pager now starts at the caller's offset, advances by the rows it saw,
and stops on an empty page, on a short page when the request carried a limit, or on an
explicit top-level `next` of null or empty string. Absence of `next` says nothing: a page
that omits the field cannot end the walk early, which is the same break-only-on-explicit
stance the cursor entry took against `hasMore`. The harness `pageExhausted` reads the same
explicit-null rule so the oracle and the client stop on the same page.

Second, `listItemsPath` reads the sole untyped field of a paginated envelope as the rows.
Jotform's `Envelope.content` carries no schema, so no array key exists to find; declared
pagination means the response is a page and its rows live somewhere, and exactly one
untyped candidate is unambiguous. Two or more stay `$`. The runtime loose readers (harness
`itemsFromPage`, emitted `looseRows`/`_loose_rows`) grew the same shape one level down:
after `LOOSE_ROW_KEYS`, a sole array-valued field outside `ENVELOPE_SKIP` is the rows,
whatever its key is called. `content` was NOT added to `LOOSE_ROW_KEYS`: a fixed-list
widening fixes one vendor and waits for the next, the sole-candidate rule cannot pick the
wrong list because there is no other list.

Third, loud over silent where neither rule finds rows. A pager with declared pagination
that meets an object page it cannot locate rows in now throws
`cannot locate rows in page; keys were [...]` (TypeScript) / raises `RuntimeError` (Python)
instead of yielding nothing. A remediation loop that lists payments to see whether one
landed must crash rather than conclude the payment never happened. The known cost, accepted:
an API that omits its rows key entirely on an empty collection now throws on page one where
it used to return zero rows; the error names the keys, and silence was the lie. Pagers
without declared pagination keep the quiet read, since a single-fetch paginate over a
record-shaped response is vestigial, not a walk.

## Check walks every pager, and a pager error is a red, not a skip (2026-08-28)

PR #36's review found eight broken pager sites that no gate ever saw: propose only emitted
runnable page-walk scenarios for page-style pagination (cursor needed a human for page two,
offset fell into the cursor branch and proposed a `$cursor` placeholder), and the harness
swallowed a throwing client pager into "no walk", which skipped the walk comparison
entirely.

Now every pagination style proposes a runnable walk. Offset page two is arithmetic and
needs no human. A cursor list without a declared cursor field proposes the walk step alone:
the walk reads the cursor off the wire, so one runnable step beats an unrunnable two-step
scenario. And `proposeScenarios` appends every pagination candidate the greedy budget
dropped: a page-walk proposal is a gate, not a suggestion, so every pageable resource keeps
one whatever the limit.

In the harness, a generated pager that throws mid-walk records `walkError` on the
observation and `compare` turns it into a mismatch (`generated pager could not walk pages`).
The old `catch { walk = undefined }` made a crashing pager indistinguishable from a surface
that has no pager, which is how thrown-away rows stayed green. Python pagers are still not
walked by scenarios (the wire driver runs single calls); they share the generator switch
with TypeScript and are pinned by their own tests, and a Python-only pager walk stays open.

The walkError red carries one carve-out: it fires only when the oracle's own walk produced
rows (`expected.walk.ids.length > 0`). When the reference server serves a page with no rows
the oracle walks zero ids, there is nothing for the client to disagree with, and the pager's
own loud throw is the runtime verdict rather than a compare-time mismatch. This closes a real
false-red (autodealerdata-class pages typed with no locatable rows array) but opens a
vacuous-green class: on a closed rowless page the oracle and the client both walk nothing, so
a genuinely broken pager is invisible there. That class is stated in the PR's residual risks;
it is bounded by the reference server, which serves rows wherever the schema permits, so it
only bites a page the schema itself leaves rowless.

The walk cap is a page budget, counted per row yielded, not per row that carries an id. An
earlier version capped on `ids.length`, and `itemId` returns undefined for a scalar or
log-line row, so an oracle that ignored the offset and served full pages of id-less rows
advanced the id count by zero and the walk never terminated: an unbounded GET flood of a
customer's live API from the read-only vote of `check --against`. Counting every yielded row
bounds the walk at `walkPages * pageSize` rows whether or not the rows have ids; the id list
still drives the duplicate-id and row-equality verdicts.

The harness row reader (`itemsFromPage`) reads a declared itemsPath strictly, mirroring the
emitted pager's `page?.content ?? []`: the loose fallbacks (`LOOSE_ROW_KEYS`, then a sole
non-envelope array) fire only for `$`. Reading a different key than the spec declares would
let the harness find rows the shipped pager cannot, false-redding an API that serves its rows
under an off-spec key. Both readers now answer one declared path one way.

## Naming notes from the Jotform kit (2026-08-28, docs only)

Two naming observations from generating a kit off mechanical docs-derived specs, recorded
for the naming overlay rather than fixed in code:

- The constructor option is named `token` even when the API's security scheme is an apiKey
  header. On Jotform the value rides an `apikey` header, so `new Client({ token })` works
  but reads odd next to the vendor's own docs, which say "API key". The name is one house
  style (`LOCKSTEP_TOKEN`, redaction, MCP ambient-credential swap all key off it) and a
  per-scheme rename would fork the surface contract, so it stays `token`; a kit that wants
  the vendor's vocabulary can add it as documentation, not as a second constructor knob.
- Docs-derived specs mint verb-doubled operationIds like `createFormIdQuestionId` (the path
  segments echoed into the verb). The shape pass already peels version prefixes and noise
  tags, but an operationId that duplicates its own path is authored input, and rewriting
  authored ids silently would break the spec-to-kit traceability the lockfile depends on.
  That class is the naming overlay's job: an overlay entry maps the mechanical id to the
  house verb once, reviewably, per operation.

## Publish is a gated, dry-run-first command (2026-08-26)

`lockstep publish` uploads a kit to npm and PyPI. The choices, each reversible by a flag
or a lockstep.yaml key:

- **Fail closed.** Publishing is irreversible, so the gate refuses a kit that does not
  strict-compile, carries a stale COMPILE.md, or still wears the 0.0.0 placeholder. A
  broken kit never reaches a registry.
- **Dry run is the default.** npm gets `--dry-run`; PyPI builds the artifacts without
  uploading. `--live` does the real thing. Deny-by-default for an outward, irreversible act.
- **The version comes from the spec** when `info.version` is semver, else 0.1.0;
  `publish.version` in lockstep.yaml overrides. A date-styled API version (Stripe) is real
  information but not a package version; it stays in the README header.
- **No invented license.** `publish.license` flows into both manifests; absent, the field
  is omitted and npm's warning stands.
- **Auth is the user's own.** npm and twine use whatever credentials the machine already
  holds; lockstep never reads, stores, or forwards a token.

## listAll collects (reversal of the one-version deprecation)

`listAll`/`list_all` was a deprecated generator alias for `paginate`, scheduled
to disappear. The agent benchmark showed why that was the wrong plan: the name
promises an array, and both humans and models reach for it with that
expectation, read `.length` off a generator, and get undefined with no error to
steer them back. The name wins: `listAll` now awaits to every row as one array
(buffered; `paginate` streams), in both languages, and is no longer deprecated.
This is a return-type break for anyone iterating the old alias with
`for await`; the failure is loud (a Promise is not iterable), never silent.

## Trust compares operations inside a declared auth class (2026-08-31)

A response can satisfy its 200 schema and still be the wrong response for the
credential that called it. OpenRouter proved the case: thirteen GET operations
inherit `security: [{ apiKey: [] }]`, say that a management key is required, and
declare 401 and 403. A non-management inference key received twelve refusals and
one schema-valid 200 from `/credits` whose billing totals were zero. Per-response
schema comparison accepted the body and reported no finding.

Trust reads the auth obligation off `Operation.authRequirements`, the resolved
`operation.security ?? root.security`, against the `ApiIR.authSchemes` registry.
Each OpenAPI Security Requirement Object keeps its named schemes and scopes;
schemes inside one object are AND, objects in the array are OR, and an explicit
empty array means public. An empty requirement object is the anonymous
alternative and also means public. When the root declares no security and a
sibling operation declares its own, an operation that omits `security` is
public under OpenAPI semantics and inherits an explicit empty list, so it never
inherits the scheme its secured siblings elected: the declared-schemes fallback
that keeps a security-less spec authenticated applies only when no operation
declares security either. Trust adds the authored auth obligation from the
operation description. Markdown links are reduced to their visible label, then
sentences are retained only when they use explicit credential requirement
grammar such as `management key required`, `requires an API key`, `must
authenticate`, `admin role required`, or `requires billing:read scope`.
`Must provide` and `must use` qualify only when their direct object is a
credential, so pagination and response-shape prose do not form auth classes.
`Only` qualifies a credential only when access language follows it, such as
`only management keys can access`; token counts and API keys with usage remain
resource prose. `Required` qualifies only when the clause ends there or
continues into access language such as `to access` or `for this endpoint`, so
`keys required by the workspace`, `tokens required for this prompt`, and
`requires a token to be redeemed` remain resource prose.
Retained clauses are case-folded,
whitespace-normalized, compared exactly, and kept in the class key. Unique prose
therefore forms a unique class and cannot pollute the broader security class.
There is no vendor or path list and no model in the decision. Resource phrases
such as token counts, active roles, API keys with usage, or permission labels do
not qualify as credential requirements.

Trust carries one token. The harness shapes it into the transport named by the
operation's own requirement, the first OR alternative that requires a scheme,
exactly as the generated client does, so that alternative is the only one the
vote can rest on. A requirement votes when it is public or when that
alternative names one declared scheme. An AND of schemes abstains: distinct
secrets per scheme are not one opaque token, and a uniform 401 produced by the
wrong credential shape is not evidence about the operation's auth class.
A root requirement that one declared scheme cannot satisfy alone, an AND of
schemes, still says the API is secured; the compatibility projection
`ApiIR.authScheme` reads the first usable scheme out of it rather than
compiling the API as public. A root requirement naming a scheme the spec never
declared is refused at parse instead of compiling as public.

The live vote has two outcomes: any 2xx is accepted; 401 and 403 are auth
refusals. 402, 404, 429, network failures, and 5xx do not vote because payment,
missing data, throttling, transport, and availability do not establish auth
behaviour. A followed redirect does not vote either: its final status belongs
to the page the server sent us to, often a login screen, not to the operation,
so a 302 to a 200 login page is never counted as acceptance. A class needs at
least four voting operations, with exactly one
outcome in the minority. Three matching peers establish repeatable behaviour;
a split class is evidence of ambiguity but not evidence of which operation is
wrong. A declared-public class is the exception to the minority rule: it is
anchored to its declaration, a 2xx conforms whatever its peers did, and every
401 or 403 in it is drift because the spec promised no credential is needed.

Every class is recorded as uniform, drift, ambiguous, insufficient, or
unsupported. Ambiguous means both outcomes have more than one operation;
insufficient means fewer than four operations voted; unsupported means one
token cannot satisfy the declared security requirement. These
states remain visible in the verdict, Markdown, JSON, HTML, and console output.
No-finding is therefore not presented as uniform evidence when the vote was
split, too small, or made with an incompatible credential transport.

A lone 2xx among refusals is critical. It can expose privileged data or return a
believable false value, as `/credits` did. A lone refusal among 2xx responses is
high. It blocks a usable operation loudly but does not return accepted false
data. Both rationales live beside the implementation so severity cannot drift
away from the vote.

Trust still defaults to eight GET probes. That default is retained because
raising it silently changes live traffic, latency, and rate-limit exposure.
`--limit` now lowers or raises the default without a hidden cap. The console,
verdict, Markdown files, JSON, HTML, and embedded `lines` name the total
probeable operations, how many ran, and how many were not probed. A bounded run
may be partial, but it may not look complete. Probeable means a safe non-stream
GET with no path variable and no required query, header, or cookie input. Trust
does not invent an identifier and count that guess as coverage. A required
api-key parameter is already supplied when it is the inferred ambient token
transport, so it does not remove an otherwise runnable GET from coverage.

## Kits ship compiled dist artifacts (2026-09-01). This reverses "Source-only TypeScript kits (2026-08-23)"

The source-only contract pointed `package.json` `exports` at `./sdk.ts` and leaned on Node 22+
strip-types in the consumer. It could not be published: npm consumers on CommonJS, bundlers, and
editors resolving `types` all need real `.js` and `.d.ts`, and a registry package whose entry is a
`.ts` file fails the four claims the moment someone outside a strip-types runtime imports it.
Generation now compiles `sdk.ts`, `cli.ts`, `mcp.ts`, and `webhooks.ts` in memory with the pinned
TypeScript and emits `dist/*.mjs`, `dist/*.cjs`, `dist/*.d.mts`, and `dist/*.d.cts`. The `exports`
map points `import` and `require` at those files, `bin/<name>.mjs` imports `dist/cli.mjs`, and the
npm `files` allowlist packs `dist` and `bin` but never `sdk.ts`. `sdk.ts` stays in the kit as the
readable, owned source and the input to `lockstep check`; it is the source of `dist`, not the
public entry. PKG-01 now scores the compiled contract: the root export resolves to `./dist/sdk.mjs`
and `./dist/sdk.cjs`, and a source-only export is a fail. The compile is deterministic, so the
artifact manifest hashes `dist` like every other generated file.

## Python import name is the distribution slug (2026-09-01). This reverses "Python import name is sdk (2026-08-23)"

`import sdk` was a fixed name so the import stayed stable across title changes. On PyPI that name is
unusable: every Lockstep-built wheel would claim the same top-level module, two kits could not be
installed side by side, and `sdk` collides with unrelated packages. The wheel now packages
`src/<import>/__init__.py` plus `py.typed`, where `<import>` is `publish.pypi.import` when set and
otherwise the distribution slug made safe for Python (lowercased, `_` for separators, keyword and
leading-digit guards). `pyproject.toml` builds with hatchling from that package root. README,
quickstarts, and smoke tests say `from <import> import ...`. `sdk.py` stays at the kit root as the
readable source and the input to `lockstep check`; the packaged module is a byte-equal copy. Import
stability is now a `publish.pypi.import` choice recorded in `lockstep.yaml`, not a compiler constant.

## Python schema type names carry a Type suffix (2026-09-02)

A generated Python model bound a field to its own type name:

```python
pagination: Optional[pagination] = _Field(default=None)
```

The class body binds `pagination` to the `Field()` value, so when pydantic resolves the
postponed annotation it finds a `FieldInfo` instead of the TypedDict and the module fails
to import: `typing.Optional requires a single type. Got FieldInfo(...)`. The whole kit is
unusable, not just that model. The frozen nightly corpus hit this on 23 of 166 public
specs, including api-video, bitbucket, and most of the AWS surface.

Python schema type names are now `pascalTypeName(schema) + "Type"`, so a type identifier
can never equal a field name derived from a wire property. Field names, wire names, and
the TypeScript type names are unchanged: only the Python type identifiers move, and they
now match the PascalCase the rest of the Python surface already used for `Error`,
`Params`, `Resource`, and `ResponseModel` names. The suffix closes the collision between a field and its own
type, but not the wider one: `= _Field(...)` binds every optional field name in the class
body, so a field named `list` shadows the builtin that a sibling annotation reads. Model
fields are therefore rendered in two passes. Every annotation of the class is rendered
first, and any attribute whose name appears in one of them is renamed, keeping the wire
name on the `alias`. That is why a britbox model exposes `list_2` with `alias="list"`.

The suffix is unconditional. Skipping it for a name that already ends in `Type` would
reopen exactly the collision it closes.

## A wire constant is not an input, and two operations may not send the same request (2026-09-02)

The first full corpus run modeled 788 operations across 24 specs that no client can
tell apart. The apis.guru conversions of the AWS query protocol carry the operation
identity in a URL fragment, `/#Action=AttachInstances`, and a fragment never reaches
the wire. Stripping it collapsed a whole service onto one `GET /`: 72 generated
methods, one shared params type, and a client that sent no `Action` at all. Every one
of them passed the four claims, because the reference server answered them all.

Each of those operations does declare its identity: a required parameter whose schema
is a one-value enum, `Action` in the query or `X-Amz-Target` in a header. That is a
constant, not a caller input, so parse now lifts it out of `queryParams` and
`headerParams` into `Operation.dispatch`. The caller cannot pass it, cannot forget it,
and cannot override it: every generated surface spreads the constants last over
whatever the caller supplied. The reference server already routed on them.

A required body field with a one-value enum counts as a constant for identity too. It
stays in the body, where the generated type already pins it to that literal, so it is
read for identity only. Box declares `/oauth2/token` and `/oauth2/token#refresh` that
way, and without this the token endpoint would be refused twice over.

After the constants are applied, two operations that still produce the same method,
path, and constants are refused. Both are recorded in `omitted` naming the other, and
neither reaches a kit. A client that cannot say which operation it is calling is worse
than a missing method, and the four claims cannot prove anything about a request that
two operations share.

## A GET that answers one object is a read, not a list (2026-09-02)

The path alone reads every id-less GET as `list`: `/me`, `/policy`,
`/accounts/{id}/balance`, `/deposits/crypto-address`. Catena's agent API is
mostly such reads, and the generated surface said `client.me.list()` and
`client.accounts.listBalance(id)` for calls that return one object.

Parse now refines the kind once the success shape and pagination are known: a
list-kind GET that pages nothing, declares at least one property, and carries
no top-level array is kind `get`. The semantic surface follows that verdict, so
the same operations read `me.get()` and `accounts.getBalance(id)`. A bare
`type: object` with no properties says nothing about cardinality and keeps the
path's verdict, which is what keeps `GET /projects/{id}/statuses` a list in the
dedupe fixture. A plural leaf keeps it too: `/widgets` answering a minimal
`{ id }` in a fixture is still a collection by name, so only a singular leaf
(`/me`, `/policy`, `/token`, `/accounts/{id}/balance`) can become a read.

The reference server already knew these reads: its list path served `GET /me`
and `GET /account` from the first stored record instead of a page. That
special case moves to where it belongs: a `get` with no path params answers
with the resource's first stored record, and the list path no longer has to
guess which lists are not lists.

Measured before landing: 43 list-kind GETs across the example specs and both
Catena specs, 9 flip, all nine in Catena, none in Harbor, Polar, Whop, Jikan,
or the widget fixture.

## A page with nowhere for rows is not a page (2026-09-03)

Sardis `GET /api/v2/ledger/entries` declares `limit` and `offset` and answers
with a bare `type: object`: FastAPI writes that for every handler typed
`-> dict`. Parse read the offset param as a pager, the items path fell back to
`$`, and the reference server had nowhere to write rows or a continuation, so
every page was the same empty envelope and check 1 failed with "pagination
made no progress" in all three generated clients. Against the real server the
same pager would have yielded the whole envelope as one row.

Parse now declares no pager when the success shape is an object with zero
declared properties and no array key: the rows are undeclared, so the pager
is too, and `limit` and `offset` stay plain arguments. An object that declares
fields keeps its pager even when no field is an array, because a nested or
untyped rows field is still a declared place a project overlay can name, and
two existing pins depend on exactly that. A bare array page is unaffected.

Measured before landing: 29 pagers across the example specs, both Catena
specs, and Sardis. Two drop, both Sardis, both bare objects
(`/ledger/entries`, `/agents/{agent_id}/activity`). Harbor, Whop, Jikan,
the widget and customer fixtures, and Catena are unchanged.

## The Python SDK is a package of modules, and sdk.py is its single-file build (2026-11-17). This narrows "Python import name is the distribution slug (2026-09-01)"

The packaged module used to be a byte-equal copy of `sdk.py`. One file did not scale: a
339-operation kit was a 117k-line module that took about 100 s to import, and a buyer could not
read or own it. The emitter now writes tagged blocks, and one linker (`src/py-sdk/linker.ts`)
turns the same blocks into two shapes:

- `src/<import>/`: `_client`, `_base_client`, `_exceptions`, `_types`, `_utils`, `_constants`,
  `_version`, `_streaming`, `_validation`, `types/`, `resources/<name>`, `_raw`, `py.typed`.
  Each module gets the imports its own code uses. Modules are layered; a reference to a higher
  layer (a resource naming its client type) is imported under `TYPE_CHECKING` only, so a runtime
  upward reference is an import error the package tests catch.
- `sdk.py`: every block in one file, for tools that load one module (adapters, the drift lab,
  `generation-lab`). The wheel never contains it.

`lockstep check` loads the package entry, sync and async, because the package is what ships. The
publish gate checks that every class the package defines is in `sdk.py`, and the wheel gate
hashes every package module instead of one file.

The package carries the customer's identity: it reads `<PREFIX>_API_KEY` (or `api.tokenEnv`) and
`<PREFIX>_BASE_URL`, sends `<Name>/Python <version>`, and never reads `LOCKSTEP_TOKEN`. Two kits in
one process used to share that variable, so one vendor's key reached the other vendor's host.

Responses stay plain dicts typed by TypedDict by default, with pydantic models only under
`validate=True`. Model-first responses (`customer.email`) are a separate, breaking change: the
TypeScript kit returns plain JSON too, and `check` compares the two.

The package passes pyright strict, not only mypy --strict, and its `pyproject.toml` carries both
configs so a buyer reruns them with bare `pyright` and `mypy`. Two rules are relaxed, the same two
hand-maintained SDKs relax: `reportPrivateUsage` (modules share underscore helpers) and
`reportImportCycles` (annotation-only references between resources and the client). Decoded JSON
is narrowed with `TypeIs` guards in `_types` instead of bare `isinstance(x, dict)`, which leaves
`dict[Unknown, Unknown]` behind. A module whose underscore helpers other modules import lists them
in `__all__`, which is how a strict checker knows they are used.

## Go executes in check (2026-11-17). This reverses the language freeze for Go only

The product now promises an SDK, CLI, and MCP at the quality of the best hand-made ones, verified against HTTP. The freeze held Go back for one reason: there is no proof in a language we do not run. Go now runs. `generate` gates the `go/` module with `gofmt -l`, `go vet`, `go build`, and `go test` (runtime tests for retries, Retry-After, idempotency keys, cancellation and error fields, plus `Example` functions with checked output). `check` replays the claim 1 scenarios through the typed Go SDK against the reference server and puts the rows through the same `compare` as TypeScript and Python. Seeded mutations of the Go output (a wrong path, a misnamed JSON tag, a dropped query parameter, a pager that follows the wrong continuation, a file that does not compile) turn claim 1 red. A non-compiling `sdk.go` used to pass.

Shape. The module is `go/` with a Go 1.24 floor (the `omitzero` tag and range-over-func iterators), a package named after the product, resources as services on one `Client` (`client.Orders.Get`, names from the same surface plan TypeScript and Python use), `context.Context` first, required path parameters positional, the body next, one params struct for query, header, and cookie parameters, then per-call options. Standard library only. Environment variables are the customer's (`HARBOR_API_KEY`, `HARBOR_BASE_URL`), never `LOCKSTEP_`.

Round-trip rule. A response decoded into the generated types and encoded again is the JSON the server sent. Required fields are values, required nullable fields are pointers, optional fields are pointers with `omitempty`, optional nullable fields are `Nullable[T]` with `omitzero`, slices, maps, and raw JSON use `omitzero`, and every struct keeps undeclared members in `ExtraFields`. That rule is what makes a typed SDK comparable with HTTP, and it is what a caller needs to read a record and send it back.

Idempotency differs from TypeScript on purpose. Both retry an unsafe write only when it carries an idempotency key. Go also mints a key when the operation declares an `Idempotency-Key` header parameter, because then the API itself says it dedupes on that key, and reuses it on every retry of the call. Not adopted: minting a key on every POST of every API. A key the server ignores dedupes nothing, so a retry could apply the write twice.

Without a Go toolchain on PATH, `generate` skips the gate and `check` skips the Go column, and both say so. Neither reports a pass it did not run.

Scale. The same emitter gates clean on GitHub REST (1278 operations, 37 s) and the Anthropic mock spec (164 operations). A response body that is not one JSON value is a decode error, never a silent prefix (a text log that starts `2026-` used to decode as `2026`). Credentials can come from a function called per attempt (`WithAPIKeyFunc`), and `WithLogger` writes one `log/slog` record per attempt without header or query values.

Not done yet: a Go webhook verifier (the 2026-08 refusal stands until a customer receives webhooks in Go; its stated reason is gone), GraphQL operations in Go (`check` skips the Go column for a GraphQL API and names why), `io.Reader` uploads, `time.Time` for `date-time`, `Link` header pagination and typed `additionalProperties` maps (both need the IR to carry them first), an OpenTelemetry submodule, and running the README Go fence in claim 4.

## The generated CLI owns its names, its env vars, and its output contract (2026-11-17)

The customer's CLI was a thin JSON pass-through: SDK method names as verbs (`listItems`,
`delete_`), every path param as a flag, a raw `--body`, and `LOCKSTEP_TOKEN` shared by every
kit. The last one is a leak, not a style: two generated CLIs on one machine read the same
variable, and each defaults to its own production URL, so a key exported for one vendor goes
to the other. This reverses the 2026-08-28 house style for the CLI only. Founder review asked.

First, names. The CLI uses the SDK's words in CLI casing (kebab-case), path params are
positional in path order, and the SDK spelling still dispatches as a hidden alias so scripts
written against the old CLI keep working. The surface plan's `cli` entry records the CLI
spelling, so `surface-manifest.json`, skills, and `kitCalls` agree with the binary.

Second, env vars. The CLI reads `<BIN>_API_KEY`, `<BIN>_BASE_URL`, `<BIN>_PROFILE`, and
`<BIN>_CONFIG_DIR`, derived from the package bin, and never a `LOCKSTEP_` name. `check`
passes the kit's own names to the CLI it spawns. Keys are never accepted as flags; `auth
login` stores them in an owner-only profile file.

Third, the output contract. On a terminal: tables and key-value views. Piped or `--json`:
one JSON document that is exactly the SDK's return value, so check claim 2 still holds byte
for byte. Paging flags (`--limit`, `--all`) are the one place the CLI owns the JSON shape,
`{"data", "complete"}`, because the rows then come from several responses. Exit codes are
0, 1 (API or network), 2 (usage, nothing sent), 4 (auth), 130 (interrupted).

What would flip it: a buyer whose existing hand-written CLI already ships different env names
can override them once an overlay field exists; the derivation stays the default.


## The graph is the model, one planner names every surface, and the lock is format 2 (2026-11-22)

`ApiIR` stops being the source of truth. Lockstep now loads a spec once into a graph
(`ApiGraph`, `src/graph`): every `$ref` stays a reference, every fact keeps a JSON pointer, and
paging, auth, errors, streams and retry are typed data with a source. One planner,
`planClient` in `src/client`, reads the graph, `lockstep.yaml` and the lock, and decides every
name, env name, package name and call shape. The client model it returns is the old surface
plan grown up, not a second IR. `src/ir.ts` stays only as the legacy view the old emitters read;
PR 6 and PR 7 replace them, PR 10 deletes it. Campaign 2 PR 3, founder defaults, as follows.

1. Lock format 2 pins each operation, type and resource on all six targets (TypeScript,
   Python, Go, CLI, MCP, docs). The first `generate` after an upgrade migrates a format 1 lock,
   keeps every shipped name and polished doc, and prints what it did before it writes.
2. Names and paging that other generators wrote into the spec (`x-fern-*`, `x-speakeasy-*`,
   `x-stainless-*`, `x-codeSamples`) are read by default. They are the owner's own words in the
   owner's own document. `hints: off` turns them off. Priority: lock, `names:`, `naming:`,
   `x-lockstep-name`, owner hint, inference.
3. A kit reads exactly one credential name, `<PREFIX>_API_KEY` or `api.tokenEnv`, and one base
   URL name, `<PREFIX>_BASE_URL`, on every surface. No second name is accepted, because two names
   that both reach the wire are what the `credential.env` check exists to catch. When the spec
   declares no scheme, a client sends `Authorization: Bearer` only when the credential is set;
   `auth.fallback: none` turns that off. This narrows "The generated CLI owns its names, its env
   vars, and its output contract (2026-11-17)": the CLI's env names now come from the kit's
   identity, like every other surface's.
4. A new kit is nested (`client.inboxes.threads.list`). The flat spelling stays as a deprecated
   alias for one major. A kit with a lock keeps the style its lock was written in, so an upgrade
   of Lockstep renames nobody.
5. MCP output schemas write each component once under `$defs`. Input schemas stay expanded,
   because the generated server's validator does not follow `$ref` yet. `generate` on Stripe
   still runs out of memory on the MCP server file, so AR-01 stays red until PR 7.
6. Duplicate function names (AR-11) are held to a ratchet: no more than on main (206), and none
   defined twice inside the files this PR created. The row's owner is to move to PR 7, in a
   bench change not made yet.
7. `irSha256` is now the graph digest, marked `irFormat: 2`. The release check accepts that
   change once under the same version and says why, instead of forcing every kit to bump.
8. Generated clients never make up an idempotency key by default. `idempotency.mint:
   when-declared` is there for an owner who wants it.
9. The default word list that classes an operation as `money` is accepted; `safety:` in
   `lockstep.yaml` overrides it per operation.
10. Kit bytes change once in this PR, and `test/fixtures/quality/golden.json` is re-captured
    once. `quality-pass` grades the kit `generate` writes, with one exception: resources stay
    flat there, because its public-surface check reads flat coordinates only.

`release.json` is a format and a reader here; nothing writes it until PR 8. `generateKit` is
pure, and `resolveInputs` is the one place that builds generation options.

What would flip it: a customer whose shipped SDK depends on a second env name or on flat names
gets an override (`api.tokenEnv`, `names.nesting: flat`), not a second default.

## Two readers report loss until PR 9 (2026-11-23)

PR 3 makes the graph the model, but the omitted and degraded lists that `inspect` text, the README fidelity
section and `generate` print still come from v1's loss scan, moved to `src/graph/legacy-loss.ts`, which reads the
spec document a second time. The graph's own rows go to `graph.ndjson` and to `inspect --json` under
`model.diagnostics`. The two count different things: the scan names what the legacy emitters drop (Square:
`schema.additionalPropertiesType`, because those emitters type extra keys as unknown), the graph names what
lowering could not carry (the same Square graph carries the value type). Rebuilding v1's exact rows from graph
facts is not possible, because unused component parameters, refused operations' content and v1's aggregated
counts are not in the graph.

So this is a second reader on purpose, with an end date. `inspect --json` names the reader of each list under
`sources`. The kit README table that prints the capability ledger is PR 9's (design-pr3 cut C13); when it lands
the README stops printing the scan's rows, and `legacy-loss.ts` goes with the legacy view, which PR 10 deletes.
Until then no new reader of the scan's rows is added.

What would flip it: a release in which the README fidelity section must agree with the ledger before PR 9; then
the scan's rows are reworded once into ledger rows here.

## MCP tool schemas share one `$defs` table, and the server's validator follows refs (2026-11-23)

Design-pr3 decision 5 let PR 3 make the MCP schema writer emit `$defs` instead of expanding every ref, so
that `generate` on Stripe fits in memory. Per-tool `$defs` were not enough: each tool carried its whole
closure, Stripe's output schemas were still 147 MB and DocuSign's expanded inputs 70 MB, and generate ran
out of memory writing `mcp-server.ts`. So the generated module now holds each object and union component
once per mode (`SCHEMA_DEFS`, strict for inputs, relaxed for outputs), the rows refer to it with
`#/$defs/<key>`, and the server gives every tool schema the entries it reaches when it loads, so a client
still receives whole JSON Schema 2020-12. The server's argument validator follows those local refs, and a
describe result cut to the budget writes them out. A body and its parameters keep their own fields at the
top, and a scalar component (an enum) stays where it is used. DocuSign's `mcp-server.ts` is 2.2 MB, Stripe's
4.2 MB.

This is wider than the narrow edit decision 5 named: it touches `generateMcpServer` and the runtime in
`src/mcp-server-runtime.ts`, both PR 7's. The classic `mcp.ts` module (`jsonSchemaOf`) is unchanged.

What would flip it: an MCP client that cannot read `$defs`; then the tables are expanded for that client at
`tools/list` time, never in the generated file.

## A percent-escaped local `$ref` is decoded by the loader (2026-11-23)

RFC 6901 section 6 says a JSON pointer in a URI fragment is percent-encoded. No reader here decoded one,
so DigitalOcean's bundled spec (`#/paths/~1v2~1uptime~1checks~1%7Bcheck_id%7D/...`) read 613 refs as
unresolved and lost request bodies and parameter names. `loadApi` now rewrites a local ref to its decoded
pointer when that one resolves and the written one does not. A pointer that already resolves is left alone,
so a key that holds a `%` keeps working. Every reader of the loaded document (the graph, the raw-spec
oracle, the loss scan) sees the same refs.

What would flip it: a spec that names a key with a literal `%xx` and also has another key equal to its
decoded form; the written pointer wins there already.

## Lockstep runs with an allowlisted environment and a guarded network (2026-11-18)

The regrade found Lockstep's own run was the leak: `.env` was read on every command, a bare `sk_` line became `LOCKSTEP_TOKEN`, `POLAR_ACCESS_TOKEN` was copied into it, every child inherited the whole shell (`NODE_OPTIONS` and `PYTHONPATH` ran a marker in 32 children of one `check`), a token went to another origin on a redirect, and `[::ffff:169.254.169.254]` passed for a public address. One runtime (`src/runtime`) now owns the environment, the network, child processes and the disk for untrusted content, and the CLI entry builds it once.

First, `.env` is read only with `--env-file <path>`. Bare-line promotion and Polar aliasing are gone. A name that can make a child load code (`NODE_OPTIONS`, `PYTHONPATH` and the rest of `ENV_NEVER` in `src/runtime/env.ts`) is refused even from that file. What would flip it: a measured support cost from users who relied on `.env`, larger than the cost of one more leaked token. Even then the injection-class names stay refused.

Second, Lockstep cuts its own environment down to an allowlist at start, and every child inherits only that. `--pass-env <NAME>` lets one more name through and `--explain-env` lists what was dropped. A deny list would miss the next `NODE_OPTIONS`. What would flip it: a toolchain that needs a variable we cannot name in advance on every run; the answer then is a row in `ENV_ALLOW` with a reason, not a deny list.

Third, `--token <value>` on the command line is refused; `--token-env <NAME>` and `--token-stdin` replace it, and commands that read `--token` still get the value in memory only. A token written into `lockstep.yaml`, the `--config` file or a scenario file is refused with its file and line, and a token over plain http to a host that is not loopback is refused before any request. This breaks anyone who scripted `--token`. What would flip it: none expected; the argv value is visible to every process on the machine.

Fourth, a URL on a private address needs `--allow-private-hosts`; link-local, metadata, unspecified, multicast and reserved addresses, and IPv6 forms of a non-public IPv4 address, are never fetched. Loopback keeps working with no flag when the first URL is loopback (`localhost`, `127.0.0.0/8`, `[::1]`), and a public URL that redirects to loopback is refused. What would flip it: local staging users on private ranges who find the flag too costly; the flag stays, a project-file setting could be added.

Eleventh in the PR 2 design's list, the cache: fetched sources live outside the project, under `$XDG_CACHE_HOME/lockstep` or `~/.cache/lockstep` (`--cache-dir` overrides), with a 2 GiB quota per run and caps per download, unpacked archive and clone, so a second run reuses a clone by its commit. What would flip it: a user who cannot write to the home folder; `--cache-dir` already covers that.

Thirteenth, the legacy bridge. About 45 files written before the runtime still read `process.env`, call the global `fetch` or start children on their own, and most belong to other PRs. Two process-wide guards, installed at the CLI entry, cover them: `process.env` is cut down to the allowlisted view, and the global `fetch` follows the runtime's address and redirect rules, writing one line per refusal. `src/runtime/ambient-allowlist.json` names each file, its count per kind and the owner PR; the lint test fails on a new site and on a count that went down without its row, so the list only shrinks. The guard checks a name before the request and the request resolves it again, so DNS rebinding is closed only in `src/runtime/net.ts`. What would flip it: nothing; it is a bridge and ends when the list is empty at campaign close.

Fourteenth, the kernel additions: `Tool` gains `"org"`, and `CommandContext` gains `runtime`; `dispatch(argv, { runtime })` builds one from the process when it is not handed one, so library callers and old tests keep working. What would flip it: a second runtime per process, which nothing needs.

Not done here: legacy children get the scrubbed environment but no timeout or output cap; `adapt` installs still run through `spawnSync` with five names (moving them to the async spawner reaches `src/adapt/command.ts` and `restore.ts`, which other PRs own); `src/env.ts` stays only because `bench/cli.ts` imports `loadEnv`.

## The org report states facts, not judgments (2026-11-18)

`lockstep org` reports on a named company that did not ask for it. A wrong or loaded sentence about a named company costs more than no report, so the report states facts and nothing else.

First, a fact is a statement a person checks by opening two links: two answer-key lines, a manifest and a registry page, a registry page and a 404, a probe answer and the docs line that lists the route. A fact without two https links is kept in the JSON and not shown. Every fact is a kernel finding with tool `org` and severity `info`; its fingerprint holds no version and no date, so it keeps its identity when the versions move.

Second, no judgment words. Every sentence the report prints lives in `src/org/report/wording.ts`, and a test fails when one holds stale, broken, bug, wrong, outdated, neglected, abandoned, bad, poor or fail. A difference between two SDKs says what each file states, never which one is right. Text from outside (an error, a README line) is shown only when it passes the same check. The founder reads `wording.ts` and `REPORT_NOTES` once before any report is sent; agents never send one.

Third, a comparison the rules will not make is a row under "What was not compared, and why", never a fact: two generators, answer keys that cover different parts of the API, different path prefixes, a package that was not matched, a registry that gave no clear answer, a run that stopped early.

Hold-back rules added on 2026-11-22, after replays of the first 19 org snapshots showed facts a reader could not trust (Adyen, Algolia, Anthropic, Atlassian, Clerk). Each one holds a fact back in the JSON with `hiddenBecause`, or leaves the comparison out with a "not compared" row:
- the registry names another GitHub repository as the source of the default version (the package is published from somewhere else): release lag, version mismatch and archived-still-installable are held back;
- semantic-release runs the releases, or the manifest holds a `0.0.0` placeholder: a registry that is ahead of the repository is held back, because the version is never written back;
- the registry's default version is a prerelease: no mismatch fact, because two prereleases do not order reliably and a prerelease-only default often belongs to another artifact;
- the repository is ahead but holds a prerelease or `0.0.0`: kept, held back;
- a surface whose own files state two different API versions or generator inputs in one scope is left out of that comparison;
- generator inputs compare only inside one scope and only between values from one kind of file (a `gen.lock` checksum and a `workflow.lock` digest hash different things), and dates of a different number of parts (a month and a day) are different forms.

Hold-back rules added on 2026-11-23, after the 200-fact hand check (bench/data/labels/wire/org/facts.json, 33 of 200 false). Each false fact was rebuilt as a test; the rule now holds it back, or states only what is true:
- the registry names no source repository for the package (deps.dev, then the registry's own metadata), or one that is not on GitHub: release lag, version mismatch and archived-still-installable are held back, because a registry package that shares a manifest's name may be another project's (ssf, stagger, sprocket, liquid-spec, rest-api-description were);
- a version that orders above the registry's default version was published after it: release lag is held back, because the default is then not the last release (a Go pseudo-version or a lower canary is not such a version);
- the repository is ahead of the default version, but the registry lists the repository's version: held back;
- PyPI versions compare by PEP 440; a Gradle version set in code is not read from gradle.properties;
- a README line counts as the SDK's deprecation only when the SDK, library or project is its subject, or it is a deprecation heading; a quote is the line or the part of it that says so, never a word that is not there;
- commits since a release are counted over the whole commit graph and stated as a lower bound when the walk stops at 200; a version-only tag in a repository of several packages is not taken as the release.
A fact whose sentence these rules corrected keeps its fingerprint, so the frozen label of the old sentence still counts against G2-05 until a new hand check reads the new sentence.

Rules added on 2026-11-25, after two adversarial reviews of PR 2 (a truth lens and a structure lens):
- "not published" is a statement about the repository: it needs every registry source to answer not found for the manifest's name, no package under the repository's own name on that registry that names this repository as its source, no dev-tooling-only manifest and no manifest of a registry Lockstep does not read in the folder, and deps.dev to tie no package to the repository; otherwise unknown;
- a Gradle group or version is read only where it sets the project (the top level, or an `allprojects` or `subprojects` block), never from a task block;
- a pin fact is held back when the declared range admits the SDK's default version, and a release-lag fact when the default version is a Go pseudo-version;
- G2-05 and G2-06 judge a fact by the sentence its label judged, not by fingerprint alone, and G2-05 cannot score when under 0.9 of the labels, or under 0.2 of the shown facts, still match a judged sentence.

Discovery rules added on 2026-11-23, after the G2-01 replay listed the labeled surfaces the name alone did not find. There is still no hand-kept login table (design-pr2 decision 9):
- an organization with two public repositories or fewer takes a second login only when two or more registries' packages named exactly like it lead there (after GitHub's redirect of a moved repository); one registry is not enough, because a package name is free to take. postmark gets ActiveCampaign; gitlab gets nothing, because npm and RubyGems lead to two community owners;
- a repository named for the company (or an SDK word: server-sdk-kotlin) and a language and nothing else is an SDK sign, like a role word; a repository named only a language word needs its package to name the company; a name of language words only is not one;
- a CLI the listing names (cli in the name or a topic, command line in the description, with the company named) that builds a bin or a Go main is a CLI without a README command;
- in a monorepo with no published package at its root, every package is a part in its own folder (a root Gradle build that names no artifact, or a parent POM, is one SDK of modules, not a monorepo); a monorepo that is not itself a surface lists only the parts whose own name or folder says sdk, client or cli, or that depend on MCP;
- a name that says it shows, teaches or documents something (demo, sample, cookbook, playground, course, docs) gets no listing rule and no MCP rule, and a package under an example, tutorial or test folder is not a part;
- a name of the company's, language and role words only ranks first, so a run that spends its raw-read budget reads the company's own surfaces before the rest.
Labeled held-out orgs (ably, cloudinary, greipio, huggingface, loops-so, messagebird) were among the misses these rules were written from; the G2-01 held-out line is therefore not an untuned number for this round.

Fourth, the probe is opt-in. Only `--probe` sends requests to the company's API: GET only, no credential, no cookie, at most 25 requests one second apart, 10 s and 64 KiB each, same-origin redirects, the base URL's host only, a stop at the first 429 or block page. The user agent names Lockstep and the probe; `--probe-contact` adds the contact address the founder supplies (none yet). Only a deprecation answer becomes a fact.

What would flip it: a buyer who asks for a ranked list or a score would get it as a separate, labeled view on top of the facts, never in place of them; a company that asks us not to probe its API gets a refusal list, not a quieter probe; a measured false fact on the 200-fact hand check (gate G2-05 below 98 percent) turns the failing rule off until it is fixed.

## The org facts tier lists trees through blobless partial clones (2026-11-25). This reverses design-pr2 decision 4 ("the facts tier makes no clone"), pending the founder

What is built: with no GitHub token, or with the REST budget spent, or with a tree GitHub truncates, every repository's tree is listed and its files are read through a blobless partial clone (`clone --filter=blob:none --depth 1`, src/org/repo-view.ts remoteRepoView). Tags, the commit walk since a release (src/runtime/workspace.ts commitsSince) and the dead-pointer check use git in every case. `--depth artifacts` adds only full clones of SDKs for the probe's routes, and is refused without `--probe`. The help page and docs/org.md say "no full clone"; until 2026-11-23 they said "no clone", which was not true of the code.

Why: 60 unauthenticated REST calls an hour do not list the trees of even one large org, and raw.githubusercontent.com answers 429 under load, so the REST and raw path alone stopped most orgs before their surfaces were read. A blobless clone lists a tree in one fetch and needs no REST call.

What it costs, as measured without a token: G2-10 p95 73.3 s against a 30 s gate (17 of 17 sampled runs cloned, 38 to 59 partial clones per org); FR-11 had 4 of 10 orgs over 60 s; git must be on PATH for the facts tier.

Open for the founder, nothing decided here: accept partial clones and reword design 4.8, G2-10 and decision 4 to the measured cost (and measure G2-10 with a token, as the design asked), or bring back the REST and raw path for trees and keep git for tags and commit walks only.

## src/org/packages.ts is the one package-manifest reader (2026-11-25)

Two readers name packages today: src/org/packages.ts (manifestsIn, used by `lockstep org`) and src/routes/extract.ts packageIdentity (used by `lockstep fleet`). They read the same seven manifest kinds with different rules (module constants, Gradle version files, example folders, the not-published rule), so the two commands can name a different package and release state for one SDK; FR-08 v1 failed on exactly that.

Rule: packages.ts is the reader. New manifest rules go there only. routes/extract.ts packageIdentity is deleted with fleet (PR 10), or delegates to manifestsIn over a localRepoView before then; it gets no new rule of its own.

## The exemplar control proves the instrument, not an A (2026-11-23)

Founder decision, final. The bench rubric asks more than the best public SDKs deliver. Measured at
main 8759f219: none of the eight exemplar runs scores A (openai-node 66.7 percent on the TypeScript
SDK rubric is the best; sentry-mcp 31.3 the lowest). The rubric stays that strict. A is still at
least 85 percent of the applicable rows and 9 of 10 buyer-first rows, and `bench/data/policy.json`
is unchanged.

What changes is the gold-exemplar control. It used to require every exemplar to score A, which the
rubric makes impossible. It now proves that the instrument reads a real SDK correctly. The control
passes for an exemplar when both hold:

1. Every row below pass (fail, partial or unknown) has a current written ruling. None without a
   ruling, none stale (the ruling was written against another note), none open.
2. Rows ruled `instrument-gap` (bench could not read that SDK on that row) are at most 10 percent of
   that exemplar's applicable rows. The ceiling is the constant `INSTRUMENT_GAP_CEILING` in
   `bench/calibrate/control.ts`.

`bench exemplars` exits 0 only when every exemplar passes. An exemplar that cannot be loaded fails.

The exemplar's score is kept and shown as a reference line next to Lockstep's grade for the same
area: "best public SDK scores X on this rubric". `bench exemplars --write` stores it in
`bench/data/exemplars/reference.json`; `bench grade`, the run JSON and the ledger run entry carry it.

Rejected: lowering the A bar to what exemplars reach. The bar is what a buyer needs, not what exists.
Rejected: dropping the control. Without it nothing shows that a failed row is the SDK's fault and
not the instrument's. Rejected: tuning criteria until an exemplar passes. A criterion changes only
when it is wrong about the rule, through a version bump and a ledger entry; if the exemplar really
breaks the rule, the row stays failed and the ruling names the file and line.

## `inspect --json` leaves the graph's size to `inspect --graph` (2026-11-25)

Founder rule: no command is slower than it was before campaign 2 (`fa44b9b`) on any spec, in wall time or in
CPU time. `inspect --json` was, on the three largest smoke specs (PagerDuty 1.35 times the wall time and 1.65
times the CPU time), and a third of that was one number: `model.graphBytes`, the size `graph.ndjson` would
have. Counting it means packing every record of the graph the way the file writes it, which on PagerDuty took
longer than reading the spec. Nothing but the size gate reads the number.

So the model block of `inspect --json` no longer has `graphBytes`. It keeps the digest, which hashes every
node once and packs nothing. `inspect --graph` prints the model block alone with `graphBytes`, as the design
said it would (design-pr3 3.15, G2.2), and the flag check now accepts it; before, the command read `--graph`
but the check in front of it refused the flag, so no run reached it. The size gate is measured where it was:
`test/graph-corpus.test.ts` counts the bytes the writer writes for every corpus spec, and a bench row that
wants the number runs `inspect <spec> --graph` and reads `graphBytes`. No bench file read it from
`inspect --json`, so no stick file changes with this.

The same rule moved four other costs out of `inspect --json`, none of which changes a byte it prints: the
legacy view is no longer built to print nine counts (`legacySummary` reads them from the graph); JSON text is
parsed once, not once to name its format and once to load it; a JSON document that names no other file is no
longer copied whole by the bundler; and a command that reads a spec no longer loads the generation inputs, the
MCP server emitter or the `yaml` package before it needs them (`src/commands/spec-load.ts`,
`test/startup-imports.test.ts`).

`generate` had the same rule to meet against main, and its time is two gates: the kit's strict typecheck in
this process and the Go toolchain in its own. They ran one after the other. The Go gate is now begun before the
typecheck and read after it (`beginGoGate`): its four commands run in their old order on a worker thread, and
its line prints where it always did. On petstore that is 0.76 times main's wall time (95% 0.74 to 0.78, nine
paired rounds, run the way bench perf runs them). It is not free:
the two gates share the machine's cores, and the run's CPU time rose from 1.03 to 1.05 times main's. A module
with more than 1 MB of Go source (`CONCURRENT_GATE_BYTES`) is gated after the typecheck as before, because both
hold gigabytes there. Setting that constant to 0 puts every run back to one gate after the other.

What would flip it: a reader of `inspect --json` that needs the size on every run. It then asks with
`--graph`, or the writer's packing is made cheap enough to print the size by default again.

## A kit of a spec with no scheme sends the credential when set and still says it declares none (2026-11-25)

Decision 3 of the 2026-11-22 entry said a client sends `Authorization: Bearer` only when the credential is set,
when the spec declares no scheme. Until now only the MCP server did. The TypeScript, Python and Go SDKs, the CLI
and the HTTP baseline of `check` sent nothing, so `credential.env` read `(none)` on those surfaces. They now send
`<PREFIX>_API_KEY` (or `api.tokenEnv`) as a bearer, or in the `auth.fallback` header, when it is set, and call
without it when it is not. `auth.fallback: none` still turns all of it off. The CLI's command table now records
`auth: bearer` for such a kit, where it recorded `none`.

What did not change is what the docs say about the API. Since 2026-08-24 a kit of a spec with no scheme has said
"This API does not declare authentication", and the first version of the fix dropped that line and printed an
Authentication section that read as if a key were required. README, AGENTS.md and MAINTAINING.md keep the line,
and README and AGENTS.md add one sentence naming the optional credential and saying it is sent only when set.
The docs tell this case apart from a declared scheme by the view's one scheme being the fallback (`$default`,
which an OpenAPI component name cannot spell). Kits of specs that declare a scheme do not change.

Kit bytes of no-scheme specs change, so `test/fixtures/quality/golden.json` is re-captured: four of the seven
tracked kits (customer, jikan, widget, kit-cold) change in their SDKs, CLI and docs, with identity, operation IDs
and surface check IDs unchanged.

What would flip it: a no-scheme API whose server rejects a request that carries an unexpected `Authorization`
header. Its owner sets `auth.fallback: none`; if that becomes common, the default flips to none and the
credential becomes opt in.

## An inline type is named by where it sits, and a repeated shape keeps its own name as an alias (2026-11-26)

The native SDKs declare the planner's type names as they are, so the planner's names for inline shapes became
user-visible in PR 6. They were built from hint words alone: an operation's response was `ResponseSchema`, the
next one `ResponseSchema2`, an array item `DataResponseSchema`. The counter followed id order, so adding an
unrelated operation that sorted first renamed an exported type in a kit with no lock.

An untitled inline shape is now named from its breadcrumb id (design-pr3 3.2): the owner, then the site, then
the steps. The owner of an operation's shape is the operation's resource path and verb (`payments list`); of a
component's shape, the component name. The site is `body`, `response` for a 2xx, `error <status>` otherwise,
the parameter or header name, or `event`. A step is the property name, `item` (array items), `value` (map
values), `item <n>` (tuple), `variant <n>` (oneOf, anyOf), or nothing (allOf). So the shape at
`GET /payments` 200 `data[].attributes` is `PaymentsListResponseDataItemAttributes` in TypeScript and Go and
`PaymentsListResponseDataItemAttributesType` in Python. It is one word list for the three targets, and each
target spells it in its own casing. A titled shape keeps its title, and takes its place name before a counter
when the title is taken.

A shape that is `sameAs` another (design-pr3 C2) keeps its own place name. It is declared as an alias of the
group's representative, in the representative's module (TypeScript `type A = B`, Python `A: TypeAlias = B`,
Go `type A = B`), and it is referenced by its own name. So an added operation whose shape sorts first never
renames an exported type. Without this, adding an operation can rename a type, and dropping the alias doubles
the declarations (about half of GitHub's 9,438 inline shapes are sameAs members).

A lock wins: a kit with `lockstep.lock` keeps every locked type name byte for byte
(test/inline-type-names-lock.test.ts regenerates a lock captured before the change). A kit with no lock gets
the new names once. On GitHub the inline names with a `Schema` suffix or a counter fall from 1,349 to 72, and
the alias lines add about 8 percent to sdk/models. What would flip it: the founder preferring shorter names
for deep shapes (the longest GitHub name is 119 characters) over names that say where the shape sits.

## The quality golden is re-captured for the native kits, and the surface gate reads them (2026-11-26)

`test/fixtures/quality/golden.json` is re-captured once for PR 6 (design-pr6 decision 14). Identity, operation
IDs and surface check IDs are unchanged in all seven tracked kits. The classes of difference:

- Layout: the native module trees (`sdk/**` and `dist/sdk/**`, `src/<import>/**`, `go/**`) with the vendored
  runtimes under `sdk/core`, `<import>/_runtime` and `go/internal/runtime`, the generated `tests/ts`,
  `tests/python` and Go tests, and the `.lockstep` stamps replace the single-file SDKs. `sdk.ts` and `sdk.py`
  are re-export files (decision 13). Five kits go from 109 to 208 files, the two Harbor kits from 134 to 258.
- Method docs: one TypeScript line with the summary, the route, `@param` for described arguments, `@returns` and
  `@throws` when the spec declares errors; Python keeps an `Args` section for described arguments on the sync
  method, the async twin is the summary line, the result is the return annotation, and the resource base class
  documents `Raises`. Both stay inside the G6-08 line budget. Polished docs in the lock now reach them.
- Package metadata: the npm `files` allowlist is the release manifest's `npmFiles` again, devDependencies pin
  pyright and TypeScript, the sdist include list is back, and the npm keywords name the input.
- Behavior bytes: dispatch constants are applied after caller values, a free-form object model is read by key,
  a GET with no declared content is a read of unknown, Python models refuse an explicit null for an optional
  non-nullable field, and the smoke tests fill the credential variable with a placeholder when the API needs one.
- Hashes: the release and artifact manifests and the proof hashes that bind all of the above.

The public SDK surface gate (`src/sdk-quality-surface.ts`) reads the native surface: the whole sold declaration
tree, the chains and field names in `surface-contract.json`, raw responses through `asResponse` and
`with_raw_response`, pagination and streams through the method's own return type. A Python result is documented
by its annotation and its errors by the resource base class, so the docstrings stay in budget.

What would flip it: a reviewer who wants a Returns and Raises section on every Python method pays for it in the
G6-08 Python budget (70 lines per operation); the pagination vectors are at 69.8 without them.

## A credential replaces the runtime's own headers, and a header the caller set outranks it (2026-11-26)

Two PR 6 repairs disagreed: d54677ff let any header the request already held outrank the credential, so a key
whose scheme sends it as `User-Agent` lost to the runtime's own user agent; 5de3747c made Python place the
credential over any header, so a per-call `extra_headers` Authorization lost to the key. One rule in the three
runtimes now: the credential replaces what the runtime set itself (`User-Agent`, `Accept`, platform and
version headers), but not a header the caller set (client default headers, declared header parameters, per-call
headers), and the first credential of one request keeps a header against a later one. Each runtime carries the
caller's header names to the placement (`held` in TypeScript and Go, `Prepared.held` in Python). No vector pins
this; the auth, options, request and oauth vector areas give the same results before and after.

What would flip it: a vector that says the credential wins over a caller's header. Then the held set goes away
and the placement writes over every header.

## An omitted request body, `{}` and JSON null are three requests, and the native lists fail closed on a replay (2026-11-26)

A JSON body the SDK takes field by field is sent when it is required (as `{}` when no field is given) and, when
it is optional, only when the caller gives one of its fields. `{}` and JSON null are sent on purpose through a
whole-body option that every runtime has: TypeScript `RequestOptions.body` with `JSON_NULL`, Python `body=` with
`JSON_NULL`, Go `WithBody` with `JSONNull`. This replaces the 2026-11-26 emitter fix (b7d67c64, finding F2.6)
that sent `{}` for every optional body: Notion's check failures came from steps whose body is `{}`, which the
native kit could not express, and `check` now passes such a step (and a `null` one) through the option. An
omitted step sends no body, as the HTTP side does. A Go nil body is no body; it used to send `null`.

Two list rules the legacy SDKs had come back in all three runtimes. A next page whose items equal the page just
read raises a decode error, "pagination made no progress: repeated page", instead of walking until the server
stops it. A cursor list whose top-level `next` is a link reference (the check oracle's `nextLink` rule in
`src/paginate.ts`), or whose cursor is an absolute URL, continues at that link, with its query, on the same
origin and path; elsewhere the list ends with a warning. Whether a value is a link is read from the value, so
the planner and the frozen descriptor lock do not change.

What would flip it: an API that answers an optional body left out with 415. Its owner passes `body: {}`; if
that becomes common, an optional fields body defaults to `{}` again and omission becomes the option.

## Go declares two decode divergences, and a non-JSON stream event is a typed per-event error (2026-11-26)

Two decode vectors stay red for the Go kit on purpose. Each is a declared Go divergence (G6-04), not a bug:

- `decode/null-for-non-nullable-kept`. A null in a required field the spec never marks nullable (`owner: type
  string`) is kept as null by TypeScript and Python. Go decodes it to the zero value `""`. A Go `string` cannot
  hold null, and making required fields pointers breaks the round-trip rule above (required fields are values).
  Go has no strict-responses option today; when it gets one, that null raises a validation error there, as
  Python's `decode/null-for-non-nullable-strict-raises` does.
- `decode/undeclared-binary-is-bytes`. The operation declares `application/json` (Metadata) and the server
  answers `application/octet-stream`. TypeScript and Python return the bytes under the Metadata type, which is a
  type lie the caller cannot see. Go keeps the declared result type (`(*Metadata, error)`) and fails with a
  `KindDecode` APIError whose `Body` is the whole answer, byte for byte, and whose `Header` carries the
  content type. No byte is lost and no type lies. A per-operation `[]byte` signature would break the normal
  JSON answer of the same operation.

A typed Go stream (`Stream[Event]`) that receives data that is not JSON yields that event instead of ending:
`Next` returns true, `Current` is the zero event and `CurrentErr` returns a `KindDecode` APIError whose `Body`
is the text. The next event clears it. This matches TypeScript and Python, which yield the text, without
putting a string where Go has a struct. The wirekit Go host and the check harness report it as its text, so
`streaming/data-not-json-yields-text` passes for Go.

What would flip it: a founder call to change the frozen vectors, or a Go caller who needs the null kept, which
would mean pointer fields for required values.

## DRAFT for founder review: the decisions PR 6 rests on, D1 to D12 (2026-11-25)

Status: draft. These twelve entries record the defaults PR 6 was built on (design-pr6 section 12). The
founder confirms or changes each one; until then each is the design's recommended default, and the code ships
that way. When one is confirmed it moves into its own dated entry above and its draft line here goes.

### D1. No idempotency key is minted by default, in any language

Kept from "An idempotency key is the caller's, never the client's" (2026-08-25). The three SDKs send the
caller's key and reuse it on every attempt; an unsafe call without a key is sent once. `idempotency.mint:
when-declared` mints `<slug>-retry-<uuid>` for operations that declare the header. Go minted by default and
stops (a behavior change, in the changelog). `generate` prints one line when the spec declares the header and
the mode is `never`, naming the setting. The rows ts-sdk/R3, py-sdk/R2 and go-sdk/R3 fail on the default kit;
the design asks for three `accept` ledger entries that name the constraint, and the criteria keep the
when-declared result as evidence. Those ledger entries are not written yet. What would flip it: the founder
switching the default to `when-declared`, which passes the three rows and reverses the 2026-08-25 entry.

### D2. Python returns pydantic models

Breaking for code that indexes results as dicts. No dict mode; `to_dict()` exists on every model; the
changelog says it. The models are lenient by default (unknown fields and enum values kept), strict with
`strict_responses` or `sdk.strictResponses`. What would flip it: none planned; the founder accepted this
before the PR.

### D3. Each kit vendors its runtime; nothing is published

The runtime of each language is copied byte for byte into the kit and stamped with its version and per-file
sha256 in `.lockstep/runtime.json`. There is no runtime package on npm, PyPI or a Go proxy, which matches the
campaign rule that nothing is published. The kit's third-party dependencies are what the runtime needs:
Python `httpx`, `pydantic` 2 and `typing-extensions`; TypeScript and Go core none (Go is standard library only;
the optional `go/otel` module pins OpenTelemetry v1.41.0, the newest version on the Go 1.24 floor). What would
flip it: a customer that wants one shared runtime across several kits, at the cost of a third-party name in
their dependency tree and a publish step.

### D4. `sdk.ts` and `sdk.py` stay as re-export files for now

Both are now one-line re-exports of the module trees, kept so `cli.ts`, `mcp.ts`, the harness and existing
imports still load a single file. They go in the first PR after PR 5 stage 3. What would flip it: keeping
the old full single files, which doubles the tarball and keeps a linker alive.

### D5. Kernel additions A1 and A2: the `params` argument slot

`src/wirekit/protocol.ts` gains one `params` ArgSlot and `src/wirekit/hosts/ts.ts` one case that builds the
TypeScript params object from query, header, cookie and body fields. About 40 lines, additive, in a commit of
its own. What would flip it: refusing kernel edits from PR 6 (cut C12), which leaves ts-sdk/N3 partial.

### D6. Owner moves: ts-sdk/Te3 and py-sdk/X2 to PR 8, py-sdk/X3 to PR 9

Recommended yes to all three. Not applied: guard G5 rejects an owner change once the owner PR has started,
and there is no ledger kind for an owner move. Until the founder rules (an accepted exception, or a guard
procedure), the three rows stay with PR 6 and are expected `unknown` or `partial` at merge.

### D7. The perf budgets compare like with like

AR-02 and the `generate` budgets compared the full command with anchor `fa44b9b`, which ran no Go toolchain.
`bench/data/budgets.json` now carries an `anchorComparison` block: both sides run with `--skip-gates`, and the
head side's Go files are left out of the file count. The product keeps the fast gates on by default; the
full command is gated on absolute numbers (G6-06). The stick change has its ledger entry. Not done yet:
`bench/perf/budget.ts` does not read `anchorComparison` (a bench-core request). What would flip it: turning
the gates off by default, which gives up the generate-time proof.

### D8. go-sdk/TS1 may install pinned Go tools into the bench cache

`staticcheck`, a pinned `golangci-lint` and `govulncheck` may be `go install`ed at pinned versions into the
bench cache, never into the repo or a kit. Not exercised in this PR. What would flip it: refusing tool
installs, which leaves TS1 `unknown` or partial.

### D9. A spec with no security scheme gets the credential as a bearer when it is set

All three SDKs send `<PREFIX>_API_KEY` (or `api.tokenEnv`) as `Authorization: Bearer`, or in the
`auth.fallback` header, when it is set, and nothing when it is not (PR 3 decision 3). `auth.fallback: none`
turns it off; `generate` prints one notice. The docs still say the API declares no authentication. What would
flip it: a common API that rejects an unexpected `Authorization` header; the default then becomes `none`.

### D10. Go keeps unknown JSON members in `ExtraFields`

Every response struct has `ExtraFields map[string]json.RawMessage`, filled by the runtime's decoder and
written back by the struct's `MarshalJSON`, so "unknown fields kept" holds in Go as in TypeScript and Python.
The decode path is in the runtime, not generated per type. What would flip it: dropping unknown members as
`encoding/json` does, which limits the Go forward-compatibility vectors to "does not fail".

### D11. Platform headers are on by default

`x-<slug>-client-lang`, `-package-version`, `-os`, `-arch`, `-runtime` and `-runtime-version` go out on every
request; `sdk.platformHeaders: false` turns them off. What would flip it: a customer whose gateway rejects
unknown headers; the kit then sets the flag, and the default flips if that becomes common.

### D12. Python's floor stays 3.9, with one typing style

`Optional[...]`, `Union[...]` and builtin generics on every floor, because pydantic evaluates annotations at
run time and `X | None` does not exist on 3.9. The 3.10 floor now writes the same text as 3.9. What would flip
it: raising the floor to 3.10, which allows the shorter style and drops a supported version.

### Open questions from design-pr6 section 13, for the founder

- Question 3. `LanguageId` (PR 3, `src/client/targets/registry.ts`) and `GeneratorId` (PR 2,
  `src/read/dialects/fingerprint.ts`) are the only definitions in this tree; PR 4's `src/lang.ts` and its
  `GeneratorId` are not here. PR 6 adds no language or generator enum and uses `TargetId`. Whoever merges PR 4
  folds the duplicates.
- Question 8. PR 4's `DialectPack` and `PackFixture` are not in this tree, so the Lockstep pack
  (`src/read/dialects/packs/lockstep.ts`) is not written. `test/read-lockstep-kit.test.ts` stands in for its
  fixture: it generates the Harbor kit from the committed `examples/harbor` spec (no kit is committed) and
  reads every operation back from `api.md` and `.lockstep.stats.yml` with PR 2's readers. Two things for the
  PR 4 owner: whether a local, generated kit may stand in for a pinned public repository, and that PR 2's
  stats reader picks only `.stats.yml` and `.castiron.stats.yml`, so the pack's marker rule must name
  `.lockstep.stats.yml` itself. No `"lockstep"` `GeneratorId` was added.

### D13 (draft, 2026-11-26, superseded by D15). generate may reach PyPI for the Python gate

The fast Python gate imports every module of the written package through `uv`, with `httpx`, `pydantic` and
`typing-extensions` pinned to the versions `runtime/python/uv.lock` tests against
(`PYTHON_GATE_DEPENDENCIES` in `src/emit/python/index.ts`). On a machine whose uv cache lacks them, the first
`generate` downloads them and possibly a Python 3.9 interpreter. The child runs with `-I -B`: the kit directory
cannot shadow an import and no bytecode lands in the user's tree. `UV_OFFLINE=1` keeps it offline (the gate then
fails on a cache miss, naming the package); `--skip-gates=python` skips it. Why: an import gate that cannot load
pydantic proves nothing about a pydantic kit. What would flip it: a vendored wheel set, or making the Python gate
opt-in.

### D15 (2026-11-26). generate's default gates run offline and run no generated code

Founder rule: the default `generate` reaches no network and runs no generated code. The default gate level is
`offline` (`src/emit/gates.ts`): strict tsc and the kit-surfaces compile, Python's py-links (every import of the
package resolved against the written files, in Node) and py-compile (the floor interpreter through
`uv run --offline --no-project`, compile only), and Go's gofmt, vet and build (`GOPROXY=off`). The import of every
Python module with pinned httpx, pydantic and typing-extensions, which may download them, is `--gate=fast`. The
two tsc runs happen in checker processes started before generation (`src/emit/ts-check.ts`), so the compiler's
start-up overlaps generation. Not taken: turning the tsc and Go gates off by default to meet the anchor time rule
(ef526669, reverted in eb1640ef): it met the rule by checking less, and the anchor ran its typecheck. The default
`generate` is still slower than the anchor fa44b9b; the numbers and the open question are in the PR 6 perf report,
for the founder.

### D16 (2026-11-26). generate's gates start while the kit renders; nothing they check is cut

Every gate D15 lists still runs at the default level. What changed is when the work happens and what is done
twice. The vendored TypeScript runtime's dist output is copied from `src/data/runtime-ts-dist.json` (made by
`scripts/pr6/runtime-ts-dist.mjs`, read by loadRuntimePacks, used only for a module's exact bytes and the same
compiler version; `test/runtime-ts-dist.test.ts` fails while it is stale). The checker processes get their input
in argv (a stdin only ends when the event loop runs, so they used to warm up after generation) and start before
the generation modules load. writeKit reports each rendered group: after the go group the Go gate runs in a
scratch copy of the go folder, after the packages group the checkers get the TypeScript files as the folder will
hold them and record every file system answer they get. After the write an early result stands only when the go
folder is the copy byte for byte and every recorded answer still holds; otherwise that gate runs on the written
kit. gofmt and go vet run beside go build, and py-compile beside py-links. Paired, interleaved, 7 rounds, load
under 8: default generate is 1.12x the anchor on petstore (0.687 s vs 0.616 s), 1.13x on Harbor, 1.01x on
GitHub; user CPU is about 5x the anchor's on the small specs, because the three checker processes, the Go
toolchain and the Python interpreter run beside generation. Not taken: a persistent V8 compile cache or startup
snapshot for the checkers (it would speed every run after the first, but hides start-up cost instead of cutting
work).

### D17 (2026-12-01). The checker processes parse JSDoc as tsc does and run without TurboFan

Founder rule: the default `generate`, every default gate running, is no slower than the anchor's default generate
(wall ratio at most 1.00). The checker processes (`src/emit/ts-check-child.ts`) now parse JSDoc in the mode tsc's
own command line sets (`ParseForTypeErrors`: in a .ts or .d.ts file only the comments that can give a type error),
which parses the 5 MB of standard library and node types in about 60% of the time and changes no diagnostic
(`test/ts-check.test.ts` checks both programs against the spawned tsc commands), and run with `--max-opt=2`
(Maglev, no TurboFan), which cuts each checker's CPU time by about a quarter. Paired, interleaved, 7 rounds, load
7 to 8, an empty cwd per sample: petstore 0.74 s against the anchor's 0.74 s (1.00x; 1.12x before), 5.2 s user
against 6.2 s; Harbor 0.79 s against 0.78 s (1.01x; 1.09x before); GitHub 8.75 s against 8.89 s (0.98x; 1.03x before), 32.5 s user against 35.6 s. Where the time goes on
petstore at load 7.5: generation ends about 0.70 s in (module load and spec 0.15 s, the TypeScript SDK and its dist
compile 0.17 s, the CLI and MCP compile 0.18 s, the write 0.14 s); each checker is ready about 0.45 s in and its
check takes 0.23 s (tsc-strict) to 0.35 s (cli.ts, the largest file), so the gates end 0.05 s to 0.15 s after
generation. Not taken: one checker process that parses each file once for both programs (keyed by the language
service's DocumentRegistry settings key), and two processes (tsc-strict with the MCP modules; cli.ts). They cut
user CPU further but run checks one after the other, which then end after generation. Paired on petstore: one
process 1.06 s and 4.3 s user where three took 0.98 s and 6.8 s; two processes, the flags on, 0.94 s and 4.8 s where
three took 0.87 s and 5.5 s. A checker given Lockstep's runtime as declarations instead of source checked no faster.

### D14 (draft, 2026-11-26). Design-pr6 parts not built in PR 6, each with an owner

- I.4: docs examples come from the pack binding (`tsBindingOf`, the Python and Go call builders), not from
  `LanguagePack.example`, because the README calls need the reference store's seeded values. Owner: PR 9 (docs).
- I.6: done in round 4. `src/legacy-emit/webhooks.ts` is gone. The kit's `webhooks.ts`, `src/<pkg>/webhooks.py`
  and Go `VerifyWebhook` are generated event types plus a thin wrapper that hands the scheme the model planned
  (`TransportPlan.webhooks`, now carrying hmac-sha512, the prefix and the tolerance) to the vendored runtime
  (`src/legacy-emit/webhook-events.ts`). The runtimes cover every scheme `webhooks.signature` can declare;
  `runtime/testdata/webhook-schemes.json` runs in all three. TypeScript gained `verifyWebhookSync`, which takes
  node:crypto from the host at call time, because SEC-12 calls the kit's verifier synchronously; `verifyWebhook`
  stays on WebCrypto. The kit-root `webhooks.py` is now a re-export of the package module, as `sdk.py` is. Still
  open: the SEC-12 red fixture mutates `dist/webhooks.mjs`, which no longer holds the window check (a stick change).
- G6-17: no descriptor dump command, so the gate cannot run. Owner: PR 6 follow-up.
- 6.7 deletions still open: `src/py-sdk/names.ts` (test import). `src/legacy-emit/webhooks.ts` is gone (I.6). `src/py-sdk/entry.ts` moved
  into `src/emit/python/layout.ts`; `src/go/gate.ts` is gone (generate's Go commands are in `src/emit/gates.ts`,
  which `bench/lab/campaign.ts` and the Go tests now run; the check harness keeps `goEnv` and `goToolchain` in
  `src/go/harness.ts`). Owner: whoever moves those importers.
- Go GraphQL: the capability ledger still omits GraphQL operations on Go. The Go runtime and writer carry the
  document (`Operation.GraphQL`), so the follow-up is the Go pack's methods. Owner: PR 6 follow-up.
