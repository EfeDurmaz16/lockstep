# Report specification

Written 2026-08-21 for Report gate R1. This file is the contract. It was written before `lockstep report` exists.

The page a stranger reads answers two questions from public data only:

1. How well can an agent use this API right now?
2. Where do this API's spec and published clients disagree with the live wire?

Every number on the page names the evidence file that produced it. If a measurement could not run, the page prints why in that slot. There is no single readiness score. The five section results are printed next to each other. A composite is not allowed unless every component is printed with its own measured value. This campaign does not emit a composite.

## Stop rule

If the named spec URL cannot be fetched as a public GET, or the body is not OpenAPI we can parse into IR, the folder still writes. The page says there is no public spec and stops. That is a finding. Later sections print "not run: no public spec".

## Public data

Live third-party traffic is GET only, bounded, and rate-limit aware. No credentials against their host. No paywall. No write of any kind. Tokens never reach a written artifact. Agent task scoring never uses their live API.

## Evidence folder

`lockstep report` (R2) writes `experiments/reports/<name>/`:

| File | Section |
| --- | --- |
| `PAGE.md` | the page |
| `results.json` | machine-readable copy of every number |
| `evidence/surface.json` | RPT-A |
| `evidence/catalog.json` | RPT-B |
| `evidence/tasks.json` | RPT-C |
| `evidence/spec-wire.json` | RPT-D |
| `evidence/coverage.json` | RPT-E |

`results.json` repeats each section's status (`ran` or `skipped`), the measured numbers, and the skip reason when a section did not run.

---

### RPT-A Agent surface today

**Claims.** Whether this API already has a public MCP server or other agent-facing surface that they publish or officially link.
**Measured.** For each probed source: URL, HTTP status, fetched-at, and a short excerpt. Result is `official`, `unofficial-only`, or `none-found`. Official means they document or publish the server themselves. A community package that their docs do not link is `unofficial` and does not count as their surface.
**Source.** Public GET only. Fixed probes: the official MCP registry; npm names `{name}-mcp`, `mcp-{name}`, and `@{scope}/mcp` via `registry.npmjs.org`; the same names on the PyPI JSON API; `info.externalDocs` and `info.contact.url` from their public spec; public GitHub pages those docs already link. GitHub search that needs credentials is skipped and recorded as skipped.
**Does not claim.** That a listed server works. That absence means they have no private agent surface. That unofficial community servers are theirs. Quality, auth, or tool count of a found server.
**Reproduce.** `evidence/surface.json` lists every URL, status, and excerpt. Re-GET those URLs. The page links that file next to the result.

---

### RPT-B Catalog cost

**Claims.** How many tokens a naive one-tool-per-endpoint MCP catalog costs on this API, versus the generated code-mode catalog (`search` plus `execute`).
**Measured.** From their IR: `ops` = `source.operationCount`. Naive catalog: one tool per operation. Tool JSON is `{ name: operationId, description: summary or METHOD path, inputSchema }` built from path, query, and body params. Code-mode catalog: the existing `mcpToolsListJson` (two tools, cap 15). Tokens = `ceil(JSON.stringify(tools).length / 4)`, the same estimator as `estimateTokens` (now in `src/kit-runtime/mcp/tools.ts`). Report `ops`, `tokensNaive`, `tokensCodeMode`, `toolsNaive`, `toolsCodeMode`.
**Source.** Their public OpenAPI, parsed to IR. No live API. No vendor tokenizer.
**Since campaign 2 PR 7.** Kits have no code-mode catalog. The generated MCP server's own measured list (one tool per operation, or four search tools over the 12,000 token budget) is the generated side.
**Does not claim.** Billed tokens on OpenAI, Anthropic, or any other model. That the vendor ships either catalog shape. That a smaller catalog makes agents succeed. That tool descriptions match what they publish.
**Reproduce.** Fetch the spec URL in `results.json`. Parse to IR. Rebuild both catalogs. Recompute chars/4. Compare to `evidence/catalog.json`.

---

### RPT-C Agent task completion

**Claims.** How many IR-derived agent tasks the generated code-mode surface completes on a reference server built from their spec, not their production API.
**Measured.** Completed over attempted. Tasks are derived from the IR. A kind is included only when a matching operation exists:

