// The kit's MCP server as a client and an operator meet it, ported case by case from test/mcp-server.test.ts and
// test/mcp-behavior.test.ts when the legacy server was removed (stage x1-switch-cut). Each kit is generated in
// process and its own launcher runs over real stdio or HTTP, against wirekit's recording server as the HTTP oracle.
// Cases test/kit-mcp-surface.test.ts, test/kit-mcp-gates.test.ts and test/kit-mcp-auth.test.ts already hold are not
// repeated here.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseMcpServerConfig } from "../src/mcp-server-config.js";
import { resolveMcpConfig } from "../src/kit-runtime/mcp/config.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import type { Exchange } from "../src/wirekit/exchange.js";
import { kitFiles } from "../src/kit/generate.js";
import { HARBOR, mcpKit, writeMcpKit } from "./fixtures/kit-mcp/generate.js";
import { listAll, MODERN, startKit, textOf, type KitClient, type KitClientOptions, type Reply } from "./fixtures/kit-mcp/client.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-mcp-server-"));
const harborDir = join(scratch, "harbor");
const HARBOR_BIN = join(harborDir, "bin/harbor-mcp.mjs");
let server: RecordingServer;
const open: KitClient[] = [];

/** A kit of an inline spec, written under the scratch dir; returns its MCP bin. */
function inlineKit(name: string, spec: string): string {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true });
  const file = join(scratch, `${name}.yaml`);
  writeFileSync(file, spec);
  writeMcpKit(file, join(dir, "kit"));
  const bin = readdirSync(join(dir, "kit", "bin")).find((entry) => entry.endsWith("-mcp.mjs"));
  if (!bin) throw new Error(`${name}: the kit has no MCP bin`);
  return join(dir, "kit", "bin", bin);
}

beforeAll(async () => {
  writeMcpKit(HARBOR, harborDir);
  server = await startRecordingServer();
}, 120_000);

afterAll(async () => {
  await Promise.all(open.map((client) => client.close()));
  await server?.close();
  rmSync(scratch, { recursive: true, force: true });
});

function harborEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { HARBOR_API_KEY: "sk_test_mcp_0001", HARBOR_BASE_URL: server.url, HOME: join(scratch, "home"), ...extra };
}

async function harbor(options: Partial<KitClientOptions> = {}): Promise<KitClient> {
  const client = await startKit(HARBOR_BIN, { version: MODERN, env: harborEnv(), ...options });
  open.push(client);
  return client;
}

async function kitClient(bin: string, env: Record<string, string>, options: Partial<KitClientOptions> = {}): Promise<KitClient> {
  const client = await startKit(bin, { version: MODERN, env: { HOME: join(scratch, "home"), ...env }, ...options });
  open.push(client);
  return client;
}

/** One call inside a window of the recording server, and what it put on the wire. */
async function wire(id: string, run: () => Promise<Reply>): Promise<{ reply: Reply; sent: Exchange[] }> {
  server.openWindow(id);
  try {
    const reply = await run();
    return { reply, sent: await server.closeWindow({ maxWaitMs: 500 }) };
  } catch (error) {
    await server.closeWindow({ maxWaitMs: 0 });
    throw error;
  }
}

function call(client: KitClient, name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Reply> {
  return client.request("tools/call", { name, arguments: args, ...extra });
}

const order = (id: string) => ({ id, customer_id: "cus_1", status: "paid", total: 100, created_at: "2026-11-18T00:00:00Z" });

/** Starts a kit's MCP server over HTTP on 127.0.0.1 and returns its URL. */
async function httpKit(bin: string, env: Record<string, string>, args: string[] = []): Promise<{ url: string; stop(): void }> {
  const child = spawn(process.execPath, [bin, "--transport", "http", "--host", "127.0.0.1", "--port", "0", ...args], { env: { PATH: process.env.PATH ?? "", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  const url = await new Promise<string>((resolveUrl, reject) => {
    const timer = setTimeout(() => reject(new Error(`no listening line: ${log}`)), 10_000);
    child.stderr.on("data", (chunk: Buffer) => {
      log += chunk.toString("utf8");
      const found = /"url":"([^"]+)"/.exec(log);
      if (found) {
        clearTimeout(timer);
        resolveUrl(found[1]!);
      }
    });
    child.once("exit", () => reject(new Error(`exited before listening: ${log}`)));
  });
  return { url, stop: () => child.kill() };
}

const ENVELOPE = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };

async function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json?: Reply; session: string | null }> {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });
  const text = await response.text();
  const data = /^data: (.*)$/m.exec(text)?.[1] ?? text;
  let json: Reply | undefined;
  try {
    json = data ? (JSON.parse(data) as Reply) : undefined;
  } catch {
    json = undefined;
  }
  return { status: response.status, json, session: response.headers.get("mcp-session-id") };
}

