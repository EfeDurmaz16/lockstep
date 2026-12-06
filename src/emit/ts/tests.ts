/**
 * The emitted TypeScript tests (design-pr6 5.11), run by `node --test` in the
 * kit against the runtime's testing server on loopback (real sockets).
 *
 * Per operation, three cases:
 *   required only  the call with the required fields; method, path and each required field in its place
 *   all params     the call with every field; each field reached its declared place
 *   raw response   asResponse() returns the status and headers the server sent
 * One mechanics file: retry on 503 then 200, no retry of an unkeyed write, Retry-After honored, a timeout, one
 * list walked over two pages, one error mapped to its class, one stream when the API has one.
 */
import { walkableCursorList } from "../descriptor.js";
import { code, indent, join, lines, renderPart, SourceFile, type Code, type Part } from "../../codegen/file.js";
import { external, sym } from "../../codegen/sym.js";
import type { WireField } from "../../client/model.js";
import type { JsonValue } from "../../source/json.js";
import type { ValuePath } from "../../graph/types.js";
import type { EmitContext } from "../pack.js";
import { INDEX_MODULE, member, NODE, propertyKey, TESTS_ROOT, TESTS_SUPPORT, TS_KIT_WRITER, coreValue, tsPath } from "./layout.js";
import { fieldName, kitPlan, type MethodPlan } from "./plan.js";
import { holdsNull, inputValue, outputJson, type Value } from "./values.js";

const writer = TS_KIT_WRITER;
const HARNESS = `${TESTS_SUPPORT}/harness`;
const TESTING = `${TESTS_SUPPORT}/testing`;
const H = {
  withClient: sym(HARNESS, "withClient", "value"),
  pathOf: sym(HARNESS, "pathOf", "value"),
  queryOf: sym(HARNESS, "queryOf", "value"),
  jsonOf: sym(HARNESS, "jsonOf", "value"),
} as const;
const T = {
  start: sym(TESTING, "startScriptedServer", "value"),
  ScriptedResponse: sym(TESTING, "ScriptedResponse", "type"),
  RecordedRequest: sym(TESTING, "RecordedRequest", "type"),
} as const;
const RAW_HEADER = "x-lockstep-test";
/** node:assert/strict's functions, imported by name: assertion calls need declared names (TS2775). */
const A = {
  ok: external("node:assert/strict", "ok", "value"),
  equal: external("node:assert/strict", "equal", "value"),
  deepEqual: external("node:assert/strict", "deepEqual", "value"),
  rejects: external("node:assert/strict", "rejects", "value"),
} as const;

/** The value each field gets in the two request cases, from the spec's examples where they fit the type. */
function fieldValue(ctx: EmitContext, method: MethodPlan, field: WireField): Value {
  const response = method.contract.response;
  // The dual-mode flag stays off: the request cases check the JSON form.
  if (response.kind === "jsonOrSse" && field.wire === response.flag.name && field.in === response.flag.in) return { code: "false", json: false };
  const examples = method.contract.examples;
  const body = examples.body !== null && typeof examples.body === "object" && !Array.isArray(examples.body) ? examples.body : undefined;
  const example = field.in === "path" ? examples.path[field.wire]
    : field.in === "query" ? examples.query[field.wire]
    : field.in === "header" ? examples.headers[field.wire]
    : field.id === "body" ? examples.body : body?.[field.wire];
  // A body member the example gives as null, of a type that holds null, is sent as null.
  if (example === null && nullBodyMember(ctx, field)) return { code: "null", json: null };
  // A raw body has no field name on the wire: its bytes are not a named file.
  const raw = field.id === "body" && method.contract.body?.encoding === "bytes";
  return inputValue(ctx, field.type, example, raw ? undefined : field.wire);
}

function nullBodyMember(ctx: EmitContext, field: WireField): boolean {
  return field.in === "body" && field.id !== "body" && holdsNull(ctx, field.type);
}

interface Invocation { readonly call: Code; readonly sent: readonly { field: WireField; value: Value }[] }

