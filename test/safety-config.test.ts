// The one safety class (src/client/safety.ts) on real kits: lockstep.yaml `mcp.destructive` gates a write on the CLI
// and in MCP, a selector that names no operation refuses generation, and the spec-text rules class the writes the
// PR 7 review found sent with no consent (Hetzner's rebuild, poweroff, disable_backup and zone import; Adyen's
// payment session and donation). Every wire check counts requests on wirekit's recording server.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { planClient } from "../src/client/plan.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { generateKit, writeKit } from "../src/kit/generate.js";
import { inputsOf } from "../src/kit/inputs.js";
import type { IdentityRow } from "../src/kit-runtime/core/row.js";
import { loadProjectFile } from "../src/project.js";
import { retiredMcpModeNotice } from "../src/commands/generate.js";
import { retiredMcpKeyNotices, ungatedWriteNotice } from "../src/surfaces/notices.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { errorDoc, runCli, type ContractKit } from "./fixtures/kit-cli/kit.js";
import { startKit, textOf, MODERN, type KitClient } from "./fixtures/kit-mcp/client.js";

const ROOT = resolve(".");
const HARBOR = resolve(ROOT, "examples/harbor/openapi.yaml");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-safety-config-"));
let server: RecordingServer;
const open: KitClient[] = [];

/** A project folder: the spec, a lockstep.yaml, and the inputs generate reads from them. */
function project(spec: string, yaml: string): { dir: string; inputs: ReturnType<typeof inputsOf>; text: string; file: string } {
  const dir = mkdtempSync(join(scratch, "project-"));
  const file = join(dir, "openapi.yaml");
  cpSync(spec, file);
  writeFileSync(join(dir, "lockstep.yaml"), yaml);
  const text = readFileSync(file, "utf8");
  const inputs = inputsOf({}, { cwd: dir, project: loadProjectFile(join(dir, "lockstep.yaml")), specOverride: file, specText: text });
  return { dir, inputs, text, file };
}

function generate(spec: string, yaml: string): ContractKit {
  const { dir, inputs, text, file } = project(spec, yaml);
  const view = legacyApi(file, { text });
  const out = join(dir, "kit");
  writeKit(generateKit(graphOfView(view), inputs, { view }), out);
  const identity = (JSON.parse(readFileSync(join(out, "agent/table/index.json"), "utf8")) as { identity: IdentityRow }).identity;
  return { dir: out, identity, bin: join(out, "bin", `${identity.bins.cli}.mjs`), cleanup: () => undefined };
}

beforeAll(async () => {
  server = await startRecordingServer();
}, 30_000);

afterAll(async () => {
  await Promise.all(open.map((client) => client.close()));
  await server?.close();
  rmSync(scratch, { recursive: true, force: true });
});

describe("mcp.destructive in lockstep.yaml gates a write on every surface", () => {
  let kit: ContractKit;
  beforeAll(() => {
    kit = generate(HARBOR, "spec: openapi.yaml\nmcp:\n  destructive: [\"customers.update\"]\n");
  }, 120_000);

  it("classes the selected write destructive in the table, cli-surface.json and the tool annotations", () => {
    const surface = JSON.parse(readFileSync(join(kit.dir, "cli-surface.json"), "utf8")) as { commands: Array<{ key: string; safety: string; confirm?: string }> };
    expect(surface.commands.find((command) => command.key === "PATCH /v1/customers/{id}")).toMatchObject({ safety: "destructive", confirm: "yes" });
    const tools = JSON.parse(readFileSync(join(kit.dir, "mcp/tools.snapshot.json"), "utf8")) as { tools: Array<{ name: string; annotations: { destructiveHint: boolean } }> };
    expect(tools.tools.find((tool) => tool.name === "harbor_customers_update")?.annotations.destructiveHint).toBe(true);
  });

  it("the CLI refuses it without --yes and sends nothing", async () => {
    const run = await runCli(kit, server, ["customers", "update", "cus_1", "--name=Ada", "--email=ada@example.com"]);
    expect(run.exit, run.stderr).toBe(2);
    expect(errorDoc(run.stderr)?.reason).toBe("confirmation_required");
    expect(run.requests).toEqual([]);
  });

  it("the MCP server refuses it without a human's approval and sends nothing", async () => {
    const client = await startKit(join(kit.dir, "bin", `${kit.identity.bins.mcp}.mjs`), {
      version: MODERN,
      args: ["--no-approval-page"],
      env: { [kit.identity.credentialEnv]: "k", [kit.identity.baseUrlEnv]: server.url, HOME: join(scratch, "home") },
    });
    open.push(client);
    server.reset();
    const reply = await client.request("tools/call", { name: "harbor_customers_update", arguments: { id: "cus_1", body: { name: "Ada", email: "ada@example.com" } } });
    expect(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(reply)).toBe(true);
    expect(textOf(reply)).toMatch(/approv/);
    expect(server.exchanges()).toEqual([]);
  });

  it("refuses generation when a selector names no operation, so a typo never leaves the write ungated", () => {
    const { inputs, text, file } = project(HARBOR, "spec: openapi.yaml\nmcp:\n  destructive: [\"customers.updat\"]\n");
    expect(() => planClient(graphOfView(legacyApi(file, { text })), inputs.client, inputs.lock)).toThrow(/mcp\.destructive names "customers\.updat", which selects no operation/);
  });
});

