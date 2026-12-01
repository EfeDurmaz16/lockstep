// Write the adapter file audit runs: a class with one method per mapped operation, named and
// shaped the way the conformance harness calls a published client (src/adapter.ts
// routesFromIr), that builds the published SDK's client and calls the mapped method.
import { routesFromIr } from "../adapter.js";
import type { ApiIR, Operation } from "../ir.js";
import { pyIdent } from "../ident.js";
import { opaqueFields } from "./plan.js";
import type { AdapterCapabilities, ArgPlan, OperationMapping, SdkEntry, SdkRoute, SdkSurface } from "./types.js";

interface Slot {
  op: Operation;
  name: { ts: string; py: string };
  pathParams: string[];
  hasBody: boolean;
  hasQuery: boolean;
  hasHeaders: boolean;
  hasCookies: boolean;
}

function slots(ir: ApiIR): Map<string, Slot> {
  const ops = ir.resources.flatMap((resource) => resource.operations);
  const routes = routesFromIr(ir);
  const out = new Map<string, Slot>();
  ops.forEach((op, index) => {
    const route = routes[index]!;
    out.set(op.id, {
      op,
      name: { ts: route.directMethods?.ts ?? op.id, py: route.directMethods?.py ?? op.id },
      pathParams: route.pathParams,
      hasBody: route.hasBody,
      hasQuery: route.hasQuery,
      hasHeaders: Boolean(route.hasHeaders),
      hasCookies: Boolean(route.hasCookies),
    });
  });
  return out;
}

function tsVar(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_$]/g, "_");
  return /^[A-Za-z_$]/.test(cleaned) ? `p_${cleaned}` : `p_${cleaned}`;
}

function tsArg(plan: ArgPlan): string {
  switch (plan.kind) {
    case "pathParam":
      return tsVar(plan.name);
    case "body":
      return Object.keys(plan.renames).length ? `rename(body, ${JSON.stringify(plan.renames)} as Renames)` : "body";
    case "query":
      return "definedQuery(query)";
    case "omit":
      return "undefined";
    case "keyword":
      return tsArg(plan.value as ArgPlan);
    case "object": {
      const parts: string[] = [];
      if (plan.merge === "body" && !plan.at) parts.push(Object.keys(plan.renames ?? {}).length ? `...asObject(rename(body, ${JSON.stringify(plan.renames)} as Renames))` : "...asObject(body)");
      if (plan.merge === "query") parts.push("...definedQuery(query)");
      if (plan.at) parts.push(`${JSON.stringify(plan.at)}: ${plan.merge === "query" ? "definedQuery(query)" : "body"}`);
      for (const [key, name] of Object.entries(plan.fromPath)) parts.push(`${JSON.stringify(key)}: ${tsVar(name)}`);
      return `{ ${parts.join(", ")} }`;
    }
  }
}

