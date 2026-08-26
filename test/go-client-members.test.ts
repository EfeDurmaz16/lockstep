import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";

// An operation named after a Go client struct field (an OAuth "token" endpoint)
// must not shadow it: Go rejects a field and method with the same name.
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "T", version: "1" }, servers: [{ url: "https://t.example" }],
  paths: { "/token": { post: {
    operationId: "token",
    responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
  } } },
});

describe("Go methods never shadow client struct fields", () => {
  it("renames an operation that collides with the Token field", () => {
    const go = generateSurfaces(parseOpenApi("t", SPEC), { sanitizeIds: true }).files["sdk.go"] ?? "";
    expect(go).toContain("Token   string");
    expect(go).not.toMatch(/func \(c \*\w+\) Token\(/);
    expect(go).toMatch(/func \(c \*\w+\) Token_2\(/);
  });
});