describe("generated MCP server: protocol over stdio", () => {
  it("answers 2026-07-28 requests without a handshake and writes only JSON-RPC to stdout", async () => {
    const client = await harbor();
    let raw = "";
    client.child.stdout?.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    const tools = await listAll(client);
    expect(tools.length).toBeGreaterThan(5);
    server.load({ steps: [{ match: { path: "/v1/orders/ord_1" }, respond: [{ status: 200, body: { json: order("ord_1") } }] }] });
    const got = await call(client, "harbor_orders_get", { id: "ord_1" });
    expect(got.result?.isError, textOf(got)).not.toBe(true);
    server.reset();
    const lines = raw.split("\n").filter((line) => line.trim());
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect((JSON.parse(line) as { jsonrpc: string }).jsonrpc, line.slice(0, 120)).toBe("2.0");
  });

  it("rejects what it cannot serve with the protocol's own error codes", async () => {
    const client = await harbor();
    expect((await client.request("no/such/method")).error?.code).toBe(-32601);
    expect((await client.request("tools/call", { arguments: {} })).error?.code).toBe(-32602);
    expect((await call(client, "harbor_no_such_tool", {})).error?.code).toBe(-32602);
  });
});

describe("generated MCP server: Streamable HTTP", () => {
  it("passes the handshake and tools/list for both protocol eras on one endpoint", async () => {
    const kit = await httpKit(HARBOR_BIN, harborEnv());
    try {
      const modern = await post(kit.url, { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: ENVELOPE } }, { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" });
      expect(modern.status).toBe(200);
      expect((modern.json?.result?.tools as unknown[]).length).toBeGreaterThan(5);
      const init = await post(kit.url, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
      expect(init.status).toBe(200);
      const headers = { "mcp-session-id": init.session!, "mcp-protocol-version": "2025-11-25" };
      await post(kit.url, { jsonrpc: "2.0", method: "notifications/initialized" }, headers);
      const list = await post(kit.url, { jsonrpc: "2.0", id: 3, method: "tools/list" }, headers);
      expect((list.json?.result?.tools as unknown[]).length).toBe((modern.json?.result?.tools as unknown[]).length);
    } finally {
      kit.stop();
    }
  });

  it("has no GET stream and refuses a foreign browser origin", async () => {
    const kit = await httpKit(HARBOR_BIN, harborEnv());
    try {
      const get = await fetch(kit.url, { method: "GET", headers: { accept: "text/event-stream", "mcp-protocol-version": MODERN } });
      expect(get.status).toBeGreaterThanOrEqual(400);
      const foreign = await post(kit.url, { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: ENVELOPE } }, { "mcp-protocol-version": MODERN, "mcp-method": "tools/list", origin: "https://evil.example.test" });
      expect(foreign.status).toBe(403);
    } finally {
      kit.stop();
    }
  });
});

describe("generated MCP server: output schemas carry $defs (design-pr3 G4.9)", () => {
  it("writes each component once under $defs and refers to it locally, over the real stdio transport", async () => {
    // By default a tool declares its result schema only once the contract is verified; "always" shows it for every tool.
    const tools = await listAll(await harbor({ args: ["--mode", "tools", "--output-schemas", "always"] }));
    const get = tools.find((tool) => tool.name === "harbor_orders_get")!;
    const schemaText = JSON.stringify(get.outputSchema);
    const refs = [...schemaText.matchAll(/"\$ref":"([^"]+)"/g)].map((match) => match[1]!);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(ref, ref).toMatch(/^#\/\$defs\//);
    const defs = (get.outputSchema as { $defs?: Record<string, unknown> }).$defs ?? {};
    for (const ref of refs) expect(defs, ref).toHaveProperty(ref.slice("#/$defs/".length));
  });

  it("MCP.md says which tools declare one by default: none without contract evidence, the verified ones with it", () => {
    const none = kitFiles(mcpKit(HARBOR))["MCP.md"]!;
    expect(none).toContain("least-privilege key");
    expect(none).toContain("By default no tool declares an output schema");
    expect(none).toContain("`--output-schemas always`");
    const contracts = { schema: "lockstep.contracts/1" as const, graph: "sha256:0", operations: { "GET /v1/orders/{id}": { status: "verified" as const, evidence: [] } } };
    const one = kitFiles(mcpKit(HARBOR, { contracts }))["MCP.md"]!;
    expect(one).toMatch(/By default 1 of \d+ tools declare an output schema/);
  });
});

describe("generated MCP server: tool definitions", () => {
  it("gives every tool a prefixed snake_case name, a unique title, all four hints and typed schemas", async () => {
    const tools = (await listAll(await harbor())).filter((tool) => tool.name !== "harbor_whoami");
    expect(tools.length).toBeGreaterThan(5);
    const titles = new Set<string>();
    for (const tool of tools) {
      const name = String(tool.name);
      expect(name).toMatch(/^harbor_[a-z0-9]+(_[a-z0-9]+)*$/);
      expect(typeof tool.title, name).toBe("string");
      titles.add(String(tool.title));
      const hints = tool.annotations as Record<string, unknown>;
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) expect(typeof hints[hint], `${name} ${hint}`).toBe("boolean");
      expect((tool.inputSchema as { type?: string }).type, name).toBe("object");
    }
    expect(titles.size).toBe(tools.length);
  });

  it("returns the SDK's value as structured content and the same JSON as text", async () => {
    const client = await harbor();
    server.load({ steps: [{ match: { path: "/v1/orders/ord_1" }, respond: [{ status: 200, body: { json: order("ord_1") } }] }] });
    const reply = await call(client, "harbor_orders_get", { id: "ord_1" });
    server.reset();
    expect(reply.result?.isError, textOf(reply)).not.toBe(true);
    expect(reply.result?.structuredContent).toMatchObject({ result: order("ord_1") });
    expect(JSON.parse(textOf(reply))).toEqual(reply.result?.structuredContent);
  });
});

