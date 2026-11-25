import { type ApiIR, type Operation, IDEMPOTENCY_HEADER } from "../ir.js";
import { pyIdent } from "../ident.js";
import { asObject, resolveSchema } from "../schema.js";
import type { LockDocs } from "../lock/v2.js";
import { pascalTypeName, type TypeRegistry, type Hoist, nestHoist, collectSchemaRefs, pathSegments } from "./shared.js";
import type { PythonSemanticFieldPlan, PythonSemanticInputPlan } from "./plan.js";
import { pyType, pyTypedDict } from "./docs-helpers.js";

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
