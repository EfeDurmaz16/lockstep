import type { Operation } from "./ir.js";
import { authoredMethodField, authoredResourceField } from "./shape.js";
import { classify, staticPathSegments, type ClosedRole } from "./semantic-classify.js";
import { namesAgree, type SemanticPair } from "./semantic.js";

export interface NamingOverlay {
  resources?: Record<string, string>;
  methods?: Record<string, string>;
  errors?: Record<string, string>;
}

export interface NamedOperation {
  resource: string;
  method: string;
  role: ClosedRole;
  operationId: string;
}

const ROLE_LEAF: Record<Exclude<ClosedRole, "action">, string> = {
  list: "list",
  get: "get",
  create: "create",
  update: "update",
  delete: "delete",
};

export function camelSeg(raw: string): string {
  const parts = raw.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "root";
  return parts
    .map((part, i) => {
      const lower = part.toLowerCase();
      return i === 0 ? lower : `${lower[0]?.toUpperCase() ?? ""}${lower.slice(1)}`;
    })
    .join("");
}

export function pascalSeg(raw: string): string {
  const camel = camelSeg(raw);
  return `${camel[0]?.toUpperCase() ?? ""}${camel.slice(1)}`;
}

export function joinResource(segments: string[]): string {
  if (!segments.length) return "root";
  return segments.map((seg, i) => (i === 0 ? camelSeg(seg) : pascalSeg(seg))).join("");
}

export function nameOperation(op: Pick<Operation, "method" | "path" | "kind" | "id">, overlay?: NamingOverlay): NamedOperation {
  const row = classify(op);
  const parentSegs = row.parent ? row.parent.split(".") : [];
  const authoredResource = authoredResourceField(row.entity, op.id);
  const resource =
    authoredResource && parentSegs.length === 0
      ? authoredResource
      : joinResource([...parentSegs, row.entity]);
  const segments = staticPathSegments(op.path);
  const leaf = row.action ?? segments.at(-1) ?? "run";
  let method = row.role === "action" ? camelSeg(leaf) : ROLE_LEAF[row.role];
  if (row.role === "action") {
    const authoredMethod = authoredMethodField(row.entity, leaf, op.id);
    if (authoredMethod) method = authoredMethod;
  }
  if (row.role === "action" && segments.length <= 1 && (op.method === "get" || op.method === "delete")) {
    method = op.method;
  }
  const named = applyOverlay(resource, method, op, overlay);
  return { ...named, role: row.role, operationId: op.id };
}

function applyOverlay(
  resource: string,
  method: string,
  op: Pick<Operation, "method" | "path" | "id">,
  overlay?: NamingOverlay,
): { resource: string; method: string } {
  if (!overlay) return { resource, method };
  const resourceHit = overlay.resources?.[resource] ?? overlay.resources?.[op.id];
  const methodKey = `${op.method.toUpperCase()} ${op.path}`;
  const methodHit = overlay.methods?.[methodKey] ?? overlay.methods?.[op.id] ?? overlay.methods?.[`${resource}.${method}`];
  return { resource: resourceHit ?? resource, method: methodHit ?? method };
}

export function applyErrorOverlay(name: string, overlay?: NamingOverlay): string {
  return overlay?.errors?.[name] ?? name;
}

export function scoreNamedPairs(
  pairs: Array<Pick<SemanticPair, "human" | "ours" | "method" | "path" | "operationId" | "oursKind" | "split">>,
  overlay?: NamingOverlay,
): { heldOut: { agree: number; total: number }; overall: { agree: number; total: number } } {
  let heldAgree = 0;
  let heldTotal = 0;
  let agree = 0;
  for (const pair of pairs) {
    const named = nameOperation(
      { method: pair.method.toLowerCase() as Operation["method"], path: pair.path, kind: pair.oursKind, id: pair.operationId },
      overlay,
    );
    const ours = `${named.resource}.${named.method}`;
    const hit = namesAgree(ours, pair.human);
    if (hit) agree += 1;
    if (pair.split === "test") {
      heldTotal += 1;
      if (hit) heldAgree += 1;
    }
  }
  return { heldOut: { agree: heldAgree, total: heldTotal }, overall: { agree, total: pairs.length } };
}
