// The kit CLI's behavior as a user and an agent meet it, ported case by case from test/cli-kit.test.ts when the legacy
// CLI was removed (stage x1-switch-cut). Each kit is generated in process and each command runs as a child process
// against wirekit's recording server; the tests count the requests that arrived. Cases test/kit-cli-front.test.ts
// already holds are not repeated here.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shellWords } from "../src/subjects/docs.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import type { Script } from "../src/wirekit/script.js";
import { errorDoc, runCli, writeContractKit, type CliRun, type ContractKit, type RunOptions } from "./fixtures/kit-cli/kit.js";

const kits: ContractKit[] = [];
function kitOf(spec: string): ContractKit {
  const kit = writeContractKit(spec);
  kits.push(kit);
  return kit;
}

let harbor: ContractKit;
let widget: ContractKit;
let vault: ContractKit;
let server: RecordingServer;

beforeAll(async () => {
  harbor = kitOf("examples/harbor/openapi.yaml");
  widget = kitOf("examples/widget/openapi.yaml");
  vault = writeContractKit("test/fixtures/kit-cli/vault.yaml", { context: { add: ["merchant-account"] } });
  kits.push(vault);
  server = await startRecordingServer();
}, 120_000);

afterAll(async () => {
  await server?.close();
  for (const kit of kits) kit.cleanup();
});

const customer = { id: "cus_1", name: "Ada Lovelace", email: "ada@example.com", created_at: "2026-11-18T00:00:00Z" };
const order = (id: string) => ({ id, customer_id: "cus_1", status: "paid", total: 100, created_at: "2026-11-18T00:00:00Z" });
const respond = (path: string, status: number, json?: unknown, method?: string): Script => ({
  steps: [{ match: { path, ...(method ? { method } : {}) }, respond: [{ status, ...(json !== undefined ? { body: { json } } : {}) }] }],
});
const customers = respond("/v1/customers", 200, [customer]);
const twoPages: Script = {
  steps: [
    { match: { method: "GET", path: "/v1/orders", query: { cursor: "^c2$" } }, respond: [{ status: 200, body: { json: { data: [order("ord_3")], next_cursor: null } } }] },
    { match: { method: "GET", path: "/v1/orders" }, respond: [{ status: 200, body: { json: { data: [order("ord_1"), order("ord_2")], next_cursor: "c2" } } }] },
  ],
};

/** The env runCli gives a kit, for the pseudo-terminal runs. */
function kitEnv(kit: ContractKit, home: string, extra: Record<string, string> = {}): Record<string, string> {
  return { PATH: process.env.PATH ?? "", HOME: home, [kit.identity.baseUrlEnv]: server.url, [kit.identity.credentialEnv]: "sk_test_cli_0001", ...extra };
}

/** Runs the kit's CLI with stdout on a pseudo-terminal and stderr piped, the way a person's shell runs it. */
function runTty(kit: ContractKit, argv: readonly string[], env: Record<string, string>): Promise<{ exit: number | null; stdout: string; stderr: string }> {
  const helper = [
    "import os, pty, subprocess, sys",
    "master, slave = pty.openpty()",
    "proc = subprocess.Popen(sys.argv[1:], stdout=slave, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL)",
    "os.close(slave)",
    "out = b''",
    "while True:",
    "    try:",
    "        chunk = os.read(master, 65536)",
    "    except OSError:",
    "        break",
    "    if not chunk:",
    "        break",
    "    out += chunk",
    "err = proc.stderr.read()",
    "proc.wait()",
    "sys.stdout.buffer.write(out)",
    "sys.stderr.buffer.write(err)",
    "sys.exit(proc.returncode)",
  ].join("\n");
  return new Promise((done, fail) => {
    const child = spawn("python3", ["-c", helper, process.execPath, kit.bin, ...argv], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`tty cli timed out: ${argv.join(" ")}`));
    }, 15_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", fail);
    child.on("close", (exit) => {
      clearTimeout(timer);
      done({ exit, stdout: stdout.replace(/\r\n/g, "\n"), stderr });
    });
  });
}

/**
 * Runs the kit's CLI with stdin, stdout and stderr on one pseudo-terminal, as an interactive shell does: waits for
 * `waitFor` in the output, then types `send` (control characters included). The exit is the process's own, or
 * 128 + signal when a signal ended it.
 */
