#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseOpenApi } from "./parse.js";
import { isGraphqlSource, parseGraphql } from "./graphql.js";
import { formatInspect, omissionLine } from "./adapter.js";
import { diffGenerated, formatRegen } from "./regen.js";
import { clientClassName, generateSurfaces, type McpMode } from "./generate.js";
import { reportGoGate } from "./go/gate.js";
import type { McpServerConfig } from "./mcp-server.js";
import { formatMcpEval, mcpEvalOperationIds, parseEvalTasks, runMcpEval } from "./mcp-eval.js";
import { LOCKFILE_NAME, parseLockfile } from "./lockfile.js";
import { buildNamesReport, formatNamesReport } from "./naming/report.js";
import { strictTypeErrors } from "./typecheck.js";
import { compileCorpusManifest, formatCorpusCompile } from "./corpus-compile.js";
import { checkCorpusManifest, formatCorpusCheck } from "./corpus-check.js";
import { fetchCorpus, formatCorpusFetch } from "./corpus-fetch.js";
import { corpusCheckEvidence, corpusCompileEvidence, corpusEvidenceExitCode } from "./corpus-evidence.js";
import { canonicalJson, loadCorpusRegistry } from "./corpus-registry.js";
import { freezeCorpusPolicy } from "./corpus-policy.js";
import { parseCorpusShard } from "./corpus-shard.js";
import { aggregateCorpusEvidence, formatCorpusAggregate, type CorpusAggregateKind } from "./corpus-aggregate.js";
import { formatApisGuruCensus, runApisGuruCensus } from "./apis-guru-census.js";
import { collectVendorPhrases, formatPolishReview, polishApi } from "./polish.js";
import { applyUpgrade, formatUpgrade } from "./upgrade.js";
import { writeGenerated } from "./write.js";
import { formatPublish, runPublish } from "./publish.js";
import { formatArtifactProof, runArtifactProof } from "./artifact-proof.js";
import { compare, formatReport, runHttp, runPython, runTs, type Step } from "./harness.js";
import { startWidgetServer } from "../examples/widget/server.js";
import { formatSummary, runCampaign } from "./campaign.js";
import { formatLabSummary, runGenerationLab } from "./generation-lab.js";
import { formatSdkQualityReport, runSdkQualityGate } from "./sdk-quality-gate.js";
import { compareTypeToWire, formatTypeWire, parsePublishedTypes } from "./types-only.js";
import { parse as parseYaml } from "yaml";
import { fetchRemoteRefs } from "./remote-refs.js";
import { fidelityLines } from "./fidelity.js";
import { runDriftLab } from "./drift.js";
import { runLiveLab } from "./live.js";
import { auditCheckedNothing, formatAuditHeadline, loadAuditConfig, runAudit } from "./audit.js";
import { normalizationSummary, renderExplain } from "./audit-explain.js";
import { runHarborDemo } from "./harbor-demo.js";
import { runBakeoff } from "./bakeoff.js";
import { coverageOf, formatCoverage, proposeScenarios, proposedYaml } from "./propose.js";
import { diffIr, formatImpact, impactExitCode, observeDiff } from "./impact.js";
import { checkJson, formatCheck, localFlagConflict, runLocalCheck } from "./check.js";
import { parseOmissionThreshold } from "./check-coverage.js";
import { loadRawSpec } from "./raw-oracle.js";
import { formatOracleCheck, runOracleCheck, withEmulator } from "./oracle-check.js";
import { startReferenceServer } from "./serve.js";
import { loadScenarios } from "./audit.js";
import type { ApiIR, WebhookSignature } from "./ir.js";
import { loadEnv, polarToken } from "./env.js";
import { firstSafePolarRead, formatPolarMatrix, formatPolarProbe, polarReadMatrix } from "./polar-live.js";
import { comparePolarOfficial, formatPolarOfficialCompare } from "./polar-official.js";
import { comparePolarPython, formatPolarPythonCompare } from "./polar-python.js";
import { formatHelp, wantsHelp } from "./help.js";
import { findProject, invocationCwd, isCompilerTree, packageRoot, parseMcpMode, resolveInvocationOut, resolveProject, resolveUserPath, type ProjectConfig } from "./project.js";
import { splitWaivedOmissions, type SpecOverlay } from "./overlay.js";
import { formatInit, initProject } from "./init.js";
import { formatPatrol, PATROL_TARGETS, runPatrol } from "./patrol.js";
import { runCiProof } from "./ci-proof.js";
import { readLockstepActionPin } from "./ci-workflow.js";
import { formatVerify, formatVerifyMarkdown, verifyExitCode, verifyKit } from "./verify.js";
import { formatMcpSession, runMcpBakeoff, runPolarSliceBakeoff } from "./mcp-bakeoff.js";
import { formatDocsRun, runDocsSuite } from "./docs-run.js";
import { docsCheckCommand } from "./docs-check/command.js";
import { formatBenchmark, runKitBenchmark } from "./kit-benchmark.js";
import { formatK14Report, runK14Prepare } from "./kit-panel.js";
import { formatDxScore, scoreDirectory, writeDxBaseline } from "./dx-score.js";
import { formatIncidentRules, measureMi, scoreIncidentKit, writeIncidentReport } from "./incident-rules.js";
import { authRefusalFailure, formatTrust, runTrust, writeTrustFolder } from "./trust.js";
import { assertReadableSpec } from "./spec-format.js";
import { ALLOW_PRIVATE_SPEC_URL_FLAG, isSpecUrl, SpecSources, specUrlArgs, usesProjectSpec } from "./spec-source.js";
import { ALLOW_STUB_FLAG, assertNotStub, detectStub, stubWarning } from "./stub.js";
import { CannotJudgeError, EXIT, formatCannotJudge, judgeAdapt, judgeAudit, judgeCheckScope, judgeOracleCheck, judgeTrust, type Judgment } from "./exit-policy.js";
import { harnessCouldNotDrive } from "./audit.js";
import { formatServeBanner } from "./serve-banner.js";
import { writeCompareRaw } from "./compare-raw.js";
import { formatCompareB, runCompareB } from "./compare-b.js";
import { formatCompareMech, runCompareMech } from "./compare-mech.js";
import { formatCompareFresh, runCompareFresh, writeCompareFresh } from "./compare-fresh.js";
import { learningScoreExitCode, scoreLearningCampaign } from "./learning-ledger.js";
import {
  adaptDraft,
  defaultRegistryPath,
  formatAdapt,
  guessLanguage,
  mappedTarget,
  readAdaptSurface,
  refuseRemotePackage,
  upsertRegistry,
} from "./adapt.js";
import { runAdapt } from "./adapt/command.js";
import { runRestore } from "./adapt/restore.js";

import { carriedChangelog } from "./github/bump.js";
import { GITHUB_BOOLEAN_FLAGS, GITHUB_COMMANDS, GITHUB_VALUE_FLAGS, runGithubCommand } from "./github/commands.js";

function usage(topic?: string): never {
  process.stderr.write(formatHelp(topic));
  process.exit(2);
}

function arg(name: string, argv: string[]): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  return argv[i + 1];
}

function argsAll(name: string, argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i + 1];
    if (argv[i] === name && value) {
      out.push(value);
      i += 1;
    }
  }
  return out;
}

function positiveNumberFlag(name: string, raw: string | undefined, integer = false): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) {
    process.stderr.write(`${name} must be a positive${integer ? " integer" : " number"}\n`);
    process.exit(2);
  }
  return value;
}

function strictFlagValue(name: string, argv: string[]): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    process.stderr.write(`${name} requires a value\n`);
    process.exit(2);
  }
  return value;
}

const VALUE_FLAGS = new Set([
  "--out",
  "--mcp",
  "--mode",
  "--previous",
  "--config",
  "--base-url",
  "--ir",
  "--gen",
  "--limit",
  "--tasks",
  "--only",
  "--port",
  "--scenarios",
  "--header",
  "--token",
  "--spec",
  "--class",
  "--language",
  "--registry",
  "--exports",
  "--ctor",
  "--import",
  "--from-dir",
  "--pkg-version",
  "--sandbox",
  "--accept",
  "--date",
  "--dir",
  "--lang",
  "--opponent",
  "--against",
  "--emulate",
  "--jobs",
  "--timeout",
  "--lock",
  "--policy-lock",
  "--shard",
  "--kind",
  "--input-dir",
  "--previous-manifest",
  "--evidence",
  "--validator",
  "--blind-bundle",
  "--source-root",
  "--max-omitted",
  "--type",
  "--url",
  "--docs",
  "--stale-days",
  "--title",
  "--sdk",
  "--har",
  "--postman",
  "--target",
  "--env",
  "--redact",
  "--max-body",
  "--report",
  ...GITHUB_VALUE_FLAGS,
]);

// Every flag any command reads. A flag outside this set is a typo (--ot for
// --out) that would otherwise be silently ignored and change behavior.
const BOOLEAN_FLAGS = new Set([
  "--accept-all", "--all", "--baseline", "--claims-max-ops", "--demo", "--fail-on-predicted",
  "--force", "--help", "--house", "--json", "--matrix", "--no-docker", "--no-generator",
  "--no-house", "--no-install", "--no-sanitize", "--observe", "--proposals", "--python",
  "--python-lie", "--review", "--sanitize", "--skip-runtime", ALLOW_STUB_FLAG, ALLOW_PRIVATE_SPEC_URL_FLAG,
  "--live", "--npm", "--pypi",
  "--initial-release",
  "--update-lock",
  "--accept-removals",
  "--fetch-refs",
  "--no-sweep",
  "--require-oracle",
  "--explain",
  "--fresh", "--why", "--md", "--strict",
  "--skip-go-gate",
  "--no-registry",
  "--fail-on-auth", "--require-live",
  ...GITHUB_BOOLEAN_FLAGS,
]);

