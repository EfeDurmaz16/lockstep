/**
 * One documented call per operation, rendered for every surface a reader copies
 * from: TypeScript, Python, the CLI and curl. Names come from the surface plan,
 * values from example-synth.ts, ids from the reference store, so a README fence,
 * a reference page, a TSDoc `@example` and a CLI help line all show the same call.
 */
import type { TsBinding } from "./emit/ts/calls.js";
import type { ApiIR, Operation, Param, Resource, Schema } from "./ir.js";
import { IDEMPOTENCY_HEADER } from "./ir.js";
import { jsIdent } from "./ident.js";
import { docsAuthScheme } from "./legacy-emit/shared.js";
import { seedId } from "./serve.js";
import { declaredArg, resolveSchema, scalarKind } from "./schema.js";
import { conformValue, constraintViolations, type RouteConstraints, type SpecConstraints } from "./graph/values.js";
import {
  containsFile,
  ExampleFile,
  pyLiteral,
  shellQuote,
  synthesizeArgs,
  exampleScalar,
  synthesizeParam,
  tsLiteral,
  validateExample,
  wireJson,
  type ExampleArgs,
  type ExampleHints,
  type QueryValue,
  type Scalar,
  type SynthOptions,
} from "./example-synth.js";

/** The slice of a surface-plan row a documented call needs. */
export interface DocCallNames {
  /**
   * `chain`, when the SDK nests the operation (`["orders", "items", "list"]`), is the path from the client the
   * documented call takes; a flat name is `resource.method`.
   */
  readonly ts: {
    readonly resource: string;
    readonly method: string;
    readonly chain?: readonly string[];
    /** The native method's binding (design-pr6): path values, then one params object keyed by SDK names. */
    readonly binding?: TsBinding;
  };
  readonly py?: {
    readonly resource: string;
    readonly method: string;
    /** The native method's accessor chain from the client, the method name last, when the SDK nests it. */
    readonly chain?: readonly string[];
    readonly inputs: {
      readonly body?:
        | { readonly kind: "fields"; readonly fields: ReadonlyArray<{ readonly wire: string; readonly name: string }>; readonly extraBody?: string }
        | { readonly kind: "value"; readonly name: string };
      readonly query: ReadonlyArray<{ readonly wire: string; readonly name: string }>;
      readonly headers: ReadonlyArray<{ readonly wire: string; readonly name: string }>;
      readonly cookies: ReadonlyArray<{ readonly wire: string; readonly name: string }>;
    };
  };
  readonly cli?: {
    readonly resource: string;
    readonly command: string;
    /** Path parameter wire names in the order the CLI takes them as positional arguments. */
    readonly positional?: readonly string[];
    /** Flag per `<in>:<wire>` (`query:per_page` -> `per-page`), as the CLI command table names it. */
    readonly flags?: Readonly<Record<string, string>>;
  };
}

export interface DocCall {
  readonly args: ExampleArgs;
  /** `client.orders.create({ customer_id: "customer_1" })`, no `await`. */
  readonly ts: string;
  /** `client.orders.create(customer_id="customer_1")`, no `await`. Absent when the plan has no Python names. */
  readonly py?: string;
  /** CLI argv after the binary, without auth or output flags. Absent when the call cannot be typed on a command line. */
  readonly cli?: readonly string[];
  readonly curl: string;
  /** The TS or Python call constructs an `Upload`. */
  readonly usesUpload: boolean;
}

export interface DocCallOptions {
  readonly hints?: ExampleHints;
  /** Environment variable the curl line reads the credential from. */
  readonly apiKeyEnv?: string;
  /** Path values. Defaults to the reference store's first seeded id. */
  readonly pathValue?: (param: Param) => Scalar;
  /** Required-query overrides, for a filter whose value must come from the store. */
  readonly query?: Readonly<Record<string, QueryValue>>;
  /** Value for a required `Idempotency-Key`, shown as an expression. */
  readonly idempotencyKey?: string;
  /** A per-call options literal appended after every positional slot, TypeScript only. */
  readonly tsOptions?: string;
  /** Extra keyword arguments appended to the Python call, already rendered. */
  readonly pyExtra?: readonly string[];
}

const TS_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function member(root: string, name: string): string {
  return TS_IDENT.test(name) ? `${root}.${name}` : `${root}[${JSON.stringify(name)}]`;
}

