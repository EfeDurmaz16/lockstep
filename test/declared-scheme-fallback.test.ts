import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { spawnPython } from "../src/python-floor.js";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";

// The Blocking repro: declared securitySchemes, NO security block.
const SPEC = `openapi: 3.1.0
info: { title: KeyOnly, version: "1" }
servers: [{ url: https://k.example }]
components:
  securitySchemes:
    key: { type: apiKey, in: header, name: X-API-Key }
paths:
  /items:
    get:
      operationId: listItems
      responses: { "200": { description: ok } }
`;

describe("declared scheme fallback", () => {
  it("declared schemes without a security block still authenticate on the wire", async () => {
    const ir = parseOpenApi("keyonly.yaml", SPEC);
    console.log("REPRO authRequirements =", JSON.stringify(ir.authRequirements));
    console.log("REPRO authScheme =", JSON.stringify(ir.authScheme));
    expect(ir.authRequirements).toEqual([{ schemes: [{ name: "key", scopes: [] }] }]);

    const dir = mkdtempSync(join(tmpdir(), "lockstep-repro-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: "sdk.ts",
    }).outputText;
    writeFileSync(join(dir, "sdk.mjs"), js);
    const mod = await import(pathToFileURL(join(dir, "sdk.mjs")).href) as Record<string, unknown>;
    const Client = mod[clientClassName(ir)] as new (o: object) => { items: { list: () => Promise<unknown> } };

    const seen: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      seen.push(req.headers["x-api-key"] as string | undefined);
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    try {
      const client = new Client({ baseUrl: url, token: "repro-key" });
      await client.items.list();
      console.log("REPRO wire X-API-Key =", JSON.stringify(seen));
      expect(seen).toEqual(["repro-key"]);

      // Python is the same compiler path; prove it on the same wire.
      const probe = join(dir, "probe.py");
      writeFileSync(probe, [
        "import sys",
        `sys.path.insert(0, ${JSON.stringify(dir)})`,
        "import sdk",
        `sdk.${clientClassName(ir)}(${JSON.stringify(url)}, token="repro-key-py").items.list()`,
      ].join("\n"));
      const python = await new Promise<{ code: number | null; stderr: string }>((done, fail) => {
        const child = spawnPython([probe], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
        let stderr = "";
        child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
        child.on("error", fail);
        child.on("close", (code) => done({ code, stderr }));
      });
      expect(python.stderr, python.stderr).toBe("");
      expect(python.code).toBe(0);
      expect(seen).toEqual(["repro-key", "repro-key-py"]);

      // The MCP bridge reads the same requirements: the scheme must be registered there too.
      const mcp = readFileSync(join(dir, "mcp.ts"), "utf8");
      expect(mcp).toContain('"key":{"kind":"apiKey"');
      expect(mcp).toContain('LEGACY_AUTH_SCHEME = "key"');
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 60000);
});
