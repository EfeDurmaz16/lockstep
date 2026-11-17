import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/parse-fidelity/${name}`, import.meta.url), "utf8");

/** Every generated Go method body in the go/ module (#91), from its receiver to the closing brace. */
function goMethods(files: Record<string, string>): string[] {
  const go = Object.entries(files).filter(([path]) => path.startsWith("go/") && path.endsWith(".go")).map(([, text]) => text).join("\n");
  return go.split(/\nfunc /).slice(1).map((body) => `func ${body.slice(0, body.indexOf("\n}"))}`);
}

describe("Go surface sends the wire constants that select an operation", () => {
  it("sends ?beta=true on the beta twin and nothing extra on the GA operation", () => {
    const files = generateSurfaces(parseOpenApi("anthropic.json", fixture("anthropic.json")), { sanitizeIds: true }).files;
    const messages = goMethods(files).filter((body) => /method: "POST",\s+route:\s+"\/v1\/messages",/.test(body));
    // The beta twin and the GA operation share the route; only the constant tells them apart.
    expect(messages).toHaveLength(2);
    expect(messages.filter((body) => body.includes('query:  url.Values{"beta": {"true"}}'))).toHaveLength(1);
    expect(messages.filter((body) => !body.includes('"beta": {'))).toHaveLength(1);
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
    const files = generateSurfaces(parseOpenApi("target", spec), { sanitizeIds: true }).files;
    const listTables = goMethods(files).find((body) => body.includes("X-Amz-Target"));
    expect(listTables).toContain('header: http.Header{"X-Amz-Target": {"DynamoDB_20120810.ListTables"}}');
  });
});
