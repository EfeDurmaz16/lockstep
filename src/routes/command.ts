// CLI entry point for `lockstep routes`, and the source reading recover and audit share. src/cli.ts only parses
// flags and calls these, so the command stays testable without a process. `lockstep fleet` is src/commands/fleet.ts.
import type { LanguageId } from "../lang.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { ReadResult } from "../read/index.js";
import { readSdkIsolated } from "../read/isolate.js";
import type { AnswerKey } from "../read/inputs.js";
import { toRouteExtraction } from "../read/legacy/routes-view.js";
import type { SdkModel } from "../read/model.js";
import type { ReferenceModel } from "../read/reference.js";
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
