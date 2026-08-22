import { runInNewContext } from "node:vm";
import { PolarSliceClient } from "./sdk.js";

export const catalog = [
  {
    "resource": "checkouts",
    "verb": "list",
    "operation": "checkouts_list",
    "operationId": "checkouts:list",
    "method": "GET",
    "path": "/v1/checkouts/",
    "summary": "checkouts list",
    "pathParams": []
  },
  {
    "resource": "checkouts",
    "verb": "create",
    "operation": "checkouts_create",
    "operationId": "checkouts:create",
    "method": "POST",
    "path": "/v1/checkouts/",
    "summary": "checkouts create",
    "pathParams": []
  },
  {
    "resource": "customers",
    "verb": "list",
    "operation": "customers_list",
    "operationId": "customers:list",
    "method": "GET",
    "path": "/v1/customers/",
    "summary": "customers list",
    "pathParams": []
  },
  {
    "resource": "customers",
    "verb": "create",
    "operation": "customers_create",
    "operationId": "customers:create",
    "method": "POST",
    "path": "/v1/customers/",
    "summary": "customers create",
    "pathParams": []
  },
  {
    "resource": "customers",
    "verb": "get",
    "operation": "customers_get",
    "operationId": "customers:get",
    "method": "GET",
    "path": "/v1/customers/{id}",
    "summary": "customers get",
    "pathParams": [
      "id"
    ]
  },
  {
    "resource": "customers",
    "verb": "update",
    "operation": "customers_update",
    "operationId": "customers:update",
    "method": "PATCH",
    "path": "/v1/customers/{id}",
    "summary": "customers update",
    "pathParams": [
      "id"
    ]
  },
  {
    "resource": "customers",
    "verb": "delete",
    "operation": "customers_delete",
    "operationId": "customers:delete",
    "method": "DELETE",
    "path": "/v1/customers/{id}",
    "summary": "customers delete",
    "pathParams": [
      "id"
    ]
  },
  {
    "resource": "health",
    "verb": "get",
    "operation": "health",
    "operationId": "health",
    "method": "GET",
    "path": "/v1/health",
    "summary": "health get",
    "pathParams": []
  },
  {
    "resource": "orders",
    "verb": "list",
    "operation": "orders_list",
    "operationId": "orders:list",
    "method": "GET",
    "path": "/v1/orders/",
    "summary": "orders list",
    "pathParams": []
  },
  {
    "resource": "orders",
    "verb": "get",
    "operation": "orders_get",
    "operationId": "orders:get",
    "method": "GET",
    "path": "/v1/orders/{id}",
    "summary": "orders get",
    "pathParams": [
      "id"
    ]
  },
  {
    "resource": "products",
    "verb": "list",
    "operation": "products_list",
    "operationId": "products:list",
    "method": "GET",
    "path": "/v1/products/",
    "summary": "products list",
    "pathParams": []
  },
  {
    "resource": "products",
    "verb": "create",
    "operation": "products_create",
    "operationId": "products:create",
    "method": "POST",
    "path": "/v1/products/",
    "summary": "products create",
    "pathParams": []
  },
  {
    "resource": "products",
    "verb": "get",
    "operation": "products_get",
    "operationId": "products:get",
    "method": "GET",
    "path": "/v1/products/{id}",
    "summary": "products get",
    "pathParams": [
      "id"
    ]
  }
] as const;

export const spec = catalog;

export const tools = [
  {
    "name": "search",
    "description": "Search the Polar Slice catalog. Pass a JavaScript async function. The function receives spec: an array of {resource, verb, method, path, summary, pathParams, operationId}. Return only the rows you need. The full catalog never enters the model context.",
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
    "description": "Run JavaScript against the generated PolarSliceClient. Pass an async function. The sandbox has client, spec, Client, and options. Call client[resource][verb] using the catalog verb, not the operationId. Compose calls, paginate, and return only the data the user asked for. Token is LOCKSTEP_TOKEN. For a different token or no token, construct new Client({ baseUrl: options.baseUrl, token }).",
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
    baseUrl: process.env.LOCKSTEP_BASE_URL ?? "https://sandbox-api.polar.sh",
    token: process.env.LOCKSTEP_TOKEN,
  };
  const client = new PolarSliceClient(options);
  return runAgentCode(code, { client, spec: catalog, Client: PolarSliceClient, PolarSliceClient, options });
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
