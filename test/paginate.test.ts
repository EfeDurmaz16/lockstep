import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compare, runHttp, runPython, runTs, type Observation, type Step } from "../src/harness.js";
import { compareWalks, cursorFromPage, duplicateIds, itemsFromPage, walkGetPages, walkLastIdAfter, walkPagesFrom } from "../src/paginate.js";
import { carriesIdentity, listItemsPath } from "../src/schema.js";
import type { Schema } from "../src/ir.js";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { spawnPython } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";
import { startReferenceServer } from "../src/serve.js";
import { detectionRates } from "../src/detect.js";
import { liveHostReachable, warnOfflineSkip } from "./helpers/live-host.js";

async function serve(
  handler: (url: URL, res: import("node:http").ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    handler(new URL(req.url ?? "/", "http://127.0.0.1"), res);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}

function strictCompile(file: string): void {
  // The kit's sources import with .ts specifiers, as its own tsconfig.sdk.json allows (design-pr6 1.3).
  const program = ts.createProgram({
    rootNames: [file],
    options: {
      allowImportingTsExtensions: true,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  expect(
    diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
  ).toEqual([]);
}

function runPythonProbe(dir: string, code: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawnPython(["-c", code], {
      cwd: dir,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error("python pagination probe timed out"));
    }, 30_000);
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
  });
}

function walkObs(step: string, walk: { ids: string[]; pages: number }, surface: Observation["surface"] = "http"): Observation {
  return {
    surface,
    step,
    ok: true,
    status: 200,
    value: { items: walk.ids.slice(0, 3).map((id) => ({ id })) },
    request: { method: "GET", url: "http://127.0.0.1/blocks", headers: {} },
    response: { status: 200, headers: { "content-type": "application/json" }, body: {} },
    walk,
  };
}

function runGeneratedPython(
  dir: string,
  className: string,
  baseUrl: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const script = join(dir, "_cursor_probe.py");
  writeFileSync(script, `import json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
import sdk
client = sdk.${className}(base_url=${JSON.stringify(baseUrl)})
print(json.dumps([row.to_dict() for row in client.things.list(limit=1)]))
`);
  return new Promise((resolvePromise, reject) => {
    const child = spawnPython([script], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolvePromise({ status, stdout, stderr }));
  });
}

/** The kit's compiled TypeScript entry (design-pr6 1.3); sdk.ts is a re-export of the module tree. */
function transpile(dir: string): string {
  return join(dir, "dist/sdk/index.mjs");
}

describe("pagination walk", () => {
  it("stays quiet when HTTP and the client walk the same ids", () => {
    const walk = { ids: ["blk_6", "blk_5", "blk_4", "blk_3", "blk_2", "blk_1"], pages: 2 };
    const report = compare([walkObs("list", walk)], [walkObs("list", walk, "ts")], {});
    expect(report.ok).toBe(true);
    expect(compareWalks(walk, walk)).toBeUndefined();
  });

  it("flags last-id-as-after duplicates on a descending list (wd-050)", async () => {
    const server = await serve((url, res) => {
      const after = url.searchParams.get("after");
      const all = ["blk_6", "blk_5", "blk_4", "blk_3", "blk_2", "blk_1"];
      let ids: string[];
      let next: string | null;
      if (!after) {
        ids = all.slice(0, 3);
        next = "blk_3";
      } else if (after === "blk_3") {
        ids = all.slice(3);
        next = null;
      } else if (after === "blk_4") {
        ids = ["blk_4", "blk_3", "blk_2"];
        next = "blk_1";
      } else {
        ids = [];
        next = null;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items: ids.map((id) => ({ id })), next_cursor: next }));
    });
    try {
      const start = `${server.url}/blocks?limit=3`;
      const pagination = { style: "cursor" as const, param: "after", itemsPath: "$.items", cursorPath: "$.next_cursor" };
      const http = await walkGetPages(start, { maxPages: 3, itemsPath: "$.items", pagination });
      const client = await walkLastIdAfter(start, { maxPages: 3, itemsPath: "$.items" });
      expect(http.ids).toEqual(["blk_6", "blk_5", "blk_4", "blk_3", "blk_2", "blk_1"]);
      expect(duplicateIds(http.ids)).toEqual([]);
      expect(duplicateIds(client.ids)).toContain("blk_4");
      const report = compare([walkObs("list", http)], [walkObs("list", client, "ts")], {});
      expect(report.mismatches[0]?.cause).toMatch(/pagination: duplicate ids blk_4/);
    } finally {
      await server.close();
    }
  });

  it("walks Harbor listAll and matches HTTP", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-pagewalk-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const server = await startReferenceServer(ir);
    try {
      const steps: Step[] = [{ name: "list orders", operationId: "listOrders", args: {}, query: { limit: 2 }, walkPages: 3 }];
      const http = await runHttp(ir, steps, { baseUrl: server.url, token: server.token });
      const tsClient = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, {
        baseUrl: server.url,
        token: server.token,
      });
      const report = compare(http, tsClient, ir.schemas);
      expect(report.ok).toBe(true);
      expect(http[0]?.walk?.ids.length).toBe(5);
      expect(tsClient[0]?.walk?.ids).toEqual(http[0]?.walk?.ids);
      // design-pr6 6.8: listAll is gone; a native list collects with a required bound, toArray({ limit }) (b).
      const mod = await import(pathToFileURL(transpile(dir)).href);
      const client = new mod[clientClassName(ir)]({ baseUrl: server.url, apiKey: server.token });
      const rows: unknown[] = await client.orders.list({ limit: 2 }).toArray({ limit: 100 });
      expect(rows.length).toBe(5);
    } finally {
      await server.close();
    }
  });

  it("walks two PokeAPI list pages without duplicates", async ({ skip }) => {
    if (!(await liveHostReachable("pokeapi.co"))) {
      warnOfflineSkip("pokeapi.co", "paginate walk; trust live GET");
      skip();
    }
    const walk = await walkGetPages("https://pokeapi.co/api/v2/pokemon?limit=2", {
      maxPages: 2,
      itemsPath: "$.results",
    });
    expect(walk.pages).toBe(2);
    expect(walk.ids.length).toBe(4);
    expect(duplicateIds(walk.ids)).toEqual([]);
    expect(compareWalks(walk, walk)).toBeUndefined();
  });
});

describe("detection headline", () => {
  it("counts wd-050 as full after pagination walk", () => {
    const incidents = JSON.parse(readFileSync(resolve("experiments/research/incidents.json"), "utf8")) as Array<{
      id: string;
      detect_today: string;
    }>;
    expect(incidents.find((row) => row.id === "wd-050")?.detect_today).toBe("yes");
    expect(detectionRates(incidents, 70)).toMatchObject({
      n: 70,
      full: 30,
      partial: 21,
      miss: 19,
      fullPct: 43,
      partialPct: 30,
    });
  });
});

