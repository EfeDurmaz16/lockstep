import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { kitCalls } from "../src/legacy-emit/docs.js";
import { runLocalCheck } from "../src/check.js";

// Adyen census class: a spec with no safe read at all. The comparable call
// falls back to a JSON write replayed per surface against a reset store, and
// the documented create example carries real values so claim 4 runs.
const POST_ONLY = JSON.stringify({
  openapi: "3.0.3", info: { title: "W", version: "1.0.0" }, servers: [{ url: "https://w.example" }],
  paths: {
    "/transfers": { post: {
      operationId: "createTransfer",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { amount: { type: "integer" }, reference: { type: "string" } }, required: ["amount"] } } } },
      responses: { "201": { description: "created", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" }, amount: { type: "integer" }, reference: { type: "string" } }, required: ["id"] } } } } },
    } },
  },
});

describe("post-only specs stay verifiable", () => {
  it("falls back to a JSON write and passes all four claims", async () => {
    const ir = parseOpenApi("w", POST_ONLY);
    const calls = kitCalls(ir);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toBeTruthy();
    expect(calls[0]?.cliArgs).toContain("--data");
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    expect(files["README.md"]).not.toContain("{ ... }");
    const report = await runLocalCheck(ir, { limit: 5, files });
    expect(report.claims.map((claim) => [claim.id, claim.ok, claim.detail])).toEqual([
      ["1", true, expect.any(String)],
      ["2", true, expect.any(String)],
      ["3", true, expect.any(String)],
      ["4", true, expect.any(String)],
    ]);
  }, 120000);
});

// Adyen notification family: OpenAPI 3.1 webhooks-only documents declare zero
// operations. Nothing exists to disagree, so every claim passes vacuously with
// an explicit label instead of a permanent "no comparable call" red.
const WEBHOOKS_ONLY = JSON.stringify({
  openapi: "3.1.0", info: { title: "N", version: "1.0.0" },
  webhooks: { "payment.settled": { post: { requestBody: { content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } }, responses: { "200": { description: "ok" } } } } },
});

describe("webhooks-only specs pass vacuously", () => {
  it("labels all four claims as having no operations", async () => {
    const ir = parseOpenApi("n", WEBHOOKS_ONLY);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const report = await runLocalCheck(ir, { limit: 5, files });
    expect(report.ok).toBe(true);
    expect(report.claims.filter((claim) => claim.id !== "1").every((claim) => claim.detail.includes("no operations"))).toBe(true);
  }, 60000);
});