/** True when the operation's example values give this field a value: a null one only for a body member that holds null. */
function givenByExample(ctx: EmitContext, method: MethodPlan, field: WireField): boolean {
  const examples = method.contract.examples;
  const body = examples.body !== null && typeof examples.body === "object" && !Array.isArray(examples.body) ? examples.body : undefined;
  const value = field.in === "query" ? examples.query[field.wire] : field.in === "header" ? examples.headers[field.wire] : field.id === "body" ? examples.body : field.in === "path" ? undefined : body?.[field.wire];
  return value !== undefined && (value !== null || nullBodyMember(ctx, field));
}

/** The members of the example's JSON body that no field of the method names, in the example's order. */
function undeclaredBodyMembers(method: MethodPlan): Array<[string, JsonValue]> {
  const body = method.contract.examples.body;
  if (method.valueBody || method.contract.body?.encoding !== "json" || body === null || typeof body !== "object" || Array.isArray(body)) return [];
  const named = new Set(method.paramFields.filter((field) => field.in === "body").map((field) => field.wire));
  return Object.entries(body).filter(([key, item]) => !named.has(key) && item !== undefined);
}

/**
 * `client.a.b(path..., { params })` with the required fields only, or with every field. `fromExample` adds the
 * optional fields the example values give, so the example call sends what the other surfaces' examples send.
 */
export function invocation(ctx: EmitContext, method: MethodPlan, all: boolean, client: string, fromExample = false): Invocation {
  const args: Part[] = method.pathFields.map((field) => fieldValue(ctx, method, field).code);
  const sent: { field: WireField; value: Value }[] = [];
  if (method.params) {
    const entries: Part[] = [];
    for (const field of method.paramFields) {
      if (!all && !field.required && !(field === method.valueBody && method.contract.body?.required) && !(fromExample && givenByExample(ctx, method, field))) continue;
      const value = fieldValue(ctx, method, field);
      entries.push(code`${propertyKey(fieldName(field))}: ${value.code}`);
      sent.push({ field, value });
    }
    // The example's body members no field names (an open body schema): the runtime sends a params key no field
    // names in the JSON body, and a spread member is not an excess property. With nothing beside them the spread is
    // an `object`: a params type whose members are all optional refuses a literal that shares none of them.
    const extra = fromExample ? undeclaredBodyMembers(method) : [];
    if (extra.length) {
      const written = join(extra.map(([key, item]) => code`${propertyKey(key)}: ${TS_KIT_WRITER.literal(item)}`), ", ");
      entries.push(entries.length ? code`...{ ${written} }` : code`...({ ${written} } as object)`);
    }
    if (entries.length || method.params.required) args.push(code`{ ${join(entries, ", ")} }`);
  }
  const target = [client, ...method.path].reduce((left, right) => member(left, right));
  return { call: code`${target}(${join(args, ", ")})`, sent };
}

/**
 * The example call of a method, the one LanguagePack.example answers and the method's @example shows: the required
 * fields and the optional ones the example values give, valued from the spec's examples where they fit, awaited, a
 * list walked with `for await`.
 */
export function methodExample(ctx: EmitContext, method: MethodPlan): string {
  const call = renderPart(invocation(ctx, method, false, "client", true).call, TS_KIT_WRITER);
  return method.entry === "list" ? `for await (const item of ${call}) console.log(item);` : `const result = await ${call};`;
}

function responseOf(ctx: EmitContext, method: MethodPlan, extraHeaders: Record<string, string> = {}): JsonValue {
  const status = method.contract.successStatus ?? 200;
  const response = method.contract.response;
  const headers: Record<string, string> = { ...extraHeaders };
  switch (response.kind) {
    case "empty": return { status: status === 200 ? 204 : status, headers };
    case "bytes": return { status, headers: { ...headers, "content-type": response.media ?? "application/octet-stream" }, body: "bytes" };
    case "text": return { status, headers: { ...headers, "content-type": "text/plain" }, body: "text" };
    case "sse": {
      const event = JSON.stringify(outputJson(ctx, response.event));
      return { status, headers: { ...headers, "content-type": "text/event-stream" }, body: `data: ${event}\n\n` };
    }
    case "json": case "jsonOrSse": {
      const example = method.contract.examples.response;
      const body = example !== undefined ? example : outputJson(ctx, response.type);
      return { status, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) };
    }
  }
}

