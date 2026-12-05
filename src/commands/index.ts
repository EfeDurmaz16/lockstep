// The command table. One row per command; `load` imports the command's module only when it runs,
// so `lockstep --version` does not load the compiler. Lab instruments are not here: they moved to
// bench/lab and run as `pnpm bench lab <name>`.
import type { Command, CommandModule, FlagSpec } from "./registry.js";

const legacy = "legacy-global" as const;
const lazy = (load: () => Promise<CommandModule>) => load;

const SURFACE_MANIFEST_FLAGS: readonly FlagSpec[] = [
  { name: "--out", kind: "value", summary: "write the manifest to this file instead of stdout" },
  { name: "--config", kind: "value", summary: "lockstep.yaml to read" },
  { name: "--mcp", kind: "value", summary: "code or classic, as generate takes it" },
  { name: "--no-sanitize", kind: "boolean", summary: "keep raw identifiers, as generate takes it" },
  { name: "--allow-private-spec-url", kind: "boolean" },
];

const VECTORS_FLAGS: readonly FlagSpec[] = [
  { name: "--subject", kind: "value", summary: "kit (default) or runtime" },
  { name: "--target", kind: "value", summary: "ts,python,python-async,go (default all four)" },
  { name: "--mint", kind: "value", summary: "never,when-declared (default both)" },
  { name: "--area", kind: "value", summary: "only these areas, comma separated" },
  { name: "--id", kind: "value", summary: "only this vector id" },
  { name: "--cache-dir", kind: "value", summary: "where generated kits and host builds are kept (default .vector-cache)" },
  { name: "--descriptors", kind: "value", summary: "export: write descriptors.lock.json to this file" },
  { name: "--kit", kind: "value", summary: "descriptors: the generated kit to read" },
  { name: "--config", kind: "value", summary: "descriptors: lockstep.yaml to read, as generate takes it" },
  { name: "--json", kind: "boolean", summary: "print lockstep.vectors/v1 JSON" },
  { name: "--pure", kind: "boolean", summary: "also run the pure cases through each runtime's own tests" },
];

const READ_FLAGS: readonly FlagSpec[] = [
  { name: "--spec", kind: "value", summary: "the reference: an OpenAPI file (repeat for an API split over several files)" },
  { name: "--docs", kind: "value", summary: "the reference: a docs URL or folder, instead of --spec" },
  { name: "--claims", kind: "boolean", summary: "print claims and findings against the reference" },
  { name: "--lang", kind: "value", summary: "read only this language (repeat for more): ts, js, py, go, php, rb, java" },
  { name: "--kind", kind: "value", summary: "sdk, cli or mcp (default sdk)" },
  { name: "--sibling", kind: "value", summary: "an SDK of the same company (path, npm:pkg, pypi:pkg, github:org/repo), read first; a call the CLI or MCP source makes on it gets its request (repeat for more; needs --kind cli or mcp)" },
  { name: "--deadline", kind: "value", summary: "seconds before the read stops and the source is not judged (default 60)" },
  { name: "--json", kind: "boolean", summary: "print lockstep.read/v1 JSON" },
  { name: "--out", kind: "value", summary: "also write the JSON to this file" },
  { name: "--legacy", kind: "value", summary: "TEMPORARY build lever: off or dual (default), whether the old extractors read the languages that have a syntax frontend" },
];

/** Every flag `audit-surface` takes; src/commands/surface-audit.ts parses them. */
export const AUDIT_SURFACE_FLAGS: readonly FlagSpec[] = [
  { name: "--spec", kind: "value", summary: "the reference: an OpenAPI file (repeat for an API split over several files)" },
  { name: "--docs", kind: "value", summary: "the reference: a docs URL or folder, instead of --spec" },
  { name: "--sdk", kind: "value", summary: "a sibling SDK (path or github:org/repo): calls on it are followed, and it votes; without --spec or --docs the SDKs form the reference (repeat for more)" },
  { name: "--blackbox", kind: "boolean", summary: "start the binary, or connect to the URL, and list its tools or commands" },
  { name: "--base-url-env", kind: "value", summary: "the variable the binary reads its API base URL from; with --blackbox, each read-only entry is called once against a local recording server" },
  { name: "--credential-env", kind: "value", summary: "the variable the binary reads its token from; in call mode it holds a placeholder, never a real token" },
  { name: "--probe", kind: "boolean", summary: "one GET / to each default host the source falls back to (twice, 10 s apart, when the first answer looks dead)" },
  { name: "--deadline", kind: "value", summary: "seconds before the static read stops (default 60)" },
  { name: "--json", kind: "boolean", summary: "print lockstep.surface-audit/v1 JSON" },
  { name: "--out", kind: "value", summary: "also write the JSON to this file" },
  { name: "--baseline", kind: "value", summary: "a lockstep-baseline.json whose entries are suppressed" },
  // bootstrap puts a token read from --token-env or --token-stdin here, in memory; a token typed on argv is refused before any command runs
  { name: "--token", kind: "value" },
];

