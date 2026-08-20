import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { withFetchTrace } from "../src/wire.js";

describe("wire intercept", () => {
  it("records method, url, body, and status around fetch", async () => {
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("bind failed");
    const url = `http://127.0.0.1:${address.port}/v1/organizations/?limit=1`;
    try {
      const { value, traces } = await withFetchTrace(async () => {
        const response = await fetch(url, {
          headers: { authorization: "Bearer test-token", accept: "application/json" },
        });
        return response.json() as Promise<{ ok: boolean }>;
      });
      expect(value.ok).toBe(true);
      expect(traces).toHaveLength(1);
      expect(traces[0]?.method).toBe("GET");
      expect(traces[0]?.url).toContain("/v1/organizations/");
      expect(traces[0]?.status).toBe(200);
      expect(traces[0]?.requestHeaders.authorization).toBe("Bearer test-token");
      expect(traces[0]?.responseBody).toMatchObject({ ok: true });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });
});
