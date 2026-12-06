// The one reader of a source (an SDK, a CLI or an MCP server): which requests it sends, read by every
// producer design section 4.7 names (dialect packs, route tables, SDK delegation, the syntax frontends
// with the evaluator and the client graph, and the old extractors while they last), assembled into one
// SdkModel and judged by one rule. Pure: no network, no write outside the OS temp dir. TypeScript and
// JavaScript are read by the compiler frontend alone. The old extractors still read Python (they run
// python3) and Go next to the tree-sitter frontend, and Java, PHP and Ruby alone (design 5.5, 5.6).
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import { languageInfo, languageOfFile, type LanguageId } from "../lang.js";
import { extractLegacy, legacyPythonFiles, type LegacyExtraction } from "../routes/extract.js";
import { extractPythonFilesAsync, type PythonExtraction } from "../routes/extract-python.js";
import { assemble, type ProducerOutput } from "./assemble.js";
import { indexWitness, unaccounted, witnessDataOf, type LiteralIndex } from "./claims/witness.js";
import { callResolver, resolveCalls } from "./eval/callgraph.js";
import { programIndex } from "./eval/program.js";
import { sendsOf, summarize } from "./eval/summaries.js";
import type { FnIR, ProgramFacts } from "./facts.js";
import type { CallExpr } from "./eval/values.js";
import { listSourceFiles, type SourceFile } from "./files.js";
import { CLIENT_GRAPH_LANGUAGES, clientGraph, reachedRequests } from "./graph/client-graph.js";
import { declaredSurface, entryOf, hasDeclarations, type DeclaredSurface } from "./graph/entry.js";
import { startThread } from "./isolate.js";
import type { GeneratorInfo } from "./inputs.js";
import { judge } from "./judge.js";
import { lowerProgram, programsOf, type Program } from "./program.js";
import { readLexical, type LexicalInput, type LexicalInputs, type LexicalMessage, type LexicalRest } from "./lexical.js";
import { fromExtraction } from "./legacy/from-extraction.js";
import { hasNameGuess, type RequestFact, type SdkModel, type SkippedFile, type SourceRef, type UnreadSite } from "./model.js";
import type { ReferenceModel } from "./reference.js";
import { sinkRowsOf } from "./sinks/index.js";
import { declaresRouteRecords, readAnnotationRoutes } from "./tables.js";
import { SNIPPET_MAX } from "./text.js";

export interface ReadOptions {
  label?: string;
  /** Default: "sdk"; the org inventory of PR 2 passes cli or mcp. */
  kind?: SdkModel["kind"];
  /** Default: every language present. */
  languages?: LanguageId[];
  /** Sibling SDK models of the same company, for delegate.ts. */
  siblings?: readonly SdkModel[];
  /** Reference operations, used only to count witnessed-but-unread sites (section 4.1). Reading never depends on it otherwise. */
  reference?: ReferenceModel;
  /** Default 64 MiB; larger files are listed in `skipped`, never dropped in silence. */
  maxFileBytes?: number;
  /**
   * TEMPORARY measurement lever (removed once no language with a syntax frontend stays on the
   * old extractors). "dual" (default): the old extractors read every language whose LANGUAGES row says
   * legacy, next to the syntax frontends. "off": they read no language that has a syntax frontend.
   * TypeScript, JavaScript and C# are off in both modes.
   */
  legacy?: "dual" | "off";
  /**
   * Told the pid of each subprocess the read starts (the old python3 reader) and again when it ends. The read
   * worker forwards it to isolate.ts, which kills a child still running when it ends the worker at the
   * deadline: the child's own timeout is a timer of the worker's event loop and goes with the worker.
   */
  onChild?: (pid: number, running: boolean) => void;
  /**
   * Test seam: whether the text-scanning producers run in a thread of their own. Default: beside a program,
   * from LEXICAL_THREAD_BYTES of listed source. The model is the same either way (test/read-lexical-thread.test.ts).
   */
  lexicalThread?: boolean;
}

export interface ReadResult {
  model: SdkModel;
  witness: LiteralIndex;
  /**
   * The call paths the package's own declarations give its client (declaredSurface of the TypeScript and
   * JavaScript program, read with no install folder), empty when it declares none. Absent when no such
   * program was read. `adapt --from-dir` takes them from here instead of reading the declarations again.
   */
  declaredPaths?: string[];
}

/** A pass-through wrapper no call site of the SDK goes through, in a public place: a method that takes a URL. */
function publicPassThrough(legacy: LegacyExtraction | undefined): SourceRef[] {
  if (!legacy) return [];
  const transports = new Set(legacy.wrappers);
  return legacy.passThrough
    .filter((entry) => !transports.has(entry.method))
    .filter((entry) => {
      const name = entry.method.split(".").pop() ?? entry.method;
      const folders = entry.file.split("/").slice(0, -1);
      return !name.startsWith("_") && !name.startsWith("#") && !folders.some((folder) => folder === "internal" || folder.startsWith("_"));
    })
    .map((entry) => ({ file: entry.file, line: entry.line }));
}

