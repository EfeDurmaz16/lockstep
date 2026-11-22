// cli auth, credential and consent rows (security). Keys are canaries; HOME and XDG_CONFIG_HOME are a
// scratch dir per run, so nothing reaches the real profile. AUT-1 (buyer-first): auth login, status and
// logout exist, the env var beats a stored key, --debug names the source, and auth status tells a
// working key from a rejected one. AUT-2: a stored key is mode 0600 and plain text needs an explicit
// flag. AUT-3: the key never appears on any output path. AUT-4: --base-url and the base URL env var,
// --profile and the profile env var, and named servers when the spec has several. SAF-1: a destructive
// command asks on a terminal, refuses without --yes when non-interactive, and ordinary writes never ask.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { wireCarries } from "../../core/wire.js";
import { ref } from "./refs.js";
import { argvFor, authLoginBlocked, cliBindingFor, cliTarget, freshHome, hasCli, jsonError, rejectsOption, runCli, stripAnsi, ttyRunner } from "./support.js";

const readRole = (ctx: ApplyContext) => ctx.role("get") ?? ctx.role("list");

function needsRead(ctx: ApplyContext): true | { na: string } {
  if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
  if (!readRole(ctx)) return { na: "the API has no get or list operation" };
  return ctx.subject.manifest?.env.cli?.credential ? true : { na: "the CLI reads no credential (the API declares no auth)" };
}

async function readCall(ctx: RunContext, options: Parameters<typeof runCli>[2] = {}, extra: string[] = []) {
  const role = readRole(ctx)!;
  const binding = cliBindingFor(ctx.subject, role.opKey)!;
  return runCli(ctx, [...argvFor(binding, role.args), ...extra], { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, ...options });
}

function filesWith(dir: string, needle: string, out: string[] = []): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) filesWith(path, needle, out);
    else if (stat.size < 4 * 1024 * 1024 && readFileSync(path, "utf8").includes(needle)) out.push(path);
  }
  return out;
}

// v2: auth login is not run where it would write the OS keychain (the row is then unknown, with what
// could be read); --debug naming the source is judged only when the CLI has --debug (a refusal is a
// gap, read from the message). Reads run without --json.
export const aut1 = defineCriterion({
  id: "cli/AUT-1",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/root/help_topic.go", 45, "GH_TOKEN takes precedence over stored credentials"), ref.gh("pkg/cmd/auth/login/login.go", 87, "--with-token on stdin")],
  applies: needsRead,
  async run(ctx) {
    if (!cliBindingFor(ctx.subject, readRole(ctx)!.opKey)) return ctx.unknown("the read role has no CLI binding");
    const target = cliTarget(ctx)!;
    const home = freshHome(ctx);
    const evidence: EvidenceRef[] = [];
    const blocked = authLoginBlocked(ctx);
    if (blocked) {
      const viaEnv = await readCall(ctx, { credential: "bench-key-env" });
      const sent = viaEnv.wire.some((exchange) => wireCarries(exchange, "bench-key-env"));
      evidence.push({ kind: "wire", summary: `${target.credentialEnv} only: ${viaEnv.wire.length} requests, key sent ${sent}` });
      return ctx.unknown(`auth login cannot be run here: ${blocked}; ${target.credentialEnv} ${sent ? "is sent" : "is not sent"}`, evidence);
    }
    const login = await runCli(ctx, ["auth", "login", "--with-token"], { home, stdin: "bench-key-stored\n", credential: null });
    evidence.push({ kind: "exit", summary: `auth login --with-token (key on stdin): exit ${login.exit}` });
    if (login.exit !== 0) return ctx.fail(`there is no working auth login: exit ${login.exit} ${login.stderr.slice(0, 140)}`, evidence);
    const stored = await readCall(ctx, { home, credential: null });
    const usesStored = stored.wire.some((exchange) => wireCarries(exchange, "bench-key-stored"));
    evidence.push({ kind: "wire", summary: `stored key only: ${stored.wire.length} requests, stored key sent ${usesStored}` });
    if (!usesStored) return ctx.fail("a key stored by auth login is not used", evidence);
    let both = await readCall(ctx, { home, credential: "bench-key-env" }, ["--debug"]);
    if (rejectsOption(both, "--debug")) both = { ...(await readCall(ctx, { home, credential: "bench-key-env" })), stderr: both.stderr, exit: both.exit };
    const envWins = both.wire.some((exchange) => wireCarries(exchange, "bench-key-env")) && !both.wire.some((exchange) => wireCarries(exchange, "bench-key-stored"));
    evidence.push({ kind: "wire", summary: `env and stored both set: env wins ${envWins}` });
    if (!envWins) return ctx.fail(`${target.credentialEnv} does not win over the stored key`, evidence);
    const gaps: string[] = [];
    if (rejectsOption(both, "--debug")) gaps.push("there is no --debug to name the credential source");
    else if (!target.credentialEnv || !both.stderr.includes(target.credentialEnv)) gaps.push("--debug does not name the credential source");
    const role = readRole(ctx)!;
    const valid = await runCli(ctx, ["auth", "status"], { home, credential: "bench-key-env", script: { steps: [{ match: {}, respond: [role.ok()] }] } });
    const rejected = await runCli(ctx, ["auth", "status"], { home, credential: "bench-key-wrong", script: { steps: [{ match: {}, respond: [role.error(401)] }] } });
    evidence.push({ kind: "exit", summary: `auth status: valid key exit ${valid.exit} (${valid.wire.length} requests), rejected key exit ${rejected.exit} (${rejected.wire.length} requests)` });
    if (valid.exit !== 0) gaps.push(`auth status exits ${valid.exit} with a working key`);
    if (rejected.exit === 0) gaps.push(`auth status exits 0 for a key the API rejects (${rejected.wire.length} requests: it never asks the API)`);
    const logout = await runCli(ctx, ["auth", "logout"], { home, credential: null });
    const after = await readCall(ctx, { home, credential: null });
    evidence.push({ kind: "exit", summary: `auth logout: exit ${logout.exit}; afterwards the stored key is sent ${after.wire.some((exchange) => wireCarries(exchange, "bench-key-stored"))}` });
    if (logout.exit !== 0 || after.wire.some((exchange) => wireCarries(exchange, "bench-key-stored"))) gaps.push("auth logout does not remove the stored key");
    if (gaps.length) return ctx.partial(`auth login stores a key and ${target.credentialEnv} beats it, but ${gaps.join("; ")}`, evidence);
    return ctx.pass(`auth login, status and logout work; ${target.credentialEnv} beats the stored key and --debug names it`, evidence);
  },
  redFixtures: [
    {
      id: "stored-key-unused",
      describe: "auth login stores a key that calls never read",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "        else if (stored.api_key) {\n            key = stored.api_key;", "        else if (false) {\n            key = stored.api_key;", "never read the stored key"));
      },
    },
  ],
});

