import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { graphOfView } from "../src/graph/legacy.js";
import { kitIdentity } from "../src/client/identity.js";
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

/** The kit on disk, its compiled entry, and the stream method's path from the kit's own manifest. */
function writeKit(): { dir: string; className: string; method: string[] } {
  const ir = specView("ticker.json", spec);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-ts-stream-owner-"));
  const files = viewKit(ir).files;
  writeGenerated(dir, files);
  const manifest = JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: { key: string; ts: { path: string[] } }[] };
  return { dir, className: kitIdentity(graphOfView(ir)).clientClass.ts, method: manifest.operations.find((row) => row.key === "GET /ticks/stream")!.ts.path };
}

type StreamLike = AsyncIterable<unknown> & { close(): Promise<void> };
function streamOf(client: Record<string, unknown>, method: string[], options?: unknown): Promise<StreamLike> {
  const owner = client[method[0]!] as Record<string, (options?: unknown) => Promise<StreamLike>>;
  return owner[method[1]!]!(options);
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
  const { dir, className, method } = writeKit();
  const first = await streamServer();
  try {
    const mod = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href);
    const client = new mod[className]({ baseUrl: first.url, maxRetries: 0 });
    const stream = await streamOf(client, method);
    await expect(stream[Symbol.asyncIterator]().next()).resolves.toEqual({ done: false, value: { seq: 1 } });
    await stream.close();
    await stream.close();
    await expect(first.disconnected).resolves.toBeUndefined();
  } finally {
    await first.close();
  }

  const second = await streamServer();
  try {
    const mod = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href);
    const controller = new AbortController();
    const client = new mod[className]({ baseUrl: second.url, maxRetries: 0 });
    const stream = await streamOf(client, method, { signal: controller.signal });
    const events = stream[Symbol.asyncIterator]();
    await events.next();
    const stalled = events.next();
    controller.abort("caller stopped");
    await expect(stalled).rejects.toBeInstanceOf(mod.RequestAbortedError);
    await expect(second.disconnected).resolves.toBeUndefined();
  } finally {
    await second.close();
  }
}, 20_000);