/** Every flag `check` takes. The registry refuses anything else before the command loads. */
export const CHECK_FLAGS: readonly FlagSpec[] = [
  // subjects
  { name: "--kit", kind: "value", summary: "check the kit in this directory (default: the kit in the working directory, else one generated into scratch)" },
  { name: "--gen", kind: "boolean", summary: "generate a kit into scratch even when the working directory holds one" },
  { name: "--spec", kind: "value", summary: "the spec to check, the same as naming it as the first argument" },
  { name: "--subject", kind: "value", summary: "run only this subject (ts, python, python-async, go, cli, mcp, control); may be repeated" },
  { name: "--published", kind: "value", summary: "a published SDK as a subject: npm:<name>[@v], pypi:<name>[@v] or a folder; may be repeated, and the packages are compared with each other" },
  // target
  { name: "--base-url", kind: "value", summary: "a live target, read-only unless --allow-writes names its host" },
  { name: "--against", kind: "value", summary: "alias of --base-url" },
  { name: "--allow-writes", kind: "value", summary: "a host that may receive writes; may be repeated" },
  { name: "--replay", kind: "value", summary: "answer from a recorded run directory or a HAR file" },
  { name: "--emulate", kind: "value", summary: "start a local emulator fixture and use it as the live target" },
  // input
  { name: "--scenarios", kind: "value", summary: "run the flows of this scenario file and nothing else" },
  { name: "--cases", kind: "value", summary: "read the cases from this lockstep.cases.json" },
  { name: "--write-cases", kind: "boolean", summary: "write the cases of this run to lockstep.cases.json" },
  { name: "--seed", kind: "value", summary: "the seed values are drawn from (default 1)" },
  { name: "--limit", kind: "value", summary: "at most this many cases and this many flows" },
  { name: "--evolve", kind: "boolean", summary: "add forward-compatibility cases (an unknown field, a new enum value); a subject that throws on one gets an advisory finding" },
  { name: "--evolve=gate", kind: "boolean", summary: "as --evolve, and a subject that throws on such an answer fails the run" },
  // safety
  { name: "--plan", kind: "boolean", summary: "print what would be sent and send nothing" },
  { name: "--max-requests", kind: "value", summary: "requests a live target may receive in this run (default 500)" },
  { name: "--rps", kind: "value", summary: "requests per second to a live target (default 2)" },
  { name: "--teardown", kind: "value", summary: "remove what the run in this directory left on the live target" },
  { name: "--keep-values", kind: "boolean", summary: "store response values of a live run, not only their shapes" },
  { name: "--trust-subjects", kind: "boolean", summary: "hand the real credential to kit subjects (signing schemes)" },
  { name: "--no-tag", kind: "boolean", summary: "do not tag requests to a live target with the run and the subject" },
  // verdict
  { name: "--baseline", kind: "value", summary: "the baseline file (default lockstep-baseline.json in the working directory)" },
  { name: "--update-baseline", kind: "boolean", summary: "accept this run's failing findings into the baseline; needs --reason" },
  { name: "--reason", kind: "value" },
  { name: "--ticket", kind: "value" },
  { name: "--expires", kind: "value" },
  { name: "--self-test", kind: "boolean", summary: "after the run, plant known lies on each subject and print how many were caught" },
  // output
  { name: "--record", kind: "value", summary: "keep the run directory here" },
  { name: "--report", kind: "value", summary: "write the access report to this file: one static HTML page, no script, nothing remote" },
  { name: "--json", kind: "boolean", summary: "print lockstep.check/v3" },
  { name: "--max-omitted", kind: "value", summary: "refuse when more declared operations than this are omitted (a count or a share, default 10%)" },
  // the project
  { name: "--config", kind: "value" },
  { name: "--allow-stub", kind: "boolean" },
  { name: "--allow-private-spec-url", kind: "boolean" },
  { name: "--fetch-refs", kind: "boolean" },
  // flags of the check before the engine: refused with the replacement named
  { name: "--legacy", kind: "boolean" },
  { name: "--ir", kind: "value" },
  { name: "--no-sweep", kind: "boolean" },
  { name: "--require-oracle", kind: "boolean" },
  { name: "--header", kind: "value" },
  { name: "--mcp", kind: "value" },
  // bootstrap puts a token read from --token-env or --token-stdin here, in memory; a token typed on argv is refused before any command runs
  { name: "--token", kind: "value" },
];

