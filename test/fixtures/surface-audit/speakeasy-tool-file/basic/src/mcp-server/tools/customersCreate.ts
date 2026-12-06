// @ts-nocheck
// Synthetic fixture written for Lockstep after the file layout of Speakeasy generated MCP servers (MIT). No vendor text.
import { customersCreate } from "../../funcs/customersCreate.js";
import { formatResult, ToolDefinition } from "../tools.js";

const args = { request: CreateCustomerRequest$inboundSchema };

export const tool$customersCreate: ToolDefinition<typeof args> = {
  name: "customers-create",
  description: `Create a customer`,
  annotations: { title: "", destructiveHint: false, idempotentHint: false, openWorldHint: false, readOnlyHint: false },
  args,
  tool: async (client, args, ctx) => {
    const result = await customersCreate(client, args.request);
    return formatResult(result, ctx);
  },
};
