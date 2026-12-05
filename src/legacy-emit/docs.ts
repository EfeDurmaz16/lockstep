import { type ApiIR, type AuthScheme, type Operation, type Resource, IDEMPOTENCY_HEADER, operationForRef } from "../ir.js";
import { asObject, declaredArg } from "../schema.js";
import { encodedBodySurvives, exampleBody, itemSchema, referenceExample, seedId, seedRecord } from "./reference-values.js";
import { packageNamesOf, type PackageNames } from "../package-artifacts.js";
import { buildCliModel, pathParamsInPathOrder } from "../cli-kit/model.js";
import { renderKitDocs } from "../kit-docs.js";
import type { ExampleHints } from "../example-synth.js";
import { viewExampleHints } from "../graph/legacy.js";
import { buildDocCall, nativeTsCall } from "../doc-calls.js";
import type { ExampleArgs } from "../example-synth.js";
import { tsBindingOf } from "../emit/ts/calls.js";
import { renderChangelogEntry, renderInitialChangelogEntry, renderMigrationGuide, type ChangeSide } from "../kit-changelog.js";
import { parseChangelog, renderChangelog, withEntry, type ReleaseState } from "../kit/release.js";
import { diffIr } from "../impact.js";
import type { PublishConfig } from "../project.js";
import { classicToolBase } from "../client/names/collisions.js";
import { MCP_CLASSIC_MAX, type McpMode } from "../kit/options.js";
import { seedArg, pyLiteral } from "./shared.js";
import type { GenerateOptions, SurfacePlan } from "./plan.js";
import { PAGER_PRIMARY, PAGER_DEPRECATED, authOf, groupSurfaceEntries, declaredRegistries } from "./shared.js";
import { adapterIdentity, legacyGoldenPath, legacyMember, legacyNames, legacyPageable, legacyPager, type LegacyNames } from "./adapter.js";
import type { EmittedSymbol, EmittedSymbols } from "../client/bind.js";
import { cliEnvOf, cliOperationInputs } from "./cli.js";

const SKILL_PER_RESOURCE_MAX = 16;

/** A GraphQL op whose variables are all optional takes an optional body, so a
 *  documented `client.ns.field()` call compiles. */
function gqlOptionalBody(op: Operation): boolean {
  return Boolean(op.graphql && op.body && op.body.kind === "object" && op.body.required.length === 0);
}

/** One line per namespace: the whole callable surface, cheap enough to sit in
 *  a model's context. This is what lets an agent find products.get without
 *  grepping half a megabyte of sdk source. */
export function agentSurfaceLines(api: ApiIR, planned: LegacyNames): string[] {
  const lines: string[] = [];
  for (const [ns, rows] of groupSurfaceEntries(planned, api, "ts", undefined)) {
    const members: string[] = [];
    for (const { op } of rows) {
      const alias = legacyMember(planned, op, "ts").method;
      const args = [
        ...op.pathParams.map((param) => param.name),
        ...(op.body ? [op.bodyRequired ? "body" : "body?"] : []),
        ...(op.queryParams.length ? [op.queryParams.some((param) => param.required) ? "query" : "query?"] : []),
        ...(op.headerParams.some((param) => param.required) ? ["headers"] : []),
      ];
      members.push(`${alias}(${args.join(", ")})`);
    }
    const lists = rows.filter(({ op }) => legacyPageable(planned, op));
    const pagerSig = (list: { resource: Resource; op: Operation }) => {
      const args: string[] = [];
      if (list.op.pagination?.location === "body") {
        const body = asObject(list.op.body ?? { kind: "any" }, api.schemas);
        args.push(body?.required.length || list.op.queryParams.some((param) => param.required) ? "body" : "body?");
      }
      if (list.op.queryParams.length) args.push(list.op.queryParams.some((param) => param.required) ? "query" : "query?");
      args.push("opts?");
      return `(${args.join(", ")})`;
    };
    if (lists.length === 1 && lists[0]) {
      const sig = pagerSig(lists[0]);
      members.push(`${PAGER_PRIMARY.js}${sig} [async iterator]`, `${PAGER_DEPRECATED.js}${sig} -> array (buffers every row)`);
    } else {
      for (const list of lists) {
        members.push(`${legacyPager(planned, list.op, "ts") ?? PAGER_PRIMARY.js}${pagerSig(list)} [async iterator]`);
      }
    }
    lines.push(`- ${ns}: ${members.join(", ")}`);
  }
  return lines;
}


