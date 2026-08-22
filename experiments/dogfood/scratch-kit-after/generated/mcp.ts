import { runInNewContext } from "node:vm";
import { GrainGeneratedAPISeedClient } from "./sdk.js";

export const catalog = [
  {
    "resource": "grainResourcesProductcatalogAddtocart",
    "verb": "create",
    "operation": "ProductCatalog_addToCart",
    "operationId": "ProductCatalog.addToCart",
    "method": "POST",
    "path": "/__grain/resources/productcatalog/addtocart",
    "summary": "ProductCatalog addToCart",
    "pathParams": []
  },
  {
    "resource": "grainResourcesProductcatalogList",
    "verb": "list",
    "operation": "ProductCatalog_list",
    "operationId": "ProductCatalog.list",
    "method": "GET",
    "path": "/__grain/resources/productcatalog/list",
    "summary": "ProductCatalog list",
    "pathParams": []
  },
  {
    "resource": "grainResourcesProductcatalogRead",
    "verb": "list",
    "operation": "ProductCatalog_read",
    "operationId": "ProductCatalog.read",
    "method": "GET",
    "path": "/__grain/resources/productcatalog/read",
    "summary": "ProductCatalog read",
    "pathParams": []
  },
  {
    "resource": "grainResourcesProductcatalogSearch",
    "verb": "list",
    "operation": "ProductCatalog_search",
    "operationId": "ProductCatalog.search",
    "method": "GET",
    "path": "/__grain/resources/productcatalog/search",
    "summary": "ProductCatalog search",
    "pathParams": []
  },
  {
    "resource": "grainResourcesCheckoutStart",
    "verb": "create",
    "operation": "Checkout_start",
    "operationId": "Checkout.start",
    "method": "POST",
    "path": "/__grain/resources/checkout/start",
    "summary": "Checkout start",
    "pathParams": []
  }
] as const;

export const spec = catalog;

export const tools = [
  {
    "name": "search",
    "description": "Search the Grain Generated API Seed catalog. Pass a JavaScript async function. The function receives spec: an array of {resource, verb, method, path, summary, pathParams, operationId}. Return only the rows you need. The full catalog never enters the model context.",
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
    "description": "Run JavaScript against the generated GrainGeneratedAPISeedClient. Pass an async function. The sandbox has client, spec, Client, and options. Call client[resource][verb] using the catalog verb, not the operationId. Compose calls, paginate, and return only the data the user asked for. Token is LOCKSTEP_TOKEN. For a different token or no token, construct new Client({ baseUrl: options.baseUrl, token }).",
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
    baseUrl: process.env.LOCKSTEP_BASE_URL ?? "http://127.0.0.1",
    token: process.env.LOCKSTEP_TOKEN,
  };
  const client = new GrainGeneratedAPISeedClient(options);
  return runAgentCode(code, { client, spec: catalog, Client: GrainGeneratedAPISeedClient, GrainGeneratedAPISeedClient, options });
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
