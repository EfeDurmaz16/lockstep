import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { formatInspect, generateAdapterPy, invoke, routesFromIr } from "../src/adapter.js";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { readCliSpec } from "../src/cli-kit/emit.js";

describe("published client adapter", () => {
  const ir = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));

  it("maps colon operation ids onto resource.method", () => {
    const list = routesFromIr(ir).find((route) => route.operationId === "customers:list");
    expect(list).toMatchObject({ resource: "customers", method: "list" });
    expect(list?.altMethods).toContain("customers_list");
  });

  it("uses the same semantic resource and method names as generated clients", () => {
    const grain = parseOpenApi(
      "grain",
      readFileSync(resolve("test/fixtures/grain-commerce.openapi.json"), "utf8"),
    );
    const routes = routesFromIr(grain);
    expect(routes.find((route) => route.operationId === "ProductCatalog.list")).toMatchObject({
      resource: "productCatalog",
      method: "list",
    });
    expect(routes.find((route) => route.operationId === "ProductCatalog.addToCart")).toMatchObject({
      resource: "productCatalog",
      method: "addToCart",
    });
  });

  it("disambiguates generated methods when operation ids collide", () => {
    const duplicate = parseOpenApi(
      "duplicate",
      `openapi: 3.0.3
info: { title: Duplicate, version: "1" }
paths:
  /v1/items:
    get:
      operationId: listItems
      responses: { "200": { description: ok } }
  /v2/items:
    get:
      operationId: listItems
      responses: { "200": { description: ok } }
`,
    );
    expect(routesFromIr(duplicate).map((route) => route.directMethods)).toEqual([
      { ts: "listItems", py: "listItems" },
      { ts: "listItems_2", py: "listItems_2" },
    ]);
  });

  it("calls a kwargs SDK the way Polar and Stripe do", async () => {
    const seen: unknown[] = [];
    const client = {
      customers: {
        get: (input: { id: string }) => {
          seen.push(input);
          return { id: input.id, email: "a@x.com" };
        },
      },
    };
    const route = routesFromIr(ir).find((item) => item.operationId === "customers:get");
    if (!route) throw new Error("missing customers:get");
    const value = await invoke(client, route, { args: { id: "cus_1" } }, "kwargs");
    expect(value).toEqual({ id: "cus_1", email: "a@x.com" });
    expect(seen).toEqual([{ id: "cus_1" }]);
  });

  it("finds octokit-style rest.users.get and unwraps { data, status, headers }", async () => {
    const client = {
      rest: {
        users: {
          get: (input: { username: string }) => ({
            data: { login: input.username, id: 2 },
            status: 200,
            headers: {},
            url: "https://api.github.com/users/defunkt",
          }),
        },
      },
    };
    const route = {
      operationId: "users/get-by-username",
      resource: "users",
      method: "get",
      altMethods: ["getByUsername"],
      pathParams: ["username"],
      hasBody: false,
      hasQuery: false,
    };
    const value = await invoke(client, route, { args: { username: "defunkt" } }, "kwargs");
    expect(value).toEqual({ login: "defunkt", id: 2 });
  });

  it("writes adapter.ts and a CLI help catalog", () => {
    const files = generateSurfaces(ir).files;
    expect(files["adapter.ts"]).toContain("customers:list");
    expect(files["adapter.py"]).toContain("customers:get");
    const spec = readCliSpec(files["cli.ts"] ?? "");
    expect(files["cli.ts"]).toContain("--help");
    expect(spec?.commands.map((command) => command.key)).toContain("customers list");
    expect(spec?.commands.find((command) => command.key === "customers list")?.options.map((option) => option.flag)).toContain("page");
  });

  it("inspects Harbor as a table", () => {
    const harbor = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const text = formatInspect(harbor);
    expect(text).toContain("Harbor 2026-08");
    expect(text).toContain("listOrders");
    expect(text).toContain("cursor:cursor");
  });
});

describe("adapter.py", () => {
  // G6-09: on Cloudflare the pretty-printed map was 91,930 lines; it also spelled JSON's false, true and null,
  // which are not Python names, so the module raised NameError on import.
  it("is one line per route and a Python literal that evaluates to the same routes", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const routes = routesFromIr(ir);
    const text = generateAdapterPy(ir);
    expect(text.split("\n").length).toBeLessThanOrEqual(routes.length + 10);
    if (spawnSync("uv", ["--version"]).status !== 0) return;
    const run = spawnSync("uv", ["run", "--offline", "--no-project", "--python", "3.9", "python", "-I", "-S", "-B", "-c", "import json, sys\nns = {}\nexec(sys.stdin.read(), ns)\nprint(json.dumps(ns['ROUTES']))"], { input: text, encoding: "utf8" });
    if (run.stderr.includes("No interpreter found")) return;
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(Object.fromEntries(routes.map((route) => [route.operationId, JSON.parse(JSON.stringify(route))])));
  });
});
