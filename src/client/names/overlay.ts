import type { Operation } from "../../ir.js";
import { authoredMethodField, authoredResourceField } from "../../shape.js";
import { classify, staticPathSegments, type ClosedRole } from "../../semantic-classify.js";
import { namesAgree, type SemanticPair } from "../../semantic.js";
import { operationKey, type NamePlan, type NamesConfig } from "./solve.js";

export interface NamingOverlay {
  resources?: Record<string, string>;
  methods?: Record<string, string>;
  errors?: Record<string, string>;
  /** The `names:` section of lockstep.yaml, carried to the naming engine. */
  names?: NamesConfig;
  /**
   * The naming engine's verdict for one API. When present it is the only
   * authority: every surface reads the resource and method from here, and the
   * path heuristics below are not consulted.
   */
  plan?: NamePlan;
}

export interface NamedOperation {
  resource: string;
  method: string;
  role: ClosedRole;
  operationId: string;
  /** Method spellings to try when an emitter owns the chosen word. Only set by the naming engine. */
  fallbacks?: readonly string[];
}

const ROLE_LEAF: Record<Exclude<ClosedRole, "action">, string> = {
  list: "list",
  get: "get",
  create: "create",
  update: "update",
  delete: "delete",
};

const AUTHORED_ROLE_VERBS: Record<Exclude<ClosedRole, "action">, readonly string[]> = {
  list: ["list", "listAll"],
  get: ["get", "retrieve", "fetch", "find", "show", "read"],
  create: ["create", "add", "insert"],
  update: ["update", "modify", "replace", "upsert", "edit"],
  delete: ["delete", "remove", "destroy"],
};

const UNINFLECTED_ENTITIES = new Set(["news", "series", "species", "status"]);
const IRREGULAR_ENTITIES = new Map([["statuses", "status"]]);

function singularEntity(raw: string, operationId: string): string {
  const lower = raw.toLowerCase();
  if (UNINFLECTED_ENTITIES.has(lower)) return raw;
  const irregular = IRREGULAR_ENTITIES.get(lower);
  if (irregular) return irregular;
  const candidates = [
    raw,
    ...(lower.endsWith("ies") ? [`${raw.slice(0, -3)}y`] : []),
    ...(lower.endsWith("es") ? [raw.slice(0, -2)] : []),
    ...(lower.endsWith("s") && !lower.endsWith("ss") ? [raw.slice(0, -1)] : []),
  ].filter((candidate, index, all) => candidate && all.indexOf(candidate) === index);
  const authored = operationId.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  const evidenced = candidates
    .filter((candidate) => authored.endsWith(candidate.replace(/[^A-Za-z0-9]/g, "").toLowerCase()))
    .sort((left, right) => right.length - left.length)[0];
  if (evidenced) return evidenced;
  if (lower.endsWith("ies")) return `${raw.slice(0, -3)}y`;
  if (lower.endsWith("sses")) return raw.slice(0, -2);
  if (lower.endsWith("s") && !lower.endsWith("ss")) return raw.slice(0, -1);
  return raw;
}

function authoredNestedVerb(
  role: Exclude<ClosedRole, "action">,
  operationId: string,
): string | undefined {
  const compact = operationId.replace(/[^A-Za-z0-9]/g, "");
  const lower = compact.toLowerCase();
  return AUTHORED_ROLE_VERBS[role].find((verb) => lower.startsWith(verb.toLowerCase()));
}

/**
 * A nested collection is part of its stable top-level resource, not a new
 * client namespace assembled from path fragments. Keep the nested entity in
 * the method so the flattened surface remains readable and collision-safe.
 */
function nestedCollectionName(
  row: ReturnType<typeof classify>,
  op: Pick<Operation, "id" | "stream">,
): { resource: string; method: string } | undefined {
  const parents = row.parent?.split(".").filter(Boolean) ?? [];
  // A declared stream owns its full route namespace. The stream helpers live on
  // that namespace, so flattening /ticks/stream like an ordinary nested list
  // would move ticksStream.stream() to ticks.stream().
  if (op.stream || !parents.length || row.role === "action") return undefined;
  const resource = joinResource([parents[0]!]);
  const verb = authoredNestedVerb(row.role, op.id) ?? ROLE_LEAF[row.role];
  const entity = row.role === "list" ? row.entity : singularEntity(row.entity, op.id);
  return { resource, method: `${camelSeg(verb)}${pascalSeg(entity)}` };
}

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
  const named = applyNamingOverlay(resource, method, op, overlay);
  return { ...named, role: row.role, operationId: op.id };
}

/** Opinionated generated-surface name. The lexical name remains separately
 * measurable against the mined corpus; every sold surface consumes this name
 * through SurfacePlan. */
export function nameSurfaceOperation(
  op: Pick<Operation, "method" | "path" | "kind" | "id" | "stream">,
  overlay?: NamingOverlay,
): NamedOperation {
  const planned = overlay?.plan?.byKey.get(operationKey(op));
  if (planned) {
    return {
      resource: planned.resource,
      method: planned.method,
      role: planned.role,
      operationId: op.id,
      fallbacks: planned.fallbacks,
    };
  }
  const row = classify(op);
  const nested = nestedCollectionName(row, op);
  if (!nested) return nameOperation(op, overlay);
  const named = applyNamingOverlay(nested.resource, nested.method, op, overlay);
  return { ...named, role: row.role, operationId: op.id };
}

function applyNamingOverlay(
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
