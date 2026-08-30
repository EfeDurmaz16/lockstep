import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { proposeScenarios } from "../src/propose.js";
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

describe("body pagination and client server defaults", () => {
  it("walks declared JSON-body pages in TS and Python without mutating caller input", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = await listen(async (request, response) => {
      if (request.url === "/things/list") {
        const body = await requestBody(request);
        bodies.push(body);
        const page = Number(body.page ?? 1);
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
      expect(list?.pagination).toEqual({ style: "page", param: "page", location: "body", limitParam: "limit", itemsPath: "$.things" });
      expect(single?.pagination).toBeUndefined();
      const proposed = proposeScenarios(ir).find((scenario) => scenario.reason === "pagination");
      expect(proposed?.steps.map((step) => step.body)).toEqual([
        { filter: "TODO_filter", limit: 2, page: 1 },
        { filter: "TODO_filter", limit: 2, page: 2 },
      ]);
      expect(proposed?.steps.every((step) => step.query === undefined)).toBe(true);

      const files = generateSurfaces(ir).files;
      expect(generateSurfaces(parseOpenApi("body-pages.json", spec(server.url))).files).toEqual(files);
      expect(files["sdk.ts"]).not.toContain("paginateSingles");
      expect(files["sdk.py"]).not.toContain("paginate_singles");
      const dir = mkdtempSync(join(tmpdir(), "lockstep-body-pages-"));
      writeGenerated(dir, files);
      expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);

      const mod = await import(`${pathToFileURL(transpile(dir)).href}?v=${Date.now()}`) as Record<string, new (options?: { baseUrl?: string }) => {
        things: { paginate(body: { filter: string; page?: number; limit?: number }): AsyncIterable<{ id: string }> };
      }>;
      const Client = mod[clientClassName(ir)];
      const input = { filter: "keep", limit: 2 };
      const tsRows: string[] = [];
      for await (const row of new Client().things.paginate(input)) tsRows.push(row.id);
      expect(tsRows).toEqual(["one", "two", "three"]);
      expect(input).toEqual({ filter: "keep", limit: 2 });

      const py = await python(dir, `import asyncio, json, sys\nsys.path.insert(0, ${JSON.stringify(dir)})\nimport sdk\nbody = {"filter": "keep", "limit": 2}\nsync_rows = [row["id"] for row in sdk.${clientClassName(ir)}().things.paginate(body)]\nasync def main():\n    client = sdk.Async${clientClassName(ir)}()\n    rows = [row["id"] async for row in client.things.paginate(body)]\n    await client.aclose()\n    return rows\nprint(json.dumps({"sync": sync_rows, "async": asyncio.run(main()), "body": body}))\n`, { ...process.env, LOCKSTEP_BASE_URL: "" });
      expect(py.status, py.stderr).toBe(0);
      expect(JSON.parse(py.stdout)).toEqual({ sync: ["one", "two", "three"], async: ["one", "two", "three"], body: input });
      expect(bodies.every((body) => body.filter === "keep" && body.limit === 2)).toBe(true);
      expect(new Set(bodies.map((body) => Number(body.page)))).toEqual(new Set([1, 2, 3]));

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

  it("uses explicit base URL, then LOCKSTEP_BASE_URL, then the first OpenAPI server", async () => {
    const origin = (name: string) => listen((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ origin: name }));
    });
    const specServer = await origin("spec");
    const envServer = await origin("env");
    const explicitServer = await origin("explicit");
    const previous = process.env.LOCKSTEP_BASE_URL;
    try {
      const ir = parseOpenApi("defaults.json", spec(specServer.url));
      const dir = mkdtempSync(join(tmpdir(), "lockstep-server-default-"));
      writeGenerated(dir, generateSurfaces(ir).files);
      const mod = await import(`${pathToFileURL(transpile(dir)).href}?v=${Date.now()}`) as Record<string, new (options?: { baseUrl?: string }) => {
        raw: { getDefault(): Promise<{ origin: string }> };
      }>;
      const Client = mod[clientClassName(ir)];
      delete process.env.LOCKSTEP_BASE_URL;
      expect((await new Client().raw.getDefault()).origin).toBe("spec");
      process.env.LOCKSTEP_BASE_URL = envServer.url;
      expect((await new Client().raw.getDefault()).origin).toBe("env");
      expect((await new Client({ baseUrl: explicitServer.url }).raw.getDefault()).origin).toBe("explicit");

      const py = await python(dir, `import json, os, sys\nsys.path.insert(0, ${JSON.stringify(dir)})\nimport sdk\nos.environ.pop("LOCKSTEP_BASE_URL", None)\na = sdk.${clientClassName(ir)}().raw.getDefault()["origin"]\nos.environ["LOCKSTEP_BASE_URL"] = ${JSON.stringify(envServer.url)}\nb = sdk.${clientClassName(ir)}().raw.getDefault()["origin"]\nc = sdk.${clientClassName(ir)}(${JSON.stringify(explicitServer.url)}).raw.getDefault()["origin"]\nprint(json.dumps([a, b, c]))\n`);
      expect(py.status, py.stderr).toBe(0);
      expect(JSON.parse(py.stdout)).toEqual(["spec", "env", "explicit"]);
    } finally {
      if (previous === undefined) delete process.env.LOCKSTEP_BASE_URL;
      else process.env.LOCKSTEP_BASE_URL = previous;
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
    expect(JSON.parse(sync.stdout)).toMatchObject({ score: 0 });
    expect(JSON.parse(asyncResult.stdout)).toMatchObject({ score: 0 });
  }, 30_000);
});
