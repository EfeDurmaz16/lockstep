// Spec, project, stub and judgment helpers shared by the commands, moved unchanged from src/cli.ts.
//
// Two values live for one CLI run, as they did in cli.ts: `sources` (spec text by path, and the
// URLs dispatch prefetched) and the remote $ref documents `--fetch-refs` read. One process runs one
// command, so module state is the run's state.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { McpMode } from "../kit/options.js";
import type { LoadedViews } from "../kit/generate.js";
import { inputsOf, projectLoadOptions, resolveInputs, type GenerationInputs, type Invocation } from "../kit/inputs.js";
import { graphOfView, legacyApi, type LegacyMode } from "../graph/legacy.js";
import { legacyViewMode } from "../legacy-emit/modes.js";
import { writeGraph } from "../graph/serialize.js";
import type { ApiGraph } from "../graph/types.js";
import { parseSpecText, type Digest } from "../source/document.js";
import { isGraphqlSource } from "../graphql.js";
import type { ApiIR, WebhookSignature } from "../ir.js";
import type { McpServerConfig } from "../mcp-server.js";
import type { SpecOverlay } from "../overlay.js";
import { invocationCwd, parseMcpMode, resolveInvocationOut, resolveProject, resolveUserPath, type ProjectConfig } from "../project.js";
import { fetchRemoteRefs } from "../remote-refs.js";
import { assertReadableSpec } from "../spec-format.js";
import { ALLOW_PRIVATE_SPEC_URL_FLAG, isSpecUrl, SpecSources, specUrlArgs, usesProjectSpec } from "../spec-source.js";
import { ALLOW_STUB_FLAG, assertNotStub, detectStub, stubWarning } from "../stub.js";
import { formatCannotJudge, type Judgment } from "../exit-policy.js";
import { strictTypeErrors } from "../typecheck.js";
import { arg, positionals, usage } from "./flags.js";

export function projectOf(argv: string[]): ProjectConfig | undefined {
  return resolveProject(process.cwd(), invocationCwd(), arg("--config", argv));
}

export function missingSpec(): never {
  process.stderr.write("Need an OpenAPI file or GraphQL SDL, or api.spec in lockstep.yaml.\n\n");
  usage();
}

/** Spec text by path or by a URL that dispatch prefetched. */
export const sources = new SpecSources();

/** A spec argument: a URL stays a URL, a path resolves from where the user typed it. */
export function specRef(file: string): string {
  return isSpecUrl(file) ? file : resolveUserPath(file, process.cwd(), invocationCwd());
}

export function specFrom(argv: string[], project?: ProjectConfig): string {
  const file = positionals(argv)[0];
  if (file) return specRef(file);
  if (project?.spec) return project.spec;
  missingSpec();
}

/** A generated GraphQL project preserves the API name because SDL has no title.
 *  An explicit spec path names itself and must not inherit an unrelated cwd project. */
export function graphqlProjectName(argv: string[], project?: ProjectConfig): string | undefined {
  return positionals(argv)[0] ? undefined : project?.name;
}

/** Remote `$ref` documents read once by `--fetch-refs`, before any command parses. Unset means parsing stays offline. */
let fetchedRemote: { docs: Record<string, unknown>; redirects: Record<string, string> } | undefined;

/** The remote documents `--fetch-refs` read, in the shape loadApi and loadRawSpec take. */
export function remoteRefOptions(): { remoteDocs: Record<string, unknown>; remoteRedirects: Record<string, string> } | undefined {
  return fetchedRemote ? { remoteDocs: fetchedRemote.docs, remoteRedirects: fetchedRemote.redirects } : undefined;
}

/**
 * How a command loads its spec. `mode` overrides the legacy view the modes table picks: a command that only
 * counts and lists (inspect, analyze to graph.ndjson) takes the by-reference view, which builds no copy per use.
 */
export interface SourceLoadOptions {
  overlay?: SpecOverlay;
  webhookSignature?: WebhookSignature;
  graphqlName?: string;
  readOwnerHints?: boolean;
  mode?: LegacyMode;
}

