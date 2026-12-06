// @ts-nocheck
// Synthetic fixture written for Lockstep after the tool descriptor layout of netlify/netlify-mcp (MIT). No vendor text.
import { z } from "zod";
import { apiGet } from "../api.js";

export const getUserTool = {
  domain: "user",
  operation: "get-user",
  description: "Get the signed-in user",
  inputSchema: z.object({}),
  toolAnnotations: { readOnlyHint: true },
  cb: async () => JSON.stringify(await apiGet("/api/v1/user")),
};