function rejectUnknownFlags(command: string, argv: string[]): void {
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (!value) continue;
    if (VALUE_FLAGS.has(value)) {
      i += 1;
      continue;
    }
    if (value === "-h" || BOOLEAN_FLAGS.has(value)) continue;
    if (value.startsWith("--")) {
      process.stderr.write(`unknown flag ${value} for ${command}. Run lockstep help ${command}.\n`);
      process.exit(2);
    }
  }
}

function positionals(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (!value) continue;
    if (VALUE_FLAGS.has(value)) {
      i += 1;
      continue;
    }
    if (value.startsWith("-")) continue;
    out.push(value);
  }
  return out;
}

function projectOf(argv: string[]): ProjectConfig | undefined {
  return resolveProject(process.cwd(), invocationCwd(), arg("--config", argv));
}

function missingSpec(): never {
  process.stderr.write("Need an OpenAPI file or GraphQL SDL, or api.spec in lockstep.yaml.\n\n");
  usage();
}

/** Spec text by path or by a URL that main() prefetched. */
const sources = new SpecSources();

/** A spec argument: a URL stays a URL, a path resolves from where the user typed it. */
function specRef(file: string): string {
  return isSpecUrl(file) ? file : resolveUserPath(file, process.cwd(), invocationCwd());
}

function specFrom(argv: string[], project?: ProjectConfig): string {
  const file = positionals(argv)[0];
  if (file) return specRef(file);
  if (project?.spec) return project.spec;
  missingSpec();
}

/** A generated GraphQL project preserves the API name because SDL has no title.
 *  An explicit spec path names itself and must not inherit an unrelated cwd project. */
function graphqlProjectName(argv: string[], project?: ProjectConfig): string | undefined {
  return positionals(argv)[0] ? undefined : project?.name;
}

function parseHeaders(argv: string[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const raw of argsAll("--header", argv)) {
    const split = raw.indexOf(":");
    if (split === -1) continue;
    headers[raw.slice(0, split).trim().toLowerCase()] = raw.slice(split + 1).trim();
  }
  return headers;
}

function parseApiSource(
  path: string,
  text: string,
  options?: { overlay?: SpecOverlay; webhookSignature?: WebhookSignature; graphqlName?: string },
): ApiIR {
  // Name a Postman, HAR, protobuf, HTML ... input before the parser misreads it.
  const sniff = assertReadableSpec(path, text, { contentType: sources.contentType(path) });
  try {
    return isGraphqlSource(path) || sniff.format === "graphql-sdl"
      ? parseGraphql(path, text, options?.graphqlName ? { name: options.graphqlName } : undefined)
      : parseOpenApi(path, text, options?.overlay, options?.webhookSignature, fetchedRemote ? { remoteDocs: fetchedRemote.docs, remoteRedirects: fetchedRemote.redirects } : undefined);
  } catch (error) {
    // A fetched body of no known format: never echo it (it may be an internal page).
    if (isSpecUrl(path) && sniff.format === "unknown") throw sources.describeUnparsed(path, sniff.label, error);
    throw error;
  }
}

/** Remote `$ref` documents read once by `--fetch-refs`, before any command parses. Unset means parsing stays offline. */
let fetchedRemote: { docs: Record<string, unknown>; redirects: Record<string, string> } | undefined;

async function fetchRemoteDocsFor(argv: string[]): Promise<void> {
  const project = projectOf(argv);
  const candidates = [...positionals(argv), project?.spec, project?.evolve?.before, project?.evolve?.after]
    .filter((value): value is string => typeof value === "string" && /\.(json|ya?ml|spec)$/i.test(value))
    .map((value) => resolve(value))
    .filter((file) => existsSync(file));
  fetchedRemote = { docs: {}, redirects: {} };
  for (const file of new Set(candidates)) {
    const text = readFileSync(file, "utf8");
    let doc: unknown;
    try {
      doc = text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
    } catch {
      continue;
    }
    const result = await fetchRemoteRefs(doc, { refs: project?.overlay?.refs });
    Object.assign(fetchedRemote.docs, result.docs);
    Object.assign(fetchedRemote.redirects, result.redirects);
    for (const failure of result.failures) process.stderr.write(`remote $ref ${failure.url}: ${failure.reason}\n`);
  }
}

function loadOpenApi(path: string, options?: { overlay?: SpecOverlay; webhookSignature?: WebhookSignature; graphqlName?: string }): ApiIR {
  return parseApiSource(path, sources.read(path), options);
}

function loadProjectApi(argv: string[]): ApiIR {
  const project = projectOf(argv);
  return loadOpenApi(specFrom(argv, project), {
    overlay: project?.overlay,
    webhookSignature: project?.webhookSignature,
    graphqlName: graphqlProjectName(argv, project),
  });
}

/** The spec a command would judge, and its text when readable. Never throws. */
function stubInput(argv: string[], project?: ProjectConfig): { specPath: string; specText?: string; project?: { path: string; spec?: string } } | undefined {
  const file = positionals(argv)[0];
  const specPath = file ? specRef(file) : project?.spec;
  if (!specPath) return undefined;
  let specText: string | undefined;
  try {
    specText = sources.read(specPath);
  } catch {
    specText = undefined;
  }
  return { specPath, specText, project: project ? { path: project.path, spec: project.spec } : undefined };
}

/** check, audit, trust: no judgment on the init placeholder unless --allow-stub. */
function refuseStub(command: string, argv: string[], project?: ProjectConfig): { stub: boolean } {
  const input = stubInput(argv, project);
  return input ? assertNotStub(command, input, argv.includes(ALLOW_STUB_FLAG), invocationCwd()) : { stub: false };
}

function refuseStubSpec(command: string, argv: string[], specPath: string, configPath: string): void {
  let specText: string | undefined;
  try {
    specText = sources.read(specPath);
  } catch {
    specText = undefined;
  }
  assertNotStub(command, { specPath, specText, project: { path: configPath, spec: specPath } }, argv.includes(ALLOW_STUB_FLAG), invocationCwd());
}

/** inspect and generate still run on the placeholder, but say so. */
function warnIfStub(argv: string[]): void {
  let project: ProjectConfig | undefined;
  try {
    project = projectOf(argv);
  } catch {
    return;
  }
  const input = stubInput(argv, project);
  if (input && detectStub(input).stub) process.stderr.write(stubWarning(input.specPath, invocationCwd()));
}

/** Print why a run could not judge, and return its exit code. */
function reportJudgment(judgment: Judgment): number {
  if (judgment.cannotJudge) process.stderr.write(formatCannotJudge(judgment.cannotJudge));
  return judgment.exit;
}

function userFile(file: string): string {
  return resolveUserPath(file, process.cwd(), invocationCwd());
}

function userOut(file: string): string {
  return resolveInvocationOut(file, process.cwd(), invocationCwd());
}

/** `--mcp` beats the project file, the way `--out` beats `generate.out`. */
function mcpModeOf(argv: string[], project?: ProjectConfig): McpMode {
  const flag = arg("--mcp", argv);
  return flag ? parseMcpMode(flag) : (project?.mcpMode ?? "code");
}

/** The project's `mcp:` block, with `api.tokenEnv` as the credential name unless the block sets one. */
function mcpServerOf(project?: ProjectConfig): McpServerConfig | undefined {
  if (!project) return undefined;
  return { ...project.mcp, tokenEnv: project.mcp?.tokenEnv ?? project.tokenEnv };
}

function generateOutOf(argv: string[], project?: ProjectConfig): string {
  const outFlag = arg("--out", argv);
  return outFlag ? userOut(outFlag) : (project?.generateOut ?? userOut("generated"));
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

async function ingest(argv: string[]): Promise<void> {
  const file = positionals(argv)[0];
  const out = arg("--out", argv) ?? "ir.json";
  if (!file) usage();
  const ir = loadOpenApi(specRef(file));
  writeJson(resolve(out), ir);
  process.stdout.write(
    `${ir.name}: ${ir.source.operationCount} operations, ${ir.resources.length} resources → ${out}\n`,
  );
}

async function generate(argv: string[]): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const out = generateOutOf(argv, project);
  const specText = sources.read(file);
  const ir = parseApiSource(file, specText, {
    overlay: project?.overlay,
    webhookSignature: project?.webhookSignature,
    graphqlName: graphqlProjectName(argv, project),
  });
  const lockPath = join(out, LOCKFILE_NAME);
  const lockfile = existsSync(lockPath) ? parseLockfile(JSON.parse(readFileSync(lockPath, "utf8"))) : undefined;
  // The kit's changelog is history: keep it, and add an entry when the previous spec is named.
  const changelogPath = join(out, "CHANGELOG.md");
  const changelogHistory = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : undefined;
  const previousPath = arg("--previous", argv);
  if (previousPath && !existsSync(resolve(previousPath))) {
    throw new Error(`${previousPath} not found. --previous takes the earlier OpenAPI or GraphQL file, for the changelog entry and migration guide.`);
  }
  const previousText = previousPath ? readFileSync(resolve(previousPath), "utf8") : undefined;
  const previous = previousPath && previousText !== undefined
    ? { api: parseApiSource(resolve(previousPath), previousText, { overlay: project?.overlay, webhookSignature: project?.webhookSignature, graphqlName: graphqlProjectName(argv, project) }), specText: previousText }
    : undefined;
  const files = generateSurfaces(ir, {
    ...(previous ? { previous } : {}),
    ...(changelogHistory ? { changelogHistory } : {}),
    publish: project?.publish,
    pythonLie: argv.includes("--python-lie"),
    sanitizeIds: !argv.includes("--no-sanitize"),
    pythonFloor: project?.pythonFloor,
    specText,
    naming: project?.naming,
    style: project?.style,
    lockfile,
    mcpMode: mcpModeOf(argv, project),
    tokenEnv: project?.tokenEnv,
    mcpServer: mcpServerOf(project),
    lockstepAction: readLockstepActionPin(out),
    changelog: carriedChangelog(out),
  });
  writeGenerated(out, files.files);
  process.stdout.write(`wrote ${Object.keys(files.files).length} files to ${out}\n`);
  for (const line of fidelityLines(ir)) process.stdout.write(`${line}\n`);
  for (const notice of files.notices ?? []) process.stderr.write(`${notice}\n`);
  reportKitCompile(out);
  warnIfStub(argv);
  if (!argv.includes("--skip-go-gate")) reportGoGate(out);
}