function comment(row: OperationMapping): string {
  if (!row.target && row.drift) {
    return `${row.method} ${row.path} is not sent by the SDK. DRIFT: ${row.drift.target} sends ${row.drift.sends} (${row.drift.site}); called so audit sees the difference on the wire.`.replace(/\*\//g, "* /");
  }
  const why = row.reasons[0] ?? "";
  return `${row.method} ${row.path} -> ${row.target} (${row.confidence}, ${row.evidence}): ${why}`.replace(/\*\//g, "* /");
}

/** The SDK method an adapter method calls: the mapped target, or the drifting method for a missing operation. */
function calledTarget(row: OperationMapping): string {
  return row.target || (row.drift && row.call ? row.drift.target : "");
}

/**
 * The adapter's capabilities (data only; audit reads them). Computed over the rows the adapter emits a
 * method for. A body is complete only for a row mapped by the route the SDK sends, with a planned call,
 * whose read body source has no key the reader could not follow.
 */
export function adapterCapabilities(ir: ApiIR, surface: SdkSurface, mappings: OperationMapping[]): AdapterCapabilities {
  const bySlot = slots(ir);
  const emitted = mappings.filter((row) => bySlot.has(row.operationId) && calledTarget(row));
  const routesBySite = new Map<string, SdkRoute>(surface.methods.flatMap((method) => method.routes.map((route): [string, SdkRoute] => [`${method.path}\0${route.file}:${route.line}`, route])));
  const bodyComplete = emitted.every((row) => {
    if (!bySlot.get(row.operationId)!.hasBody) return true;
    if (!row.call || row.evidence !== "route" || !row.target) return false;
    const routes = (row.sites ?? []).map((site) => routesBySite.get(`${row.target}\0${site}`)).filter((route) => route !== undefined);
    return routes.length > 0 && routes.every((route) => opaqueFields(route.binding.body).length === 0);
  });
  const lists = emitted.some((row) => bySlot.get(row.operationId)!.op.kind === "list");
  return { pager: lists ? "first-page" : "unknown", responseMap: "unknown", bodyComplete };
}

function tsConstruct(entry: SdkEntry): string {
  if (entry.kind !== "class") return "    this.sdk = mod;";
  const args = entry.args.map((arg) => {
    if (arg.kind === "token") return "options.token ?? \"\"";
    if (arg.kind === "baseUrl") return "options.baseUrl";
    if (arg.kind === "options") {
      const parts: string[] = [];
      if (arg.keys.baseUrl) parts.push(`${JSON.stringify(arg.keys.baseUrl)}: options.baseUrl`);
      if (arg.keys.token) parts.push(`${JSON.stringify(arg.keys.token)}: options.token`);
      if (arg.keys.headers) parts.push(`...(options.headers ? { ${JSON.stringify(arg.keys.headers)}: options.headers } : {})`);
      return `{ ${parts.join(", ")} }`;
    }
    return "undefined";
  });
  while (args.length && args[args.length - 1] === "undefined") args.pop();
  return [
    `    const Client = pickExport(mod, ${JSON.stringify(entry.exportName)});`,
    `    this.sdk = new Client(${args.join(", ")}) as Record<string, unknown>;`,
  ].join("\n");
}

export function adapterClassName(surface: Pick<SdkSurface, "package" | "language">): string {
  const base = surface.package.replace(/^@[^/]+\//, "").replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) => (next ?? "").toUpperCase());
  const pascal = base.charAt(0).toUpperCase() + base.slice(1);
  return `${/^[A-Za-z]/.test(pascal) ? pascal : `Sdk${pascal}`}Published`;
}

/** The TypeScript adapter. `importPath` is relative to the adapter file. */
const capabilitiesNote = "pager first-page means each list method is called once and its answer returned, no page is walked; responseMap unknown means response shapes are not read";

export function emitTypescriptAdapter(ir: ApiIR, surface: SdkSurface, mappings: OperationMapping[], importPath: string, className = adapterClassName(surface)): string {
  const bySlot = slots(ir);
  const capabilities = adapterCapabilities(ir, surface, mappings);
  const methods: string[] = [];
  for (const row of mappings) {
    const slot = bySlot.get(row.operationId);
    if (!slot || !calledTarget(row)) continue;
    const params = [
      ...slot.pathParams.map((name) => `${tsVar(name)}: string`),
      ...(slot.hasBody ? ["body?: unknown"] : []),
      ...(slot.hasQuery ? ["query?: Query"] : []),
      ...(slot.hasHeaders ? ["_headers?: Query"] : []),
      ...(slot.hasCookies ? ["_cookies?: Query"] : []),
    ];
    const uses = { body: slot.hasBody, query: slot.hasQuery };
    const call = row.call
      ? `return this.invoke(${JSON.stringify(row.call.target)}, [${row.call.args.map(tsArg).join(", ")}]);`
      : `throw new Error(${JSON.stringify(`lockstep adapt could not plan the call for ${row.operationId} through ${calledTarget(row)}; see the mapping report`)});`;
    const silence = [
      ...(uses.body && !/\bbody\b/.test(call) ? ["void body;"] : []),
      ...(uses.query && !/\bquery\b/.test(call) ? ["void query;"] : []),
      ...slot.pathParams.filter((name) => !call.includes(tsVar(name))).map((name) => `void ${tsVar(name)};`),
    ];
    methods.push([
      `  /** ${comment(row)} */`,
      `  async ${slot.name.ts}(${params.join(", ")}): Promise<unknown> {`,
      ...silence.map((line) => `    ${line}`),
      `    ${call}`,
      "  }",
    ].join("\n"));
  }
  return `// Generated by lockstep adapt from ${surface.package}${surface.version ? `@${surface.version}` : ""} (${surface.ecosystem}).
// It runs as written. Every method says which SDK call serves the operation and why;
// the full table is in .lockstep/adapt/. Re-run lockstep adapt instead of editing this file.

type Query = Record<string, string | number | boolean | undefined>;
type Fn = (...args: unknown[]) => unknown;

const SDK_PATH: string = ${JSON.stringify(importPath)};
${surface.ecosystem === "local"
    ? "const mod = (await import(SDK_PATH)) as Record<string, unknown>;"
    : `// The install under .lockstep/sdks is git-ignored. On a fresh checkout (CI), reinstall the recorded version first.
const mod = (await import(SDK_PATH).catch((error: unknown) => {
  throw new Error(\`\${SDK_PATH} could not be loaded (\${error instanceof Error ? error.message : String(error)}). The SDK install is git-ignored: run \\\`lockstep adapt --restore\\\` to reinstall ${surface.package}${surface.version ? `@${surface.version}` : ""}.\`);
})) as Record<string, unknown>;`}

function pickExport(module: Record<string, unknown>, name: string): new (...args: unknown[]) => unknown {
  const fallback = module.default as Record<string, unknown> | undefined;
  const found = module[name] ?? fallback?.[name] ?? module.default;
  if (typeof found !== "function") throw new Error(\`\${SDK_PATH} does not export \${name}\`);
  return found as new (...args: unknown[]) => unknown;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

type Renames = { [wire: string]: string | [string, Renames] };

/**
 * Wire keys to the SDK's own spelling: reply_to becomes replyTo when the SDK reads replyTo.
 * Nested rules rename inner keys too, and every element of an array (emails.batch, attachments[]).
 */
function rename(value: unknown, renames: Renames): unknown {
  if (Array.isArray(value)) return value.map((entry) => rename(entry, renames));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => {
    const rule = renames[key];
    if (rule === undefined) return [key, entry];
    return typeof rule === "string" ? [rule, entry] : [rule[0], rename(entry, rule[1])];
  }));
}

function definedQuery(query: Query | undefined): Query {
  return Object.fromEntries(Object.entries(query ?? {}).filter(([, value]) => value !== undefined));
}

/** {data, error} and {data, headers, status} envelopes: return data, throw on error with its status. */
function unwrap(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if ("data" in record && "error" in record) {
    const error = record.error as Record<string, unknown> | null | undefined;
    if (error) {
      const status = typeof error.statusCode === "number" ? error.statusCode : typeof error.status === "number" ? error.status : undefined;
      throw Object.assign(new Error(String(error.message ?? error.name ?? "SDK returned an error")), { status, body: error });
    }
    return record.data;
  }
  if ("data" in record && "headers" in record && ("status" in record || "statusCode" in record)) return record.data;
  return value;
}

/** What this adapter promises about its calls (audit reads it): ${capabilitiesNote}. */
export const capabilities = ${JSON.stringify(capabilities)} as const;

export class ${className} {
  readonly sdk: Record<string, unknown>;

  constructor(options: { baseUrl: string; token?: string; headers?: Record<string, string> }) {
${tsConstruct(surface.entry)}
  }

  private async invoke(path: string, args: unknown[]): Promise<unknown> {
    let owner: unknown = this.sdk;
    let fn: unknown = this.sdk;
    for (const part of path.split(".")) {
      owner = fn;
      fn = (fn as Record<string, unknown> | undefined)?.[part];
    }
    if (typeof fn !== "function") throw new Error(\`\${path} is not a function on the SDK client\`);
    while (args.length && args[args.length - 1] === undefined) args.pop();
    return unwrap(await (fn as Fn).apply(owner, args));
  }

${methods.join("\n\n")}
}
`;
}

function pyValue(plan: ArgPlan | { kind: "bodyField"; field: string } | { kind: "queryField"; field: string }): string {
  switch (plan.kind) {
    case "bodyField":
      return `_field(body, ${JSON.stringify(plan.field)})`;
    case "queryField":
      return `_field(query, ${JSON.stringify(plan.field)})`;
    case "pathParam":
      return pyIdent(`p_${plan.name}`);
    case "body":
      return Object.keys(plan.renames).length ? `_rename(body, ${JSON.stringify(plan.renames)})` : "body";
    case "query":
      return "_defined(query)";
    case "omit":
      return "None";
    case "keyword":
      return pyValue(plan.value);
    case "object": {
      const parts: string[] = [];
      if (plan.merge === "body" && !plan.at) parts.push(Object.keys(plan.renames ?? {}).length ? `**_as_dict(_rename(body, ${JSON.stringify(plan.renames)}))` : "**_as_dict(body)");
      if (plan.merge === "query") parts.push("**_defined(query)");
      if (plan.at) parts.push(`${JSON.stringify(plan.at)}: ${plan.merge === "query" ? "_defined(query)" : "body"}`);
      for (const [key, name] of Object.entries(plan.fromPath)) parts.push(`${JSON.stringify(key)}: ${pyIdent(`p_${name}`)}`);
      return `{${parts.join(", ")}}`;
    }
  }
}

function pyCall(args: ArgPlan[], params: string[]): string {
  const out: string[] = [];
  let keywords = false;
  // Keywords filled from body or query fields go in only when the caller gave that field:
  // passing None would put null on the wire where the SDK's default (omit, NOT_GIVEN) sends nothing.
  const picked: Record<"body" | "query", Record<string, string>> = { body: {}, query: {} };
  args.forEach((plan, index) => {
    if (plan.kind === "keyword") keywords = true;
    if (plan.kind === "omit" && keywords) return;
    if (plan.kind === "keyword" && (plan.value.kind === "bodyField" || plan.value.kind === "queryField")) {
      picked[plan.value.kind === "bodyField" ? "body" : "query"][plan.value.field] = plan.name;
      return;
    }
    const value = pyValue(plan);
    if (keywords) out.push(`${plan.kind === "keyword" ? plan.name : params[index] ?? `arg${index}`}=${value}`);
    else out.push(value);
  });
  for (const source of ["body", "query"] as const) {
    if (Object.keys(picked[source]).length) out.push(`**_pick(${source}, ${JSON.stringify(picked[source])})`);
  }
  return out.join(", ");
}

function pyConstruct(entry: SdkEntry, module: string, restore?: string): string {
  // The install under .lockstep/sdks is git-ignored: say how to get it back instead of a bare ImportError.
  const guarded = (line: string): string[] => restore
    ? ["        try:", `    ${line}`, "        except ImportError as error:", `            raise ImportError(${JSON.stringify(`${module} is not installed. The SDK install is git-ignored: run \`lockstep adapt --restore\` to reinstall ${restore}.`)} + " (" + str(error) + ")") from error`]
    : [line];
  if (entry.kind === "module") {
    return [
      ...guarded(`        import ${module} as _sdk`),
      ...(entry.tokenAttr ? [`        _sdk.${entry.tokenAttr} = token or ""`] : []),
      ...(entry.baseUrlAttr ? [`        _sdk.${entry.baseUrlAttr} = base_url.rstrip("/")`] : []),
      "        self.client = _sdk",
    ].join("\n");
  }
  const kw = entry.keywords ?? {};
  const args = entry.args.map((arg) => (arg.kind === "token" ? (kw.token ? `${kw.token}=token` : "token") : arg.kind === "baseUrl" ? (kw.baseUrl ? `${kw.baseUrl}=base_url` : "base_url") : undefined)).filter((value): value is string => value !== undefined);
  return [...guarded(`        from ${module} import ${entry.exportName} as _Client`), `        self.client = _Client(${args.join(", ")})`].join("\n");
}

/** The Python adapter. */
export function emitPythonAdapter(ir: ApiIR, surface: SdkSurface, mappings: OperationMapping[], className = adapterClassName(surface)): string {
  const bySlot = slots(ir);
  const capabilities = adapterCapabilities(ir, surface, mappings);
  const pyCapabilities = `{"pager": ${JSON.stringify(capabilities.pager)}, "responseMap": ${JSON.stringify(capabilities.responseMap)}, "bodyComplete": ${capabilities.bodyComplete ? "True" : "False"}}`;
  const methodByPath = new Map(surface.methods.map((method) => [method.path, method]));
  const methods: string[] = [];
  for (const row of mappings) {
    const slot = bySlot.get(row.operationId);
    if (!slot || !calledTarget(row)) continue;
    const params = [
      "self",
      ...slot.pathParams.map((name) => pyIdent(`p_${name}`)),
      ...(slot.hasBody ? ["body=None"] : []),
      "query=None",
      "headers=None",
      "cookies=None",
      "**_ignored",
    ];
    const sdkParams = methodByPath.get(calledTarget(row))?.params.map((param) => param.name) ?? [];
    let body: string;
    if (row.call) {
      const call = `self._call(${JSON.stringify(row.call.target)}, ${pyCall(row.call.args, sdkParams) ? `${pyCall(row.call.args, sdkParams)}` : ""})`.replace(/, \)$/, ")");
      body = `        return ${call}`;
    } else {
      body = `        raise NotImplementedError(${JSON.stringify(`lockstep adapt could not plan the call for ${row.operationId} through ${calledTarget(row)}; see the mapping report`)})`;
    }
    methods.push([`    def ${slot.name.py}(${params.join(", ")}):`, `        """${comment(row).replace(/"""/g, "'''").replace(/\\/g, "/")}"""`, body].join("\n"));
  }
  return `# Generated by lockstep adapt from ${surface.package}${surface.version ? ` ${surface.version}` : ""} (${surface.ecosystem}).
# It runs as written. Every method says which SDK call serves the operation and why;
# the full table is in .lockstep/adapt/. Re-run lockstep adapt instead of editing this file.
from __future__ import annotations

import asyncio
import inspect


def _as_dict(value):
    return dict(value) if isinstance(value, dict) else {}


def _rename(value, renames):
    if isinstance(value, list):
        return [_rename(entry, renames) for entry in value]
    if not isinstance(value, dict):
        return value
    out = {}
    for key, entry in value.items():
        rule = renames.get(key)
        if rule is None:
            out[key] = entry
        elif isinstance(rule, str):
            out[rule] = entry
        else:
            out[rule[0]] = _rename(entry, rule[1])
    return out


def _defined(query):
    return {key: value for key, value in (query or {}).items() if value is not None}


def _field(values, name):
    return (values or {}).get(name) if isinstance(values, dict) else None


def _pick(values, names):
    """Body or query fields the caller gave, under the SDK's keyword names."""
    if not isinstance(values, dict):
        return {}
    return {names[key]: value for key, value in values.items() if key in names}


def _unwrap(value):
    if isinstance(value, dict) and "data" in value and "error" in value:
        error = value.get("error")
        if error:
            message = error.get("message") if isinstance(error, dict) else str(error)
            raise RuntimeError(message or "SDK returned an error")
        return value.get("data")
    return value


# What this adapter promises about its calls (audit reads it): ${capabilitiesNote}.
capabilities = ${pyCapabilities}


class ${className}:
    def __init__(self, base_url, token=None, headers=None, **_ignored):
${pyConstruct(surface.entry, surface.importPath, surface.ecosystem === "local" ? undefined : `${surface.package}${surface.version ? `==${surface.version}` : ""}`)}

    def _call(self, path, *args, **kwargs):
        target = self.client
        for part in path.split("."):
            target = getattr(target, part)
        value = target(*args, **kwargs)
        if inspect.iscoroutine(value):
            value = asyncio.run(value)
        return _unwrap(value)

${methods.join("\n\n")}
`;
}
