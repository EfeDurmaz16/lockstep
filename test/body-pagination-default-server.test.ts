import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSurfaces, graphOf, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { kitIdentity } from "../src/client/identity.js";
import { proposeScenarios, scenarioInputGaps } from "../src/propose.js";
import { spawnPython } from "../src/python-floor.js";
import { startReferenceServer } from "../src/serve.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server has no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function requestBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function transpile(dir: string): string {
  const source = readFileSync(join(dir, "sdk.ts"), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  const file = join(dir, "sdk.mjs");
  writeFileSync(file, output);
  return file;
}

function python(dir: string, code: string, env: NodeJS.ProcessEnv = process.env): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnPython(["-c", code], { cwd: dir, env: { ...env, PYTHONDONTWRITEBYTECODE: "1" } });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function pythonScript(dir: string, file: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnPython([file, "--check"], {
      cwd: dir,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONPATH: join(dir, "src") },
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function spec(baseUrl: string): string {
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Body Pages", version: "1.0.0" },
    servers: [{ url: baseUrl }],
    paths: {
      "/things/list": {
        post: {
          tags: ["Things"],
          operationId: "listThings",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["filter"],
                  properties: {
                    filter: { type: "string" },
                    page: { type: "integer" },
                    limit: { type: "integer" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "page",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["things", "pagination"],
                    properties: {
                      things: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
                      pagination: {
                        type: "object",
                        required: ["currentPage", "totalPages"],
                        properties: { currentPage: { type: "integer" }, totalPages: { type: "integer" } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/singles": {
        get: {
          tags: ["Singles"],
          operationId: "listSingles",
          responses: {
            "200": {
              description: "one complete list",
              content: { "application/json": { schema: { type: "array", items: { type: "string" } } } },
            },
          },
        },
      },
      "/default": {
        get: {
          tags: ["Default"],
          operationId: "getDefault",
          responses: {
            "200": {
              description: "origin",
              content: { "application/json": { schema: { type: "object", required: ["origin"], properties: { origin: { type: "string" } } } } },
            },
          },
        },
      },
    },
  });
}

function pagerDxSpec(baseUrl: string): string {
  const page = {
    description: "page",
    content: {
      "application/json": {
        schema: {
          type: "object",
          required: ["things", "pagination"],
          properties: {
            things: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
            pagination: {
              type: "object",
              required: ["currentPage", "totalPages"],
              properties: { currentPage: { type: "integer" }, totalPages: { type: "integer" } },
            },
          },
        },
      },
    },
  };
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Pager DX", version: "1.0.0" },
    servers: [{ url: baseUrl }],
    paths: {
      "/string-things/list": {
        post: {
          tags: ["StringThings"],
          operationId: "listStringThings",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["filter"],
                  properties: {
                    filter: { type: "string" },
                    page: { type: "string" },
                    limit: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { "200": page },
        },
      },
      "/controlled": {
        get: {
          tags: ["Controlled"],
          operationId: "listControlled",
          parameters: [
            { name: "scope", in: "query", required: true, schema: { type: "string" } },
            { name: "page", in: "query", schema: { type: "integer" } },
            { name: "limit", in: "query", schema: { type: "integer" } },
          ],
          responses: { "200": page, "503": { description: "retry" } },
        },
      },
    },
  });
}

describe("body pagination and client server defaults", () => {
  it("walks declared JSON-body pages in TS and Python without mutating caller input", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = await listen(async (request, response) => {
      if (request.url === "/things/list") {
        const body = await requestBody(request);
        bodies.push(body);
        const page = Number(body.page ?? 1);
        if (page > 2) {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "terminal page requested twice" }));
          return;
        }
        const ids = page === 1 ? ["one", "two"] : page === 2 ? ["three"] : [];
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ things: ids.map((id) => ({ id })), pagination: { currentPage: page, totalPages: 2 } }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ origin: "spec" }));
    });
    try {
      const ir = parseOpenApi("body-pages.json", spec(server.url));
      const list = ir.resources.flatMap((resource) => resource.operations).find((operation) => operation.id === "listThings");
      const single = ir.resources.flatMap((resource) => resource.operations).find((operation) => operation.id === "listSingles");
      expect(list?.pagination).toEqual({
        style: "page",
        param: "page",
        location: "body",
        limitParam: "limit",
        itemsPath: "$.things",
        currentPagePath: "$.pagination.currentPage",
        totalPagesPath: "$.pagination.totalPages",
      });
      expect(single?.pagination).toBeUndefined();
      const proposed = proposeScenarios(ir).find((scenario) => scenario.reason === "pagination");
      expect(proposed?.steps.map((step) => step.body)).toEqual([
        { filter: "filter_1", limit: 2, page: 1 },
        { filter: "filter_1", limit: 2, page: 2 },
      ]);
      expect(proposed?.needsHuman).toEqual(["body"]);
      expect(proposed ? scenarioInputGaps(ir, proposed) : ["missing proposal"]).toEqual([]);
      expect(proposed?.steps.every((step) => step.query === undefined)).toBe(true);

      const files = generateSurfaces(ir).files;
      expect(generateSurfaces(parseOpenApi("body-pages.json", spec(server.url))).files).toEqual(files);
      expect(files["sdk.ts"]).not.toContain("paginateSingles");
      expect(files["sdk.py"]).not.toContain("paginate_singles");
      const dir = mkdtempSync(join(tmpdir(), "lockstep-body-pages-"));
      writeGenerated(dir, files);
      expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);

      const mod = await import(`${pathToFileURL(transpile(dir)).href}?v=${Date.now()}`) as Record<string, new (options?: { baseUrl?: string }) => {
        things: { paginate(body: { filter: string; page?: number; limit?: number }, opts?: { timeout?: number }): AsyncIterable<{ id: string }> };
      }>;
      const Client = mod[clientClassName(ir)]!;
      const input = { filter: "keep", limit: 2 };
      const tsRows: string[] = [];
      for await (const row of new Client().things.paginate(input, { timeout: 1_000 })) tsRows.push(row.id);
      expect(tsRows).toEqual(["one", "two", "three"]);
      expect(input).toEqual({ filter: "keep", limit: 2 });

      const py = await python(dir, `import asyncio, json, sys\nsys.path.insert(0, ${JSON.stringify(dir)})\nimport sdk\nbody = {"filter": "keep", "limit": 2}\nsync_rows = [row["id"] for row in sdk.${clientClassName(ir)}().things.paginate(body, timeout=1.0)]\nasync def main():\n    client = sdk.Async${clientClassName(ir)}()\n    rows = [row["id"] async for row in client.things.paginate(body, timeout=1.0)]\n    await client.aclose()\n    return rows\nprint(json.dumps({"sync": sync_rows, "async": asyncio.run(main()), "body": body}))\n`, { ...process.env, LOCKSTEP_BASE_URL: "" });
      expect(py.status, py.stderr).toBe(0);
      expect(JSON.parse(py.stdout)).toEqual({ sync: ["one", "two", "three"], async: ["one", "two", "three"], body: input });
      expect(bodies.every((body) => body.filter === "keep" && body.limit === 2)).toBe(true);
      expect(new Set(bodies.map((body) => Number(body.page)))).toEqual(new Set([1, 2]));

      const reference = await startReferenceServer(ir);
      try {
        const referenceRows: string[] = [];
        for await (const row of new Client({ baseUrl: reference.url }).things.paginate(input)) referenceRows.push(row.id);
        expect(referenceRows).toHaveLength(5);
      } finally {
        await reference.close();
      }
    } finally {
      await server.close();
    }
  }, 30_000);

  it("keeps declared body scalar types and applies per-walk controls on real requests", async () => {
    const bodyRequests: Array<Record<string, unknown>> = [];
    const attempts = new Map<string, number>();
    const server = await listen(async (request, response) => {
      if (request.url === "/string-things/list") {
        const body = await requestBody(request);
        bodyRequests.push(body);
        if (typeof body.page !== "string" || (body.limit !== undefined && typeof body.limit !== "string")) {
          response.writeHead(422, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "page and any declared limit must be strings" }));
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ things: [{ id: `body-${body.page}` }], pagination: { currentPage: 1, totalPages: 1 } }));
        return;
      }
      const url = new URL(request.url ?? "/", "http://local");
      if (url.pathname === "/controlled") {
        const scope = url.searchParams.get("scope") ?? "missing";
        const key = `${scope}:${url.searchParams.get("page") ?? "1"}`;
        const count = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, count);
        if (count === 1) {
          response.writeHead(503, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "retry once" }));
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ things: [{ id: scope }], pagination: { currentPage: 1, totalPages: 1 } }));
        return;
      }
      response.writeHead(404).end();
    });
    try {
      const ir = parseOpenApi("pager-dx.json", pagerDxSpec(server.url));
      const proposed = proposeScenarios(ir).find((scenario) =>
        scenario.reason === "pagination" && scenario.steps[0]?.operation === "listStringThings",
      );
      expect(proposed?.steps.map((step) => step.body)).toEqual([
        { filter: "filter_1", limit: "2", page: "1" },
        { filter: "filter_1", limit: "2", page: "2" },
      ]);
      expect(proposed?.needsHuman).toEqual(["body"]);
      expect(proposed ? scenarioInputGaps(ir, proposed) : ["missing proposal"]).toEqual([]);
      const files = generateSurfaces(ir).files;
      const dir = mkdtempSync(join(tmpdir(), "lockstep-pager-dx-"));
      writeGenerated(dir, files);
      expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);

      const mod = await import(`${pathToFileURL(transpile(dir)).href}?v=${Date.now()}`) as Record<string, new () => {
        stringThings: { paginate(body: { filter: string; page?: string; limit?: string }, opts?: { timeout?: number }): AsyncIterable<{ id: string }> };
        controlled: { paginate(query: { scope: string; page?: number; limit?: number }, opts?: { maxRetries?: number; timeout?: number; signal?: AbortSignal }): AsyncIterable<{ id: string }> };
      }>;
      const Client = mod[clientClassName(ir)]!;
      const client = new Client();
      const bodyRows: string[] = [];
      for await (const row of client.stringThings.paginate({ filter: "kept", limit: "2" }, { timeout: 10_000 })) bodyRows.push(row.id);
      expect(bodyRows).toEqual(["body-1"]);
      const bodyWithoutLimitRows: string[] = [];
      for await (const row of client.stringThings.paginate({ filter: "ts-none", page: undefined, limit: undefined })) bodyWithoutLimitRows.push(row.id);
      expect(bodyWithoutLimitRows).toEqual(["body-1"]);
      const controlledRows: string[] = [];
      for await (const row of client.controlled.paginate({ scope: "ts", limit: 1 }, { maxRetries: 1, timeout: 10_000 })) controlledRows.push(row.id);
      expect(controlledRows).toEqual(["ts"]);
      const controller = new AbortController();
      controller.abort("stop");
      let aborted = "";
      try {
        for await (const _row of client.controlled.paginate({ scope: "aborted" }, { signal: controller.signal })) void _row;
      } catch (cause) {
        aborted = cause instanceof Error ? cause.message : String(cause);
      }
      expect(aborted).toMatch(/aborted/i);

      const py = await python(dir, `import asyncio, json, sys\nsys.path.insert(0, ${JSON.stringify(dir)})\nimport sdk\nclient = sdk.${clientClassName(ir)}()\nbody = {"filter": "kept", "limit": "2"}\nbody_rows = [row["id"] for row in client.string_things.paginate(body, timeout=10.0)]\nbody_without_limit_rows = [row["id"] for row in client.string_things.paginate({"filter": "py-none", "page": None, "limit": None})]\nsync_rows = [row["id"] for row in client.controlled.paginate({"scope": "py-sync", "limit": 1}, max_retries=1, timeout=10.0)]\nclient.close()\nasync def main():\n    async_client = sdk.Async${clientClassName(ir)}()\n    rows = [row["id"] async for row in async_client.controlled.paginate({"scope": "py-async", "limit": 1}, max_retries=1, timeout=10.0)]\n    await async_client.aclose()\n    return rows\nprint(json.dumps({"body": body_rows, "body_without_limit": body_without_limit_rows, "sync": sync_rows, "async": asyncio.run(main())}))\n`);
      expect(py.status, py.stderr).toBe(0);
      expect(JSON.parse(py.stdout)).toEqual({ body: ["body-1"], body_without_limit: ["body-1"], sync: ["py-sync"], async: ["py-async"] });
      expect(bodyRequests.length).toBe(4);
      expect(bodyRequests.every((body) => typeof body.page === "string" && (body.limit === undefined || typeof body.limit === "string"))).toBe(true);
      expect(bodyRequests.filter((body) => body.filter === "ts-none" || body.filter === "py-none")).toEqual([
        { filter: "ts-none", page: "1" },
        { filter: "py-none", page: "1" },
      ]);
      expect(attempts.get("ts:1")).toBe(2);
      expect(attempts.get("py-sync:1")).toBe(2);
      expect(attempts.get("py-async:1")).toBe(2);
      expect(attempts.has("aborted:1")).toBe(false);
    } finally {
      await server.close();
    }
  }, 30_000);

  it("uses explicit base URL, then the API-named base URL env var, then the first OpenAPI server", async () => {
    const origin = (name: string) => listen((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ origin: name }));
    });
    const specServer = await origin("spec");
    const envServer = await origin("env");
    const explicitServer = await origin("explicit");
    let envName = "";
    let previous: string | undefined;
    try {
      const ir = parseOpenApi("defaults.json", spec(specServer.url));
      const dir = mkdtempSync(join(tmpdir(), "lockstep-server-default-"));
      writeGenerated(dir, generateSurfaces(ir).files);
      const mod = await import(`${pathToFileURL(transpile(dir)).href}?v=${Date.now()}`) as Record<string, new (options?: { baseUrl?: string }) => {
        raw: { getDefault(): Promise<{ origin: string }> };
      }>;
      const Client = mod[clientClassName(ir)]!;
      // The env var carries the API's name, never the generator's.
      envName = kitIdentity(graphOf(ir)).baseUrlEnv;
      previous = process.env[envName];
      delete process.env[envName];
      expect((await new Client().raw.getDefault()).origin).toBe("spec");
      process.env[envName] = envServer.url;
      expect((await new Client().raw.getDefault()).origin).toBe("env");
      expect((await new Client({ baseUrl: explicitServer.url }).raw.getDefault()).origin).toBe("explicit");

      // Python reads the customer's own variable (<PREFIX>_BASE_URL), never the harness's.
      const py = await python(dir, `import json, os, sys\nsys.path.insert(0, ${JSON.stringify(dir)})\nimport sdk\nos.environ.pop(sdk._BASE_URL_ENV, None)\nos.environ["LOCKSTEP_BASE_URL"] = ${JSON.stringify(envServer.url)}\na = sdk.${clientClassName(ir)}().raw.getDefault()["origin"]\nos.environ[sdk._BASE_URL_ENV] = ${JSON.stringify(envServer.url)}\nb = sdk.${clientClassName(ir)}().raw.getDefault()["origin"]\nc = sdk.${clientClassName(ir)}(${JSON.stringify(explicitServer.url)}).raw.getDefault()["origin"]\nprint(json.dumps([a, b, c, sdk._BASE_URL_ENV]))\n`);
      expect(py.status, py.stderr).toBe(0);
      expect(JSON.parse(py.stdout)).toEqual(["spec", "env", "explicit", expect.stringMatching(/^[A-Z0-9_]+_BASE_URL$/)]);
    } finally {
      if (envName) {
        if (previous === undefined) delete process.env[envName];
        else process.env[envName] = previous;
      }
      await Promise.all([specServer.close(), envServer.close(), explicitServer.close()]);
    }
  }, 30_000);

  it("compares normalized Python quickstart values instead of numeric JSON spelling", async () => {
    const ir = parseOpenApi("numeric.json", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Numeric", version: "1.0.0" },
      servers: [{ url: "https://numeric.invalid" }],
      paths: {
        "/metric": {
          get: {
            operationId: "getMetric",
            responses: {
              "200": {
                description: "metric",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["score"],
                      properties: { score: { type: "number", example: 1 } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-numeric-quickstart-"));
    const files = generateSurfaces(ir).files;
    expect(files["quickstart.py"]).toContain("if CHECKING and actual != EXPECTED:");
    expect(files["quickstart_async.py"]).toContain("if CHECKING and actual != EXPECTED:");
    writeGenerated(dir, files);
    const [sync, asyncResult] = await Promise.all([
      pythonScript(dir, "quickstart.py"),
      pythonScript(dir, "quickstart_async.py"),
    ]);
    expect(sync.status, sync.stderr).toBe(0);
    expect(asyncResult.status, asyncResult.stderr).toBe(0);
    // `GET /metric` answers one object, so it is a singleton read and the
    // reference server serves the declared example rather than a list seed.
    expect(JSON.parse(sync.stdout)).toMatchObject({ score: 1 });
    expect(JSON.parse(asyncResult.stdout)).toMatchObject({ score: 1 });
  }, 30_000);
});
