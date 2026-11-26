import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { runLocalCheck } from "../src/check.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { compare, runHttp, runTs, type Step } from "../src/harness.js";
import { proposeScenarios } from "../src/propose.js";
import { spawnPython } from "../src/python-floor.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";

/** Jotform's shape: offset+limit pagination, every row under an untyped envelope
 *  field the docs never gave a schema (`content`). The money bug: the direct list
 *  returns the envelope while paginate yields zero rows in silence. */
const OFFSET_ENVELOPE_SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Giftform", version: "1.0.0" },
  servers: [{ url: "https://giftform.example" }],
  paths: {
    "/things": {
      get: {
        operationId: "listThings",
        parameters: [
          { in: "query", name: "offset", schema: { type: "integer" } },
          { in: "query", name: "limit", schema: { type: "integer" } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Envelope" } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Envelope: {
        type: "object",
        required: ["responseCode", "message", "content"],
        properties: {
          responseCode: { type: "integer" },
          message: { type: "string" },
          content: { description: "Untyped rows: the docs source declares no response schemas." },
        },
      },
    },
  },
});

/** Same offset style, typed rows: the sabotage target for the check gate. */
const OFFSET_TYPED_SPEC = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Gatecheck", version: "1.0.0" },
  servers: [{ url: "https://gatecheck.example" }],
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          { in: "query", name: "offset", schema: { type: "integer" } },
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
                  },
                },
              },
            },
          },
        },
      },
    },
  },
});

