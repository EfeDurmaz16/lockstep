// CLI entry points for `lockstep routes` and `lockstep fleet`. src/cli.ts only
// parses flags and calls these, so the commands stay testable without a process.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { join } from "node:path";
import { legacyApi } from "../graph/legacy.js";
import { extractDocs } from "./docs.js";
import { buildFleet, evidenceLocation, surfaceFromDocs, surfaceFromExtraction, type FleetReport, type SurfaceInput } from "./fleet.js";
import { fetchRelease, fleetRegistryClient, type ReleaseInfo } from "./registry.js";
import { renderHtml, renderMarkdown } from "./render.js";
import { asVerb } from "../match/route.js";
import { extractRoutes } from "./extract.js";
import type { FetchLike } from "./registry.js";
import type { RuntimeContext } from "../runtime/context.js";
import { resolveSource, SourceError } from "./source.js";
import type { RouteExtraction, RouteLanguage } from "./types.js";

export interface CommandResult {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

const LANGUAGE_ALIASES: Record<string, RouteLanguage> = {
  ts: "ts", typescript: "ts", js: "js", javascript: "js", py: "python", python: "python", go: "go", golang: "go",
  php: "php", rb: "ruby", ruby: "ruby", java: "java",
};

export function parseLanguages(flag: string | undefined): RouteLanguage[] | undefined {
  if (!flag) return undefined;
  const out: RouteLanguage[] = [];
  for (const part of flag.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean)) {
    const language = LANGUAGE_ALIASES[part];
    if (!language) throw new SourceError(`--language ${part}: expected one of ts, js, py, go, php, rb, java`);
    out.push(language);
    // TypeScript packages ship JavaScript and the reverse; asking for one reads both.
    if (language === "ts") out.push("js");
    if (language === "js") out.push("ts");
  }
  return [...new Set(out)];
}

