import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bodyJson, header } from "../src/wirekit/exchange.js";
import { goHostSource } from "../src/wirekit/hosts/go.js";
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

// The Go host builds one program against the generated Harbor module (go/) and keeps it
// running; every call goes over a real socket to the recording server.

const go = spawnSync("go", ["version"], { encoding: "utf8" }).status === 0;
if (!go) console.warn("wirekit-go: skipped, no go toolchain on PATH");

const bindings: Record<string, OpBinding> = {
  [GET_CUSTOMER]: { kind: "go", service: "Customers", method: "Get", pathArgs: [{ wire: "id", scalar: "string" }] },
  [CREATE_CUSTOMER]: { kind: "go", service: "Customers", method: "Create", pathArgs: [], body: { type: "NewCustomer", optional: false, encoding: "json" } },
  [LIST_ORDERS]: { kind: "go", service: "Orders", method: "List", pathArgs: [], params: { type: "ListOrdersParams", byValue: false }, pager: "ListAutoPaging" },
};

describe("go host source", () => {
  it("stubs an option the module does not declare instead of failing the build", () => {
    const source = goHostSource({ module: "example.com/x", options: ["WithBaseURL", "WithAPIKey"] });
    expect(source).toContain("func optWithBaseURL(v string) (sdk.Option, error) { return sdk.WithBaseURL(v), nil }");
    expect(source).toContain('return nil, errors.New("this SDK declares no WithResponseInto")');
    expect(source).toContain('sdk "example.com/x"');
  });
});

