// The contract CLI of a kit (design-pr7 4.6, 5.5, 5.6), end to end: Harbor and a small fixture API (Vault: a delete,
// a refund and a deprecated read) generated with renderers { cli: "contract", docs: "contract" }, each command run as
// a child process against wirekit's recording server. HTTP is the oracle: the tests count the requests that arrived.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bodyJson, bodyText, header } from "../src/wirekit/exchange.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import type { Script } from "../src/wirekit/script.js";
import { errorDoc, runCli, writeContractKit, type ContractKit } from "./fixtures/kit-cli/kit.js";

let harbor: ContractKit;
let vault: ContractKit;
let server: RecordingServer;

beforeAll(async () => {
  harbor = writeContractKit("examples/harbor/openapi.yaml");
  // merchant-account is a context parameter (lockstep.yaml cli.context.add): set once, it fills the refund.
  vault = writeContractKit("test/fixtures/kit-cli/vault.yaml", { context: { add: ["merchant-account"] } });
  server = await startRecordingServer();
}, 120_000);

afterAll(async () => {
  await server?.close();
  harbor?.cleanup();
  vault?.cleanup();
});

const order = (id: string) => ({ id, customer_id: "cus_1", status: "paid", total: 100, created_at: "2026-11-18T00:00:00Z" });
const account = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: "Ada", nickname: null, status: "open", created_at: "2026-11-18T00:00:00Z", ...extra });
const twoPages: Script = {
  steps: [
    { match: { method: "GET", path: "/v1/orders", query: { cursor: "^c2$" } }, respond: [{ status: 200, body: { json: { data: [order("ord_3")], next_cursor: null } } }] },
    { match: { method: "GET", path: "/v1/orders" }, respond: [{ status: 200, body: { json: { data: [order("ord_1"), order("ord_2")], next_cursor: "c2" } } }] },
  ],
};
const FORGE_SPEC = `openapi: 3.0.3
info: { title: Forge, version: "1.0.0" }
servers: [{ url: "https://api.forge.test" }]
paths:
  /repos/{owner}/{repo}:
    get:
      operationId: getRepo
      parameters:
        - { name: owner, in: path, required: true, schema: { type: string } }
        - { name: repo, in: path, required: true, schema: { type: string } }
      responses: { "200": { description: ok, content: { application/json: { schema: { type: object } } } } }
  /repos/{owner}/{repo}/issues/{number}:
    get:
      operationId: getIssue
      parameters:
        - { name: owner, in: path, required: true, schema: { type: string } }
        - { name: repo, in: path, required: true, schema: { type: string } }
        - { name: number, in: path, required: true, schema: { type: integer } }
      responses: { "200": { description: ok, content: { application/json: { schema: { type: object } } } } }
  /repos/{owner}/{repo}/issues/{number}/lock:
    put:
      operationId: lockIssue
      parameters:
        - { name: owner, in: path, required: true, schema: { type: string } }
        - { name: repo, in: path, required: true, schema: { type: string } }
        - { name: number, in: path, required: true, schema: { type: integer } }
      requestBody:
        required: false
        content:
          application/json:
            schema: { type: object, nullable: true, properties: { reason: { type: string } } }
            examples: { default: { value: null } }
      responses: { "204": { description: locked } }
`;
/** One operation that answers with a file (GitHub's GET /octocat has the same shape). */
const FILES_SPEC = `openapi: 3.0.3
info: { title: Files, version: "1.0.0" }
servers: [{ url: "https://api.files.test" }]
paths:
  /files/{file_id}/content:
    get:
      operationId: downloadFile
      parameters:
        - { name: file_id, in: path, required: true, schema: { type: string } }
      responses:
        "200": { description: the file, content: { application/pdf: { schema: { type: string, format: binary } } } }
`;
const getAccount: Script = { steps: [{ match: { method: "GET", path: "/v1/accounts/acc_1" }, respond: [{ status: 200, body: { json: account("acc_1") } }] }] };

describe("the command tree", () => {
  it("reads <resource> <verb> with standard verbs, and a POST to a readable nested collection creates there", () => {
    const surface = JSON.parse(readFileSync(join(harbor.dir, "cli-surface.json"), "utf8")) as { commands: Array<{ key: string; path: string[]; aliases: string[][] }> };
    const paths = new Map(surface.commands.map((command) => [command.key, command.path.join(" ")]));
    expect(paths.get("GET /v1/orders")).toBe("orders list");
    expect(paths.get("GET /v1/orders/{id}")).toBe("orders get");
    expect(paths.get("PATCH /v1/customers/{id}")).toBe("customers update");
    expect(paths.get("GET /v1/orders/{id}/items")).toBe("orders items list");
    expect(paths.get("POST /v1/orders/{id}/items")).toBe("orders items create");
    // The old spellings stay as aliases.
    expect(surface.commands.find((command) => command.key === "POST /v1/orders/{id}/items")?.aliases).toContainEqual(["orders", "add-item"]);
  });
});

describe("the command tree of an operation the CLI cannot send", () => {
  it("has no command for a raw-body operation, and the kit still generates", async () => {
    // POST /v1/accounts/{id}/notes takes text/plain, which only the SDKs send: the plan gives it no CLI name, so
    // the contract CLI neither lists nor dispatches it (generation would fail its bind check otherwise).
    const surface = JSON.parse(readFileSync(join(vault.dir, "cli-surface.json"), "utf8")) as { commands: Array<{ key: string }> };
    expect(surface.commands.map((command) => command.key)).not.toContain("POST /v1/accounts/{id}/notes");
    const tree = await runCli(vault, server, ["help", "--all", "--json"]);
    expect((JSON.parse(tree.stdout) as { commands: Array<{ path: string }> }).commands.map((command) => command.path)).not.toContain("/v1/accounts/{id}/notes");
  });
});

