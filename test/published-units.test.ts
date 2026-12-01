// The parts of `check --published` that turned a Whop run's false findings into nothing, each on its own:
// the adapters' argument rules (Python and TypeScript), the declared-type fit of a TypeScript request
// object, the judge reading two texts of one instant as one value, Relay's page_info as a cursor, and the
// cross table comparing only what the SDKs did (not what each one's own answer held).
import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { callKey, type RunData } from "../src/engine/evidence.js";
import type { CallRow, EvidenceRecord } from "../src/engine/types.js";
import type { Finding } from "../src/findings/types.js";
import { sameInstant } from "../src/judge/request.js";
import { commandOnPath, isolatedPythonEnv } from "../src/python-floor.js";
import { pyAdapterSource, tsAdapterSource } from "../src/subjects/published-adapters.js";
import type { PublishedCall } from "../src/subjects/published-bind.js";
import { constructorKeys, fitRequestTypes, parsePublishedRef, publishedId, pythonRequirements } from "../src/subjects/published.js";
import { crossTable } from "../src/verdict/cross.js";
import { REPO, sandbox, type Sandbox } from "./fixtures/engine/cli.js";

const UV = commandOnPath("uv", isolatedPythonEnv().PATH);
const SPEC = join(REPO, "test", "fixtures", "published", "widgets.yaml");
const call = (path: string[], extra: Partial<PublishedCall> = {}): PublishedCall => ({ path, style: "kwargs", names: { path: {}, query: {}, header: {}, body: {} }, ...extra });

let box: Sandbox;
beforeAll(() => {
  box = sandbox("published-units");
});
afterAll(() => box.remove());

describe("the judge: one instant, two texts", () => {
  it("reads .000Z, Z and +00:00 of one instant as one value, and a local time as only itself", () => {
    expect(sameInstant("2026-01-01T12:00:00.000Z", "2026-01-01T12:00:00Z")).toBe(true);
    expect(sameInstant("2023-12-01T05:00:00.401Z", "2023-12-01T05:00:00.401000+00:00")).toBe(true);
    expect(sameInstant("2026-01-01T14:00:00+02:00", "2026-01-01T12:00:00Z")).toBe(true);
    expect(sameInstant("2026-01-01T12:00:00.001Z", "2026-01-01T12:00:00Z")).toBe(false);
    expect(sameInstant("2026-01-01T12:00:00", "2026-01-01T12:00:00Z")).toBe(false);
  });
});

describe("pagination: a Relay connection's page_info is the cursor", () => {
  it("reads page_info.end_cursor as the next cursor and page_info.has_next_page as the end", () => {
    const spec = join(box.dir, "relay.yaml");
    writeFileSync(
      spec,
      [
        "openapi: 3.1.0",
        "info: { title: relay, version: '1' }",
        "paths:",
        "  /things:",
        "    get:",
        "      operationId: listThings",
        "      parameters:",
        "        - { name: after, in: query, schema: { type: string } }",
        "      responses:",
        "        '200':",
        "          description: ok",
        "          content:",
        "            application/json:",
        "              schema:",
        "                type: object",
        "                required: [data, page_info]",
        "                properties:",
        "                  data: { type: array, items: { type: object, properties: { id: { type: string } } } }",
        "                  page_info:",
        "                    type: object",
        "                    required: [end_cursor, has_next_page]",
        "                    properties:",
        "                      end_cursor: { type: [string, 'null'] }",
        "                      has_next_page: { type: boolean }",
        "",
      ].join("\n"),
    );
    const fact = openContract(spec).operation("GET /things" as never)?.node.pagination?.value;
    expect(fact?.scheme).toMatchObject({ kind: "cursor", in: { in: "query", name: "after" }, nextPath: ["page_info", "end_cursor"], donePath: ["page_info", "has_next_page"] });
  });
});

