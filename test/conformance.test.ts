import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { startWidgetServer } from "../examples/widget/server.js";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";
import { compare, runHttp, runPython, runTs, type Step } from "./helpers/legacy/harness.js";
import { operationForRef, operationRef } from "../src/ir.js";
import { pythonEntryInDir } from "../src/py-sdk/entry.js";

const spec = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");

describe("conformance harness", () => {
  it("rejects a reference that is both an operation id and another route", () => {
    const ir = parseOpenApi(
      "reference-collision",
      `openapi: 3.0.3
info: { title: Reference Collision, version: "1" }
paths:
  /jobs:
    post:
      operationId: GET /users/{id}
      responses: { "200": { description: ok } }
  /users/{id}:
    get:
      operationId: getUser
      parameters:
        - { in: path, name: id, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
`,
    );
    expect(() => operationForRef(ir, "GET /users/{id}")).toThrow(/ambiguous operation/);
  });

  it("round-trips canonical refs through an id-route collision cycle", () => {
    const ir = parseOpenApi(
      "reference-cycle",
      `openapi: 3.0.3
info: { title: Reference Cycle, version: "1" }
paths:
  /a:
    get:
      operationId: GET /b
      responses: { "200": { description: a } }
  /b:
    get:
      operationId: GET /a
      responses: { "200": { description: b } }
  /c:
    get:
      operationId: route:GET /a
      responses: { "200": { description: c } }
  /d:
    get:
      operationId: route:GET /a
      responses: { "200": { description: d } }
`,
    );
    for (const op of ir.resources.flatMap((resource) => resource.operations)) {
      expect(operationForRef(ir, operationRef(ir, op))).toBe(op);
    }
  });

  it("resolves canonical refs in linear time after indexing an API", () => {
    const paths = Object.fromEntries(
      Array.from({ length: 400 }, (_, index) => [
        `/items/${index}`,
        {
          get: {
            operationId: `getItem${index}`,
            responses: { "200": { description: "ok" } },
          },
        },
      ]),
    );
    const ir = parseOpenApi(
      "many-operations",
      JSON.stringify({ openapi: "3.0.3", info: { title: "Many Operations", version: "1" }, paths }),
    );
    const operations = ir.resources.flatMap((resource) => resource.operations);
    const started = performance.now();
    for (const op of operations) expect(operationForRef(ir, operationRef(ir, op))).toBe(op);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("passes when both clients agree with HTTP, then catches a Python email lie", async () => {
    const server = await startWidgetServer(0);
    const ir = parseOpenApi("widget", spec);
    const goodDir = mkdtempSync(join(tmpdir(), "lockstep-good-"));
    const lieDir = mkdtempSync(join(tmpdir(), "lockstep-lie-"));
    writeGenerated(goodDir, generateSurfaces(ir).files);
    writeGenerated(lieDir, generateSurfaces(ir, { pythonLie: true }).files);

    const created = (await fetch(`${server.url}/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
    }).then((r) => r.json())) as { id: string };

    const get = ir.resources[0]?.operations.find((op) => op.kind === "get");
    if (!get) throw new Error("missing get");
    const steps: Step[] = [{ name: "get user", operationId: get.id, args: { id: created.id } }];
    const cls = clientClassName(ir);

    const http = await runHttp(ir, steps, server.url);
    const ts = await runTs(join(goodDir, "sdk.ts"), cls, ir, steps, server.url);
    const pyGood = await runPython(pythonEntryInDir(goodDir), cls, ir, steps, server.url);
    const pyBad = await runPython(pythonEntryInDir(lieDir), cls, ir, steps, server.url);

    const clean = compare(http, [...ts, ...pyGood], ir.schemas);
    const dirty = compare(http, [...ts, ...pyBad], ir.schemas);
    await server.close();

    expect(clean.ok).toBe(true);
    expect(dirty.ok).toBe(false);
    expect(dirty.mismatches[0]?.surface).toBe("py");
    expect(dirty.mismatches[0]?.cause).toMatch(/email: expected string, observed null/);
  });

  it("fails when the client recorded a different request body", () => {
    const http = [{
      surface: "http" as const,
      step: "create",
      ok: true,
      value: { id: "1" },
      request: { method: "POST", url: "http://127.0.0.1/x", headers: {}, body: { email: "a@x.com" } },
    }];
    const client = [{
      surface: "ts" as const,
      step: "create",
      ok: true,
      value: { id: "1" },
      request: { method: "POST", url: "http://127.0.0.1/x", headers: {}, body: { email: "a@x.com", extra: true } },
    }];
    const report = compare(http, client, {});
    expect(report.ok).toBe(false);
    expect(report.mismatches[0]?.cause).toMatch(/request body/);
  });

  it("treats a matching expected error status as agreement", () => {
    const http = [{
      surface: "http" as const,
      step: "missing",
      ok: false,
      status: 404,
      expectStatus: 404,
    }];
    const client = [{
      surface: "ts" as const,
      step: "missing",
      ok: false,
      status: 404,
      expectStatus: 404,
      error: "404",
    }];
    const lie = [{
      surface: "ts" as const,
      step: "missing",
      ok: true,
      status: 200,
      expectStatus: 404,
      value: { id: "cus_missing" },
    }];
    expect(compare(http, client, {}).ok).toBe(true);
    expect(compare(http, lie, {}).ok).toBe(false);
    expect(compare(http, lie, {}).mismatches[0]?.cause).toMatch(/status: expected 404/);
  });

  it("fails when the client encoded a slash the HTTP call kept", () => {
    const http = [{
      surface: "http" as const,
      step: "run model",
      ok: true,
      status: 200,
      value: { ok: true },
      request: { method: "POST", url: "https://api.example.com/accounts/abc/ai/run/@cf/meta/llama", headers: {} },
    }];
    const client = [{
      surface: "ts" as const,
      step: "run model",
      ok: true,
      status: 200,
      value: { ok: true },
      request: { method: "POST", url: "https://api.example.com/accounts/abc/ai/run/@cf%2Fmeta%2Fllama", headers: {} },
    }];
    const report = compare(http, client, {});
    expect(report.ok).toBe(false);
    expect(report.mismatches[0]?.cause).toMatch(/path encoding/);
  });

  it("names envelope unwrap when the published client returns an inner object", () => {
    const http = [{
      surface: "http" as const,
      step: "get product",
      ok: true,
      status: 200,
      value: { code: "1", status: 1, status_verbose: "ok", product: { code: "1", name: "Nutella" } },
    }];
    const client = [{
      surface: "py" as const,
      step: "get product",
      ok: true,
      status: 200,
      value: { code: "1", name: "Nutella" },
      label: "openfoodfacts 5.3.0",
    }];
    const report = compare(http, client, {});
    expect(report.ok).toBe(false);
    expect(report.mismatches[0]?.cause).toMatch(/envelope unwrap: published body equals HTTP\.product/);
    expect(report.mismatches[0]?.severity).toBe("informational");
  });

  it("fails when the client form-encodes a JSON body even if statuses match", () => {
    const http = [{
      surface: "http" as const,
      step: "update sender",
      ok: true,
      status: 200,
      value: { ok: true },
      request: { method: "POST", url: "https://api.example.com/v2/senders", headers: { "content-type": "application/json" }, body: { sender_id: "X" } },
    }];
    const client = [{
      surface: "py" as const,
      step: "update sender",
      ok: true,
      status: 200,
      value: { ok: true },
      request: { method: "POST", url: "https://api.example.com/v2/senders", headers: { "content-type": "application/json" }, body: "sender_id=X" },
    }];
    const report = compare(http, client, {});
    expect(report.ok).toBe(false);
    expect(report.mismatches[0]?.cause).toMatch(/body encoding: expected json, observed form/);
  });

  it("falls back to the only exported class when the configured name is wrong", async () => {
    const server = await startWidgetServer(0);
    const ir = parseOpenApi("widget", spec);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-fallback-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const created = (await fetch(`${server.url}/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@example.com", name: "Ada" }),
    }).then((r) => r.json())) as { id: string };
    const get = ir.resources[0]?.operations.find((op) => op.kind === "get");
    if (!get) throw new Error("missing get");
    const steps: Step[] = [{ name: "get user", operationId: get.id, args: { id: created.id } }];
    const http = await runHttp(ir, steps, server.url);
    const ts = await runTs(join(dir, "sdk.ts"), "CustomerClient", ir, steps, server.url);
    const py = await runPython(pythonEntryInDir(dir), "CustomerClient", ir, steps, server.url);
    await server.close();
    expect(compare(http, [...ts, ...py], ir.schemas).ok).toBe(true);
  });

  it("serializes cyclic object returns from a published Python client", async () => {
    const server = await startWidgetServer(0);
    const ir = parseOpenApi("widget", spec);
    const get = ir.resources[0]?.operations.find((op) => op.kind === "get");
    if (!get) throw new Error("missing get");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-cyclic-"));
    const adapter = [
      "class CyclicPublished:",
      "    def __init__(self, base_url, token=None):",
      "        self.base_url = base_url",
      "    def __getattr__(self, name):",
      "        def call(*args, **kwargs):",
      "            box = {\"email\": \"ada@example.com\"}",
      "            box[\"self\"] = box",
      "            return box",
      "        return call",
      "",
    ].join("\n");
    writeFileSync(join(dir, "cyclic.py"), adapter);
    const steps: Step[] = [{ name: "get user", operationId: get.id, args: { id: "u1" } }];
    const py = await runPython(join(dir, "cyclic.py"), "CyclicPublished", ir, steps, server.url);
    await server.close();
    expect(py[0]?.error).toBeUndefined();
    expect(JSON.stringify(py[0]?.value)).toContain("<circular>");
  });
});
