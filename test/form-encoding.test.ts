import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { asyncClientClassName, clientClassName } from "../src/legacy-emit/plan.js";
import { compare, runHttp, runPython, runTs, type Step } from "./helpers/legacy/harness.js";
import { operationsOf } from "../src/ir.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";
import { withFetchTrace } from "../src/wire.js";
import { pythonEntryInDir } from "../src/py-sdk/entry.js";
import { cliProcessEnv } from "../src/cli-kit/model.js";

const FORM_SPEC = `openapi: 3.0.0
info: { title: Formy, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /widgets:
    post:
      operationId: createWidget
      requestBody:
        required: true
        content:
          application/x-www-form-urlencoded:
            schema:
              type: object
              required: [name]
              properties:
                name: { type: string }
                color: { type: string }
      responses:
        "200":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [name, color]
                properties:
                  name: { type: string }
                  color: { type: string }
`;

const UNSUPPORTED_SPEC = `openapi: 3.0.0
info: { title: Uploady, version: "1" }
paths:
  /uploads:
    post:
      operationId: createUpload
      requestBody:
        content:
          multipart/form-data:
            schema: { type: object, properties: { file: { type: string, format: binary } } }
      responses: { "200": { description: ok } }
  /nested:
    post:
      operationId: createNested
      requestBody:
        content:
          application/x-www-form-urlencoded:
            schema:
              type: object
              properties:
                card:
                  type: object
                  properties: { number: { type: string } }
      responses: { "200": { description: ok } }
`;

const MULTIPART_SPEC = `openapi: 3.0.0
info: { title: Uppy, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /files:
    post:
      operationId: createFile
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema:
              type: object
              required: [name]
              properties:
                name: { type: string }
                note: { type: string }
      responses:
        "200":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [name, note]
                properties:
                  name: { type: string }
                  note: { type: string }
`;

const RAW_SPEC = `openapi: 3.0.0
info: { title: Raw, version: "1" }
paths:
  /raw:
    post:
      operationId: putRaw
      requestBody:
        content:
          application/octet-stream:
            schema: { type: string, format: binary }
      responses: { "200": { description: ok } }
`;

describe("form-urlencoded request bodies", () => {
  it("records the body encoding on the operation", () => {
    const op = operationsOf(parseOpenApi("form", FORM_SPEC)).find((item) => item.id === "createWidget");
    expect(op?.bodyEncoding).toBe("form");
  });

  it("emits form and multipart bodies and still omits a truly unsupported content-type", () => {
    const ir = parseOpenApi("unsupported", UNSUPPORTED_SPEC);
    const ops = operationsOf(ir);
    expect(ops.map((op) => op.id).sort()).toEqual(["createNested", "createUpload"]);
    expect(ops.find((op) => op.id === "createNested")?.bodyEncoding).toBe("form");
    expect(ops.find((op) => op.id === "createUpload")?.bodyEncoding).toBe("multipart");
    expect(ir.omitted ?? []).toEqual([]);
    // A content-type the emitters cannot marshal is still dropped, never sent as JSON.
    const raw = parseOpenApi("raw", RAW_SPEC);
    expect(operationsOf(raw)).toHaveLength(0);
    expect(raw.omitted).toMatchObject([
      { method: "post", path: "/raw", reason: "request body content-type application/octet-stream is not supported" },
    ]);
  });

  it("agrees across HTTP, TypeScript, and both Python clients on the form wire", async () => {
    const ir = parseOpenApi("form", FORM_SPEC);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-form-"));
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    writeGenerated(dir, files);
    const server = await startReferenceServer(ir);
    const body = { name: "gizmo", color: "blue" };
    const steps: Step[] = [{ name: "create widget", operationId: "createWidget", args: {}, body }];
    const previousUrl = process.env.LOCKSTEP_BASE_URL;
    process.env.LOCKSTEP_BASE_URL = server.url;
    try {
      const http = await runHttp(ir, steps, server.url);
      expect(http[0]?.error).toBeUndefined();
      // The oracle sends the form wire, and the reference server echoes the parsed
      // fields back. A body dropped or mis-encoded would not round-trip "gizmo".
      expect(http[0]?.request?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
      expect((http[0]?.value as { name?: string }).name).toBe("gizmo");

      const ts = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, server.url);
      const py = await runPython(pythonEntryInDir(dir), clientClassName(ir), ir, steps, server.url);
      const pyAsync = await runPython(pythonEntryInDir(dir), asyncClientClassName(ir), ir, steps, server.url);
      expect(ts[0]?.error).toBeUndefined();
      expect(py[0]?.error).toBeUndefined();
      expect(pyAsync[0]?.error).toBeUndefined();
      // The generated clients must actually send the form Content-Type, not JSON.
      expect(ts[0]?.request?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
      expect(py[0]?.request?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
      expect(compare(http, [...ts, ...py, ...pyAsync], ir.schemas).mismatches).toEqual([]);

      // The CLI drives the same SDK method, so it inherits the form wire.
      const cli = await promisify(execFile)(
        process.execPath,
        [join(dir, "cli.ts"), "widgets", "create", "--data", JSON.stringify(body), "--json"],
        { env: { ...process.env, ...cliProcessEnv(files, server.url) } },
      );
      expect(cli.stderr).toBe("");
      expect(JSON.parse(cli.stdout)).toEqual(http[0]?.value);
    } finally {
      if (previousUrl === undefined) delete process.env.LOCKSTEP_BASE_URL;
      else process.env.LOCKSTEP_BASE_URL = previousUrl;
      await server.close();
    }
  });

  it("records an encoded form body back as pairs", async () => {
    const ir = parseOpenApi("form", FORM_SPEC);
    const server = await startReferenceServer(ir);
    const post = (body: string) =>
      withFetchTrace(async () =>
        fetch(`${server.url}/widgets`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        }),
      );
    try {
      const filled = await post(new URLSearchParams({ name: "gizmo", color: "blue" }).toString());
      expect(filled.traces[0]?.requestBody).toEqual({ name: "gizmo", color: "blue" });
      // An empty form body is an empty object, not the empty string a JSON parse falls back to.
      const empty = await post("");
      expect(empty.traces[0]?.requestBody).toEqual({});
    } finally {
      await server.close();
    }
  });
});

describe("multipart request bodies", () => {
  it("agrees across HTTP, TypeScript, and Python though every sender picks its own boundary", async () => {
    const ir = parseOpenApi("multipart", MULTIPART_SPEC);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-multipart-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const server = await startReferenceServer(ir);
    const body = { name: "clip", note: "hi" };
    const steps: Step[] = [{ name: "create file", operationId: "createFile", args: {}, body }];
    try {
      const http = await runHttp(ir, steps, server.url);
      expect(http[0]?.error).toBeUndefined();
      // The oracle leaves the header to fetch, then records what fetch produced.
      expect(http[0]?.request?.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
      const ts = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, server.url);
      const py = await runPython(pythonEntryInDir(dir), clientClassName(ir), ir, steps, server.url);
      expect(py[0]?.request?.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
      expect(compare(http, [...ts, ...py], ir.schemas).mismatches).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