interface GeneratedExample {
  ts: string;
  tsExpr: string;
  py: string;
  /** The async client's form of `py`. */
  pyAsync: string;
  expected?: unknown;
  checkBody?: unknown;
  checkStatus: number;
  checkAuth: Array<{ name: string; kind: AuthScheme["kind"] }>;
  runnable: boolean;
}

export function exampleCall(api: ApiIR, planned: LegacyNames): GeneratedExample | undefined {
  // The quickstart should show a call the reader can actually run. When the
  // preferred pick cannot (a required filter with no declared value), any other
  // runnable operation documents better than a placeholder. When none can, the
  // first pick still ships as a labeled unrunnable example: dropping it would
  // take the install instructions out of the README with it.
  const surfacePlan = planned.surface;
  let fallback: GeneratedExample | undefined;
  // The golden path is the one quickstart rule (design-pr3 4.14, cut C11). An API whose golden path is empty (no
  // operation has a value for every required input) still documents its first safe operation.
  const golden = legacyGoldenPath(planned);
  const safe = (op: Operation): boolean => !op.stream && op.method !== "delete" && !op.destructive;
  const candidates = golden.length ? golden : api.resources.flatMap((resource) => resource.operations.filter(safe).map((op) => ({ resource, op })));
  for (const candidate of candidates) {
    const example = exampleFor(api, candidate.resource, candidate.op, { surfacePlan, names: planned });
    if (!example) continue;
    fallback ??= example;
    if (example.runnable) return example;
  }
  return fallback;
}