/** Every flag `replay` takes. */
export const REPLAY_FLAGS: readonly FlagSpec[] = [
  { name: "--subject", kind: "value", summary: "the subject to run the case through: ts, python, python-async, go, cli, mcp or control (default ts)" },
  { name: "--run", kind: "value", summary: "a recorded run directory: its cases, and its recording as the target" },
  { name: "--kit", kind: "value", summary: "the kit to load the subject from (default: as check finds it)" },
  { name: "--cases", kind: "value", summary: "the case file (default: lockstep.cases.json in the working directory, else the cases the spec gives)" },
  { name: "--seed", kind: "value", summary: "the seed derived cases are drawn from (default 1)" },
  { name: "--json", kind: "boolean", summary: "print the case, the requests and the findings as JSON" },
  { name: "--config", kind: "value" },
  { name: "--allow-stub", kind: "boolean" },
  { name: "--allow-private-spec-url", kind: "boolean" },
  { name: "--fetch-refs", kind: "boolean" },
];

export const COMMANDS: readonly Command[] = [
  // Provider loop
  { name: "inspect", group: "provider", summary: "read the model", flags: legacy, load: lazy(() => import("./inspect.js")) },
  { name: "names", group: "provider", summary: "every operation, its name, the rule that chose it", flags: legacy, load: lazy(() => import("./names.js")) },
  { name: "generate", group: "provider", summary: "kit: SDKs, CLI, mcp.ts, docs, CI, project file", flags: legacy, startsTypecheck: true, load: lazy(() => import("./generate.js")) },
  { name: "verify", group: "provider", summary: "drift gate: fail when the committed kit is stale", flags: legacy, load: lazy(() => import("./verify.js")) },
  { name: "publish", group: "provider", summary: "prove then upload; dry run unless --live", flags: legacy, load: lazy(() => import("./publish.js")) },
  { name: "polish", group: "provider", summary: "prose-only docs into lockstep.lock", flags: legacy, load: lazy(() => import("./polish.js")) },
  { name: "upgrade", group: "provider", summary: "apply a frozen naming bump", flags: legacy, load: lazy(() => import("./upgrade.js")) },
  { name: "check", group: "provider", summary: "kit, CLI and MCP calls judged against the spec on real HTTP", flags: CHECK_FLAGS, load: lazy(() => import("./check.js")) },
  { name: "explain", group: "provider", summary: "what a finding code means, how to confirm it by hand, how to fix it", flags: [], load: lazy(() => import("./explain.js")) },
  { name: "replay", group: "provider", summary: "run one case again through one subject: expected request, observed request, findings", flags: REPLAY_FLAGS, load: lazy(() => import("./replay.js")) },
  { name: "propose", group: "provider", summary: "high-signal scenarios", flags: legacy, load: lazy(() => import("./propose.js")) },
  { name: "serve", group: "provider", summary: "reference server from the model", flags: legacy, load: lazy(() => import("./serve.js")) },
  { name: "diff", group: "provider", summary: "predicted, or observed with --observe, impact of a spec change", flags: legacy, load: lazy(() => import("./diff.js")) },
  { name: "regenerate", group: "provider", summary: "which generated files change", flags: legacy, load: lazy(() => import("./regenerate.js")) },
  { name: "pr-check", group: "provider", summary: "spec pull request: impact comment and check", flags: legacy, load: lazy(() => import("./github.js")) },
  { name: "bump", group: "provider", summary: "semver bump and changelog from the diff", flags: legacy, load: lazy(() => import("./github.js")) },
  { name: "sync", group: "provider", summary: "fix pull request per SDK repo; dry run unless --write", flags: legacy, load: lazy(() => import("./github.js")) },
  // "own": audit.ts runs the legacy flag check itself, after forwarding `audit --surface` to audit-surface (PR 9 D9).
  { name: "audit", group: "provider", summary: "published clients vs live HTTP", flags: "own", load: lazy(() => import("./audit.js")) },
  { name: "adapt", group: "provider", summary: "map a published SDK by route, write its adapter", flags: legacy, readsSource: true, load: lazy(() => import("./adapt.js")) },
  { name: "docs-check", group: "provider", summary: "docs examples vs spec, SDKs and CLI", flags: "own", load: lazy(() => import("./docs-check.js")) },
  { name: "run", group: "provider", summary: "generate into lockstep-out", flags: legacy, load: lazy(() => import("./run.js")) },
  // No spec yet
  { name: "routes", group: "no-spec", summary: "every HTTP call site in an SDK's source", flags: legacy, readsSource: true, load: lazy(() => import("./routes.js")) },
  { name: "fleet", group: "no-spec", summary: "SDK by SDK by docs drift matrix", flags: legacy, readsSource: true, load: lazy(() => import("./routes.js")) },
  { name: "audit-surface", group: "no-spec", summary: "a hand-built CLI or MCP server: its tools and commands against the spec", flags: AUDIT_SURFACE_FLAGS, readsSource: true, load: lazy(() => import("./surface-audit.js")) },
  { name: "org", group: "no-spec", summary: "facts about a company's SDKs, CLIs and MCP servers, two links each", flags: "own", load: lazy(() => import("./org.js")) },
  { name: "recover", group: "no-spec", summary: "draft OpenAPI with provenance", flags: legacy, rawAfterDoubleDash: true, load: lazy(() => import("./recover.js")) },
  { name: "import", group: "no-spec", summary: "OpenAPI 3.1 from traffic or a collection", flags: legacy, rawAfterDoubleDash: true, load: lazy(() => import("./recover.js")) },
  { name: "record", group: "no-spec", summary: "record your tests to HAR", flags: legacy, rawAfterDoubleDash: true, load: lazy(() => import("./recover.js")) },
  // Integrator
  { name: "trust", group: "integrator", summary: "spec vs live GET, plus published-SDK lag", flags: legacy, load: lazy(() => import("./trust.js")) },
  { name: "read", group: "integrator", summary: "Read the requests an SDK, CLI or MCP source sends", flags: READ_FLAGS, readsSource: true, load: lazy(() => import("./read.js")) },
  // Also
  { name: "analyze", group: "also", summary: "spec summary, optionally the IR to a file", flags: legacy, load: lazy(() => import("./analyze.js")) },
  { name: "init", group: "also", summary: "write lockstep.yaml, adapters and a scenario file", flags: legacy, load: lazy(() => import("./init.js")) },
  { name: "demo-harbor", group: "demo", summary: "published Python FAIL to PASS on Harbor", flags: legacy, load: lazy(() => import("./demo-harbor.js")) },
  { name: "demo-evolve", group: "demo", summary: "understand, generate, verify, evolve on Harbor", flags: legacy, load: lazy(() => import("./demo-evolve.js")) },
  { name: "demo-lies", group: "demo", summary: "a planted Python lie, caught against HTTP", flags: legacy, load: lazy(() => import("./demo-lies.js")) },
  // Infra: CI and scripts call these
  { name: "quality-pass", group: "infra", summary: "determinism and release-proof gate over the golden kits", flags: legacy, load: lazy(() => import("./quality-pass.js")) },
  { name: "artifact-proof", group: "infra", summary: "materialize and prove the kit's release archives", flags: legacy, load: lazy(() => import("./artifact-proof.js")) },
  { name: "corpus-stats", group: "infra", summary: "counts per corpus document", flags: legacy, load: lazy(() => import("./corpus.js")) },
  { name: "corpus-apis-guru", group: "infra", summary: "APIs.guru census against its lock", flags: legacy, load: lazy(() => import("./corpus.js")) },
  { name: "corpus-fetch", group: "infra", summary: "fetch the corpus by its lock", flags: legacy, load: lazy(() => import("./corpus.js")) },
  { name: "corpus-policy-freeze", group: "infra", summary: "freeze the corpus policy lock", flags: legacy, load: lazy(() => import("./corpus.js")) },
  { name: "corpus-compile", group: "infra", summary: "compile every corpus document", flags: legacy, load: lazy(() => import("./corpus.js")) },
  { name: "corpus-check", group: "infra", summary: "check every corpus document", flags: legacy, load: lazy(() => import("./corpus.js")) },
  { name: "corpus-aggregate", group: "infra", summary: "merge sharded corpus evidence", flags: legacy, load: lazy(() => import("./corpus.js")) },
  { name: "ingest", group: "infra", summary: "spec to ir.json", flags: legacy, load: lazy(() => import("./ingest.js")) },
  { name: "stats", group: "infra", summary: "counts for one spec or IR", flags: legacy, load: lazy(() => import("./stats.js")) },
  { name: "surface-manifest", group: "infra", summary: "surface manifest v2: every operation's binding on every surface", flags: SURFACE_MANIFEST_FLAGS, load: lazy(() => import("./surface-manifest.js")) },
  { name: "vectors", group: "infra", hidden: true, summary: "Run the shared behavior vectors against generated kits or the runtimes", flags: VECTORS_FLAGS, load: lazy(() => import("./vectors.js")) },
  { name: "version", group: "infra", summary: "print the Lockstep version", flags: [], load: lazy(() => import("./version.js")) },
];
