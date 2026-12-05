import { createServer, type Server, type ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { buildSurfacePlan } from "./helpers/compat.js";
import { importTsKit, runPythonProbe, writeNativeKit } from "./helpers/native-kit.js";
import { readCliSpec } from "../src/cli-kit/emit.js";
import { readMcpCatalog } from "./helpers/kit-source.js";
import type { ApiIR } from "../src/ir.js";

/*
 * design-pr6 6.8: these tests drove the old single-file clients (client.raw.streamTicks, stream()/iterate()
 * helpers, client.lastEventId, a with-only Python stream). They now drive the native kits, where a stream
 * method (`ticksStream.list`, `ticks_stream.list`) returns a Stream. Classes:
 *   sdk.ts/sdk.py text of the stream helpers, AuthCredential, RetryContext, ApiResponse tuple (c, invisible shape)
 *   stream method shape and namespace (b, surface-manifest.v2.json)
 *   JSON answer to a declared SSE operation rejected (b, rewritten on the kit; raw buffered form removed with client.raw)
 *   buffered raw SSE compatibility (b, client.raw removed; a finished stream yields the same decoded events)
 *   per-stream resume cursor (b, Stream.last_event_id on each concurrent stream)
 *   stalled read mapped to the SDK timeout error (b, rewritten; also timeout/* vectors)
 *   first event before close, sync, async managed and abandoned (b); client.lastEventId (b, removed: a client keeps
 *     no call state, design 4.12; the stream carries it)
 *   request body on a POST stream (b)
 *   retryable open retried (b, also retry/* vectors)
 *   explicit resume id per call (b, sent as a per-call Last-Event-ID header; the stream's own reconnect is the
 *     streaming/reconnect-last-event-id vector)
 *   with-only Python stream ownership (b, removed: the native Stream may be iterated directly and closes its
 *     response when the loop ends, asserted below)
 *   data whitespace (b)
 */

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

type TsStream = AsyncIterable<unknown> & { close(): Promise<void> };
type TsTicker = { ticksStream: { list(...args: unknown[]): Promise<TsStream>; create(...args: unknown[]): Promise<TsStream> } };

async function tsClient(kitIr: ApiIR, options: object): Promise<{ client: TsTicker; mod: Record<string, unknown> }> {
  const { dir } = writeNativeKit(kitIr, "lockstep-sse-");
  const mod = await importTsKit(dir);
  const name = Object.keys(mod).find((key) => key.endsWith("Client") && key !== "BaseClient" && typeof mod[key] === "function")!;
  const Client = mod[name] as new (options: object) => TsTicker;
  return { client: new Client({ maxRetries: 0, ...options }), mod };
}

function writeKit(kitIr: ApiIR = ir): string {
  return writeNativeKit(kitIr, "lockstep-sse-").dir;
}

async function listenOn(server: Server): Promise<string> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

it("keeps a declared nested SSE route on its established namespace across every surface", () => {
  const plan = buildSurfacePlan(ir);
  const stream = plan.operations.find((operation) => operation.operationId === "streamTicks")!;
  const files = generateSurfaces(ir).files;

  expect(stream.semantic.ts).toMatchObject({ resource: "ticksStream", method: "list" });
  expect(stream.semantic.py).toMatchObject({ resource: "ticks_stream", method: "list" });
  expect(stream.cli).toEqual({ resource: "ticks-stream", command: "list" });
  expect(stream.mcp).toEqual({ resource: "ticksStream", verb: "list" });
  expect(stream.docs).toEqual({ resource: "ticksStream", method: "list" });
  // The SDK bindings come from the kit's surface manifest (design-pr6 6.8 b), not the source text.
  const manifest = JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: Array<{ operationId: string; streaming: boolean; ts?: { path: string[] }; python?: { path: string[] } }> };
  expect(manifest.operations.find((operation) => operation.operationId === "streamTicks")).toMatchObject({
    streaming: true,
    ts: { path: ["ticksStream", "list"] },
    python: { path: ["ticks_stream", "list"] },
  });
  expect(readCliSpec(files["cli.ts"] ?? "")?.commands.find((command) => command.key === "ticks-stream list")?.output).toBe("stream");
  // The CLI shows the namespace in kebab-case; the camelCase spelling still runs (#84).
  expect(readCliSpec(files["cli.ts"] ?? "")?.resources.find((resource) => resource.name === "ticks-stream")?.aliases).toEqual(["ticksStream"]);
  expect(readMcpCatalog(files["mcp.ts"] ?? "").find((entry) => entry.operationId === "streamTicks")).toMatchObject({ resource: "ticksStream", verb: "list" });
  // The README quickstart only shows a safe, runnable non-stream call, so the
  // stream namespace is pinned through its row in the API reference index instead.
  expect(files["api.md"]).toContain("| [`list`](reference/ticks-stream.md#list) | `GET /ticks/stream` |");
  expect(JSON.parse(files["surface-manifest.json"] ?? "")).toEqual(plan);
});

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

