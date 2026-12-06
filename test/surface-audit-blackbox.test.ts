// PR 9 stage A2: the black box half of the surface audit. Help layouts (cobra, commander, click, clap, oclif and
// Lockstep's own), then Lockstep's own generated MCP server and CLI from a Harbor kit written into a temp folder:
// tools/list over stdio, the help crawl, and call mode against a real recording server (no mocked HTTP).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { crawlHelp, listMcp, mergeListed, parseHelp, replyOf, rpcLines, toolEntry } from "../src/surface-audit/blackbox.js";
import { auditSurface } from "../src/surface-audit/index.js";
import type { SurfaceEntry } from "../src/surface-audit/types.js";
import { writeGenerated } from "../src/write.js";
import { specView, viewKit } from "./helpers/kit-gen.js";

const HELP = resolve("test/fixtures/surface-audit/blackbox/help");
const help = (name: string): string => readFileSync(join(HELP, name), "utf8");

describe("parseHelp", () => {
  it("reads cobra: Available Commands without help and completion, local flags without the global section", () => {
    const root = parseHelp(help("cobra-root.txt"));
    expect(root.recognized).toBe(true);
    expect(root.commands.map((command) => command.name)).toEqual(["notes", "tags"]);
    const leaf = parseHelp(help("cobra-leaf.txt"));
    expect(leaf.commands).toEqual([]);
    expect(leaf.flags).toEqual([
      { flag: "--title", takesValue: true, required: true, description: "the title (required)" },
      { flag: "--pinned", takesValue: false, required: false, description: "pin the note" },
    ]);
  });

  it("reads commander, click, clap and oclif layouts", () => {
    expect(parseHelp(help("commander.txt")).commands.map((command) => command.name)).toEqual(["send", "list"]);
    expect(parseHelp(help("click.txt")).commands.map((command) => command.name)).toEqual(["create", "delete"]);
    const clap = parseHelp(help("clap.txt"));
    expect(clap.commands.map((command) => command.name)).toEqual(["create", "list"]);
    expect(clap.flags).toEqual([{ flag: "--token", takesValue: true, required: false, description: "API token" }]);
    expect(parseHelp(help("oclif.txt")).commands.map((command) => command.name)).toEqual(["notes", "notes:create"]);
  });

  it("reads Lockstep's own kit CLI: groups packed on one line with their counts, a Groups section, a type column", () => {
    const root = parseHelp("Groups and commands:\n  customers (4) orders (5) whoami\n\nAlso:\n  search <words>             find a command\n");
    expect(root.commands.map((command) => command.name)).toEqual(["customers", "orders", "whoami"]);
    const group = parseHelp("Groups:\n  items                      2 commands\n\nCommands:\n  create                     Create an order\n");
    expect(group.commands.map((command) => command.name)).toEqual(["items", "create"]);
    const leaf = parseHelp("Flags:\n  --status                   enum: draft|paid\n  --pinned                   boolean\n  --name                     string (required)  the name\n\nGlobal flags: --help --all\n");
    expect(leaf.flags.map(({ flag, takesValue, required }) => ({ flag, takesValue, required }))).toEqual([
      { flag: "--status", takesValue: true, required: false },
      { flag: "--pinned", takesValue: false, required: false },
      { flag: "--name", takesValue: true, required: true },
    ]);
  });

  it("a help text with no commands or flags section is not recognized", () => {
    expect(parseHelp(help("unknown.txt")).recognized).toBe(false);
  });
});

describe("MCP JSON-RPC lines", () => {
  it("modern is one request, legacy starts with initialize; replies are found by id among log lines", () => {
    expect(rpcLines("modern", "tools/list", {}).id).toBe(1);
    const legacy = rpcLines("legacy", "tools/list", {});
    expect(legacy.id).toBe(2);
    expect(legacy.text.split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { method: string }).method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    expect(replyOf('{"event":"listening"}\n{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}\n', 2)?.result).toEqual({ tools: [] });
  });

  it("a listed tool keeps its hints and schemas, and merges into a static entry by name", () => {
    const listed = toolEntry({ name: "API-get-user", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, annotations: { readOnlyHint: true }, outputSchema: { type: "object" } });
    expect(listed).toMatchObject({ name: "API-get-user", source: "listed", hints: { readOnly: true }, inputs: [{ name: "id", required: true, type: "string" }], unlinked: "not-observed" });
    const declared: SurfaceEntry = { kind: "tool", name: "get-user", inputs: [], requests: ["rq_1"], source: "bundled-spec" };
    const merged = mergeListed([declared], [listed]);
    expect(merged.entries).toHaveLength(1);
    expect(merged.entries[0]).toMatchObject({ name: "get-user", requests: ["rq_1"], hints: { readOnly: true } });
    expect(merged.listedNames.get("get-user")).toBe("API-get-user");
  });
});

