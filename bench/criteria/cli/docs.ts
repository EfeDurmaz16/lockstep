// cli testing, docs and versioning rows. TST-1: the kit ships tests that spawn the real binary for
// its commands, in the modes the rule names. TST-2: a committed data file records the CLI's commands
// with flags, types and exit codes, not only names. Rows about the repository are unknown on a
// published artifact that carries no test and no CI file (repo scope).
// DOC-1: the README's CLI blocks run as written against the API (the recording server answers every
// operation) and cover a read, a write and --json piped to jq. DOC-2: a per-command reference generated
// from the command table. VER-2: the CLI shows the API version it pins and sends it when the API
// versions by header. VER-3: an npm bin with an engines floor, plus a toolchain-free install path.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { editJson, replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { readIr } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { opsScript } from "../go-sdk/support.js";
import { shellWords } from "./help.js";
import { ref } from "./refs.js";
import { argvFor, CI_FILE, cliBindingFor, cliReadme, cliRoots, cliSnapshots, cliTarget, egressEnv, freshHome, hasCli, rejectsOption, repoScopeGap, roleSteps, runCli, startEgressLog, TEST_FILE, treeFiles, usageRefusal } from "./support.js";

function rows(subject: { manifest?: { operations: Array<{ key: string; cli?: { argv: string[] } }> } }) {
  return (subject.manifest?.operations ?? []).flatMap((row) => (row.cli ? [{ key: row.key, argv: row.cli.argv }] : []));
}

function walk(dir: string, out: string[] = [], depth = 0, maxDepth = 3): string[] {
  if (depth > maxDepth || !existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    try {
      if (readdirSync(path)) walk(path, out, depth + 1, maxDepth);
    } catch {
      out.push(path);
    }
  }
  return out;
}

/** The modes and assertions the rule asks a CLI test suite to cover, read from the tests that spawn the binary. */
const TEST_MODES: Array<[string, RegExp]> = [
  ["TTY run", /\bisTTY\b|\bpty\b|node-pty|openpty|script -q|SetStdoutTTY|SetStdinTTY|tty:\s*true/i],
  ["--json run", /--json\b/],
  ["agent env run", /CLAUDECODE|CODEX_|CURSOR_AGENT|GEMINI_CLI|AI_AGENT/],
  ["non-interactive run (stdin closed or --no-input)", /--no-input|\/dev\/null|DEVNULL|stdin|\bCI\b/],
  ["stderr assertion", /stderr/i],
  ["exit code assertion", /exitCode|exit_code|\.status\b|returncode|ExitCode|\bstatus\s*(===|==|!==|!=)\s*\d|toBe\(\s*[12]\s*\)/],
];

