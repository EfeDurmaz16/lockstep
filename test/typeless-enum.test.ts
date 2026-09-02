import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { runLocalCheck } from "../src/check.js";
import type { Schema } from "../src/ir.js";

function specWith(success: Record<string, unknown>): string {
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Typeless", version: "1" },
    servers: [{ url: "http://127.0.0.1" }],
    paths: {
      "/feedback": {
        post: {
          operationId: "sendFeedback",
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["body"], properties: { body: { type: "string" } } } } } },
          responses: { "200": { description: "ok", content: { "application/json": { schema: success } } } },
        },
      },
    },
  });
}

function successOf(spec: string): Schema {
  const ir = parseOpenApi("typeless", spec);
  return ir.resources.flatMap((resource) => resource.operations)[0]!.success;
}

function noEmptyEnum(schema: unknown, path = "$"): string[] {
  if (Array.isArray(schema)) return schema.flatMap((item, index) => noEmptyEnum(item, `${path}[${index}]`));
  if (!schema || typeof schema !== "object") return [];
  const record = schema as Record<string, unknown>;
  const here = Array.isArray(record.enum) && record.enum.length === 0 ? [path] : [];
  return [...here, ...Object.entries(record).flatMap(([key, value]) => noEmptyEnum(value, `${path}.${key}`))];
}

describe("untyped enums", () => {
  it("types a boolean or numeric enum by its members instead of dropping them", () => {
    const success = successOf(specWith({ type: "object", required: ["success", "code", "ratio"], properties: { success: { enum: [true] }, code: { enum: [1, 2] }, ratio: { enum: [0.5, 1.5] } } }));
    if (success.kind !== "object") throw new Error("expected object");
    expect(success.properties.success).toMatchObject({ kind: "boolean" });
    expect(success.properties.code).toMatchObject({ kind: "integer" });
    expect(success.properties.ratio).toMatchObject({ kind: "number" });
  });

  it("keeps a string enum and never emits an empty one", () => {
    const success = successOf(specWith({ type: "object", properties: { state: { enum: ["a", "b"] }, mixed: { enum: [null] }, empty: { type: "string", enum: [] } } }));
    if (success.kind !== "object") throw new Error("expected object");
    expect(success.properties.state).toMatchObject({ kind: "string", enum: ["a", "b"] });
    expect(noEmptyEnum(success)).toEqual([]);
  });

  it("lets the generated clients accept the reference server's boolean literal", async () => {
    // The Catena agent API answers POST /feedback with { success: true } typed as
    // `{ enum: [true] }`. Before the fix the kit refused its own server's reply.
    const ir = parseOpenApi("typeless", specWith({ type: "object", required: ["success"], properties: { success: { enum: [true] } } }));
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const report = await runLocalCheck(ir, { limit: 4, files });
    expect(report.claims.map((claim) => [claim.id, claim.ok, claim.ok ? "" : claim.detail])).toEqual([["1", true, ""], ["2", true, ""], ["3", true, ""], ["4", true, ""]]);
  }, 120000);
});
