import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { compare, runHttp, runPython, runTs, type Step } from "../src/harness.js";
import { hasMoreContinuation, walkGetPages } from "../src/paginate.js";
import { spawnPython } from "../src/python-floor.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";

/**
 * The Resend list shape, trimmed from its published spec: `{ object, has_more, data }`
 * with no cursor field, continued by sending the last row's id as `after`. OpenAI's
 * lists are the same shape with a `last_id` beside the rows. A pager that only reads
 * cursor fields ends every walk on page one, silently.
 */
function resendSpec(rowId = true): string {
  const email = {
    type: "object",
    required: rowId ? ["id"] : [],
    properties: rowId ? { id: { type: "string" }, subject: { type: "string" } } : { subject: { type: "string" } },
  };
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Resend", version: "1.5.1" },
    servers: [{ url: "https://api.resend.com" }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      parameters: {
        PaginationLimit: { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100 } },
        PaginationAfter: { name: "after", in: "query", schema: { type: "string" } },
        PaginationBefore: { name: "before", in: "query", schema: { type: "string" } },
      },
      schemas: {
        Email: email,
        ListEmailsResponse: {
          type: "object",
          properties: {
            object: { type: "string", example: "list" },
            has_more: { type: "boolean", example: false },
            data: { type: "array", items: { $ref: "#/components/schemas/Email" } },
          },
        },
      },
    },
    paths: {
      "/emails": {
        get: {
          operationId: "listEmails",
          tags: ["emails"],
          parameters: [
            { $ref: "#/components/parameters/PaginationLimit" },
            { $ref: "#/components/parameters/PaginationAfter" },
            { $ref: "#/components/parameters/PaginationBefore" },
          ],
          responses: { "200": { description: "OK", content: { "application/json": { schema: { $ref: "#/components/schemas/ListEmailsResponse" } } } } },
        },
      },
    },
  });
}

const EMAILS = ["e1", "e2", "e3", "e4", "e5"];

/** Serves EMAILS the way Resend does: `after=<id>` continues, `has_more` says whether to. */
function resendPage(url: URL, withIds = true): unknown {
  const limit = Number(url.searchParams.get("limit") ?? 20);
  const after = url.searchParams.get("after");
  const start = after ? EMAILS.indexOf(after) + 1 : 0;
  const rows = EMAILS.slice(start, start + limit);
  return {
    object: "list",
    has_more: start + limit < EMAILS.length,
    data: rows.map((id) => (withIds ? { id, subject: `s-${id}` } : { subject: `s-${id}` })),
  };
}

let seen: string[] = [];
let body: (url: URL) => unknown = (url) => resendPage(url);
let baseUrl = "";
let close: () => Promise<void> = async () => {};
const kits: string[] = [];

function kit(spec: string): { dir: string; className: string } {
  const ir = parseOpenApi("resend.json", spec);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-has-more-"));
  kits.push(dir);
  writeGenerated(dir, generateSurfaces(ir).files);
  return { dir, className: clientClassName(ir) };
}

async function tsEmails(dir: string): Promise<{ list(query?: Record<string, unknown>): AsyncIterable<{ id?: string; subject?: string }> }> {
  // The kit's own client class, from the compiled module tree the package ships; a list method is its own pager.
  const sdk = await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href) as Record<string, unknown>;
  const Client = Object.entries(sdk).find(([name, value]) => typeof value === "function" && name.endsWith("Client") && name !== "BaseClient")![1] as new (options: unknown) => { emails: never };
  return new Client({ baseUrl, apiKey: "k" }).emails;
}

