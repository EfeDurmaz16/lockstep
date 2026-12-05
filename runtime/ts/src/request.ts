import type { DescriptorField, OperationDescriptor, ParamStyleName } from "./descriptor.ts";
import { ValidationError } from "./errors.ts";
import { encodeMultipart, formBodyPairs, isUploadable, type EncodedBody } from "./multipart.ts";

// Everything about one request that does not change between attempts (design 5.1): the path with each value
// encoded as one segment and dot segments refused, the query by style and explode, header and cookie fields,
// and the body in the operation's encoding.

/** A path value must stay one segment: "", "." and ".." (plain or percent-encoded) are refused before anything is sent. */
export function pathSegment(value: unknown, name: string): string {
  if (value === undefined || value === null) throw new ValidationError({ message: `path parameter ${name} is required` });
  const text = Array.isArray(value) ? value.map(String).join(",") : String(value);
  const plain = text.replace(/%2e/gi, ".");
  if (plain === "" || plain === "." || plain === "..") throw new ValidationError({ message: `path parameter ${name} cannot be "${text}": it would change the route` });
  return encodeURIComponent(text);
}

/** The path template with each {name} replaced by its encoded value, values given by wire name. */
export function fillPath(template: string, values: Readonly<Record<string, unknown>>): string {
  return template.replace(/\{([^}]+)\}/g, (_whole, name: string) => pathSegment(values[name], name));
}

function scalar(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

const DELIMITER: Partial<Record<ParamStyleName, string>> = { form: ",", spaceDelimited: " ", pipeDelimited: "|" };

/**
 * The [name, value] pairs one query field sends. undefined is never sent; null only when the field allows null
 * (sent empty); 0 and false are sent; an empty array sends nothing.
 */
export function queryPairs(name: string, value: unknown, style: ParamStyleName = "form", explode = style === "form" || style === "deepObject", nullable = false): Array<[string, string]> {
  if (value === undefined) return [];
  if (value === null) return nullable ? [[name, ""]] : [];
  if (Array.isArray(value)) {
    const items = value.filter((item) => item !== undefined && item !== null).map(scalar);
    if (!items.length) return [];
    if (style === "form" && explode) return items.map((item) => [name, item]);
    return [[name, items.join(DELIMITER[style] ?? ",")]];
  }
  if (typeof value === "object" && !(value instanceof Date)) {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined && item !== null);
    if (style === "deepObject") return entries.map(([key, item]) => [`${name}[${key}]`, scalar(item)]);
    if (explode) return entries.map(([key, item]) => [key, scalar(item)]);
    return entries.length ? [[name, entries.flatMap(([key, item]) => [key, scalar(item)]).join(",")]] : [];
  }
  return [[name, scalar(value)]];
}

/**
 * The items of a query field sent as one comma-joined value (form with explode false: an array, or an object as
 * key,value pairs); undefined for any other field. The commas between them are the delimiter and go on the wire as
 * a literal ","; a comma inside an item is data and is percent-encoded (RFC 6570, as the contract reads it).
 */
export function commaItems(value: unknown, style: ParamStyleName = "form", explode = style === "form" || style === "deepObject"): string[] | undefined {
  if (style !== "form" || explode || value === undefined || value === null || value instanceof Date || typeof value !== "object") return undefined;
  if (Array.isArray(value)) return value.filter((item) => item !== undefined && item !== null).map(scalar);
  return Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined && item !== null).flatMap(([key, item]) => [key, scalar(item)]);
}

