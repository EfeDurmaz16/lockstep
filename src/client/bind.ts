/**
 * Bind (design-pr3 3.10 and 4.16): after the emitters ran, check that each one
 * emitted exactly the symbols the model planned. Each emitter reports what it
 * wrote through a collector (one EmittedSymbol where it writes a method, a
 * command, a tool or a docs anchor); bind compares that account with the
 * model's names and throws BindError before any file is written.
 *
 * A symbol the ledger omits for a target is expected to be absent: the model
 * holds no name for it there. A target no collector reported for is not
 * checked. This checks the emitter's own account, not parsed output (cut C6);
 * PR 6 and PR 7 replace the collectors with a public-surface export.
 *
 * Pure: no file read, no environment.
 */
import type { TypeId } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import type { OpBinding } from "../wirekit/protocol.js";
import type { ClientModel } from "./model.js";
import type { TargetId } from "./targets/registry.js";

export interface EmittedSymbol {
  key: OperationKey;
  /** The chain the emitter wrote, as TargetSymbol.path spells it. */
  path: readonly string[];
  /** The pager it wrote beside the method, if any, as PageStrategy.symbols[target].path spells it. */
  pager?: readonly string[];
  /**
   * How a kernel host calls it, when only the emitter knows (a native pack's call shape, design-pr6 A10).
   * surfaceManifestOf uses it in place of the binding it derives from the model. bind does not read it.
   */
  binding?: OpBinding;
}

export interface EmittedSymbols {
  target: TargetId;
  operations: readonly EmittedSymbol[];
  types?: readonly { id: TypeId; name: string }[];
}

export interface BindProblem {
  target: TargetId;
  key?: OperationKey;
  type?: TypeId;
  planned: string;
  emitted?: string;
  kind: "missing" | "differs" | "unplanned";
}

function problemLine(problem: BindProblem): string {
  const subject = problem.key ?? problem.type ?? "?";
  switch (problem.kind) {
    case "missing": return `${problem.target}: ${subject} was planned as ${problem.planned} and not emitted`;
    case "differs": return `${problem.target}: ${subject} was planned as ${problem.planned} and emitted as ${problem.emitted}`;
    case "unplanned": return `${problem.target}: ${subject} was emitted as ${problem.emitted} and the model plans ${problem.planned || "nothing"}`;
  }
}

export class BindError extends Error {
  readonly problems: readonly BindProblem[];
  constructor(problems: readonly BindProblem[]) {
    const shown = problems.slice(0, 20).map(problemLine);
    const more = problems.length > shown.length ? [`... and ${problems.length - shown.length} more`] : [];
    super(`the emitters did not write the planned names:\n${[...shown, ...more].map((line) => `  ${line}`).join("\n")}`);
    this.name = "BindError";
    this.problems = Object.freeze([...problems]);
  }
}

function joinedPath(path: readonly string[] | undefined): string {
  return path ? path.join(" ") : "";
}

function bindOperations(model: ClientModel, set: EmittedSymbols, problems: BindProblem[]): void {
  const target = set.target;
  const emitted = new Map<OperationKey, EmittedSymbol>();
  for (const symbol of set.operations) {
    const contract = model.operations.get(symbol.key);
    const planned = contract?.names[target];
    if (!planned) {
      problems.push({ target, key: symbol.key, planned: "", emitted: joinedPath(symbol.path), kind: "unplanned" });
      continue;
    }
    if (emitted.has(symbol.key)) {
      problems.push({ target, key: symbol.key, planned: joinedPath(planned.path), emitted: joinedPath(symbol.path), kind: "unplanned" });
      continue;
    }
    emitted.set(symbol.key, symbol);
  }
  for (const contract of model.operations.values()) {
    const planned = contract.names[target];
    // Omitted on this target by the ledger: nothing to emit.
    if (!planned) continue;
    const symbol = emitted.get(contract.key);
    if (!symbol) {
      problems.push({ target, key: contract.key, planned: joinedPath(planned.path), kind: "missing" });
      continue;
    }
    if (joinedPath(symbol.path) !== joinedPath(planned.path)) {
      problems.push({ target, key: contract.key, planned: joinedPath(planned.path), emitted: joinedPath(symbol.path), kind: "differs" });
    }
    const pager = contract.page?.symbols[target];
    if (pager && !symbol.pager) problems.push({ target, key: contract.key, planned: joinedPath(pager.path), kind: "missing" });
    else if (!pager && symbol.pager) problems.push({ target, key: contract.key, planned: "", emitted: joinedPath(symbol.pager), kind: "unplanned" });
    else if (pager && symbol.pager && joinedPath(pager.path) !== joinedPath(symbol.pager)) {
      problems.push({ target, key: contract.key, planned: joinedPath(pager.path), emitted: joinedPath(symbol.pager), kind: "differs" });
    }
  }
}

function bindTypes(model: ClientModel, set: EmittedSymbols, problems: BindProblem[]): void {
  if (!set.types) return;
  const target = set.target;
  const emitted = new Map(set.types.map((row) => [row.id, row.name] as const));
  for (const [id, name] of emitted) {
    const planned = model.types.get(id)?.names[target];
    if (!planned) problems.push({ target, type: id, planned: "", emitted: name, kind: "unplanned" });
    else if (planned.name !== name) problems.push({ target, type: id, planned: planned.name, emitted: name, kind: "differs" });
  }
  for (const symbol of model.types.values()) {
    const planned = symbol.names[target];
    if (planned && !emitted.has(symbol.id)) problems.push({ target, type: symbol.id, planned: planned.name, kind: "missing" });
  }
}

/**
 * Throws BindError when a planned symbol was not emitted, was emitted under
 * another spelling, or an emitter produced a symbol the model does not hold.
 */
export function bind(model: ClientModel, emitted: readonly EmittedSymbols[]): void {
  const problems: BindProblem[] = [];
  for (const set of emitted) {
    bindOperations(model, set, problems);
    bindTypes(model, set, problems);
  }
  if (problems.length) throw new BindError(problems);
}
