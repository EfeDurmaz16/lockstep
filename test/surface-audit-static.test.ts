// Stage A1 of PR 9 (design 6.2): every DeclRule finds its entries on the framework snippets of
// test/fixtures/surface-audit (at least two fixtures per rule, one with a parent chain where the framework has
// one), and buildInventory links each entry to the requests its handler sends.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { forbiddenWordIn } from "../src/org/report/wording.js";
import { programFactsOf } from "../src/read/index.js";
import { ambientCounts } from "../src/runtime/ambient.js";
import { DECL_RULES } from "../src/surface-audit/decl/index.js";
import { matchDeclarations, parseOptionFlags } from "../src/surface-audit/decl/match.js";
import { buildInventory } from "../src/surface-audit/static.js";
import type { SurfaceInventory } from "../src/surface-audit/types.js";
import { SURFACE_CODES, SURFACE_WORDING, surfaceSentence, type SurfaceWordingFacts } from "../src/surface-audit/wording.js";

const FIXTURES = "test/fixtures/surface-audit";

/** Rule id to its fixtures and the entry names each must give. A name with a space is a command under a parent. */
const EXPECTED: Record<string, Array<{ dir: string; names: string[] }>> = {
  "mcp-ts-sdk-tool": [
    { dir: "mcp-ts-sdk-tool/basic", names: ["delete_note", "get_note", "server_version"] },
    { dir: "mcp-ts-sdk-tool/modules", names: ["archive_note", "list_notes"] },
  ],
  "mcp-ts-sdk-register": [
    { dir: "mcp-ts-sdk-register/basic", names: ["create_task", "get_task"] },
    { dir: "mcp-ts-sdk-register/local", names: ["add", "missing_handler"] },
  ],
  "fastmcp-ts-addtool": [
    { dir: "fastmcp-ts-addtool/basic", names: ["get_forecast", "ping"] },
    { dir: "fastmcp-ts-addtool/handler-ref", names: ["delete_alert", "list_alerts"] },
  ],
  "mcp-python-decorator": [
    { dir: "mcp-python-decorator/fastmcp", names: ["drop_note", "get_note", "word_count"] },
    { dir: "mcp-python-decorator/standalone", names: ["list_tickets", "show_ticket"] },
  ],
  "mcp-go-newtool": [
    { dir: "mcp-go-newtool/basic", names: ["get_note", "purge_notes"] },
    { dir: "mcp-go-newtool/registry", names: ["echo", "list_users"] },
  ],
  "stainless-tool-file": [
    { dir: "stainless-tool-file/basic", names: ["create_customers", "retrieve_customers"] },
    { dir: "stainless-tool-file/js", names: ["list_invoices"] },
  ],
  "speakeasy-tool-file": [
    { dir: "speakeasy-tool-file/basic", names: ["customers-create", "customers-get"] },
    { dir: "speakeasy-tool-file/single", names: ["health-check"] },
  ],
  "domain-tool-descriptor": [
    { dir: "domain-tool-descriptor/basic", names: ["get-user"] },
    { dir: "domain-tool-descriptor/multi", names: ["explain-site", "rename-site"] },
  ],
  "cobra-command": [
    { dir: "cobra-command/chain", names: ["note create", "note list", "version"] },
    { dir: "cobra-command/flat", names: ["ping"] },
  ],
  "urfave-cli-command": [
    { dir: "urfave-cli-command/v2", names: ["task done", "task list"] },
    { dir: "urfave-cli-command/v3", names: ["about", "balance"] },
  ],
  "commander-command": [
    { dir: "commander-command/chain", names: ["note create", "note list", "whoami"] },
    { dir: "commander-command/addcommand", names: ["tag delete"] },
    { dir: "commander-command/extra-typings", names: ["domains create"] },
  ],
  "oclif-command": [
    { dir: "oclif-command/topics", names: ["issue", "issue create"] },
    { dir: "oclif-command/base", names: ["login"] },
  ],
  "click-command": [
    { dir: "click-command/groups", names: ["board archive-board", "board list", "version"] },
    { dir: "click-command/single", names: ["purge-cache", "sync"] },
  ],
  "typer-command": [
    { dir: "typer-command/apps", names: ["users delete-user", "users list", "version"] },
    { dir: "typer-command/single", names: ["refresh", "show"] },
  ],
};