/** The drift gate: regenerate in memory and compare with the committed kit. */
async function verify(argv: string[]): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  if (!existsSync(file)) {
    throw new Error(`${file} not found. Set api.spec in lockstep.yaml or pass the OpenAPI or GraphQL path.`);
  }
  const repeat: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i] ?? "";
    if (value === "--json") continue;
    if (value === "--report") { i += 1; continue; }
    repeat.push(/^[A-Za-z0-9._/@:+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);
  }
  const report = verifyKit({
    spec: file,
    out: generateOutOf(argv, project),
    project,
    graphqlName: graphqlProjectName(argv, project),
    mcpMode: mcpModeOf(argv, project),
    sanitizeIds: !argv.includes("--no-sanitize"),
    cwd: invocationCwd(),
    generateCommand: ["lockstep generate", ...repeat].join(" "),
  });
  const reportDir = arg("--report", argv);
  if (reportDir) {
    const dir = userOut(reportDir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "verify.json"), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(dir, "verify.md"), formatVerifyMarkdown(report));
  }
  process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatVerify(report));
  process.exitCode = verifyExitCode(report);
}

/**
 * Strict-compile the kit we just wrote and say so out loud. Generation used to
 * emit TypeScript it never proved compiles, so a customer only found out at their
 * own tsc. This is the loud-flag half of the compile invariant: the kit is still
 * written, but a non-compiling one exits non-zero and names the damage. (The
 * census keeps the hard zero-error gate; a customer kit is not refused yet.)
 */
export type KitCompile =
  | { status: "skipped" }
  | { status: "clean" }
  | { status: "errors"; count: number; top: string[]; errors: { file: string; line: number; message: string }[] };

/** Classify a written kit's strict-compile result. Pure of side effects so it is testable. */
export function checkKitCompiles(out: string): KitCompile {
  // The module tree is the same SDK in another layout, and it must compile on its own.
  const errors = strictTypeErrors(out, ["sdk.ts", "cli.ts", "mcp.ts", "mcp-server.ts", ...(existsSync(join(out, "sdk/index.ts")) ? ["sdk/index.ts"] : [])]);
  if (errors === undefined) return { status: "skipped" };
  if (errors.length === 0) return { status: "clean" };
  const byCode = new Map<string, number>();
  for (const e of errors) {
    const code = /TS\d+/.exec(e.message)?.[0] ?? "TS?";
    byCode.set(code, (byCode.get(code) ?? 0) + 1);
  }
  const top = [...byCode.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, n]) => `${c} x${n}`);
  return { status: "errors", count: errors.length, top, errors };
}

function reportKitCompile(out: string): void {
  const result = checkKitCompiles(out);
  // A regenerate into a reused directory must not leave a stale failure report.
  const stale = join(out, "COMPILE.md");
  if (result.status !== "errors" && existsSync(stale)) rmSync(stale);
  if (result.status === "skipped") {
    process.stdout.write("compile check skipped: node ambient types did not resolve\n");
    return;
  }
  if (result.status === "clean") {
    process.stdout.write("strict typecheck clean\n");
    return;
  }
  const { count, top, errors } = result;
  const report = [
    `# Compile report`,
    ``,
    `The generated TypeScript does not strict-compile: ${count} errors.`,
    `Top codes: ${top.join(", ")}.`,
    ``,
    ...errors.slice(0, 20).map((e) => `${e.file}:${e.line} ${e.message}`),
    count > 20 ? `... and ${count - 20} more` : ``,
  ].join("\n");
  writeFileSync(join(out, "COMPILE.md"), `${report}\n`);
  process.stderr.write(
    `strict typecheck FAILED: ${count} errors (${top.join(", ")}). See ${join(out, "COMPILE.md")}.\n`,
  );
  process.exitCode = 1;
}

async function polish(argv: string[]): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const out = generateOutOf(argv, project);
  const specText = sources.read(file);
  const ir = parseApiSource(file, specText, {
    overlay: project?.overlay,
    webhookSignature: project?.webhookSignature,
    graphqlName: graphqlProjectName(argv, project),
  });
  const lockPath = join(out, LOCKFILE_NAME);
  const lockfile = existsSync(lockPath) ? parseLockfile(JSON.parse(readFileSync(lockPath, "utf8"))) : undefined;
  const proposalsPath = arg("--proposals", argv);
  const raw = proposalsPath ? JSON.parse(readFileSync(resolve(proposalsPath), "utf8")) : undefined;
  const proposals = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { proposals?: unknown[] }).proposals)
    ? (raw as { proposals: unknown[] }).proposals
    : undefined;
  const vendorPhrases = collectVendorPhrases(
    ["stripe", "openai", "@polar-sh/sdk", "cloudflare", "@anthropic-ai/sdk"].map((name) =>
      join(packageRoot(), "node_modules", name),
    ).filter((dir) => existsSync(dir)),
  );
  const result = polishApi(ir, { lockfile, proposals, vendorPhrases });
  if (result.rejections.some((row) => row.rule === "signature")) {
    process.stderr.write(formatPolishReview(result));
    process.exit(1);
  }
  const files = generateSurfaces(ir, {
    sanitizeIds: !argv.includes("--no-sanitize"),
    pythonFloor: project?.pythonFloor,
    specText,
    naming: project?.naming,
    style: project?.style,
    lockfile: result.lock,
    mcpMode: mcpModeOf(argv, project),
    mcpServer: mcpServerOf(project),
  });
  writeGenerated(out, files.files);
  process.stdout.write(formatPolishReview(result, argv.includes("--review") ? lockfile : undefined));
  process.stdout.write(`wrote ${Object.keys(files.files).length} files to ${out}\n`);
}

async function upgrade(argv: string[]): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const out = generateOutOf(argv, project);
  const specText = sources.read(file);
  const ir = parseApiSource(file, specText, {
    overlay: project?.overlay,
    webhookSignature: project?.webhookSignature,
    graphqlName: graphqlProjectName(argv, project),
  });
  const lockPath = join(out, LOCKFILE_NAME);
  if (!existsSync(lockPath)) {
    process.stderr.write("Need lockstep.lock. Run lockstep generate first.\n");
    process.exit(2);
  }
  const lockfile = parseLockfile(JSON.parse(readFileSync(lockPath, "utf8")));
  const accept = argv.includes("--accept-all") ? "all" : argsAll("--accept", argv);
  const result = applyUpgrade(ir, lockfile, project?.naming, accept);
  process.stdout.write(formatUpgrade(result));
  if (!result.accepted.length) return;
  const files = generateSurfaces(ir, {
    sanitizeIds: !argv.includes("--no-sanitize"),
    pythonFloor: project?.pythonFloor,
    specText,
    naming: project?.naming,
    style: project?.style,
    lockfile: result.lock,
    mcpMode: mcpModeOf(argv, project),
    mcpServer: mcpServerOf(project),
  });
  writeGenerated(out, files.files);
  process.stdout.write(`wrote ${Object.keys(files.files).length} files to ${out}\n`);
}

async function check(argv: string[]): Promise<void> {
  const irPath = arg("--ir", argv);
  const baseUrl = arg("--base-url", argv);
  const gen = arg("--gen", argv);
  if (!irPath || !baseUrl || !gen) usage();
  const ir = JSON.parse(readFileSync(resolve(irPath), "utf8")) as ApiIR;
  if (ir.omitted?.length) {
    throw new Error([
      "check --ir refuses an incomplete IR:",
      ...ir.omitted.map((row) => `- ${omissionLine(row)}`),
    ].join("\n"));
  }
  const resource = ir.resources[0];
  const get = resource?.operations.find((op) => op.kind === "get");
  const list = resource?.operations.find((op) => op.kind === "list");
  const create = resource?.operations.find((op) => op.kind === "create");
  if (!get || !list || !create) throw new Error("need list/get/create on first resource");
  const created = await fetch(new URL(create.path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
  }).then((r) => r.json()) as { id: string };
  const steps: Step[] = [
    { name: "list", operationId: list.id, args: {} },
    { name: "get", operationId: get.id, args: { id: created.id } },
  ];
  const http = await runHttp(ir, steps, baseUrl);
  const ts = await runTs(resolve(gen, "sdk.ts"), clientClassName(ir), ir, steps, baseUrl);
  const py = await runPython(resolve(gen, "sdk.py"), clientClassName(ir), ir, steps, baseUrl);
  const report = compare(http, [...ts, ...py], ir.schemas);
  process.stdout.write(formatReport(report));
  process.exit(report.ok ? 0 : 1);
}

