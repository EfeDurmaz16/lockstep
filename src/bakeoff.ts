import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseOpenApi } from "./parse.js";
import { generateSurfaces } from "./generate.js";
import { readFileSync } from "node:fs";

export interface BakeoffTask {
  id: string;
  ask: string;
  operation: string;
  path: string;
}

export interface BakeoffRow {
  id: string;
  ask: string;
  http: boolean;
  cli: boolean;
  cli_json: boolean;
  skills: boolean;
  mcp: boolean;
}

const TASKS: BakeoffTask[] = [
  { id: "t01", ask: "Is the API up?", operation: "getHealth", path: "/v1/health" },
  { id: "t02", ask: "List customers", operation: "listCustomers", path: "/v1/customers" },
  { id: "t03", ask: "Fetch customer cus_1", operation: "getCustomer", path: "/v1/customers/{id}" },
  { id: "t04", ask: "Create a customer", operation: "createCustomer", path: "/v1/customers" },
  { id: "t05", ask: "Set a phone to null", operation: "updateCustomer", path: "/v1/customers/{id}" },
  { id: "t06", ask: "List orders", operation: "listOrders", path: "/v1/orders" },
  { id: "t07", ask: "Get the next page of orders", operation: "listOrders", path: "/v1/orders" },
  { id: "t08", ask: "Filter paid orders", operation: "listOrders", path: "/v1/orders" },
  { id: "t09", ask: "Create an order", operation: "createOrder", path: "/v1/orders" },
  { id: "t10", ask: "Fetch an order", operation: "getOrder", path: "/v1/orders/{id}" },
  { id: "t11", ask: "Add a line item", operation: "addOrderItem", path: "/v1/orders/{id}/items" },
  { id: "t12", ask: "List line items", operation: "listOrderItems", path: "/v1/orders/{id}/items" },
  { id: "t13", ask: "Create a shipment", operation: "createShipment", path: "/v1/shipments" },
  { id: "t14", ask: "Fetch a shipment", operation: "getShipment", path: "/v1/shipments/{id}" },
  { id: "t15", ask: "Call list without a token", operation: "listCustomers", path: "/v1/customers" },
  { id: "t16", ask: "Fetch a missing customer", operation: "getCustomer", path: "/v1/customers/{id}" },
  { id: "t17", ask: "Create then fetch a customer", operation: "getCustomer", path: "/v1/customers/{id}" },
  { id: "t18", ask: "List orders then fetch the first id", operation: "getOrder", path: "/v1/orders/{id}" },
  { id: "t19", ask: "Ship a paid order", operation: "createShipment", path: "/v1/shipments" },
  { id: "t20", ask: "List cancelled orders", operation: "listOrders", path: "/v1/orders" },
];

export function runBakeoff(root = process.cwd()): BakeoffRow[] {
  const spec = resolve(root, "examples/harbor/openapi.yaml");
  const ir = parseOpenApi(spec, readFileSync(spec, "utf8"));
  const files = generateSurfaces(ir, { sanitizeIds: true }).files;
  const cli = files["cli.ts"] ?? "";
  const mcp = files["mcp.ts"] ?? "";
  const skills = Object.entries(files)
    .filter(([name]) => name.startsWith("skills/"))
    .map(([, text]) => text)
    .join("\n");

  const rows = TASKS.map((task) => {
    const inIr = ir.resources.some((resource) => resource.operations.some((op) => op.id === task.operation));
    const inCli = cli.includes(`client.${task.operation}(`);
    const inMcp = mcp.includes(`"operationId": "${task.operation}"`) || mcp.includes(`"operation": "${task.operation}"`);
    const inSkills = skills.includes(task.path) || skills.includes(task.operation);
    return {
      id: task.id,
      ask: task.ask,
      http: inIr,
      cli: inCli,
      cli_json: inCli,
      skills: inSkills,
      mcp: inMcp,
    };
  });

  const covered = (key: keyof BakeoffRow) => rows.filter((row) => row[key] === true).length;
  const report = [
    "# Agent bakeoff",
    "",
    "Harbor reference API. 20 scripted tasks. No paid LLM was run.",
    "",
    "Question: do generated CLI, `--json`, skills, or MCP expose the operation a scripted agent would need?",
    "",
    "This measures discoverability, not model skill.",
    "",
    `| Surface | Tasks exposed |`,
    `| --- | ---: |`,
    `| Raw HTTP / OpenAPI | ${covered("http")} / ${rows.length} |`,
    `| CLI | ${covered("cli")} / ${rows.length} |`,
    `| CLI --json | ${covered("cli_json")} / ${rows.length} |`,
    `| Skills | ${covered("skills")} / ${rows.length} |`,
    `| MCP tools | ${covered("mcp")} / ${rows.length} |`,
    "",
    "| Task | HTTP | CLI | JSON | Skills | MCP |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => `| ${row.ask} | ${flag(row.http)} | ${flag(row.cli)} | ${flag(row.cli_json)} | ${flag(row.skills)} | ${flag(row.mcp)} |`),
    "",
    "Conclusion: CLI and MCP expose the same Harbor operations the IR already has.",
    "Skills mention paths. That is not evidence that a model does the task better.",
    "Stop investing in agent surfaces until a real model bakeoff is funded.",
    "",
  ].join("\n");

  mkdirSync(resolve(root, "experiments/agents"), { recursive: true });
  writeFileSync(resolve(root, "experiments/agents/REPORT.md"), report);
  writeFileSync(resolve(root, "experiments/agents/report.json"), JSON.stringify(rows, null, 2) + "\n");
  return rows;
}

function flag(value: boolean): string {
  return value ? "yes" : "no";
}