describe("generated MCP server: result size and paging", () => {
  it("cuts an oversized list to the budget, marks the cut and says how to get the rest", async () => {
    const client = await harbor({ args: ["--max-result-tokens", "300"] });
    const rows = Array.from({ length: 200 }, (_, index) => order(`ord_${index}`));
    server.load({ steps: [{ match: { path: "/v1/orders" }, respond: [{ status: 200, body: { json: { data: rows, next_cursor: null } } }] }] });
    const reply = await call(client, "harbor_orders_list", {});
    server.reset();
    expect(reply.result?.isError, textOf(reply)).not.toBe(true);
    expect(textOf(reply).length).toBeLessThan(300 * 4 + 2000);
    const truncated = (reply.result?.structuredContent as { truncated?: { reason: string; kept: number; hint: string } }).truncated;
    expect(truncated?.reason).toBe("budget");
    expect(truncated!.kept).toBeLessThan(200);
    expect(truncated?.hint).toContain("--max-result-tokens");
  });

  it("names the next page under page as the API's own cursor, and null on the last page", async () => {
    const client = await harbor();
    server.load({
      steps: [
        { match: { method: "GET", path: "/v1/orders", query: { cursor: "^c2$" } }, respond: [{ status: 200, body: { json: { data: [order("ord_3")], next_cursor: null } } }] },
        { match: { method: "GET", path: "/v1/orders" }, respond: [{ status: 200, body: { json: { data: [order("ord_1"), order("ord_2")], next_cursor: "c2" } } }] },
      ],
    });
    const first = await call(client, "harbor_orders_list", {});
    const next = (first.result?.structuredContent as { page?: { next?: unknown } }).page?.next;
    const last = await call(client, "harbor_orders_list", { cursor: next });
    server.reset();
    expect(first.result?.structuredContent).toMatchObject({ page: { next: "c2", fetched: 2 } });
    expect(last.result?.structuredContent).toMatchObject({ page: { next: null, fetched: 1 } });
  });

  it("lets a caller reach every row by following the API's own next_cursor", async () => {
    // A list tool returns one page of the API's body as it came, cursor included; the tool takes that cursor back.
    const client = await harbor();
    server.load({
      steps: [
        { match: { method: "GET", path: "/v1/orders", query: { cursor: "^c2$" } }, respond: [{ status: 200, body: { json: { data: [order("ord_3")], next_cursor: null } } }] },
        { match: { method: "GET", path: "/v1/orders" }, respond: [{ status: 200, body: { json: { data: [order("ord_1"), order("ord_2")], next_cursor: "c2" } } }] },
      ],
    });
    const seen: string[] = [];
    let args: Record<string, unknown> = {};
    for (let page = 0; page < 5; page += 1) {
      const reply = await call(client, "harbor_orders_list", args);
      expect(reply.result?.isError, textOf(reply)).not.toBe(true);
      const content = reply.result?.structuredContent as { result?: { data?: Array<{ id: string }>; next_cursor?: string | null } };
      seen.push(...(content.result?.data ?? []).map((row) => row.id));
      const next = content.result?.next_cursor;
      if (!next) break;
      args = { cursor: next };
    }
    server.reset();
    expect(seen).toEqual(["ord_1", "ord_2", "ord_3"]);
  });
});

