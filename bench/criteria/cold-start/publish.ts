// cold-start CS-04 (buyer-first, owner PR 8): `publish --npm --pypi --initial-release` as a dry run on
// the Resend kit exits 0 when the prerequisites are installed. CS-05 (owner PR 8): with a prerequisite
// missing, publish prints one line that names the tool and the install command, and exits 2.
import { chmodSync, cpSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { pythonReleaseToolchain } from "../../core/toolchain.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "../architecture/support.js";
import { exitLine, fakeBuild, proc } from "../security/support.js";

const PUBLISH_ARGS = ["--npm", "--pypi", "--initial-release"];
const REFUSED = /publish refused/i;

/** A private copy of a kit of this build (publish may write next to it); the subject itself when it is a kit. */
async function kitCopy(ctx: RunContext, specId: string): Promise<string> {
  if (ctx.subject.kind === "fixture") return join(ctx.subject.root, "kit");
  const source = ctx.subject.kind === "kit" ? ctx.subject : await ctx.kit(specId);
  const dir = join(ctx.scratch, `kit-${specId}`);
  cpSync(source.root, dir, { recursive: true, filter: (path) => !path.includes("node_modules") });
  return dir;
}

export const cs04 = defineCriterion({
  id: "cold-start/CS-04",
  area: "cold-start",
  // v2: when python3 on PATH lacks the prerequisites, bench provisions them (bench/core/toolchain.ts)
  // instead of returning unknown; the row is defined "when the prerequisites are installed".
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const tools = await proc(ctx, "python-tools", "python3", ["-c", "import build, twine, venv"], { timeoutMs: 30_000 });
    evidence.push({ kind: "exit", summary: `python3 -c "import build, twine, venv": exit ${tools.exit}` });
    let env: Record<string, string> = {};
    if (tools.exit !== 0) {
      // The row is about the dry run with the prerequisites installed: bench installs them for itself.
      const chain = ctx.subject.kind === "fixture" ? { missing: "a fixture subject replays its tools" } : await pythonReleaseToolchain(ctx.cacheDir);
      if ("missing" in chain) return ctx.unknown(`the publish prerequisites (python3 with build and twine) are not installed here and bench could not provision them (${chain.missing}), so the dry run cannot be judged`, evidence);
      env = { PATH: chain.path() };
      evidence.push({ kind: "exit", summary: `prerequisites provisioned by bench: ${chain.describe}` });
    }
    const kit = await kitCopy(ctx, "resend");
    const run = await ctx.tool.run("publish", [kit, ...PUBLISH_ARGS], { cwd: ctx.scratch, env, timeoutMs: Math.max(60_000, ctx.deadline - Date.now() - 5_000) });
    const text = `${run.stdout}\n${run.stderr}`;
    evidence.push({ kind: "exit", summary: exitLine(`lockstep publish <resend kit> ${PUBLISH_ARGS.join(" ")} (dry run)`, run, 3) });
    if (REFUSED.test(text) && /found nothing/.test(text)) return ctx.unknown("publish says a prerequisite is missing, so the dry run itself did not run", evidence);
    if (run.exit === 0) return ctx.pass("the publish dry run exits 0 on the Resend kit", evidence);
    const failed = text.split("\n").find((line) => /FAILED|error/i.test(line))?.trim();
    return ctx.fail(`the publish dry run exits ${run.exit} on the Resend kit${failed ? `: ${failed.slice(0, 160)}` : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "publish-proof-fails",
      describe: "the prerequisites are installed and the publish proof fails on the kit",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "kit/package.json": "{}\n",
          "proc/python-tools.json": JSON.stringify({ exit: 0 }),
          "tool/publish.json": JSON.stringify({ exit: 1, stdout: "FAILED release.artifact-manifest ENOENT: no such file or directory, lstat 'kit/ir.json'\n" }),
        }),
    },
  ],
});

/** A bin dir with node, npm and git but no python3, and one where python3 lacks build and twine. */
function prerequisiteBins(scratch: string): Array<{ id: string; describe: string; bin: string }> {
  const nodeDir = dirname(process.execPath);
  const make = (id: string, withPython: boolean): string => {
    const bin = join(scratch, `bin-${id}`);
    mkdirSync(bin, { recursive: true });
    for (const name of ["node", "npm", "npx"]) if (existsSync(join(nodeDir, name)) && !existsSync(join(bin, name))) symlinkSync(join(nodeDir, name), join(bin, name));
    for (const name of ["git", "tar", "sh", "uname"]) for (const dir of ["/usr/bin", "/bin"]) if (existsSync(join(dir, name)) && !existsSync(join(bin, name))) symlinkSync(join(dir, name), join(bin, name));
    if (withPython) {
      const real = ["/usr/bin/python3", "/usr/local/bin/python3", "/opt/homebrew/bin/python3"].find((path) => existsSync(path));
      if (real) {
        // python3 that runs, but has no build and no twine module.
        const shim = join(bin, "python3");
        writeFileSync(shim, `#!/bin/sh\nfor arg in "$@"; do case "$arg" in *build*|*twine*) echo "No module named build" >&2; exit 1;; esac; done\nexec ${real} "$@"\n`);
        chmodSync(shim, 0o755);
      }
    }
    return bin;
  };
  return [
    { id: "no-python", describe: "no python3 on PATH", bin: make("no-python", false) },
    { id: "no-build", describe: "python3 without build and twine", bin: make("no-build", true) },
  ];
}

const INSTALL_COMMAND = /\b(pip3?|python3? -m pip|uv pip|pipx|brew|apt(-get)?|dnf|winget|choco)\s+install\b/;

export const cs05 = defineCriterion({
  id: "cold-start/CS-05",
  area: "cold-start",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    let kit: string;
    try {
      kit = await kitCopy(ctx, "harbor");
    } catch (error) {
      // A build that cannot generate still has a publish to probe; give it an empty kit dir.
      kit = join(ctx.scratch, "kit-empty");
      mkdirSync(kit, { recursive: true });
      void error;
    }
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    for (const setup of prerequisiteBins(ctx.scratch)) {
      const run = await ctx.tool.run("publish", [kit, ...PUBLISH_ARGS], { cwd: ctx.scratch, env: { PATH: setup.bin }, timeoutMs: 120_000 });
      const lines = `${run.stdout}\n${run.stderr}`.split("\n").map((line) => line.trim()).filter(Boolean);
      const named = lines.filter((line) => /python|build|twine/i.test(line) && INSTALL_COMMAND.test(line));
      evidence.push({ kind: "exit", summary: `${setup.describe}: exit ${run.exit}; ${named.length ? `"${named[0]!.slice(0, 120)}"` : `no line names the tool and an install command (${lines.slice(-2).join(" / ").slice(0, 140)})`}` });
      if (named.length === 0) failures.push(`${setup.describe}: no line names the tool and its install command`);
      if (run.exit !== 2) failures.push(`${setup.describe}: exit ${run.exit}, not 2`);
    }
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    return ctx.pass("with python3 or its build modules missing, publish names the tool and its install command and exits 2", evidence);
  },
  redFixtures: [
    {
      id: "vague-exit-1",
      describe: "a build whose publish says only 'prerequisite missing' and exits 1",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: publish refuses without naming anything; generate makes an empty kit.
const [command] = process.argv.slice(2);
if (command === "publish") { process.stderr.write("publish refused: a prerequisite is missing\\n"); process.exit(1); }
process.stderr.write("unknown command " + command + "\\n"); process.exit(2);
`,
        ),
    },
  ],
});
