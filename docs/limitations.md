# Limitations

Lockstep is usable as a compiler and conformance harness. It is not proof that a generated kit should replace a mature vendor SDK.

## Supported boundary

- OpenAPI is local input. Remote `$ref` URLs are not fetched.
- GraphQL SDL is local input to `inspect` and `generate`. Generation preserves the SDL as `schema.graphql` and points the generated project at that copy, so bare `inspect` and `generate` commands read the same source from the kit folder. `lockstep check` and `lockstep serve` exit 2 on a GraphQL schema: the evidence engine and the stand-in read an OpenAPI or Swagger 2 document, so a GraphQL kit is generated and compiled but not checked.
- TypeScript, sync Python, async Python, and Go are subjects of `lockstep check`. Go needs a Go toolchain (1.24 or newer) on PATH; without one every Go cell is `not-provable: toolchain-missing` and the other subjects are judged. Go is skipped for GraphQL APIs, has no webhook verifier, sends multipart text parts only (no `io.Reader` uploads), and keeps `date-time` fields as strings. The `Example` functions in `go/example_test.go` run under `go test` in the generate gate instead. Go method names follow TypeScript's with two exceptions: a fallback name drops the operationId namespace and a prefix that repeats the service (`Orgs.ListSelectedRepositories...`, not `Orgs.ActionsListSelectedRepositories...`), and a read that does not answer rows is `Get` or `Stream`, not `List`.
- Customer audits need an explicit published-SDK adapter. `lockstep adapt` drafts one for human review.
- `lockstep adapt` reads the SDK's source (TypeScript, plain JavaScript or Python) and maps each operation by the route a method sends. It never imports or runs the SDK while mapping. A route built at run time from values the source does not show is unread; when too little of an SDK is readable, adapt says so and exits 1 instead of reporting operations missing. With no readable client but shipped `.d.ts` files, it falls back to matching declared names, every row low. `--exports` still runs the v1 name matcher on a reviewed tree. See [adapt.md](adapt.md).
- Live third-party work is GET only. Observe, trust, and patrol do not POST.
- Success status selection reads `200`, `201`, `204`, and any other concrete 2xx an operation declares, and `204` and `205` are read as no-content. `206` is skipped: a partial response has to carry `Content-Range` or a `multipart/byteranges` body, and nothing in the pipeline sends `Range` or synthesizes a range, so an operation whose only declared success is `206` is generated and served as `200`.
- Generated SSE helpers read the live response as it arrives, in TypeScript and in both Python clients, with no event ceiling. `lastEventId` / `last_event_id` records the last dispatched event. Resume is explicit per call through `RequestOptions.lastEventId` in TypeScript or `last_event_id` in Python. Python `stream()` requires `with` or `async with`; `iterate()` manages cleanup for callers. GET streams with request bodies are rejected during generation because every executing surface cannot send them faithfully. The clients do not reconnect on their own, and Realtime sockets are still out of scope.
- Generated `mcp.ts` has no JSON-RPC transport or server entrypoint. Default code mode exposes two tool definitions, `search` and `execute`, over the full catalog, and search returns at most 15 catalog rows per call. Classic mode exposes one tool definition and dispatch branch per modeled operation through shared `callTool`, and refuses more than 15 modeled operations.
- The npm package is private. Install from this repository or a packed tarball.
- Generated TypeScript ships source. Its export points at `sdk.ts`; there is no generated build or `dist`.
- `lockstep check` strict typechecks the TypeScript files at the top of the kit and `sdk/index.ts` as one program when the kit has a `tsconfig.json`; an error is a `LS-KIT-COMPILE` finding that fails the run. That needs node's ambient types, so `@types/node` is a runtime dependency of lockstep and resolves from the installed package rather than from the project being checked. The cost is that installing lockstep puts `@types/node` in the consumer's tree; under npm's flat layout that can hoist node globals into a project that declared none.
- `lockstep check` does not run the README examples of a kit. The fence reader exists (`src/subjects/docs.ts`) and is not a subject of a run yet, so an example that prints something other than its documented output is not found by `check`.

## What `lockstep check` does not prove

`lockstep check` runs on the evidence engine ([verification.md](verification.md)). These are the limits of the engine.

- `check` judges the kit it is given. It runs the built modules the kit's manifest names (`dist/`, `bin/`), so a kit whose sources were edited and not rebuilt is judged as built. `lockstep verify` is the gate for a stale kit.
- A GraphQL schema and a spec with no operation (webhooks only) cannot be judged: exit 2.
- A read-only run proves no write. Against a live `--base-url` only GET and HEAD are sent unless `--allow-writes` names the host; every write operation is then listed as `not-provable: write-blocked`, and the run can still exit 0.
- Exit 0 means no finding fails the run. It does not mean every operation was proven: an operation with no binding on a subject, a missing toolchain, or an input the engine could not build is listed and does not fail the run. Read the "N of M operations proven on every subject" line.
- When a live API and the spec disagree and the control saw the same answer, the finding is blamed on `api`. The engine cannot know whether the API or the spec is the one the owner means. The finding names both fixes.
- On the stand-in, an answer that breaks the spec is the stand-in's own fault and never fails a run. So a stand-in run says nothing about the real API's answers. Only a live or replayed run does.
- A client whose response mapping is not known (a published SDK that declares none) is only checked, in what it returns, for an empty result and for fewer rows than the pages held. A changed or dropped field there is reported at medium confidence and does not fail a run. Every surface of a Lockstep kit, the MCP server included, is compared field by field.
- `check --self-test` measures the judges and the wiring to each subject. It does not show that a subject is correct. A lie in the request is planted by rewriting the recorded request after the subject sent it; the subject still got the answer to its original request.
- `check --evolve` runs on the stand-in only. A subject that passes it tolerates the five changes it tries (an unknown field, a new enum value, a dropped optional field, an unknown union variant, an integer above 2^53), not every change an API can make.
- Exported tests (`check --record`, under `exports/`) exist for the TypeScript, Python and Go SDKs of a Lockstep kit, through `ClientOptions.fetch`, `http_client` and `WithHTTPClient`. The CLI, the MCP server and any other subject get a curl file with the expectation as comments, which is read by a person and asserts nothing. A paged or streamed call, and a Go call that takes query values, get the curl file only. The Python and Go tests compare the top-level scalar fields of the returned value, not nested ones.
- `lockstep replay` runs a case on the stand-in or on a recording. It never calls a live API, so it cannot reproduce a finding that needs one unless the run was recorded with `--record --keep-values`.
- Streaming answers on a live target are not judged (`not-provable: streaming-live`). The proxy speaks plain HTTP on loopback; a subject that refuses an `http://` base URL is `not-provable`.
- Signing schemes and OAuth token exchange need `--trust-subjects`, which hands the real credential to the kit's processes.
- Writing to a real staging API has been run against local servers only.
- Java, Ruby, PHP and C# clients are not executed. Published npm and PyPI packages are not subjects of `check` in this build (`--published` exits 2).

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