/** A spec whose operations carry the review's words: classed by verb or by the spec's own text. */
const WORDS_SPEC = `openapi: 3.1.0
info: { title: Words, version: "1" }
servers: [{ url: https://api.words.test }]
paths:
  /servers/{id}/actions/rebuild:
    post: { operationId: rebuildServer, summary: Rebuild a Server from an Image, parameters: [{ name: id, in: path, required: true, schema: { type: integer } }], responses: { "201": { description: ok } } }
  /servers/{id}/actions/poweroff:
    post: { operationId: poweroffServer, summary: Power off a Server, parameters: [{ name: id, in: path, required: true, schema: { type: integer } }], responses: { "201": { description: ok } } }
  /servers/{id}/actions/disable_backup:
    post: { operationId: disableBackup, summary: Disable Backups for a Server, description: "Disables the automatic backup option and deletes all existing Backups for a Server.", parameters: [{ name: id, in: path, required: true, schema: { type: integer } }], responses: { "201": { description: ok } } }
  /servers/{id}/actions/enable_backup:
    post: { operationId: enableBackup, summary: Enable Backups for a Server, description: "Enabling automatic backups will increase the price of the Server by 20%.", parameters: [{ name: id, in: path, required: true, schema: { type: integer } }], responses: { "201": { description: ok } } }
  /zones/{id}/actions/import_zonefile:
    post: { operationId: importZonefile, summary: Import a Zone file, description: "Imports a zone file, replacing all resource record sets.", parameters: [{ name: id, in: path, required: true, schema: { type: string } }], responses: { "201": { description: ok } } }
  /sessions:
    post: { operationId: sessions, summary: Create a payment session, responses: { "201": { description: ok } } }
  /donations:
    post: { operationId: donations, summary: Make a donation, responses: { "200": { description: ok } } }
  /notes:
    post: { operationId: createNote, summary: Create a note, description: "Creates a note.\\n\\n#### Errors\\n\\n| 409 | the note deletes all drafts |", responses: { "201": { description: ok } } }
  /pricing:
    get:
      operationId: getPricing
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  pricing:
                    type: object
                    properties:
                      currency: { type: string }
                      server_types: { type: array, items: { type: object, properties: { name: { type: string } } } }
                      volume: { type: object, properties: { price_per_gb_month: { type: string } } }
  /servers:
    post: { operationId: createServer, summary: Create a Server, responses: { "201": { description: ok } } }
  /servers/{id}/actions/change_type:
    post: { operationId: changeServerType, summary: Change the Type of a Server, parameters: [{ name: id, in: path, required: true, schema: { type: integer } }], responses: { "201": { description: ok } } }
  /servers/{id}/actions/attach_iso:
    post: { operationId: attachIso, summary: Attach an ISO to a Server, parameters: [{ name: id, in: path, required: true, schema: { type: integer } }], responses: { "201": { description: ok } } }
  /volumes/{id}/actions/resize:
    post: { operationId: resizeVolume, summary: Resize Volume, parameters: [{ name: id, in: path, required: true, schema: { type: integer } }], responses: { "201": { description: ok } } }
  /currencies:
    post: { operationId: createCurrency, summary: Create a currency, responses: { "201": { description: ok } } }
  /refs/{ref}:
    patch:
      operationId: updateRef
      summary: Update a reference
      parameters: [{ name: ref, in: path, required: true, schema: { type: string } }]
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                sha: { type: string }
                force: { type: boolean, description: "Leaving this out or setting it to false will make sure you are not overwriting work." }
      responses: { "200": { description: ok } }
  /labels/{id}:
    put:
      operationId: replaceLabels
      summary: Update labels
      parameters: [{ name: id, in: path, required: true, schema: { type: integer } }]
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                labels: { type: object, description: "New labels. Will overwrite the existing labels.", additionalProperties: { type: string } }
      responses: { "200": { description: ok } }
`;

