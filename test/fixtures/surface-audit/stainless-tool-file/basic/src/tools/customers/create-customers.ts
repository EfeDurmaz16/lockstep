// @ts-nocheck
// Synthetic fixture written for Lockstep after the file layout of Stainless generated MCP servers (Apache-2.0). No vendor text.
import { Metadata, asTextContentResult } from "acme-mcp/tools/types";
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import Acme from "acme";

export const metadata: Metadata = {
  resource: "customers",
  operation: "write",
  tags: [],
  httpMethod: "post",
  httpPath: "/v1/customers",
  operationId: "createCustomer",
};

export const tool: Tool = {
  name: "create_customers",
  description: "Create a customer",
  inputSchema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
  annotations: {},
};

export const handler = async (client: Acme, args: Record<string, unknown> | undefined) => {
  const body = args as any;
  return asTextContentResult(await client.customers.create(body));
};

export default { metadata, tool, handler };