/** The binary started as a child process: by path (bin/<bin>), or by name as a quoted command word. */
function spawnsBinary(text: string, bin: string): boolean {
  const name = bin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const starts = /spawn|execFile|execa|exec\(|execSync|exec\.Command|subprocess|child_process|testscript|^\s*exec\s+/m.test(text);
  return starts && (text.includes(`bin/${bin}`) || new RegExp(`["'\`]${name}["'\` ]|^\\s*exec\\s+${name}\\b`, "m").test(text));
}

/** The command's words appear in the test as a command line or as an argv array (whitespace allowed). */
function runsCommand(text: string, argv: readonly string[]): boolean {
  if (text.includes(argv.join(" "))) return true;
  return new RegExp(argv.map((word) => `["'\`]${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`).join("\\s*,\\s*")).test(text);
}

// v2: test files are read anywhere in the subject's tree (dist, build and vendor left out), not three
// levels down with the kit's go/ folder skipped; Go, Python and testscript ways of starting the binary
// count; argv arrays may carry spaces; the modes and assertions the rule names (TTY, --json, an agent
// env, a non-interactive run, stderr, exit codes) are each a part. On a published artifact that carries
// no test and no CI file the row is unknown (repo scope), as in the mcp and py-sdk areas.
// v3: test files under a test folder are read at any depth. v2 read only the files directly in tests/,
// acceptance/ and the like, so a suite that groups its files one folder down (gh:
// acceptance/testdata/<group>/*.txtar, the testscript files that run the commands) was never opened and
// every command counted as untested.
export const tst1 = defineCriterion({
  id: "cli/TST-1",
  area: "cli",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/iostreams/iostreams.go", 586, "iostreams.Test() with TTY switches"), ref.supabase("docs/adr/0001-cli-dx-architecture-pillars.md", 410, "E2E tests that spawn the CLI are the primary layer")],
  applies(ctx) {
    return hasCli(ctx.subject) && rows(ctx.subject).length ? true : { na: "the subject has no CLI commands" };
  },
  async run(ctx) {
    const target = cliTarget(ctx)!;
    const gap = repoScopeGap(ctx, "the CLI's tests");
    if (gap) return ctx.unknown(gap);
    const tests = treeFiles(ctx).filter((file) => TEST_FILE.test(file));
    const spawning = tests.filter((file) => spawnsBinary(readFileSync(join(ctx.subject.root, file), "utf8"), target.bin));
    const text = spawning.map((file) => readFileSync(join(ctx.subject.root, file), "utf8")).join("\n");
    const all = rows(ctx.subject);
    const covered = all.filter((row) => runsCommand(text, row.argv));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${tests.length} test files; ${spawning.length} spawn the CLI binary (${spawning.slice(0, 3).join(", ") || "none"}); ${covered.length} of ${all.length} commands appear in them` }];
    if (spawning.length === 0) return ctx.fail("no shipped test spawns the CLI binary", evidence);
    const gaps: string[] = [];
    if (covered.length < all.length) gaps.push(`${all.length - covered.length} of ${all.length} commands are never run by a shipped test`);
    const modes = TEST_MODES.filter(([, pattern]) => !pattern.test(text)).map(([name]) => name);
    evidence.push({ kind: "file", summary: `modes and assertions not seen in the spawning tests: ${modes.join(", ") || "none"}` });
    if (modes.length) gaps.push(`the spawning tests have no ${modes.join(", ")}`);
    if (gaps.length) return ctx.partial(`shipped tests spawn the binary, but ${gaps.join("; ")}`, evidence);
    return ctx.pass("shipped tests spawn the binary for every command, in a TTY, piped with --json, non-interactively and under an agent env, and assert stderr and exit codes", evidence);
  },
  redFixtures: [
    {
      id: "no-cli-tests",
      describe: "the kit's tests never spawn the CLI",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("tests/cli-smoke.mjs", "// bench: a test file that does not run the CLI\nconsole.log(JSON.stringify({ ok: true }));\n", "a test that never spawns the CLI"));
      },
    },
  ],
});

/**
 * A snapshot names a flag as the CLI spells it (--page-size, not inside --page-size-max). A bare name
 * ("name": "status") does not count: SDK and model files carry the same wire names.
 */
function namesFlag(text: string, flag: string): boolean {
  return new RegExp(`${flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(text);
}

// v2: the snapshot is found by what it holds, not by Lockstep's file names (v1 read only
// surface-manifest.json, cli-surface.json and cli.snapshot.json, so a hand-made CLI's snapshot never
// counted): any data file (JSON, YAML, TOML, .snap, .golden) that records at least half of the CLI's
// commands, joined, as argv arrays, or as resource and command pairs. Flags count when the snapshot
// names the flags the CLI's commands take. On a published artifact that carries no test and no CI file
// and holds no snapshot, the row is unknown (repo scope).
export const tst2 = defineCriterion({
  id: "cli/TST-2",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "lint against the reference tables plus a committed surface snapshot")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return rows(ctx.subject).length ? true : { na: "the manifest binds no CLI command" };
  },
  async run(ctx) {
    const operations = (ctx.subject.manifest?.operations ?? []).filter((row) => row.cli);
    const commands = operations.map((row) => row.cli!.argv);
    const snapshots = cliSnapshots(ctx, commands);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `data files that record at least half of the ${commands.length} CLI commands: ${snapshots.map((snap) => `${snap.file} (${snap.commands.length})`).join(", ") || "none"}` }];
    if (!snapshots.length) {
      const gap = repoScopeGap(ctx, "a committed CLI surface snapshot would");
      if (gap) return ctx.unknown(gap, evidence);
      return ctx.fail("no committed file records the CLI's commands", evidence);
    }
    // The parts the rule lists, judged on the snapshot that holds the most of them.
    const flags = [...new Set(operations.flatMap((row) => [...Object.values(row.cli!.flags), ...(row.cli!.bodyFlag ? [row.cli!.bodyFlag] : [])]))];
    const parts = snapshots.map((snap) => {
      const missing: string[] = [];
      if (snap.commands.length < commands.length) missing.push(`${commands.length - snap.commands.length} commands`);
      if (flags.length && !flags.some((flag) => namesFlag(snap.text, flag))) missing.push("flags");
      if (!/"type"\s*:\s*"(string|integer|number|boolean|array)"|\btype:\s*(string|integer|number|boolean|array)\b/.test(snap.text)) missing.push("flag types");
      if (!/"exit_?codes?"|exitCodes|\bexit_?codes?:|"exit"\s*:\s*\d/i.test(snap.text)) missing.push("exit codes");
      return { snap, missing };
    });
    const best = parts.sort((a, b) => a.missing.length - b.missing.length)[0]!;
    evidence.push({ kind: "file", summary: `${best.snap.file} records ${best.snap.commands.length} of ${commands.length} commands and lacks: ${best.missing.join(", ") || "nothing"}` });
    if (best.missing.length) return ctx.partial(`${best.snap.file} records the CLI's commands but not ${best.missing.join(", ")}`, evidence);
    return ctx.pass(`${best.snap.file} records every CLI command with its flags, flag types and exit codes`, evidence);
  },
  redFixtures: [
    {
      id: "no-cli-in-snapshot",
      describe: "the kit's committed surface files record no CLI command (bench keeps its own reading of the CLI)",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const strip = (value: unknown): unknown => (Array.isArray(value) ? value.map(strip) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "cli" && key !== "command").map(([key, inner]) => [key, strip(inner)])) : value);
        const copy = await fx.mutate(base, editJson("surface-manifest.json", strip, "drop CLI entries"), editJson("surface-manifest.v2.json", strip, "drop CLI bindings"));
        // The bindings bench reads stay those of the real kit, so the row still knows which commands to look for.
        return { ...copy, ...(base.manifest ? { manifest: base.manifest } : {}) };
      },
    },
  ],
});

