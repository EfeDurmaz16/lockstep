import { createServer, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";

const spec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Ticker", version: "1.0.0" },
  servers: [{ url: "http://127.0.0.1" }],
  paths: {
    "/ticks/stream": {
      get: {
        operationId: "streamTicks",
        responses: {
          "200": {
            description: "ok",
            content: { "text/event-stream": { schema: { type: "string" } } },
          },
        },
      },
    },
  },
});

async function loadClient(): Promise<new (options: { baseUrl: string }) => Record<string, never>> {
  const ir = parseOpenApi("ticker.json", spec);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-sse-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  writeFileSync(join(dir, ".sdk.js"), js);
  const mod = await import(pathToFileURL(join(dir, ".sdk.js")).href);
  return mod[clientClassName(ir)];
}

describe("generated SSE iterator", () => {
  it("yields an event before the stream closes", async () => {
    let held: ServerResponse | undefined;
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write("id: 1\ndata: {\"seq\":1}\n\n");
      // The response stays open. A client that buffers with response.text() never gets here.
      held = res;
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const Client = await loadClient();
    const client = new Client({ baseUrl: `http://127.0.0.1:${address.port}` }) as {
      ticksStream: { iterate: () => AsyncIterable<unknown> };
      lastEventId?: string;
    };
    try {
      const seen: unknown[] = [];
      for await (const event of client.ticksStream.iterate()) {
        seen.push(event);
        break;
      }
      expect(seen).toEqual([{ seq: 1 }]);
      expect(client.lastEventId).toBe("1");
    } finally {
      held?.destroy();
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  }, 15_000);
});