describe("help", () => {
  it("prints root help under 4 KB, --version alone, and sends nothing", async () => {
    const root = await runCli(harbor, server, ["--help"], { credential: null });
    expect(root.exit).toBe(0);
    expect(Buffer.byteLength(root.stdout)).toBeLessThan(4096);
    expect(root.stdout).toContain("orders (");
    const version = await runCli(harbor, server, ["--version"], { credential: null });
    expect(version.stdout).toBe(`${harbor.identity.version}\n`);
    expect(root.requests.length + version.requests.length).toBe(0);
  });

  it("shows typed flags, enum values and examples that parse under --dry-run", async () => {
    const help = await runCli(harbor, server, ["orders", "list", "--help"]);
    expect(help.stdout).toContain("--status");
    expect(help.stdout).toContain("enum: draft|paid|shipped|cancelled");
    const examples = help.stdout.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("$ harbor ")).map((line) => line.slice(2));
    expect(examples.length).toBeGreaterThanOrEqual(1);
    expect(examples.length).toBeLessThanOrEqual(3);
    for (const example of examples) {
      const run = await runCli(harbor, server, [...example.split(" ").slice(1), "--dry-run"]);
      expect(run.exit, example).toBe(0);
      expect(run.requests).toHaveLength(0);
    }
    const flags = await runCli(harbor, server, ["help", "flags"]);
    expect(flags.stdout).toMatch(/--timeout[^\n]*default 60/);
  });

  it("indexes every command as JSON with typed flags", async () => {
    const tree = await runCli(harbor, server, ["help", "--all", "--json"]);
    const doc = JSON.parse(tree.stdout) as { commands: Array<{ name: string; flags: Array<{ name: string; type: string; enum?: unknown[] }>; examples: string[] }> };
    const names = doc.commands.map((command) => command.name);
    expect(names).toContain("orders items create");
    expect(names).toHaveLength(12);
    const list = doc.commands.find((command) => command.name === "orders list")!;
    expect(list.flags.find((flag) => flag.name === "--status")).toMatchObject({ type: "string", enum: ["draft", "paid", "shipped", "cancelled"] });
    expect(list.examples.length).toBeGreaterThan(0);
  });
});

