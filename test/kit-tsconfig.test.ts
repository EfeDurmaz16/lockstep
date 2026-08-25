import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";

const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "K", version: "1" }, servers: [{ url: "https://k.example" }],
  paths: { "/x": { get: { operationId: "getX", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } } },
});

describe("the kit ships a tsconfig that lets it typecheck as-is", () => {
  it("includes tsconfig.json with allowImportingTsExtensions and node types", () => {
    const files = generateSurfaces(parseOpenApi("k", SPEC), { sanitizeIds: true }).files;
    const tsconfig = files["tsconfig.json"];
    expect(tsconfig).toBeDefined();
    const parsed = JSON.parse(tsconfig!) as { compilerOptions: { allowImportingTsExtensions?: boolean; types?: string[] } };
    expect(parsed.compilerOptions.allowImportingTsExtensions).toBe(true);
    // no `types: []` restriction, so @types/node resolves for the CLI's process usage
    expect(parsed.compilerOptions.types).toBeUndefined();
    const pkg = JSON.parse(files["package.json"]!) as { devDependencies?: Record<string, string> };
    expect(pkg.devDependencies?.["@types/node"]).toBeDefined();
  });
});
