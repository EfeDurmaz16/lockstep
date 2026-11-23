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
  { name: "--syntax-frontend", kind: "value", summary: "TEMPORARY build lever: read this language (python, go, java, php, ruby, csharp) with the tree-sitter frontend and the old extractors off for it (repeat for more)" },
  { name: "--legacy", kind: "value", summary: "TEMPORARY build lever: off or dual (default), whether the old extractors read the languages that have a syntax frontend" },
];

export const COMMANDS: readonly Command[] = [
  // Provider loop
  { name: "inspect", group: "provider", summary: "read the model", flags: legacy, load: lazy(() => import("./inspect.js")) },
  { name: "names", group: "provider", summary: "every operation, its name, the rule that chose it", flags: legacy, load: lazy(() => import("./names.js")) },
  { name: "generate", group: "provider", summary: "kit: SDKs, CLI, mcp.ts, docs, CI, project file", flags: legacy, load: lazy(() => import("./generate.js")) },
  { name: "verify", group: "provider", summary: "drift gate: fail when the committed kit is stale", flags: legacy, load: lazy(() => import("./verify.js")) },
  { name: "publish", group: "provider", summary: "prove then upload; dry run unless --live", flags: legacy, load: lazy(() => import("./publish.js")) },
  { name: "polish", group: "provider", summary: "prose-only docs into lockstep.lock", flags: legacy, load: lazy(() => import("./polish.js")) },
  { name: "upgrade", group: "provider", summary: "apply a frozen naming bump", flags: legacy, load: lazy(() => import("./upgrade.js")) },
  { name: "check", group: "provider", summary: "sampled temporary-surface checks vs local HTTP", flags: legacy, load: lazy(() => import("./check.js")) },
  { name: "propose", group: "provider", summary: "high-signal scenarios", flags: legacy, load: lazy(() => import("./propose.js")) },
  { name: "serve", group: "provider", summary: "reference server from the model", flags: legacy, load: lazy(() => import("./serve.js")) },
  { name: "diff", group: "provider", summary: "predicted, or observed with --observe, impact of a spec change", flags: legacy, load: lazy(() => import("./diff.js")) },
  { name: "regenerate", group: "provider", summary: "which generated files change", flags: legacy, load: lazy(() => import("./regenerate.js")) },
  { name: "pr-check", group: "provider", summary: "spec pull request: impact comment and check", flags: legacy, load: lazy(() => import("./github.js")) },
  { name: "bump", group: "provider", summary: "semver bump and changelog from the diff", flags: legacy, load: lazy(() => import("./github.js")) },
  { name: "sync", group: "provider", summary: "fix pull request per SDK repo; dry run unless --write", flags: legacy, load: lazy(() => import("./github.js")) },
  { name: "audit", group: "provider", summary: "published clients vs live HTTP", flags: legacy, load: lazy(() => import("./audit.js")) },
  { name: "adapt", group: "provider", summary: "map a published SDK by route, write its adapter", flags: legacy, load: lazy(() => import("./adapt.js")) },
  { name: "docs-check", group: "provider", summary: "docs examples vs spec, SDKs and CLI", flags: "own", load: lazy(() => import("./docs-check.js")) },
  { name: "run", group: "provider", summary: "generate into lockstep-out", flags: legacy, load: lazy(() => import("./run.js")) },
  // No spec yet
  { name: "routes", group: "no-spec", summary: "every HTTP call site in an SDK's source", flags: legacy, load: lazy(() => import("./routes.js")) },
  { name: "fleet", group: "no-spec", summary: "SDK by SDK by docs drift matrix", flags: legacy, load: lazy(() => import("./routes.js")) },
  { name: "recover", group: "no-spec", summary: "draft OpenAPI with provenance", flags: legacy, rawAfterDoubleDash: true, load: lazy(() => import("./recover.js")) },
  { name: "import", group: "no-spec", summary: "OpenAPI 3.1 from traffic or a collection", flags: legacy, rawAfterDoubleDash: true, load: lazy(() => import("./recover.js")) },
  { name: "record", group: "no-spec", summary: "record your tests to HAR", flags: legacy, rawAfterDoubleDash: true, load: lazy(() => import("./recover.js")) },
  // Integrator
  { name: "trust", group: "integrator", summary: "spec vs live GET, plus published-SDK lag", flags: legacy, load: lazy(() => import("./trust.js")) },
  { name: "read", group: "integrator", summary: "Read the requests an SDK, CLI or MCP source sends", flags: READ_FLAGS, load: lazy(() => import("./read.js")) },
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
  { name: "version", group: "infra", summary: "print the Lockstep version", flags: [], load: lazy(() => import("./version.js")) },
];
