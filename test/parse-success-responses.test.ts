import { describe, expect, it } from "vitest";
import { formatInspect } from "../src/adapter.js";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";

function irForResponses(responses: Record<string, unknown>) {
  return parseOpenApi("success-responses.json", JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Success responses", version: "1.0.0" },
    paths: {
      "/jobs": {
        post: {
          operationId: "createJob",
          responses,
        },
      },
    },
  }));
}

function operationFor(responses: Record<string, unknown>) {
  const operation = irForResponses(responses).resources[0]?.operations[0];
  if (!operation) throw new Error("operation missing");
  return operation;
}

function jsonObject(property: string) {
  return {
    description: property,
    content: {
      "application/json": {
        schema: {
          type: "object",
          properties: { [property]: { type: "string" } },
          required: [property],
        },
      },
    },
  };
}

describe("OpenAPI success responses", () => {
  it("keeps a sole 202 response as success and the default response as an error", () => {
    const operation = operationFor({
      "202": jsonObject("job_id"),
      default: jsonObject("error"),
    });

    expect(operation.successStatus).toBe(202);
    expect(operation.success).toMatchObject({ kind: "object", required: ["job_id"] });
    expect(operation.errorBodies?.default).toMatchObject({ kind: "object", required: ["error"] });
  });

  it("models other explicit 2xx statuses without changing the existing preferred statuses", () => {
    expect(operationFor({ "203": jsonObject("job_id") }).successStatus).toBe(203);
    expect(operationFor({
      "202": jsonObject("job_id"),
      "204": { description: "no content" },
    }).successStatus).toBe(204);
  });

  it("reads 205 as a no-content success, the same as 204", () => {
    const operation = operationFor({ "205": { description: "reset" } });

    expect(operation.successStatus).toBe(205);
    expect(operation.success).toEqual({
      kind: "object",
      properties: {},
      required: [],
      additional: false,
      nullable: false,
    });
  });

  it("does not select 206, whose range semantics are not modeled", () => {
    expect(operationFor({ "206": jsonObject("chunk") }).successStatus).toBe(200);
    expect(operationFor({
      "200": jsonObject("job_id"),
      "206": jsonObject("chunk"),
    }).successStatus).toBe(200);
  });

  it("preserves the status of a bodyless concrete 2xx response", () => {
    const operation = operationFor({
      "202": { description: "accepted without a response body" },
    });

    expect(operation.successStatus).toBe(202);
    expect(operation.success).toEqual({ kind: "any" });
  });

  it("fails closed on a 2XX response range instead of treating default as success", () => {
    const reason = "success response range 2XX is not supported; exact success status required";
    for (const responses of [
      { "2XX": jsonObject("job_id"), default: jsonObject("error") },
      { "200": jsonObject("exact"), "2XX": jsonObject("range") },
    ]) {
      const ir = irForResponses(responses);
      expect(ir.resources.flatMap((resource) => resource.operations)).toEqual([]);
      expect(ir.omitted).toMatchObject([{ method: "post", path: "/jobs", reason }]);
      expect(formatInspect(ir)).toContain(`POST /jobs - ${reason}`);
      expect(generateSurfaces(ir).files["README.md"]).toContain(`POST /jobs - ${reason}`);
    }
  });

  it("prefers a later response with a schema over an earlier bodyless success", () => {
    const operation = operationFor({
      "200": { description: "accepted without a response body" },
      "201": jsonObject("job_id"),
    });

    expect(operation.successStatus).toBe(201);
    expect(operation.success).toMatchObject({ kind: "object", required: ["job_id"] });
  });

  it("prefers a later declared no-content response over an earlier bodyless success", () => {
    const operation = operationFor({
      "200": { description: "accepted without a response body" },
      "204": { description: "no content" },
    });

    expect(operation.successStatus).toBe(204);
    expect(operation.success).toEqual({
      kind: "object",
      properties: {},
      required: [],
      additional: false,
      nullable: false,
    });
  });

  it("does not use a default error response when a concrete success is bodyless", () => {
    const operation = operationFor({
      "202": { description: "accepted without a response body" },
      default: jsonObject("error"),
    });

    expect(operation.successStatus).toBe(202);
    expect(operation.success).toEqual({ kind: "any" });
    expect(operation.errorBodies?.default).toMatchObject({ kind: "object", required: ["error"] });
  });
});
