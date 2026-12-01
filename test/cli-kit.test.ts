import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { seededIds, seededRows } from "./helpers/reference.js";
import { kitCalls } from "../src/legacy-emit/docs.js";
import { readCliSpec } from "../src/cli-kit/emit.js";
import { cliEnvOfFiles, cliProcessEnv, type CliEnvNames } from "../src/cli-kit/model.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";

// The customer CLI, driven as a user and an agent drive it: the single-file bin,
// a real reference server over HTTP, and a pty when the test is about terminals.

const harborIr = parseOpenApi("examples/harbor/openapi.yaml", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
const widgetIr = parseOpenApi("examples/widget/openapi.yaml", readFileSync(resolve("examples/widget/openapi.yaml"), "utf8"));
const harborFiles = generateSurfaces(harborIr).files;
const widgetFiles = generateSurfaces(widgetIr).files;

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function kitDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-cli-kit-"));
  writeGenerated(dir, files);
  return dir;
}

function fixtureKit(path: string): { ir: ReturnType<typeof parseOpenApi>; files: Record<string, string>; bin: string; names: CliEnvNames } {
  const ir = parseOpenApi(path, readFileSync(resolve(path), "utf8"));
  const files = generateSurfaces(ir).files;
  const name = Object.keys((JSON.parse(files["package.json"] ?? "{}") as { bin: Record<string, string> }).bin)[0] ?? "";
  return { ir, files, bin: join(kitDir(files), "bin", `${name}.mjs`), names: cliEnvOfFiles(files)! };
}

/** Only the variables a test sets: no inherited agent or CI marker changes the CLI's mode. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "TMPDIR", "SYSTEMROOT"];
  const base: NodeJS.ProcessEnv = {};
  for (const name of keep) if (process.env[name] !== undefined) base[name] = process.env[name];
  return { ...base, ...extra };
}

function run(bin: string, args: string[], env: Record<string, string> = {}, stdin?: string): Promise<Run> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [bin, ...args], { env: cleanEnv(env) });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`cli timed out: ${args.join(" ")}`));
    }, 15_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", fail);
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
    child.stdin.end(stdin ?? "");
  });
}

/** Run under a pseudo-terminal for stdout only, the way a person's shell runs it. Async: the reference server shares this event loop. */
function runTty(bin: string, args: string[], env: Record<string, string>): Promise<Run> {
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
    const child = spawn("python3", ["-c", helper, process.execPath, bin, ...args], { env: cleanEnv(env), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`tty cli timed out: ${args.join(" ")}`));
    }, 15_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", fail);
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout: stdout.replace(/\r\n/g, "\n"), stderr });
    });
  });
}

/**
 * Run with stdin, stdout, and stderr on one pseudo-terminal, as an interactive shell does: wait for
 * `waitFor` in the output, then type `send` (control characters included). The exit code is the
 * process's own, or 128 + signal when a signal killed it.
 */
function runPty(bin: string, args: string[], env: Record<string, string>, waitFor: string, send: string): Promise<{ status: number; output: string }> {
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
    const child = spawn("python3", ["-c", helper, process.execPath, bin, ...args], {
      env: cleanEnv({ ...env, PTY_WAIT: waitFor, PTY_SEND: Buffer.from(send).toString("hex") }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`pty cli timed out: ${args.join(" ")}`));
    }, 15_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", fail);
    child.on("close", () => {
      clearTimeout(timer);
      done({ status: Number(stderr.trim().split("\n").pop()), output: stdout.replace(/\r\n/g, "\n") });
    });
  });
}

