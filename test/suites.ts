/** Which suite each test file belongs to.
 *
 * `pnpm test` runs the default suite: every test file not named here. It must
 * stay green on the documented runtime (Node 22, any npm, no Python `build`)
 * in a fresh `git archive` export, and finish in a few minutes.
 *
 * `pnpm test:slow` runs SLOW_SUITE. These files each took 5 seconds or more in
 * the 2026-11-17 Node 22 run (seconds in the comment). They start reference
 * servers, generate and strict-compile whole kits, or spawn Python, and they
 * run on any Node 22 machine.
 *
 * `pnpm test:release` runs RELEASE_SUITE. These files prove byte-reproducible
 * release archives, so they need the pinned release toolchain (see
 * `src/artifact-toolchain.ts`). The suite refuses to start on any other
 * toolchain and says what is missing, instead of reporting 20 red tests.
 *
 * `pnpm test:all` runs all three. CI runs that on the pinned toolchain.
 *
 * A file belongs to exactly one suite. `test/suites.test.ts` fails when an
 * entry names a file that does not exist or appears twice. */

export const RELEASE_SUITE: readonly string[] = [
  "test/artifact-proof.test.ts", // materializes npm, wheel, sdist archives
  "test/pkg-metadata.test.ts", // npm pack --json shape of the pinned npm
  "test/publish.test.ts", // runPublish over the full artifact proof
  "test/release-artifacts.test.ts", // real npm, wheel, sdist members
  "test/sdk-quality-corpus.test.ts", // golden proof evidence names the toolchain
  "test/sdk-quality-gate.test.ts", // executes the artifact proof per kit
];

