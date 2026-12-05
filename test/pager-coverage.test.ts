import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { editKit, engineCheck, kitFilesEnding } from "./helpers/engine-check.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import type { KitSubjectId } from "../src/subjects/types.js";
import type { Script } from "../src/wirekit/script.js";
import { startPagerKit } from "./helpers/kit-pager.js";
import { spawnPython } from "../src/python-floor.js";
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

/** The SDK subjects of a kit: each pager is walked and judged on its own. */
const SDKS: readonly KitSubjectId[] = ["ts", "python", "python-async"];
const json = (body: unknown, status = 200): Script["steps"][number]["respond"][number] => ({ status, body: { json: body } });
const rowsOf = (items: unknown[] | undefined): string[] => (items ?? []).map((row) => (row as { id: string }).id);

/** One list at /things with these query parameters and this page schema. */
function listSpec(parameters: object[], properties: Record<string, unknown>, required: string[]): string {
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Things", version: "1.0.0" },
    paths: {
      "/things": {
        get: {
          operationId: "listThings",
          parameters,
          responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", required, properties } } } } },
        },
      },
    },
  });
}
const idRows = { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } };

/** Plants in the built TypeScript modules the subjects run (dist/sdk), in every file the pattern is found in. */
function sabotagePager(kit: string, pattern: RegExp, replacement: string): void {
  const files = kitFilesEnding(kit, ".mjs").filter((path) => path.startsWith("dist/sdk/") && pattern.test(readFileSync(join(kit, path), "utf8")));
  expect(files.length, "the plant found a pager to break").toBeGreaterThan(0);
  for (const path of files) editKit(kit, path, (text) => text.replace(pattern, replacement));
}

describe("check exercises pagers", () => {
  it("fails check when the generated pager stops after page one", async () => {
    // The clean kit first: a red here is not the pager's, and the sabotage below would then prove nothing.
    const healthy = await engineCheck(OFFSET_TYPED_SPEC, { subjects: ["ts"] });
    expect(healthy.ok, healthy.failures.join("\n") || healthy.text).toBe(true);
    // The native kit pages in the vendored runtime: its offset stepper is made to stop after page one.
    const broken = await engineCheck(OFFSET_TYPED_SPEC, { subjects: ["ts"], edit: (kit) => sabotagePager(kit, /if \(!items\.length\)\s*return done;(\s*const total = step\.total)/, "return done;$1") });
    expect(broken.ok).toBe(false);
    expect(broken.failures.some((line) => line.includes("sdk:typescript"))).toBe(true);
  }, 120_000);

  // The plant must hit the line that reads a page's rows. The first "const rows = " of the module
  // is in a doc comment, and a plant there changed nothing: the test stayed red for another reason
  // (the page script fed page 1 forever) and would have turned green on a kit that was never broken.
  it("fails check loudly when the pager throws instead of walking", async () => {
    const healthy = await engineCheck(OFFSET_TYPED_SPEC, { subjects: ["ts"] });
    expect(healthy.ok, healthy.failures.join("\n") || healthy.text).toBe(true);
    // The vendored runtime's next-page fetch throws instead of walking. (The stepper runs as page one arrives in
    // the native runtime, so a throw there fails the call, not the walk; design-pr6 6.8 b.)
    const broken = await engineCheck(OFFSET_TYPED_SPEC, { subjects: ["ts"], edit: (kit) => sabotagePager(kit, /async getNextPage\(\) \{/, 'async getNextPage() {\n        throw new Error("sabotaged pager");') });
    expect(broken.ok).toBe(false);
    expect(broken.failures.some((line) => line.includes("sdk:typescript"))).toBe(true);
  }, 120_000);

  it("does not demand walk evidence from an operation the generator gives no pager", async () => {
    // A list that answers an event stream has page facts and no pager: isPageable withholds it (a list under a
    // path parameter pages since design-pr6 4.12). Asking the walk question anyway made the harness record its
    // own gap as a client mismatch. The plain read beside it gives check a call it can prove (a stream is not
    // proven on the stand-in), so the run is judged.
    const spec = JSON.stringify({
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
                content: { "text/event-stream": { schema: { type: "object", required: ["data"], properties: { data: idRows } } } },
              },
            },
          },
        },
        "/orgs/{org}": {
          get: {
            operationId: "getOrg",
            parameters: [{ name: "org", in: "path", required: true, schema: { type: "string" } }],
            responses: {
              "200": { description: "ok", content: { "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } } },
            },
          },
        },
      },
    });
    const kit = await startPagerKit(spec, SDKS);
    try {
      for (const id of SDKS) {
        // No pager in the kit: the walk is not provable, and nothing is sent.
        const walk = await kit.iterate(id, "GET /orgs/{org}/things", { limit: 2 }, { steps: [] });
        expect(walk.result, id).toMatchObject({ kind: "not-provable", reason: "unsupported-mode" });
      }
    } finally {
      await kit.close();
    }
    // And check passes the kit: an operation with no pager is not failed for the walk it cannot make.
    const checked = await engineCheck(spec, { subjects: ["ts"] });
    expect(checked.ok, checked.failures.join("\n") || checked.text).toBe(true);
  }, 120_000);
});