function transpileSdk(dir: string): string {
  const source = readFileSync(join(dir, "sdk.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  writeFileSync(join(dir, ".sdk.js"), js);
  return join(dir, ".sdk.js");
}

function generateTo(spec: string, name: string): { ir: ReturnType<typeof parseOpenApi>; dir: string } {
  const ir = parseOpenApi(name, spec);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-pager-cov-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  return { ir, dir };
}

function runPythonProbe(dir: string, code: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawnPython(["-c", code], { cwd: dir, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error("python pager probe timed out"));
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

describe("offset + envelope pagers (the Jotform shape)", () => {
  it("reads the sole untyped field as the items path", () => {
    const ir = parseOpenApi("giftform.json", OFFSET_ENVELOPE_SPEC);
    expect(ir.resources[0]?.operations[0]?.pagination).toMatchObject({
      style: "offset",
      param: "offset",
      limitParam: "limit",
      itemsPath: "$.content",
    });
  });

  it("walks every page in HTTP, TypeScript, and both Python clients", async () => {
    const { ir, dir } = generateTo(OFFSET_ENVELOPE_SPEC, "giftform.json");
    transpileSdk(dir);
    const server = await startReferenceServer(ir);
    try {
      const steps: Step[] = [{ name: "walk things", operationId: "listThings", args: {}, query: { limit: 2 }, walkPages: 3 }];
      const http = await runHttp(ir, steps, { baseUrl: server.url, token: server.token });
      expect(http[0]?.walk?.ids.length).toBe(5);
      const tsClient = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, {
        baseUrl: server.url,
        token: server.token,
      });
      expect(tsClient[0]?.walkError, tsClient[0]?.walkError).toBeUndefined();
      expect(tsClient[0]?.walk?.ids).toEqual(http[0]?.walk?.ids);
      expect(compare(http, tsClient, ir.schemas).mismatches.map((row) => row.cause)).toEqual([]);
      const className = clientClassName(ir);
      const python = await runPythonProbe(dir, `import asyncio, json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
import sdk
token = ${JSON.stringify(server.token)}
base = ${JSON.stringify(server.url)}

def sync_rows():
    client = sdk.${className}(base_url=base, api_key=token)
    return len(list(client.things.list(limit=2)))

async def async_rows():
    client = sdk.Async${className}(base_url=base, api_key=token)
    return len([row async for row in client.things.list(limit=2)])

print(json.dumps({"sync": sync_rows(), "async": asyncio.run(async_rows())}))
`);
      expect(python.status, python.stderr).toBe(0);
      expect(JSON.parse(python.stdout)).toEqual({ sync: 5, async: 5 });
    } finally {
      await server.close();
    }
  }, 60_000);

  it("locates rows under any sole array key on the wire, and ends the list when there is none", async () => {
    // Two untyped fields keep the itemsPath ambiguous ($), so the pager reads loose.
    // design-pr6 6.8: the old pagers threw "cannot locate rows"; the native ones end the list on a page with no
    // row array (design 5.4, vector pagination/items-not-an-array-ends), the same in TypeScript and Python (b).
    const spec = JSON.parse(OFFSET_ENVELOPE_SPEC) as {
      components: { schemas: { Envelope: { properties: Record<string, unknown> } } };
    };
    spec.components.schemas.Envelope.properties.extra = { description: "also untyped" };
    const { ir, dir } = generateTo(JSON.stringify(spec), "giftform-ambiguous.json");
    expect(ir.resources[0]?.operations[0]?.pagination?.itemsPath).toBe("$");
    const mod = (await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href)) as Record<
      string,
      new (opts: { baseUrl: string }) => { things: { list: (params?: object) => AsyncIterable<unknown> } }
    >;
    const Client = mod[clientClassName(ir)]!;
    let served: Record<string, unknown> = {
      responseCode: 0,
      message: "ok",
      content: [{ id: "a" }],
      extra: "not rows",
    };
    let hits = 0;
    const server = await serve((_url, res) => {
      hits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(served));
    });
    try {
      const rows: unknown[] = [];
      // An offset page that names no total continues while it has rows (design 5.4), so take the first one.
      for await (const row of new Client({ baseUrl: server.url }).things.list({ limit: 2 })) {
        rows.push(row);
        break;
      }
      expect(rows).toEqual([{ id: "a" }]);
      served = { responseCode: 0, message: "ok" };
      hits = 0;
      const none: unknown[] = [];
      for await (const row of new Client({ baseUrl: server.url }).things.list({ limit: 2 })) none.push(row);
      expect(none).toEqual([]);
      expect(hits).toBe(1);
      const className = clientClassName(ir);
      served = { responseCode: 0, message: "ok", content: [{ id: "a" }], extra: "not rows" };
      const python = await runPythonProbe(dir, `import json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
import sdk
client = sdk.${className}(base_url=${JSON.stringify(server.url)})
first = client.things.list(limit=2).first_page()
print(json.dumps([row if isinstance(row, dict) else row.to_dict() for row in first.items]))
`);
      expect(python.status, python.stderr).toBe(0);
      expect(JSON.parse(python.stdout)).toEqual([{ id: "a" }]);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("check exercises pagers", () => {
  it("proposes a runnable page walk for offset pagination", () => {
    const ir = parseOpenApi("giftform.json", OFFSET_ENVELOPE_SPEC);
    const proposed = proposeScenarios(ir);
    const paging = proposed.find((item) => item.reason === "pagination");
    expect(paging).toBeDefined();
    expect(paging?.needsHuman).toEqual([]);
    expect(paging?.steps[0]?.walkPages).toBe(3);
    expect(paging?.steps[1]?.query?.offset).toBe(2);
  });

  it("keeps a page-walk proposal for every pageable resource, whatever the budget", () => {
    const base = JSON.parse(OFFSET_ENVELOPE_SPEC) as { paths: Record<string, unknown> };
    const listPath = base.paths["/things"];
    base.paths["/widgets"] = JSON.parse(
      JSON.stringify(listPath).replace("listThings", "listWidgets"),
    );
    base.paths["/gadgets"] = JSON.parse(
      JSON.stringify(listPath).replace("listThings", "listGadgets"),
    );
    const ir = parseOpenApi("giftform-many.json", JSON.stringify(base));
    // A budget of one cannot drop the page-walk gates: one per pageable resource survives.
    const proposed = proposeScenarios(ir, 1);
    const walks = proposed.filter((item) => item.reason === "pagination" && item.steps[0]?.walkPages);
    expect(walks).toHaveLength(3);
    for (const walk of walks) expect(walk.needsHuman).toEqual([]);
  });

  it("proposes a runnable walk for a cursor list without a declared cursor field", () => {
    const spec = JSON.parse(OFFSET_TYPED_SPEC) as {
      paths: { "/items": { get: { parameters: Array<{ name: string; in: string; schema: object }> } } };
    };
    spec.paths["/items"].get.parameters = [
      { in: "query", name: "cursor", schema: { type: "string" } },
      { in: "query", name: "limit", schema: { type: "integer" } },
    ];
    const ir = parseOpenApi("cursor-loose.json", JSON.stringify(spec));
    expect(ir.resources[0]?.operations[0]?.pagination?.cursorPath).toBeUndefined();
    const paging = proposeScenarios(ir).find((item) => item.reason === "pagination");
    expect(paging?.needsHuman).toEqual([]);
    expect(paging?.steps).toHaveLength(1);
    expect(paging?.steps[0]?.walkPages).toBe(3);
  });

  it("fails check when the generated pager stops after page one", async () => {
    const ir = parseOpenApi("gatecheck.json", OFFSET_TYPED_SPEC);
    const clean = generateSurfaces(ir, { sanitizeIds: true }).files;
    // The native kit pages in the vendored runtime: its offset stepper is made to stop after page one.
    const PAGER = "sdk/core/pagination.ts";
    const sabotaged = { ...clean, [PAGER]: clean[PAGER]!.replace("      if (!items.length) return done;\n      const total = step.total", "      return done;\n      const total = step.total") };
    expect(sabotaged[PAGER]).not.toBe(clean[PAGER]);
    const broken = await runLocalCheck(ir, { limit: 20, claims: false, files: sabotaged });
    const claim = broken.claims.find((row) => row.id === "1");
    expect(claim?.ok).toBe(false);
    expect(claim?.detail).toMatch(/pagination: expected 5 items/);
    const healthy = await runLocalCheck(ir, { limit: 20, claims: false, files: clean });
    expect(healthy.claims.find((row) => row.id === "1")?.ok).toBe(true);
  }, 120_000);

  it("fails check loudly when the pager throws instead of walking", async () => {
    const ir = parseOpenApi("gatecheck.json", OFFSET_TYPED_SPEC);
    const clean = generateSurfaces(ir, { sanitizeIds: true }).files;
    const sabotaged = {
      ...clean,
      // The vendored runtime's next-page fetch throws instead of walking. (The stepper runs as page one arrives in
      // the native runtime, so a throw there fails the call, not the walk; design-pr6 6.8 b.)
      "sdk/core/pagination.ts": clean["sdk/core/pagination.ts"]!.replace(
        "  async getNextPage(): Promise<Page<Item, Body>> {\n",
        '  async getNextPage(): Promise<Page<Item, Body>> {\n    throw new Error("sabotaged pager");\n',
      ),
    };
    expect(sabotaged["sdk/core/pagination.ts"]).not.toBe(clean["sdk/core/pagination.ts"]);
    const broken = await runLocalCheck(ir, { limit: 20, claims: false, files: sabotaged });
    const claim = broken.claims.find((row) => row.id === "1");
    expect(claim?.ok).toBe(false);
    expect(claim?.detail).toMatch(/generated pager could not walk pages/);
  }, 120_000);

  it("does not demand walk evidence from an operation the generator gives no pager", async () => {
    // A path parameter is enough for isPageable to withhold the pager. Asking the walk
    // question anyway made the harness record its own gap as a client mismatch.
    const ir = parseOpenApi("scoped-list.json", JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Scoped", version: "1.0.0" },
      paths: {
        "/orgs/{org}/things": {
          get: {
            operationId: "listOrgThings",
            parameters: [
              { name: "org", in: "path", required: true, schema: { type: "string" } },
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
                      required: ["data"],
                      properties: {
                        data: {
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
    const dir = mkdtempSync(join(tmpdir(), "lockstep-scoped-list-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const server = await serve((url, res) => {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: offset < 4 ? [{ id: `s${offset}` }, { id: `s${offset + 1}` }] : [] }));
    });
    try {
      const steps: Step[] = [
        { name: "walk org things", operationId: "listOrgThings", args: { org: "acme" }, query: { limit: 2 }, walkPages: 3 },
      ];
      const http = await runHttp(ir, steps, { baseUrl: server.url });
      const tsRows = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, { baseUrl: server.url });
      expect(http[0]?.walk).toBeUndefined();
      expect(compare(http, tsRows, ir.schemas).mismatches).toEqual([]);
    } finally {
      await server.close();
    }
  }, 120_000);
});

describe("reference-server pages stay walkable (census findings)", () => {
  it("keeps an identity-less item's own fields when shaping a row (Asana Goal, GitHub advisory)", async () => {
    const { shapeSuccess } = await import("../src/serve.js");
    // No `id`, identity under `gid`, first object-valued field `owner`: the old wrap
    // heuristic stuffed the whole record into `owner` and re-served index-stamped gids.
    const goal = {
      kind: "object" as const,
      properties: {
        gid: { kind: "string" as const, nullable: false },
        name: { kind: "string" as const, nullable: false },
        owner: {
          kind: "object" as const,
          properties: { gid: { kind: "string" as const, nullable: false } },
          required: [],
          additional: false,
          nullable: false,
        },
      },
      required: [],
      additional: false,
      nullable: false,
    };
    const shaped = shapeSuccess(goal, {}, { index: 1, overlay: { gid: "gid_3", name: "name_3" } }) as Record<string, unknown>;
    expect(shaped.gid).toBe("gid_3");
    expect(shaped.name).toBe("name_3");
  });

  it("seeds the id off the schema that declares one, not a foreign get op (callfire)", async () => {
    const { seedRecord } = await import("../src/serve.js");
    const spec = JSON.parse(OFFSET_TYPED_SPEC.replace('"id":{"type":"string"}', '"id":{"type":"integer"}')) as {
      paths: Record<string, unknown>;
    };
    // A get op for a DIFFERENT entity (no id property, string path param) in the same
    // resource: the seed id must still come from the integer-id list item.
    spec.paths["/items/{toNumber}"] = {
      get: {
        operationId: "getItemDnc",
        parameters: [{ in: "path", name: "toNumber", required: true, schema: { type: "string" } }],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: { type: "object", properties: { blocked: { type: "boolean" } } },
              },
            },
          },
        },
      },
    };
    const ir = parseOpenApi("callfire-shape.json", JSON.stringify(spec));
    const resource = ir.resources.find((item) => item.operations.some((op) => op.id === "listItems"))!;
    const seed = seedRecord(resource, 3, ir.schemas);
    expect(typeof seed.id).toBe("number");
  });

  it("plants rows under a loose key when the page declares no shape at all", async () => {
    const { shapeSuccess } = await import("../src/serve.js");
    const page = shapeSuccess({ kind: "any" }, {}, { index: 0, itemsPath: "$", items: [{ id: "a" }] });
    expect(page).toEqual({ data: [{ id: "a" }] });
  });

  it("reads an array through a nullable union as the items path (AWS shape)", () => {
    const spec = JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Profiler", version: "1.0.0" },
      paths: {
        "/profilingGroups": {
          get: {
            operationId: "listProfilingGroups",
            parameters: [
              { in: "query", name: "offset", schema: { type: "integer" } },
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
                        profilingGroupNames: { oneOf: [{ type: "array", items: { type: "string" } }, { type: "null" }] },
                        profilingGroups: {
                          oneOf: [
                            { type: "array", items: { type: "object", properties: { id: { type: "string" } } } },
                            { type: "null" },
                          ],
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
    });
    const ir = parseOpenApi("profiler.json", spec);
    // Rows of objects beat rows of scalars when several union-wrapped arrays compete.
    expect(ir.resources[0]?.operations[0]?.pagination?.itemsPath).toBe("$.profilingGroups");
  });

  it("does not treat a declared cursor carrying a slash as a relative link", async () => {
    const { nextPageUrl, pageExhausted } = await import("../src/paginate.js");
    // About a third of 24-character base64 cursors carry a slash. Read as a relative
    // URL it resolves to a path that does not exist and the oracle walk stops at page one.
    const pagination = { style: "cursor" as const, param: "cursor", cursorPath: "$.next" };
    const body = { items: [{ id: "a" }], next: "eyJvIjoxfQ/abc==" };
    const current = new URL("https://api.example.com/v1/things?limit=2");
    expect(pageExhausted(body, "$.items", current, pagination)).toBe(false);
    expect(nextPageUrl(body, pagination, current))
      .toBe("https://api.example.com/v1/things?limit=2&cursor=eyJvIjoxfQ%2Fabc%3D%3D");
    // A real relative reference in the same field is still a link.
    expect(nextPageUrl({ ...body, next: "/v1/things?cursor=2" }, pagination, current))
      .toBe("https://api.example.com/v1/things?cursor=2");
  });

  it("does not treat a bare token in next as a fetchable link (Bitbucket)", async () => {
    const { nextPageUrl, pageExhausted } = await import("../src/paginate.js");
    const pagination = { style: "page" as const, param: "page" };
    const body = { values: [{ id: "a" }, { id: "b" }], next: "2" };
    const current = new URL("http://127.0.0.1/repositories?pagelen=2");
    expect(pageExhausted(body, "$.values", current, pagination)).toBe(false);
    const next = nextPageUrl(body, pagination, current);
    expect(next).toContain("http://127.0.0.1/repositories");
    expect(next).toContain("page=2");
  });
});

describe("the walk cap bounds requests, not ids (PR #40 F1)", () => {
  it("terminates on an oracle that serves full pages of id-less rows and ignores offset", async () => {
    const { ir, dir } = generateTo(
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Hangcheck", version: "1.0.0" },
        servers: [{ url: "https://hangcheck.example" }],
        paths: {
          "/items": {
            get: {
              operationId: "listItems",
              parameters: [
                { in: "query", name: "offset", schema: { type: "integer" } },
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
                            items: { type: "object", properties: { x: { type: "integer" } } },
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
      }),
      "hangcheck.json",
    );
    let hits = 0;
    // Ignores offset, always a full page of id-less rows, no next field: the pre-fix
    // cap gated on ids.length and id-less rows never advanced it, so this looped forever.
    const server = await serve((_url, res) => {
      hits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ x: 1 }, { x: 2 }] }));
    });
    try {
      const steps: Step[] = [{ name: "walk items", operationId: "listItems", args: {}, query: { limit: 2 }, walkPages: 3 }];
      const walked = await Promise.race([
        runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, { baseUrl: server.url }).then(() => "finished"),
        new Promise((ok) => setTimeout(() => ok("TIMEOUT"), 10_000)),
      ]);
      expect(walked).toBe("finished");
      // walkPages 3 * pageSize 2 = 6-row cap; a handful of 2-row pages crosses it.
      expect(hits).toBeLessThan(10);
    } finally {
      await server.close();
    }
  }, 30_000);
});

describe("a declared itemsPath is read strictly (PR #40 F2)", () => {
  it("matches the emitted pager: rows under an off-spec key read as zero, not found loose", async () => {
    const { itemsFromPage } = await import("../src/paginate.js");
    // Declared $.content, but the wire serves rows under a different key. The emitted
    // pager reads `page?.content ?? []` (zero); the harness must not find them loose.
    const offSpec = { responseCode: 200, weird_rows: [{ id: "w1" }, { id: "w2" }] };
    expect(itemsFromPage(offSpec, "$.content")).toEqual([]);
    // The declared key present is read; the sole-array loose rule still fires for "$".
    expect(itemsFromPage({ content: [{ id: "a" }] }, "$.content")).toEqual([{ id: "a" }]);
    expect(itemsFromPage(offSpec, "$")).toEqual([{ id: "w1" }, { id: "w2" }]);
  });
});

describe("non-strict consumers", () => {
  it("typechecks the generated sdk.ts without strict", () => {
    // Cursor param typed integer plus offset pagers: both are the TS2322 sites the
    // bench autopsy hit when a consumer compiles the kit under a plain tsconfig.
    const cursorSpec = JSON.parse(OFFSET_TYPED_SPEC) as {
      paths: { "/items": { get: { parameters: Array<{ name: string; in: string; schema: object }> } } };
    };
    cursorSpec.paths["/items"].get.parameters = [
      { in: "query", name: "cursor", schema: { type: "integer" } },
      { in: "query", name: "limit", schema: { type: "integer" } },
    ];
    for (const [name, spec] of [
      ["giftform.json", OFFSET_ENVELOPE_SPEC],
      ["cursor-int.json", JSON.stringify(cursorSpec)],
    ] as const) {
      // The kit's sources import with .ts specifiers (the build rewrites them), so a consumer compiling the sources
      // needs allowImportingTsExtensions; everything else is a plain, non-strict tsconfig.
      const { dir } = generateTo(spec, name);
      const program = ts.createProgram({
        rootNames: [join(dir, "sdk.ts")],
        options: {
          module: ts.ModuleKind.NodeNext,
          moduleResolution: ts.ModuleResolutionKind.NodeNext,
          noEmit: true,
          allowImportingTsExtensions: true,
          skipLibCheck: true,
          strict: false,
          target: ts.ScriptTarget.ES2022,
        },
      });
      const diagnostics = ts.getPreEmitDiagnostics(program).map((diagnostic) => ({
        code: diagnostic.code,
        text: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      }));
      expect(diagnostics, name).toEqual([]);
    }
  }, 60_000);
});