describe("DeclRules on framework snippets", () => {
  it("every rule has at least two fixtures, and every tree framework one with a parent chain", () => {
    for (const rule of DECL_RULES) {
      const cases = EXPECTED[rule.id];
      expect(cases?.length, rule.id).toBeGreaterThanOrEqual(2);
      if (rule.parent && rule.parent !== "class-file-path") expect(cases!.some((entry) => entry.names.some((name) => name.includes(" "))), rule.id).toBe(true);
    }
    expect(Object.keys(EXPECTED).sort()).toEqual(DECL_RULES.map((rule) => rule.id).sort());
  });

  it("each fixture carries a header naming its source and license, and no more than 60 lines", () => {
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
    for (const file of walk(FIXTURES).filter((path) => /\.(ts|js|py|go)$/.test(path))) {
      const text = readFileSync(file, "utf8");
      expect(text.split("\n").length, file).toBeLessThanOrEqual(60);
      expect(/Synthetic fixture written for Lockstep/.test(text.split("\n").slice(0, 3).join("\n")), file).toBe(true);
    }
  });

  for (const [ruleId, cases] of Object.entries(EXPECTED)) {
    for (const { dir, names } of cases) {
      it(`${ruleId} finds ${names.join(", ")} in ${dir}`, async () => {
        const { facts } = await programFactsOf(join(FIXTURES, dir));
        const found = matchDeclarations(facts).filter((match) => match.rule === ruleId);
        expect(found.map((match) => match.name).sort()).toEqual(names);
        // The other rules find nothing of their own here: one framework per fixture.
        expect(matchDeclarations(facts).filter((match) => match.rule !== ruleId).map((match) => `${match.rule} ${match.name}`)).toEqual([]);
      });
    }
  }

  it("reads descriptions, hints and inputs where the framework declares them", async () => {
    const at = async (dir: string) => matchDeclarations((await programFactsOf(join(FIXTURES, dir))).facts);
    const ts = await at("mcp-ts-sdk-tool/basic");
    const getNote = ts.find((match) => match.name === "get_note")!;
    expect(getNote.description).toBe("Get one note by id");
    expect(getNote.hints).toEqual({ readOnly: true });
    expect(getNote.inputs).toEqual([{ name: "id", required: true, type: "string" }]);
    const go = await at("mcp-go-newtool/basic");
    expect(go.find((match) => match.name === "get_note")).toMatchObject({ description: "Get a note", hints: { readOnly: true }, inputs: [{ name: "id", required: true, type: "string" }] });
    const py = await at("mcp-python-decorator/fastmcp");
    expect(py.find((match) => match.name === "drop_note")).toMatchObject({ description: "Delete a note", hints: { destructive: true }, inputs: [{ name: "note_id", required: true }, { name: "force", required: false }] });
    const cobra = await at("cobra-command/chain");
    expect(cobra.find((match) => match.name === "note create")!.inputs).toEqual([{ name: "folder", flag: "--folder", required: true, type: "string" }]);
    const commander = await at("commander-command/chain");
    expect(commander.find((match) => match.name === "note create")!.inputs).toEqual([
      { name: "title", required: true },
      { name: "folder", flag: "-f, --folder", required: false },
      { name: "owner", flag: "--owner", required: true },
    ]);
    const typed = await at("commander-command/extra-typings");
    expect(typed.find((match) => match.name === "domains create")!.inputs).toEqual([
      { name: "name", flag: "--name", required: false },
      { name: "region", flag: "--region", required: false },
      { name: "tls", flag: "--tls", required: true },
    ]);
    const urfave = await at("urfave-cli-command/v2");
    expect(urfave.find((match) => match.name === "task done")!.inputs).toEqual([{ name: "note", flag: "--note", required: true, type: "string" }]);
    const oclif = await at("oclif-command/topics");
    expect(oclif.find((match) => match.name === "issue create")).toMatchObject({ description: "Create an issue", inputs: [{ name: "label", required: false }, { name: "project", required: true }, { name: "title", required: true }] });
    const click = await at("click-command/groups");
    expect(click.find((match) => match.name === "board archive-board")!.inputs).toEqual([{ name: "board_id", required: true }, { name: "force", flag: "--force", required: true }]);
  });

  it("commander option specs parse as the v1 docs-check cli-source.ts parsed them (values recorded before its deletion)", () => {
    const flag = (flags: string[], takesValue: boolean, optionalValue = false, variadic = false) => ({ flags, takesValue, optionalValue, variadic });
    expect(["-f, --folder <id>", "--dry-run", "-n, --name [value...]", "--tls <mode>", "-V, --version"].map(parseOptionFlags)).toEqual([
      flag(["-f", "--folder"], true),
      flag(["--dry-run"], false),
      flag(["-n", "--name"], true, true, true),
      flag(["--tls"], true),
      flag(["-V", "--version"], false),
    ]);
  });
});

