import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { parseOpenApi, generateSurfaces } from "./compat.js";
import { writeGenerated } from "../../src/write.js";
import { startHarborServer } from "../../examples/harbor/server.js";
import { startReferenceServer } from "../../src/serve.js";
import { packageRoot } from "../../src/project.js";
import { kitEnvNames } from "../../src/client/identity.js";
import { readFileSync } from "node:fs";

export interface McpSessionRow {
  id: string;
  ask: string;
  search: string;
  execute: string;
  ok: boolean;
  detail: string;
}

export interface McpSessionReport {
  date: string;
  spec: string;
  tools: string[];
  completed: number;
  tasks: number;
  rate: string;
  rows: McpSessionRow[];
}

type BakeoffTask = {
  id: string;
  ask: string;
  search: string;
  execute: string;
  emptySearch?: boolean;
  check: (value: unknown) => string | undefined;
};

const TASKS: BakeoffTask[] = [
  {
    id: "t01",
    ask: "Is the API up?",
    search: `async () => spec.filter((op) => op.operationId === "getHealth")`,
    execute: `async () => client.health.get()`,
    check: (value) => (value && typeof value === "object" && "ok" in value && (value as { ok: unknown }).ok === true ? undefined : "health not ok"),
  },
  {
    id: "t02",
    ask: "List customers",
    search: `async () => spec.filter((op) => op.operationId === "listCustomers")`,
    execute: `async () => client.customers.list()`,
    check: (value) => (Array.isArray(value) && value.length >= 1 ? undefined : "expected a customer list"),
  },
  {
    id: "t03",
    ask: "Fetch customer cus_1",
    search: `async () => spec.filter((op) => op.operationId === "getCustomer")`,
    execute: `async () => client.customers.get("cus_1")`,
    check: (value) => (value && typeof value === "object" && (value as { id?: string }).id === "cus_1" ? undefined : "missing cus_1"),
  },
  {
    id: "t04",
    ask: "Create a customer",
    search: `async () => spec.filter((op) => op.operationId === "createCustomer")`,
    execute: `async () => client.customers.create({ email: "eve@example.com", name: "Eve" })`,
    check: (value) => (value && typeof value === "object" && (value as { email?: string }).email === "eve@example.com" ? undefined : "create failed"),
  },
  {
    id: "t05",
    ask: "Set a phone to null",
    search: `async () => spec.filter((op) => op.operationId === "updateCustomer")`,
    execute: `async () => client.customers.update("cus_1", { email: "ada@example.com", name: "Ada", phone: null })`,
    check: (value) => (value && typeof value === "object" && (value as { phone?: unknown }).phone == null ? undefined : "phone not null"),
  },
  {
    id: "t06",
    ask: "List orders",
    search: `async () => spec.filter((op) => op.operationId === "listOrders")`,
    execute: `async () => client.orders.list()`,
    check: (value) => (value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data) ? undefined : "expected order page"),
  },
  {
    id: "t07",
    ask: "Get the next page of orders",
    search: `async () => spec.filter((op) => op.operationId === "listOrders" && (op.pathParams ?? []).length === 0)`,
    execute: `async () => {
      const first = await client.orders.list({ limit: 1 });
      return client.orders.list({ limit: 1, cursor: first.next_cursor });
    }`,
    check: (value) => (value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data) ? undefined : "next page failed"),
  },
  {
    id: "t08",
    ask: "Filter paid orders",
    search: `async () => spec.filter((op) => op.operationId === "listOrders")`,
    execute: `async () => client.orders.list({ status: "paid" })`,
    check: (value) => {
      const data = value && typeof value === "object" ? (value as { data?: { status?: string }[] }).data : undefined;
      if (!Array.isArray(data) || data.length === 0) return "no paid orders";
      return data.every((row) => row.status === "paid") ? undefined : "non-paid row leaked";
    },
  },
  {
    id: "t09",
    ask: "Create an order",
    search: `async () => spec.filter((op) => op.operationId === "createOrder")`,
    execute: `async () => client.orders.create({ customer_id: "cus_1" })`,
    check: (value) => (value && typeof value === "object" && typeof (value as { id?: string }).id === "string" ? undefined : "create order failed"),
  },
  {
    id: "t10",
    ask: "Fetch an order",
    search: `async () => spec.filter((op) => op.operationId === "getOrder")`,
    execute: `async () => {
      const page = await client.orders.list({ limit: 1 });
      return client.orders.get(page.data[0].id);
    }`,
    check: (value) => (value && typeof value === "object" && typeof (value as { id?: string }).id === "string" ? undefined : "fetch order failed"),
  },
  {
    id: "t11",
    ask: "Add a line item",
    search: `async () => spec.filter((op) => op.operationId === "addOrderItem")`,
    execute: `async () => {
      const page = await client.orders.list({ limit: 1 });
      return client.orders.addItem(page.data[0].id, { sku: "SKU-1", quantity: 2 });
    }`,
    check: (value) => (value && typeof value === "object" && (value as { sku?: string }).sku === "SKU-1" ? undefined : "add item failed"),
  },
  {
    id: "t12",
    ask: "List line items",
    search: `async () => spec.filter((op) => op.operationId === "listOrderItems")`,
    execute: `async () => {
      const page = await client.orders.list({ limit: 1 });
      return client.orders.listItems(page.data[0].id);
    }`,
    check: (value) => (Array.isArray(value) ? undefined : "expected item list"),
  },
  {
    id: "t13",
    ask: "Create a shipment",
    search: `async () => spec.filter((op) => op.operationId === "createShipment")`,
    execute: `async () => {
      const page = await client.orders.list({ status: "paid", limit: 1 });
      return client.shipments.create({ order_id: page.data[0].id, carrier: "usps" });
    }`,
    check: (value) => (value && typeof value === "object" && (value as { carrier?: string }).carrier === "usps" ? undefined : "create shipment failed"),
  },
  {
    id: "t14",
    ask: "Fetch a shipment",
    search: `async () => spec.filter((op) => op.operationId === "getShipment")`,
    execute: `async () => {
      const page = await client.orders.list({ status: "paid", limit: 1 });
      const created = await client.shipments.create({ order_id: page.data[0].id, carrier: "dhl" });
      return client.shipments.get(created.id);
    }`,
    check: (value) => (value && typeof value === "object" && typeof (value as { id?: string }).id === "string" ? undefined : "fetch shipment failed"),
  },
  {
    id: "t15",
    ask: "Call list without a token",
    search: `async () => spec.filter((op) => op.operationId === "listCustomers")`,
    execute: `async () => {
      const guest = new Client({ baseUrl: options.baseUrl });
      try {
        return await guest.customers.list();
      } catch (error) {
        return {
          name: error && typeof error === "object" && "name" in error ? error.name : "",
          status: error && typeof error === "object" && "status" in error ? error.status : -1,
        };
      }
    }`,
    check: (value) => {
      const error = value as { name?: string; status?: number } | undefined;
      return error?.name === "AuthProviderError" && error.status === 0
        ? undefined
        : "expected fail-closed auth before network";
    },
  },
  {
    id: "t16",
    ask: "Fetch a missing customer",
    search: `async () => spec.filter((op) => op.operationId === "getCustomer")`,
    execute: `async () => {
      try {
        return await client.customers.get("cus_missing");
      } catch (error) {
        return { status: error && typeof error === "object" && "status" in error ? error.status : 0 };
      }
    }`,
    check: (value) => (value && typeof value === "object" && (value as { status?: number }).status === 404 ? undefined : "expected 404"),
  },
  {
    id: "t17",
    ask: "Create then fetch a customer",
    search: `async () => spec.filter((op) => op.resource === "customers" && (op.verb === "create" || op.verb === "get"))`,
    execute: `async () => {
      const created = await client.customers.create({ email: "grace@example.com", name: "Grace" });
      return client.customers.get(created.id);
    }`,
    check: (value) => (value && typeof value === "object" && (value as { email?: string }).email === "grace@example.com" ? undefined : "roundtrip failed"),
  },
  {
    id: "t18",
    ask: "List orders then fetch the first id",
      search: `async () => spec.filter((op) => op.resource === "orders" && (op.verb === "list" || op.verb === "get"))`,
    execute: `async () => {
      const page = await client.orders.list({ limit: 1 });
      return client.orders.get(page.data[0].id);
    }`,
    check: (value) => (value && typeof value === "object" && typeof (value as { id?: string }).id === "string" ? undefined : "list-then-get failed"),
  },
  {
    id: "t19",
    ask: "Ship a paid order",
    search: `async () => spec.filter((op) => op.operationId === "createShipment" || op.operationId === "listOrders")`,
    execute: `async () => {
      const order = await client.orders.create({ customer_id: "cus_1", status: "paid" });
      return client.shipments.create({ order_id: order.id, carrier: "ups" });
    }`,
    check: (value) => (value && typeof value === "object" && (value as { carrier?: string }).carrier === "ups" ? undefined : "ship paid failed"),
  },
  {
    id: "t20",
    ask: "List cancelled orders",
    search: `async () => spec.filter((op) => op.operationId === "listOrders")`,
    execute: `async () => client.orders.list({ status: "cancelled" })`,
    check: (value) => {
      const data = value && typeof value === "object" ? (value as { data?: { status?: string }[] }).data : undefined;
      if (!Array.isArray(data) || data.length === 0) return "no cancelled orders";
      return data.every((row) => row.status === "cancelled") ? undefined : "non-cancelled row leaked";
    },
  },
];