/** `customer_id` -> the first seeded customer. Only nouns the API models resolve. */
export function seededIdLookup(api: ApiIR): (noun: string) => string | number | undefined {
  const byNoun = new Map<string, Resource>();
  for (const resource of api.resources) {
    for (const key of [resource.singular, resource.name, resource.name.replace(/s$/, "")]) {
      const normalized = key.toLowerCase().replace(/[^a-z0-9]+/g, "_");
      if (!byNoun.has(normalized)) byNoun.set(normalized, resource);
    }
  }
  return (noun) => {
    const resource = byNoun.get(noun.toLowerCase()) ?? byNoun.get(noun.toLowerCase().split("_").at(-1) ?? "");
    if (!resource || !resource.operations.some((op) => op.kind === "get" || op.kind === "list")) return undefined;
    const value = seedId(resource, 1, api.schemas);
    return typeof value === "string" || typeof value === "number" ? value : undefined;
  };
}

export function synthOptionsFor(api: ApiIR, resource: Resource | undefined, hints?: ExampleHints): SynthOptions {
  return { schemas: api.schemas, hints, idFor: seededIdLookup(api), subject: resource?.singular };
}

/** The reference store's first id for a path param, typed to the param. */
export function seededPathValue(api: ApiIR, resource: Resource, param: Param): Scalar {
  const base = seedId(resource, 1, api.schemas);
  const kind = scalarKind(param.schema, api.schemas);
  if (kind === "integer" || kind === "number") return typeof base === "number" ? base : 1;
  if (kind === "boolean") return typeof base === "boolean" ? base : true;
  return String(base);
}

/** The spec's raw request schemas for an operation, when the spec text was read. */
export function routeConstraints(hints: ExampleHints | undefined, op: Operation): RouteConstraints | undefined {
  return hints?.constraints?.routes.get(`${op.method.toUpperCase()} ${op.path}`);
}

function paramValid(api: ApiIR, spec: SpecConstraints | undefined, raw: unknown, param: Param, value: unknown): boolean {
  return validateExample(param.schema, value, api.schemas).length === 0 && (!spec || constraintViolations(spec, raw, value).length === 0);
}

/**
 * The path value a documented call shows. The reference store's first id when the
 * spec accepts it, so the call runs as written. An enum, a format or a pattern the
 * seeded id breaks (`format_type` is `srt`, `webvtt` or `json`, not `dubbing_1`)
 * takes the spec's own example or enum member, else a value conformed to it.
 */
export function documentedPathValue(api: ApiIR, resource: Resource, op: Operation, param: Param, hints?: ExampleHints): Scalar {
  const seeded = seededPathValue(api, resource, param);
  const spec = hints?.constraints;
  const raw = routeConstraints(hints, op)?.params.get(`path:${param.name}`);
  if (paramValid(api, spec, raw, param, seeded)) return seeded;
  const declared = declaredArg(param);
  if (declared !== undefined && paramValid(api, spec, raw, param, declared)) return declared;
  const synthesized = synthesizeParam(param, synthOptionsFor(api, resource, hints));
  const candidates = [synthesized, ...(spec ? [conformValue(spec, raw, synthesized, exampleScalar), conformValue(spec, raw, seeded, exampleScalar)] : [])];
  for (const candidate of candidates) {
    if ((typeof candidate === "string" || typeof candidate === "number" || typeof candidate === "boolean") && paramValid(api, spec, raw, param, candidate)) return candidate;
  }
  return seeded;
}

/**
 * Args moved inside the constraints the IR does not carry. A repair is kept only
 * when the IR still accepts the value, so this never trades one violation for another.
 */
function conformArgs(api: ApiIR, op: Operation, args: ExampleArgs, hints: ExampleHints | undefined): ExampleArgs {
  const spec = hints?.constraints;
  const route = routeConstraints(hints, op);
  if (!spec || !route) return args;
  const bag = <T>(where: string, params: readonly Param[], values: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(values).map(([name, value]) => {
      const param = params.find((item) => item.name === name);
      const repaired = conformValue(spec, route.params.get(`${where}:${name}`), value, exampleScalar) as T;
      return [name, param && validateExample(param.schema, repaired, api.schemas).length === 0 ? repaired : value];
    }));
  let body = args.body;
  if (body !== undefined && op.body && route.body !== undefined) {
    const repaired = conformValue(spec, route.body, body, exampleScalar);
    // Never add a field the emitted type does not declare, unless the value already had one.
    if (validateExample(op.body, repaired, api.schemas).length === 0 && (fitsDeclared(op.body, repaired, api.schemas) || !fitsDeclared(op.body, body, api.schemas))) body = repaired;
  }
  return {
    path: args.path,
    ...(body !== undefined ? { body } : {}),
    query: bag("query", op.queryParams, args.query),
    headers: bag("header", op.headerParams, args.headers),
    cookies: bag("cookie", op.cookieParams, args.cookies),
  };
}

