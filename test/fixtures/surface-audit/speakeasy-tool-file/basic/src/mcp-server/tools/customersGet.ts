// @ts-nocheck
// Synthetic fixture written for Lockstep after the file layout of Speakeasy generated MCP servers (MIT). No vendor text.
import { customersGet } from "../../funcs/customersGet.js";
import { formatResult, ToolDefinition } from "../tools.js";

const args = { id: IdSchema };

export const tool$customersGet: ToolDefinition<typeof args> = {
  name: "customers-get",
  description: `Get a customer`,
  annotations: { title: "", destructiveHint: false, idempotentHint: true, openWorldHint: false, readOnlyHint: true },
  args,
  tool: async (client, args, ctx) => {
    const result = await customersGet(client, args.id);
    return formatResult(result, ctx);
  },
};
