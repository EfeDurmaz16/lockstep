// @ts-nocheck
// Synthetic fixture written for Lockstep after the tool descriptor layout of netlify/netlify-mcp (MIT). No vendor text.
import { z } from "zod";

export const siteTools = [
  {
    domain: "site",
    operation: "rename-site",
    description: "Rename a site",
    inputSchema: z.object({ siteId: z.string(), name: z.string() }),
    toolAnnotations: { readOnlyHint: false, idempotentHint: true },
    cb: async ({ siteId, name }) => {
      await fetch(`https://api.hosting.example.test/api/v1/sites/${siteId}`, { method: "PUT", body: JSON.stringify({ name }) });
      return "ok";
    },
  },
  {
    domain: "site",
    operation: "explain-site",
    inputSchema: z.object({}),
    cb: async () => "A site is a deployed project.",
  },
];
