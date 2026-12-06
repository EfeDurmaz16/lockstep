// The MCP server the contract renderer writes (stage m1-mcp-front), run from the generated kit's own launcher over
// real stdio, against the recording server as the HTTP oracle: every request a call causes is on the wire or it was
// not sent.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { bodyText, type Exchange } from "../src/wirekit/exchange.js";
import { NonceLog, seal, unseal } from "../src/kit-runtime/mcp/gate.js";
import { createApprovalDesk, TooManyApprovals } from "../src/kit-runtime/mcp/approval.js";
import { MAX_STREAM_EVENTS } from "../src/kit-runtime/mcp/app.js";
import { applyFields } from "../src/kit-runtime/mcp/results.js";
import { HARBOR, writeMcpKit } from "./fixtures/kit-mcp/generate.js";
import { jwt, signer, startAuthServer, type AuthServer } from "./fixtures/kit-mcp/issuer.js";
import { listAll, MODERN, startKit, textOf, type KitClient, type KitClientOptions, type Reply } from "./fixtures/kit-mcp/client.js";

const VAULT = resolve("test/fixtures/kit-mcp/vault.yaml");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-mcp-"));
const vaultDir = join(scratch, "vault");
const harborDir = join(scratch, "harbor");
const VAULT_BIN = join(vaultDir, "bin/vault-mcp.mjs");
const HARBOR_BIN = join(harborDir, "bin/harbor-mcp.mjs");
let server: RecordingServer;
const open: KitClient[] = [];

beforeAll(async () => {
  writeMcpKit(VAULT, vaultDir);
  writeMcpKit(HARBOR, harborDir);
  server = await startRecordingServer();
}, 120_000);

afterAll(async () => {
  await Promise.all(open.map((client) => client.close()));
  await server?.close();
  rmSync(scratch, { recursive: true, force: true });
});

function vaultEnv(): Record<string, string> {
  return { VAULT_API_KEY: "test-key", VAULT_BASE_URL: server.url, HOME: join(scratch, "home") };
}

async function vault(options: Partial<KitClientOptions> = {}): Promise<KitClient> {
  const client = await startKit(VAULT_BIN, { version: MODERN, env: vaultEnv(), ...options });
  open.push(client);
  return client;
}

/** One call inside a window of the recording server, and what it put on the wire. */
async function wire(id: string, call: () => Promise<Reply>): Promise<{ reply: Reply; sent: Exchange[] }> {
  server.openWindow(id);
  try {
    const reply = await call();
    return { reply, sent: await server.closeWindow({ maxWaitMs: 500 }) };
  } catch (error) {
    await server.closeWindow({ maxWaitMs: 0 });
    throw error;
  }
}

function call(client: KitClient, name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Reply> {
  return client.request("tools/call", { name, arguments: args, ...extra });
}

function files(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files(path, out);
    else out.push(path);
  }
  return out;
}

describe("the kit's MCP server starts from its own files", () => {
  it("serves with the vendored package and no node_modules above the kit", async () => {
    expect(existsSync(join(vaultDir, "agent/runtime/node_modules/@modelcontextprotocol/server/package.json"))).toBe(true);
    for (let dir = dirname(vaultDir); dir !== dirname(dir); dir = dirname(dir)) expect(existsSync(join(dir, "node_modules")), dir).toBe(false);
    const client = await vault({ version: "2025-11-25" });
    const tools = await listAll(client);
    expect(tools.map((tool) => tool.name)).toContain("vault_items_list");
  });

  it("holds no hand-written mcp.ts and no LOCKSTEP_ variable", () => {
    for (const dir of [vaultDir, harborDir]) {
      const all = files(dir);
      expect(all.filter((path) => path.endsWith("/mcp.ts"))).toEqual([]);
      expect(all.filter((path) => readFileSync(path, "utf8").includes("LOCKSTEP_")).map((path) => path.slice(dir.length))).toEqual([]);
    }
  });
});

