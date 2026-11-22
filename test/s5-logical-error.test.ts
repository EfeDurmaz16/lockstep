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

// A 200 response whose schema is the Slack-style ok/error envelope: required boolean `ok`.
const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Chat", version: "1" },
  servers: [{ url: "https://chat.example" }],
  paths: {
    "/post": {
      post: {
        operationId: "postMessage",
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ok"],
                  properties: { ok: { type: "boolean" }, error: { type: "string" } },
                },
              },
            },
          },
        },
      },
    },
  },
});

async function build(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-s5-"));
  writeGenerated(dir, generateSurfaces(parseOpenApi("chat.json", SPEC)).files);
  const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  writeFileSync(join(dir, "sdk.js"), js);
  return join(dir, "sdk.js");
}

describe("S5: a 200 logical-error envelope throws instead of returning", () => {
  it("returns the body on ok:true and throws on ok:false", async () => {
    const jsPath = await build();
    let reply = '{"ok":true,"channel":"c1"}';
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(reply);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const mod = (await import(pathToFileURL(jsPath).href)) as Record<string, unknown>;
      const Client = mod[clientClassName(parseOpenApi("chat.json", SPEC))] as new (o: { baseUrl: string }) => {
        post: { create: () => Promise<unknown> };
      };
      const client = new Client({ baseUrl: `http://127.0.0.1:${port}` });

      // ok:true comes back as the body.
      expect(await client.post.create()).toEqual({ ok: true, channel: "c1" });

      // ok:false is a logical failure: it must throw, not return.
      reply = '{"ok":false,"error":"channel_not_found"}';
      await expect(client.post.create()).rejects.toMatchObject({
        name: "LogicalError",
        body: { ok: false, error: "channel_not_found" },
      });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 60_000);
});