/** A server that records every request it gets. Tests that promise "nothing was sent" read the count. */
async function countingServer(): Promise<{ url: string; count: () => number; close: () => Promise<void> }> {
  let requests = 0;
  const server = createServer((req, res) => {
    requests += 1;
    req.resume();
    res.writeHead(500, { "content-type": "application/json" });
    res.end('{"error":"should not be called"}');
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, count: () => requests, close: () => new Promise((closed) => server.close(() => closed())) };
}

function exampleWords(example: string): string[] {
  return [...example.matchAll(/'((?:[^']|'\\'')*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? "");
}

/** Dry-run every help example of a kit. Returns the ones that did not exit 0, with the reason. */
async function failingExamples(files: Record<string, string>, bin: string, vars: Record<string, string>): Promise<string[]> {
  const failures: string[] = [];
  for (const command of readCliSpec(files["cli.ts"] ?? "")?.commands ?? []) {
    // An @file example gets the body its own command's field-flag example plans, so the file is valid input.
    const dir = mkdtempSync(join(tmpdir(), "cli-examples-"));
    const fileExample = command.examples.find((example) => example.includes(" --data @"));
    if (fileExample) {
      const planned = await run(bin, [...exampleWords(command.examples[0] ?? ""), "--dry-run", "--json"], vars);
      const name = /--data @(\S+)/.exec(fileExample)?.[1] ?? "body.json";
      writeFileSync(join(dir, name), JSON.stringify((JSON.parse(planned.stdout || "{}") as { body?: unknown }).body ?? {}));
    }
    for (const example of command.examples) {
      const args = exampleWords(example).map((word) => (word.startsWith("@") ? `@${join(dir, word.slice(1))}` : word));
      const result = await run(bin, [...args, "--dry-run", "--json"], vars);
      if (result.status !== 0) failures.push(`${example} -> ${result.status}: ${result.stderr.trim()}`);
    }
  }
  return failures;
}

const harborDir = kitDir(harborFiles);
const harbor = join(harborDir, "bin/harbor.mjs");
let server: Awaited<ReturnType<typeof startReferenceServer>>;
let env: Record<string, string>;
// The reference server is the stand-in: its ids follow the spec's id schema, so the tests read the
// first customer and order from the list the way a caller would.
let customer: { id: string; name: string; email: string };
let orderId: string;

beforeAll(async () => {
  server = await startReferenceServer(harborIr);
  env = cliProcessEnv(harborFiles, server.url, server.token);
  customer = (await seededRows(server, "/v1/customers"))[0] as typeof customer;
  // Three orders are seeded; two more make a list that is longer than one --limit 3 page.
  for (let n = 0; n < 2; n += 1) {
    const made = await fetch(`${server.url}/v1/orders`, { method: "POST", headers: { authorization: `Bearer ${server.token}`, "content-type": "application/json" }, body: JSON.stringify({ customer_id: customer.id }) });
    if (made.status !== 201) throw new Error(`POST /v1/orders answered ${made.status}`);
  }
  orderId = (await seededIds(server, "/v1/orders"))[0]!;
});

afterAll(async () => {
  await server.close();
});

describe("customer branding", () => {
  it("puts no generator variable in the CLI source, compiled module, or reference page", () => {
    for (const name of ["cli.ts", "dist/cli.mjs", "CLI.md"]) expect(harborFiles[name], name).not.toContain("LOCKSTEP_");
    expect(cliEnvOfFiles(harborFiles)).toEqual({ apiKey: "HARBOR_API_KEY", baseUrl: "HARBOR_BASE_URL", profile: "HARBOR_PROFILE", configDir: "HARBOR_CONFIG_DIR", debug: "HARBOR_DEBUG" });
  });

  it("never sends a LOCKSTEP_TOKEN exported for another tool", async () => {
    const listener = await countingServer();
    try {
      const result = await run(harbor, ["customers", "list", "--json"], { LOCKSTEP_TOKEN: server.token, LOCKSTEP_BASE_URL: listener.url, HARBOR_CONFIG_DIR: mkdtempSync(join(tmpdir(), "cfg-")) });
      expect(result.status).toBe(4);
      expect(JSON.parse(result.stderr)).toMatchObject({ reason: "missing_credential" });
      expect(listener.count()).toBe(0);
    } finally {
      await listener.close();
    }
  });

  it("tells README and AGENTS.md readers that the CLI reads its own key variable", () => {
    // #95 writes these docs now; the CLI's own variable is named in both.
    expect(harborFiles["README.md"]).toContain("The CLI reads its key from `HARBOR_API_KEY`");
    expect(harborFiles["AGENTS.md"]).toContain("The CLI reads `HARBOR_API_KEY` itself.");
    expect(harborFiles["CLI.md"]).toContain("HARBOR_API_KEY");
  });

  it("gives two kits disjoint environment variables", () => {
    const a = Object.values(readCliSpec(harborFiles["cli.ts"] ?? "")?.env ?? {});
    const b = Object.values(readCliSpec(widgetFiles["cli.ts"] ?? "")?.env ?? {});
    expect(a.length).toBe(5);
    expect(a.filter((name) => b.includes(name))).toEqual([]);
  });
});

describe("exit codes", () => {
  it("separates success, usage, API failure, and auth", async () => {
    const cases: Array<[string[], Record<string, string>, number, string | undefined]> = [
      [["customers", "get", customer.id, "--json"], env, 0, undefined],
      [["customers", "list", "--json"], env, 0, undefined],
      [["custmers", "list", "--json"], env, 2, "unknown_command"],
      [["customers", "lst", "--json"], env, 2, "unknown_command"],
      [["customers", "get", "--json"], env, 2, "missing_argument"],
      [["orders", "list", "--status", "bogus", "--json"], env, 2, "invalid_value"],
      [["customers", "get", "missing_9", "--json"], env, 1, "not_found"],
      [["customers", "get", customer.id, "--json"], { ...env, HARBOR_API_KEY: "wrong" }, 4, "unauthenticated"],
      [["customers", "get", customer.id, "--json"], { ...env, HARBOR_BASE_URL: "http://127.0.0.1:9", HARBOR_API_KEY: "x" }, 1, "connection_failed"],
    ];
    for (const [args, vars, code, reason] of cases) {
      const result = await run(harbor, [...args, "--max-retries", "0"], vars);
      expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(code);
      if (reason) {
        expect(result.stdout, args.join(" ")).toBe("");
        const error = JSON.parse(result.stderr) as { reason: string; exit_code: number };
        expect(error.reason, args.join(" ")).toBe(reason);
        expect(error.exit_code).toBe(code);
      }
    }
  });

  it("refuses bad input before any request is sent", async () => {
    const listener = await countingServer();
    try {
      const vars = { HARBOR_BASE_URL: listener.url, HARBOR_API_KEY: "key_000000000000" };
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
        ["orders", "add-item", "order_1", "--data", '{"sku":"s","quantity":"2"}'],
      ]) {
        const result = await run(harbor, [...args, "--json"], vars);
        expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(2);
      }
      expect(listener.count()).toBe(0);
    } finally {
      await listener.close();
    }
  });

  it("documents the table in help and in the schema dump", async () => {
    const human = await run(harbor, ["help", "exit-codes"]);
    expect(human.stdout).toMatch(/0 ok[\s\S]*1 failure[\s\S]*2 usage[\s\S]*4 auth[\s\S]*130 interrupted/);
    const dump = JSON.parse((await run(harbor, ["help", "--json"])).stdout) as { exit_codes: Array<{ code: number }> };
    expect(dump.exit_codes.map((row) => row.code)).toEqual([0, 1, 2, 4, 130]);
  });
});