describe("paginator query shape", () => {
  const specWithoutLimit = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Nolimit", version: "1.0.0" },
    servers: [{ url: "https://nolimit.example" }],
    paths: {
      "/things": {
        get: {
          operationId: "listThings",
          parameters: [{ in: "query", name: "after", schema: { type: "string" } }],
          responses: {
            "200": {
              description: "ok",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      data: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } },
                      nextCursor: { type: "string" },
                    },
                    required: ["data", "nextCursor"],
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  // design-pr6 6.8: these read the old sdk text for paginateThings and "limit": limit; they now walk the kit over
  // a socket and read the query each client sent (b).
  async function walkQueries(spec: string, name: string, tsParams: string, pyArgs: string): Promise<string[]> {
    const ir = parseOpenApi(name, spec);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-limit-shape-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const queries: string[] = [];
    const server = await serve((url, res) => {
      queries.push(url.search);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(url.searchParams.get("after") === "c2" ? { data: [{ id: "b" }], nextCursor: "" } : { data: [{ id: "a" }], nextCursor: "c2" }));
    });
    try {
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<string, new (options: { baseUrl: string }) => { things: { list(params?: object): AsyncIterable<{ id: string }> } }>;
      const client = new mod[clientClassName(ir)]!({ baseUrl: server.url });
      const ids: string[] = [];
      for await (const row of client.things.list(JSON.parse(tsParams) as object)) ids.push(row.id);
      expect(ids).toEqual(["a", "b"]);
      const python = await runPythonProbe(dir, `import json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
import sdk
print(json.dumps([row.id for row in sdk.${clientClassName(ir)}(base_url=${JSON.stringify(server.url)}).things.list(${pyArgs})]))
`);
      expect(python.status, python.stderr).toBe(0);
      expect(JSON.parse(python.stdout)).toEqual(["a", "b"]);
    } finally {
      await server.close();
    }
    return queries;
  }

  it("does not send a limit the spec never declared", async () => {
    const queries = await walkQueries(specWithoutLimit, "nolimit.json", "{}", "");
    expect(queries).toHaveLength(4);
    expect(queries.some((query) => query.includes("limit"))).toBe(false);
  }, 60_000);

  it("still sends the limit the spec does declare", async () => {
    const withLimit = specWithoutLimit.replace(
      '{"in":"query","name":"after","schema":{"type":"string"}}',
      '{"in":"query","name":"after","schema":{"type":"string"}},{"in":"query","name":"limit","schema":{"type":"integer"}}',
    );
    const queries = await walkQueries(withLimit, "limit.json", '{"limit":1}', "limit=1");
    expect(queries).toEqual(["?limit=1", "?limit=1&after=c2", "?limit=1", "?limit=1&after=c2"]);
  }, 60_000);

  it("terminates no-limit page paginators from declared continuations without losing progress", async () => {
    const pageOperation = (operationId: string, nextField: "nextPage" | "next_page") => ({
      get: {
        operationId,
        parameters: [{ in: "query", name: "page", schema: { type: "integer" } }],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    data: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: { id: { type: "string" } },
                        required: ["id"],
                      },
                    },
                    [nextField]: { type: "integer", nullable: true },
                  },
                  required: ["data", nextField],
                },
              },
            },
          },
        },
      },
    });
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Page pagination", version: "1.0.0" },
      paths: {
        "/camel-things": pageOperation("listCamelThings", "nextPage"),
        "/snake-things": pageOperation("listSnakeThings", "next_page"),
        "/stuck-things": pageOperation("listStuckThings", "nextPage"),
      },
    });
    const ir = parseOpenApi("page-pagination.json", spec);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-no-limit-page-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));

    const calls: string[] = [];
    const server = await serve((url, res) => {
      calls.push(url.toString());
      if (url.searchParams.has("limit")) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end('{"error":"phantom limit"}');
        return;
      }
      const page = Number(url.searchParams.get("page"));
      const snake = url.pathname === "/snake-things";
      const stuck = url.pathname === "/stuck-things";
      if (!stuck && page > 2) {
        res.writeHead(409, { "content-type": "application/json" });
        res.end('{"error":"requested past declared terminal page"}');
        return;
      }
      const next = stuck ? page : page === 1 ? 2 : null;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: `${url.pathname}:${page}` }], [snake ? "next_page" : "nextPage"]: next }));
    });

    const expectedCalls = [
      "/camel-things?page=1",
      "/camel-things?page=2",
      "/snake-things?page=1",
      "/snake-things?page=2",
      "/stuck-things?page=1",
    ];
    try {
      const mod = await import(pathToFileURL(transpile(dir)).href);
      const client = new mod[clientClassName(ir)]({ baseUrl: server.url });
      const collect = async (rows: AsyncIterable<{ id: string }>): Promise<string[]> => {
        const ids: string[] = [];
        for await (const row of rows) ids.push(row.id);
        return ids;
      };
      expect(await collect(client.camelThings.list())).toEqual(["/camel-things:1", "/camel-things:2"]);
      expect(await collect(client.snakeThings.list())).toEqual(["/snake-things:1", "/snake-things:2"]);
      expect(await collect(client.stuckThings.list())).toEqual(["/stuck-things:1"]);
      expect(await collect(client.camelThings.list({ page: 2 }))).toEqual(["/camel-things:2"]);
      expect(calls.map((call) => new URL(call).pathname + new URL(call).search)).toEqual([
        ...expectedCalls,
        "/camel-things?page=2",
      ]);

      calls.length = 0;
      const className = clientClassName(ir);
      const python = await runPythonProbe(
        dir,
        `import asyncio, json, sdk

def sync_rows():
    client = sdk.${className}(base_url=${JSON.stringify(server.url)})
    return [
        [row.id for row in client.camel_things.list()],
        [row.id for row in client.snake_things.list()],
        [row.id for row in client.stuck_things.list()],
        [row.id for row in client.camel_things.list(page=2)],
    ]

async def async_rows():
    client = sdk.Async${className}(base_url=${JSON.stringify(server.url)})
    return [
        [row.id async for row in client.camel_things.list()],
        [row.id async for row in client.snake_things.list()],
        [row.id async for row in client.stuck_things.list()],
        [row.id async for row in client.camel_things.list(page=2)],
    ]

print(json.dumps({"sync": sync_rows(), "async": asyncio.run(async_rows())}))
`,
      );
      expect(python.status, python.stderr).toBe(0);
      expect(JSON.parse(python.stdout)).toEqual({
        sync: [
          ["/camel-things:1", "/camel-things:2"],
          ["/snake-things:1", "/snake-things:2"],
          ["/stuck-things:1"],
          ["/camel-things:2"],
        ],
        async: [
          ["/camel-things:1", "/camel-things:2"],
          ["/snake-things:1", "/snake-things:2"],
          ["/stuck-things:1"],
          ["/camel-things:2"],
        ],
      });
      expect(calls.map((call) => new URL(call).pathname + new URL(call).search)).toEqual([
        ...expectedCalls,
        "/camel-things?page=2",
        ...expectedCalls,
        "/camel-things?page=2",
      ]);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("cursor zero and repeated cursor termination", () => {
  it("refuses pagination redirects before credentials can reach another origin", async () => {
    let foreignCalls = 0;
    const foreign = await serve((_url, res) => {
      foreignCalls += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "leaked" }], next: null }));
    });
    const origin = await serve((url, res) => {
      if (url.searchParams.get("cursor") === "next") {
        res.writeHead(302, { location: `${foreign.url}/things` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "first" }], next_cursor: "next" }));
    });
    try {
      const walk = await walkGetPages(`${origin.url}/things`, {
        maxPages: 3,
        itemsPath: "$.data",
        pagination: { style: "cursor", param: "cursor", itemsPath: "$.data", cursorPath: "$.next_cursor" },
        headers: {
          authorization: "Bearer redirect-secret",
          cookie: "session=redirect-cookie",
          "x-api-key": "redirect-api-key",
        },
      });
      expect(walk.ids).toEqual(["first"]);
      expect(walk.pages).toBe(1);
      expect(foreignCalls).toBe(0);
    } finally {
      await origin.close();
      await foreign.close();
    }
  });

  it("does not forward pagination headers to a cross-origin continuation", async () => {
    let foreignCalls = 0;
    const foreign = await serve((_url, res) => {
      foreignCalls += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "leaked" }], next: null }));
    });
    const origin = await serve((_url, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "first" }], next: `${foreign.url}/things` }));
    });
    try {
      const walk = await walkGetPages(`${origin.url}/things`, {
        maxPages: 3,
        itemsPath: "$.data",
        headers: { authorization: "Bearer must-not-leave-origin" },
      });
      expect(walk).toEqual({
        ids: ["first"],
        pages: 1,
        items: ["5927e236febd2ea70b7e775ab1aed80761ba2c03e9113e027bfcef5bd1a5215b"],
      });
      expect(foreignCalls).toBe(0);
    } finally {
      await origin.close();
      await foreign.close();
    }
  });

  it("stops a multi-node cursor cycle before fetching the first cursor twice", async () => {
    const calls: string[] = [];
    const server = await serve((url, res) => {
      calls.push(url.searchParams.get("cursor") ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "b" }], next_cursor: "A" }));
    });
    try {
      const pagination = { style: "cursor" as const, param: "cursor", itemsPath: "$.data", cursorPath: "$.next_cursor" };
      const walk = await walkPagesFrom(
        `${server.url}/things?cursor=A`,
        { data: [{ id: "a" }], next_cursor: "B" },
        { maxPages: 5, itemsPath: "$.data", pagination },
      );
      expect(walk).toEqual({
        ids: ["a", "b"],
        pages: 2,
        items: [
          "8489a5deb454a360345c7868bca8672de92b446caf3d3b014af6a56e3d549d30",
          "84a91dee31459ddf46933a42288dfd0ff0fb2a3aae2cc0e6ef84135c8cdd5f71",
        ],
      });
      expect(calls).toEqual(["B"]);
    } finally {
      await server.close();
    }
  });

  it("keeps numeric zero, stops repeats, and shares continuation semantics with the harness", async () => {
    const ir = parseOpenApi("zero-cursor.json", JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Zero cursor", version: "1.0.0" },
      paths: {
        "/things": {
          get: {
            operationId: "listThings",
            parameters: [
              { in: "query", name: "cursor", schema: { type: "integer" } },
              { in: "query", name: "limit", schema: { type: "integer" } },
            ],
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        data: {
                          type: "array",
                          items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
                        },
                        next_cursor: { type: "integer", nullable: true },
                      },
                      required: ["data", "next_cursor"],
                    },
                  },
                },
              },
            },
          },
        },
      },
    }));
    const op = ir.resources.flatMap((resource) => resource.operations).find((candidate) => candidate.id === "listThings");
    if (!op?.pagination) throw new Error("listThings pagination missing");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-zero-cursor-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));
    const calls: string[] = [];
    const server = await serve((url, res) => {
      calls.push(url.pathname + url.search);
      const second = url.searchParams.get("cursor") === "0";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: second ? "second" : "first" }], next_cursor: 0 }));
    });
    try {
      const walked = await walkGetPages(`${server.url}/things?limit=1`, {
        maxPages: 5,
        itemsPath: op.pagination.itemsPath,
        pagination: op.pagination,
      });
      expect(walked).toEqual({
        ids: ["first", "second"],
        pages: 2,
        items: [
          "5927e236febd2ea70b7e775ab1aed80761ba2c03e9113e027bfcef5bd1a5215b",
          "5893766bdb22a8b15088f09e8c160f80ea5d63d8163cf6293352bfa41913da5f",
        ],
      });
      expect(calls).toEqual(["/things?limit=1", "/things?limit=1&cursor=0"]);

      calls.length = 0;
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<
        string,
        new (options: { baseUrl: string }) => {
          things: { paginate: (query?: { cursor?: number; limit?: number }) => AsyncIterable<{ id: string }> };
        }
      >;
      const Client = mod[clientClassName(ir)];
      if (!Client) throw new Error(`missing ${clientClassName(ir)}`);
      const collect = async (rows: AsyncIterable<{ id: string }>) => {
        const ids: string[] = [];
        for await (const row of rows) ids.push(row.id);
        return ids;
      };
      expect(await collect(new Client({ baseUrl: server.url }).things.paginate({ limit: 1 }))).toEqual(["first", "second"]);

      const className = clientClassName(ir);
      const python = await runPythonProbe(dir, `import asyncio, json, sdk

def sync_rows():
    return [row.id for row in sdk.${className}(base_url=${JSON.stringify(server.url)}).things.list(limit=1)]

async def async_rows():
    client = sdk.Async${className}(base_url=${JSON.stringify(server.url)})
    return [row.id async for row in client.things.list(limit=1)]

print(json.dumps({"sync": sync_rows(), "async": asyncio.run(async_rows())}))
`);
      expect(python.status, python.stderr).toBe(0);
      expect(JSON.parse(python.stdout)).toEqual({ sync: ["first", "second"], async: ["first", "second"] });

      calls.length = 0;
      const shortWalk = await walkGetPages(`${server.url}/things?limit=2`, {
        maxPages: 5,
        itemsPath: op.pagination.itemsPath,
        pagination: op.pagination,
      });
      expect(shortWalk).toEqual({
        ids: ["first", "second"],
        pages: 2,
        items: [
          "5927e236febd2ea70b7e775ab1aed80761ba2c03e9113e027bfcef5bd1a5215b",
          "5893766bdb22a8b15088f09e8c160f80ea5d63d8163cf6293352bfa41913da5f",
        ],
      });
      expect(await collect(new Client({ baseUrl: server.url }).things.paginate({ limit: 2 }))).toEqual(["first", "second"]);
      const shortPython = await runPythonProbe(dir, `import json, sdk
client = sdk.${className}(base_url=${JSON.stringify(server.url)})
print(json.dumps([row.id for row in client.things.list(limit=2)]))
`);
      expect(shortPython.status, shortPython.stderr).toBe(0);
      expect(JSON.parse(shortPython.stdout)).toEqual(["first", "second"]);
      expect(calls).toEqual([
        "/things?limit=2",
        "/things?limit=2&cursor=0",
        "/things?limit=2",
        "/things?limit=2&cursor=0",
        "/things?limit=2",
        "/things?limit=2&cursor=0",
      ]);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("cursor field names", () => {
  it("reads a camelCase cursor the spec did not declare", () => {
    expect(cursorFromPage({ data: [], nextCursor: "abc" })).toBe("abc");
    expect(cursorFromPage({ data: [], nextPageToken: "tok" })).toBe("tok");
    expect(cursorFromPage({ data: [], pagination: { nextCursor: "nested" } })).toBe("nested");
  });

  it("still prefers the path the spec names", () => {
    expect(cursorFromPage({ nextCursor: "guessed", after: "named" }, "$.after")).toBe("named");
  });

  it("treats a terminal declared cursor as final instead of guessing", () => {
    expect(cursorFromPage({ after: null, nextCursor: "guessed" }, "$.after")).toBeUndefined();
    expect(cursorFromPage({ after: "", nextCursor: "guessed" }, "$.after")).toBeUndefined();
  });

  it("keeps reading the snake_case envelopes it always read", () => {
    expect(cursorFromPage({ next_cursor: "snake" })).toBe("snake");
    expect(cursorFromPage({ cursor: "bare" })).toBe("bare");
    expect(cursorFromPage({ pagination: { next: "link" } })).toBe("link");
  });

  it("walks an undeclared shared cursor name in generated TypeScript and Python", async () => {
    const seen: string[] = [];
    const server = await serve((url, res) => {
      const after = url.searchParams.get("after");
      seen.push(after ?? "");
      const second = after === "tok";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        data: [{ id: second ? "two" : "one" }],
        nextPageToken: second ? null : "tok",
      }));
    });
    const ir = parseOpenApi("cursor-contract.json", JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Cursor Contract", version: "1.0.0" },
      servers: [{ url: "https://cursor-contract.example" }],
      paths: {
        "/things": {
          get: {
            operationId: "listThings",
            parameters: [
              { in: "query", name: "after", schema: { type: "string" } },
              { in: "query", name: "limit", schema: { type: "integer" } },
            ],
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        data: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: { id: { type: "string" } },
                            required: ["id"],
                          },
                        },
                      },
                      required: ["data"],
                    },
                  },
                },
              },
            },
          },
        },
      },
    }));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-cursor-contract-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    try {
      const className = clientClassName(ir);
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<
        string,
        new (opts: { baseUrl: string }) => {
          things: { paginate: (query: { limit: number }) => AsyncIterable<{ id: string }> };
        }
      >;
      const Client = mod[className];
      if (!Client) throw new Error(`missing ${className}`);
      const client = new Client({ baseUrl: server.url });
      const tsRows: Array<{ id: string }> = [];
      for await (const row of client.things.paginate({ limit: 1 })) tsRows.push(row);
      const py = await runGeneratedPython(dir, className, server.url);
      expect(py.status, py.stderr).toBe(0);
      const pyRows = JSON.parse(py.stdout) as Array<{ id: string }>;
      expect({ tsRows, pyRows }).toEqual({
        tsRows: [{ id: "one" }, { id: "two" }],
        pyRows: [{ id: "one" }, { id: "two" }],
      });
      expect(seen).toEqual(["", "tok", "", "tok"]);
    } finally {
      await server.close();
    }
  }, 20_000);
});