function exampleFor(
  api: ApiIR,
  resource: Resource,
  op: Operation,
  options: {
    surfacePlan: SurfacePlan;
    /** The generation's names, to call the native TypeScript method and read whether the operation is paged. */
    names?: LegacyNames;
    /** The caller passes Idempotency-Key itself (the idempotency section does), so
     *  its absence from the example does not make the example unrunnable. */
    keySupplied?: boolean;
  },
): GeneratedExample | undefined {
  if (op.method === "delete" || op.destructive) return undefined;
  const surfacePlan = options.surfacePlan;
  const planned = surfacePlan.operations.find((row) =>
    row.sourceResource === resource.name && row.operationId === op.id && row.method === op.method.toUpperCase() && row.path === op.path,
  );
  if (!planned) return undefined;
  const ns = planned.semantic.ts.resource;
  const pyNs = planned.semantic.py.resource;
  const verb = planned.semantic.ts.method;
  const pyVerb = planned.semantic.py.method;
  // bodyRequired answers "must the caller supply a body", not "should we send
  // one": the quickstart documents the body whenever a non-GET op models one.
  // Only a GraphQL op with no required variables legitimately omits it.
  const passBody = Boolean(op.body) && op.method !== "get" && !gqlOptionalBody(op);
  // A JSON create or a POST list documents the shared example body and runs: the
  // reference response is predictable either way, so the example carries real values
  // rather than the { ... } placeholder that makes the whole gate unrunnable.
  const runnableBody =
    (op.kind === "create" || op.kind === "list") &&
    passBody &&
    Boolean(op.body && asObject(op.body, api.schemas)) &&
    encodedBodySurvives(op, api.schemas) &&
    !op.graphql;
  const body = runnableBody ? exampleBody(op, api.schemas) : undefined;
  // Wire constants never appear in a documented call: the transport sends them
  // and the params type does not admit them.
  // The documented call must satisfy its own params type: every required query
  // key gets the spec's declared value or a seed. A seed is
  // only safe when the key cannot filter the served list (it names no item
  // field); a required filter with no declared value makes the example
  // unpredictable, so the gate stays unrunnable rather than documenting a lie.
  const itemFields = Object.keys(asObject(itemSchema(op.success, api.schemas) ?? op.success, api.schemas)?.properties ?? {});
  const seeded = seedRecord(resource, 1, api.schemas);
  const exampleQuery: Record<string, string | number | boolean> = {};
  let unpredictableQuery = false;
  for (const param of op.queryParams) {
    if (!param.required || exampleQuery[param.name] !== undefined) continue;
    // A field-named key filters the served list, so its value comes from the
    // first seeded record and the prediction runs the same filter. Anything
    // else is an input: the declared value or a seed.
    if (itemFields.includes(param.name)) {
      const fieldValue = seeded[param.name];
      if (typeof fieldValue === "string" || typeof fieldValue === "number" || typeof fieldValue === "boolean") {
        exampleQuery[param.name] = fieldValue;
      } else {
        unpredictableQuery = true;
      }
    } else {
      const declared = declaredArg(param);
      // The IR carries no pattern or bounds, so `format` is the only constraint a
      // seed can contradict. A required `uuid` or `date` filled with a seeded id
      // passes our own reference server and 4xxes an independent one, so the key
      // stays visible in the example and the gate stops calling it runnable.
      if (declared === undefined && typeof (param.schema as { format?: unknown }).format === "string") unpredictableQuery = true;
      exampleQuery[param.name] = declared ?? seedArg(api, resource, param);
    }
  }
  const exampleHeaders: Record<string, string | number | boolean> = {};
  const exampleCookies: Record<string, string | number | boolean> = {};
  let missingRequiredTransportParam = false;
  for (const [params, values] of [
    [op.headerParams, exampleHeaders],
    [op.cookieParams, exampleCookies],
  ] as const) {
    for (const param of params) {
      if (!param.required || values[param.name] !== undefined) continue;
      if (options.keySupplied && param.name.toLowerCase() === IDEMPOTENCY_HEADER) continue;
      const declared = declaredArg(param);
      if (declared === undefined) missingRequiredTransportParam = true;
      else values[param.name] = declared;
    }
  }
  const hasDq = Object.keys(exampleQuery).length > 0;
  const hasDh = Object.keys(exampleHeaders).length > 0;
  const hasDc = Object.keys(exampleCookies).length > 0;
  const tsTail: Array<string | undefined> = [
    ...(op.body ? [passBody ? (body ? JSON.stringify(body) : "{ ... }") : undefined] : []),
    ...(op.queryParams.length ? [hasDq ? JSON.stringify(exampleQuery) : undefined] : []),
    ...(op.headerParams.length ? [hasDh ? JSON.stringify(exampleHeaders) : undefined] : []),
    ...(op.cookieParams.length ? [hasDc ? JSON.stringify(exampleCookies) : undefined] : []),
  ];
  while (tsTail.length && tsTail.at(-1) === undefined) tsTail.pop();
  const tsArgs = [
    ...op.pathParams.map((param) => JSON.stringify(seedArg(api, resource, param))),
    ...tsTail.map((value) => value ?? "undefined"),
  ].join(", ");
  const pyBody = planned.semantic.py.inputs.body;
  const pyBodyArgs = (() => {
    if (!passBody || !pyBody) return [];
    // An unrunnable example must not fabricate a body the spec does not describe,
    // so Python carries the same visible placeholder the TypeScript arm shows.
    if (pyBody.kind !== "fields") return [`${pyBody.name}=${body ? pyLiteral(body) : "{ ... }"}`];
    if (!body) return ["..."];
    const bodyArgs = pyBody.fields.flatMap((field) =>
      Object.hasOwn(body, field.wire) ? [`${field.name}=${pyLiteral(body[field.wire])}`] : [],
    );
    if (!pyBody.extraBody || !body) return bodyArgs;
    const known = new Set(pyBody.fields.map((field) => field.wire));
    const extra = Object.fromEntries(Object.entries(body).filter(([key]) => !known.has(key)));
    if (Object.keys(extra).length) bodyArgs.push(`${pyBody.extraBody}=${pyLiteral(extra)}`);
    return bodyArgs;
  })();
  const pyArgs = [
    ...op.pathParams.map((param) => pyLiteral(seedArg(api, resource, param))),
    ...pyBodyArgs,
    ...planned.semantic.py.inputs.query.flatMap((field) =>
      Object.hasOwn(exampleQuery, field.wire) ? [`${field.name}=${pyLiteral(exampleQuery[field.wire])}`] : [],
    ),
    ...planned.semantic.py.inputs.headers.flatMap((field) =>
      Object.hasOwn(exampleHeaders, field.wire) ? [`${field.name}=${pyLiteral(exampleHeaders[field.wire])}`] : [],
    ),
    ...planned.semantic.py.inputs.cookies.flatMap((field) =>
      Object.hasOwn(exampleCookies, field.wire) ? [`${field.name}=${pyLiteral(exampleCookies[field.wire])}`] : [],
    ),
  ].join(", ");
  const expected = referenceExample(api, resource, op, hasDq ? exampleQuery : undefined);
  const checkAuth = (op.authRequirements ?? api.authRequirements ?? [])[0]?.schemes.flatMap((required) => {
    const scheme = api.authSchemes?.[required.name] ?? authOf(api);
    return scheme.kind === "none" ? [] : [{ name: required.name, kind: scheme.kind }];
  }) ?? [];
  // The native TypeScript method (design-pr6): path values, then one params object. A list answers with a page:
  // the example prints its body, what the API sent.
  const key = options.names?.routes.get(`${op.method.toUpperCase()} ${op.path} ${op.id}`);
  const contract = key ? options.names?.model.operations.get(key) : undefined;
  const list = Boolean(contract?.page);
  const nativeArgs = {
    path: op.pathParams.map((param) => ({ name: param.name, value: seedArg(api, resource, param) })),
    query: exampleQuery,
    headers: exampleHeaders,
    cookies: exampleCookies,
    ...(passBody && body ? { body } : {}),
  } as unknown as ExampleArgs;
  const tsCall = contract?.names.ts ? nativeTsCall(tsBindingOf(contract), nativeArgs, undefined, undefined) : `client.${ns}.${verb}(${tsArgs})`;
  const tsExpr = list ? `${tsCall}.then((page) => page.body)` : tsCall;
  const pyCall = `client.${pyNs}.${pyVerb}(${pyArgs})`;
  return {
    ts: `const row = await ${tsExpr};`,
    tsExpr,
    py: list ? `row = ${pyCall}.first_page().body` : `row = ${pyCall}`,
    pyAsync: list ? `row = (await ${pyCall}).body` : `row = await ${pyCall}`,
    expected,
    checkBody: op.graphql ? { data: { [op.graphql.field]: expected } } : expected,
    checkStatus: op.successStatus,
    checkAuth,
    runnable:
      expected !== undefined &&
      (!op.body || op.method === "get" || gqlOptionalBody(op) || runnableBody) &&
      !op.stream &&
      !unpredictableQuery &&
      !missingRequiredTransportParam,
  };
}