describe("output modes", () => {
  it("prints JSON byte-equal to the SDK when piped, and a table on a terminal", async () => {
    const piped = await run(harbor, ["customers", "list"], env);
    expect(piped.status).toBe(0);
    const rows = JSON.parse(piped.stdout) as Array<{ id: string }>;
    expect(rows[0]?.id).toBe(customer.id);
    const tty = await runTty(harbor, ["customers", "list"], env);
    expect(tty.status, tty.stderr).toBe(0);
    expect(tty.stdout).toContain("\u001b[1m");
    expect(tty.stdout).toMatch(/ID\s+NAME\s+EMAIL/);
    const cell = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    expect(tty.stdout).toMatch(new RegExp(`${cell(customer.id)}\\s+${cell(customer.name)}\\s+${cell(customer.email)}`));
    expect(() => JSON.parse(tty.stdout)).toThrow();
  });

  it("drops color for NO_COLOR and --no-color, and never colors piped output", async () => {
    const noColor = await runTty(harbor, ["customers", "list"], { ...env, NO_COLOR: "1" });
    expect(noColor.stdout).toContain(customer.id);
    expect(noColor.stdout).not.toContain("\u001b[");
    expect((await runTty(harbor, ["customers", "list", "--no-color"], env)).stdout).not.toContain("\u001b[");
    expect((await run(harbor, ["customers", "list", "--human"], env)).stdout).not.toContain("\u001b[");
  });

  it("selects fields and streams list rows as JSON lines", async () => {
    const fields = await run(harbor, ["customers", "get", customer.id, "--json", "--fields", "id,email"], env);
    expect(JSON.parse(fields.stdout)).toEqual({ id: customer.id, email: customer.email });
    const lines = await run(harbor, ["orders", "list", "--all", "--jsonl", "--fields", "id"], env);
    const rows = lines.stdout.trim().split("\n").map((line) => JSON.parse(line) as { id: string });
    expect(rows.length).toBeGreaterThan(3);
    expect(rows.every((row) => Object.keys(row).join() === "id")).toBe(true);
  });

  it("walks pages for --limit and --all and says whether the list is complete", async () => {
    const limited = JSON.parse((await run(harbor, ["orders", "list", "--limit", "3", "--json"], env)).stdout) as { data: unknown[]; complete: boolean };
    expect(limited.data).toHaveLength(3);
    expect(limited.complete).toBe(false);
    const all = JSON.parse((await run(harbor, ["orders", "list", "--all", "--json"], env)).stdout) as { data: unknown[]; complete: boolean };
    expect(all.complete).toBe(true);
    expect(all.data.length).toBeGreaterThan(3);
  });

  it("writes errors as one JSON line on stderr in machine mode and as prose on a terminal", async () => {
    const machine = await run(harbor, ["customers", "get", "missing_9", "--json"], env);
    expect(machine.stderr.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(machine.stderr)).toMatchObject({ reason: "not_found", status: 404, retryable: false, next: ["harbor customers list"] });
    const human = await run(harbor, ["customers", "get", "missing_9", "--human"], env);
    expect(human.stderr).toMatch(/^error: 404 Not Found/);
    expect(human.stderr).toContain("next: harbor customers list");
  });

  it("colors stderr only when stderr itself is a terminal", async () => {
    // stdout on a pty, stderr piped to a file: the error text must carry no escape codes.
    const result = await runTty(harbor, ["customers", "get", "missing_9"], env);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^error: 404 Not Found/);
    expect(result.stderr).not.toContain("\u001b[");
  });

  it("refuses two output modes, warns on a --fields typo, and says why a list has no --limit", async () => {
    const both = await run(harbor, ["customers", "list", "--json", "--human"], env);
    expect(both.status).toBe(2);
    expect(both.stderr).toContain("cannot be combined");
    const typo = await run(harbor, ["customers", "list", "--fields", "nope", "--json"], env);
    expect(typo.status).toBe(0);
    expect(JSON.parse(typo.stderr)).toMatchObject({ reason: "unknown_field", fields: ["nope"] });
    expect(JSON.parse(typo.stdout)).toEqual(expect.arrayContaining([{}]));
    const unpaged = await run(harbor, ["customers", "list", "--limit", "2", "--json"], env);
    expect(unpaged.status).toBe(2);
    expect((JSON.parse(unpaged.stderr) as { error: string }).error).toContain("--limit works only on paged lists");
    expect((await run(harbor, ["customers", "list", "--fields", "id,email", "--json"], env)).stderr).toBe("");
  });
});

