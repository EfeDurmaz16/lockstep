import type { Schema } from "./ir.js";
import { pickUnionVariant, resolveSchema } from "./schema.js";

export type SpecWireKind = "missing_required" | "type" | "extra_field";

export interface SpecWireFinding {
  kind: SpecWireKind;
  path: string;
  detail: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function observedKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function collect(
  schema: Schema,
  value: unknown,
  schemas: Record<string, Schema>,
  path: string,
  out: SpecWireFinding[],
): void {
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "any" || resolved.kind === "ref") return;
  if (resolved.nullable && value === null) return;
  if (value === null && resolved.kind !== "union") {
    out.push({ kind: "type", path, detail: `expected ${resolved.kind}, observed null` });
    return;
  }
  switch (resolved.kind) {
    case "string":
      if (typeof value !== "string") {
        out.push({ kind: "type", path, detail: `expected string, observed ${observedKind(value)}` });
        return;
      }
      if (resolved.enum && !resolved.enum.includes(value)) {
        out.push({ kind: "type", path, detail: `expected one of ${resolved.enum.join(", ")}` });
      }
      return;
    case "number":
    case "integer":
      if (
        typeof value !== "number"
        || !Number.isFinite(value)
        || (resolved.kind === "integer" && !Number.isInteger(value))
      ) {
        out.push({ kind: "type", path, detail: `expected ${resolved.kind}, observed ${observedKind(value)}` });
      }
      return;
    case "boolean":
      if (typeof value !== "boolean") {
        out.push({ kind: "type", path, detail: `expected boolean, observed ${observedKind(value)}` });
      }
      return;
    case "array":
      if (!Array.isArray(value)) {
        out.push({ kind: "type", path, detail: `expected array, observed ${observedKind(value)}` });
        return;
      }
      value.forEach((item, i) => collect(resolved.items, item, schemas, `${path}[${i}]`, out));
      return;
    case "object": {
      if (!isRecord(value)) {
        out.push({ kind: "type", path, detail: `expected object, observed ${observedKind(value)}` });
        return;
      }
      for (const key of resolved.required) {
        if (!(key in value)) {
          out.push({ kind: "missing_required", path: `${path}.${key}`, detail: "missing required field" });
        }
      }
      for (const [key, field] of Object.entries(resolved.properties)) {
        if (key in value) collect(field, value[key], schemas, `${path}.${key}`, out);
      }
      for (const key of Object.keys(value)) {
        if (!(key in resolved.properties) && !resolved.additional) {
          out.push({ kind: "extra_field", path: `${path}.${key}`, detail: "extra field not in spec" });
        }
      }
      return;
    }
    case "union": {
      const picked = pickUnionVariant(resolved, value, schemas);
      if (picked) {
        collect(picked, value, schemas, path, out);
        return;
      }
      for (const variant of resolved.variants) {
        const attempt: SpecWireFinding[] = [];
        collect(variant, value, schemas, path, attempt);
        if (!attempt.length) return;
      }
      out.push({ kind: "type", path, detail: "no union variant matched" });
      return;
    }
  }
}

export function specWireFindings(
  schema: Schema,
  value: unknown,
  schemas: Record<string, Schema> = {},
  path = "$",
): SpecWireFinding[] {
  const raw: SpecWireFinding[] = [];
  collect(schema, value, schemas, path, raw);
  const seen = new Set<string>();
  const out: SpecWireFinding[] = [];
  for (const finding of raw) {
    const key = `${finding.kind}:${finding.path.replace(/\[\d+\]/g, "[]")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(finding);
  }
  return out;
}

export function formatSpecWireCause(finding: SpecWireFinding): string {
  return `spec: ${finding.path}: ${finding.detail}`;
}
