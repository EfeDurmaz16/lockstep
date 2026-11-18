import { type ApiIR, type Operation, type Resource, type Schema, IDEMPOTENCY_HEADER } from "../ir.js";
import { jsIdent } from "../ident.js";
import { renderTs, tsPropertyKey, type TypeNode } from "../typenode.js";
import { asObject, isAfterParam, resolveSchema, scalarKind, UNRESOLVED_REF_TYPE } from "../schema.js";
import { packageNames } from "../package-artifacts.js";
import { type ExampleHints, tsLiteral } from "../example-synth.js";
import { buildDocCall } from "../doc-calls.js";
import type { PublishConfig } from "../project.js";
import type { LockDocs, Lockfile } from "../lockfile.js";
import type { GenerateStyle } from "../kit/options.js";
import { TS_OPERATION_CONTROL_NAMES, schemaTypeName, pascalTypeName, namedType, withTsNull, type TypeRegistry, type Hoist, newTypeRegistry, nestHoist, takeTypeName, type InputTypeContext, schemaContainsBinary, docText, wrapDocLines, lockDocsFor, pathSegments } from "./shared.js";
import { PAGER_PRIMARY, PAGER_DEPRECATED, apiNameParts, methodId, uniqueParamNames, surfaceNs, pagerMethodId, isPageable, kitVersion } from "./plan.js";

export function tsType(schema: Schema, aliases: Map<string, string>, expand = false, hoist?: Hoist, input?: InputTypeContext): string {
  if (!expand && !(input && schemaContainsBinary(schema, input.schemas))) {
    const named = namedType(schema, aliases);
    if (named) return withTsNull(schema, named);
  }
  const ctx: Hoist = hoist ?? { name: "", reg: newTypeRegistry() };
  let inner = "unknown";
  switch (schema.kind) {
    case "string":
      inner = input && schema.format === "binary"
        ? input.binaryType
        : schema.enum?.map((v) => JSON.stringify(v)).join(" | ") || "string";
      break;
    case "number":
    case "integer":
      inner = "number";
      break;
    case "boolean":
      inner = "boolean";
      break;
    case "array":
      inner = `Array<${tsType(schema.items, aliases, false, nestHoist(ctx, "Item"), input)}>`;
      break;
    case "object": {
      const entries = Object.entries(schema.properties);
      if (!entries.length) {
        inner = "Record<string, unknown>";
        break;
      }
      const open = ctx.reg.open.get(schema);
      // A schema already open on this path is a cycle. It closes on its own name when it has
      // one, which is what replaced the depth cap.
      if (open) return withTsNull(schema, open);
      // Named at module level when the caller asked for a name, so the body is written once.
      const ident = expand || !ctx.name ? undefined : takeTypeName(ctx.reg, ctx.name);
      ctx.reg.open.set(schema, ident ?? "unknown");
      const fields = entries.map(([key, value]) => {
        const optional = schema.required.includes(key) ? "" : "?";
        const child = ident ? { name: `${ident}${pascalTypeName(key)}`, reg: ctx.reg } : nestHoist(ctx, pascalTypeName(key));
        const field = `  ${tsPropertyKey(key)}${optional}: ${tsType(value, aliases, false, child, input)};`;
        return `${tsFieldDoc(schema.descriptions?.[key])}${field}`;
      });
      ctx.reg.open.delete(schema);
      inner = `{\n${fields.join("\n")}\n}`;
      if (ident) {
        ctx.reg.types.set(ident, inner);
        inner = ident;
      }
      break;
    }
    case "union":
      // Variants stay inline: a union member has no property name to be named after.
      inner = schema.variants.map((variant) => tsType(variant, aliases, false, { name: "", reg: ctx.reg }, input)).join(" | ") || "unknown";
      break;
    case "ref": {
      const target = input?.schemas[schema.name];
      if (input && target && !input.refs?.has(schema.name) && schemaContainsBinary(target, input.schemas)) {
        const refs = new Set(input.refs);
        refs.add(schema.name);
        inner = tsType(target, aliases, true, ctx, { ...input, refs });
      } else {
        inner = aliases.get(schema.name) ?? UNRESOLVED_REF_TYPE.ts;
      }
      break;
    }
    case "any":
      inner = "unknown";
      break;
  }
  return withTsNull(schema, inner);
}

export function emitTsTypes(api: ApiIR, aliases: Map<string, string>, reg: TypeRegistry): string {
  const parts: string[] = [];
  for (const name of Object.keys(api.schemas).sort()) {
    const schema = api.schemas[name];
    if (!schema) continue;
    const ident = aliases.get(name) ?? schemaTypeName(name);
    const body = tsType(schema, aliases, true, { name: ident, reg });
    if (schema.kind === "object" && isPureObjectType(body) && !schema.nullable) {
      parts.push(`export interface ${ident} ${body}`);
    } else {
      parts.push(`export type ${ident} = ${schema.kind === "object" && schema.nullable && body.startsWith("{") ? `${body} | null` : body};`);
    }
  }
  return parts.length ? `${parts.join("\n\n")}\n\n` : "";
}

function tsHeadersType(params: { name: string; required: boolean }[]): string {
  return `{ ${params.map((param) => `${JSON.stringify(param.name)}${param.required ? "" : "?"}: string | number | boolean`).join("; ")} }`;
}

/** One line when it fits, a wrapped block when it does not. Empty when the spec said nothing. */
function tsFieldDoc(raw: string | undefined): string {
  const text = raw ? docText(raw) : "";
  if (!text) return "";
  const lines = wrapDocLines(text, "  ");
  if (lines.length === 1) return `  /** ${text} */\n`;
  return `  /**\n${lines.join("\n")}\n   */\n`;
}

/** True only when the TypeScript type is a single object literal, not `{...} | T`. */
function isPureObjectType(body: string): boolean {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{")) return false;
  let depth = 0;
  let quote: '"' | "'" | "`" | null = null;
  let escape = false;
  let comment = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    // Field docs carry spec prose, and prose carries braces and apostrophes.
    if (comment) {
      if (ch === "*" && trimmed[i + 1] === "/") {
        comment = false;
        i += 1;
      }
      continue;
    }
    if (!quote && ch === "/" && trimmed[i + 1] === "*") {
      comment = true;
      i += 1;
      continue;
    }
    if (quote) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i === trimmed.length - 1;
    }
  }
  return false;
}

