// @ts-nocheck
// Synthetic fixture written for Lockstep after the file layout of Stainless generated MCP servers (Apache-2.0). No vendor text.
import { Metadata, asTextContentResult } from "acme-mcp/tools/types";
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import Acme from "acme";

export const metadata: Metadata = {
  resource: "customers",
  operation: "read",
  tags: [],
  httpMethod: "get",
  httpPath: "/v1/customers/{customer_id}",
  operationId: "retrieveCustomer",
};

export const tool: Tool = {
  name: "retrieve_customers",
  description: "Retrieve a customer",
  inputSchema: { type: "object", properties: { customer_id: { type: "string" } }, required: ["customer_id"] },
  annotations: { readOnlyHint: true },
};

export const handler = async (client: Acme, args: Record<string, unknown> | undefined) => {
  const { customer_id } = args as any;
  return asTextContentResult(await client.customers.retrieve(customer_id));
};

export default { metadata, tool, handler };
