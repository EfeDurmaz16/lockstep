// How a command finds and reads its spec: the project file, the spec argument, the format sniff, the legacy
// view or the graph alone, and the stub notice. Moved unchanged from src/commands/shared.ts, which exports
// all of it again. It is its own module so that a command which only reads a spec (inspect, names) does not
// load what shared.ts needs for generation: the planner, the lock, the emitters' inputs and the typecheck.
//
// Two values live for one CLI run, as they did in cli.ts: `sources` (spec text by path, and the
// URLs dispatch prefetched) and the remote $ref documents `--fetch-refs` read. One process runs one
// command, so module state is the run's state.
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { legacyApi, loadedGraph, type LegacyApiOptions, type LegacyMode, type LoadedGraph } from "../graph/legacy.js";
import { legacyViewMode } from "../legacy-emit/modes.js";
import { parseSpecText } from "../source/document.js";
import { isGraphqlSource } from "../graphql.js";
import type { ApiIR, WebhookSignature } from "../ir.js";
import type { SpecOverlay } from "../overlay.js";
import { invocationCwd, projectLoadOptions, resolveProject, resolveUserPath, type ProjectConfig } from "../project.js";
import { readableSpec } from "../spec-format.js";
import { ALLOW_PRIVATE_SPEC_URL_FLAG, isSpecUrl, SpecSources, specUrlArgs, usesProjectSpec } from "../spec-source.js";
import { ALLOW_STUB_FLAG, assertNotStub, detectStub, stubWarning } from "../stub.js";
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
  return readSource(path, text, options, legacyApi);
}

/** parseApiSource up to the legacy view: the graph and its document, for a command that reads no view. */
export function parseGraphSource(path: string, text: string, options?: SourceLoadOptions): LoadedGraph {
  return readSource(path, text, options, loadedGraph);
}

function readSource<T>(path: string, text: string, options: SourceLoadOptions | undefined, read: (path: string, options: LegacyApiOptions) => T): T {
  // Name a Postman, HAR, protobuf, HTML ... input before the parser misreads it.
  const { sniff, json } = readableSpec(path, text, { contentType: sources.contentType(path) });
  try {
    // One reader for both dialects, so every view the commands hold has a graph behind it. GraphQL SDL enters
    // the graph through parseGraphql and graphFromLegacyIr (design-pr3 G4.2) and keeps its by-reference
    // view; OpenAPI and Swagger 2 get the view the modes table picks.
    const graphql = isGraphqlSource(path) || sniff.format === "graphql-sdl";
    return read(path, graphql
      ? { text, ...(options?.graphqlName ? { graphqlName: options.graphqlName } : {}) }
      : {
        text,
        // The sniff read JSON text whole to name it; the loader takes that value instead of parsing again.
        ...(json !== undefined ? { parsed: json } : {}),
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
    // Loaded here: only --fetch-refs reads the network, and the module brings node:dns and node:net with it.
    const { fetchRemoteRefs } = await import("../remote-refs.js");
    const result = await fetchRemoteRefs(doc, { refs: project?.overlay?.refs });
    Object.assign(fetchedRemote.docs, result.docs);
    Object.assign(fetchedRemote.redirects, result.redirects);
    for (const failure of result.failures) process.stderr.write(`remote $ref ${failure.url}: ${failure.reason}\n`);
  }
}

export function loadOpenApi(path: string, options?: SourceLoadOptions): ApiIR {
  return parseApiSource(path, readSpec(path), options);
}

/**
 * The text of the spec file a loader last read, with the size and modification time it had. The stub notice
 * at the end of the same run asks for the same file; it is handed this text while the file still has that
 * size and time, instead of a second read of a file that can be megabytes.
 */
let lastRead: { path: string; text: string; size: number; mtimeMs: number } | undefined;

function readSpec(path: string): string {
  const text = sources.read(path);
  lastRead = undefined;
  if (!isSpecUrl(path)) {
    const { size, mtimeMs } = statSync(path);
    lastRead = { path, text, size, mtimeMs };
  }
  return text;
}

/** sources.read, or the text a loader read from the same unchanged file. */
function readSpecAgain(path: string): string {
  if (lastRead?.path === path) {
    const now = statSync(path, { throwIfNoEntry: false });
    if (now && now.size === lastRead.size && now.mtimeMs === lastRead.mtimeMs) return lastRead.text;
  }
  return sources.read(path);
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

/** loadProjectApi up to the legacy view: the project's spec as a graph and its document. */
export function loadProjectGraph(argv: string[]): LoadedGraph {
  const project = projectOf(argv);
  const spec = specFrom(argv, project);
  return parseGraphSource(spec, readSpec(spec), { ...projectLoadOptions(project), graphqlName: graphqlProjectName(argv, project) });
}

/** The spec a command would judge, and its text when readable. Never throws. */
function stubInput(argv: string[], project?: ProjectConfig): { specPath: string; specText?: string; project?: { path: string; spec?: string } } | undefined {
  const file = positionals(argv)[0];
  const specPath = file ? specRef(file) : project?.spec;
  if (!specPath) return undefined;
  let specText: string | undefined;
  try {
    specText = readSpecAgain(specPath);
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

export function looksLikeSpec(value: string): boolean {
  return /^https?:\/\//.test(value) || /\.(ya?ml|json)$/.test(value);
}
