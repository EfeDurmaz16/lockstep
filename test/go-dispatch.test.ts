import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/parse-fidelity/${name}`, import.meta.url), "utf8");

/** The body of one generated Go method, from its signature to the closing brace. */
function goMethod(go: string, name: string): string {
  const start = go.indexOf(`) ${name}(`);
  if (start === -1) throw new Error(`no Go method ${name}`);
  return go.slice(start, go.indexOf("\n}", start));
}

describe("Go surface sends the wire constants that select an operation", () => {
  it("sends ?beta=true on the beta twin and nothing extra on the GA operation", () => {
    const go = generateSurfaces(parseOpenApi("anthropic.json", fixture("anthropic.json")), { sanitizeIds: true }).files["sdk.go"] ?? "";
    expect(goMethod(go, "BetaMessagesPost")).toContain('"/v1/messages?beta=true"');
    expect(goMethod(go, "MessagesPost")).toContain('"/v1/messages"');
    expect(goMethod(go, "MessagesPost")).not.toContain("beta");
  });

  it("sends a one-value required header as a header", () => {
    const spec = JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Target", version: "1" },
      paths: {
        "/": {
          post: {
            operationId: "ListTables",
            parameters: [{ name: "X-Amz-Target", in: "header", required: true, schema: { type: "string", enum: ["DynamoDB_20120810.ListTables"] } }],
            requestBody: { content: { "application/json": { schema: { type: "object", properties: { Limit: { type: "integer" } } } } } },
            responses: { 200: { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
          },
        },
      },
    });
    const go = generateSurfaces(parseOpenApi("target", spec), { sanitizeIds: true }).files["sdk.go"] ?? "";
    expect(goMethod(go, "ListTables")).toContain('[2]string{"X-Amz-Target", "DynamoDB_20120810.ListTables"}');
    expect(go).toContain("for _, h := range headers {");
  });
});