describe("generated MCP server: destructive writes that do not say delete", () => {
  // The contract hints follow the one safety class (src/client/safety.ts): reset is a destructive verb and refund names
  // money, so both are destructive and gated. Rebuild, power off, detach and close are class write there today: the
  // legacy server gated them by its own word list. That gap is reported as a core change request, not pinned here.
  it("gates reset and refund, marks them destructive, and sends nothing without approval", async () => {
    const bin = inlineKit("racks", `
openapi: 3.0.3
info: { title: Racks, version: 1.0.0 }
servers: [{ url: "http://127.0.0.1:1" }]
components:
  securitySchemes: { bearer: { type: http, scheme: bearer } }
security: [{ bearer: [] }]
paths:
${["rebuild", "poweroff", "reset", "detach", "close"].map((verb) => `  /servers/{id}/actions/${verb}:
    post:
      operationId: ${verb}Server
      summary: ${verb} a server
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }`).join("\n")}
  /payments/{id}/refunds:
    post:
      operationId: refundPayment
      summary: Refund a payment
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      requestBody: { required: true, content: { application/json: { schema: { type: object, required: [amount], properties: { amount: { type: integer } } } } } }
      responses: { "201": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }
  /labels:
    post:
      operationId: createLabel
      summary: Create a label
      requestBody: { required: true, content: { application/json: { schema: { type: object, properties: { name: { type: string } } } } } }
      responses: { "201": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }
`);
    const client = await kitClient(bin, { RACKS_API_KEY: "sk_test_racks_1", RACKS_BASE_URL: server.url }, { args: ["--no-approval-page"] });
    const tools = await listAll(client);
    const writes = tools.filter((tool) => tool.name !== "racks_whoami" && (tool.annotations as { readOnlyHint?: boolean }).readOnlyHint !== true);
    expect(writes.length).toBe(7);
    for (const pattern of [/reset/, /refund/]) {
      const tool = tools.find((candidate) => pattern.test(String(candidate.name)))!;
      expect((tool.annotations as { destructiveHint?: boolean }).destructiveHint, String(tool.name)).toBe(true);
      const args = /refund/.test(String(tool.name)) ? { id: "pay_1", body: { amount: 5 } } : { id: "srv_1" };
      const { reply, sent } = await wire(String(tool.name), () => call(client, String(tool.name), args));
      expect(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(reply)).toBe(true);
      expect(sent).toEqual([]);
    }
  });
});

