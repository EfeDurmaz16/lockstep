import { tsSdkSource, pySdkSource } from "./helpers/kit-source.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/check.js";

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
  it("keeps a required one-value enum out of the caller's inputs and sends it anyway", () => {
    const ir = parseOpenApi("query-protocol", QUERY_PROTOCOL);
    const ops = ir.resources.flatMap((resource) => resource.operations);
    expect(ops).toHaveLength(2);
    const attach = ops.find((op) => op.id === "attachInstances")!;
    // The constant is not an input: nothing the caller can pass or forget.
    expect(attach.queryParams.map((param) => param.name)).toEqual(["GroupName"]);
    expect(attach.headerParams.map((param) => param.name)).toEqual([]);
    expect(attach.dispatch).toEqual({ query: { Action: "AttachInstances" }, headers: { "X-Target": "Scaling.Attach" } });

    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const ts = tsSdkSource(files) ?? "";
    // Spread last, so a caller with a loose object cannot override the identity.
    expect(ts).toContain('...{"Action":"AttachInstances"}');
    expect(ts).toContain('...{"Action":"DetachInstances"}');
    // No caller header survives on this op, so the constants are the whole argument.
    expect(ts).toContain('{"X-Target":"Scaling.Attach"}');
    const py = pySdkSource(files) ?? "";
    expect(py).toContain('**{"Action": "AttachInstances"}');
    expect(py).toContain('{"X-Target": "Scaling.Detach"}');
    // The params type carries the caller's field and not the constant.
    expect(ts).toMatch(/GroupName: string/);
    expect(ts).not.toMatch(/Action: "AttachInstances"/);

    const dir = mkdtempSync(join(tmpdir(), "lockstep-wire-constants-"));
    writeGenerated(dir, files);
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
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
