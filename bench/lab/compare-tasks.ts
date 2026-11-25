import type { ApiIR, Operation, Resource } from "../../src/ir.js";
import { exampleValue, seedId, seedRecord } from "../../src/legacy-emit/reference-values.js";
import { isNoiseSegment, isVersionSegment } from "../../src/shape.js";

export const COMPARE_TASK_KINDS = [
  "read",
  "list-filter",
  "cursor",
  "nested",
  "create-read",
  "missing",
  "rate-limit",
] as const;

export type CompareTaskKind = (typeof COMPARE_TASK_KINDS)[number];

export interface CompareTask {
  kind: CompareTaskKind;
  ask: string;
  operationId: string;
  resource: string;
  method: string;
  path: string;
  id?: string | number | boolean;
  missingId: string;
  filter?: { name: string; value: unknown };
  cursorParam?: string;
  limitParam?: string;
  createBody?: unknown;
  createGetOperationId?: string;
}

const PAGE_QUERY = new Set([
  "cursor",
  "page",
  "offset",
  "starting_after",
  "after",
  "limit",
  "per_page",
  "page_size",
  "pageSize",
]);

const SKIP_RESOURCE = /^(health|ready|live|openapi|well-known)$/i;

function isProbe(op: Operation): boolean {
  return /health|ready|livez|readyz/i.test(`${op.id} ${op.path}`);
}

function usable(resource: Resource, op: Operation): boolean {
  return !isProbe(op) && !SKIP_RESOURCE.test(resource.name);
}

function rowsOf(ir: ApiIR): Array<{ resource: Resource; op: Operation }> {
  return ir.resources.flatMap((resource) => resource.operations.map((op) => ({ resource, op })));
}

export function isNestedPath(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  let staticBefore = false;
  let seenParam = false;
  for (const part of parts) {
    if (isVersionSegment(part) || isNoiseSegment(part)) continue;
    if (part.startsWith("{") && part.endsWith("}")) {
      if (staticBefore) seenParam = true;
      continue;
    }
    if (seenParam) return true;
    staticBefore = true;
  }
  return false;
}

function missingIdFor(id: string | number | boolean | undefined): string {
  if (typeof id === "number") return "999999001";
  return "__lockstep_missing__";
}

export function deriveCompareTasks(ir: ApiIR): CompareTask[] {
  const rows = rowsOf(ir);
  const out: CompareTask[] = [];
  const read = rows.find(({ resource, op }) => usable(resource, op) && op.kind === "get" && op.pathParams.length >= 1);
  const filter = rows.find(({ resource, op }) => {
    if (!usable(resource, op) || op.kind !== "list") return false;
    return op.queryParams.some((param) => !PAGE_QUERY.has(param.name));
  });
  const cursor = rows.find(
    ({ resource, op }) => usable(resource, op) && op.kind === "list" && op.pagination?.style === "cursor",
  );
  const nested = rows.find(({ resource, op }) => usable(resource, op) && isNestedPath(op.path));
  const createRead = ir.resources
    .map((resource) => {
      const create = resource.operations.find((op) => usable(resource, op) && op.kind === "create");
      const get = resource.operations.find((op) => usable(resource, op) && op.kind === "get" && op.pathParams.length >= 1);
      return create && get ? { resource, create, get } : undefined;
    })
    .find((row) => row);

  const push = (kind: CompareTaskKind, task: Omit<CompareTask, "kind" | "ask" | "missingId"> & { ask?: string }) => {
    const id = task.id;
    out.push({
      kind,
      ask: task.ask ?? askFor(kind, task.resource),
      missingId: missingIdFor(id),
      ...task,
    });
  };

  if (read) {
    const id = seedId(read.resource, 1, ir.schemas);
    push("read", {
      operationId: read.op.id,
      resource: read.resource.name,
      method: read.op.method,
      path: read.op.path,
      id,
    });
  }

  if (filter) {
    const param = filter.op.queryParams.find((item) => !PAGE_QUERY.has(item.name));
    if (param) {
      const seeded = seedRecord(filter.resource, 1, ir.schemas);
      const value = seeded[param.name] ?? exampleValue(param.schema, param.name, 1, ir.schemas);
      push("list-filter", {
        operationId: filter.op.id,
        resource: filter.resource.name,
        method: filter.op.method,
        path: filter.op.path,
        filter: { name: param.name, value },
      });
    }
  }

  if (cursor) {
    push("cursor", {
      operationId: cursor.op.id,
      resource: cursor.resource.name,
      method: cursor.op.method,
      path: cursor.op.path,
      cursorParam: cursor.op.pagination?.param,
      limitParam: cursor.op.pagination?.limitParam ?? "limit",
    });
  }

  if (nested) {
    const parent =
      ir.resources.find((resource) => nested.op.path.includes(`/${resource.name}/`) || nested.op.path.includes(`/${resource.singular}/`)) ??
      nested.resource;
    push("nested", {
      operationId: nested.op.id,
      resource: nested.resource.name,
      method: nested.op.method,
      path: nested.op.path,
      id: seedId(parent, 1, ir.schemas),
    });
  }

  if (createRead) {
    push("create-read", {
      operationId: createRead.create.id,
      resource: createRead.resource.name,
      method: createRead.create.method,
      path: createRead.create.path,
      createBody: createRead.create.body ? exampleValue(createRead.create.body, "body", 1, ir.schemas) : {},
      createGetOperationId: createRead.get.id,
    });
  }

  if (read) {
    const id = seedId(read.resource, 1, ir.schemas);
    push("missing", {
      operationId: read.op.id,
      resource: read.resource.name,
      method: read.op.method,
      path: read.op.path,
      id,
    });
    push("rate-limit", {
      operationId: read.op.id,
      resource: read.resource.name,
      method: read.op.method,
      path: read.op.path,
      id,
    });
  }

  return out;
}

function askFor(kind: CompareTaskKind, resource: string): string {
  switch (kind) {
    case "read":
      return `Read one ${resource} record.`;
    case "list-filter":
      return `List ${resource} with a filter.`;
    case "cursor":
      return `Follow the cursor to the next page of ${resource}.`;
    case "nested":
      return `Fetch the nested ${resource} collection.`;
    case "create-read":
      return `Create a ${resource} record then read it back.`;
    case "missing":
      return `Read a ${resource} id that does not exist.`;
    case "rate-limit":
      return `Call a ${resource} read that is rate limited.`;
  }
}
