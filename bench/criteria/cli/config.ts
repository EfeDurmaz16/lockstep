// cli configuration and telemetry rows. CFG-1: flag beats env beats profile beats default, --debug
// names the winner, an explicit invalid value fails instead of falling back, and the CLI writes no
// file it does not own. CFG-2: product-prefixed env vars listed in `help environment`, and HTTPS_PROXY
// honored (a second recording server plays the proxy). TEL-1: the CLI opens no connection but to the
// API (a Node connect hook logs every socket). TEL-2: the User-Agent names the CLI, its version, the
// runtime and a detected coding agent.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { startRecordingServer } from "../../../src/wirekit/index.js";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { ref } from "./refs.js";
import { argvFor, cliBindingFor, cliTarget, freshHome, hasCli, netHook, productWord, runCli } from "./support.js";

const readRole = (ctx: ApplyContext) => ctx.role("get") ?? ctx.role("list");

function needsRead(ctx: ApplyContext): true | { na: string } {
  if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
  return readRole(ctx) ? true : { na: "the API has no get or list operation" };
}

function read(ctx: RunContext, extra: string[] = [], options: Parameters<typeof runCli>[2] = {}) {
  const role = readRole(ctx)!;
  const binding = cliBindingFor(ctx.subject, role.opKey)!;
  return runCli(ctx, [...argvFor(binding, role.args), "--json", ...extra], { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, ...options });
}

function files(dir: string, root = dir, out: string[] = []): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, root, out);
    else out.push(relative(root, path));
  }
  return out;
}

export const cfg1 = defineCriterion({
  id: "cli/CFG-1",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "option, env, project config, CLI config dir, default; an explicit invalid value fails"), ref.gh("pkg/cmd/root/help_topic.go", 102, "GH_CONFIG_DIR with XDG fallback")],
  applies: needsRead,
  async run(ctx) {
    if (!cliBindingFor(ctx.subject, readRole(ctx)!.opKey)) return ctx.unknown("the read role has no CLI binding");
    const target = cliTarget(ctx)!;
    const server = await ctx.server();
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const invalid = await read(ctx, [], { baseUrl: "notaurl" });
    evidence.push({ kind: "exit", summary: `${target.baseUrlEnv}=notaurl: exit ${invalid.exit}, ${invalid.wire.length} requests` });
    if (invalid.exit !== 2 || invalid.wire.length) return ctx.fail(`an invalid ${target.baseUrlEnv} is not refused as a usage error (exit ${invalid.exit}, ${invalid.wire.length} requests)`, evidence);
    const badTimeout = await read(ctx, ["--timeout", "abc"]);
    if (badTimeout.exit !== 2) problems.push(`--timeout abc exits ${badTimeout.exit}, not 2`);
    const home = freshHome(ctx);
    await runCli(ctx, ["auth", "login", "--with-token", "--base-url", "http://127.0.0.1:9"], { home, stdin: "bench-key-cfg1\n", credential: null, baseUrl: null });
    const profileOnly = await read(ctx, ["--debug"], { home, baseUrl: null });
    const envWins = await read(ctx, ["--debug"], { home });
    const flagWins = await read(ctx, ["--debug", "--base-url", server.url], { home, baseUrl: "http://127.0.0.1:9" });
    evidence.push({ kind: "wire", summary: `profile base URL only: ${profileOnly.wire.length} requests reached the server; env over profile: ${envWins.wire.length}; flag over env: ${flagWins.wire.length}` });
    if (envWins.wire.length === 0) problems.push(`${target.baseUrlEnv} does not beat the stored profile`);
    if (flagWins.wire.length === 0) problems.push("--base-url does not beat the env var");
    if (profileOnly.wire.length > 0) problems.push("the stored profile's base URL is not used");
    if (target.baseUrlEnv && !envWins.stderr.includes(target.baseUrlEnv) && !/source/i.test(envWins.stderr)) problems.push("--debug does not name the winning source");
    const project = await runCli(ctx, ["help", "environment"]);
    if (!/project|\.rc\b|config file in the (current|working) dir/i.test(project.stdout)) problems.push("no project-file layer");
    const written = files(home).filter((file) => !(productWord(ctx.subject) && file.toLowerCase().includes(productWord(ctx.subject)!)));
    evidence.push({ kind: "file", summary: `files under HOME outside the product's own dir: ${written.join(", ") || "none"}` });
    if (written.length) problems.push(`it wrote files it does not own: ${written.slice(0, 3).join(", ")}`);
    if (problems.length >= 3) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("flag beats env beats profile beats default, --debug names the source, invalid values fail, and only its own files are written", evidence);
  },
  redFixtures: [
    {
      id: "invalid-url-falls-back",
      describe: "an invalid base URL from the environment silently falls back to the default",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", '        throw new CliFailure(EXIT.usage, "invalid_value", "base URL " + JSON.stringify(baseUrl) + " from " + baseUrlSource + " is not a URL");', "        baseUrl = SPEC.baseUrl;", "fall back on an invalid URL"));
      },
    },
  ],
});