function shellBlocks(text: string): string[] {
  return [...text.matchAll(/```(?:sh|bash|shell|console)\n([\s\S]*?)```/g)].flatMap((match) => match[1]!.split("\n"));
}

// v2: the README is the nearest one from the CLI entry up to the subject root (a kit's README.md, an npm
// package's package/README.md, a release archive's top folder), not only <root>/README.md. A published
// artifact that ships no README and carries no test or CI file is unknown (repo scope): v1 called the
// gh release archive's missing README "no CLI command to run". The recording server answers the
// subject's roles too (an exemplar has no kit model to answer every operation from), and the install
// step counts go install, a package manager or a release download as well as npm and brew.
// v3: two readings fixed. A "$ " prompt is dropped after the line is trimmed (v2 dropped it before, so
// a prompt line in an indented fence was never seen as a CLI line). And a line that fails only because
// of where the bench runs the CLI is "not run here", not "does not run": on an exemplar every outside
// host is closed and the API host is a stand-in, so a line that fails while asking for an outside host
// (seen on a logging proxy) or with a message that names the stand-in host says nothing about the
// README. Such lines count neither as run nor as failing; the note says how many.
/**
 * A failure that happened before any API answered: a refused or reset connection, a failed DNS lookup,
 * a proxy or TLS error, a timeout. An HTTP status the recording server answered is a measured result.
 */
const CONNECTION_ERROR = /ECONNREFUSED|ECONNRESET|connection refused|connection reset|ENOTFOUND|EAI_AGAIN|getaddrinfo|no such host|could not resolve|dial tcp|proxyconnect|tls:|x509|certificate|ETIMEDOUT|i\/o timeout|timed out|connect: /i;
const httpStatusAnswered = (text: string): boolean => /\bHTTP [1-5]\d\d\b|\b(status|code)[: ]+[1-5]\d\d\b/i.test(text);

