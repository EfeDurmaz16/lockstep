// Programs as the syntax frontends read them, and the requests one function reaches. Thin exports over
// what readSdk already does (design PR 9 section 2, row 5): the hand-built surface audit needs the
// declarations of tools and commands (ProgramFacts) and the requests each handler sends.
import { languageInfo, type LanguageId } from "../lang.js";
import { resolveCalls } from "./eval/callgraph.js";
import { emitSend, implOf, summarize } from "./eval/summaries.js";
import type { FnIR, ProgramFacts } from "./facts.js";
import { listSourceFiles, type SourceFile } from "./files.js";
import { lowerTree } from "./frontends/treesitter.js";
import { lowerTypeScript } from "./frontends/ts.js";
import type { ReadResult } from "./index.js";
import type { GeneratorInfo } from "./inputs.js";
import type { RequestFact, SkippedFile } from "./model.js";
import { sinkRowsOf } from "./sinks/index.js";

/** One program the syntax frontends read: TypeScript and JavaScript together (imports cross them), else one language. */
export interface Program {
  languages: LanguageId[];
  files: SourceFile[];
}

export function programsOf(files: readonly SourceFile[], languages: readonly LanguageId[]): Program[] {
  const out: Program[] = [];
  const compiler = languages.filter((language) => languageInfo(language).frontend === "ts-compiler");
  if (compiler.length) out.push({ languages: compiler, files: files.filter((file) => compiler.includes(file.language)) });
  for (const language of languages) {
    if (languageInfo(language).frontend === "tree-sitter") out.push({ languages: [language], files: files.filter((file) => file.language === language) });
  }
  return out;
}

/** The facts of one program, and the files its frontend could not read at all (a missing grammar). */
export async function lowerProgram(program: Program): Promise<{ facts: ProgramFacts; skipped: SkippedFile[]; missing?: string }> {
  const [first] = program.languages;
  if (languageInfo(first!).frontend === "ts-compiler") return { facts: lowerTypeScript(program.files, program.languages.includes("ts") ? "ts" : "js"), skipped: [] };
  const lowered = await lowerTree(first!, program.files);
  return { facts: lowered.facts, skipped: lowered.skipped, ...(lowered.grammarMissing ? { missing: lowered.grammarMissing } : {}) };
}

export interface ProgramFactsOptions {
  /** Default: every language present. */
  languages?: LanguageId[];
  /** Default 64 MiB; larger files are skipped by the listing, as readSdk skips them. */
  maxFileBytes?: number;
}

/**
 * The facts of every program under a local folder, one per syntax frontend, listed as readSdk lists them.
 * A language with no syntax frontend (Java, PHP, Ruby, C# today) yields no program; its files are still in
 * `files`. A program whose grammar is missing yields facts with no functions. Pure: no network, no child process.
 */
export async function programFactsOf(root: string, options: ProgramFactsOptions = {}): Promise<{ facts: ProgramFacts[]; files: SourceFile[] }> {
  const listed = listSourceFiles(root, { ...(options.languages ? { languages: options.languages } : {}), ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}) });
  const present = [...new Set(listed.files.map((file) => file.language))].sort();
  const facts: ProgramFacts[] = [];
  for (const program of programsOf(listed.files, present)) facts.push((await lowerProgram(program)).facts);
  return { facts, files: listed.files };
}

/**
 * The request facts of a read that one function emits itself: the fact's impl names the function and its
 * first step sits inside the function's lines. A request the function reaches only through another function
 * that emits it (a public method of the same program) is kept by that inner function (sendsOf keeps the one
 * nearest the sink), so it is not listed here; requestsReachedBy follows those. The function is given as its
 * FnIR (from programFactsOf), not as its id: an id is "<file>#<qualified name>[~n]" and the qualified name of a
 * nested function is not the impl a fact carries.
 */
export function sendsOfFunction(read: ReadResult, fn: Pick<FnIR, "file" | "name" | "owner" | "at" | "endLine">): RequestFact[] {
  const impl = implOf(fn as FnIR);
  return read.model.requests.filter((fact) => {
    if (fact.impl !== impl) return false;
    const first = fact.via[0]?.at ?? fact.site;
    return first.file === fn.file && first.line >= fn.at.line && first.line <= fn.endLine;
  });
}

/**
 * Every request each function of one program reaches, through any call chain the evaluator resolves, as the
 * facts that function would emit (impl is the function). Summaries are computed once; the returned lookup is
 * cheap. The fact ids differ from the read's own facts for a request a nearer function keeps (the id hashes
 * the impl); match them on site and shape. Unknown ids give [].
 */
export function requestsReachedBy(facts: ProgramFacts, generator?: GeneratorInfo): (fnId: string) => RequestFact[] {
  const rows = sinkRowsOf(facts.language, generator);
  const graph = resolveCalls(facts, rows);
  const summaries = summarize(facts, graph, rows);
  const byId = new Map(facts.fns.map((fn) => [fn.id, fn]));
  const cache = new Map<string, RequestFact[]>();
  return (fnId) => {
    const known = cache.get(fnId);
    if (known) return known;
    const fn = byId.get(fnId);
    const summary = summaries.get(fnId);
    const out: RequestFact[] = [];
    if (fn && summary) {
      const ids = new Set<string>();
      for (const send of summary.sends) {
        for (const fact of emitSend(facts, fn, send).requests) {
          if (ids.has(fact.id)) continue;
          ids.add(fact.id);
          out.push(fact);
        }
      }
    }
    cache.set(fnId, out);
    return out;
  };
}