export function tsListItemType(op: Operation, api: ApiIR, aliases: Map<string, string>, hoist?: Hoist): string {
  const success = resolveSchema(op.success, api.schemas);
  const itemsPath = op.pagination?.itemsPath ?? (success.kind === "array" ? "$" : "$.data");
  let row = hoist;
  if (itemsPath === "$") {
    return success.kind === "array" ? tsType(success.items, aliases, false, row && nestHoist(row, "Item")) : "unknown";
  }
  let current = success;
  for (const segment of pathSegments(itemsPath)) {
    const field = asObject(current, api.schemas)?.properties[segment];
    if (!field) return "unknown";
    current = resolveSchema(field, api.schemas);
    row = row && nestHoist(row, pascalTypeName(segment));
  }
  return current.kind === "array" ? tsType(current.items, aliases, false, row && nestHoist(row, "Item")) : "unknown";
}

export function tsProp(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : JSON.stringify(name);
}

export function tsOpContract(
  op: Operation,
  sanitize: boolean,
  typeAliases: Map<string, string>,
  named?: { query?: string; body?: string; response?: string; hoist?: Hoist },
): { params: string; names: string[]; pathNames: string[]; pathNameMap: Map<string, string>; ret: string } {
  const pathNames = sanitize
    ? uniqueParamNames(op.pathParams, jsIdent, TS_OPERATION_CONTROL_NAMES)
    : uniqueParamNames(op.pathParams, (name) => name, TS_OPERATION_CONTROL_NAMES);
  const pathNameMap = new Map(op.pathParams.map((param, i) => [param.name, pathNames[i] ?? param.name]));
  const pathArgs = op.pathParams.map((param, i) => `${pathNames[i] ?? param.name}: ${tsType(param.schema, typeAliases)}`).join(", ");
  const extra: string[] = [];
  const names = [...pathNames];
  if (op.body) {
    extra.push(`body${op.bodyRequired ? "" : "?"}: ${named?.body ?? tsType(op.body, typeAliases, false, named?.hoist)}`);
    names.push("body");
  }
  if (op.queryParams.length) {
    extra.push(`query?: ${named?.query ?? tsQueryType(op.queryParams, sanitize, typeAliases, named?.hoist)}`);
    names.push("query");
  }
  if (op.headerParams.length) {
    extra.push(`headers?: ${tsHeadersType(op.headerParams)}`);
    names.push("headers");
  }
  if (op.cookieParams.length) {
    extra.push(`cookies?: ${tsHeadersType(op.cookieParams)}`);
    names.push("cookies");
  }
  extra.push("opts?: RequestOptions");
  names.push("opts");
  return {
    params: [pathArgs, ...extra].filter(Boolean).join(", "),
    names,
    pathNames,
    pathNameMap,
    ret: tsContractReturn(op, typeAliases, named?.response),
  };
}

export function tsContractReturn(op: Operation, typeAliases: Map<string, string>, named?: string): string {
  const kind = tsResponseKind(op);
  if (kind === "sse") return `Array<${tsSseItemType(op, typeAliases)}>`;
  // Bytes are never decoded as text. The caller gets the Response and picks
  // arrayBuffer(), blob() or the body stream.
  if (kind === "binary") return "Response";
  if (kind === "text") return "string";
  // The spec promises no body (a 204, or a success entry with no content): the call resolves to nothing.
  if (tsReturnsNothing(op)) return "void";
  return named ?? tsType(op.success, typeAliases);
}

/**
 * Split a row pager into a page walker and a row pager over it. The walker is the
 * generator tsListAll wrote with one change: where it yielded each row it yields the
 * page. The row pager then reads rows off the walker, so both see the same requests.
 */
export function tsPagesWalker(text: string, primary: string, pages: string, pageType: string, item: string): string {
  const head = new RegExp(`^  async \\*${primary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\((.*)\\): AsyncGenerator<.*> \\{$`, "m").exec(text);
  if (!head) return text;
  const bodyStart = head.index + head[0].length;
  const bodyEnd = text.indexOf("\n  }\n", bodyStart);
  const body = text.slice(bodyStart, bodyEnd);
  const rowLoop = "for (const row of rows) yield row;";
  if (bodyEnd < 0 || !body.includes(rowLoop)) return text;
  const params = head[1] ?? "";
  // Parameter names in declaration order: `query: T = {}, opts?: RequestOptions` gives `query, opts`.
  const names = [...params.matchAll(/(?:^|, )([A-Za-z_$][\w$]*)\??:/g)].map((match) => match[1]).join(", ");
  const walker = `  /** The same walk as ${primary}, one page at a time: the response body and the rows read from it. */
  async *${pages}(${params}): AsyncGenerator<ListPage<${pageType}, ${item}>> {${body.replace(rowLoop, "yield { data: page, items: rows };")}
  }`;
  const rowPager = `  async *${primary}(${params}): AsyncGenerator<${item}> {
    for await (const page of this${/^[A-Za-z_$][\w$]*$/.test(pages) ? `.${pages}` : `[${JSON.stringify(pages)}]`}(${names})) yield* page.items;
  }`;
  return `${text.slice(0, head.index)}${rowPager}${text.slice(bodyEnd + "\n  }".length)}\n\n${walker}\n`;
}

/**
 * The call resolves to nothing: a 204 or 205, or a write whose success declares no
 * content. A GET with no declared content is a read whose body the spec did not
 * describe, so it stays `unknown` and the caller can still read what comes back.
 */
function tsReturnsNothing(op: Operation): boolean {
  return op.successStatus === 204 || op.successStatus === 205 || (op.successEmpty === true && op.method !== "get");
}

/**
 * What a TSDoc example needs to be a real call: the spec's example hints (so the
 * hover shows the call the reference page shows) and the names the client really
 * exposes, from the surface plan rather than the raw resource name.
 */