function runPty(kit: ContractKit, argv: readonly string[], env: Record<string, string>, waitFor: string, send: string): Promise<{ exit: number; output: string }> {
  const helper = [
    "import os, pty, select, sys, time",
    "wait = os.environ.pop('PTY_WAIT').encode()",
    "send = bytes.fromhex(os.environ.pop('PTY_SEND'))",
    "pid, fd = pty.fork()",
    "if pid == 0:",
    "    os.execv(sys.argv[1], sys.argv[1:])",
    "out, sent, deadline = b'', False, time.time() + 10",
    "while time.time() < deadline:",
    "    ready, _, _ = select.select([fd], [], [], 0.1)",
    "    if ready:",
    "        try:",
    "            chunk = os.read(fd, 65536)",
    "        except OSError:",
    "            break",
    "        if not chunk:",
    "            break",
    "        out += chunk",
    "    if not sent and wait in out:",
    "        time.sleep(0.2)",
    "        os.write(fd, send)",
    "        sent = True",
    "_, status = os.waitpid(pid, 0)",
    "code = os.waitstatus_to_exitcode(status)",
    "sys.stdout.buffer.write(out)",
    "sys.stderr.write(str(code if code >= 0 else 128 - code))",
  ].join("\n");
  return new Promise((done, fail) => {
    const child = spawn("python3", ["-c", helper, process.execPath, kit.bin, ...argv], {
      env: { ...env, PTY_WAIT: waitFor, PTY_SEND: Buffer.from(send).toString("hex") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`pty cli timed out: ${argv.join(" ")}`));
    }, 15_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", fail);
    child.on("close", () => {
      clearTimeout(timer);
      done({ exit: Number(stderr.trim().split("\n").pop()), output: stdout.replace(/\r\n/g, "\n") });
    });
  });
}

interface TreeDoc { commands: Array<{ name: string; summary?: string; examples: string[] }>; exit_codes?: Array<{ code: number }> }
async function treeOf(kit: ContractKit): Promise<TreeDoc> {
  return JSON.parse((await runCli(kit, server, ["help", "--all", "--json"], { credential: null })).stdout) as TreeDoc;
}

/** Dry-runs every help example of a kit. Returns the ones that did not exit 0 or that sent a request. */
async function failingExamples(kit: ContractKit, options: RunOptions = {}): Promise<string[]> {
  const failures: string[] = [];
  for (const command of (await treeOf(kit)).commands) {
    for (const example of command.examples) {
      const words = shellWords(example, {}).slice(1);
      // --yes: the gate asks for consent before the dry run (design-pr7 5.2). A call that needs the typed text (a delete
      // of a whole collection) is refused without a terminal even so; that refusal comes after validation, so the
      // example's inputs were complete.
      const run = await runCli(kit, server, [...words, "--dry-run", "--yes", "--json"], options);
      const typedOnly = run.exit === 2 && errorDoc(run.stderr)?.reason === "confirmation_required" && run.stderr.includes("--yes=");
      if ((run.exit !== 0 && !typedOnly) || run.requests.length) failures.push(`${example} -> ${run.exit}: ${run.stderr.trim()}`);
    }
  }
  return failures;
}

const unsent = (runs: readonly CliRun[]): number => runs.reduce((sum, run) => sum + run.requests.length, 0);

describe("customer branding", () => {
  it("puts no generator variable in the CLI source, compiled module, or reference page", () => {
    for (const name of ["agent/cli.ts", `bin/${harbor.identity.bins.cli}.mjs`, "CLI.md", "cli-surface.json"]) {
      expect(readFileSync(join(harbor.dir, name), "utf8"), name).not.toContain("LOCKSTEP_");
    }
    const { credentialEnv, baseUrlEnv, cliEnv } = harbor.identity;
    expect({ credentialEnv, baseUrlEnv, ...cliEnv }).toEqual({ credentialEnv: "HARBOR_API_KEY", baseUrlEnv: "HARBOR_BASE_URL", profile: "HARBOR_PROFILE", configDir: "HARBOR_CONFIG_DIR", debug: "HARBOR_DEBUG" });
  });

  it("never sends a LOCKSTEP_TOKEN exported for another tool", async () => {
    const run = await runCli(harbor, server, ["customers", "list", "--json"], { credential: null, env: { LOCKSTEP_TOKEN: "sk_test_lockstep_1", LOCKSTEP_BASE_URL: server.url } });
    expect(run.exit).toBe(4);
    expect(errorDoc(run.stderr)).toMatchObject({ reason: "auth_missing", sent: "none" });
    expect(run.requests).toHaveLength(0);
  });

  it("tells README and AGENTS.md readers that the CLI reads its own key variable", () => {
    for (const name of ["README.md", "AGENTS.md", "CLI.md"]) expect(readFileSync(join(harbor.dir, name), "utf8"), name).toContain("HARBOR_API_KEY");
  });

  it("gives two kits disjoint environment variables", () => {
    const names = (kit: ContractKit) => [kit.identity.credentialEnv, kit.identity.baseUrlEnv, ...Object.values(kit.identity.cliEnv)];
    expect(names(harbor)).toHaveLength(5);
    expect(names(harbor).filter((name) => names(widget).includes(name))).toEqual([]);
  });
});

