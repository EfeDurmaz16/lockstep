/**
 * The emitted Python tests (design-pr6 5.11 tests, step E.2): three per
 * operation and one mechanics file, run by pytest against the runtime's
 * scripted loopback server (real sockets, no mocked transport).
 *
 *   required only : the call with required values only; method, path and the required query, header and body members arrive
 *   all params    : every value; each reaches its declared place
 *   raw response  : the raw form gives the status and the headers the server sent (a list: the page's; a stream: the stream's)
 *
 * The server answers with the operation's example response when the spec has
 * one, else a value built from the success type. Mechanics: a retry on 503,
 * no retry of an unkeyed write, Retry-After, a timeout, one list over two
 * pages, one error class, one stream, and one async call.
 */
import { code, indent, join, kitFile, lines, renderPart, SourceFile, type Code, type Part } from "../../codegen/file.js";
import { pyString, pyWriter } from "../../codegen/writers/py.js";
import type { OperationContract, WireField } from "../../client/model.js";
import type { Use, ValuePath } from "../../graph/types.js";
import type { KitFile } from "../../kit/generate.js";
import type { JsonValue } from "../../source/json.js";
import { walkableCursorList, type OperationDescriptorData } from "../descriptor.js";
import { isBinary, sampleJson } from "../examples.js";
import type { EmitContext } from "../pack.js";
import { lineCount } from "../stats.js";
import { PY_TESTS, type PyLayout } from "./layout.js";
import type { PyResources } from "./resources.js";

/** A test value: JSON, or bytes for a file part. */
type Value = JsonValue | { readonly bytes: string };

/** Lines one test file may take before the group continues in the next (the 5,000-line Python file limit). */
const TEST_FILE_BUDGET = 4500;

const REQUEST_ID = "req_test";

function isBytes(value: Value): value is { readonly bytes: string } {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 1 && typeof (value as { bytes?: unknown }).bytes === "string";
}

function literal(value: Value): Part {
  if (isBytes(value)) return `b${pyString(value.bytes)}`;
  return pyWriter.literal(value);
}

/** A value of the type (src/emit/examples.ts sampleJson); a top-level binary input is sent as bytes. */
function synth(ctx: EmitContext, use: Use, side: "input" | "output"): Value {
  return side === "input" && isBinary(ctx, use) ? { bytes: "data" } : sampleJson(ctx, use, side);
}

function exampleOf(ctx: EmitContext, contract: OperationContract, field: WireField): Value {
  const examples = contract.examples;
  const body = examples.body && typeof examples.body === "object" && !Array.isArray(examples.body) ? examples.body : undefined;
  const given = field.in === "path" ? examples.path[field.wire]
    : field.in === "query" ? examples.query[field.wire]
    : field.in === "header" ? examples.headers[field.wire]
    : field.id === "body" ? examples.body
    : field.in === "body" ? body?.[field.wire] : undefined;
  // A file part takes bytes; a JSON or form body carries a binary field as text.
  const files = field.in === "body" && contract.body?.encoding === "multipart";
  const binary = isBinary(ctx, field.type);
  if (given !== undefined && !(binary && files)) return given;
  const value = synth(ctx, field.type, "input");
  return isBytes(value) && !files ? value.bytes : value;
}

/** A value a URL path, query or header carries as written. */
function scalarText(value: Value): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return undefined;
}

function setAt(target: Record<string, JsonValue>, path: ValuePath, value: JsonValue): void {
  let cursor: Record<string, JsonValue> = target;
  path.forEach((step, index) => {
    const key = String(step);
    if (index === path.length - 1) {
      cursor[key] = value;
      return;
    }
    const next = cursor[key];
    if (next === undefined || next === null || typeof next !== "object" || Array.isArray(next)) cursor[key] = {};
    cursor = cursor[key] as Record<string, JsonValue>;
  });
}

interface Testable {
  readonly contract: OperationContract;
  readonly descriptor: OperationDescriptorData;
  /** The Python chain from the client. */
  readonly path: readonly string[];
}

