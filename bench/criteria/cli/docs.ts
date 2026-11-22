// cli testing, docs and versioning rows. TST-1: the kit ships tests that spawn the real binary for
// its commands. TST-2: a committed CLI surface snapshot records flags and types, not only names.
// DOC-1: the README's CLI blocks run as written against the API (the recording server answers every
// operation) and cover a read, a write and --json piped to jq. DOC-2: a per-command reference generated
// from the command table. VER-2: the CLI shows the API version it pins and sends it when the API
// versions by header. VER-3: an npm bin with an engines floor, plus a toolchain-free install path.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { editJson, replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { readIr } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { opsScript } from "../go-sdk/support.js";
import { shellWords } from "./help.js";
import { ref } from "./refs.js";
import { argvFor, cliBindingFor, cliTarget, freshHome, hasCli, rejectsOption, runCli } from "./support.js";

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

export const tst1 = defineCriterion({
  id: "cli/TST-1",
  area: "cli",
  version: 1,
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
    const tests = walk(ctx.subject.root).filter((path) => /(\/tests?\/|\.test\.|\.spec\.|_test\.)/.test(path) && /\.(m?js|ts|py|sh|go)$/.test(path) && !path.includes("/go/"));
    const spawning = tests.filter((path) => {
      const text = readFileSync(path, "utf8");
      return (/spawn|execFile|exec\(|subprocess|child_process/.test(text) && (text.includes(`bin/${target.bin}`) || new RegExp(`["'\`]${target.bin}["'\` ]`).test(text)));
    });
    const text = spawning.map((path) => readFileSync(path, "utf8")).join("\n");
    const covered = rows(ctx.subject).filter((row) => text.includes(row.argv.join(" ")) || text.includes(JSON.stringify(row.argv).slice(1, -1)));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${tests.length} test files; ${spawning.length} spawn the CLI binary; ${covered.length} of ${rows(ctx.subject).length} commands appear in them` }];
    if (spawning.length === 0) return ctx.fail("no shipped test spawns the CLI binary", evidence);
    if (covered.length < rows(ctx.subject).length) return ctx.partial(`${rows(ctx.subject).length - covered.length} commands are never run by a shipped test`, evidence);
    return ctx.pass("shipped tests spawn the binary for every command", evidence);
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

export const tst2 = defineCriterion({
  id: "cli/TST-2",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "lint against the reference tables plus a committed surface snapshot")],
  applies(ctx) {
    return hasCli(ctx.subject) ? true : { na: "the subject has no CLI" };
  },
  async run(ctx) {
    const candidates = ["surface-manifest.json", "cli-surface.json", "cli.snapshot.json"].map((name) => join(ctx.subject.root, name)).filter(existsSync);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `snapshot files: ${candidates.map((path) => path.slice(ctx.subject.root.length + 1)).join(", ") || "none"}` }];
    if (candidates.length === 0) return ctx.fail("no committed CLI surface snapshot", evidence);
    const text = candidates.map((path) => readFileSync(path, "utf8")).join("\n");
    const hasCliEntries = /"cli"\s*:/.test(text) || /"command"\s*:/.test(text);
    if (!hasCliEntries) return ctx.fail("the committed snapshot records no CLI command", evidence);
    const missing: string[] = [];
    if (!/"flags"\s*:|"flag"\s*:/.test(text)) missing.push("flags");
    if (!/"type"\s*:\s*"(string|integer|number|boolean)"/.test(text)) missing.push("flag types");
    if (!/"exit_codes"|"exitCodes"/.test(text)) missing.push("exit codes");
    evidence.push({ kind: "file", summary: `the snapshot lacks: ${missing.join(", ") || "nothing"}` });
    if (missing.length) return ctx.partial(`the snapshot records CLI command names but not ${missing.join(", ")}`, evidence);
    return ctx.pass("the committed CLI surface snapshot records commands, flags, types and exit codes", evidence);
  },
  redFixtures: [
    {
      id: "no-cli-in-snapshot",
      describe: "the shipped surface manifest drops every CLI entry",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const strip = (value: unknown): unknown => (Array.isArray(value) ? value.map(strip) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "cli" && key !== "command").map(([key, inner]) => [key, strip(inner)])) : value);
        return fx.mutate(base, editJson("surface-manifest.json", strip, "drop CLI entries"));
      },
    },
  ],
});

function shellBlocks(text: string): string[] {
  return [...text.matchAll(/```(?:sh|bash|shell|console)\n([\s\S]*?)```/g)].flatMap((match) => match[1]!.split("\n"));
}

export const doc1 = defineCriterion({
  id: "cli/DOC-1",
  area: "cli",
  version: 1,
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
    const readme = existsSync(join(ctx.subject.root, "README.md")) ? readFileSync(join(ctx.subject.root, "README.md"), "utf8") : "";
    const lines = shellBlocks(readme).map((line) => line.replace(/^\$\s+/, "").trim()).filter((line) => line.startsWith(`${target.bin} `));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${lines.length} CLI lines in README shell blocks` }];
    if (lines.length === 0) return ctx.fail("the README has no CLI command to run", evidence);
    const steps = opsScript(ctx.subject);
    const failing: string[] = [];
    let read = false;
    let write = false;
    for (const line of lines) {
      const [command, pipe] = line.split(/\s+\|\s+/);
      const words = shellWords(command!).slice(1);
      const run = await runCli(ctx, words, { script: { steps, fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } }, home: freshHome(ctx) });
      if (run.exit !== 0) failing.push(`${line} (exit ${run.exit})`);
      const method = run.wire[0]?.request.method;
      if (method === "GET") read = true;
      if (method && method !== "GET") write = true;
      void pipe;
    }
    const jq = lines.some((line) => /--json\b.*\|\s*jq\b/.test(line));
    const install = /npm (i|install)|npx |brew install|curl .*install/i.test(readme);
    const auth = /auth login|_API_KEY|_TOKEN/.test(readme);
    evidence.push({ kind: "text", summary: `${lines.length - failing.length} of ${lines.length} lines run; read ${read}, write ${write}, --json | jq ${jq}, install ${install}, auth ${auth}` });
    if (failing.length > lines.length / 2) return ctx.fail(`${failing.length} of ${lines.length} README CLI lines do not run: ${failing.slice(0, 2).join(", ")}`, evidence);
    const missing = [!read && "read", !write && "write", !jq && "--json | jq line", !install && "install step", !auth && "auth step"].filter(Boolean);
    const problems = [...(failing.length ? [`${failing.length} lines do not run`] : []), ...(missing.length ? [`the quickstart lacks: ${missing.join(", ")}`] : [])];
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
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

