import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { listen, runPythonProbe, sendJson, writeNativeKit } from "./helpers/native-kit.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { validateValue } from "../src/legacy-emit/shared.js";
import { readCliSpec } from "../src/cli-kit/emit.js";
import { formatInspect } from "../src/adapter.js";
import { contractTypeNames, manifestOperations, pyProbe, recordingServer, tsProbe, tsRun, writeKit } from "./helpers/kit-probe.js";

const spec = readFileSync(resolve("examples/widget/openapi.yaml"), "utf8");

/** The code-mode MCP catalog, parsed (its layout is the emitter's; the entries are what a model reads). */
function mcpCatalog(files: Readonly<Record<string, string>>): Array<{ operationId?: string; resource?: string; verb?: string }> {
  const match = (files["mcp.ts"] ?? "").match(/export const catalog = (\[[\s\S]*?\]) as const/);
  if (!match) throw new Error("mcp.ts has no catalog export");
  return JSON.parse(match[1]!) as Array<{ operationId?: string; resource?: string; verb?: string }>;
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
    // Class (b): the operation is in the kit's manifest, and no type takes the sibling file's name.
    expect(manifestOperations(files).find((row) => row.operationId === "getWidget")?.ts?.path).toEqual(["widgets", "get"]);
    for (const target of ["ts", "python", "go"] as const) {
      expect([...contractTypeNames(files, target)].filter((name) => /yaml/i.test(name)), target).toEqual([]);
    }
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

  it("emits sdk, cli, mcp, docs, and a skill", async () => {
    const files = generateSurfaces(ir).files;
    // The SDKs, read through the kit (design 6.8 class b). Retry-After, path-segment encoding and the user
    // agent are wire behavior the vectors hold (class a: retry/retry-after-*, request/path-reserved-characters-
    // encoded, security/path-*-refused, options/user-agent-names-sdk-and-version); this kit is also called over
    // a real socket below. last_request and lastRequest are gone by design (CHANGELOG).
    const ts = manifestOperations(files).map((row) => row.ts?.path.join("."));
    const py = manifestOperations(files).map((row) => row.python?.path.join("."));
    expect(ts).toContain("users.list");
    expect(py).toContain("users.get");
    expect([...ts, ...py].filter((path) => /paginate|list_?all/i.test(path ?? ""))).toEqual([]);
    const dir = writeKit(files, "widget");
    expect(tsProbe(dir, `import { ApiError, WidgetClient } from "./sdk/index.ts";
const client = new WidgetClient({ apiKey: "k", maxRetries: 2 });
export const members = [client.users.list, client.users.get, client.request];
export const error: typeof ApiError = ApiError;
`)).toEqual([]);
    const server = await recordingServer((request) => ({ json: request.url === "/users" ? [] : { id: "a/b", email: "e", name: "n" } }));
    try {
      // A base URL with a trailing slash, and a path value with a slash: one segment, encoded.
      await tsRun(dir, `import { WidgetClient } from "./sdk/index.ts";
const client = new WidgetClient({ apiKey: "k", baseUrl: ${JSON.stringify(`${server.url}/`)} });
await client.users.list();
await client.users.get("a/b");
console.log("null");
`);
      await pyProbe(dir, `from widget import ApiError, WidgetClient
client = WidgetClient(api_key="k", base_url=${JSON.stringify(`${server.url}/`)})
client.users.list()
client.users.get("a/b")
assert issubclass(ApiError, Exception)
print("null")
`);
      expect(server.requests.map((request) => request.url)).toEqual(["/users", "/users/a%2Fb", "/users", "/users/a%2Fb"]);
      const agents = server.requests.map((request) => String(request.headers["user-agent"]));
      // The SDK names its own package in the user agent, never the generator.
      expect(agents[0]).toMatch(/^widget[a-z-]*\/\d/);
      expect(agents[2]).toMatch(/^widget[a-z-]*\/\d/);
      expect(agents.some((agent) => agent.includes("lockstep-generated"))).toBe(false);
    } finally {
      await server.close();
    }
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
    expect(mcpCatalog(files).some((entry) => entry.operationId === "getUser")).toBe(true);
    expect(files["mcp.ts"]).not.toContain("list_resources");
    expect(files["skills/widget-users/SKILL.md"]).toContain("users get");
    expect(files["skills/widget-users/SKILL.md"]).toMatch(/^---\nname: widget-users\ndescription: /);
    expect(files["README.md"]).toContain("import { WidgetClient }");
    expect(files["README.md"]).not.toContain("LOCKSTEP_");
    expect(files["README.md"]).toContain("new WidgetClient");
    expect(files["README.md"]).toContain('client.users.create({ email: "ada@example.com", name: "Ada Lovelace" })');
    expect(files["README.md"]).toContain("```json");
    expect(files["README.md"]).not.toContain("\u2014");
    expect(files["reference/users.md"]).toContain("## list");
  });

  it("types generated TypeScript request and resource namespaces", () => {
    // Class (b): the types a consumer sees, under strict tsc; any would make the expect-error lines unused.
    const dir = writeKit(generateSurfaces(ir).files, "widget-types");
    expect(tsProbe(dir, `import { WidgetClient, type User, type UsersResource } from "./sdk/index.ts";
const client = new WidgetClient({ apiKey: "k" });
export const generic: Promise<{ ok: boolean }> = client.request<{ ok: boolean }>("GET", "/users");
export const users: UsersResource = client.users;
type Got = Awaited<ReturnType<typeof client.users.get>>;
export const id: string = ({} as Got).id;
// @ts-expect-error a typed result, not any
export const wrong: number = ({} as Got).id;
export const listed: User[] = [] as Awaited<ReturnType<typeof client.users.list>>;
`)).toEqual([]);
    const harbor = writeKit(generateSurfaces(parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"))).files, "harbor-types");
    expect(tsProbe(harbor, `import { HarborClient, type Customer, type CustomersResource, type Order } from "./sdk/index.ts";
const client = new HarborClient({ apiKey: "k" });
export const customers: CustomersResource = client.customers;
export const customer: Promise<Customer> = client.customers.get("c");
export async function first(): Promise<Order | undefined> {
  for await (const order of client.orders.list()) return order;
  return undefined;
}
`)).toEqual([]);
  });

  it("sanitizes Polar colon operation ids into valid Python and TypeScript", () => {
    const polar = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    // Class (b): colon ids become resource methods with identifier names in every language; the flat raw
    // aliases (customers_list, health_2) are gone by design (CHANGELOG). Names come from the model, so the
    // ids are spelled the same with or without sanitizeIds.
    for (const sanitizeIds of [true, false]) {
      const files = generateSurfaces(polar, { sanitizeIds }).files;
      const rows = manifestOperations(files);
      expect(rows.find((row) => row.operationId === "customers:list")?.python?.path).toEqual(["customers", "list"]);
      expect(rows.find((row) => row.operationId === "customers:list")?.ts?.path).toEqual(["customers", "list"]);
      for (const row of rows) for (const segment of [...(row.ts?.path ?? []), ...(row.python?.path ?? [])]) expect(segment).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
      expect(tsProbe(writeKit(files, "polar"), `import { PolarSliceClient } from "./sdk/index.ts";
const client = new PolarSliceClient({ apiKey: "k" });
export const calls = [client.customers.list, client.health.get];
`)).toEqual([]);
    }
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
    // Class (b): one method, not pageable, and no pager methods beside it.
    const rows = manifestOperations(generateSurfaces(ir, { sanitizeIds: true }).files);
    expect(rows).toHaveLength(1);
    expect((rows[0] as { pageable?: boolean }).pageable).toBe(false);
    expect(rows.flatMap((row) => row.python?.path ?? []).filter((name) => /paginate|list_all/.test(name))).toEqual([]);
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

  it("reads a nested next_cursor in generated pagination helpers", async () => {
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
    // Class (b), over a real socket: every item of both pages, the second page asked for with the nested cursor.
    const dir = writeKit(generateSurfaces(ir).files, "nested-cursor");
    const server = await recordingServer((request) => ({
      json: request.url.includes("cursor=c2") ? { data: [{ n: 2 }], pagination: { next_cursor: null } } : { data: [{ n: 1 }], pagination: { next_cursor: "c2" } },
    }));
    try {
      const ts = await tsRun(dir, `import { NestedCursorClient } from "./sdk/index.ts";
const client = new NestedCursorClient({ apiKey: "k", baseUrl: ${JSON.stringify(server.url)} });
const seen: unknown[] = [];
for await (const item of client.items.list()) seen.push(item);
console.log(JSON.stringify(seen));
`);
      const py = await pyProbe(dir, `import json
from nested_cursor import NestedCursorClient
client = NestedCursorClient(api_key="k", base_url=${JSON.stringify(server.url)})
print(json.dumps([dict(item) if isinstance(item, dict) else item.to_dict() for item in client.items.list()]))
`);
      expect(ts).toEqual([{ n: 1 }, { n: 2 }]);
      expect(py).toEqual([{ n: 1 }, { n: 2 }]);
      expect(server.requests.filter((request) => request.url.includes("cursor=c2"))).toHaveLength(2);
    } finally {
      await server.close();
    }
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

  it("prefixes client class names that start with a digit", async () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/leading-digit-title.yaml"), "utf8");
    const ir = parseOpenApi("leading-digit", spec);
    const files = generateSurfaces(ir).files;
    expect(clientClassName(ir)).toBe("Api1PasswordConnectClient");
    // Class (b): the class a user imports, from the manifest, the compiler and Python.
    const packages = JSON.parse(files["surface-manifest.v2.json"]!).packages as { ts: { clientExport: string }; python: { module: string; clientClass: string } };
    expect(packages.ts.clientExport).toBe("Api1PasswordConnectClient");
    expect(packages.python.clientClass).toBe("Api1PasswordConnectClient");
    const dir = writeKit(files, "leading-digit");
    expect(tsProbe(dir, `import { Api1PasswordConnectClient } from "./sdk/index.ts";
export const client = new Api1PasswordConnectClient({ apiKey: "k" });
`)).toEqual([]);
    expect(await pyProbe(dir, `import json
from ${packages.python.module} import Api1PasswordConnectClient
print(json.dumps(Api1PasswordConnectClient.__name__))
`)).toBe("Api1PasswordConnectClient");
  });

  it("keeps unique resource aliases when get and health share a tag", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/alias-collision.yaml"), "utf8");
    const files = generateSurfaces(parseOpenApi("alias-collision", spec)).files;
    // Class (b). The operationId says getPoolHealth, so the method keeps its verb: pools.getHealth.
    const rows = manifestOperations(files);
    expect(rows.map((row) => row.ts?.path.join(".")).sort()).toEqual(["pools.get", "pools.getHealth"]);
    expect(rows.map((row) => row.python?.path.join(".")).sort()).toEqual(["pools.get", "pools.get_health"]);
    expect(tsProbe(writeKit(files, "alias-collision"), `import { AliasCollisionClient } from "./sdk/index.ts";
const client = new AliasCollisionClient({ apiKey: "k" });
export const calls: Promise<unknown>[] = [client.pools.get("p"), client.pools.getHealth("p")];
`)).toEqual([]);
  });

  it("keeps header and cookie parameters in IR and generated clients", async () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/header-params.yaml"), "utf8");
    const ir = parseOpenApi("header-params", spec);
    const op = ir.resources[0]?.operations[0];
    expect(op?.headerParams.map((p) => p.name)).toEqual(["X-Version", "Prefer"]);
    expect(op?.cookieParams.map((p) => p.name)).toEqual(["session"]);
    // Class (b), over a real socket: both SDKs send the declared headers and the cookie.
    const dir = writeKit(generateSurfaces(ir).files, "header-params");
    const server = await recordingServer(() => ({ json: { id: "t" } }));
    try {
      await tsRun(dir, `import { HeaderParamsClient } from "./sdk/index.ts";
const client = new HeaderParamsClient({ apiKey: "k", baseUrl: ${JSON.stringify(server.url)} });
await client.things.get("t", { "X-Version": "2", Prefer: "minimal", session: "s1" });
console.log("null");
`);
      await pyProbe(dir, `from header_params import HeaderParamsClient
HeaderParamsClient(api_key="k", base_url=${JSON.stringify(server.url)}).things.get("t", x_version="2", prefer="minimal", session="s1")
print("null")
`);
      expect(server.requests).toHaveLength(2);
      for (const request of server.requests) {
        expect(request.headers["x-version"]).toBe("2");
        expect(request.headers.prefer).toBe("minimal");
        expect(String(request.headers.cookie)).toContain("session=s1");
      }
    } finally {
      await server.close();
    }
  });

  it("emits named TypeScript interfaces from component schemas", async () => {
    const files = generateSurfaces(ir).files;
    // Class (b): the component names in every language, and the signatures through the compiler and Python.
    for (const name of ["User", "NewUser"]) expect(contractTypeNames(files, "ts")).toContain(name);
    for (const name of ["UserType", "NewUserType"]) expect(contractTypeNames(files, "python")).toContain(name);
    const dir = writeKit(files, "widget-models");
    expect(tsProbe(dir, `import { WidgetClient, type NewUser, type User } from "./sdk/index.ts";
const client = new WidgetClient({ apiKey: "k" });
const body: NewUser = { email: "e", name: "n" };
export const got: Promise<User> = client.users.get("u");
export const made: Promise<User> = client.users.create(body);
export const listed: Promise<Array<User>> = client.users.list();
`)).toEqual([]);
    const hints = await pyProbe(dir, `import json, typing
from widget.resources.users import UsersResource
get = typing.get_type_hints(UsersResource.get)
create = typing.get_type_hints(UsersResource.create)
print(json.dumps({"get": get["return"].__name__, "id": str(get["id"].__name__), "create": create["return"].__name__, "email": "email" in create}))
`);
    expect(hints).toEqual({ get: "UserType", id: "str", create: "UserType", email: true });
  });

  it("keeps recursive schema names instead of inlining forever", async () => {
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
    // Class (b): the named recursive type under strict tsc and in the Python package.
    const dir = writeKit(generateSurfaces(tree).files, "tree");
    expect(tsProbe(dir, `import { TreeClient, type Node } from "./sdk/index.ts";
const client = new TreeClient({ apiKey: "k" });
export const got: Promise<Node> = client.nodes.get("n");
export const deep: Node = { id: "a", child: { id: "b", child: { id: "c" } } };
`)).toEqual([]);
    const seen = await pyProbe(dir, `import json, typing
from tree.types import NodeType
from tree.resources.nodes import NodesResource
child = typing.get_type_hints(NodeType)["child"]
print(json.dumps({"child": [getattr(arg, "__name__", str(arg)) for arg in typing.get_args(child)], "returns": typing.get_type_hints(NodesResource.get)["return"].__name__}))
`);
    expect(seen).toEqual({ child: ["NodeType", "NoneType"], returns: "NodeType" });
    expect(tree.schemas.Node?.kind).toBe("object");
    if (tree.schemas.Node?.kind === "object") {
      expect(tree.schemas.Node.name).toBe("Node");
    }
  });

  it("emits Python enums and short CLI verbs on Harbor", async () => {
    const harbor = parseOpenApi(
      "examples/harbor/openapi.yaml",
      readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"),
    );
    const files = generateSurfaces(harbor).files;
    // Class (b): the order status enum is a Literal of its four values in the Python package.
    const dir = writeKit(files, "harbor");
    const literals = await pyProbe(dir, `import json, typing
import harbor.types as types
found = []
def walk(annotation, depth=0):
    if depth > 6: return
    if typing.get_origin(annotation) is typing.Literal:
        found.append(sorted(typing.get_args(annotation)))
    for arg in typing.get_args(annotation): walk(arg, depth + 1)
for name in types.__all__:
    value = getattr(types, name)
    walk(value)
    try:
        for hint in typing.get_type_hints(value).values(): walk(hint)
    except Exception: pass
print(json.dumps(found))
`) as string[][];
    expect(literals).toContainEqual(["cancelled", "draft", "paid", "shipped"]);
    const cli = readCliSpec(files["cli.ts"] ?? "");
    const healthExamples = cli?.commands.find((command) => command.key === "health get")?.examples ?? [];
    expect(healthExamples[0]).toBe("health get");
    expect(healthExamples.some((example) => example.startsWith("health get --json"))).toBe(true);
    const ts = manifestOperations(files).map((row) => row.ts?.path.join("."));
    expect(ts).toContain("orders.listItems");
    expect(ts).toContain("orders.addItem");
    expect(ts.some((path) => path?.startsWith("ordersItems."))).toBe(false);
    const catalog = mcpCatalog(files);
    expect(catalog.some((entry) => entry.resource === "orders")).toBe(true);
    expect(catalog.map((entry) => entry.verb)).toEqual(expect.arrayContaining(["listItems", "addItem"]));
    // Short verbs, in CLI casing: the SDK's listItems is list-items, positional id first.
    expect(cli?.commands.filter((command) => command.resource === "orders").map((command) => command.name)).toEqual(["list", "create", "get", "list-items", "add-item"]);
    expect(cli?.commands.find((command) => command.key === "orders get")?.options[0]).toMatchObject({ flag: "id", positional: true, required: true });
    expect(files["mcp.ts"]).toContain('"name": "search"');
    expect(files["mcp.ts"]).toContain('"name": "execute"');
    expect(files["mcp.ts"]).toContain("isError: true");
    expect(files["mcp.ts"]).toContain("export async function callTool");
    expect(catalog.some((entry) => entry.operationId === "getCustomer")).toBe(true);
    expect(files["mcp.ts"]).not.toContain("list_resources");
    expect(files["mcp.ts"]).not.toContain('"name": "getCustomer"');
    expect(files["AGENTS.md"]).toContain("lockstep check");
    expect(files["AGENTS.md"]).toContain("lockstep generate");
    // The Python credential is the kit's own variable, read from the environment (vector auth/env-credential-read).
    const env = JSON.parse(files["surface-manifest.v2.json"]!).env.python as { credential: string };
    expect(env.credential).toBe("HARBOR_API_KEY");
  });

  it("python lie nulls email on get", async () => {
    // Behavior through the kit (design-pr6 6.8 b), not the sdk.py text: the planted lie nulls the email the
    // server sent on a get, and an honest kit returns it.
    const user = { id: "u_1", email: "ada@example.com", name: "Ada" };
    const server = await listen((_request, response) => sendJson(response, 200, user));
    try {
      const probe = (dir: string) => runPythonProbe(dir, `
import sdk
client = sdk.${clientClassName(ir)}(base_url=${JSON.stringify(server.url)}, api_key="t", max_retries=0)
owner = [getattr(client, name) for name in dir(client) if not name.startswith("_") and type(getattr(client, name)).__name__.endswith("Resource")][0]
print(json.dumps(owner.get("u_1").to_dict()))
`);
      const lying = await probe(writeNativeKit(ir, "lockstep-lie-", { pythonLie: true }).dir);
      expect(lying.code, lying.stderr).toBe(0);
      expect(JSON.parse(lying.stdout)).toEqual({ ...user, email: null });
      const honest = await probe(writeNativeKit(ir, "lockstep-honest-").dir);
      expect(honest.code, honest.stderr).toBe(0);
      expect(JSON.parse(honest.stdout)).toEqual(user);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("dedupes path-item and operation parameters with the same name", async () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/dup-path-params.yaml"), "utf8");
    const dup = parseOpenApi(resolve("experiments/generation/fixtures/dup-path-params.yaml"), spec);
    const op = dup.resources[0]?.operations[0];
    expect(op?.pathParams.map((p) => p.name)).toEqual(["project_gid"]);
    expect(op?.queryParams.map((p) => p.name)).toEqual(["limit"]);
    // Class (b): the Python method takes project_gid once, then limit.
    const params = await pyProbe(writeKit(generateSurfaces(dup).files, "dup"), `import inspect, json
from dup_params.resources.projects import ProjectsResource
print(json.dumps([name for name in inspect.signature(ProjectsResource.list_statuses).parameters if name not in ("self", "request_options")]))
`);
    expect(params).toEqual(["project_gid", "limit"]);
  });

  it("renames schemas that collide with TypeScript builtins", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/reserved-schema-names.yaml"), "utf8");
    const files = generateSurfaces(parseOpenApi("reserved", spec)).files;
    // Class (b): the renamed names, and the builtins still usable beside them under strict tsc.
    const names = contractTypeNames(files, "ts");
    for (const name of ["ErrorSchema", "ParametersSchema", "PromiseSchema"]) expect(names).toContain(name);
    expect(names).not.toContain("Error");
    expect(names).not.toContain("Parameters");
    expect(tsProbe(writeKit(files, "reserved-schemas"), `import type { ErrorSchema, ParametersSchema, PromiseSchema } from "./sdk/index.ts";
export type Vendor = [ErrorSchema, ParametersSchema, PromiseSchema];
export const builtin: Error = new Error("x");
export const promise: Promise<number> = Promise.resolve(1);
`)).toEqual([]);
  });

  it("groups versioned paths as real resources, not v1", () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/versioned-paths.yaml"), "utf8");
    const ir = parseOpenApi("versioned", spec);
    expect(ir.resources.map((resource) => resource.name).sort()).toEqual(["charges", "customers"]);
    expect(ir.resources.some((resource) => resource.name === "v1")).toBe(false);
    // Class (b): the client's resources from the manifest and the compiler.
    const files = generateSurfaces(ir).files;
    expect([...new Set(manifestOperations(files).map((row) => row.ts?.path[0]))].sort()).toEqual(["charges", "customers"]);
    expect(tsProbe(writeKit(files, "versioned"), `import { VersionedShopClient } from "./sdk/index.ts";
const client = new VersionedShopClient({ apiKey: "k" });
export const resources = [client.customers, client.charges];
`)).toEqual([]);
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

  it("encodes literal angle brackets in generated Python paths", async () => {
    const ir = parseOpenApi(
      "literal-angle-path",
      readFileSync(resolve("test/fixtures/literal-angle-path.yaml"), "utf8"),
    );
    // Class (b), over a real socket: the literal brackets of the path reach the server encoded.
    const dir = writeKit(generateSurfaces(ir, { sanitizeIds: true }).files, "angle");
    const server = await recordingServer();
    try {
      await pyProbe(dir, `from literal_angle_path import LiteralAnglePathClient
client = LiteralAnglePathClient(api_key="k", base_url=${JSON.stringify(server.url)})
try:
    client.upload_url.update()
except TypeError:
    client.upload_url.update(body=b"x")
print("null")
`);
      expect(server.requests.map((request) => request.url)).toEqual(["/%3Cupload_url%3E"]);
    } finally {
      await server.close();
    }
  });

  it("keeps the Python auth token separate from a token resource", async () => {
    const ir = parseOpenApi(
      "token-resource",
      readFileSync(resolve("test/fixtures/token-resource.yaml"), "utf8"),
    );
    // Class (b), over a real socket: client.token is the resource, and the credential is its own option, sent
    // where the scheme says (the access_token query parameter).
    const dir = writeKit(generateSurfaces(ir, { sanitizeIds: true }).files, "token");
    const server = await recordingServer(() => ({ json: { id: "t1" } }));
    try {
      const seen = await pyProbe(dir, `import json
from token_resource import TokenResourceClient
client = TokenResourceClient(api_key="secret", base_url=${JSON.stringify(server.url)})
print(json.dumps({"resource": type(client.token).__name__, "id": client.token.get().id}))
`);
      expect(seen).toEqual({ resource: "TokenResource", id: "t1" });
      expect(server.requests.map((request) => request.url)).toEqual(["/token?access_token=secret"]);
    } finally {
      await server.close();
    }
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

  it("falls back to a dictionary for unresolved Python type names", async () => {
    const ir = parseOpenApi(
      "unresolved-python-ref",
      readFileSync(resolve("test/fixtures/unresolved-python-ref.yaml"), "utf8"),
    );
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    // Class (b): the unresolved $ref is an open value in the model, the package imports and resolves every
    // annotation, and the kit's graph records why (inspect reads it), so the loss is not silent.
    expect(contractTypeNames(files, "python")).not.toContain("AppFeeAllocationType");
    const items = await pyProbe(writeKit(files, "unresolved-py"), `import json, typing
from unresolved_python_ref.types import PaymentType
allocations = typing.get_type_hints(PaymentType)["allocations"]
print(json.dumps([str(arg) for arg in typing.get_args(typing.get_args(allocations)[0])]))
`);
    expect(items).toEqual(["<class 'object'>"]);
    expect(files["graph.ndjson"]).toContain('"code":"ref.unresolved"');
  });

  it("falls back to an open record for unresolved TypeScript type names", () => {
    const ir = parseOpenApi(
      "unresolved-python-ref",
      readFileSync(resolve("test/fixtures/unresolved-python-ref.yaml"), "utf8"),
    );
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    // Class (b): the kit strict-compiles, no type takes the missing name, and the items are open values.
    expect(contractTypeNames(files, "ts")).not.toContain("AppFeeAllocation");
    expect(tsProbe(writeKit(files, "unresolved-ts"), `import type { Payment } from "./sdk/index.ts";
export const open: Payment = { allocations: [{ any: 1 }, "text", 2] };
`)).toEqual([]);
    expect(files["graph.ndjson"]).toContain('"code":"ref.unresolved"');
  });

  it("falls back the same way for a $ref the parser refused to follow", async () => {
    const escaped = parseOpenApi(
      resolve("test/fixtures/multifile/escape.yaml"),
      readFileSync(resolve("test/fixtures/multifile/escape.yaml"), "utf8"),
    );
    const files = generateSurfaces(escaped).files;
    // Class (b): the kit strict-compiles and the method answers an open value in both languages.
    const dir = writeKit(files, "escape");
    expect(tsProbe(dir, `import { EscapeClient } from "./sdk/index.ts";
const client = new EscapeClient({ apiKey: "k" });
type Answer = Awaited<ReturnType<typeof client.x.get>>;
export const open: Answer = { any: [1] } as Answer;
export const anything: unknown = open;
`)).toEqual([]);
    const returns = await pyProbe(dir, `import json, typing
from escape.resources.x import XResource
print(json.dumps(str(typing.get_type_hints(XResource.get)["return"])))
`);
    expect(returns).toMatch(/object|Dict|dict/);
  });

  it("sends api keys in the declared header, not Bearer", async () => {
    const spec = readFileSync(resolve("experiments/generation/fixtures/apikey-header.yaml"), "utf8");
    const ir = parseOpenApi("apikey", spec);
    expect(ir.auth).toBe("apiKey");
    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "X-API-Key" });
    const files = generateSurfaces(ir).files;
    expect(files["README.md"]).toContain("It is sent in the `X-API-Key` header.");
    // Class (b), over a real socket: both SDKs put the key in X-API-Key and send no Authorization header.
    const dir = writeKit(files, "apikey");
    const server = await recordingServer(() => ({ json: [] }));
    try {
      await tsRun(dir, `import { KeyedClient } from "./sdk/index.ts";
await new KeyedClient({ apiKey: "ts-key", baseUrl: ${JSON.stringify(server.url)} }).items.list();
console.log("null");
`);
      await pyProbe(dir, `from keyed import KeyedClient
KeyedClient(api_key="py-key", base_url=${JSON.stringify(server.url)}).items.list()
print("null")
`);
      expect(server.requests.map((request) => request.headers["x-api-key"])).toEqual(["ts-key", "py-key"]);
      expect(server.requests.map((request) => request.headers.authorization)).toEqual([undefined, undefined]);
    } finally {
      await server.close();
    }
  });

  it("replaces the default Python user-agent when it is the api key header", async () => {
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
    // Class (b), over a real socket: the key is the User-Agent header, in place of the default, in both SDKs.
    const dir = writeKit(generateSurfaces(ir).files, "user-agent-key");
    const server = await recordingServer();
    try {
      await tsRun(dir, `import { UserAgentKeyClient } from "./sdk/index.ts";
await new UserAgentKeyClient({ apiKey: "ts-agent-key", baseUrl: ${JSON.stringify(server.url)} }).items.list();
console.log("null");
`);
      await pyProbe(dir, `from user_agent_key import UserAgentKeyClient
UserAgentKeyClient(api_key="agent-key", base_url=${JSON.stringify(server.url)}).items.list()
print("null")
`);
      expect(server.requests.map((request) => request.headers["user-agent"])).toEqual(["ts-agent-key", "agent-key"]);
    } finally {
      await server.close();
    }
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
    const dir = mkdtempSync(join(tmpdir(), "lockstep-harbor-params-"));
    writeGenerated(dir, generateSurfaces(harbor()).files);
    // A caller's file, compiled strictly against the kit: the list params are typed, the pager yields Orders.
    writeFileSync(join(dir, "caller.ts"), [
      'import { HarborClient, type Order } from "./sdk/index.ts";',
      'const client = new HarborClient({ baseUrl: "http://127.0.0.1:9", apiKey: "k" });',
      "export async function walk(): Promise<Order[]> {",
      "  const rows: Order[] = [];",
      '  for await (const row of client.orders.paginate({ cursor: "c1", limit: 2 })) rows.push(row);',
      "  return rows;",
      "}",
      "// @ts-expect-error limit is a number, not a string",
      'export const wrongLimit = client.orders.list({ limit: "2" });',
      "// @ts-expect-error no such query parameter",
      'export const unknownParam = client.orders.list({ colour: "red" });',
      "",
    ].join("\n"));
    expect(strictTypeErrors(dir, ["caller.ts"])).toEqual([]);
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
    // sdk.ts re-exports the module tree; the models module is what changes.
    const models = (ir: ReturnType<typeof deep>): string => Object.entries(generateSurfaces(ir).files).filter(([path]) => path.startsWith("sdk/models/")).map(([, text]) => text).join("\n");
    const before = models(deep("region_id"));
    const after = models(deep("region"));
    expect(before).toContain("region_id");
    expect(after).toMatch(/\bregion\b/);
    expect(after).not.toContain("region_id");
  });
});