/**
 * The old extractors' facts less the ones a syntax frontend read in full: the same method and verb, where the
 * frontend's path is the old one behind literal segments the code adds (Jotform's base `/v1`: the old reader
 * saw GET /user/submissions, the evaluator the GET /v1/user/submissions the code sends). Kept, both spellings
 * were two requests, so every undocumented operation was two sdk-only findings and a fleet column counted a
 * route twice.
 */
function withoutShorterSpellings(legacy: readonly RequestFact[], read: readonly RequestFact[]): RequestFact[] {
  const longer = new Map<string, string[]>();
  for (const fact of read) {
    const key = `${fact.impl}|${fact.verb}`;
    const paths = longer.get(key) ?? [];
    paths.push(shapePath(fact));
    longer.set(key, paths);
  }
  return legacy.filter((fact) => {
    const path = shapePath(fact);
    if (path === "/" || path === "") return true;
    return !(longer.get(`${fact.impl}|${fact.verb}`) ?? []).some((other) => {
      if (other.length <= path.length || !other.endsWith(path) || !path.startsWith("/")) return false;
      const prefix = other.slice(0, other.length - path.length);
      return prefix.startsWith("/") && !prefix.includes("{");
    });
  });
}

/** A response-format suffix on the last segment: `/user/forms.xml` next to `/user/forms`. */
const FORMAT_SUFFIX = /\.(xml|json)$/;

/**
 * A producer's facts less the response-format variants of another of its facts: the same call site, method
 * and verb, the path with `.xml` or `.json` added to its last segment. jotform-api-php appends `.xml` when an
 * output-type option is not "json" (the constructor's default); the reader cannot decide that branch, and
 * kept, each operation was a second route GET /v1/user.xml that no spec declares.
 */
function withoutFormatVariants(facts: readonly RequestFact[]): RequestFact[] {
  const plain = new Set(facts.map((fact) => `${fact.site.file}:${fact.site.line}|${fact.impl}|${fact.verb}|${shapePath(fact)}`));
  return facts.filter((fact) => {
    const path = shapePath(fact);
    return !FORMAT_SUFFIX.test(path) || !plain.has(`${fact.site.file}:${fact.site.line}|${fact.impl}|${fact.verb}|${path.replace(FORMAT_SUFFIX, "")}`);
  });
}

/** The path of a fact's shape ("GET /v1/form/{}/submissions" gives "/v1/form/{}/submissions"). */
function shapePath(fact: RequestFact): string {
  const cut = fact.shape.indexOf(" ");
  return cut === -1 ? fact.shape : fact.shape.slice(cut + 1);
}

/** True when the old extractors read a fact or an unread site in one of the languages. */
function legacySaw(output: ProducerOutput, languages: readonly LanguageId[]): boolean {
  return output.unread.some((site) => languages.includes(site.language)) || output.requests.some((fact) => {
    const language = languageOfFile(fact.site.file);
    return language !== undefined && languages.includes(language);
  });
}

/** True when a syntax frontend (the TypeScript compiler or tree-sitter) reads the language. */
function hasSyntaxFrontend(language: LanguageId): boolean {
  const { frontend } = languageInfo(language);
  return frontend === "ts-compiler" || frontend === "tree-sitter";
}

/** True when the old extractors read the language in this run. */
function legacyReads(language: LanguageId, mode: NonNullable<ReadOptions["legacy"]>): boolean {
  return languageInfo(language).legacy && !(mode === "off" && hasSyntaxFrontend(language));
}

/**
 * Files a syntax frontend reads alone (no old extractor reads their language in this run) whose content repeats
 * another file's byte for byte: one module shipped twice (a vendored copy, a second bundle the folder rules
 * miss). The first by path counts; the requests whose public method sits in a later copy are not counted and
 * the copies are named in a note. The copies are still read, because other files may import them. The old
 * extractors keep their own rule (the same calls in the same order) for the languages they still read.
 */
function repeatedFiles(files: readonly SourceFile[], frontendOnly: (language: LanguageId) => boolean): Set<SourceFile> {
  const bySize = new Map<number, SourceFile[]>();
  for (const file of files) {
    if (!frontendOnly(file.language) || file.bytes === 0) continue;
    const same = bySize.get(file.bytes) ?? [];
    same.push(file);
    bySize.set(file.bytes, same);
  }
  const dropped = new Set<SourceFile>();
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const seen = new Set<string>();
    for (const file of [...group].sort((a, b) => a.rel.localeCompare(b.rel))) {
      let digest: string;
      try {
        digest = createHash("sha256").update(readFileSync(file.path)).digest("hex");
      } catch {
        continue;
      }
      if (seen.has(digest)) dropped.add(file);
      else seen.add(digest);
    }
  }
  return dropped;
}