describe("generated SSE clients", () => {
  it("rejects a declared SSE operation when the server returns JSON in TypeScript and Python", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "wrong-protocol" });
      response.end(JSON.stringify({ ok: true }));
    });
    const url = await listenOn(server);
    try {
      const { client, mod } = await tsClient(ir, { baseUrl: url });
      await expect(client.ticksStream.list()).rejects.toBeInstanceOf(mod.ResponseDecodeError as new () => Error);
      const result = await runPythonProbe(writeKit(), `
import asyncio
from sdk import TickerClient, AsyncTickerClient, ResponseDecodeError

try:
    TickerClient(base_url=${JSON.stringify(url)}).ticks_stream.list()
    sync = None
except ResponseDecodeError as error:
    sync = {"kind": error.kind, "status": error.status}

async def run_async():
    try:
        await AsyncTickerClient(base_url=${JSON.stringify(url)}).ticks_stream.list()
        return None
    except ResponseDecodeError as error:
        return {"kind": error.kind, "status": error.status}

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ sync: { kind: "decode", status: 200 }, async: { kind: "decode", status: 200 } });
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 30_000);

  it("decodes every event of a finished event-stream response", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end("id: valid\ndata: {\"seq\":1}\n\n");
    });
    const url = await listenOn(server);
    try {
      const { client } = await tsClient(ir, { baseUrl: url });
      const events: unknown[] = [];
      for await (const event of await client.ticksStream.list()) events.push(event);
      expect(events).toEqual([{ seq: 1 }]);
      const result = await runPythonProbe(writeKit(), `
import asyncio
from sdk import TickerClient, AsyncTickerClient

sync = list(TickerClient(base_url=${JSON.stringify(url)}).ticks_stream.list())
async def run_async():
    stream = await AsyncTickerClient(base_url=${JSON.stringify(url)}).ticks_stream.list()
    return [event async for event in stream]
print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ sync: [{ seq: 1 }], async: [{ seq: 1 }] });
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 30_000);

  it("keeps Python resume cursors on each concurrent stream object", async () => {
    let sequence = 0;
    const server = createServer((_request, response) => {
      const id = String.fromCharCode("a".charCodeAt(0) + sequence++);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`id: ${id}\ndata: {"id":"${id}"}\n\n`);
    });
    const url = await listenOn(server);
    try {
      const result = await runPythonProbe(writeKit(), `
import asyncio
from sdk import TickerClient, AsyncTickerClient

client = TickerClient(base_url=${JSON.stringify(url)})
first = client.ticks_stream.list()
second = client.ticks_stream.list()
with first, second:
    next(iter(first))
    next(iter(second))
sync = [first.last_event_id, second.last_event_id]

async def run_async():
    client = AsyncTickerClient(base_url=${JSON.stringify(url)})
    first = await client.ticks_stream.list()
    second = await client.ticks_stream.list()
    async with first, second:
        await first.__aiter__().__anext__()
        await second.__aiter__().__anext__()
    await client.close()
    return [first.last_event_id, second.last_event_id]

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ sync: ["a", "b"], async: ["c", "d"] });
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 30_000);

  it("maps stalled iterator reads to SDK timeout errors and closes the stream", async () => {
    const held: ServerResponse[] = [];
    const server = createServer((_request, response) => {
      held.push(response);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
    });
    const url = await listenOn(server);
    try {
      const { client, mod } = await tsClient(ir, { baseUrl: url, timeout: 40 });
      const stream = await client.ticksStream.list();
      await expect(stream[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(mod.TimeoutError as new () => Error);
      const result = await runPythonProbe(writeKit(), `
import asyncio
from sdk import TickerClient, AsyncTickerClient, ApiTimeoutError

try:
    with TickerClient(base_url=${JSON.stringify(url)}, timeout=0.04, max_retries=0).ticks_stream.list() as stream:
        next(iter(stream))
    sync = None
except ApiTimeoutError as error:
    sync = [error.kind, stream.response.is_closed]

async def run_async():
    try:
        stream = await AsyncTickerClient(base_url=${JSON.stringify(url)}, timeout=0.04, max_retries=0).ticks_stream.list()
        async with stream:
            await stream.__aiter__().__anext__()
    except ApiTimeoutError as error:
        return [error.kind, stream.response.is_closed]

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ sync: ["timeout", true], async: ["timeout", true] });
    } finally {
      for (const response of held) response.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 30_000);

  it("yields a TypeScript event before the stream closes", async () => {
    const server = await holdOpen();
    try {
      const { client } = await tsClient(ir, { baseUrl: server.url });
      const seen: unknown[] = [];
      for await (const event of await client.ticksStream.list()) {
        seen.push(event);
        break;
      }
      expect(seen).toEqual([{ seq: 1 }]);
    } finally {
      await server.close();
    }
  }, 20_000);

  it("yields a Python event before the stream closes, sync and async", async () => {
    const server = await holdOpen();
    try {
      const result = await runPythonProbe(writeKit(), `
import asyncio
from sdk import TickerClient, AsyncTickerClient

stream = TickerClient(base_url=${JSON.stringify(server.url)}).ticks_stream.list()
for event in stream:
    sync = {"event": event, "last_event_id": stream.last_event_id}
    break

async def run_managed():
    stream = await AsyncTickerClient(base_url=${JSON.stringify(server.url)}).ticks_stream.list()
    async with stream:
        async for event in stream:
            return {"event": event, "last_event_id": stream.last_event_id}
    return None

async def run_abandoned():
    # A consumer that walks away mid-iteration. The async generator is finalised
    # later, possibly in another task, so nothing here may hold a cancel scope.
    stream = await AsyncTickerClient(base_url=${JSON.stringify(server.url)}).ticks_stream.list()
    async for event in stream:
        return {"event": event, "last_event_id": stream.last_event_id}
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

  // A POST stream is the create method of its namespace (surface-manifest.v2.json).
  it("sends the body from the TypeScript stream method", async () => {
    const server = await echoRequest();
    try {
      const { client } = await tsClient(postIr, { baseUrl: server.url });
      let seen = false;
      for await (const event of await client.ticksStream.create({ prompt: "hi" })) {
        expect(JSON.parse((event as { body: string }).body)).toEqual({ prompt: "hi" });
        expect((event as { accept: string }).accept).toBe("text/event-stream");
        seen = true;
        break;
      }
      expect(seen).toBe(true);
    } finally {
      await server.close();
    }
  }, 20_000);

  it("sends the body from both Python stream methods", async () => {
    const server = await echoRequest();
    try {
      const result = await runPythonProbe(writeKit(postIr), `
import asyncio
from sdk import PosterClient, AsyncPosterClient

for event in PosterClient(base_url=${JSON.stringify(server.url)}).ticks_stream.create(prompt="hi"):
    sync = json.loads(event["body"])
    break

async def run_async():
    stream = await AsyncPosterClient(base_url=${JSON.stringify(server.url)}).ticks_stream.create(prompt="hi")
    async with stream:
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
    // One server each, because both count their opens.
    const syncServer = await flakyOpen();
    const asyncServer = await flakyOpen();
    try {
      const result = await runPythonProbe(writeKit(), `
import asyncio
from sdk import TickerClient, AsyncTickerClient

for event in TickerClient(base_url=${JSON.stringify(syncServer.url)}).ticks_stream.list():
    sync = event
    break

async def run_async():
    stream = await AsyncTickerClient(base_url=${JSON.stringify(asyncServer.url)}).ticks_stream.list()
    async with stream:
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
  it("keeps a GET stream whose optional body cannot be sent, and names the dropped body", () => {
    const getBodyIr = parseOpenApi("get-body.json", getBodySpec);
    const [op] = getBodyIr.resources.flatMap((resource) => resource.operations);
    expect(op?.id).toBe("streamTicks");
    expect(op?.body).toBeUndefined();
    expect(getBodyIr.omitted).toBeUndefined();
    expect(getBodyIr.degraded).toMatchObject([
      {
        method: "get",
        path: "/ticks/stream",
        construct: "operation.getBody",
        severity: "degraded",
        pointer: "#/paths/~1ticks~1stream/get/requestBody",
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
    const server = await finiteSse("id: next\ndata: {\"seq\":1}\n\n");
    try {
      const { client } = await tsClient(ir, { baseUrl: server.url });
      for await (const _event of await client.ticksStream.list({ headers: { "last-event-id": "ts-resume" } })) break;
      for await (const _event of await client.ticksStream.list()) break;

      const result = await runPythonProbe(writeKit(), `
import asyncio
from sdk import TickerClient, AsyncTickerClient

client = TickerClient(base_url=${JSON.stringify(server.url)})
for _event in client.ticks_stream.list(extra_headers={"Last-Event-ID": "sync-resume"}):
    break
for _event in client.ticks_stream.list():
    break

async def run_async():
    client = AsyncTickerClient(base_url=${JSON.stringify(server.url)})
    async for _event in await client.ticks_stream.list(extra_headers={"Last-Event-ID": "async-resume"}):
        break
    async for _event in await client.ticks_stream.list():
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
  it("closes the response when a stream used without with is iterated to its end", async () => {
    const server = await finiteSse("data: {\"seq\":1}\n\n");
    try {
      const result = await runPythonProbe(writeKit(), `
import asyncio
from sdk import TickerClient, AsyncTickerClient

stream = TickerClient(base_url=${JSON.stringify(server.url)}).ticks_stream.list()
sync = {"events": list(stream), "closed": stream.response.is_closed}

async def run_async():
    stream = await AsyncTickerClient(base_url=${JSON.stringify(server.url)}).ticks_stream.list()
    events = [event async for event in stream]
    return {"events": events, "closed": stream.response.is_closed}

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout.trim())).toEqual({
        sync: { events: [{ seq: 1 }], closed: true },
        async: { events: [{ seq: 1 }], closed: true },
      });
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("SSE field whitespace", () => {
  it("preserves data whitespace identically in TypeScript and both Python clients", async () => {
    const server = await finiteSse("data:  leading\n\n");
    try {
      const { client } = await tsClient(ir, { baseUrl: server.url });
      const tsEvents: unknown[] = [];
      for await (const event of await client.ticksStream.list()) tsEvents.push(event);

      const result = await runPythonProbe(writeKit(), `
import asyncio
from sdk import TickerClient, AsyncTickerClient

sync = list(TickerClient(base_url=${JSON.stringify(server.url)}).ticks_stream.list())

async def run_async():
    stream = await AsyncTickerClient(base_url=${JSON.stringify(server.url)}).ticks_stream.list()
    return [event async for event in stream]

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
