// Resource alias names, read through the kit (design 6.8 class b): the method paths of surface-manifest.v2.json
// (which bind checks against what each pack emits), strict tsc over a consumer and over the kit's CLI, and the
// Python kit called over a real socket.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { startReferenceServer } from "../src/serve.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { manifestOperations, pyProbe, tsProbe, writeKit } from "./helpers/kit-probe.js";

/** The method names one resource holds in a target, from the kit's manifest. */
function methods(files: Readonly<Record<string, string>>, target: "ts" | "python", resource: string): string[] {
  return manifestOperations(files)
    .map((operation) => operation[target]?.path ?? [])
    .filter((path) => path.length === 2 && path[0] === resource)
    .map((path) => path[1]!);
}

describe("resource alias collisions", () => {
  it("disambiguates PUT/PATCH and sibling GETs without integer suffixes", () => {
    const ir = parseOpenApi("collision-widgets", readFileSync(resolve("test/fixtures/collision-widgets.yaml"), "utf8"));
    const files = generateSurfaces(ir).files;
    const aliases = methods(files, "ts", "widgets");

    // PATCH is the update. The PUT beside it keeps the author's verb: replaceWidget is replace.
    expect(aliases).toContain("update");
    expect(aliases).toContain("replace");
    expect(aliases).not.toContain("patch");
    expect(aliases).not.toContain("put");
    expect(aliases).toContain("get");
    expect(aliases.some((name) => name === "getWidgetAlgorithm" || name === "getAlgorithm" || name === "algorithm")).toBe(true);
    for (const target of ["ts", "python"] as const) {
      expect(methods(files, target, "widgets").every((name) => !/_\d+$|\d$/.test(name)), target).toBe(true);
    }
    // The methods exist on the client a user types.
    expect(tsProbe(writeKit(files, "widgets"), `import { CollisionWidgetsClient } from "./sdk/index.ts";
const client = new CollisionWidgetsClient({ apiKey: "k" });
export const calls = [client.widgets.get, client.widgets.update, client.widgets.replace, client.widgets.${aliases.find((name) => /algorithm/i.test(name))}];
`)).toEqual([]);
  });

  it("binds namespace aliases when an operation id has the namespace name", async () => {
    const ir = parseOpenApi(
      "resource-op-collision",
      readFileSync(resolve("test/fixtures/resource-op-collision.yaml"), "utf8"),
    );
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    // An operation whose id is the namespace's name is that namespace's list, on every surface.
    const row = manifestOperations(files).find((operation) => operation.operationId === "exchanges")!;
    expect(row.ts?.path).toEqual(["exchanges", "list"]);
    expect(row.python?.path).toEqual(["exchanges", "list"]);
    expect(row.go).toMatchObject({ service: "Exchanges", method: "List" });
    const dir = writeKit(files, "exchanges");
    // The CLI calls the method the SDK has: the CLI module strict-compiles against the kit.
    expect(strictTypeErrors(dir, ["cli.ts"])).toEqual([]);
    const server = await startReferenceServer(ir);
    try {
      const listed = await pyProbe(dir, `import json
from resource_op_collision import ResourceOpCollisionClient
rows = ResourceOpCollisionClient(base_url=${JSON.stringify(server.url)}).exchanges.list()
print(json.dumps(len(rows)))
`);
      expect(typeof listed).toBe("number");
    } finally {
      await server.close();
    }
  });
});

// Delta-review F4: the authored id supplies the words, each surface keeps its
// own house style. The py member stays snake_case.
const AUTHORED_STYLE = JSON.stringify({
  openapi: "3.0.3", info: { title: "S", version: "1" }, servers: [{ url: "https://s.example" }],
  paths: {
    "/#Action=DescribeAlpha": { post: { operationId: "describe_alpha", parameters: [{ name: "Action", in: "query", required: true, schema: { type: "string", enum: ["DescribeAlpha"] } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
    "/#Action=DescribeBeta": { post: { operationId: "describe_beta", parameters: [{ name: "Action", in: "query", required: true, schema: { type: "string", enum: ["DescribeBeta"] } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
  },
});

describe("authored aliases keep each surface's house style", () => {
  it("camelizes on js and snake_cases on py", () => {
    const ir = parseOpenApi("s", AUTHORED_STYLE);
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const ts = manifestOperations(files).map((operation) => operation.ts?.path.at(-1) ?? "");
    const py = manifestOperations(files).map((operation) => operation.python?.path.at(-1) ?? "");
    expect(ts.some((name) => /^describe(Alpha|Beta)$/.test(name))).toBe(true);
    expect(py.some((name) => /^describe_(alpha|beta)$/.test(name))).toBe(true);
    expect(py.some((name) => /describe(Alpha|Beta)/.test(name))).toBe(false);
  });
});
