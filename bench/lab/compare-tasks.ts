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

/**
 * The tasks with ids and filter values the running server holds. deriveCompareTasks reads them off
 * the spec, as the reference server before the stand-in seeded its records (seedId); the stand-in
 * seeds its own, so each id is taken from the first row the resource's list returns, and a filter
 * value from that row. A task whose list cannot be read keeps the value it had.
 */
export async function seatCompareTasks(tasks: readonly CompareTask[], ir: ApiIR, list: (path: string) => Promise<unknown>): Promise<CompareTask[]> {
  const rowsCache = new Map<string, Record<string, unknown> | undefined>();
  const firstRow = async (resourceName: string): Promise<Record<string, unknown> | undefined> => {
    if (rowsCache.has(resourceName)) return rowsCache.get(resourceName);
    const resource = ir.resources.find((one) => one.name === resourceName);
    const op = resource?.operations.find((one) => one.kind === "list" && one.pathParams.length === 0);
    let row: Record<string, unknown> | undefined;
    if (op) {
      try {
        const body = await list(op.path);
        const items = Array.isArray(body) ? body : body && typeof body === "object" ? Object.values(body as Record<string, unknown>).find(Array.isArray) : undefined;
        const first = Array.isArray(items) ? items[0] : undefined;
        row = first && typeof first === "object" ? (first as Record<string, unknown>) : undefined;
      } catch {
        row = undefined;
      }
    }
    rowsCache.set(resourceName, row);
    return row;
  };
  const idOf = (row: Record<string, unknown> | undefined): string | number | undefined => (typeof row?.id === "string" || typeof row?.id === "number" ? row.id : undefined);
  const out: CompareTask[] = [];
  for (const task of tasks) {
    if (task.kind === "nested") {
      const parent = ir.resources.find((resource) => task.path.includes(`/${resource.name}/`) || task.path.includes(`/${resource.singular}/`));
      const id = parent ? idOf(await firstRow(parent.name)) : undefined;
      out.push(id === undefined ? task : { ...task, id, missingId: missingIdFor(id) });
    } else if (task.kind === "list-filter" && task.filter) {
      const value = (await firstRow(task.resource))?.[task.filter.name];
      out.push(value === undefined ? task : { ...task, filter: { name: task.filter.name, value } });
    } else if (task.id !== undefined) {
      const id = idOf(await firstRow(task.resource));
      out.push(id === undefined ? task : { ...task, id, missingId: missingIdFor(id) });
    } else out.push(task);
  }
  return out;
}
