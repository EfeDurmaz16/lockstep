import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { validateValue } from "../src/legacy-emit/shared.js";
import { readCliSpec } from "../src/cli-kit/emit.js";
import { formatInspect } from "../src/adapter.js";

const spec = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");

/** Strict-compile a generated sdk.ts as a real program, not a transpile. */
function strictSdkErrors(sdk: string): string[] {
  const file = join(mkdtempSync(join(tmpdir(), "lockstep-unresolved-ref-")), "sdk.ts");
  writeFileSync(file, sdk);
  const program = ts.createProgram([file], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    typeRoots: [resolve("node_modules/@types")],
    types: ["node"],
  });
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
}

describe("parse widget OpenAPI", () => {
  const ir = parseOpenApi("examples/widget/openapi.yaml", spec);

  it("groups CRUD on users", () => {
    expect(ir.name).toBe("Widget");
    expect(ir.resources).toHaveLength(1);
    expect(ir.resources[0]?.operations.map((op) => op.kind).sort()).toEqual([
      "create",
      "delete",
      "get",
      "list",
      "update",
    ]);
  });

  it("inlines sibling OpenAPI $ref files", () => {
    const multifile = parseOpenApi(
      resolve("test/fixtures/multifile/openapi.yaml"),
      readFileSync(resolve("test/fixtures/multifile/openapi.yaml"), "utf8"),
    );
    const get = multifile.resources[0]?.operations[0];
    expect(get?.pathParams[0]?.name).toBe("id");
    expect(get?.success.kind).toBe("object");
    if (get?.success.kind !== "object") throw new Error("widget schema missing");
    expect(get.success.required).toEqual(["id", "name"]);
    expect(get.errorStatuses).toContain(404);
    const files = generateSurfaces(multifile).files;
    expect(files["sdk.ts"]).toContain("getWidget: ");
    expect(files["sdk.ts"]).not.toMatch(/widget\.yaml/);
  });

  it("does not follow $ref files outside the spec directory", () => {
    const escaped = parseOpenApi(
      resolve("test/fixtures/multifile/escape.yaml"),
      readFileSync(resolve("test/fixtures/multifile/escape.yaml"), "utf8"),
    );
    const get = escaped.resources[0]?.operations[0];
    expect(get?.success.kind).not.toBe("object");
    if (get?.success.kind === "object") {
      expect(get.success.properties.secret).toBeUndefined();
    }
  });

  it("keeps email as a required non-null string", () => {
    const user = ir.schemas.User;
    expect(user?.kind).toBe("object");
    if (user?.kind !== "object") throw new Error("User schema missing");
    const email = user.properties.email;
    expect(email).toEqual({ kind: "string", format: "email", nullable: false });
    expect(user.required).toContain("email");
    expect(user.name).toBe("User");
  });
});