/** A syntax error the frontend recovered from, as an unread site of its file: the file may hold a request no fact shows. */
function parseErrorSites(facts: ProgramFacts, missing: boolean): UnreadSite[] {
  if (missing) return [];
  const seen = new Set<string>();
  const out: UnreadSite[] = [];
  for (const error of facts.errors) {
    if (seen.has(error.file)) continue;
    seen.add(error.file);
    out.push({ site: { file: error.file, line: error.line }, callee: "", impl: `${error.file}:${error.line}`, reason: "parse-error", snippet: error.reason.slice(0, SNIPPET_MAX), language: facts.language, region: `file:${error.file}` });
  }
  return out;
}

/**
 * The __getattr__ functions whose string-keyed service table the frontend read (stripe-python's class
 * _subservices tables and its package __getattr__): their routes are read, so they are no dynamic-dispatch evidence.
 */
function readDispatch(facts: ProgramFacts): SourceRef[] {
  const byId = new Map(facts.fns.map((fn) => [fn.id, fn]));
  const out: SourceRef[] = [];
  for (const cls of facts.classes) {
    const loader = cls.lazyTable ? byId.get(cls.lazyTable.loader) : undefined;
    if (loader) out.push(loader.at);
  }
  if (Object.keys(facts.entry.lazy).length) {
    for (const fn of facts.fns) if (fn.name === "__getattr__" && fn.owner === undefined && /(^|\/)__init__\.py$/.test(fn.file)) out.push(fn.at);
  }
  return out;
}

/**
 * A predicate for lines where the frontend proved nothing is sent: every call at the line is a receiverless call
 * that does not look like a transport (a language builtin such as array_key_exists), or binds to a package
 * function whose settled summary is complete, sends nothing and leaves no unread site, and that is closed:
 * its own calls, and theirs, are of the same two kinds. ory client-php's model setters,
 * `$this->setIfExists('...', $data ?? [], null)`, are such lines. A method of an object the call graph does not
 * know (docusign-java `invocationBuilder.method(...)` inside invokeAPI, plivo-java's Retrofit proxy
 * `service().callPlayDelete(id)`) may be the library call that sends, and a body-less method (an interface or
 * abstract declaration) or one a subclass overrides runs some other body, so none of them is ever quiet. Lines are answered on demand: only the
 * old extractors' unread sites ask.
 */
function quietLines(facts: ProgramFacts, rows: ReturnType<typeof sinkRowsOf>, graph: ReturnType<typeof resolveCalls>, summaries: ReturnType<typeof summarize>): (line: string) => boolean {
  const resolve = callResolver(facts, rows);
  const byId = new Map(facts.fns.map((fn) => [fn.id, fn]));
  const unresolved = new Set(graph.unresolved.map((call) => `${call.caller}@${call.at.file}:${call.at.line}`));
  let byLine: Map<string, Array<{ fn: FnIR; expr: CallExpr; at: SourceRef }>> | undefined;
  const closedState = new Map<string, boolean>();
  // A method some subclass overrides runs that other body when the receiver is the subclass (vercel-py's
  // BaseTransport.request_stream raises NotImplementedError; its transports send): never closed.
  let overridden: Set<string> | undefined;
  const isOverridden = (id: string): boolean => {
    if (!overridden) {
      overridden = new Set();
      const index = programIndex(facts);
      for (const fn of facts.fns) {
        const cls = index.classOf(fn);
        if (!cls) continue;
        for (const base of index.basesOf(cls)) {
          const above = index.methodOf(base, fn.name);
          if (above && above.id !== fn.id) overridden.add(above.id);
        }
      }
    }
    return overridden.has(id);
  };
  const silentCall = (fn: FnIR, expr: CallExpr, at: SourceRef, depth: number): boolean => {
    if (unresolved.has(`${fn.id}@${at.file}:${at.line}`)) return false;
    const binding = resolve(fn, expr);
    if (!binding) return expr.k === "call" && expr.callee.k === "var";
    if (!("fn" in binding.target)) return false;
    const summary = summaries.get(binding.target.fn);
    if (!summary || !summary.complete || summary.sends.length || summary.unread.length || summary.pending?.length || summary.passThrough) return false;
    return closed(binding.target.fn, depth + 1);
  };
  const closed = (id: string, depth: number): boolean => {
    const known = closedState.get(id);
    if (known !== undefined) return known;
    const fn = byId.get(id);
    if (!fn || depth > 32 || (fn.calls.length === 0 && fn.assigns.length === 0 && fn.returns.length === 0) || isOverridden(id)) return false;
    // A cycle counts as closed while its members are checked; one that is not makes the whole answer false.
    closedState.set(id, true);
    const ok = fn.calls.every(({ expr, at }) => silentCall(fn, expr, at, depth));
    closedState.set(id, ok);
    return ok;
  };
  return (line) => {
    if (!byLine) {
      byLine = new Map();
      for (const fn of facts.fns) {
        for (const { expr, at } of fn.calls) {
          const key = `${at.file}:${at.line}`;
          const list = byLine.get(key) ?? [];
          list.push({ fn, expr, at });
          byLine.set(key, list);
        }
      }
    }
    const calls = byLine.get(line);
    if (!calls?.length) return false;
    return calls.some(({ expr }) => expr.k !== "call" || expr.callee.k !== "var") && calls.every(({ fn, expr, at }) => silentCall(fn, expr, at, 0));
  };
}