describe.skipIf(!UV)("the Python adapter hands each input over the way the method takes it", () => {
  it("takes from_ for from, require2fa for require_2fa, a datetime or a date for their text, JSON text for a JSON query, a whole body for one keyword", () => {
    const dir = join(box.dir, "py");
    mkdirSync(join(dir, "fakesdk"), { recursive: true });
    writeFileSync(
      join(dir, "fakesdk", "__init__.py"),
      [
        "import datetime as dt",
        "import typing",
        "",
        "class Env:",
        "    def __init__(self, *, api: str, vault: str):",
        "        self.api = api",
        "        self.vault = vault",
        "",
        "Env.PRODUCTION = Env(api='https://api.example', vault='https://vault.example')",
        "",
        "class Pager:",
        "    def __init__(self, items, response):",
        "        self.items = items",
        "        self.response = response",
        "    def __iter__(self):",
        "        return iter(self.items)",
        "",
        "class Reports:",
        "    def breakdown(self, *, from_: typing.Optional[dt.datetime] = None, day: typing.Optional[dt.date] = None, metadata: typing.Optional[str] = None, request_options=None):",
        "        return {'from': repr(from_), 'day': repr(day), 'metadata': metadata, 'request_options': request_options}",
        "    def update(self, id: str, *, require2fa: typing.Optional[bool] = None):",
        "        return {'id': id, 'require2fa': require2fa}",
        "    def overrides(self, id: str, *, request, request_options=None):",
        "        return {'id': id, 'request': request}",
        "    def list(self):",
        "        return Pager([{'id': 'a'}], {'data': [{'id': 'a'}]})",
        "    def download(self):",
        "        def chunks():",
        "            yield b'ab'",
        "            yield b'c'",
        "        return chunks()",
        "",
        "class FakeClient:",
        "    def __init__(self, *, environment: Env = Env.PRODUCTION, token: typing.Optional[str] = None):",
        "        self.environment = environment",
        "        self.token = token",
        "        self.reports = Reports()",
        "",
      ].join("\n"),
    );
    const calls: Record<string, PublishedCall> = {
      breakdown: call(["reports", "breakdown"], { jsonQuery: ["metadata"] }),
      update: call(["reports", "update"]),
      overrides: call(["reports", "overrides"]),
      list: call(["reports", "list"]),
      download: call(["reports", "download"]),
      missing: call(["reports", "update"]),
    };
    writeFileSync(join(dir, "adapter.py"), pyAdapterSource("FakeClient", calls));
    writeFileSync(
      join(dir, "drive.py"),
      [
        "import importlib.util, json, sys",
        "class HostArgError(Exception):",
        "    pass",
        "sys.path.insert(0, sys.argv[1])",
        "spec = importlib.util.spec_from_file_location('adapter', sys.argv[2])",
        "adapter = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(adapter)",
        "import fakesdk",
        "client = adapter.construct(fakesdk, 'http://127.0.0.1:9/api', {'token': 'lsph_x'}, {})",
        "out = {'api': client.environment.api, 'vault': client.environment.vault, 'token': client.token}",
        "empty = {'path': {}, 'query': {}, 'headers': {}, 'cookies': {}}",
        "out['breakdown'] = adapter.invoke(client, 'breakdown', dict(empty, query={'from': '2023-12-01T05:00:00.401Z', 'day': '2026-01-04', 'metadata': {'a': 'b'}}, headers={'X-Trace': '1'}), 'call', None, {})",
        "out['update'] = adapter.invoke(client, 'update', dict(empty, path={'id': 'acc_1'}, body={'require_2fa': True}), 'call', None, {})",
        "out['overrides'] = adapter.invoke(client, 'overrides', dict(empty, path={'id': 'aff_1'}, body={'id': 'aff_1', 'commission_value': 5}), 'call', None, {})",
        "out['list'] = adapter.invoke(client, 'list', empty, 'call', None, {})",
        "out['download'] = repr(adapter.invoke(client, 'download', empty, 'call', None, {}))",
        "try:",
        "    adapter.invoke(client, 'missing', dict(empty, path={'id': 'x'}, body={'nope': 1}), 'call', None, {})",
        "except HostArgError as error:",
        "    out['missing'] = str(error)",
        "print(json.dumps(out))",
      ].join("\n"),
    );
    const run = spawnSync("uv", ["run", "--quiet", "--no-project", "--python", "3.10", "python", "-B", join(dir, "drive.py"), dir, join(dir, "adapter.py")], { encoding: "utf8", env: isolatedPythonEnv(), timeout: 120_000 });
    expect(run.stderr).toBe("");
    const out = JSON.parse(run.stdout) as Record<string, unknown>;
    expect(out).toMatchObject({ api: "http://127.0.0.1:9/api", vault: "http://127.0.0.1:9/api", token: "lsph_x" });
    expect(out.breakdown).toEqual({
      from: "datetime.datetime(2023, 12, 1, 5, 0, 0, 401000, tzinfo=datetime.timezone.utc)",
      day: "datetime.date(2026, 1, 4)",
      metadata: '{"a":"b"}',
      request_options: { additional_headers: { "X-Trace": "1" } },
    });
    expect(out.update).toEqual({ id: "acc_1", require2fa: true });
    expect(out.overrides).toEqual({ id: "aff_1", request: { id: "aff_1", commission_value: 5 } });
    expect(out.list).toEqual({ data: [{ id: "a" }] });
    expect(out.download).toBe("b'abc'");
    expect(out.missing).toBe("body parameter nope has no keyword in the binding");
  });
});