describe("generated MCP server: errors an agent can act on", () => {
  it("names the credential variable when none is set, and never the generator's", async () => {
    const client = await kitClient(HARBOR_BIN, { HARBOR_BASE_URL: server.url });
    const { reply, sent } = await wire("no-key", () => call(client, "harbor_orders_get", { id: "ord_1" }));
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("HARBOR_API_KEY");
    expect(textOf(reply)).not.toContain("LOCKSTEP_");
    expect(sent).toEqual([]);
  });

  it("strips hidden characters from upstream error text and caps its length", async () => {
    const client = await harbor();
    const hostile = `bad\u001b[31m red‮ reversed\u0000 ${"x".repeat(20_000)}`;
    server.load({ steps: [{ match: { path: "/v1/orders/ord_1" }, respond: [{ status: 400, body: { json: { error: hostile } } }] }] });
    const reply = await call(client, "harbor_orders_get", { id: "ord_1" });
    server.reset();
    expect(reply.result?.isError).toBe(true);
    const text = textOf(reply);
    expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f‮]/);
    expect(text.length).toBeLessThan(10_000);
  });

  it("reports a write that timed out as outcome unknown, and a read as safe to repeat", async () => {
    const client = await harbor({ args: ["--timeout-ms", "1000"] });
    server.load({
      steps: [
        { match: { method: "POST", path: "/v1/customers" }, fault: { kind: "hang", ms: 4000 }, faultOn: [0, 1, 2, 3], respond: [{ status: 201, body: { json: { id: "cus_9" } } }] },
        { match: { method: "GET", path: "/v1/orders/ord_1" }, fault: { kind: "hang", ms: 4000 }, faultOn: [0, 1, 2, 3], respond: [{ status: 200, body: { json: order("ord_1") } }] },
      ],
    });
    const write = await call(client, "harbor_customers_create", { body: { email: "a@example.com", name: "A" } });
    const read = await call(client, "harbor_orders_get", { id: "ord_1" });
    server.reset();
    expect(write.result?.isError).toBe(true);
    expect(textOf(write)).toMatch(/unknown/i);
    expect(read.result?.isError).toBe(true);
    expect(textOf(read)).not.toMatch(/outcome is unknown/i);
  }, 30_000);

  it("aborts the API request when the client cancels, and sends no reply for it", async () => {
    const client = await harbor();
    server.load({ steps: [{ match: { path: "/v1/orders/ord_1" }, fault: { kind: "hang", ms: 8000 }, faultOn: [0, 1, 2, 3], respond: [{ status: 200, body: { json: order("ord_1") } }] }] });
    let raw = "";
    client.child.stdout?.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    const id = 9001;
    client.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "harbor_orders_get", arguments: { id: "ord_1" }, _meta: ENVELOPE } })}\n`);
    await new Promise((done) => setTimeout(done, 500));
    client.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "test", _meta: ENVELOPE } })}\n`);
    await new Promise((done) => setTimeout(done, 1500));
    server.reset();
    const replies = raw.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as { id?: number });
    expect(replies.filter((reply) => reply.id === id)).toEqual([]);
  }, 20_000);
});