describe("what each protocol revision sees", () => {
  it("gives a 2025-03-26 client no title and no outputSchema, and a 2025-11-25 client both", async () => {
    const old = await listAll(await startKit(HARBOR_BIN, { version: "2025-03-26", env: { HARBOR_API_KEY: "k", HARBOR_BASE_URL: server.url } }).then((client) => (open.push(client), client)));
    expect(old.length).toBeGreaterThan(5);
    for (const tool of old) {
      expect(tool, String(tool.name)).not.toHaveProperty("title");
      expect(tool, String(tool.name)).not.toHaveProperty("outputSchema");
    }
    const current = await listAll(await startKit(HARBOR_BIN, { version: "2025-11-25", env: { HARBOR_API_KEY: "k", HARBOR_BASE_URL: server.url } }).then((client) => (open.push(client), client)));
    expect(current.map((tool) => tool.name)).toEqual(old.map((tool) => tool.name));
    expect(current.filter((tool) => typeof tool.title !== "string").map((tool) => tool.name)).toEqual([]);
    expect(current.filter((tool) => typeof tool.outputSchema !== "object").map((tool) => tool.name)).toEqual([]);
  });

  it("returns structuredContent that fits the declared schema for whoami and for an empty (204) result", async () => {
    const client = await vault({ capabilities: { elicitation: {} } });
    const tools = await listAll(client);
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    const schemaOf = (name: string) => ajv.compile(tools.find((tool) => tool.name === name)?.outputSchema as Record<string, unknown>);
    const who = await call(client, "vault_whoami", {});
    const whoSchema = schemaOf("vault_whoami");
    expect(whoSchema(who.result?.structuredContent), JSON.stringify(whoSchema.errors)).toBe(true);
    expect(JSON.parse(textOf(who))).toEqual(who.result?.structuredContent);
    server.load({ steps: [{ match: { method: "DELETE", path: "/items/it_5" }, respond: [{ status: 204 }] }] });
    const ask = await call(client, "vault_items_delete", { id: "it_5" });
    const key = Object.keys(ask.result?.inputRequests as Record<string, unknown>)[0]!;
    const done = await wire("empty-result", () => call(client, "vault_items_delete", { id: "it_5" }, { inputResponses: { [key]: { action: "accept", content: { approve: true } } }, requestState: ask.result?.requestState }));
    expect(done.sent).toHaveLength(1);
    const deleteSchema = schemaOf("vault_items_delete");
    expect(done.reply.result?.structuredContent).toMatchObject({ result: null, status: 204 });
    expect(deleteSchema(done.reply.result?.structuredContent), JSON.stringify(deleteSchema.errors)).toBe(true);
    expect(JSON.parse(textOf(done.reply))).toEqual(done.reply.result?.structuredContent);
    server.reset();
  });

  it("lists exactly the snapshot it shipped (mcp/tools.snapshot.json)", async () => {
    const snapshot = JSON.parse(readFileSync(join(harborDir, "mcp/tools.snapshot.json"), "utf8")) as { tools: Array<Record<string, unknown>> };
    const live = await listAll(await startKit(HARBOR_BIN, { version: MODERN, env: { HARBOR_API_KEY: "k", HARBOR_BASE_URL: server.url } }).then((client) => (open.push(client), client)));
    const pick = (tool: Record<string, unknown>) => ({ name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema, outputSchema: tool.outputSchema, annotations: tool.annotations });
    const fromSnapshot = snapshot.tools.map(pick);
    const operations = live.filter((tool) => fromSnapshot.some((entry) => entry.name === tool.name)).map(pick);
    expect(operations).toEqual(fromSnapshot);
    expect(live.length - operations.length).toBe(1);
  });
});