function python(dir: string, code: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawnPython(["-c", code], { cwd: dir, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", fail);
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

beforeAll(async () => {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    seen.push(url.pathname + url.search);
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body(url)));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  close = () => new Promise((done) => server.close(() => done()));
});

afterAll(async () => {
  await close();
  for (const dir of kits) rmSync(dir, { recursive: true, force: true });
});

describe("a has_more page with no cursor field", () => {
  const withIds = kit(resendSpec());

  it("walks every page in TypeScript by sending the last row's id as after", async () => {
    seen = [];
    body = (url) => resendPage(url);
    const ids: string[] = [];
    for await (const email of (await tsEmails(withIds.dir)).list({ limit: 2 })) ids.push(email.id!);
    expect(ids).toEqual(EMAILS);
    expect(seen).toEqual(["/emails?limit=2", "/emails?limit=2&after=e2", "/emails?limit=2&after=e4"]);
  });

  it("walks the same pages in sync and async Python", async () => {
    seen = [];
    body = (url) => resendPage(url);
    const run = await python(withIds.dir, `import asyncio, json, sdk

def sync_rows():
    return [row["id"] for row in sdk.${withIds.className}(base_url=${JSON.stringify(baseUrl)}, api_key="k").emails.paginate(limit=2)]

async def async_rows():
    return [row["id"] async for row in sdk.Async${withIds.className}(base_url=${JSON.stringify(baseUrl)}, api_key="k").emails.paginate(limit=2)]

print(json.dumps({"sync": sync_rows(), "async": asyncio.run(async_rows())}))
`);
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ sync: EMAILS, async: EMAILS });
    expect(seen.filter((url) => url.includes("after=e4"))).toHaveLength(2);
  }, 60_000);

  it("walks the same pages in the HTTP oracle the check compares against", async () => {
    const ir = parseOpenApi("resend.json", resendSpec());
    const op = ir.resources.flatMap((resource) => resource.operations).find((row) => row.id === "listEmails")!;
    body = (url) => resendPage(url);
    const walk = await walkGetPages(`${baseUrl}/emails?limit=2`, { maxPages: 5, itemsPath: op.pagination?.itemsPath, pagination: op.pagination });
    expect(walk).toMatchObject({ ids: EMAILS, pages: 3 });
  });

  it("prefers the last row's id, then a last_id beside the rows, and only for an after-style parameter", () => {
    expect(hasMoreContinuation({ has_more: true, data: [{ id: "a" }, { id: "b" }] }, "$.data", "after")).toBe("b");
    expect(hasMoreContinuation({ has_more: true, last_id: "z", data: [{ name: "a" }] }, "$.data", "starting_after")).toBe("z");
    expect(hasMoreContinuation({ hasMore: true, data: [{ id: 7 }] }, "$.data", "startingAfter")).toBe("7");
    expect(hasMoreContinuation({ has_more: false, data: [{ id: "a" }] }, "$.data", "after")).toBeUndefined();
    expect(hasMoreContinuation({ has_more: true, data: [{ id: "a" }] }, "$.data", "cursor")).toBeUndefined();
  });
});

describe("a has_more page that nothing can continue", () => {
  const noIds = kit(resendSpec(false));

  it("throws in TypeScript instead of ending the walk with rows left on the server", async () => {
    seen = [];
    body = (url) => resendPage(url, false);
    const subjects: string[] = [];
    const walk = async (): Promise<void> => {
      for await (const email of (await tsEmails(noIds.dir)).list({ limit: 2 })) subjects.push(email.subject!);
    };
    await expect(walk()).rejects.toThrow(/has_more/);
    expect(subjects).toEqual(["s-e1", "s-e2"]);
    expect(seen).toHaveLength(1);
  });

  it("raises in sync and async Python", async () => {
    body = (url) => resendPage(url, false);
    const run = await python(noIds.dir, `import asyncio, json, sdk

def sync_error():
    try:
        list(sdk.${noIds.className}(base_url=${JSON.stringify(baseUrl)}, api_key="k").emails.paginate(limit=2))
    except sdk.ResponseDecodeError as error:
        return str(error)
    return "no error"

async def async_error():
    try:
        [row async for row in sdk.Async${noIds.className}(base_url=${JSON.stringify(baseUrl)}, api_key="k").emails.paginate(limit=2)]
    except sdk.ResponseDecodeError as error:
        return str(error)
    return "no error"

print(json.dumps([sync_error(), asyncio.run(async_error())]))
`);
    expect(run.status, run.stderr).toBe(0);
    const [syncError, asyncError] = JSON.parse(run.stdout) as string[];
    expect(syncError).toMatch(/has_more/);
    expect(asyncError).toMatch(/has_more/);
  }, 60_000);
});

describe("the reference server on a has_more list", () => {
  it("says has_more only while rows remain, continues after=<id>, and every surface walks the same rows", async () => {
    const ir = parseOpenApi("resend.json", resendSpec());
    const { dir, className } = kit(resendSpec());
    const server = await startReferenceServer(ir);
    try {
      const headers = { authorization: `Bearer ${server.token}` };
      const first = await fetch(`${server.url}/emails?limit=2`, { headers }).then((response) => response.json()) as { has_more: boolean; data: Array<{ id: string }> };
      expect(first.has_more).toBe(true);
      const last = first.data.at(-1)!.id;
      const second = await fetch(`${server.url}/emails?limit=2&after=${encodeURIComponent(last)}`, { headers }).then((response) => response.json()) as { data: Array<{ id: string }> };
      expect(second.data.map((row) => row.id)).not.toContain(last);
      expect(second.data).toHaveLength(2);

      const steps: Step[] = [{ name: "walk emails", operationId: "listEmails", args: {}, query: { limit: 2 }, walkPages: 3 }];
      const http = await runHttp(ir, steps, { baseUrl: server.url, token: server.token });
      expect(http[0]?.walk).toMatchObject({ pages: 3 });
      expect(http[0]?.walk?.ids).toHaveLength(5);
      const tsRows = await runTs(join(dir, "sdk.ts"), className, ir, steps, { baseUrl: server.url, token: server.token });
      const pyRows = await runPython(join(dir, "sdk.py"), className, ir, steps, { baseUrl: server.url, token: server.token });
      const report = compare(http, [...tsRows, ...pyRows], ir.schemas);
      expect(report.mismatches).toEqual([]);
    } finally {
      await server.close();
    }
  }, 60_000);
});