export interface KitCall {
  /** The operation, so a caller can find its native binding in the kit's surface manifest. */
  op: Pick<Operation, "method" | "path" | "id">;
  resource: string;
  verb: string;
  seed: string;
  pathCount: number;
  tsExpr: string;
  cliArgs: string[];
  /** Classic MCP mode addresses the same operation by tool name and JSON arguments. */
  toolName: string;
  toolArgs: Record<string, string | number | boolean | Record<string, unknown>>;
  /** The same path values the CLI flags and the tool args carry. */
  pathArgs: (string | number | boolean)[];
  /** The path parameter name of each pathArgs entry. */
  pathNames: string[];
  /** The positional args after the path params: body, dispatch query, dispatch
   *  headers, trimmed at trailing gaps. sdkValue replays exactly this. */
  tail: unknown[];
  /** JSON body for a mutating comparable call. The check resets the reference
   *  server before each surface replays it, so all three see identical state. */
  body?: Record<string, unknown>;
}

function toKitCall(
  api: ApiIR,
  resource: Resource,
  op: Operation,
  body: Record<string, unknown> | undefined,
  surfacePlan: SurfacePlan,
): KitCall {
  const planned = surfacePlan.operations.find((row) =>
    row.sourceResource === resource.name && row.operationId === op.id && row.method === op.method.toUpperCase() && row.path === op.path,
  );
  if (!planned) throw new Error(`surface plan missing ${op.method.toUpperCase()} ${op.path}`);
  const ns = planned.semantic.ts.resource;
  const verb = planned.semantic.ts.method;
  const seed = String(seedId(resource, 1, api.schemas));
  // The positional tail after the path args: body, query, headers, trimmed at
  // trailing gaps. sdkValue replays exactly this. Wire constants are not in it:
  // the transport sends them and no surface asks for them.
  const tail: unknown[] = [
    ...(op.body ? [body] : []),
    ...(op.queryParams.length ? [undefined] : []),
    ...(op.headerParams.length ? [undefined] : []),
  ];
  while (tail.length && tail[tail.length - 1] === undefined) tail.pop();
  const args = [
    ...op.pathParams.map((param) => JSON.stringify(seedArg(api, resource, param))),
    ...tail.map((value) => (value === undefined ? "undefined" : JSON.stringify(value))),
  ].join(", ");
  // The documented CLI grammar: path params are positional, in the order the path names them.
  const positionals = pathParamsInPathOrder(op).map((param) => String(seedArg(api, resource, param)));
  return {
    op: { method: op.method, path: op.path, id: op.id },
    resource: ns,
    verb,
    seed,
    pathCount: op.pathParams.length,
    pathArgs: op.pathParams.map((param) => seedArg(api, resource, param)),
    pathNames: op.pathParams.map((param) => param.name),
    tsExpr: `client.${ns}.${verb}(${args})`,
    cliArgs: [planned.cli.resource, planned.cli.command, ...positionals, ...(body ? ["--data", JSON.stringify(body)] : []), "--json"],
    toolName: classicToolBase(ns, verb),
    toolArgs: {
      ...Object.fromEntries(op.pathParams.map((param) => [param.name, seedArg(api, resource, param)])),
      ...(body ? { body } : {}),
    },
    tail,
    ...(body ? { body } : {}),
  };
}