interface McpModule {
  tools: { name: string }[];
  search: (code: string) => Promise<unknown>;
  execute: (code: string) => Promise<unknown>;
}

function transpileGenerated(dir: string): void {
  for (const name of ["sdk.ts", "mcp.ts"]) {
    const source = readFileSync(join(dir, name), "utf8");
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: name,
    }).outputText;
    writeFileSync(join(dir, name.replace(".ts", ".js")), js);
  }
}

const POLAR_TASKS: BakeoffTask[] = [
  {
    id: "p01",
    ask: "Find the customer list operation",
    search: `async () => spec.filter((op) => op.operationId === "customers:list")`,
    execute: `async () => client.customers.list()`,
    check: (value) => (Array.isArray((value as { items?: unknown[] } | undefined)?.items) ? undefined : "list customers failed"),
  },
  {
    id: "p02",
    ask: "Fetch the first seeded customer",
    search: `async () => spec.filter((op) => op.operationId === "customers:get")`,
    // The first record the server holds: the stand-in seeds its own ids, so the id is read off the list.
    execute: `async () => {
      const first = (await client.customers.list()).items[0];
      return { asked: first.id, got: await client.customers.get(first.id) };
    }`,
    check: (value) => {
      const read = value as { asked?: string; got?: { id?: string } } | undefined;
      return typeof read?.asked === "string" && read.got?.id === read.asked ? undefined : "get customer failed";
    },
  },
  {
    id: "p03",
    ask: "List products",
    search: `async () => spec.filter((op) => op.operationId === "products:list")`,
    execute: `async () => client.products.list()`,
    check: (value) => (Array.isArray((value as { items?: unknown[] } | undefined)?.items) ? undefined : "list products failed"),
  },
  {
    id: "p04",
    ask: "Fetch the first seeded product",
    search: `async () => spec.filter((op) => op.operationId === "products:get")`,
    // The first record the server holds: the stand-in seeds its own ids, so the id is read off the list.
    execute: `async () => {
      const first = (await client.products.list()).items[0];
      return { asked: first.id, got: await client.products.get(first.id) };
    }`,
    check: (value) => {
      const read = value as { asked?: string; got?: { id?: string } } | undefined;
      return typeof read?.asked === "string" && read.got?.id === read.asked ? undefined : "get product failed";
    },
  },
  {
    id: "p05",
    ask: "List orders then fetch the first id",
    search: `async () => spec.filter((op) => op.resource === "orders" && (op.verb === "list" || op.verb === "get"))`,
    execute: `async () => {
      const page = await client.orders.list();
      return client.orders.get(page.items[0].id);
    }`,
    check: (value) => (typeof (value as { id?: string } | undefined)?.id === "string" ? undefined : "list-then-get order failed"),
  },
  {
    id: "p06",
    ask: "Search for a name that is not in the catalog",
    search: `async () => spec.filter((op) => op.operationId === "not_a_real_operation")`,
    execute: `async () => []`,
    emptySearch: true,
    check: () => undefined,
  },
  {
    id: "p07",
    ask: "Call health without inventing a path",
    search: `async () => spec.filter((op) => op.operationId === "health")`,
    execute: `async () => client.health.get()`,
    check: (value) => ((value as { ok?: boolean } | undefined)?.ok === true ? undefined : "health failed"),
  },
  {
    id: "p08",
    ask: "Create a customer then fetch it",
    search: `async () => spec.filter((op) => op.resource === "customers" && (op.verb === "create" || op.verb === "get"))`,
    execute: `async () => {
      const created = await client.customers.create({ email: "ada@example.com" });
      return client.customers.get(created.id);
    }`,
    check: (value) => ((value as { email?: string } | undefined)?.email === "ada@example.com" ? undefined : "create-then-get failed"),
  },
  {
    id: "p09",
    ask: "List checkouts",
    search: `async () => spec.filter((op) => op.operationId === "checkouts:list")`,
    execute: `async () => client.checkouts.list()`,
    check: (value) => (Array.isArray((value as { items?: unknown[] } | undefined)?.items) ? undefined : "list checkouts failed"),
  },
  {
    id: "p10",
    ask: "Fetch the first seeded order",
    search: `async () => spec.filter((op) => op.operationId === "orders:get")`,
    // The first record the server holds: the stand-in seeds its own ids, so the id is read off the list.
    execute: `async () => {
      const first = (await client.orders.list()).items[0];
      return { asked: first.id, got: await client.orders.get(first.id) };
    }`,
    check: (value) => {
      const read = value as { asked?: string; got?: { id?: string } } | undefined;
      return typeof read?.asked === "string" && read.got?.id === read.asked ? undefined : "get order failed";
    },
  },
];

