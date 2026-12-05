/**
 * Wire helpers for tests that assert a generated kit's behavior on a real socket instead of its file text
 * (design-pr6 6.8 class b): a recording server, the kit's TypeScript client class, and a Python run with the
 * kit's sync client.
 */
import { createServer, type IncomingHttpHeaders } from "node:http";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnPython } from "../../src/python-floor.js";
import { writeGenerated } from "../../src/write.js";

/** The requests a local server saw (path, query, headers and body), answering each with `reply(path)`. */
export async function recorder(reply: (path: string) => { type: string; body: string }): Promise<{ url: string; seen: Array<{ path: string; query: string; headers: IncomingHttpHeaders; body: string }>; close: () => Promise<void> }> {
  const seen: Array<{ path: string; query: string; headers: IncomingHttpHeaders; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const [path = "/", query = ""] = (req.url ?? "/").split("?");
      seen.push({ path, query, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      const answer = reply(path);
      res.writeHead(200, { "content-type": answer.type });
      res.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** Writes a kit and imports its TypeScript SDK client class. */
export async function tsKit(files: Record<string, string>): Promise<new (options: Record<string, unknown>) => Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>> {
  const dir = mkdtempSync(join(tmpdir(), "cf-kit-"));
  writeGenerated(dir, files);
  const mod = (await import(pathToFileURL(join(dir, "sdk", "index.ts")).href)) as Record<string, unknown>;
  const found = Object.entries(mod).find(([name, value]) => name.endsWith("Client") && typeof value === "function");
  if (!found) throw new Error("the kit exports no client class");
  return found[1] as new (options: Record<string, unknown>) => Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;
}

/** Runs `body` in Python with `client`, the kit's sync client built on `url`; exits non-zero on a failed assert. */
export async function pyKit(files: Record<string, string>, url: string, body: string[]): Promise<{ status: number | null; output: string }> {
  const dir = mkdtempSync(join(tmpdir(), "cf-pykit-"));
  writeGenerated(dir, files);
  const script = [
    "import importlib.util, sys",
    "spec = importlib.util.spec_from_file_location('sdk', sys.argv[1])",
    "sdk = importlib.util.module_from_spec(spec)",
    "sys.modules['sdk'] = sdk",
    "spec.loader.exec_module(sdk)",
    "Client = next(getattr(sdk, name) for name in dir(sdk) if name.endswith('Client') and not name.startswith('Async') and isinstance(getattr(sdk, name), type))",
    "client = Client(base_url=sys.argv[2], api_key='k-1', max_retries=0)",
    ...body,
  ].join("\n");
  const child = spawnPython(["-c", script, join(dir, "sdk.py"), url], { env: { ...process.env } });
  let output = "";
  child.stdout?.on("data", (chunk) => (output += String(chunk)));
  child.stderr?.on("data", (chunk) => (output += String(chunk)));
  const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return { status, output };
}

/** One operation of a generated kit's surface-manifest.v2.json: how each language reaches it. */
export interface ManifestOp {
  key: string;
  operationId?: string;
  pageable: boolean;
  ts: { kind: "ts"; path: string[]; args: import("../../src/wirekit/protocol.js").ArgSlot[] };
  python: { path: string[] };
  go?: { service: string; method: string };
}

/** The surface-manifest.v2.json operations of a generated kit (the public surface per language). */
export function manifestOps(files: Record<string, string>): ManifestOp[] {
  return (JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: ManifestOp[] }).operations;
}
