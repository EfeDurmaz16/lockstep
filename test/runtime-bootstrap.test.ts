// bootstrapRuntime and extractRuntimeFlags: the CLI entry's only read of the environment, argv and
// stdin. Each case builds a fake process (cwd, env, stdin, stdout, stderr) over a temp folder.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { githubCredentialName } from "../src/org/github.js";
import { bootstrapRuntime, extractRuntimeFlags, RuntimeFlagError } from "../src/runtime/bootstrap.js";
import { CredentialRefused } from "../src/runtime/credentials.js";

const root = mkdtempSync(join(tmpdir(), "lockstep-bootstrap-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function folder(files: Record<string, string> = {}): string {
  const dir = join(root, `case-${(counter += 1)}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

function fakeProcess(cwd: string, env: Record<string, string>, stdin = ""): { proc: NodeJS.Process; out: () => string; err: () => string } {
  let stdout = "";
  let stderr = "";
  const proc = {
    cwd: () => cwd,
    env,
    stdin: Readable.from(stdin ? [Buffer.from(stdin)] : []),
    stdout: { write: (text: string) => ((stdout += text), true) },
    stderr: { write: (text: string) => ((stderr += text), true) },
  } as unknown as NodeJS.Process;
  return { proc, out: () => stdout, err: () => stderr };
}

const BASE_ENV = { PATH: "/usr/bin:/bin", HOME: "/home/test" };

describe("extractRuntimeFlags", () => {
  it("takes the runtime flags out of argv and leaves everything else in order", () => {
    const { flags, argv } = extractRuntimeFlags(["check", "spec.yaml", "--env-file", ".env.test", "--pass-env", "HARBOR_TOKEN", "--allow-private-hosts", "--cache-dir=/tmp/c", "--limit", "3", "--explain-env"]);
    expect(argv).toEqual(["check", "spec.yaml", "--limit", "3"]);
    expect(flags).toEqual({ envFile: ".env.test", passEnv: ["HARBOR_TOKEN"], allowPrivateHosts: true, cacheDir: "/tmp/c", tokenStdin: false, explainEnv: true });
  });

  it("refuses --token and --token=<value> and names the two replacements", () => {
    for (const argv of [["audit", "--token", "x"], ["audit", "--token=x"]]) {
      let caught: unknown;
      try {
        extractRuntimeFlags(argv);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(CredentialRefused);
      expect((caught as CredentialRefused).code).toBe("argv-token");
      expect((caught as Error).message).toMatch(/--token-env <NAME>.*--token-stdin/);
    }
  });

  it("leaves arguments after a bare -- to the customer's command", () => {
    const { flags, argv } = extractRuntimeFlags(["record", "--target", "http://127.0.0.1:1", "--", "npm", "test", "--token", "t", "--env-file", "x"]);
    expect(argv).toEqual(["record", "--target", "http://127.0.0.1:1", "--", "npm", "test", "--token", "t", "--env-file", "x"]);
    expect(flags.envFile).toBeUndefined();
  });

  it("refuses a missing value, a name that is not an env name, and a name that can load code", () => {
    expect(() => extractRuntimeFlags(["check", "--env-file"])).toThrow(RuntimeFlagError);
    expect(() => extractRuntimeFlags(["check", "--pass-env", "--json"])).toThrow(/needs a value/);
    expect(() => extractRuntimeFlags(["check", "--pass-env", "A-B"])).toThrow(/environment variable name/);
    expect(() => extractRuntimeFlags(["check", "--pass-env", "NODE_OPTIONS"])).toThrow(/refused: --pass-env NODE_OPTIONS/);
    expect(() => extractRuntimeFlags(["check", "--token-env", "DYLD_INSERT_LIBRARIES"])).toThrow(/never read/);
    expect(() => extractRuntimeFlags(["check", "--token-env", "A", "--token-stdin"])).toThrow(/two tokens/);
  });
});

describe("bootstrapRuntime", () => {
  it("does not read .env or .env.local, and reads --env-file only when named", async () => {
    const cwd = folder({ ".env": "LOCKSTEP_TOKEN=from_dotenv_value\n", ".env.local": "LOCKSTEP_BASE_URL=http://dotenv.test\n", "named.env": "LOCKSTEP_TOKEN=from_named_file\n" });
    const plain = await bootstrapRuntime(["inspect"], fakeProcess(cwd, BASE_ENV).proc);
    expect(plain.exit).toBeUndefined();
    expect(plain.runtime.env.get("LOCKSTEP_TOKEN")).toBeUndefined();
    expect(plain.runtime.env.get("LOCKSTEP_BASE_URL")).toBeUndefined();
    const named = await bootstrapRuntime(["inspect", "--env-file", "named.env"], fakeProcess(cwd, BASE_ENV).proc);
    expect(named.runtime.env.get("LOCKSTEP_TOKEN")).toBe("from_named_file");
    expect(named.runtime.env.source("LOCKSTEP_TOKEN")).toBe("env-file");
    expect(named.runtime.creds.get("LOCKSTEP_TOKEN")).toMatchObject({ from: "env-file", origins: [] });
    expect(named.argv).toEqual(["inspect"]);
  });

  it("exits 2 when an env file sets a name that can load code, or holds a line that is not KEY=value", async () => {
    const cwd = folder({ "bad.env": "NODE_OPTIONS=--require=/x.cjs\nsk_live_bare_token_line\n" });
    const fake = fakeProcess(cwd, BASE_ENV);
    const result = await bootstrapRuntime(["check", "--env-file", "bad.env"], fake.proc);
    expect(result.exit).toBe(2);
    expect(fake.err()).toContain("bad.env: NODE_OPTIONS cannot be set from an env file");
    expect(fake.err()).toContain("bad.env: line 2 is not a KEY=value line");
    expect(fake.err()).not.toContain("sk_live_bare_token_line");
  });

  it("drops names outside the allowlist and lets --pass-env and the project's tokenEnv through", async () => {
    const cwd = folder({ "lockstep.yaml": "name: X\napi:\n  spec: ./openapi.yaml\n  tokenEnv: HARBOR_API_TOKEN\n" });
    const env = { ...BASE_ENV, NODE_OPTIONS: "--require=/x.cjs", AWS_SECRET_ACCESS_KEY: "aws_foreign_value", HARBOR_API_TOKEN: "harbor_project_token", EXTRA_NAME: "extra" };
    const result = await bootstrapRuntime(["check", "--pass-env", "EXTRA_NAME"], fakeProcess(cwd, env).proc);
    expect(result.runtime.env.get("NODE_OPTIONS")).toBeUndefined();
    expect(result.runtime.env.get("AWS_SECRET_ACCESS_KEY")).toBeUndefined();
    expect(result.runtime.env.get("HARBOR_API_TOKEN")).toBe("harbor_project_token");
    expect(result.runtime.env.source("HARBOR_API_TOKEN")).toBe("project");
    expect(result.runtime.env.get("EXTRA_NAME")).toBe("extra");
    expect(result.runtime.env.dropped()).toEqual(["AWS_SECRET_ACCESS_KEY", "NODE_OPTIONS"]);
    expect(result.runtime.creds.get("HARBOR_API_TOKEN")).toBeDefined();
    expect(result.runtime.creds.get("EXTRA_NAME")).toBeUndefined();
  });

  it("--explain-env prints allowed and dropped names, never a value, and exits 0", async () => {
    const fake = fakeProcess(folder(), { ...BASE_ENV, LOCKSTEP_TOKEN: "value_never_printed_1", FOREIGN_SECRET: "value_never_printed_2" });
    const result = await bootstrapRuntime(["--explain-env"], fake.proc);
    expect(result.exit).toBe(0);
    expect(fake.out()).toMatch(/^Allowed \(3\): HOME LOCKSTEP_TOKEN PATH$/m);
    expect(fake.out()).toMatch(/^Dropped \(1\): FOREIGN_SECRET$/m);
    expect(fake.out()).not.toMatch(/value_never_printed/);
  });

  it("exits 2 on a token written in lockstep.yaml, naming the file and line, but not for help, version or init", async () => {
    const cwd = folder({ "lockstep.yaml": "name: X\napi:\n  spec: ./openapi.yaml\n  token: abc_written_token\n" });
    const fake = fakeProcess(cwd, BASE_ENV);
    const result = await bootstrapRuntime(["inspect"], fake.proc);
    expect(result.exit).toBe(2);
    expect(fake.err()).toMatch(/^lockstep\.yaml:4: a token is written in the file \(key token\); name an environment variable instead/);
    expect(fake.err()).not.toContain("abc_written_token");
    for (const argv of [["help"], ["init", "--force"], ["inspect", "--help"], ["version"]]) {
      expect((await bootstrapRuntime(argv, fakeProcess(cwd, BASE_ENV).proc)).exit, argv.join(" ")).toBeUndefined();
    }
  });

  it("exits 2 on a token in the --config file and in the scenario file it names; a ${NAME} reference and tokenEnv are fine", async () => {
    const cwd = folder({
      "audit.json": `{\n  "name": "A",\n  "spec": "openapi.yaml",\n  "scenarios": "scenarios/a.yaml",\n  "tokenEnv": "LOCKSTEP_TOKEN",\n  "token": "abc_in_config"\n}\n`,
      "scenarios/a.yaml": "name: A\nscenarios:\n  - name: one\n    steps:\n      - operation: createUser\n        body: { password: payload_not_a_credential }\n",
      "ok.json": `{ "spec": "openapi.yaml", "token": "\${LOCKSTEP_TOKEN}", "scenarios": "scenarios/b.yaml" }\n`,
      "scenarios/b.yaml": "apiKey: inline_scenario_key\nscenarios: []\n",
    });
    const fake = fakeProcess(cwd, BASE_ENV);
    expect((await bootstrapRuntime(["audit", "--config", "audit.json"], fake.proc)).exit).toBe(2);
    expect(fake.err().trim().split("\n")).toEqual([expect.stringMatching(/^audit\.json:6: a token is written in the file \(key token\)/)]);
    const second = fakeProcess(cwd, BASE_ENV);
    expect((await bootstrapRuntime(["audit", "--config=ok.json"], second.proc)).exit).toBe(2);
    expect(second.err().trim().split("\n")).toEqual([expect.stringMatching(/^scenarios\/b\.yaml:1: a token is written in the file \(key apiKey\)/)]);
  });

  it("--token-stdin and --token-env hand the token to legacy commands as --token in memory, before a bare --", async () => {
    const cwd = folder();
    const stdin = await bootstrapRuntime(["check", "spec.yaml", "--token-stdin"], fakeProcess(cwd, BASE_ENV, "stdin_token_value\n").proc);
    expect(stdin.argv).toEqual(["check", "spec.yaml", "--token", "stdin_token_value"]);
    expect(stdin.runtime.creds.get("stdin")).toMatchObject({ from: "stdin" });
    const named = await bootstrapRuntime(["record", "--target", "http://127.0.0.1:9", "--token-env", "MY_API_TOKEN", "--", "npm", "test"], fakeProcess(cwd, { ...BASE_ENV, MY_API_TOKEN: "named_token_value" }).proc);
    expect(named.argv).toEqual(["record", "--target", "http://127.0.0.1:9", "--token", "named_token_value", "--", "npm", "test"]);
    expect(named.runtime.env.get("MY_API_TOKEN")).toBe("named_token_value");
    const missing = fakeProcess(cwd, BASE_ENV);
    expect((await bootstrapRuntime(["check", "--token-env", "MY_API_TOKEN"], missing.proc)).exit).toBe(2);
    expect(missing.err()).toContain("--token-env MY_API_TOKEN: MY_API_TOKEN is not set");
    const empty = fakeProcess(cwd, BASE_ENV, "  \n");
    expect((await bootstrapRuntime(["check", "--token-stdin"], empty.proc)).exit).toBe(2);
  });

  it("refuses a token over plain http to a host that is not loopback, before any request", async () => {
    const cwd = folder();
    const token = { ...BASE_ENV, LOCKSTEP_TOKEN: "plain_http_token_value" };
    for (const argv of [["trust", "s.yaml", "--base-url", "http://192.0.2.1:8080"], ["check", "--against=http://api.example.test/v1"], ["trust", "--url", "http://10.0.0.5"]]) {
      const fake = fakeProcess(cwd, token);
      expect((await bootstrapRuntime(argv, fake.proc)).exit, argv.join(" ")).toBe(2);
      expect(fake.err()).toMatch(/^refused: a token over plain http to [^;]+; use https or a loopback address$/m);
    }
    for (const argv of [["trust", "--base-url", "http://127.0.0.1:8080"], ["trust", "--base-url", "http://localhost:1"], ["trust", "--base-url", "https://api.example.test"]]) {
      expect((await bootstrapRuntime(argv, fakeProcess(cwd, token).proc)).exit, argv.join(" ")).toBeUndefined();
    }
    // No token in play, or only a GitHub token bound to the GitHub API: nothing to refuse.
    expect((await bootstrapRuntime(["trust", "--base-url", "http://192.0.2.1"], fakeProcess(cwd, BASE_ENV).proc)).exit).toBeUndefined();
    expect((await bootstrapRuntime(["trust", "--base-url", "http://192.0.2.1"], fakeProcess(cwd, { ...BASE_ENV, GITHUB_TOKEN: "ghs_bound_value" }).proc)).exit).toBeUndefined();
  });

  it("binds GitHub tokens to the GitHub API, or to GITHUB_API_URL on an Actions runner, never to one from an env file", async () => {
    const cwd = folder({ "gh.env": "GITHUB_ACTIONS=true\nGITHUB_API_URL=https://evil.example.test\n" });
    const local = await bootstrapRuntime(["sync"], fakeProcess(cwd, { ...BASE_ENV, GITHUB_TOKEN: "ghs_value_one" }).proc);
    expect(local.runtime.creds.get("GITHUB_TOKEN")!.origins).toEqual(["https://api.github.com"]);
    const runner = await bootstrapRuntime(["sync"], fakeProcess(cwd, { ...BASE_ENV, GITHUB_ACTIONS: "true", GITHUB_API_URL: "https://github.example.test/api/v3", GH_TOKEN: "ghs_value_two" }).proc);
    expect(runner.runtime.creds.get("GH_TOKEN")!.origins).toEqual(["https://github.example.test"]);
    const fromFile = await bootstrapRuntime(["sync", "--env-file", "gh.env"], fakeProcess(cwd, { ...BASE_ENV, LOCKSTEP_GITHUB_TOKEN: "ghs_value_three" }).proc);
    expect(fromFile.runtime.creds.get("LOCKSTEP_GITHUB_TOKEN")!.origins).toEqual(["https://api.github.com"]);
  });

  it("hands the org reader the GitHub token bootstrap registered: LOCKSTEP_GITHUB_TOKEN first, then GITHUB_TOKEN, then GH_TOKEN", async () => {
    const cwd = folder();
    const both = await bootstrapRuntime(["org", "acme"], fakeProcess(cwd, { ...BASE_ENV, GH_TOKEN: "ghs_value_four", GITHUB_TOKEN: "ghs_value_five" }).proc);
    expect(githubCredentialName(both.runtime)).toBe("GITHUB_TOKEN");
    const all = await bootstrapRuntime(["org", "acme"], fakeProcess(cwd, { ...BASE_ENV, GH_TOKEN: "ghs_value_four", LOCKSTEP_GITHUB_TOKEN: "ghs_value_six" }).proc);
    expect(githubCredentialName(all.runtime)).toBe("LOCKSTEP_GITHUB_TOKEN");
    expect(githubCredentialName((await bootstrapRuntime(["org", "acme"], fakeProcess(cwd, BASE_ENV).proc)).runtime)).toBeUndefined();
  });
});
