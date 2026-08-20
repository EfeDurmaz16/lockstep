import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { parseOpenApi } from "./parse.js";
import { generateSurfaces } from "./generate.js";
import { writeGenerated } from "./write.js";
import { startHarborServer } from "../examples/harbor/server.js";
import { packageRoot } from "./project.js";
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
  tools: string[];
  completed: number;
  tasks: number;
  rate: string;
  rows: McpSessionRow[];
}

const TASKS: { id: string; ask: string; search: string; execute: string; check: (value: unknown) => string | undefined }[] = [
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
    execute: `async () => client.orders.listOrders()`,
    check: (value) => (value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data) ? undefined : "expected order page"),
  },
  {
    id: "t07",
    ask: "Get the next page of orders",
    search: `async () => spec.filter((op) => op.operationId === "listOrders" && (op.pathParams ?? []).length === 0)`,
    execute: `async () => {
      const first = await client.orders.listOrders({ limit: 1 });
      return client.orders.listOrders({ limit: 1, cursor: first.next_cursor });
    }`,
    check: (value) => (value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data) ? undefined : "next page failed"),
  },
  {
    id: "t08",
    ask: "Filter paid orders",
    search: `async () => spec.filter((op) => op.operationId === "listOrders")`,
    execute: `async () => client.orders.listOrders({ status: "paid" })`,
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
    execute: `async () => client.orders.createOrder({ customer_id: "cus_1" })`,
    check: (value) => (value && typeof value === "object" && typeof (value as { id?: string }).id === "string" ? undefined : "create order failed"),
  },
  {
    id: "t10",
    ask: "Fetch an order",
    search: `async () => spec.filter((op) => op.operationId === "getOrder")`,
    execute: `async () => {
      const page = await client.orders.listOrders({ limit: 1 });
      return client.orders.get(page.data[0].id);
    }`,
    check: (value) => (value && typeof value === "object" && typeof (value as { id?: string }).id === "string" ? undefined : "fetch order failed"),
  },
  {
    id: "t11",
    ask: "Add a line item",
    search: `async () => spec.filter((op) => op.operationId === "addOrderItem")`,
    execute: `async () => {
      const page = await client.orders.listOrders({ limit: 1 });
      return client.orders.addOrderItem(page.data[0].id, { sku: "SKU-1", quantity: 2 });
    }`,
    check: (value) => (value && typeof value === "object" && (value as { sku?: string }).sku === "SKU-1" ? undefined : "add item failed"),
  },
  {
    id: "t12",
    ask: "List line items",
    search: `async () => spec.filter((op) => op.operationId === "listOrderItems")`,
    execute: `async () => {
      const page = await client.orders.listOrders({ limit: 1 });
      return client.orders.listOrderItems(page.data[0].id);
    }`,
    check: (value) => (Array.isArray(value) ? undefined : "expected item list"),
  },
  {
    id: "t13",
    ask: "Create a shipment",
    search: `async () => spec.filter((op) => op.operationId === "createShipment")`,
    execute: `async () => {
      const page = await client.orders.listOrders({ status: "paid", limit: 1 });
      return client.shipments.create({ order_id: page.data[0].id, carrier: "usps" });
    }`,
    check: (value) => (value && typeof value === "object" && (value as { carrier?: string }).carrier === "usps" ? undefined : "create shipment failed"),
  },
  {
    id: "t14",
    ask: "Fetch a shipment",
    search: `async () => spec.filter((op) => op.operationId === "getShipment")`,
    execute: `async () => {
      const page = await client.orders.listOrders({ status: "paid", limit: 1 });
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
        return { status: error && typeof error === "object" && "status" in error ? error.status : 0 };
      }
    }`,
    check: (value) => (value && typeof value === "object" && (value as { status?: number }).status === 401 ? undefined : "expected 401 without token"),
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
    search: `async () => spec.filter((op) => op.resource === "orders" && (op.verb === "listOrders" || op.verb === "get"))`,
    execute: `async () => {
      const page = await client.orders.listOrders({ limit: 1 });
      return client.orders.get(page.data[0].id);
    }`,
    check: (value) => (value && typeof value === "object" && typeof (value as { id?: string }).id === "string" ? undefined : "list-then-get failed"),
  },
  {
    id: "t19",
    ask: "Ship a paid order",
    search: `async () => spec.filter((op) => op.operationId === "createShipment" || op.operationId === "listOrders")`,
    execute: `async () => {
      const order = await client.orders.createOrder({ customer_id: "cus_1", status: "paid" });
      return client.shipments.create({ order_id: order.id, carrier: "ups" });
    }`,
    check: (value) => (value && typeof value === "object" && (value as { carrier?: string }).carrier === "ups" ? undefined : "ship paid failed"),
  },
  {
    id: "t20",
    ask: "List cancelled orders",
    search: `async () => spec.filter((op) => op.operationId === "listOrders")`,
    execute: `async () => client.orders.listOrders({ status: "cancelled" })`,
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

export async function runMcpBakeoff(opts?: { root?: string; out?: string; keepServer?: boolean }): Promise<McpSessionReport> {
  const root = opts?.root ?? packageRoot();
  const specPath = resolve(root, "examples/harbor/openapi.yaml");
  const ir = parseOpenApi(specPath, readFileSync(specPath, "utf8"));
  const files = generateSurfaces(ir, { sanitizeIds: true }).files;
  const dir = resolve(opts?.out ?? join(tmpdir(), `lockstep-mcp-${Date.now()}`));
  writeGenerated(dir, { "sdk.ts": files["sdk.ts"] ?? "", "mcp.ts": files["mcp.ts"] ?? "" });
  transpileGenerated(dir);
  const mcp = (await import(pathToFileURL(join(dir, "mcp.js")).href)) as McpModule;
  const server = await startHarborServer(0);
  const previousUrl = process.env.LOCKSTEP_BASE_URL;
  const previousToken = process.env.LOCKSTEP_TOKEN;
  process.env.LOCKSTEP_BASE_URL = server.url;
  process.env.LOCKSTEP_TOKEN = server.token;
  const rows: McpSessionRow[] = [];
  try {
    for (const task of TASKS) {
      try {
        const found = await mcp.search(task.search);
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
    if (previousUrl === undefined) delete process.env.LOCKSTEP_BASE_URL;
    else process.env.LOCKSTEP_BASE_URL = previousUrl;
    if (previousToken === undefined) delete process.env.LOCKSTEP_TOKEN;
    else process.env.LOCKSTEP_TOKEN = previousToken;
    if (!opts?.keepServer) await server.close();
  }
  const completed = rows.filter((row) => row.ok).length;
  const report: McpSessionReport = {
    date: new Date().toLocaleDateString("en-CA"),
    tools: mcp.tools.map((tool) => tool.name),
    completed,
    tasks: rows.length,
    rate: `${completed}/${rows.length}`,
    rows,
  };
  const outDir = resolve(root, "experiments/agents");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "mcp-session.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(outDir, "mcp-session.md"), formatMcpSession(report));
  return report;
}

export function formatMcpSession(report: McpSessionReport): string {
  return [
    "# Harbor code-mode MCP session",
    "",
    `Date ${report.date}. Agent used only generated \`search\` and \`execute\`. Tools: ${report.tools.join(", ")}.`,
    "",
    `Completion ${report.rate}.`,
    "",
    "| Task | Ask | Result |",
    "| --- | --- | --- |",
    ...report.rows.map((row) => `| ${row.id} | ${row.ask} | ${row.ok ? "ok" : row.detail} |`),
    "",
    "Fixes from the transcript: execute sandbox exposes `Client` and `options` so a no-token list is possible. Catalog verbs on orders are `listOrders` / `createOrder`, not `list` / `create`. Shipping a paid order mutates it to shipped, so create a fresh paid order first.",
    "",
    "Tool count unchanged: search + execute.",
    "",
  ].join("\n");
}