describe("the spec text classes what the words alone miss", () => {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-safety-words-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "openapi.yaml");
  writeFileSync(file, WORDS_SPEC);
  const inputs = inputsOf({}, { cwd: dir, project: null, specOverride: file, specText: WORDS_SPEC });
  const model = planClient(graphOfView(legacyApi(file, { text: WORDS_SPEC })), inputs.client, inputs.lock);
  const classOf = (key: string): string | undefined => model.operations.get(key as never)?.safety.class;

  it.each([
    ["POST /servers/{id}/actions/rebuild", "destructive"],
    ["POST /servers/{id}/actions/poweroff", "destructive"],
    ["POST /servers/{id}/actions/disable_backup", "destructive"],
    ["POST /zones/{id}/actions/import_zonefile", "destructive"],
    ["POST /servers/{id}/actions/enable_backup", "money"],
    ["POST /sessions", "money"],
    ["POST /donations", "money"],
    // An error table under a heading never decides the class.
    ["POST /notes", "write"],
    // GET /pricing prices servers and volumes: creating one, retyping one or growing one raises the bill.
    ["POST /servers", "money"],
    ["POST /servers/{id}/actions/change_type", "money"],
    ["POST /volumes/{id}/actions/resize", "money"],
    // An action on a priced resource that neither creates, retypes nor grows it stays a write; so does a price
    // field that is not a price table (`currency` is a string).
    ["POST /servers/{id}/actions/attach_iso", "write"],
    ["POST /currencies", "write"],
    // A boolean switch whose text warns of overwriting work makes the call destructive; a field that only replaces
    // its own value does not.
    ["PATCH /refs/{ref}", "destructive"],
    ["PUT /labels/{id}", "write"],
  ])("%s is %s", (key, expected) => {
    expect(classOf(key)).toBe(expected);
  });

  it("names every write still sent with no consent in the generate notice, so the owner can class it", () => {
    expect(ungatedWriteNotice(model)).toMatch(/^safety: 4 writes are sent with no --yes and no approval.*POST \/notes.*\. Set any that can lose data, money or service under safety: in lockstep\.yaml/);
  });
});

describe("an MCP key or flag that changes nothing says so", () => {
  it("names mcp.groups and mcp.searchThreshold, which the kit no longer reads", () => {
    expect(retiredMcpKeyNotices({ groups: [], searchThreshold: 40 } as never)).toEqual([expect.stringMatching(/^mcp\.groups is not read/), expect.stringMatching(/^mcp\.searchThreshold is not read/)]);
    expect(retiredMcpKeyNotices({ destructive: ["*"] } as never)).toEqual([]);
  });

  it("names --mcp code, --mcp=classic and generate.mcp: classic, and stays quiet without them", () => {
    expect(retiredMcpModeNotice(["generate", "--mcp", "code"])).toMatch(/^mcp: --mcp code changes nothing.*--mode tools or --mode search.*Remove the flag\.$/);
    expect(retiredMcpModeNotice(["generate", "--mcp=classic"])).toMatch(/^mcp: --mcp classic changes nothing/);
    expect(retiredMcpModeNotice(["generate"], "classic")).toMatch(/generate\.mcp: classic in lockstep\.yaml changes nothing.*Remove the key\.$/);
    expect(retiredMcpModeNotice(["generate"])).toBeUndefined();
  });
});