export function parseApiSource(
  path: string,
  text: string,
  options?: SourceLoadOptions,
): ApiIR {
  // Name a Postman, HAR, protobuf, HTML ... input before the parser misreads it.
  const sniff = assertReadableSpec(path, text, { contentType: sources.contentType(path) });
  try {
    // One reader for both dialects, so every view the commands hold has a graph behind it. GraphQL SDL enters
    // the graph through parseGraphql and graphFromLegacyIr (design-pr3 G4.2) and keeps its by-reference
    // view; OpenAPI and Swagger 2 get the view the modes table picks.
    const graphql = isGraphqlSource(path) || sniff.format === "graphql-sdl";
    return legacyApi(path, graphql
      ? { text, ...(options?.graphqlName ? { graphqlName: options.graphqlName } : {}) }
      : {
        text,
        overlay: options?.overlay,
        webhookSignature: options?.webhookSignature,
        ...(options?.readOwnerHints !== undefined ? { readOwnerHints: options.readOwnerHints } : {}),
        mode: options?.mode ?? legacyViewMode(),
        ...remoteRefOptions(),
      });
  } catch (error) {
    // A fetched body of no known format: never echo it (it may be an internal page).
    if (isSpecUrl(path) && sniff.format === "unknown") throw sources.describeUnparsed(path, sniff.label, error);
    throw error;
  }
}

export async function fetchRemoteDocsFor(argv: string[]): Promise<void> {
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
      doc = parseSpecText(text);
    } catch {
      continue;
    }
    const result = await fetchRemoteRefs(doc, { refs: project?.overlay?.refs });
    Object.assign(fetchedRemote.docs, result.docs);
    Object.assign(fetchedRemote.redirects, result.redirects);
    for (const failure of result.failures) process.stderr.write(`remote $ref ${failure.url}: ${failure.reason}\n`);
  }
}

export function loadOpenApi(path: string, options?: SourceLoadOptions): ApiIR {
  return parseApiSource(path, sources.read(path), options);
}

/** graph.ndjson at `path`, one line at a time: the largest string written is one record. */
export function writeGraphFile(path: string, graph: ApiGraph): Digest {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "w");
  try {
    return writeGraph(graph, { write: (line) => void writeSync(fd, line) });
  } finally {
    closeSync(fd);
  }
}