1. `read`: first GET-by-id (kind `get`, one path param).
2. `list`: first list with no required filter.
3. `list-filter`: first list that has a query or filter param.
4. `cursor`: first list with pagination (follow one next page).
5. `nested`: first GET whose path has two resource segments after any version prefix.
6. `missing`: the same get as `read`, with a guaranteed-missing id, expecting the spec's listed not-found status (404 when 404 is listed).

Attempted = kinds that applied. Completed = checks that passed. Execute goes through generated `search` plus `execute` against `startReferenceServer` for that spec. Seed values come from spec examples or the same seed helpers the kit already uses. The page and `results.json` both say "reference server, not their production API".
**Source.** Their public spec only. The HTTP oracle is a local reference server generated from that spec. Their live host is never contacted for this section.
**Does not claim.** That their production API would complete the same tasks. That a paid LLM was run. That Harbor 20/20 transfers. That writes against production are safe. If generate or the reference server cannot start, the section prints why and leaves the slot empty.
**Reproduce.** Re-run `lockstep report` on the same spec URL. `evidence/tasks.json` lists each task id, the IR operation, the execute snippet, pass or fail, and the detail. The derivation rule lives in this file and is implemented in R3. Until R3 lands, the command prints `not run: task scoring not implemented` in this slot.

---

### RPT-D Spec truth

**Claims.** Where live GET responses disagree with their published spec: missing required fields, type or nullability mismatches, and fields the wire returns that the spec never names.
**Measured.** GET only. Cap 8 probes, the same as the `lockstep trust` default; trust can override its default with `--limit`. Prefer health or ready paths, then GET with no path params, then GET with one path param. Path params come from a spec example or from an id returned by a prior successful public list GET in this run. Never invent emails or customer ids. Compare 2xx JSON bodies with `specWireFindings`: `missing_required`, `type` (includes null vs non-null and enum miss), `extra_field`. Honor `Retry-After`. Stop after one 429. 401, 403, and 404 are recorded as not probed, not as spec lies. If every GET needs credentials or fails before a body, the section prints `not run` and why.
**Source.** Their public OpenAPI plus unauthenticated public GET to `servers[]` or `--base-url`. No credentials. No write.
**Does not claim.** Write paths, webhooks, streaming, or authenticated resources. That a 404 on a guessed id is a spec bug. Completeness of the API. That the spec is false everywhere; only the probed GET bodies are in scope.
**Reproduce.** `evidence/spec-wire.json` lists each probe (method, path, status) and each finding (kind, path, detail). Replay those GET URLs. Re-run the compare on the saved bodies if the host has since changed; the file is the run's evidence.

---

### RPT-E Client coverage

**Claims.** How many of the spec's operations a published SDK exposes, and which operation ids are missing from that client.
**Measured.** `covered / total` from `surfaceLag`: IR operations whose path and verb mapped to an export on the installed package, and the uncovered list (`operationId`, method, path). Runs only when `--sdk` names a public npm or PyPI package. The package is installed in a throwaway sandbox. Remote git URLs are refused, same as `lockstep adapt`.
**Source.** Their public OpenAPI plus the named public package on npm or PyPI. No generated Lockstep client is compared.
**Does not claim.** That missing operations are unused or wrong. That mapped operations work against HTTP. That our generated SDK is better. Customer audits compare published clients to HTTP; this section is coverage, not a wire audit. If `--sdk` is omitted, the section prints `not run: no --sdk`.
**Reproduce.** `evidence/coverage.json` records package, version, language, `covered`, `total`, and the uncovered rows. Re-install that version in a sandbox and re-map path plus verb.

---

## Page

R4 writes `PAGE.md`. A reader who does not know Lockstep should finish in two minutes. Every number links to its evidence file. No marketing voice. No adjectives. No em dashes. The last line states once what Lockstep would do about the findings, without pressure. It does not invent a number the folder does not contain.

## Out of scope

Private APIs. Write paths on their host. Webhooks. Streaming. Anything behind credentials. Sending the page. Pricing. Those stay in `docs/limitations.md` (R6) and in CAMPAIGN.md BLOCKED.