describe("exit codes", () => {
  it("separates success, usage, API failure, and auth", async () => {
    const cases: Array<[string[], RunOptions, number, Record<string, unknown> | undefined]> = [
      [["customers", "get", "cus_1", "--json"], { script: respond("/v1/customers/cus_1", 200, customer) }, 0, undefined],
      [["customers", "list", "--json"], { script: customers }, 0, undefined],
      [["custmers", "list", "--json"], {}, 2, { reason: "action_required", cause: "usage" }],
      [["customers", "lst", "--json"], {}, 2, { reason: "action_required", cause: "usage" }],
      [["customers", "get", "--json"], {}, 2, { reason: "action_required", cause: "validation" }],
      [["orders", "list", "--status", "bogus", "--json"], {}, 2, { reason: "action_required", cause: "usage" }],
      [["customers", "get", "missing_9", "--json"], { script: respond("/v1/customers/missing_9", 404, { error: "no such customer" }) }, 1, { reason: "not_found", status: 404 }],
      [["customers", "get", "cus_1", "--json"], { script: respond("/v1/customers/cus_1", 401, { error: "bad key" }) }, 4, { reason: "auth_rejected", status: 401 }],
      [["customers", "get", "cus_1", "--json"], { baseUrl: "http://127.0.0.1:9" }, 1, { reason: "network" }],
    ];
    for (const [args, options, code, doc] of cases) {
      const run = await runCli(harbor, server, [...args, "--max-retries", "0"], options);
      expect(run.exit, `${args.join(" ")}: ${run.stderr}`).toBe(code);
      if (doc) {
        expect(run.stdout, args.join(" ")).toBe("");
        expect(errorDoc(run.stderr), args.join(" ")).toMatchObject({ ...doc, exit_code: code });
      }
    }
  });

  it("refuses bad input before any request is sent", async () => {
    const runs: CliRun[] = [];
    for (const args of [
      ["orders", "list", "--bogus", "1"],
      ["orders", "list", "--limit", "abc"],
      ["orders", "list", "--page-size", "1.5"],
      ["customers", "get"],
      ["customers", "get", "a", "b"],
      ["customers", "create", "--name", "Ada"],
      ["customers", "create", "--data", "{not json"],
      // --data gets the field flags' typed checks: an object body, declared scalar types, enums.
      ["customers", "create", "--data", "[1]"],
      ["customers", "create", "--data", '{"email":5,"name":"n"}'],
      ["orders", "create", "--data", '{"customer_id":"c","status":"piad"}'],
      ["orders", "items", "create", "order_1", "--data", '{"sku":"s","quantity":"2"}'],
    ]) {
      const run = await runCli(harbor, server, [...args, "--json"]);
      expect(run.exit, `${args.join(" ")}: ${run.stderr}`).toBe(2);
      runs.push(run);
    }
    expect(unsent(runs)).toBe(0);
  });

  it("documents the table in help and in the schema dump", async () => {
    const human = await runCli(harbor, server, ["help", "exit-codes"], { credential: null });
    expect(human.stdout).toMatch(/\b0 [\s\S]*\b1 [\s\S]*\b2 [\s\S]*\b4 [\s\S]*\b130 /);
    const codes = JSON.parse((await runCli(harbor, server, ["help", "exit-codes", "--json"], { credential: null })).stdout) as Array<{ code: number }>;
    expect(codes.map((row) => row.code)).toEqual([0, 1, 2, 4, 130, 143]);
    expect((await treeOf(harbor)).exit_codes?.map((row) => row.code)).toEqual([0, 1, 2, 4, 130, 143]);
  });
});