/** Lines holding a call the call graph bound to a package function (`file:line`). */
function boundLinesOf(graph: ReturnType<typeof resolveCalls>): Set<string> {
  const bound = new Set<string>();
  for (const call of graph.calls) if ("fn" in call.target) bound.add(`${call.at.file}:${call.at.line}`);
  return bound;
}

/**
 * The dual read of one program, where the old extractors and a syntax frontend both read its languages. The old
 * extractors decide what is unread wherever they saw anything, except where the frontend saw further:
 * - in a file that declares verb and path records (declaresRouteRecords), an old fact at a call the frontend
 *   bound to a package function, where the evaluator followed that method to a send whose path it could not
 *   fold (a dynamic-path unread site with the method as its impl), is the evaluator's. The call hands the
 *   package an operation key that names one of those records, and the old extractors read the key as the path
 *   (shopify-api-php `parent::request("get", "checkouts")` read as GET /checkouts, where the record says
 *   checkouts.json). The fact is dropped unless the evaluator or the table producer read the same shape in that
 *   file, and the evaluator's unread
 *   sites for the method count instead, so it is never silent.
 * - an old fact or unread site on a line the frontend proved quiet is dropped.
 */
function dualMerge(read: ProducerOutput, legacy: ProducerOutput, languages: readonly LanguageId[], lines: { quiet: (line: string) => boolean; bound: ReadonlySet<string> }, tables: { records: (file: string) => boolean; /** `file|shape` */ shapes: ReadonlySet<string> }): { output: ProducerOutput; dropped: number } {
  const inProgram = (file: string): boolean => {
    const language = languageOfFile(file);
    return language !== undefined && languages.includes(language);
  };
  const unreadImpls = new Set(read.unread.filter((site) => site.reason === "dynamic-path").map((site) => site.impl));
  const readShapes = new Set(read.requests.map((fact) => `${fact.impl}|${fact.shape}`));
  const owned = new Set<string>();
  const before = legacy.requests.length;
  legacy.requests = legacy.requests.filter((fact) => {
    // The frontend proved the call sends nothing (ory client-php `$this->setIfExists('...Method', $data, 'POST')`).
    if (inProgram(fact.site.file) && lines.quiet(`${fact.site.file}:${fact.site.line}`)) return false;
    if (!inProgram(fact.site.file) || !lines.bound.has(`${fact.site.file}:${fact.site.line}`) || !unreadImpls.has(fact.impl) || !tables.records(fact.site.file)) return true;
    if (readShapes.has(`${fact.impl}|${fact.shape}`) || tables.shapes.has(`${fact.site.file}|${fact.shape}`)) return true;
    owned.add(fact.impl);
    return false;
  });
  const unreadBefore = legacy.unread.length;
  legacy.unread = legacy.unread.filter((site) => !(inProgram(site.site.file) && lines.quiet(`${site.site.file}:${site.site.line}`)));
  return { output: { ...read, unread: read.unread.filter((site) => owned.has(site.impl) && site.reason === "dynamic-path") }, dropped: before - legacy.requests.length + unreadBefore - legacy.unread.length };
}

/**
 * The evaluator over one program (design 4.7, step 4): call graph, summaries, request facts at public
 * methods, the entry and the client graph. Public pass-through wrappers are generic-client evidence.
 */