describe("the TypeScript adapter and the request object's declared type", () => {
  it("renames wire names the declared type spells another way, keeps a union body whole, and puts a body under `body` when the type says so", () => {
    const dir = join(box.dir, "ts-types");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "src", "requests.ts"),
      [
        "export interface CreateWidgetRequest { accountId: string; note?: string }",
        "export interface CreateOverrideRequest { id: string; body: OverrideBody }",
        "export type OverrideBody = { kind: 'a' } | { kind: 'b' };",
        "export type CreateTransferRequest = { amount: number } | { claim: true };",
        "",
      ].join("\n"),
    );
    const object = (requestType: string): PublishedCall => ({ path: ["x"], style: "object", names: { path: {}, query: {}, header: {}, body: {} }, requestType });
    const calls = { "POST /widgets": object("Acme.CreateWidgetRequest"), "GET /widgets/{widget_id}": object("Acme.CreateOverrideRequest") };
    const contract = openContract(SPEC);
    fitRequestTypes(calls, dir, contract);
    // POST /widgets has body fields name and note: neither is renamed, the type has note; accountId names no wire field here.
    expect(calls["POST /widgets"]).toMatchObject({ style: "object", names: { body: {} } });
    expect(calls["POST /widgets"].bodyKey).toBeUndefined();
    // A type with `body` and none of the body's fields: the body goes whole under it; the path id is a property as it is.
    expect(calls["GET /widgets/{widget_id}"].names.path).toEqual({});
    const union = { "POST /widgets": { ...object("Acme.CreateTransferRequest"), bodyKey: "body" } };
    fitRequestTypes(union, dir, contract);
    expect(union["POST /widgets"].bodyKey).toBeUndefined();
  });

  it("calls with one request object, reads one page off a pager and the bytes off a binary answer, and refuses a cookie as the host", async () => {
    const dir = join(box.dir, "ts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "sdk.mjs"),
      [
        "class Page { constructor(data) { this.data = data; this.response = { data }; } async *[Symbol.asyncIterator]() { yield* this.data; } }",
        "class Things {",
        "  async create(request, options) { return { request, options }; }",
        "  async list() { return new Page([{ id: 'a' }]); }",
        "  async download() { return { bodyUsed: false, arrayBuffer: async () => new TextEncoder().encode('abc').buffer }; }",
        "}",
        "export class AcmeClient { constructor(options) { this.options = options; this.things = new Things(); } }",
        "",
      ].join("\n"),
    );
    const calls: Record<string, PublishedCall> = {
      create: { path: ["things", "create"], style: "object", names: { path: {}, query: {}, header: {}, body: { account_id: "accountId" } }, bodyKey: "body" },
      inline: { path: ["things", "create"], style: "object", names: { path: { widget_id: "widgetId" }, query: {}, header: {}, body: { account_id: "accountId" } } },
      list: { path: ["things", "list"], style: "positional", names: { path: {}, query: {}, header: {}, body: {} }, positions: { path: {} } },
      download: { path: ["things", "download"], style: "positional", names: { path: {}, query: {}, header: {}, body: {} }, positions: { path: {} } },
    };
    writeFileSync(join(dir, "adapter.mjs"), tsAdapterSource("AcmeClient", calls));
    const sdk = await import(pathToFileURL(join(dir, "sdk.mjs")).href);
    const adapter = await import(pathToFileURL(join(dir, "adapter.mjs")).href);
    const client = adapter.construct({ module: sdk, baseUrl: "http://127.0.0.1:9/v1", credentials: { token: "lsph_x" } });
    expect(client.options).toMatchObject({ baseUrl: "http://127.0.0.1:9/v1", token: "lsph_x" });
    const empty = { path: {}, query: {}, headers: {}, cookies: {} };
    expect(await adapter.invoke({ client, opKey: "create", args: { ...empty, body: { account_id: "biz_1" } }, mode: "call", options: {} })).toEqual({ request: { body: { account_id: "biz_1" } } });
    expect(await adapter.invoke({ client, opKey: "inline", args: { ...empty, path: { widget_id: "w1" }, headers: { "x-trace": "1" }, body: { account_id: "biz_1", note: "n" } }, mode: "call", options: {} })).toEqual({
      request: { widgetId: "w1", accountId: "biz_1", note: "n" },
      options: { headers: { "x-trace": "1" } },
    });
    expect(await adapter.invoke({ client, opKey: "list", args: empty, mode: "call", options: {} })).toEqual({ data: [{ id: "a" }] });
    expect(new TextDecoder().decode(await adapter.invoke({ client, opKey: "download", args: empty, mode: "call", options: {} }))).toBe("abc");
    await expect(adapter.invoke({ client, opKey: "list", args: { ...empty, cookies: { sid: "1" } }, mode: "call", options: {} })).rejects.toMatchObject({ lockstepHostArg: true, message: "cookie parameter sid has no keyword in the binding" });
  });
});

