import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

// The generated Harbor CLI (bin/harbor.mjs) and MCP server (bin/harbor-mcp.mjs), each
// driven behind the same protocol over a real socket to the recording server.

let kit: ReturnType<typeof writeHarborKit>;
let server: RecordingServer;

beforeAll(async () => {
  kit = writeHarborKit();
  server = await startRecordingServer();
});

afterAll(async () => {
  await server?.close();
  kit?.cleanup();
});

/** A host that answers hello and load, then prints a non-protocol line on its first call. */
function garbageHost(language: "cli" | "mcp"): LoadSpec["hostCommand"] {
  const file = join(kit.dir, `garbage-${language}-host.mjs`);
  writeFileSync(
    file,
    [
      'import { createInterface } from "node:readline";',
      "createInterface({ input: process.stdin }).on(\"line\", (line) => {",
      "  const m = JSON.parse(line);",
      '  const out = (o) => process.stdout.write(JSON.stringify({ v: 1, id: m.id, ...o }) + "\\n");',
      `  if (m.type === "hello") out({ type: "ready", language: ${JSON.stringify(language)}, runtime: "fake", host: "fake/1", modes: ["call"] });`,
      '  else if (m.type === "load") out({ type: "loaded", operations: 1, missing: [] });',
      '  else if (m.type === "call") process.stdout.write("garbage that is not a protocol line\\n");',
      '  else if (m.type === "close") { out({ type: "closed" }); process.exit(0); }',
      "});",
    ].join("\n"),
  );
  return { command: process.execPath, args: [file] };
}

describe("wirekit cli host on the Harbor kit", () => {
  const bindings: Record<string, OpBinding> = {
    [GET_CUSTOMER]: { kind: "cli", argv: ["customers", "get"], positionals: ["id"], flags: {} },
    [CREATE_CUSTOMER]: { kind: "cli", argv: ["customers", "create"], positionals: [], flags: {}, bodyFlag: "--data" },
    [LIST_ORDERS]: { kind: "cli", argv: ["orders", "list"], positionals: [], flags: { cursor: "--cursor", limit: "--page-size", status: "--status", sort: "--sort" } },
  };
  let worker: WorkerClient;
  let spec: LoadSpec;

  beforeAll(async () => {
    spec = {
      target: "cli",
      entry: join(kit.dir, "bin/harbor.mjs"),
      credentials: { apiKey: "canary-1" },
      client: { options: { baseUrlEnv: "HARBOR_BASE_URL", credentialEnv: "HARBOR_API_KEY" } },
      bindings,
    };
    worker = await startWorker(server, spec, { callTimeoutMs: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await worker?.close();
  });

  it("makes a value call: positional in, the JSON the CLI printed out, the request on the wire", async () => {
    expect(worker.ready.host).toBe("wirekit-cli/1");
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    expect(result.outcome).toEqual({ kind: "value", value: customer });
    expect(result.wire).toHaveLength(1);
    expect(result.wire[0]!.request.path).toBe("/v1/customers/cus_1");
    expect(header(result.wire[0]!.request, "authorization")).toBe("Bearer canary-1");
  });

  it("sends the body through the body flag and the idempotency key through the CLI's own flag", async () => {
    const result = await worker.call(CREATE_CUSTOMER, { body: { email: "b@example.com", name: "B" } }, "call", { script: createCustomerScript, options: { idempotencyKey: "idem-cli" } });
    expect(result.outcome.kind).toBe("value");
    expect(bodyJson(result.wire[0]!.request)).toEqual({ ok: true, value: { email: "b@example.com", name: "B" } });
    expect(header(result.wire[0]!.request, "idempotency-key")).toBe("idem-cli");
  });

  it("reports a failed command as exit:<code> with the status and request id from its JSON error line", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_404" } }, "call", { script: notFoundScript });
    expect(result.outcome).toMatchObject({ kind: "error", error: { className: "exit:1", isSdkError: true, status: 404, requestId: "req_404" } });
    expect(result.wire).toHaveLength(1);
  });

  it("iterates a 2-page list with the CLI's own --limit walk: 3 items, 2 exchanges", async () => {
    const result = await worker.call(LIST_ORDERS, { query: { limit: 2 } }, "iterate", { script: twoPageScript, limit: 10 });
    expect(result.outcome.kind).toBe("value");
    if (result.outcome.kind !== "value") return;
    expect((result.outcome.items ?? []).map((item) => (item as { id: string }).id)).toEqual(["ord_1", "ord_2", "ord_3"]);
    expect(result.wire.map((row) => row.stepId)).toEqual(["page-1", "page-2"]);
    expect(new URLSearchParams(result.wire[0]!.request.query).get("limit")).toBe("2");
    expect(new URLSearchParams(result.wire[1]!.request.query).get("cursor")).toBe("c2");
  });

  it("refuses a value the binding has no flag for, and raw mode, without running the CLI", async () => {
    const unbound = await worker.call(LIST_ORDERS, { query: { colour: "red" } }, "call", { script: twoPageScript });
    expect(unbound.outcome).toMatchObject({ kind: "error", error: { className: "HostArgError", isSdkError: false } });
    expect(unbound.wire).toHaveLength(0);
    await expect(worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "raw")).rejects.toMatchObject({ code: "unsupported-mode" });
  });

  it("re-reads the credential from a changed env on load", async () => {
    const fromEnv = (value: string | null): LoadSpec => ({ ...spec, credentials: {}, env: { HARBOR_API_KEY: value } });
    await worker.load(fromEnv("env-one"));
    const one = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    await worker.load(fromEnv("env-two"));
    const two = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    await worker.load(fromEnv(null));
    const none = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    expect(header(one.wire[0]!.request, "authorization")).toBe("Bearer env-one");
    expect(header(two.wire[0]!.request, "authorization")).toBe("Bearer env-two");
    expect(none.outcome).toMatchObject({ kind: "error", error: { className: "exit:4" } });
    expect(none.wire).toHaveLength(0);
    await worker.load(spec);
  });

  it("reports a host that prints a non-protocol line as host-crash", async () => {
    const fake = await startWorker(server, { ...spec, hostCommand: garbageHost("cli") });
    try {
      const crash = await fake.call(GET_CUSTOMER, { path: { id: "cus_1" } }).catch((error: unknown) => error);
      expect(crash).toBeInstanceOf(WirekitError);
      expect((crash as WirekitError).code).toBe("host-crash");
      expect((crash as WirekitError).message).toContain("garbage that is not a protocol line");
    } finally {
      await fake.close();
    }
  });
});