async function readProgram(
  root: string,
  program: Program,
  generatorKnown: Promise<GeneratorInfo | undefined>,
  dual: boolean,
  kind: SdkModel["kind"],
): Promise<{
  output: ProducerOutput;
  annotations: ProducerOutput;
  skipped: SkippedFile[];
  passThrough: SourceRef[];
  dispatchRead: SourceRef[];
  unreached: string[];
  notes: string[];
  declaredPaths?: string[];
  /** True for a line (`file:line`) where the frontend proved nothing is sent (quietLines). */
  quiet: (line: string) => boolean;
  /** Lines holding a call the call graph bound to a package function (`file:line`). */
  boundLines: Set<string>;
}> {
  // The package's declarations are read beside the lowering and the evaluator, and collected for the entry.
  const declaring = declaredBeside(root, program);
  const { facts, skipped, missing } = await lowerProgram(program);
  const notes = missing ? [`${program.languages.join(", ")}: grammar missing (${missing}); ${dual ? "read by the old extractors only" : "its files are skipped"}`] : [];
  // The annotation-route table rule reads the lowered annotations (design 3.2): a client declared as an interface.
  const annotations = readAnnotationRoutes(facts);
  const generator = await generatorKnown;
  const rows = sinkRowsOf(facts.language, generator);
  const graph = resolveCalls(facts, rows);
  const summaries = summarize(facts, graph, rows);
  const sent = sendsOf(facts, summaries, graph);
  const declared = declaring ? await declaring : declaredSurface(root, facts.language);
  const entry = entryOf(facts, declared);
  const client = clientGraph(facts, summaries, entry, { graph, emitted: sent.requests });
  // Design 4.1: once the client graph exists for a language the old extractors no longer read, the graph share
  // counts only the facts a public method reaches. The graph exists when its entry reaches at least one
  // request: an entry that reaches none (a transport class picked as the client) describes no surface, and
  // every fact counts as before. A CLI or an MCP server has commands, not a client to walk.
  const narrowed = kind === "sdk" && !dual && program.languages.every((language) => CLIENT_GRAPH_LANGUAGES.has(language)) && client.entry !== undefined;
  const reached = narrowed ? reachedRequests(client) : new Set<string>();
  const unreached = reached.size > 0 ? sent.requests.filter((fact) => !reached.has(fact.id)).map((fact) => fact.id) : [];
  if (unreached.length) {
    notes.push(`${program.languages.join(", ")}: ${unreached.length} of ${sent.requests.length} request(s) read are reached by no public method of the client (${entryText(client.entry!)}) and are not counted in the graph share`);
  }
  return {
    output: { producer: "evaluator", requests: sent.requests, unread: [...sent.unread, ...parseErrorSites(facts, missing !== undefined)], methods: client.methods, ...(client.entry ? { entry: client.entry } : {}), ...(client.reach?.size ? { reach: client.reach } : {}) },
    annotations,
    skipped,
    passThrough: sent.passThrough,
    dispatchRead: readDispatch(facts),
    unreached,
    notes,
    ...(facts.language === "ts" || facts.language === "js" ? { declaredPaths: declared?.callPaths ?? [] } : {}),
    quiet: quietLines(facts, rows, graph, summaries),
    boundLines: boundLinesOf(graph),
  };
}

/**
 * declaredSurface in a thread of its own, when the program is TypeScript or JavaScript and the package ships
 * declarations: reading them builds a TypeScript program over every .d.ts (0.4 s on a package with 770 of
 * them, 0.15 s on the smallest) that depends on nothing the reader works out meanwhile. Undefined when there is
 * nothing to read beside; the caller then asks declaredSurface itself. A thread that fails or ends without an
 * answer is answered here by the same call on this thread, so the result is the one declaredSurface gives.
 */
function declaredBeside(root: string, program: Program): Promise<DeclaredSurface | undefined> | undefined {
  if (!program.languages.every((language) => languageInfo(language).frontend === "ts-compiler")) return undefined;
  const language: LanguageId = program.languages.includes("ts") ? "ts" : "js";
  try {
    if (!statSync(root).isDirectory() || !hasDeclarations(root)) return undefined;
  } catch {
    return undefined;
  }
  return new Promise((resolveSurface) => {
    let settled = false;
    const settle = (surface: () => DeclaredSurface | undefined): void => {
      if (settled) return;
      settled = true;
      resolveSurface(surface());
    };
    const inline = (): DeclaredSurface | undefined => declaredSurface(root, language);
    try {
      const thread = startThread("./graph/declared-thread", { lockstepDeclared: { root, language } }, Math.max(64, Math.floor(getHeapStatistics().heap_size_limit / 1048576)));
      thread.once("message", (message: { surface?: DeclaredSurface }) => {
        settle(() => message.surface);
        void thread.terminate();
      });
      thread.once("error", () => settle(inline));
      thread.once("exit", () => settle(inline));
    } catch {
      settle(inline);
    }
  });
}

/** Listed bytes from which the text-scanning producers get a thread of their own beside a program. */
const LEXICAL_THREAD_BYTES = 300_000;

/**
 * readLexical on this thread, or (`beside`) in a thread of its own. `inputs` settles as soon as the generator
 * is known. A thread that fails, or ends without its answer, is answered by the same call on this thread.
 */
