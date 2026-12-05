import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnPython } from "../src/python-floor.js";

// Linear class: GraphQL SDL cannot declare auth, the kit defaults to Bearer,
// and Linear rejects "Bearer lin_api_..." outright. The escape is generic, not
// vendor smarts: a token already carrying a scheme goes verbatim, and
// constructor headers override any default header.
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "H", version: "1.0.0" }, servers: [{ url: "https://h.example" }],
  components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
  security: [{ bearer: [] }],
  paths: { "/me": { get: { operationId: "getMe", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } } } } },
});

/** The Authorization header the native client sends on a real socket for these constructor options. */
async function sentAuth(dir: string, opts: object, call?: object): Promise<string | undefined> {
  const mod = (await import(pathToFileURL(join(dir, "dist/sdk/index.mjs")).href)) as { HClient: new (opts: object) => { me: { get: (options?: object) => Promise<unknown> } } };
  let captured: string | undefined;
  const server = createServer((request, response) => {
    captured = request.headers.authorization;
    request.resume();
    request.on("end", () => response.writeHead(200, { "content-type": "application/json" }).end("{}"));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address() as AddressInfo;
  try {
    await new mod.HClient({ baseUrl: `http://127.0.0.1:${address.port}`, maxRetries: 0, ...opts }).me.get(call);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
  return captured;
}

describe("auth header control", () => {
  it("sends a scheme-carrying token verbatim and lets constructor headers override", async () => {
    const ir = parseOpenApi("h", SPEC);
    const dir = mkdtempSync(join(tmpdir(), "auth-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    expect(await sentAuth(dir, { apiKey: "plain_key" })).toBe("Bearer plain_key");
    expect(await sentAuth(dir, { apiKey: "Basic xyz" })).toBe("Basic xyz");
    expect(await sentAuth(dir, { apiKey: "oauth_x", defaultHeaders: { Authorization: "lin_api_raw" } })).toBe("lin_api_raw");
    expect(await sentAuth(dir, { apiKey: "oauth_x" }, { headers: { Authorization: "per_call" } })).toBe("per_call");
  }, 60000);

  it("applies the same rules in the Python client", async () => {
    const ir = parseOpenApi("h", SPEC);
    const dir = mkdtempSync(join(tmpdir(), "authpy-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const seen: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      seen.push(request.headers.authorization);
      request.resume();
      request.on("end", () => response.writeHead(200, { "content-type": "application/json" }).end("{}"));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const probe = `
import sys
sys.path.insert(0, ${JSON.stringify(dir)})
import sdk

url = ${JSON.stringify(url)}
sdk.HClient(base_url=url, api_key="plain_key", max_retries=0).me.get()
sdk.HClient(base_url=url, api_key="Basic xyz", max_retries=0).me.get()
sdk.HClient(base_url=url, api_key="oauth_x", default_headers={"Authorization": "lin_api_raw"}, max_retries=0).me.get()
sdk.HClient(base_url=url, api_key="oauth_x", max_retries=0).me.get(extra_headers={"Authorization": "per_call"})
`;
    try {
      const run = await new Promise<{ status: number | null; stderr: string }>((done, fail) => {
        const child = spawnPython(["-c", probe], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
        let stderr = "";
        child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
        child.on("error", fail);
        child.on("close", (status) => done({ status, stderr }));
      });
      expect(run.status, run.stderr).toBe(0);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
    expect(seen).toEqual(["Bearer plain_key", "Basic xyz", "lin_api_raw", "per_call"]);
  }, 60000);
});