function shapes(inventory: SurfaceInventory, name: string): string[] {
  const entry = inventory.entries.find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`no entry ${name} in ${inventory.entries.map((candidate) => candidate.name).join(", ")}`);
  const byId = new Map(inventory.model.requests.map((fact) => [fact.id, fact]));
  return [...new Set(entry.requests.map((id) => byId.get(id)?.shape ?? `missing ${id}`))].sort();
}

function unlinked(inventory: SurfaceInventory, name: string): string | undefined {
  return inventory.entries.find((candidate) => candidate.name === name)?.unlinked;
}

describe("buildInventory links entries to the requests their handlers send", () => {
  it("MCP TypeScript SDK: lambdas, named handlers, a local-only tool, a missing handler, an env-overridable default host", async () => {
    const { inventory, read } = await buildInventory({ kind: "mcp", label: "notes", root: join(FIXTURES, "mcp-ts-sdk-tool/basic") });
    expect(inventory.surface).toBe("mcp:notes");
    expect(inventory.mode).toEqual({ static: true, blackbox: "none" });
    expect(shapes(inventory, "get_note")).toEqual(["GET /v1/notes/{}"]);
    expect(shapes(inventory, "delete_note")).toEqual(["DELETE /v1/notes/{}"]);
    expect(unlinked(inventory, "server_version")).toBe("local-only");
    expect(inventory.defaultHosts).toEqual([{ url: "https://api.notes.example.test", host: "api.notes.example.test", at: { file: "src/index.ts", line: 6 }, envOverride: "NOTES_API_URL" }]);
    // The returned read is the inventory's: every id an entry names is a fact of its model.
    for (const entry of inventory.entries) for (const id of entry.requests) expect(read.model.requests.some((fact) => fact.id === id)).toBe(true);
    const local = await buildInventory({ kind: "mcp", label: "calc", root: join(FIXTURES, "mcp-ts-sdk-register/local") });
    expect(unlinked(local.inventory, "add")).toBe("local-only");
    expect(unlinked(local.inventory, "missing_handler")).toBe("handler-not-found");
  });

  it("follows a handler through helpers and imported functions (Python, Speakeasy, netlify-style descriptors)", async () => {
    const py = await buildInventory({ kind: "mcp", label: "tickets", root: join(FIXTURES, "mcp-python-decorator/standalone") });
    expect(shapes(py.inventory, "list_tickets")).toEqual(["GET /v3/tickets"]);
    expect(shapes(py.inventory, "show_ticket")).toEqual(["GET /v3/tickets/{}"]);
    const speakeasy = await buildInventory({ kind: "mcp", label: "acme", root: join(FIXTURES, "speakeasy-tool-file/basic") });
    expect(shapes(speakeasy.inventory, "customers-create")).toEqual(["POST /v1/customers"]);
    expect(shapes(speakeasy.inventory, "customers-get")).toEqual(["GET /v1/customers/{}"]);
    const descriptors = await buildInventory({ kind: "mcp", label: "hosting", root: join(FIXTURES, "domain-tool-descriptor/basic") });
    expect(shapes(descriptors.inventory, "get-user")).toEqual(["GET /api/v1/user"]);
    expect(descriptors.inventory.defaultHosts.map((host) => host.url)).toEqual(["https://api.hosting.example.test"]);
  });

  it("links a Stainless tool to its metadata table row when the handler only calls the SDK client", async () => {
    const { inventory } = await buildInventory({ kind: "mcp", label: "acme", root: join(FIXTURES, "stainless-tool-file/basic") });
    expect(shapes(inventory, "create_customers")).toEqual(["POST /v1/customers"]);
    expect(shapes(inventory, "retrieve_customers")).toEqual(["GET /v1/customers/{}"]);
  });

  it("links commands under their parents (cobra, urfave/cli, commander, oclif, click, typer)", async () => {
    const cobra = await buildInventory({ kind: "cli", label: "notes", root: join(FIXTURES, "cobra-command/chain") });
    expect(shapes(cobra.inventory, "note create")).toEqual(["POST /v1/notes"]);
    expect(shapes(cobra.inventory, "note list")).toEqual(["GET /v1/notes"]);
    expect(unlinked(cobra.inventory, "version")).toBe("local-only");
    // var apiURL = "https://...": a base URL default by its name, with no env read beside it.
    expect(cobra.inventory.defaultHosts).toEqual([{ url: "https://api.notes.example.test", host: "api.notes.example.test", at: { file: "cmd/root.go", line: 11 } }]);
    const urfave = await buildInventory({ kind: "cli", label: "tasks", root: join(FIXTURES, "urfave-cli-command/v2") });
    expect(shapes(urfave.inventory, "task done")).toEqual(["POST /v2/tasks/{}/done"]);
    const commander = await buildInventory({ kind: "cli", label: "tagger", root: join(FIXTURES, "commander-command/addcommand") });
    expect(shapes(commander.inventory, "tag delete")).toEqual(["DELETE /v1/tags/{}"]);
    const oclif = await buildInventory({ kind: "cli", label: "issues", root: join(FIXTURES, "oclif-command/topics") });
    expect(shapes(oclif.inventory, "issue create")).toEqual(["POST /v1/issues"]);
    const click = await buildInventory({ kind: "cli", label: "boards", root: join(FIXTURES, "click-command/groups") });
    expect(shapes(click.inventory, "board archive-board")).toEqual(["POST /v1/boards/{}/archive"]);
    const typer = await buildInventory({ kind: "cli", label: "people", root: join(FIXTURES, "typer-command/apps") });
    expect(shapes(typer.inventory, "users delete-user")).toEqual(["DELETE /v1/users/{}"]);
    expect(unlinked(typer.inventory, "version")).toBe("local-only");
  });

  it("turns a spec the source ships and reads at run time into one entry per operation", async () => {
    const { inventory } = await buildInventory({ kind: "mcp", label: "notes", root: join(FIXTURES, "bundled-spec/local") });
    expect(inventory.bundledSpec).toEqual({ file: "scripts/notes-openapi.json", operations: 3, specVersion: "2.0.0" });
    expect(inventory.entries.map((entry) => [entry.name, entry.source])).toEqual([
      ["list-notes", "bundled-spec"],
      ["create-note", "bundled-spec"],
      ["get-note", "bundled-spec"],
    ]);
    expect(shapes(inventory, "get-note")).toEqual(["GET /v1/notes/{}"]);
  });
});