/** The project's spec as its load options read it (overlay, webhook signature, `hints:`), in the view `mode` names. */
export function loadProjectApi(argv: string[], options: Pick<SourceLoadOptions, "mode"> = {}): ApiIR {
  const project = projectOf(argv);
  return loadOpenApi(specFrom(argv, project), {
    ...projectLoadOptions(project),
    graphqlName: graphqlProjectName(argv, project),
    ...options,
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
export function refuseStub(command: string, argv: string[], project?: ProjectConfig): { stub: boolean } {
  const input = stubInput(argv, project);
  return input ? assertNotStub(command, input, argv.includes(ALLOW_STUB_FLAG), invocationCwd()) : { stub: false };
}

export function refuseStubSpec(command: string, argv: string[], specPath: string, configPath: string): void {
  let specText: string | undefined;
  try {
    specText = sources.read(specPath);
  } catch {
    specText = undefined;
  }
  assertNotStub(command, { specPath, specText, project: { path: configPath, spec: specPath } }, argv.includes(ALLOW_STUB_FLAG), invocationCwd());
}

/** inspect and generate still run on the placeholder, but say so. */
export function warnIfStub(argv: string[]): void {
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
export function reportJudgment(judgment: Judgment): number {
  if (judgment.cannotJudge) process.stderr.write(formatCannotJudge(judgment.cannotJudge));
  return judgment.exit;
}

export function userFile(file: string): string {
  return resolveUserPath(file, process.cwd(), invocationCwd());
}

export function userOut(file: string): string {
  return resolveInvocationOut(file, process.cwd(), invocationCwd());
}

/** `--mcp` beats the project file, the way `--out` beats `generate.out`. */
export function mcpModeOf(argv: string[], project?: ProjectConfig): McpMode {
  const flag = arg("--mcp", argv);
  return flag ? parseMcpMode(flag) : (project?.mcpMode ?? "code");
}

/** The project's `mcp:` block, with `api.tokenEnv` as the credential name unless the block sets one. */
export function mcpServerOf(project?: ProjectConfig): McpServerConfig | undefined {
  if (!project) return undefined;
  return { ...project.mcp, tokenEnv: project.mcp?.tokenEnv ?? project.tokenEnv };
}

export function generateOutOf(argv: string[], project?: ProjectConfig): string {
  const outFlag = arg("--out", argv);
  return outFlag ? userOut(outFlag) : (project?.generateOut ?? userOut("generated"));
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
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

export function reportKitCompile(out: string): void {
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

/** The summary `stats` and `analyze` print: name, version, counts and auth. */
export function stats(file: string, overlay?: SpecOverlay): void {
  const text = sources.read(file);
  const ir = file.endsWith(".json") && text.includes("\"resources\"")
    ? JSON.parse(text) as ApiIR
    : legacyApi(file, { text, overlay });
  printStats(ir);
}

/** The `stats` summary of an IR already in hand. */
export function printStats(ir: ApiIR): void {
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

/** Fetch every spec URL the command will read, so the synchronous loaders can. */
export async function prefetchSpecs(command: string, argv: string[]): Promise<void> {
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

export function printProjectHint(project?: ProjectConfig): void {
  if (project) {
    process.stdout.write(`\nUsing ${project.path}\n`);
    if (project.name) process.stdout.write(`  ${project.name}\n`);
    if (project.spec) process.stdout.write(`  spec ${project.spec}\n`);
    return;
  }
  process.stdout.write("\nNo lockstep.yaml here. Run lockstep init.\n");
}

export function looksLikeSpec(value: string): boolean {
  return /^https?:\/\//.test(value) || /\.(ya?ml|json)$/.test(value);
}

/** `lockstep <spec>` and `lockstep run <spec>`: generate a kit into lockstep-out. */
export async function runSpec(target: string): Promise<void> {
  if (target.startsWith("file:")) throw new Error("refusing file URLs");
  const source = isSpecUrl(target) ? target : resolve(target);
  if (isSpecUrl(target)) await sources.prefetch([target]);
  const text = sources.read(source);
  const ir = parseApiSource(source, text);
  const out = resolve("lockstep-out");
  // No project file is read: `lockstep <spec>` names everything it generates from.
  const inputs = resolveInputs(out, { cwd: process.cwd(), invoked: invocationCwd(), project: null, specOverride: source, specText: text });
  // Loaded here, not at the top: every command imports this file, and only generation needs the emitters.
  const { generateKit, kitFiles, writeKit } = await import("../kit/generate.js");
  const kit = generateKit(graphOfView(ir), inputs, { view: ir });
  const files = kitFiles(kit);
  writeKit(kit, out);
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
  process.stdout.write(`\nwrote ${Object.keys(files).length} files to ${out}\n`);
}

/** A command's generation: the inputs resolveInputs builds for the kit at `out`, and the views of the spec and of `--previous`. */
export interface CommandGeneration {
  readonly inputs: GenerationInputs;
  readonly view: ApiIR;
  readonly loaded: LoadedViews;
}

/**
 * The generation of a command that builds a kit (generate, polish, upgrade, surface-manifest): the project the CLI
 * resolved, the spec it named, the flags that change bytes, and the kit at `out` (its lock, release state, action
 * pin and project file), all through resolveInputs. The spec is read once, by the caller.
 */
export function commandGeneration(
  argv: string[],
  project: ProjectConfig | undefined,
  out: string | undefined,
  file: string,
  specText: string,
  extra: Partial<Invocation> = {},
  mode?: LegacyMode,
): CommandGeneration {
  // The project's load options (`hints:` included), so the graph generation reads is the one its planner names.
  // `mode`: a command that reads only the graph behind the view (names) takes the by-reference view.
  const parseOptions = { ...projectLoadOptions(project), graphqlName: graphqlProjectName(argv, project), ...(mode ? { mode } : {}) };
  const view = parseApiSource(file, specText, parseOptions);
  const invocation: Invocation = {
    cwd: process.cwd(),
    invoked: invocationCwd(),
    project: project ?? null,
    // A spec named on the command line names itself; without one the project's spec is the input.
    ...(positionals(argv)[0] ? { specOverride: file } : {}),
    specText,
    mcpMode: mcpModeOf(argv, project),
    sanitizeIds: !argv.includes("--no-sanitize"),
    ...extra,
  };
  // No kit folder (`out` undefined): the inputs of a kit with no lock, release state or project file of its own.
  const inputs = out === undefined ? inputsOf({}, invocation) : resolveInputs(out, invocation);
  const previous = inputs.previousSpec ? parseApiSource(inputs.previousSpec.input, inputs.previousSpec.text, parseOptions) : undefined;
  return { inputs, view, loaded: { view, ...(previous ? { previous } : {}) } };
}
