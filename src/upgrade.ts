import type { ApiIR } from "./ir.js";
import {
  buildLockfile,
  emptyLockfile,
  type Lockfile,
  type LockUnit,
} from "./lockfile.js";
import type { NamingOverlay } from "./client/names/overlay.js";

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
  lock: Lockfile;
}

export function applyUpgrade(
  api: ApiIR,
  current: Lockfile,
  policy: NamingOverlay | undefined,
  accept: string[] | "all",
): UpgradeReport {
  const fresh = buildLockfile(api, { naming: policy });
  const next = emptyLockfile();
  next.polishVersion = current.polishVersion;
  next.modelId = current.modelId;
  next.promptHash = current.promptHash;
  const pending: UpgradeChange[] = [];
  const accepted: UpgradeChange[] = [];
  const takeAll = accept === "all";
  const tokens = takeAll ? [] : accept;

  for (const [key, unit] of Object.entries(fresh.units)) {
    const old = current.units[key];
    if (!old) {
      next.units[key] = unit;
      continue;
    }
    // A changed source hash refreshes the prose (the fresh unit's docs and
    // hash) but not the name: the name is frozen like any other until accepted.
    const base = old.sourceHash === unit.sourceHash ? old : unit;
    const change = policyChange(old, unit);
    if (!change) {
      next.units[key] = base === old ? old : withName(unit, old);
      continue;
    }
    if (takeAll || matchesAccept(change, old, tokens)) {
      next.units[key] = {
        ...withName(base, unit),
        // The accepted name must reach the surface: the old pinned alias would
        // otherwise reserve the rejected spelling ahead of the ladder.
        alias: undefined,
      };
      accepted.push(change);
      continue;
    }
    next.units[key] = base === old ? old : withName(unit, old);
    pending.push(change);
  }

  return { pending, accepted, lock: next };
}

/** `target` carrying `name`'s resource, chain, method and alias. */
function withName(target: LockUnit, name: LockUnit): LockUnit {
  const out: LockUnit = { ...target, resource: name.resource, method: name.method, alias: name.alias };
  if (name.resourcePath) out.resourcePath = name.resourcePath;
  else delete out.resourcePath;
  return out;
}

function policyChange(old: LockUnit, next: LockUnit): UpgradeChange | undefined {
  if (old.method === next.method && old.resource === next.resource) return undefined;
  return {
    key: old.key,
    httpMethod: old.httpMethod ?? next.httpMethod,
    path: old.path ?? next.path,
    before: { method: old.method, resource: old.resource },
    after: { method: next.method, resource: next.resource },
  };
}

export function matchesAccept(change: UpgradeChange, unit: LockUnit, tokens: string[]): boolean {
  const id = operationIdFromKey(unit.key);
  const route = unit.httpMethod && unit.path ? `${unit.httpMethod} ${unit.path}` : undefined;
  for (const token of tokens) {
    if (token === unit.key || token === change.key) return true;
    if (route && token === route) return true;
    if (id && token === id) return true;
  }
  return false;
}

function operationIdFromKey(key: string): string | undefined {
  if (!key.startsWith("op:")) return undefined;
  const parts = key.slice(3).split(" ");
  return parts.at(-1);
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
