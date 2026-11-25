import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";

// Three distinct wire params that a sanitizer collapses to one identifier.
const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Range", version: "1" },
  servers: [{ url: "https://range.example" }],
  paths: {
    "/things": {
      get: {
        operationId: "listThings",
        parameters: [
          { name: "DateCreated", in: "query", schema: { type: "string" } },
          { name: "DateCreated<", in: "query", schema: { type: "string" } },
          { name: "DateCreated>", in: "query", schema: { type: "string" } },
        ],
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
});

function strictErrors(source: string): number {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-range-"));
  writeFileSync(join(dir, "sdk.ts"), source);
  const program = ts.createProgram([join(dir, "sdk.ts")], {
    noEmit: true, strict: true, skipLibCheck: true,
    target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  return ts.getPreEmitDiagnostics(program).length;
}

describe("distinct wire query params survive as distinct properties", () => {
  const sdk = generateSurfaces(parseOpenApi("range.json", SPEC)).files["sdk.ts"] ?? "";

  it("keeps all three range filters, quoted, and strict-compiles", () => {
    expect(sdk).toContain('"DateCreated<"?:');
    expect(sdk).toContain('"DateCreated>"?:');
    expect(sdk).toMatch(/\bDateCreated\?:/);
    expect(strictErrors(sdk)).toBe(0);
  });

  it("sends every range filter on the wire, not just one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-range-run-"));
    writeGenerated(dir, generateSurfaces(parseOpenApi("range.json", SPEC)).files);
    const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: "sdk.ts",
    }).outputText;
    writeFileSync(join(dir, "sdk.js"), js);
    let seen = "";
    const server = createServer((req, res) => {
      seen = req.url ?? "";
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const mod = (await import(pathToFileURL(join(dir, "sdk.js")).href)) as Record<string, unknown>;
      const Client = mod[clientClassName(parseOpenApi("range.json", SPEC))] as new (o: { baseUrl: string }) => {
        things: { list: (q: Record<string, string>) => Promise<unknown> };
      };
      const client = new Client({ baseUrl: `http://127.0.0.1:${port}` });
      await client.things.list({ "DateCreated": "a", "DateCreated<": "b", "DateCreated>": "c" });
      const q = new URLSearchParams(seen.split("?")[1] ?? "");
      expect(q.get("DateCreated")).toBe("a");
      expect(q.get("DateCreated<")).toBe("b");
      expect(q.get("DateCreated>")).toBe("c");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 20_000);
});
