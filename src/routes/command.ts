// CLI entry points for `lockstep routes` and `lockstep fleet`. src/cli.ts only
// parses flags and calls these, so the commands stay testable without a process.
import type { LanguageId } from "../lang.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { join } from "node:path";
import { asVerb } from "../match/route.js";
import { proveAbsence } from "../read/claims/absence.js";
import { REFERENCE_COVERAGE_MIN, referenceCovers } from "../read/claims/claim.js";
import type { ReadResult } from "../read/index.js";
import { readSdkIsolated } from "../read/isolate.js";
import type { AnswerKey } from "../read/inputs.js";
import { toRouteExtraction } from "../read/legacy/routes-view.js";
import { isJudged, type SdkModel } from "../read/model.js";
import { referenceBasePaths, referenceFromConsensus, referenceFromDocs, referenceFromSpec, referenceOperations, type ReferenceModel } from "../read/reference.js";
import { loadSpecView, type SpecView } from "../read/spec-view.js";
import { extractDocs } from "./docs.js";
import { buildFleet, evidenceLocation, surfaceFromDocs, surfaceFromExtraction, type FleetReaderHooks, type FleetReport, type SurfaceInput } from "./fleet.js";
import { fetchRelease, fleetRegistryClient, type ReleaseInfo } from "./registry.js";
import { renderHtml, renderMarkdown } from "./render.js";
import { lastCommitDate } from "./extract.js";
import type { FetchLike } from "./registry.js";
import type { RuntimeContext } from "../runtime/context.js";
import { resolveSource, SourceError } from "./source.js";
import type { RouteExtraction } from "./types.js";

export interface CommandResult {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

const LANGUAGE_ALIASES: Record<string, LanguageId> = {
  ts: "ts", typescript: "ts", js: "js", javascript: "js", py: "python", python: "python", go: "go", golang: "go",
  php: "php", rb: "ruby", ruby: "ruby", java: "java", csharp: "csharp", cs: "csharp", "c#": "csharp",
};

export function parseLanguages(flag: string | undefined): LanguageId[] | undefined {
  if (!flag) return undefined;
  const out: LanguageId[] = [];
  for (const part of flag.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean)) {
    const language = LANGUAGE_ALIASES[part];
    if (!language) throw new SourceError(`--language ${part}: expected one of ts, js, py, go, php, rb, java, cs`);
    out.push(language);
    // TypeScript packages ship JavaScript and the reverse; asking for one reads both.
    if (language === "ts") out.push("js");
    if (language === "js") out.push("ts");
  }
  return [...new Set(out)];
}

export interface ReadSourceOptions {
  languages?: LanguageId[];
  label?: string;
  fetch?: FetchLike;
  /** Fetched sources go through its workspace (quota, caps, cache). */
  runtime?: RuntimeContext;
  kind?: SdkModel["kind"];
  deadlineMs?: number;
  /** Counts witnessed-but-unread sites against these operations (design 4.1); reading never depends on it otherwise. */
  reference?: ReferenceModel;
  /** Sibling SDK models a CLI or MCP source delegates to (lockstep read --sibling). */
  siblings?: readonly SdkModel[];
  /** TEMPORARY landing B lever (ReadOptions.legacy), passed to the reader as given. */
  legacy?: "off" | "dual";
  /** false: the rows of an answer key are not read (`routes` proves no absence; the model keeps the key's counts). */
  answerKeys?: boolean;
}

/** One source read once: the model, the routes view of it, and the rows of the answer key it ships (if any). */
export interface SourceRead {
  read: ReadResult;
  extraction: RouteExtraction;
  answerKeys: AnswerKey[];
}

/**
 * Resolve one source, read it once in a worker, and clean up anything that was fetched. `inspect` runs while
 * the files still exist (for evidence excerpts); its result is returned as `inspected`.
 */