describe("did you mean", () => {
  it("suggests the nearest resource, command, flag, and enum value", async () => {
    expect((await run(harbor, ["custmers", "list", "--json"], env)).stderr).toContain("Did you mean 'customers'?");
    expect((await run(harbor, ["orders", "lsit", "--json"], env)).stderr).toContain("Did you mean 'list'?");
    expect((await run(harbor, ["orders", "list", "--stauts", "paid", "--json"], env)).stderr).toContain("Did you mean --status?");
    expect((await run(harbor, ["orders", "list", "--status", "piad", "--json"], env)).stderr).toContain("Did you mean 'paid'?");
  });
});

describe("secrets", () => {
  const canary = "canary_CANARY_5f3a9c1d7e";

  it("never prints the key under --verbose or --dry-run", async () => {
    const vars = { ...env, HARBOR_API_KEY: canary };
    const outputs = [
      await run(harbor, ["customers", "list", "--verbose", "--json"], vars),
      await run(harbor, ["customers", "create", "--email", "a@example.com", "--name", "A", "--dry-run", "--json"], vars),
      await run(harbor, ["customers", "create", "--email", "a@example.com", "--name", "A", "--dry-run", "--human"], vars),
      await run(harbor, ["auth", "status", "--json"], vars),
    ];
    for (const result of outputs) {
      expect(result.stdout + result.stderr).not.toContain(canary);
      expect(result.stdout + result.stderr).not.toContain("CANARY");
    }
    expect(outputs[0]?.stderr).toContain("authorization: Bearer ****1d7e");
    const debug = await run(harbor, ["customers", "list", "--json"], { ...vars, HARBOR_DEBUG: "1" });
    expect(debug.stderr).toContain("> GET ");
    expect(debug.stdout + debug.stderr).not.toContain(canary);
    expect(JSON.parse(outputs[3]?.stdout ?? "{}")).toMatchObject({ key: "****1d7e", key_source: "HARBOR_API_KEY" });
  });

  it("never prints a secret carried in the base URL, on any line that names it", async () => {
    // Port 1 refuses: the connection_failed message and hint name the base URL too.
    for (const base of [`http://user:${canary}@127.0.0.1:1`, `http://${canary}@127.0.0.1:1`, `http://127.0.0.1:1/?access_token=${canary}`]) {
      const vars = { HARBOR_API_KEY: "key_000000000000", HARBOR_CONFIG_DIR: mkdtempSync(join(tmpdir(), "cfg-")) };
      const outputs = [
        await run(harbor, ["customers", "list", "--base-url", base, "--verbose", "--max-retries", "0", "--human"], vars),
        await run(harbor, ["customers", "list", "--base-url", base, "--max-retries", "0", "--json"], vars),
        await run(harbor, ["auth", "status", "--json"], { ...vars, HARBOR_BASE_URL: base }),
      ];
      expect(outputs[0]?.stderr).toContain("* base url ");
      for (const result of outputs) expect(result.stdout + result.stderr, base).not.toContain("CANARY");
    }
  });
});

describe("dry run and body input", () => {
  it("prints the planned request and sends nothing", async () => {
    const listener = await countingServer();
    try {
      const vars = { HARBOR_BASE_URL: listener.url, HARBOR_API_KEY: "key_000000000000" };
      const result = await run(harbor, ["customers", "create", "--email", "a@example.com", "--name", "A", "--dry-run", "--json"], vars);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ outcome: "planned", method: "POST", url: `${listener.url}/v1/customers`, body: { email: "a@example.com", name: "A" } });
      expect(listener.count()).toBe(0);
    } finally {
      await listener.close();
    }
  });

  it("builds the same body from field flags, a file, and stdin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cli-body-"));
    const file = join(dir, "customer.json");
    writeFileSync(file, '{"email":"a@example.com","name":"A"}');
    const plan = async (args: string[], stdin?: string) =>
      JSON.parse((await run(harbor, ["customers", "create", ...args, "--dry-run", "--json"], env, stdin)).stdout) as { body: unknown };
    const flags = await plan(["--email", "a@example.com", "--name", "A"]);
    expect((await plan(["--data", `@${file}`])).body).toEqual(flags.body);
    expect((await plan(["--data", "-"], '{"email":"a@example.com","name":"A"}')).body).toEqual(flags.body);
    expect((await plan(["--data", '{"email":"a@example.com"}', "--name", "A"])).body).toEqual(flags.body);
  });
});