/** One query name or value as URLSearchParams writes it (application/x-www-form-urlencoded). */
export function formEncode(text: string): string {
  return encodeURIComponent(text).replace(/[!'()~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, "+");
}

/**
 * The query string of the pairs, each name and value form-encoded, except that a value listed in `joined` under its
 * name (the comma-joined items of commaItems) keeps its delimiting commas literal.
 */
export function encodeQuery(pairs: ReadonlyArray<readonly [string, string]>, joined: Readonly<Record<string, readonly string[]>> = {}): string {
  return pairs
    .map(([name, value]) => {
      const items = Object.hasOwn(joined, name) ? joined[name] : undefined;
      const text = items && items.join(",") === value ? items.map(formEncode).join(",") : formEncode(value);
      return `${formEncode(name)}=${text}`;
    })
    .join("&");
}

/** A header or cookie field value (style simple): arrays joined by commas, objects as key,value pairs. */
export function simpleValue(value: unknown, explode = false): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return value.map(scalar).join(",");
  if (typeof value === "object" && !(value instanceof Date)) {
    return Object.entries(value as Record<string, unknown>).map(([key, item]) => (explode ? `${key}=${scalar(item)}` : `${key},${scalar(item)}`)).join(",");
  }
  return scalar(value);
}

export interface SplitInput {
  readonly pathValues: Record<string, unknown>;
  readonly query: Array<[string, string]>;
  /** The items of each query field sent comma-joined, by wire name: the commas between them go on the wire literal. */
  readonly joined: Record<string, string[]>;
  readonly headers: Record<string, string>;
  readonly cookies: Array<[string, string]>;
  readonly body: unknown;
}

function fieldsIn(op: OperationDescriptor, where: DescriptorField["in"]): DescriptorField[] {
  return op.fields.filter((field) => field.in === where);
}

/**
 * Split one call's input into the parts of the request. Params a field names go to that field; any other
 * param goes into the JSON body (or the query, for an operation without a body).
 */
export function splitInput(op: OperationDescriptor, path: readonly unknown[] | undefined, params: Readonly<Record<string, unknown>> | undefined, body: unknown): SplitInput {
  const pathValues: Record<string, unknown> = {};
  fieldsIn(op, "path").forEach((field, index) => {
    pathValues[field.wire] = path?.[index];
  });
  const named = new Map(op.fields.filter((field) => field.in !== "path").map((field) => [field.wire, field]));
  const query: Array<[string, string]> = [];
  const joined: Record<string, string[]> = {};
  const headers: Record<string, string> = {};
  const cookies: Array<[string, string]> = [];
  let rest: Record<string, unknown> | undefined;
  for (const [wire, value] of Object.entries(params ?? {})) {
    const field = named.get(wire);
    if (!field) {
      if (value !== undefined) (rest ??= {})[wire] = value;
      continue;
    }
    if (field.in === "query") {
      const style = field.style ?? "form";
      const explode = field.explode ?? (field.style === undefined || field.style === "form" || field.style === "deepObject");
      query.push(...queryPairs(wire, value, style, explode));
      const items = commaItems(value, style, explode);
      if (items?.length) joined[wire] = items;
    } else if (field.in === "header") {
      const text = simpleValue(value, field.explode ?? false);
      if (text !== undefined) headers[wire.toLowerCase()] = text;
    } else {
      const text = simpleValue(value, field.explode ?? false);
      if (text !== undefined) cookies.push([wire, text]);
    }
  }
  let merged = body;
  if (rest) {
    if (op.body && (op.body.encoding === "json" || op.body.encoding === "form" || op.body.encoding === "multipart")) {
      merged = body !== null && typeof body === "object" && !Array.isArray(body) && !isUploadable(body) ? { ...rest, ...(body as Record<string, unknown>) } : body === undefined ? rest : body;
    } else {
      for (const [wire, value] of Object.entries(rest)) query.push(...queryPairs(wire, value));
    }
  }
  return { pathValues, query, joined, headers, cookies, body: merged };
}

/** The Accept header of an operation: the exact vendor type it declares, else by response kind. */
export function acceptOf(op: OperationDescriptor, streaming: boolean): string {
  if (streaming) return "text/event-stream";
  if (op.accept) return op.accept;
  switch (op.response.kind) {
    case "sse": return "text/event-stream";
    case "bytes": return "application/octet-stream";
    case "text": return "text/plain";
    default: return "application/json";
  }
}

/** The body in the operation's encoding. Throws ValidationError for a value the encoding cannot carry. */
export function encodeBody(op: OperationDescriptor, body: unknown, boundary: () => string): EncodedBody | undefined {
  // A GraphQL operation always sends its document; the body fields are its variables.
  if (op.graphql) return { body: JSON.stringify({ query: op.graphql.document, variables: body ?? {} }), contentType: "application/json", replayable: true };
  if (body === undefined) return undefined;
  const spec = op.body ?? { encoding: "json" as const, contentType: "application/json" };
  switch (spec.encoding) {
    case "json":
      return { body: JSON.stringify(body), contentType: spec.contentType, replayable: true };
    case "form":
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new ValidationError({ message: "a form body must be an object" });
      return { body: new URLSearchParams(formBodyPairs(body)).toString(), contentType: spec.contentType, replayable: true };
    case "multipart":
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new ValidationError({ message: "a multipart body must be an object" });
      return encodeMultipart(body as Record<string, unknown>, spec.files ?? [], boundary());
    case "text":
      return { body: typeof body === "string" ? body : String(body), contentType: spec.contentType, replayable: true };
    case "bytes":
      return bytesBody(body, spec.contentType);
  }
}

function bytesBody(body: unknown, contentType: string): EncodedBody {
  if (typeof body === "string") return { body, contentType, replayable: true };
  if (body instanceof Uint8Array) return { body: body as Uint8Array<ArrayBuffer>, contentType, replayable: true };
  if (body instanceof ArrayBuffer) return { body: new Uint8Array(body), contentType, replayable: true };
  if (typeof Blob !== "undefined" && body instanceof Blob) return { body, contentType: body.type || contentType, replayable: true };
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) return { body: body as ReadableStream<Uint8Array>, contentType, replayable: false };
  throw new ValidationError({ message: "a binary body must be a string, Uint8Array, ArrayBuffer, Blob or ReadableStream" });
}