function lexicalBeside(input: LexicalInput, beside: boolean): { inputs: Promise<LexicalInputs>; rest: Promise<LexicalRest & { witness: LiteralIndex }> } {
  let giveInputs!: (inputs: LexicalInputs) => void;
  let failInputs!: (error: unknown) => void;
  const inputs = new Promise<LexicalInputs>((resolveInputs, rejectInputs) => {
    giveInputs = resolveInputs;
    failInputs = rejectInputs;
  });
  const inline = (): Promise<LexicalRest & { witness: LiteralIndex }> => readLexical(input, giveInputs);
  const rest = !beside
    ? inline()
    : new Promise<LexicalRest & { witness: LiteralIndex }>((resolveRest, rejectRest) => {
        let settled = false;
        const fallBack = (): void => {
          if (settled) return;
          settled = true;
          inline().then(resolveRest, rejectRest);
        };
        try {
          const thread = startThread("./lexical-thread", { lockstepLexical: input }, Math.max(64, Math.floor(getHeapStatistics().heap_size_limit / 1048576)));
          thread.on("message", (message: LexicalMessage) => {
            if (settled) return;
            if (message.type === "inputs") return giveInputs(message.inputs);
            if (message.type !== "rest") return fallBack();
            settled = true;
            resolveRest({ ...message.rest, witness: indexWitness(message.witness) });
            void thread.terminate();
          });
          thread.once("error", fallBack);
          thread.once("exit", fallBack);
        } catch {
          fallBack();
        }
      });
  // A failure is the caller's to see where it awaits `rest`; `inputs` fails with it instead of never settling.
  rest.catch(failInputs);
  inputs.catch(() => undefined);
  return { inputs, rest };
}

function entryText(entry: NonNullable<SdkModel["entry"]>): string {
  return entry.exportName ? `${entry.kind} ${entry.exportName}` : `${entry.kind} entry`;
}

/** python3 reads started before their readSdk (prestartPythonRead), by file list. Taken once, within a minute. */
const prestarted = new Map<string, { at: number; run: Promise<PythonExtraction | undefined> }>();
const PRESTART_TTL_MS = 60_000;

function pythonFilesKey(files: ReadonlyArray<{ path: string; rel: string }>): string {
  return files.map((file) => `${file.path}\t${file.rel}`).join("\n");
}

/** The python3 files readSdk hands the old Python extractor for these options. */
function pythonFilesOf(files: readonly SourceFile[], legacyMode: NonNullable<ReadOptions["legacy"]>): ReturnType<typeof legacyPythonFiles> {
  const present = [...new Set(files.map((file) => file.language))].sort();
  const legacyLanguages = present.filter((language) => legacyReads(language, legacyMode));
  return legacyLanguages.includes("python") ? legacyPythonFiles(files, legacyLanguages) : [];
}

/**
 * Starts the python3 reader of a Python source now, for a readSdk of the same root and options that runs later in
 * this thread (docs-check starts it before it parses the spec, so the subprocess runs while the spec loads).
 * readSdk takes the running read instead of starting its own; the answer is the same. A root that cannot be
 * listed starts nothing.
 */
export function prestartPythonRead(root: string, options: Pick<ReadOptions, "languages" | "maxFileBytes" | "legacy"> = {}): void {
  try {
    const listed = listSourceFiles(resolve(root), { ...(options.languages ? { languages: options.languages } : {}), ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}) });
    const pythonFiles = pythonFilesOf(listed.files, options.legacy ?? "dual");
    if (!pythonFiles.length) return;
    const key = pythonFilesKey(pythonFiles);
    if (!prestarted.has(key)) prestarted.set(key, { at: Date.now(), run: extractPythonFilesAsync(pythonFiles) });
  } catch {
    // readSdk lists the root again and reports what is wrong with it.
  }
}

function takePrestarted(files: ReadonlyArray<{ path: string; rel: string }>): Promise<PythonExtraction | undefined> | undefined {
  const key = pythonFilesKey(files);
  const entry = prestarted.get(key);
  if (!entry) return undefined;
  prestarted.delete(key);
  return Date.now() - entry.at <= PRESTART_TTL_MS ? entry.run : undefined;
}

