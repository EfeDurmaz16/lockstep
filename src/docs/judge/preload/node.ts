// The Node preload for the "ran" tier (design PR 9 section 4.5, stage E2). It runs inside the child process
// that executes a docs snippet: `node --import <dist>/docs/judge/preload/node.js snippet.mjs`.
//
// 1. Requests the snippet makes with fetch, http.request, http.get, https.request or https.get to a host in
//    `apiHosts` go to `baseUrl` instead (the recording proxy on loopback), so they are recorded and judged.
// 2. net.connect, net.createConnection, tls.connect, net.Socket.prototype.connect and dgram sends refuse an
//    address that is not loopback with the error code LOCKSTEP_EGRESS_REFUSED, which the run judge reads as
//    notJudged "egress-refused". That is a label, not the boundary: code in the same process can route around a
//    patched function (a custom lookup, c-ares DNS) or undo it. The boundary is the OS sandbox run.ts starts the
//    child in (sandboxProfile: the proxy's loopback port only, writes in the run folder only, no child process);
//    without one, no Node snippet runs.
//
// Ambient-authority exception (design decision 2): this file imports node:http and node:https because
// patching them is its whole job. It runs only in the snippet's child, never in the Lockstep process, sends
// nothing itself and reads no environment: its settings come from `.lockstep-preload.json` in the child's
// working directory, which run.ts writes. It imports nothing from Lockstep, so it runs as one file.
import dgram from "node:dgram";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { join } from "node:path";
import tls from "node:tls";

export const EGRESS_REFUSED = "LOCKSTEP_EGRESS_REFUSED";
export const PRELOAD_CONFIG_FILE = ".lockstep-preload.json";

export interface PreloadConfig {
  /** Host names (with or without a port) whose requests go to baseUrl. */
  apiHosts: string[];
  /** An http URL on loopback: the recording proxy. */
  baseUrl: string;
}

/** localhost, 127.0.0.0/8, ::1 and the IPv4-mapped form of a 127 address. */
export function isLoopback(host: string | undefined): boolean {
  if (!host) return false;
  const bare = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (bare === "localhost" || bare === "::1" || bare === "0:0:0:0:0:0:0:1") return true;
  const v4 = bare.startsWith("::ffff:") ? bare.slice(7) : bare;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

function refusal(where: string): Error & { code: string } {
  const error = new Error(`${EGRESS_REFUSED}: ${where} is not a loopback address; a docs snippet may only reach the recording proxy`) as Error & { code: string };
  error.code = EGRESS_REFUSED;
  return error;
}

function readConfig(): PreloadConfig | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(process.cwd(), PRELOAD_CONFIG_FILE), "utf8")) as Partial<PreloadConfig>;
    if (!Array.isArray(parsed.apiHosts) || typeof parsed.baseUrl !== "string") return undefined;
    return { apiHosts: parsed.apiHosts.map((host) => String(host).toLowerCase()), baseUrl: parsed.baseUrl };
  } catch {
    return undefined;
  }
}

/** The URL with its origin replaced by the proxy's when its host is an API host; the path and query are kept. */
export function rewriteUrl(url: URL, config: PreloadConfig): URL {
  if (!config.apiHosts.includes(url.host.toLowerCase()) && !config.apiHosts.includes(url.hostname.toLowerCase())) return url;
  const base = new URL(config.baseUrl);
  const out = new URL(url.href);
  out.protocol = base.protocol;
  out.hostname = base.hostname;
  out.port = base.port;
  return out;
}

/** Where a socket goes, from the arguments of net.connect or tls.connect. */
function connectHost(args: unknown[]): string | undefined {
  const [first, second] = args;
  if (typeof first === "object" && first !== null) {
    const options = first as { host?: string; hostname?: string; path?: string };
    if (options.path !== undefined && options.host === undefined) return "localhost"; // a Unix socket stays on the machine
    return options.host ?? options.hostname ?? "localhost";
  }
  if (typeof first === "number") return typeof second === "string" ? second : "localhost";
  if (typeof first === "string" && !/^\d+$/.test(first)) return "localhost"; // a Unix socket path
  return typeof second === "string" ? second : "localhost";
}

type Connect = (...args: unknown[]) => net.Socket;

/** A socket that fails on the next tick with the refusal, as a connection error would. */
function refusedSocket(host: string): net.Socket {
  const socket = new net.Socket();
  process.nextTick(() => socket.destroy(refusal(host)));
  return socket;
}

function guard(original: Connect): Connect {
  return function guarded(this: unknown, ...args: unknown[]): net.Socket {
    const host = connectHost(args);
    if (!isLoopback(host)) return refusedSocket(host ?? "unknown");
    return original.apply(this, args);
  };
}

type RequestFn = (...args: unknown[]) => http.ClientRequest;

