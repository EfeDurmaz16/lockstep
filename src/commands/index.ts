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

const PARITY_FLAGS: readonly FlagSpec[] = [
  { name: "--surfaces", kind: "value", summary: "only these surfaces, comma separated (http always runs): http, ts, python, python-async, go, cli, mcp" },
  { name: "--shard", kind: "value", summary: "run shard i of n (i/n): the examples whose id hashes to i" },
  { name: "--jobs", kind: "value", summary: "parallel jobs, each with its own recording server and hosts (default one per two cores, at most 4)" },
  { name: "--record", kind: "boolean", summary: "write examples/recordings.json from the http column" },
  { name: "--json", kind: "boolean", summary: "print lockstep.parity/1 JSON" },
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

/**
 * Flags every command that reads a spec or the project file accepts: the project file, the spec URL rules, and the
 * token bootstrap puts on argv in memory when --token-env or --token-stdin named one (a token typed on argv is
 * refused before any command runs).
 */
const SPEC_INPUT_FLAGS: readonly FlagSpec[] = [
  { name: "--config", kind: "value", summary: "lockstep.yaml to read" },
  { name: "--allow-private-spec-url", kind: "boolean" },
  { name: "--fetch-refs", kind: "boolean", summary: "read remote $ref URLs first" },
  { name: "--token", kind: "value" },
];

// The change, release and delivery commands (design-pr8 2.13). A flag marked "(stage Xn)" is accepted and has no
// effect until that stage builds it. A flag marked "refused" is kept in the row so an old invocation gets the reason
// and what to use instead (exit 2), never a silent drop.
/** SPEC_INPUT_FLAGS for diff, pr-check and bump: they read no api.spec URL, so --allow-private-spec-url is refused. */
const CHANGE_INPUT_FLAGS: readonly FlagSpec[] = [
  { name: "--config", kind: "value", summary: "lockstep.yaml to read" },
  { name: "--fetch-refs", kind: "boolean", summary: "read remote $ref URLs first" },
  { name: "--allow-private-spec-url", kind: "boolean", summary: "refused (exit 2): no api.spec URL is fetched here" },
  { name: "--token", kind: "value" },
];

const DIFF_FLAGS: readonly FlagSpec[] = [
  { name: "--scenarios", kind: "value", summary: "refused (exit 2): scenario flows are not named, and observe walks list reads for ids" },
  { name: "--observe", kind: "boolean", summary: "probe the stand-in of the new spec, or --base-url, and report what broke on the wire" },
  { name: "--base-url", kind: "value", summary: "with --observe: GET a live host instead of the stand-in (refused without --observe)" },
  { name: "--header", kind: "value", summary: "refused (exit 2): observe sends only the --token-env bearer credential" },
  { name: "--json", kind: "boolean", summary: "print the report as JSON" },
  { name: "--fail-on-predicted", kind: "boolean", summary: "exit 1 on a predicted breaking change" },
  { name: "--engine", kind: "value", summary: "auto, oasdiff or native" },
  { name: "--offline", kind: "boolean", summary: "never download the differ" },
  { name: "--no-witness", kind: "boolean", summary: "levels from the rules alone, marked unproven (stage S1)" },
  { name: "--targets", kind: "value", summary: "package ledgers to compute: ts,python,go,cli,mcp" },
  { name: "--files", kind: "boolean", summary: "the generated file deltas per package" },
  ...CHANGE_INPUT_FLAGS,
];

const REGENERATE_FLAGS: readonly FlagSpec[] = [...SPEC_INPUT_FLAGS];

/** Read by every GitHub command: the base to compare, the project file, the write switch, the request log. */
const GITHUB_SHARED_FLAGS: readonly FlagSpec[] = [
  { name: "--base", kind: "value", summary: "compare with the spec at the merge base with this git ref" },
  { name: "--base-spec", kind: "value", summary: "compare with this spec file" },
  { name: "--write", kind: "boolean", summary: "write or send; without it nothing changes" },
  { name: "--json", kind: "boolean", summary: "print the result as JSON" },
];

const PR_CHECK_FLAGS: readonly FlagSpec[] = [
  ...GITHUB_SHARED_FLAGS,
  { name: "--verbose", kind: "boolean", summary: "log every GitHub request to stderr" },
  ...CHANGE_INPUT_FLAGS,
  { name: "--scenarios", kind: "value", summary: "refused (exit 2): scenario flows are not named in the report" },
  { name: "--observe", kind: "boolean", summary: "probe the stand-in of the new spec" },
  { name: "--docs", kind: "value", summary: "refused (exit 2): the docs example scan is gone; run lockstep docs-check" },
  { name: "--fleet", kind: "value", summary: "refused (exit 2): the fleet scan moved to lockstep sync --fleet" },
  { name: "--fail-on", kind: "value", summary: "breaking, observed or never" },
  { name: "--allow-breaking", kind: "boolean", summary: "approve the breaking changes this run shows; writes nothing" },
  { name: "--repo", kind: "value", summary: "owner/name" },
  { name: "--pr", kind: "value", summary: "pull request number" },
  { name: "--out", kind: "value", summary: "write the comment and the check to this folder" },
  { name: "--sarif", kind: "value", summary: "write SARIF 2.1.0 to this file" },
  { name: "--approve", kind: "value", summary: "add a baseline entry for this finding fingerprint; needs --reason" },
  { name: "--reason", kind: "value", summary: "with --approve: why the change is approved" },
  { name: "--expires", kind: "value", summary: "with --approve: date the approval ends, YYYY-MM-DD" },
  { name: "--ticket", kind: "value", summary: "with --approve: ticket id kept with the approval" },
  { name: "--engine", kind: "value", summary: "auto, oasdiff or native" },
  { name: "--offline", kind: "boolean", summary: "never download the differ" },
];

const BUMP_FLAGS: readonly FlagSpec[] = [
  ...GITHUB_SHARED_FLAGS,
  ...CHANGE_INPUT_FLAGS,
  { name: "--scenarios", kind: "value", summary: "refused (exit 2): bump reads no scenario file" },
  { name: "--verbose", kind: "boolean", summary: "refused (exit 2): bump sends no GitHub request" },
  { name: "--kit", kind: "value", summary: "the kit folder whose version is bumped (default generate.out)" },
  { name: "--engine", kind: "value", summary: "auto, oasdiff or native" },
  { name: "--offline", kind: "boolean", summary: "never download the differ" },
];

const SYNC_FLAGS: readonly FlagSpec[] = [
  ...GITHUB_SHARED_FLAGS,
  { name: "--verbose", kind: "boolean", summary: "log every GitHub request to stderr" },
  { name: "--scenarios", kind: "value", summary: "scenario file" },
  ...SPEC_INPUT_FLAGS,
  { name: "--fleet", kind: "value", summary: "fleet file (default .lockstep/fleet.yml)" },
  { name: "--only", kind: "value", summary: "only these SDK ids, comma separated" },
  { name: "--out", kind: "value", summary: "where the plan is written (default .lockstep/sync)" },
  { name: "--spec-url", kind: "value", summary: "link the pull request and issue bodies give for the spec" },
  { name: "--force-branch", kind: "boolean", summary: "reset a sync branch someone else pushed to" },
];

/** Read by the commands that generate or regenerate a kit in memory: where it is, and the options that change its bytes. */
const KIT_FLAGS: readonly FlagSpec[] = [
  { name: "--out", kind: "value", summary: "the kit folder (default generate.out, else generated)" },
  { name: "--mcp", kind: "value", summary: "code or classic" },
  { name: "--no-sanitize", kind: "boolean", summary: "keep raw identifiers" },
  ...SPEC_INPUT_FLAGS,
];

const VERIFY_FLAGS: readonly FlagSpec[] = [
  ...KIT_FLAGS,
  { name: "--json", kind: "boolean", summary: "print the report as JSON" },
  { name: "--report", kind: "value", summary: "write verify.json and verify.md to this folder" },
  { name: "--strict", kind: "boolean", summary: "also fail when only the generator changed" },
  { name: "--published", kind: "value", summary: "npm or pypi: compare with the published package" },
  { name: "--registry", kind: "value", summary: "with --published: the registry root (default the public one)" },
  { name: "--kit", kind: "value", summary: "the kit folder, as --out" },
];

const GENERATE_FLAGS: readonly FlagSpec[] = [
  ...KIT_FLAGS,
  { name: "--previous", kind: "value", summary: "the previous spec, for the changelog and migration notes" },
  { name: "--strict", kind: "boolean", summary: "refuse a kit in which a target omits what the spec declares" },
  { name: "--python-lie", kind: "boolean" },
  { name: "--skip-go-gate", kind: "boolean", summary: "do not run gofmt, go vet, go build and go test on the Go SDK (as --skip-gates=go)" },
  { name: "--skip-gates", kind: "boolean", summary: "run no kit gate; --skip-gates=ts,python,go skips the languages named" },
  { name: "--gate=offline", kind: "boolean", summary: "the default kit gate level: no network" },
  { name: "--gate=fast", kind: "boolean", summary: "the kit gates at level fast" },
  { name: "--gate=full", kind: "boolean", summary: "the kit gates at level full" },
  { name: "--allow-stub", kind: "boolean" },
  { name: "--pristine", kind: "boolean", summary: "drop custom code and write what the generator writes" },
  { name: "--dry-run", kind: "boolean", summary: "print what would change and write nothing" },
];

const INIT_FLAGS: readonly FlagSpec[] = [
  { name: "--out", kind: "value", summary: "where lockstep.yaml is written" },
  { name: "--force", kind: "boolean", summary: "write over an existing lockstep.yaml" },
  { name: "--ci", kind: "boolean", summary: "also copy ci/lockstep.yml to .github/workflows/lockstep.yml" },
  { name: "--spec", kind: "value", summary: "the spec lockstep.yaml names (accepted; init reads the spec beside it)" },
  { name: "--token", kind: "value" },
];

const PUBLISH_FLAGS: readonly FlagSpec[] = [
  { name: "--npm", kind: "boolean", summary: "only the npm package" },
  { name: "--pypi", kind: "boolean", summary: "only the Python package" },
  { name: "--live", kind: "boolean", summary: "upload; without it the run is a dry run" },
  { name: "--previous-manifest", kind: "value", summary: "the previous release-manifest.json the release is compared with" },
  { name: "--initial-release", kind: "boolean", summary: "there is no previous release" },
  { name: "--out", kind: "value", summary: "the kit folder (default generate.out)" },
  { name: "--verify-published", kind: "boolean", summary: "after the upload, compare the registry's bytes with the kit" },
  ...SPEC_INPUT_FLAGS,
];

/** lockstep fleet (design PR 10 section 3.11): src/commands/fleet.ts parses argv against this list. */
export const FLEET_FLAGS: readonly FlagSpec[] = [
  { name: "--spec", kind: "value", summary: "a reference OpenAPI file (repeatable)" },
  { name: "--docs", kind: "value", summary: "a docs URL or folder: read as a reference and judged" },
  { name: "--title", kind: "value", summary: "the report's title (default fleet)" },
  { name: "--no-registry", kind: "boolean", summary: "ask no package registry, so no release facts" },
  { name: "--json", kind: "boolean", summary: "print the lockstep.fleet/v1 view on stdout" },
  { name: "--out", kind: "value", summary: "write fleet.json (the view), report.json and report.html to this folder" },
  { name: "--prove", kind: "boolean", summary: "run each generated test against the published SDK, in a container with no network" },
  { name: "--baseline", kind: "value", summary: "a lockstep-baseline.json whose entries are hidden" },
  { name: "--min-severity", kind: "value", summary: "high, medium or low (default low); shown findings under it are hidden" },
  { name: "--sandbox-base-url", kind: "value", summary: "run the evidence engine read-only against this sandbox or staging URL (local folder sources only)" },
  { name: "--sandbox-token-env", kind: "value", summary: "env name of the sandbox credential (never a value on the command line)" },
];

/** lockstep fix (design PR 10 section 4.14): src/commands/fix.ts parses argv against this list. */
export const FIX_FLAGS: readonly FlagSpec[] = [
  { name: "--finding", kind: "value", summary: "only this fingerprint (repeatable); default every shown finding" },
  { name: "--out", kind: "value", summary: "write fix-report.json, fix-report.html and fix/<fingerprint>/ here (default lockstep-fix)" },
  { name: "--prove", kind: "boolean", summary: "run each generated test against the published SDK, in a container with no network" },
  { name: "--repo", kind: "value", summary: "owner/name: open one pull request per test or edit, one issue per repro (with --write)" },
  { name: "--write", kind: "boolean", summary: "send the pull requests and issues; without it nothing is written to GitHub" },
  { name: "--rescore", kind: "boolean", summary: "print the score again from the stored checks and change nothing" },
  { name: "--token-env", kind: "value", summary: "env name of the GitHub token (default LOCKSTEP_GITHUB_TOKEN, GITHUB_TOKEN, GH_TOKEN)" },
];

/** lockstep dashboard (design PR 10 section 4.13): src/commands/dashboard.ts parses argv against this list. */
export const DASHBOARD_FLAGS: readonly FlagSpec[] = [
  { name: "--repo", kind: "value", summary: "owner/name of the repository that holds the dashboard issue (required)" },
  { name: "--write", kind: "boolean", summary: "create or rewrite the issue and act on ticked boxes; without it nothing is written" },
  { name: "--token-env", kind: "value", summary: "env name of the GitHub token (default LOCKSTEP_GITHUB_TOKEN, GITHUB_TOKEN, GH_TOKEN)" },
];

const DOCTOR_FLAGS: readonly FlagSpec[] = [
  { name: "--online", kind: "boolean", summary: "also check the registries and GitHub can be reached" },
  { name: "--json", kind: "boolean", summary: "print the checks as JSON" },
  { name: "--token", kind: "value" },
];

export const COMMANDS: readonly Command[] = [
  // Provider loop
  { name: "inspect", group: "provider", summary: "read the model", flags: legacy, load: lazy(() => import("./inspect.js")) },
  { name: "names", group: "provider", summary: "every operation, its name, the rule that chose it", flags: legacy, load: lazy(() => import("./names.js")) },
  { name: "generate", group: "provider", summary: "kit: SDKs, CLI, MCP server, docs, CI, project file", flags: GENERATE_FLAGS, startsTypecheck: true, load: lazy(() => import("./generate.js")) },
  { name: "verify", group: "provider", summary: "drift gate: fail when the committed kit is stale", flags: VERIFY_FLAGS, load: lazy(() => import("./verify.js")) },
  { name: "publish", group: "provider", summary: "prove then upload; dry run unless --live", flags: PUBLISH_FLAGS, load: lazy(() => import("./publish.js")) },
  { name: "polish", group: "provider", summary: "prose-only docs into lockstep.lock", flags: legacy, load: lazy(() => import("./polish.js")) },
  { name: "upgrade", group: "provider", summary: "apply a frozen naming bump", flags: legacy, load: lazy(() => import("./upgrade.js")) },
  { name: "check", group: "provider", summary: "kit, CLI and MCP calls judged against the spec on real HTTP", flags: CHECK_FLAGS, load: lazy(() => import("./check.js")) },
  { name: "explain", group: "provider", summary: "what a finding code means, how to confirm it by hand, how to fix it", flags: [], load: lazy(() => import("./explain.js")) },
  { name: "replay", group: "provider", summary: "run one case again through one subject: expected request, observed request, findings", flags: REPLAY_FLAGS, load: lazy(() => import("./replay.js")) },
  { name: "propose", group: "provider", summary: "high-signal scenarios", flags: legacy, load: lazy(() => import("./propose.js")) },
  { name: "serve", group: "provider", summary: "reference server from the model", flags: legacy, load: lazy(() => import("./serve.js")) },
  { name: "diff", group: "provider", summary: "predicted, or observed with --observe, impact of a spec change", flags: DIFF_FLAGS, load: lazy(() => import("./diff.js")) },
  { name: "regenerate", group: "provider", summary: "which generated files change", flags: REGENERATE_FLAGS, load: lazy(() => import("./regenerate.js")) },
  { name: "pr-check", group: "provider", summary: "spec pull request: impact comment and check", flags: PR_CHECK_FLAGS, load: lazy(() => import("./pr-check.js")) },
  { name: "bump", group: "provider", summary: "semver bump and changelog from the diff", flags: BUMP_FLAGS, load: lazy(() => import("./bump.js")) },
  { name: "sync", group: "provider", summary: "fix pull request per SDK repo; dry run unless --write", flags: SYNC_FLAGS, load: lazy(() => import("./sync.js")) },
  // "own": audit.ts runs the legacy flag check itself, after forwarding `audit --surface` to audit-surface (PR 9 D9).
  { name: "audit", group: "provider", summary: "published clients vs live HTTP", flags: "own", load: lazy(() => import("./audit.js")) },
  { name: "adapt", group: "provider", summary: "map a published SDK by route, write its adapter", flags: legacy, readsSource: true, load: lazy(() => import("./adapt.js")) },
  { name: "docs-check", group: "provider", summary: "docs examples vs spec, SDKs and CLI", flags: "own", load: lazy(() => import("./docs-check.js")) },
  { name: "run", group: "provider", summary: "generate into lockstep-out", flags: legacy, load: lazy(() => import("./run.js")) },
  // No spec yet
  { name: "routes", group: "no-spec", summary: "every HTTP call site in an SDK's source", flags: legacy, readsSource: true, load: lazy(() => import("./routes.js")) },
  { name: "fleet", group: "no-spec", summary: "typed SDKs, CLIs and MCP servers judged against a spec or docs: shown findings with measured precision", flags: FLEET_FLAGS, readsSource: true, load: lazy(() => import("./fleet.js")) },
  { name: "fix", group: "no-spec", summary: "a fix plan per shown finding of a judged report: failing tests, repros, pull requests with --write", flags: FIX_FLAGS, load: lazy(() => import("./fix.js")) },
  { name: "dashboard", group: "no-spec", summary: "one GitHub issue that lists a judged report's findings and acts on ticked boxes", flags: DASHBOARD_FLAGS, load: lazy(() => import("./dashboard.js")) },
  { name: "audit-surface", group: "no-spec", summary: "a hand-built CLI or MCP server: its tools and commands against the spec", flags: AUDIT_SURFACE_FLAGS, readsSource: true, load: lazy(() => import("./surface-audit.js")) },
  { name: "org", group: "no-spec", summary: "facts about a company's SDKs, CLIs and MCP servers, two links each", flags: "own", load: lazy(() => import("./org.js")) },
  { name: "recover", group: "no-spec", summary: "draft OpenAPI with provenance", flags: legacy, rawAfterDoubleDash: true, load: lazy(() => import("./recover.js")) },
  { name: "import", group: "no-spec", summary: "OpenAPI 3.1 from traffic or a collection", flags: legacy, rawAfterDoubleDash: true, load: lazy(() => import("./recover.js")) },
  { name: "record", group: "no-spec", summary: "record your tests to HAR", flags: legacy, rawAfterDoubleDash: true, load: lazy(() => import("./recover.js")) },
  // Integrator
  { name: "trust", group: "integrator", summary: "spec vs live GET, plus published-SDK lag", flags: legacy, load: lazy(() => import("./trust.js")) },
  { name: "read", group: "integrator", summary: "Read the requests an SDK, CLI or MCP source sends", flags: READ_FLAGS, readsSource: true, load: lazy(() => import("./read.js")) },
  { name: "parity", group: "integrator", summary: "Run every tested example of a kit on every surface against the spec's request", flags: PARITY_FLAGS, load: lazy(() => import("./parity.js")) },
  // Also
  { name: "analyze", group: "also", summary: "spec summary, optionally the IR to a file", flags: legacy, load: lazy(() => import("./analyze.js")) },
  { name: "init", group: "also", summary: "write lockstep.yaml, adapters and a scenario file", flags: INIT_FLAGS, load: lazy(() => import("./init.js")) },
  { name: "doctor", group: "also", summary: "is this machine ready: tools, versions, the kit's generator", flags: DOCTOR_FLAGS, load: lazy(() => import("./doctor.js")) },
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
