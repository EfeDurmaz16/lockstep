// The one reader of a source (an SDK, a CLI or an MCP server): which requests it sends, read by the
// producers each language has today, assembled into one SdkModel and judged by one rule. Pure: no
// network, no write outside the OS temp dir. The old extractors still behind it run python3 for
// Python until the tree-sitter frontend replaces them (design 5.5).
import { basename, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { languageInfo, type LanguageId } from "../lang.js";
import { detectPackage, extractLegacy, type LegacyExtraction } from "../routes/extract.js";
import { assemble, type ProducerOutput } from "./assemble.js";
import { indexWitness, scanSources, unaccounted, witnessDataOf, type LiteralIndex } from "./claims/witness.js";
import { listSourceFiles } from "./files.js";
import { answerKeysOf, generatorOf } from "./inputs.js";
import { judge } from "./judge.js";
import { fromExtraction } from "./legacy/from-extraction.js";
import { hasNameGuess, type SdkModel, type SourceRef } from "./model.js";
import type { ReferenceModel } from "./reference.js";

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
}

export interface ReadResult {
  model: SdkModel;
  witness: LiteralIndex;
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

/** Reads a local folder. Pure: no network, no child process of its own, no write outside the OS temp dir. */
export async function readSdk(root: string, options: ReadOptions = {}): Promise<ReadResult> {
  const started = performance.now();
  const absolute = resolve(root);
  const listed = listSourceFiles(absolute, { ...(options.languages ? { languages: options.languages } : {}), ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}) });
  const { files, skipped, otherLanguages, artifacts } = listed;
  const { witness, signals } = scanSources(files);
  const generator = await generatorOf(absolute);
  const answerKeys = await answerKeysOf(absolute, generator);
  const present = [...new Set(files.map((file) => file.language))].sort();
  const outputs: ProducerOutput[] = [];

  // Producers, in the order design section 4.7 fixes. Strength, not order, decides a merge.
  // 1. Dialect packs for the fingerprinted generator (stage s2-dialects): runPack(pack, files) per pack.
  // 2. Route tables, and SDK delegation for a cli or mcp source (stage s3-tables).
  // 3. Languages with a syntax frontend (LANGUAGES[].frontend "ts-compiler" or "tree-sitter", stage s4):
  //    frontend.lower, resolveCalls, summarize, sendsOf and the client graph, one output per language.
  // 4. Languages still on the old extractors, read in one pass so their shared transport rules see every file.
  const legacyLanguages = present.filter((language) => languageInfo(language).frontend === "legacy-lexical");
  let legacy: LegacyExtraction | undefined;
  if (legacyLanguages.length) {
    legacy = extractLegacy(absolute, { files, languages: legacyLanguages, ...(options.label ? { label: options.label } : {}) });
    outputs.push(fromExtraction(legacy));
  }

  const pkg = detectPackage(absolute);
  const identity: Parameters<typeof assemble>[0] = {
    source: root,
    label: options.label ?? pkg?.name ?? basename(absolute),
    kind: options.kind ?? "sdk",
    ...(pkg ? { package: pkg } : {}),
    languages: present,
    ...(generator && generator.name !== "unknown" ? { generator: { name: generator.name, ...(generator.version ? { version: generator.version } : {}), packs: [] } } : {}),
  };
  const assembled = assemble(identity, outputs, { files, skipped, witness, answerKeys, ...(options.reference ? { reference: options.reference } : {}), otherLanguages, ms: 0 });
  const judgment = judge(assembled, { files, otherLanguages, artifacts, signals: { graphql: signals.graphql, dynamicDispatch: signals.dynamicDispatch, passThrough: publicPassThrough(legacy) } });
  const model: SdkModel = {
    ...assembled,
    notes: [...(legacy?.notes ?? []), ...assembled.notes],
    stats: { ...assembled.stats, ms: Math.round(performance.now() - started) },
    ...(judgment.abstain ? { abstain: judgment.abstain } : {}),
  };
  // The index handed back answers pathLike() with the literals no fact or unread site accounts for.
  const data = witnessDataOf(witness);
  const left = new Set(unaccounted(witness.pathLike(), model.requests.filter((fact) => !hasNameGuess(fact)), model.unread));
  return { model, witness: indexWitness({ hits: data.hits, pathLike: data.pathLike.filter((id) => left.has(data.hits[id]!)) }) };
}

export { readSdkIsolated, type IsolatedReadOptions } from "./isolate.js";
