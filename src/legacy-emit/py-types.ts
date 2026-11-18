import { type ApiIR, type Operation, type Schema, IDEMPOTENCY_HEADER } from "../ir.js";
import { pyIdent } from "../ident.js";
import { pyOptional, pyUnion } from "../python-floor.js";
import { asObject, resolveSchema, UNRESOLVED_REF_TYPE } from "../schema.js";
import type { LockDocs } from "../lockfile.js";
import { pascalTypeName, type TypeRegistry, type Hoist, nestHoist, takeTypeName, type InputTypeContext, schemaContainsBinary, collectSchemaRefs, pathSegments } from "./shared.js";
import type { PythonSemanticFieldPlan, PythonSemanticInputPlan } from "./plan.js";

function quoteIdent(ident: string, quote: boolean): string {
  return quote ? JSON.stringify(ident) : ident;
}

function pyNamedType(
  schema: Schema,
  aliases: Map<string, string>,
  pep604: boolean,
  quoteRefs = false,
  defining?: string,
): string | undefined {
  if (schema.kind === "ref") {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    return quoteIdent(ident, quoteRefs || ident === defining);
  }
  if (schema.kind === "object" && schema.name && aliases.has(schema.name)) {
    const ident = aliases.get(schema.name);
    if (!ident) return undefined;
    const named = quoteIdent(ident, quoteRefs || ident === defining);
    return schema.nullable ? pyOptional(named, pep604) : named;
  }
  return undefined;
}

function withPyNone(schema: Schema, inner: string, pep604: boolean): string {
  if (schema.kind === "any" || !schema.nullable) return inner;
  if (inner.includes("| None") || inner.startsWith("Optional[")) return inner;
  return pyOptional(inner, pep604);
}

export function pyType(
  schema: Schema,
  aliases: Map<string, string> = new Map(),
  expand = false,
  pep604 = false,
  quoteRefs = false,
  defining?: string,
  hoist?: Hoist,
  input?: InputTypeContext,
): string {
  if (!expand && !(input && schemaContainsBinary(schema, input.schemas))) {
    const named = pyNamedType(schema, aliases, pep604, quoteRefs, defining);
    if (named) return withPyNone(schema, named, pep604);
  }
  let inner = "object";
  switch (schema.kind) {
    case "string":
      inner = input && schema.format === "binary"
        ? input.binaryType
        : schema.enum?.length
        ? `Literal[${schema.enum.map((value) => JSON.stringify(value)).join(", ")}]`
        : "str";
      break;
    case "number":
      inner = "float";
      break;
    case "integer":
      inner = "int";
      break;
    case "boolean":
      inner = "bool";
      break;
    case "array":
      inner = `list[${pyType(schema.items, aliases, false, pep604, quoteRefs, defining, hoist && nestHoist(hoist, "Item"), input)}]`;
      break;
    case "object": {
      const entries = Object.entries(schema.properties);
      const open = hoist?.reg.open.get(schema);
      if (open) {
        inner = quoteIdent(open, quoteRefs);
        break;
      }
      // Same rule as TypeScript: an inline shape with properties earns a name at module level.
      if (!hoist?.name || !entries.length) {
        inner = "dict[str, object]";
        break;
      }
      const ident = takeTypeName(hoist.reg, hoist.name);
      hoist.reg.open.set(schema, ident);
      hoist.reg.types.set(ident, pyTypedDict(ident, schema, aliases, pep604, hoist.reg, input));
      hoist.reg.open.delete(schema);
      inner = quoteIdent(ident, quoteRefs);
      break;
    }
    case "union":
      // Variants stay inline: a union member has no property name to be named after.
      inner = pyUnion(schema.variants.map((variant) => pyType(variant, aliases, false, pep604, quoteRefs, defining, undefined, input)), pep604);
      break;
    case "ref": {
      const target = input?.schemas[schema.name];
      if (input && target && !input.refs?.has(schema.name) && schemaContainsBinary(target, input.schemas)) {
        const refs = new Set(input.refs);
        refs.add(schema.name);
        inner = pyType(target, aliases, true, pep604, quoteRefs, defining, hoist, { ...input, refs });
      } else {
        const ident = aliases.get(schema.name);
        inner = ident === undefined
          ? UNRESOLVED_REF_TYPE.py
          : quoteIdent(ident, quoteRefs || ident === defining);
      }
      break;
    }
    case "any":
      inner = "object";
      break;
  }
  return withPyNone(schema, inner, pep604);
}

/**
 * Renders one TypedDict. The functional form is evaluated at import time, so it quotes
 * every reference; the class form is under `from __future__ import annotations` and does
 * not need to. Either way a declaration may sit anywhere in the file.
 */