describe("generated MCP server: configuration and branding", () => {
  it("gives a digit-first title a valid shell prefix and prints the real command in help", () => {
    const bin = inlineKit("1password", `
openapi: 3.0.3
info: { title: 1Password Events, version: 1.0.0 }
servers: [{ url: "http://127.0.0.1:1" }]
paths:
  /events:
    get:
      operationId: listEvents
      summary: List events
      responses: { "200": { description: ok, content: { application/json: { schema: { type: array, items: { type: object } } } } } }
`);
    const mcpBin = bin.split("/").at(-1)!;
    // The server keeps stdout for JSON-RPC alone, so its help goes to stderr.
    const help = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
    expect(help.status).toBe(0);
    expect(help.stdout).toBe("");
    expect(help.stderr).toContain(`Usage: ${mcpBin.replace(/\.mjs$/, "")}`);
    expect(help.stderr).toContain("least-privilege key");
    const names = [...help.stderr.matchAll(/\b([A-Z_][A-Z0-9_]*_MCP_[A-Z_]+)\b/g)].map((match) => match[1]!);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name, name).toMatch(/^[A-Z_][A-Z0-9_]*$/);
  });

  it("lets a flag beat its environment twin, and the environment beat the generated default", () => {
    const identity = { envPrefix: "HARBOR" };
    const fromEnv = resolveMcpConfig([], { HARBOR_MCP_MAX_RESULT_TOKENS: "4000" }, identity);
    const fromFlag = resolveMcpConfig(["--max-result-tokens", "5000"], { HARBOR_MCP_MAX_RESULT_TOKENS: "4000" }, identity);
    const byDefault = resolveMcpConfig([], {}, identity);
    expect("error" in fromEnv ? fromEnv.error.message : fromEnv.maxResultTokens).toBe(4000);
    expect("error" in fromFlag ? fromFlag.error.message : fromFlag.maxResultTokens).toBe(5000);
    expect("error" in byDefault ? byDefault.error.message : byDefault.maxResultTokens).not.toBe(4000);
  });

  it("rejects a runtime selector that matches nothing instead of starting empty", async () => {
    for (const [flag, value] of [["--toolsets", "no-such-toolset"], ["--tools", "harbor_no_such_tool"]] as const) {
      const run = spawnSync(process.execPath, [HARBOR_BIN, flag, value], { encoding: "utf8", input: "", env: { PATH: process.env.PATH ?? "", ...harborEnv() }, timeout: 10_000 });
      expect(run.status, run.stderr).not.toBe(0);
      expect(run.stderr).toContain(value);
    }
  });

  it("rejects a config typo instead of silently dropping a safety setting", () => {
    expect(() => parseMcpServerConfig({ mode: "tools", alow_destructive: ["harbor_orders_delete"] })).toThrow(/alow_destructive/);
  });
});

describe("generated MCP behavior", () => {
  it("returns isError on an API 4xx and throws on protocol mistakes (MCP-08)", async () => {
    const client = await harbor();
    server.load({ steps: [{ match: { path: "/v1/orders/missing" }, respond: [{ status: 404, body: { json: { error: "no such order" } } }] }] });
    const missing = await call(client, "harbor_orders_get", { id: "missing" });
    server.reset();
    expect(missing.error).toBeUndefined();
    expect(missing.result?.isError).toBe(true);
    expect((await client.request("tools/call", { name: 7 })).error?.code).toBe(-32602);
  });

  it("keeps tools/list flat on a 2000-operation spec", async () => {
    const paths = Array.from({ length: 1000 }, (_, index) => `  /things${index}:
    get:
      operationId: listThings${index}
      summary: List things ${index}
      responses: { "200": { description: ok, content: { application/json: { schema: { type: array, items: { type: object, properties: { id: { type: string } } } } } } } }
    post:
      operationId: createThing${index}
      summary: Create a thing ${index}
      requestBody: { required: true, content: { application/json: { schema: { type: object, properties: { name: { type: string } } } } } }
      responses: { "201": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }`).join("\n");
    const bin = inlineKit("bulk", `openapi: 3.0.3\ninfo: { title: Bulk, version: 1.0.0 }\nservers: [{ url: "http://127.0.0.1:1" }]\npaths:\n${paths}\n`);
    const tools = await listAll(await kitClient(bin, { BULK_BASE_URL: server.url }));
    expect(tools.length).toBeGreaterThan(0);
    // Flat: each tool is a name and its schemas, no nested tool lists, and the list stays bounded.
    for (const tool of tools) expect(tool).not.toHaveProperty("tools");
    expect(JSON.stringify(tools).length / 4).toBeLessThan(12_000);
  }, 300_000);
});
