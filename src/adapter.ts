import type { ApiIR, Omission, Operation, Resource } from "./ir.js";
import { jsIdent, pyIdent } from "./ident.js";
import { operationIdIdent } from "./client/names/legacy.js";
import { nameSurfaceOperation } from "./client/names/overlay.js";
import { formatOmissionRows } from "./graph/diagnostics.js";

export type CallStyle = "lockstep" | "kwargs";

export interface AdapterRoute {
  graphql?: boolean;
  operationId: string;
  resource: string;
  altResources?: string[];
  method: string;
  directMethods?: { ts: string; py: string };
  altMethods: string[];
  pathParams: string[];
  hasBody: boolean;
  hasQuery: boolean;
  hasHeaders?: boolean;
  hasCookies?: boolean;
}

export interface AdapterCall {
  args?: Record<string, unknown>;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string | number | boolean | undefined>;
  cookies?: Record<string, string | number | boolean | undefined>;
}

function uniqueKind(resource: Resource, op: Operation): string {
  const same = resource.operations.filter((item) => item.kind === op.kind);
  if (op.kind !== "action" && same.length === 1) return op.kind;
  return operationIdIdent(op.id, "ts");
}

export function routesFromIr(api: ApiIR): AdapterRoute[] {
  const usedTs = new Set(api.resources.flatMap((resource) => resource.operations.map((op) => jsIdent(nameSurfaceOperation(op).resource))));
  const usedPy = new Set(api.resources.flatMap((resource) => resource.operations.map((op) => pyIdent(nameSurfaceOperation(op).resource))));
  const unique = (base: string, used: Set<string>): string => {
    let name = base || "op";
    let suffix = 2;
    while (used.has(name)) {
      name = `${base}_${suffix}`;
      suffix += 1;
    }
    used.add(name);
    return name;
  };
  return api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const legacyResource = jsIdent(resource.name);
      const legacyMethod = uniqueKind(resource, op);
      // A GraphQL op's route is always POST /graphql; the SDL front end already
      // named the resource, and the field is the method (mirrors surfaceNs).
      const named = op.graphql ? { resource: resource.name, method: jsIdent(op.graphql.field) } : nameSurfaceOperation(op);
      const method = named.method;
      const tail = operationIdIdent(op.id, "tail");
      const alts = [
        ...new Set([legacyMethod, tail, operationIdIdent(op.id, "ts"), operationIdIdent(op.id, "python")].filter((name) => name && name !== method)),
      ];
      return {
        operationId: op.id,
        resource: named.resource,
        graphql: Boolean(op.graphql),
        altResources: legacyResource === named.resource ? [] : [legacyResource],
        method,
        directMethods: {
          ts: unique(operationIdIdent(op.id, "ts"), usedTs),
          py: unique(operationIdIdent(op.id, "python"), usedPy),
        },
        altMethods: alts,
        pathParams: op.pathParams.map((param) => param.name),
        hasBody: Boolean(op.body) && op.method !== "get",
        hasQuery: op.queryParams.length > 0,
        hasHeaders: op.headerParams.length > 0,
        hasCookies: op.cookieParams.length > 0,
      };
    }),
  );
}

function clientRoots(client: Record<string, unknown>): Record<string, unknown>[] {
  const roots = [client];
  for (const key of ["rest", "api"]) {
    const nested = client[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      roots.push(nested as Record<string, unknown>);
    }
  }
  return roots;
}

export function unwrapPublished(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if ("data" in record && "headers" in record && ("status" in record || "statusCode" in record)) {
    return record.data;
  }
  return value;
}

export function pickFunction(client: Record<string, unknown>, route: AdapterRoute): ((...args: unknown[]) => unknown) | undefined {
  for (const root of clientRoots(client)) {
    for (const name of [route.directMethods?.ts, route.operationId, operationIdIdent(route.operationId, "ts")]) {
      if (!name) continue;
      const direct = root[name];
      if (typeof direct === "function") return (direct as (...args: unknown[]) => unknown).bind(root);
    }
    for (const resource of [route.resource, ...(route.altResources ?? [])]) {
      const ns = root[resource];
      if (ns && typeof ns === "object") {
        const record = ns as Record<string, unknown>;
        for (const name of [route.method, ...route.altMethods]) {
          const fn = record[name];
          if (typeof fn === "function") return (fn as (...args: unknown[]) => unknown).bind(ns);
        }
      }
    }
  }
  return undefined;
}

