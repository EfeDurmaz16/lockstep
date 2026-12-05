import { describe, expect, it } from "vitest";
import { editKit, engineCheck } from "./helpers/engine-check.js";

// AWS census class: a comparable call that blows up at runtime (client builds a
// path the reference server never routes) must red the claims with a cause,
// never escape runLocalCheck as a bare "404" that eats the whole report.
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "R", version: "1.0.0" }, servers: [{ url: "https://r.example" }],
  paths: {
    "/things": { get: { operationId: "listThings", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "array", items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } } } } } } } },
  },
});

describe("check robustness", () => {
  it("reports a throwing SDK call as red claims instead of crashing", async () => {
    const report = await engineCheck(SPEC, {
      // The TypeScript subject, the CLI and the MCP server run the kit's built modules, so the plant goes there.
      edit: (kit) => editKit(kit, "dist/sdk/resources/things.mjs", (sdk) => sdk.replace(/(\n    list\(options\) \{)/, '$1\n        throw new Error("boom");')),
    });
    // The run ends with a verdict, and the verdict is not a pass: the call that throws is a finding on the TypeScript SDK.
    expect(report.verdict).toBeDefined();
    expect(report.ok).toBe(false);
    expect(report.failures.some((line) => line.includes("sdk:typescript"))).toBe(true);
  }, 120000);

  it("keeps claim 1 green for a 404 gate on an integer id", async () => {
    const report = await engineCheck(
      JSON.stringify({
        openapi: "3.0.3", info: { title: "I", version: "1.0.0" }, servers: [{ url: "https://i.example" }],
        paths: {
          "/items/{id}": { get: { operationId: "getItem",
            parameters: [{ in: "path", name: "id", required: true, schema: { type: "integer" } }],
            responses: {
              "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] } } } },
              "404": { description: "missing" },
            } } },
        },
      }),
    );
    expect(report.gating.filter((finding) => finding.subject.startsWith("sdk:")).map((finding) => finding.claim)).toEqual([]);
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120000);
});
