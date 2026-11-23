// `lockstep read <source>`: the reader's model of one SDK, CLI or MCP source (every request it sends,
// how each field was read, what was not read and why, whether it is judged), and with --claims the
// claims against a spec or docs and the findings they give. Bench drives the reader through this
// command; its --json shape is a contract (lockstep.read/v1).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { EXIT } from "../exit-policy.js";
import type { Finding } from "../findings/types.js";
import type { LanguageId } from "../lang.js";
import { claimsFor, type ClaimSet, type RequestClaim } from "../read/claims/claim.js";
import { claimToFinding, notJudgedFinding, sourceLines } from "../read/claims/findings.js";
import { judgedBasis } from "../read/judge.js";
import type { ReadResult } from "../read/index.js";
import type { AnswerKey } from "../read/inputs.js";
import type { IsolatedReadOptions } from "../read/isolate.js";
import { hasNameGuess, isJudged, type SdkModel } from "../read/model.js";
import { referenceFromDocs, referenceFromSpec, type ReferenceModel } from "../read/reference.js";
import { loadSpecView } from "../read/spec-view.js";
import { extractDocs } from "../routes/docs.js";
import type { FetchLike } from "../routes/registry.js";
import { SourceError } from "../routes/source.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { CommandContext } from "./registry.js";

export interface ReadArgs {
  source: string;
  specs: string[];
  docs?: string;
  claims: boolean;
  languages?: string[];
  kind?: string;
  /** Seconds. */
  deadline?: string;
  json: boolean;
  out?: string;
  /**
   * The company's own SDKs a CLI or MCP source may call (a path, npm:pkg, pypi:pkg or github:org/repo).
   * Each is read first as an SDK; delegation copies its requests to the calls the source makes on it.
   */
  siblings?: string[];
  fetch?: FetchLike;
  /** Fetched sources go through its workspace (quota, caps, cache). */
  runtime?: RuntimeContext;
  /** TEMPORARY build lever (ReadOptions.syntaxFrontends): languages read by the tree-sitter frontend, old extractors off for them. */
  syntaxFrontends?: string[];
  /** TEMPORARY build lever (ReadOptions.legacy): "off" or "dual". */
  legacy?: string;
}

export interface ReadOutput {
  schema: "lockstep.read/v1";
  model: SdkModel;
  claims?: ClaimSet;
  findings?: Finding[];
}

export interface ReadCommandResult {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
  output?: ReadOutput;
}

const KINDS = new Set<SdkModel["kind"]>(["sdk", "cli", "mcp"]);

export const USAGE =
  "lockstep read <path | npm:pkg | pypi:pkg | github:org/repo> [--spec <file>]... | [--docs <url or dir>] [--claims] [--lang <id>]... [--kind sdk|cli|mcp] [--sibling <sdk source>]... [--deadline <seconds>] [--json] [--out <file>] [--syntax-frontend <lang>]... [--legacy off|dual] (the last two are TEMPORARY build levers)";

/** The languages --syntax-frontend takes (TEMPORARY): every language with a tree-sitter NodeMap. */
const SYNTAX_FRONTEND_LANGUAGES: ReadonlySet<LanguageId> = new Set<LanguageId>(["python", "go", "java", "php", "ruby", "csharp"]);

function usageError(message: string): ReadCommandResult {
  return { exitCode: EXIT.cannotJudge, stdout: "", stderr: `lockstep read: ${message}\nUsage: ${USAGE}\n` };
}

function subjectOf(model: SdkModel): string {
  return `${model.kind}:${model.label}`;
}