describe("surface wording and module rules", () => {
  const SAMPLE: { [C in keyof SurfaceWordingFacts]: SurfaceWordingFacts[C] } = {
    "LS-SURF-CALLS-DEPRECATED": { kind: "tool", entry: "get_note", request: "GET /v1/notes/{id}", reference: "the spec" },
    "LS-SURF-CALLS-UNKNOWN": { kind: "command", entry: "note purge", request: "DELETE /v1/notes", reference: "the spec" },
    "LS-SURF-VERB-DIFFERS": { kind: "tool", entry: "rename", request: "POST /v1/sites/{id}", referenceVerb: "PUT", reference: "the spec" },
    "LS-SURF-PATH-DIFFERS": { kind: "tool", entry: "get_team", request: "GET /v1/team/{id}", referenceRequest: "GET /v1/teams/{id}", reference: "the spec" },
    "LS-SURF-HINT-CONTRADICTS": { entry: "delete_note", hint: "readOnlyHint", value: true, request: "DELETE /v1/notes/{id}" },
    "LS-SURF-DEAD-DEFAULT-HOST": { url: "https://api.old.example.test", outcome: "a DNS error" },
    "LS-SURF-OUTPUT-SCHEMA": { entry: "get_note", detail: "/title must be string" },
    "LS-SURF-OPS-WITHOUT-ENTRY": { reached: 24, total: 79, reference: "the spec" },
  };

  it("has one template per rule code of design 4.7, with no em dash and no judgment word", () => {
    expect(SURFACE_CODES).toHaveLength(8);
    for (const code of SURFACE_CODES) {
      const sentence = surfaceSentence(code, SAMPLE[code] as never);
      for (const text of [sentence, SURFACE_WORDING[code].title]) {
        expect(text.includes("\u2014"), code).toBe(false);
        expect(forbiddenWordIn(text), `${code}: ${text}`).toBeUndefined();
      }
    }
    expect(surfaceSentence("LS-SURF-OPS-WITHOUT-ENTRY", SAMPLE["LS-SURF-OPS-WITHOUT-ENTRY"])).toBe("24 of 79 operations in the spec are reached by a tool or command; 55 are not.");
  });

  it("src/surface-audit holds no ambient authority, no yaml import and no em dash", () => {
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
    for (const file of walk("src/surface-audit").filter((path) => path.endsWith(".ts"))) {
      const text = readFileSync(file, "utf8");
      expect(ambientCounts(file, text), file).toEqual({});
      expect(/from "yaml"|parseOpenApi/.test(text), file).toBe(false);
      expect(text.includes("\u2014"), file).toBe(false);
    }
  });
});
