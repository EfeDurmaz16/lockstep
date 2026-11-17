# Limitations

Lockstep is usable as a compiler and conformance harness. It is not proof that a generated kit should replace a mature vendor SDK.

## Supported boundary

- OpenAPI is local input. Remote `$ref` URLs are not fetched.
- GraphQL SDL is local input to `inspect`, `generate`, `serve`, and the sampled local check. Generated clients send GraphQL documents to the reference server's POST endpoint. Generation preserves the SDL as `schema.graphql` and points the generated project at that copy, so bare `inspect`, `generate`, and `check` commands read the same source from the kit folder.
- TypeScript, sync Python, async Python, and Go execute in the sampled check harness. Go needs a Go toolchain (1.24 or newer) on PATH; without one claim 1 says `Go not run: no go toolchain on PATH` and judges the other three. Go is skipped for GraphQL APIs, has no webhook verifier, sends multipart text parts only (no `io.Reader` uploads), and keeps `date-time` fields as strings. The README Go fence is not run by the README check; the `Example` functions in `go/example_test.go` run under `go test` in the generate gate instead. Go method names follow TypeScript's with two exceptions: a fallback name drops the operationId namespace and a prefix that repeats the service (`Orgs.ListSelectedRepositories...`, not `Orgs.ActionsListSelectedRepositories...`), and a read that does not answer rows is `Get` or `Stream`, not `List`.
- `lockstep check` regenerates fresh temporary surfaces from the resolved spec. It compares up to 20 proposed runnable scenarios by default, selected CLI and direct `mcp.ts` dispatch calls, and runnable fences inside the generated README examples block with a local HTTP reference server. It does not read `generate.out`, the existing `lockstep.lock`, `python.floor`, or generation style settings. It then sweeps every modeled operation no scenario reached with one synthesized TypeScript call, and reports one status per declared operation. The sweep does not run Python or Go, and claims 2 to 4 stay sampled. An omitted operation is listed and never verified; unwaived omissions fail the run only above `--max-omitted` (default 10%). It is not a published-client audit.
- The raw-spec oracle in `lockstep check` validates requests against the OpenAPI or Swagger document, not the IR. It checks presence only: route, credential, required parameters, content type, and required JSON, form and multipart fields. It does not validate value types, enums or formats, it does not check responses, and it does not run for GraphQL sources. `check --against`, `audit` and `trust` do not use it.
- `lockstep check --against` probes every parameter-free GET. No candidates is inconclusive without contacting the oracle. If candidates exist but every probe returns no HTTP status, the oracle is reported unreachable. After any discovery response proves reachability, 404, 501, and individual transport errors are gaps. Temporary generated TypeScript, sync Python, and async Python clients vote on covered GETs, including seeded GET-by-id calls. The generated reference server votes only on comparable parameter-free GETs and can abstain on auth or different data populations. A reachable oracle with zero covered operations is inconclusive. Failed and inconclusive runs exit 1.
- Customer audits need an explicit published-SDK adapter. `lockstep adapt` drafts one for human review.
- `lockstep adapt` reads the SDK's source (TypeScript, plain JavaScript or Python) and maps each operation by the route a method sends. It never imports or runs the SDK while mapping. A route built at run time from values the source does not show is unread; when too little of an SDK is readable, adapt says so and exits 1 instead of reporting operations missing. With no readable client but shipped `.d.ts` files, it falls back to matching declared names, every row low. `--exports` still runs the v1 name matcher on a reviewed tree. See [adapt.md](adapt.md).
- Live third-party work is GET only. Observe, trust, and patrol do not POST.
- Success status selection reads `200`, `201`, `204`, and any other concrete 2xx an operation declares, and `204` and `205` are read as no-content. `206` is skipped: a partial response has to carry `Content-Range` or a `multipart/byteranges` body, and nothing in the pipeline sends `Range` or synthesizes a range, so an operation whose only declared success is `206` is generated and served as `200`.
- Generated SSE helpers read the live response as it arrives, in TypeScript and in both Python clients, with no event ceiling. `lastEventId` / `last_event_id` records the last dispatched event. Resume is explicit per call through `RequestOptions.lastEventId` in TypeScript or `last_event_id` in Python. Python `stream()` requires `with` or `async with`; `iterate()` manages cleanup for callers. GET streams with request bodies are rejected during generation because every executing surface cannot send them faithfully. The clients do not reconnect on their own, and Realtime sockets are still out of scope.
- Generated `mcp.ts` has no JSON-RPC transport or server entrypoint. Default code mode exposes two tool definitions, `search` and `execute`, over the full catalog, and search returns at most 15 catalog rows per call. Classic mode exposes one tool definition and dispatch branch per modeled operation through shared `callTool`, and refuses more than 15 modeled operations.
- The npm package is private. Install from this repository or a packed tarball.
- Generated TypeScript ships source. Its export points at `sdk.ts`; there is no generated build or `dist`.
- Sampled checks 2 and 3 strict typecheck the generated `sdk.ts`, `cli.ts`, and `mcp.ts` as one TypeScript program. That needs node's ambient types, so `@types/node` is a runtime dependency of lockstep and resolves from the installed package rather than from the project being checked. A packed install runs the same gate the development checkout runs, and checks 2 and 3 say `strict typecheck clean` when it ran. Where the types do not resolve at all, checks 2 and 3 report `strict typecheck unavailable`, the result is FAIL, and `lockstep check` exits 1. The gate never reports green on TypeScript it did not compile. The cost is that installing lockstep puts `@types/node` in the consumer's tree; under npm's flat layout that can hoist node globals into a project that declared none.
- Sampled check 4 strict typechecks each TypeScript fence inside the generated README examples block against the generated `sdk.ts` before running it, so an example whose annotations are wrong fails even when the emitted JavaScript prints the documented JSON. Type errors inside `sdk.ts` stay with sampled checks 2 and 3, and the example owns only its own.