/** The call as the run function of withClient: awaited, a stream drained. */
function runBody(method: MethodPlan, call: Code): Code {
  if (method.entry === "stream") return code`async (client) => { for await (const event of await ${call}) void event; }`;
  return code`(client) => ${call}`;
}

function isScalar(value: JsonValue | undefined): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.every((item) => item !== null && typeof item !== "object");
  return typeof value !== "object";
}

/** One string, number or boolean: the value a query or header field carries as its own string form. */
function isSingle(value: JsonValue | undefined): value is string | number | boolean {
  return typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
}

function hasMembers(value: JsonValue | undefined): boolean {
  return value !== null && typeof value === "object" && Object.keys(value).length > 0;
}

/** Assertions that each sent field reached its declared place. */
function placed(method: MethodPlan, sent: Invocation["sent"]): Part[] {
  const out: Part[] = [];
  const encoding = method.contract.body?.encoding;
  for (const { field, value } of sent) {
    switch (field.in) {
      case "query":
        // A single scalar is sent as its string form; an array only has to arrive (its style decides the spelling).
        if (isSingle(value.json)) out.push(code`${A.equal}(${H.queryOf}(sent).get(${writer.string(field.wire)}), ${writer.string(String(value.json))}, ${writer.string(`query ${field.wire} is sent with its value`)});`);
        else if (isScalar(value.json)) out.push(code`${A.ok}(${H.queryOf}(sent).has(${writer.string(field.wire)}), ${writer.string(`query ${field.wire} is sent`)});`);
        break;
      case "header":
        if (isSingle(value.json)) out.push(code`${A.equal}(sent.headers[${writer.string(field.wire.toLowerCase())}], ${writer.string(String(value.json))}, ${writer.string(`header ${field.wire} is sent with its value`)});`);
        else if (isScalar(value.json)) out.push(code`${A.ok}(sent.headers[${writer.string(field.wire.toLowerCase())}] !== undefined, ${writer.string(`header ${field.wire} is sent`)});`);
        break;
      case "cookie":
        out.push(code`${A.ok}((sent.headers["cookie"] ?? "").includes(${writer.string(`${field.wire}=`)}), ${writer.string(`cookie ${field.wire} is sent`)});`);
        break;
      case "body":
        if (field === method.valueBody) {
          if (value.json !== undefined && encoding === "json") out.push(code`${A.deepEqual}(${H.jsonOf}(sent), ${writer.literal(value.json)});`);
        } else if (encoding === "json" && value.json !== undefined) {
          out.push(code`${A.deepEqual}((${H.jsonOf}(sent) as Record<string, unknown>)[${writer.string(field.wire)}], ${writer.literal(value.json)});`);
        } else if ((encoding === "form" || encoding === "multipart") && (value.file || isScalar(value.json) || hasMembers(value.json))) {
          out.push(code`${A.ok}(sent.body.includes(${writer.string(field.wire)}), ${writer.string(`body field ${field.wire} is sent`)});`);
        }
        break;
      case "path":
        break;
    }
  }
  return out;
}

/** The path the server sees: each template value percent-encoded. Built from the route, not by editing text. */
function expectedPath(method: MethodPlan, values: readonly (JsonValue | undefined)[]): string | undefined {
  const template = method.contract.route.path;
  let out = "";
  let index = 0;
  for (let at = 0; at < template.length; at += 1) {
    const ch = template[at]!;
    if (ch !== "{") {
      out += ch;
      continue;
    }
    const close = template.indexOf("}", at);
    if (close < 0) return undefined;
    const value = values[index];
    index += 1;
    if (value === undefined || value === null || typeof value === "object") return undefined;
    out += encodeURIComponent(String(value));
    at = close;
  }
  return out;
}

