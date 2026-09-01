import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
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
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 60000);
});