describe("output", () => {
  it("prints TSV with a header when piped, {data, next} under --json, and walks pages with --all", async () => {
    const tsv = await runCli(harbor, server, ["orders", "list", "--limit", "2"], { script: twoPages });
    expect(tsv.exit).toBe(0);
    expect(tsv.stdout.split("\n")[0]).toContain("id\t");
    expect(tsv.stdout.trim().split("\n")).toHaveLength(3);
    expect(tsv.stderr).toContain("more rows: harbor orders list --next ");
    const json = await runCli(harbor, server, ["orders", "list", "--all", "--json"], { script: twoPages });
    const doc = JSON.parse(json.stdout) as { data: Array<{ id: string }>; next: string | null };
    expect(doc.data.map((row) => row.id)).toEqual(["ord_1", "ord_2", "ord_3"]);
    expect(doc.next).toBeNull();
    // A pipe gets one compact line.
    expect(json.stdout.trim().split("\n")).toHaveLength(1);
    expect(json.requests).toHaveLength(2);
  });

  // lockstep check on Resend caught the CLI walk sending limit=100, the declared maximum, that no caller gave; the
  // SDK walks send none. Harbor's limit with a maximum, as Resend's has.
  it("sends a page size under --all only when the caller gives one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-cli-capped-"));
    const spec = join(dir, "harbor.yaml");
    const text = readFileSync("examples/harbor/openapi.yaml", "utf8");
    const capped = text.replace("        - name: limit\n          in: query\n          schema: { type: integer }", "        - name: limit\n          in: query\n          schema: { type: integer, maximum: 100 }");
    expect(capped).not.toBe(text);
    writeFileSync(spec, capped);
    const kit = writeContractKit(spec);
    try {
      const limits = (run: { requests: Array<{ request: { query: string } }> }) => run.requests.map((entry) => new URLSearchParams(entry.request.query).get("limit"));
      const all = await runCli(kit, server, ["orders", "list", "--all", "--json"], { script: twoPages });
      expect(all.exit, all.stderr).toBe(0);
      expect(limits(all)).toEqual([null, null]);
      const sized = await runCli(kit, server, ["orders", "list", "--all", "--page-size", "2", "--json"], { script: twoPages });
      expect(sized.exit, sized.stderr).toBe(0);
      expect(limits(sized)).toEqual(["2", "2"]);
    } finally {
      kit.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says so when a list answers 200 without its items, instead of printing an empty list in silence", async () => {
    const malformed = (json: unknown): Script => ({ steps: [{ match: { path: "/v1/orders" }, respond: [{ status: 200, body: { json } }] }] });
    // The required data field is missing; then data is there but is not an array.
    for (const [body, where] of [[{ orders: [order("ord_1")], next_cursor: null }, /first: a list page at \/data, expected array of object Order, got nothing\)/], [{ data: "ord_1", next_cursor: null }, /first: a list page at \/data, expected array, got string\)/]] as const) {
      const text = await runCli(harbor, server, ["orders", "list"], { script: malformed(body) });
      expect(text.exit, text.stderr).toBe(0);
      expect(text.requests).toHaveLength(1);
      expect(text.stderr).toMatch(/^warning: the API's answer to GET \/v1\/orders does not match the spec at 1 place/m);
      expect(text.stderr).toMatch(where);
      const json = await runCli(harbor, server, ["orders", "list", "--json"], { script: malformed(body) });
      const line = json.stderr.split("\n").find((entry) => entry.includes('"drift"'));
      expect(JSON.parse(line ?? "{}"), json.stderr).toMatchObject({ warning: { kind: "drift" } });
      expect(JSON.parse(json.stdout)).toEqual({ data: [], next: null });
    }
    // A page that holds its envelope gives no drift warning.
    const good = await runCli(harbor, server, ["orders", "list", "--all"], { script: twoPages });
    expect(good.stderr).not.toContain("does not match the spec");
  });

  it("streams --jsonl rows as each page arrives", async () => {
    let firstLine!: () => void;
    const seen = new Promise<void>((done) => (firstLine = done));
    const gated = await startRecordingServer({
      responder: async (request) => {
        if (request.path !== "/v1/orders") return undefined;
        if (!/cursor=c2/.test(request.query)) return { status: 200, body: { json: { data: [order("ord_1"), order("ord_2")], next_cursor: "c2" } } };
        // Page two is answered only once row one is on stdout; a CLI that waits for every page never gets it.
        const shown = await Promise.race([seen.then(() => true), new Promise<boolean>((done) => setTimeout(() => done(false), 5000))]);
        return shown ? { status: 200, body: { json: { data: [order("ord_3")], next_cursor: null } } } : { status: 500 };
      },
    });
    try {
      const run = await runCli(harbor, gated, ["orders", "list", "--all", "--jsonl"], { onStdout: (text) => text.includes("ord_1") && firstLine() });
      expect(run.exit).toBe(0);
      expect(run.stdout.trim().split("\n").map((line) => (JSON.parse(line) as { id: string }).id)).toEqual(["ord_1", "ord_2", "ord_3"]);
    } finally {
      await gated.close();
    }
  });

  it("writes a file answer as its bytes, and as {bytes, media} wherever the output is JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-cli-files-"));
    const spec = join(dir, "files.yaml");
    writeFileSync(spec, FILES_SPEC);
    const files = writeContractKit(spec);
    try {
      const surface = JSON.parse(readFileSync(join(files.dir, "cli-surface.json"), "utf8")) as { commands: Array<{ key: string; path: string[] }> };
      const command = [...surface.commands.find((entry) => entry.key === "GET /files/{file_id}/content")!.path, "f_1"];
      const answer = (text: string): Script => ({ steps: [{ match: { path: "/files/f_1/content" }, respond: [{ status: 200, headers: { "content-type": "application/pdf" }, body: { text } }] }] });
      const plain = await runCli(files, server, command, { script: answer("ab") });
      expect(plain.exit, plain.stderr).toBe(0);
      expect(plain.stdout).toBe("ab");
      // --raw is the API's own body: the bytes, not a JSON rendering of them.
      const raw = await runCli(files, server, [...command, "--raw"], { script: answer("ab") });
      expect(raw.stdout).toBe("ab");
      // JSON cannot carry raw bytes; it was {"0":97,"1":98} for "ab" and {} for an empty file.
      const json = await runCli(files, server, [...command, "--json"], { script: answer("ab") });
      expect(json.exit, json.stderr).toBe(0);
      expect(JSON.parse(json.stdout)).toEqual({ bytes: 2, media: "application/pdf" });
      const empty = await runCli(files, server, [...command, "--json"], { script: answer("") });
      expect(JSON.parse(empty.stdout)).toEqual({ bytes: 0, media: "application/pdf" });
      const agent = await runCli(files, server, command, { script: answer("ab"), env: { CLAUDECODE: "1" } });
      expect(JSON.parse(agent.stdout)).toEqual({ bytes: 2, media: "application/pdf" });
      expect(readFileSync(join(files.dir, "CLI.md"), "utf8")).toContain("`--json` prints `{bytes, media}`");
    } finally {
      files.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves no control sequence from the API on stdout or stderr", async () => {
    const strings = (JSON.parse(readFileSync("test/fixtures/kit-cli/injection.json", "utf8")) as { strings: string[] }).strings;
    // ESC, C0 controls but tab and newline, DEL, C1, and the bidi and invisible format characters.
    const unsafe = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069]/;
    for (const text of strings) {
      // The string fills every column, so it is in whichever columns the CLI picks.
      const rows = [{ ...order(text), customer_id: text, status: text, created_at: text }];
      const table = await runCli(harbor, server, ["orders", "list"], { script: { steps: [{ match: { path: "/v1/orders" }, respond: [{ status: 200, body: { json: { data: rows, next_cursor: null } } }] }] } });
      const detail = await runCli(harbor, server, ["orders", "get", "ord_1"], { script: { steps: [{ match: { path: "/v1/orders/ord_1" }, respond: [{ status: 200, body: { json: { ...order(text), customer_id: text, status: text } } }] }] } });
      const failed = await runCli(harbor, server, ["orders", "get", "ord_1"], { script: { steps: [{ match: { path: "/v1/orders/ord_1" }, respond: [{ status: 404, headers: { "x-request-id": text }, body: { json: { error: text } } }] }] } });
      for (const run of [table, detail, failed]) {
        expect(unsafe.test(run.stdout), JSON.stringify(text)).toBe(false);
        expect(unsafe.test(run.stderr), JSON.stringify(text)).toBe(false);
      }
    }
  }, 120_000);
});