/** Resolve one source, scan it, and clean up anything that was fetched. */
export async function routesFromSource(source: string, options: { languages?: RouteLanguage[]; label?: string; fetch?: FetchLike; runtime?: RuntimeContext } = {}): Promise<RouteExtraction> {
  const resolved = await resolveSource(source, { ...(options.fetch ? { fetch: options.fetch } : {}), ...(options.runtime ? { runtime: options.runtime } : {}) });
  try {
    const extraction = extractRoutes(resolved.root, {
      source,
      ...(options.languages ? { languages: options.languages } : {}),
      ...(options.label ? { label: options.label } : {}),
    });
    // A source that names its package (npm:x, pypi:x) is more reliable than a manifest inside it.
    if (resolved.package) {
      extraction.package = resolved.package;
      if (!options.label) extraction.label = resolved.package.name;
    } else if (resolved.kind === "github" && !extraction.package && !options.label) {
      // A fetched repo with no manifest is named after the repo, not the temp folder it was cloned into.
      extraction.label = /^github:[^/]+\/([^#]+)/.exec(source)?.[1] ?? extraction.label;
    }
    return extraction;
  } finally {
    resolved.cleanup();
  }
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

export function formatRoutesText(extraction: RouteExtraction): string {
  const lines: string[] = [];
  const percent = Math.round(extraction.confidence.ratio * 100);
  lines.push(`${extraction.label} (${extraction.languages.join(", ") || "no supported language"}), ${extraction.filesScanned} file(s) read`);
  lines.push(
    `${extraction.callSites.length} call site(s), ${extraction.operations.length} operation(s), ${extraction.unparsed.length} unparsed. Extraction confidence: ${extraction.confidence.level}${extraction.confidence.extracted + extraction.confidence.unparsed > 0 ? ` (${percent}%)` : ""}. ${extraction.confidence.basis}`,
  );
  const coverage = extraction.coverage;
  if (coverage.publicMethods > 0) {
    lines.push(`${coverage.reached} of ${coverage.publicMethods} public method(s) reach a call site or an unparsed site (${Math.round(coverage.ratio * 100)}%).`);
  }
  if (coverage.silentFiles.length) {
    const shown = coverage.silentFiles.slice(0, 8).join(", ");
    lines.push(`${coverage.silentFiles.length} file(s) declare public methods but hold no call site: ${shown}${coverage.silentFiles.length > 8 ? `, and ${coverage.silentFiles.length - 8} more` : ""}.`);
  }
  if (extraction.callSites.length) {
    const pathWidth = Math.min(48, Math.max(...extraction.callSites.map((site) => site.path.length)));
    const methodWidth = Math.min(40, Math.max(...extraction.callSites.map((site) => site.method.length)));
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
    stderr += `lockstep routes: no HTTP call sites were found in ${args.source}. Cannot judge this source.\n`;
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
}

function splitLabel(source: string): { label?: string; source: string } {
  const match = /^([A-Za-z0-9 ._-]+)=(.+)$/.exec(source);
  // npm:pkg and C:\path contain no "=", so a leading name= is unambiguous.
  return match ? { label: match[1]!.trim(), source: match[2]! } : { source };
}

function specSurface(specPath: string): SurfaceInput {
  const file = resolve(specPath);
  if (!existsSync(file)) throw new SourceError(`--spec ${specPath} does not exist`);
  const ir = legacyApi(file, { text: readFileSync(file, "utf8") });
  return {
    id: "spec",
    kind: "spec",
    label: "spec",
    source: specPath,
    routes: ir.resources.flatMap((resource) => resource.operations).flatMap((operation) => {
      const verb = asVerb(operation.method);
      if (!verb) return [];
      return [{ verb, path: operation.path, query: operation.queryParams.map((param) => param.name), body: [], paramsKnown: false, file: specPath, line: 0, where: operation.id }];
    }),
  };
}

export async function fleetReport(args: FleetArgs): Promise<{ report: FleetReport; extractions: RouteExtraction[] }> {
  const notes: string[] = [];
  const inputs: SurfaceInput[] = [];
  const extractions: RouteExtraction[] = [];
  const seenIds = new Set<string>();
  const registryClient = args.fetch ? undefined : fleetRegistryClient(args.runtime);
  const scanned = await Promise.all(
    args.sources.map(async (raw) => {
      const { label, source } = splitLabel(raw);
      const extraction = await routesFromSource(source, { ...(label ? { label } : {}), ...(args.fetch ? { fetch: args.fetch } : {}), ...(args.runtime ? { runtime: args.runtime } : {}) });
      let release: ReleaseInfo | undefined;
      if (args.registry && extraction.package) release = await fetchRelease(extraction.package, args.fetch, registryClient);
      return { extraction, release };
    }),
  );
  // Two SDKs with the same package name (jotform on npm and on PyPI) need distinct labels: every
  // colliding label gets its language, and the source when the language does not tell them apart.
  for (const label of distinctLabels(scanned.map((entry) => entry.extraction))) {
    const entry = scanned[label.index]!;
    entry.extraction.label = label.label;
  }
  for (const { extraction, release } of scanned) {
    let id = `sdk:${extraction.label}`;
    for (let suffix = 2; seenIds.has(id); suffix += 1) id = `sdk:${extraction.label}#${suffix}`;
    seenIds.add(id);
    extractions.push(extraction);
    inputs.push(surfaceFromExtraction(id, extraction, release));
    for (const note of extraction.notes) if (!notes.includes(note)) notes.push(note);
    if (extraction.unparsed.length) notes.push(`${extraction.label}: ${extraction.unparsed.length} call site(s) could not be read and are not in the matrix. Run lockstep routes ${extraction.source} to list them.`);
    if (!extraction.package) notes.push(`${extraction.label}: no package manifest was found, so there is no registry version or release date for it.`);
  }
  if (args.docs) {
    const docs = await extractDocs(args.docs, args.fetch);
    inputs.push(surfaceFromDocs(docs));
    notes.push(...docs.notes);
    if (docs.endpoints.length === 0) notes.push(`No endpoints could be read from ${args.docs}. Docs are read from "VERB /path" text and curl samples only.`);
  }
  if (args.spec) inputs.push(specSurface(args.spec));
  if (!args.registry) notes.push("Registry lookups were skipped (--no-registry), so release dates and release lag are not reported.");
  notes.push("Which side of a disagreement is right is not decided here: that takes one live request per finding. The report shows where the surfaces differ and where to look.");
  const staleDays = args.staleDays !== undefined ? Number(args.staleDays) : undefined;
  if (staleDays !== undefined && (!Number.isFinite(staleDays) || staleDays <= 0)) throw new SourceError("--stale-days must be a positive number");
  const report = buildFleet(inputs, { ...(args.title ? { title: args.title } : {}), ...(args.now ? { now: args.now } : {}), ...(staleDays ? { staleDays } : {}), notes });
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