describe("declared items path", () => {
  it("yields the rows PokeAPI declares under $.results", async () => {
    const ir = parseOpenApi("pokeapi-slice", readFileSync(resolve("test/fixtures/pokeapi-slice.yaml"), "utf8"));
    expect(ir.resources[0]?.operations[0]?.pagination?.itemsPath).toBe("$.results");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-items-path-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    // One complete page: PokeAPI ends a walk with next null, and the generated client
    // does not read a top-level next as a cursor. This pins the row read, not the advance.
    const server = await serve((_url, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        count: 2,
        next: null,
        previous: null,
        results: [
          { name: "bulbasaur", url: "https://pokeapi.co/api/v2/pokemon/1/" },
          { name: "ivysaur", url: "https://pokeapi.co/api/v2/pokemon/2/" },
        ],
      }));
    });
    try {
      const className = clientClassName(ir);
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<
        string,
        new (opts: { baseUrl: string }) => {
          pokemon: { paginate: (query: { limit: number }) => AsyncIterable<{ name: string }> };
        }
      >;
      const Client = mod[className];
      if (!Client) throw new Error(`missing ${className}`);
      const tsRows: string[] = [];
      for await (const row of new Client({ baseUrl: server.url }).pokemon.paginate({ limit: 2 })) tsRows.push(row.name);
      const python = await runPythonProbe(dir, `import asyncio, json, sdk

def sync_rows():
    client = sdk.${className}(base_url=${JSON.stringify(server.url)})
    return [row.name for row in client.pokemon.list(limit=2)]

async def async_rows():
    client = sdk.Async${className}(base_url=${JSON.stringify(server.url)})
    return [row.name async for row in client.pokemon.list(limit=2)]

print(json.dumps({"sync": sync_rows(), "async": asyncio.run(async_rows())}))
`);
      expect(python.status, python.stderr).toBe(0);
      expect({ ts: tsRows, ...JSON.parse(python.stdout) }).toEqual({
        ts: ["bulbasaur", "ivysaur"],
        sync: ["bulbasaur", "ivysaur"],
        async: ["bulbasaur", "ivysaur"],
      });
    } finally {
      await server.close();
    }
  }, 60_000);

  it("walks a nested items path in TypeScript and Python", async () => {
    const ir = parseOpenApi("nested-items.json", JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Nested Items", version: "1.0.0" },
      paths: {
        "/entries": {
          get: {
            operationId: "listEntries",
            // The declared nested items path reaches the native kit through a pagination hint: the native emitters
            // read the graph, never the legacy IR (design-pr6 0.2), so mutating ir.pagination no longer reaches them (b).
            "x-fern-pagination": { cursor: "$request.cursor", next_cursor: "$response.next_cursor", results: "$response.page.entries" },
            parameters: [{ in: "query", name: "cursor", schema: { type: "string" } }],
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["page"],
                      properties: {
                        page: {
                          type: "object",
                          required: ["entries"],
                          properties: {
                            entries: {
                              type: "array",
                              items: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
                            },
                          },
                        },
                        next_cursor: { type: "string", nullable: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }));
    // The shape pass only names top-level arrays today; the hint carries a nested path, and the emitter has to
    // honour it instead of guessing a key.
    const listEntries = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "listEntries");
    if (!listEntries?.pagination) throw new Error("listEntries is not paginated");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-nested-items-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));
    const server = await serve((url, res) => {
      const second = url.searchParams.get("cursor") === "tok";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        page: { entries: [{ id: second ? "two" : "one" }] },
        next_cursor: second ? null : "tok",
      }));
    });
    try {
      const className = clientClassName(ir);
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<
        string,
        new (opts: { baseUrl: string }) => {
          entries: { paginate: (query?: Record<string, string>) => AsyncIterable<{ id: string }> };
        }
      >;
      const Client = mod[className];
      if (!Client) throw new Error(`missing ${className}`);
      const tsRows: string[] = [];
      for await (const row of new Client({ baseUrl: server.url }).entries.paginate()) tsRows.push(row.id);
      const python = await runPythonProbe(dir, `import asyncio, json, sdk

def sync_rows():
    client = sdk.${className}(base_url=${JSON.stringify(server.url)})
    return [row.id for row in client.entries.list()]

async def async_rows():
    client = sdk.Async${className}(base_url=${JSON.stringify(server.url)})
    return [row.id async for row in client.entries.list()]

print(json.dumps({"sync": sync_rows(), "async": asyncio.run(async_rows())}))
`);
      expect(python.status, python.stderr).toBe(0);
      expect({ ts: tsRows, ...JSON.parse(python.stdout) }).toEqual({
        ts: ["one", "two"],
        sync: ["one", "two"],
        async: ["one", "two"],
      });
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("meta envelope cursor", () => {
  // Six rows exist on the server. A reader that never descends into `meta` stops at two,
  // and a remediation loop that lists payments to see whether one landed resends it.
  const pages: Record<string, { rows: string[]; next: string | null }> = {
    "": { rows: ["a1", "a2"], next: "b" },
    b: { rows: ["b1", "b2"], next: "z" },
    z: { rows: ["z1", "z2"], next: null },
  };
  const allRows = ["a1", "a2", "b1", "b2", "z1", "z2"];

  const listOperation = (operationId: string, declareMeta: boolean) => ({
    get: {
      operationId,
      parameters: [
        { in: "query", name: "cursor", schema: { type: "string" } },
        { in: "query", name: "limit", schema: { type: "integer" } },
      ],
      responses: {
        "200": {
          description: "ok",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["data"],
                properties: {
                  data: {
                    type: "array",
                    items: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
                  },
                  ...(declareMeta
                    ? {
                        meta: {
                          type: "object",
                          required: ["pagination"],
                          properties: {
                            pagination: {
                              type: "object",
                              required: ["hasMore", "nextCursor"],
                              properties: {
                                hasMore: { type: "boolean" },
                                nextCursor: { type: "string", nullable: true },
                              },
                            },
                          },
                        },
                      }
                    : {}),
                },
              },
            },
          },
        },
      },
    },
  });

  // `/payments` declares the envelope, so the IR must carry the path. `/refunds` hides it,
  // so the emitted fallback is the only thing that can find it. Both must walk all six.
  const specOf = (paths: Record<string, unknown>) => JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Meta Envelope", version: "1.0.0" },
    paths,
  });
  const spec = specOf({
    "/payments": listOperation("listPayments", true),
    "/refunds": listOperation("listRefunds", false),
  });

  const metaServer = () =>
    serve((url, res) => {
      const page = pages[url.searchParams.get("cursor") ?? ""];
      res.writeHead(200, { "content-type": "application/json" });
      if (!page) {
        res.end(JSON.stringify({ data: [], meta: { pagination: { hasMore: false, nextCursor: null } } }));
        return;
      }
      res.end(JSON.stringify({
        data: page.rows.map((id) => ({ id })),
        meta: { pagination: { hasMore: page.next !== null, nextCursor: page.next } },
      }));
    });

  it("names the declared meta envelope cursor on the IR", () => {
    const ir = parseOpenApi("meta-envelope.json", spec);
    const ops = ir.resources.flatMap((resource) => resource.operations);
    expect(ops.find((op) => op.id === "listPayments")?.pagination?.cursorPath).toBe("$.meta.pagination.nextCursor");
    expect(ops.find((op) => op.id === "listRefunds")?.pagination?.cursorPath).toBeUndefined();
  });

  it("keeps the declared meta envelope read strict", () => {
    const ir = parseOpenApi("meta-declared.json", specOf({ "/payments": listOperation("listPayments", true) }));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-meta-strict-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));
  }, 30_000);

  it("reads a meta envelope cursor off the wire in the harness", () => {
    expect(cursorFromPage({ data: [], meta: { pagination: { nextCursor: "tok" } } })).toBe("tok");
    expect(cursorFromPage({ data: [], meta: { pagination: { next_cursor: "snake" } } })).toBe("snake");
    expect(cursorFromPage({ data: { pagination: { next: "inner" } } })).toBe("inner");
  });

  it("walks every meta envelope page in TypeScript and both Python clients", async () => {
    const ir = parseOpenApi("meta-envelope.json", spec);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-meta-envelope-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const server = await metaServer();
    try {
      const className = clientClassName(ir);
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<
        string,
        new (opts: { baseUrl: string }) => Record<
          string,
          { paginate: (query?: { limit: number }) => AsyncIterable<{ id: string }> }
        >
      >;
      const Client = mod[className];
      if (!Client) throw new Error(`missing ${className}`);
      const client = new Client({ baseUrl: server.url });
      const collect = async (rows: AsyncIterable<{ id: string }>): Promise<string[]> => {
        const ids: string[] = [];
        for await (const row of rows) ids.push(row.id);
        return ids;
      };
      const tsDeclared = await collect(client.payments!.paginate({ limit: 2 }));
      const tsLoose = await collect(client.refunds!.paginate({ limit: 2 }));
      const python = await runPythonProbe(dir, `import asyncio, json, sdk

def sync_rows():
    client = sdk.${className}(base_url=${JSON.stringify(server.url)})
    return [
        [row.id for row in client.payments.list(limit=2)],
        [row.id for row in client.refunds.list(limit=2)],
    ]

async def async_rows():
    client = sdk.Async${className}(base_url=${JSON.stringify(server.url)})
    return [
        [row.id async for row in client.payments.list(limit=2)],
        [row.id async for row in client.refunds.list(limit=2)],
    ]

print(json.dumps({"sync": sync_rows(), "async": asyncio.run(async_rows())}))
`);
      expect(python.status, python.stderr).toBe(0);
      expect({ tsDeclared, tsLoose, ...JSON.parse(python.stdout) }).toEqual({
        tsDeclared: allRows,
        tsLoose: allRows,
        sync: [allRows, allRows],
        async: [allRows, allRows],
      });
    } finally {
      await server.close();
    }
  }, 60_000);
});