describe("errors", () => {
  it("writes one JSON line with reason, status, request id and next, warnings folded in", async () => {
    const missing = await runCli(vault, server, ["accounts", "statement", "get", "acc_9", "--json"], {
      script: { steps: [{ match: { path: "/v1/accounts/acc_9/statement" }, respond: [{ status: 404, headers: { "x-request-id": "req_404" }, body: { json: { message: "no such account" } } }] }] },
    });
    expect(missing.exit).toBe(1);
    expect(missing.stdout).toBe("");
    expect(missing.stderr.trim().split("\n")).toHaveLength(1);
    expect(errorDoc(missing.stderr)).toMatchObject({ reason: "not_found", status: 404, request_id: "req_404", retryable: false, sent: "yes", exit_code: 1, warnings: [{ kind: "deprecated-operation" }] });
    expect((errorDoc(missing.stderr)!.next as string[]).length).toBeGreaterThan(0);
  });

  it("names the field a 422 is about in the API's common error shapes, where the spec declares no path for it", async () => {
    const refusal = (json: Record<string, unknown>): Script => ({ steps: [{ match: { method: "PATCH" }, respond: [{ status: 422, body: { json } }] }] });
    const shapes: Array<[Record<string, unknown>, string | undefined]> = [
      [{ error: { code: "invalid_input", message: "invalid input", details: { fields: [{ name: "nickname", messages: ["is too long"] }] } } }, "is too long"],
      [{ message: "Validation Failed", errors: [{ resource: "Account", field: "nickname", code: "invalid" }] }, undefined],
      [{ error: { type: "invalid_request_error", message: "Too long", param: "nickname" } }, undefined],
      [{ message: "Too long", field: "nickname" }, undefined],
    ];
    for (const [json, message] of shapes) {
      const run = await runCli(vault, server, ["accounts", "update", "acc_1", "--name", "Ada"], { script: refusal(json) });
      expect(run.exit).toBe(1);
      const fields = errorDoc(run.stderr)?.fields as Array<{ path: string; message: string }> | undefined;
      expect(fields?.map((field) => field.path), JSON.stringify(json)).toEqual(["nickname"]);
      if (message) expect(fields?.[0]?.message).toBe(message);
    }
    // A name that is the error's type, not a field, is not read as one.
    const typed = await runCli(vault, server, ["accounts", "update", "acc_1", "--name", "Ada"], { script: refusal({ name: "validation_error", message: "bad" }) });
    expect(errorDoc(typed.stderr)?.fields).toBeUndefined();
  });

  it("on a not-found item with no list, names the command its ids come from", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-cli-links-"));
    const spec = join(dir, "links.yaml");
    writeFileSync(spec, `openapi: 3.0.3
info: { title: Linker, version: "1.0.0" }
servers: [{ url: "https://api.linker.test" }]
paths:
  /v1/links:
    post:
      operationId: createLink
      requestBody: { required: true, content: { application/json: { schema: { type: object, properties: { url: { type: string } } } } } }
      responses: { "201": { description: made, content: { application/json: { schema: { $ref: "#/components/schemas/Link" } } } } }
  /v1/links/{id}:
    get:
      operationId: getLink
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses:
        "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Link" } } } }
        "404": { description: missing }
components:
  schemas:
    Link: { type: object, properties: { id: { type: string }, url: { type: string } } }
`);
    const linker = writeContractKit(spec);
    try {
      const run = await runCli(linker, server, ["links", "get", "lnk_9"], { script: { steps: [{ match: { path: "/v1/links/lnk_9" }, respond: [{ status: 404, body: { json: { message: "no such link" } } }] }] } });
      expect(run.exit).toBe(1);
      expect(errorDoc(run.stderr)?.next).toEqual([`check the id: the ids links get takes come from ${linker.identity.bins.cli} links create`]);
    } finally {
      linker.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a usage problem with exit 2 before any request, naming every bad value at once", async () => {
    const both = await runCli(harbor, server, ["orders", "list", "--page-size", "abc", "--status", "bogus"]);
    expect(both.exit).toBe(2);
    expect(both.requests).toHaveLength(0);
    expect(both.stderr).toContain("--page-size");
    expect(both.stderr).toContain("--status");
    const unknown = await runCli(harbor, server, ["orders", "list", "--stauts", "paid"]);
    expect(unknown.exit).toBe(2);
    expect(unknown.stderr).toContain("did you mean --status");
    const typo = await runCli(harbor, server, ["ordrs", "list"]);
    expect(typo.exit).toBe(2);
    expect(typo.stderr).toContain("harbor orders");
    expect(unknown.requests.length + typo.requests.length).toBe(0);
  });

  it("under an agent, prints the leaf help and an action_required error with the commands to run next", async () => {
    const run = await runCli(harbor, server, ["orders", "get"], { env: { CLAUDECODE: "1" } });
    expect(run.exit).toBe(2);
    expect(run.requests).toHaveLength(0);
    expect(run.stderr).toContain("Usage: harbor orders get <id>");
    expect(errorDoc(run.stderr)).toMatchObject({ reason: "action_required", cause: "validation", next: ["harbor orders get <id>", "harbor orders list"] });
  });

  it("reports the rows a list fetched before a page failed", async () => {
    const failing: Script = { steps: [{ ...twoPages.steps[0]!, respond: [{ status: 500 }] }, twoPages.steps[1]!] };
    const run = await runCli(harbor, server, ["orders", "list", "--all", "--json", "--max-retries", "0"], { script: failing });
    expect(run.exit).toBe(1);
    expect(errorDoc(run.stderr)).toMatchObject({ rows_fetched: 2 });
  });

  it("ends a hung request at --timeout and calls it a timeout", async () => {
    const hang: Script = { steps: [{ match: { path: "/v1/orders/ord_1" }, fault: { kind: "hang", ms: 6000 }, faultOn: [0, 1, 2, 3], respond: [{ status: 200, body: { json: order("ord_1") } }] }] };
    const started = performance.now();
    const run = await runCli(harbor, server, ["orders", "get", "ord_1", "--timeout", "1", "--max-retries", "0"], { script: hang });
    expect(performance.now() - started).toBeLessThan(4000);
    expect(run.exit).toBe(1);
    expect(errorDoc(run.stderr)?.reason).toBe("timeout");
  });
});

