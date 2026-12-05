/**
 * Wire rows to root causes (design-pr8 3.4). One cause is one rule on one owner with the same
 * arguments, however many operations it reaches: a field removed from a shared component is one
 * cause. Reach is the cause's rows' operations, kept only when the owner type is in that operation's
 * request or response closure (GraphIndex), never by searching text for a name.
 */
import { createHash } from "node:crypto";
import { fingerprint } from "../../findings/fingerprint.js";
import type { Finding } from "../../findings/types.js";
import type { GraphIndex, TypeId } from "../../graph/types.js";
import type { OperationKey } from "../../match/key.js";
import type { WireCause, WireChange, WireLevel } from "../model.js";
import type { ArgRole } from "./model-table.js";
import { wireRule } from "./rules.js";
import { severityOf } from "./severity.js";

/** The finding code every wire cause carries. */
export const WIRE_FINDING_CODE = "LS-CHANGE-WIRE" as const;

const LEVEL_RANK: Readonly<Record<WireLevel, number>> = { info: 0, warning: 1, error: 2 };

/** Roles whose argument is specific to one operation: left out of the cause key. */
const OPERATION_ROLES: ReadonlySet<ArgRole> = new Set<ArgRole>(["status"]);

/** The arguments that identify the cause: operation-specific ones dropped, and the property path when the owner stands for it. */
export function causeArgs(change: WireChange): string[] {
  const rule = wireRule(change.rule);
  if (!rule || !change.argsRecovered) return [...change.args];
  const out: string[] = [];
  change.args.forEach((value, index) => {
    const role = rule.argRoles[index];
    if (role && OPERATION_ROLES.has(role)) return;
    if (role === "property" && change.owner) return;
    out.push(value);
  });
  return out;
}

/** The key one cause is made of: rule, owner type, owner path, the identifying arguments. */
export function causeKey(change: WireChange): string {
  return JSON.stringify([change.rule, change.owner?.type ?? "", change.owner?.path ?? [], causeArgs(change), change.argsRecovered ? "" : change.text]);
}

/**
 * The anchors of the kernel Finding a cause becomes: the owner type, its path and the cause's arguments.
 * A cause with no owner is named only by its rule and arguments, so when it reaches several operations
 * they are anchors too: otherwise an approval of "removed /alpha and /beta" (a baseline entry, kept across
 * pull requests) would also approve a later removal of /gamma and /delta.
 */
export function causeAnchors(cause: Pick<WireCause, "owner" | "args"> & Partial<Pick<WireCause, "operations">>): string[] {
  const anchors: string[] = [];
  if (cause.owner) anchors.push(`owner:${cause.owner.type}`, `path:${cause.owner.path.join("/")}`);
  cause.args.forEach((value, index) => anchors.push(`arg${index}:${value}`));
  if (!cause.owner && cause.operations && cause.operations.length > 1) for (const op of [...cause.operations].sort()) anchors.push(`op:${op}`);
  return anchors;
}

/** The fields of the kernel Finding a cause becomes, other than the claim and the evidence. Used here for the fingerprint and by the ChangeSet for makeFinding. */
export function causeFindingKey(cause: Pick<WireCause, "rule" | "owner" | "args" | "operations">): Pick<Finding, "code" | "kind" | "blame" | "subject" | "operationKey" | "anchors"> {
  return {
    code: WIRE_FINDING_CODE,
    kind: cause.rule,
    blame: "spec",
    subject: "spec",
    ...(cause.operations.length === 1 ? { operationKey: cause.operations[0]! } : {}),
    anchors: causeAnchors(cause),
  };
}

function inClosure(index: GraphIndex, key: OperationKey, type: TypeId, direction: WireChange["direction"]): boolean {
  if (!index.graph.operations.has(key)) return false;
  if (direction === "request") return index.requestClosure(key).has(type);
  if (direction === "response") return index.responseClosure(key).has(type);
  return index.requestClosure(key).has(type) || index.responseClosure(key).has(type);
}

export function groupCauses(changes: readonly WireChange[], context: { base: GraphIndex; head: GraphIndex }): WireCause[] {
  const groups = new Map<string, number[]>();
  changes.forEach((change, index) => {
    const key = causeKey(change);
    const rows = groups.get(key);
    if (rows) rows.push(index);
    else groups.set(key, [index]);
  });

  const causes: WireCause[] = [];
  for (const [key, rows] of groups) {
    const first = changes[rows[0]!]!;
    let level: WireLevel = first.level;
    for (const row of rows) if (LEVEL_RANK[changes[row]!.level] > LEVEL_RANK[level]) level = changes[row]!.level;
    const raw = [...new Set(rows.map((row) => changes[row]!.operationKey).filter((op): op is OperationKey => op !== undefined))];
    let operations = raw;
    const owner = first.owner;
    if (owner) {
      const kept = raw.filter((op) => inClosure(context.head, op, owner.type, first.direction) || inClosure(context.base, op, owner.type, first.direction));
      if (kept.length) operations = kept;
    }
    operations.sort();
    const args = causeArgs(first);
    const draft = { rule: first.rule, owner, args, operations };
    causes.push({
      id: `wc_${createHash("sha256").update(owner || operations.length < 2 ? key : `${key}${JSON.stringify(operations)}`).digest("hex").slice(0, 12)}`,
      rule: first.rule,
      level,
      direction: first.direction,
      severity: severityOf(wireRule(first.rule), level),
      ...(owner ? { owner } : {}),
      args,
      rows,
      operations,
      finding: fingerprint(causeFindingKey(draft)),
    });
  }
  return causes;
}