/**
 * Every key sits on a declared field wherever the IR declares fields. The emitted
 * TypeScript types such an object closed, so a field the raw spec requires but the
 * IR never modeled would fail the excess-property check in the documented call.
 */
function fitsDeclared(schema: Schema, value: unknown, schemas: Record<string, Schema>, depth = 0): boolean {
  if (depth > 32) return true;
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "union") return resolved.variants.some((variant) => fitsDeclared(variant, value, schemas, depth + 1));
  if (resolved.kind === "array") return !Array.isArray(value) || value.every((item) => fitsDeclared(resolved.items, item, schemas, depth + 1));
  if (resolved.kind !== "object" || typeof value !== "object" || value === null || Array.isArray(value) || value instanceof ExampleFile) return true;
  const declared = resolved.properties;
  if (!Object.keys(declared).length) return true;
  return Object.entries(value as Record<string, unknown>).every(([key, item]) => key in declared && fitsDeclared(declared[key]!, item, schemas, depth + 1));
}

/** Violations of the spec's raw constraints by a documented call. Empty when the API would accept it. */
export function docCallViolations(op: Operation, args: ExampleArgs, hints: ExampleHints | undefined): string[] {
  const spec = hints?.constraints;
  const route = routeConstraints(hints, op);
  if (!spec || !route) return [];
  const out: string[] = [];
  if (args.body !== undefined && route.body !== undefined) out.push(...constraintViolations(spec, route.body, args.body, "body"));
  for (const { name, value } of args.path) out.push(...constraintViolations(spec, route.params.get(`path:${name}`), value, `path.${name}`));
  for (const [where, values] of [["query", args.query], ["header", args.headers], ["cookie", args.cookies]] as const) {
    for (const [name, value] of Object.entries(values)) out.push(...constraintViolations(spec, route.params.get(`${where}:${name}`), value, `${where}.${name}`));
  }
  return out;
}

function bagLiteral(values: Readonly<Record<string, unknown>>): string | undefined {
  return Object.keys(values).length ? tsLiteral(values) : undefined;
}

