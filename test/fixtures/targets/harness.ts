// Shared setup for the targets tests. Test only. Real sockets everywhere: the "live API" is a
// kernel recording server on loopback with a small stateful responder, and the subject is the
// test itself calling the session's base URL with fetch.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openContract } from "../../../src/contract/doc.js";
import type { Contract } from "../../../src/contract/types.js";
import { createRuntimeContext, type RuntimeContext } from "../../../src/runtime/context.js";
import { READ_ONLY_POLICY } from "../../../src/targets/policy.js";
import type { BudgetState, SafetyPolicy } from "../../../src/targets/types.js";
import type { WireRequest } from "../../../src/wirekit/exchange.js";
import type { Respond } from "../../../src/wirekit/script.js";
import { startRecordingServer, type RecordingServer } from "../../../src/wirekit/server.js";

export const SHOP = "test/fixtures/targets/shop.yaml";
export const shopContract = (): Contract => openContract(SHOP);

/** A value no fixture or source file holds, so a grep for it proves where the secret went. */
export const CANARY = "canary-live-9f8e7d6c5b4a32100123";

export function tempDir(prefix: string): { dir: string; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-${prefix}-`));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A runtime with an empty environment and its cache under `dir`, so nothing of the machine leaks into a test. */
export function testRuntime(dir: string): RuntimeContext {
  return createRuntimeContext({ cwd: dir, processEnv: {}, cacheDir: join(dir, "cache") });
}

export const budget = (): BudgetState => ({ sent: 0, startedMs: Date.now(), lastSentMs: 0 });

export function policy(overrides: Partial<SafetyPolicy> = {}): SafetyPolicy {
  return { ...READ_ONLY_POLICY, budget: { maxRequests: 500, maxRps: 1000, maxWallMs: 600_000 }, runTag: "run-test", ...overrides };
}

export const sandbox = (overrides: Partial<SafetyPolicy> = {}): SafetyPolicy => policy({ mode: "sandbox-writes", hostAllow: ["127.0.0.1"], deletes: "own-resources", ...overrides });

export interface Upstream {
  server: RecordingServer;
  /** The base URL handed to the live target: the server plus "/root". */
  baseUrl: string;
  /** "METHOD /path" of everything that arrived, in order. */
  seen(): string[];
  widgets: Map<string, { id: string; name: string }>;
  close(): Promise<void>;
}

const json = (status: number, value: unknown, headers: Record<string, string> = {}): Respond => ({ status, headers, body: { json: value } });

/**
 * The shop API of shop.yaml, served under /root. `fixedId` makes every create answer with the
 * same id, like the bench's scripted Harbor. `elsewhere` is where GET /root/widgets/moved redirects.
 */
export async function startUpstream(options: { fixedId?: string; elsewhere?: string } = {}): Promise<Upstream> {
  const widgets = new Map<string, { id: string; name: string }>();
  let next = 1;
  const responder = (request: WireRequest): Respond => {
    if (!request.path.startsWith("/root/")) return json(404, { error: "outside /root" });
    const path = request.path.slice("/root".length);
    const body = request.bodyBase64 ? Buffer.from(request.bodyBase64, "base64").toString("utf8") : "";
    const one = /^\/widgets\/([^/]+)$/.exec(path);
    if (path === "/widgets" && request.method === "GET") return json(200, { data: [...widgets.values()] }, { "set-cookie": "session=abc", "x-request-id": "req_1" });
    if (path === "/widgets" && request.method === "POST") {
      const id = options.fixedId ?? `w_${next++}`;
      let name = "widget";
      try {
        name = String((JSON.parse(body) as { name?: unknown }).name ?? "widget");
      } catch {
        // not JSON: keep the default name
      }
      widgets.set(id, { id, name });
      return json(201, { id, name });
    }
    if (one && one[1] === "moved" && request.method === "GET") return { status: 302, headers: { location: `${options.elsewhere ?? "http://127.0.0.1:9"}/stolen` } };
    if (one && request.method === "GET") return widgets.has(one[1]!) ? json(200, widgets.get(one[1]!)) : json(404, { error: "no such widget" });
    if (one && request.method === "PATCH") return json(200, { id: one[1], name: "patched" });
    if (one && request.method === "DELETE") return widgets.delete(one[1]!) ? { status: 204 } : json(404, { error: "no such widget" });
    if (path === "/echo") return json(200, { headers: request.headers, query: request.query }, { "x-echo-authorization": request.headers.find(([name]) => name === "authorization")?.[1] ?? "none" });
    if (path === "/events") return { status: 200, body: { sse: [{ data: "one" }, { data: "two" }] } };
    if (path === "/jobs" && request.method === "POST") {
      widgets.set("w_job", { id: "w_job", name: "from a job" });
      return { status: 202, headers: { location: "/root/widgets/w_job" } };
    }
    if (/^\/(basic|header|query|cookie)\/ping$/.test(path) || path === "/reports/export") return json(200, { ok: true });
    return json(404, { error: "not found" });
  };
  const server = await startRecordingServer({ responder });
  return {
    server,
    baseUrl: `${server.url}/root`,
    seen: () => server.exchanges().map((exchange) => `${exchange.request.method} ${exchange.request.path}`),
    widgets,
    close: () => server.close(),
  };
}

/** Every regular file under `dir`, with its text. */
export function filesUnder(dir: string): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else out.push({ path, text: readFileSync(path, "latin1") });
  }
  return out;
}

/** The first value of a header an upstream exchange received. */
export function sent(server: RecordingServer, index: number, name: string): string | undefined {
  return server.exchanges()[index]?.request.headers.find(([key]) => key === name)?.[1];
}