function requestCase(ctx: EmitContext, method: MethodPlan, all: boolean): Part {
  const invoked = invocation(ctx, method, all, "client");
  const name = `${method.contract.canonical.full} sends the documented request (${all ? "all params" : "required only"})`;
  const path = expectedPath(method, method.pathFields.map((field) => fieldValue(ctx, method, field).json));
  const response = responseOf(ctx, method) as { body?: string };
  // A plain JSON answer is checked as decoded: the client must hand back the body the server sent.
  const decoded = method.entry === "call" && method.contract.response.kind === "json" && typeof response.body === "string" ? response.body : undefined;
  return lines([
    code`${NODE.test}(${writer.string(name)}, async () => {`,
    indent(lines([
      decoded !== undefined ? "let result: unknown;" : undefined,
      decoded !== undefined
        ? code`const [sent] = await ${H.withClient}([${writer.literal(responseOf(ctx, method))}], async (client) => { result = await ${invoked.call}; });`
        : code`const [sent] = await ${H.withClient}([${writer.literal(responseOf(ctx, method))}], ${runBody(method, invoked.call)});`,
      decoded !== undefined ? code`${A.deepEqual}(result, JSON.parse(${writer.string(decoded)}));` : undefined,
      code`${A.ok}(sent);`,
      code`${A.equal}(sent.method, ${writer.string(method.contract.route.method.toUpperCase())});`,
      path !== undefined ? code`${A.equal}(${H.pathOf}(sent), ${writer.string(path)});` : undefined,
      // A required JSON body is sent even when no field is given, and an optional one when a field is: the server
      // sees its content type. An optional body with no field given is not sent at all.
      method.contract.body?.encoding === "json" && method.contract.body.mode === "fields" && (method.contract.body.required || invoked.sent.some((entry) => entry.field.in === "body"))
        ? code`${A.ok}((sent.headers["content-type"] ?? "").startsWith("application/json"), "the JSON body is sent with its content type");`
        : undefined,
      ...placed(method, invoked.sent),
    ])),
    "});",
  ]);
}

function rawCase(ctx: EmitContext, method: MethodPlan): Part {
  const invoked = invocation(ctx, method, false, "client");
  const response = responseOf(ctx, method, { [RAW_HEADER]: "raw" }) as { status: number };
  return lines([
    code`${NODE.test}(${writer.string(`${method.contract.canonical.full} returns the raw response`)}, async () => {`,
    indent(lines([
      "let raw: Response | undefined;",
      code`await ${H.withClient}([${writer.literal(responseOf(ctx, method, { [RAW_HEADER]: "raw" }))}], async (client) => { raw = await ${invoked.call}.asResponse(); });`,
      code`${A.equal}(raw?.status, ${response.status});`,
      code`${A.equal}(raw?.headers.get(${writer.string(RAW_HEADER)}), "raw");`,
    ])),
    "});",
  ]);
}

function testFile(path: string, module: string, cases: readonly Part[]): SourceFile {
  const file = new SourceFile({ path, module, writer });
  file.add(lines(cases.flatMap((item) => [item, ""])));
  return file;
}

/** tests/ts/support/harness.ts: one client per case, on a fresh scripted server. */
function harnessFile(ctx: EmitContext): SourceFile {
  const file = new SourceFile({ path: tsPath(HARNESS), module: HARNESS, writer });
  const client = sym(INDEX_MODULE, ctx.model.resources.classes.ts, "value");
  const options = sym(INDEX_MODULE, "ClientOptions", "type");
  const credentials: Record<string, string> = {};
  for (const scheme of ctx.constants.authSchemes) credentials[scheme.id] = `test-${scheme.id}`;
  const declare = (name: string, part: Part): void => file.declare(sym(HARNESS, name, "value"), lines([part, "", ""]));
  declare("withClient", lines([
    writer.doc({ summary: "Runs `run` with a client pointed at a scripted loopback server, and returns the requests it received." }),
    code`export async function withClient(script: readonly ${T.ScriptedResponse}[], run: (client: ${client}) => Promise<unknown>, options: ${options} = {}): Promise<${T.RecordedRequest}[]> {`,
    indent(lines([
      code`const server = await ${T.start}(script);`,
      "try {",
      indent(lines([
        code`const client = new ${client}({ baseUrl: server.url, apiKey: "test-key", username: "user", password: "pass", credentials: ${writer.literal(credentials)}, maxRetries: 0, logLevel: "off", sleep: async () => {}, ...options });`,
        "await run(client);",
        "return server.requests;",
      ])),
      "} finally {",
      indent("await server.close();"),
      "}",
    ])),
    "}",
  ]));
  declare("pathOf", code`export function pathOf(request: ${T.RecordedRequest}): string {\n${indent('return new URL(request.url, "http://127.0.0.1").pathname;')}\n}`);
  declare("queryOf", code`export function queryOf(request: ${T.RecordedRequest}): URLSearchParams {\n${indent('return new URL(request.url, "http://127.0.0.1").searchParams;')}\n}`);
  declare("jsonOf", code`export function jsonOf(request: ${T.RecordedRequest}): unknown {\n${indent("return JSON.parse(request.body) as unknown;")}\n}`);
  return file;
}

