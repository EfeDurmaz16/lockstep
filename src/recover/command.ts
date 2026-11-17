// CLI entry points for `lockstep import`, `lockstep recover` and `lockstep record`.
// src/cli.ts parses flags and resolves paths; these functions do the work and
// return exit code and output, so they are testable without a process.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { extractDocs } from "../routes/docs.js";
import { routesFromSource } from "../routes/command.js";
import type { FetchLike } from "../routes/registry.js";
import { SourceError } from "../routes/source.js";
import { recover, type RecoverInput } from "./build.js";
import { HarError, readHar } from "./har.js";
import { PostmanError, readPostman } from "./postman.js";
import { harFromJournal, MAX_STORED_BODY, startRecorder } from "./proxy.js";
import type { RedactOptions } from "./redact.js";
import { renderReview, formatRecoverText } from "./review.js";
import type { EvidenceSource, Exchange, RecoverReport } from "./types.js";

export interface CommandResult {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

export class RecoverError extends Error {}

function splitLabel(source: string): { label?: string; source: string } {
  const match = /^([A-Za-z0-9 ._-]+)=(.+)$/.exec(source);
  return match ? { label: match[1]!.trim(), source: match[2]! } : { source };
}

function readJsonFile(file: string, what: string): unknown {
  if (!existsSync(file)) throw new RecoverError(`${what} ${file} does not exist`);
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new RecoverError(`${what} ${file} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A HAR file, or the journal a killed `lockstep record` left behind (one HAR entry per line). */
function readHarFile(file: string): unknown {
  if (!existsSync(file)) throw new RecoverError(`HAR ${file} does not exist`);
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    if (file.endsWith(".ndjson") || /^\s*\{"startedDateTime"/.test(text)) return harFromJournal(text);
    throw new RecoverError(`HAR ${file} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function uniqueId(base: string, used: Set<string>): string {
  let id = base;
  for (let suffix = 2; used.has(id); suffix += 1) id = `${base}#${suffix}`;
  used.add(id);
  return id;
}

export interface RecoverArgs {
  /** SDK sources: path, npm:pkg, pypi:pkg or github:org/repo, optionally label=source. */
  sdks: string[];
  har: string[];
  postman: string[];
  docs: string[];
  title?: string;
  baseUrl?: string;
  redact?: RedactOptions;
  fetch?: FetchLike;
}

/** Read every input and run the engine. Throws RecoverError or SourceError on bad input. */
export async function recoverFrom(args: RecoverArgs): Promise<RecoverReport> {
  const used = new Set<string>();
  const sources: EvidenceSource[] = [];
  const input: RecoverInput = { sources, sdks: [], docs: [], exchanges: [], notes: [], ...(args.title ? { title: args.title } : {}), ...(args.baseUrl ? { baseUrl: args.baseUrl } : {}) };
  if (args.baseUrl) {
    try {
      new URL(args.baseUrl);
    } catch {
      throw new RecoverError(`--base-url ${args.baseUrl} is not a URL`);
    }
  }
  const extractions = await Promise.all(args.sdks.map(async (raw) => {
    const { label, source } = splitLabel(raw);
    const extraction = await routesFromSource(source, { ...(label ? { label } : {}), ...(args.fetch ? { fetch: args.fetch } : {}) });
    return { label, extraction };
  }));
  for (const { label, extraction } of extractions) {
    const name = label ?? (extraction.languages.length && extractions.filter((other) => other.extraction.label === extraction.label).length > 1 ? `${extraction.label} (${extraction.languages[0]})` : extraction.label);
    const id = uniqueId(`sdk:${name}`, used);
    sources.push({ id, kind: "sdk", label: name, location: extraction.source, items: extraction.callSites.length, notes: extraction.notes });
    input.sdks.push({ id, extraction });
    if (extraction.callSites.length === 0) input.notes!.push(`${name}: no HTTP call sites were found, so it adds nothing to the draft.`);
    if (extraction.unparsed.length) input.notes!.push(`${name}: ${extraction.unparsed.length} call site(s) could not be read. Run lockstep routes ${extraction.source} to list them.`);
  }
  for (const file of args.har) {
    const id = uniqueId(`har:${basename(file)}`, used);
    let read;
    try {
      read = readHar(readHarFile(file), id, args.redact);
    } catch (error) {
      if (error instanceof HarError) throw new RecoverError(`${file}: ${error.message}`);
      throw error;
    }
    sources.push({ id, kind: "traffic", label: basename(file), location: file, items: read.exchanges.length, notes: read.notes });
    input.exchanges.push(...read.exchanges);
    input.notes!.push(...read.notes.map((note) => `${basename(file)}: ${note}`));
  }
  for (const file of args.postman) {
    let read;
    const raw = readJsonFile(file, "Postman collection");
    const name = typeof raw === "object" && raw && "info" in raw && typeof (raw as { info: { name?: unknown } }).info?.name === "string" ? (raw as { info: { name: string } }).info.name : basename(file);
    const id = uniqueId(`postman:${name}`, used);
    try {
      read = readPostman(raw, id, args.redact);
    } catch (error) {
      if (error instanceof PostmanError) throw new RecoverError(`${file}: ${error.message}`);
      throw error;
    }
    sources.push({ id, kind: "postman", label: name, location: file, items: read.requests, notes: read.notes });
    input.exchanges.push(...read.exchanges);
    input.notes!.push(...read.notes.map((note) => `${name}: ${note}`));
  }
  for (const location of args.docs) {
    const docs = await extractDocs(location, args.fetch);
    const id = uniqueId(args.docs.length > 1 ? `docs:${basename(location)}` : "docs", used);
    sources.push({ id, kind: "docs", label: id === "docs" ? "docs" : id.slice(5), location, items: docs.endpoints.length, notes: docs.notes });
    input.docs.push({ id, docs });
    input.notes!.push(...docs.notes);
    if (docs.endpoints.length === 0) input.notes!.push(`No endpoints could be read from ${location}. Docs are read from "VERB /path" text and curl samples only.`);
  }
  return recover(input);
}

function isOurs(file: string): boolean {
  try {
    const doc = JSON.parse(readFileSync(file, "utf8")) as { info?: Record<string, unknown> };
    return Boolean(doc.info && "x-lockstep-recovered" in doc.info);
  } catch {
    return false;
  }
}

function guardOverwrite(file: string, force: boolean): void {
  if (existsSync(file) && !force && !isOurs(file)) {
    throw new RecoverError(`${file} exists and was not written by lockstep recover. Refusing to overwrite a spec; pass --force or choose another --out.`);
  }
}

export interface RecoverCommandArgs extends RecoverArgs {
  /** Output folder for openapi.json, review.md and recover.json. */
  out: string;
  json: boolean;
  force: boolean;
}

function errorResult(command: string, error: unknown): CommandResult {
  if (error instanceof RecoverError || error instanceof SourceError) return { exitCode: 2, stdout: "", stderr: `lockstep ${command}: ${error.message}\n` };
  throw error;
}

export async function runRecover(args: RecoverCommandArgs): Promise<CommandResult> {
  if (!args.sdks.length && !args.har.length && !args.postman.length && !args.docs.length) {
    return { exitCode: 2, stdout: "", stderr: "lockstep recover: give at least one of --sdk, --har, --postman or --docs.\n" };
  }
  let report: RecoverReport;
  try {
    guardOverwrite(join(args.out, "openapi.json"), args.force);
    report = await recoverFrom(args);
  } catch (error) {
    return errorResult("recover", error);
  }
  if (report.summary.operations === 0) {
    return { exitCode: 2, stdout: args.json ? `${JSON.stringify(report, null, 2)}\n` : formatRecoverText(report, args.out), stderr: "lockstep recover: no operations could be recovered from the inputs. Nothing was written.\n" };
  }
  mkdirSync(args.out, { recursive: true });
  writeFileSync(join(args.out, "openapi.json"), `${JSON.stringify(report.document, null, 2)}\n`);
  writeFileSync(join(args.out, "review.md"), renderReview(report));
  writeFileSync(join(args.out, "recover.json"), `${JSON.stringify({ ...report, document: undefined }, null, 2)}\n`);
  const stderr = `wrote ${join(args.out, "openapi.json")}, review.md and recover.json\n`;
  return { exitCode: 0, stdout: args.json ? `${JSON.stringify(report, null, 2)}\n` : formatRecoverText(report, args.out), stderr };
}

export interface ImportArgs {
  format: string;
  file: string;
  /** Output file. Absent prints the document to stdout. */
  out?: string;
  title?: string;
  baseUrl?: string;
  force: boolean;
  redact?: RedactOptions;
}

export async function runImport(args: ImportArgs): Promise<CommandResult> {
  if (args.format !== "har" && args.format !== "postman") {
    return { exitCode: 2, stdout: "", stderr: `lockstep import: unknown format ${args.format || "(none)"}. Use lockstep import har <file> or lockstep import postman <file>.\n` };
  }
  let report: RecoverReport;
  try {
    if (args.out) guardOverwrite(args.out, args.force);
    report = await recoverFrom({
      sdks: [],
      har: args.format === "har" ? [args.file] : [],
      postman: args.format === "postman" ? [args.file] : [],
      docs: [],
      ...(args.title ? { title: args.title } : {}),
      ...(args.baseUrl ? { baseUrl: args.baseUrl } : {}),
      ...(args.redact ? { redact: args.redact } : {}),
    });
  } catch (error) {
    return errorResult("import", error);
  }
  if (report.summary.operations === 0) return { exitCode: 2, stdout: "", stderr: `lockstep import: no API operations were found in ${args.file}.\n` };
  const json = `${JSON.stringify(report.document, null, 2)}\n`;
  const counts = `${report.summary.operations} operation(s), ${report.summary.observed} with observed responses, ${report.summary.schemas} schema(s), ${report.review.length} review item(s)`;
  // import prints no review report, so what most needs a look goes to stderr before anything is written.
  const warnings = report.review.filter((item) => item.severity === "high").map((item) => `warning: ${item.title}. ${item.resolution}\n`).join("");
  if (!args.out) return { exitCode: 0, stdout: json, stderr: `${warnings}lockstep import ${args.format}: ${counts}. Run lockstep recover --${args.format} ${args.file} for the review report.\n` };
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, json);
  return { exitCode: 0, stdout: `${counts}\nwrote ${args.out}\n`, stderr: `${warnings}${report.notes.map((note) => `note: ${note}\n`).join("")}` };
}

export interface RecordArgs {
  target: string;
  out: string;
  port?: number;
  /** Environment variable the test command reads its API base URL from. */
  env?: string;
  /** Largest body stored in the HAR, in bytes. */
  maxBody?: number;
  /** Test command to run with the proxy in front of the API. Empty runs until Ctrl-C. */
  command: string[];
  redact?: RedactOptions;
  version?: string;
  /** Test hook: resolves when the proxy is listening, with its URL. */
  onReady?: (url: string) => void;
  /** Test hook: stops a command-less recording. Defaults to SIGINT and SIGTERM. */
  until?: Promise<void>;
}

export async function runRecord(args: RecordArgs): Promise<CommandResult> {
  let recorder;
  try {
    recorder = await startRecorder({ target: args.target, out: args.out, ...(args.port !== undefined ? { port: args.port } : {}), ...(args.maxBody !== undefined ? { maxBody: args.maxBody } : {}), ...(args.redact ? { redact: args.redact } : {}), ...(args.version ? { version: args.version } : {}) });
  } catch (error) {
    return { exitCode: 2, stdout: "", stderr: `lockstep record: ${error instanceof Error ? error.message : String(error)}\n` };
  }
  const envName = args.env ?? "LOCKSTEP_RECORD_URL";
  let stderr = `lockstep record: forwarding ${recorder.url} to ${args.target}, writing ${args.out}\n`;
  stderr += `Point your tests at ${recorder.url}${args.command.length ? ` (set as ${envName}${envName !== "LOCKSTEP_RECORD_URL" ? " and LOCKSTEP_RECORD_URL" : ""})` : ""}. Credentials are redacted before anything is written.\n`;
  args.onReady?.(recorder.url);
  let exitCode: 0 | 1 | 2 = 0;
  if (args.command.length) {
    process.stderr.write(stderr);
    stderr = "";
    const [program, ...rest] = args.command;
    // Ctrl-C reaches the child through the terminal; the recorder stays up until the child
    // exits so the HAR is still written. A signal sent to lockstep alone is passed on.
    let forward: ((signal: NodeJS.Signals) => void) | undefined;
    const code = await new Promise<number>((resolve) => {
      const child = spawn(program!, rest, { stdio: "inherit", env: { ...process.env, [envName]: recorder.url, LOCKSTEP_RECORD_URL: recorder.url } });
      forward = (signal) => {
        if (child.exitCode === null) child.kill(signal);
      };
      process.on("SIGINT", forward);
      process.on("SIGTERM", forward);
      child.on("error", (error) => {
        process.stderr.write(`lockstep record: could not run ${program}: ${error.message}\n`);
        resolve(127);
      });
      child.on("exit", (status, signal) => resolve(status ?? (signal ? 1 : 0)));
    });
    if (forward) {
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
    }
    exitCode = code === 0 ? 0 : 1;
  } else {
    if (!args.until) {
      process.stderr.write(stderr);
      stderr = "";
    }
    await (args.until ?? new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    }));
  }
  const har = await recorder.close();
  const routes = new Set(recorder.exchanges.map((exchange) => `${exchange.method} ${new URL(exchange.url).pathname}`));
  stderr += `lockstep record: ${har.log.entries.length} exchange(s) on ${routes.size} distinct URL(s) written to ${args.out}${recorder.failures ? `; ${recorder.failures} request(s) could not reach the target` : ""}.\n`;
  if (recorder.oversized) stderr += `lockstep record: ${recorder.oversized} body(ies) over ${args.maxBody ?? MAX_STORED_BODY} bytes were forwarded but not stored; their schema will be unknown. Pass --max-body to keep them.\n`;
  if (recorder.directLinks) stderr += `lockstep record: ${recorder.directLinks} response(s) link to ${new URL(args.target).origin} directly; requests that follow those links were not recorded.\n`;
  stderr += `Next: lockstep recover --har ${args.out}\n`;
  if (har.log.entries.length === 0 && exitCode === 0) exitCode = 2;
  return { exitCode, stdout: "", stderr };
}

export type { Exchange };