export async function readSource<T = undefined>(source: string, options: ReadSourceOptions = {}, inspect?: (root: string, result: SourceRead) => T | Promise<T>): Promise<SourceRead & { inspected?: T }> {
  const resolved = await resolveSource(source, { ...(options.fetch ? { fetch: options.fetch } : {}), ...(options.runtime ? { runtime: options.runtime } : {}) });
  try {
    const reading = readSdkIsolated(resolved.root, {
      ...(options.label ? { label: options.label } : {}),
      ...(options.languages ? { languages: options.languages } : {}),
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
      ...(options.reference ? { reference: options.reference } : {}),
      ...(options.siblings?.length ? { siblings: options.siblings } : {}),
      ...(options.legacy ? { legacy: options.legacy } : {}),
    });
    // git runs here, in the caller, never inside the reader, and while the worker reads.
    const committed = lastCommitDate(resolve(resolved.root), options.runtime?.spawn);
    const read = await reading;
    const commit = await committed;
    const model = read.model;
    model.source = source;
    const extraction = toRouteExtraction(model);
    extraction.source = source;
    if (commit) extraction.lastCommit = commit;
    // A source that names its package (npm:x, pypi:x) is more reliable than a manifest inside it.
    if (resolved.package) {
      extraction.package = model.package = resolved.package;
      if (!options.label) extraction.label = model.label = resolved.package.name;
    } else if (resolved.kind === "github" && !extraction.package && !options.label) {
      // A fetched repo with no manifest is named after the repo, not the temp folder it was cloned into.
      extraction.label = model.label = /^github:[^/]+\/([^#]+)/.exec(source)?.[1] ?? extraction.label;
    }
    // The model keeps an answer key's counts; an absence proof needs its rows.
    // Loaded here, not at the top: the worker reads the source, and the main thread needs these only for a key.
    const { answerKeysOf, generatorOf } = model.answerKey && options.answerKeys !== false ? await import("../read/inputs.js") : { answerKeysOf: undefined, generatorOf: undefined };
    const answerKeys = answerKeysOf && generatorOf ? await answerKeysOf(resolved.root, await generatorOf(resolved.root)) : [];
    const result: SourceRead = { read, extraction, answerKeys };
    if (!inspect) return result;
    return { ...result, inspected: await inspect(resolved.root, result) };
  } finally {
    resolved.cleanup();
  }
}

/** Resolve one source, scan it, and clean up anything that was fetched. */
export async function routesFromSource(source: string, options: { languages?: LanguageId[]; label?: string; fetch?: FetchLike; runtime?: RuntimeContext } = {}): Promise<RouteExtraction> {
  return (await readSource(source, { ...options, answerKeys: false })).extraction;
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

export function formatRoutesText(extraction: RouteExtraction): string {
  const lines: string[] = [];
  lines.push(`${extraction.label} (${extraction.languages.join(", ") || "no supported language"}), ${extraction.filesScanned} file(s) read`);
  // The basis is the reader's judgment: "Judged: 412 of 430 sites read." or "Not judged (reason): ...".
  lines.push(`${extraction.callSites.length} call site(s), ${extraction.operations.length} operation(s), ${extraction.unparsed.length} unparsed. ${extraction.confidence.basis}`);
  const coverage = extraction.coverage;
  if (coverage.publicMethods > 0) {
    lines.push(`${coverage.reached} of ${coverage.publicMethods} public method(s) reach a call site or an unparsed site (${Math.round(coverage.ratio * 100)}%).`);
  }
  if (coverage.silentFiles.length) {
    const shown = coverage.silentFiles.slice(0, 8).join(", ");
    lines.push(`${coverage.silentFiles.length} file(s) declare public methods but hold no call site: ${shown}${coverage.silentFiles.length > 8 ? `, and ${coverage.silentFiles.length - 8} more` : ""}.`);
  }
  if (extraction.callSites.length) {
    // A reduce, not Math.max(...list): an SDK may have more call sites than a call can take arguments.
    const pathWidth = Math.min(48, extraction.callSites.reduce((width, site) => Math.max(width, site.path.length), 0));
    const methodWidth = Math.min(40, extraction.callSites.reduce((width, site) => Math.max(width, site.method.length), 0));
    lines.push("");
    lines.push(`${pad("VERB", 7)}${pad("PATH", pathWidth + 2)}${pad("SDK METHOD", methodWidth + 2)}WHERE`);
    for (const site of extraction.callSites) {
      const params = [site.query.length ? `query: ${site.query.join(", ")}` : "", site.body.length ? `body: ${site.body.join(", ")}` : ""].filter(Boolean).join("; ");
      lines.push(`${pad(site.verb, 7)}${pad(site.path, pathWidth + 2)}${pad(site.method, methodWidth + 2)}${site.file}:${site.line}${site.confidence === "high" ? "" : ` [${site.confidence}]`}${params ? `  (${params}${site.paramsOpen ? ", ..." : ""})` : ""}`);
    }
  }
  if (extraction.unparsed.length) {
    lines.push("");
    lines.push(`Unparsed call sites (${extraction.unparsed.length}). These look like HTTP calls but could not be read; they are not in the list above.`);
    for (const site of extraction.unparsed) lines.push(`  ${site.file}:${site.line}  ${site.callee || "(file)"}  ${site.reason}  ${site.snippet}`);
  }
  if (extraction.wrappers.length) {
    lines.push("");
    lines.push(`Transport wrappers recognized and not counted as call sites: ${extraction.wrappers.join(", ")}`);
  }
  for (const note of extraction.notes) lines.push(`note: ${note}`);
  return `${lines.join("\n")}\n`;
}

export interface RoutesArgs {
  source: string;
  json: boolean;
  out?: string;
  language?: string;
  fetch?: FetchLike;
  /** Fetched sources go through its workspace (quota, caps, cache). */
  runtime?: RuntimeContext;
}

export async function runRoutes(args: RoutesArgs): Promise<CommandResult> {
  let extraction: RouteExtraction;
  try {
    const languages = parseLanguages(args.language);
    extraction = await routesFromSource(args.source, { ...(languages ? { languages } : {}), ...(args.fetch ? { fetch: args.fetch } : {}), ...(args.runtime ? { runtime: args.runtime } : {}) });
  } catch (error) {
    if (error instanceof SourceError) return { exitCode: 2, stdout: "", stderr: `lockstep routes: ${error.message}\n` };
    throw error;
  }
  const json = `${JSON.stringify(extraction, null, 2)}\n`;
  let stderr = "";
  if (args.out) {
    const target = resolve(args.out);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, json);
    stderr += `wrote ${args.out}\n`;
  }
  const stdout = args.json ? json : formatRoutesText(extraction);
  if (extraction.callSites.length === 0) {
    const reason = extraction.confidence.basis.startsWith("Not judged") ? ` ${extraction.confidence.basis}` : "";
    stderr += `lockstep routes: no HTTP call sites were found in ${args.source}. Cannot judge this source.${reason}\n`;
    return { exitCode: 2, stdout, stderr };
  }
  return { exitCode: 0, stdout, stderr };
}



// ---------------------------------------------------------------- fleet


export interface FleetArgs {
  /** SDK sources, each optionally written label=source. */
  sources: string[];
  json: boolean;
  /** Output folder for fleet.json, fleet.md and fleet.html. */
  out?: string;
  docs?: string;
  spec?: string;
  title?: string;
  staleDays?: string;
  /** False skips the registry lookups (offline runs). */
  registry: boolean;
  fetch?: FetchLike;
  /** Fetched sources go through its workspace (quota, caps, cache). */
  runtime?: RuntimeContext;
  now?: Date;
  /**
   * Judge each source by the reader's own judgment, report an absence only with a proof, and drop
   * undocumented findings when the reference is too thin (design section 6). The CLI sets it; without it
   * buildFleet keeps its older rules (confidence level and the fleet median).
   */
  reader?: boolean;
}

function splitLabel(source: string): { label?: string; source: string } {
  const match = /^([A-Za-z0-9 ._-]+)=(.+)$/.exec(source);
  // npm:pkg and C:\path contain no "=", so a leading name= is unambiguous.
  return match ? { label: match[1]!.trim(), source: match[2]! } : { source };
}

function specViewOf(specPath: string): SpecView {
  const file = resolve(specPath);
  if (!existsSync(file)) throw new SourceError(`--spec ${specPath} does not exist`);
  return loadSpecView([file]);
}

function specSurface(specPath: string, view: SpecView = specViewOf(specPath)): SurfaceInput {
  return {
    id: "spec",
    kind: "spec",
    label: "spec",
    source: specPath,
    // matchPath is the spec's x-path when it carries one: the path the SDKs really call.
    routes: view.operations.map((operation) => ({ verb: operation.method, path: operation.matchPath, query: operation.queryParams, body: [], paramsKnown: false, file: specPath, line: 0, where: operation.operationId })),
  };
}

/**
 * The three hooks of design section 6, built from the models: judged is the reader's judgment, absent is
 * the four-part proof of section 4.3 on the fleet's shape, referenceCovers is the coverage rule of 4.4.
 */
export function readerHooks(reads: ReadonlyMap<string, SourceRead>, reference: ReferenceModel | undefined): FleetReaderHooks {
  const basePaths = reference ? referenceBasePaths(reference) : [];
  const others = reference ? referenceOperations(reference) : undefined;
  const judgedModels = [...reads.values()].map((entry) => entry.read.model);
  const covers = reference ? referenceCovers(reference, judgedModels) : true;
  return {
    judged(surfaceId) {
      const abstain = reads.get(surfaceId)?.read.model.abstain;
      return abstain ? { judged: false, reason: `${abstain.detail} (${abstain.code})` } : { judged: true };
    },
    absent(surfaceId, shape) {
      const entry = reads.get(surfaceId);
      const [verb, path] = shape.split(" ");
      const method = asVerb(verb);
      if (!entry || !method || !path) return "unproven";
      const proof = proveAbsence(entry.read, { method, path }, { basePaths, ...(others ? { others } : {}), answerKeys: entry.answerKeys });
      return proof.proven ? "proven" : "unproven";
    },
    referenceCovers: () => covers,
  };
}

/** The first words of the report note that names a consensus reference; the text output prints that note. */
export const CONSENSUS_NOTE = "Consensus reference:";

/** "Consensus reference: 12 operation(s) sent by at least 2 of the 3 judged SDKs (node, python, go) or listed in one SDK's answer key." */
export function consensusLine(reference: ReferenceModel): string {
  if (reference.kind !== "sdk-consensus") return "";
  return `${CONSENSUS_NOTE} ${reference.operations.length} operation(s) sent by at least ${reference.quorum} of the ${reference.members.length} judged SDKs (${reference.members.join(", ")}) or listed in one SDK's answer key; absences are proved against it.`;
}

export async function fleetReport(args: FleetArgs): Promise<{ report: FleetReport; extractions: RouteExtraction[] }> {
  const notes: string[] = [];
  const inputs: SurfaceInput[] = [];
  const extractions: RouteExtraction[] = [];
  const seenIds = new Set<string>();
  // With the reader, a spec or docs reference is known before reading: it counts the sites a literal names and no fact reads.
  const view = args.reader && args.spec ? specViewOf(args.spec) : undefined;
  const docs = args.reader && args.docs ? await extractDocs(args.docs, args.fetch) : undefined;
  const given = view ? referenceFromSpec(view) : docs ? referenceFromDocs(docs) : undefined;
  let reference = given;
  const registryClient = args.fetch ? undefined : fleetRegistryClient(args.runtime);
  const scanned = await Promise.all(
    args.sources.map(async (raw) => {
      const { label, source } = splitLabel(raw);
      const read = await readSource(source, { ...(label ? { label } : {}), ...(args.fetch ? { fetch: args.fetch } : {}), ...(args.runtime ? { runtime: args.runtime } : {}), ...(given ? { reference: given } : {}) });
      const extraction = read.extraction;
      let release: ReleaseInfo | undefined;
      if (args.registry && extraction.package) release = await fetchRelease(extraction.package, args.fetch, registryClient);
      return { extraction, release, read };
    }),
  );
  const reads = new Map<string, SourceRead>();
  // Two SDKs with the same package name (jotform on npm and on PyPI) need distinct labels: every
  // colliding label gets its language, and the source when the language does not tell them apart.
  for (const label of distinctLabels(scanned.map((entry) => entry.extraction))) {
    const entry = scanned[label.index]!;
    // The model carries the same label, so a consensus names its members the way the report names its surfaces.
    entry.extraction.label = entry.read.read.model.label = label.label;
  }
  for (const { extraction, release, read } of scanned) {
    let id = `sdk:${extraction.label}`;
    for (let suffix = 2; seenIds.has(id); suffix += 1) id = `sdk:${extraction.label}#${suffix}`;
    seenIds.add(id);
    reads.set(id, read);
    extractions.push(extraction);
    inputs.push(surfaceFromExtraction(id, extraction, release));
    for (const note of extraction.notes) if (!notes.includes(note)) notes.push(note);
    if (extraction.unparsed.length) notes.push(`${extraction.label}: ${extraction.unparsed.length} call site(s) could not be read and are not in the matrix. Run lockstep routes ${extraction.source} to list them.`);
    if (!extraction.package) notes.push(`${extraction.label}: no package manifest was found, so there is no registry version or release date for it.`);
  }
  if (args.docs) {
    const extracted = docs ?? (await extractDocs(args.docs, args.fetch));
    inputs.push(surfaceFromDocs(extracted));
    notes.push(...extracted.notes);
    if (extracted.endpoints.length === 0) notes.push(`No endpoints could be read from ${args.docs}. Docs are read from "VERB /path" text and curl samples only.`);
  }
  if (args.spec) inputs.push(specSurface(args.spec, view));
  // Design 5.3 step 3.3: with no spec and no docs, what two or more judged SDKs agree on is the reference the
  // reader's hooks use (absence proofs and the coverage rule). The matrix itself still compares by majority.
  if (args.reader && !args.spec && !args.docs) {
    const judged = [...reads.values()].map((entry) => entry.read.model).filter(isJudged);
    if (judged.length >= 2) {
      reference = referenceFromConsensus(judged);
      notes.push(consensusLine(reference));
    }
  }
  const reader = args.reader ? readerHooks(reads, reference) : undefined;
  if (reader && reference && !reader.referenceCovers()) {
    const what = reference.kind === "sdk-consensus" ? "The consensus holds" : "The docs list";
    notes.push(`${what} ${referenceOperations(reference).length} operation(s), under ${Math.round(REFERENCE_COVERAGE_MIN * 100)}% of the distinct requests the judged SDKs send, so no route is called undocumented or SDK-only.`);
  }
  if (!args.registry) notes.push("Registry lookups were skipped (--no-registry), so release dates and release lag are not reported.");
  notes.push("Which side of a disagreement is right is not decided here: that takes one live request per finding. The report shows where the surfaces differ and where to look.");
  const staleDays = args.staleDays !== undefined ? Number(args.staleDays) : undefined;
  if (staleDays !== undefined && (!Number.isFinite(staleDays) || staleDays <= 0)) throw new SourceError("--stale-days must be a positive number");
  const report = buildFleet(inputs, { ...(args.title ? { title: args.title } : {}), ...(args.now ? { now: args.now } : {}), ...(staleDays ? { staleDays } : {}), notes, ...(reader ? { reader } : {}) });
  return { report, extractions };
}

/** Labels that differ: a colliding label gets its languages, then its source if they still collide. */
export function distinctLabels(extractions: Pick<RouteExtraction, "label" | "languages" | "source">[]): { index: number; label: string }[] {
  const count = (labels: string[], label: string): number => labels.filter((entry) => entry === label).length;
  const base = extractions.map((extraction) => extraction.label);
  const withLanguage = extractions.map((extraction, index) =>
    count(base, extraction.label) > 1 && extraction.languages.length ? `${extraction.label} (${extraction.languages.join(", ")})` : base[index]!,
  );
  return extractions.map((extraction, index) => ({
    index,
    label: count(withLanguage, withLanguage[index]!) > 1 ? `${extraction.label} (${extraction.source})` : withLanguage[index]!,
  }));
}

export function formatFleetText(report: FleetReport): string {
  const lines: string[] = [];
  lines.push(`${report.title}: ${report.summary.verdict === "drift" ? "DRIFT" : report.summary.verdict === "no-drift" ? "no drift" : "cannot judge"}. ${report.summary.reason}`);
  lines.push(`${report.summary.operations} operations, ${report.summary.inEverySurface} in every surface. Reference: ${report.reference}.`);
  const consensus = report.notes.find((note) => note.startsWith(CONSENSUS_NOTE));
  if (consensus) lines.push(consensus);
  lines.push("");
  const width = Math.max(...report.surfaces.map((surface) => surface.label.length), 7);
  lines.push(`${pad("SURFACE", width + 2)}${pad("OPS", 6)}${pad("READ", 12)}${pad("RELEASE", 44)}${pad("LAG", 8)}LAST COMMIT`);
  for (const surface of report.surfaces) {
    const release = surface.release?.status === "ok" ? `${surface.release.latestVersion} ${surface.release.registry} ${(surface.release.releasedAt ?? "").slice(0, 10)}` : surface.kind === "sdk" ? (surface.release ? `not on ${surface.release.registry}` : "unknown") : "";
    const read = surface.judged ? surface.confidence?.level ?? "" : "not judged";
    lines.push(`${pad(surface.label, width + 2)}${pad(String(surface.operations), 6)}${pad(read, 12)}${pad(release.slice(0, 42), 44)}${pad(surface.releaseLagDays !== undefined ? `${surface.releaseLagDays}d` : "", 8)}${(surface.lastCommit ?? "").slice(0, 10)}`);
  }
  if (report.findings.length) {
    lines.push("");
    lines.push(`Findings (${report.findings.length}), most important first:`);
    const labels = new Map(report.surfaces.map((surface) => [surface.id, surface.label]));
    for (const finding of report.findings.slice(0, 25)) {
      lines.push(`  ${finding.id} [${finding.severity}] ${finding.title}`);
      for (const evidence of finding.evidence.slice(0, 3)) lines.push(`      ${labels.get(evidence.surface) ?? evidence.surface}: ${evidenceLocation(evidence)}`);
    }
    if (report.findings.length > 25) lines.push(`  and ${report.findings.length - 25} more in the report files`);
  }
  return `${lines.join("\n")}\n`;
}

export async function runFleet(args: FleetArgs): Promise<CommandResult> {
  let report: FleetReport;
  try {
    ({ report } = await fleetReport(args));
  } catch (error) {
    if (error instanceof SourceError) return { exitCode: 2, stdout: "", stderr: `lockstep fleet: ${error.message}\n` };
    const message = error instanceof Error ? error.message : String(error);
    return { exitCode: 2, stdout: "", stderr: `lockstep fleet: ${message}\n` };
  }
  let stderr = "";
  const outDir = resolve(args.out ?? "lockstep-fleet");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "fleet.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(outDir, "fleet.md"), renderMarkdown(report));
  writeFileSync(join(outDir, "fleet.html"), renderHtml(report));
  stderr += `wrote ${join(args.out ?? "lockstep-fleet", "fleet.json")}, fleet.md and fleet.html\n`;
  const stdout = args.json ? `${JSON.stringify(report, null, 2)}\n` : formatFleetText(report);
  const exitCode = report.summary.verdict === "no-drift" ? 0 : report.summary.verdict === "drift" ? 1 : 2;
  return { exitCode, stdout, stderr };
}

