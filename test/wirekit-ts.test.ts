import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bodyJson, header } from "../src/wirekit/exchange.js";
import type { OpBinding } from "../src/wirekit/protocol.js";
import type { Script } from "../src/wirekit/script.js";
import { WirekitError } from "../src/wirekit/protocol.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { startWorker, type LoadSpec, type WorkerClient } from "../src/wirekit/worker.js";
import {
  CREATE_CUSTOMER,
  GET_CUSTOMER,
  LIST_ORDERS,
  createCustomerScript,
  customer,
  getCustomerScript,
  hangScript,
  notFoundScript,
  twoPageScript,
  writeHarborKit,
} from "./helpers/wirekit-harbor.js";

// The TypeScript host drives the generated Harbor SDK (dist/sdk/index.mjs) over a real
// socket to the recording server. Needs `pnpm build` for the compiled host entry.

const bindings: Record<string, OpBinding> = {
  [GET_CUSTOMER]: { kind: "ts", path: ["customers", "get"], args: [{ slot: "path", name: "id" }] },
  [CREATE_CUSTOMER]: { kind: "ts", path: ["customers", "create"], args: [{ slot: "body" }] },
  [LIST_ORDERS]: { kind: "ts", path: ["orders", "list"], args: [{ slot: "query" }] },
};

let kit: ReturnType<typeof writeHarborKit>;
let server: RecordingServer;
let worker: WorkerClient;
let spec: LoadSpec;

beforeAll(async () => {
  kit = writeHarborKit();
  server = await startRecordingServer();
  spec = { target: "ts", entry: join(kit.dir, "dist/sdk/index.mjs"), credentials: { apiKey: "canary-1" }, bindings };
  worker = await startWorker(server, spec, { callTimeoutMs: 20_000 });
}, 60_000);

afterAll(async () => {
  await worker?.close();
  await server?.close();
  kit?.cleanup();
});