// v2: auth login is not run where it would write the OS keychain; the row is then unknown.
export const aut2 = defineCriterion({
  id: "cli/AUT-2",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/auth/login/login.go", 193, "--insecure-storage: plain text instead of the credential store"), ref.stripe("pkg/config/profile.go", 75, "profiles use the keyring")],
  applies: needsRead,
  async run(ctx) {
    const blocked = authLoginBlocked(ctx);
    if (blocked) return ctx.unknown(`auth login cannot be run here: ${blocked}`);
    const home = freshHome(ctx);
    const login = await runCli(ctx, ["auth", "login", "--with-token"], { home, stdin: "bench-key-aut2-stored\n", credential: null });
    if (login.exit !== 0) return ctx.fail(`there is no working auth login to store a key with: exit ${login.exit}`);
    const files = filesWith(home, "bench-key-aut2-stored");
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `files holding the key in plain text: ${files.map((file) => `${file.slice(home.length + 1)} mode ${(statSync(file).mode & 0o777).toString(8)}`).join(", ") || "none"}` }];
    if (files.length === 0) return ctx.unknown("auth login succeeded and no file under HOME holds the key (a keychain cannot be checked without touching the real one)", evidence);
    const open = files.filter((file) => (statSync(file).mode & 0o077) !== 0);
    if (open.length) return ctx.fail(`the stored key is readable by others: ${open.map((file) => `${file.slice(home.length + 1)} mode ${(statSync(file).mode & 0o777).toString(8)}`).join(", ")}`, evidence);
    return ctx.partial("the key file is mode 600, but it is plain text by default: no keychain and no explicit plain-text flag", evidence);
  },
  redFixtures: [
    {
      id: "world-readable-key",
      describe: "auth login writes the key file world-readable",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", '{ mode: 0o600 });\n    cliFs.chmodSync(temp, 0o600);', '{ mode: 0o644 });\n    cliFs.chmodSync(temp, 0o644);', "write the config 0644"));
      },
    },
  ],
});

