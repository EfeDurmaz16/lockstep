// cli configuration and telemetry rows. CFG-1: flag beats env beats profile beats default, --debug
// names the winner, an explicit invalid value fails instead of falling back, and the CLI writes no
// file it does not own. CFG-2: product-prefixed env vars listed in `help environment`, and HTTPS_PROXY
// honored (a second recording server plays the proxy). TEL-1: the CLI opens no connection but to the
// API, or only telemetry it discloses and lets the user turn off (a Node connect hook logs every
// socket; a native CLI is watched through a logging proxy). TEL-2: the User-Agent names the CLI, its version, the
// runtime and a detected coding agent.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { startRecordingServer } from "../../../src/wirekit/index.js";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { ref } from "./refs.js";
import { argvFor, cliBindingFor, cliTarget, egressEnv, freshHome, hasCli, netHook, productNames, rejectsOption, runCli, runCliMany, startEgressLog } from "./support.js";

const readRole = (ctx: ApplyContext) => ctx.role("get") ?? ctx.role("list");

function needsRead(ctx: ApplyContext): true | { na: string } {
  if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
  return readRole(ctx) ? true : { na: "the API has no get or list operation" };
}

function read(ctx: RunContext, extra: string[] = [], options: Parameters<typeof runCli>[2] = {}, role = readRole(ctx)!) {
  const binding = cliBindingFor(ctx.subject, role.opKey)!;
  return runCli(ctx, [...argvFor(binding, role.args), ...extra], { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, ...options });
}

/** The CLI's own settings variables named in `help environment` (a token, URL, host, profile, config dir, debug). */
function settingsVars(text: string): string[] {
  const own = /_(TOKEN|ACCESS_TOKEN|API_KEY|KEY|SECRET|BASE_URL|API_URL|URL|HOST|PROFILE|CONFIG_DIR|CONFIG|DEBUG|LOG|ENV|ENVIRONMENT)$/;
  return [...new Set([...text.matchAll(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g)].map((match) => match[0]).filter((name) => own.test(name) && !/^(XDG|HTTPS?|NO|ALL|NODE)_/.test(name)))];
}

/** The bench reaches this CLI through a proxy variable, not a base URL variable of its own. */
const viaProxy = (name: string | undefined) => Boolean(name && /^(https?|all)_proxy$/i.test(name));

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

/** The product-prefixed pager variable `help environment` documents (gh: GH_PAGER), if any. */
function pagerVar(ctx: RunContext, helpText: string): string | undefined {
  const products = productNames(ctx.subject);
  return [...helpText.matchAll(/\b([A-Z][A-Z0-9]*_PAGER)\b/g)].map((match) => match[1]!).find((name) => products.some((product) => name.toLowerCase().replace(/_/g, "").startsWith(product)));
}

/**
 * The chain driven on the pager setting, for a CLI with no base URL variable of its own. Each layer
 * points the pager at its own script that writes the layer's name to a marker file; the read runs on
 * a pseudo-terminal (a pager only starts there) and the marker says which layer won.
 */