describe("generate", () => {
  const ir = parseOpenApi("examples/widget/openapi.yaml", spec);

  it("emits sdk, cli, mcp, docs, and a skill", () => {
    const files = generateSurfaces(ir).files;
    expect(files["sdk.ts"]).toContain("listUsers");
    expect(files["sdk.ts"]).not.toContain("async *paginateUsers");
    expect(files["sdk.ts"]).not.toContain("async listAllUsers");
    expect(files["sdk.ts"]).toContain("maxRetries");
    expect(files["sdk.ts"]).toContain("retry-after");
    expect(files["sdk.ts"]).toContain("class ApiError");
    expect(files["sdk.ts"]).toContain("this.users =");
    expect(files["sdk.ts"]).toContain("lastRequest");
    // The SDK names its own package in the user agent, never the generator.
    expect(files["sdk.ts"]).toMatch(/const USER_AGENT = "[a-z0-9@/._-]+\/\d[^"]*";/);
    expect(files["sdk.ts"]).not.toContain("lockstep-generated");
    // Path params keep their slashes encoded (no %2F un-escaping) so a value cannot
    // escape its segment and address a different endpoint.
    expect(files["sdk.ts"]).not.toContain('.replace(/%2F/gi, "/")');
    expect(files["sdk.ts"]).toContain("encodeURIComponent(String(values[index]))");
    expect(files["sdk.ts"]).toMatch(/path: urlPath`\/[^`]*\$\{\w+\}/);
    expect(files["sdk.ts"]).not.toMatch(/path: `/);
    expect(files["sdk.ts"]).toContain("endsWith(\"/\")");
    expect(files["sdk.ts"]).not.toContain("replace(//$");
    // The Python SDK names its own package in the user agent, never the generator.
    expect(files["sdk.py"]).toMatch(/_USER_AGENT = "[A-Za-z0-9_.-]+\/Python " \+ __version__/);
    expect(files["sdk.py"]).not.toContain("lockstep-generated");
    expect(files["go/client.go"]).toMatch(/var userAgent = "Widget\/Go \d/);
    expect(files["sdk.py"]).toContain("def _path_seg");
    expect(files["sdk.py"]).toContain("_urlquote(str(value), safe=\"-_.!~*'()\")");
    expect(files["sdk.py"]).toContain("def getUser");
    expect(files["sdk.py"]).not.toContain("def paginate_users");
    expect(files["sdk.py"]).not.toContain("def list_all_users");
    expect(files["sdk.py"]).toContain("class ApiError");
    expect(files["sdk.py"]).toContain("last_request");
    expect(files["go/client.go"]).toContain("type Client struct");
    expect(files["cli.ts"]).toContain("users");
    expect(files["cli.ts"]).toContain("--help");
    expect(files["cli.ts"]).toContain("Resources");
    expect(files["cli.ts"]).toContain("Examples");
    expect(readCliSpec(files["cli.ts"] ?? "")?.resources.map((resource) => resource.name)).toEqual(["users"]);
    expect(files["CLI.md"]).toContain("### users");
    expect(files["adapter.ts"]).toContain("listUsers");
    expect(files["mcp.ts"]).toContain('"name": "search"');
    expect(files["mcp.ts"]).toContain('"name": "execute"');
    expect(files["mcp.ts"]).toContain("getUser");
    expect(files["mcp.ts"]).toContain('"operationId": "getUser"');
    expect(files["mcp.ts"]).not.toContain("list_resources");
    expect(files["skills/widget-users/SKILL.md"]).toContain("users get");
    expect(files["skills/widget-users/SKILL.md"]).toMatch(/^---\nname: widget-users\ndescription: /);
    expect(files["README.md"]).toContain("import { WidgetClient }");
    expect(files["README.md"]).not.toContain("LOCKSTEP_");
    expect(files["README.md"]).toContain("new WidgetClient");
    expect(files["README.md"]).toContain('client.users.create({ email: "ada@example.com", name: "Ada Lovelace" })');
    expect(files["README.md"]).toContain("```json");
    expect(files["README.md"]).not.toContain("—");
    expect(files["reference/users.md"]).toContain("## list");
  });

  it("types generated TypeScript request and resource namespaces", () => {
    const files = generateSurfaces(ir).files;
    const ts = files["sdk.ts"] ?? "";
    expect(ts).toContain("  request<T>(");
    expect(ts).toContain("Promise<T>");
    expect(ts).not.toContain("Promise<any>");
    expect(ts).toContain("readonly users: UsersResource;");
    expect(ts).not.toContain("AsyncGenerator<User>");
    expect(ts).toContain("id: string");
    expect(ts).not.toContain('"id": string');
    const harbor = generateSurfaces(parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"))).files["sdk.ts"] ?? "";
    expect(harbor).toContain("this._client.execute<Customer>");
    expect(harbor).toContain("AsyncGenerator<Order>");
    expect(harbor).toContain("readonly customers: CustomersResource;");
  });

  it("sanitizes Polar colon operation ids into valid Python and TypeScript", () => {
    const polar = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const files = generateSurfaces(polar).files;
    expect(files["sdk.py"]).toContain("def customers_list");
    expect(files["sdk.py"]).toContain("list=self.raw.customers_list");
    expect(files["sdk.py"]).not.toContain("organizations:list");
    expect(files["sdk.ts"]).toContain("customers_list: ");
    expect(files["sdk.ts"]).toMatch(/^      health_2: this\.[^\n]+\.bind\(this\.\w+\),$/m);
    expect(files["sdk.ts"]).not.toMatch(/customers:list\(/);
    const raw = generateSurfaces(polar, { sanitizeIds: false }).files;
    expect(raw["sdk.py"]).toContain("def customers:list");
  });

  it("does not invent pagination for Pascal list operation ids", () => {
    const ir = parseOpenApi(
      "clerkish",
      `openapi: 3.0.0
info: { title: Clerkish, version: "1" }
paths:
  /billing/prices:
    get:
      operationId: GetBillingPriceList
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: array, items: { type: object } }
`,
    );
    const py = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.py"] ?? "";
    expect(py).toContain("def GetBillingPriceList");
    expect(py).not.toContain("def paginate_get_billing_price_list");
    expect(py).not.toContain("def list_all_get_billing_price_list");
    expect(py).not.toContain("def list_all_GetBillingPriceList");
  });

  it("does not invent a pager for a filtered object response", () => {
    const price = parseOpenApi(
      "coingecko-like",
      `openapi: 3.0.0
info: { title: Prices, version: "1" }
paths:
  /simple/price:
    get:
      operationId: simple-price
      parameters:
        - { name: ids, in: query, schema: { type: string } }
        - { name: vs_currencies, in: query, required: true, schema: { type: string } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: object }
`,
    );
    const ts = generateSurfaces(price).files["sdk.ts"] ?? "";
    const py = generateSurfaces(price).files["sdk.py"] ?? "";
    expect(price.resources[0]?.operations[0]?.pagination).toBeUndefined();
    expect(ts).not.toContain("paginateSimple_price");
    expect(ts).not.toContain("listAllSimple_price");
    expect(py).not.toContain("paginate_simple_price");
    expect(py).not.toContain("list_all_simple_price");
    const generated = generateSurfaces(price).files;
    const agents = generated["AGENTS.md"] ?? "";
    expect(agents).not.toContain("## Pagination");
    expect(generated["mcp.ts"]).not.toContain("Compose calls, paginate");
  });

  it("reads a nested next_cursor in generated pagination helpers", () => {
    const ir = parseOpenApi(
      "nested-cursor",
      `openapi: 3.0.3
info: { title: Nested Cursor, version: "1" }
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - { in: query, name: limit, schema: { type: integer } }
        - { in: query, name: cursor, schema: { type: string } }
      responses:
        "200":
          description: items
          content:
            application/json:
              schema:
                type: object
                properties:
                  data:
                    type: array
                    items: { type: object }
                  pagination:
                    type: object
                    properties:
                      next_cursor: { type: [string, "null"] }
`,
    );
    const files = generateSurfaces(ir).files;
    expect(files["sdk.ts"]).toContain("page?.pagination?.next_cursor");
    expect(files["sdk.py"]).toContain('(page.get("pagination") or {}).get("next_cursor")');
  });

  it("folds diacritics so PokéAPI becomes PokeAPIClient", () => {
    expect(clientClassName({
      name: "PokéAPI",
      version: "2",
      baseUrl: "https://pokeapi.co",
      auth: "none",
      resources: [],
      schemas: {},
      source: { openapi: "3.0.0", pathCount: 0, operationCount: 0 },
    })).toBe("PokeAPIClient");
    expect(clientClassName({
      name: "Open Food Facts Open API",
      version: "2",
      baseUrl: "https://world.openfoodfacts.org",
      auth: "none",
      resources: [],
      schemas: {},
      source: { openapi: "3.1.0", pathCount: 0, operationCount: 0 },
    })).toBe("OpenFoodFactsClient");
    expect(clientClassName({
      name: "CoinGecko Demo API",
      version: "3.0.0",
      baseUrl: "https://api.coingecko.com/api/v3",
      auth: "apiKey",
      resources: [],
      schemas: {},
      source: { openapi: "3.0.0", pathCount: 0, operationCount: 0 },
    })).toBe("CoinGeckoDemoClient");
    expect(clientClassName({
      name: "1Password Connect API",
      version: "1.7.0",
      baseUrl: "http://localhost:8080",
      auth: "bearer",
      resources: [],
      schemas: {},
      source: { openapi: "3.0.3", pathCount: 0, operationCount: 0 },
    })).toBe("Api1PasswordConnectClient");
  });

  it("prefixes client class names that start with a digit", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/leading-digit-title.yaml"), "utf8");
    const ir = parseOpenApi("leading-digit", spec);
    const files = generateSurfaces(ir).files;
    expect(clientClassName(ir)).toBe("Api1PasswordConnectClient");
    expect(files["sdk.ts"]).toContain("export class Api1PasswordConnectClient");
    expect(files["sdk.py"]).toContain("class Api1PasswordConnectClient(SyncAPIClient):");
    expect(files["sdk.ts"]).not.toMatch(/export class 1Password/);
    expect(files["sdk.py"]).not.toMatch(/class 1Password/);
  });

  it("keeps unique resource aliases when get and health share a tag", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/alias-collision.yaml"), "utf8");
    const ir = parseOpenApi("alias-collision", spec);
    const py = generateSurfaces(ir).files["sdk.py"] ?? "";
    const ts = generateSurfaces(ir).files["sdk.ts"] ?? "";
    expect(py).toContain("get=self.raw.getPool");
    // The operationId says getPoolHealth, so the method keeps its verb: pools.getHealth.
    expect(py).toContain("get_health=self.raw.getPoolHealth");
    expect(py).not.toMatch(/SimpleNamespace\(\s*get=self\.getPool,\s*get=self\.getPoolHealth/);
    expect(ts).toMatch(/^  get\(id:/m);
    expect(ts).toMatch(/^  getHealth\(id:/m);
  });

  it("keeps header and cookie parameters in IR and generated clients", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/header-params.yaml"), "utf8");
    const ir = parseOpenApi("header-params", spec);
    const op = ir.resources[0]?.operations[0];
    expect(op?.headerParams.map((p) => p.name)).toEqual(["X-Version", "Prefer"]);
    expect(op?.cookieParams.map((p) => p.name)).toEqual(["session"]);
    const ts = generateSurfaces(ir).files["sdk.ts"] ?? "";
    const py = generateSurfaces(ir).files["sdk.py"] ?? "";
    expect(ts).toContain('"X-Version"');
    expect(ts).toContain("extraHeaders");
    expect(ts).toContain("extraCookies");
    expect(py).toMatch(/headers: (Optional\[dict\[str, object\]\]|dict\[str, object\] \| None) = None/);
    expect(py).toMatch(/cookies: (Optional\[dict\[str, object\]\]|dict\[str, object\] \| None) = None/);
    expect(py).not.toMatch(/None = None, headers: dict\[str, object\]\)/);
    expect(py).toContain("extra_headers");
  });

  it("emits named TypeScript interfaces from component schemas", () => {
    const files = generateSurfaces(ir).files;
    expect(files["sdk.ts"]).toContain("export interface User");
    expect(files["sdk.ts"]).toContain("export interface NewUser");
    expect(files["sdk.ts"]).toContain("getUser: UsersResource[");
    expect(files["sdk.ts"]).toMatch(/^  \w+\(id: string, opts\?: RequestOptions\): APIPromise<User> \{$/m);
    expect(files["sdk.ts"]).toMatch(/^  \w+\(body: NewUser, opts\?: RequestOptions\): APIPromise<User> \{$/m);
    expect(files["sdk.ts"]).toContain("Promise<Array<User>>");
    expect(files["sdk.py"]).toContain("class UserType(TypedDict)");
    expect(files["sdk.py"]).toContain("class NewUserType(TypedDict)");
    expect(files["sdk.py"]).toMatch(/def getUser\(self, id: str, max_retries: (Optional\[int\]|int \| None) = None/);
    expect(files["sdk.py"]).toMatch(/def createUser\(self, body: NewUserType, max_retries: (Optional\[int\]|int \| None) = None/);
  });

  it("keeps recursive schema names instead of inlining forever", () => {
    const tree = parseOpenApi(
      "tree",
      `openapi: 3.0.3
info: { title: Tree, version: "1" }
components:
  schemas:
    Node:
      type: object
      required: [id]
      properties:
        id: { type: string }
        child:
          $ref: "#/components/schemas/Node"
paths:
  /nodes/{id}:
    get:
      operationId: getNode
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Node"
`,
    );
    const ts = generateSurfaces(tree).files["sdk.ts"] ?? "";
    expect(ts).toContain("export interface Node");
    expect(ts).toContain("child?: Node");
    expect(ts).toMatch(/^  \w+\(id: string, opts\?: RequestOptions\): APIPromise<Node> \{$/m);
    const py = generateSurfaces(tree).files["sdk.py"] ?? "";
    expect(py).toContain("class NodeType(TypedDict)");
    expect(py).toMatch(/child: NotRequired\[NodeType\]/);
    expect(py).toMatch(/def getNode\(self, id: str, max_retries: (Optional\[int\]|int \| None) = None/);
    expect(tree.schemas.Node?.kind).toBe("object");
    if (tree.schemas.Node?.kind === "object") {
      expect(tree.schemas.Node.name).toBe("Node");
    }
  });

  it("emits Python enums and short CLI verbs on Harbor", () => {
    const harbor = parseOpenApi(
      "examples/harbor/openapi.yaml",
      readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"),
    );
    const files = generateSurfaces(harbor).files;
    expect(files["sdk.py"]).toContain('Literal["draft", "paid", "shipped", "cancelled"]');
    const cli = readCliSpec(files["cli.ts"] ?? "");
    const healthExamples = cli?.commands.find((command) => command.key === "health get")?.examples ?? [];
    expect(healthExamples[0]).toBe("health get");
    expect(healthExamples.some((example) => example.startsWith("health get --json"))).toBe(true);
    expect(files["sdk.ts"]).toContain("  listItems(");
    expect(files["sdk.ts"]).toContain("  addItem(");
    expect(files["sdk.ts"]).not.toContain("ordersItems:");
    expect(files["mcp.ts"]).toContain('"resource": "orders"');
    expect(files["mcp.ts"]).toContain('"verb": "listItems"');
    expect(files["mcp.ts"]).toContain('"verb": "addItem"');
    // Short verbs, in CLI casing: the SDK's listItems is list-items, positional id first.
    expect(cli?.commands.filter((command) => command.resource === "orders").map((command) => command.name)).toEqual(["list", "create", "get", "list-items", "add-item"]);
    expect(cli?.commands.find((command) => command.key === "orders get")?.options[0]).toMatchObject({ flag: "id", positional: true, required: true });
    expect(files["mcp.ts"]).toContain('"name": "search"');
    expect(files["mcp.ts"]).toContain('"name": "execute"');
    expect(files["mcp.ts"]).toContain("isError: true");
    expect(files["mcp.ts"]).toContain("export async function callTool");
    expect(files["mcp.ts"]).toContain('"operationId": "getCustomer"');
    expect(files["mcp.ts"]).not.toContain("list_resources");
    expect(files["mcp.ts"]).not.toContain('"name": "getCustomer"');
    expect(files["AGENTS.md"]).toContain("lockstep check");
    expect(files["AGENTS.md"]).toContain("lockstep generate");
    expect(files["sdk.py"]).toContain("os.environ.get(_TOKEN_ENV) if token is None else (token or None)");
    expect(files["sdk.py"]).not.toContain("LOCKSTEP_TOKEN");
  });

  it("python lie nulls email on get", () => {
    const files = generateSurfaces(ir, { pythonLie: true }).files;
    expect(files["sdk.py"]).toContain('data["email"] = None');
  });

  it("dedupes path-item and operation parameters with the same name", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/dup-path-params.yaml"), "utf8");
    const dup = parseOpenApi(resolve("experiments/generation/fixtures/dup-path-params.yaml"), spec);
    const op = dup.resources[0]?.operations[0];
    expect(op?.pathParams.map((p) => p.name)).toEqual(["project_gid"]);
    expect(op?.queryParams.map((p) => p.name)).toEqual(["limit"]);
    const py = generateSurfaces(dup).files["sdk.py"] ?? "";
    expect(py).toMatch(/def getProjectStatusesForProject\(self, project_gid: str, query: (Optional\[ProjectsListStatusesParams\]|ProjectsListStatusesParams \| None) = None, max_retries: (Optional\[int\]|int \| None) = None/);
    expect(py).not.toContain("project_gid: str, project_gid: str");
  });

  it("renames schemas that collide with TypeScript builtins", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/reserved-schema-names.yaml"), "utf8");
    const reserved = parseOpenApi("reserved", spec);
    const ts = generateSurfaces(reserved).files["sdk.ts"] ?? "";
    expect(ts).toContain("export interface ErrorSchema");
    expect(ts).toContain("export interface ParametersSchema");
    expect(ts).toContain("export interface PromiseSchema");
    expect(ts).not.toMatch(/export interface Error\b/);
    expect(ts).not.toMatch(/export interface Parameters\b/);
    expect(ts).toContain("Promise<ErrorSchema>");
  });

  it("groups versioned paths as real resources, not v1", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/versioned-paths.yaml"), "utf8");
    const ir = parseOpenApi("versioned", spec);
    expect(ir.resources.map((resource) => resource.name).sort()).toEqual(["charges", "customers"]);
    expect(ir.resources.some((resource) => resource.name === "v1")).toBe(false);
    const ts = generateSurfaces(ir).files["sdk.ts"] ?? "";
    expect(ts).toContain("this.customers =");
    expect(ts).toContain("this.charges =");
    expect(ts).not.toContain("this.v1 =");
  });

  it("ignores a mega-tag that covers the whole API", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/mega-tag.yaml"), "utf8");
    const ir = parseOpenApi("mega-tag", spec);
    expect(ir.resources.some((resource) => resource.name === "stripe")).toBe(false);
    expect(ir.resources.some((resource) => resource.name === "v2")).toBe(false);
    expect(ir.resources.map((resource) => resource.name)).toEqual(
      expect.arrayContaining(["customers", "invoices", "products", "orders"]),
    );
    expect(ir.resources.length).toBeGreaterThan(8);
  });

  it("encodes literal angle brackets in generated Python paths", () => {
    const ir = parseOpenApi(
      "literal-angle-path",
      readFileSync(resolve("test/fixtures/literal-angle-path.yaml"), "utf8"),
    );
    const py = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.py"] ?? "";
    expect(py).toContain('f"/%3Cupload_url%3E"');
    expect(py).not.toContain('f"/<upload_url>"');
  });

  it("keeps the Python auth token separate from a token resource", () => {
    const ir = parseOpenApi(
      "token-resource",
      readFileSync(resolve("test/fixtures/token-resource.yaml"), "utf8"),
    );
    const py = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.py"] ?? "";
    expect(py).toContain("os.environ.get(_TOKEN_ENV) if token is None else (token or None)");
    expect(py).toContain('_LEGACY_AUTH_SCHEME = "token"');
    expect(py).toContain('"name": "access_token"');
    expect(py).toContain("self.token: TokenResource = TokenResource(self)");
    expect(py).not.toContain("SimpleNamespace");
    expect(py).not.toContain("if self.token:");
  });

  it("says a kit with no declared authentication declares none and names its one optional credential", () => {
    const text = readFileSync(resolve("test/fixtures/grain-commerce.openapi.json"), "utf8");
    const files = generateSurfaces(parseOpenApi("grain", text), { specText: text }).files;
    const readme = files["README.md"] ?? "";
    const agents = files["AGENTS.md"] ?? "";
    // The spec declares no scheme, so the docs say so (2026-08-24) and do not present a key as required.
    expect(readme).toContain("This API does not declare authentication.");
    expect(readme).not.toContain("## Authentication");
    expect(agents).toContain("This API does not declare authentication.");
    expect(files["MAINTAINING.md"]).toContain("This API does not declare authentication.");
    // Decision 3 (2026-11-22): every surface sends the one credential as a bearer only when it is set,
    // so the docs name that credential as optional.
    expect(readme).toContain("`GRAIN_GENERATED_SEED_API_KEY`");
    expect(readme).toContain("only when it is set");
    expect(agents).toContain("`GRAIN_GENERATED_SEED_API_KEY`");
    expect(readme).not.toContain("LOCKSTEP_TOKEN");
    expect(agents).not.toContain("LOCKSTEP_TOKEN");
    expect(files["lockstep.yaml"]).not.toContain("tokenEnv:");
    expect(files["cli.ts"]).not.toContain("LOCKSTEP_");
    expect(readCliSpec(files["cli.ts"] ?? "")?.auth).toBe("bearer");
  });

  it("falls back to a dictionary for unresolved Python type names", () => {
    const ir = parseOpenApi(
      "unresolved-python-ref",
      readFileSync(resolve("test/fixtures/unresolved-python-ref.yaml"), "utf8"),
    );
    const py = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.py"] ?? "";
    expect(py).toContain("allocations: NotRequired[list[dict[str, object]]]");
    expect(py).not.toContain("list[AppFeeAllocation]");
  });

  it("falls back to an open record for unresolved TypeScript type names", () => {
    const ir = parseOpenApi(
      "unresolved-python-ref",
      readFileSync(resolve("test/fixtures/unresolved-python-ref.yaml"), "utf8"),
    );
    const sdk = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.ts"] ?? "";
    expect(strictSdkErrors(sdk)).toEqual([]);
    expect(sdk).toContain("allocations?: Array<Record<string, unknown>>;");
    expect(sdk).not.toContain("AppFeeAllocation");
  });

  it("falls back the same way for a $ref the parser refused to follow", () => {
    const escaped = parseOpenApi(
      resolve("test/fixtures/multifile/escape.yaml"),
      readFileSync(resolve("test/fixtures/multifile/escape.yaml"), "utf8"),
    );
    const files = generateSurfaces(escaped).files;
    const sdk = files["sdk.ts"] ?? "";
    expect(strictSdkErrors(sdk)).toEqual([]);
    expect(sdk).toMatch(/^  \w+\(opts\?: RequestOptions\): APIPromise<Record<string, unknown>> \{$/m);
    expect(files["sdk.py"]).toContain("idempotency_key: Optional[str] = None) -> dict[str, object]:");
  });

  it("sends api keys in the declared header, not Bearer", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/apikey-header.yaml"), "utf8");
    const ir = parseOpenApi("apikey", spec);
    expect(ir.auth).toBe("apiKey");
    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "X-API-Key" });
    const files = generateSurfaces(ir).files;
    expect(files["sdk.ts"]).toContain('"name":"X-API-Key"');
    expect(files["sdk.ts"]).not.toContain("Bearer ${this.options.token}");
    expect(files["sdk.py"]).toContain('"name": "X-API-Key"');
    expect(files["sdk.py"]).not.toContain('headers["authorization"] = f"Bearer');
    expect(files["README.md"]).toContain("It is sent in the `X-API-Key` header.");
  });

  it("replaces the default Python user-agent when it is the api key header", () => {
    const ir = parseOpenApi(
      "user-agent-key",
      `openapi: 3.0.3
info: { title: User Agent Key, version: "1" }
components:
  securitySchemes:
    UserAgent:
      type: apiKey
      in: header
      name: User-Agent
security:
  - UserAgent: []
paths:
  /items:
    get:
      operationId: listItems
      responses: { "200": { description: ok } }
`,
    );
    const py = generateSurfaces(ir).files["sdk.py"] ?? "";
    expect(py).toContain('"name": "User-Agent"');
    expect(py).toContain('auth_requirements=[{"schemes":[{"name":"UserAgent","scopes":[]}]}]');
  });

  it("promotes undeclared {param} segments into path params", () => {
    const ir = parseOpenApi(
      "undeclared-path",
      readFileSync(resolve("test/fixtures/undeclared-path.yaml"), "utf8"),
    );
    const get = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "getAnything");
    expect(get?.path).toBe("/anything/{anything}");
    expect(get?.pathParams.map((param) => param.name)).toEqual(["anything"]);
  });
});

describe("validateValue", () => {
  it("rejects null email", () => {
    expect(() =>
      validateValue(
        {
          kind: "object",
          properties: { email: { kind: "string", nullable: false } },
          required: ["email"],
          additional: false,
          nullable: false,
        },
        { email: null },
      ),
    ).toThrow(/email/);
  });
});

// PR #35 review: the surface map must describe the sdk that actually ships —
// through renames (naming overlay) and with real signatures, not a template.
describe("AGENTS.md surface map fidelity", () => {
  const harborText = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");

  it("follows the naming overlay so renamed namespaces stay findable", () => {
    const ir = parseOpenApi("harbor", harborText);
    const agents = generateSurfaces(ir, { sanitizeIds: true, naming: { resources: { orders: "purchases" } } }).files["AGENTS.md"] ?? "";
    expect(agents).toContain("- purchases:");
    expect(agents).not.toContain("- orders:");
  });

  it("mirrors real pager signatures instead of a fixed (query?)", () => {
    const ir = parseOpenApi("harbor", harborText);
    const agents = generateSurfaces(ir, { sanitizeIds: true }).files["AGENTS.md"] ?? "";
    // Harbor's PATCH omits requestBody.required, which OpenAPI defaults to optional,
    // so the surface map advertises the body slot as optional.
    expect(agents).toMatch(/- customers: list\(\), create\(body\), get\(id\), update\(id, body\?\)/);
    expect(agents).not.toMatch(/- customers:.*paginate/);
    expect(agents).toMatch(/- orders:.*paginate\(query\?, opts\?\) \[async iterator\]/);
    const required = JSON.stringify({
      openapi: "3.0.3", info: { title: "R", version: "1" }, servers: [{ url: "https://r.example" }],
      paths: { "/rows": { get: { operationId: "listRows", parameters: [{ name: "start", in: "query", required: true, schema: { type: "string" } }, { name: "cursor", in: "query", schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { data: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } }, next_cursor: { type: "string" } } } } } } } } } },
    });
    const req = generateSurfaces(parseOpenApi("r", required), { sanitizeIds: true }).files["AGENTS.md"] ?? "";
    expect(req).toMatch(/paginate\w*\(query, opts\?\) \[async iterator\]/);
  });
});

