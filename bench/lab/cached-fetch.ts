import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const GITHUB_MLIE_CEILING = 16;
export const OUTSIDE_USER_AGENT = "lockstep/0.1 (outside-campaign; GET-only)";

export class CachedFetchStop extends Error {
  readonly status: number;
  constructor(status: number, url: string) {
    super(`cached-fetch stopped on ${status} for ${url}`);
    this.name = "CachedFetchStop";
    this.status = status;
  }
}

export class CachedFetchCeiling extends Error {
  constructor(ceiling: number) {
    super(`cached-fetch ceiling ${ceiling} reached`);
    this.name = "CachedFetchCeiling";
  }
}

export interface CachedResponse {
  url: string;
  status: number;
  headers: Record<string, string>;
  bodyText: string;
  cached: boolean;
}

export interface CachedFetcher {
  get(url: string, headers?: Record<string, string>): Promise<CachedResponse>;
  networkRequests: () => number;
}

function cacheKey(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

function headerMap(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "authorization" || lower.endsWith("-authorization")) return;
    out[lower] = value;
  });
  return out;
}

export function createCachedFetcher(options: {
  cacheDir: string;
  ceiling: number;
  userAgent?: string;
  fetchImpl?: typeof fetch;
}): CachedFetcher {
  mkdirSync(options.cacheDir, { recursive: true });
  let network = 0;
  const userAgent = options.userAgent ?? OUTSIDE_USER_AGENT;
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    networkRequests: () => network,
    async get(url, headers = {}) {
      if (Object.keys(headers).some((key) => key.toLowerCase() === "authorization")) {
        throw new Error("cached-fetch refuses Authorization");
      }
      const file = join(options.cacheDir, `${cacheKey(url)}.json`);
      if (existsSync(file)) {
        const hit = { ...JSON.parse(readFileSync(file, "utf8")), cached: true } as CachedResponse;
        if (hit.status === 403 || hit.status === 429) throw new CachedFetchStop(hit.status, url);
        return hit;
      }
      if (network >= options.ceiling) throw new CachedFetchCeiling(options.ceiling);
      network += 1;
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/vnd.github+json", "user-agent": userAgent, ...headers },
      });
      const recorded: CachedResponse = {
        url,
        status: response.status,
        headers: headerMap(response.headers),
        bodyText: await response.text(),
        cached: false,
      };
      writeFileSync(file, `${JSON.stringify({ ...recorded, cached: true }, null, 2)}\n`);
      if (recorded.status === 403 || recorded.status === 429) {
        throw new CachedFetchStop(recorded.status, url);
      }
      return recorded;
    },
  };
}