export interface TsExampleContext {
  readonly api: ApiIR;
  readonly resource: Resource;
  readonly hints?: ExampleHints;
  /** `client.<namespace>.<method>` for an operation. */
  readonly names: (resource: Resource, op: Operation) => { readonly resource: string; readonly method: string };
  /** The pager members on the client for a pageable list, relative to `client.`. */
  readonly pager: (op: Operation) => { readonly primary: string; readonly deprecated: string } | undefined;
}

/** The example a caller copies, so an operation with required headers is shown with them. */
function tsSurfaceExample(resourceName: string, alias: string, op: Operation, schemas?: Record<string, Schema>, docs?: TsExampleContext): string | undefined {
  const member = tsMember(resourceName, alias);
  if (alias === PAGER_PRIMARY.js || alias === PAGER_DEPRECATED.js) {
    return `for await (const row of client.${member}()) {}`;
  }
  if (docs) {
    // Real values from the shared synthesizer, so the hover example is the
    // call the README and the reference page show.
    const call = buildDocCall(docs.api, docs.resource, op, { ts: docs.names(docs.resource, op) }, { hints: docs.hints, idempotencyKey: '"your-stable-request-id"' });
    return `await ${call.ts}`;
  }
  // With the schemas in hand every method gets a call that compiles: real required
  // fields with values of the right type, never a `{ ... }` placeholder.
  if (schemas) return tsCompilingExample(member, op, schemas);
  if (op.pathParams.length) return undefined;
  const required = op.headerParams.filter((param) => param.required);
  if (!required.length) {
    return op.body ? `await client.${member}({ ... })` : `await client.${member}()`;
  }
  // The headers bag sits after body and query in the signature, so hold their places.
  const args: string[] = [];
  if (op.body) args.push("{ ... }");
  if (op.queryParams.length) args.push("undefined");
  args.push(`{ ${required.map((param) => `${JSON.stringify(param.name)}: ${exampleHeaderValue(param.name)}`).join(", ")} }`);
  return `await client.${member}(${args.join(", ")})`;
}

/** A literal of the schema's type built from its required fields. Named values read like the thing they stand for. */
function tsExampleLiteral(schema: Schema, schemas: Record<string, Schema>, name = "", depth = 0): string {
  const resolved = resolveSchema(schema, schemas);
  const field = name.toLowerCase();
  if (resolved.kind === "string") {
    if (resolved.enum?.length) return JSON.stringify(resolved.enum[0]);
    if (resolved.format === "date-time") return '"2026-01-01T00:00:00Z"';
    if (resolved.format === "date") return '"2026-01-01"';
    if (resolved.format === "uuid") return '"3fa85f64-5717-4562-b3fc-2c963f66afa6"';
    if (resolved.format === "binary") return 'new Blob(["..."])';
    if (resolved.format === "email" || field.includes("email")) return '"ada@example.com"';
    if (resolved.format === "uri" || field.endsWith("url") || field.endsWith("uri")) return '"https://example.com"';
    if (field === "id" || field.endsWith("_id") || field.endsWith("id")) return JSON.stringify(`${(name.replace(/_?id$/i, "") || "item").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase()}_123`);
    if (field.includes("name")) return '"Ada Lovelace"';
    if (field.includes("currency")) return '"usd"';
    return JSON.stringify(name ? name.replace(/[^A-Za-z0-9]+/g, " ").trim().toLowerCase() || "text" : "text");
  }
  if (resolved.kind === "integer" || resolved.kind === "number") return field.includes("limit") ? "20" : "1";
  if (resolved.kind === "boolean") return "true";
  if (resolved.kind === "array") return depth > 2 ? "[]" : `[${tsExampleLiteral(resolved.items, schemas, name.replace(/s$/, ""), depth + 1)}]`;
  if (resolved.kind === "union") return resolved.variants[0] ? tsExampleLiteral(resolved.variants[0], schemas, name, depth + 1) : "{}";
  if (resolved.kind === "object") {
    if (depth > 3) return "{}";
    const fields = resolved.required.flatMap((key) => {
      const value = resolved.properties[key];
      return value ? [`${tsPropertyKey(key)}: ${tsExampleLiteral(value, schemas, key, depth + 1)}`] : [];
    });
    return fields.length ? `{ ${fields.join(", ")} }` : "{}";
  }
  return "{}";
}

function tsCompilingExample(member: string, op: Operation, schemas: Record<string, Schema>): string {
  const args: string[] = op.pathParams.map((param) => tsExampleLiteral(param.schema, schemas, param.example === undefined ? param.name : "", 0));
  op.pathParams.forEach((param, index) => { if (param.example !== undefined) args[index] = JSON.stringify(param.example); });
  const requiredQuery = op.queryParams.filter((param) => param.required);
  const requiredHeaders = op.headerParams.filter((param) => param.required);
  const tail: string[] = [];
  if (op.body) tail.push(op.bodyRequired || requiredQuery.length || requiredHeaders.length ? tsExampleLiteral(op.body, schemas, "", 0) : "");
  if (op.queryParams.length) {
    tail.push(requiredQuery.length
      ? `{ ${requiredQuery.map((param) => `${tsPropertyKey(param.name)}: ${param.example !== undefined ? JSON.stringify(param.example) : tsExampleLiteral(param.schema, schemas, param.name, 1)}`).join(", ")} }`
      : requiredHeaders.length ? "undefined" : "");
  }
  if (requiredHeaders.length) tail.push(`{ ${requiredHeaders.map((param) => `${JSON.stringify(param.name)}: ${exampleHeaderValue(param.name)}`).join(", ")} }`);
  while (tail.length && tail[tail.length - 1] === "") tail.pop();
  const call = `client.${member}(${[...args, ...tail.map((arg) => arg || "undefined")].join(", ")})`;
  const kind = tsResponseKind(op);
  if (kind === "binary") return `const response = await ${call};\n * const bytes = new Uint8Array(await response.arrayBuffer());`;
  return `const result = await ${call};`;
}