/**
 * The representative calls claims 2 and 3 replay. `canCall` narrows the pick:
 * check passes path arguments only, so it skips operations whose required
 * query or header inputs it would leave out.
 */
export function kitCalls(api: ApiIR, surfacePlan: SurfacePlan = legacyNames(api).surface, canCall: (op: Operation) => boolean = () => true): KitCall[] {
  const calls: KitCall[] = [];
  for (const resource of api.resources) {
    const get = resource.operations.find((op) => canCall(op) && op.kind === "get" && op.pathParams.length > 0 && !op.stream);
    if (get) {
      calls.push(toKitCall(api, resource, get, undefined, surfacePlan));
      break;
    }
  }
  for (const resource of api.resources) {
    const list = resource.operations.find((op) => canCall(op) && op.kind === "list" && op.pathParams.length === 0 && !op.stream);
    if (list) {
      calls.push(toKitCall(api, resource, list, undefined, surfacePlan));
      break;
    }
  }
  if (!calls.length) {
    const picked = legacyGoldenPath(legacyNames(api)).find((candidate) => canCall(candidate.op));
    if (picked && !picked.op.stream && !picked.op.body) {
      calls.push(toKitCall(api, picked.resource, picked.op, undefined, surfacePlan));
    }
  }
  // A spec with no safe read still has verifiable surfaces: replay one JSON
  // write against the reference server, reset before each surface, and the
  // deterministic store answers all three identically.
  if (!calls.length) {
    for (const withPathParams of [false, true]) {
      for (const resource of api.resources) {
        const write = resource.operations.find(
          (op) =>
            canCall(op) && op.method.toUpperCase() === "POST" && op.body && !op.stream && !op.graphql &&
            Boolean(asObject(op.body, api.schemas)) &&
            encodedBodySurvives(op, api.schemas) &&
            (op.pathParams.length > 0) === withPathParams,
        );
        if (write) {
          return [toKitCall(api, resource, write, exampleBody(write, api.schemas), surfacePlan)];
        }
      }
    }
  }
  return calls;
}

