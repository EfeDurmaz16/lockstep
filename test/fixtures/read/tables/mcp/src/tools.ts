// @ts-nocheck: a table-reader fixture, read as text and never compiled.
// Synthetic. A first-party MCP server's tool table: each tool names the request it sends.
import { z } from "zod";
import { client } from "./client";

export const TOOLS = [
  { name: "list_customers", description: "List customers", inputSchema: { limit: z.number().optional() }, method: "GET", path: "/v1/customers" },
  { name: "get_customer", description: "Get one customer", inputSchema: { id: z.string() }, method: "GET", path: "/v1/customers/{id}" },
  {
    name: "create_customer",
    description: "Create a customer",
    inputSchema: { email: z.string() },
    method: "POST",
    path: "/v1/customers",
  },
  { name: "delete_customer", description: "Delete a customer", inputSchema: { id: z.string() }, method: "DELETE", path: "/v1/customers/:id" },
  { name: "list_invoices", description: "List invoices", inputSchema: {}, method: "get", path: "/v1/invoices?status=open" },
  // A tool that calls the SDK has no verb and path of its own: delegation reads it, not the table.
  { name: "refund_charge", description: "Refund a charge", inputSchema: { id: z.string() }, handler: (args) => client.refunds.create(args) },
];