## Chosen survivor

Collection GETs without a verb leaf remain kind `list`, including stream-like fortune, joke, and SSE paths. Deriving operation kind from content type would add a naming rule costed at one week. C5 declined that work because it fixes an annoyance, not conformance. Stream helpers use `op.stream` directly.

This is the only open Lockstep defect in the cleanup inventory.

## Evidence boundaries

- M3CFULL is 51/51 on the frozen corpus over 100 operations. Seven rows came from harness repairs and six from generator repairs.
- The frozen small band is 24/24 at 30 or fewer operations. The mid band is 23/23 from 31 to 100. The large band started this cleanup at 38/51. The old first-ten sample was 7/10 and is not the full-band metric.
- Current row evidence is in `experiments/cleanup/m3c-small.json`, `m3c-mid.json`, `m3c-large-a.json`, and `m3c-large-b.json`. The older `results.m3c-*` files are the pre-cleanup baseline.
- The pushed `v0.2.0` tag predates the delayed small and mid-band correction.
- MD is 100 on the frozen generated-kit DX set.
- Harbor is a reference environment, not a customer.
- Polar, Jikan, Whop, GitHub, and the public corpus are external validation, not customers.
- Vendor B, G, and H cells on a spec-derived server are NOT COMPARABLE. Handwritten B-model is 21/27 now and 25/27 before, against 27/27 for vendors.
- Rival mapped B-model is 47/48 vs 47/48. Its final comparable panel is 0/7 for Lockstep. Twilio is NOT COMPARABLE. See `experiments/rival/SCORECARD.md`.
- The blind panel still ships the vendor on most comparisons. Lockstep won 2/13 frozen vendor pairs, adyen and resend.
- SDK lag varies from zero to over a year. Lockstep has no measured release-lag number.
- Same spec plus same `lockstep.lock` gives stable names and identical generated bytes.

The cleanup accounting and full verification record are in `experiments/cleanup/REPORT.md`.