describe("wirekit ts host on the Harbor kit", () => {
  it("says hello with its runtime and modes", () => {
    expect(worker.ready.language).toBe("ts");
    expect(worker.ready.host).toBe("wirekit-ts/1");
    expect(worker.ready.modes).toEqual(["call", "iterate", "stream", "raw"]);
    // The runner hands a reply over only after the stderr the call wrote (test/wirekit-stderr-marks.test.ts).
    expect(worker.ready.stderrMarks).toBe(true);
  });

  it("makes a value call and records the request it caused", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    expect(result.callId).toMatch(/^c-\d{4}$/);
    expect(result.outcome).toEqual({ kind: "value", value: customer });
    expect(result.wire).toHaveLength(1);
    const [exchange] = result.wire;
    expect(exchange!.window).toBe(result.callId);
    expect(exchange!.request.method).toBe("GET");
    expect(exchange!.request.path).toBe("/v1/customers/cus_1");
    expect(header(exchange!.request, "authorization")).toBe("Bearer canary-1");
    expect(exchange!.response?.status).toBe(200);
  });

  it("sends a body and passes call options through the SDK's own request options", async () => {
    const result = await worker.call(CREATE_CUSTOMER, { body: { email: "b@example.com", name: "B" } }, "call", { script: createCustomerScript, options: { idempotencyKey: "idem-7", headers: { "x-extra": "1" } } });
    expect(result.outcome.kind).toBe("value");
    const [exchange] = result.wire;
    expect(bodyJson(exchange!.request)).toEqual({ ok: true, value: { email: "b@example.com", name: "B" } });
    expect(header(exchange!.request, "idempotency-key")).toBe("idem-7");
    expect(header(exchange!.request, "x-extra")).toBe("1");
  });

  it("surfaces an SDK error as a TypedError with its own class name and status", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_404" } }, "call", { script: notFoundScript });
    expect(result.outcome.kind).toBe("error");
    if (result.outcome.kind !== "error") return;
    expect(result.outcome.error).toMatchObject({ className: "NotFoundError", isSdkError: true, status: 404, requestId: "req_404", retryable: false });
    expect(Buffer.from(result.outcome.error.bodyBase64 ?? "", "base64").toString()).toContain("no such customer");
    expect(result.wire).toHaveLength(1);
  });

  it("iterates a 2-page list with the SDK's own pager: 3 items, 2 exchanges, the cursor carried", async () => {
    const result = await worker.call(LIST_ORDERS, { query: { limit: 2 } }, "iterate", { script: twoPageScript, limit: 10 });
    expect(result.outcome.kind).toBe("value");
    if (result.outcome.kind !== "value") return;
    expect((result.outcome.items ?? []).map((item) => (item as { id: string }).id)).toEqual(["ord_1", "ord_2", "ord_3"]);
    expect(result.wire.map((row) => row.stepId)).toEqual(["page-1", "page-2"]);
    expect(new URLSearchParams(result.wire[1]!.request.query).get("cursor")).toBe("c2");
    expect(new URLSearchParams(result.wire[1]!.request.query).get("limit")).toBe("2");
  });

  it("stops iterating at the limit", async () => {
    const result = await worker.call(LIST_ORDERS, {}, "iterate", { script: twoPageScript, limit: 1 });
    expect(result.outcome.kind === "value" && result.outcome.items).toHaveLength(1);
    expect(result.wire).toHaveLength(1);
  });

  it("gives the raw response when the SDK has one", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "raw", { script: getCustomerScript });
    expect(result.outcome.kind).toBe("value");
    if (result.outcome.kind !== "value") return;
    expect((result.outcome.value as { status: number }).status).toBe(200);
  });

  it("re-reads the credential from a changed env on load, and sends nothing without one", async () => {
    const fromEnv = (value: string | null): LoadSpec => ({ ...spec, credentials: {}, env: { HARBOR_API_KEY: value } });
    await worker.load(fromEnv("env-one"));
    const one = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    await worker.load(fromEnv("env-two"));
    const two = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    await worker.load(fromEnv(null));
    const none = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    expect(header(one.wire[0]!.request, "authorization")).toBe("Bearer env-one");
    expect(header(two.wire[0]!.request, "authorization")).toBe("Bearer env-two");
    // The native runtime refuses with the class its contract names for a missing credential (design-pr6 4.12);
    // AuthProviderError was the legacy SDK's class.
    const contract = JSON.parse(readFileSync(join(import.meta.dirname, "../runtime/contract.json"), "utf8")) as { errors: { names: Record<string, { ts: string }> } };
    expect(none.outcome.kind === "error" && none.outcome.error.className).toBe(contract.errors.names["missing-credential"]!.ts);
    expect(none.wire).toHaveLength(0);
    await worker.load(spec);
  });

  it("lists a binding that does not resolve and refuses to call it", async () => {
    const loaded = await worker.load({ ...spec, bindings: { ...bindings, "GET /v1/nope": { kind: "ts", path: ["customers", "nope"], args: [] } } });
    expect(loaded.missing).toEqual(["GET /v1/nope"]);
    expect(loaded.operations).toBe(3);
    await expect(worker.call("GET /v1/nope", {})).rejects.toMatchObject({ code: "unknown-op" });
    await worker.load(spec);
  });

  it("keeps console output off the protocol, reports a raw stdout write as host-crash, then recovers", async () => {
    const adapter = join(kit.dir, "noisy-adapter.mjs");
    writeFileSync(
      adapter,
      [
        'import { writeSync } from "node:fs";',
        "export async function invoke({ opKey }) {",
        '  if (opKey === "LOUD /noise") { console.log("chatty sdk line"); process.stdout.write("more chatter\\n"); return "ok"; }',
        '  writeSync(1, "garbage that is not a protocol line\\n");',
        '  return "unreachable";',
        "}",
      ].join("\n"),
    );
    await worker.load({ ...spec, adapter, bindings: { ...bindings, "LOUD /noise": { kind: "adapter" }, "RAW /garbage": { kind: "adapter" } } });
    const loud = await worker.call("LOUD /noise", {});
    expect(loud.outcome).toEqual({ kind: "value", value: "ok" });
    expect(worker.stderr()).toContain("chatty sdk line");
    const crash = await worker.call("RAW /garbage", {}).catch((error: unknown) => error);
    expect(crash).toBeInstanceOf(WirekitError);
    expect((crash as WirekitError).code).toBe("host-crash");
    expect((crash as WirekitError).message).toContain("garbage that is not a protocol line");
    await worker.load(spec);
    const after = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    expect(after.outcome).toEqual({ kind: "value", value: customer });
  });

  it("kills a host that outlives the call timeout, keeps the wire, and starts a new one", async () => {
    const quick = await startWorker(server, spec, { callTimeoutMs: 1_500 });
    try {
      const hung = await quick.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: hangScript });
      expect(hung.outcome).toEqual({ kind: "error", error: { className: "HostTimeout", isSdkError: false, message: "host timed out" } });
      expect(hung.wire).toHaveLength(1);
      expect(hung.wire[0]!.fault).toBe("hang");
      expect(hung.wire[0]!.clientAborted).toBe(true);
      const after = await quick.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
      expect(after.outcome).toEqual({ kind: "value", value: customer });
    } finally {
      await quick.close();
    }
  }, 30_000);

  it("fails to start with load-failed when the entry cannot be imported", async () => {
    await expect(startWorker(server, { ...spec, entry: join(kit.dir, "missing.mjs") })).rejects.toMatchObject({ code: "load-failed" });
  });
});

