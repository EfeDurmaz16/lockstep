import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { commandOnPath } from "../src/python-floor.js";
import { bodyJson, header } from "../src/wirekit/exchange.js";
import type { OpBinding } from "../src/wirekit/protocol.js";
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
  notFoundScript,
  twoPageScript,
  writeHarborKit,
} from "./helpers/wirekit-harbor.js";

// The Python host drives the generated Harbor package (src/harbor) through uv, sync and
// async in one process, over a real socket to the recording server.

const uv = commandOnPath("uv", process.env.PATH);
if (!uv) console.warn("wirekit-python: skipped, uv is not on PATH (Lockstep runs Python SDKs through uv)");

const noKw = { path: [], query: [], headers: [], cookies: [] };
const bindings: Record<string, OpBinding> = {
  [GET_CUSTOMER]: { kind: "python", path: ["customers", "get"], kwargs: { ...noKw, path: [{ wire: "id", name: "id" }] } },
  [CREATE_CUSTOMER]: {
    kind: "python",
    path: ["customers", "create"],
    kwargs: { ...noKw, body: { mode: "fields", fields: [{ wire: "email", name: "email" }, { wire: "name", name: "name" }, { wire: "phone", name: "phone" }] } },
  },
  [LIST_ORDERS]: {
    kind: "python",
    path: ["orders", "list"],
    // The native list() is the pager: iterating its result walks every page (surface-manifest.v2.json names no separate pager).
    kwargs: { ...noKw, query: ["cursor", "limit", "status", "sort"].map((name) => ({ wire: name, name })) },
  },
};