// Ported from the deleted test/impact.test.ts and test/regen.test.ts: generator facts those diffs relied on.
describe("generated Harbor and deep response surfaces", () => {
  const harbor = () => parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));

  it("types Harbor list query params instead of a bag of strings, with the pagers on the resource", () => {
    const ts = generateSurfaces(harbor()).files["sdk.ts"] ?? "";
    expect(ts).toContain("cursor?:");
    expect(ts).toContain("limit?:");
    expect(ts).not.toMatch(/listOrders\([^)]*Record<string, string/);
    expect(ts).toContain("  async *paginate(");
    expect(ts).toContain("  async listAll(");
    expect(ts).toContain('paginateOrders: OrdersResource["paginate"];');
    expect(ts).toContain('listAllOrders: OrdersResource["listAll"];');
    expect(ts).toContain("AsyncGenerator<Order>");
  });

  it("does not call health a list", () => {
    const health = harbor().resources.find((resource) => resource.name === "health")?.operations[0];
    expect(health?.kind).toBe("action");
    expect(formatInspect(harbor())).toContain("| health | getHealth | action |");
  });

  it("changes generated TypeScript when a deep response field is renamed", () => {
    const fields = Array.from({ length: 20 }, (_, i) => `                          f${i}: { type: string }`).join("\n");
    const deep = (field: string) => parseOpenApi(`deep-${field}`, `openapi: 3.0.3
info: { title: Deep, version: "1" }
paths:
  /chain/{id}:
    get:
      operationId: getChain
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  chain:
                    type: object
                    properties:
                      details:
                        type: object
                        properties:
                          ${field}: { type: integer }
${fields}
`);
    const before = generateSurfaces(deep("region_id")).files["sdk.ts"] ?? "";
    const after = generateSurfaces(deep("region")).files["sdk.ts"] ?? "";
    expect(before).toContain("region_id");
    expect(after).toMatch(/\bregion\b/);
    expect(after).not.toContain("region_id");
  });
});