// A params slot (design-pr6 A1, A2): one object holding query, header and body fields under the SDK's own names.
// The SDK here is a hand-written module that sends what it is given over a real socket, so the test reads the
// renamed fields back off the wire.
describe("wirekit ts host params slot", () => {
  const PARAMS_OP = "POST /v1/notes";
  const notesScript: Script = { steps: [{ match: { method: "POST", path: "/v1/notes" }, respond: [{ status: 201, body: { json: { ok: true } } }] }] };

  function paramsSdk(dir: string): string {
    const file = join(dir, "params-sdk.mjs");
    writeFileSync(
      file,
      [
        "export class NotesClient {",
        "  constructor({ baseUrl }) {",
        "    this.notes = {",
        "      create: async (params) => {",
        "        const { pageSize, trace, title, note, ...rest } = params;",
        "        const query = pageSize === undefined ? \"\" : `?page_size=${pageSize}`;",
        "        const headers = { \"content-type\": \"application/json\", ...(trace === undefined ? {} : { \"x-trace\": trace }) };",
        "        const body = note === undefined ? { title, ...rest } : note;",
        "        const response = await fetch(`${baseUrl}/v1/notes${query}`, { method: \"POST\", headers, body: JSON.stringify(body) });",
        "        return response.json();",
        "      },",
        "    };",
        "  }",
        "}",
      ].join("\n"),
    );
    return file;
  }

  it("builds one object from query, headers and body fields, renaming wire names through fields", async () => {
    const entry = paramsSdk(kit.dir);
    const binding: OpBinding = {
      kind: "ts",
      path: ["notes", "create"],
      args: [{ slot: "params", fields: [{ wire: "page_size", name: "pageSize" }, { wire: "x-trace", name: "trace" }], body: { mode: "fields" } }],
    };
    const local = await startWorker(server, { target: "ts", entry, credentials: {}, bindings: { [PARAMS_OP]: binding } }, { callTimeoutMs: 20_000 });
    try {
      const result = await local.call(PARAMS_OP, { query: { page_size: 5 }, headers: { "x-trace": "t-1" }, body: { title: "hello", pinned: true } }, "call", { script: notesScript });
      expect(result.outcome).toEqual({ kind: "value", value: { ok: true } });
      const [exchange] = result.wire;
      expect(exchange!.request.query).toBe("page_size=5");
      expect(header(exchange!.request, "x-trace")).toBe("t-1");
      expect(bodyJson(exchange!.request)).toEqual({ ok: true, value: { title: "hello", pinned: true } });

      // body mode "value": the whole body goes under one name.
      await local.load({ target: "ts", entry, credentials: {}, bindings: { [PARAMS_OP]: { ...binding, args: [{ slot: "params", fields: [], body: { mode: "value", name: "note" } }] } } });
      const whole = await local.call(PARAMS_OP, { body: { title: "as value" } }, "call", { script: notesScript });
      expect(bodyJson(whole.wire[0]!.request)).toEqual({ ok: true, value: { title: "as value" } });

      // Two locations that land on one name are refused before the SDK is called: nothing reaches the wire.
      await local.load({ target: "ts", entry, credentials: {}, bindings: { [PARAMS_OP]: { ...binding, args: [{ slot: "params", fields: [{ wire: "x-trace", name: "title" }], body: { mode: "fields" } }] } } });
      const clash = await local.call(PARAMS_OP, { headers: { "x-trace": "t-2" }, body: { title: "both" } }, "call", { script: notesScript });
      expect(clash.outcome).toMatchObject({ kind: "error", error: { className: "ArgShapeError", isSdkError: false } });
      expect(clash.wire).toHaveLength(0);
    } finally {
      await local.close();
    }
  });
});