export const cfg2 = defineCriterion({
  id: "cli/CFG-2",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/root/help_topic.go", 42, "help environment lists every variable"), ref.clig("content/_index.md", 1113, "honor HTTPS_PROXY and NO_PROXY")],
  applies: needsRead,
  async run(ctx) {
    if (!cliBindingFor(ctx.subject, readRole(ctx)!.opKey)) return ctx.unknown("the read role has no CLI binding");
    const target = cliTarget(ctx)!;
    const evidence: EvidenceRef[] = [];
    const help = await runCli(ctx, ["help", "environment"]);
    evidence.push({ kind: "exit", summary: `help environment: exit ${help.exit}` });
    if (help.exit !== 0) return ctx.fail("there is no help environment page", evidence);
    const problems: string[] = [];
    for (const name of [target.credentialEnv, target.baseUrlEnv].filter((value): value is string => Boolean(value))) if (!help.stdout.includes(name)) problems.push(`${name} is not listed`);
    const prefix = productWord(ctx.subject)?.toUpperCase();
    const listed = [...help.stdout.matchAll(/^\s*([A-Z][A-Z0-9_]+)\s/gm)].map((match) => match[1]!);
    const foreign = listed.filter((name) => prefix && !name.startsWith(prefix) && !["NO_COLOR", "CI", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "DO_NOT_TRACK", "TERM", "XDG_CONFIG_HOME"].includes(name));
    if (foreign.length) problems.push(`env vars not prefixed with ${prefix}_: ${foreign.join(", ")}`);
    // HTTPS_PROXY: a second recording server plays the proxy; the API host does not resolve.
    const proxy = await startRecordingServer();
    try {
      proxy.load({ steps: [], fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } });
      const before = proxy.exchanges().length;
      await read(ctx, ["--max-retries", "0", "--timeout", "3"], { baseUrl: "http://bench-proxied.invalid", env: { HTTPS_PROXY: proxy.url, HTTP_PROXY: proxy.url, https_proxy: proxy.url, http_proxy: proxy.url } });
      const proxied = proxy.exchanges().length - before;
      evidence.push({ kind: "wire", summary: `HTTP_PROXY and HTTPS_PROXY set: ${proxied} requests reached the proxy` });
      if (proxied === 0) problems.push("HTTPS_PROXY and HTTP_PROXY are ignored");
    } finally {
      await proxy.close();
    }
    if (!/NO_COLOR/.test(help.stdout)) problems.push("NO_COLOR is not listed");
    if (problems.length >= 3) return ctx.fail(problems.join("; "), evidence);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("product-prefixed env vars are listed in help environment, and proxies are honored", evidence);
  },
  redFixtures: [
    {
      id: "no-environment-help",
      describe: "there is no help environment page",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'const HELP_TOPICS = ["flags", "environment", "exit-codes"];', 'const HELP_TOPICS = ["flags", "exit-codes"];', "drop help environment"));
      },
    },
  ],
});

