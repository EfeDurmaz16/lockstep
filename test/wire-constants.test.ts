import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/typecheck.js";

/** Two operations on one wire path, told apart only by a required one-value enum. */
const QUERY_PROTOCOL = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Query Protocol", version: "1" },
  servers: [{ url: "http://127.0.0.1" }],
  paths: {
    "/#Action=AttachInstances": {
      get: {
        operationId: "attachInstances",
        parameters: [
          { name: "GroupName", in: "query", required: true, schema: { type: "string" } },
          { name: "Action", in: "query", required: true, schema: { type: "string", enum: ["AttachInstances"] } },
          { name: "X-Target", in: "header", required: true, schema: { type: "string", enum: ["Scaling.Attach"] } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } },
          },
        },
      },
    },
    "/#Action=DetachInstances": {
      get: {
        operationId: "detachInstances",
        parameters: [
          { name: "GroupName", in: "query", required: true, schema: { type: "string" } },
          { name: "Action", in: "query", required: true, schema: { type: "string", enum: ["DetachInstances"] } },
          { name: "X-Target", in: "header", required: true, schema: { type: "string", enum: ["Scaling.Detach"] } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } },
          },
        },
      },
    },
  },
});

/** The same collapse with nothing to tell the two apart. */
const AMBIGUOUS = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Ambiguous", version: "1" },
  servers: [{ url: "http://127.0.0.1" }],
  paths: {
    "/things#one": { get: { operationId: "readOne", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } } } } } },
    "/things#two": { get: { operationId: "readTwo", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } } } } } },
  },
});

describe("wire constants", () => {
  it("keeps a required one-value enum out of the caller's inputs and sends it anyway", async () => {
    const ir = parseOpenApi("query-protocol", QUERY_PROTOCOL);
    const ops = ir.resources.flatMap((resource) => resource.operations);
    expect(ops).toHaveLength(2);
    const attach = ops.find((op) => op.id === "attachInstances")!;
    // The constant is not an input: nothing the caller can pass or forget.
    expect(attach.queryParams.map((param) => param.name)).toEqual(["GroupName"]);
    expect(attach.headerParams.map((param) => param.name)).toEqual([]);
    expect(attach.dispatch).toEqual({ query: { Action: "AttachInstances" }, headers: { "X-Target": "Scaling.Attach" } });

    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    // The caller's inputs on every surface are GroupName alone: the constants are not fields of either operation.
    const contract = JSON.parse(files["surface-contract.json"] ?? "{}") as { operations: { operationId: string; names: { ts: { path: string[] } }; fields: { id: string }[] }[] };
    const byId = new Map(contract.operations.map((op) => [op.operationId, op]));
    expect(byId.get("attachInstances")?.fields.map((field) => field.id)).toEqual(["query:GroupName"]);
    expect(byId.get("detachInstances")?.fields.map((field) => field.id)).toEqual(["query:GroupName"]);

    const dir = mkdtempSync(join(tmpdir(), "lockstep-wire-constants-"));
    writeGenerated(dir, files);
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);

    // On the wire (vector request/dispatch-constants-sent covers the runtimes): the kit sends each operation's own
    // constants, and a loose caller object that names Action cannot override the operation's identity.
    const seen: { url: string; target: string | undefined }[] = [];
    const server = createServer((request, response) => {
      seen.push({ url: request.url ?? "", target: request.headers["x-target"] as string | undefined });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "op_1" }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const { port } = server.address() as AddressInfo;
      const mod = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href) as Record<string, new (options: { baseUrl: string; maxRetries: number }) => Record<string, Record<string, (params: Record<string, unknown>) => Promise<unknown>>>>;
      const client = new mod.QueryProtocolClient!({ baseUrl: `http://127.0.0.1:${port}`, maxRetries: 0 });
      for (const [operationId, sneaky] of [["attachInstances", "DetachInstances"], ["detachInstances", "AttachInstances"]] as const) {
        const [resource, method] = byId.get(operationId)!.names.ts.path;
        await expect(client[resource!]![method!]!({ GroupName: "g1", Action: sneaky })).resolves.toEqual({ id: "op_1" });
      }
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
    const sent = seen.map((row) => ({ query: Object.fromEntries(new URL(row.url, "http://x").searchParams), target: row.target }));
    expect(sent).toEqual([
      { query: { GroupName: "g1", Action: "AttachInstances" }, target: "Scaling.Attach" },
      { query: { GroupName: "g1", Action: "DetachInstances" }, target: "Scaling.Detach" },
    ]);
  });

  it("refuses two operations that send the same request", () => {
    const ir = parseOpenApi("ambiguous", AMBIGUOUS);
    expect(ir.resources.flatMap((resource) => resource.operations)).toEqual([]);
    expect(ir.omitted?.map((row) => row.reason)).toEqual([
      "operation is not addressable: it sends the same request as readTwo, and no parameter distinguishes them",
      "operation is not addressable: it sends the same request as readOne, and no parameter distinguishes them",
    ]);
  });

  it("does not refuse operations that differ by path or method", () => {
    const doc = JSON.parse(AMBIGUOUS) as { paths: Record<string, unknown> };
    doc.paths["/others#two"] = doc.paths["/things#two"];
    delete doc.paths["/things#two"];
    const ir = parseOpenApi("distinct", JSON.stringify(doc));
    expect(ir.resources.flatMap((resource) => resource.operations)).toHaveLength(2);
    expect(ir.omitted ?? []).toEqual([]);
  });
});