/** The call arguments and what each must produce on the wire. */
function callOf(ctx: EmitContext, contract: OperationContract, all: boolean): { args: Part[]; checks: Part[]; pathText: string | undefined } {
  const args: Part[] = [];
  const checks: Part[] = [];
  let pathText: string | undefined = contract.route.path;
  const flag = contract.response.kind === "jsonOrSse" ? contract.response.flag : undefined;
  const body = contract.body;
  for (const field of contract.fields) {
    const name = field.symbols.python?.name;
    if (!name) continue;
    if (flag && field.wire === flag.name && field.in === flag.in) continue;
    if (field.in !== "path" && !field.required && !all) continue;
    const value = exampleOf(ctx, contract, field);
    if (value === null && field.in !== "body") continue;
    const text = scalarText(value);
    if (field.in === "path") {
      args.push(literal(value));
      const marker = `{${field.wire}}`;
      const at: number = pathText?.indexOf(marker) ?? -1;
      pathText = pathText !== undefined && text !== undefined && at >= 0 ? `${pathText.slice(0, at)}${text}${pathText.slice(at + marker.length)}` : undefined;
      continue;
    }
    args.push(code`${name}=${literal(value)}`);
    // An empty object or list puts nothing on the wire, so there is nothing to look for.
    const empty = typeof value === "object" && value !== null && !isBytes(value) && Object.keys(value).length === 0;
    if (empty) continue;
    if (field.in === "query" && text !== undefined) checks.push(code`assert query_of(sent)[${pyString(field.wire)}] == [${pyString(text)}]`);
    else if (field.in === "header" && text !== undefined) checks.push(code`assert sent.headers[${pyString(field.wire.toLowerCase())}] == ${pyString(text)}`);
    else if (field.in === "cookie") checks.push(code`assert ${pyString(`${field.wire}=`)} in sent.headers.get("cookie", "")`);
    else if (field.in === "body" && body) {
      if (body.mode === "fields" && body.encoding === "json") checks.push(code`assert ${pyString(field.wire)} in json_of(sent)`);
      // A nested object is sent as name="<wire>[<key>]" parts, so the check is on the name's start.
      else if (body.mode === "fields" && body.encoding === "multipart") checks.push(code`assert ${pyString(`name="${field.wire}`)}.encode() in sent.body`);
      else checks.push("assert sent.body");
    }
  }
  return { args, checks, pathText };
}

const statusOf = (contract: OperationContract): number => (typeof contract.successStatus === "number" ? contract.successStatus : contract.response.kind === "empty" ? 204 : 200);

function replyOf(ctx: EmitContext, item: Testable): Part {
  const contract = item.contract;
  const status = statusOf(contract);
  const id = pyString(REQUEST_ID);
  if (contract.page) return code`Reply(status=${status}, body=${literal(pageBody(contract, [], undefined))}, headers={"x-request-id": ${id}})`;
  const response = contract.response;
  switch (response.kind) {
    case "empty": return code`Reply(status=${status}, headers={"x-request-id": ${id}})`;
    case "bytes": return code`Reply(status=${status}, body=b"bytes", headers={"x-request-id": ${id}, "content-type": "application/octet-stream"})`;
    case "text": return code`Reply(status=${status}, body="text", headers={"x-request-id": ${id}, "content-type": "text/plain"})`;
    case "sse": return code`Reply(status=${status}, body="data: {}\\n\\n", headers={"x-request-id": ${id}, "content-type": "text/event-stream"})`;
    default: {
      const body = contract.examples.response ?? synth(ctx, response.type, "output");
      return code`Reply(status=${status}, body=${literal(body === null || isBytes(body) ? {} : body)}, headers={"x-request-id": ${id}})`;
    }
  }
}

/** A page body: `items` at the items path, `next` at the cursor's next path (absent: the list ends). */
function pageBody(contract: OperationContract, items: readonly JsonValue[], next: string | undefined): JsonValue {
  const page = contract.page!;
  if (!page.itemsPath.length) return [...items];
  const example = contract.examples.response;
  const out: Record<string, JsonValue> = example && typeof example === "object" && !Array.isArray(example) ? structuredClone(example) as Record<string, JsonValue> : {};
  setAt(out, page.itemsPath, [...items]);
  const scheme = page.scheme;
  if (scheme.kind === "cursor") {
    setAt(out, scheme.nextPath, next ?? null);
    if (scheme.donePath) setAt(out, scheme.donePath, next !== undefined);
  }
  return out;
}

function invoke(item: Testable, args: readonly Part[], raw: boolean, target = "client"): Part {
  const parent = item.path.slice(0, -1).join(".");
  const owner = parent ? `${target}.${parent}` : target;
  const method = item.path[item.path.length - 1]!;
  return code`${raw ? `${owner}.with_raw_response.${method}` : `${owner}.${method}`}(${join(args, ", ")})`;
}

function opTests(ctx: EmitContext, item: Testable): Code {
  const contract = item.contract;
  const base = item.path.join("_");
  const isList = Boolean(contract.page);
  const isStream = contract.response.kind === "sse";
  const finish = (call: Part): Part => (isList ? code`${call}.first_page()` : isStream ? code`list(${call})` : call);
  const test = (suffix: string, title: string, all: boolean): Code => {
    const call = callOf(ctx, contract, all);
    return lines([
      `def test_${base}_${suffix}(server: ScriptedServer, client: Client) -> None:`,
      indent(lines([
        `"""${contract.canonical.full} ${title}."""`,
        code`server.push(${replyOf(ctx, item)})`,
        finish(invoke(item, call.args, false)),
        "sent = server.requests[-1]",
        code`assert sent.method == ${pyString(contract.route.method.toUpperCase())}`,
        call.pathText !== undefined ? code`assert path_of(sent) == ${pyString(call.pathText)}` : undefined,
        ...call.checks,
      ])),
    ]);
  };
  const args = callOf(ctx, contract, false).args;
  const status = statusOf(contract);
  const raw: Part[] = isList
    ? [code`page = ${invoke(item, args, false)}.first_page()`, `assert page.response.status_code == ${status}`, `assert page.request_id == ${pyString(REQUEST_ID)}`]
    : isStream
      ? [code`stream = ${invoke(item, args, false)}`, `assert stream.response.status_code == ${status}`, `assert stream.request_id == ${pyString(REQUEST_ID)}`, "stream.close()"]
      : [code`response = ${invoke(item, args, true)}`, `assert response.status_code == ${status}`, `assert response.headers["x-request-id"] == ${pyString(REQUEST_ID)}`];
  return lines([
    test("required_only", "sends the documented request (required only)", false),
    "",
    "",
    test("all_params", "sends the documented request (all params)", true),
    "",
    "",
    `def test_${base}_raw_response(server: ScriptedServer, client: Client) -> None:`,
    indent(lines([`"""${contract.canonical.full} returns the status and headers the server sent."""`, code`server.push(${replyOf(ctx, item)})`, ...raw])),
  ]);
}

function credentialEnv(ctx: EmitContext): Record<string, string> {
  const env: Record<string, string> = {};
  // One variable can feed several schemes; a basic scheme needs user:pass, which a token scheme also accepts.
  for (const scheme of ctx.constants.authSchemes) if (env[scheme.env] !== "user:pass") env[scheme.env] = scheme.placement === "basic" ? "user:pass" : "test-credential";
  if (ctx.constants.authFallback) env[ctx.constants.authFallback.env] = "test-credential";
  return Object.fromEntries(Object.entries(env).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
}

function conftest(ctx: EmitContext, layout: PyLayout): KitFile {
  const module = `${PY_TESTS}/conftest`;
  const file = new SourceFile({ path: `${module}.py`, module, writer: pyWriter });
  const client = ctx.model.identity.clientClass.python;
  file.add(lines([
    `"""Fixtures for the emitted tests: a scripted loopback server and a client pointed at it."""`,
    "",
    "import json",
    "from typing import Dict, Iterator, List",
    "from urllib.parse import parse_qs, unquote, urlsplit",
    "",
    "import pytest",
    "",
    `from ${layout.importName} import ${client}`,
    `from ${layout.importName}._runtime._testing import Recorded, ScriptedServer`,
    "",
    code`CREDENTIALS: Dict[str, str] = ${pyWriter.literal(credentialEnv(ctx))}`,
    "",
    "",
    "@pytest.fixture(autouse=True)",
    "def credentials(monkeypatch: pytest.MonkeyPatch) -> None:",
    indent(lines(["for name, value in CREDENTIALS.items():", indent("monkeypatch.setenv(name, value)")])),
    "",
    "",
    "@pytest.fixture",
    "def server() -> Iterator[ScriptedServer]:",
    indent(lines(["with ScriptedServer() as running:", indent("yield running")])),
    "",
    "",
    "@pytest.fixture",
    `def client(server: ScriptedServer) -> Iterator[${client}]:`,
    indent(lines([`made = ${client}(base_url=server.base_url, api_key="test-key", max_retries=0)`, "yield made", "made.close()"])),
    "",
    "",
    "def path_of(sent: Recorded) -> str:",
    indent("return unquote(urlsplit(sent.path).path)"),
    "",
    "",
    "def query_of(sent: Recorded) -> Dict[str, List[str]]:",
    indent("return parse_qs(urlsplit(sent.path).query, keep_blank_values=True)"),
    "",
    "",
    "def json_of(sent: Recorded) -> object:",
    indent("return json.loads(sent.body)"),
  ]));
  return kitFile(file);
}

function testImports(ctx: EmitContext, layout: PyLayout): Part {
  return lines([
    `from ${layout.importName} import ${ctx.model.identity.clientClass.python} as Client`,
    `from ${layout.importName}._runtime._testing import Reply, ScriptedServer`,
    "",
    "from .conftest import json_of, path_of, query_of  # noqa: F401",
  ]);
}

function mechanics(ctx: EmitContext, layout: PyLayout, items: readonly Testable[]): KitFile {
  const module = `${PY_TESTS}/test_mechanics`;
  const file = new SourceFile({ path: `${module}.py`, module, writer: pyWriter });
  const plain = (item: Testable): boolean => !item.contract.page && !item.contract.deprecation && (item.contract.response.kind === "json" || item.contract.response.kind === "empty");
  const safe = items.find((item) => plain(item) && item.descriptor.retry === "safe");
  const unsafe = items.find((item) => plain(item) && item.descriptor.retry === "never" && !item.descriptor.idempotency?.mint);
  // The shared rule (walkableCursorList): a loose cursor (LaunchDarkly's next []) cannot be scripted over two pages.
  const paged = items.find((item) => item.contract.page?.scheme.kind === "cursor" && walkableCursorList(item.descriptor));
  const stream = items.find((item) => !item.contract.page && item.contract.response.kind === "sse");
  const any = safe ?? items.find(plain);
  const asyncClient = ctx.model.identity.clientClass.pythonAsync;
  const call = (item: Testable, target = "client"): Part => invoke(item, callOf(ctx, item.contract, false).args, false, target);
  const tests: Part[] = [];
  const test = (name: string, doc: string, body: readonly Part[], params = "server: ScriptedServer, client: Client"): void => {
    tests.push(lines([`def test_${name}(${params}) -> None:`, indent(lines([`"""${doc}"""`, ...body]))]));
  };
  if (safe) {
    test("retries_a_503_then_succeeds", "A safe call is retried after a 503 and returns the second answer.", [
      code`server.push(Reply(status=503, headers={"retry-after-ms": "0"}), ${replyOf(ctx, safe)})`,
      call(safe, "client.with_options(max_retries=2)"),
      "assert len(server.requests) == 2",
    ]);
    test("honors_retry_after", "Retry-After decides the wait before the retry.", [
      code`server.push(Reply(status=429, headers={"retry-after-ms": "200"}), ${replyOf(ctx, safe)})`,
      "started = time.monotonic()",
      call(safe, "client.with_options(max_retries=1)"),
      "assert time.monotonic() - started >= 0.15",
      "assert len(server.requests) == 2",
    ]);
    test("times_out", "A server slower than the timeout raises ApiTimeoutError.", [
      "server.push(Reply(delay_s=1.0, body={}))",
      "with pytest.raises(ApiTimeoutError):",
      indent(call(safe, "client.with_options(timeout=0.2, max_retries=0)")),
    ]);
  }
  if (unsafe) {
    test("unkeyed_write_is_sent_once", "A write without an idempotency key is not retried.", [
      `server.push(Reply(status=503, headers={"retry-after-ms": "0"}), Reply(status=503))`,
      "with pytest.raises(ApiError):",
      indent(call(unsafe, "client.with_options(max_retries=2)")),
      "assert len(server.requests) == 1",
    ]);
  }
  if (any) {
    test("error_maps_to_its_class", "A 404 raises NotFoundError with the request id.", [
      `server.push(Reply(status=404, body={"message": "missing"}, headers={"x-request-id": ${pyString(REQUEST_ID)}}))`,
      "with pytest.raises(NotFoundError) as caught:",
      indent(call(any)),
      `assert caught.value.request_id == ${pyString(REQUEST_ID)}`,
    ]);
    test("async_call", "The async client sends the same request.", [
      code`server.push(${replyOf(ctx, any)})`,
      "",
      "async def run() -> None:",
      indent(lines([
        `async with ${asyncClient}(base_url=server.base_url, api_key="test-key", max_retries=0) as made:`,
        indent(code`await ${call(any, "made")}`),
      ])),
      "",
      "asyncio.run(run())",
      `assert server.requests[-1].method == ${pyString(any.contract.route.method.toUpperCase())}`,
    ], "server: ScriptedServer");
  }
  if (paged) {
    const scheme = paged.contract.page!.scheme;
    const param = scheme.kind === "cursor" ? scheme.in : undefined;
    // The two pages hold different rows: the runtime fails closed on a page that repeats the one before it.
    test("list_walks_two_pages", "Iterating a list follows the cursor to the second page and stops.", [
      code`server.push(Reply(body=${literal(pageBody(paged.contract, [{ lockstep_row: 1 }], "c2"))}), Reply(body=${literal(pageBody(paged.contract, [{ lockstep_row: 2 }], undefined))}))`,
      code`items = ${call(paged)}.to_list(limit=10)`,
      "assert len(items) == 2",
      "assert len(server.requests) == 2",
      param?.in === "query" ? `assert query_of(server.requests[1])[${pyString(param.name)}] == ["c2"]` : undefined,
    ]);
  }
  if (stream) {
    test("stream_yields_events", "A Server-Sent Events operation yields each event.", [
      `server.push(Reply(body="data: {\\"n\\": 1}\\n\\ndata: {\\"n\\": 2}\\n\\n", headers={"content-type": "text/event-stream"}))`,
      code`events = list(${call(stream)})`,
      "assert len(events) == 2",
    ]);
  }
  file.add(lines([
    `"""Transport mechanics through the kit's own client: retries, Retry-After, timeouts, errors, pages, streams."""`,
    "",
    "import asyncio",
    "import time",
    "",
    "import pytest",
    "",
    `from ${layout.importName} import ${asyncClient}, ApiError, ApiTimeoutError, NotFoundError  # noqa: F401`,
    testImports(ctx, layout),
    "",
    "",
    join(tests, "\n\n\n"),
  ]));
  return kitFile(file);
}

export function emitTests(ctx: EmitContext, layout: PyLayout, resources: PyResources): KitFile[] {
  const byModule = new Map<string, Testable[]>();
  const all: Testable[] = [];
  for (const method of resources.methods) {
    const contract = ctx.model.operations.get(method.key);
    const descriptor = ctx.descriptors.get(method.key);
    if (!contract || !descriptor) continue;
    // A raw bytes or text request body has no generic value to script here; the vectors cover those.
    if (descriptor.body && (descriptor.body.encoding === "bytes" || descriptor.body.encoding === "text")) continue;
    const item: Testable = { contract, descriptor, path: method.path };
    all.push(item);
    const group = method.path.slice(0, -1).join("_") || "client";
    const rows = byModule.get(group) ?? [];
    rows.push(item);
    byModule.set(group, rows);
  }
  const files: KitFile[] = [conftest(ctx, layout), { path: `${PY_TESTS}/__init__.py`, text: () => `${pyWriter.fileHeader}\n` }];
  for (const [group, items] of byModule) {
    // A group above the Python file budget goes to numbered files.
    const chunks: Code[][] = [[]];
    let size = 0;
    for (const item of items) {
      const part = opTests(ctx, item);
      const length = lineCount(renderPart(part, pyWriter)) + 3;
      if (chunks[chunks.length - 1]!.length && size + length > TEST_FILE_BUDGET) {
        chunks.push([]);
        size = 0;
      }
      chunks[chunks.length - 1]!.push(part);
      size += length;
    }
    chunks.forEach((parts, index) => {
      const module = `${PY_TESTS}/test_${group}${chunks.length > 1 ? `_${index + 1}` : ""}`;
      const file = new SourceFile({ path: `${module}.py`, module, writer: pyWriter });
      file.add(lines([
        `"""The ${group} methods send what the spec documents."""`,
        "",
        testImports(ctx, layout),
        "",
        "",
        join(parts, "\n\n\n"),
      ]));
      files.push(kitFile(file));
    });
  }
  if (all.length) files.push(mechanics(ctx, layout, all));
  return files;
}
