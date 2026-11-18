/**
 * The constraints a spec declares that the IR does not carry: `pattern`,
 * `minimum` and `maximum` (with their exclusive forms), `multipleOf`, string and
 * array lengths, `minProperties`, `const`, and enums on inline schemas. Read from
 * the spec text beside the IR, as example-hints.ts reads examples, so the IR, its
 * hash and every lockfile stay as they are.
 *
 * This file is the reader: `specConstraintsFromDoc` collects the raw request
 * schemas per route. The value functions over them (`constraintViolations`,
 * `conformValue`, `fromPattern`) live in `src/graph/values.ts` and are
 * re-exported here, so importers keep their import line.
 */
import { HTTP_METHODS } from "./ir.js";
import { deref, type RouteConstraints, type SpecConstraints } from "./graph/values.js";
import { isRecord } from "./source/json.js";

export {
  conformValue,
  constraintViolations,
  fromPattern,
  type RouteConstraints,
  type ScalarNamer,
  type SpecConstraints,
} from "./graph/values.js";

type Json = Record<string, unknown>;

function bodyMedia(doc: Json, op: Json): unknown {
  const requestBody = deref(doc, op.requestBody);
  if (isRecord(requestBody) && isRecord(requestBody.content)) {
    for (const [type, media] of Object.entries(requestBody.content)) {
      const base = (type.split(";")[0] ?? "").trim().toLowerCase();
      if ((base === "application/json" || base.endsWith("+json") || base === "application/x-www-form-urlencoded" || base === "multipart/form-data") && isRecord(media)) {
        return media.schema;
      }
    }
  }
  // Swagger 2 carries the body as an `in: body` parameter.
  for (const raw of Array.isArray(op.parameters) ? op.parameters : []) {
    const param = deref(doc, raw);
    if (param?.in === "body") return param.schema;
  }
  return undefined;
}

function paramSchemas(doc: Json, item: Json, op: Json): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const list of [item.parameters, op.parameters]) {
    for (const raw of Array.isArray(list) ? list : []) {
      const param = deref(doc, raw);
      if (!param || typeof param.name !== "string" || typeof param.in !== "string" || param.in === "body") continue;
      // OpenAPI 3 nests the schema; Swagger 2 puts the keywords on the parameter.
      out.set(`${param.in}:${param.name}`, isRecord(param.schema) ? param.schema : param);
    }
  }
  return out;
}

export function specConstraintsFromDoc(doc: unknown): SpecConstraints | undefined {
  if (!isRecord(doc) || !isRecord(doc.paths)) return undefined;
  const routes = new Map<string, RouteConstraints>();
  for (const [path, rawItem] of Object.entries(doc.paths)) {
    const item = deref(doc, rawItem);
    if (!item) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!isRecord(op)) continue;
      const body = bodyMedia(doc, op);
      routes.set(`${method.toUpperCase()} ${path}`, { ...(body !== undefined ? { body } : {}), params: paramSchemas(doc, item, op) });
    }
  }
  return { doc, routes };
}