// v4: on an exemplar, a failing line that reached the recording server or reports an HTTP status is a
// measured failure. Only a line that got no answer counts as "not run here": a connection, DNS, proxy or
// TLS failure (CONNECTION_ERROR) while the egress log cannot see CONNECT, or a refusal of the stand-in
// host itself (gh: "unsupported host for GitHub Skills: github.localhost"). v3 counted any failing line
// whose stderr named the stand-in host, and every failing line while the egress log could not see
// CONNECT, so a stale line that reached the API and got a 404 was moved from fail to unknown.
export const doc1 = defineCriterion({
  id: "cli/DOC-1",
  area: "cli",
  version: 4,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.clig("content/_index.md", 497, "provide web-based documentation"), ref.heroku("src/lib/confirm-command.ts", undefined, "style guide shows --json | jq usage")],
  applies(ctx) {
    return hasCli(ctx.subject) ? true : { na: "the subject has no CLI" };
  },
  async run(ctx) {
    const target = cliTarget(ctx)!;
    const found = cliReadme(ctx);
    if (!found) {
      const gap = repoScopeGap(ctx, "the README and its quickstart");
      if (gap) return ctx.unknown(gap);
      return ctx.fail("there is no README");
    }
    const readme = found.text;
    const lines = shellBlocks(readme).map((line) => line.trim().replace(/^\$\s+/, "").trim()).filter((line) => line.startsWith(`${target.bin} `));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${lines.length} CLI lines in ${found.file} shell blocks` }];
    if (lines.length === 0) return ctx.fail(`${found.file} has no CLI command to run`, evidence);
    const steps = [...opsScript(ctx.subject), ...roleSteps(ctx)];
    const failing: string[] = [];
    const blocked: string[] = [];
    let read = false;
    let write = false;
    // An exemplar runs with every outside host closed: a logging proxy shows which lines asked for one.
    const egress = target.noEgress ? await startEgressLog() : undefined;
    const standIns = Object.values(target.env).filter((value) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(value));
    try {
      for (const line of lines) {
        const [command, pipe] = line.split(/\s+\|\s+/);
        const words = shellWords(command!).slice(1);
        egress?.clear();
        // DO_NOT_TRACK keeps a telemetry sender from being read as the line's own request for an outside host.
        const run = await runCli(ctx, words, { script: { steps, fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } }, home: freshHome(ctx), ...(egress ? { env: { ...egressEnv(target, egress), DO_NOT_TRACK: "1" } } : {}) });
        if (run.exit !== 0) {
          const outside = egress?.hosts() ?? [];
          const standIn = standIns.find((value) => run.stderr.includes(value));
          // A line the CLI refuses as a usage error is a stale doc wherever it runs.
          // A line that reached the recording server, or reports an HTTP status, was answered: its failure is measured.
          const answered = run.wire.length > 0 || httpStatusAnswered(run.stderr);
          const connection = CONNECTION_ERROR.test(run.stderr);
          if (usageRefusal(run)) failing.push(`${line} (exit ${run.exit})`);
          else if (outside.length) blocked.push(`${line} (asks for ${outside[0]}, which the bench does not let it reach)`);
          else if (answered) failing.push(`${line} (exit ${run.exit}, an HTTP error the recording server answered)`);
          else if (connection && egress && !egress.seesConnect) blocked.push(`${line} (exit ${run.exit}, a connection error; outside hosts are closed here and the bench cannot see whether the line asked for one)`);
          else if (standIn) blocked.push(`${line} (refuses the bench's stand-in host ${standIn})`);
          else failing.push(`${line} (exit ${run.exit})`);
        }
        const method = run.wire[0]?.request.method;
        if (method === "GET") read = true;
        if (method && method !== "GET") write = true;
        void pipe;
      }
    } finally {
      await egress?.close();
    }
    const ran = lines.length - blocked.length;
    const jq = lines.some((line) => /--json\b.*\|\s*jq\b/.test(line));
    const install = /npm (i|install)|npx |pnpm (add|dlx)|brew install|curl .*install|go install|(winget|scoop|choco|apt|apt-get|dnf|yum) install|releases\/(latest|download)/i.test(readme);
    const auth = /auth login|_API_KEY|_TOKEN/.test(readme);
    evidence.push({ kind: "text", summary: `${ran - failing.length} of ${ran} lines run; read ${read}, write ${write}, --json | jq ${jq}, install ${install}, auth ${auth}` });
    if (blocked.length) evidence.push({ kind: "text", summary: `${blocked.length} lines not run here: ${blocked.slice(0, 3).join("; ")}` });
    if (failing.length > ran / 2) return ctx.fail(`${failing.length} of ${ran} README CLI lines do not run: ${failing.slice(0, 2).join(", ")}`, evidence);
    const missing = [!read && "read", !write && "write", !jq && "--json | jq line", !install && "install step", !auth && "auth step"].filter(Boolean);
    const problems = [...(failing.length ? [`${failing.length} lines do not run`] : []), ...(missing.length ? [`the quickstart lacks: ${missing.join(", ")}`] : [])];
    if (problems.length && blocked.length) problems.push(`${blocked.length} lines could not be run here`);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    if (blocked.length) return ctx.unknown(`the README CLI quickstart covers install, auth, a read, a write and --json | jq, but ${blocked.length} of its ${lines.length} lines could not be run here`, evidence);
    return ctx.pass("the README CLI quickstart covers install, auth, a read, a write and --json | jq, and every line runs", evidence);
  },
  redFixtures: [
    {
      id: "readme-commands-stale",
      describe: "the README's CLI lines name commands the CLI does not have",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("README.md", /^harbor (\w+) /gm, "harbor $1x ", "misspell the resources in README commands"));
      },
    },
  ],
});

