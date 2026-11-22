/**
 * `lockstep upgrade`: the names a fresh plan would give, against the names the
 * kit's lock pins. A pinned name moves only when its operation is accepted
 * (`--accept 'METHOD /path'`, the operationId, the unit key, or all). Lock
 * format 2: an operation unit pins one spelling per target; accepting a unit
 * takes the fresh plan's spellings on every target at once.
 */
import type { ApiIR } from "./ir.js";
import { lockFrom, type LockUnitV2, type LockV2 } from "./lock/v2.js";
import { planClient, type ClientConfig } from "./client/plan.js";
import { flatIdent } from "./client/names/solve.js";
import { camel } from "./client/names/words.js";
import { pinnedOperationUnit } from "./client/units.js";
import { indexGraph } from "./graph/index.js";
import { graphOfView } from "./graph/legacy.js";
import type { OperationKey } from "./match/key.js";

export interface UpgradeChange {
  key: string;
  httpMethod?: string;
  path?: string;
  before?: { method?: string; resource?: string };
  after?: { method?: string; resource?: string };
}

export interface UpgradeReport {
  pending: UpgradeChange[];
  accepted: UpgradeChange[];
  lock: LockV2;
}

/** An operation unit's canonical name as the report prints it: its resource chain joined, and its verb. */
function nameOf(unit: LockUnitV2): { method?: string; resource?: string } {
  if (!unit.canonical) return {};
  return { method: camel(unit.canonical.verb), resource: flatIdent(unit.canonical.resourcePath) };
}

function samePins(left: LockUnitV2, right: LockUnitV2): boolean {
  return JSON.stringify([left.canonical, left.symbols, left.pager ?? {}]) === JSON.stringify([right.canonical, right.symbols, right.pager ?? {}]);
}

/** `target` with `name`'s canonical name, spellings and pagers. */
function withName(target: LockUnitV2, name: LockUnitV2): LockUnitV2 {
  const { canonical: _canonical, pager: _pager, ...rest } = target;
  return {
    ...rest,
    ...(name.canonical ? { canonical: name.canonical } : {}),
    symbols: name.symbols,
    ...(name.pager ? { pager: name.pager } : {}),
  };
}

/** The docs and polish fields of `old`, kept while the contract is the one they were written for. */
function proseFor(fresh: LockUnitV2, old: LockUnitV2): LockUnitV2 {
  if (old.contract !== fresh.contract) return fresh;
  const { docs: _docs, ...rest } = fresh;
  return { ...rest, ...(old.docs ? { docs: old.docs } : {}), polishVersion: old.polishVersion, modelId: old.modelId, promptHash: old.promptHash };
}

/**
 * `config` is the generation's planner config (resolveInputs' client); the fresh plan is that config with no
 * lock. A changed contract refreshes the prose (polished docs travel only with an unchanged contract) but not
 * the name: the name stays pinned until accepted.
 */
export function applyUpgrade(api: ApiIR, current: LockV2, config: ClientConfig, accept: string[] | "all"): UpgradeReport {
  const graph = graphOfView(api);
  const index = indexGraph(graph);
  const fresh = lockFrom(planClient(graph, config), index);
  const next: LockV2 = { ...fresh, polishVersion: current.polishVersion, modelId: current.modelId, promptHash: current.promptHash, units: {} };
  const pending: UpgradeChange[] = [];
  const accepted: UpgradeChange[] = [];
  const takeAll = accept === "all";
  const tokens = takeAll ? [] : accept;

  for (const [key, unit] of Object.entries(fresh.units)) {
    const old = unit.kind === "operation" && unit.route
      ? pinnedOperationUnit(current, key, unit.route as OperationKey)
      : current.units[key]?.kind === unit.kind ? current.units[key] : undefined;
    if (!old) {
      next.units[key] = unit;
      continue;
    }
    const base = proseFor(unit, old);
    if (unit.kind !== "operation") {
      // Type and namespace spellings stay as the lock pins them.
      next.units[key] = withName(base, old);
      continue;
    }
    if (samePins(old, unit)) {
      next.units[key] = base;
      continue;
    }
    const change: UpgradeChange = {
      key,
      ...(unit.route ? routeOf(unit.route) : {}),
      before: nameOf(old),
      after: nameOf(unit),
    };
    if (takeAll || matchesAccept(change, unit, tokens)) {
      next.units[key] = base;
      accepted.push(change);
      continue;
    }
    next.units[key] = withName(base, old);
    pending.push(change);
  }
  return { pending, accepted, lock: next };
}

function routeOf(route: string): { httpMethod: string; path: string } {
  const space = route.indexOf(" ");
  const path = route.slice(space + 1).split("#")[0]!;
  return { httpMethod: route.slice(0, space), path };
}

/** A token accepts a unit by its key, its route (`METHOD /path`) or its operationId. */
export function matchesAccept(change: UpgradeChange, unit: LockUnitV2, tokens: string[]): boolean {
  const id = unit.key.startsWith("op:id:") ? unit.key.slice("op:id:".length) : undefined;
  const route = change.httpMethod && change.path ? `${change.httpMethod} ${change.path}` : undefined;
  for (const token of tokens) {
    if (token === unit.key || token === change.key) return true;
    if (route && token === route) return true;
    if (id && token === id) return true;
  }
  return false;
}

export function formatUpgrade(report: UpgradeReport): string {
  const lines = [
    `upgrade: ${report.accepted.length} accepted, ${report.pending.length} still frozen`,
  ];
  for (const row of [...report.accepted, ...report.pending]) {
    const route = row.httpMethod && row.path ? `${row.httpMethod} ${row.path}` : row.key;
    const before = row.before?.method ?? "?";
    const after = row.after?.method ?? "?";
    const mark = report.accepted.some((item) => item.key === row.key) ? "accepted" : "frozen";
    lines.push(`  ${mark} ${route}`);
    lines.push(`    ${before} -> ${after}`);
  }
  if (report.pending.length && !report.accepted.length) {
    lines.push("Nothing written. Pass --accept 'METHOD /path' or --accept-all.");
  }
  return `${lines.join("\n")}\n`;
}