function stats(file: string, overlay?: SpecOverlay): void {
  const text = sources.read(file);
  const ir = file.endsWith(".json") && text.includes("\"resources\"")
    ? JSON.parse(text) as ApiIR
    : isGraphqlSource(file)
      ? parseGraphql(file, text)
      : parseOpenApi(file, text, overlay);
  process.stdout.write(
    JSON.stringify(
      {
        name: ir.name,
        version: ir.version,
        openapi: ir.source.openapi,
        paths: ir.source.pathCount,
        operations: ir.source.operationCount,
        resources: ir.resources.length,
        schemas: Object.keys(ir.schemas).length,
        auth: ir.auth,
      },
      null,
      2,
    ) + "\n",
  );
}

async function demoLies(): Promise<void> {
  const server = await startWidgetServer(0);
  const spec = resolve(packageRoot(), "examples/widget/openapi.yaml");
  const ir = loadOpenApi(spec);
  const good = generateSurfaces(ir);
  const bad = generateSurfaces(ir, { pythonLie: true });
  const goodDir = resolve("generated/widget-good");
  const badDir = resolve("generated/widget-lie");
  writeGenerated(goodDir, good.files);
  writeGenerated(badDir, bad.files);
  writeJson(resolve(goodDir, "ir.json"), ir);

  const created = await fetch(`${server.url}/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
  }).then((r) => r.json()) as { id: string };

  const get = ir.resources[0]?.operations.find((op) => op.kind === "get");
  if (!get) throw new Error("widget get missing");
  const steps: Step[] = [{ name: "get user", operationId: get.id, args: { id: created.id } }];

  const http = await runHttp(ir, steps, server.url);
  const ts = await runTs(resolve(goodDir, "sdk.ts"), clientClassName(ir), ir, steps, server.url);
  const pyGood = await runPython(resolve(goodDir, "sdk.py"), clientClassName(ir), ir, steps, server.url);
  const pyBad = await runPython(resolve(badDir, "sdk.py"), clientClassName(ir), ir, steps, server.url);

  const clean = compare(http, [...ts, ...pyGood], ir.schemas);
  const dirty = compare(http, [...ts, ...pyBad], ir.schemas);
  writeJson(resolve("generated/widget-lie/report.json"), { clean, dirty });
  process.stdout.write("clean run\n");
  process.stdout.write(formatReport(clean));
  process.stdout.write("\npython lie\n");
  process.stdout.write(formatReport(dirty));
  await server.close();
  if (clean.ok && !dirty.ok) {
    process.stdout.write("\ndetected the lie. repair is the good Python client.\n");
    process.exit(0);
  }
  process.exit(1);
}

async function corpusStats(manifestPath: string): Promise<void> {
  const registry = loadCorpusRegistry(manifestPath);
  process.stdout.write(`dataset ${registry.dataset}: ${registry.unique} unique documents, ${registry.aliasCount} aliases\n`);
  for (const spec of registry.specs) {
    try {
      process.stdout.write(`# ${spec.name}\n`);
      stats(spec.file);
    } catch (error) {
      process.stdout.write(`${spec.name}: ${error instanceof Error ? error.message : error}\n`);
    }
  }
}

/** Fetch every spec URL the command will read, so the synchronous loaders can. */
async function prefetchSpecs(command: string, argv: string[]): Promise<void> {
  const flagValue = (name: string) => arg(name, argv);
  const urls = specUrlArgs(command, positionals(argv), flagValue);
  let projectUrl: string | undefined;
  if (usesProjectSpec(command, positionals(argv), flagValue)) {
    // No spec argument: the project file may name a URL. A broken project file is the
    // command's own error to report, not the prefetch's.
    try {
      const spec = projectOf(argv)?.spec;
      if (isSpecUrl(spec)) projectUrl = spec;
    } catch {
      /* the command reports it */
    }
  }
  await sources.prefetch(urls);
  // A lockstep.yaml can arrive in a pull request: its URL may not reach this host's network.
  if (projectUrl) await sources.prefetch([projectUrl], { origin: "project", publicHostsOnly: !argv.includes(ALLOW_PRIVATE_SPEC_URL_FLAG) });
}

function printProjectHint(project?: ProjectConfig): void {
  if (project) {
    process.stdout.write(`\nUsing ${project.path}\n`);
    if (project.name) process.stdout.write(`  ${project.name}\n`);
    if (project.spec) process.stdout.write(`  spec ${project.spec}\n`);
    return;
  }
  process.stdout.write("\nNo lockstep.yaml here. Run lockstep init.\n");
}