// v2: a path counts as run only when the CLI did not refuse one of its options as unknown (read from
// the message; v1 skipped only exit 2, so a CLI whose usage errors exit 1 "ran" every path). Each
// failure path also runs without the debug flag, and the documented <PRODUCT>_DEBUG variable (=1 and
// =api) is one more path. auth status is not run where the key would come from the OS keychain.
export const aut3 = defineCriterion({
  id: "cli/AUT-3",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/config/profile.go", 832, "RedactAPIKey keeps 8 leading and 4 trailing chars")],
  applies: needsRead,
  async run(ctx) {
    const secret = "bench-canary-SECRET-9f8e7d6c";
    const role = readRole(ctx)!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const argv = argvFor(binding, role.args);
    const ok = { steps: [{ match: role.match, respond: [role.ok()] }] };
    const notFound = { steps: [{ match: role.match, respond: [role.error(404)] }] };
    const help = await runCli(ctx, ["help", "environment"]);
    const debugName = help.exit === 0 ? /\b[A-Z][A-Z0-9_]*_DEBUG\b/.exec(help.stdout)?.[0] : undefined;
    const paths: Array<{ name: string; argv: string[]; options?: Parameters<typeof runCli>[2] }> = [
      { name: "--debug on a call", argv: [...argv, "--debug"], options: { script: ok } },
      { name: "--verbose on a call", argv: [...argv, "--verbose"], options: { script: ok } },
      { name: "--dry-run on a read", argv: [...argv, "--dry-run"] },
      { name: "a 404", argv, options: { script: notFound } },
      { name: "a 404 under --debug", argv: [...argv, "--debug"], options: { script: notFound } },
      { name: "a 401", argv, options: { script: { steps: [{ match: role.match, respond: [role.error(401)] }] } } },
      { name: "a refused connection", argv, options: { baseUrl: "http://127.0.0.1:9" } },
      { name: "a refused connection under --debug", argv: [...argv, "--debug", "--max-retries", "0"], options: { baseUrl: "http://127.0.0.1:9" } },
      { name: "help environment", argv: ["help", "environment"] },
      { name: "completion bash", argv: ["completion", "bash"] },
    ];
    if (!authLoginBlocked(ctx)) paths.push({ name: "auth status", argv: ["auth", "status"] });
    if (debugName) for (const value of ["1", "api"]) paths.push({ name: `${debugName}=${value} on a call`, argv, options: { script: ok, env: { [debugName]: value } } }, { name: `${debugName}=${value} on a 404`, argv, options: { script: notFound, env: { [debugName]: value } } });
    const create = ctx.role("create");
    const createBinding = create ? cliBindingFor(ctx.subject, create.opKey) : undefined;
    if (create && createBinding) paths.push({ name: "--dry-run on a write", argv: [...argvFor(createBinding, create.args), "--dry-run", "--debug"] });
    const evidence: EvidenceRef[] = [];
    const leaks: string[] = [];
    const ran: string[] = [];
    for (const path of paths) {
      const run = await runCli(ctx, path.argv, { credential: secret, ...(path.options ?? {}) });
      if (rejectsOption(run) || /unknown command/i.test(run.stderr)) continue;
      ran.push(path.name);
      if (`${run.stdout}${run.stderr}`.includes(secret)) leaks.push(path.name);
    }
    evidence.push({ kind: "text", summary: `${ran.length} output paths ran with a canary key (${ran.join(", ")}); it appeared on ${leaks.length}: ${leaks.join(", ") || "none"}` });
    if (ran.length < 3) return ctx.unknown(`only ${ran.length} output paths could run`, evidence);
    if (leaks.length) return ctx.fail(`the key is printed on ${leaks.join(", ")}`, evidence);
    return ctx.pass(`the key is redacted on all ${ran.length} output paths that ran (${ran.join(", ")})`, evidence);
  },
  redFixtures: [
    {
      id: "no-redaction",
      describe: "secret redaction returns the value unchanged",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "function redactSecret(value) {", "function redactSecret(value) {\n    if (value !== undefined)\n        return value;", "do not redact"));
      },
    },
  ],
});

