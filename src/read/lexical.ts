// The producers of a read that scan file text and need no syntax tree: the witness scan, the generator
// fingerprint and the answer keys, the dialect packs, the route tables and SDK delegation (design 4.7, steps
// 1 to 3). One function of plain data, so readSdk can run it on its own thread or, beside a large program,
// in a thread of its own (lexical-thread.ts) while the frontend and the evaluator read the same files.
import { basename } from "node:path";
import type { LanguageId } from "../lang.js";
import { detectPackage } from "../routes/extract.js";
import type { ProducerOutput } from "./assemble.js";
import { scanSources, witnessDataOf, type LiteralIndex, type SourceSignals, type WitnessData } from "./claims/witness.js";
import { resolveDelegation } from "./delegate.js";
import { packNotes, packsFor } from "./dialects/registry.js";
import { runPack } from "./dialects/run.js";
import { dependenciesOf, type SourceFile } from "./files.js";
import { inputsOf, type GeneratorInfo } from "./inputs.js";
import type { SdkModel } from "./model.js";
import { readTables, TABLE_RULES } from "./tables.js";

export interface LexicalInput {
  /** The source folder, absolute. */
  root: string;
  files: SourceFile[];
  /** Paths of the files that repeat another file's content: left out of the witness scan. */
  repeated: string[];
  present: LanguageId[];
  kind: SdkModel["kind"];
  label?: string;
  siblings?: readonly SdkModel[];
}

/** What the programs need before the rest is done: the generator picks their sink rows. */
export interface LexicalInputs {
  generator: GeneratorInfo | undefined;
  answerKeys: Awaited<ReturnType<typeof inputsOf>>["answerKeys"];
}

export interface LexicalRest {
  signals: SourceSignals;
  /** The packs that ran, by id. */
  packs: string[];
  /** Packs, then the route tables, then delegation: the order readSdk lists producers in. */
  outputs: ProducerOutput[];
  notes: string[];
  pkg: ReturnType<typeof detectPackage>;
}

/** `inputs` is called as soon as the generator is known, before the packs run. */
export async function readLexical(input: LexicalInput, inputs: (known: LexicalInputs) => void): Promise<LexicalRest & { witness: LiteralIndex }> {
  const { root, files, present, kind } = input;
  const known = await inputsOf(root);
  inputs({ generator: known.generator, answerKeys: known.answerKeys });
  const generator = known.generator;
  const repeated = new Set(input.repeated);
  const { witness, signals } = scanSources(repeated.size ? files.filter((file) => !repeated.has(file.rel)) : files);
  const outputs: ProducerOutput[] = [];
  const notes: string[] = [];

  // Producers, in the order design section 4.7 fixes. Strength, not order, decides a merge.
  // 1. Dialect packs for the fingerprinted generator.
  const packs = packsFor(generator, present);
  for (const pack of packs) outputs.push(runPack(pack, files));
  notes.push(...packNotes(packs, generator));

  // 2. Route tables; the go-swagger pack already reads the operations the go-swagger table rule would.
  const rules = packs.some((pack) => pack.id === "go-swagger") ? TABLE_RULES.filter((rule) => rule.id !== "go-swagger-operation") : TABLE_RULES;
  outputs.push(readTables(files, rules));

  // 3. SDK delegation: a CLI or an MCP server through the siblings it was handed, and any source through its own
  // company's SDK packages that no sibling read (their calls are unread sites, never silence).
  const pkg = detectPackage(root);
  const ownNames = [input.label, pkg?.name, basename(root)].filter((name): name is string => name !== undefined);
  const readLines = new Set(outputs.flatMap((output) => output.requests.flatMap((fact) => [fact.site, ...fact.via.map((step) => step.at)].map((at) => `${at.file}:${at.line}`))));
  const cliOrMcp = kind === "cli" || kind === "mcp";
  const delegated = resolveDelegation(files, dependenciesOf(root), cliOrMcp ? (input.siblings ?? []) : [], { ownNames, onlyWithCommands: !cliOrMcp, readLines });
  outputs.push(delegated);
  if (delegated.sibling !== undefined) notes.push(`delegates to ${delegated.sibling}; ${delegated.unresolved.filter((call) => call.sibling === delegated.sibling).length} call(s) on it unresolved`);
  for (const dependency of delegated.unreadDependencies ?? []) {
    notes.push(`calls ${dependency.package}, the company's own SDK, ${dependency.calls} time(s); it was not read, so those calls are unread sites${cliOrMcp ? " (pass --sibling to read through it)" : ""}`);
  }
  return { witness, signals, packs: packs.map((pack) => pack.id), outputs, notes, pkg };
}

/** What lexical-thread.ts posts: the inputs first, then the rest with the witness as plain data. */
export type LexicalMessage = { type: "inputs"; inputs: LexicalInputs } | { type: "rest"; rest: LexicalRest; witness: WitnessData } | { type: "failed"; message: string };

export function restMessage(done: LexicalRest & { witness: LiteralIndex }): LexicalMessage {
  const { witness, ...rest } = done;
  return { type: "rest", rest, witness: witnessDataOf(witness) };
}