export function generateQuickstarts(api: ApiIR, _publish: PublishConfig | undefined, planned: LegacyNames): Record<string, string> {
  const brand = adapterIdentity(planned.model).brand;
  const names = packageNamesOf(planned.model.identity);
  const className = planned.model.identity.clientClass.ts;
  const asyncClass = planned.model.identity.clientClass.pythonAsync;
  const example = exampleCall(api, planned);
  const auth = authOf(api).kind !== "none";
  const runnableTs = example?.runnable
    ? example.ts
    : 'throw new Error("this API has no deterministic quickstart operation; choose an operation from README.md");';
  const runnablePy = example?.runnable
    ? example.py
    : 'raise RuntimeError("this API has no deterministic quickstart operation; choose an operation from README.md")';
  const runnableAsyncPy = example?.runnable ? example.pyAsync : runnablePy;
  const checkBody = JSON.stringify(example?.checkBody ?? null);
  const expected = JSON.stringify(example?.expected ?? null);
  const checkStatus = example?.checkStatus ?? 200;
  const checkAuth = example?.checkAuth ?? [];
  // In --check mode the client reads a placeholder credential from each variable the example's auth needs: the
  // native clients resolve every scheme from its own environment variable (design-pr6 5.3).
  const identity = planned.model.identity;
  const checkEnv: Record<string, string> = auth ? { [identity.credentialEnv]: "lockstep-check" } : {};
  for (const { name, kind } of checkAuth) checkEnv[identity.extraCredentialEnv[name] ?? identity.credentialEnv] = kind === "basic" ? "lockstep-check:" : "lockstep-check";
  const checkEnvJson = JSON.stringify(checkEnv);
  const pythonServer = `CHECKING = "--check" in sys.argv
EXPECTED = json.loads(${JSON.stringify(expected)})
CHECK_BODY = ${JSON.stringify(checkBody)}.encode("utf-8")
CHECK_STATUS = ${checkStatus}


class CheckHandler(BaseHTTPRequestHandler):
    def handle_request(self):
        self.send_response(CHECK_STATUS)
        self.send_header("content-type", "application/json")
        self.end_headers()
        if CHECK_STATUS not in (204, 205):
            self.wfile.write(CHECK_BODY)

    do_GET = handle_request
    do_POST = handle_request
    do_PUT = handle_request
    do_PATCH = handle_request
    do_DELETE = handle_request

    def log_message(self, format, *args):
        pass


def start_check_server():
    if not CHECKING:
        return None, None
    server = ThreadingHTTPServer(("127.0.0.1", 0), CheckHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread
`;
  // The native clients refuse to construct without a credential when the API requires one (design-pr6 4.12). The
  // smoke test proves the installed package exports a client it can build, so it fills the kit's credential
  // variable with a fixed non-secret placeholder when the caller left it unset; nothing is sent.
  const smokeCredential = auth ? (authOf(api).kind === "basic" ? "lockstep-smoke:" : "lockstep-smoke") : undefined;
  const smokeEnvTs = smokeCredential ? `process.env[${JSON.stringify(identity.credentialEnv)}] ??= ${JSON.stringify(smokeCredential)};\n` : "";
  const smokeEnvPy = smokeCredential ? `import os\n\nos.environ.setdefault(${JSON.stringify(identity.credentialEnv)}, ${JSON.stringify(smokeCredential)})\n\n` : "";
  return {
    "tests/smoke.mjs": `import { ${className} } from ${JSON.stringify(names.npm)};

${smokeEnvTs}const client = new ${className}({ baseUrl: "http://127.0.0.1:1" });
if (typeof client !== "object") throw new Error("package did not export ${className}");
client.close?.();
console.log(JSON.stringify({ client: ${JSON.stringify(className)}, ok: true }));
`,
    "tests/smoke.py": `${smokeEnvPy}from ${names.pythonImport} import ${className}


with ${className}(base_url="http://127.0.0.1:1") as client:
    if client.__class__.__name__ != ${JSON.stringify(className)}:
        raise RuntimeError("package did not export ${className}")
print(${JSON.stringify(JSON.stringify({ client: className, ok: true }))})
`,
    "tests/typecheck.py": `# pyright: strict
from ${names.pythonImport} import Async${className}, ${className}


def build_sync_client() -> ${className}:
    """Construct a typed sync client from the installed distribution."""
    return ${className}(base_url="https://api.example.test")


def build_async_client() -> Async${className}:
    """Construct a typed async client from the installed distribution."""
    return Async${className}(base_url="https://api.example.test")
`,
    "quickstart.mjs": `import { createServer } from "node:http";
import { ${className} } from ${JSON.stringify(names.npm)};

function stableJson(value) {
  if (Array.isArray(value)) return value.map(stableJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableJson(value[key])]));
  }
  return value;
}

const checking = process.argv.includes("--check");
if (checking) for (const [name, value] of Object.entries(${checkEnvJson})) process.env[name] = value;
const expected = ${expected};
const checkBody = ${checkBody};
const server = checking ? createServer((_request, response) => {
  response.statusCode = ${checkStatus};
  response.setHeader("content-type", "application/json");
  response.end(${checkStatus === 204 || checkStatus === 205 ? "undefined" : "JSON.stringify(checkBody)"});
}) : undefined;
if (server) await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const address = server?.address();
const baseUrl = address && typeof address === "object"
  ? "http://127.0.0.1:" + address.port
  : process.env.${brand.baseUrlEnv} ?? ${JSON.stringify(api.baseUrl)};
const client = new ${className}({ baseUrl });
try {
  ${runnableTs}
  const actualJson = JSON.stringify(stableJson(row));
  if (checking && actualJson !== JSON.stringify(stableJson(expected))) throw new Error("quickstart result did not match the generated check oracle");
  console.log(actualJson);
} finally {
  client.close?.();
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
`,
    "quickstart.py": `import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from ${names.pythonImport} import ${className}

${pythonServer}

def json_default(value):
    dump = getattr(value, "model_dump", None)
    if callable(dump):
        return dump(mode="json", by_alias=True, exclude_unset=True)
    raise TypeError(f"Object of type {value.__class__.__name__} is not JSON serializable")


def json_value(value):
    return json.loads(json.dumps(value, default=json_default, sort_keys=True, separators=(",", ":")))


if CHECKING:
    os.environ.update(${checkEnvJson})
server, thread = start_check_server()
base_url = f"http://127.0.0.1:{server.server_port}" if server else os.environ.get("${brand.baseUrlEnv}") or ${JSON.stringify(api.baseUrl)}
try:
    with ${className}(base_url=base_url) as client:
        ${runnablePy}
        actual = json_value(row)
        if CHECKING and actual != EXPECTED:
            raise RuntimeError("quickstart result did not match the generated check oracle")
        print(json.dumps(actual, sort_keys=True, separators=(",", ":")))
finally:
    if server:
        server.shutdown()
        server.server_close()
        thread.join()
`,
    "quickstart_async.py": `import asyncio
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from ${names.pythonImport} import ${asyncClass}

${pythonServer}

def json_default(value):
    dump = getattr(value, "model_dump", None)
    if callable(dump):
        return dump(mode="json", by_alias=True, exclude_unset=True)
    raise TypeError(f"Object of type {value.__class__.__name__} is not JSON serializable")


def json_value(value):
    return json.loads(json.dumps(value, default=json_default, sort_keys=True, separators=(",", ":")))


async def main():
    if CHECKING:
        os.environ.update(${checkEnvJson})
    server, thread = start_check_server()
    base_url = f"http://127.0.0.1:{server.server_port}" if server else os.environ.get("${brand.baseUrlEnv}") or ${JSON.stringify(api.baseUrl)}
    try:
        async with ${asyncClass}(base_url=base_url) as client:
            ${runnableAsyncPy}
            actual = json_value(row)
            if CHECKING and actual != EXPECTED:
                raise RuntimeError("quickstart result did not match the generated check oracle")
            print(json.dumps(actual, sort_keys=True, separators=(",", ":")))
    finally:
        if server:
            server.shutdown()
            server.server_close()
            thread.join()


asyncio.run(main())
`,
  };
}