/** Rewrites the target of http.request and http.get: a URL, an options object, or both. https to an API host becomes http to the proxy. */
function redirectRequest(config: PreloadConfig, plain: RequestFn, original: RequestFn): RequestFn {
  return function redirected(this: unknown, ...args: unknown[]): http.ClientRequest {
    const [first, second] = args;
    let url: URL | undefined;
    if (typeof first === "string" || first instanceof URL) {
      try {
        url = new URL(String(first));
      } catch {
        url = undefined;
      }
    }
    const options = (url ? (typeof second === "object" && second !== null && typeof second !== "function" ? second : undefined) : typeof first === "object" && first !== null ? first : undefined) as
      | (http.RequestOptions & { href?: string })
      | undefined;
    const host = url ? url.host : (options?.hostname ?? options?.host ?? "localhost") + (options?.port ? `:${options.port}` : "");
    const name = url ? url.hostname : String(options?.hostname ?? options?.host ?? "localhost");
    if (!config.apiHosts.includes(host.toLowerCase()) && !config.apiHosts.includes(name.toLowerCase())) return original.apply(this, args);
    const base = new URL(config.baseUrl);
    const path = url ? `${url.pathname}${url.search}` : (options?.path ?? "/");
    const rest = url ? args.slice(typeof second === "object" && second !== null && typeof second !== "function" ? 2 : 1) : args.slice(1);
    const merged: http.RequestOptions = { ...(options ?? {}), protocol: base.protocol, hostname: base.hostname, port: base.port, path, agent: undefined };
    delete (merged as { host?: string }).host;
    return plain.call(this, merged, ...rest);
  };
}

/** Socket.prototype.connect: the path every TCP and TLS client socket takes, whoever made the socket. */
function guardSocketPrototype(): void {
  const proto = net.Socket.prototype as unknown as { connect: (...args: unknown[]) => net.Socket };
  const original = proto.connect;
  proto.connect = function guardedConnect(this: net.Socket, ...args: unknown[]): net.Socket {
    const first = args[0];
    // Node passes its own normalized [options, callback] array from net.connect; read the options inside it.
    const host = connectHost(Array.isArray(first) ? (first as unknown[]) : args);
    if (!isLoopback(host)) {
      process.nextTick(() => this.destroy(refusal(host ?? "unknown")));
      return this;
    }
    return original.apply(this, args);
  };
}

/** UDP: send and connect to a loopback address only. */
function guardDgram(): void {
  const proto = dgram.Socket.prototype as unknown as { send: (...args: unknown[]) => void; connect: (...args: unknown[]) => void };
  const send = proto.send;
  const connect = proto.connect;
  proto.send = function guardedSend(this: dgram.Socket, ...args: unknown[]): void {
    const address = args.find((arg, index) => index > 0 && typeof arg === "string" && !/^\d+$/.test(arg)) as string | undefined;
    if (address !== undefined && !isLoopback(address)) throw refusal(address);
    send.apply(this, args);
  };
  proto.connect = function guardedConnect(this: dgram.Socket, ...args: unknown[]): void {
    const address = typeof args[1] === "string" ? args[1] : "localhost";
    if (!isLoopback(address)) throw refusal(address);
    connect.apply(this, args);
  };
}

export function install(config: PreloadConfig | undefined = readConfig()): void {
  guardSocketPrototype();
  guardDgram();
  const netConnect = net.connect as unknown as Connect;
  const netCreate = net.createConnection as unknown as Connect;
  const tlsConnect = tls.connect as unknown as Connect;
  (net as { connect: unknown }).connect = guard(netConnect);
  (net as { createConnection: unknown }).createConnection = guard(netCreate);
  (tls as { connect: unknown }).connect = guard(tlsConnect);

  if (config) {
    const httpRequest = http.request as unknown as RequestFn;
    const httpsRequest = https.request as unknown as RequestFn;
    const toProxy = redirectRequest(config, httpRequest, httpRequest);
    const secureToProxy = redirectRequest(config, httpRequest, httpsRequest);
    (http as { request: unknown }).request = toProxy;
    (https as { request: unknown }).request = secureToProxy;
    const getOf = (request: RequestFn) =>
      function get(this: unknown, ...args: unknown[]): http.ClientRequest {
        const req = request.apply(this, args);
        req.end();
        return req;
      };
    (http as { get: unknown }).get = getOf(toProxy);
    (https as { get: unknown }).get = getOf(secureToProxy);

    const originalFetch = globalThis.fetch;
    if (typeof originalFetch === "function") {
      globalThis.fetch = function redirectedFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): ReturnType<typeof fetch> {
        if (input instanceof Request) {
          const url = rewriteUrl(new URL(input.url), config);
          return originalFetch(url.href === input.url ? input : new Request(url, input), init);
        }
        const url = rewriteUrl(new URL(String(input)), config);
        return originalFetch(url, init);
      } as typeof fetch;
    }
  }
  // Named ESM imports of node:http and the others see the patched functions too.
  syncBuiltinESMExports();
}

install();