function tsExampleValue(schema: Schema): string {
  if (schema.kind === "string") return schema.enum?.[0] ? JSON.stringify(schema.enum[0]) : '"..."';
  if (schema.kind === "number" || schema.kind === "integer") return "1";
  if (schema.kind === "boolean") return "false";
  if (schema.kind === "array") return "[]";
  if (schema.kind === "object") {
    const fields = schema.required.flatMap((name) => {
      const field = schema.properties[name];
      return field ? [`${JSON.stringify(name)}: ${tsExampleValue(field)}`] : [];
    });
    return `{ ${fields.join(", ")} }`;
  }
  return "undefined as never";
}

function tsPagerExample(resourceName: string, alias: string, op: Operation, deprecated: boolean, docs?: TsExampleContext): string {
  const member = tsMember(resourceName, alias);
  const pager = docs?.pager(op);
  if (docs && pager) {
    // The pager the client exposes (`client.audit_logs` is not an accessor;
    // `client.auditLogs.paginate` is), called with the documented call's values.
    const call = buildDocCall(docs.api, docs.resource, op, { ts: docs.names(docs.resource, op) }, { hints: docs.hints });
    const queryRequired = op.queryParams.some((param) => param.required);
    const query = tsLiteral(call.args.query);
    const args = op.pagination?.location === "body"
      ? [...(asObject(op.body ?? { kind: "any" }, docs.api.schemas)?.required.length || queryRequired ? [tsLiteral(call.args.body ?? {})] : []), ...(queryRequired ? [query] : [])]
      : queryRequired ? [query] : [];
    const target = `client.${deprecated ? pager.deprecated : pager.primary}(${args.join(", ")})`;
    return deprecated ? `const rows = await ${target};` : `for await (const row of ${target}) {}`;
  }
  const args: string[] = [];
  const queryRequired = op.queryParams.some((param) => param.required);
  if (op.pagination?.location === "body") {
    const body = op.body?.kind === "object" ? op.body : undefined;
    const bodyRequired = Boolean(body?.required.length);
    if (bodyRequired || queryRequired) args.push(body ? tsExampleValue(body) : "undefined as never");
    if (queryRequired) {
      args.push(`{ ${op.queryParams.filter((param) => param.required).map((param) => `${JSON.stringify(param.name)}: ${tsExampleValue(param.schema)}`).join(", ")} }`);
    }
  } else if (queryRequired) {
    args.push(`{ ${op.queryParams.filter((param) => param.required).map((param) => `${JSON.stringify(param.name)}: ${tsExampleValue(param.schema)}`).join(", ")} }`);
  }
  const call = `client.${member}(${args.join(", ")})`;
  return deprecated ? `const rows = await ${call};` : `for await (const row of ${call}) {}`;
}

/** A key must be a stable id the caller owns, so the placeholder is one. */
function exampleHeaderValue(name: string): string {
  return name.toLowerCase() === IDEMPOTENCY_HEADER ? '"your-stable-request-id"' : '"..."';
}

function tsMember(resource: string, alias: string): string {
  const ns = jsIdent(resource);
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(alias) ? `${ns}.${alias}` : `${ns}[${JSON.stringify(alias)}]`;
}

export function tsSurfaceDoc(
  resource: Resource,
  alias: string,
  op: Operation,
  indent: string,
  style?: GenerateStyle,
  lockDocs?: LockDocs,
  errorType?: string,
  schemas?: Record<string, Schema>,
  docs?: TsExampleContext,
): string {
  const summary = docText(lockDocs?.summary ?? op.summary ?? op.name) || "Generated operation.";
  const lines = [`${indent}/**`, `${indent} * ${summary}`];
  const description = lockDocs?.description ?? (style?.fullDocs ? op.description : undefined);
  if (description && docText(description) && docText(description) !== summary) {
    lines.push(`${indent} *`);
    lines.push(...wrapDocLines(description, indent));
  }
  for (const param of op.pathParams) {
    const locked = lockDocs?.params?.[param.name];
    const desc = locked
      ? docText(locked)
      : (style?.fullDocs || schemas) && param.description
        ? docText(param.description)
        : schemas ? `The ${param.name.replace(/[_-]+/g, " ")} in the path.` : "Path parameter.";
    lines.push(`${indent} * @param ${jsIdent(param.name)} ${desc}`);
  }
  if (op.body && op.method !== "get") {
    const bodyDesc = lockDocs?.params?.body ? docText(lockDocs.params.body) : "Request body.";
    lines.push(`${indent} * @param body ${bodyDesc}`);
  }
  if (op.queryParams.length) {
    const first = style?.fullDocs ? op.queryParams.find((param) => param.description)?.description : undefined;
    const queryDesc = lockDocs?.params?.query
      ? docText(lockDocs.params.query)
      : first
        ? docText(first)
        : "Query parameters.";
    lines.push(`${indent} * @param query ${queryDesc}`);
  }
  if (style?.fullDocs || lockDocs?.returns) {
    const ret = lockDocs?.returns
      ? docText(lockDocs.returns)
      : op.successDescription
        ? docText(op.successDescription)
        : "The operation response.";
    lines.push(`${indent} * @returns ${ret}`);
  }
  if (errorType) lines.push(`${indent} * @throws {ApiError} \`body\` is ${errorType} when the API declares one.`);
  const ns = surfaceNs(op, "js", undefined, resource.name) || resource.name;
  const example = lockDocs?.example ?? tsSurfaceExample(ns, alias, op, schemas, docs ? { ...docs, resource } : undefined);
  // A compiling example from #85 spans lines joined by " * "; docCommentLines adds the gutter itself.
  if (example) lines.push(`${indent} * @example`, ...docCommentLines(example.replace(/\n \* /g, "\n"), indent));
  if (op.deprecated && schemas) lines.push(`${indent} * @deprecated The API marks this operation deprecated.`);
  lines.push(`${indent} */`);
  return `${lines.join("\n")}\n`;
}

/**
 * Example code inside a block comment. A spec value may contain the comment
 * terminator, which would end the comment and turn the rest into live code, so it
 * is written `*\/` (the same string once a reader copies it into a JS string).
 * Every line of a multi-line example keeps the ` * ` gutter.
 */