/** README, MAINTAINING, reference, llms, AGENTS, skills, CHANGELOG and MIGRATION. */
export function kitDocFiles(
  api: ApiIR,
  ctx: {
    planned: LegacyNames;
    mode: McpMode;
    names: PackageNames;
    version: string;
    pythonFloor: string;
    /** The kit's release state: CHANGELOG.md is rendered from it. */
    release: ReleaseState;
    /** The spec the kit was generated from before (`--previous`), planned with this generation's settings. */
    previous?: PreviousKit;
    options?: GenerateOptions;
  },
  emitted?: EmittedSymbols[],
): Record<string, string> {
  const { planned } = ctx;
  const errorNames = ctx.options?.naming?.errors;
  const hints = ctx.options?.exampleHints ?? viewExampleHints(api, ctx.options?.specText);
  const notes = releaseNotesFor(api, ctx.version, planned.surface, hints, ctx.release, ctx.previous);
  // The docs type CLI calls the way the kit CLI (#93) parses them: its command table
  // says which path ids are positional and what each parameter's flag is.
  const cliEnv = cliEnvOf(planned.model.identity);
  const cliModel = buildCliModel({ api, bin: ctx.names.npmBin, version: ctx.version, env: cliEnv, operations: cliOperationInputs(api, planned) });
  const cliCommands = new Map(cliModel.commands.map((command) => [`${command.resource} ${command.name}`, command]));
  const files = renderKitDocs({
    api,
    brand: adapterIdentity(planned.model).brand,
    plan: planned.surface,
    names: ctx.names,
    // Only an explicit registry name counts; a title-derived name may be someone else's package.
    registries: declaredRegistries(ctx.options),
    className: planned.model.identity.clientClass.ts,
    asyncClassName: planned.model.identity.clientClass.pythonAsync,
    version: ctx.version,
    pythonFloor: ctx.pythonFloor,
    nodeFloor: "22",
    mode: ctx.mode,
    mcpCap: MCP_CLASSIC_MAX,
    ...(hints ? { hints } : {}),
    ...(errorNames ? { errorNames } : {}),
    agentSurface: agentSurfaceLines(api, planned),
    isPageable: (op) => legacyPageable(planned, op),
    pagerName: { js: PAGER_PRIMARY.js, py: PAGER_PRIMARY.py, jsDeprecated: PAGER_DEPRECATED.js },
    changelog: notes.changelog,
    ...(notes.migration ? { migration: notes.migration } : {}),
    cliShape: (plan) => {
      const command = cliCommands.get(`${plan.cli.resource} ${plan.cli.command}`);
      if (!command) return undefined;
      return {
        positional: command.options.filter((option) => option.positional).map((option) => option.wire),
        flags: Object.fromEntries(command.options.filter((option) => !option.positional && option.in !== "body").map((option) => [`${option.in}:${option.wire}`, option.flag])),
      };
    },
    cliEnv: { apiKey: cliEnv.apiKey, baseUrl: cliEnv.baseUrl },
    tsShape: (plan) => {
      const key = planned.routes.get(`${plan.method} ${plan.path} ${plan.operationId}`);
      const contract = key ? planned.model.operations.get(key) : undefined;
      return contract?.names.ts ? tsBindingOf(contract) : undefined;
    },
    pyPath: (plan) => {
      const key = planned.routes.get(`${plan.method} ${plan.path} ${plan.operationId}`);
      const path = key ? planned.model.operations.get(key)?.names.python?.path : undefined;
      return path?.length ? path : undefined;
    },
  }, SKILL_PER_RESOURCE_MAX).files;
  emitted?.push({ target: "docs", operations: referenceHeadings(planned, files) });
  return files;
}

