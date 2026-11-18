import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CachedFetchCeiling,
  CachedFetchStop,
  createCachedFetcher,
  GITHUB_MLIE_CEILING,
  OUTSIDE_USER_AGENT,
} from "../../lab/cached-fetch.js";

async function serve(
  handler: (url: URL, req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => handler(new URL(req.url ?? "/", "http://127.0.0.1"), req, res));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}

describe("cached fetcher", () => {
  it("reuses a cached GET and counts only the network hit", async () => {
    let hits = 0;
    const site = await serve((_url, req, res) => {
      hits += 1;
      expect(req.headers["user-agent"]).toBe(OUTSIDE_USER_AGENT);
      expect(req.method).toBe("GET");
      res.end(JSON.stringify({ ok: true, n: hits }));
    });
    try {
      const fetcher = createCachedFetcher({ cacheDir: mkdtempSync(join(tmpdir(), "lockstep-cache-")), ceiling: 2 });
      const first = await fetcher.get(`${site.url}/item`);
      const second = await fetcher.get(`${site.url}/item`);
      expect(first.cached).toBe(false);
      expect(second.cached).toBe(true);
      expect(JSON.parse(second.bodyText)).toEqual({ ok: true, n: 1 });
      expect(hits).toBe(1);
      expect(fetcher.networkRequests()).toBe(1);
    } finally {
      await site.close();
    }
  });

  it("stops on 429 without retrying and refuses Authorization", async () => {
    let hits = 0;
    const site = await serve((_url, _req, res) => {
      hits += 1;
      res.statusCode = 429;
      res.end("slow");
    });
    try {
      const fetcher = createCachedFetcher({ cacheDir: mkdtempSync(join(tmpdir(), "lockstep-cache-")), ceiling: 4 });
      await expect(fetcher.get(`${site.url}/limited`)).rejects.toBeInstanceOf(CachedFetchStop);
      await expect(fetcher.get(`${site.url}/limited`)).rejects.toBeInstanceOf(CachedFetchStop);
      expect(hits).toBe(1);
      await expect(fetcher.get(`${site.url}/other`, { Authorization: "Bearer x" })).rejects.toThrow(/refuses Authorization/);
    } finally {
      await site.close();
    }
  });

  it("enforces the hard ceiling on uncached URLs", async () => {
    const site = await serve((_url, _req, res) => res.end("ok"));
    try {
      const fetcher = createCachedFetcher({
        cacheDir: mkdtempSync(join(tmpdir(), "lockstep-cache-")),
        ceiling: 1,
      });
      await fetcher.get(`${site.url}/a`);
      await expect(fetcher.get(`${site.url}/b`)).rejects.toBeInstanceOf(CachedFetchCeiling);
      expect(GITHUB_MLIE_CEILING).toBe(16);
    } finally {
      await site.close();
    }
  });
});
