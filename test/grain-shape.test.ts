import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatInspect } from "../src/adapter.js";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { cliSurface, tableRows, type TableRow } from "./helpers/cli-surface.js";
import { classify } from "../src/semantic-classify.js";
import { nameOperation, scoreNamedPairs } from "../src/client/names/overlay.js";
import { kindFromPath, pathResourceName, shapeSegments } from "../src/shape.js";
import type { SemanticPair } from "../src/semantic.js";

const GRAIN = readFileSync("test/fixtures/grain-commerce.openapi.json", "utf8");
const HARBOR = readFileSync("examples/harbor/openapi.yaml", "utf8");

const PAGER_LOCK = `
openapi: 3.0.3
info: { title: Pager Lock, version: "1" }
paths:
  /__fw/resources/catalog/list:
    get:
      operationId: Catalog.list
      parameters:
        - in: query
          name: cursor
          schema: { type: string }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  data: { type: array, items: { type: object } }
                  cursor: { type: string }
`;

describe("C4 shape pass", () => {
  const ir = specView("grain", GRAIN);
  const files = viewKit(ir, { sanitizeIds: true }).files;
  // The TypeScript surface as the kit records it (surface-manifest.v2.json): client accessor, then method.
  const tsPaths = (kit: Record<string, string>): string[][] =>
    (JSON.parse(kit["surface-manifest.v2.json"] ?? "{}") as { operations: { ts?: { path: string[] } }[] }).operations.flatMap((row) => (row.ts ? [row.ts.path] : []));
  const paths = tsPaths(files);
  const accessors = new Set(paths.map((path) => path[0]!));
  const methods = new Set(paths.map((path) => path[path.length - 1]!));
  const cli = cliSurface(files);
  const byPath = new Map(ir.resources.flatMap((resource) => resource.operations.map((op) => [op.path, { resource, op }])));

  it("keeps the Grain fixture as a committed spec", () => {
    expect(GRAIN).toContain("/__grain/resources/productcatalog/list");
    expect(GRAIN).toContain("ProductCatalog.addToCart");
    expect(GRAIN).not.toContain("x-lockstep");
  });

  it("peels verb leaves and skips group prefixes without a Grain-only branch", () => {
    const list = shapeSegments("/__fw/resources/productcatalog/list");
    expect(list).toMatchObject({ entity: "productcatalog", peeled: true, leaf: "list", parents: [] });
    expect(shapeSegments("/__fw/resources/checkout/start")).toMatchObject({
      entity: "checkout",
      leaf: "start",
      peeled: true,
    });
    expect(shapeSegments("/v1/resources")).toMatchObject({ entity: "resources", peeled: false, parents: [] });
    expect(shapeSegments("/v1/customers")).toMatchObject({ entity: "customers", peeled: false });
    expect(kindFromPath("get", "/v1/customers")).toBe("list");
    expect(kindFromPath("get", "/__fw/resources/productcatalog/read")).toBe("get");
    expect(kindFromPath("get", "/api/v1/fortune")).toBe("list");
  });

  it("names Grain ops as a commerce client", () => {
    const expectOp = (
      path: string,
      resource: string,
      method: string,
      kind: string,
      clientMethod?: string,
    ) => {
      const row = byPath.get(path);
      expect(row, path).toBeTruthy();
      expect(row?.resource.name).toBe(resource);
      expect(row?.op.kind).toBe(kind);
      const named = nameOperation(row!.op);
      expect(named.resource).toBe(resource);
      expect(named.method).toBe(clientMethod ?? method);
      expect(named.resource).not.toContain("grainResources");
    };

    expectOp("/__grain/resources/productcatalog/list", "productCatalog", "list", "list");
    expectOp("/__grain/resources/productcatalog/read", "productCatalog", "get", "get");
    expectOp("/__grain/resources/productcatalog/search", "productCatalog", "search", "action");
    expectOp("/__grain/resources/productcatalog/addtocart", "productCatalog", "addToCart", "action");
    expectOp("/__grain/resources/checkout/start", "checkout", "start", "action");

    expect(ir.resources.map((resource) => resource.name).sort()).toEqual(["checkout", "productCatalog"]);
    expect(ir.resources.some((resource) => ["addtocart", "list", "read", "search", "start"].includes(resource.name))).toBe(
      false,
    );
  });

  it("classifies Grain verb leaves from the path, not x-grain-resource", () => {
    expect(
      classify({ method: "get", path: "/__grain/resources/productcatalog/read", kind: "get", id: "ProductCatalog.read" }),
    ).toMatchObject({ role: "get", entity: "productcatalog", residual: false });
    expect(
      classify({
        method: "post",
        path: "/__grain/resources/productcatalog/addtocart",
        kind: "action",
        id: "ProductCatalog.addToCart",
      }),
    ).toMatchObject({ role: "action", entity: "productcatalog", action: "addtocart" });
    expect(pathResourceName("/__grain/resources/productcatalog/list", "ProductCatalog.list")).toBe("productCatalog");
    expect(pathResourceName("/__grain/resources/productcatalog/list")).toBe("productcatalog");
  });

  it("emits client fields without mashed path junk", () => {
    expect(accessors).toContain("productCatalog");
    expect(accessors).toContain("checkout");
    expect(methods).toContain("addToCart");
    expect(methods).toContain("list");
    // The route and the operationId both say `read`; the surface keeps the author's verb.
    expect(methods).toContain("read");
    expect(methods).toContain("search");
    expect(methods).toContain("start");
    expect(accessors).not.toContain("grainResources");
    expect(accessors).not.toContain("list");
    expect(accessors).not.toContain("addtocart");
    expect(accessors).not.toContain("read");
  });

  it("keys CLI help on the client namespace for addToCart", () => {
    // The CLI spells the client namespace in kebab-case. The camelCase SDK spelling is no longer a hidden alias
    // (design-pr7 5.5); old spellings a lock pinned dispatch with a warning (test/kit-cli-front.test.ts).
    const groups = new Set(cli.commands.map((command) => command.path[0]!));
    expect(groups).toContain("product-catalog");
    expect(cli.commands.some((command) => command.path.join(" ") === "product-catalog add-to-cart")).toBe(true);
    // Help and completion read the same table, so one check covers both.
    for (const wrong of ["grainResources", "grain-resources", "list"]) expect(groups).not.toContain(wrong);
    expect(cli.commands.some((command) => command.path.includes("addtocart"))).toBe(false);
  });

  it("puts the pager on the surface namespace, not on a resource named after the verb", () => {
    // The native kit's list method is its pager (a PagePromise); the JSDoc pager lines of the legacy emitter are gone.
    const pager = specView("pager-lock", PAGER_LOCK);
    expect(tsPaths(viewKit(pager).files)).toEqual([["catalog", "list"]]);
  });

  it("names the pip slug and emits a collision-free branded import", () => {
    const readme = files["README.md"] ?? "";
    const pkg = JSON.parse(files["package.json"] ?? "{}") as { name?: string };
    expect(pkg.name).toBe("grain-generated-api-seed");
    expect(files["pyproject.toml"]).toContain('name = "grain-generated-api-seed"');
    expect(files["pyproject.toml"]).toContain('packages = ["src/grain_generated_api_seed"]');
    // The README names the import; the Python example programs it includes are compiled by the fence lint.
    expect(readme).toContain("the import is `grain_generated_api_seed`");
    expect(files["MAINTAINING.md"]).toContain("The Python import is `grain_generated_api_seed`");
    expect(readme).not.toContain("from sdk import");
    expect(files["src/grain_generated_api_seed/py.typed"]).toBe("");
  });

  it("lists addToCart body fields on its MCP tool", () => {
    // One tool per operation from the kit table (the code-mode catalog and its execute example are gone, design-pr7
    // 5.15): the tool sits under the client namespace and takes the body fields.
    const rows = tableRows(files) as Array<TableRow & { inputs: Array<{ in: string; wire: string }> }>;
    const add = rows.find((row) => row.cli.path.join(" ") === "product-catalog add-to-cart");
    expect(add?.mcp.tool).toBe("grain_generated_api_seed_product_catalog_add_to_cart");
    const body = add?.inputs.filter((input) => input.in === "body").map((input) => input.wire);
    expect(body).toEqual(expect.arrayContaining(["quantity", "productId"]));
  });

  it("keeps Harbor customers.list and customers.get", () => {
    const harbor = specView("harbor", HARBOR);
    const listed = nameOperation({ method: "get", path: "/v1/customers", kind: "list", id: "listCustomers" });
    const got = nameOperation({ method: "get", path: "/v1/customers/{id}", kind: "get", id: "getCustomer" });
    expect(listed).toEqual(expect.objectContaining({ resource: "customers", method: "list" }));
    expect(got).toEqual(expect.objectContaining({ resource: "customers", method: "get" }));
    expect(harbor.resources.find((resource) => resource.name === "customers")).toBeTruthy();
    const inspect = formatInspect(ir);
    expect(inspect).toContain("| productCatalog |");
    expect(inspect).toContain("| checkout |");
    expect(inspect).not.toContain("| addtocart |");
    expect(inspect).not.toMatch(/^\| (list|read|search|start) \|/m);
  });

  it("does not regress held-out MN", () => {
    const corpus = JSON.parse(readFileSync("experiments/semantic/pairs.json", "utf8")) as { pairs: SemanticPair[] };
    const scored = scoreNamedPairs(corpus.pairs);
    expect(scored.heldOut.total).toBe(2451);
    expect(scored.heldOut.agree).toBeGreaterThanOrEqual(120);
  });
});