// An envelope can carry its own id and still be a page. Identity used to win
// unconditionally: the itemsPath collapsed to "$", the reference server served
// one record with stub rows, and the emitted pager read zero rows where the
// harness read one. Britbox ItemList (id beside items) is the corpus shape.
describe("an identity-bearing page envelope", () => {
  const arrayOf = (items: Schema): Schema => ({ kind: "array", items, nullable: false });
  const str: Schema = { kind: "string", nullable: false };

  it("breaks the tie toward the page when a list key holds the rows", () => {
    const itemList: Schema = {
      kind: "object",
      properties: { id: str, items: arrayOf(str) },
      required: ["id", "items"],
      additional: true,
      nullable: false,
    };
    expect(carriesIdentity(itemList, {})).toBe(false);
    expect(listItemsPath(itemList, {})).toBe("$.items");
    // A record whose array sits under a non-list key stays a record.
    const account: Schema = {
      kind: "object",
      properties: { id: str, entitlements: arrayOf(str) },
      required: ["id", "entitlements"],
      additional: true,
      nullable: false,
    };
    expect(carriesIdentity(account, {})).toBe(true);
    expect(listItemsPath(account, {})).toBe("$");
    // Declared pagination reads the same shape page-first: callfire history
    // carries an id beside calls, and the paginated rows are the calls.
    expect(listItemsPath(account, {}, { paginated: true })).toBe("$.entitlements");
  });

  it("serves pages from the store and the emitted pager walks the harness rows", async () => {
    const ir = parseOpenApi("catalog.json", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Catalog", version: "1.0.0" },
      servers: [{ url: "https://c.example" }],
      paths: {
        "/catalog": {
          get: {
            operationId: "listCatalog",
            parameters: [
              { name: "page", in: "query", schema: { type: "integer" } },
              { name: "page_size", in: "query", schema: { type: "integer" } },
            ],
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["id", "items"],
                      properties: {
                        id: { type: "string" },
                        title: { type: "string" },
                        items: {
                          type: "array",
                          items: {
                            type: "object",
                            required: ["id", "name"],
                            properties: { id: { type: "string" }, name: { type: "string" } },
                          },
                        },
                        paging: {
                          type: "object",
                          properties: { page: { type: "integer" }, size: { type: "integer" } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }));
    const op = ir.resources.flatMap((resource) => resource.operations).find((item) => item.id === "listCatalog")!;
    expect(op.pagination).toMatchObject({ style: "page", param: "page", itemsPath: "$.items" });
    const dir = mkdtempSync(join(tmpdir(), "lockstep-id-envelope-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));
    const server = await startReferenceServer(ir);
    try {
      // The oracle pages the store: page two exists, differs from page one, and
      // the rows are stored records, not stub examples.
      const headers = { authorization: `Bearer ${server.token}` };
      const first = await fetch(`${server.url}/catalog?page=1&page_size=2`, { headers }).then((r) => r.json());
      const second = await fetch(`${server.url}/catalog?page=2&page_size=2`, { headers }).then((r) => r.json());
      const firstIds = itemsFromPage(first, op.pagination!.itemsPath).map((row) => (row as { id: string }).id);
      const secondIds = itemsFromPage(second, op.pagination!.itemsPath).map((row) => (row as { id: string }).id);
      expect(firstIds).toHaveLength(2);
      expect(secondIds).toHaveLength(2);
      expect(duplicateIds([...firstIds, ...secondIds])).toEqual([]);
      // The harness walk and the generated pager read the same rows.
      const steps: Step[] = [{ name: "walk", operationId: "listCatalog", args: {}, query: { page_size: 2 }, walkPages: 3 }];
      const http = await runHttp(ir, steps, { baseUrl: server.url, token: server.token });
      expect(http[0]?.walk?.ids).toHaveLength(5);
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<
        string,
        new (opts: { baseUrl: string; token: string }) => {
          catalog: { paginate: (query?: { page?: number; page_size?: number }) => AsyncIterable<{ id: string }> };
        }
      >;
      const Client = mod[clientClassName(ir)];
      if (!Client) throw new Error(`missing ${clientClassName(ir)}`);
      const tsIds: string[] = [];
      for await (const row of new Client({ baseUrl: server.url, token: server.token }).catalog.paginate({ page_size: 2 })) {
        tsIds.push(row.id);
      }
      expect(tsIds).toEqual(http[0]?.walk?.ids);
    } finally {
      await server.close();
    }
  }, 60_000);
});

// Where no itemsPath is declared at all, the harness fell back to fixed envelope
// keys while the emitted pagers returned zero rows on any object-bodied page.
// Both now read LOOSE_ROW_KEYS, so one page counts the same everywhere.
describe("an undeclared items path", () => {
  it("reads the same rows in the harness, TypeScript, and both Python clients", async () => {
    const ir = parseOpenApi("loose-rows.json", JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Loose Rows", version: "1.0.0" },
      paths: {
        "/things": {
          get: {
            operationId: "listThings",
            parameters: [{ in: "query", name: "cursor", schema: { type: "string" } }],
            responses: {
              "200": {
                description: "ok",
                content: { "application/json": { schema: {} } },
              },
            },
          },
        },
      },
    }));
    const listThings = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "listThings");
    expect(listThings?.pagination?.itemsPath).toBe("$");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-loose-rows-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));
    const pages = [
      { data: [{ id: "one" }], next_cursor: "tok" },
      { data: [{ id: "two" }], next_cursor: null },
    ];
    const server = await serve((url, res) => {
      const body = pages[url.searchParams.get("cursor") === "tok" ? 1 : 0];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
    try {
      const harnessIds = pages.flatMap((page) => itemsFromPage(page, "$").map((row) => (row as { id: string }).id));
      expect(harnessIds).toEqual(["one", "two"]);
      const className = clientClassName(ir);
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<
        string,
        new (opts: { baseUrl: string }) => {
          things: { paginate: (query?: Record<string, string>) => AsyncIterable<{ id: string }> };
        }
      >;
      const Client = mod[className];
      if (!Client) throw new Error(`missing ${className}`);
      const tsIds: string[] = [];
      for await (const row of new Client({ baseUrl: server.url }).things.paginate()) tsIds.push(row.id);
      const python = await runPythonProbe(dir, `import asyncio, json, sdk

# Rows of an undeclared items path are untyped: plain JSON objects.
def sync_rows():
    client = sdk.${className}(base_url=${JSON.stringify(server.url)})
    return [row["id"] for row in client.things.list()]

async def async_rows():
    client = sdk.Async${className}(base_url=${JSON.stringify(server.url)})
    return [row["id"] async for row in client.things.list()]

print(json.dumps({"sync": sync_rows(), "async": asyncio.run(async_rows())}))
`);
      expect(python.status, python.stderr).toBe(0);
      expect({ ts: tsIds, ...JSON.parse(python.stdout) }).toEqual({
        ts: harnessIds,
        sync: harnessIds,
        async: harnessIds,
      });
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("continuation URL authority", () => {
  it("preserves a relative link's complete query across HTTP, TypeScript, and Python with a base path", async () => {
    const ir = parseOpenApi("linked-cursor.json", JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Linked Cursor", version: "1.0.0" },
      paths: {
        "/things": {
          get: {
            operationId: "listThings",
            parameters: [
              { name: "cursor", in: "query", schema: { type: "string" } },
              { name: "limit", in: "query", schema: { type: "integer" } },
              { name: "snapshot", in: "query", schema: { type: "string" } },
            ],
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["data"],
                      properties: {
                        data: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
                        next: { type: "string", nullable: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-linked-cursor-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));
    const calls: string[] = [];
    const server = await serve((url, res) => {
      calls.push(url.pathname + url.search);
      const second = url.searchParams.get("cursor") === "B";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(second
        ? { data: [{ id: "second" }], next: null }
        : { data: [{ id: "first" }], next: "things?cursor=B&snapshot=xyz&limit=1" }));
    });
    try {
      const baseUrl = `${server.url}/v1`;
      const steps: Step[] = [{ name: "walk linked cursor", operationId: "listThings", args: {}, query: { limit: 2 }, walkPages: 3 }];
      const http = await runHttp(ir, steps, { baseUrl });
      const tsRows = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, { baseUrl });
      const pyRows = await runPython(pythonEntryInDir(dir), clientClassName(ir), ir, steps, { baseUrl });
      expect(compare(http, [...tsRows, ...pyRows], ir.schemas).mismatches.map((row) => `${row.surface}: ${row.cause}`)).toEqual([]);
      const continuations = calls.filter((call) => call.includes("cursor=B"));
      expect(continuations.length).toBeGreaterThanOrEqual(3);
      expect(continuations.every((call) => call.startsWith("/v1/things?") && call.includes("snapshot=xyz") && call.includes("limit=1"))).toBe(true);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("generated pager progress", () => {
  it("fails closed when cursor, page, and offset servers replay a full page", async () => {
    const ir = parseOpenApi("replayed-pages.json", JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Replay", version: "1.0.0" },
      paths: {
        "/cursors": {
          get: {
            operationId: "listCursors",
            parameters: [{ name: "cursor", in: "query", schema: { type: "string" } }],
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["items", "next_cursor"],
                      properties: {
                        items: {
                          type: "array",
                          items: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
                        },
                        next_cursor: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        "/offsets": {
          get: {
            operationId: "listOffsets",
            parameters: [
              { name: "offset", in: "query", schema: { type: "integer" } },
              { name: "limit", in: "query", schema: { type: "integer" } },
            ],
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["items"],
                      properties: {
                        items: {
                          type: "array",
                          items: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        "/pages": {
          get: {
            operationId: "listPages",
            parameters: [{ name: "page", in: "query", schema: { type: "integer" } }],
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["items"],
                      properties: {
                        items: {
                          type: "array",
                          items: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-replayed-pages-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));

    let calls: Record<string, number> = {};
    const server = await serve((url, res) => {
      calls[url.pathname] = (calls[url.pathname] ?? 0) + 1;
      // Keep the pre-fix regression bounded. A safe pager fails on request two;
      // the old pager reaches this server-side fuse and throws the unrelated 500.
      if (calls[url.pathname]! > 4) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end('{"error":"server-side pagination fuse"}');
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        items: [{ id: "replayed" }],
        ...(url.pathname === "/cursors" ? { next_cursor: String(calls[url.pathname]) } : {}),
      }));
    });

    try {
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<string, new (options: { baseUrl: string }) => {
        cursors: { list: (params?: { cursor?: string }) => { toArray(options: { limit: number }): Promise<Array<{ id: string }>> } };
        offsets: { list: (params?: { offset?: number; limit?: number }) => { toArray(options: { limit: number }): Promise<Array<{ id: string }>> } };
        pages: { list: (params?: { page?: number }) => { toArray(options: { limit: number }): Promise<Array<{ id: string }>> } };
      }>;
      const Client = mod[clientClassName(ir)];
      if (!Client) throw new Error(`missing ${clientClassName(ir)}`);
      const client = new Client({ baseUrl: server.url });
      // design-pr6 6.8: listAll is gone; the bounded toArray collects (b). The fail-closed rule is unchanged.
      await expect(client.cursors.list().toArray({ limit: 100 })).rejects.toThrow("pagination made no progress: repeated page");
      await expect(client.pages.list().toArray({ limit: 100 })).rejects.toThrow("pagination made no progress: repeated page");
      await expect(client.offsets.list({ limit: 1 }).toArray({ limit: 100 })).rejects.toThrow("pagination made no progress: repeated page");
      expect(calls).toEqual({ "/cursors": 2, "/pages": 2, "/offsets": 2 });

      calls = {};
      const className = clientClassName(ir);
      const python = await runPythonProbe(dir, `import asyncio, json, sdk

def capture(call):
    try:
        call()
        return "no error"
    except Exception as error:
        return str(error)

async def capture_async(rows):
    try:
        return [row async for row in rows]
    except Exception as error:
        return str(error)

sync_client = sdk.${className}(base_url=${JSON.stringify(server.url)})
async_client = sdk.Async${className}(base_url=${JSON.stringify(server.url)})
print(json.dumps({
    "sync_cursor": capture(lambda: sync_client.cursors.list().to_list(limit=100)),
    "sync_page": capture(lambda: sync_client.pages.list().to_list(limit=100)),
    "sync_offset": capture(lambda: sync_client.offsets.list(limit=1).to_list(limit=100)),
    "async_cursor": asyncio.run(capture_async(async_client.cursors.list())),
    "async_page": asyncio.run(capture_async(async_client.pages.list())),
    "async_offset": asyncio.run(capture_async(async_client.offsets.list(limit=1))),
}))
`);
      expect(python.status, python.stderr).toBe(0);
      expect(JSON.parse(python.stdout)).toEqual({
        sync_cursor: "pagination made no progress: repeated page",
        sync_page: "pagination made no progress: repeated page",
        sync_offset: "pagination made no progress: repeated page",
        async_cursor: "pagination made no progress: repeated page",
        async_page: "pagination made no progress: repeated page",
        async_offset: "pagination made no progress: repeated page",
      });
      expect(calls).toEqual({ "/cursors": 4, "/pages": 4, "/offsets": 4 });
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("terminal empty page", () => {
  it("ends the walk when the last page is empty but still links a next page", async () => {
    const listResponse = (rows: string) => ({
      "200": {
        description: "ok",
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: [rows],
              properties: {
                [rows]: {
                  type: "array",
                  items: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
                },
                next: { type: "string" },
              },
            },
          },
        },
      },
    });
    const ir = parseOpenApi("terminal-empty-page.json", JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Terminal", version: "1.0.0" },
      paths: {
        "/things": {
          get: {
            operationId: "listThings",
            parameters: [
              { name: "offset", in: "query", schema: { type: "integer" } },
              { name: "limit", in: "query", schema: { type: "integer" } },
            ],
            responses: listResponse("data"),
          },
        },
        "/notes": {
          get: {
            operationId: "listNotes",
            parameters: [{ name: "page", in: "query", schema: { type: "integer" } }],
            responses: listResponse("items"),
          },
        },
      },
    }));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-terminal-empty-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));

    let calls: string[] = [];
    const server = await serve((url, res) => {
      calls.push(url.pathname + url.search);
      res.writeHead(200, { "content-type": "application/json" });
      if (url.pathname === "/things") {
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const rows = offset < 4 ? [{ id: `t${offset}` }, { id: `t${offset + 1}` }] : [];
        // The empty page past the end still advertises a next page, the way an
        // offset API that computes the link arithmetically does.
        res.end(JSON.stringify({ data: rows, next: `${server.url}/things?offset=${offset + 2}&limit=2` }));
        return;
      }
      const page = Number(url.searchParams.get("page") ?? 1);
      res.end(JSON.stringify({ items: page < 3 ? [{ id: `n${page}` }] : [], next: `${server.url}/notes?page=${page + 1}` }));
    });

    try {
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<string, new (options: { baseUrl: string }) => {
        things: { list: (params?: { offset?: number; limit?: number }) => { toArray(options: { limit: number }): Promise<Array<{ id: string }>> } };
        notes: { list: (params?: { page?: number }) => { toArray(options: { limit: number }): Promise<Array<{ id: string }>> } };
      }>;
      const Client = mod[clientClassName(ir)];
      if (!Client) throw new Error(`missing ${clientClassName(ir)}`);
      const client = new Client({ baseUrl: server.url });
      // design-pr6 6.8: listAll is gone; the bounded toArray collects (b).
      expect(await client.things.list({ limit: 2 }).toArray({ limit: 100 })).toEqual([
        { id: "t0" }, { id: "t1" }, { id: "t2" }, { id: "t3" },
      ]);
      expect(await client.notes.list().toArray({ limit: 100 })).toEqual([{ id: "n1" }, { id: "n2" }]);
      // One request per page plus the empty terminator, and nothing after it.
      expect(calls).toEqual([
        // The first request carries the caller's own query only (design 5.4: offset 0 and page 1 when none
        // was sent); the pager sets its slot after that.
        "/things?limit=2",
        "/things?limit=2&offset=2",
        "/things?limit=2&offset=4",
        "/notes",
        "/notes?page=2",
        "/notes?page=3",
      ]);

      calls = [];
      const className = clientClassName(ir);
      const python = await runPythonProbe(dir, `import asyncio, json, sdk

sync_client = sdk.${className}(base_url=${JSON.stringify("SERVER_URL")})
async_client = sdk.Async${className}(base_url=${JSON.stringify("SERVER_URL")})

async def collect(rows):
    return [row.to_dict() async for row in rows]

print(json.dumps({
    "sync_things": [row.to_dict() for row in sync_client.things.list(limit=2)],
    "sync_notes": [row.to_dict() for row in sync_client.notes.list()],
    "async_things": asyncio.run(collect(async_client.things.list(limit=2))),
    "async_notes": asyncio.run(collect(async_client.notes.list())),
}))
`.split("SERVER_URL").join(server.url));
      expect(python.status, python.stderr).toBe(0);
      const rows = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}` }));
      expect(JSON.parse(python.stdout)).toEqual({
        sync_things: rows("t", 4),
        sync_notes: [{ id: "n1" }, { id: "n2" }],
        async_things: rows("t", 4),
        async_notes: [{ id: "n1" }, { id: "n2" }],
      });
      expect(calls.length).toBe(12);
    } finally {
      await server.close();
    }
  }, 60_000);
});

// The name finally tells the truth: listAll collects what paginate streams.
import { generateSurfaces as _gs } from "./helpers/compat.js";
import { parseOpenApi as _po } from "./helpers/compat.js";
import { pythonEntryInDir } from "../src/emit/python/layout.js";

describe("a bounded collect beside the streaming list", () => {
  it("collects a list into an array with a required bound in TypeScript and Python", async () => {
    // design-pr6 6.8: listAll() and list_all() are gone; the native page promise and paginator collect with a
    // required bound (toArray({ limit }), to_list(limit=)), design 4.12 (b). Driven over a socket, not read as text.
    const spec = JSON.stringify({
      openapi: "3.0.3", info: { title: "P", version: "1" }, servers: [{ url: "https://p.example" }],
      paths: { "/rows": { get: { operationId: "listRows", parameters: [{ name: "cursor", in: "query", schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { data: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } }, next_cursor: { type: "string" } } } } } } } } } },
    });
    const ir = _po("p", spec);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-bounded-collect-"));
    writeGenerated(dir, _gs(ir, { sanitizeIds: true }).files);
    const server = await serve((url, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(url.searchParams.get("cursor") === "c2" ? { data: [{ id: "b" }, { id: "c" }] } : { data: [{ id: "a" }], next_cursor: "c2" }));
    });
    try {
      const mod = await import(pathToFileURL(transpile(dir)).href) as Record<string, new (options: { baseUrl: string }) => { rows: { list(): { toArray(options: { limit: number }): Promise<Array<{ id: string }>> } } }>;
      const client = new mod[clientClassName(ir)]!({ baseUrl: server.url });
      expect((await client.rows.list().toArray({ limit: 10 })).map((row) => row.id)).toEqual(["a", "b", "c"]);
      expect((await client.rows.list().toArray({ limit: 2 })).map((row) => row.id)).toEqual(["a", "b"]);
      const className = clientClassName(ir);
      const python = await runPythonProbe(dir, `import json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
import sdk
client = sdk.${className}(base_url=${JSON.stringify(server.url)})
print(json.dumps([[row.id for row in client.rows.list().to_list(limit=10)], [row.id for row in client.rows.list().to_list(limit=2)]]))
`);
      expect(python.status, python.stderr).toBe(0);
      expect(JSON.parse(python.stdout)).toEqual([["a", "b", "c"], ["a", "b"]]);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("has_more pagination with no declared cursor", () => {
  // Trimmed from Resend's GET /domains: { object, has_more, data } and an `after` id cursor.
  const spec = JSON.stringify({
    openapi: "3.1.0", info: { title: "Mail", version: "1" }, servers: [{ url: "http://127.0.0.1:1" }],
    paths: {
      "/domains": {
        get: {
          operationId: "listDomains", tags: ["domains"],
          parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }, { name: "after", in: "query", schema: { type: "string" } }],
          responses: { "200": { description: "ok", content: { "application/json": { schema: {
            type: "object", required: ["object", "has_more", "data"],
            properties: { object: { type: "string" }, has_more: { type: "boolean" }, data: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } },
          } } } } },
        },
      },
    },
  });

  it("walks page two in the check oracle, TypeScript and Python alike, and stops on has_more: false", async () => {
    const ir = parseOpenApi("mail", spec);
    const op = ir.resources.flatMap((resource) => resource.operations).find((row) => row.id === "listDomains");
    expect(op?.pagination?.cursorPath).toBeUndefined();
    const dir = mkdtempSync(join(tmpdir(), "lockstep-has-more-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    strictCompile(join(dir, "sdk.ts"));
    const ids = ["d_1", "d_2", "d_3", "d_4", "d_5"];
    const calls: string[] = [];
    const server = await serve((url, res) => {
      calls.push(url.search);
      const after = url.searchParams.get("after");
      const start = after ? ids.indexOf(after) + 1 : 0;
      const limit = Number(url.searchParams.get("limit") ?? "2");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", has_more: start + limit < ids.length, data: ids.slice(start, start + limit).map((id) => ({ id })) }));
    });
    try {
      // The oracle alone: three pages, and has_more: false on the third ends the walk.
      const walk = await walkGetPages(`${server.url}/domains?limit=2`, { maxPages: 5, itemsPath: op?.pagination?.itemsPath, pagination: op?.pagination });
      expect(walk.ids).toEqual(ids);
      expect(walk.pages).toBe(3);
      const steps: Step[] = [{ name: "walk has_more", operationId: "listDomains", args: {}, query: { limit: 2 }, walkPages: 5 }];
      const http = await runHttp(ir, steps, server.url);
      const tsRows = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, server.url);
      const pyRows = await runPython(pythonEntryInDir(dir), clientClassName(ir), ir, steps, server.url);
      expect(compare(http, [...tsRows, ...pyRows], ir.schemas).mismatches).toEqual([]);
      const { MailClient } = await import(pathToFileURL(transpile(dir)).href) as { MailClient: new (options: { baseUrl: string }) => { domains: { list: (params: { limit: number }) => { toArray(options: { limit: number }): Promise<Array<{ id: string }>> } } } };
      expect((await new MailClient({ baseUrl: server.url }).domains.list({ limit: 2 }).toArray({ limit: 100 })).map((row) => row.id)).toEqual(ids);
      expect(calls.filter((search) => search.includes("after=d_5"))).toEqual([]);
    } finally {
      await server.close();
    }
  }, 60_000);
});