/** CHANGELOG.md and MIGRATION.md alone: the release notes the contract docs group keeps from their writer (design-pr7 stage d1). */
export function kitReleaseNoteFiles(
  api: ApiIR,
  ctx: { planned: LegacyNames; version: string; release: ReleaseState; previous?: PreviousKit; options?: GenerateOptions },
): Record<string, string> {
  const hints = ctx.options?.exampleHints ?? viewExampleHints(api, ctx.options?.specText);
  const notes = releaseNotesFor(api, ctx.version, ctx.planned.surface, hints, ctx.release, ctx.previous);
  return { "CHANGELOG.md": notes.changelog, ...(notes.migration ? { "MIGRATION.md": notes.migration } : {}) };
}

/**
 * The docs' account for bind: an operation's anchor is its `## <method>` heading on the reference page whose
 * title is its namespace (`# <namespace>`). Read from the pages just rendered, so a method the reference leaves
 * out is missing.
 */
function referenceHeadings(planned: LegacyNames, files: Record<string, string>): EmittedSymbol[] {
  const written = new Set<string>();
  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith("reference/") || !path.endsWith(".md")) continue;
    const namespace = /^# (\S+)\n/.exec(text)?.[1];
    if (!namespace) continue;
    for (const match of text.matchAll(/^## (\S+)$/gm)) written.add(`${namespace}\0${match[1]}`);
  }
  return [...planned.model.operations.keys()].flatMap((key) => {
    const row = planned.rows.get(key);
    if (!row || !written.has(`${row.semantic.ts.resource}\0${row.semantic.ts.method}`)) return [];
    return [{ key, path: [row.semantic.ts.resource, row.semantic.ts.method] }];
  });
}

function changeSide(api: ApiIR, version: string, plan: SurfacePlan, hints: ExampleHints | undefined): ChangeSide {
  const rowFor = (ref: string) => {
    let op: Operation | undefined;
    try {
      op = operationForRef(api, ref);
    } catch {
      return undefined;
    }
    const resource = api.resources.find((item) => item.operations.includes(op!));
    const row = plan.operations.find((item) => item.operationId === op!.id && item.method === op!.method.toUpperCase() && item.path === op!.path);
    return resource && row ? { op, resource, row } : undefined;
  };
  return {
    api,
    version,
    nameOf: (ref) => {
      const found = rowFor(ref);
      return found ? `${found.row.semantic.ts.resource}.${found.row.semantic.ts.method}` : undefined;
    },
    callOf: (ref) => {
      const found = rowFor(ref);
      return found ? buildDocCall(api, found.resource, found.op, { ts: found.row.semantic.ts, py: found.row.semantic.py, cli: found.row.cli }, { hints }) : undefined;
    },
  };
}

/** The kit `--previous` names: its view, its spec text, the version it shipped under, and its names. */
export interface PreviousKit {
  readonly api: ApiIR;
  readonly specText?: string;
  readonly version?: string;
  readonly planned: LegacyNames;
}

/**
 * CHANGELOG.md and MIGRATION.md. CHANGELOG.md is the release state rendered (src/kit/release.ts renderChangelog,
 * the only writer): a kit that had a changelog keeps it, a kit with none gets the first-release entry, and a
 * `--previous` spec puts its entry on top, replacing an earlier entry of the same version.
 */
function releaseNotesFor(
  api: ApiIR,
  version: string,
  plan: SurfacePlan,
  hints: ExampleHints | undefined,
  release: ReleaseState,
  previous: PreviousKit | undefined,
): { changelog: string; migration?: string } {
  const top = (entryText: string): ReleaseState => {
    const entry = parseChangelog(entryText).entries[0];
    return entry ? withEntry(release, entry) : release;
  };
  if (!previous) {
    const fresh = !release.entries.length && release.preamble === undefined;
    return { changelog: renderChangelog(fresh ? top(renderInitialChangelogEntry(api, version)) : release, api.name) };
  }
  const previousVersion = previous.version ?? release.entries[0]?.version ?? previous.planned.model.identity.version;
  const input = {
    before: changeSide(previous.api, previousVersion, previous.planned.surface, viewExampleHints(previous.api, previous.specText)),
    after: changeSide(api, version, plan, hints),
    report: diffIr(previous.api, api),
  };
  const migration = renderMigrationGuide(input);
  return { changelog: renderChangelog(top(renderChangelogEntry(input)), api.name), ...(migration ? { migration } : {}) };
}