describe("the cross table compares what the SDKs did, not what each one's answer held", () => {
  let seq = 0;
  const record = (subject: string, callId: string, request: { method: string; path: string; query?: string; headers?: Array<[string, string]>; body?: unknown }, answer: unknown): EvidenceRecord => ({
    subject,
    callId,
    admitted: true,
    exchange: {
      seq: seq++,
      attempt: 0,
      stepIndex: -2,
      clientAborted: false,
      startedMs: seq * 10,
      durationMs: 1,
      request: { method: request.method, path: request.path, query: request.query ?? "", headers: request.headers ?? [], bodyBase64: request.body === undefined ? "" : Buffer.from(JSON.stringify(request.body)).toString("base64"), bodyBytes: 0, httpVersion: "1.1" },
      response: { status: 200, headers: [["content-type", "application/json"]], bodyBase64: Buffer.from(JSON.stringify(answer)).toString("base64"), bodyBytes: 0 },
    },
  });
  const row = (subject: string, callId: string, operationKey: string, input: Record<string, unknown>, value: unknown): CallRow => ({
    kind: "call",
    subject,
    callId,
    phase: callId.startsWith("flow") ? "flow" : "case",
    call: { callId, operationKey, input: { path: {}, query: {}, headers: {}, cookies: {}, ...input }, mode: "call" },
    built: { invented: [], fromExample: [], fromPool: [] },
    result: { kind: "ran", outcome: { kind: "value", value }, ms: 1 },
  });

  it("names the null against absent, keeps key order, header case and one instant out, and leaves alone a flow step whose ids came from each SDK's own answers", () => {
    const records: EvidenceRecord[] = [];
    const rows: CallRow[] = [];
    const json: Array<[string, string]> = [["content-type", "application/json"]];
    const add = (subject: string, callId: string, key: string, input: Record<string, unknown>, request: Parameters<typeof record>[2], answer: unknown, value: unknown): EvidenceRecord => {
      const one = record(subject, callId, request, answer);
      records.push(one);
      rows.push(row(subject, callId, key, input, value));
      return one;
    };
    const created = { id: "w_1", name: "n" };
    const ts = add("ts", "case:create", "POST /widgets", { body: { name: "n", at: "2026-01-01T12:00:00.000Z" } }, { method: "POST", path: "/v1/widgets", headers: [["Content-Type", "application/json"], ["user-agent", "ts/1"]], body: { name: "n", note: null, at: "2026-01-01T12:00:00.000Z" } }, created, created);
    add("py", "case:create", "POST /widgets", { body: { name: "n", at: "2026-01-01T12:00:00.000Z" } }, { method: "POST", path: "/v1/widgets", headers: [["content-type", "application/json; charset=utf-8"], ["user-agent", "py/2"]], body: { at: "2026-01-01T12:00:00+00:00", name: "n" } }, created, { name: "n", id: "w_1" });
    add("control", "case:create", "POST /widgets", { body: { name: "n" } }, { method: "POST", path: "/v1/widgets", headers: json, body: { name: "n" } }, created, undefined);
    // The flow step reads back what each SDK created: another id on each, and each returns its own answer.
    add("ts", "flow:read#1", "GET /widgets/{widget_id}", { path: { widget_id: "w_1" } }, { method: "GET", path: "/v1/widgets/w_1" }, { id: "w_1", name: "a" }, { id: "w_1", name: "a" });
    add("py", "flow:read#1", "GET /widgets/{widget_id}", { path: { widget_id: "w_2" } }, { method: "GET", path: "/v1/widgets/w_2" }, { id: "w_2", name: "b" }, { id: "w_2", name: "b" });
    const finding = { code: "LS-REQ-BODY-SCHEMA", claim: "Request body breaks the declared schema on POST /widgets (at /body/note)", anchors: ["/body/note"], evidence: [{ class: "executed-wire", source: "sdk:ts", exchange: ts.exchange.seq }] } as unknown as Finding;
    const data: RunData = { manifest: {} as RunData["manifest"], rows, records: new Map(records.map((one) => [callKey(one.subject, one.callId), [one]])), cases: { schema: "lockstep.cases/v1", contract: "" as never, cases: [], skipped: [] } };
    const table = crossTable(data, [finding], ["ts", "py"], openContract(SPEC));
    expect(table.rows.map((one) => [one.call, one.field, one.values, one.reference, one.spec])).toEqual([["case:create", "body/note", { ts: "null", py: "absent" }, "absent", { ts: "differs", py: "matches" }]]);
    expect({ compared: table.compared, same: table.same, inputsDiffer: table.inputsDiffer }).toEqual({ compared: 2, same: 1, inputsDiffer: 1 });
  });
});

