// Bench's own reading of a kit's spec for the TypeScript rows that need a property of an operation:
// the declared 4xx error models (E4), the success media types (S4), a multipart file field (S3), and
// int64 or decimal response fields (T5). Read from the spec file (bench/core/spec.ts), never from the
// subject's model. Exemplars carry no spec; their rows say so.
import { deref, type SpecModel, type SpecOperation } from "../../core/spec.js";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The raw operation object of a spec operation. */
export function rawOperation(model: SpecModel, op: Pick<SpecOperation, "method" | "path">): Json | undefined {
  const paths = (model.root as { paths?: Json }).paths;
  const item = isObject(paths) ? deref(model.root, paths[op.path]) : undefined;
  const raw = isObject(item) ? deref(model.root, item[op.method.toLowerCase()]) : undefined;
  return isObject(raw) ? raw : undefined;
}

function responses(model: SpecModel, raw: Json | undefined): Array<{ status: string; content: Json }> {
  const all = raw && isObject(raw.responses) ? raw.responses : {};
  return Object.entries(all).map(([status, value]) => {
    const response = deref(model.root, value);
    return { status, content: isObject(response) && isObject(response.content) ? response.content : {} };
  });
}

/** A JSON schema node with refs resolved one level. */
export function node(model: SpecModel, schema: unknown): Json | undefined {
  const resolved = deref(model.root, schema);
  return isObject(resolved) ? resolved : undefined;
}

/** Declared 4xx JSON error models of an operation, the one with the most properties first. */
export function errorModels(model: SpecModel, op: Pick<SpecOperation, "method" | "path">): Array<{ status: number; schema: Json }> {
  const out: Array<{ status: number; schema: Json }> = [];
  for (const { status, content } of responses(model, rawOperation(model, op))) {
    if (!/^4\d\d$/.test(status)) continue;
    const type = Object.keys(content).find((name) => /json/i.test(name));
    const schema = type && isObject(content[type]) ? node(model, (content[type] as Json).schema) : undefined;
    if (schema && isObject(schema.properties) && Object.keys(schema.properties).length) out.push({ status: Number(status), schema });
  }
  return out.sort((a, b) => Object.keys(b.schema.properties as Json).length - Object.keys(a.schema.properties as Json).length);
}

/** Media types of the first 2xx response. */
export function successTypes(model: SpecModel, op: Pick<SpecOperation, "method" | "path">): string[] {
  const success = responses(model, rawOperation(model, op))
    .filter(({ status }) => /^2\d\d$/.test(status))
    .sort((a, b) => a.status.localeCompare(b.status))[0];
  return success ? Object.keys(success.content).map((type) => type.split(";")[0]!.trim().toLowerCase()) : [];
}

/** A media type that carries bytes: not JSON, not text, not a form or an event stream. */
export function isBinaryType(type: string): boolean {
  return !/json|^text\/|xml|event-stream|x-www-form-urlencoded|multipart/.test(type) && /\//.test(type);
}

/** The multipart request body's file fields (string, format binary), or undefined. */
export function multipartFileFields(model: SpecModel, op: Pick<SpecOperation, "method" | "path">): string[] | undefined {
  const raw = rawOperation(model, op);
  const body = raw ? node(model, raw.requestBody) : undefined;
  const content = body && isObject(body.content) ? body.content : {};
  const type = Object.keys(content).find((name) => /multipart\/form-data/i.test(name));
  const schema = type && isObject(content[type]) ? node(model, (content[type] as Json).schema) : undefined;
  if (!schema || !isObject(schema.properties)) return undefined;
  const files = Object.entries(schema.properties)
    .filter(([, value]) => {
      const field = node(model, value);
      return field?.type === "string" && (field.format === "binary" || field.contentMediaType !== undefined);
    })
    .map(([name]) => name);
  return files.length ? files : undefined;
}

/** Top-level properties of the success JSON schema with a format (int64, decimal, ...). */
export function formattedFields(model: SpecModel, op: SpecOperation, test: (field: Json) => boolean): string[] {
  const schema = op.success?.schema !== undefined ? node(model, op.success.schema) : undefined;
  if (!schema || !isObject(schema.properties)) return [];
  return Object.entries(schema.properties)
    .filter(([, value]) => {
      const field = node(model, value);
      return Boolean(field && test(field));
    })
    .map(([name]) => name);
}

export const isInt64 = (field: Json): boolean => field.type === "integer" && field.format === "int64";
export const isDecimal = (field: Json): boolean => typeof field.format === "string" && /^decimal|^money$/.test(field.format);

/**
 * The first of an exemplar's named roles whose operation passes `test`. A kit finds an operation with a
 * property in its own manifest (core/roles.ts roleWhere); an exemplar's roles.json is taken as written, so
 * a row that needs an operation with a property (a multipart file field, an int64 or decimal response
 * field) asks its roles by name: the usual ones, then a role the file names for that property
 * (bench.roles/v1 keeps any role key: "upload", "int64", "decimal"). The test reads the pinned spec, so a
 * role that names an operation without the property is not used.
 */
export function namedRoleWhere<Role extends { opKey: string }>(ctx: { role(name: never): Role | undefined }, names: readonly string[], test: (opKey: string) => boolean): Role | undefined {
  const lookup = ctx.role as unknown as (name: string) => Role | undefined;
  for (const name of names) {
    const role = lookup(name);
    if (role && test(role.opKey)) return role;
  }
  return undefined;
}