function pyTypedDict(
  ident: string,
  schema: Extract<Schema, { kind: "object" }>,
  aliases: Map<string, string>,
  pep604: boolean,
  reg: TypeRegistry,
  input?: InputTypeContext,
): string {
  const entries = Object.entries(schema.properties);
  const classOk = entries.every(([key]) => pyIdent(key) === key);
  const fields = entries.map(([key, value]) => {
    const ty = pyType(value, aliases, false, pep604, !classOk, undefined, { name: `${ident}${pascalTypeName(key)}`, reg }, input);
    const annotated = schema.required.includes(key) ? ty : `NotRequired[${ty}]`;
    return classOk ? `    ${key}: ${annotated}` : `    ${JSON.stringify(key)}: ${annotated},`;
  });
  return classOk
    ? `class ${ident}(TypedDict):\n    \"\"\"Generated schema type.\"\"\"\n${fields.join("\n")}`
    : `${ident} = TypedDict(${JSON.stringify(ident)}, {\n${fields.join("\n")}\n})`;
}

function orderSchemaNames(api: ApiIR): string[] {
  const names = Object.keys(api.schemas);
  const known = new Set(names);
  const deps = new Map<string, Set<string>>();
  for (const name of names) {
    const refs = new Set<string>();
    collectSchemaRefs(api.schemas[name], refs, name);
    refs.delete(name);
    for (const ref of [...refs]) {
      if (!known.has(ref)) refs.delete(ref);
    }
    deps.set(name, refs);
  }
  const remaining = new Set(names);
  const ordered: string[] = [];
  const rank = (name: string): number => (api.schemas[name]?.kind === "object" ? 0 : 1);
  const byKindThenName = (a: string, b: string): number => rank(a) - rank(b) || a.localeCompare(b);
  while (remaining.size) {
    const ready = [...remaining].filter((name) => [...(deps.get(name) ?? [])].every((dep) => !remaining.has(dep)));
    const batch = (ready.length ? ready : [...remaining]).sort(byKindThenName).slice(0, ready.length || 1);
    for (const name of batch) {
      remaining.delete(name);
      ordered.push(name);
    }
  }
  return ordered;
}

export function emitPyTypes(api: ApiIR, aliases: Map<string, string>, pep604: boolean, reg: TypeRegistry): string {
  const parts: string[] = [];
  for (const name of orderSchemaNames(api)) {
    const schema = api.schemas[name];
    if (!schema) continue;
    const ident = aliases.get(name) ?? pyIdent(name);
    if (schema.kind === "object") {
      if (!Object.keys(schema.properties).length) {
        parts.push(`${ident} = dict[str, object]`);
        continue;
      }
      parts.push(pyTypedDict(ident, schema, aliases, pep604, reg));
    } else {
      parts.push(`${ident} = ${pyType(schema, aliases, true, pep604, true, ident)}`);
    }
  }
  return parts.length ? `${parts.join("\n\n")}\n\n` : "";
}

export function pyListItemType(
  op: Operation,
  api: ApiIR,
  aliases: Map<string, string>,
  pep604: boolean,
  hoist?: Hoist,
): string {
  const success = resolveSchema(op.success, api.schemas);
  const itemsPath = op.pagination?.itemsPath ?? (success.kind === "array" ? "$" : "$.data");
  let row = hoist;
  if (itemsPath === "$") {
    return success.kind === "array" ? pyType(success.items, aliases, false, pep604, false, undefined, row && nestHoist(row, "Item")) : "object";
  }
  let current = success;
  for (const segment of pathSegments(itemsPath)) {
    const field = asObject(current, api.schemas)?.properties[segment];
    if (!field) return "object";
    current = resolveSchema(field, api.schemas);
    row = row && nestHoist(row, pascalTypeName(segment));
  }
  return current.kind === "array"
    ? pyType(current.items, aliases, false, pep604, false, undefined, row && nestHoist(row, "Item"))
    : "object";
}

