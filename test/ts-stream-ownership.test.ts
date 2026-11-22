import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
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

function writeKit(): { dir: string; className: string } {
  const ir = parseOpenApi("ticker.json", spec);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-ts-stream-owner-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  writeFileSync(join(dir, ".sdk.js"), js);
  return { dir, className: clientClassName(ir) };
}

async function streamServer(): Promise<{
  url: string;
  disconnected: Promise<void>;
  close: () => Promise<void>;
}> {
  let response: ServerResponse | undefined;
  let disconnectedResolve!: () => void;
  const disconnected = new Promise<void>((resolve) => { disconnectedResolve = resolve; });
  const server: Server = createServer((req, res) => {
    response = res;
    req.once("close", disconnectedResolve);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write("id: first\ndata: {\"seq\":1}\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    disconnected,
    close: async () => {
      response?.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

it("owns, aborts, and idempotently closes a TypeScript SSE response", async () => {
  const { dir, className } = writeKit();
  const first = await streamServer();
  try {
    const mod = await import(pathToFileURL(join(dir, ".sdk.js")).href);
    const client = new mod[className]({ baseUrl: first.url });
    const stream = await client.ticksStream.stream();
    await expect(stream.next()).resolves.toEqual({ done: false, value: { seq: 1 } });
    expect(stream.lastEventId).toBe("first");
    await stream.close();
    await stream.close();
    await expect(first.disconnected).resolves.toBeUndefined();
  } finally {
    await first.close();
  }

  const second = await streamServer();
  try {
    const mod = await import(pathToFileURL(join(dir, ".sdk.js")).href);
    const controller = new AbortController();
    const client = new mod[className]({ baseUrl: second.url });
    const stream = await client.ticksStream.stream({ signal: controller.signal });
    await stream.next();
    const stalled = stream.next();
    controller.abort("caller stopped");
    await expect(stalled).rejects.toBeInstanceOf(mod.RequestAbortedError);
    await expect(second.disconnected).resolves.toBeUndefined();
  } finally {
    await second.close();
  }
}, 20_000);