for (const target of ["python", "python-async"] as const) {
  describe.skipIf(!uv)(`wirekit ${target} host on the Harbor kit`, () => {
    let kit: ReturnType<typeof writeHarborKit>;
    let server: RecordingServer;
    let worker: WorkerClient;
    let spec: LoadSpec;

    beforeAll(async () => {
      kit = writeHarborKit();
      server = await startRecordingServer();
      spec = { target, entry: join(kit.dir, "src"), client: { module: "harbor" }, credentials: { api_key: "canary-1" }, bindings };
      worker = await startWorker(server, spec, { callTimeoutMs: 30_000 });
    }, 90_000);

    afterAll(async () => {
      await worker?.close();
      await server?.close();
      kit?.cleanup();
    });

    it("says hello as the Python host", () => {
      expect(worker.ready.language).toBe("python");
      expect(worker.ready.host).toBe("wirekit-python/1");
      expect(worker.ready.runtime).toMatch(/^cpython 3\./);
    });

    it("makes a value call and records the request it caused", async () => {
      const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
      expect(result.outcome).toEqual({ kind: "value", value: customer });
      expect(result.wire).toHaveLength(1);
      expect(result.wire[0]!.request.path).toBe("/v1/customers/cus_1");
      expect(header(result.wire[0]!.request, "authorization")).toBe("Bearer canary-1");
    });

    it("sends body fields as keywords and the idempotency key through the SDK's own keyword", async () => {
      const result = await worker.call(CREATE_CUSTOMER, { body: { email: "b@example.com", name: "B" } }, "call", { script: createCustomerScript, options: { idempotencyKey: "idem-py" } });
      expect(result.outcome.kind).toBe("value");
      expect(bodyJson(result.wire[0]!.request)).toEqual({ ok: true, value: { email: "b@example.com", name: "B" } });
      expect(header(result.wire[0]!.request, "idempotency-key")).toBe("idem-py");
    });

    it("refuses a body key the binding has no keyword for instead of dropping it", async () => {
      const result = await worker.call(CREATE_CUSTOMER, { body: { email: "b@example.com", name: "B", nickname: "x" } }, "call", { script: createCustomerScript });
      expect(result.outcome).toMatchObject({ kind: "error", error: { className: "HostArgError", isSdkError: false } });
      expect(result.wire).toHaveLength(0);
    });

    it("surfaces an SDK error as a TypedError with its own class name and status", async () => {
      const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_404" } }, "call", { script: notFoundScript });
      expect(result.outcome).toMatchObject({ kind: "error", error: { className: "NotFoundError", isSdkError: true, status: 404, requestId: "req_404" } });
      expect(result.wire).toHaveLength(1);
    });

    it("iterates a 2-page list with the SDK's own pager: 3 items, 2 exchanges, the cursor carried", async () => {
      const result = await worker.call(LIST_ORDERS, { query: { limit: 2 } }, "iterate", { script: twoPageScript, limit: 10 });
      expect(result.outcome.kind).toBe("value");
      if (result.outcome.kind !== "value") return;
      expect((result.outcome.items ?? []).map((item) => (item as { id: string }).id)).toEqual(["ord_1", "ord_2", "ord_3"]);
      expect(result.wire.map((row) => row.stepId)).toEqual(["page-1", "page-2"]);
      expect(new URLSearchParams(result.wire[1]!.request.query).get("cursor")).toBe("c2");
    });

    it("gives the raw response through with_raw_response", async () => {
      const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "raw", { script: getCustomerScript });
      expect(result.outcome.kind).toBe("value");
      if (result.outcome.kind !== "value") return;
      const raw = result.outcome.value as { status: number; headers: Array<[string, string]>; body: string; data: unknown };
      expect(raw.status).toBe(200);
      expect(raw.headers).toContainEqual(["content-type", "application/json"]);
      expect(JSON.parse(raw.body)).toEqual(customer);
      expect(raw.data).toEqual(customer);
    });

    it("serves the other variant from the same process when a call asks for it", async () => {
      const other = target === "python" ? "async" : "sync";
      const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript, variant: other });
      expect(result.outcome).toEqual({ kind: "value", value: customer });
    });

    it("re-reads the credential from a changed env on load", async () => {
      const fromEnv = (value: string | null): LoadSpec => ({ ...spec, credentials: {}, env: { HARBOR_API_KEY: value } });
      await worker.load(fromEnv("env-one"));
      const one = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
      await worker.load(fromEnv("env-two"));
      const two = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
      expect(header(one.wire[0]!.request, "authorization")).toBe("Bearer env-one");
      expect(header(two.wire[0]!.request, "authorization")).toBe("Bearer env-two");
      await worker.load(spec);
    });

    it("keeps print() off the protocol, reports a raw fd 1 write as host-crash, then recovers", async () => {
      const adapter = join(kit.dir, "noisy_adapter.py");
      writeFileSync(
        adapter,
        [
          "import os",
          "def invoke(client, op_key, args, mode, limit, options):",
          "    if op_key == 'LOUD /noise':",
          "        print('chatty sdk line')",
          "        return 'ok'",
          "    os.write(1, b'garbage that is not a protocol line\\n')",
          "    return 'unreachable'",
          "async def ainvoke(client, op_key, args, mode, limit, options):",
          "    return invoke(client, op_key, args, mode, limit, options)",
        ].join("\n"),
      );
      await worker.load({ ...spec, adapter, bindings: { ...bindings, "LOUD /noise": { kind: "adapter" }, "RAW /garbage": { kind: "adapter" } } });
      const loud = await worker.call("LOUD /noise", {});
      expect(loud.outcome).toEqual({ kind: "value", value: "ok" });
      // stderr and the protocol travel on two pipes, so the print may land after the reply: wait for it.
      await vi.waitFor(() => expect(worker.stderr()).toContain("chatty sdk line"), { timeout: 5_000, interval: 20 });
      const crash = await worker.call("RAW /garbage", {}).catch((error: unknown) => error);
      expect(crash).toBeInstanceOf(WirekitError);
      expect((crash as WirekitError).code).toBe("host-crash");
      await worker.load(spec);
      const after = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
      expect(after.outcome).toEqual({ kind: "value", value: customer });
    }, 60_000);
  });
}