async function pagerChain(ctx: RunContext, name: string, helpText: string) {
  const evidence: EvidenceRef[] = [];
  const problems: string[] = [];
  const marker = join(ctx.scratch, "cfg1-pager-marker");
  const script = (layer: string) => {
    const path = join(ctx.scratch, `cfg1-pager-${layer}.sh`);
    writeFileSync(path, `#!/bin/sh\necho ${layer} >> '${marker}'\ncat\n`, { mode: 0o755 });
    return path;
  };
  // A list is what pages (gh's variable get prints one value and starts no pager), so the list role
  // is read when it has a CLI binding.
  const list = ctx.role("list");
  const role = list && cliBindingFor(ctx.subject, list.opKey) ? list : readRole(ctx)!;
  const won = async (extra: string[], env: Record<string, string>, home: string) => {
    writeFileSync(marker, "");
    const run = await read(ctx, extra, { home, tty: true, env }, role);
    const layers = existsSync(marker) ? readFileSync(marker, "utf8").split("\n").filter(Boolean) : [];
    return { run, layer: layers[0] ?? "none" };
  };
  const home = freshHome(ctx);
  const set = await runCli(ctx, ["config", "set", "pager", script("config")], { home });
  evidence.push({ kind: "exit", summary: `config set pager <script>: exit ${set.exit}` });
  if (set.exit !== 0) return ctx.unknown(`the CLI names no base URL variable of its own and documents ${name}, but config set pager is refused (exit ${set.exit}), so the chain cannot be driven`, evidence);
  const configOnly = await won([], {}, home);
  if (configOnly.layer === "none") return ctx.unknown(`the CLI names no base URL variable of its own, and the read starts no pager on a terminal (exit ${configOnly.run.exit}), so the ${name} chain cannot be driven`, evidence);
  const envOverConfig = await won([], { [name]: script("env") }, home);
  const flag = await won(["--pager", script("flag")], { [name]: script("env") }, home);
  const flagRefused = rejectsOption(flag.run, "--pager") || flag.run.exit === 2 || flag.run.wire.length === 0;
  evidence.push({ kind: "result", summary: `pager that ran: config only ${configOnly.layer}; ${name} over config ${envOverConfig.layer}; --pager over ${name} ${flagRefused ? "refused (no flag)" : flag.layer}` });
  if (configOnly.layer !== "config") problems.push(`the user config's pager is not used (${configOnly.layer} ran)`);
  if (envOverConfig.layer !== "env") problems.push(`${name} does not beat the user config (${envOverConfig.layer} ran)`);
  if (flagRefused) problems.push("no flag layer: --pager is not an option");
  else if (flag.layer !== "flag") problems.push(`--pager does not beat ${name} (${flag.layer} ran)`);
  const invalid = await won([], { [name]: join(ctx.scratch, "no-such-pager") }, home);
  evidence.push({ kind: "exit", summary: `${name}=<missing program>: exit ${invalid.run.exit}, ${invalid.run.wire.length} requests` });
  if (invalid.run.exit === 0 || invalid.run.wire.length) problems.push(`an invalid ${name} falls back: the command still runs (exit ${invalid.run.exit}, ${invalid.run.wire.length} requests) instead of failing`);
  const debug = await read(ctx, ["--debug"], { home, env: { [name]: script("env") } }, role);
  if (!debug.stderr.includes(name) && !/source/i.test(debug.stderr)) problems.push("--debug does not name the winning source");
  if (!/project|\.rc\b|config file in the (current|working) dir/i.test(helpText)) problems.push("no project-file layer");
  const products = productNames(ctx.subject);
  const written = files(home).filter((file) => !products.some((product) => file.toLowerCase().replace(/[^a-z0-9/]/g, "").split("/").some((part) => part.includes(product))));
  evidence.push({ kind: "file", summary: `files under HOME outside the product's own dir: ${written.join(", ") || "none"}` });
  if (written.length) problems.push(`it wrote files it does not own: ${written.slice(0, 3).join(", ")}`);
  const prefix = `driven on the pager (${name}), the CLI having no base URL variable of its own: `;
  if (problems.length >= 3) return ctx.fail(prefix + problems.join("; "), evidence);
  if (problems.length) return ctx.partial(prefix + problems.join("; "), evidence);
  return ctx.pass(prefix + "flag beats env beats user config, --debug names the source, an invalid value fails, and only its own files are written", evidence);
}