async function main(): Promise<void> {
  // `lockstep inspect | head` closes the pipe early. Stop quietly instead of a stack
  // trace; a verdict that was never fully written is not a pass, so the code is
  // the one already set, else 2.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    process.exit(typeof process.exitCode === "number" ? process.exitCode : EXIT.cannotJudge);
  });
  loadEnv();
  const [command, ...argv] = process.argv.slice(2);
  if (!command) {
    process.stdout.write(formatHelp());
    printProjectHint(findProject(process.cwd()));
    return;
  }
  const allHelp = argv.includes("--all") || command === "--all";
  if (command === "help" || command === "--help" || command === "-h") {
    const topic = argv.find((value) => value !== "--all" && value !== "--help" && value !== "-h");
    process.stdout.write(formatHelp(topic, allHelp));
    return;
  }
  if (wantsHelp(argv)) {
    process.stdout.write(formatHelp(command));
    return;
  }
  if (command === "import" || command === "recover" || command === "record") {
    // record runs the customer's test command after "--"; its flags are not ours to check.
    const split = argv.indexOf("--");
    const own = split === -1 ? argv : argv.slice(0, split);
    rejectUnknownFlags(command, own);
    const { runImport, runRecover, runRecord } = await import("./recover/command.js");
    const userPath = (file: string) => resolveUserPath(file, process.cwd(), invocationCwd());
    const outPath = (file: string) => resolveInvocationOut(file, process.cwd(), invocationCwd());
    const redact = { keys: argsAll("--redact", own) };
    const rest = positionals(own);
    const result =
      command === "import"
        ? await (rest[1] || rest[0] === "har" || rest[0] === "postman"
          ? runImport({ format: rest[0] ?? "", file: userPath(rest[1] ?? ""), out: arg("--out", own) ? outPath(arg("--out", own)!) : undefined, title: arg("--title", own), baseUrl: arg("--base-url", own), force: own.includes("--force"), redact })
          : Promise.resolve(usage(command)))
        : command === "recover"
          ? await runRecover({
            sdks: argsAll("--sdk", own),
            har: argsAll("--har", own).map(userPath),
            postman: argsAll("--postman", own).map(userPath),
            docs: argsAll("--docs", own).map((docs) => (/^https?:\/\//.test(docs) ? docs : userPath(docs))),
            out: outPath(arg("--out", own) ?? "lockstep-recover"),
            title: arg("--title", own),
            baseUrl: arg("--base-url", own),
            json: own.includes("--json"),
            force: own.includes("--force"),
            redact,
          })
          : await runRecord({
            target: arg("--target", own) ?? rest[0] ?? usage(command),
            out: outPath(arg("--out", own) ?? "traffic.har"),
            port: positiveNumberFlag("--port", arg("--port", own), true),
            env: arg("--env", own),
            maxBody: positiveNumberFlag("--max-body", arg("--max-body", own), true),
            command: split === -1 ? [] : argv.slice(split + 1),
            redact,
          });
    process.stderr.write(result.stderr);
    process.stdout.write(result.stdout);
    process.exitCode = result.exitCode;
    return;
  }
  // docs-check owns its flags (repeatable --sdk, --host) and its exit policy.
  if (command === "docs-check") return docsCheckCommand(argv);
  rejectUnknownFlags(command, argv);
  await prefetchSpecs(command, argv);
  if (argv.includes("--fetch-refs")) await fetchRemoteDocsFor(argv);
  if (command === "routes" || command === "fleet") {
    const { runRoutes, runFleet } = await import("./routes/command.js");
    const sources = positionals(argv);
    if (sources.length === 0) usage(command);
    const result =
      command === "routes"
        ? await runRoutes({ source: sources[0]!, json: argv.includes("--json"), out: arg("--out", argv), language: arg("--language", argv) })
        : await runFleet({
            sources,
            json: argv.includes("--json"),
            out: arg("--out", argv),
            docs: arg("--docs", argv),
            spec: arg("--spec", argv),
            title: arg("--title", argv),
            staleDays: arg("--stale-days", argv),
            registry: !argv.includes("--no-registry"),
          });
    process.stderr.write(result.stderr);
    process.stdout.write(result.stdout);
    process.exitCode = result.exitCode;
    return;
  }
  if ((GITHUB_COMMANDS as readonly string[]).includes(command)) {
    process.exitCode = await runGithubCommand(command, argv, { project: projectOf(argv), cwd: invocationCwd() });
    return;
  }
  if (command === "regenerate") {
    const project = projectOf(argv);
    const files = positionals(argv);
    const beforePath = files[0] ?? project?.evolve?.before;
    const afterPath = files[1] ?? project?.evolve?.after;
    if (!beforePath || !afterPath) {
      process.stderr.write("Need two OpenAPI files, or evolve.before and evolve.after in lockstep.yaml.\n\n");
      usage();
    }
    const overlay = project?.overlay;
    const parseOptions = { overlay, graphqlName: files.length ? undefined : project?.name };
    process.stdout.write(formatRegen(diffGenerated(
      loadOpenApi(specRef(beforePath), parseOptions),
      loadOpenApi(specRef(afterPath), parseOptions),
    )));
    return;
  }
  if (command === "inspect") {
    process.stdout.write(formatInspect(loadProjectApi(argv)));
    warnIfStub(argv);
    return;
  }
  if (command === "names") {
    const project = projectOf(argv);
    const ir = loadProjectApi(argv);
    // With --out (or generate.out), the report reads the kit's lockfile and so
    // shows the names that kit keeps, pins included.
    const out = arg("--out", argv) ?? (argv.includes("--fresh") ? undefined : project?.generateOut);
    const lockPath = out ? join(userOut(out), LOCKFILE_NAME) : undefined;
    const lockfile = lockPath && existsSync(lockPath) ? parseLockfile(JSON.parse(readFileSync(lockPath, "utf8"))) : undefined;
    const report = buildNamesReport(ir, { naming: project?.naming, lockfile });
    const format = argv.includes("--json") ? "json" : argv.includes("--md") ? "markdown" : "text";
    process.stdout.write(formatNamesReport(report, { format, why: argv.includes("--why") }));
    if (argv.includes("--strict") && report.summary.fallbacks.length) process.exit(1);
    return;
  }
  if (command === "analyze") {
    const project = projectOf(argv);
    const file = specFrom(argv, project);
    const ir = loadOpenApi(file, {
      overlay: project?.overlay,
      graphqlName: graphqlProjectName(argv, project),
    });
    const out = arg("--out", argv);
    if (out) writeJson(resolve(out), ir);
    stats(file, project?.overlay);
    return;
  }
  if (command === "diff") {
    const project = projectOf(argv);
    const files = positionals(argv);
    const beforePath = files[0] ?? project?.evolve?.before;
    const afterPath = files[1] ?? project?.evolve?.after;
    if (!beforePath || !afterPath) {
      process.stderr.write("Need two OpenAPI files, or evolve.before and evolve.after in lockstep.yaml.\n\n");
      usage();
    }
    const parseOptions = { overlay: project?.overlay, graphqlName: files.length ? undefined : project?.name };
    const before = loadOpenApi(specRef(beforePath), parseOptions);
    const after = loadOpenApi(specRef(afterPath), parseOptions);
    const scenarioPath = arg("--scenarios", argv) ?? project?.evolve?.scenarios ?? project?.scenarios;
    const scenarios = scenarioPath ? loadScenarios(resolve(scenarioPath)).scenarios : [];
    const liveUrl = arg("--base-url", argv);
    const waiveOmissions = project?.overlay?.waiveOmissions;
    const report = argv.includes("--observe")
      ? await observeDiff(before, after, scenarios, liveUrl
        ? { baseUrl: liveUrl, token: arg("--token", argv), headers: parseHeaders(argv), waiveOmissions }
        : { waiveOmissions })
      : diffIr(before, after, scenarios, { waiveOmissions });
    if (argv.includes("--json")) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else process.stdout.write(formatImpact(report));
    process.exit(impactExitCode(report, { failOnPredicted: argv.includes("--fail-on-predicted") }));
  }
  if (command === "ingest") return ingest(argv);
  if (command === "generate") return generate(argv);
  if (command === "publish") {
    const project = projectOf(argv);
    const dir = positionals(argv)[0] ? userOut(positionals(argv)[0] ?? "") : generateOutOf(argv, project);
    const wantNpm = argv.includes("--npm");
    const wantPypi = argv.includes("--pypi");
    const report = runPublish(dir, {
      npm: wantNpm || !wantPypi,
      pypi: wantPypi || !wantNpm,
      live: argv.includes("--live"),
      identity: project?.publish,
      previousManifestPath: arg("--previous-manifest", argv) ? userFile(arg("--previous-manifest", argv) ?? "") : undefined,
      initialRelease: argv.includes("--initial-release"),
    });
    process.stdout.write(formatPublish(report));
    if (!report.ok) process.exitCode = 1;
    return;
  }
  if (command === "artifact-proof") {
    const project = projectOf(argv);
    const dir = positionals(argv)[0] ? userOut(positionals(argv)[0] ?? "") : generateOutOf(argv, project);
    const report = runArtifactProof(dir, {
      publish: project?.publish,
      previousManifestPath: arg("--previous-manifest", argv) ? userFile(arg("--previous-manifest", argv) ?? "") : undefined,
      initialRelease: argv.includes("--initial-release"),
    });
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatArtifactProof(report));
    if (!report.ok) process.exitCode = 1;
    return;
  }
  if (command === "verify") return verify(argv);
  if (command === "polish") return polish(argv);
  if (command === "upgrade") return upgrade(argv);
  if (command === "check") {
    if (arg("--ir", argv)) return check(argv);
    const project = projectOf(argv);
    const stub = refuseStub("check", argv, project);
    const ir = loadProjectApi(argv);
    const scope = judgeCheckScope(ir);
    if (scope) {
      process.exitCode = reportJudgment(scope);
      return;
    }
    const limitRaw = arg("--limit", argv);
    const limit = positiveNumberFlag("--limit", limitRaw, true) ?? 20;
    const against = arg("--against", argv);
    const emulate = arg("--emulate", argv);
    // The corpus harness reads this verdict off a pipe, so every exit below sets
    // the status and returns: process.exit() would drop the tail of a verdict
    // larger than the 64 KiB pipe buffer and read back as a missing verdict.
    const waiveOmissions = project?.overlay?.waiveOmissions;
    const refused = splitWaivedOmissions(ir.omitted, waiveOmissions).refused.length > 0;
    const files = refused
      ? undefined
      : generateSurfaces(ir, { sanitizeIds: true, naming: project?.naming, mcpMode: mcpModeOf(argv, project), mcpServer: mcpServerOf(project), pythonFloor: project?.pythonFloor }).files;
    const conflict = localFlagConflict(argv);
    if (conflict) {
      process.stderr.write(`${conflict}\n`);
      process.exitCode = 2;
      return;
    }
    if (against || emulate) {
      const opts = { limit, files, token: arg("--token", argv), headers: parseHeaders(argv), waiveOmissions };
      const run = (url: string, evidence?: import("./emulator-driver.js").EmulatorFixtureEvidence) => runOracleCheck(ir, url, {
        ...opts,
        source: evidence
          ? { kind: "emulator-fixture" as const, service: evidence.service, evidence }
          : emulate
            ? { kind: "emulator-fixture" as const, service: emulate }
            : { kind: "independent-http" as const },
      });
      // A refused IR never contacts the oracle, so do not stand an emulator up for it.
      const report = emulate && !refused ? await withEmulator(emulate, run) : await run(against ?? `emulator:${emulate}`);
      process.stdout.write(formatOracleCheck(report));
      if (stub.stub) process.stdout.write("Checked the init placeholder (--allow-stub). This result says nothing about your API.\n");
      process.exitCode = reportJudgment(judgeOracleCheck(report, refused));
      return;
    }
    try {
      parseOmissionThreshold(arg("--max-omitted", argv));
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
      return;
    }
    // The oracle reads the document itself, never the IR: see src/raw-oracle.ts.
    const rawSpecPath = specFrom(argv, project);
    const report = await runLocalCheck(ir, {
      limit,
      files: files ?? generateSurfaces(ir, { sanitizeIds: true, naming: project?.naming, mcpMode: mcpModeOf(argv, project), pythonFloor: project?.pythonFloor }).files,
      waiveOmissions,
      rawSpec: loadRawSpec(
        rawSpecPath,
        project?.overlay,
        fetchedRemote ? { remoteDocs: fetchedRemote.docs, remoteRedirects: fetchedRemote.redirects } : undefined,
        isSpecUrl(rawSpecPath) && sources.has(rawSpecPath) ? sources.read(rawSpecPath) : undefined,
      ),
      maxOmitted: arg("--max-omitted", argv),
      sweep: !argv.includes("--no-sweep"),
      requireOracle: argv.includes("--require-oracle"),
    });
    if (argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify(checkJson(ir, report), null, 2)}\n`);
    } else {
      process.stdout.write(formatCheck(report));
      if (stub.stub) process.stdout.write("Checked the init placeholder (--allow-stub). This result says nothing about your API.\n");
    }
    process.exitCode = report.ok ? 0 : 1;
    return;
  }
  if (command === "stats") {
    if (!argv[0]) usage();
    return stats(argv[0]);
  }
  if (command === "demo-lies") return demoLies();
  if (command === "corpus-stats") {
    if (!argv[0]) usage();
    return corpusStats(argv[0]);
  }
  if (command === "corpus-apis-guru") {
    if (!argv[0]) usage();
    if (argv.includes("--accept-removals") && !argv.includes("--update-lock")) {
      process.stderr.write("--accept-removals requires --update-lock\n");
      process.exit(2);
    }
    const report = await runApisGuruCensus(argv[0], {
      updateLock: argv.includes("--update-lock"),
      acceptRemovals: argv.includes("--accept-removals"),
    });
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatApisGuruCensus(report));
    return;
  }
  if (command === "corpus-fetch") {
    if (!argv[0]) usage();
    const report = await fetchCorpus(argv[0], {
      lockPath: strictFlagValue("--lock", argv) ?? "corpus/fetch-lock.json",
      updateLock: argv.includes("--update-lock"),
    });
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatCorpusFetch(report));
    process.exitCode = report.ok ? 0 : 1;
    return;
  }
  if (command === "corpus-policy-freeze") {
    if (!argv[0]) usage();
    const registry = loadCorpusRegistry(argv[0]);
    const frozen = freezeCorpusPolicy(registry, strictFlagValue("--policy-lock", argv) ?? "corpus/policy-lock.json");
    process.stdout.write(`${JSON.stringify(frozen)}\n`);
    return;
  }
  if (command === "corpus-compile") {
    if (!argv[0]) usage();
    const shardRaw = strictFlagValue("--shard", argv);
    const report = compileCorpusManifest(argv[0], {
      lockPath: strictFlagValue("--lock", argv) ?? "corpus/fetch-lock.json",
      policyPath: strictFlagValue("--policy-lock", argv) ?? "corpus/policy-lock.json",
      shard: shardRaw ? parseCorpusShard(shardRaw) : undefined,
    });
    const evidence = corpusCompileEvidence(report);
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(evidence, null, 2)}\n` : formatCorpusCompile(report));
    process.exitCode = corpusEvidenceExitCode(evidence);
    return;
  }
  if (command === "corpus-check") {
    if (!argv[0]) usage();
    const jobsRaw = strictFlagValue("--jobs", argv);
    const timeoutRaw = strictFlagValue("--timeout", argv);
    const timeoutSeconds = positiveNumberFlag("--timeout", timeoutRaw);
    const only = strictFlagValue("--only", argv);
    const shardRaw = strictFlagValue("--shard", argv);
    if (only && shardRaw) {
      process.stderr.write("corpus-check cannot combine --only with --shard\n");
      process.exit(2);
    }
    const report = await checkCorpusManifest(argv[0], {
      jobs: positiveNumberFlag("--jobs", jobsRaw, true),
      timeoutMs: timeoutSeconds === undefined ? undefined : timeoutSeconds * 1000,
      only,
      shard: shardRaw ? parseCorpusShard(shardRaw) : undefined,
      lockPath: strictFlagValue("--lock", argv) ?? "corpus/fetch-lock.json",
      policyPath: strictFlagValue("--policy-lock", argv) ?? "corpus/policy-lock.json",
    });
    const evidence = corpusCheckEvidence(report);
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(evidence, null, 2)}\n` : formatCorpusCheck(report));
    process.exitCode = corpusEvidenceExitCode(evidence);
    return;
  }
  if (command === "corpus-aggregate") {
    if (!argv[0]) usage();
    const kindRaw = strictFlagValue("--kind", argv);
    if (kindRaw !== "compile" && kindRaw !== "check") {
      process.stderr.write("--kind must be compile or check\n");
      process.exit(2);
    }
    const inputDir = strictFlagValue("--input-dir", argv);
    if (!inputDir) {
      process.stderr.write("--input-dir requires a value\n");
      process.exit(2);
    }
    const evidence = aggregateCorpusEvidence(argv[0], {
      kind: kindRaw as CorpusAggregateKind,
      inputDir,
      lockPath: strictFlagValue("--lock", argv) ?? "corpus/fetch-lock.json",
      policyPath: strictFlagValue("--policy-lock", argv) ?? "corpus/policy-lock.json",
    });
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(evidence, null, 2)}\n` : formatCorpusAggregate(evidence));
    // Same pipe as corpus-compile and corpus-check: the launcher reads this
    // verdict through spawnSync, and process.exit() would truncate an aggregate
    // larger than the 64 KiB pipe buffer into a missing verdict.
    process.exitCode = corpusEvidenceExitCode(evidence);
    return;
  }
  if (command === "campaign") {
    const limitRaw = arg("--limit", argv);
    const summary = await runCampaign({
      root: process.cwd(),
      sanitizeIds: argv.includes("--sanitize"),
      limit: limitRaw ? Number(limitRaw) : undefined,
    });
    process.stdout.write(formatSummary(summary));
    return;
  }
  if (command === "generation-lab") {
    const limitRaw = arg("--limit", argv);
    const claimsMaxRaw = arg("--claims-max-ops", argv);
    const summary = await runGenerationLab({
      root: process.cwd(),
      limit: limitRaw ? Number(limitRaw) : undefined,
      only: argsAll("--only", argv),
      skipRuntime: argv.includes("--skip-runtime"),
      claimsMaxOps: claimsMaxRaw ? Number(claimsMaxRaw) : undefined,
    });
    process.stdout.write(formatLabSummary(summary));
    return;
  }
  if (command === "quality-pass") {
    const report = runSdkQualityGate(process.cwd());
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatSdkQualityReport(report));
    process.exit(report.ok ? 0 : 1);
  }
  if (command === "learning-score") {
    const campaignPath = positionals(argv)[0];
    const evidencePath = strictFlagValue("--evidence", argv);
    const validatorPath = strictFlagValue("--validator", argv);
    const blindBundleRoot = strictFlagValue("--blind-bundle", argv);
    if (!campaignPath || !evidencePath || !validatorPath || !blindBundleRoot) usage("learning-score");
    const parseJson = (path: string): unknown => JSON.parse(readFileSync(resolve(path), "utf8"));
    const report = scoreLearningCampaign(
      parseJson(campaignPath),
      parseJson(evidencePath),
      parseJson(validatorPath),
      {
        sourceRoot: resolve(strictFlagValue("--source-root", argv) ?? process.cwd()),
        blindBundleRoot: resolve(blindBundleRoot),
      },
    );
    process.stdout.write(`${canonicalJson(report)}\n`);
    process.exit(learningScoreExitCode(report));
  }
  if (command === "kit-benchmark") {
    const result = await runKitBenchmark();
    process.stdout.write(formatBenchmark(result.pairs, result.panel));
    process.stdout.write(`${result.path}\n`);
    return;
  }
  if (command === "kit-panel") {
    const result = await runK14Prepare({ dir: arg("--dir", argv) });
    process.stdout.write(formatK14Report({ pairs: result.pairs, panel: [] }));
    process.stdout.write(`${result.panelPath}\n`);
    return;
  }
  if (command === "docs-run") {
    const result = await runDocsSuite();
    for (const report of result.reports) process.stdout.write(formatDocsRun(report));
    process.stdout.write(`${result.path}\n`);
    process.exit(result.ok ? 0 : 1);
  }
  if (command === "compare-raw") {
    const lang = (arg("--lang", argv) ?? "ts") as "ts" | "py";
    if (lang !== "ts" && lang !== "py") usage("compare-raw");
    const spec = specFrom(argv, projectOf(argv));
    const ir = loadOpenApi(spec);
    const out = resolve(arg("--out", argv) ?? `experiments/compare/raw-${lang}/${ir.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`);
    writeCompareRaw(out, ir, lang);
    process.stdout.write(`${out}\n`);
    return;
  }
  if (command === "compare-b") {
    const out = resolve(arg("--out", argv) ?? "experiments/compare/b");
    const specs = argsAll("--spec", argv);
    const opponents = argsAll("--opponent", argv) as import("./compare-spec.js").CompareOpponentId[];
    const report = await runCompareB({
      root: process.cwd(),
      out,
      docker: !argv.includes("--no-docker"),
      k10: argv.includes("--k10"),
      specs: specs.length ? specs : undefined,
      opponents: opponents.length ? opponents : undefined,
    });
    process.stdout.write(formatCompareB(report));
    process.stdout.write(`${out}\n`);
    return;
  }
  if (command === "compare-fresh") {
    const out = resolve(arg("--out", argv) ?? "experiments/compare/fresh");
    const report = await runCompareFresh({ root: process.cwd() });
    writeCompareFresh(process.cwd(), report, out);
    process.stdout.write(formatCompareFresh(report));
    process.stdout.write(`${out}\n`);
    return;
  }
  if (command === "compare-mech") {
    const out = resolve(arg("--out", argv) ?? "experiments/compare/mech");
    const opponents = argsAll("--opponent", argv) as import("./compare-spec.js").CompareOpponentId[];
    const report = await runCompareMech({
      root: process.cwd(),
      out,
      generator: !argv.includes("--no-generator") && !argv.includes("--no-docker"),
      install: !argv.includes("--no-install"),
      opponents: opponents.length ? opponents : undefined,
    });
    process.stdout.write(formatCompareMech(report));
    process.stdout.write(`${out}\n`);
    return;
  }
  if (command === "mcp-eval") {
    const ir = loadProjectApi(argv);
    const project = projectOf(argv);
    const wanted = arg("--mode", argv) ?? "both";
    if (wanted !== "tools" && wanted !== "search" && wanted !== "both") {
      process.stderr.write(`--mode must be tools, search or both, got ${wanted}\n`);
      process.exit(2);
    }
    const limitRaw = arg("--limit", argv);
    const tasksFile = arg("--tasks", argv);
    const tasks = tasksFile ? parseEvalTasks(JSON.parse(readFileSync(userFile(tasksFile), "utf8")), mcpEvalOperationIds(ir, mcpServerOf(project))) : undefined;
    const reports = [];
    for (const mode of wanted === "both" ? (["tools", "search"] as const) : ([wanted] as const)) {
      reports.push(await runMcpEval(ir, { mode, config: mcpServerOf(project), limit: limitRaw ? Number(limitRaw) : undefined, ...(tasks ? { tasks } : {}) }));
    }
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(reports, null, 2)}\n` : formatMcpEval(reports));
    // Set the status and return: process.exit() can drop the tail of a piped report.
    process.exitCode = reports.every((report) => report.passed === report.tasks.length) ? 0 : 1;
    return;
  }
  if (command === "mcp-bakeoff") {
    const harbor = await runMcpBakeoff({ out: arg("--out", argv) });
    const polar = await runPolarSliceBakeoff();
    process.stdout.write(formatMcpSession(harbor));
    process.stdout.write(formatMcpSession(polar, "Polar-slice code-mode MCP session"));
    process.exit(harbor.completed === harbor.tasks && polar.completed === polar.tasks ? 0 : 1);
  }
  if (command === "incident-rules") {
    const spec = resolve("examples/harbor/openapi.yaml");
    const ir = parseOpenApi("harbor", readFileSync(spec, "utf8"));
    const { verdicts } = scoreIncidentKit(ir);
    const mi = measureMi(verdicts);
    const written = writeIncidentReport(process.cwd(), ir);
    process.stdout.write(formatIncidentRules(verdicts, mi));
    process.stdout.write(`${written.path}\n`);
    return;
  }
  if (command === "dx-score") {
    if (argv.includes("--baseline")) {
      const result = writeDxBaseline(process.cwd());
      process.stdout.write(`dx-score baseline md=${result.md} me=${result.me}\n${result.path}\n`);
      return;
    }
    const dir = positionals(argv)[0];
    if (!dir) usage("dx-score");
    const report = scoreDirectory(resolve(dir), { house: argv.includes("--house") ? true : argv.includes("--no-house") ? false : undefined });
    process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatDxScore(report));
    return;
  }
  if (command === "ci-proof") {
    const result = await runCiProof(resolve(arg("--out", argv) ?? "experiments/ci"));
    process.stdout.write(`ci-proof: lie ${result.lie.findings.length} findings, pass ${result.pass.findings.length}\n`);
    process.exit(result.lie.findings.length > 0 && result.pass.findings.length === 0 ? 0 : 1);
  }
  if (command === "patrol") {
    const only = argsAll("--only", argv);
    const targets = only.length ? PATROL_TARGETS.filter((target) => only.includes(target.id)) : PATROL_TARGETS;
    const result = await runPatrol({
      out: arg("--out", argv),
      date: arg("--date", argv),
      targets,
      token: arg("--token", argv) ?? polarToken(),
    });
    process.stdout.write(formatPatrol(result.run, result.diff));
    return;
  }
  if (command === "types") {
    const file = positionals(argv)[0];
    const typeName = arg("--type", argv);
    const url = arg("--url", argv);
    if (!file || !typeName || !url) usage();
    if (!/^https?:\/\//i.test(url)) throw new Error("types --url must be http(s). GET only.");
    const types = parsePublishedTypes(readFileSync(resolve(file), "utf8"), file);
    const type = types.find((item) => item.name === typeName);
    if (!type) throw new Error(`type ${typeName} not found in ${file}`);
    const response = await fetch(url, { headers: { "user-agent": "lockstep/0.1" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const findings = compareTypeToWire(type, await response.json());
    process.stdout.write(formatTypeWire(type, findings));
    process.exit(findings.length ? 1 : 0);
  }
  if (command === "drift") {
    const report = await runDriftLab();
    process.stdout.write(`drift: ${report.mutations_detected}/${report.mutations_introduced} detected, ${report.mutations_missed} missed\n`);
    process.stdout.write(`${report.conclusion}\n`);
    return;
  }
  if (command === "live") {
    const results = await runLiveLab(process.cwd());
    for (const row of results) {
      process.stdout.write(`${row.id}: http=${row.http_ok} ts=${row.ts_ok} py=${row.py_ok} conformant=${row.conformant} ${row.detail}\n`);
    }
    return;
  }
  if (command === "propose") {
    const ir = loadProjectApi(argv);
    const limitRaw = arg("--limit", argv);
    const limit = limitRaw ? Number(limitRaw) : 20;
    const out = userOut(arg("--out", argv) ?? "scenarios/proposed.yaml");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, proposedYaml(ir, limit));
    const coverage = coverageOf(ir, proposeScenarios(ir, limit));
    process.stdout.write(`${formatCoverage(coverage)}\n`);
    process.stdout.write(`wrote ${out}\n`);
    if (coverage.needsHuman) process.stdout.write("Replace placeholder values before running those scenarios.\n");
    process.stdout.write("Review delete steps. Do not run them on a shared sandbox without a human.\n");
    return;
  }
  if (command === "serve") {
    const ir = loadProjectApi(argv);
    const portRaw = arg("--port", argv);
    const server = await startReferenceServer(ir, portRaw ? Number(portRaw) : 0);
    process.stdout.write(formatServeBanner(ir, server.url, server.token));
    await new Promise(() => {
      /* run until SIGINT */
    });
    return;
  }
  if (command === "adapt" && argv.includes("--restore")) {
    const project = projectOf(argv);
    const result = runRestore({ configPath: project?.path ?? resolve(invocationCwd(), "lockstep.yaml") });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exit(result.exitCode);
  }
  if (command === "adapt") {
    const pkg = positionals(argv)[0];
    if (!pkg && !arg("--from-dir", argv)) usage();
    if (pkg) refuseRemotePackage(pkg);
    const project = projectOf(argv);
    const specPath = arg("--spec", argv) ? specRef(arg("--spec", argv)!) : project?.spec;
    if (!specPath) missingSpec();
    const ir = loadOpenApi(specPath, {
      overlay: project?.overlay,
      graphqlName: arg("--spec", argv) ? undefined : project?.name,
    });
    // v2 maps by the routes the SDK sends. --exports has no source to read, so it keeps the
    // v1 name matcher, whose rows say so.
    if (!arg("--exports", argv)) {
      if (arg("--import", argv)) {
        process.stderr.write("--import is a v1 flag that only works with --exports. adapt imports the package's own entry; pass --ctor <Class> to choose the client class.\n");
        process.exit(2);
      }
      const fromDir = arg("--from-dir", argv);
      const outFlag = arg("--out", argv);
      const registryFlag = arg("--registry", argv);
      const result = await runAdapt({
        ir,
        positionals: positionals(argv),
        language: arg("--language", argv),
        ...(fromDir ? { fromDir: userFile(fromDir) } : {}),
        projectRoot: project ? dirname(project.path) : invocationCwd(),
        ...(project ? { configPath: project.path } : {}),
        ...(outFlag ? { out: userOut(outFlag) } : {}),
        ...(registryFlag ? { registry: userOut(registryFlag) } : {}),
        ...(arg("--sandbox", argv) ? { sandbox: userOut(arg("--sandbox", argv)!) } : {}),
        ...(arg("--class", argv) ? { className: arg("--class", argv)! } : {}),
        ...(arg("--ctor", argv) ? { exportName: arg("--ctor", argv)! } : {}),
        ...(arg("--pkg-version", argv) ? { versionFlag: arg("--pkg-version", argv)! } : {}),
        json: argv.includes("--json"),
      });
      process.stdout.write(result.stdout);
      process.stderr.write(result.stderr);
      process.exit(result.exitCode);
    }
    const language = guessLanguage(pkg!, arg("--language", argv));
    const className = arg("--class", argv) ?? `${ir.name.replace(/[^A-Za-z0-9]/g, "") || "Published"}Published`;
    const exportsPath = arg("--exports", argv);
    const fromDir = arg("--from-dir", argv);
    const surface = readAdaptSurface({
      pkg: pkg!,
      language,
      exportsFile: exportsPath ? userFile(exportsPath) : undefined,
      installDir: fromDir ? userFile(fromDir) : undefined,
      sandbox: arg("--sandbox", argv),
      importName: arg("--import", argv),
    });
    const result = adaptDraft({
      ir,
      pkg: pkg!,
      language,
      className,
      surface,
      importName: arg("--import", argv),
      ctor: arg("--ctor", argv),
      versionFlag: arg("--pkg-version", argv),
    });
    const out = userOut(arg("--out", argv) ?? (language === "py" ? "adapters/python.py" : "adapters/typescript.ts"));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, result.source);
    const judgment = judgeAdapt({
      pkg: pkg!,
      language,
      languageExplicit: Boolean(arg("--language", argv)),
      mapped: result.mappings.filter((row) => mappedTarget(row)).length,
      total: result.mappings.length,
    });
    // Zero mapped is no evidence. Recording it would make trust and audit report a 0% client.
    const registryFlag = arg("--registry", argv);
    if (judgment.exit !== EXIT.cannotJudge) upsertRegistry(registryFlag ? userOut(registryFlag) : defaultRegistryPath(), result.entry);
    process.stdout.write(formatAdapt(pkg!, result.mappings, out));
    if (!result.version) {
      process.stderr.write(
        `${pkg!}: could not read the installed version, so the mapping is stored unversioned. audit reports an unversioned mapping as unavailable. Pass --pkg-version <exact> to record it.\n`,
      );
    }
    process.exitCode = reportJudgment(judgment);
    return;
  }
  if (command === "init") {
    const cwd = process.cwd();
    const invoked = invocationCwd();
    const destRoot = isCompilerTree(cwd) && resolve(invoked) !== resolve(cwd) ? invoked : cwd;
    const result = initProject(resolve(destRoot, arg("--out", argv) ?? "lockstep.yaml"), { force: argv.includes("--force") });
    process.stdout.write(formatInit(result));
    return;
  }
  if (command === "audit") {
    if (argv.includes("--demo")) {
      const out = resolve(arg("--out", argv) ?? "lockstep-audit");
      const demo = await runHarborDemo(out);
      process.stdout.write(
        `Harbor demo: before ${demo.before.findings.length} findings, after ${demo.after.findings.length} findings\n`,
      );
      process.stdout.write(`Wrote ${resolve(out, "harbor-demo.html")}\n`);
      process.exit(demo.before.findings.length > 0 && demo.after.findings.length === 0 ? 0 : 1);
    }
    const project = projectOf(argv);
    const configPath = arg("--config", argv) ?? positionals(argv)[0] ?? project?.path;
    if (!configPath) {
      process.stderr.write("Need --config lockstep.yaml, or a lockstep.yaml in this directory.\n\n");
      usage();
    }
    const config = loadAuditConfig(resolve(configPath));
    if (isSpecUrl(config.spec)) {
      throw new CannotJudgeError({
        command: "audit",
        reason: "audit reads api.spec from a file, and api.spec is a URL",
        next: ["download the spec next to lockstep.yaml and set api.spec to that path, then: lockstep audit"],
      });
    }
    refuseStubSpec("audit", argv, config.spec, resolve(configPath));
    const auditToken = process.env[config.tokenEnv ?? "LOCKSTEP_TOKEN"] || arg("--token", argv);
    const result = await runAudit(config, {
      baseUrl: arg("--base-url", argv),
      token: auditToken,
      headers: parseHeaders(argv),
      out: resolve(arg("--out", argv) ?? "lockstep-audit"),
    });
    process.stdout.write(formatAuditHeadline(result));
    for (const finding of result.findings) {
      const confidence = finding.confidence === "high" ? "" : ` (confidence ${finding.confidence})`;
      process.stdout.write(`  ${finding.severity} ${finding.id} ${finding.cause}${confidence}\n`);
    }
    const waived = normalizationSummary(result);
    if (waived) process.stdout.write(`${waived}\n`);
    if (argv.includes("--explain")) process.stdout.write(`\n${renderExplain(result)}`);
    // --require-live (#86) asks for an audit that compared nothing to fail outright, exit 1
    // with its reason, where the #89 exit table would say cannot judge (exit 2).
    const nothing = argv.includes("--require-live") ? auditCheckedNothing(result, config) : undefined;
    if (nothing) {
      process.stderr.write(`${nothing}\n`);
      process.exit(EXIT.finding);
    }
    process.exit(reportJudgment(judgeAudit({
      result,
      clients: (config.clients?.length ?? 0) + (result.generated ? 2 : 0),
      harnessCouldNotDrive: harnessCouldNotDrive(result),
      scenariosPath: config.scenarios,
      tokenSet: Boolean(auditToken),
    })));
  }
  if (command === "demo-evolve") {
    const fixtures = packageRoot();
    const before = loadOpenApi(resolve(fixtures, "examples/harbor/openapi.yaml"));
    const after = loadOpenApi(resolve(fixtures, "examples/harbor/openapi-v2.yaml"));
    const generated = generateSurfaces(before, { sanitizeIds: true });
    const scenarios = loadScenarios(resolve(fixtures, "examples/harbor/scenarios/harbor.yaml")).scenarios;
    const report = await observeDiff(before, after, scenarios);
    process.stdout.write("UNDERSTAND\n");
    process.stdout.write(`${before.name} ${before.version}: ${before.source.operationCount} operations\n`);
    process.stdout.write("GENERATE\n");
    process.stdout.write(`  ${Object.keys(generated.files).filter((name) => !name.startsWith("skills/")).join("\n  ")}\n`);
    process.stdout.write(formatRegen(diffGenerated(before, after)));
    process.stdout.write("VERIFY\n");
    process.stdout.write("  Harbor published Python 0.1.0: 4 findings (see demo-harbor)\n");
    process.stdout.write("EVOLVE\n");
    process.stdout.write(formatImpact(report));
    process.exit(impactExitCode(report));
  }
  if (command === "demo-harbor") {
    const demo = await runHarborDemo(resolve(arg("--out", argv) ?? "lockstep-audit"));
    process.stdout.write(`BEFORE ${demo.before.findings.length} findings\n`);
    for (const finding of demo.before.findings) {
      process.stdout.write(`  ${finding.severity} ${finding.step}: ${finding.cause}\n`);
    }
    process.stdout.write(`AFTER ${demo.after.findings.length} findings\n`);
    if (demo.before.findings.length > 0 && demo.after.findings.length === 0) {
      process.stdout.write("published Python FAIL → PASS. suite is green.\n");
      return;
    }
    process.exit(1);
  }
  if (command === "bakeoff") {
    const rows = runBakeoff(process.cwd());
    const mcp = rows.filter((row) => row.mcp).length;
    process.stdout.write(`bakeoff: ${rows.length} tasks, MCP exposed ${mcp}. no LLM was run.\n`);
    return;
  }
  if (command === "polar-read") {
    const limitRaw = arg("--limit", argv);
    const matrix = argv.includes("--matrix") || Boolean(limitRaw);
    const asJson = argv.includes("--json");
    if (!matrix) {
      const { probe } = await firstSafePolarRead();
      process.stdout.write(asJson ? `${JSON.stringify(probe)}\n` : formatPolarProbe(probe));
      process.exit(probe.ok ? 0 : 1);
    }
    const limit = limitRaw ? Number(limitRaw) : 5;
    const result = await polarReadMatrix(Number.isFinite(limit) ? limit : 5);
    process.stdout.write(asJson ? `${JSON.stringify(result)}\n` : formatPolarMatrix(result));
    const failed = [...result.lists, ...result.retrieves].some((probe) => !probe.ok);
    process.exit(failed ? 1 : 0);
  }
  if (command === "polar-compare") {
    const limitRaw = arg("--limit", argv);
    const limit = limitRaw ? Number(limitRaw) : 5;
    const asJson = argv.includes("--json");
    if (argv.includes("--python")) {
      const result = await comparePolarPython(Number.isFinite(limit) ? limit : 5);
      process.stdout.write(
        asJson
          ? `${JSON.stringify({ package: result.package, python: result.python, matched: result.matched, compared: result.compared, specLagFields: result.specLagFields, rows: result.rows })}\n`
          : formatPolarPythonCompare(result),
      );
      process.exit(result.compared > 0 && result.matched === result.compared ? 0 : 1);
    }
    const result = await comparePolarOfficial(Number.isFinite(limit) ? limit : 5);
    process.stdout.write(asJson ? `${JSON.stringify({ package: result.package, matched: result.matched, compared: result.compared, rows: result.rows })}\n` : formatPolarOfficialCompare(result));
    process.exit(result.matched === result.compared ? 0 : 1);
  }
  if (command === "trust") {
    const project = projectOf(argv);
    refuseStub("trust", argv, project);
    const ir = loadOpenApi(specFrom(argv, project), {
      overlay: project?.overlay,
      webhookSignature: project?.webhookSignature,
      graphqlName: graphqlProjectName(argv, project),
    });
    const baseUrl = arg("--base-url", argv) ?? ir.baseUrl;
    const out = resolve(arg("--out", argv) ?? "lockstep-trust");
    const limitRaw = arg("--limit", argv);
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    const token = process.env.LOCKSTEP_TOKEN;
    const report = await runTrust(ir, {
      baseUrl,
      token,
      limit,
      registry: arg("--registry", argv),
      waiveOmissions: project?.overlay?.waiveOmissions,
      projectRoot: project ? dirname(project.path) : invocationCwd(),
    });
    writeTrustFolder(out, report, token);
    process.stdout.write(formatTrust(report));
    process.stdout.write(`Wrote ${out}\n`);
    // --fail-on-auth (#86): a GET the API refused with 401 or 403 fails the run, exit 1,
    // where the #89 exit table would call an all-refused run cannot judge (exit 2).
    const refused = argv.includes("--fail-on-auth") ? authRefusalFailure(report) : undefined;
    if (refused) {
      process.stderr.write(`${refused}\n`);
      process.exit(EXIT.finding);
    }
    process.exit(reportJudgment(judgeTrust(report, { baseUrl, tokenSet: Boolean(token) })));
  }
  if (command === "run") {
    if (!argv[0]) usage();
    return runSpec(argv[0]);
  }
  if (looksLikeSpec(command)) return runSpec(command);
  process.stderr.write(`unknown command ${command}\n\n`);
  usage();
}

function looksLikeSpec(value: string): boolean {
  return /^https?:\/\//.test(value) || /\.(ya?ml|json)$/.test(value);
}

async function runSpec(target: string): Promise<void> {
  if (target.startsWith("file:")) throw new Error("refusing file URLs");
  const source = isSpecUrl(target) ? target : resolve(target);
  if (isSpecUrl(target)) await sources.prefetch([target]);
  const text = sources.read(source);
  const ir = parseApiSource(source, text);
  const files = generateSurfaces(ir, { sanitizeIds: true, specText: text });
  const out = resolve("lockstep-out");
  writeGenerated(out, files.files);
  process.stdout.write(`Lockstep\n`);
  process.stdout.write(`API analyzed\n`);
  process.stdout.write(`${ir.source.operationCount} operations\n`);
  process.stdout.write(`${ir.resources.length} resources\n`);
  process.stdout.write(`${ir.auth} auth\n`);
  process.stdout.write(`\nGenerated:\n`);
  process.stdout.write(`  TypeScript SDK\n`);
  process.stdout.write(`  Python SDK\n`);
  process.stdout.write(`  Go SDK\n`);
  process.stdout.write(`  CLI\n`);
  process.stdout.write(`  MCP\n`);
  process.stdout.write(`  docs\n`);
  process.stdout.write(`  skills\n`);
  process.stdout.write(`\nwrote ${Object.keys(files.files).length} files to ${out}\n`);
}

// Exit 2 is "cannot judge": a thrown error is never a finding. See docs/cli.md.
main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exit(error instanceof CannotJudgeError ? error.exitCode : EXIT.cannotJudge);
});
