import type { ApiIR, HttpMethod, Operation, OperationKind } from "./ir.js";
import { isNoiseSegment, isVersionSegment } from "./shape.js";

/** Closed list from the S1 train split. Roles under ~30 train pairs stay thin. */
export const CLOSED_ROLES = ["list", "get", "create", "update", "delete", "action"] as const;
export type ClosedRole = (typeof CLOSED_ROLES)[number];

export const TRAIN_ROLE_EVIDENCE: Record<ClosedRole, { train: number; signal: string; thin?: boolean }> = {
  list: { train: 1217, signal: "GET on a collection (last path segment is not a parameter); human leaf list" },
  get: { train: 840, signal: "GET on an item (last segment is a parameter); human leaf get or info" },
  create: { train: 706, signal: "POST on a collection; handwritten and Polar leaves are create, not post" },
  update: { train: 666, signal: "PUT or PATCH; handwritten leaf update" },
  delete: { train: 577, signal: "DELETE; handwritten leaf delete or remove" },
  action: { train: 734, signal: "POST on an item or a trailing verb segment; residual of non-CRUD leaves" },
};

export const THIN_ROLES = ["search", "add"] as const;

export interface Classification {
  role: ClosedRole;
  entity: string;
  parent?: string;
  action?: string;
  confidence: "high" | "medium" | "low";
  residual: boolean;
}

export interface ClassifyReport {
  operations: number;
  byRole: Record<ClosedRole, number>;
  residual: Array<{ path: string; method: string; reason: string }>;
}

export function pathForNaming(path: string): string {
  return path.split("#")[0]?.split("?")[0] ?? path;
}

export function staticPathSegments(path: string): string[] {
  const raw = pathForNaming(path).replace(/^\//, "").split("/").filter(Boolean);
  const out: string[] = [];
  for (const part of raw) {
    if (part.startsWith("{") && part.endsWith("}")) continue;
    for (const bit of part.split(".")) {
      if (!bit || isVersionSegment(bit) || isNoiseSegment(bit)) continue;
      out.push(bit);
    }
  }
  return out;
}

export function isRpcPath(path: string): boolean {
  const clean = pathForNaming(path);
  return !clean.includes("{") && clean.includes(".");
}

function lastIsParam(path: string): boolean {
  const last = pathForNaming(path).split("/").filter(Boolean).at(-1) ?? "";
  return last.startsWith("{") && last.endsWith("}");
}

export function roleFromHttp(method: HttpMethod, path: string): ClosedRole {
  if (/health|ready|livez|readyz/i.test(path)) return "action";
  const hasId = /\{[^}]+\}/.test(path);
  if (method === "get" && (!hasId || !lastIsParam(path))) return "list";
  if (method === "get") return "get";
  if (method === "post" && hasId && !lastIsParam(path)) return "action";
  if (method === "post" && (!hasId || !lastIsParam(path))) return "create";
  if (method === "patch" || method === "put") return "update";
  if (method === "delete") return "delete";
  return "action";
}

export function classify(op: Pick<Operation, "method" | "path" | "kind" | "id">): Classification {
  const segments = staticPathSegments(op.path);
  const role = roleFromHttp(op.method, op.path);
  if (isRpcPath(op.path) && segments.length) {
    const leaf = segments.at(-1) ?? "action";
    const entity = segments.at(-2) ?? leaf;
    const parent = segments.length > 2 ? segments.slice(0, -2).join(".") : undefined;
    const implied = roleFromLeaf(leaf);
    return {
      role: implied,
      entity,
      parent,
      action: implied === "action" ? leaf : undefined,
      confidence: "high",
      residual: implied === "action",
    };
  }
  if (role === "action" && segments.length >= 2) {
    const action = segments.at(-1) ?? "run";
    const entity = segments.at(-2) ?? action;
    const parent = segments.length > 2 ? segments.slice(0, -2).join(".") : undefined;
    return { role: "action", entity, parent, action, confidence: "high", residual: true };
  }
  const entity = segments.at(-1) ?? "root";
  const parent = segments.length > 1 ? segments.slice(0, -1).join(".") : undefined;
  return {
    role,
    entity,
    parent,
    confidence: role === op.kind ? "high" : "medium",
    residual: role === "action",
  };
}

function roleFromLeaf(leaf: string): ClosedRole {
  const value = leaf.replace(/_/g, "").toLowerCase();
  if (/^(list|listall|all)$/.test(value) || value.startsWith("list")) return "list";
  if (/^(get|retrieve|fetch|find|show|read|info)$/.test(value) || /^(get|retrieve|fetch|find)/.test(value)) return "get";
  if (/^(create|add|insert|new|post)$/.test(value) || value.startsWith("create")) return "create";
  if (/^(update|modify|replace|upsert|edit|patch|put)$/.test(value) || value.startsWith("update")) return "update";
  if (/^(delete|remove|destroy|del)$/.test(value) || value.startsWith("delete") || value.startsWith("remove")) return "delete";
  return "action";
}

export function classifyApi(ir: ApiIR): ClassifyReport {
  const byRole: Record<ClosedRole, number> = { list: 0, get: 0, create: 0, update: 0, delete: 0, action: 0 };
  const residual: ClassifyReport["residual"] = [];
  let operations = 0;
  for (const resource of ir.resources) {
    for (const op of resource.operations) {
      operations += 1;
      const row = classify(op);
      byRole[row.role] += 1;
      if (row.residual) residual.push({ path: op.path, method: op.method.toUpperCase(), reason: row.action ?? "action" });
    }
  }
  return { operations, byRole, residual };
}

export function formatClassify(report: ClassifyReport): string {
  const lines = [
    `classified ${report.operations} operations`,
    ...CLOSED_ROLES.map((role) => {
      const evidence = TRAIN_ROLE_EVIDENCE[role];
      return `${role} ${report.byRole[role]} (train ${evidence.train}; ${evidence.signal})`;
    }),
    `residual ${report.residual.length} (no closed role beyond action)`,
  ];
  return `${lines.join("\n")}\n`;
}

export function kindFromRole(role: ClosedRole): OperationKind {
  return role;
}