export function lockstepArgs(route: AdapterRoute, call: AdapterCall): unknown[] {
  const args = call.args ?? {};
  const out: unknown[] = route.pathParams.map((name) => args[name]);
  // A GraphQL op has no path slots; identifying args are variables in the body.
  const definedQuery = Object.fromEntries(Object.entries(call.query ?? {}).filter(([, value]) => value !== undefined));
  if (route.hasBody) out.push(route.graphql ? { ...(typeof call.body === "object" && call.body !== null ? call.body : {}), ...args, ...definedQuery } : call.body);
  if (route.hasQuery) out.push(call.query ?? {});
  if (route.hasHeaders) out.push(call.headers ?? {});
  if (route.hasCookies) out.push(call.cookies ?? {});
  return out;
}

export function kwargsInput(call: AdapterCall): Record<string, unknown> {
  const input: Record<string, unknown> = { ...(call.args ?? {}) };
  if (call.query) {
    for (const [key, value] of Object.entries(call.query)) {
      if (value !== undefined) input[key] = value;
    }
  }
  // Declared cookie parameters travel like query inputs in a kwargs client;
  // dropping them would send a different request than the HTTP baseline.
  if (call.cookies) {
    for (const [key, value] of Object.entries(call.cookies)) {
      if (value !== undefined) input[key] = value;
    }
  }
  if (call.body && typeof call.body === "object" && !Array.isArray(call.body)) {
    Object.assign(input, call.body);
  } else if (call.body !== undefined) {
    input.body = call.body;
  }
  return input;
}

export async function invoke(
  client: Record<string, unknown>,
  route: AdapterRoute,
  call: AdapterCall,
  style: CallStyle = "lockstep",
): Promise<unknown> {
  const fn = pickFunction(client, route);
  if (!fn) throw new Error(`no adapter for ${route.operationId} (${route.resource}.${route.method})`);
  if (style === "kwargs") return unwrapPublished(await fn(kwargsInput(call)));
  return unwrapPublished(await fn(...lockstepArgs(route, call)));
}

export function generateAdapterTs(api: ApiIR): string {
  const routes = routesFromIr(api);
  const lines = [
    "// Lockstep adapter map. Official SDKs are not Lockstep-shaped.",
    "// kwargs: client.customers.get({ id })  lockstep: client.getCustomer(id)",
    "export const style = \"lockstep\";",
    "",
    "export const routes = {",
    ...routes.map((route) => `  ${JSON.stringify(route.operationId)}: ${JSON.stringify(route)},`),
    "};",
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/** A JSON value as a Python literal on one line: True, False and None for JSON's true, false and null. */
function pythonLiteral(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
  // A JSON string literal is a valid Python string literal (the same escapes).
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(pythonLiteral).join(", ")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}: ${pythonLiteral(item)}`).join(", ")}}`;
}

/** One line per route, as adapter.ts writes it (the pretty-printed map was 91,930 lines on Cloudflare). */
export function generateAdapterPy(api: ApiIR): string {
  const routes = routesFromIr(api);
  return `"""Lockstep adapter map. Official SDKs are not Lockstep-shaped."""

STYLE = "lockstep"

ROUTES = {
${routes.map((route) => `    ${JSON.stringify(route.operationId)}: ${pythonLiteral(JSON.parse(JSON.stringify(route)))},`).join("\n")}
}
`;
}

/** One line a customer can act on: what was in the spec, and why it is not in the kit. */
export function omissionLine(row: Omission): string {
  return `${row.method ? `${row.method.toUpperCase()} ` : ""}${row.path} - ${row.reason}`;
}

export function formatInspect(api: ApiIR): string {
  const lines = [
    `${api.name} ${api.version}`,
    `${api.source.operationCount} operations · ${api.resources.length} resources · ${Object.keys(api.schemas).length} schemas · ${api.auth} auth`,
    api.baseUrl ? `base ${api.baseUrl}` : "",
    "",
    "| Resource | Op | Kind | Method | Path | Page |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      const page = op.pagination ? `${op.pagination.style}:${op.pagination.param}` : "";
      lines.push(
        `| ${resource.name} | ${op.id} | ${op.kind} | ${op.method.toUpperCase()} | ${op.path} | ${page} |`,
      );
    }
  }
  if (api.omitted?.length) {
    lines.push("", `${api.omitted.length} spec operations omitted`, ...api.omitted.map((row) => `- ${omissionLine(row)}`));
  }
  const variants = api.resources.flatMap((resource) => resource.operations).filter((op) => op.variant);
  if (variants.length) {
    lines.push("", `${variants.length} operation variant${variants.length === 1 ? "" : "s"}`);
    for (const op of variants) {
      const query = new URLSearchParams(op.dispatch?.query ?? {}).toString();
      lines.push(`- ${op.id} is the ${op.variant!.name} variant of ${op.variant!.of} (${op.method.toUpperCase()} ${op.path}${query ? `?${query}` : ""})`);
    }
  }
  lines.push(...formatOmissionRows(api.degraded));
  return `${lines.join("\n")}\n`;
}