describe("calls", () => {
  it("answers an unknown tool with -32602 and the nearest names", async () => {
    const reply = await call(await vault(), "vault_item_list", {});
    expect(reply.error?.code).toBe(-32602);
    expect((reply.error?.data as { suggestions?: string[] }).suggestions).toContain("vault_items_list");
  });

  it("does not list a raw text body operation and refuses it as unknown", async () => {
    const client = await vault();
    expect((await listAll(client)).map((tool) => tool.name)).not.toContain("vault_notes_create");
    const { reply, sent } = await wire("notes", () => call(client, "vault_notes_create", { body: "hello" }));
    expect(reply.error?.code).toBe(-32602);
    expect(sent).toEqual([]);
  });

  // lockstep check on Resend: the tool took a file field's text and the SDK refused it, so nothing was sent.
  it("sends a multipart file field given as text as a file part", async () => {
    const dir = join(scratch, "imports");
    const spec = join(scratch, "imports.yaml");
    writeFileSync(spec, `openapi: 3.0.3
info: { title: Imports, version: "1.0.0" }
servers: [{ url: "https://api.imports.test" }]
paths:
  /imports:
    post:
      operationId: createImport
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema:
              type: object
              required: [file]
              properties:
                file: { type: string, format: binary }
                note: { type: string }
      responses: { "201": { description: ok, content: { application/json: { schema: { type: object } } } } }
`);
    writeMcpKit(spec, dir);
    const bin = join(dir, "bin", readdirSync(join(dir, "bin")).find((name) => name.endsWith("-mcp.mjs"))!);
    const client = await startKit(bin, { version: MODERN, env: { IMPORTS_BASE_URL: server.url, HOME: join(scratch, "home") } });
    open.push(client);
    const tool = String((await listAll(client)).find((entry) => String(entry.name).includes("create"))!.name);
    server.load({ steps: [{ match: { method: "POST", path: "/imports" }, respond: [{ status: 201, body: { json: { id: "imp_1" } } }] }] });
    try {
      const { reply, sent } = await wire("imports", () => call(client, tool, { body: { file: "email\nada@example.com", note: "first" } }));
      expect(reply.result?.isError, textOf(reply)).not.toBe(true);
      expect(sent).toHaveLength(1);
      const text = bodyText(sent[0]!.request);
      expect(text).toMatch(/Content-Disposition: form-data; name="file"; filename="file"\r\nContent-Type: application\/octet-stream\r\n\r\nemail\nada@example.com\r\n/);
      expect(text).toMatch(/name="note"\r\n\r\nfirst\r\n/);
    } finally {
      server.reset();
    }
  });

  it("refuses an argument past a bound with its path and sends nothing", async () => {
    const client = await vault();
    for (const [name, args, path] of [
      ["vault_items_create", { body: { name: "box", options: { retries: 9 } } }, "options/retries"],
      ["vault_items_create", { body: { name: "box", options: { label: "x".repeat(11) } } }, "options/label"],
      ["vault_items_list", { limit: 1000 }, "limit"],
    ] as const) {
      const { reply, sent } = await wire(`bound-${path}`, () => call(client, name, args));
      expect(reply.result?.isError, textOf(reply)).toBe(true);
      expect(textOf(reply)).toContain(path);
      expect(sent).toEqual([]);
    }
  });

  it("keeps a drifted response inside the declared outputSchema, as unvalidated", async () => {
    const client = await vault({ args: ["--output-schemas", "always"] });
    const tools = await listAll(client);
    const schema = tools.find((tool) => tool.name === "vault_items_get")?.outputSchema as Record<string, unknown>;
    expect(schema).toBeDefined();
    const validate = new Ajv2020({ strict: false, allErrors: true }).compile(schema);
    server.load({ steps: [{ match: { method: "GET", path: "/items/it_1" }, respond: [{ status: 200, body: { json: { id: "it_1", name: "box", size: 3 } } }] }, { match: { method: "GET", path: "/items/it_2" }, respond: [{ status: 200, body: { json: { id: 7, size: "big" } } }] }] });
    const good = await call(client, "vault_items_get", { id: "it_1" });
    expect(validate(good.result?.structuredContent), JSON.stringify(validate.errors)).toBe(true);
    expect(good.result?.structuredContent).toMatchObject({ result: { id: "it_1" } });
    const drifted = await call(client, "vault_items_get", { id: "it_2" });
    const content = drifted.result?.structuredContent as Record<string, unknown>;
    expect(content).not.toHaveProperty("result");
    expect(content.unvalidated).toEqual({ id: 7, size: "big" });
    expect(Array.isArray(content.drift) && content.drift.length > 0).toBe(true);
    expect(validate(content), JSON.stringify(validate.errors)).toBe(true);
    server.reset();
  });

  it("drains a stream into events and cuts it at the event cap", async () => {
    const client = await vault();
    const events = (count: number): string => Array.from({ length: count }, (_, index) => `id: ${index}\nevent: tick\ndata: {"n":${index}}\n\n`).join("");
    server.load({ steps: [{ match: { method: "GET", path: "/events" }, respond: [{ status: 200, headers: { "content-type": "text/event-stream" }, body: { text: events(3) } }, { status: 200, headers: { "content-type": "text/event-stream" }, body: { text: events(MAX_STREAM_EVENTS + 50) } }] }] });
    const short = await call(client, "vault_events_list", {});
    expect(short.result?.isError, textOf(short)).not.toBe(true);
    expect(JSON.stringify(short.result?.structuredContent)).toContain('"n":2');
    const long = await call(client, "vault_events_list", {});
    const text = JSON.stringify(long.result?.structuredContent);
    expect(text).toContain(`"n":${MAX_STREAM_EVENTS - 1}`);
    expect(text).not.toContain(`"n":${MAX_STREAM_EVENTS}}`);
    expect(text).toContain("truncated");
    server.reset();
  });

  it("answers an old tool name through its alias with a warning", async () => {
    const tablePath = join(vaultDir, "agent/table/items.json");
    const original = readFileSync(tablePath, "utf8");
    const table = JSON.parse(original) as { operations: Array<{ mcp: { tool: string; aliases?: string[] } }> };
    table.operations.find((row) => row.mcp.tool === "vault_items_list")!.mcp.aliases = ["vault_list_items"];
    writeFileSync(tablePath, JSON.stringify(table));
    try {
      const client = await vault();
      server.load({ steps: [{ match: { method: "GET", path: "/items" }, respond: [{ status: 200, body: { json: { data: [] } } }] }] });
      const reply = await call(client, "vault_list_items", {});
      expect(reply.result?.isError, textOf(reply)).not.toBe(true);
      const warnings = JSON.stringify((reply.result?.structuredContent as { warnings?: unknown }).warnings ?? []);
      expect(warnings).toContain("vault_list_items is an old name for vault_items_list");
    } finally {
      writeFileSync(tablePath, original);
      server.reset();
    }
  });
});