function findingsOf(claims: ClaimSet, model: SdkModel, reference: ReferenceModel, root: string): Finding[] {
  if (!claims.judged) return [notJudgedFinding(model, { tool: "routes", subject: subjectOf(model) })];
  const excerpt = sourceLines(root);
  return claims.claims
    .filter((claim): claim is Exclude<RequestClaim, { kind: "sends" }> => claim.kind !== "sends")
    .map((claim) => claimToFinding(claim, { tool: "routes", subject: subjectOf(model), reference, model, excerpt }));
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

/** The model, the claims and the findings as text: a summary first, then every row a reviewer checks. */
export function formatReadText(output: ReadOutput): string {
  const { model, claims, findings } = output;
  const lines: string[] = [];
  lines.push(`${model.label} (${model.kind}; ${model.languages.join(", ") || "no supported language"}), ${model.stats.files} file(s) read in ${model.stats.ms} ms`);
  lines.push(isJudged(model) ? `judged: ${judgedBasis(model)}` : `not judged: ${model.abstain!.detail} (${model.abstain!.code})`);
  const guessed = model.requests.filter(hasNameGuess).length;
  lines.push(`${model.requests.length - guessed} request(s) read, ${guessed} with a name-guessed field (never matched), ${model.unread.length} unread site(s), ${model.skipped.length} skipped file(s)`);
  const read = model.requests.filter((fact) => !hasNameGuess(fact));
  if (read.length) {
    const width = Math.min(48, read.reduce((max, fact) => Math.max(max, fact.pathTemplate.length), 0));
    lines.push("", `${pad("VERB", 7)}${pad("PATH", width + 2)}${pad("PROVENANCE", 18)}WHERE`);
    for (const fact of read) lines.push(`${pad(fact.verb, 7)}${pad(fact.pathTemplate, width + 2)}${pad(`${fact.provenance.verb}/${fact.provenance.path}`, 18)}${fact.site.file}:${fact.site.line} ${fact.impl}`);
  }
  if (model.unread.length) {
    lines.push("", `Unread sites (${model.unread.length}): they look like requests and were not read; nothing is guessed for them.`);
    for (const site of model.unread.slice(0, 40)) lines.push(`  ${site.site.file}:${site.site.line}  ${site.callee || "(file)"}  ${site.reason}  ${site.snippet}`);
    if (model.unread.length > 40) lines.push(`  and ${model.unread.length - 40} more in --json`);
  }
  for (const file of model.skipped) lines.push(`skipped: ${file.file} (${file.reason}, ${file.bytes} bytes)`);
  if (claims) {
    const count = (kind: RequestClaim["kind"]): number => claims.claims.filter((claim) => claim.kind === kind).length;
    lines.push(
      "",
      claims.judged
        ? `Claims: ${count("sends")} sent, ${count("absent")} absent (proven), ${claims.unproven.length} not confirmed absent, ${count("verbDiffers") + count("pathDiffers") + count("paramDiffers")} differ, ${count("undocumented")} undocumented, ${claims.skipped.length} skipped`
        : "Claims: none, the source is not judged",
    );
    for (const row of claims.unproven.slice(0, 20)) lines.push(`  not confirmed absent: ${row.operationKey} (${row.proof.failed})`);
    if (claims.unproven.length > 20) lines.push(`  and ${claims.unproven.length - 20} more not confirmed absent in --json`);
  }
  if (findings?.length) {
    lines.push("", `Findings (${findings.length}):`);
    for (const finding of findings) lines.push(`  [${finding.severity}] ${finding.kind}: ${finding.claim}`);
  }
  for (const note of model.notes) lines.push(`note: ${note}`);
  return `${lines.join("\n")}\n`;
}

/**
 * TEMPORARY (removed with ReadOptions.syntaxFrontends): routes/command.ts readSource passes a fixed set of
 * read options, so a read with --syntax-frontend or --legacy resolves the source and reads it here, the way
 * readSource does, with every option handed to the reader.
 */
async function readWithLevers<T>(
  source: string,
  options: IsolatedReadOptions & { fetch?: FetchLike; runtime?: RuntimeContext },
  inspect: (root: string, read: { read: ReadResult; answerKeys: AnswerKey[] }) => T,
): Promise<{ read: ReadResult; inspected?: T }> {
  const { fetch, runtime, ...readOptions } = options;
  const [{ resolveSource }, { readSdkIsolated }, { answerKeysOf, generatorOf }] = await Promise.all([import("../routes/source.js"), import("../read/isolate.js"), import("../read/inputs.js")]);
  const resolved = await resolveSource(source, { ...(fetch ? { fetch } : {}), ...(runtime ? { runtime } : {}) });
  try {
    const read = await readSdkIsolated(resolved.root, readOptions);
    read.model.source = source;
    if (resolved.package) read.model.package = resolved.package;
    const answerKeys = read.model.answerKey ? await answerKeysOf(resolved.root, await generatorOf(resolved.root)) : [];
    return { read, inspected: inspect(resolved.root, { read, answerKeys }) };
  } finally {
    resolved.cleanup();
  }
}

/** Parse, read, claim. Never throws for a source that cannot be resolved or read: that is exit 2. */
export async function runRead(args: ReadArgs): Promise<ReadCommandResult> {
  if (args.specs.length && args.docs) return usageError("--spec and --docs are two references; give one of them");
  if (args.claims && !args.specs.length && !args.docs) return usageError("--claims needs a reference: --spec <file> or --docs <url or dir>");
  if (args.kind !== undefined && !KINDS.has(args.kind as SdkModel["kind"])) return usageError(`--kind ${args.kind}: expected sdk, cli or mcp`);
  const deadline = args.deadline === undefined ? undefined : Number(args.deadline);
  if (deadline !== undefined && (!Number.isFinite(deadline) || deadline <= 0)) return usageError(`--deadline ${args.deadline}: expected a positive number of seconds`);
  // Only a CLI or an MCP server delegates; a sibling given for an SDK would be read and never used.
  if (args.siblings?.length && args.kind !== "cli" && args.kind !== "mcp") return usageError("--sibling needs --kind cli or --kind mcp");
  if (args.legacy !== undefined && args.legacy !== "off" && args.legacy !== "dual") return usageError(`--legacy ${args.legacy}: expected off or dual`);
  const unknownFrontend = (args.syntaxFrontends ?? []).find((language) => !SYNTAX_FRONTEND_LANGUAGES.has(language as LanguageId));
  if (unknownFrontend !== undefined) return usageError(`--syntax-frontend ${unknownFrontend}: expected one of ${[...SYNTAX_FRONTEND_LANGUAGES].join(", ")}`);
  const levers = {
    ...(args.syntaxFrontends?.length ? { syntaxFrontends: args.syntaxFrontends as LanguageId[] } : {}),
    ...(args.legacy !== undefined ? { legacy: args.legacy as "off" | "dual" } : {}),
  };

  // Imported here so `lockstep --version` and help never load the reader.
  const { parseLanguages, readSource } = await import("../routes/command.js");
  let output: ReadOutput;
  try {
    const languages = args.languages?.length ? parseLanguages(args.languages.join(",")) : undefined;
    let reference: ReferenceModel | undefined;
    if (args.specs.length) reference = referenceFromSpec(loadSpecView(args.specs.map((file) => resolve(file))));
    else if (args.docs) reference = referenceFromDocs(await extractDocs(args.docs, args.fetch));
    const common = {
      ...(deadline !== undefined ? { deadlineMs: Math.round(deadline * 1000) } : {}),
      ...(args.fetch ? { fetch: args.fetch } : {}),
      ...(args.runtime ? { runtime: args.runtime } : {}),
    };
    // Each sibling is read as an SDK first, in every language it has; the source then resolves its calls on them.
    const siblings = await Promise.all((args.siblings ?? []).map(async (sibling) => (await readSource(sibling, { ...common, kind: "sdk" })).read.model));
    const options = {
      ...(languages ? { languages } : {}),
      ...(args.kind ? { kind: args.kind as SdkModel["kind"] } : {}),
      ...(reference ? { reference } : {}),
      ...(siblings.length ? { siblings } : {}),
      ...common,
    };
    // Claims and their excerpts are built while a fetched source is still on disk.
    const inspect = (root: string, sourceRead: { read: ReadResult; answerKeys: AnswerKey[] }) => {
      if (!args.claims || !reference) return undefined;
      const claims = claimsFor(sourceRead.read, reference, { answerKeys: sourceRead.answerKeys });
      return { claims, findings: findingsOf(claims, sourceRead.read.model, reference, root) };
    };
    const result = Object.keys(levers).length ? await readWithLevers(args.source, { ...options, ...levers }, inspect) : await readSource(args.source, options, inspect);
    output = { schema: "lockstep.read/v1", model: result.read.model, ...(result.inspected ?? {}) };
    for (const sibling of siblings) {
      if (!isJudged(sibling)) output.model.notes.push(`sibling ${sibling.label} is not judged (${sibling.abstain!.code}): a call on it is copied only where it read the method, else it stays unresolved`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof SourceError || (error as NodeJS.ErrnoException)?.code === "ENOENT") return { exitCode: EXIT.cannotJudge, stdout: "", stderr: `lockstep read: ${message}\n` };
    throw error;
  }

  const json = `${JSON.stringify(output, null, 2)}\n`;
  let stderr = "";
  if (args.out) {
    const target = resolve(args.out);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, json);
    stderr += `wrote ${args.out}\n`;
  }
  const stdout = args.json ? json : formatReadText(output);
  if (!isJudged(output.model)) {
    stderr += `lockstep read: ${args.source} is not judged: ${output.model.abstain!.detail} (${output.model.abstain!.code}). Nothing is claimed about it.\n`;
    return { exitCode: EXIT.cannotJudge, stdout, stderr, output };
  }
  const serious = (output.findings ?? []).some((finding) => finding.severity === "high" || finding.severity === "medium" || finding.severity === "critical");
  return { exitCode: serious ? EXIT.finding : EXIT.ok, stdout, stderr, output };
}

/** The flags parseReadArgs takes a value for; the command table's row for read must list each of them. */
export const READ_VALUE_FLAGS: ReadonlySet<string> = new Set(["--spec", "--docs", "--lang", "--kind", "--sibling", "--deadline", "--out", "--syntax-frontend", "--legacy"]);

/** argv to ReadArgs: repeated --spec, --lang, --sibling and --syntax-frontend collect; the first word that is not a flag or a flag's value is the source. */
export function parseReadArgs(argv: readonly string[]): ReadArgs | { error: string } {
  const specs: string[] = [];
  const languages: string[] = [];
  const siblings: string[] = [];
  const syntaxFrontends: string[] = [];
  const values: Record<string, string> = {};
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index]!;
    if (READ_VALUE_FLAGS.has(word)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) return { error: `${word} requires a value` };
      index += 1;
      if (word === "--spec") specs.push(value);
      else if (word === "--lang") languages.push(value);
      else if (word === "--sibling") siblings.push(value);
      else if (word === "--syntax-frontend") syntaxFrontends.push(value);
      else values[word] = value;
      continue;
    }
    if (word.startsWith("-")) continue;
    positionals.push(word);
  }
  if (positionals.length !== 1) return { error: positionals.length ? `one source at a time, got ${positionals.length}` : "a source is required" };
  return {
    source: positionals[0]!,
    specs,
    ...(values["--docs"] ? { docs: values["--docs"] } : {}),
    claims: argv.includes("--claims"),
    ...(languages.length ? { languages } : {}),
    ...(values["--kind"] ? { kind: values["--kind"] } : {}),
    ...(siblings.length ? { siblings } : {}),
    ...(values["--deadline"] ? { deadline: values["--deadline"] } : {}),
    json: argv.includes("--json"),
    ...(values["--out"] ? { out: values["--out"] } : {}),
    ...(syntaxFrontends.length ? { syntaxFrontends } : {}),
    ...(values["--legacy"] ? { legacy: values["--legacy"] } : {}),
  };
}

export async function run({ argv, runtime }: CommandContext): Promise<number> {
  const parsed = parseReadArgs(argv);
  const result = "error" in parsed ? usageError(parsed.error) : await runRead({ ...parsed, runtime });
  process.stderr.write(result.stderr);
  process.stdout.write(result.stdout);
  return result.exitCode;
}
