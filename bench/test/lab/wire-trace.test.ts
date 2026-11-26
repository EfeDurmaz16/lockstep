import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { withFetchTrace } from "../../lab/wire-trace.js";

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
      // A tag, not a readable value: the recorder keys every credential so equal
      // secrets compare equal without the plaintext ever reaching the trace.
      expect(traces[0]?.requestHeaders.authorization).toMatch(/^<credential:[a-f0-9]{64}>$/);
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
      expect(traces[0]?.url).toMatch(/access_token=%3Ccredential%3A[a-f0-9]{64}%3E/);
      expect(traces[0]?.requestHeaders["x-api-key"]).toMatch(/^<credential:[a-f0-9]{64}>$/);
      expect(traces[0]?.responseHeaders["x-api-key"]).toMatch(/^<credential:[a-f0-9]{64}>$/);
      // Two different secrets are two different tags. One shared constant said nothing.
      expect(traces[0]?.requestHeaders["x-api-key"]).not.toBe(traces[0]?.responseHeaders["x-api-key"]);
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

  it("records an omitted body and an uppercase json content type the way the Python recorder does", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/upper") {
        res.writeHead(200, { "content-type": "APPLICATION/JSON" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      // No content-length and a non-json type: the body is not buffered, and the
      // Python recorder writes {contentType, omitted} with no bytes key at all.
      res.writeHead(200, { "content-type": "application/octet-stream", "transfer-encoding": "chunked" });
      res.end("unbuffered-payload");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("bind failed");
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const { traces } = await withFetchTrace(async () => {
        await fetch(`${base}/upper`);
        await fetch(`${base}/chunked`);
      }, { comparisonKey: "test-key" });
      // A content type the server shouted is still json.
      expect(traces[0]?.responseBody).toEqual({ ok: true });
      expect(traces[1]?.responseBody).toEqual({ contentType: "application/octet-stream", omitted: "unbuffered" });
      expect(Object.keys(traces[1]?.responseBody as object)).not.toContain("bytes");
      expect(JSON.stringify(traces)).not.toContain("unbuffered-payload");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });
});

describe("wire intercept of a form body", () => {
  it("records an encoded form body back as pairs", async () => {
    const server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("bind failed");
    const post = (body: string) =>
      withFetchTrace(async () =>
        fetch(`http://127.0.0.1:${address.port}/widgets`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }),
      );
    try {
      const filled = await post(new URLSearchParams({ name: "gizmo", color: "blue" }).toString());
      expect(filled.traces[0]?.requestBody).toEqual({ name: "gizmo", color: "blue" });
      // An empty form body is an empty object, not the empty string a JSON parse falls back to.
      const empty = await post("");
      expect(empty.traces[0]?.requestBody).toEqual({});
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
