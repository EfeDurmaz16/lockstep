import { createServer } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnPython } from "../src/python-floor.js";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";
import { listAll, MODERN, startKit } from "./fixtures/kit-mcp/client.js";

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
    const ir = specView("keyonly.yaml", SPEC);
    console.log("REPRO authRequirements =", JSON.stringify(ir.authRequirements));
    console.log("REPRO authScheme =", JSON.stringify(ir.authScheme));
    expect(ir.authRequirements).toEqual([{ schemes: [{ name: "key", scopes: [] }] }]);

    const dir = mkdtempSync(join(tmpdir(), "lockstep-repro-"));
    writeGenerated(dir, viewKit(ir, { sanitizeIds: true }).files);
    const mod = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href) as Record<string, unknown>;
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
      const client = new Client({ baseUrl: url, apiKey: "repro-key", maxRetries: 0 });
      await client.items.list();
      console.log("REPRO wire X-API-Key =", JSON.stringify(seen));
      expect(seen).toEqual(["repro-key"]);

      // Python is the same compiler path; prove it on the same wire.
      const probe = join(dir, "probe.py");
      writeFileSync(probe, [
        "import sys",
        `sys.path.insert(0, ${JSON.stringify(dir)})`,
        "import sdk",
        `sdk.${clientClassName(ir)}(base_url=${JSON.stringify(url)}, api_key="repro-key-py", max_retries=0).items.list()`,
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

      // The kit MCP server calls the same SDK, so the scheme reaches the wire from a tool call too. (The legacy
      // mcp.ts kept its own AUTH_SCHEMES table; the contract server has none to pin.)
      const manifest = JSON.parse(readFileSync(join(dir, "surface-manifest.v2.json"), "utf8")) as { env: { mcp: { credential: string; baseUrl: string } } };
      const bin = join(dir, "bin", readdirSync(join(dir, "bin")).find((entry) => entry.endsWith("-mcp.mjs"))!);
      const mcp = await startKit(bin, { version: MODERN, env: { HOME: join(dir, "home"), [manifest.env.mcp.credential]: "repro-key-mcp", [manifest.env.mcp.baseUrl]: url } });
      try {
        const tool = (await listAll(mcp)).map((entry) => String(entry.name)).find((name) => name.endsWith("items_list"))!;
        const reply = await mcp.request("tools/call", { name: tool, arguments: {} });
        expect(reply.result?.isError, JSON.stringify(reply)).not.toBe(true);
      } finally {
        await mcp.close();
      }
      expect(seen).toEqual(["repro-key", "repro-key-py", "repro-key-mcp"]);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 60000);
});
