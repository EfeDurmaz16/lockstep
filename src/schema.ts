import type { Schema } from "./ir.js";

export function resolveSchema(
  schema: Schema,
  schemas: Record<string, Schema>,
  seen = new Set<string>(),
): Schema {
  if (schema.kind !== "ref") return schema;
  if (seen.has(schema.name)) return { kind: "any" };
  const target = schemas[schema.name];
  if (!target) return schema;
  seen.add(schema.name);
  return resolveSchema(target, schemas, seen);
}

export function asObject(
  schema: Schema,
  schemas: Record<string, Schema>,
): Extract<Schema, { kind: "object" }> | undefined {
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "object") return resolved;
  if (resolved.kind === "union") {
    for (const variant of resolved.variants) {
      const object = asObject(variant, schemas);
      if (object) return object;
    }
  }
  return undefined;
}

const ITEM_KEYS = ["items", "data", "results"];

export function listItemsPath(schema: Schema, schemas: Record<string, Schema>): string {
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "array") return "$";
  const object = asObject(resolved, schemas);
  if (!object) return "$";
  for (const key of ITEM_KEYS) {
    const field = object.properties[key];
    if (!field) continue;
    const inner = resolveSchema(field, schemas);
    if (inner.kind === "array") return `$.${key}`;
  }
  return "$";
}

export function createdIdPath(schema: Schema, schemas: Record<string, Schema>): string {
  const object = asObject(schema, schemas);
  if (!object) return "$.id";
  if (object.properties.id) return "$.id";
  const data = object.properties.data;
  if (data) {
    const inner = asObject(data, schemas);
    if (inner?.properties.id) return "$.data.id";
  }
  return "$.id";
}

export function listCursorPath(schema: Schema, schemas: Record<string, Schema>): string | undefined {
  const object = asObject(schema, schemas);
  if (!object) return undefined;
  if (object.properties.next_cursor) return "$.next_cursor";
  if (object.properties.cursor) return "$.cursor";
  const pagination = object.properties.pagination;
  if (pagination) {
    const inner = asObject(pagination, schemas);
    if (inner?.properties.next_cursor) return "$.pagination.next_cursor";
    if (inner?.properties.next) return "$.pagination.next";
  }
  return undefined;
}

export function itemIdPath(itemsPath: string, idField = "id"): string {
  return itemsPath === "$" ? `$.0.${idField}` : `${itemsPath}.0.${idField}`;
}

export function schemaRisk(schema: Schema, schemas: Record<string, Schema>, depth = 0): number {
  if (depth > 4) return 0;
  const resolved = resolveSchema(schema, schemas);
  switch (resolved.kind) {
    case "union":
      return 3 + resolved.variants.reduce((sum, variant) => sum + schemaRisk(variant, schemas, depth + 1), 0);
    case "string":
      return (resolved.enum?.length ? 2 : 0) + (resolved.nullable ? 1 : 0);
    case "array":
      return schemaRisk(resolved.items, schemas, depth + 1);
    case "object":
      return Object.values(resolved.properties).reduce(
        (sum, field) => sum + schemaRisk(field, schemas, depth + 1),
        resolved.nullable ? 1 : 0,
      );
    default:
      return "nullable" in resolved && resolved.nullable ? 1 : 0;
  }
}