/** Reads a local folder. Pure: no network, no child process of its own, no write outside the OS temp dir. */
export async function readSdk(root: string, options: ReadOptions = {}): Promise<ReadResult> {
  const started = performance.now();
  const absolute = resolve(root);
  const listed = listSourceFiles(absolute, { ...(options.languages ? { languages: options.languages } : {}), ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}) });
  const { otherLanguages, artifacts } = listed;
  const skipped = [...listed.skipped];
  const legacyMode = options.legacy ?? "dual";
  const notes: string[] = [];
  const files = listed.files;
  // The python3 reader first: it is the longest single step of a Python SDK (algoliasearch-client-python: 2.6 s
  // of 3), and nothing below needs its answer before step 4 collects it.
  const present = [...new Set(files.map((file) => file.language))].sort();
  const legacyLanguages = present.filter((language) => legacyReads(language, legacyMode));
  const pythonFiles = pythonFilesOf(files, legacyMode);
  // A read prestarted in this thread has no child to report: a worker's reads (onChild) always start their own.
  const pythonRun = pythonFiles.length ? ((!options.onChild ? takePrestarted(pythonFiles) : undefined) ?? extractPythonFilesAsync(pythonFiles, options.onChild)) : undefined;
  const repeated = new Set([...repeatedFiles(files, (language) => hasSyntaxFrontend(language) && !legacyReads(language, legacyMode))].map((file) => file.rel));
  if (repeated.size) {
    const names = [...repeated].sort();
    notes.push(`${names.length} file(s) repeat another file's content exactly (a second copy of the same module) and were not counted: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ", ..." : ""}.`);
  }
  const kind = options.kind ?? "sdk";
  const passThrough: SourceRef[] = [];
  const dispatchRead = new Set<string>();
  const unreached = new Set<string>();
  let declaredPaths: string[] | undefined;
  const programList = programsOf(files, present);

  // 1 to 3. The producers that scan text (the witness, the generator and the answer keys, the dialect packs, the
  // route tables, delegation: lexical.ts), in the order design section 4.7 fixes. Beside a program large
  // enough to pay for a thread they run in one of their own while step 5 reads the same files.
  const lexical = lexicalBeside(
    { root: absolute, files, repeated: [...repeated], present, kind, ...(options.label ? { label: options.label } : {}), ...(options.siblings?.length ? { siblings: options.siblings } : {}) },
    options.lexicalThread ?? (programList.length > 0 && files.reduce((sum, file) => sum + file.bytes, 0) >= LEXICAL_THREAD_BYTES),
  );
  const generatorKnown = lexical.inputs.then((inputs) => inputs.generator);

  // 4. Languages the old extractors still read, in one pass so their shared transport rules see every file. The
  // python3 reader is a child process, started above as soon as the files were listed and collected after
  // step 5, so it runs while every other producer reads the same files instead of before or between them.

  // 5. Languages with a syntax frontend: lowering, the evaluator and the client graph, one output per program.
  // Each program is read first as if its old reader runs (python3 found and done in time); a language whose old
  // reader did not run is read again below as with the frontend alone.
  const programs = programList.map((program) => {
    const expected = program.languages.every((language) => legacyReads(language, legacyMode));
    return { program, expected };
  });
  const firstReads: Array<{ read?: Awaited<ReturnType<typeof readProgram>>; error?: unknown }> = [];
  for (const { program, expected } of programs) {
    try {
      firstReads.push({ read: await readProgram(absolute, program, generatorKnown, expected, kind) });
    } catch (error) {
      firstReads.push({ error });
    }
  }

  const { generator, answerKeys } = await lexical.inputs;
  const { witness, signals, packs, pkg, outputs: lexicalOutputs, notes: lexicalNotes } = await lexical.rest;
  const outputs: ProducerOutput[] = [...lexicalOutputs];
  notes.push(...lexicalNotes);

  let legacy: LegacyExtraction | undefined;
  let legacyOutput: ProducerOutput | undefined;
  if (legacyLanguages.length) {
    const python = pythonRun ? ((await pythonRun) ?? null) : undefined;
    legacy = extractLegacy(absolute, { files, languages: legacyLanguages, ...(options.label ? { label: options.label } : {}), ...(python !== undefined ? { python } : {}) });
    legacyOutput = fromExtraction(legacy);
    passThrough.push(...publicPassThrough(legacy));
  }

  // A language whose old reader did not run (python3 missing or stopped) is read as with the frontend alone.
  const notRead = new Set(legacy?.notRead ?? []);
  const byRel = new Map(files.map((file) => [file.rel, file]));
  const recordFiles = new Map<string, boolean>();
  const records = (rel: string): boolean => {
    let known = recordFiles.get(rel);
    if (known === undefined) {
      const file = byRel.get(rel);
      known = file !== undefined && declaresRouteRecords(file);
      recordFiles.set(rel, known);
    }
    return known;
  };
  const tables = { records, shapes: new Set(outputs.filter((output) => output.producer === "table").flatMap((output) => output.requests.map((fact) => `${fact.site.file}|${fact.shape}`))) };
  for (const [at, { program, expected }] of programs.entries()) {
    const dual = program.languages.every((language) => legacyReads(language, legacyMode) && !notRead.has(language));
    try {
      const first = firstReads[at]!;
      if (dual === expected && !first.read) throw first.error;
      const read = dual === expected ? first.read! : await readProgram(absolute, program, generatorKnown, dual, kind);
      // While the old extractors also read a language, they decide what is unread there whenever they saw
      // anything in it: the evaluator adds the facts it read (which remove the old unread sites they
      // resolve) but not its own unread sites. Its unread sites count only where the old extractors are blind.
      // The frontend's own findings still win where it saw further (dualMerge).
      const merged = dual && legacyOutput && legacySaw(legacyOutput, program.languages) ? dualMerge(read.output, legacyOutput, program.languages, { quiet: read.quiet, bound: read.boundLines }, tables) : undefined;
      const output = merged?.output ?? read.output;
      if (merged && read.output.unread.length > output.unread.length) notes.push(`${program.languages.join(", ")}: ${read.output.unread.length - output.unread.length} unread site(s) of the evaluator not counted while the old extractors read the language`);
      if (merged?.dropped) notes.push(`${program.languages.join(", ")}: ${merged.dropped} fact(s) or unread site(s) of the old extractors dropped where the evaluator read further`);
      outputs.push(output);
      if (read.annotations.requests.length || read.annotations.unread.length) outputs.push(read.annotations);
      // A file the frontend could not read is skipped only when no old extractor reads it either.
      if (!dual) skipped.push(...read.skipped);
      passThrough.push(...read.passThrough);
      for (const at of read.dispatchRead) dispatchRead.add(`${at.file}:${at.line}`);
      for (const id of read.unreached) unreached.add(id);
      if (read.declaredPaths) declaredPaths = read.declaredPaths;
      notes.push(...read.notes);
    } catch (error) {
      // While the old extractors still read the language this is a lost producer, not a lost read.
      if (!dual) throw error;
      notes.push(`${program.languages.join(", ")}: the evaluator failed (${error instanceof Error ? error.message : String(error)}); read by the old extractors only`);
    }
  }
  for (const output of outputs) output.requests = withoutFormatVariants(output.requests);
  // The old extractors are a producer only when they ran for at least one language.
  if (legacyOutput && legacyLanguages.some((language) => !notRead.has(language))) {
    legacyOutput.requests = withoutShorterSpellings(legacyOutput.requests, outputs.flatMap((output) => output.requests));
    outputs.push(legacyOutput);
  }
  if (repeated.size) {
    for (const output of outputs) {
      output.requests = output.requests.filter((fact) => !repeated.has(fact.via[0]?.at.file ?? fact.site.file));
      output.unread = output.unread.filter((site) => !repeated.has(site.site.file));
    }
  }
  // A producer is listed in the model only when it read something: a fact, an unread site or a method.
  const contributed = outputs.filter((output) => output === legacyOutput || output.requests.length > 0 || output.unread.length > 0 || (output.methods?.length ?? 0) > 0);

  const identity: Parameters<typeof assemble>[0] = {
    source: root,
    label: options.label ?? pkg?.name ?? basename(absolute),
    kind,
    ...(pkg ? { package: pkg } : {}),
    languages: present,
    ...(generator && generator.name !== "unknown" ? { generator: { name: generator.name, ...(generator.version ? { version: generator.version } : {}), packs } } : {}),
  };
  const assembled = assemble(identity, contributed, { files, skipped, witness, answerKeys, ...(options.reference ? { reference: options.reference } : {}), otherLanguages, ms: 0, unreached });
  const dynamicDispatch = signals.dynamicDispatch.filter((at) => !dispatchRead.has(`${at.file}:${at.line}`));
  const grammarMissing = skipped.filter((file) => file.reason === "grammar-missing").map((file) => file.file);
  const judgment = judge(assembled, { files, otherLanguages, artifacts, ...(grammarMissing.length ? { grammarMissing } : {}), signals: { graphql: signals.graphql, dynamicDispatch, passThrough } });
  const model: SdkModel = {
    ...assembled,
    notes: [...notes, ...(legacy?.notes ?? []), ...assembled.notes],
    // The old extractors' coverage and wrappers, whenever they read a language: the routes view takes the coverage
    // where no client graph exists, and names their transport wrappers either way.
    ...(legacy && legacyLanguages.some((language) => !notRead.has(language))
      ? { legacyView: { wrappers: [...legacy.wrappers], coverage: { publicMethods: legacy.coverage.publicMethods, reached: legacy.coverage.reached, unreached: [...legacy.coverage.unreached], silentFiles: [...legacy.coverage.silentFiles] } } }
      : {}),
    stats: { ...assembled.stats, ms: Math.round(performance.now() - started) },
    ...(judgment.abstain ? { abstain: judgment.abstain } : {}),
  };
  // The index handed back answers pathLike() with the literals no fact or unread site accounts for.
  const data = witnessDataOf(witness);
  const left = new Set(unaccounted(witness.pathLike(), model.requests.filter((fact) => !hasNameGuess(fact)), model.unread));
  return { model, witness: indexWitness({ hits: data.hits, pathLike: data.pathLike.filter((id) => left.has(data.hits[id]!)) }), ...(declaredPaths ? { declaredPaths } : {}) };
}

export { readSdkIsolated, type IsolatedReadOptions } from "./isolate.js";
export { programFactsOf, requestsReachedBy, sendsOfFunction, type ProgramFactsOptions } from "./program.js";