// v2: reference files are looked for six levels down, not three: a release archive keeps its man pages
// under <dist>/share/man/man1 (gh), which v1 never reached.
export const doc2 = defineCriterion({
  id: "cli/DOC-2",
  area: "cli",
  version: 2,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("cmd/gen-docs/main.go", 31, "markdown and --man-page from the command tree")],
  applies(ctx) {
    return hasCli(ctx.subject) && rows(ctx.subject).length ? true : { na: "the subject has no CLI commands" };
  },
  async run(ctx) {
    const target = cliTarget(ctx)!;
    const docFiles = walk(ctx.subject.root, [], 0, 6).filter((path) => /\.(md|1|man)$/.test(path) && /cli|man|commands?/i.test(path.slice(ctx.subject.root.length)));
    const text = docFiles.map((path) => readFileSync(path, "utf8")).join("\n");
    const all = rows(ctx.subject);
    const documented = all.filter((row) => text.includes(`${target.bin} ${row.argv.join(" ")}`));
    const manPages = docFiles.filter((path) => /\.1$|\/man\//.test(path));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${docFiles.length} CLI reference files; ${documented.length} of ${all.length} commands documented; man pages ${manPages.length}` }];
    if (documented.length === 0) return ctx.fail("no per-command CLI reference", evidence);
    const problems: string[] = [];
    if (documented.length < all.length) problems.push(`${all.length - documented.length} commands are missing from the reference`);
    if (docFiles.length < 2) problems.push("one reference file, not a page per command");
    if (manPages.length === 0) problems.push("no man pages");
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`a reference page per command and man pages for all ${all.length} commands`, evidence);
  },
  redFixtures: [
    {
      id: "no-cli-reference",
      describe: "the CLI reference is gone",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("CLI.md", "# CLI\n\nSee the help.\n", "empty the CLI reference"));
      },
    },
  ],
});

/** A request header that carries an API version (X-GitHub-Api-Version, Stripe-Version, OpenAI-Version). */
function versionHeader(headers: Array<[string, string]>): [string, string] | undefined {
  return headers.find(([name, value]) => /(^|-)(api-)?version$/i.test(name) && value.trim().length > 0);
}

type IrVersion = { version?: string; resources: Array<{ operations: Array<{ headerParams: Array<{ name: string }> }> }> };

/** The spec's info.version (bench's reading), else the kit model's version. */
function apiVersion(ctx: Pick<RunContext, "spec" | "subject">): string | undefined {
  const fromSpec = (ctx.spec()?.root as { info?: { version?: unknown } } | undefined)?.info?.version;
  if (typeof fromSpec === "string" && fromSpec) return fromSpec;
  if (typeof fromSpec === "number") return String(fromSpec);
  return (readIr(ctx.subject.root) as unknown as IrVersion | undefined)?.version || undefined;
}

