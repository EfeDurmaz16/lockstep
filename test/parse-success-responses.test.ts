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
    expect(operationFor({ "206": jsonObject("chunk") }).successStatus).toBe(206);
    expect(operationFor({
      "202": jsonObject("job_id"),
      "204": { description: "no content" },
    }).successStatus).toBe(204);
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
      expect(ir.omitted).toEqual([{ method: "post", path: "/jobs", reason }]);
      expect(formatInspect(ir)).toContain(`POST /jobs - ${reason}`);
      expect(generateSurfaces(ir).files["README.md"]).toContain(`POST /jobs - ${reason}`);
    }
  });
});