describe("wirekit mcp host on the Harbor kit", () => {
  const bindings: Record<string, OpBinding> = {
    [GET_CUSTOMER]: { kind: "mcp", mode: "tool", tool: "harbor_customers_get" },
    [CREATE_CUSTOMER]: { kind: "mcp", mode: "tool", tool: "harbor_customers_create" },
    [LIST_ORDERS]: { kind: "mcp", mode: "tool", tool: "harbor_orders_list" },
  };
  let worker: WorkerClient;
  let spec: LoadSpec;

  beforeAll(async () => {
    spec = {
      target: "mcp",
      entry: join(kit.dir, "bin/harbor-mcp.mjs"),
      credentials: { apiKey: "canary-1" },
      client: { options: { baseUrlEnv: "HARBOR_BASE_URL", credentialEnv: "HARBOR_API_KEY" } },
      bindings,
    };
    worker = await startWorker(server, spec, { callTimeoutMs: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await worker?.close();
  });

  it("makes a tool call over one open stdio session and records the request it caused", async () => {
    expect(worker.ready.modes).toEqual(["call"]);
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    expect(result.outcome).toEqual({ kind: "value", value: customer });
    expect(result.wire).toHaveLength(1);
    expect(header(result.wire[0]!.request, "authorization")).toBe("Bearer canary-1");
    const create = await worker.call(CREATE_CUSTOMER, { body: { email: "b@example.com", name: "B" } }, "call", { script: createCustomerScript });
    expect(create.outcome.kind).toBe("value");
    expect(bodyJson(create.wire[0]!.request)).toEqual({ ok: true, value: { email: "b@example.com", name: "B" } });
  });

  it("surfaces a tool error with the status, code and request id the server reported", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_404" } }, "call", { script: notFoundScript });
    expect(result.outcome).toMatchObject({ kind: "error", error: { className: "ToolError", isSdkError: true, status: 404, requestId: "req_404", code: "not_found" } });
  });

  it("returns one page for a list and refuses iterate as unsupported-mode", async () => {
    const page = await worker.call(LIST_ORDERS, { query: { limit: 2 } }, "call", { script: twoPageScript });
    expect(page.outcome.kind === "value" && (page.outcome.value as { data: unknown[] }).data).toHaveLength(2);
    expect(page.wire).toHaveLength(1);
    expect(new URLSearchParams(page.wire[0]!.request.query).get("limit")).toBe("2");
    await expect(worker.call(LIST_ORDERS, {}, "iterate", { script: twoPageScript })).rejects.toMatchObject({ code: "unsupported-mode" });
  });

  it("restarts the server on load so a changed env reaches it", async () => {
    const fromEnv = (value: string | null): LoadSpec => ({ ...spec, credentials: {}, env: { HARBOR_API_KEY: value } });
    await worker.load(fromEnv("env-one"));
    const one = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    await worker.load(fromEnv("env-two"));
    const two = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    expect(header(one.wire[0]!.request, "authorization")).toBe("Bearer env-one");
    expect(header(two.wire[0]!.request, "authorization")).toBe("Bearer env-two");
    await worker.load(spec);
  });

  it("lists a tool the server does not offer as missing", async () => {
    const loaded = await worker.load({ ...spec, bindings: { ...bindings, "DELETE /v1/customers/{id}": { kind: "mcp", mode: "tool", tool: "harbor_customers_delete" } } });
    expect(loaded.missing).toEqual(["DELETE /v1/customers/{id}"]);
    await worker.load(spec);
  });

  it("drives code mode through the execute tool of the kit's code-mode module", async () => {
    // The kit ships code mode as a library (dist/mcp.mjs: listTools, callTool). This shim only frames
    // it as a stdio JSON-RPC server; the execute tool and the SDK it runs are the kit's own.
    const shim = join(kit.dir, "code-mode-server.mjs");
    writeFileSync(
      shim,
      [
        'import { createInterface } from "node:readline";',
        'import { listTools, callTool } from "./dist/mcp.mjs";',
        'createInterface({ input: process.stdin }).on("line", async (line) => {',
        "  const m = JSON.parse(line);",
        "  if (m.id === undefined) return;",
        '  const send = (body) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...body }) + "\\n");',
        '  if (m.method === "tools/list") send({ result: { tools: listTools() } });',
        '  else if (m.method === "tools/call") send({ result: await callTool(m.params.name, m.params.arguments) });',
        '  else send({ error: { code: -32601, message: "no method " + m.method } });',
        "});",
      ].join("\n"),
    );
    const code = await startWorker(server, {
      target: "mcp",
      entry: shim,
      credentials: { apiKey: "canary-1" },
      client: { options: { baseUrlEnv: "LOCKSTEP_BASE_URL", credentialEnv: "LOCKSTEP_AUTH_BEARER" } },
      bindings: { [GET_CUSTOMER]: { kind: "mcp", mode: "code", call: ["customers", "get"] } },
    });
    try {
      const value = await code.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
      expect(value.outcome).toEqual({ kind: "value", value: customer });
      expect(header(value.wire[0]!.request, "authorization")).toBe("Bearer canary-1");
      const missing = await code.call(GET_CUSTOMER, { path: { id: "cus_404" } }, "call", { script: notFoundScript });
      expect(missing.outcome).toMatchObject({ kind: "error", error: { className: "ToolError", status: 404 } });
    } finally {
      await code.close();
    }
  });

  it("reports a host that prints a non-protocol line as host-crash", async () => {
    const fake = await startWorker(server, { ...spec, hostCommand: garbageHost("mcp") });
    try {
      const crash = await fake.call(GET_CUSTOMER, { path: { id: "cus_1" } }).catch((error: unknown) => error);
      expect(crash).toBeInstanceOf(WirekitError);
      expect((crash as WirekitError).code).toBe("host-crash");
    } finally {
      await fake.close();
    }
  });
});
