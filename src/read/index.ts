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
import { extractPythonFilesAsync } from "../routes/extract-python.js";
import { assemble, type ProducerOutput } from "./assemble.js";
import { indexWitness, unaccounted, witnessDataOf, type LiteralIndex } from "./claims/witness.js";
import { resolveCalls } from "./eval/callgraph.js";
import { sendsOf, summarize } from "./eval/summaries.js";
import type { ProgramFacts } from "./facts.js";
import { listSourceFiles, type SourceFile } from "./files.js";
import { lowerTree } from "./frontends/treesitter.js";
import { lowerTypeScript } from "./frontends/ts.js";
import { CLIENT_GRAPH_LANGUAGES, clientGraph, reachedRequests } from "./graph/client-graph.js";
import { declaredSurface, entryOf, hasDeclarations, type DeclaredSurface } from "./graph/entry.js";
import { startThread } from "./isolate.js";
import type { GeneratorInfo } from "./inputs.js";
import { judge } from "./judge.js";
import { readLexical, type LexicalInput, type LexicalInputs, type LexicalMessage, type LexicalRest } from "./lexical.js";
import { fromExtraction } from "./legacy/from-extraction.js";
import { hasNameGuess, type SdkModel, type SkippedFile, type SourceRef, type UnreadSite } from "./model.js";
import type { ReferenceModel } from "./reference.js";
import { sinkRowsOf } from "./sinks/index.js";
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
   * legacy (python and go), next to the syntax frontends. "off": they read no language that has a syntax
   * frontend; java, php and ruby still go through them. TypeScript and JavaScript are off in both modes.
   */
  legacy?: "dual" | "off";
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

/** One program the syntax frontends read: TypeScript and JavaScript together (imports cross them), else one language. */
interface Program {
  languages: LanguageId[];
  files: SourceFile[];
}

function programsOf(files: readonly SourceFile[], languages: readonly LanguageId[]): Program[] {
  const out: Program[] = [];
  const compiler = languages.filter((language) => languageInfo(language).frontend === "ts-compiler");
  if (compiler.length) out.push({ languages: compiler, files: files.filter((file) => compiler.includes(file.language)) });
  for (const language of languages) {
    if (languageInfo(language).frontend === "tree-sitter") out.push({ languages: [language], files: files.filter((file) => file.language === language) });
  }
  return out;
}

/** The facts of one program, and the files its frontend could not read at all (a missing grammar). */
async function lowerProgram(program: Program): Promise<{ facts: ProgramFacts; skipped: SkippedFile[]; missing?: string }> {
  const [first] = program.languages;
  if (languageInfo(first!).frontend === "ts-compiler") return { facts: lowerTypeScript(program.files, program.languages.includes("ts") ? "ts" : "js"), skipped: [] };
  const lowered = await lowerTree(first!, program.files);
  return { facts: lowered.facts, skipped: lowered.skipped, ...(lowered.grammarMissing ? { missing: lowered.grammarMissing } : {}) };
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
 * The evaluator over one program (design 4.7, step 4): call graph, summaries, request facts at public
 * methods, the entry and the client graph. Public pass-through wrappers are generic-client evidence.
 */
async function readProgram(
  root: string,
  program: Program,
  generatorKnown: Promise<GeneratorInfo | undefined>,
  dual: boolean,
  kind: SdkModel["kind"],
): Promise<{ output: ProducerOutput; skipped: SkippedFile[]; passThrough: SourceRef[]; dispatchRead: SourceRef[]; unreached: string[]; notes: string[]; declaredPaths?: string[] }> {
  // The package's declarations are read beside the lowering and the evaluator, and collected for the entry.
  const declaring = declaredBeside(root, program);
  const { facts, skipped, missing } = await lowerProgram(program);
  const notes = missing ? [`${program.languages.join(", ")}: grammar missing (${missing}); ${dual ? "read by the old extractors only" : "its files are skipped"}`] : [];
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
    skipped,
    passThrough: sent.passThrough,
    dispatchRead: readDispatch(facts),
    unreached,
    notes,
    ...(facts.language === "ts" || facts.language === "js" ? { declaredPaths: declared?.callPaths ?? [] } : {}),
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
  const pythonFiles = legacyLanguages.includes("python") ? legacyPythonFiles(files, legacyLanguages) : [];
  const pythonRun = pythonFiles.length ? extractPythonFilesAsync(pythonFiles) : undefined;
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
  for (const [at, { program, expected }] of programs.entries()) {
    const dual = program.languages.every((language) => legacyReads(language, legacyMode) && !notRead.has(language));
    try {
      const first = firstReads[at]!;
      if (dual === expected && !first.read) throw first.error;
      const read = dual === expected ? first.read! : await readProgram(absolute, program, generatorKnown, dual, kind);
      // While the old extractors also read a language, they decide what is unread there whenever they saw
      // anything in it: the evaluator adds the facts it read (which remove the old unread sites they
      // resolve) but not its own unread sites. Its unread sites count only where the old extractors are blind.
      const output = dual && legacyOutput && legacySaw(legacyOutput, program.languages) ? { ...read.output, unread: [] } : read.output;
      if (output !== read.output && read.output.unread.length) notes.push(`${program.languages.join(", ")}: ${read.output.unread.length} unread site(s) of the evaluator not counted while the old extractors read the language`);
      outputs.push(output);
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
  // The old extractors are a producer only when they ran for at least one language.
  if (legacyOutput && legacyLanguages.some((language) => !notRead.has(language))) outputs.push(legacyOutput);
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
    // The languages only the old extractors read keep their coverage and wrappers in the routes view.
    ...(legacy && legacyLanguages.some((language) => !hasSyntaxFrontend(language))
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