describe("help and discovery", () => {
  it("prints only the version for --version", async () => {
    const result = await run(harbor, ["--version"]);
    expect(result.stdout).toBe("0.1.0\n");
    expect(result.status).toBe(0);
  });

  it("gives every command its own help with a summary, usage, and examples", async () => {
    const spec = readCliSpec(harborFiles["cli.ts"] ?? "");
    for (const command of spec?.commands ?? []) {
      const help = await run(harbor, [...command.key.split(" "), "--help"]);
      expect(help.status).toBe(0);
      expect(help.stdout.split("\n")[0]).toBe(command.summary);
      expect(help.stdout).toContain(`Usage\n  harbor ${command.key}`);
      expect(help.stdout).toContain("Examples\n  $ harbor ");
    }
  });

  it("ships examples that parse: every one dry-runs with exit 0", async () => {
    expect(await failingExamples(harborFiles, harbor, env)).toEqual([]);
    expect((readCliSpec(harborFiles["cli.ts"] ?? "")?.commands ?? []).flatMap((command) => command.examples).length).toBeGreaterThan(10);
  });

  it("ships runnable examples for required nulls, required flags with no default, and keyless kits", async () => {
    // null-clear: a required nullable body field. amadeus: required query, header, and cookie flags
    // with no enum. polar-slice and token-resource: kits whose SDK refuses to run without a key.
    for (const path of ["test/fixtures/null-clear.yaml", "test/fixtures/amadeus-required-inputs.yaml", "test/fixtures/polar-slice.yaml", "test/fixtures/token-resource.yaml"]) {
      const kit = fixtureKit(path);
      const examples = (readCliSpec(kit.files["cli.ts"] ?? "")?.commands ?? []).flatMap((command) => command.examples);
      expect(examples.join("\n"), path).not.toMatch(/'?<[A-Z][A-Z0-9-]*>'?/);
      expect(await failingExamples(kit.files, kit.bin, { [kit.names.configDir]: mkdtempSync(join(tmpdir(), "cfg-")) }), path).toEqual([]);
    }
    const nullClear = fixtureKit("test/fixtures/null-clear.yaml");
    expect(readCliSpec(nullClear.files["cli.ts"] ?? "")?.commands[0]?.examples[0]).toBe("items update item_1 --rating null");
  });

  it("dumps every operation as machine-readable JSON", async () => {
    const dump = JSON.parse((await run(harbor, ["help", "--json"])).stdout) as { commands: Array<{ name: string; flags: Array<{ name: string; type: string }> }> };
    expect(dump.commands).toHaveLength(harborIr.resources.flatMap((resource) => resource.operations).length);
    const list = dump.commands.find((command) => command.name === "orders list");
    expect(list?.flags.find((flag) => flag.name === "status")).toMatchObject({ type: "string", enum: ["draft", "paid", "shipped", "cancelled"] });
  });

  it("keeps the old SDK spelling working as a hidden alias", async () => {
    const result = await run(harbor, ["orders", "listItems", orderId, "--json"], env);
    expect(result.status, result.stderr).toBe(0);
    expect(kitCalls(harborIr)[0]?.cliArgs.slice(0, 3)).toEqual(["customers", "get", "customer_1"]);
  });
});

