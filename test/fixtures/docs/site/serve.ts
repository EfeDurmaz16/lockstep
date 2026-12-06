// Serves a recorded docs-site probe (site.json plus excerpts) from the wirekit recording server, a real
// socket on loopback. Vendor origins inside the served text are rewritten to the server's own URL, so a
// crawl of the recording never leaves the machine. Lines starting with "%% " are the fixture header.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRuntimeContext, type RuntimeContext } from "../../../../src/runtime/context.js";
import { NetRefused, type PolicyFetch } from "../../../../src/runtime/net.js";
import type { Respond } from "../../../../src/wirekit/script.js";
import { startRecordingServer, type RecordingServer } from "../../../../src/wirekit/server.js";
import type { WireRequest } from "../../../../src/wirekit/exchange.js";

export const SITE_FIXTURES = dirname(fileURLToPath(import.meta.url));
export const RECORDED_SITES = ["stripe", "resend", "perplexity", "brevo", "elevenlabs", "cohere", "hubspot", "dwolla", "sentry", "twilio", "github", "redocly", "docusaurus", "jotform"] as const;
export type RecordedSite = (typeof RECORDED_SITES)[number];

export interface SiteRecord {
  site: string;
  base: string;
  recorded: string;
  files: Record<string, { file?: string; status: number; contentType?: string; sameAsIndex?: boolean }>;
}

export function siteRecord(site: RecordedSite): SiteRecord {
  return JSON.parse(readFileSync(join(SITE_FIXTURES, site, "site.json"), "utf8")) as SiteRecord;
}

/** The vendor text of a fixture file, header lines removed. */
export function fixtureText(site: string, file: string): string {
  return readFileSync(join(SITE_FIXTURES, site, file), "utf8").replace(/^(%% .*\n)+/, "");
}

/** Every https origin in `text` pointed at `serverUrl`. */
export function toServer(text: string, serverUrl: string): string {
  return text.replace(/https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?=[/"'\s)<>]|$)/gi, serverUrl);
}

export interface Route {
  status: number;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  delayMs?: number;
}

/**
 * A recording server answering from `routes` (path to route); a route may be a function of the request.
 * Every 200 carries an ETag of its body, and a request whose If-None-Match matches gets 304.
 */
export async function serveRoutes(routes: (server: RecordingServer) => Record<string, Route | ((request: WireRequest) => Route)>): Promise<RecordingServer> {
  let table: Record<string, Route | ((request: WireRequest) => Route)> = {};
  const server = await startRecordingServer({
    responder: (request): Respond => {
      const entry = table[request.path];
      const route = typeof entry === "function" ? entry(request) : entry;
      if (!route) return { status: 404, headers: { "content-type": "text/html" }, body: { text: "<html><body>not found</body></html>" } };
      const headers: Record<string, string> = { ...(route.headers ?? {}) };
      if (route.contentType) headers["content-type"] = route.contentType;
      if (route.status === 200 && route.body !== undefined) {
        const etag = `"${Buffer.from(route.body).toString("base64").slice(-16)}-${route.body.length}"`;
        headers.etag = etag;
        const sent = request.headers.find(([name]) => name === "if-none-match")?.[1];
        if (sent === etag) return { status: 304, headers: { etag }, ...(route.delayMs ? { delayMs: route.delayMs } : {}) };
      }
      return { status: route.status, headers, ...(route.body !== undefined ? { body: { text: route.body } } : {}), ...(route.delayMs ? { delayMs: route.delayMs } : {}) };
    },
  });
  table = routes(server);
  return server;
}

/** The recorded probe of one site, origins rewritten to the server. `extra` adds or replaces routes. */
export function serveSite(site: RecordedSite, extra: (server: RecordingServer) => Record<string, Route | ((request: WireRequest) => Route)> = () => ({})): Promise<RecordingServer> {
  const record = siteRecord(site);
  return serveRoutes((server) => {
    const table: Record<string, Route | ((request: WireRequest) => Route)> = {};
    for (const [path, entry] of Object.entries(record.files)) {
      if (entry.status !== 200 || !entry.file) {
        table[path] = { status: entry.status, contentType: "text/html", body: "<html><body>not found</body></html>" };
        continue;
      }
      table[path] = { status: 200, contentType: entry.contentType ?? "text/plain", body: toServer(fixtureText(site, entry.file), server.url) };
    }
    return { ...table, ...extra(server) };
  });
}

/**
 * A runtime whose network refuses any host but loopback, so a test can never reach a vendor. The guard
 * wraps the real PolicyFetch; requests still go over a socket to the recording server.
 */
export function loopbackRuntime(cwd: string): RuntimeContext & { refused: string[] } {
  const base = createRuntimeContext({ cwd, processEnv: {} });
  const refused: string[] = [];
  const http: PolicyFetch = (url, init) => {
    const host = new URL(url).hostname;
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
      refused.push(url);
      return Promise.reject(new NetRefused("host", url, `test guard: ${host} is not loopback`));
    }
    return base.http(url, init);
  };
  return { ...base, http, refused };
}

/** The most requests that were open at one time, from the server's recorded windows. */
export function peakOverlap(exchanges: ReadonlyArray<{ startedMs: number; durationMs: number }>): number {
  const events: Array<[number, number]> = [];
  for (const exchange of exchanges) {
    events.push([exchange.startedMs, 1]);
    events.push([exchange.startedMs + exchange.durationMs, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let open = 0;
  let peak = 0;
  for (const [, delta] of events) {
    open += delta;
    peak = Math.max(peak, open);
  }
  return peak;
}
