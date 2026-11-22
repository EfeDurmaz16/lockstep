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

const MEDIA_TYPE = "application/vnd.example.2026-01-01+json";

// Success response served under a versioned vendor JSON media type (MongoDB Atlas pattern).
const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Widget", version: "1" },
  servers: [{ url: "https://widget.example" }],
  paths: {
    "/widgets": {
      get: {
        operationId: "listWidgets",
        responses: {
          "200": {
            description: "ok",
            content: { [MEDIA_TYPE]: { schema: { type: "object" } } },
          },
        },
      },
    },
  },
});

describe("S6: the declared versioned media type is sent in Accept", () => {
  it("sends the exact vendor media type, not bare application/json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-s6-"));
    writeGenerated(dir, generateSurfaces(parseOpenApi("widget.json", SPEC)).files);
    const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: "sdk.ts",
    }).outputText;
    writeFileSync(join(dir, "sdk.js"), js);

    let accept = "";
    const server = createServer((req, res) => {
      accept = req.headers["accept"] ?? "";
      res.writeHead(200, { "content-type": MEDIA_TYPE });
      res.end("{}");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const mod = (await import(pathToFileURL(join(dir, "sdk.js")).href)) as Record<string, unknown>;
      const Client = mod[clientClassName(parseOpenApi("widget.json", SPEC))] as new (o: { baseUrl: string }) => {
        widgets: { list: (opts?: unknown) => Promise<unknown> };
      };
      const client = new Client({ baseUrl: `http://127.0.0.1:${port}` });
      await client.widgets.list();
      expect(accept).toBe(MEDIA_TYPE);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 60_000);
});
