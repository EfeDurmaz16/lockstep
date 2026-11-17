// Which recorded host is the API. A browser HAR holds the API next to error
// trackers, analytics and feature-flag services, and the busiest host is often
// one of those. In order: a host the docs name; then hosts that are not known
// telemetry, ranked by distinct route shapes, then authenticated requests, then
// requests. When two hosts are close, the choice is reported, not hidden.
import { looksLikeId } from "./template.js";
import type { Exchange } from "./types.js";

/** Hosts that receive telemetry, not API calls. Matched on the host name. */
const TELEMETRY = /(^|\.)(sentry\.io|ingest\.sentry\.[a-z.]+|sentry\.[a-z.]+|segment\.(io|com)|google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net|browser-intake-[a-z0-9-]+\.datadoghq\.[a-z.]+|datadoghq\.[a-z.]+|amplitude\.com|mixpanel\.com|hotjar\.(com|io)|intercom\.io|posthog\.com|fullstory\.com|newrelic\.com|nr-data\.net|bugsnag\.com|logrocket\.(com|io)|clarity\.ms|launchdarkly\.com|statsig\.com|cloudflareinsights\.com|rum\.[a-z.]+)$/i;

export function isTelemetryHost(host: string): boolean {
  return TELEMETRY.test(host);
}

export interface OriginStats {
  origin: string;
  requests: number;
  /** Distinct verb + path shapes, id-looking segments folded. */
  shapes: number;
  authenticated: number;
}

export interface OriginChoice {
  origin?: string;
  /** Every host with traffic, best first. */
  ranked: OriginStats[];
  /** Hosts set aside as telemetry. */
  telemetry: string[];
  /** Set when another host had nearly as much API-shaped traffic as the chosen one. */
  ambiguous: boolean;
  /** How the host was chosen. */
  basis: "forced" | "docs" | "traffic" | "none";
}

export function chooseOrigin(exchanges: Exchange[], options: { forced?: string; namedHosts: string[]; skip: string; authOf: (exchange: Exchange) => boolean }): OriginChoice {
  const stats = new Map<string, OriginStats & { shapeSet: Set<string> }>();
  for (const exchange of exchanges) {
    let url: URL;
    try {
      url = new URL(exchange.url);
    } catch {
      continue;
    }
    if (url.origin === options.skip) continue;
    const entry = stats.get(url.origin) ?? { origin: url.origin, requests: 0, shapes: 0, authenticated: 0, shapeSet: new Set<string>() };
    entry.requests += 1;
    if (options.authOf(exchange)) entry.authenticated += 1;
    entry.shapeSet.add(`${exchange.method} ${url.pathname.split("/").map((segment) => (looksLikeId(segment) ? "{}" : segment)).join("/")}`);
    entry.shapes = entry.shapeSet.size;
    stats.set(url.origin, entry);
  }
  const all = [...stats.values()].map(({ shapeSet: _shapes, ...rest }) => rest);
  const rank = (list: OriginStats[]): OriginStats[] => [...list].sort((a, b) => b.shapes - a.shapes || b.authenticated - a.authenticated || b.requests - a.requests || a.origin.localeCompare(b.origin));
  if (options.forced) return { origin: new URL(options.forced).origin, ranked: rank(all), telemetry: [], ambiguous: false, basis: "forced" };
  const named = new Set(options.namedHosts.map((host) => host.toLowerCase()));
  const byDocs = rank(all.filter((entry) => named.has(new URL(entry.origin).host.toLowerCase())));
  if (byDocs[0]) return { origin: byDocs[0].origin, ranked: rank(all), telemetry: [], ambiguous: false, basis: "docs" };
  const telemetry = all.filter((entry) => isTelemetryHost(new URL(entry.origin).hostname)).map((entry) => entry.origin);
  const candidates = rank(all.filter((entry) => !telemetry.includes(entry.origin)));
  const pool = candidates.length ? candidates : rank(all);
  const [best, second] = pool;
  if (!best) return { ranked: [], telemetry, ambiguous: false, basis: "none" };
  const ambiguous = second !== undefined && second.shapes >= 2 && second.shapes * 2 >= best.shapes;
  return { origin: best.origin, ranked: [...pool, ...rank(all.filter((entry) => !pool.includes(entry)))], telemetry: candidates.length ? telemetry : [], ambiguous, basis: "traffic" };
}