describe("approval: money and delete never run on the model's say-so", () => {
  const approval = (approve: boolean) => ({ action: "accept", content: { approve } });

  it("asks through the client (2026-07-28), sends nothing on decline, once on approve, and refuses reused state", async () => {
    const client = await vault({ capabilities: { elicitation: {} } });
    server.load({ steps: [{ match: { method: "DELETE", path: "/items/it_1" }, respond: [{ status: 204 }] }] });
    const ask = await wire("ask", () => call(client, "vault_items_delete", { id: "it_1" }));
    expect(ask.sent).toEqual([]);
    expect(ask.reply.result?.resultType).toBe("input_required");
    const state = ask.reply.result?.requestState as string;
    const key = Object.keys(ask.reply.result?.inputRequests as Record<string, unknown>)[0]!;
    const declined = await wire("decline", () => call(client, "vault_items_delete", { id: "it_1" }, { inputResponses: { [key]: approval(false) }, requestState: state }));
    expect(declined.reply.result?.isError).toBe(true);
    expect(textOf(declined.reply)).toContain("declined");
    expect(declined.sent).toEqual([]);

    const again = await call(client, "vault_items_delete", { id: "it_1" });
    const fresh = again.result?.requestState as string;
    const approved = await wire("approve", () => call(client, "vault_items_delete", { id: "it_1" }, { inputResponses: { [key]: approval(true) }, requestState: fresh }));
    expect(approved.reply.result?.isError, textOf(approved.reply)).not.toBe(true);
    expect(approved.sent.map((exchange) => `${exchange.request.method} ${exchange.request.path}`)).toEqual(["DELETE /items/it_1"]);
    const reused = await wire("reuse", () => call(client, "vault_items_delete", { id: "it_1" }, { inputResponses: { [key]: approval(true) }, requestState: fresh }));
    expect(reused.reply.result?.isError).toBe(true);
    expect(reused.sent).toEqual([]);
    const otherArgs = await call(client, "vault_items_delete", { id: "it_1" });
    const moved = await wire("other-args", () => call(client, "vault_items_delete", { id: "it_2" }, { inputResponses: { [key]: approval(true) }, requestState: otherArgs.result?.requestState }));
    expect(moved.reply.result?.isError).toBe(true);
    expect(moved.sent).toEqual([]);
    server.reset();
  });

  it("asks a 2025-11-25 client with an elicitation request and sends nothing when the human declines", async () => {
    const client = await vault({ version: "2025-11-25", capabilities: { elicitation: {} }, answer: (method) => (method === "elicitation/create" ? { action: "decline" } : {}) });
    const { reply, sent } = await wire("legacy-decline", () => call(client, "vault_payments_create", { body: { amount: 500, currency: "EUR" } }));
    expect(client.serverRequests.map((request) => request.method)).toEqual(["elicitation/create"]);
    expect(reply.result?.isError).toBe(true);
    expect(sent).toEqual([]);
  });

  it("refuses without a form or page, and no tool argument grants consent", async () => {
    const client = await vault({ args: ["--no-approval-page"] });
    for (const args of [{ body: { amount: 500, currency: "EUR" } }, { body: { amount: 500, currency: "EUR" }, approval_id: "made-up" }, { body: { amount: 500, currency: "EUR" }, approve: true }]) {
      const { reply, sent } = await wire(`refuse-${Object.keys(args).length}`, () => call(client, "vault_payments_create", args));
      expect(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(reply)).toBe(true);
      expect(sent).toEqual([]);
    }
  });

  it("writes the approval link to its log, never into the result a model reads, and sends nothing until a human approves", async () => {
    const client = await vault();
    const { reply, sent } = await wire("page", () => call(client, "vault_items_delete", { id: "it_9" }));
    expect(reply.result?.isError).toBe(true);
    expect(sent).toEqual([]);
    // A model that holds the link can fetch the page and approve its own call (PR 7 review): the result names the id only.
    const id = approvalIdOf(reply);
    expect(textOf(reply)).toContain(id);
    const url = approvalUrl(client, id);
    expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/[^/]+/${id}$`));
    const { origin, pathname } = new URL(url);
    expect(JSON.stringify(reply)).not.toContain(origin);
    expect(JSON.stringify(reply)).not.toContain(pathname.split("/")[1]!);
  });

  it("the page refuses a wrong token and a foreign origin, and an approval runs only the exact arguments, once", async () => {
    const client = await vault();
    const asked = await call(client, "vault_items_delete", { id: "it_7" });
    const id = approvalIdOf(asked);
    const url = approvalUrl(client, id);
    const page = await (await fetch(url)).text();
    const token = /name="token" value="([^"]+)"/.exec(page)?.[1];
    expect(token).toBeTruthy();
    const post = (body: Record<string, string>, headers: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(body).toString() });

    expect((await post({ token: "not-the-token", decision: "approve" })).status).toBe(403);
    expect((await post({ token: token!, decision: "approve" }, { origin: "http://evil.test" })).status).toBe(403);
    // Neither refused POST approved anything.
    const early = await wire("early", () => call(client, "vault_items_delete", { id: "it_7", approval_id: id }));
    expect(textOf(early.reply)).toMatch(/still waiting/);
    expect(early.sent).toEqual([]);

    expect((await post({ token: token!, decision: "approve" })).status).toBe(200);
    server.load({ steps: [{ match: { method: "DELETE", path: "/items/it_7" }, respond: [{ status: 204 }] }] });
    const moved = await wire("moved", () => call(client, "vault_items_delete", { id: "it_8", approval_id: id }));
    expect(moved.reply.result?.isError).toBe(true);
    expect(moved.sent).toEqual([]);
    const ran = await wire("ran", () => call(client, "vault_items_delete", { id: "it_7", approval_id: id }));
    expect(ran.reply.result?.isError, textOf(ran.reply)).not.toBe(true);
    expect(ran.sent.map((exchange) => `${exchange.request.method} ${exchange.request.path}`)).toEqual(["DELETE /items/it_7"]);
    const again = await wire("again", () => call(client, "vault_items_delete", { id: "it_7", approval_id: id }));
    expect(again.reply.result?.isError).toBe(true);
    expect(again.sent).toEqual([]);
    // A used approval is gone from the desk, page and all.
    expect((await fetch(url)).status).toBe(404);
    server.reset();
  });
});

describe("the approval desk stays bounded", () => {
  const ask = (tool: string) => ({ tool, request: { class: "destructive" as const, reason: "DELETE method", confirm: "yes" as const, summary: "DELETE /items/1", argsDigest: `sha256:${tool}` }, arguments: "{}" });

  it("refuses a new approval past its cap, and makes room as approvals expire or are used", async () => {
    let clock = 1_000_000;
    const desk = createApprovalDesk({ maxOpen: 2, ttlMs: 60_000, now: () => clock });
    try {
      const first = await desk.open(ask("a"));
      await desk.open(ask("b"));
      await expect(desk.open(ask("c"))).rejects.toBeInstanceOf(TooManyApprovals);
      // A declined-by-expiry approval is dropped: the desk has room again.
      clock += 60_001;
      expect(desk.consume(first.id, "a", "sha256:a")).toBe("declined");
      expect(desk.consume(first.id, "a", "sha256:a")).toBe("unknown");
      await desk.open(ask("c"));
      await desk.open(ask("d"));
      await expect(desk.open(ask("e"))).rejects.toBeInstanceOf(TooManyApprovals);
    } finally {
      await desk.close();
    }
  });
});

/** The approval id an approval_required result hands the model. */
function approvalIdOf(reply: Reply): string {
  const id = (JSON.parse(textOf(reply)) as { error?: { approval?: { id?: string } } }).error?.approval?.id;
  if (!id) throw new Error(`no approval id in ${textOf(reply)}`);
  return id;
}

/** The approval link the server wrote to its log for one approval id. */
function approvalUrl(client: KitClient, id: string): string {
  for (const line of client.stderr().split("\n")) {
    if (!line.startsWith("{")) continue;
    const event = JSON.parse(line) as { event?: string; id?: string; url?: string };
    if (event.event === "approval-requested" && event.id === id && event.url) return event.url;
  }
  throw new Error(`no approval-requested line for ${id} in: ${client.stderr()}`);
}

describe("sealed approval state", () => {
  const key = new Uint8Array(32).fill(7);
  const state = { tool: "vault_items_delete", argsDigest: "sha256:abc", exp: Date.now() + 60_000, nonce: "n1" };

  it("opens only the exact text it minted, before expiry, once", () => {
    const text = seal(state, key);
    expect(unseal(text, key, Date.now())).toMatchObject({ tool: "vault_items_delete" });
    const [version, payload, mac] = text.split(".") as [string, string, string];
    const forged = Buffer.from(JSON.stringify({ ...state, tool: "vault_payments_create" })).toString("base64url");
    expect(unseal(`${version}.${forged}.${mac}`, key, Date.now())).toBeUndefined();
    expect(unseal(`${text}!!`, key, Date.now())).toBeUndefined();
    expect(unseal(`${version}.${payload}.${mac}=`, key, Date.now())).toBeUndefined();
    expect(unseal(text, new Uint8Array(32).fill(8), Date.now())).toBeUndefined();
    expect(unseal(text, key, state.exp + 1)).toBeUndefined();
    const used = new NonceLog();
    expect(unseal(text, key, Date.now(), used)).toBeDefined();
    expect(unseal(text, key, Date.now(), used)).toBeUndefined();
  });
});

describe("with no token check the HTTP transport serves loopback only", () => {
  it("refuses another host at start, by flag and by env, before it listens", async () => {
    const { spawnSync } = await import("node:child_process");
    const start = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [VAULT_BIN, "--transport", "http", "--port", "0", ...args], { env: { PATH: process.env.PATH ?? "", ...vaultEnv(), ...env }, encoding: "utf8", timeout: 10_000 });
    for (const run of [start(["--host", "0.0.0.0"]), start([], { VAULT_MCP_HOST: "192.168.1.10" })]) {
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('"event":"start-failed"');
      expect(run.stderr).toContain("with no bearer token check");
      expect(run.stderr).not.toContain('"event":"listening"');
    }
  });
});

/** Starts the Vault kit's MCP server over HTTP on 127.0.0.1 and returns its URL and its stderr so far. */
async function httpVault(args: string[]): Promise<{ url: string; log: () => string; stop(): void }> {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [VAULT_BIN, "--transport", "http", "--host", "127.0.0.1", "--port", "0", ...args], { env: { PATH: process.env.PATH ?? "", ...vaultEnv() }, stdio: ["ignore", "pipe", "pipe"] });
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
  return { url, log: () => log, stop: () => child.kill() };
}

describe("behind the bearer token check (design-pr7 5.15)", () => {
  const AUDIENCE = "https://vault-mcp.example.test/mcp";
  let issuer: AuthServer;
  const key = signer("rsa-http", "RS256");
  const token = (claims: Record<string, unknown> = {}) => jwt(key, { iss: issuer.issuer, sub: "user-1", aud: AUDIENCE, exp: Math.floor(Date.now() / 1000) + 300, scope: "vault:read", ...claims });
  beforeAll(async () => {
    issuer = await startAuthServer();
    issuer.keys.push(key.jwk);
  });
  afterAll(async () => {
    await issuer?.close();
  });

  it("refuses a request with no token or a bad one, serves the resource metadata, and calls upstream with its own credential only", async () => {
    const kit = await httpVault(["--auth-server", issuer.issuer, "--audience", AUDIENCE, "--auth-scopes", "vault:read"]);
    try {
      expect(kit.log()).toContain(`accepts bearer tokens from ${issuer.issuer} only`);
      const post = (body: { method: string; params?: { name?: string; [key: string]: unknown }; [key: string]: unknown }, headers: Record<string, string> = {}) => fetch(kit.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": MODERN, "mcp-method": body.method, ...(body.params?.name ? { "mcp-name": body.params.name } : {}), ...headers },
        body: JSON.stringify(body),
      });
      const envelope = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
      const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: envelope } };
      const bare = await post(list);
      expect(bare.status).toBe(401);
      const challenge = bare.headers.get("www-authenticate") ?? "";
      expect(challenge).toMatch(/^Bearer /);
      expect(challenge).toContain('resource_metadata="https://vault-mcp.example.test/.well-known/oauth-protected-resource/mcp"');
      const wrongAudience = await post(list, { authorization: `Bearer ${token({ aud: "https://other.example.test/mcp" })}` });
      expect(wrongAudience.status).toBe(401);
      expect(wrongAudience.headers.get("www-authenticate")).toContain('error="invalid_token"');
      const noScope = await post(list, { authorization: `Bearer ${token({ scope: "vault:other" })}` });
      expect(noScope.status).toBe(403);
      expect(noScope.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
      expect(noScope.headers.get("www-authenticate")).toContain("vault:read");
      const metadata = await fetch(new URL("/.well-known/oauth-protected-resource/mcp", kit.url));
      expect(metadata.status).toBe(200);
      expect(await metadata.json()).toMatchObject({ resource: AUDIENCE, authorization_servers: [issuer.issuer], scopes_supported: ["vault:read"] });
      const bearer = token();
      const listed = await post(list, { authorization: `Bearer ${bearer}` });
      expect(listed.status).toBe(200);
      const { reply, sent } = await wire("http-token", async () => {
        const response = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "vault_items_list", arguments: {}, _meta: envelope } }, { authorization: `Bearer ${bearer}` });
        expect(response.status).toBe(200);
        const text = await response.text();
        return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as Reply;
      });
      expect(reply.error).toBeUndefined();
      expect(sent.length).toBeGreaterThan(0);
      for (const exchange of sent) {
        const upstream = JSON.stringify(exchange.request.headers);
        expect(upstream).toContain("test-key");
        expect(upstream).not.toContain(bearer);
      }
    } finally {
      kit.stop();
    }
  });

  it("listens on another host only behind the token check, and needs an audience for it", async () => {
    const { resolveMcpConfig } = await import("../src/kit-runtime/mcp/config.js");
    const identity = { envPrefix: "VAULT" };
    const lan = resolveMcpConfig(["--transport", "http", "--host", "0.0.0.0", "--auth-server", issuer.issuer, "--public-url", AUDIENCE], {}, identity);
    expect("error" in lan ? lan.error.message : lan.host).toBe("0.0.0.0");
    const unchecked = resolveMcpConfig(["--transport", "http", "--host", "0.0.0.0"], {}, identity);
    expect("error" in unchecked && unchecked.error.reason).toBe("config_invalid");
    const noAudience = resolveMcpConfig(["--transport", "http", "--auth-server", issuer.issuer], {}, identity);
    expect("error" in noAudience ? noAudience.error.message : "").toContain("audience");
    const plainIssuer = resolveMcpConfig(["--transport", "http", "--auth-server", "http://issuer.example.test", "--public-url", AUDIENCE], {}, identity);
    expect("error" in plainIssuer ? plainIssuer.error.message : "").toContain("https");
    const kitDefaults = resolveMcpConfig(["--transport", "http", "--public-url", AUDIENCE], {}, identity, { authorization: { servers: [issuer.issuer], scopes: ["vault:read"] } });
    expect("error" in kitDefaults ? undefined : kitDefaults.authorization).toEqual({ servers: [issuer.issuer], scopes: ["vault:read"] });
  });
});

describe("2025-era clients over HTTP keep a session", () => {
  it("opens a session, answers in it, refuses an unknown session and an oversized body", async () => {
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, [VAULT_BIN, "--transport", "http", "--host", "127.0.0.1", "--port", "0"], { env: { PATH: process.env.PATH ?? "", ...vaultEnv() }, stdio: ["ignore", "pipe", "pipe"] });
    try {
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
      });
      const post = async (body: unknown, headers: Record<string, string> = {}) => {
        const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
        const text = await response.text();
        const data = /^data: (.*)$/m.exec(text)?.[1] ?? text;
        let json: Reply | undefined;
        try {
          json = data ? (JSON.parse(data) as Reply) : undefined;
        } catch {
          json = undefined;
        }
        return { status: response.status, session: response.headers.get("mcp-session-id"), json };
      };
      const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
      expect(init.status).toBe(200);
      expect(init.session).toMatch(/^[0-9a-f-]{36}$/);
      const headers = { "mcp-session-id": init.session!, "mcp-protocol-version": "2025-11-25" };
      await post({ jsonrpc: "2.0", method: "notifications/initialized" }, headers);
      const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, headers);
      expect((list.json?.result?.tools as unknown[]).length).toBeGreaterThan(3);
      const stranger = await post({ jsonrpc: "2.0", id: 3, method: "tools/list" }, { ...headers, "mcp-session-id": "00000000-0000-4000-8000-000000000000" });
      expect(stranger.status).toBe(404);
      const big = await post(`{"jsonrpc":"2.0","id":4,"method":"tools/list","params":{"pad":"${"x".repeat(4 * 1024 * 1024 + 10)}"}}`, headers);
      expect(big.status).toBe(413);
    } finally {
      child.kill();
    }
  });
});

// Ported from the legacy test/mcp-server.test.ts ("fields on wrapped results").
describe("fields on wrapped results", () => {
  const server = { server: { id: 42, name: "web", status: "running", created: "2026-01-01T00:00:00Z" } };
  const things = { items: [{ id: "a", name: "A", notes: "x" }, { id: "b", name: "B", notes: "y" }], total: 2 };

  it("projects inside {server: {...}} and {items: [...], total}", () => {
    expect(applyFields(server, ["id", "name"])).toEqual({ value: { server: { id: 42, name: "web" } }, unknown: [] });
    expect(applyFields(server, ["server.name"])).toEqual({ value: { server: { name: "web" } }, unknown: [] });
    expect(applyFields(things, ["id"], ["items"])).toEqual({ value: { items: [{ id: "a" }, { id: "b" }], total: 2 }, unknown: [] });
  });

  it("never answers an unknown field with an empty result: it names the field and keeps the rest", () => {
    expect(applyFields(server, ["nope"])).toEqual({ value: server, unknown: ["nope"] });
    expect(applyFields(things, ["id", "colour"], ["items"])).toEqual({ value: { items: [{ id: "a" }, { id: "b" }], total: 2 }, unknown: ["colour"] });
    expect(applyFields({ items: [], total: 0 }, ["id"], ["items"])).toEqual({ value: { items: [], total: 0 }, unknown: [] });
  });
});