function curlFor(api: ApiIR, op: Operation, args: ExampleArgs, apiKeyEnv: string): string {
  let path = op.path;
  for (const { name, value } of args.path) path = path.replace(`{${name}}`, encodeURIComponent(String(value)));
  const query = new URLSearchParams(Object.entries(args.query).flatMap(([key, value]): Array<[string, string]> =>
    (Array.isArray(value) ? value : [value]).map((item) => [key, String(item)])));
  const scheme = docsAuthScheme(api);
  const lines: string[] = [];
  if (scheme.kind === "apiKey" && scheme.in === "query" && scheme.name) query.set(scheme.name, `$${apiKeyEnv}`);
  const qs = query.toString().replace(encodeURIComponent(`$${apiKeyEnv}`), `$${apiKeyEnv}`);
  lines.push(`curl -X ${op.method.toUpperCase()} "${api.baseUrl.replace(/\/$/, "")}${path}${qs ? `?${qs}` : ""}"`);
  if (scheme.kind === "bearer") lines.push(`-H "Authorization: Bearer $${apiKeyEnv}"`);
  else if (scheme.kind === "basic") lines.push(`-u "$${apiKeyEnv}:"`);
  else if (scheme.kind === "apiKey" && scheme.in === "cookie" && scheme.name) lines.push(`--cookie "${scheme.name}=$${apiKeyEnv}"`);
  else if (scheme.kind === "apiKey" && scheme.name && scheme.in !== "query") lines.push(`-H "${scheme.name}: $${apiKeyEnv}"`);
  for (const [name, value] of Object.entries(args.headers)) lines.push(`-H ${shellQuote(`${name}: ${value}`)}`);
  if (Object.keys(args.cookies).length) {
    lines.push(`--cookie ${shellQuote(Object.entries(args.cookies).map(([name, value]) => `${name}=${value}`).join("; "))}`);
  }
  if (args.body !== undefined) {
    if (op.bodyEncoding === "multipart" && args.body && typeof args.body === "object" && !Array.isArray(args.body)) {
      for (const [key, value] of Object.entries(args.body as Record<string, unknown>)) {
        lines.push(value instanceof ExampleFile ? `-F ${shellQuote(`${key}=@${value.filename}`)}` : `-F ${shellQuote(`${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)}`);
      }
    } else if (op.bodyEncoding === "form" && args.body && typeof args.body === "object" && !Array.isArray(args.body)) {
      for (const [key, value] of Object.entries(args.body as Record<string, unknown>)) {
        lines.push(`--data-urlencode ${shellQuote(`${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)}`);
      }
    } else {
      lines.push(`-H "Content-Type: application/json"`, `-d ${shellQuote(wireJson(args.body))}`);
    }
  }
  return lines.join(" \\\n  ");
}

function pyArgsFor(op: Operation, args: ExampleArgs, names: NonNullable<DocCallNames["py"]>, idempotencyKey?: string): string[] {
  const out = args.path.map(({ value }) => pyLiteral(value));
  const body = names.inputs.body;
  if (args.body !== undefined && body) {
    if (body.kind === "value" || !args.body || typeof args.body !== "object" || Array.isArray(args.body)) {
      out.push(`${body.kind === "value" ? body.name : "body"}=${pyLiteral(args.body)}`);
    } else {
      const record = args.body as Record<string, unknown>;
      const known = new Map(body.fields.map((field) => [field.wire, field.name]));
      const extra: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(record)) {
        const name = known.get(key);
        if (name) out.push(`${name}=${pyLiteral(value)}`);
        else extra[key] = value;
      }
      if (Object.keys(extra).length && body.extraBody) out.push(`${body.extraBody}=${pyLiteral(extra)}`);
    }
  }
  const kw = (fields: ReadonlyArray<{ wire: string; name: string }>, values: Readonly<Record<string, unknown>>) => {
    for (const field of fields) {
      if (Object.hasOwn(values, field.wire)) out.push(`${field.name}=${pyLiteral(values[field.wire])}`);
    }
  };
  kw(names.inputs.query, args.query);
  kw(names.inputs.headers, args.headers);
  kw(names.inputs.cookies, args.cookies);
  if (idempotencyKey && op.headerParams.some((param) => param.name.toLowerCase() === IDEMPOTENCY_HEADER)) {
    out.push(`idempotency_key=${idempotencyKey}`);
  }
  return out;
}

/** `per_page` -> `per-page`: the CLI's flag spelling when the command table gave none. */
function kebabFlag(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
}

/**
 * The kit CLI's argv: path ids positional in the order the command takes them, other
 * parameters by the flag the command table gave them, the body as `--data` JSON.
 */
function cliArgsFor(args: ExampleArgs, names: NonNullable<DocCallNames["cli"]>): string[] | undefined {
  if (containsFile(args.body)) return undefined;
  const out = [names.resource, names.command];
  const order = names.positional ?? args.path.map(({ name }) => name);
  const pathValues = new Map(args.path.map(({ name, value }) => [name, value]));
  for (const name of order) if (pathValues.has(name)) out.push(String(pathValues.get(name)));
  const flag = (where: string, name: string) => `--${names.flags?.[`${where}:${name}`] ?? kebabFlag(name)}`;
  for (const [name, value] of Object.entries(args.query)) out.push(flag("query", name), Array.isArray(value) ? value.join(",") : String(value));
  for (const [name, value] of Object.entries(args.headers)) out.push(flag("header", name), String(value));
  for (const [name, value] of Object.entries(args.cookies)) out.push(flag("cookie", name), String(value));
  if (args.body !== undefined) out.push("--data", wireJson(args.body));
  return out;
}

/** A property key as TypeScript writes it in an object literal. */
function propertyKey(name: string): string {
  return TS_IDENT.test(name) ? name : JSON.stringify(name);
}

/**
 * The native TypeScript call (design-pr6): path values in the binding's order, then one params object holding
 * the query, header, cookie and body values under the SDK's names, then the request options.
 */
