import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compare, runHttp, runTs, type Observation, type Step } from "../src/harness.js";
import { compareWalks, duplicateIds, walkGetPages, walkLastIdAfter } from "../src/paginate.js";
import { parseOpenApi } from "../src/parse.js";
import { clientClassName, generateSurfaces } from "../src/generate.js";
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
    const source = readFileSync(join(dir, "sdk.ts"), "utf8");
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: "sdk.ts",
    }).outputText;
    writeFileSync(join(dir, ".sdk.js"), js);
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
      const mod = await import(pathToFileURL(join(dir, ".sdk.js")).href);
      const client = new mod[clientClassName(ir)]({ baseUrl: server.url, token: server.token });
      const rows: unknown[] = [];
      for await (const row of client.orders.listAll({ limit: 2 })) rows.push(row);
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

  it("does not send a limit the spec never declared", () => {
    const files = generateSurfaces(parseOpenApi("nolimit.json", specWithoutLimit)).files;
    expect(files["sdk.ts"]).toContain("paginateThings");
    expect(files["sdk.ts"]).not.toContain('"limit"');
    expect(files["sdk.py"]).not.toContain('"limit"');
  });

  it("still sends the limit the spec does declare", () => {
    const withLimit = specWithoutLimit.replace(
      '{"in":"query","name":"after","schema":{"type":"string"}}',
      '{"in":"query","name":"after","schema":{"type":"string"}},{"in":"query","name":"limit","schema":{"type":"integer"}}',
    );
    const files = generateSurfaces(parseOpenApi("limit.json", withLimit)).files;
    expect(files["sdk.ts"]).toContain('"limit": limit');
    expect(files["sdk.py"]).toContain('"limit": limit');
  });
});