export const SLOW_SUITE: readonly string[] = [
  "test/adapt.test.ts", // 7.5
  "test/audit-engine.test.ts", // audit with client subjects against a local API (needs dist and uv)
  "test/body-pagination-default-server.test.ts", // 9.4
  "test/python-type-hints.test.ts", // uv runs the kit's type modules
  "test/check-robustness.test.ts", // 7.8
  "test/cases-property.test.ts", // 1.1 warm; reads the pinned regrade specs (fetches them when BENCH_CACHE is empty)
  "test/cases-specs.test.ts", // 4.6 warm; same specs
  "test/cold-start-probe.test.ts", // 8.6
  "test/contract-specs.test.ts", // 5.0 warm; reads the pinned regrade specs (fetches them when BENCH_CACHE is empty) and builds Stripe in a child
  "test/corpus-aggregate.test.ts", // 23.5
  "test/corpus-compile.test.ts", // 6.1
  "test/corpus-launcher.test.ts", // 33.7
  "test/customer-findings.test.ts", // 6.8
  "test/demo-lies.test.ts", // two kits generated and checked (needs dist and uv)
  "test/dispatch-path.test.ts", // 7.0
  "test/emit-go.test.ts", // 2026-11-25 PR 6: Go kits through gofmt, vet, build and go test
  "test/emit-py.test.ts", // 2026-11-25 PR 6: Python kits through pyright and pytest, about 60
  "test/emit-ts.test.ts", // 2026-11-25 PR 6: TypeScript kits through strict tsc and node --test, about 27
  "test/envelope.test.ts", // 8.0
  "test/kit-error-body.test.ts", // 2 warm; a kit's typed error body in TypeScript (strict tsc), Python and Go (go run)
  "test/commands-replay.test.ts", // replay of a planted finding through real workers (needs dist, go and uv)
  "test/commands-check.test.ts", // 13; the built CLI in a child process, three runs with real workers
  "test/engine-evolve.test.ts", // check --evolve on a strict SDK (needs dist)
  "test/engine-harbor.test.ts", // 63; check on Harbor with six subjects, three times, and on the anyOf trap (needs dist, go and uv)
  "test/engine-live.test.ts", // 3; check against a local API with writes allowed (needs dist)
  "test/engine-report.test.ts", // check --report writes one static HTML file (needs dist)
  "test/engine-review-fixes.test.ts", // a broken SDK fails, the kit's guards are not faults, --subject docs (needs dist, go and uv)
  "test/engine-resend-shapes.test.ts", // Resend's after-id list and comma-joined form array pass on a fresh kit (needs dist, go and uv)
  "test/engine-project-kit.test.ts", // check in a project judges the kit at generate.out; a kit built for another route fails (needs dist)
  "test/engine-readonly.test.ts", // 12; check against the independent Harbor script with six subjects (needs dist, go and uv)
  "test/flows-graph-specs.test.ts", // 1.2 warm; reads the pinned regrade specs
  "test/flows-plan-specs.test.ts", // 1.5 warm; plans the pinned regrade specs
  "test/graphql-kit.test.ts", // 13.0
  "test/conformance.test.ts", // generates kits, runs the SDK and published client subjects (needs dist and uv)
  "test/form-encoding.test.ts", // form and multipart calls on kit subjects (needs dist and uv)
  "test/go-sdk.test.ts", // generates kits and runs the Go subject (needs dist and go)
  "test/graphql-transport.test.ts", // the GraphQL kit's subjects on recording servers (needs dist and uv)
  "test/published-request.test.ts", // published Python clients as adapter subjects (needs dist and uv)
  "test/py-package.test.ts", // the Python package on kit subjects (needs dist and uv)
  "test/s2-formbody.test.ts", // the control and the TypeScript kit subject (needs dist)
  "test/scenario.test.ts", // authored scenarios through check on the stand-in (needs dist and uv)
  "test/harbor-demo.test.ts", // 17.0
  "test/harbor.test.ts", // 18.3
  "test/idempotency.test.ts", // 21.0
  "test/install.test.ts", // 55.9
  "test/judge-specs.test.ts", // 4.5 warm; every derived case of the pinned regrade specs over a real socket
  "test/kit-cli-behavior.test.ts", // 15.2 (2026-12-05, Node 26); seven kits, child processes, Python ptys
  "test/kit-deliverable.test.ts", // 12.3
  "test/kit-mcp-server.test.ts", // 19.0 (2026-12-05, Node 26); inline kits over stdio and HTTP
  "test/multipart-write.test.ts", // 13.9
  "test/org-fix-prove-docker.test.ts", // a fixture package proven inside docker run --network none (needs Docker and the local node:22-alpine image)
  "test/pager-coverage.test.ts", // 11.5
  "test/paginate.test.ts", // 15.8
  "test/parse-generate.test.ts", // 5.8
  "test/parity-matrix.test.ts", // the Harbor kit and three broken kits on all seven surfaces, docs fences through check (needs dist, go and uv)
  "test/post-only.test.ts", // 5.2
  "test/python-transport.test.ts", // 8.5
  "test/redact.test.ts", // 15.8
  "test/runtime-correctness.test.ts", // 5.4
  "test/runtime-workspace.test.ts", // 7.0
  "test/sdk-py-behavior.test.ts", // 7.1
  "test/sdk-quality-surface.test.ts", // 12.3
  "test/security-canaries.test.ts", // the six canaries drive the built CLI (check, audit, trust) as child processes
  "test/semantic-conformance.test.ts", // 6.1
  "test/selftest-command.test.ts", // check --self-test through the command (needs dist, go and uv)
  "test/selftest.test.ts", // every lie planted on six subjects (needs dist, go and uv)
  "test/sse-stream.test.ts", // 9.3
  "test/standin-run-specs.test.ts", // 3.7 warm; control to stand-in to judge to verdict on the pinned regrade specs
  "test/subjects-adapter.test.ts", // a client class on a wirekit worker (needs dist and uv)
  "test/subjects-docs.test.ts", // 2.5 warm; runs curl, node and uv per README fence
  "test/wirekit-host-orphan.test.ts", // kills a check with SIGKILL while its five hosts run (needs dist, uv and go)
  "test/subjects-kit-child.test.ts", // generates a 500-operation kit twice, once in a child (needs dist)
  "test/subjects-kit.test.ts", // 2.5 warm; builds the Go host and a uv environment when cold
  "test/targets-ledger-crash.test.ts", // kills a child that runs the built proxy (needs dist)
  "test/targets-policy-10k.test.ts", // 42; the 10,000 read-only plans
  "test/targets-policy.test.ts", // 7.8 with the bench cache
  "test/targets-standin-specs.test.ts", // 5.5 warm; the stand-in on the pinned regrade specs through the proxy
  "test/transport-behavior.test.ts", // 7.4
  "test/trust.test.ts", // trust with client subjects against a local API (needs dist and uv)
  "test/ts-typecheck.test.ts", // 42.2
  "test/typeless-enum.test.ts", // 5.1
  "test/verdict-export.test.ts", // exported vitest, pytest and go tests run before and after the fix (needs go and uv)
];