describe("reference-server pages stay walkable (census findings)", () => {
  it("keeps an identity-less item's own fields when shaping a row (Asana Goal, GitHub advisory)", async () => {
    const { shapeSuccess } = await import("../src/legacy-emit/reference-values.js");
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
    const { seedRecord } = await import("../src/legacy-emit/reference-values.js");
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
    const { shapeSuccess } = await import("../src/legacy-emit/reference-values.js");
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
    // About a third of 24-character base64 cursors carry a slash. Read as a relative
    // URL it resolves to a path that does not exist and the walk stops at page one.
    const spec = listSpec(
      [{ in: "query", name: "cursor", schema: { type: "string" } }, { in: "query", name: "limit", schema: { type: "integer" } }],
      { items: idRows, next_cursor: { type: "string", nullable: true } },
      ["items"],
    );
    const script: Script = {
      steps: [
        { match: { method: "GET", path: "/things", query: { cursor: "^eyJvIjoxfQ/abc==$" } }, respond: [json({ items: [{ id: "b" }], next_cursor: null })] },
        { match: { method: "GET", path: "/things", query: { cursor: "." } }, respond: [json({ error: "no such cursor" }, 404)] },
        { match: { method: "GET", path: "/things" }, respond: [json({ items: [{ id: "a" }], next_cursor: "eyJvIjoxfQ/abc==" })] },
      ],
    };
    const kit = await startPagerKit(spec, SDKS);
    try {
      for (const id of SDKS) {
        const walk = await kit.iterate(id, "GET /things", { limit: 2 }, script);
        expect(walk.judged?.findings.map((finding) => finding.code), id).toEqual([]);
        expect(rowsOf(walk.items), id).toEqual(["a", "b"]);
        // The cursor is sent whole, as one query value, on the operation's own path.
        expect(walk.requests, id).toEqual(["/things?limit=2", "/things?limit=2&cursor=eyJvIjoxfQ%2Fabc%3D%3D"]);
      }
    } finally {
      await kit.close();
    }
  }, 120_000);

  it("does not treat a bare token in next as a fetchable link (Bitbucket)", async () => {
    const spec = listSpec(
      [{ in: "query", name: "page", schema: { type: "integer" } }, { in: "query", name: "pagelen", schema: { type: "integer" } }],
      { values: idRows, next: { type: "string" } },
      ["values"],
    );
    const script: Script = {
      steps: [
        { match: { method: "GET", path: "/things", query: { page: "^2$" } }, respond: [json({ values: [{ id: "c" }], next: "3" })] },
        { match: { method: "GET", path: "/things", query: { page: "^3$" } }, respond: [json({ values: [] })] },
        // The first page is asked for with no page value (vector pagination/page-number-three-pages), once.
        { match: { method: "GET", path: "/things" }, respond: [json({ values: [{ id: "a" }, { id: "b" }], next: "2" })], times: 1 },
      ],
      // A request for "2" read as a path, or for a page never named, is not a page.
      fallback: json({ error: "no such page" }, 404),
    };
    const kit = await startPagerKit(spec, SDKS);
    try {
      for (const id of SDKS) {
        const walk = await kit.iterate(id, "GET /things", { pagelen: 2 }, script);
        expect(walk.judged?.findings.map((finding) => finding.code), id).toEqual([]);
        expect(rowsOf(walk.items), id).toEqual(["a", "b", "c"]);
        expect(walk.requests, id).toEqual(["/things?pagelen=2", "/things?pagelen=2&page=2", "/things?pagelen=2&page=3"]);
      }
    } finally {
      await kit.close();
    }
  }, 120_000);
});

