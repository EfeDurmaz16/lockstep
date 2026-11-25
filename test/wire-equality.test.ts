import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { compare, type Observation } from "./helpers/legacy/harness.js";
import { detectionRates } from "../src/detect.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

async function serve(
  handler: (url: URL, res: import("node:http").ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    handler(new URL(req.url ?? "/", "http://127.0.0.1"), res);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}

function obs(step: string, url: string, headers: Record<string, string>, extra: Partial<Observation> = {}): Observation {
  return {
    surface: extra.surface ?? "http",
    step,
    ok: true,
    status: 200,
    value: { ok: true },
    request: { method: "GET", url, headers: {} },
    response: { status: 200, headers, body: { ok: true } },
    ...extra,
  };
}

describe("wire equality", () => {
  it("stays quiet when query order and json content-type match", () => {
    const http = [obs("list", "http://127.0.0.1/items?limit=2&tag=a", { "content-type": "application/json" })];
    const client = [
      obs("list", "http://127.0.0.1/items?tag=a&limit=2", { "Content-Type": "application/json; charset=utf-8" }, { surface: "ts" }),
    ];
    expect(compare(http, client, {}).ok).toBe(true);
  });

  it("flags comma-joined array query vs repeated keys (wd-054)", async () => {
    const server = await serve((url, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ query: url.search }));
    });
    try {
      const exploded = await fetch(`${server.url}/items?tag=a&tag=b`);
      const collapsed = await fetch(`${server.url}/items?tag=a,b`);
      expect(exploded.ok).toBe(true);
      expect(collapsed.ok).toBe(true);
      const http = [obs("list", exploded.url, { "content-type": "application/json" })];
      const client = [obs("list", collapsed.url, { "content-type": "application/json" }, { surface: "ts" })];
      const report = compare(http, client, {});
      expect(report.mismatches[0]?.cause).toMatch(/query encoding: tag expected 2 values, observed 1/);
    } finally {
      await server.close();
    }
  });

  it("flags a client that dropped rate-limit headers (wd-065)", async () => {
    const server = await serve((_url, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "x-ratelimit-remaining": "3",
        "retry-after": "2",
      });
      res.end(JSON.stringify({ ok: true }));
    });
    try {
      const response = await fetch(`${server.url}/limited`);
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      expect(headers["x-ratelimit-remaining"] ?? headers["X-Ratelimit-Remaining"]).toBeDefined();
      const http = [obs("ping", response.url, headers)];
      const client = [
        obs("ping", response.url, { "content-type": "application/json" }, { surface: "ts" }),
      ];
      const report = compare(http, client, {});
      expect(report.mismatches.some((item) => /x-ratelimit-remaining|retry-after/.test(item.cause))).toBe(true);
    } finally {
      await server.close();
    }
  });
});

describe("detection headline", () => {
  it("counts wd-054 and wd-065 as full after wire equality", () => {
    const incidents = JSON.parse(readFileSync(resolve("experiments/research/incidents.json"), "utf8")) as Array<{
      id: string;
      detect_today: string;
    }>;
    expect(incidents.find((row) => row.id === "wd-054")?.detect_today).toBe("yes");
    expect(incidents.find((row) => row.id === "wd-065")?.detect_today).toBe("yes");
    expect(detectionRates(incidents, 70)).toMatchObject({ n: 70, full: 30, partial: 21, miss: 19, fullPct: 43, partialPct: 30 });
  });
});