describe.skipIf(!go)("wirekit go host on the Harbor kit", () => {
  let kit: ReturnType<typeof writeHarborKit>;
  let server: RecordingServer;
  let worker: WorkerClient;
  let spec: LoadSpec;
  let cacheDir: string;

  beforeAll(async () => {
    kit = writeHarborKit();
    cacheDir = mkdtempSync(join(tmpdir(), "wirekit-go-cache-"));
    server = await startRecordingServer();
    spec = { target: "go", entry: join(kit.dir, "go"), credentials: { apiKey: "canary-1" }, bindings };
    worker = await startWorker(server, spec, { callTimeoutMs: 30_000, cacheDir });
  }, 240_000);

  afterAll(async () => {
    await worker?.close();
    await server?.close();
    kit?.cleanup();
    if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
  });

  it("says hello as the Go host", () => {
    expect(worker.ready.language).toBe("go");
    expect(worker.ready.host).toBe("wirekit-go/1");
    expect(worker.ready.runtime).toMatch(/^go\d/);
  });

  it("makes a value call and records the request it caused", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    expect(result.outcome.kind).toBe("value");
    if (result.outcome.kind !== "value") return;
    expect(result.outcome.value).toMatchObject({ id: customer.id, email: customer.email, name: customer.name, created_at: customer.created_at });
    expect(result.wire).toHaveLength(1);
    expect(result.wire[0]!.request.path).toBe("/v1/customers/cus_1");
    expect(header(result.wire[0]!.request, "authorization")).toBe("Bearer canary-1");
  });

  it("decodes the body into the SDK's own type and passes the idempotency key option", async () => {
    const result = await worker.call(CREATE_CUSTOMER, { body: { email: "b@example.com", name: "B" } }, "call", { script: createCustomerScript, options: { idempotencyKey: "idem-go", maxRetries: 0 } });
    expect(result.outcome.kind).toBe("value");
    expect(bodyJson(result.wire[0]!.request)).toMatchObject({ ok: true, value: { email: "b@example.com", name: "B" } });
    expect(header(result.wire[0]!.request, "idempotency-key")).toBe("idem-go");
  });

  it("surfaces an SDK error as a TypedError with its own type name and status", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_404" } }, "call", { script: notFoundScript });
    expect(result.outcome).toMatchObject({ kind: "error", error: { className: "APIError", isSdkError: true, status: 404, requestId: "req_404", retryable: false } });
    expect(result.wire).toHaveLength(1);
  });

  it("iterates a 2-page list with the SDK's own pager: 3 items, 2 exchanges, the cursor carried", async () => {
    const result = await worker.call(LIST_ORDERS, { query: { limit: 2 } }, "iterate", { script: twoPageScript, limit: 10 });
    expect(result.outcome.kind).toBe("value");
    if (result.outcome.kind !== "value") return;
    expect((result.outcome.items ?? []).map((item) => (item as { id: string }).id)).toEqual(["ord_1", "ord_2", "ord_3"]);
    expect(result.wire.map((row) => row.stepId)).toEqual(["page-1", "page-2"]);
    expect(new URLSearchParams(result.wire[1]!.request.query).get("cursor")).toBe("c2");
    expect(new URLSearchParams(result.wire[0]!.request.query).get("limit")).toBe("2");
  });

  it("reports a query value the params struct has no field for, and sends nothing", async () => {
    const result = await worker.call(LIST_ORDERS, { query: { colour: "red" } }, "call", { script: twoPageScript });
    expect(result.outcome).toMatchObject({ kind: "error", error: { className: "HostArgError", isSdkError: false } });
    expect(result.wire).toHaveLength(0);
  });

  it("gives the raw response through WithResponseInto", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "raw", { script: getCustomerScript });
    expect(result.outcome.kind === "value" && (result.outcome.value as { status: number }).status).toBe(200);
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

  it("lists a binding whose method does not exist or does not fit", async () => {
    const loaded = await worker.load({
      ...spec,
      bindings: {
        ...bindings,
        "GET /v1/nope": { kind: "go", service: "Customers", method: "Nope", pathArgs: [] },
        "GET /v1/customers": { kind: "go", service: "Customers", method: "List", pathArgs: [{ wire: "id", scalar: "string" }] },
      },
    });
    expect(loaded.missing).toEqual(["GET /v1/customers", "GET /v1/nope"]);
    await expect(worker.call("GET /v1/nope", {})).rejects.toMatchObject({ code: "unknown-op" });
    await worker.load(spec);
  });

  it("keeps fmt output off the protocol, reports a raw fd 1 write as host-crash, then recovers", async () => {
    // A copy of the module with two extra methods: one prints, one writes to fd 1 directly.
    const noisy = mkdtempSync(join(tmpdir(), "wirekit-go-noisy-"));
    try {
      cpSync(join(kit.dir, "go"), noisy, { recursive: true });
      writeFileSync(
        join(noisy, "zz_noise.go"),
        [
          "package harbor",
          "",
          'import (\n\t"context"\n\t"fmt"\n\t"os"\n)',
          "",
          "func (s *HealthService) Noise(ctx context.Context, opts ...Option) (*Health, error) {",
          '\tfmt.Println("chatty sdk line")',
          '\treturn &Health{Ok: true, Version: "n"}, nil',
          "}",
          "",
          "func (s *HealthService) Garbage(ctx context.Context, opts ...Option) (*Health, error) {",
          '\tos.NewFile(1, "fd1").Write([]byte("garbage that is not a protocol line\\n"))',
          "\treturn nil, nil",
          "}",
          "",
        ].join("\n"),
      );
      const noisySpec: LoadSpec = {
        ...spec,
        entry: noisy,
        bindings: {
          ...bindings,
          "GET /noise": { kind: "go", service: "Health", method: "Noise", pathArgs: [] },
          "GET /garbage": { kind: "go", service: "Health", method: "Garbage", pathArgs: [] },
        },
      };
      const loud = await startWorker(server, noisySpec, { callTimeoutMs: 30_000, cacheDir });
      try {
        const noise = await loud.call("GET /noise", {});
        expect(noise.outcome).toMatchObject({ kind: "value", value: { ok: true, version: "n" } });
        expect(loud.stderr()).toContain("chatty sdk line");
        const crash = await loud.call("GET /garbage", {}).catch((error: unknown) => error);
        expect(crash).toBeInstanceOf(WirekitError);
        expect((crash as WirekitError).code).toBe("host-crash");
        const after = await loud.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
        expect(after.outcome.kind).toBe("value");
      } finally {
        await loud.close();
      }
    } finally {
      rmSync(noisy, { recursive: true, force: true });
    }
  }, 240_000);
});
