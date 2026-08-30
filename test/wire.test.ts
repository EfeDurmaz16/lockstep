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
      }, { secrets: ["test-token"] });
      expect(value.ok).toBe(true);
      expect(traces).toHaveLength(1);
      expect(traces[0]?.method).toBe("GET");
      expect(traces[0]?.url).toContain("/v1/organizations/");
      expect(traces[0]?.status).toBe(200);
      expect(traces[0]?.requestHeaders.authorization).toBe("Bearer <credential>");
      expect(JSON.stringify(traces)).not.toContain("test-token");
      expect(traces[0]?.responseBody).toMatchObject({ ok: true });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it("redacts secret-shaped keys and preserves repeated multipart values and file evidence", async () => {
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (req.url?.startsWith("/binary")) {
          res.writeHead(200, { "content-type": "application/octet-stream" });
          res.end(Buffer.from("binary-response-secret"));
          return;
        }
        res.writeHead(200, {
          "content-type": "application/json",
          "x-api-key": "response-key",
        });
        res.end(JSON.stringify({ nested: { client_secret: "response-body-secret" } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("bind failed");
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const form = new FormData();
      form.append("tag", "a");
      form.append("tag", "b");
      form.append("file", new Blob([new Uint8Array([0, 255, 1])], { type: "application/octet-stream" }), "sample.bin");
      const { traces } = await withFetchTrace(async () => {
        await fetch(`${base}/upload?access_token=query-secret`, {
          method: "POST",
          headers: { "x-api-key": "request-key" },
          body: form,
        });
        await fetch(`${base}/binary`);
      });
      expect(traces[0]?.url).toContain("access_token=%3Ccredential%3Amismatch%3E");
      expect(traces[0]?.requestHeaders["x-api-key"]).toBe("<credential:mismatch>");
      expect(traces[0]?.responseHeaders["x-api-key"]).toBe("<credential:mismatch>");
      expect(traces[0]?.requestBody).toMatchObject({
        tag: ["a", "b"],
        file: {
          filename: "sample.bin",
          contentType: "application/octet-stream",
          bytes: 3,
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      });
      expect(traces[0]?.responseBody).toEqual({ nested: { client_secret: "[REDACTED]" } });
      expect(traces[1]?.responseBody).toMatchObject({
        contentType: "application/octet-stream",
        omitted: "unbuffered",
      });
      expect(JSON.stringify(traces)).not.toMatch(/query-secret|request-key|response-key|response-body-secret/);
      expect(JSON.stringify(traces)).not.toContain("binary-response-secret");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it("redacts secret path parameters and does not buffer an open event stream", async () => {
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ path: req.url })}\n\n`);
      setTimeout(() => res.end(), 1_000);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("bind failed");
    try {
      const secret = "reset-secret-value";
      const started = Date.now();
      const { value, traces } = await withFetchTrace(async () => {
        const response = await fetch(`http://127.0.0.1:${address.port}/password-resets/${secret}`);
        return response;
      }, { comparisonKey: "test-key", pathTemplate: "/password-resets/{token}" });
      expect(value.body).not.toBeNull();
      expect(Date.now() - started).toBeLessThan(750);
      expect(traces[0]?.responseBody).toMatchObject({ contentType: "text/event-stream", omitted: "stream" });
      expect(JSON.stringify(traces)).not.toContain(secret);
      expect(traces[0]?.url).toMatch(/password-resets\/%3Ccredential:[a-f0-9]{64}%3E/);
      await value.body?.cancel();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it("redacts a malformed percent-encoded secret path segment without exposing the raw URL", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("bind failed");
    try {
      const malformedSecret = "reset%ZZraw-secret";
      const { traces } = await withFetchTrace(async () => {
        const response = await fetch(`http://127.0.0.1:${address.port}/password-resets/${malformedSecret}`);
        return response.json();
      }, { comparisonKey: "test-key", pathTemplate: "/password-resets/{token}" });
      expect(traces[0]?.url).toMatch(/password-resets\/%3Ccredential:[a-f0-9]{64}%3E/);
      expect(JSON.stringify(traces)).not.toContain(malformedSecret);
      expect(JSON.stringify(traces)).not.toContain("raw-secret");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });
});