// v3: a CLI with no base URL variable of its own is driven on another setting it documents: the
// product-prefixed pager variable in help environment against `config set pager` (gh: GH_PAGER
// against the pager key), each layer's pager a script that names its layer, read through the list
// role on a pseudo-terminal. v2 drove only a base URL
// variable and called gh unknown, a name assumption: the rule is about every setting.
// v2: the precedence chain is driven through the CLI's own base URL variable (the manifest's); a CLI
// bench reaches only through a proxy variable (gh: HTTP_PROXY, since gh takes a host, not a URL) has
// none to drive, and the row is unknown. A refused --timeout is skipped (this row is not about that
// flag). Files under HOME count as the CLI's own when named after the product or its initials.
export const cfg1 = defineCriterion({
  id: "cli/CFG-1",
  area: "cli",
  version: 3,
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
    const own = ctx.subject.manifest?.env.cli?.baseUrl;
    if (!own || own !== target.baseUrlEnv || viaProxy(target.baseUrlEnv)) {
      const help = await runCli(ctx, ["help", "environment"]);
      const pager = help.exit === 0 ? pagerVar(ctx, help.stdout) : undefined;
      if (pager) return pagerChain(ctx, pager, help.stdout);
      return ctx.unknown(`the CLI names no base URL variable of its own that bench can point at the recording server (bench reaches it through ${target.baseUrlEnv ?? "nothing"}) and documents no product-prefixed pager variable, so the precedence chain cannot be driven`);
    }
    const server = await ctx.server();
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    const invalid = await read(ctx, [], { baseUrl: "notaurl" });
    evidence.push({ kind: "exit", summary: `${target.baseUrlEnv}=notaurl: exit ${invalid.exit}, ${invalid.wire.length} requests` });
    if (invalid.exit !== 2 || invalid.wire.length) return ctx.fail(`an invalid ${target.baseUrlEnv} is not refused as a usage error (exit ${invalid.exit}, ${invalid.wire.length} requests)`, evidence);
    const badTimeout = await read(ctx, ["--timeout", "abc"]);
    if (!rejectsOption(badTimeout, "--timeout") && badTimeout.exit !== 2) problems.push(`--timeout abc exits ${badTimeout.exit}, not 2`);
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
    const products = productNames(ctx.subject);
    const written = files(home).filter((file) => !products.some((name) => file.toLowerCase().replace(/[^a-z0-9/]/g, "").split("/").some((part) => part.includes(name))));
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

// v2: the listed names are the CLI's own settings variables (credential, the manifest's base URL
// variable, host, profile, config dir, debug), prefixed with the product's name or initials; v1 also
// asked for the variable bench routes through (gh: HTTP_PROXY) and counted other tools' variables
// (EDITOR, PAGER) as unprefixed. A CLI bench already reaches through HTTP_PROXY has shown it honors
// the proxy on every run, so the second-server proxy test runs only for the others.
export const cfg2 = defineCriterion({
  id: "cli/CFG-2",
  area: "cli",
  version: 2,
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
    const ownBase = ctx.subject.manifest?.env.cli?.baseUrl;
    for (const name of [target.credentialEnv, ownBase].filter((value): value is string => Boolean(value))) if (!help.stdout.includes(name)) problems.push(`${name} is not listed`);
    const products = productNames(ctx.subject);
    const listed = settingsVars(help.stdout);
    const foreign = listed.filter((name) => products.length && !products.some((product) => name.toLowerCase().replace(/_/g, "").startsWith(product)));
    evidence.push({ kind: "text", summary: `settings variables listed: ${listed.join(", ") || "none"}` });
    if (foreign.length) problems.push(`env vars not prefixed with ${products.map((product) => `${product.toUpperCase()}_`).join(" or ")}: ${foreign.join(", ")}`);
    if (viaProxy(target.baseUrlEnv)) {
      const call = await read(ctx);
      evidence.push({ kind: "wire", summary: `every request reached the recording server through ${target.baseUrlEnv}: ${call.wire.length} requests on a read` });
      if (!call.wire.length) problems.push(`${target.baseUrlEnv} is ignored`);
    } else {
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

/** How many default invocations TEL-1 makes: a CLI that sends telemetry on 1 invocation in 100 is seen with probability 99.9%. */
const TEL_SAMPLE_RUNS = 700;
/**
 * The most time one batch of those invocations may take. A CLI that starts slowly (a large Node
 * bundle) gets fewer runs in the same time; the evidence says how many ran and what that can see.
 */
const TEL_SAMPLE_BUDGET_MS = 10_000;
/** The chance that `runs` invocations show a telemetry sample taken on 1 invocation in 100. */
const seenAtOnePercent = (runs: number) => `${(100 * (1 - 0.99 ** runs)).toFixed(1)}%`;

// v2: runs on native CLIs too, and reads the whole rule. v1 could only see inside a Node CLI (a
// connect hook) and called any second host a failure. Now a native CLI is watched from outside: its
// proxy variables point at a proxy that connects nothing and writes down every host it is asked for
// (support.ts startEgressLog, a second recording server), which needs the CLI to honor those
// variables (seen when the bench already reaches it through one) and the recording server to record
// CONNECT (the log checks itself; if it cannot, the row is unknown). The API's hosts are the recording server, the host of the
// manifest's base URL and the hosts the read role's request was sent to. Telemetry is often sampled,
// so the read runs up to TEL_SAMPLE_RUNS times (within TEL_SAMPLE_BUDGET_MS a batch), not once, on
// every subject. A second host is then judged by
// the rule: DO_NOT_TRACK=1 and <PRODUCT>_TELEMETRY=0 must each stop it (if not, the row fails), and
// the first run must say so (if not, partial). What the telemetry carries is inside TLS and not read.
export const tel1 = defineCriterion({
  id: "cli/TEL-1",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  timeoutMs: 300_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.wrangler("packages/wrangler/src/metrics/metrics-config.ts", 61, "WRANGLER_SEND_METRICS wins over all"), ref.flyctl("internal/update/update.go", 35, "no update checks in CI or non-TTY"), ref.gh("pkg/cmd/root/help_topic.go", 125, "GH_TELEMETRY and DO_NOT_TRACK")],
  applies: needsRead,
  async run(ctx) {
    const target = cliTarget(ctx)!;
    const role = readRole(ctx)!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown("the read role has no CLI binding");
    const server = await ctx.server();
    const node = target.command === process.execPath;
    const readArgv = argvFor(binding, role.args);
    const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const fixed = [["--help"], ["--version"], ["help", "--all", "--json"], ["completion", "bash"], ["auth", "status"]];
    const evidence: EvidenceRef[] = [];
    const egress = node ? undefined : await startEgressLog();
    try {
      // The API's own hosts.
      const apiNames = new Set<string>(["127.0.0.1", "localhost", "::1"]);
      try {
        const declared = ctx.subject.manifest?.api.baseUrl;
        if (declared) apiNames.add(new URL(declared).hostname.toLowerCase());
      } catch {
        /* no readable base URL */
      }
      const hostName = (entry: string) => entry.replace(/:\d+$/, "");
      let phase = 0;
      /** The hosts one batch of runs reached that are not the API: fixed commands once, the read `reads` times. */
      const watch = async (extra: Record<string, string>, reads: number, stopEarly: boolean): Promise<{ foreign: string[]; connections: number; runs: number }> => {
        phase += 1;
        const foreign = new Set<string>();
        let connections = 0;
        if (node) {
          const hook = netHook(ctx.scratch, `tel1-${phase}`);
          const env = { ...extra, NODE_OPTIONS: `--require ${hook.path}` };
          const read = () => {
            let entries: Array<{ host: string; port: number }> = [];
            try {
              entries = readFileSync(hook.log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { host: string; port: number });
            } catch {
              entries = [];
            }
            connections = entries.length;
            for (const entry of entries) if (!(["127.0.0.1", "localhost", "::1"].includes(entry.host) && Number(entry.port) === server.port)) foreign.add(`${entry.host}:${entry.port}`);
            return foreign.size > 0;
          };
          for (const argv of fixed) await runCli(ctx, argv, { env });
          await runCli(ctx, readArgv, { env, script });
          const until = performance.now() + TEL_SAMPLE_BUDGET_MS;
          const many = await runCliMany(ctx, readArgv, reads, { env, script, stopWhen: () => performance.now() > until || (stopEarly && read()) });
          read();
          return { foreign: [...foreign], connections, runs: many.runs + 1 };
        }
        egress!.clear();
        const env = { ...extra, ...egressEnv(target, egress!) };
        const note = (proxied: readonly string[]) => {
          connections += proxied.length;
          for (const host of proxied) if (!apiNames.has(hostName(host))) foreign.add(host);
        };
        const outside = () => {
          for (const entry of egress!.hosts()) if (!apiNames.has(hostName(entry))) foreign.add(entry);
          return foreign.size > 0;
        };
        for (const argv of fixed) note((await runCli(ctx, argv, { env })).proxiedHosts);
        note((await runCli(ctx, readArgv, { env, script })).proxiedHosts);
        const until = performance.now() + TEL_SAMPLE_BUDGET_MS;
        const many = await runCliMany(ctx, readArgv, reads, { env, script, stopWhen: () => performance.now() > until || (stopEarly && outside()) });
        note(many.proxiedHosts);
        // A sender the CLI leaves behind (a detached child) may still be on its way.
        for (let waited = 0; waited < 3_000 && !(stopEarly && outside()); waited += 250) await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
        outside();
        connections += egress!.hosts().length;
        return { foreign: [...foreign].sort(), connections, runs: many.runs + 1 };
      };

      if (egress && !egress.seesConnect) return ctx.unknown("the recording server does not record a CONNECT request, so the https hosts a native CLI asks a proxy for cannot be seen");
      if (!node) {
        // A native CLI is seen only through the proxy variables: it must be shown to honor them.
        const probe = await runCli(ctx, readArgv, { script });
        if (!probe.wire.length) return ctx.unknown("the read sends no request, so nothing can be said about where the CLI connects");
        if (!probe.proxiedHosts.length) return ctx.unknown("a native CLI's connections are seen only through the proxy variables, and bench does not reach this one through a proxy variable, so it is not known to honor them");
        // The hosts the read role's own request went to are the API (a stand-in host the bench gave the CLI).
        for (const host of probe.proxiedHosts) apiNames.add(hostName(host));
      }
      const base = await watch({}, TEL_SAMPLE_RUNS, true);
      evidence.push({ kind: "wire", summary: `default settings: ${fixed.length} informational commands and ${base.runs} reads (${node ? "a connect hook inside Node" : "proxy variables pointed at a logging proxy"}); ${base.connections} connections seen; to anything but the API: ${base.foreign.join(", ") || "none"}${base.foreign.length ? "" : `; ${base.runs} reads show a 1-in-100 telemetry sample with probability ${seenAtOnePercent(base.runs)} (at most ${TEL_SAMPLE_RUNS} reads in ${TEL_SAMPLE_BUDGET_MS / 1000} s)`}` });
      if (base.connections === 0) return ctx.unknown("no connection was seen at all, not even the API call", evidence);
      if (!base.foreign.length) return ctx.pass(`help, version, completion, auth status and ${base.runs} calls open no connection but the API's`, evidence);

      // A second host: the rule allows telemetry or an update check that is disclosed and can be turned off.
      const where = base.foreign.join(", ");
      const optOuts: Array<{ name: string; env: Record<string, string> }> = [{ name: "DO_NOT_TRACK=1", env: { DO_NOT_TRACK: "1" } }];
      const own = [...new Set([target.bin, ...productNames(ctx.subject)].map((name) => `${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_TELEMETRY`))];
      optOuts.push({ name: `${own.join(" and ")}=0`, env: Object.fromEntries(own.map((name) => [name, "0"])) });
      const ignored: string[] = [];
      for (const optOut of optOuts) {
        const again = await watch(optOut.env, TEL_SAMPLE_RUNS, true);
        evidence.push({ kind: "wire", summary: `${optOut.name}: ${again.runs} reads; to anything but the API: ${again.foreign.join(", ") || `none (a 1-in-100 sample would show with probability ${seenAtOnePercent(again.runs)})`}` });
        if (again.foreign.length) ignored.push(optOut.name);
      }
      if (ignored.length) return ctx.fail(`the CLI connects to ${where}, not only the API, and ${ignored.join(" and ")} ${ignored.length > 1 ? "do" : "does"} not stop it`, evidence);
      const firstRun = await runCli(ctx, readArgv, { script, home: freshHome(ctx), ...(egress ? { env: egressEnv(target, egress) } : {}) });
      const disclosed = /telemetry|usage (data|statistics|information)|analytics|anonymous(ly)? (usage|data|statistics)|crash reports?/i.test(`${firstRun.stdout}\n${firstRun.stderr}`);
      evidence.push({ kind: "text", summary: `first run in a fresh HOME: ${disclosed ? "names the telemetry" : "prints nothing about telemetry"} (stderr ${JSON.stringify(firstRun.stderr.trim().slice(0, 120))})` });
      if (!disclosed) return ctx.partial(`the CLI also connects to ${where} (telemetry or an update check); ${optOuts.map((optOut) => optOut.name).join(" and ")} each stop it, but nothing on the first run discloses it`, evidence);
      return ctx.pass(`the CLI also connects to ${where}, discloses it on the first run, and ${optOuts.map((optOut) => optOut.name).join(" and ")} each stop it`, evidence);
    } finally {
      await egress?.close();
    }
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

// v2: the User-Agent names the CLI when it carries the binary's name or the product's name or initials
// ("GitHub CLI 2.105.0" names gh); reads run without --json.
export const tel2 = defineCriterion({
  id: "cli/TEL-2",
  area: "cli",
  version: 2,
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
    if (![target.bin, ...productNames(ctx.subject)].some((name) => ua.toLowerCase().replace(/[^a-z0-9]/g, "").includes(name.toLowerCase().replace(/[^a-z0-9]/g, "")))) problems.push("it does not name the CLI");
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