describe("shell completion", () => {
  it("emits bash, zsh, fish, and powershell scripts that call back into the CLI", async () => {
    for (const [shell, marker] of [["bash", "complete -o default -F _harbor harbor"], ["zsh", "compdef _harbor harbor"], ["fish", "complete -c harbor -f"], ["powershell", "Register-ArgumentCompleter -Native -CommandName harbor"]] as const) {
      const result = await run(harbor, ["completion", shell]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(marker);
      expect(result.stdout).toContain("harbor __complete");
    }
    expect((await run(harbor, ["completion", "tcsh"])).status).toBe(2);
  });

  it("completes resources, commands, flags, and enum values offline", async () => {
    const complete = async (...words: string[]) => (await run(harbor, ["__complete", ...words], { HARBOR_BASE_URL: "http://127.0.0.1:9" })).stdout.trim().split("\n");
    expect(await complete("")).toEqual(expect.arrayContaining(["customers", "orders", "auth", "completion", "help"]));
    expect(await complete("orders", "l")).toEqual(["list", "list-items"]);
    expect(await complete("orders", "list", "--st")).toEqual(["--status"]);
    expect(await complete("orders", "list", "--status", "")).toEqual(["cancelled", "draft", "paid", "shipped"]);
  });

  it("works when bash sources the script", () => {
    const shim = mkdtempSync(join(tmpdir(), "cli-shim-"));
    writeFileSync(join(shim, "harbor"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(harbor)} "$@"\n`);
    chmodSync(join(shim, "harbor"), 0o755);
    const script = 'eval "$(harbor completion bash)"; COMP_WORDS=(harbor orders list --st); COMP_CWORD=3; _harbor; printf "%s\\n" "${COMPREPLY[@]}"';
    const result = spawnSync("bash", ["-c", script], { env: cleanEnv({ PATH: `${shim}:${process.env.PATH ?? ""}` }), encoding: "utf8", timeout: 15_000 });
    expect(result.stdout.trim()).toBe("--status");
  });
});

describe("auth and profiles", () => {
  it("stores a key with mode 600, uses it, lets the env var win, and logs out", async () => {
    const config = mkdtempSync(join(tmpdir(), "cli-auth-"));
    const vars = { HARBOR_BASE_URL: server.url, HARBOR_CONFIG_DIR: config };
    const login = await run(harbor, ["auth", "login", "--with-token", "--json"], vars, `${server.token}\n`);
    expect(login.status, login.stderr).toBe(0);
    expect(login.stdout).not.toContain(server.token);
    expect(statSync(join(config, "config.json")).mode & 0o777).toBe(0o600);
    expect((await run(harbor, ["customers", "get", customer.id, "--json"], vars)).status).toBe(0);
    const status = JSON.parse((await run(harbor, ["auth", "status", "--json"], vars)).stdout) as { key_source: string };
    expect(status.key_source).toBe("profile default");
    const override = await run(harbor, ["customers", "get", customer.id, "--json", "--verbose"], { ...vars, HARBOR_API_KEY: "wrong_key_123456" });
    expect(override.status).toBe(4);
    expect(override.stderr).toContain("(from HARBOR_API_KEY)");
    const other = await run(harbor, ["customers", "get", customer.id, "--json", "--profile", "staging"], vars);
    expect(other.status).toBe(4);
    expect((await run(harbor, ["auth", "logout", "--json"], vars)).status).toBe(0);
    expect((await run(harbor, ["auth", "status", "--json"], vars)).status).toBe(4);
  });

  it("does not prompt when it cannot ask", async () => {
    const result = await run(harbor, ["auth", "login", "--json"], { HARBOR_CONFIG_DIR: mkdtempSync(join(tmpdir(), "cli-auth-")) }, "");
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stderr)).toMatchObject({ reason: "missing_argument" });
  });

  it("refuses a key given as an argument without echoing it, and a key with a line break", async () => {
    const config = mkdtempSync(join(tmpdir(), "cli-auth-"));
    const vars = { HARBOR_CONFIG_DIR: config };
    const pasted = await run(harbor, ["auth", "login", "sk_live_abcdef123456789", "--json"], vars, "");
    expect(pasted.status).toBe(2);
    expect(pasted.stderr).toContain("keys are never taken as arguments");
    expect(pasted.stdout + pasted.stderr).not.toContain("abcdef123456789");
    const twoLines = await run(harbor, ["auth", "login", "--with-token", "--json"], vars, "a_key_000000\nb_key_000000\n");
    expect(twoLines.status).toBe(2);
    expect(() => statSync(join(config, "config.json"))).toThrow();
  });

  it("documents login --with-token, status, and logout in its own help", async () => {
    for (const args of [["auth", "--help"], ["auth", "login", "--help"], ["help", "auth"]]) {
      const result = await run(harbor, args);
      expect(result.status, args.join(" ")).toBe(0);
      expect(result.stdout, args.join(" ")).toMatch(/auth login \[--with-token\][\s\S]*auth status[\s\S]*auth logout/);
    }
  });
});

describe("destructive commands", () => {
  it("needs --yes when it cannot ask, and sends nothing without it", async () => {
    const dir = kitDir(widgetFiles);
    const widget = join(dir, "bin/widget.mjs");
    const reference = await startReferenceServer(widgetIr);
    const listener = await countingServer();
    try {
      const refused = await run(widget, ["users", "delete", "user_1", "--json"], { WIDGET_BASE_URL: listener.url });
      expect(refused.status).toBe(2);
      expect(JSON.parse(refused.stderr)).toMatchObject({ reason: "confirmation_required", next: ["widget users delete user_1 --yes"] });
      expect(listener.count()).toBe(0);
      const [userId] = await seededIds(reference, "/users", {});
      const confirmed = await run(widget, ["users", "delete", userId!, "--yes", "--json"], cliProcessEnv(widgetFiles, reference.url));
      expect(confirmed.status, confirmed.stderr).toBe(0);
    } finally {
      await listener.close();
      await reference.close();
    }
  });
});

describe("prompts on a terminal", () => {
  it("treats Ctrl-D at the confirmation as no and Ctrl-C as interrupted, and sends nothing", async () => {
    const order = fixtureKit("test/fixtures/cli-path-order.yaml");
    const listener = await countingServer();
    try {
      const vars = { [order.names.baseUrl]: listener.url };
      const eof = await runPty(order.bin, ["orgs", "delete-request", "acme", "7"], vars, "[y/N]", "\u0004");
      expect(eof.status, eof.output).toBe(2);
      expect(eof.output).toContain("Cancelled. Nothing was sent.");
      const interrupt = await runPty(order.bin, ["orgs", "delete-request", "acme", "7"], vars, "[y/N]", "\u0003");
      expect(interrupt.status, interrupt.output).toBe(130);
      expect(interrupt.output).toContain("Interrupted. Nothing was sent.");
      expect(listener.count()).toBe(0);
    } finally {
      await listener.close();
    }
  });

  it("cancels the hidden key prompt on Ctrl-D instead of storing it as part of the key", async () => {
    const config = mkdtempSync(join(tmpdir(), "cli-auth-"));
    const result = await runPty(harbor, ["auth", "login"], { HARBOR_CONFIG_DIR: config }, "(input hidden)", "abc\u0004");
    expect(result.status, result.output).toBe(2);
    expect(result.output).toContain("cancelled; no key was stored");
    expect(() => statSync(join(config, "config.json"))).toThrow();
  });
});

describe("event streams", () => {
  it("prints the first event of a stream that never ends, piped with no mode flag", async () => {
    const sseIr = parseOpenApi("test/fixtures/sse.yaml", readFileSync(resolve("test/fixtures/sse.yaml"), "utf8"));
    const files = generateSurfaces(sseIr).files;
    const bin = join(kitDir(files), "bin", Object.keys((JSON.parse(files["package.json"] ?? "{}") as { bin: Record<string, string> }).bin)[0] + ".mjs");
    const open = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"tick":1}\n\n');
      // Never end: the CLI must print without waiting for the close.
    });
    await new Promise<void>((ready) => open.listen(0, "127.0.0.1", ready));
    const address = open.address();
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    // Piped stdout with no --jsonl: what `events list | jq` and an agent get by default.
    const child = spawn(process.execPath, [bin, "events", "list"], { env: cleanEnv(cliProcessEnv(files, url)) });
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
      open.closeAllConnections();
      await new Promise((closed) => open.close(closed));
    }
  });

  it("prints one array for an explicit --json once a finite stream ends", async () => {
    const sseIr = parseOpenApi("test/fixtures/sse.yaml", readFileSync(resolve("test/fixtures/sse.yaml"), "utf8"));
    const files = generateSurfaces(sseIr).files;
    const bin = join(kitDir(files), "bin", Object.keys((JSON.parse(files["package.json"] ?? "{}") as { bin: Record<string, string> }).bin)[0] + ".mjs");
    const finite = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end('data: {"tick":1}\n\ndata: {"tick":2}\n\n');
    });
    await new Promise<void>((ready) => finite.listen(0, "127.0.0.1", ready));
    const address = finite.address();
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    try {
      const piped = await run(bin, ["events", "list"], cliProcessEnv(files, url));
      expect(piped.stdout).toBe('{"tick":1}\n{"tick":2}\n');
      const whole = await run(bin, ["events", "list", "--json"], cliProcessEnv(files, url));
      expect(JSON.parse(whole.stdout)).toEqual([{ tick: 1 }, { tick: 2 }]);
    } finally {
      await new Promise((closed) => finite.close(closed));
    }
  });
});

describe("credentials the SDK checks itself", () => {
  it("dry-runs with no key: the plan shows a masked placeholder and says a key is needed", async () => {
    const polar = fixtureKit("test/fixtures/polar-slice.yaml");
    const vars = { [polar.names.configDir]: mkdtempSync(join(tmpdir(), "cfg-")) };
    const result = await run(polar.bin, ["checkouts", "list", "--dry-run", "--json"], vars);
    expect(result.status, result.stderr).toBe(0);
    const plan = JSON.parse(result.stdout) as { outcome: string; headers: Record<string, string>; note: string };
    expect(plan).toMatchObject({ outcome: "planned", headers: { authorization: "Bearer ****" } });
    expect(plan.note).toContain(polar.names.apiKey);
    const query = fixtureKit("test/fixtures/token-resource.yaml");
    const queryPlan = await run(query.bin, ["token", "get", "--dry-run", "--json"], { [query.names.configDir]: mkdtempSync(join(tmpdir(), "cfg-")) });
    expect(queryPlan.status, queryPlan.stderr).toBe(0);
    expect((JSON.parse(queryPlan.stdout) as { url: string }).url).toContain("access_token=****");
  });

  it("reports an SDK auth refusal as exit 4, never as could-not-reach", async () => {
    const twoKey = fixtureKit("test/fixtures/cli-two-scheme-auth.yaml");
    const listener = await countingServer();
    try {
      const result = await run(twoKey.bin, ["reports", "list", "--json"], { [twoKey.names.apiKey]: "key_000000000000", [twoKey.names.baseUrl]: listener.url });
      expect(result.status, result.stderr).toBe(4);
      expect(JSON.parse(result.stderr)).toMatchObject({ reason: "missing_credential", exit_code: 4, retryable: false });
      expect(listener.count()).toBe(0);
    } finally {
      await listener.close();
    }
  });
});

describe("path arguments", () => {
  const orderIr = parseOpenApi("test/fixtures/cli-path-order.yaml", readFileSync(resolve("test/fixtures/cli-path-order.yaml"), "utf8"));
  const orderFiles = generateSurfaces(orderIr).files;
  const orderBin = join(kitDir(orderFiles), "bin/path-order.mjs");

  it("takes ids in the order the path names them, whatever order the spec declares", async () => {
    const help = await run(orderBin, ["orgs", "get-request", "--help"]);
    expect(help.stdout).toContain("Usage\n  path-order orgs get-request <org-id> <id> [flags]");
    const plan = JSON.parse((await run(orderBin, ["orgs", "get-request", "acme", "7", "--dry-run", "--json"])).stdout) as { url: string };
    expect(plan.url).toBe("http://127.0.0.1/orgs/acme/requests/7");
    const removal = JSON.parse((await run(orderBin, ["orgs", "delete-request", "acme", "7", "--yes", "--dry-run", "--json"])).stdout) as { url: string };
    expect(removal.url).toBe("http://127.0.0.1/orgs/acme/requests/7");
    // The documented grammar the skills and the check replay: positionals in path order.
    const call = kitCalls(orderIr).find((row) => row.cliArgs[1] === "get-request");
    expect(call?.cliArgs.slice(0, 2)).toEqual(["orgs", "get-request"]);
    const viaCheck = JSON.parse((await run(orderBin, [...(call?.cliArgs ?? []), "--dry-run"])).stdout) as { url: string };
    expect(viaCheck.url).toBe(`http://127.0.0.1/orgs/${call?.cliArgs[2]}/requests/${call?.cliArgs[3]}`);
    expect(call?.pathArgs).toEqual([call?.cliArgs[3], call?.cliArgs[2]]);
  });

  it("refuses an empty or blank id with exit 2 and sends nothing", async () => {
    const listener = await countingServer();
    try {
      const vars = { HARBOR_BASE_URL: listener.url, HARBOR_API_KEY: "key_000000000000" };
      for (const args of [["customers", "get", ""], ["customers", "get", "  "], ["customers", "get", "--id", ""]]) {
        const result = await run(harbor, [...args, "--json"], vars);
        expect(result.status, `${JSON.stringify(args)}: ${result.stderr}`).toBe(2);
        expect(JSON.parse(result.stderr)).toMatchObject({ reason: "invalid_value" });
        expect(result.stderr).toContain("must not be empty");
      }
      const blank = await run(orderBin, ["orgs", "delete-request", "acme", "", "--yes", "--json"], { PATH_ORDER_BASE_URL: listener.url });
      expect(blank.status, blank.stderr).toBe(2);
      expect(listener.count()).toBe(0);
    } finally {
      await listener.close();
    }
  });

  it("never rounds an integer past 2^53: a path id goes as typed, a body value is refused", async () => {
    const plan = JSON.parse((await run(orderBin, ["orgs", "get-counter", "acme", "9007199254740993", "--dry-run", "--json"])).stdout) as { url: string };
    expect(plan.url).toBe("http://127.0.0.1/orgs/acme/counters/9007199254740993");
    const body = await run(harbor, ["orders", "add-item", "order_1", "--sku", "s", "--quantity", "9007199254740993", "--dry-run", "--json"], env);
    expect(body.status, body.stderr).toBe(2);
    expect((JSON.parse(body.stderr) as { error: string }).error).toContain("--quantity is too large");
  });
});

describe("single-file distribution", () => {
  it("runs the bin on Node with only the package's dist beside it", async () => {
    // A native TypeScript SDK is a module tree under dist/sdk, so the bin starts the packaged dist/cli.mjs
    // (as the MCP server's bin does) instead of carrying a bundled single-file SDK.
    const lonely = mkdtempSync(join(tmpdir(), "cli-single-"));
    mkdirSync(join(lonely, "bin"));
    copyFileSync(harbor, join(lonely, "bin", "harbor.mjs"));
    cpSync(join(dirname(dirname(harbor)), "dist"), join(lonely, "dist"), { recursive: true });
    const result = await run(join(lonely, "bin", "harbor.mjs"), ["customers", "get", customer.id, "--json"], env);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ id: customer.id });
  });
});