// v2: runs on exemplars too. The pinned version is the spec's info.version (bench's reading, the
// truth), else the kit's model version, else the version header the CLI sends on a read (an exemplar
// with no pinned spec); with none of these the row is unknown on an exemplar. The declared version
// header comes from the spec's header parameters, the kit model's as a fallback. A version header seen
// on the wire counts as pinning; a missing --api-version is read from the CLI's refusal, not exit 2.
export const ver2 = defineCriterion({
  id: "cli/VER-2",
  area: "cli",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/requests/base.go", 231, "--stripe-version override")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    if (ctx.subject.kind !== "kit") return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation" };
    return apiVersion(ctx) ? true : { na: "the API description states no version" };
  },
  async run(ctx) {
    const role = ctx.role("get") ?? ctx.role("list");
    const binding = role ? cliBindingFor(ctx.subject, role.opKey) : undefined;
    const evidence: EvidenceRef[] = [];
    const call = role && binding ? await runCli(ctx, argvFor(binding, role.args), { script: { steps: [{ match: role.match, respond: [role.ok()] }] } }) : undefined;
    const model = ctx.spec();
    const declared = model
      ? model.operations.flatMap((op) => op.params).find((param) => param.in === "header" && /version/i.test(param.name))?.name
      : (readIr(ctx.subject.root) as unknown as IrVersion | undefined)?.resources.flatMap((resource) => resource.operations).flatMap((op) => op.headerParams).find((param) => /version/i.test(param.name))?.name;
    const seen = call?.wire[0] ? versionHeader(call.wire[0].request.headers) : undefined;
    const version = apiVersion(ctx) ?? seen?.[1];
    evidence.push({ kind: "wire", summary: `API version ${version ?? "unknown"}; version header on a read: ${seen ? `${seen[0]}: ${seen[1]}` : "none"}` });
    if (!version) return ctx.unknown("no spec is pinned for this subject and its requests carry no API version header, so the version it was built against is unknown", evidence);
    const shown = await runCli(ctx, ["--version"]);
    const help = await runCli(ctx, ["--help"]);
    const inVersion = shown.stdout.includes(version);
    const inHelp = help.stdout.includes(version);
    evidence.push({ kind: "text", summary: `API version ${version}: in --version ${inVersion}, in root help ${inHelp}` });
    if (!inVersion && !inHelp && !seen) return ctx.fail(`the CLI shows the API version ${version} nowhere and sends no version header`, evidence);
    const problems: string[] = [];
    if (!inVersion) problems.push("--version does not show the API version");
    if (role && binding) {
      if (declared) {
        const sent = call?.wire[0] ? requestHeader(call.wire[0], declared.toLowerCase()) : undefined;
        evidence.push({ kind: "wire", summary: `${declared}: ${sent ?? "not sent"}` });
        if (!sent) problems.push(`${declared} is not sent by default`);
      }
      const override = await runCli(ctx, [...argvFor(binding, role.args), "--api-version", version], { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      if (rejectsOption(override, "--api-version")) problems.push("no --api-version override");
    }
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`the CLI shows API version ${version}${declared ? `, sends ${declared}` : seen ? `, sends ${seen[0]}` : ""} and takes --api-version`, evidence);
  },
  redFixtures: [
    {
      id: "api-version-hidden",
      describe: "the CLI forgets the API version it was generated from",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["bin/harbor.mjs"], /"apiVersion": "[^"]*",/g, '"apiVersion": "",', "blank the API version"));
      },
    },
  ],
});

/** A native executable (Mach-O, ELF or PE), read from the file's first bytes. */
function nativeExecutable(path: string): string | undefined {
  try {
    const head = readFileSync(path).subarray(0, 4);
    const hex = head.toString("hex");
    if (["cffaedfe", "cefaedfe", "feedfacf", "feedface", "cafebabe"].includes(hex)) return "Mach-O";
    if (hex === "7f454c46") return "ELF";
    if (hex.startsWith("4d5a")) return "PE";
  } catch {
    /* unreadable */
  }
  return undefined;
}