describe("the walk cap bounds requests, not ids (PR #40 F1)", () => {
  it("terminates on an API that serves full pages of id-less rows and ignores offset", async () => {
    const spec = listSpec(
      [{ in: "query", name: "offset", schema: { type: "integer" } }, { in: "query", name: "limit", schema: { type: "integer" } }],
      { data: { type: "array", items: { type: "object", properties: { x: { type: "integer" } } } } },
      ["data"],
    );
    // Ignores offset, always a full page of id-less rows, no next field: a cap that counted
    // ids never advanced on these rows, so the walk looped forever.
    const script: Script = { steps: [{ match: { method: "GET", path: "/things" }, respond: [json({ data: [{ x: 1 }, { x: 2 }] })] }] };
    const kit = await startPagerKit(spec, SDKS);
    try {
      for (const id of SDKS) {
        const walked = await Promise.race([
          kit.iterate(id, "GET /things", { limit: 2 }, script),
          new Promise<"TIMEOUT">((ok) => setTimeout(() => ok("TIMEOUT"), 10_000)),
        ]);
        expect(walked, id).not.toBe("TIMEOUT");
        if (walked === "TIMEOUT") continue;
        expect(walked.result.kind, id).toBe("ran");
        expect(walked.requests.length, id).toBeGreaterThan(1);
        expect(walked.requests.length, id).toBeLessThan(10);
      }
    } finally {
      await kit.close();
    }
  }, 60_000);
});

describe("a declared itemsPath is read strictly (PR #40 F2)", () => {
  it("rows under an off-spec key read as zero, on every SDK and in the judge", async () => {
    // Declared $.content, but the wire serves rows under a different key. The pagers read
    // `content` and find none; the judge reads the same path, so it holds no row against them.
    const offSpec: Script = { steps: [{ match: { method: "GET", path: "/things" }, respond: [json({ responseCode: 200, message: "ok", weird_rows: [{ id: "w1" }, { id: "w2" }] })] }] };
    const onSpec: Script = {
      steps: [
        { match: { method: "GET", path: "/things", query: { offset: "^[1-9]" } }, respond: [json({ responseCode: 200, message: "ok", content: [] })] },
        { match: { method: "GET", path: "/things" }, respond: [json({ responseCode: 200, message: "ok", content: [{ id: "a" }] })] },
      ],
    };
    const kit = await startPagerKit(OFFSET_ENVELOPE_SPEC, SDKS);
    try {
      for (const id of SDKS) {
        const off = await kit.iterate(id, "GET /things", { limit: 2 }, offSpec);
        expect(off.items, id).toEqual([]);
        // The first page carries no offset (vector pagination/offset-three-pages).
        expect(off.requests, id).toEqual(["/things?limit=2"]);
        // The page breaks the schema (no content): the API's fault, none of the subject's.
        expect(off.subjectFindings, id).toEqual([]);
        const on = await kit.iterate(id, "GET /things", { limit: 2 }, onSpec);
        expect(on.items, id).toEqual([{ id: "a" }]);
        expect(on.judged?.findings.map((finding) => finding.code), id).toEqual([]);
      }
    } finally {
      await kit.close();
    }
  }, 120_000);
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
