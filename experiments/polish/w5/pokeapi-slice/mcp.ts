import { runInNewContext } from "node:vm";
import { PokeAPIClient } from "./sdk.js";

export const catalog = [
  {
    "resource": "pokemon",
    "verb": "list",
    "operation": "listPokemon",
    "operationId": "listPokemon",
    "method": "GET",
    "path": "/pokemon",
    "summary": "pokemon list",
    "pathParams": []
  },
  {
    "resource": "pokemon",
    "verb": "get",
    "operation": "getPokemon",
    "operationId": "getPokemon",
    "method": "GET",
    "path": "/pokemon/{id}",
    "summary": "pokemon get",
    "pathParams": [
      "id"
    ]
  }
] as const;

export const spec = catalog;

export const tools = [
  {
    "name": "search",
    "description": "Search the PokeAPI catalog. Pass a JavaScript async function. The function receives spec: an array of {resource, verb, method, path, summary, pathParams, operationId}. Return only the rows you need. The full catalog never enters the model context.",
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
    "description": "Run JavaScript against the generated PokeAPIClient. Pass an async function. The sandbox has client, spec, Client, and options. Call client[resource][verb] using the catalog verb, not the operationId. Compose calls, paginate, and return only the data the user asked for. Token is LOCKSTEP_TOKEN. For a different token or no token, construct new Client({ baseUrl: options.baseUrl, token }).",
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
    baseUrl: process.env.LOCKSTEP_BASE_URL ?? "https://pokeapi.co/api/v2",
    token: process.env.LOCKSTEP_TOKEN,
  };
  const client = new PokeAPIClient(options);
  return runAgentCode(code, { client, spec: catalog, Client: PokeAPIClient, PokeAPIClient, options });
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
