// Frozen copy of src/example-hints.ts at 6f9db3e6. Test only; deleted by PR 10 with toLegacyIr.
/**
 * Spec-authored example material the IR drops: property `example` and `default`
 * values, object-level examples, and request-body media examples. Read from the
 * spec text so the IR, its hash and every lockfile stay exactly as they are.
 * Every value found here is a hint: example-synth.ts uses it only after it
 * validates against the field's schema.
 */
import { parse as parseYaml } from "yaml";
import { HTTP_METHODS } from "../../../src/ir.js";
import type { ExampleHints, PropertyHint } from "../../../src/example-synth.js";
import { specConstraintsFromDoc } from "./spec-constraints.js";

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveLocal(doc: Json, value: unknown, depth = 0): unknown {
  if (!isRecord(value) || typeof value.$ref !== "string" || depth > 8) return value;
  const ref = value.$ref;
  if (!ref.startsWith("#/")) return value;
  let node: unknown = doc;
  for (const part of ref.slice(2).split("/")) {
    if (!isRecord(node)) return undefined;
    node = node[part.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return resolveLocal(doc, node, depth + 1);
}

function firstExample(raw: Json, doc: Json): unknown {
  if (raw.example !== undefined) return raw.example;
  if (isRecord(raw.examples)) {
    for (const entry of Object.values(raw.examples)) {
      const resolved = resolveLocal(doc, entry);
      if (isRecord(resolved) && resolved.value !== undefined) return resolved.value;
    }
  }
  if (Array.isArray(raw.examples) && raw.examples.length) return raw.examples[0];
  return undefined;
}

function collectProperties(doc: Json, name: string, schema: unknown, into: Map<string, Map<string, PropertyHint>>, objects: Map<string, unknown>): void {
  const resolved = resolveLocal(doc, schema);
  if (!isRecord(resolved)) return;
  const objectExample = firstExample(resolved, doc);
  if (isRecord(objectExample)) objects.set(name, objectExample);
  const parts = [resolved, ...(Array.isArray(resolved.allOf) ? resolved.allOf.map((part) => resolveLocal(doc, part)) : [])];
  for (const part of parts) {
    if (!isRecord(part) || !isRecord(part.properties)) continue;
    for (const [key, property] of Object.entries(part.properties)) {
      const prop = resolveLocal(doc, property);
      if (!isRecord(prop)) continue;
      const items = isRecord(prop.items) ? resolveLocal(doc, prop.items) : undefined;
      const itemExample = isRecord(items) ? firstExample(items, doc) : undefined;
      const example = firstExample(prop, doc) ?? (itemExample !== undefined ? [itemExample] : undefined);
      const hint: PropertyHint = {
        ...(example !== undefined ? { example } : {}),
        ...(prop.default !== undefined ? { default: prop.default } : {}),
      };
      if (hint.example === undefined && hint.default === undefined) continue;
      let bucket = into.get(name);
      if (!bucket) {
        bucket = new Map();
        into.set(name, bucket);
      }
      if (!bucket.has(key)) bucket.set(key, hint);
    }
  }
}

function jsonMedia(content: unknown): Json | undefined {
  if (!isRecord(content)) return undefined;
  for (const [type, media] of Object.entries(content)) {
    const base = (type.split(";")[0] ?? "").trim().toLowerCase();
    if ((base === "application/json" || base.endsWith("+json") || base === "application/x-www-form-urlencoded" || base === "multipart/form-data") && isRecord(media)) return media;
  }
  return undefined;
}

export function exampleHintsFromDoc(doc: unknown): ExampleHints {
  const properties = new Map<string, Map<string, PropertyHint>>();
  const objects = new Map<string, unknown>();
  const bodies = new Map<string, unknown>();
  if (!isRecord(doc)) return { bodies, properties, objects };
  const components = isRecord(doc.components) ? doc.components : {};
  const named = { ...(isRecord(doc.definitions) ? doc.definitions : {}), ...(isRecord(components.schemas) ? components.schemas : {}) };
  for (const [name, schema] of Object.entries(named)) collectProperties(doc, name, schema, properties, objects);
  const paths = isRecord(doc.paths) ? doc.paths : {};
  for (const [path, item] of Object.entries(paths)) {
    if (!isRecord(item)) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      const route = `${method.toUpperCase()} ${path}`;
      const requestBody = resolveLocal(doc, op.requestBody);
      const media = isRecord(requestBody) ? jsonMedia(requestBody.content) : undefined;
      let example = media ? firstExample(media, doc) : undefined;
      if (example === undefined && media && isRecord(media.schema)) {
        const schema = resolveLocal(doc, media.schema);
        if (isRecord(schema)) example = firstExample(schema, doc);
      }
      if (example === undefined && Array.isArray(op.parameters)) {
        // Swagger 2 carries the body as an `in: body` parameter.
        for (const raw of op.parameters) {
          const param = resolveLocal(doc, raw);
          if (isRecord(param) && param.in === "body" && isRecord(param.schema)) {
            const schema = resolveLocal(doc, param.schema);
            example = (isRecord(schema) ? firstExample(schema, doc) : undefined) ?? firstExample(param, doc);
          }
        }
      }
      if (example !== undefined) bodies.set(route, example);
    }
  }
  const constraints = specConstraintsFromDoc(doc);
  return { bodies, properties, objects, ...(constraints ? { constraints } : {}) };
}

/** Hints from spec text. A document that does not parse yields no hints, never an error: hints are optional. */
export function exampleHintsFromText(text: string | undefined): ExampleHints | undefined {
  if (!text) return undefined;
  try {
    const trimmed = text.trimStart();
    const doc = trimmed.startsWith("{") ? JSON.parse(text) : parseYaml(text, { maxAliasCount: -1 });
    if (!isRecord(doc) || (doc.openapi === undefined && doc.swagger === undefined)) return undefined;
    return exampleHintsFromDoc(doc);
  } catch {
    return undefined;
  }
}
