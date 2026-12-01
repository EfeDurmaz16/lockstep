// Which host a docs example talks to: the API, the reader's own app on localhost, or someone else. A block
// that only calls localhost or a third party is app code, not an API example (design PR 9 sections 3.6, 4.4).
import { PLACEHOLDER_HOST as PLACEHOLDER } from "./names.js";
import type { DocBlock, HostClass, WireCall } from "./types.js";

export interface HostContext {
  apiHosts: readonly string[];
  specServers: readonly string[];
  userHosts: readonly string[];
}

/** The lower-case host name of a host, authority or URL, with no port, no user info and no brackets. */
export function hostName(text: string): string {
  let rest = text.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  rest = rest.split(/[/?#]/, 1)[0] ?? "";
  rest = rest.replace(/^[^@]*@/, "");
  if (rest.startsWith("[")) return rest.slice(1, rest.indexOf("]") === -1 ? undefined : rest.indexOf("]"));
  const colons = rest.split(":").length - 1;
  if (colons === 1) rest = rest.slice(0, rest.indexOf(":"));
  return rest.replace(/\.$/, "");
}

function ipv4(host: string): number[] | undefined {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return undefined;
  const nums = parts.map(Number);
  return nums.every((n) => n <= 255) ? nums : undefined;
}

/** Loopback names and addresses, *.local, *.localhost, *.test, host.docker.internal and private address literals. */
export function isLocalHost(host: string): boolean {
  const name = hostName(host);
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".test")) return true;
  if (name === "host.docker.internal" || name === "0.0.0.0") return true;
  const v4 = ipv4(name);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  if (name.includes(":")) return name === "::1" || /^f[cd][0-9a-f]{2}:/.test(name) || /^fe80:/.test(name) || /^::ffff:127\./.test(name);
  return false;
}

/**
 * A host the user names (--host) is api first, even on a local name; a spec server too, unless it is a loopback or
 * private address. Then
 * localhost: loopback names and addresses, *.local, *.test, host.docker.internal, and private address literals.
 * api: a host in the context, or a placeholder host. third-party: any other host when at least one API host is known.
 * unknown: any other host when no API host is known. No host at all (a bare path) addresses the API when one is known.
 */
export function classifyHost(host: string | undefined, context: HostContext): HostClass {
  const known = new Set([...context.apiHosts, ...context.specServers, ...context.userHosts].map(hostName).filter(Boolean));
  if (host === undefined || !host.trim()) return known.size ? "api" : "unknown";
  // A host the user (--host) or the spec's servers name is the API even on a reserved local name (api.harbor.test).
  // A spec server on loopback or a private address (http://localhost:4010 in many specs) does not count: that would
  // turn app-code curls to the reader's own server into API calls (G9-14). Only --host overrides that.
  if (context.userHosts.some((item) => hostName(item) === hostName(host))) return "api";
  if (context.specServers.some((item) => hostName(item) === hostName(host) && !isLoopbackOrPrivate(host))) return "api";
  if (isLocalHost(host)) return "localhost";
  if (PLACEHOLDER.test(host.trim())) return "api";
  if (known.has(hostName(host))) return "api";
  return known.size ? "third-party" : "unknown";
}

/** Strongest first: a block that names the API anywhere is an API block. */
const STRENGTH: Record<HostClass, number> = { api: 3, unknown: 2, "third-party": 1, localhost: 0 };

export function strongestHost(classes: readonly HostClass[]): HostClass | undefined {
  let best: HostClass | undefined;
  for (const item of classes) if (best === undefined || STRENGTH[item] > STRENGTH[best]) best = item;
  return best;
}

/**
 * With no spec and no --host: the host that at least 60 percent of wire calls name. The caller passes the blocks
 * of reference pages. Localhost and placeholder hosts are not counted; calls with no host are not counted.
 */
export function inferApiHosts(blocks: readonly DocBlock[]): string[] {
  const counts = new Map<string, number>();
  let total = 0;
  for (const block of blocks) {
    for (const call of block.lowered) {
      if (call.kind !== "wire") continue;
      const host = (call as WireCall).host;
      if (!host || isLocalHost(host) || PLACEHOLDER.test(host)) continue;
      const name = hostName(host);
      if (!name) continue;
      total += 1;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  if (total === 0) return [];
  const [best] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return best && best[1] / total >= 0.6 ? [best[0]] : [];
}

/** localhost, *.localhost, 0.0.0.0, loopback and private address literals: a reader's own machine or network. */
function isLoopbackOrPrivate(host: string): boolean {
  const name = hostName(host);
  return /^(localhost|.*\.localhost|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|host\.docker\.internal)$/i.test(name);
}