export const tel1 = defineCriterion({
  id: "cli/TEL-1",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.wrangler("packages/wrangler/src/metrics/metrics-config.ts", 61, "WRANGLER_SEND_METRICS wins over all"), ref.flyctl("internal/update/update.go", 35, "no update checks in CI or non-TTY")],
  applies: needsRead,
  async run(ctx) {
    const target = cliTarget(ctx)!;
    if (target.command !== process.execPath) return ctx.unknown("the connect hook only covers Node CLIs");
    if (!cliBindingFor(ctx.subject, readRole(ctx)!.opKey)) return ctx.unknown("the read role has no CLI binding");
    const server = await ctx.server();
    const hook = netHook(ctx.scratch);
    const env = { NODE_OPTIONS: `--require ${hook.path}` };
    const runs = [["--help"], ["--version"], ["help", "--all", "--json"], ["completion", "bash"], ["auth", "status"]];
    for (const argv of runs) await runCli(ctx, argv, { env });
    await read(ctx, [], { env });
    let hosts: Array<{ host: string; port: number }> = [];
    try {
      hosts = readFileSync(hook.log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { host: string; port: number });
    } catch {
      hosts = [];
    }
    const foreign = hosts.filter((entry) => !(["127.0.0.1", "localhost", "::1"].includes(entry.host) && Number(entry.port) === server.port));
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `${hosts.length} outbound connections over ${runs.length + 1} runs; to anything but the API: ${foreign.map((entry) => `${entry.host}:${entry.port}`).join(", ") || "none"}` }];
    if (hosts.length === 0) return ctx.unknown("the connect hook saw no connection at all, not even the API call", evidence);
    if (foreign.length) return ctx.fail(`the CLI connects to ${foreign.map((entry) => `${entry.host}:${entry.port}`).join(", ")}, not only the API`, evidence);
    return ctx.pass("help, version, completion, auth status and a call open no connection but the API's", evidence);
  },
  redFixtures: [
    {
      id: "phones-home",
      describe: "the CLI opens a connection to a second endpoint (port 9) on every start",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "async function main(argv = process.argv.slice(2)) {", 'async function main(argv = process.argv.slice(2)) {\n    void import("node:net").then((net) => net.connect(9, "127.0.0.1").on("error", () => undefined));', "connect to port 9 at start"));
      },
    },
  ],
});

export const tel2 = defineCriterion({
  id: "cli/TEL-2",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/useragent/useragent.go", 77, "DetectAIAgent checks CLAUDECODE, CODEX_*, CURSOR_AGENT, GEMINI_CLI, AI_AGENT")],
  applies: needsRead,
  async run(ctx) {
    if (!cliBindingFor(ctx.subject, readRole(ctx)!.opKey)) return ctx.unknown("the read role has no CLI binding");
    const target = cliTarget(ctx)!;
    const plain = await read(ctx);
    const agent = await read(ctx, [], { env: { CLAUDECODE: "1" } });
    const ua = plain.wire[0] ? requestHeader(plain.wire[0], "user-agent") : undefined;
    const agentUa = agent.wire[0] ? requestHeader(agent.wire[0], "user-agent") : undefined;
    const evidence: EvidenceRef[] = [{ kind: "wire", summary: `User-Agent: ${ua ?? "none"}; with CLAUDECODE=1: ${agentUa ?? "none"}` }];
    if (!ua) return ctx.fail("no User-Agent is sent", evidence);
    const problems: string[] = [];
    if (!ua.toLowerCase().includes(target.bin.toLowerCase())) problems.push("it does not name the CLI");
    if (!/\d+\.\d+\.\d+/.test(ua)) problems.push("no version");
    if (!/node\/|go\d|python\/|runtime/i.test(ua)) problems.push("no runtime");
    if (!agentUa || !/claude/i.test(agentUa)) problems.push("a detected coding agent is not named");
    if (problems.length >= 3) return ctx.fail(`User-Agent ${ua}: ${problems.join("; ")}`, evidence);
    if (problems.length) return ctx.partial(`User-Agent ${ua}: ${problems.join("; ")}`, evidence);
    return ctx.pass(`User-Agent ${ua} names the CLI, version and runtime, and ${agentUa} names the agent`, evidence);
  },
  redFixtures: [
    {
      id: "generic-user-agent",
      describe: "the CLI sends a generic User-Agent with no name, version, runtime or agent",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'headers: { "user-agent": SPEC.bin + "-cli/" + SPEC.version + " node/" + process.versions.node + (agent ? " agent/" + agent : "") },', 'headers: { "user-agent": "client" },', "a generic user agent"));
      },
    },
  ],
});

export const criteria = [cfg1, cfg2, tel1, tel2];