describe("review fixes (PR 112)", () => {
  const exchange = (seq: number, body: unknown) => ({
    seq,
    attempt: 0,
    stepIndex: -2,
    clientAborted: false,
    startedMs: 1,
    durationMs: 1,
    request: { method: "POST", path: "/v1/widgets", query: "", headers: [["content-type", "application/json"]] as Array<[string, string]>, bodyBase64: Buffer.from(JSON.stringify(body)).toString("base64"), bodyBytes: 0, httpVersion: "1.1" },
    response: { status: 201, headers: [["content-type", "application/json"]] as Array<[string, string]>, bodyBase64: Buffer.from(JSON.stringify([{ id: "a" }, { id: "b" }])).toString("base64"), bodyBytes: 0 },
  });
  const callRow = (subject: string, value: unknown): CallRow => ({
    kind: "call",
    subject,
    callId: "case:create",
    phase: "case",
    call: { callId: "case:create", operationKey: "POST /widgets", input: { path: {}, query: {}, headers: {}, cookies: {}, body: { name: "n" } }, mode: "call" },
    built: { invented: [], fromExample: [], fromPool: [] },
    result: { kind: "ran", outcome: { kind: "value", value }, ms: 1 },
  });

  it("finds a finding's call by its subject and seq: every session numbers its exchanges from 0", () => {
    const records: EvidenceRecord[] = [
      { subject: "ts", callId: "case:create", admitted: true, exchange: exchange(0, { name: "n", note: null }) },
      { subject: "py", callId: "case:create", admitted: true, exchange: exchange(0, { name: "n" }) },
    ];
    const finding = { code: "LS-REQ-BODY-SCHEMA", claim: "at /body/note", anchors: ["/body/note"], evidence: [{ class: "executed-wire", source: "sdk:npm:ts", exchange: 0 }] } as unknown as Finding;
    const manifest = { subjects: [{ id: "ts", findingSubject: "sdk:npm:ts" }, { id: "py", findingSubject: "sdk:pypi:py" }] } as unknown as RunData["manifest"];
    const data: RunData = { manifest, rows: [callRow("ts", [{ id: "a" }, { id: "b" }]), callRow("py", [{ id: "a" }, { id: "b" }])], records: new Map(records.map((one) => [callKey(one.subject, one.callId), [one]])), cases: { schema: "lockstep.cases/v1", contract: "" as never, cases: [], skipped: [] } };
    const row = crossTable(data, [finding], ["ts", "py"], openContract(SPEC)).rows.find((one) => one.field === "body/note")!;
    expect(row.spec).toEqual({ ts: "differs", py: "matches" });
  });

  it("counts a call once when several indexes of one array differ", () => {
    const records: EvidenceRecord[] = [
      { subject: "ts", callId: "case:create", admitted: true, exchange: exchange(0, { name: "n" }) },
      { subject: "py", callId: "case:create", admitted: true, exchange: exchange(0, { name: "n" }) },
    ];
    const data: RunData = { manifest: {} as RunData["manifest"], rows: [callRow("ts", [{ id: "x" }, { id: "y" }]), callRow("py", [{ id: "a" }, { id: "b" }])], records: new Map(records.map((one) => [callKey(one.subject, one.callId), [one]])), cases: { schema: "lockstep.cases/v1", contract: "" as never, cases: [], skipped: [] } };
    const table = crossTable(data, [], ["ts", "py"], openContract(SPEC));
    expect(table.rows.filter((one) => one.kind === "value")).toHaveLength(2);
    expect(table.summary.find((one) => one.field === "value/[]/id")).toMatchObject({ calls: 1, blamed: { ts: 1 } });
  });

  it("TypeScript: request options keep their own slot after an omitted query, and a baseURL constructor is pointed at the session", async () => {
    const dir = join(box.dir, "ts-review");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "sdk.mjs"),
      [
        "class Things { async retrieve(id, query, options) { return { id, query: query ?? null, options: options ?? null }; } }",
        "export class AcmeClient { constructor({ baseURL = 'https://api.acme.test/v1', apiKey } = {}) { this.baseURL = baseURL; this.apiKey = apiKey; this.things = new Things(); } }",
        "",
      ].join("\n"),
    );
    const calls: Record<string, PublishedCall> = {
      retrieve: { path: ["things", "retrieve"], style: "positional", names: { path: {}, query: {}, header: {}, body: {} }, positions: { path: { id: 0 }, query: 1 }, optionsIndex: 2 },
    };
    writeFileSync(join(dir, "adapter.mjs"), tsAdapterSource("AcmeClient", calls, constructorKeys({ kind: "class", exportName: "AcmeClient", ctor: [{ kind: "options", keys: { baseUrl: "baseURL", token: "apiKey" } }] } as never)));
    const sdk = await import(pathToFileURL(join(dir, "sdk.mjs")).href);
    const adapter = await import(pathToFileURL(join(dir, "adapter.mjs")).href);
    const client = adapter.construct({ module: sdk, baseUrl: "http://127.0.0.1:9/v1", credentials: { token: "lsph_x" } });
    expect({ baseURL: client.baseURL, apiKey: client.apiKey }).toEqual({ baseURL: "http://127.0.0.1:9/v1", apiKey: "lsph_x" });
    const empty = { path: { id: "t1" }, query: {}, headers: { "x-trace": "1" }, cookies: {} };
    expect(await adapter.invoke({ client, opKey: "retrieve", args: empty, mode: "call", options: {} })).toEqual({ id: "t1", query: null, options: { headers: { "x-trace": "1" } } });
  });

  it("Python: an unpacked wheel's METADATA names the package and its requirements", () => {
    const dir = join(box.dir, "wheel");
    mkdirSync(join(dir, "acme-1.0.0.dist-info"), { recursive: true });
    mkdirSync(join(dir, "acme"), { recursive: true });
    writeFileSync(join(dir, "acme", "__init__.py"), "");
    writeFileSync(join(dir, "acme-1.0.0.dist-info", "METADATA"), "Metadata-Version: 2.1\nName: acme\nVersion: 1.0.0\nRequires-Python: >=3.10\nRequires-Dist: httpx>=0.23\nRequires-Dist: pytest; extra == \"test\"\n\nlong description\n");
    expect(parsePublishedRef(dir, REPO)).toEqual({ system: "path", name: dir });
    expect(publishedId({ system: "path", name: dir })).toBe("pypi:acme");
    expect(pythonRequirements(dir)).toEqual(["httpx>=0.23"]);
  });
});
