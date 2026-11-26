import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { importTsKit, listen, runPythonProbe, sendJson, writeNativeKit } from "./helpers/native-kit.js";

const spec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Camel", version: "1.0.0" },
  servers: [{ url: "https://camel.example" }],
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

describe("camelCase cursor envelopes", () => {
  const ir = parseOpenApi("camel.json", spec);
  const list = ir.resources[0]?.operations.find((op) => op.id === "listThings");

  it("records the camelCase cursor field in the IR", () => {
    expect(list?.pagination?.cursorPath).toBe("$.nextCursor");
  });

  it("reads that field in the generated paginators", async () => {
    // Behavior through the kit, not its text (design-pr6 6.8 b): both clients walk to page two with the
    // cursor read from nextCursor, and stop on an empty one.
    const { dir } = writeNativeKit(ir, "lockstep-camel-");
    const seen: Array<string | null> = [];
    const server = await listen((request, response) => {
      const after = new URL(request.url ?? "/", "http://local").searchParams.get("after");
      seen.push(after);
      sendJson(response, 200, after === "c2" ? { data: [{ id: "b" }], nextCursor: "" } : { data: [{ id: "a" }], nextCursor: "c2" });
    });
    try {
      const mod = await importTsKit(dir);
      const Client = mod.CamelClient as new (options: object) => { things: { list(params?: object): AsyncIterable<{ id: string }> } };
      const ids: string[] = [];
      for await (const thing of new Client({ baseUrl: server.url, maxRetries: 0 }).things.list()) ids.push(thing.id);
      expect(ids).toEqual(["a", "b"]);
      const py = await runPythonProbe(dir, `
import asyncio
import sdk
sync = [thing.id for thing in sdk.CamelClient(base_url=${JSON.stringify(server.url)}, max_retries=0).things.list()]
async def walk():
    client = sdk.AsyncCamelClient(base_url=${JSON.stringify(server.url)}, max_retries=0)
    return [thing.id async for thing in client.things.list()]
print(json.dumps({"sync": sync, "async": asyncio.run(walk())}))
`);
      expect(py.code, py.stderr).toBe(0);
      expect(JSON.parse(py.stdout)).toEqual({ sync: ["a", "b"], async: ["a", "b"] });
      expect(seen).toEqual([null, "c2", null, "c2", null, "c2"]);
    } finally {
      await server.close();
    }
  }, 60_000);
});
