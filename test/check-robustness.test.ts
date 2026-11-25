import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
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
    // The native kit: the first resource module with a list method gets one that throws.
    const LIST = /(  list\([^)]*\): (?:API|Page)Promise<[^\n]+> \{)/;
    const [target, sdk] = Object.entries(files).find(([path, text]) => path.startsWith("sdk/resources/") && LIST.test(text)) ?? ["", ""];
    const poisoned = sdk.replace(LIST, '$1\n    throw new Error("boom");');
    expect(poisoned).not.toBe(sdk);
    const report = await runLocalCheck(ir, { limit: 5, files: { ...files, [target]: poisoned } });
    expect(report.ok).toBe(false);
    const claim2 = report.claims.find((claim) => claim.id === "2");
    const claim3 = report.claims.find((claim) => claim.id === "3");
    expect(`${claim2?.detail}`).toContain("threw");
    expect(`${claim3?.detail}`).toContain("threw");
  }, 120000);

  it("keeps claim 1 green for a 404 gate on an integer id", async () => {
    const ir = parseOpenApi(
      "int-ids",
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
    const report = await runLocalCheck(ir, { limit: 10 });
    const claim1 = report.claims.find((claim) => claim.id === "1");
    expect(claim1?.detail).not.toContain("expected 404");
    expect(claim1?.ok).toBe(true);
  }, 120000);
});
