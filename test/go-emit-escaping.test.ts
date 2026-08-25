import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";

// The Go multipart marshaler is emitted from a JS template, so its \r\n and \"
// escapes must survive as literal Go escapes, not become real newlines and bare
// quotes that break `go build` ("newline in string").
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "M", version: "1" }, servers: [{ url: "https://m.example" }],
  paths: { "/f": { post: {
    operationId: "createF",
    requestBody: { content: { "multipart/form-data": { schema: { type: "object", properties: { name: { type: "string" } } } } } },
    responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
  } } },
});

describe("Go multipart emit escapes CRLF and quotes", () => {
  it("emits \\r\\n and \\\" as Go escapes, never a raw newline in a string literal", () => {
    const go = generateSurfaces(parseOpenApi("m", SPEC), { sanitizeIds: true }).files["sdk.go"] ?? "";
    const line = go.split("\n").find((l) => l.includes("Content-Disposition: form-data")) ?? "";
    expect(line).toContain("\\r\\n");
    expect(line).toContain('name=\\"');
    // no WriteString call whose string argument contains a raw newline
    expect(/WriteString\("[^"]*\n/.test(go)).toBe(false);
  });
});