export function nativeTsCall(binding: TsBinding, args: ExampleArgs, idempotency: { header: string; value: string } | undefined, tsOptions: string | undefined): string {
  const pathValues = new Map(args.path.map(({ name, value }) => [name, value] as const));
  const out: string[] = [];
  for (const slot of binding.args) {
    if (slot.slot === "path") out.push(JSON.stringify(pathValues.get(slot.name)));
    else if (slot.slot === "params") {
      const nameOf = (wire: string) => slot.fields.find((field) => field.wire === wire)?.name ?? wire;
      const entries: string[] = [];
      for (const bag of [args.query, args.headers, args.cookies]) {
        for (const [wire, value] of Object.entries(bag)) entries.push(`${propertyKey(nameOf(wire))}: ${tsLiteral(value)}`);
      }
      if (idempotency) entries.push(`${propertyKey(nameOf(idempotency.header))}: ${idempotency.value}`);
      if (args.body !== undefined && slot.body?.mode === "value") entries.push(`${propertyKey(slot.body.name)}: ${tsLiteral(args.body)}`);
      else if (args.body !== undefined && slot.body?.mode === "fields" && args.body && typeof args.body === "object" && !Array.isArray(args.body)) {
        for (const [wire, value] of Object.entries(args.body as Record<string, unknown>)) entries.push(`${propertyKey(nameOf(wire))}: ${tsLiteral(value)}`);
      }
      if (entries.length || tsOptions) out.push(entries.length ? `{ ${entries.join(", ")} }` : "{}");
    }
  }
  if (tsOptions) out.push(tsOptions);
  return `${binding.path.reduce((root, part) => member(root, part), "client")}(${out.join(", ")})`;
}

/** The documented call for one operation on every surface. */
export function buildDocCall(api: ApiIR, resource: Resource, op: Operation, names: DocCallNames, options: DocCallOptions = {}): DocCall {
  const synth = synthOptionsFor(api, resource, options.hints);
  const pathValue = options.pathValue ?? ((param: Param) => documentedPathValue(api, resource, op, param, options.hints));
  const base = synthesizeArgs(op, synth, pathValue);
  const headers: Record<string, Scalar> = { ...base.headers };
  const idempotent = Object.keys(headers).find((name) => name.toLowerCase() === IDEMPOTENCY_HEADER);
  if (idempotent) delete headers[idempotent];
  const args: ExampleArgs = conformArgs(api, op, { ...base, query: { ...base.query, ...(options.query ?? {}) }, headers }, options.hints);
  const tsSlots: Array<string | undefined> = [];
  if (op.body) tsSlots.push(args.body !== undefined ? tsLiteral(args.body) : undefined);
  if (op.queryParams.length) tsSlots.push(bagLiteral(args.query));
  if (op.headerParams.length) {
    const tsHeaders = idempotent && options.idempotencyKey
      ? `{ ${JSON.stringify(idempotent)}: ${options.idempotencyKey}${Object.keys(headers).length ? `, ${Object.entries(headers).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(", ")}` : ""} }`
      : bagLiteral(headers);
    tsSlots.push(tsHeaders);
  }
  if (op.cookieParams.length) tsSlots.push(bagLiteral(args.cookies));
  if (options.tsOptions) tsSlots.push(options.tsOptions);
  while (tsSlots.length && tsSlots.at(-1) === undefined) tsSlots.pop();
  const tsArgs = [...args.path.map(({ value }) => JSON.stringify(value)), ...tsSlots.map((slot) => slot ?? "undefined")];
  const chain = names.ts.chain && names.ts.chain.length > 2 ? names.ts.chain : undefined;
  const tsTarget = chain ? chain.reduce((root, part) => member(root, part), "client") : member(member("client", jsIdent(names.ts.resource)), names.ts.method);
  const ts = names.ts.binding
    ? nativeTsCall(names.ts.binding, args, idempotent && options.idempotencyKey ? { header: idempotent, value: options.idempotencyKey } : undefined, options.tsOptions)
    : `${tsTarget}(${tsArgs.join(", ")})`;
  const py = names.py
    ? `${names.py.chain && names.py.chain.length > 1 ? ["client", ...names.py.chain].join(".") : `client.${names.py.resource}.${names.py.method}`}(${[...pyArgsFor(op, args, names.py, options.idempotencyKey), ...(options.pyExtra ?? [])].join(", ")})`
    : undefined;
  const cli = names.cli ? cliArgsFor(args, names.cli) : undefined;
  return {
    args,
    ts,
    ...(py ? { py } : {}),
    ...(cli ? { cli } : {}),
    curl: curlFor(api, op, args, options.apiKeyEnv ?? "API_KEY"),
    usesUpload: containsFile(args.body),
  };
}

/** A shell line for the kit CLI. The CLI reads its key from its own environment variable, so no credential flag is written. */
export function cliLine(bin: string, argv: readonly string[], options: { json?: boolean } = {}): string {
  const words = [bin, ...argv.map(shellQuote)];
  if (options.json !== false) words.push("--json");
  return words.join(" ");
}