describe("Lockstep's own generated MCP server and CLI, as a black box", () => {
  let dir: string;
  const runtime = createRuntimeContext({ cwd: tmpdir(), processEnv: process.env, cacheDir: join(tmpdir(), "lockstep-surface-blackbox-cache") });
  const spec = resolve("examples/harbor/openapi.yaml");

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "lockstep-surface-kit-"));
    writeGenerated(dir, viewKit(specView("harbor", readFileSync(spec, "utf8"))).files);
  });
  afterAll(async () => {
    await runtime.workspace.dispose().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists every tool over stdio with its annotations", async () => {
    const listed = await listMcp({ kind: "mcp-stdio", command: join(dir, "bin/harbor-mcp.mjs"), args: [] }, runtime);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    // The 12 Harbor operations and the kit's own harbor_whoami.
    expect(listed.listed.entries).toHaveLength(13);
    expect(listed.listed.era).toBe("modern");
    const list = listed.listed.entries.find((entry) => entry.name === "harbor_customers_list");
    expect(list).toMatchObject({ kind: "tool", source: "listed", hints: { readOnly: true, destructive: false } });
    expect(list?.outputSchema).toBeDefined();
  });

  it("crawls the CLI's help: resources, then each command with its flags", async () => {
    const crawled = await crawlHelp({ kind: "cli", bin: join(dir, "bin/harbor.mjs") }, runtime);
    expect(crawled.ok).toBe(true);
    if (!crawled.ok) return;
    const names = crawled.listed.entries.map((entry) => entry.name).sort();
    expect(names).toEqual(["customers create", "customers get", "customers list", "customers update", "health get", "orders add-item", "orders create", "orders get", "orders list", "orders list-items", "shipments create", "shipments get"]);
    // The command's own flags, each with its type in a column; --all and --limit are global flags, left out.
    const list = crawled.listed.entries.find((entry) => entry.name === "orders list");
    expect(list?.inputs.map((input) => input.flag)).toEqual(["--cursor", "--page-size", "--status", "--sort"]);
    expect(list?.inputs.every((input) => input.type === undefined)).toBe(true);
    const create = crawled.listed.entries.find((entry) => entry.name === "orders create");
    expect(create?.inputs.find((input) => input.flag === "--customer-id")).toMatchObject({ required: true });
  });

  it("a binary that does not start is blackbox-failed, with the reason", async () => {
    const report = await auditSurface({ kind: "cli", label: "nothing", blackbox: { kind: "cli", bin: join(dir, "bin/no-such-bin") } }, runtime);
    expect(report.audited).toBe(false);
    expect(report.notAudited?.code).toBe("blackbox-failed");
  });

  it("call mode: each read-only tool is called once against a recording server, its requests observed", async () => {
    const report = await auditSurface(
      {
        kind: "mcp",
        label: "harbor-mcp",
        blackbox: { kind: "mcp-stdio", command: join(dir, "bin/harbor-mcp.mjs"), args: [], baseUrlEnv: "HARBOR_BASE_URL", credentialEnv: "HARBOR_API_KEY" },
        reference: (await import("../src/read/reference.js")).referenceFromSpec((await import("../src/read/spec-view.js")).loadSpecView([spec])),
        contract: openContract(spec),
      },
      runtime,
    );
    expect(report.inventory.mode.blackbox).toBe("call");
    // Every tool whose readOnlyHint is true was called; each reached the GET its spec operation names. The kit's own
    // harbor_whoami is read-only too and names no operation: it is called and sends nothing.
    const observed = report.inventory.entries.filter((entry) => entry.requests.length > 0);
    const readOnly = report.inventory.entries.filter((entry) => entry.hints?.readOnly === true && entry.name !== "harbor_whoami");
    expect(observed.map((entry) => entry.name).sort()).toEqual(readOnly.map((entry) => entry.name).sort());
    const facts = report.inventory.model.requests.filter((fact) => fact.provenance.verb === "observed");
    expect(facts.every((fact) => fact.verb === "GET")).toBe(true);
    expect(facts.map((fact) => fact.shape)).toContain("GET /v1/customers");
    // Lockstep's own server agrees with its spec and its own output schemas: nothing to report.
    expect(report.audited).toBe(true);
    expect(report.findings).toEqual([]);
    // Write tools were never called, so the operations they reach are listed as a fact, not as drift.
    expect(report.facts.map((fact) => fact.kind)).toEqual(["operations-without-entry"]);
  });
});