export function docCommentLines(example: string, indent: string): string[] {
  return example.replace(/\*\//g, "*\\/").split("\n").map((line) => `${indent} *${line ? ` ${line}` : ""}`);
}

function tsPagerDoc(
  resourceName: string,
  op: Operation,
  alias: string,
  deprecated = false,
  style?: GenerateStyle,
  lockDocs?: LockDocs,
  docs?: TsExampleContext,
): string {
  const summary = op.summary ? `${op.summary} (all pages)` : "Walk every page";
  const pagerDocs: LockDocs = {
    ...lockDocs,
    summary,
    example: lockDocs?.example ?? tsPagerExample(resourceName, alias, op, deprecated, docs),
  };
  const body = tsSurfaceDoc(
    { name: resourceName, singular: resourceName, operations: [op] },
    alias,
    { ...op, summary },
    "  ",
    style,
    pagerDocs,
  );
  if (!deprecated) return body;
  return body.replace("  /**\n", `  /**\n  * Every row across every page, collected into one array (buffered in memory). ${PAGER_PRIMARY.js} streams the same rows.\n`);
}

/** "$.pagination.next_cursor" -> "page?.pagination?.next_cursor" */
function tsPathRead(path: string): string {
  return pathSegments(path).reduce((expr, part) => `${expr}?.${part}`, "page");
}

/** The pager's items read, typed structurally: a paginated success is often a
 *  union whose error-envelope member lacks the items key, so a direct property
 *  read fails tsc. The cast names only the path down to the items array, keeps
 *  the item type, and is runtime-identical to the optional chain. */
function tsRowsRead(path: string, item: string): string {
  const parts = pathSegments(path);
  let shape = `Array<${item}>`;
  for (let i = parts.length - 1; i >= 0; i -= 1) shape = `{ ${JSON.stringify(parts[i])}?: ${shape} }`;
  const chain = parts.reduce((expr, part) => `${expr}?.[${JSON.stringify(part)}]`, `(page as ${shape} | undefined)`);
  return `${chain} ?? []`;
}

export function hasPaginatedOps(api: ApiIR): boolean {
  return api.resources.some((resource) => resource.operations.some((op) => op.pagination && isPageable(op, api.schemas)));
}

export function tsListAll(
  op: Operation,
  api: ApiIR,
  sanitize: boolean,
  aliases: Map<string, string>,
  ids: Map<string, string>,
  resourceName: string,
  queryTypeName?: string,
  bodyTypeName?: string,
  generateStyle?: GenerateStyle,
  lock?: Lockfile,
  hoist?: Hoist,
  exampleContext?: Omit<TsExampleContext, "resource">,
): string {
  const id = pagerMethodId(op, "js", sanitize, ids, resourceName, "primary");
  const deprecatedId = pagerMethodId(op, "js", sanitize, ids, resourceName, "deprecated");
  const list = methodId(op, "js", sanitize, ids, resourceName);
  const items = op.pagination?.itemsPath ?? "$";
  const style = op.pagination?.style ?? "cursor";
  const cursorKey = op.pagination?.param ?? "cursor";
  const limitKey = op.pagination?.limitParam;
  // The paginator advances a numeric counter or a wire cursor, but the spec may type
  // the declared query or body field as a string. Send the injected value in that
  // field's scalar type so the generated call type-checks.
  const paginationBody = op.pagination?.location === "body" ? asObject(op.body ?? { kind: "any" }, api.schemas) : undefined;
  const kindOf = (name: string): "string" | "integer" | "number" | "boolean" | undefined => {
    const schema = paginationBody?.properties[name] ?? op.queryParams.find((p) => p.name === name)?.schema;
    return schema ? scalarKind(schema, api.schemas) : undefined;
  };
  const coerce = (expr: string, kind: ReturnType<typeof kindOf>, nullable = false): string => {
    const wrap = kind === "string" ? `String(${expr})` : kind === "integer" || kind === "number" ? `Number(${expr})` : expr;
    if (wrap === expr) return expr;
    // The empty branch is a literal `undefined`, not the variable: under a non-strict
    // tsconfig the variable's `undefined` member is erased and the leftover string arm
    // fails TS2322 against a numeric param. The kit must typecheck where it is consumed,
    // strict or not.
    return nullable ? `(${expr} == null ? undefined : ${wrap})` : wrap;
  };
  // The counter and the read limit are already numbers, so only a string-typed
  // param needs a cast; a numeric param takes the value unchanged.
  const coerceNumeric = (expr: string, kind: ReturnType<typeof kindOf>): string =>
    kind === "string" ? `String(${expr})` : expr;
  const cursorKind = kindOf(cursorKey);
  const limitKind = limitKey ? kindOf(limitKey) : undefined;
  // No declared limit param means no limit to send. An undeclared query key is drift
  // we would be adding ourselves, and some APIs reject it.
  const limitRead = limitKey ? `    let limit = query[${JSON.stringify(limitKey)}];\n` : "";
  // Spread the key in only when there is a value. A linked next that omits the page
  // size leaves limit undefined, and a bare cast would put the literal "undefined" on
  // the wire; a `limit == null ? undefined` guard does not type-check against a
  // required param. Omitting the key is what the Python pager already does.
  const limitArg = limitKey ? `, ...(limit == null ? {} : { ${JSON.stringify(limitKey)}: ${coerceNumeric("limit", limitKind)} })` : "";
  const shortPageStop = limitKey
    ? `      const requestedSize = Number(limit);
      if (Number.isFinite(requestedSize) && requestedSize > 0 && rows.length < requestedSize) break;
`
    : "";
  const item = tsListItemType(op, api, aliases, hoist);
  const queryType = queryTypeName ?? (op.queryParams.length ? tsQueryType(op.queryParams, sanitize, aliases) : undefined);
  // Read the path the IR declares. A fixed list of envelope keys reads the wrong field
  // and yields nothing, which looks like an empty API rather than a generator bug. With
  // no declared path, looseRows reads the same keys the harness itemsFromPage reads, so
  // the two row counts cannot diverge on an object-bodied page. A pager with declared
  // pagination reads strictly: a page it cannot locate rows in throws instead of
  // silently ending the walk with zero rows, which is the money-bug shape.
  const rowsExpr = (strict: boolean): string =>
    items === "$" ? `looseRows(page${strict ? ", true" : ""}) as Array<${item}>` : tsRowsRead(items, item);
  const rows = rowsExpr(Boolean(op.pagination));
  const progressCheck = `      // A server that ignores its continuation can replay a page forever.
      // Reject the repeat before yielding duplicate rows. Only the previous page is
      // held, so a streaming walk stays O(1) in memory however long the list is.
      const pageKey = paginationPageKey(rows);
      if (pageKey === lastPageKey) throw new Error("pagination made no progress: repeated page");
      lastPageKey = pageKey;
`;
  const docs = lockDocsFor(op, lock, generateStyle);
  const owner = api.resources.find((resource) => resource.operations.includes(op));
  const exampleDocs = owner && exampleContext ? { ...exampleContext, resource: owner } : undefined;
  const doc = tsPagerDoc(resourceName, op, PAGER_PRIMARY.js, false, generateStyle, docs, exampleDocs);
  const deprecatedDoc = tsPagerDoc(resourceName, op, PAGER_DEPRECATED.js, true, generateStyle, docs, exampleDocs);
  // No `= {}` default when a parameter is required: an empty object is not assignable to a required-member type.
  const queryRequired = op.queryParams.some((param) => param.required);
  const paramsDefault = queryRequired ? "" : " = {}";
  const queryOptional = queryRequired ? "" : "?";
  const wrapArgs = queryType ? `query${queryOptional}: ${queryType}` : "";
  const wrapCall = queryType ? "query" : "";
  const wrap = `${deprecatedDoc}  async ${deprecatedId}(${wrapArgs}): Promise<Array<${item}>> {
    const rows: Array<${item}> = [];
    for await (const row of this.${id}(${wrapCall})) rows.push(row);
    return rows;
  }`;
  if (!op.pagination) {
    // Spread into a fresh literal: a named params type has no index signature to pass bare.
    const call = queryType ? `this.${list}({ ...query })` : `this.${list}()`;
    const args = queryType ? `query: ${queryType}${paramsDefault}` : "";
    return `${doc}  async *${id}(${args}): AsyncGenerator<${item}> {
    const page = await ${call};
    const rows = ${rows};
    for (const row of rows) yield row;
  }

${wrap}`;
  }
  const named = op.pagination?.cursorPath ? tsPathRead(op.pagination.cursorPath) : undefined;
  // When the spec names the cursor we read exactly that. Guessing a second field would
  // paper over spec-versus-wire drift, which is the thing lockstep is supposed to report.
  const next = named ?? "looseNext(page)";
  const pageQuery = queryType ?? "Record<string, string | number | boolean | undefined>";
  const terminal = op.pagination?.currentPagePath && op.pagination.totalPagesPath
    ? `      const declaredCurrentPage = Number(${tsPathRead(op.pagination.currentPagePath)});
      const declaredTotalPages = Number(${tsPathRead(op.pagination.totalPagesPath)});
      if (Number.isFinite(declaredCurrentPage) && Number.isFinite(declaredTotalPages) && declaredCurrentPage >= declaredTotalPages) break;
`
    : "";
  const pageCall = (body: string | undefined, query: string | undefined): string => {
    const args: string[] = [];
    if (op.body) args.push(body ?? "undefined");
    if (op.queryParams.length) args.push(query ?? "undefined");
    if (op.headerParams.length) args.push("undefined");
    if (op.cookieParams.length) args.push("undefined");
    args.push("opts");
    return `this.${list}(${args.join(", ")})`;
  };
  if (op.pagination.location === "body") {
    const bodyType = bodyTypeName ?? "Record<string, unknown>";
    const bodyRequired = Boolean(paginationBody?.required.length);
    const bodyQueryRequired = op.queryParams.some((param) => param.required);
    const bodyDefault = bodyRequired || bodyQueryRequired ? "" : " = {}";
    const extraQuery = queryType ? `, query${bodyQueryRequired ? "" : "?"}: ${queryType}` : "";
    const callQuery = queryType ? ", query" : "";
    const pageWrap = `${deprecatedDoc}  async ${deprecatedId}(body: ${bodyType}${bodyDefault}${extraQuery}, opts?: RequestOptions): Promise<Array<${item}>> {
    const rows: Array<${item}> = [];
    for await (const row of this.${id}(body${callQuery}, opts)) rows.push(row);
    return rows;
  }`;
    const bodyLimitRead = limitKey ? `    let limit = body[${JSON.stringify(limitKey)}];\n` : "";
    const bodyLimitArg = limitKey ? `, ...(limit == null ? {} : { ${JSON.stringify(limitKey)}: ${coerceNumeric("limit", limitKind)} })` : "";
    if (style === "page") {
      const advance = named
        ? `      const nextValue = ${named};
      if (rows.length === 0 || nextValue == null) break;
      const nextPage = Number(nextValue);
      if (!Number.isFinite(nextPage) || nextPage <= pageNo) break;
      pageNo = nextPage;`
        : `      if (rows.length === 0) break;
      pageNo += 1;`;
      return `${doc}  async *${id}(body: ${bodyType}${bodyDefault}${extraQuery}, opts?: RequestOptions): AsyncGenerator<${item}> {
    const template = { ...body };
    let pageNo = Number(body[${JSON.stringify(cursorKey)}] ?? 1);
    if (!Number.isFinite(pageNo) || pageNo < 1) pageNo = 1;
    let lastPageKey: string | undefined;
${bodyLimitRead}    for (;;) {
      const requestBody = { ...template, ${JSON.stringify(cursorKey)}: ${coerceNumeric("pageNo", cursorKind)}${bodyLimitArg} };
      const page = await ${pageCall("requestBody", queryType ? "query" : undefined)};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
${terminal}${advance}
    }
  }

${pageWrap}`;
    }
    if (style === "offset") {
      return `${doc}  async *${id}(body: ${bodyType}${bodyDefault}${extraQuery}, opts?: RequestOptions): AsyncGenerator<${item}> {
    const template = { ...body };
    let offset = Number(body[${JSON.stringify(cursorKey)}] ?? 0) || 0;
    let lastPageKey: string | undefined;
${bodyLimitRead}    for (;;) {
      const requestBody = { ...template, ${JSON.stringify(cursorKey)}: ${coerceNumeric("offset", cursorKind)}${bodyLimitArg} };
      const page = await ${pageCall("requestBody", queryType ? "query" : undefined)};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      const rec = page && typeof page === "object" && !Array.isArray(page) ? page as { next?: unknown } : undefined;
      if (rec && "next" in rec && (rec.next === null || rec.next === "")) break;
      if (rows.length === 0) break;
${shortPageStop}      offset += rows.length;
    }
  }

${pageWrap}`;
    }
    return `${doc}  async *${id}(body: ${bodyType}${bodyDefault}${extraQuery}, opts?: RequestOptions): AsyncGenerator<${item}> {
    const template = { ...body };
    let cursor: string | number | undefined = body[${JSON.stringify(cursorKey)}] as string | number | undefined;
    const seenCursors = new Set<string>(cursor == null ? [] : [String(cursor)]);
    let lastPageKey: string | undefined;
${bodyLimitRead}    for (;;) {
      const requestBody = { ...template, ...(cursor == null ? {} : { ${JSON.stringify(cursorKey)}: ${coerce("cursor", cursorKind, false)} })${bodyLimitArg} };
      const page = await ${pageCall("requestBody", queryType ? "query" : undefined)};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      let next: unknown = ${next};
      if ((next == null || String(next) === "") && rows.length > 0) next = hasMoreNext(page, rows, ${isAfterParam(cursorKey)});
      if (next == null || String(next) === "" || rows.length === 0) break;
      const key = String(next);
      if (seenCursors.has(key)) break;
      seenCursors.add(key);
      cursor = ${coerce("next", cursorKind, true)};
    }
  }

${pageWrap}`;
  }
  const pageWrap = `${deprecatedDoc}  async ${deprecatedId}(query${queryOptional}: ${pageQuery}, opts?: RequestOptions): Promise<Array<${item}>> {
    const rows: Array<${item}> = [];
    for await (const row of this.${id}(query, opts)) rows.push(row);
    return rows;
  }`;
  if (style === "page") {
    const advance = named
      ? `      const nextValue = ${named};
      if (nextValue == null) break;
      const nextPage = Number(nextValue);
      if (!Number.isFinite(nextPage) || nextPage <= pageNo) break;
      pageNo = nextPage;`
      // Never stop on a short page: a server that caps per_page below the requested
      // value returns a short-but-full page with more to come.
      : `      pageNo += 1;`;
    return `${doc}  async *${id}(query: ${pageQuery}${paramsDefault}, opts?: RequestOptions): AsyncGenerator<${item}> {
    let q = { ...query };
    let pageNo = Number(query[${JSON.stringify(cursorKey)}] ?? 1);
    if (!Number.isFinite(pageNo) || pageNo < 1) pageNo = 1;
    let lastPageKey: string | undefined;
${limitRead}    for (;;) {
      const requestQuery = { ...q, ${JSON.stringify(cursorKey)}: ${coerceNumeric("pageNo", cursorKind)}${limitArg} };
      const page = await ${pageCall(undefined, "requestQuery")};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      // An empty page ends the walk even when the body still carries a continuation.
      // Following a next link past the end is an unbounded GET flood of a live API.
      if (rows.length === 0) break;
      const linkedNext = page && typeof page === "object" && !Array.isArray(page) ? (page as { next?: unknown }).next : undefined;
      const linked = continuationQuery(linkedNext, this.options.baseUrl, ${JSON.stringify(op.path)}, requestQuery);
      if (linked) {
        const linkedPage = Number(linked[${JSON.stringify(cursorKey)}]);
        if (!Number.isFinite(linkedPage) || linkedPage <= pageNo) break;
        q = linked as unknown as typeof q;
        pageNo = linkedPage;
${limitKey ? `        limit = q[${JSON.stringify(limitKey)}];` : ""}
        continue;
      }
${terminal}${advance}
    }
  }

${pageWrap}`;
  }
  if (style === "offset") {
    // An offset API carries no cursor on the wire: the client advances the offset
    // itself, by the rows it saw. Treating the offset param as a cursor (the old
    // fallthrough) never advanced and ended every walk on page one. Stops on an
    // empty page, and on a short page when the request carried a limit.
    return `${doc}  async *${id}(query: ${pageQuery}${paramsDefault}, opts?: RequestOptions): AsyncGenerator<${item}> {
    let q = { ...query };
    let offset = Number(query[${JSON.stringify(cursorKey)}] ?? 0) || 0;
    let lastPageKey: string | undefined;
${limitRead}    for (;;) {
      const requestQuery = { ...q, ${JSON.stringify(cursorKey)}: ${coerceNumeric("offset", cursorKind)}${limitArg} };
      const page = await ${pageCall(undefined, "requestQuery")};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      // An empty page ends the walk even when the body still carries a continuation.
      // Following a next link past the end is an unbounded GET flood of a live API.
      if (rows.length === 0) break;
      // An explicit next: null (or "") is the wire saying done. Absence says nothing
      // and the arithmetic continues, so a page that omits it cannot end the walk early.
      const rec = page && typeof page === "object" && !Array.isArray(page) ? page as { next?: unknown } : undefined;
      if (rec && "next" in rec && (rec.next === null || rec.next === "")) break;
      const linked = continuationQuery(rec?.next, this.options.baseUrl, ${JSON.stringify(op.path)}, requestQuery);
      if (linked) {
        const linkedOffset = Number(linked[${JSON.stringify(cursorKey)}]);
        if (!Number.isFinite(linkedOffset) || linkedOffset <= offset) break;
        q = linked as unknown as typeof q;
        offset = linkedOffset;
${limitKey ? `        limit = q[${JSON.stringify(limitKey)}];` : ""}
        continue;
      }
${shortPageStop}      offset += rows.length;
    }
  }

${pageWrap}`;
  }
  return `${doc}  async *${id}(query: ${pageQuery}${paramsDefault}, opts?: RequestOptions): AsyncGenerator<${item}> {
    let q = { ...query };
    let cursor: string | number | undefined = query[${JSON.stringify(cursorKey)}] as string | number | undefined;
    const seenCursors = new Set<string>(cursor == null ? [] : [String(cursor)]);
    let lastPageKey: string | undefined;
${limitRead}    for (;;) {
      const requestQuery = { ...q, ...(cursor == null ? {} : { ${JSON.stringify(cursorKey)}: ${coerce("cursor", cursorKind, false)} })${limitArg} };
      const page = await ${pageCall(undefined, "requestQuery")};
      const rows = ${rows};
${progressCheck}      for (const row of rows) yield row;
      let next: unknown = ${next};
      const linkedNext = page && typeof page === "object" && !Array.isArray(page) ? (page as { next?: unknown }).next : undefined;
      const linked = continuationQuery(linkedNext, this.options.baseUrl, ${JSON.stringify(op.path)}, requestQuery);
      if (linked) {
        q = linked as unknown as typeof q;
        next = linked[${JSON.stringify(cursorKey)}] as unknown as string | number | undefined;
${limitKey ? `        limit = q[${JSON.stringify(limitKey)}];` : ""}
      }
${named ? "" : `      // No declared cursor: has_more: false ends the walk, as the Python pager and the check oracle do.
      if (page && typeof page === "object" && !Array.isArray(page) && (page as { has_more?: unknown }).has_more === false) break;
`}      // A has_more page that names no cursor continues after its last row's id when the
      // parameter takes one: an after-style parameter, or any cursor parameter when the spec
      // declares no cursor path. Stopping here would return page one as the whole list.
      if ((next == null || String(next) === "") && !linked && rows.length > 0) next = hasMoreNext(page, rows, ${isAfterParam(cursorKey) || !named});
      if (next == null || String(next) === "" || rows.length === 0) break;
      const cursorKey = String(next);
      if (seenCursors.has(cursorKey)) break;
      seenCursors.add(cursorKey);
      // The injected value is coerced to the param type at the call, so the cursor
      // itself stays the loose wire type looseNext returns.
      cursor = ${coerce("next", cursorKind, true)};
    }
  }

${pageWrap}`;
}

function tsParamFieldType(schema: Schema, aliases: Map<string, string>, hoist?: Hoist): string {
  if (schema.kind === "union") {
    const kept = schema.variants.filter((variant) => variant.kind !== "any");
    if (kept.length && kept.length < schema.variants.length) {
      return tsType({ ...schema, variants: kept }, aliases, false, hoist);
    }
  }
  return tsType(schema, aliases, false, hoist);
}

export function tsQueryType(
  params: { name: string; schema: Schema; required: boolean }[],
  _sanitize: boolean,
  aliases: Map<string, string>,
  hoist?: Hoist,
): string {
  // Keyed by the wire name, not a sanitized identifier: three distinct range
  // filters (DateCreated, DateCreated<, DateCreated>) no longer collapse onto
  // one property and emit a duplicate-identifier interface. renderTs quotes a
  // key that is not a plain identifier, so each survives and reaches the wire.
  const node: TypeNode = {
    kind: "object",
    fields: params.map((param) => {
      const field = hoist ? nestHoist(hoist, `Params${pascalTypeName(param.name)}`) : undefined;
      return {
        wire: param.name,
        required: param.required,
        type: { kind: "raw", ts: tsParamFieldType(param.schema, aliases, field) },
      };
    }),
  };
  return renderTs(node);
}

export function emitParamTypes(types: Map<string, string>): string {
  if (!types.size) return "";
  const parts = [...types.entries()].map(([name, body]) => {
    const trimmed = body.trim();
    if (isPureObjectType(trimmed)) return `export interface ${name} ${trimmed}`;
    return `export type ${name} = ${trimmed};`;
  });
  return `${parts.join("\n\n")}\n\n`;
}

/** Marks where one emitted module ends and the next begins. Stripped from the single-file form. */
export const TS_MODULE_MARK = "//@@module ";

/** The names a kit carries so the SDK reads as the API owner's, never as the generator's. */
export interface TsSdkBrand {
  /** npm package name. Sent in the user agent and used to brand error identity. */
  packageName: string;
  version: string;
  /** Upper snake prefix for `<PREFIX>_API_KEY` and `<PREFIX>_BASE_URL`. */
  envPrefix: string;
}

/**
 * Upper snake case of the title's words. A word is never split on its inner capitals:
 * the owner writes OPENAI_API_KEY and ELEVENLABS_API_KEY, not OPEN_AI or ELEVEN_LABS.
 */
export function tsEnvPrefix(api: ApiIR): string {
  const prefix = apiNameParts(api).join("_").replace(/^[^A-Za-z]+/, "").toUpperCase();
  return prefix || "API";
}

export function tsSdkBrand(api: ApiIR, publish?: PublishConfig): TsSdkBrand {
  return {
    packageName: packageNames(api, publish).npm,
    version: kitVersion(api, publish?.version),
    envPrefix: publish?.envPrefix ?? tsEnvPrefix(api),
  };
}

/** How the success body reaches the caller. Read by the signature and by the request call. */
export function tsResponseKind(op: Operation): "json" | "sse" | "binary" | "text" {
  if (op.stream) return "sse";
  const media = (op.successMediaType ?? "").split(";")[0]!.trim().toLowerCase();
  if (!media || /json/.test(media)) return "json";
  if (media.startsWith("text/") || media === "application/xml" || media.endsWith("+xml")) return "text";
  return "binary";
}

/**
 * One event of the stream. Read from the `text/event-stream` schema, never from
 * `success`: on an operation that also answers JSON, `success` is the JSON body.
 */
export function tsSseItemType(op: Operation, typeAliases: Map<string, string>): string {
  return op.streamEvent ? tsType(op.streamEvent, typeAliases) : "unknown";
}

export function stripTsModuleMarks(marked: string): string {
  return marked.split("\n").filter((line) => !line.startsWith(TS_MODULE_MARK)).join("\n");
}