/** What a CLI's source tree says about how it is released and tested, for a CLI that ships as a native binary. */
function releaseFacts(ctx: RunContext, bin: string): { evidence: string; problems: string[] } {
  const root = ctx.subject.root;
  const tree = treeFiles(ctx);
  const read = (file: string) => {
    try {
      return readFileSync(join(root, file), "utf8");
    } catch {
      return "";
    }
  };
  const ci = tree.filter((file) => CI_FILE.test(file));
  // The release configuration: a goreleaser file, a workflow named for releasing, or one that runs a release tool.
  const releaseFiles = ci.filter((file) => /goreleaser/i.test(file) || /release|deploy|publish/i.test(file.split("/").pop()!) || /upload-release-asset|gh release (create|upload)|action-gh-release|goreleaser(-action| release)|cargo dist/i.test(read(file)));
  const release = releaseFiles.map(read).join("\n");
  const workflows = ci.filter((file) => !/goreleaser/i.test(file)).map(read).join("\n");
  const os = { macOS: /\b(darwin|macos)\b/i, Linux: /\blinux\b/i, Windows: /\bwindows\b/i };
  const missingBuilds = Object.entries(os).filter(([, pattern]) => !pattern.test(release)).map(([name]) => name);
  const signed = /\b(codesign|signtool|cosign|gpg|minisign|notarize|attest(ation)?s?|sign)\b/i.test(release);
  // goreleaser writes a checksums file unless the config turns it off.
  const checksums = /checksums?|sha256sum|shasum/i.test(release) || (releaseFiles.some((file) => /goreleaser/i.test(file)) && !/checksum:\s*\n\s*disable:\s*true/.test(release));
  const quoted = bin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const installDocs = tree.filter((file) => /(^|\/)readme(\.(md|markdown|txt))?$/i.test(file) || /(^|\/)docs\/[^/]*install[^/]*\.md$/i.test(file)).filter((file) => file.split("/").length <= 3);
  const brewDoc = installDocs.find((file) => new RegExp(`brew install (\\S+/)*${quoted}\\b`).test(read(file)));
  const brew = /\bbrews:|homebrew_casks:|homebrew-tap|brew tap|bump-homebrew-formula/i.test(`${release}\n${workflows}`) || tree.some((file) => /(^|\/)Formula\/[^/]+\.rb$/.test(file)) || Boolean(brewDoc);
  const matrix = workflows.split("\n").filter((line) => /runs-on|\bos:/.test(line)).join("\n");
  const missingCi = [["Linux", /ubuntu|linux/i], ["macOS", /macos/i], ["Windows", /windows/i]].filter(([, pattern]) => !(pattern as RegExp).test(matrix)).map(([name]) => name as string);
  const problems: string[] = [];
  if (!releaseFiles.length) problems.push("no release configuration in the source tree");
  else {
    if (missingBuilds.length) problems.push(`the release builds no binary for ${missingBuilds.join(", ")}`);
    if (!signed) problems.push("release artifacts are not signed");
    if (!checksums) problems.push("the release writes no checksums");
  }
  if (!brew) problems.push("no Homebrew formula");
  if (missingCi.length) problems.push(`CI does not run on ${missingCi.join(", ")}`);
  return {
    evidence: `release config ${releaseFiles.slice(0, 3).join(", ") || "none"}: builds for ${Object.keys(os).filter((name) => !missingBuilds.includes(name)).join(", ") || "none"}; signing ${signed}; checksums ${checksums}; Homebrew ${brew}${brewDoc ? ` (${brewDoc} says brew install ${bin})` : ""}; CI runs on ${["Linux", "macOS", "Windows"].filter((name) => !missingCi.includes(name)).join(", ") || "none"}`,
    problems,
  };
}