/** A JSON object with `value` set at `path` (objects created on the way). */
function withPath(base: JsonValue, path: ValuePath, value: JsonValue): JsonValue {
  if (!path.length) return value;
  const head = path[0]!;
  const object = base !== null && typeof base === "object" && !Array.isArray(base) ? { ...base } : {};
  const key = String(head);
  object[key] = withPath(object[key] ?? {}, path.slice(1), value);
  return object;
}

function mechanicsFile(ctx: EmitContext, methods: readonly MethodPlan[]): SourceFile {
  const plain = (method: MethodPlan): boolean => method.entry === "call" && method.contract.response.kind === "json";
  const safe = methods.find((method) => plain(method) && method.descriptor.retry === "safe");
  const unkeyed = methods.find((method) => plain(method) && method.descriptor.retry === "never");
  // A cursor list whose items and next cursor sit at named paths, so the two scripted pages can be built.
  const cursor = methods.find((method) => method.entry === "list" && walkableCursorList(method.descriptor));
  const stream = methods.find((method) => method.entry === "stream");
  const cases: Part[] = [];
  const json = (status: number, body: JsonValue, headers: Record<string, string> = {}): JsonValue =>
    ({ status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const errorBody = { error: { code: "test", message: "scripted error" } };
  if (safe) {
    const call = invocation(ctx, safe, false, "client").call;
    const ok = responseOf(ctx, safe);
    cases.push(mechanicsCase("a safe call is retried on 503, then succeeds", [
      code`const requests = await ${H.withClient}(${writer.literal([json(503, errorBody), ok])}, (client) => ${call}, { maxRetries: 2 });`,
      code`${A.equal}(requests.length, 2);`,
    ]));
    cases.push(mechanicsCase("Retry-After is honored", [
      "const delays: number[] = [];",
      code`await ${H.withClient}(${writer.literal([json(429, errorBody, { "retry-after": "1" }), ok])}, (client) => ${call}, { maxRetries: 2, sleep: async (ms) => { delays.push(ms); } });`,
      code`${A.equal}(delays[0], 1000);`,
    ]));
    cases.push(mechanicsCase("an attempt that outlives the timeout fails with TimeoutError", [
      code`await ${A.rejects}(${H.withClient}([{ ...${writer.literal(ok)}, delayMs: 500 }], (client) => ${call}, { timeout: 50 }), ${coreValue("TimeoutError")});`,
    ]));
    cases.push(mechanicsCase("a 404 is mapped to NotFoundError", [
      code`await ${A.rejects}(${H.withClient}(${writer.literal([json(404, errorBody)])}, (client) => ${call}), ${coreValue("NotFoundError")});`,
    ]));
  }
  if (unkeyed) {
    const call = invocation(ctx, unkeyed, false, "client").call;
    cases.push(mechanicsCase("an unkeyed write is sent once, never retried", [
      "let requests = 0;",
      code`await ${A.rejects}(${H.withClient}(${writer.literal([json(503, errorBody), responseOf(ctx, unkeyed)])}, async (client) => { await ${call}; }, { maxRetries: 2, fetch: async (request) => { requests += 1; return fetch(request); } }));`,
      code`${A.equal}(requests, 1);`,
    ]));
  }
  if (cursor && cursor.descriptor.page?.step.kind === "cursor") {
    const page = cursor.descriptor.page;
    const step = page.step as Extract<NonNullable<typeof page>["step"], { kind: "cursor" }>;
    const response = cursor.contract.response;
    const base = response.kind === "json" ? outputJson(ctx, response.type) : {};
    const item = outputJson(ctx, cursor.contract.page?.item);
    let first = withPath(withPath(base, page.items, [item]), step.next, "page-2");
    let second = withPath(withPath(base, page.items, []), step.next, null);
    if (step.done) {
      const hasMore = isHasMore(step.done);
      first = withPath(first, step.done, hasMore);
      second = withPath(second, step.done, !hasMore);
    }
    const call = invocation(ctx, cursor, false, "client").call;
    cases.push(mechanicsCase("a list is walked over two pages", [
      "let items = 0;",
      code`const requests = await ${H.withClient}(${writer.literal([json(200, first), json(200, second)])}, async (client) => { for await (const item of ${call}) { void item; items += 1; } });`,
      code`${A.equal}(items, 1);`,
      code`${A.equal}(requests.length, 2);`,
      code`${A.equal}(${H.queryOf}(requests[1]!).get(${writer.string(step.param.name)}), "page-2");`,
    ]));
  }
  const linked = cursor ? undefined : methods.find((method) => method.entry === "list" && method.descriptor.page?.step.kind === "linkHeader");
  const linkedPath = linked ? expectedPath(linked, linked.pathFields.map((field) => fieldValue(ctx, linked, field).json)) : undefined;
  if (linked && linkedPath !== undefined && linked.descriptor.page) {
    const items = linked.descriptor.page.items;
    const response = linked.contract.response;
    const base = response.kind === "json" ? outputJson(ctx, response.type) : {};
    const item = outputJson(ctx, linked.contract.page?.item);
    const first = json(200, withPath(base, items, [item]), { link: `<${linkedPath}?page=2>; rel="next"` });
    const second = json(200, withPath(base, items, []));
    const call = invocation(ctx, linked, false, "client").call;
    cases.push(mechanicsCase("a list is walked over two pages", [
      "let items = 0;",
      code`const requests = await ${H.withClient}(${writer.literal([first, second])}, async (client) => { for await (const item of ${call}) { void item; items += 1; } });`,
      code`${A.equal}(items, 1);`,
      code`${A.equal}(requests.length, 2);`,
      code`${A.equal}(${H.queryOf}(requests[1]!).get("page"), "2");`,
    ]));
  }
  if (stream) {
    const call = invocation(ctx, stream, false, "client").call;
    const event = JSON.stringify(outputJson(ctx, stream.contract.response.kind === "sse" ? stream.contract.response.event : undefined));
    cases.push(mechanicsCase("a stream yields each event", [
      "let events = 0;",
      code`await ${H.withClient}([{ status: 200, headers: { "content-type": "text/event-stream" }, body: ${writer.string(`data: ${event}\n\ndata: ${event}\n\n`)} }], async (client) => { for await (const event of await ${call}) { void event; events += 1; } });`,
      code`${A.equal}(events, 2);`,
    ]));
  }
  return testFile(`${TESTS_ROOT}/_mechanics.test.ts`, `${TESTS_ROOT}/_mechanics.test`, cases);
}

/** A `done` path whose last key reads as "there is more" (has_more, hasMore, has_next): true means continue. */
function isHasMore(path: ValuePath): boolean {
  const last = String(path.at(-1) ?? "").toLowerCase();
  return last.startsWith("has") || last.startsWith("more");
}

function mechanicsCase(name: string, body: readonly Part[]): Part {
  return lines([code`${NODE.test}(${writer.string(name)}, async () => {`, indent(lines(body)), "});"]);
}

/** The test files: one per class with methods, the mechanics file and the harness. */
export function emitTests(ctx: EmitContext): SourceFile[] {
  const plan = kitPlan(ctx);
  const files: SourceFile[] = [harnessFile(ctx)];
  for (const node of plan.nodes) {
    const methods = plan.methods.filter((method) => method.node === node);
    if (!methods.length) continue;
    const name = node === ctx.model.resources ? "_client" : node.path.join("/");
    const cases = methods.flatMap((method) => [requestCase(ctx, method, false), requestCase(ctx, method, true), rawCase(ctx, method)]);
    files.push(testFile(`${TESTS_ROOT}/${name}.test.ts`, `${TESTS_ROOT}/${name}.test`, cases));
  }
  files.push(mechanicsFile(ctx, plan.methods));
  return files;
}
