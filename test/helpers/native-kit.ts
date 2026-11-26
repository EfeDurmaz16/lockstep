/**
 * Drive a generated native kit (design-pr6 1.3) the way a user does: the TypeScript client from the kit's compiled
 * `dist/sdk/index.mjs`, the Python client through the kit's `sdk.py` re-export, both over a real socket.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnPython } from "../../src/python-floor.js";
import { writeGenerated } from "../../src/write.js";
import { generateSurfaces, type GenerateOptions } from "./compat.js";
import type { ApiIR } from "../../src/ir.js";

/** The kit of `ir`, written to a temp directory the way `lockstep generate` writes it. */
export function writeNativeKit(ir: ApiIR, prefix = "lockstep-native-kit-", options: GenerateOptions = {}): { dir: string; files: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const files = generateSurfaces(ir, { sanitizeIds: true, ...options }).files;
  writeGenerated(dir, files);
  return { dir, files };
}

/** The kit's compiled TypeScript entry. */
export async function importTsKit(dir: string): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href)) as Record<string, unknown>;
}

/** Run a Python probe with the kit on sys.path (`import sdk` reaches the package); json and sys are imported. */
export function runPythonProbe(dir: string, source: string, timeoutMs = 30_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const path = join(dir, `probe-${Date.now()}-${Math.random().toString(36).slice(2)}.py`);
  writeFileSync(path, `import json, sys\nsys.path.insert(0, ${JSON.stringify(dir)})\n${source}\n`);
  return new Promise((done, fail) => {
    const child = spawnPython([path], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`python probe timed out\n${stderr}`));
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", (error) => { clearTimeout(timer); fail(error); });
    child.on("close", (code) => { clearTimeout(timer); done({ code, stdout, stderr }); });
  });
}

/** A real HTTP server on 127.0.0.1 with an ephemeral port. */
export async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    }),
  };
}

/** Send a JSON body. */
export function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}