describe("arguments", () => {
  it("takes a path parameter as a positional or as its flag, and null as an explicit null", async () => {
    const positional = await runCli(vault, server, ["accounts", "get", "acc_1"], { script: getAccount });
    const flagged = await runCli(vault, server, ["accounts", "get", "--id", "acc_1"], { script: getAccount });
    expect(positional.requests[0]?.request.path).toBe("/v1/accounts/acc_1");
    expect(flagged.requests[0]?.request.path).toBe("/v1/accounts/acc_1");
    const update = await runCli(vault, server, ["accounts", "update", "acc_1", "--name", "Ada", "--nickname", "null"], {
      script: { steps: [{ match: { method: "PATCH" }, respond: [{ status: 200, body: { json: account("acc_1") } }] }] },
    });
    expect(update.exit).toBe(0);
    const body = bodyJson(update.requests[0]!.request);
    expect(body.ok && body.value).toEqual({ name: "Ada", nickname: null });
  });

  // The GitHub kit's own example for repos rulesets create repeats --conditions.ref_name.include once per branch,
  // as a top-level array flag takes it; the nested flag refused each plain word ("should be a JSON array").
  it("builds a nested array field from repeated plain words, like a top-level array flag", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-cli-rules-"));
    const spec = join(dir, "rules.yaml");
    writeFileSync(spec, `openapi: 3.0.3
info: { title: Ruler, version: "1.0.0" }
servers: [{ url: "https://api.ruler.test" }]
paths:
  /v1/rules:
    post:
      operationId: createRule
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties:
                name: { type: string }
                conditions:
                  type: object
                  properties:
                    include: { type: array, items: { type: string } }
                    exclude: { type: array, items: { type: string } }
                    limits: { type: array, items: { type: integer } }
      responses: { "201": { description: made, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }
`);
    const ruler = writeContractKit(spec);
    const made = { steps: [{ match: { method: "POST", path: "/v1/rules" }, respond: [{ status: 201, body: { json: { id: "r_1" } } }] }] };
    try {
      const run = await runCli(ruler, server, ["rules", "create", "--name", "main", "--conditions.include", "refs/heads/main", "--conditions.include", "refs/heads/dev", "--conditions.exclude", "refs/heads/old", "--conditions.limits", "3"], { script: made });
      expect(run.exit, run.stderr).toBe(0);
      const body = bodyJson(run.requests[0]!.request);
      expect(body.ok && body.value).toEqual({ name: "main", conditions: { include: ["refs/heads/main", "refs/heads/dev"], exclude: ["refs/heads/old"], limits: [3] } });
      // A JSON array is still the whole value, and an item of the wrong type is still refused before any request.
      const whole = await runCli(ruler, server, ["rules", "create", "--name", "main", "--conditions.include", '["a","b"]'], { script: made });
      expect(whole.exit, whole.stderr).toBe(0);
      const wholeBody = bodyJson(whole.requests[0]!.request);
      expect(wholeBody.ok && wholeBody.value).toEqual({ name: "main", conditions: { include: ["a", "b"] } });
      // The flag overrides the array the parent was given as a whole; its repeats then add to it.
      const over = await runCli(ruler, server, ["rules", "create", "--name", "main", "--conditions", '{"include":["x"],"exclude":["y"]}', "--conditions.include", "a", "--conditions.include", "b"], { script: made });
      expect(over.exit, over.stderr).toBe(0);
      const overBody = bodyJson(over.requests[0]!.request);
      expect(overBody.ok && overBody.value).toEqual({ name: "main", conditions: { include: ["a", "b"], exclude: ["y"] } });
      const bad = await runCli(ruler, server, ["rules", "create", "--name", "main", "--conditions.limits", "three"], { script: made });
      expect(bad.exit).toBe(2);
      expect(bad.requests).toHaveLength(0);
      expect(errorDoc(bad.stderr)?.message).toContain("--conditions.limits");
    } finally {
      ruler.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives a one-letter query field its own long flag: --q is the field, -q is --quiet", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-cli-search-"));
    const spec = join(dir, "search.yaml");
    writeFileSync(spec, `openapi: 3.0.3
info: { title: Finder, version: "1.0.0" }
servers: [{ url: "https://api.finder.test" }]
paths:
  /v1/widgets:
    get:
      operationId: listWidgets
      parameters:
        - { name: q, in: query, schema: { type: string } }
      responses: { "200": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }
`);
    const finder = writeContractKit(spec);
    try {
      const answer: Script = { steps: [{ match: { method: "GET", path: "/v1/widgets" }, respond: [{ status: 200, body: { json: { id: "w_1" } } }] }] };
      const run = await runCli(finder, server, ["widgets", "list", "--q", "blue", "-q"], { script: answer });
      expect(run.exit, run.stderr).toBe(0);
      expect(run.requests.map((exchange) => exchange.request.query)).toEqual(["q=blue"]);
    } finally {
      finder.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("takes an old command line that gave the context path parameters as words, in path order, and a null body the spec allows", async () => {
    // Before PR 7 every path parameter was a positional in path order; owner and repo are context flags now.
    const dir = mkdtempSync(join(tmpdir(), "kit-cli-forge-"));
    const spec = join(dir, "forge.yaml");
    writeFileSync(spec, FORGE_SPEC);
    const forge = writeContractKit(spec, { context: { add: ["owner", "repo"] } });
    try {
      const surface = JSON.parse(readFileSync(join(forge.dir, "cli-surface.json"), "utf8")) as { commands: Array<{ key: string; path: string[] }> };
      const issue = surface.commands.find((entry) => entry.key === "GET /repos/{owner}/{repo}/issues/{number}")!.path;
      const answer: Script = { steps: [{ match: { path: "/repos/octo/hello/issues/7" }, respond: [{ status: 200, body: { json: { number: 7 } } }] }] };
      const old = await runCli(forge, server, [...issue, "octo", "hello", "7"], { script: answer });
      expect(old.exit, old.stderr).toBe(0);
      expect(old.requests.map((exchange) => exchange.request.path)).toEqual(["/repos/octo/hello/issues/7"]);
      // The new grammar, and a mix where one context parameter is a flag, reach the same route.
      const flagged = await runCli(forge, server, [...issue, "7", "--owner", "octo", "--repo", "hello"], { script: answer });
      const mixed = await runCli(forge, server, [...issue, "hello", "7", "--owner", "octo"], { script: answer });
      expect([flagged, mixed].map((run) => run.requests.map((exchange) => exchange.request.path))).toEqual([["/repos/octo/hello/issues/7"], ["/repos/octo/hello/issues/7"]]);
      // The spec's own example for a nullable body is null: the kit prints --data=null, and the CLI sends it.
      const lock = surface.commands.find((entry) => entry.key === "PUT /repos/{owner}/{repo}/issues/{number}/lock")!.path;
      const locked = await runCli(forge, server, [...lock, "octo", "hello", "7", "--data=null"], { script: { steps: [{ match: { method: "PUT" }, respond: [{ status: 204 }] }] } });
      expect(locked.exit, locked.stderr).toBe(0);
      expect(locked.requests.map((exchange) => bodyText(exchange.request))).toEqual(["null"]);
      // Words that fill neither grammar are refused before anything is sent.
      const short = await runCli(forge, server, [...issue, "octo", "7"], { script: answer });
      expect(short.exit).toBe(2);
      expect(short.requests).toHaveLength(0);
      expect(errorDoc(short.stderr)?.message).toMatch(/unexpected argument "7"|unexpected argument "octo"/);
    } finally {
      forge.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs an old spelling that starts with a builtin's name, and keeps the builtin for other words", async () => {
    // GET /v1/schema was `schema get`; schema is a builtin now, so the command is `schema-api get`.
    const surface = JSON.parse(readFileSync(join(vault.dir, "cli-surface.json"), "utf8")) as { commands: Array<{ key: string; path: string[]; aliases: string[][] }> };
    const command = surface.commands.find((entry) => entry.key === "GET /v1/schema")!;
    expect(command.path).toEqual(["schema-api", "get"]);
    expect(command.aliases).toContainEqual(["schema", "get"]);
    const run = await runCli(vault, server, ["schema", "get"], {
      script: { steps: [{ match: { path: "/v1/schema" }, respond: [{ status: 200, body: { json: { version: "1" } } }] }] },
    });
    expect(run.exit).toBe(0);
    expect(run.requests).toHaveLength(1);
    expect(run.stderr.split("\n").filter((line) => line.includes("old name"))).toHaveLength(1);
    const builtin = await runCli(vault, server, ["schema", "accounts", "list"]);
    expect(builtin.exit).toBe(0);
    expect(builtin.requests).toHaveLength(0);
    expect(JSON.parse(builtin.stdout)).toHaveProperty("command");
  });

  it("takes a required context field from the --data object", async () => {
    const refund: Script = { steps: [{ match: { method: "POST" }, respond: [{ status: 201, body: { json: { id: "re_1", amount: 5 } } }] }] };
    const given = await runCli(vault, server, ["payments", "refund", "pay_1", "--data", JSON.stringify({ amount: 5, merchant_account: "m_1" }), "--yes"], { script: refund });
    expect(given.exit).toBe(0);
    const body = bodyJson(given.requests[0]!.request);
    expect(body.ok && body.value).toEqual({ amount: 5, merchant_account: "m_1" });
    const missing = await runCli(vault, server, ["payments", "refund", "pay_1", "--data", JSON.stringify({ amount: 5 }), "--yes"], { script: refund });
    expect(missing.exit).toBe(2);
    expect(missing.requests).toHaveLength(0);
    expect(errorDoc(missing.stderr)).toMatchObject({ reason: "action_required", cause: "context_missing" });
  });

  it("dispatches an old spelling with exactly one warning line", async () => {
    const run = await runCli(harbor, server, ["orders", "list-items", "ord_1"], {
      script: { steps: [{ match: { path: "/v1/orders/ord_1/items" }, respond: [{ status: 200, body: { json: [] } }] }] },
    });
    expect(run.exit).toBe(0);
    expect(run.requests).toHaveLength(1);
    expect(run.stderr.split("\n").filter((line) => /orders list-items/.test(line) && /warning/.test(line))).toHaveLength(1);
  });
});

describe("consent", () => {
  it("refuses a delete or a refund without --yes, with 0 requests, and sends it with --yes or -y", async () => {
    const deleted: Script = { steps: [{ match: { method: "DELETE" }, respond: [{ status: 204 }] }, { match: { method: "POST" }, respond: [{ status: 201, body: { json: { id: "re_1", amount: 5 } } }] }] };
    for (const argv of [["accounts", "delete", "acc_1"], ["payments", "refund", "pay_1", "--amount", "5", "--merchant-account", "m_1"]]) {
      const refused = await runCli(vault, server, argv, { script: deleted });
      expect(refused.exit).toBe(2);
      expect(refused.requests).toHaveLength(0);
      expect(errorDoc(refused.stderr)?.reason).toBe("confirmation_required");
      for (const yes of ["--yes", "-y"]) {
        const sent = await runCli(vault, server, [...argv, yes], { script: deleted });
        expect(sent.exit).toBe(0);
        expect(sent.requests).toHaveLength(1);
      }
    }
  });

  // G7-21 on GitHub: DELETE /installation/token asks for the typed text, and the next step it printed said only
  // --yes, which is refused the same way. The next step is the command that sends.
  it("names the typed text in the next step of a delete on a whole collection, and that step sends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-cli-typed-"));
    const spec = join(dir, "sessions.yaml");
    writeFileSync(spec, [
      "openapi: 3.0.3",
      "info: {title: Sessions, version: '1'}",
      "servers: [{url: 'https://api.example.com'}]",
      "paths:",
      "  /v1/sessions:",
      "    delete:",
      "      operationId: deleteSessions",
      "      responses:",
      "        '204': {description: ended}",
      "",
    ].join("\n"));
    const kit = writeContractKit(spec);
    try {
      const ended: Script = { steps: [{ match: { method: "DELETE" }, respond: [{ status: 204 }] }] };
      const refused = await runCli(kit, server, ["sessions", "delete", "--yes", "--json"], { script: ended });
      expect(refused.exit).toBe(2);
      expect(refused.requests).toHaveLength(0);
      const next = (errorDoc(refused.stderr)?.next as string[] | undefined)?.[0] ?? "";
      expect(next, refused.stderr).toContain("--yes=sessions");
      const sent = await runCli(kit, server, [...next.split(" ").slice(1), "--json"], { script: ended });
      expect(sent.exit, sent.stderr).toBe(0);
      expect(sent.requests).toHaveLength(1);
    } finally {
      kit.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("plans a write under --dry-run and sends nothing", async () => {
    const run = await runCli(vault, server, ["accounts", "create", "--name", "Ada", "--dry-run", "--json"]);
    expect(run.exit).toBe(0);
    expect(run.requests).toHaveLength(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ outcome: "planned", method: "POST", body: { name: "Ada" } });
  });
});

describe("auth", () => {
  it("stores a credential read from stdin at 0600, uses it, lets the env win, keeps profiles apart and logs out", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-auth-"));
    try {
      const login = await runCli(vault, server, ["auth", "login", "--token-stdin"], { home, credential: null, stdin: "sk_test_stored_1\n" });
      expect(login.exit).toBe(0);
      const file = join(home, ".config", vault.identity.bins.cli, "profiles.json");
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
      const named = await runCli(vault, server, ["auth", "login", "--token-stdin", "--profile", "work"], { home, credential: null, stdin: "sk_test_work_2\n" });
      expect(named.exit).toBe(0);
      const stored = await runCli(vault, server, ["accounts", "get", "acc_1", "--debug"], { home, credential: null, script: getAccount });
      expect(header(stored.requests[0]!.request, "authorization")).toBe("Bearer sk_test_stored_1");
      expect(stored.stderr).toContain("credential from profile default");
      const work = await runCli(vault, server, ["accounts", "get", "acc_1", "--profile", "work"], { home, credential: null, script: getAccount });
      expect(header(work.requests[0]!.request, "authorization")).toBe("Bearer sk_test_work_2");
      const env = await runCli(vault, server, ["accounts", "get", "acc_1", "--debug"], { home, credential: "sk_test_env_3", script: getAccount });
      expect(header(env.requests[0]!.request, "authorization")).toBe("Bearer sk_test_env_3");
      expect(env.stderr).toContain(vault.identity.credentialEnv);
      // No output path prints the credential.
      for (const run of [login, named, stored, work, env]) expect(`${run.stdout}${run.stderr}`).not.toMatch(/sk_test_(stored|work|env)/);
      const logout = await runCli(vault, server, ["auth", "logout"], { home, credential: null });
      expect(logout.exit).toBe(0);
      const after = await runCli(vault, server, ["accounts", "get", "acc_1"], { home, credential: null, script: getAccount });
      expect(after.requests).toHaveLength(0);
      expect(after.exit).toBe(4);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("checks the credential with the API: auth status exits 4 on a 401", async () => {
    const rejected = await runCli(vault, server, ["auth", "status"], { script: { steps: [{ match: {}, respond: [{ status: 401, body: { json: { message: "bad key" } } }] }] } });
    expect(rejected.exit).toBe(4);
    expect(rejected.requests.length).toBeGreaterThan(0);
    const valid = await runCli(vault, server, ["auth", "status"], { script: { steps: [{ match: {}, respond: [{ status: 200, body: { json: { data: [], next_cursor: null } } }] }] } });
    expect(valid.exit).toBe(0);
  });

  it("reads the project file after the flag and the variable: it picks the profile, and its base URL must be a spec server", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-project-"));
    const project = join(home, "repo");
    const nested = join(project, "src", "deep");
    const bin = vault.identity.bins.cli;
    const write = (body: Record<string, unknown>) => writeFileSync(join(project, `.${bin}`, "config.json"), JSON.stringify({ schema: "lockstep.config/1", ...body }));
    try {
      mkdirSync(nested, { recursive: true });
      mkdirSync(join(project, `.${bin}`));
      expect((await runCli(vault, server, ["auth", "login", "--token-stdin", "--profile", "work"], { home, credential: null, stdin: "sk_test_work_5\n" })).exit).toBe(0);
      write({ profile: "work" });
      // Found walking up from a folder inside the project; the stored profile it names carries the credential.
      const picked = await runCli(vault, server, ["accounts", "get", "acc_1", "--debug"], { home, credential: null, cwd: nested, script: getAccount });
      expect(picked.exit, picked.stderr).toBe(0);
      expect(header(picked.requests[0]!.request, "authorization")).toBe("Bearer sk_test_work_5");
      // Outside the project the default profile holds nothing: no credential, nothing sent.
      const outside = await runCli(vault, server, ["accounts", "get", "acc_1"], { home, credential: null, cwd: home, script: getAccount });
      expect([outside.exit, outside.requests.length]).toEqual([4, 0]);
      // The variable wins over the project file.
      const env = await runCli(vault, server, ["accounts", "get", "acc_1"], { home, credential: null, cwd: nested, env: { [vault.identity.cliEnv.profile]: "nope" }, script: getAccount });
      expect([env.exit, env.requests.length]).toEqual([2, 0]);
      // A base URL that is not one of the spec's servers is refused before anything is sent, even with the variable unset.
      write({ baseUrl: server.url });
      const elsewhere = await runCli(vault, server, ["accounts", "get", "acc_1"], { home, cwd: nested, baseUrl: null, script: getAccount });
      expect(elsewhere.requests).toHaveLength(0);
      expect(errorDoc(elsewhere.stderr)?.message).toMatch(/not one of the API's servers/);
      // A credential never sits in a project file; an unknown key fails instead of being ignored.
      write({ token: "sk_test_file_6" });
      const secret = await runCli(vault, server, ["accounts", "get", "acc_1"], { home, cwd: nested, script: getAccount });
      expect([secret.exit, secret.requests.length]).toEqual([2, 0]);
      expect(`${secret.stdout}${secret.stderr}`).not.toContain("sk_test_file_6");
      const help = await runCli(vault, server, ["help", "environment"], { home });
      expect(help.stdout).toContain(`.${bin}/config.json`);
      expect(help.stdout).toMatch(/project file/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("sends through HTTP_PROXY when it is set, and help environment names the proxy variables", async () => {
    const proxy = await startRecordingServer();
    try {
      // The proxy answers every request; the host of the base URL does not resolve, so only the proxy can reach it.
      proxy.load({ steps: [], fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: account("acc_1") } } });
      const run = await runCli(vault, server, ["accounts", "get", "acc_1", "--max-retries", "0", "--timeout", "5"], { baseUrl: "http://vault-proxied.invalid", env: { HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url } });
      expect(run.exit, run.stderr).toBe(0);
      expect(proxy.exchanges()).toHaveLength(1);
      expect(run.requests).toHaveLength(0);
      const help = await runCli(vault, server, ["help", "environment"]);
      expect(help.stdout).toContain("HTTPS_PROXY");
    } finally {
      await proxy.close();
    }
  });

  it("never takes the credential as a flag value", async () => {
    const run = await runCli(vault, server, ["accounts", "get", "acc_1", "--api-key", "sk_test_flag_4"], { script: getAccount });
    expect(run.exit).toBe(2);
    expect(run.requests).toHaveLength(0);
  });
});

describe("completion", () => {
  it("prints a script per shell and completes groups, flags and enum values offline", async () => {
    for (const shell of ["bash", "zsh", "fish", "powershell"]) {
      const run = await runCli(harbor, server, ["completion", shell], { credential: null });
      expect(run.exit).toBe(0);
      expect(run.stdout).toContain("__complete");
    }
    const groups = await runCli(harbor, server, ["__complete", "orders"], { credential: null });
    expect(groups.stdout.split("\n")).toEqual(expect.arrayContaining(["list", "get", "items"]));
    const values = await runCli(harbor, server, ["__complete", "orders", "list", "--status"], { credential: null });
    expect(values.stdout.trim().split("\n")).toEqual(["draft", "paid", "shipped", "cancelled"]);
    expect(groups.requests.length + values.requests.length).toBe(0);
  });

  it("completes flags through the bash script itself", async () => {
    const bash = spawnSync("bash", ["--version"], { encoding: "utf8" });
    if (bash.status !== 0) return;
    const script = (await runCli(harbor, server, ["completion", "bash"], { credential: null })).stdout;
    const bin = mkdtempSync(join(tmpdir(), "kit-cli-bin-"));
    try {
      const shim = join(bin, "harbor");
      writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${harbor.bin}" "$@"\n`, { mode: 0o755 });
      const line = (words: string[]) => `${script}\nCOMP_WORDS=(harbor ${words.map((word) => `'${word}'`).join(" ")}); COMP_CWORD=${words.length}; _harbor_complete harbor; printf '%s\\n' "\${COMPREPLY[@]}"`;
      const run = (words: string[]) => spawnSync("bash", ["--norc", "--noprofile", "-c", line(words)], { encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: bin } }).stdout.trim().split("\n");
      expect(run(["orders", "list", "--st"])).toEqual(["--status"]);
      expect(run(["orders", "list", "--status", ""])).toEqual(["draft", "paid", "shipped", "cancelled"]);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
