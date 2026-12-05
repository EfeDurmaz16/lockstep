import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { catalogEntries, examplePrograms } from "./helpers/kit-examples.js";
import { engineCheck } from "./helpers/engine-check.js";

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
  it("falls back to a JSON write and passes check", async () => {
    const ir = specView("w", POST_ONLY);
    const files = viewKit(ir, { sanitizeIds: true }).files;
    // The kit's examples (examples/catalog.yaml) replaced the legacy kitCalls seeds at stage x1-switch-cut; the
    // contract CLI takes a body's fields as flags, where the legacy CLI took --data.
    const entries = catalogEntries(files);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.values.body).toBeTruthy();
    expect(Object.entries(examplePrograms(files)).find(([path]) => path.startsWith("examples/cli/"))?.[1]).toContain("w transfers create --amount=1");
    expect(files["README.md"]).not.toContain("{ ... }");
    const report = await engineCheck(POST_ONLY);
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 120000);
});

// Adyen notification family: OpenAPI 3.1 webhooks-only documents declare zero
// operations. Nothing exists to disagree, so every claim passes vacuously with
// an explicit label instead of a permanent "no comparable call" red.
const WEBHOOKS_ONLY = JSON.stringify({
  openapi: "3.1.0", info: { title: "N", version: "1.0.0" },
  webhooks: { "payment.settled": { post: { requestBody: { content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } }, responses: { "200": { description: "ok" } } } } },
});

describe("webhooks-only specs cannot be judged", () => {
  it("says there is no operation to check", async () => {
    // The engine before this one passed such a document with every line labeled "no operations".
    // A run that sends nothing proves nothing, so check now says it cannot judge (exit 2).
    const report = await engineCheck(WEBHOOKS_ONLY);
    expect(report.ok).toBe(false);
    expect(report.verdict).toBeUndefined();
    expect(report.cannotJudge).toMatch(/no operation/);
  }, 60000);
});