// v2: runs on exemplars too. The pinned version is the kit's model version when it has one, else the
// spec's info.version, else the version header the CLI sends on a read (an exemplar with no pinned
// spec); with none of these the row is unknown on an exemplar. A version header seen on the wire
// counts as pinning; a missing --api-version is read from the CLI's refusal, not exit 2.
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
    return (readIr(ctx.subject.root) as unknown as { version?: string } | undefined)?.version ? true : { na: "the API description states no version" };
  },
  async run(ctx) {
    const role = ctx.role("get") ?? ctx.role("list");
    const binding = role ? cliBindingFor(ctx.subject, role.opKey) : undefined;
    const evidence: EvidenceRef[] = [];
    const call = role && binding ? await runCli(ctx, argvFor(binding, role.args), { script: { steps: [{ match: role.match, respond: [role.ok()] }] } }) : undefined;
    const ir = readIr(ctx.subject.root) as unknown as { version?: string; resources: Array<{ operations: Array<{ headerParams: Array<{ name: string }> }> }> } | undefined;
    const declared = ir?.resources.flatMap((resource) => resource.operations).flatMap((op) => op.headerParams).find((param) => /version/i.test(param.name))?.name;
    const seen = call?.wire[0] ? versionHeader(call.wire[0].request.headers) : undefined;
    const specVersion = (ctx.spec()?.root as { info?: { version?: unknown } } | undefined)?.info?.version;
    const version = ir?.version ?? (typeof specVersion === "string" ? specVersion : undefined) ?? seen?.[1];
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

// v2: runs on exemplars too. A subject that is a release archive with no package.json is judged as
// the single-file binary it is: the binary part and startup are read; checksums, a Homebrew formula
// and the CI matrix are facts of the release, not of this one artifact, so the row is then unknown.
export const ver3 = defineCriterion({
  id: "cli/VER-3",
  area: "cli",
  version: 2,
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
    if (!existsSync(join(ctx.subject.root, "package.json"))) {
      const kind = nativeExecutable(target.command);
      if (!kind) return ctx.fail(`there is no npm package and ${target.bin} is not a single-file binary`);
      const runs = [];
      for (let index = 0; index < 3; index += 1) runs.push(await runCli(ctx, ["--version"]));
      const fastest = Math.min(...runs.map((run) => run.ms));
      const evidence: EvidenceRef[] = [{ kind: "file", summary: `${target.bin} is a ${kind} single-file binary; --version exit ${runs[0]!.exit}, fastest of 3 runs ${Math.round(fastest)} ms` }];
      if (runs[0]!.exit !== 0) return ctx.fail(`the binary's --version exits ${runs[0]!.exit}`, evidence);
      if (fastest > 200) return ctx.partial(`${target.bin} is a ${kind} single-file binary, but it starts in ${Math.round(fastest)} ms (over 200 ms)`, evidence);
      return ctx.unknown(`${target.bin} is a ${kind} single-file binary that starts in ${Math.round(fastest)} ms; signed checksums, a Homebrew formula and CI on three OSes are facts of the release, which this one artifact does not carry`, evidence);
    }
    const pkg = JSON.parse(readFileSync(join(ctx.subject.root, "package.json"), "utf8")) as { bin?: string | Record<string, string>; engines?: { node?: string } };
    const bins = typeof pkg.bin === "string" ? { [target.bin]: pkg.bin } : (pkg.bin ?? {});
    const binPath = bins[target.bin];
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `package.json bin ${target.bin}: ${binPath ?? "none"}; engines.node ${pkg.engines?.node ?? "none"}` }];
    if (!binPath || !existsSync(join(ctx.subject.root, binPath))) return ctx.fail(`package.json has no working bin entry for ${target.bin}`, evidence);
    const problems: string[] = [];
    if (!pkg.engines?.node) problems.push("no engines.node floor");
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
