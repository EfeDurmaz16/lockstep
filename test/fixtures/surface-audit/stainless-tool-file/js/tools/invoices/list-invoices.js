// Synthetic fixture written for Lockstep after the file layout of Stainless generated MCP servers (Apache-2.0). No vendor text.
export const metadata = {
  resource: "invoices",
  operation: "read",
  tags: [],
  httpMethod: "get",
  httpPath: "/v1/invoices",
  operationId: "listInvoices",
};

export const tool = {
  name: "list_invoices",
  description: "List invoices",
  inputSchema: { type: "object", properties: { limit: { type: "integer" } } },
};

export const handler = async (client, args) => {
  return client.invoices.list(args);
};

export default { metadata, tool, handler };
