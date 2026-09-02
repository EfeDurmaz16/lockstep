import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { spawnSyncPython } from "../src/python-floor.js";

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

function compileKit(dir: string): void {
  const source = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  writeFileSync(join(dir, "sdk.js"), source);
}

async function sentAuth(Client: new (opts: object) => { me: { list: () => Promise<unknown> } }, opts: object): Promise<Record<string, string>> {
  let captured: Record<string, string> = {};
  const original = globalThis.fetch;
  const fakeFetch: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    captured = Object.fromEntries(request.headers.entries());
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  globalThis.fetch = fakeFetch;
  try {
    await new Client({ baseUrl: "http://stub", ...opts }).me.list();
  } finally {
    globalThis.fetch = original;
  }
  return captured;
}

describe("auth header control", () => {
  it("sends a scheme-carrying token verbatim and lets constructor headers override", async () => {
    const ir = parseOpenApi("h", SPEC);
    const dir = mkdtempSync(join(tmpdir(), "auth-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    compileKit(dir);
    const mod = await import(pathToFileURL(join(dir, "sdk.js")).href);
    const Client = mod.HClient;

    expect((await sentAuth(Client, { token: "plain_key" })).authorization).toBe("Bearer plain_key");
    expect((await sentAuth(Client, { token: "Basic xyz" })).authorization).toBe("Basic xyz");
    expect((await sentAuth(Client, { token: "oauth_x", headers: { Authorization: "lin_api_raw" } })).authorization).toBe("lin_api_raw");
  }, 60000);

  it("applies the same rules in the Python client", () => {
    const ir = parseOpenApi("h", SPEC);
    const dir = mkdtempSync(join(tmpdir(), "authpy-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const probe = `
import httpx, json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
import sdk

seen = []

def send(request):
    seen.append(request.headers.get("authorization"))
    return httpx.Response(200, json={}, request=request)

transport = httpx.Client(transport=httpx.MockTransport(send))
sdk.HClient("http://stub", token="plain_key", http_client=transport).me.list()
sdk.HClient("http://stub", token="Basic xyz", http_client=transport).me.list()
sdk.HClient("http://stub", token="oauth_x", headers={"Authorization": "lin_api_raw"}, http_client=transport).me.list()
transport.close()
print(json.dumps(seen))
`;
    const run = spawnSyncPython(["-c", probe], { encoding: "utf8", env: { ...process.env, UV_CACHE_DIR: "/tmp/lockstep-uv-cache" } });
    expect(run.status, String(run.stderr)).toBe(0);
    expect(JSON.parse(String(run.stdout).trim())).toEqual(["Bearer plain_key", "Basic xyz", "lin_api_raw"]);
  }, 60000);
});