async function runGeneratedSession(opts: {
  root: string;
  specRel: string;
  specId: string;
  tasks: BakeoffTask[];
  startServer: () => Promise<{ url: string; token: string; close: () => Promise<void> }>;
  outJson: string;
  outMd: string;
  title: string;
  notes: string[];
  out?: string;
  keepServer?: boolean;
}): Promise<McpSessionReport> {
  const specPath = resolve(opts.root, opts.specRel);
  const ir = parseOpenApi(specPath, readFileSync(specPath, "utf8"));
  const files = generateSurfaces(ir, { sanitizeIds: true }).files;
  const dir = resolve(opts.out ?? join(tmpdir(), `lockstep-mcp-${Date.now()}`));
  writeGenerated(dir, { "sdk.ts": files["sdk.ts"] ?? "", "mcp.ts": files["mcp.ts"] ?? "" });
  transpileGenerated(dir);
  const mcp = (await import(pathToFileURL(join(dir, "mcp.js")).href)) as McpModule;
  const server = await opts.startServer();
  // The kit reads its own env names (design-pr3 decision 3), not LOCKSTEP_TOKEN or LOCKSTEP_BASE_URL.
  const env = kitEnvNames(ir.name);
  const previousUrl = process.env[env.baseUrlEnv];
  const previousToken = process.env[env.credentialEnv];
  process.env[env.baseUrlEnv] = server.url;
  process.env[env.credentialEnv] = server.token;
  const rows: McpSessionRow[] = [];
  try {
    for (const task of opts.tasks) {
      try {
        const found = await mcp.search(task.search);
        if (task.emptySearch) {
          const ok = Array.isArray(found) && found.length === 0;
          rows.push({
            id: task.id,
            ask: task.ask,
            search: task.search,
            execute: task.execute,
            ok,
            detail: ok ? "ok" : "search invented a row",
          });
          continue;
        }
        if (!Array.isArray(found) || found.length === 0) {
          rows.push({ id: task.id, ask: task.ask, search: task.search, execute: task.execute, ok: false, detail: "search missed" });
          continue;
        }
        const value = await mcp.execute(task.execute);
        const detail = task.check(value);
        rows.push({
          id: task.id,
          ask: task.ask,
          search: task.search,
          execute: task.execute,
          ok: !detail,
          detail: detail ?? "ok",
        });
      } catch (error) {
        rows.push({
          id: task.id,
          ask: task.ask,
          search: task.search,
          execute: task.execute,
          ok: false,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    if (previousUrl === undefined) delete process.env[env.baseUrlEnv];
    else process.env[env.baseUrlEnv] = previousUrl;
    if (previousToken === undefined) delete process.env[env.credentialEnv];
    else process.env[env.credentialEnv] = previousToken;
    if (!opts.keepServer) await server.close();
  }
  const completed = rows.filter((row) => row.ok).length;
  const report: McpSessionReport = {
    date: new Date().toLocaleDateString("en-CA"),
    spec: opts.specId,
    tools: mcp.tools.map((tool) => tool.name),
    completed,
    tasks: rows.length,
    rate: `${completed}/${rows.length}`,
    rows,
  };
  const outDir = resolve(opts.root, "experiments/agents");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, opts.outJson), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(outDir, opts.outMd), formatMcpSession(report, opts.title, opts.notes));
  return report;
}

export async function runMcpBakeoff(opts?: { root?: string; out?: string; keepServer?: boolean }): Promise<McpSessionReport> {
  return runGeneratedSession({
    root: opts?.root ?? packageRoot(),
    specRel: "examples/harbor/openapi.yaml",
    specId: "harbor",
    tasks: TASKS,
    startServer: () => startHarborServer(0),
    outJson: "mcp-session.json",
    outMd: "mcp-session.md",
    title: "Harbor code-mode MCP session",
    notes: [
      "Fixes from the transcript: execute sandbox exposes `Client` and `options`; a new client without credentials fails closed before network. Catalog verbs on orders are `list` / `create`. Shipping a paid order mutates it to shipped, so create a fresh paid order first.",
      "Tool count unchanged: search + execute.",
    ],
    out: opts?.out,
    keepServer: opts?.keepServer,
  });
}

export async function runPolarSliceBakeoff(opts?: { root?: string; out?: string; keepServer?: boolean }): Promise<McpSessionReport> {
  const root = opts?.root ?? packageRoot();
  const specPath = resolve(root, "test/fixtures/polar-slice.yaml");
  const ir = parseOpenApi(specPath, readFileSync(specPath, "utf8"));
  return runGeneratedSession({
    root,
    specRel: "test/fixtures/polar-slice.yaml",
    specId: "polar-slice",
    tasks: POLAR_TASKS,
    startServer: () => startReferenceServer(ir),
    outJson: "polar-slice-session.json",
    outMd: "polar-slice-session.md",
    title: "Polar-slice code-mode MCP session",
    notes: [
      "Second real spec. HTTP is the polar-slice reference server, not Polar sandbox.",
      "Search for a missing operation id returns empty. Tool count unchanged: search + execute.",
    ],
    out: opts?.out,
    keepServer: opts?.keepServer,
  });
}

export function formatMcpSession(report: McpSessionReport, title = "Harbor code-mode MCP session", notes?: string[]): string {
  const extra = notes ?? [
    "Fixes from the transcript: execute sandbox exposes `Client` and `options`; a new client without credentials fails closed before network. Catalog verbs on orders are `list` / `create`. Shipping a paid order mutates it to shipped, so create a fresh paid order first.",
    "Tool count unchanged: search + execute.",
  ];
  return [
    `# ${title}`,
    "",
    `Date ${report.date}. Spec ${report.spec ?? "harbor"}. Agent used only generated \`search\` and \`execute\`. Tools: ${report.tools.join(", ")}.`,
    "",
    `Completion ${report.rate}.`,
    "",
    "| Task | Ask | Result |",
    "| --- | --- | --- |",
    ...report.rows.map((row) => `| ${row.id} | ${row.ask} | ${row.ok ? "ok" : row.detail} |`),
    "",
    ...extra.flatMap((line) => [line, ""]),
  ].join("\n");
}