export function escapePyDoc(raw: string): string {
  return raw.replace(/\s+/g, " ").replace(/\\/g, "\\\\").replace(/"""/g, '\\"\\"\\"').trim();
}

interface PythonDocParameter {
  name: string;
  wire: string;
  description?: string;
}

export function pyDoc(
  op: Operation | string,
  fullDocs = false,
  lockDocs?: LockDocs,
  parameters: readonly PythonDocParameter[] = [],
): string {
  if (typeof op === "string") {
    const line = escapePyDoc(op) || "Generated operation.";
    return `        """${line}"""\n`;
  }
  const summary = escapePyDoc(lockDocs?.summary ?? op.summary ?? op.name) || "Generated operation.";
  const description = lockDocs?.description ?? op.description;
  const ret = lockDocs?.returns ?? op.successDescription ?? "The operation response.";
  if (!fullDocs && !lockDocs) return `        """${summary}"""\n`;
  const parts = [summary];
  if (description && escapePyDoc(description) && escapePyDoc(description) !== summary) {
    parts.push("", escapePyDoc(description));
  }
  const documented = parameters.flatMap((parameter) => {
    const description = lockDocs?.params?.[parameter.wire]
      ?? lockDocs?.params?.[parameter.name]
      ?? (fullDocs ? parameter.description : undefined);
    return description?.trim()
      ? [`    ${parameter.name}: ${escapePyDoc(description)}`]
      : [];
  });
  if (documented.length) parts.push("", "Args:", ...documented);
  parts.push("", `Returns: ${escapePyDoc(ret)}`);
  // Blank docstring lines stay empty: no trailing whitespace in the generated source.
  return `        """${parts.map((part, index) => (index === 0 || !part ? part : `        ${part}`)).join("\n")}\n        """\n`;
}

/** The exception class `_error_from_status` raises for a status, or undefined for the base class. */
function pyStatusErrorClass(status: number): string | undefined {
  if (status >= 500) return "InternalServerError";
  return ({ 400: "BadRequestError", 401: "AuthenticationError", 403: "ForbiddenError", 404: "NotFoundError", 409: "ConflictError", 422: "UnprocessableEntityError", 429: "RateLimitError" } as Record<number, string>)[status];
}

/**
 * The `Raises:` lines of a resource method: one per exception class the declared
 * error statuses map to, then the base classes every call can raise.
 */
export function pyRaisesLines(op: Operation): string[] {
  const byClass = new Map<string, number[]>();
  for (const status of [...new Set(op.errorStatuses)].sort((left, right) => left - right)) {
    const name = pyStatusErrorClass(status);
    if (!name) continue;
    byClass.set(name, [...(byClass.get(name) ?? []), status]);
  }
  const answered = (statuses: number[]) => statuses.length === 1 ? String(statuses[0]) : `${statuses.slice(0, -1).join(", ")} or ${statuses[statuses.length - 1]}`;
  return [
    ...[...byClass].map(([name, statuses]) => `${name}: the server answered ${answered(statuses)}.`),
    ...(op.graphql ? ["GraphqlError: the response carried GraphQL errors or omitted the selected field."] : []),
    byClass.size
      ? "ApiError: any other error status. .status_code, .message and .request_id say which."
      : "ApiError: an error status, raised as its subclass (NotFoundError for 404). .status_code, .message and .request_id say which.",
    "ApiConnectionError: no response arrived. ApiTimeoutError when the timeout passed.",
  ];
}

function groupedPythonDescription(params: readonly { name: string; description?: string }[]): string | undefined {
  const descriptions = params.flatMap((param) =>
    param.description?.trim() ? [`${param.name}: ${param.description.trim()}`] : [],
  );
  return descriptions.length ? descriptions.join(" ") : undefined;
}

export function pythonWireDocParameters(
  api: ApiIR,
  op: Operation,
  pathNames: readonly string[],
): PythonDocParameter[] {
  const body = op.body ? resolveSchema(op.body, api.schemas) : undefined;
  return [
    ...op.pathParams.map((param, index) => ({
      name: pathNames[index] ?? param.name,
      wire: param.name,
      description: param.description,
    })),
    ...(op.body ? [{
      name: "body",
      wire: "body",
      description: body?.kind === "object"
        ? groupedPythonDescription(Object.entries(body.descriptions ?? {}).map(([name, description]) => ({ name, description })))
        : undefined,
    }] : []),
    ...(op.queryParams.length ? [{ name: "query", wire: "query", description: groupedPythonDescription(op.queryParams) }] : []),
    ...(op.headerParams.length ? [{ name: "headers", wire: "headers", description: groupedPythonDescription(op.headerParams) }] : []),
    ...(op.cookieParams.length ? [{ name: "cookies", wire: "cookies", description: groupedPythonDescription(op.cookieParams) }] : []),
  ];
}

export function pythonSemanticDocParameters(
  api: ApiIR,
  op: Operation,
  inputs: PythonSemanticInputPlan,
): PythonDocParameter[] {
  const body = op.body ? resolveSchema(op.body, api.schemas) : undefined;
  const bodyDescriptions = body?.kind === "object" ? body.descriptions ?? {} : {};
  const described = (
    params: readonly { name: string; description?: string }[],
    planned: readonly PythonSemanticFieldPlan[],
  ): PythonDocParameter[] => params.map((param, index) => ({
    name: planned[index]?.name ?? param.name,
    wire: param.name,
    description: param.description,
  }));
  return [
    ...described(op.pathParams, inputs.path),
    ...(inputs.body?.kind === "value" ? [{ name: inputs.body.name, wire: "body" }] : []),
    ...(inputs.body?.kind === "fields" ? [
      ...inputs.body.fields.map((field) => ({
        name: field.name,
        wire: field.wire,
        description: bodyDescriptions[field.wire],
      })),
      ...(inputs.body.bodySelector ? [{ name: inputs.body.bodySelector.name, wire: "body" }] : []),
    ] : []),
    ...described(op.queryParams, inputs.query),
    ...described(
      op.headerParams.filter((param) => param.name.toLowerCase() !== IDEMPOTENCY_HEADER),
      inputs.headers,
    ),
    ...described(op.cookieParams, inputs.cookies),
  ];
}
