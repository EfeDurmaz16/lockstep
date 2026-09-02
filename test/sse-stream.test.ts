import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { spawnPython } from "../src/python-floor.js";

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

const ir = parseOpenApi("ticker.json", spec);

function writeKit(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-sse-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  writeFileSync(join(dir, ".sdk.js"), js);
  return dir;
}

/** Sends one event and never closes. A client that buffers the body hangs here. */
async function holdOpen(): Promise<{ url: string; close: () => Promise<void> }> {
  const held: ServerResponse[] = [];
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write("id: 1\ndata: {\"seq\":1}\n\n");
    held.push(res);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      for (const res of held) res.destroy();
      await new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}

function runPythonScript(source: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const file = join(tmpdir(), `lockstep-sse-${process.pid}-${Math.random().toString(16).slice(2)}.py`);
  writeFileSync(file, source);
  return new Promise((resolve) => {
    const child = spawnPython([file]);
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("generated SSE clients", () => {
  it("yields a TypeScript event before the stream closes", async () => {
    const dir = writeKit();
    const server = await holdOpen();
    try {
      const mod = await import(pathToFileURL(join(dir, ".sdk.js")).href);
      const client = new mod[clientClassName(ir)]({ baseUrl: server.url });
      const seen: unknown[] = [];
      for await (const event of client.ticksStream.iterate()) {
        seen.push(event);
        break;
      }
      expect(seen).toEqual([{ seq: 1 }]);
      expect(client.lastEventId).toBe("1");
    } finally {
      await server.close();
    }
  }, 20_000);

  it("yields a Python event before the stream closes, sync and async", async () => {
    const dir = writeKit();
    const server = await holdOpen();
    try {
      const result = await runPythonScript(`
import asyncio, json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
from sdk import TickerClient, AsyncTickerClient

client = TickerClient(base_url=${JSON.stringify(server.url)})
for event in client.ticks_stream.iterate():
    sync = {"event": event, "last_event_id": client.last_event_id}
    break

async def run_managed():
    aclient = AsyncTickerClient(base_url=${JSON.stringify(server.url)})
    async with aclient.ticks_stream.stream() as stream:
        async for event in stream:
            return {"event": event, "last_event_id": aclient.last_event_id}
    return None

async def run_abandoned():
    # A consumer that walks away mid-iteration. The async generator is finalised
    # later, possibly in another task, so nothing here may hold a cancel scope.
    aclient = AsyncTickerClient(base_url=${JSON.stringify(server.url)})
    async for event in aclient.ticks_stream.iterate():
        return {"event": event, "last_event_id": aclient.last_event_id}
    return None

async def run_async():
    return {"managed": await run_managed(), "abandoned": await run_abandoned()}

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      const parsed = JSON.parse(result.stdout.trim());
      const first = { event: { seq: 1 }, last_event_id: "1" };
      expect(parsed.sync).toEqual(first);
      expect(parsed.async.managed).toEqual(first);
      expect(parsed.async.abandoned).toEqual(first);
    } finally {
      await server.close();
    }
  }, 60_000);
});

const postSpec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Poster", version: "1.0.0" },
  servers: [{ url: "http://127.0.0.1" }],
  paths: {
    "/ticks/stream": {
      post: {
        operationId: "streamTicks",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] },
            },
          },
        },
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

/** Echoes what it received as the first event, so a dropped input is visible. */
async function echoRequest(): Promise<{ url: string; close: () => Promise<void> }> {
  const held: ServerResponse[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += String(chunk); });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`id: 1\ndata: ${JSON.stringify({ body, accept: req.headers.accept ?? "" })}\n\n`);
      held.push(res);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      for (const res of held) res.destroy();
      await new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}

describe("SSE operations that carry a request body", () => {
  const postIr = parseOpenApi("poster.json", postSpec);

  function writePostKit(): string {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-sse-post-"));
    writeGenerated(dir, generateSurfaces(postIr).files);
    const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: "sdk.ts",
    }).outputText;
    writeFileSync(join(dir, ".sdk.js"), js);
    return dir;
  }

  it("sends the body from the TypeScript iterator", async () => {
    const dir = writePostKit();
    const server = await echoRequest();
    try {
      const mod = await import(pathToFileURL(join(dir, ".sdk.js")).href);
      const client = new mod[clientClassName(postIr)]({ baseUrl: server.url });
      for await (const event of client.ticksStream.iterate({ prompt: "hi" })) {
        expect(JSON.parse((event as { body: string }).body)).toEqual({ prompt: "hi" });
        break;
      }
    } finally {
      await server.close();
    }
  }, 20_000);

  it("sends the body from both Python stream helpers", async () => {
    const dir = writePostKit();
    const server = await echoRequest();
    try {
      const result = await runPythonScript(`
import asyncio, json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
from sdk import PosterClient, AsyncPosterClient

client = PosterClient(base_url=${JSON.stringify(server.url)})
for event in client.ticks_stream.iterate({"prompt": "hi"}):
    sync = json.loads(event["body"])
    break

async def run_async():
    aclient = AsyncPosterClient(base_url=${JSON.stringify(server.url)})
    async with aclient.ticks_stream.stream({"prompt": "hi"}) as stream:
        async for event in stream:
            return json.loads(event["body"])
    return None

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      const parsed = JSON.parse(result.stdout.trim());
      expect(parsed.sync).toEqual({ prompt: "hi" });
      expect(parsed.async).toEqual({ prompt: "hi" });
    } finally {
      await server.close();
    }
  }, 60_000);
});

/** Fails the first open with a retryable status, then streams. */
async function flakyOpen(): Promise<{ url: string; opens: () => number; close: () => Promise<void> }> {
  const held: ServerResponse[] = [];
  let opens = 0;
  const server: Server = createServer((_req, res) => {
    opens += 1;
    if (opens === 1) {
      res.writeHead(503, { "content-type": "application/json", "retry-after-ms": "0" });
      res.end(JSON.stringify({ error: { code: "busy", message: "try again" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write("id: 1\ndata: {\"seq\":1}\n\n");
    held.push(res);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    opens: () => opens,
    close: async () => {
      for (const res of held) res.destroy();
      await new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}

describe("SSE opens follow the retry policy", () => {
  it("retries a retryable open in sync and async Python", async () => {
    const dir = writeKit();
    // One server each, because both count their opens.
    const syncServer = await flakyOpen();
    const asyncServer = await flakyOpen();
    try {
      const result = await runPythonScript(`
import asyncio, json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
from sdk import TickerClient, AsyncTickerClient

client = TickerClient(base_url=${JSON.stringify(syncServer.url)})
for event in client.ticks_stream.iterate():
    sync = event
    break

async def run_async():
    aclient = AsyncTickerClient(base_url=${JSON.stringify(asyncServer.url)})
    async with aclient.ticks_stream.stream() as stream:
        async for event in stream:
            return event
    return None

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout.trim())).toEqual({ sync: { seq: 1 }, async: { seq: 1 } });
      expect(syncServer.opens()).toBe(2);
      expect(asyncServer.opens()).toBe(2);
    } finally {
      await syncServer.close();
      await asyncServer.close();
    }
  }, 60_000);
});

const getBodySpec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "GetBody", version: "1.0.0" },
  servers: [{ url: "http://127.0.0.1" }],
  paths: {
    "/ticks/stream": {
      get: {
        operationId: "streamTicks",
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { prompt: { type: "string" } } },
            },
          },
        },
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

describe("SSE request contracts", () => {
  it("rejects a GET stream request body instead of silently dropping it", () => {
    const getBodyIr = parseOpenApi("get-body.json", getBodySpec);
    expect(getBodyIr.resources).toEqual([]);
    expect(getBodyIr.omitted).toEqual([
      {
        method: "get",
        path: "/ticks/stream",
        reason: "GET request body is not supported by generated transports",
      },
    ]);
  });
});

async function finiteSse(
  payload: string,
): Promise<{ url: string; headers: () => string[]; close: () => Promise<void> }> {
  const lastEventIds: string[] = [];
  const server: Server = createServer((req, res) => {
    const value = req.headers["last-event-id"];
    lastEventIds.push(Array.isArray(value) ? value.join(",") : value ?? "");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.end(payload);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    headers: () => lastEventIds,
    close: async () => {
      await new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}

describe("SSE resume state", () => {
  it("sends an explicit resume id only for the requested stream call in every client", async () => {
    const dir = writeKit();
    const server = await finiteSse("id: next\ndata: {\"seq\":1}\n\n");
    try {
      const mod = await import(pathToFileURL(join(dir, ".sdk.js")).href);
      const client = new mod[clientClassName(ir)]({ baseUrl: server.url });
      for await (const _event of client.ticksStream.iterate({ lastEventId: "ts-resume" })) break;
      for await (const _event of client.ticksStream.iterate()) break;

      const result = await runPythonScript(`
import asyncio, json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
from sdk import TickerClient, AsyncTickerClient

client = TickerClient(base_url=${JSON.stringify(server.url)})
for _event in client.ticks_stream.iterate(last_event_id="sync-resume"):
    break
for _event in client.ticks_stream.iterate():
    break

async def run_async():
    client = AsyncTickerClient(base_url=${JSON.stringify(server.url)})
    async for _event in client.ticks_stream.iterate(last_event_id="async-resume"):
        break
    async for _event in client.ticks_stream.iterate():
        break

asyncio.run(run_async())
print(json.dumps({"ok": True}))
`);
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout.trim())).toEqual({ ok: true });
      expect(server.headers()).toEqual(["ts-resume", "", "sync-resume", "", "async-resume", ""]);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("Python SSE stream ownership", () => {
  it("requires managed context before direct stream iteration can open resources", async () => {
    const dir = writeKit();
    const result = await runPythonScript(`
import asyncio, json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
from sdk import TickerClient, AsyncTickerClient

def sync_direct():
    try:
        next(iter(TickerClient(base_url="http://127.0.0.1:1").ticks_stream.stream()))
    except Exception as error:
        return {"type": type(error).__name__, "message": str(error)}

async def async_direct():
    stream = AsyncTickerClient(base_url="http://127.0.0.1:1").ticks_stream.stream()
    try:
        await stream.__anext__()
    except Exception as error:
        return {"type": type(error).__name__, "message": str(error)}

print(json.dumps({"sync": sync_direct(), "async": asyncio.run(async_direct())}))
`);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual({
      sync: { type: "RuntimeError", message: "use stream inside with" },
      async: { type: "RuntimeError", message: "use stream inside async with" },
    });
  }, 60_000);
});

describe("SSE field whitespace", () => {
  it("preserves data whitespace identically in TypeScript and both Python clients", async () => {
    const dir = writeKit();
    const server = await finiteSse("data:  leading\n\n");
    try {
      const mod = await import(pathToFileURL(join(dir, ".sdk.js")).href);
      const client = new mod[clientClassName(ir)]({ baseUrl: server.url });
      const tsEvents: unknown[] = [];
      for await (const event of client.ticksStream.iterate()) tsEvents.push(event);

      const result = await runPythonScript(`
import asyncio, json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
from sdk import TickerClient, AsyncTickerClient

sync = list(TickerClient(base_url=${JSON.stringify(server.url)}).ticks_stream.iterate())

async def run_async():
    events = []
    async for event in AsyncTickerClient(base_url=${JSON.stringify(server.url)}).ticks_stream.iterate():
        events.append(event)
    return events

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect({ ts: tsEvents, ...JSON.parse(result.stdout.trim()) }).toEqual({
        ts: [" leading"],
        sync: [" leading"],
        async: [" leading"],
      });
    } finally {
      await server.close();
    }
  }, 60_000);
});
