import { runInNewContext } from "node:vm";
import { HarborClient } from "./sdk.js";

export const catalog = [
  {
    "resource": "customers",
    "verb": "list",
    "operation": "listCustomers",
    "operationId": "listCustomers",
    "method": "GET",
    "path": "/v1/customers",
    "summary": "List customers",
    "pathParams": []
  },
  {
    "resource": "customers",
    "verb": "create",
    "operation": "createCustomer",
    "operationId": "createCustomer",
    "method": "POST",
    "path": "/v1/customers",
    "summary": "Create a customer",
    "pathParams": []
  },
  {
    "resource": "customers",
    "verb": "get",
    "operation": "getCustomer",
    "operationId": "getCustomer",
    "method": "GET",
    "path": "/v1/customers/{id}",
    "summary": "Fetch a customer",
    "pathParams": [
      "id"
    ]
  },
  {
    "resource": "customers",
    "verb": "update",
    "operation": "updateCustomer",
    "operationId": "updateCustomer",
    "method": "PATCH",
    "path": "/v1/customers/{id}",
    "summary": "Update a customer",
    "pathParams": [
      "id"
    ]
  },
  {
    "resource": "health",
    "verb": "get",
    "operation": "getHealth",
    "operationId": "getHealth",
    "method": "GET",
    "path": "/v1/health",
    "summary": "Liveness",
    "pathParams": []
  },
  {
    "resource": "orders",
    "verb": "list",
    "operation": "listOrders",
    "operationId": "listOrders",
    "method": "GET",
    "path": "/v1/orders",
    "summary": "List orders",
    "pathParams": []
  },
  {
    "resource": "orders",
    "verb": "create",
    "operation": "createOrder",
    "operationId": "createOrder",
    "method": "POST",
    "path": "/v1/orders",
    "summary": "Create an order",
    "pathParams": []
  },
  {
    "resource": "orders",
    "verb": "get",
    "operation": "getOrder",
    "operationId": "getOrder",
    "method": "GET",
    "path": "/v1/orders/{id}",
    "summary": "Fetch an order",
    "pathParams": [
      "id"
    ]
  },
  {
    "resource": "ordersItems",
    "verb": "list",
    "operation": "listOrderItems",
    "operationId": "listOrderItems",
    "method": "GET",
    "path": "/v1/orders/{id}/items",
    "summary": "List line items",
    "pathParams": [
      "id"
    ]
  },
  {
    "resource": "orders",
    "verb": "items",
    "operation": "addOrderItem",
    "operationId": "addOrderItem",
    "method": "POST",
    "path": "/v1/orders/{id}/items",
    "summary": "Add a line item",
    "pathParams": [
      "id"
    ]
  },
  {
    "resource": "shipments",
    "verb": "create",
    "operation": "createShipment",
    "operationId": "createShipment",
    "method": "POST",
    "path": "/v1/shipments",
    "summary": "Create a shipment",
    "pathParams": []
  },
  {
    "resource": "shipments",
    "verb": "get",
    "operation": "getShipment",
    "operationId": "getShipment",
    "method": "GET",
    "path": "/v1/shipments/{id}",
    "summary": "Fetch a shipment",
    "pathParams": [
      "id"
    ]
  }
] as const;

export const spec = catalog;

export const tools = [
  {
    "name": "search",
    "description": "Search the Harbor catalog. Pass a JavaScript async function. The function receives spec: an array of {resource, verb, method, path, summary, pathParams, operationId}. Return only the rows you need. The full catalog never enters the model context.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "code": {
          "type": "string",
          "description": "JavaScript async arrow function. Example: async () => spec.filter((op) => op.path.includes('/customers'))"
        }
      },
      "required": [
        "code"
      ]
    }
  },
  {
    "name": "execute",
    "description": "Run JavaScript against the generated HarborClient. Pass an async function. The sandbox has client, spec, Client, and options. Call client[resource][verb] using the catalog verb, not the operationId. Compose calls, paginate, and return only the data the user asked for. Token is LOCKSTEP_TOKEN. For a different token or no token, construct new Client({ baseUrl: options.baseUrl, token }).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "code": {
          "type": "string",
          "description": "JavaScript async arrow function. Example: async () => client.customers.list()"
        }
      },
      "required": [
        "code"
      ]
    }
  }
] as const;

export function listTools() {
  return tools;
}

function runAgentCode(code: string, sandbox: Record<string, unknown>): Promise<unknown> {
  const trimmed = code.trim();
  const source = trimmed.startsWith("async") || trimmed.startsWith("(") ? `(${trimmed})` : `(async () => { ${trimmed}\n })`;
  const fn = runInNewContext(source, sandbox, { timeout: 4000 });
  if (typeof fn !== "function") throw new Error("code must be a function");
  return Promise.resolve(fn());
}

export async function search(code: string): Promise<unknown> {
  return runAgentCode(code, { spec: catalog });
}

export async function execute(code: string): Promise<unknown> {
  const options = {
    baseUrl: process.env.LOCKSTEP_BASE_URL ?? "http://127.0.0.1:8788",
    token: process.env.LOCKSTEP_TOKEN,
  };
  const client = new HarborClient(options);
  return runAgentCode(code, { client, spec: catalog, Client: HarborClient, HarborClient, options });
}

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export async function callTool(name: string, args: { code?: string }): Promise<ToolResult> {
  if (name !== "search" && name !== "execute") {
    throw new Error(`unknown tool: ${name}`);
  }
  if (typeof args?.code !== "string" || !args.code.trim()) {
    throw new Error("code is required");
  }
  try {
    const value = name === "search" ? await search(args.code) : await execute(args.code);
    return { content: [{ type: "text", text: JSON.stringify(value) }] };
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : undefined;
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text", text: JSON.stringify({ message, status }) }], isError: true };
  }
}