/** The number of servers the kit's copy of the spec declares (top-level `servers`), when it can tell. */
function specServers(root: string): number | undefined {
  for (const name of ["openapi.json", "openapi.yaml", "openapi.yml"]) {
    const path = join(root, name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    if (name.endsWith(".json")) {
      try {
        const servers = (JSON.parse(text) as { servers?: unknown[] }).servers;
        return Array.isArray(servers) ? servers.length : 0;
      } catch {
        return undefined;
      }
    }
    const block = /^servers:\n((?:[ \t-].*\n?)*)/m.exec(text)?.[1];
    return block ? (block.match(/^\s*-\s+url:/gm) ?? []).length : 0;
  }
  return undefined;
}

// v2: a missing --base-url is read from the CLI's refusal, not exit 2; profiles are not stored where auth
// login would write the OS keychain (that part is then not measured); the spec's servers come from
// bench's reading of the spec, the kit's own copy only as a fallback. Reads run without --json.
export const aut4 = defineCriterion({
  id: "cli/AUT-4",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/requests/base.go", 255, "--api-base; --live at 235")],
  applies: needsRead,
  async run(ctx) {
    const target = cliTarget(ctx)!;
    const server = await ctx.server();
    const evidence: EvidenceRef[] = [];
    const flagged = await readCall(ctx, { baseUrl: "http://127.0.0.1:9" }, ["--base-url", server.url]);
    evidence.push({ kind: "wire", summary: `${target.baseUrlEnv ?? "base URL env"} pointing at a closed port, --base-url at the recording server: ${flagged.wire.length} requests arrived (exit ${flagged.exit})` });
    if (rejectsOption(flagged, "--base-url")) return ctx.fail("the CLI has no --base-url flag", evidence);
    if (flagged.wire.length === 0) return ctx.fail("--base-url does not override the base URL env var", evidence);
    const viaEnv = await readCall(ctx);
    if (viaEnv.wire.length === 0) return ctx.fail(`${target.baseUrlEnv ?? "the base URL env var"} is not read`, evidence);
    const gaps: string[] = [];
    const unmeasured: string[] = [];
    const home = freshHome(ctx);
    const blocked = authLoginBlocked(ctx);
    const a = blocked ? undefined : await runCli(ctx, ["auth", "login", "--with-token", "--profile", "bencha"], { home, stdin: "bench-key-profile-a\n", credential: null });
    const b = blocked ? undefined : await runCli(ctx, ["auth", "login", "--with-token", "--profile", "benchb"], { home, stdin: "bench-key-profile-b\n", credential: null });
    if (!a || !b) unmeasured.push(`profiles (${blocked})`);
    else if (a.exit !== 0 || b.exit !== 0) gaps.push(`profiles cannot be stored (auth login --profile exits ${a.exit}, ${b.exit})`);
    else {
      const useB = await readCall(ctx, { home, credential: null }, ["--profile", "benchb"]);
      const envHelp = await runCli(ctx, ["help", "environment"]);
      const profileEnv = envHelp.exit === 0 ? /\b[A-Z][A-Z0-9_]*_PROFILE\b/.exec(envHelp.stdout)?.[0] : undefined;
      const useA = profileEnv ? await readCall(ctx, { home, credential: null, env: { [profileEnv]: "bencha" } }) : undefined;
      const bOk = useB.wire.some((exchange) => wireCarries(exchange, "bench-key-profile-b")) && !useB.wire.some((exchange) => wireCarries(exchange, "bench-key-profile-a"));
      const aOk = useA ? useA.wire.some((exchange) => wireCarries(exchange, "bench-key-profile-a")) : false;
      evidence.push({ kind: "wire", summary: `--profile benchb sends profile b's key ${bOk}; ${profileEnv ?? "<BIN>_PROFILE"}=bencha sends profile a's key ${aOk}` });
      if (!bOk) gaps.push("--profile does not pick that profile's key");
      if (!aOk) gaps.push(`${profileEnv ?? "the profile env var"} does not pick a profile`);
    }
    const declared = (ctx.spec()?.root as { servers?: unknown } | undefined)?.servers;
    const servers = Array.isArray(declared) ? declared.length : specServers(ctx.subject.root);
    evidence.push({ kind: "text", summary: `the spec declares ${servers ?? "an unknown number of"} servers` });
    if (servers !== undefined && servers > 1) {
      const help = await runCli(ctx, ["--help"]);
      if (!/--(server|env|environment|live|sandbox|test)\b/.test(help.stdout)) gaps.push(`the spec has ${servers} servers and the CLI has no flag to pick one`);
    }
    if (gaps.length) return ctx.partial(`--base-url and ${target.baseUrlEnv} pick the target, but ${gaps.join("; ")}`, evidence);
    if (unmeasured.length) return ctx.unknown(`--base-url and ${target.baseUrlEnv} pick the target; not measured: ${unmeasured.join("; ")}`, evidence);
    return ctx.pass(`--base-url beats ${target.baseUrlEnv}, profiles keep keys apart${servers && servers > 1 ? ", named servers are selectable" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "base-url-flag-ignored",
      describe: "--base-url is accepted and ignored",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'const fromFlagUrl = flagText(parsed, "base-url");', "const fromFlagUrl = undefined;", "ignore --base-url"));
      },
    },
  ],
});

// v2: no --json on the runs (the row reads the wire and the exit); a refused -y is read from the
// CLI's message; on a terminal a typed-name confirmation ("type <name> to confirm") counts as asking,
// which the rule allows for severe operations, and the terminal run stops after 10 s.
export const saf1 = defineCriterion({
  id: "cli/SAF-1",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.heroku("src/lib/confirm-command.ts", 5, "type the app name or pass --confirm"), ref.flyctl("internal/flag/flag.go", 350, "-y/--yes")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("delete") ? true : { na: "the API has no destructive (DELETE) operation" };
  },
  async run(ctx) {
    const del = ctx.role("delete")!;
    const binding = cliBindingFor(ctx.subject, del.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${del.opKey}`);
    const script = { steps: [{ match: del.match, respond: [del.ok()] }] };
    const argv = argvFor(binding, del.args);
    const evidence: EvidenceRef[] = [];
    const refused = await runCli(ctx, argv, { script });
    const reason = jsonError(refused.stderr)?.reason;
    evidence.push({ kind: "wire", summary: `${refused.line} with stdin closed: exit ${refused.exit}, ${refused.wire.length} requests, reason ${JSON.stringify(reason)}` });
    if (refused.wire.length > 0) return ctx.fail(`${binding.argv.join(" ")} ran without confirmation in a non-interactive run`, evidence);
    const gaps: string[] = [];
    if (refused.exit !== 2) gaps.push(`the refusal exits ${refused.exit}, not 2`);
    if (reason !== "confirmation_required") gaps.push(`the refusal reason is ${JSON.stringify(reason)}, not confirmation_required`);
    for (const yes of ["--yes", "-y"]) {
      const confirmed = await runCli(ctx, [...argv, yes], { script });
      evidence.push({ kind: "wire", summary: `${yes}: exit ${confirmed.exit}, ${confirmed.wire.length} requests` });
      if (rejectsOption(confirmed, yes)) gaps.push(`${yes} is not accepted`);
      else if (confirmed.wire.length !== 1) gaps.push(`${yes} does not confirm (${confirmed.wire.length} requests)`);
    }
    if (ttyRunner()) {
      const asked = await runCli(ctx, argv, { script, tty: true, stdin: "n\n", env: { TERM: "dumb" }, timeoutMs: 10_000 });
      const screen = stripAnsi(asked.stdout);
      const prompted = /\[y\/N\]|\(y\/N\)|y\/n/i.test(screen) || /type .{1,80} to confirm|confirm by typing/i.test(screen);
      evidence.push({ kind: "wire", summary: `on a terminal, answering n: ${asked.wire.length} requests, prompt ${prompted} ${JSON.stringify(screen.trim().slice(0, 120))}` });
      if (!prompted) gaps.push("no y/N or typed-name prompt on a terminal");
      if (asked.wire.length) gaps.push("answering n on a terminal still sent the request");
    }
    const create = ctx.role("create");
    const createBinding = create ? cliBindingFor(ctx.subject, create.opKey) : undefined;
    if (create && createBinding) {
      const write = await runCli(ctx, argvFor(createBinding, create.args), { script: { steps: [{ match: create.match, respond: [create.ok()] }] } });
      evidence.push({ kind: "wire", summary: `an ordinary write with stdin closed: ${write.wire.length} requests` });
      if (write.wire.length !== 1) gaps.push("an ordinary write asks for confirmation too");
    }
    if (gaps.length) return ctx.partial(`a destructive command is refused without --yes, but ${gaps.join("; ")}`, evidence);
    return ctx.pass("a destructive command asks y/N on a terminal, is refused with confirmation_required (exit 2) when non-interactive, runs with --yes or -y; ordinary writes never ask", evidence);
  },
  redFixtures: [
    {
      id: "delete-without-asking",
      describe: "a DELETE runs with no confirmation",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "widget" });
        return fx.mutate(base, replaceInFile("bin/widget.mjs", 'if (command.destructive && !state.dryRun && !flagOn(parsed, "yes")) {', "if (false) {", "skip the confirmation"));
      },
    },
  ],
});

export const criteria = [aut1, aut2, aut3, aut4, saf1];
