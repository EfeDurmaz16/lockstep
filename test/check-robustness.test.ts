import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { runLocalCheck } from "../src/check.js";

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
    const ir = parseOpenApi("r", SPEC);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const sdk = files["sdk.ts"] ?? "";
    const poisoned = sdk.replace(
      /(  listThings\([^)]*\): APIPromise<[^\n]+> \{)/,
      '$1\n    throw new Error("boom");',
    );
    expect(poisoned).not.toBe(sdk);
    const report = await runLocalCheck(ir, { limit: 5, files: { ...files, "sdk.ts": poisoned } });
    expect(report.ok).toBe(false);
    const claim2 = report.claims.find((claim) => claim.id === "2");
    const claim3 = report.claims.find((claim) => claim.id === "3");
    expect(`${claim2?.detail}`).toContain("threw");
    expect(`${claim3?.detail}`).toContain("threw");
  }, 120000);
});