// v2: runs on exemplars too. The npm package is the nearest package.json from the CLI entry up to the
// subject root (an npm exemplar unpacks under package/), and its bin paths are read from that folder.
// A subject with no package.json whose CLI is a native executable (a release archive) is judged as the
// single-file binary it is: the binary part and startup are read; checksums, a Homebrew formula and the
// CI matrix are facts of the release, not of this one artifact, so the row is then unknown.
// v3: a native CLI whose source tree is in the subject (a composite exemplar: the lock pins the repo
// next to the release archive) has those facts read from it: the release configuration (a goreleaser
// file or a release workflow) builds for macOS, Linux and Windows, signs and writes checksums; a
// Homebrew formula (a goreleaser brews section, a Formula file, a tap in CI, or install docs that say
// brew install <bin>); and a CI matrix on the three OSes. v2 answered unknown there without looking.
// Only an artifact with no source tree (no CI file and no test) is still unknown. An npm package is
// not asked of a native CLI: the rule's point is an install path that needs no toolchain.
export const ver3 = defineCriterion({
  id: "cli/VER-3",
  area: "cli",
  version: 3,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh(".goreleaser.yml", 27, "signed release binaries"), ref.clig("content/_index.md", 1193, "distribute as a single binary")],
  applies(ctx) {
    return hasCli(ctx.subject) ? true : { na: "the subject has no CLI" };
  },
  async run(ctx) {
    const target = cliTarget(ctx)!;
    const pkgDir = cliRoots(ctx).find((dir) => existsSync(join(dir, "package.json")));
    if (!pkgDir) {
      // A JS CLI runs under node (target.command is node itself), so only a native entry is a binary.
      const kind = target.prefix.length ? undefined : nativeExecutable(target.command);
      if (!kind) return ctx.fail(`there is no npm package and ${target.bin} is not a single-file binary`);
      const runs = [];
      for (let index = 0; index < 3; index += 1) runs.push(await runCli(ctx, ["--version"]));
      const fastest = Math.min(...runs.map((run) => run.ms));
      const evidence: EvidenceRef[] = [{ kind: "file", summary: `${target.bin} is a ${kind} single-file binary; --version exit ${runs[0]!.exit}, fastest of 3 runs ${Math.round(fastest)} ms` }];
      if (runs[0]!.exit !== 0) return ctx.fail(`the binary's --version exits ${runs[0]!.exit}`, evidence);
      if (fastest > 200) return ctx.partial(`${target.bin} is a ${kind} single-file binary, but it starts in ${Math.round(fastest)} ms (over 200 ms)`, evidence);
      if (repoScopeGap(ctx, "the release")) return ctx.unknown(`${target.bin} is a ${kind} single-file binary that starts in ${Math.round(fastest)} ms; signed checksums, a Homebrew formula and CI on three OSes are facts of the release, which this one artifact does not carry`, evidence);
      const facts = releaseFacts(ctx, target.bin);
      evidence.push({ kind: "file", summary: facts.evidence });
      if (facts.problems.length) return ctx.partial(`${target.bin} is a ${kind} single-file binary that starts in ${Math.round(fastest)} ms, but ${facts.problems.join("; ")}`, evidence);
      return ctx.pass(`${target.bin} ships as a single-file binary for macOS, Linux and Windows, signed and with checksums, with a Homebrew formula and CI on the three OSes; it starts in ${Math.round(fastest)} ms`, evidence);
    }
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { bin?: string | Record<string, string>; engines?: { node?: string } };
    const bins = typeof pkg.bin === "string" ? { [target.bin]: pkg.bin } : (pkg.bin ?? {});
    const binPath = bins[target.bin];
    const pkgFile = relative(ctx.subject.root, join(pkgDir, "package.json")) || "package.json";
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${pkgFile} bin ${target.bin}: ${binPath ?? "none"}; engines.node ${pkg.engines?.node ?? "none"}` }];
    if (!binPath || !existsSync(join(pkgDir, binPath))) return ctx.fail(`package.json has no working bin entry for ${target.bin}`, evidence);
    const problems: string[] = [];
    if (!pkg.engines?.node) problems.push("no engines.node floor");
    // A published npm package carries no CI or release config: those parts are read in the repository.
    const gap = repoScopeGap(ctx, "the release binaries, the Homebrew formula and the CI matrix");
    if (gap) return problems.length ? ctx.partial(`npm installs ${target.bin}, but ${problems.join("; ")}`, evidence) : ctx.unknown(`npm installs ${target.bin} with an engines floor; ${gap}`, evidence);
    const ci = ["ci", ".github/workflows"].flatMap((dir) => (existsSync(join(ctx.subject.root, dir)) ? readdirSync(join(ctx.subject.root, dir)).map((name) => readFileSync(join(ctx.subject.root, dir, name), "utf8")) : [])).join("\n");
    // Checksums of the npm tarball alone do not count: the row asks for binaries a user without Node can run.
    const binaries = /goreleaser|sea-config|--experimental-sea|bun build --compile|pkg -t |nexe/i.test(ci) || existsSync(join(ctx.subject.root, ".goreleaser.yml"));
    const brew = /homebrew-tap|brew tap|Formula\//i.test(ci);
    if (!binaries) problems.push("no single-file binaries");
    if (!brew) problems.push("no Homebrew formula");
    if (!/macos|windows/i.test(ci)) problems.push("CI does not run the CLI on macOS and Windows");
    evidence.push({ kind: "file", summary: `release binaries ${binaries}; Homebrew ${brew}; CI on macOS or Windows ${/macos|windows/i.test(ci)}` });
    if (problems.length) return ctx.partial(`npm installs ${target.bin}, but ${problems.join("; ")}`, evidence);
    return ctx.pass(`npm installs ${target.bin} with an engines floor; binaries with checksums ship; CI covers three OSes`, evidence);
  },
  redFixtures: [
    {
      id: "no-bin",
      describe: "package.json declares no bin",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, editJson("package.json", (value) => ({ ...(value as Record<string, unknown>), bin: {} }), "drop the bin entry"));
      },
    },
  ],
});

export const criteria = [tst1, tst2, doc1, doc2, ver2, ver3];