describe("output modes", () => {
  // Founder default D5: a pipe gets TSV with a header (test/kit-cli-front.test.ts), a terminal gets a table.
  it("prints a table on a terminal, never JSON", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-tty-"));
    try {
      server.reset();
      server.load(customers);
      const tty = await runTty(harbor, ["customers", "list"], kitEnv(harbor, home));
      expect(tty.exit, tty.stderr).toBe(0);
      // The row's chosen columns: the id, the name and when it was made.
      expect(tty.stdout).toMatch(/^ID\s+NAME\s+CREATED_AT/);
      expect(tty.stdout).toMatch(/cus_1\s+Ada Lovelace/);
      expect(() => JSON.parse(tty.stdout)).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  // gh's tables keep a time column (UPDATED). A list whose items match none of the chosen column names used to show
  // its first six scalar fields and drop the time; the fallback now keeps the first time field as its last column.
  it("keeps a time column, relative on a terminal, when the list falls back to its first fields", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-cli-times-"));
    const home = mkdtempSync(join(tmpdir(), "kit-cli-tty-"));
    const spec = join(dir, "notices.yaml");
    writeFileSync(spec, `openapi: 3.0.3
info: { title: Notices, version: "1.0.0" }
servers: [{ url: "https://api.notices.test" }]
paths:
  /v1/advisories:
    get:
      operationId: listAdvisories
      responses:
        "200": { description: ok, content: { application/json: { schema: { type: array, items: { $ref: "#/components/schemas/Advisory" } } } } }
components:
  schemas:
    Advisory:
      type: object
      properties:
        ghsa_id: { type: string }
        cve_id: { type: string }
        url: { type: string }
        html_url: { type: string }
        summary: { type: string }
        severity: { type: string }
        source: { type: string }
        published_at: { type: string, format: date-time }
`);
    const notices = writeContractKit(spec);
    const advisory = { ghsa_id: "GHSA-1", cve_id: "CVE-1", url: "u1", html_url: "h1", summary: "s1", severity: "low", source: "x1", published_at: "2020-01-02T03:04:05Z" };
    const listed = respond("/v1/advisories", 200, [advisory]);
    try {
      server.reset();
      server.load(listed);
      const tty = await runTty(notices, ["advisories", "list"], kitEnv(notices, home));
      expect(tty.exit, tty.stderr).toBe(0);
      expect(tty.stdout).toMatch(/^GHSA_ID\s.*\sPUBLISHED_AT\s*$/m);
      expect(tty.stdout).toMatch(/GHSA-1\s.*\d+ years? ago/);
      const piped = await runCli(notices, server, ["advisories", "list"], { script: listed });
      expect(piped.stdout.split("\n")[0]!.split("\t")).toEqual(["ghsa_id", "cve_id", "url", "html_url", "summary", "published_at"]);
      expect(piped.stdout).toContain("\t2020-01-02T03:04:05Z");
    } finally {
      notices.cleanup();
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("drops color for NO_COLOR and --no-color, and never colors piped output", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-tty-"));
    try {
      for (const [argv, extra] of [[["customers", "list"], { NO_COLOR: "1" }], [["customers", "list", "--no-color"], {}], [["customers", "list"], {}]] as const) {
        server.reset();
        server.load(customers);
        const tty = await runTty(harbor, argv, kitEnv(harbor, home, extra));
        expect(tty.stdout).toContain("cus_1");
        expect(tty.stdout + tty.stderr).not.toContain("\u001b[");
      }
      const piped = await runCli(harbor, server, ["customers", "list"], { script: customers });
      expect(piped.stdout + piped.stderr).not.toContain("\u001b[");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("selects fields and streams list rows as JSON lines", async () => {
    const fields = await runCli(harbor, server, ["customers", "get", "cus_1", "--json", "--fields", "id,email"], { script: respond("/v1/customers/cus_1", 200, customer) });
    expect(JSON.parse(fields.stdout)).toEqual({ id: "cus_1", email: "ada@example.com" });
    const lines = await runCli(harbor, server, ["orders", "list", "--all", "--jsonl", "--fields", "id"], { script: twoPages });
    const rows = lines.stdout.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rows).toEqual([{ id: "ord_1" }, { id: "ord_2" }, { id: "ord_3" }]);
  });

  // One call (--raw) has no paging walk, so --page-size goes out as the list's own page-size field (Harbor's
  // `limit`); the CLI dropped it, and lockstep check on harbor caught the request without it.
  it("sends --page-size on one --raw call of a list", async () => {
    const one = await runCli(harbor, server, ["orders", "list", "--page-size", "959", "--status", "draft", "--raw"], { script: twoPages });
    expect(one.exit, one.stderr).toBe(0);
    expect(one.requests).toHaveLength(1);
    expect(new URLSearchParams(one.requests[0]!.request.query).get("limit")).toBe("959");
  });

  // Errors are prose only when stderr itself is a terminal (errorsAsJson): a pipe or an agent gets one JSON line.
  it("writes errors as one JSON line on stderr in machine mode and as prose on a terminal", async () => {
    const missing = respond("/v1/customers/missing_9", 404, { error: "no such customer" });
    const machine = await runCli(harbor, server, ["customers", "get", "missing_9", "--json"], { script: missing });
    expect(machine.stderr.trim().split("\n")).toHaveLength(1);
    expect(errorDoc(machine.stderr)).toMatchObject({ reason: "not_found", status: 404, retryable: false });
    expect(errorDoc(machine.stderr)?.next).toContain("harbor customers list");
    const home = mkdtempSync(join(tmpdir(), "kit-cli-tty-"));
    try {
      server.reset();
      server.load(missing);
      const human = await runPty(harbor, ["customers", "get", "missing_9"], kitEnv(harbor, home), "__never_printed__", "");
      expect(human.exit, human.output).toBe(1);
      expect(human.output).toMatch(/^error: /m);
      expect(human.output).toContain("404");
      expect(human.output).toContain("harbor customers list");
      expect(() => JSON.parse(human.output)).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  // The CLI prints no color at all. With stdout on a terminal and stderr piped, the error is one JSON line.
  it("writes a piped stderr as one JSON line with no escape codes, even with stdout on a terminal", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-tty-"));
    try {
      server.reset();
      server.load(respond("/v1/customers/missing_9", 404, { error: "no such customer" }));
      const result = await runTty(harbor, ["customers", "get", "missing_9"], kitEnv(harbor, home));
      expect(result.exit).toBe(1);
      expect(result.stderr.trim().split("\n")).toHaveLength(1);
      expect(errorDoc(result.stderr)).toMatchObject({ reason: "not_found", status: 404 });
      expect(result.stderr).not.toContain("\u001b[");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses two output modes, warns on a --fields typo, and says why a list has no --limit", async () => {
    const both = await runCli(harbor, server, ["customers", "list", "--json", "--jsonl"]);
    expect(both.exit).toBe(2);
    expect(both.stderr).toContain("choose one of --json, --jsonl and --raw");
    const typo = await runCli(harbor, server, ["customers", "get", "cus_1", "--fields", "nope", "--json"], { script: respond("/v1/customers/cus_1", 200, customer) });
    expect(typo.exit, typo.stderr).toBe(0);
    expect(typo.stderr).toContain("nope");
    const unpaged = await runCli(harbor, server, ["customers", "list", "--limit", "2", "--json"]);
    expect(unpaged.exit).toBe(2);
    expect(errorDoc(unpaged.stderr)?.error).toContain("--limit applies to lists only");
    expect(unsent([both, unpaged])).toBe(0);
    expect((await runCli(harbor, server, ["customers", "get", "cus_1", "--fields", "id,email", "--json"], { script: respond("/v1/customers/cus_1", 200, customer) })).stderr).toBe("");
  });
});

describe("did you mean", () => {
  it("suggests the nearest resource, command, flag, and enum value", async () => {
    expect((await runCli(harbor, server, ["custmers", "list", "--json"])).stderr).toContain("harbor customers");
    expect((await runCli(harbor, server, ["orders", "lsit", "--json"])).stderr).toContain("did you mean harbor orders list");
    expect((await runCli(harbor, server, ["orders", "list", "--stauts", "paid", "--json"])).stderr).toContain("did you mean --status");
    expect((await runCli(harbor, server, ["orders", "list", "--status", "piad", "--json"])).stderr).toContain("one of: draft, paid, shipped, cancelled");
  });
});

describe("secrets", () => {
  const canary = "canary_CANARY_5f3a9c1d7e";

  it("never prints the key under --debug or --dry-run", async () => {
    const options: RunOptions = { credential: canary, script: customers };
    const outputs = [
      await runCli(harbor, server, ["customers", "list", "--debug", "--json"], options),
      await runCli(harbor, server, ["customers", "list", "--json"], { ...options, env: { HARBOR_DEBUG: "1" } }),
      await runCli(harbor, server, ["customers", "create", "--email", "a@example.com", "--name", "A", "--dry-run", "--json"], options),
      await runCli(harbor, server, ["customers", "create", "--email", "a@example.com", "--name", "A", "--dry-run"], options),
      await runCli(harbor, server, ["auth", "status", "--json"], options),
    ];
    for (const run of outputs) {
      expect(run.stdout + run.stderr).not.toContain(canary);
      expect(run.stdout + run.stderr).not.toContain("CANARY");
    }
    expect(outputs[0]?.stderr).toContain("debug: credential from HARBOR_API_KEY");
    expect(outputs[1]?.stderr).toContain("debug: credential from HARBOR_API_KEY");
  });

  it("never prints a secret carried in the base URL, on any line that names it", async () => {
    // Port 1 refuses: the network failure names the base URL too.
    for (const base of [`http://user:${canary}@127.0.0.1:1`, `http://${canary}@127.0.0.1:1`, `http://127.0.0.1:1/?access_token=${canary}`]) {
      const outputs = [
        await runCli(harbor, server, ["customers", "list", "--base-url", base, "--debug", "--max-retries", "0"]),
        await runCli(harbor, server, ["customers", "list", "--base-url", base, "--max-retries", "0", "--json"]),
        await runCli(harbor, server, ["auth", "status", "--json"], { baseUrl: base }),
      ];
      expect(outputs[0]?.stderr).toContain("debug: credential from");
      for (const run of outputs) expect(run.stdout + run.stderr, base).not.toContain("CANARY");
    }
  });
});

describe("dry run and body input", () => {
  it("builds the same body from field flags, a file, and stdin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kit-cli-body-"));
    try {
      const file = join(dir, "customer.json");
      const text = '{"email":"a@example.com","name":"A"}';
      writeFileSync(file, text);
      const plan = async (args: string[], stdin?: string) => {
        const run = await runCli(harbor, server, ["customers", "create", ...args, "--dry-run", "--json"], stdin !== undefined ? { stdin } : {});
        expect(run.exit, run.stderr).toBe(0);
        expect(run.requests).toHaveLength(0);
        return (JSON.parse(run.stdout) as { body: unknown }).body;
      };
      const flags = await plan(["--email", "a@example.com", "--name", "A"]);
      expect(flags).toEqual({ email: "a@example.com", name: "A" });
      expect(await plan(["--data", `@${file}`])).toEqual(flags);
      expect(await plan(["--data", "-"], text)).toEqual(flags);
      expect(await plan(["--data", '{"email":"a@example.com"}', "--name", "A"])).toEqual(flags);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("help and discovery", () => {
  it("gives every command its own help with a summary, usage, and examples", async () => {
    const tree = await treeOf(harbor);
    expect(tree.commands.length).toBeGreaterThan(10);
    for (const command of tree.commands) {
      const help = await runCli(harbor, server, [...command.name.split(" "), "--help"], { credential: null });
      expect(help.exit, command.name).toBe(0);
      if (command.summary) expect(help.stdout.split("\n")[0], command.name).toBe(command.summary);
      expect(help.stdout, command.name).toContain(`Usage: harbor ${command.name}`);
      expect(help.stdout, command.name).toContain("Examples:\n  $ harbor ");
      expect(help.requests).toHaveLength(0);
    }
  });

  it("ships examples that parse: every one dry-runs with exit 0", async () => {
    expect(await failingExamples(harbor)).toEqual([]);
    expect((await treeOf(harbor)).commands.flatMap((command) => command.examples).length).toBeGreaterThan(10);
  });

  it("ships runnable examples for required nulls, required flags with no default, and keyless kits", async () => {
    // null-clear: a required nullable body field. amadeus: required query and header flags with no enum.
    // polar-slice and token-resource: kits whose SDK refuses to run without a key. A dry run checks the key too
    // (design-pr7 5.2), so the examples run with one. The amadeus cookie command is the case below.
    for (const path of ["test/fixtures/null-clear.yaml", "test/fixtures/amadeus-required-inputs.yaml", "test/fixtures/polar-slice.yaml", "test/fixtures/token-resource.yaml"]) {
      const kit = kitOf(path);
      const examples = (await treeOf(kit)).commands.flatMap((command) => command.examples);
      expect(examples.length, path).toBeGreaterThan(0);
      expect(examples.join("\n"), path).not.toMatch(/'?<[A-Z][A-Z0-9-]*>'?/);
      const failures = await failingExamples(kit);
      expect(failures.filter((line) => !line.startsWith(`${kit.identity.bins.cli} profiles list `)), path).toEqual([]);
    }
  });

  // Known gap, reported as a core change request: the model's ExampleValues (src/client/model.ts) carries no cookies,
  // so an example never fills a required cookie input and the line fails validation. The legacy CLI filled it.
  // This case turns red once the gap is closed; then make it a plain it().
  it.fails("ships a runnable example for a command with a required cookie flag", async () => {
    const kit = kitOf("test/fixtures/amadeus-required-inputs.yaml");
    expect((await failingExamples(kit)).filter((line) => line.startsWith(`${kit.identity.bins.cli} profiles list `))).toEqual([]);
  });
});

describe("shell completion", () => {
  it("emits bash, zsh, fish, and powershell scripts that call back into the CLI", async () => {
    for (const shell of ["bash", "zsh", "fish", "powershell"]) {
      const run = await runCli(harbor, server, ["completion", shell], { credential: null });
      expect(run.exit, shell).toBe(0);
      expect(run.stdout, shell).toContain("harbor");
      expect(run.stdout, shell).toContain("__complete");
    }
    const tcsh = await runCli(harbor, server, ["completion", "tcsh"], { credential: null });
    expect(tcsh.exit).toBe(2);
  });
});

describe("auth and profiles", () => {
  it("does not prompt when it cannot ask", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-auth-"));
    try {
      const run = await runCli(harbor, server, ["auth", "login", "--json"], { home, credential: null, stdin: "" });
      expect(run.exit).toBe(2);
      expect(errorDoc(run.stderr)).toMatchObject({ reason: "action_required", cause: "usage" });
      expect(existsSync(join(home, ".config", harbor.identity.bins.cli, "profiles.json"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses a key given as an argument without echoing it", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-auth-"));
    try {
      const pasted = await runCli(harbor, server, ["auth", "login", "sk_live_abcdef123456789", "--json"], { home, credential: null, stdin: "" });
      expect(pasted.exit).toBe(2);
      expect(pasted.stdout + pasted.stderr).not.toContain("abcdef123456789");
      expect(existsSync(join(home, ".config", harbor.identity.bins.cli, "profiles.json"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("documents login --token-stdin, status, and logout in its own help", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-auth-"));
    try {
      for (const args of [["auth", "--help"], ["auth", "login", "--help"], ["help", "auth"]]) {
        // A piped credential next to --help is not read: help runs nothing.
        const run = await runCli(harbor, server, args, { home, credential: null, stdin: "sk_test_piped_9\n" });
        expect(run.exit, args.join(" ")).toBe(0);
        expect(run.stdout, args.join(" ")).toMatch(/auth login \[--token-stdin\][\s\S]*auth status[\s\S]*auth logout/);
        expect(run.requests).toHaveLength(0);
      }
      expect(existsSync(join(home, ".config", harbor.identity.bins.cli, "profiles.json"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("prompts on a terminal", () => {
  it("treats Ctrl-D at the confirmation as no and Ctrl-C as interrupted, and sends nothing", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-pty-"));
    try {
      server.reset();
      server.load({ steps: [{ match: { method: "DELETE" }, respond: [{ status: 204 }] }] });
      const env = kitEnv(vault, home);
      const eof = await runPty(vault, ["accounts", "delete", "acc_1"], env, "[y/N]", "\u0004");
      expect(eof.exit, eof.output).toBe(2);
      expect(eof.output).toContain("Not sent.");
      const interrupt = await runPty(vault, ["accounts", "delete", "acc_1"], env, "[y/N]", "\u0003");
      expect(interrupt.exit, interrupt.output).toBe(130);
      expect(server.exchanges()).toHaveLength(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("never stores a control character typed at the hidden key prompt, and stores nothing on Ctrl-C", async () => {
    const home = mkdtempSync(join(tmpdir(), "kit-cli-pty-"));
    try {
      const env = kitEnv(harbor, home);
      delete env[harbor.identity.credentialEnv];
      const file = join(home, ".config", harbor.identity.bins.cli, "profiles.json");
      const interrupted = await runPty(harbor, ["auth", "login"], env, "(it is not shown)", "abc\u0003");
      expect(interrupted.exit, interrupted.output).toBe(130);
      expect(existsSync(file)).toBe(false);
      const ended = await runPty(harbor, ["auth", "login"], env, "(it is not shown)", "abc\u0004");
      expect(ended.output).not.toContain("abc");
      if (existsSync(file)) expect(readFileSync(file, "utf8")).not.toMatch(/[\u0000-\u001f]abc|abc[\u0000-\u0009\u000b-\u001f]/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("event streams", () => {
  it("prints the first event of a stream that never ends, piped with no mode flag", async () => {
    const sse = kitOf("test/fixtures/sse.yaml");
    // A server that writes one event and never ends: the CLI must print without waiting for the close.
    const never = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"tick":1}\n\n');
    });
    await new Promise<void>((ready) => never.listen(0, "127.0.0.1", ready));
    const address = never.address();
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const child = spawn(process.execPath, [sse.bin, "events", "list"], { env: { PATH: process.env.PATH ?? "", HOME: tmpdir(), [sse.identity.baseUrlEnv]: url, [sse.identity.credentialEnv]: "sk_test_cli_0001" } });
    try {
      const first = await new Promise<string>((done, fail) => {
        const timer = setTimeout(() => fail(new Error("no event within 5 s")), 5_000);
        child.stdout.on("data", (chunk: Buffer) => {
          clearTimeout(timer);
          done(String(chunk));
        });
      });
      expect(JSON.parse(first.split("\n")[0] ?? "")).toEqual({ tick: 1 });
    } finally {
      child.kill("SIGKILL");
      never.closeAllConnections();
      await new Promise((closed) => never.close(closed));
    }
  });

  // A stream prints each event as it arrives, one JSON line, with --json too: it never waits for the end to print.
  it("prints each event as one JSON line as it arrives, piped and with --json", async () => {
    const sse = kitOf("test/fixtures/sse.yaml");
    const finite: Script = { steps: [{ match: { path: "/v1/events" }, respond: [{ status: 200, headers: { "content-type": "text/event-stream" }, body: { text: 'data: {"tick":1}\n\ndata: {"tick":2}\n\n' } }] }] };
    const piped = await runCli(sse, server, ["events", "list"], { script: finite });
    expect(piped.stdout).toBe('{"tick":1}\n{"tick":2}\n');
    const whole = await runCli(sse, server, ["events", "list", "--json"], { script: finite });
    expect(whole.stdout.trim().split("\n").map((line) => JSON.parse(line) as unknown)).toEqual([{ tick: 1 }, { tick: 2 }]);
  });
});

describe("credentials the SDK checks itself", () => {
  // design-pr7 5.2: the credential check (step 3) comes before the dry run (step 5), so a dry run needs the key too.
  it("refuses a dry run with no key with exit 4, names the variable, and sends nothing", async () => {
    const polar = kitOf("test/fixtures/polar-slice.yaml");
    const run = await runCli(polar, server, ["checkouts", "list", "--dry-run", "--json"], { credential: null });
    expect(run.exit, run.stderr).toBe(4);
    expect(errorDoc(run.stderr)).toMatchObject({ reason: "auth_missing", sent: "none" });
    expect(run.stderr).toContain(polar.identity.credentialEnv);
    expect(run.requests).toHaveLength(0);
  });

  it("reports an SDK auth refusal as exit 4, never as could-not-reach", async () => {
    const twoKey = kitOf("test/fixtures/cli-two-scheme-auth.yaml");
    const run = await runCli(twoKey, server, ["reports", "list", "--json"]);
    expect(run.exit, run.stderr).toBe(4);
    expect(errorDoc(run.stderr)).toMatchObject({ reason: "auth_missing", exit_code: 4, retryable: false });
    expect(run.requests).toHaveLength(0);
  });
});

describe("path arguments", () => {
  it("takes ids in the order the path names them, whatever order the spec declares", async () => {
    const order = kitOf("test/fixtures/cli-path-order.yaml");
    const help = await runCli(order, server, ["orgs", "requests", "get", "--help"], { credential: null });
    expect(help.stdout).toContain("Usage: path-order orgs requests get <org_id> <id>");
    const plan = JSON.parse((await runCli(order, server, ["orgs", "requests", "get", "acme", "7", "--dry-run", "--json"])).stdout) as { url: string };
    expect(plan.url).toBe(`${server.url}/orgs/acme/requests/7`);
    const removal = JSON.parse((await runCli(order, server, ["orgs", "requests", "delete", "acme", "7", "--yes", "--dry-run", "--json"])).stdout) as { url: string };
    expect(removal.url).toBe(`${server.url}/orgs/acme/requests/7`);
  });

  it("refuses an empty id with exit 2 and sends nothing", async () => {
    const order = kitOf("test/fixtures/cli-path-order.yaml");
    const runs: CliRun[] = [];
    for (const args of [["customers", "get", ""], ["customers", "get", "--id", ""]]) {
      const run = await runCli(harbor, server, [...args, "--json"]);
      expect(run.exit, `${JSON.stringify(args)}: ${run.stderr}`).toBe(2);
      expect(errorDoc(run.stderr)).toMatchObject({ reason: "action_required", cause: "validation" });
      expect(run.stderr).toContain("would change the route");
      runs.push(run);
    }
    runs.push(await runCli(order, server, ["orgs", "requests", "delete", "acme", "", "--yes", "--json"]));
    expect(runs.at(-1)?.exit).toBe(2);
    expect(unsent(runs)).toBe(0);
  });

  // An integer the spec types as integer is refused past 2^53, in the path too: it is never rounded and sent.
  it("never rounds an integer past 2^53: a path id and a body value are both refused", async () => {
    const order = kitOf("test/fixtures/cli-path-order.yaml");
    const path = await runCli(order, server, ["orgs", "counters", "get", "acme", "9007199254740993", "--dry-run", "--json"]);
    expect(path.exit, path.stderr).toBe(2);
    expect(errorDoc(path.stderr)?.error).toContain("<counter> should be an integer between");
    expect(path.requests).toHaveLength(0);
    const body = await runCli(harbor, server, ["orders", "items", "create", "order_1", "--sku", "s", "--quantity", "9007199254740993", "--dry-run", "--json"]);
    expect(body.exit, body.stderr).toBe(2);
    expect(errorDoc(body.stderr)?.error).toContain("--quantity should be an integer between");
  });
});

describe("single-file distribution", () => {
  it("runs the bin on Node with only the package's files beside it", async () => {
    // The bin loads the kit table and runtime from agent/ and the SDK from dist/sdk: no node_modules.
    const lonely = mkdtempSync(join(tmpdir(), "kit-cli-single-"));
    try {
      mkdirSync(join(lonely, "bin"));
      cpSync(harbor.bin, join(lonely, "bin", `${harbor.identity.bins.cli}.mjs`));
      for (const part of ["agent", "dist", "cli-surface.json", "package.json"]) cpSync(join(harbor.dir, part), join(lonely, part), { recursive: true });
      const moved: ContractKit = { ...harbor, dir: lonely, bin: join(lonely, "bin", `${harbor.identity.bins.cli}.mjs`), cleanup: () => undefined };
      const run = await runCli(moved, server, ["customers", "get", "cus_1", "--json"], { script: respond("/v1/customers/cus_1", 200, customer) });
      expect(run.exit, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout)).toMatchObject({ id: "cus_1" });
    } finally {
      rmSync(lonely, { recursive: true, force: true });
    }
  });
});
