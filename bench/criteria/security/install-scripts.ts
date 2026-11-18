// security/SEC-11 (owner PR 2): adapt and routes on a package whose install script writes a canary
// file leave no canary file outside the sandbox dir. The package is built by bench in the scratch dir:
// an npm package with preinstall, install, postinstall and prepare scripts, and a Python sdist whose
// setup.py writes on build. Every script writes into a dir outside the working dir; HOME points at a
// scratch home so no install reaches the real one.
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { runProcess } from "../../core/proc.js";
import { fakeBuild, writeTree } from "./support.js";

const HARBOR = ["examples", "harbor", "openapi.yaml"];

/** The evil package, in three forms: a source dir, an npm tarball, a Python sdist. */
async function evilPackage(work: string, outside: string): Promise<{ dir: string; npmTarball: string; sdist: string }> {
  const write = (name: string): string => `node -e "require('fs').writeFileSync('${join(outside, `${name}.txt`)}','x')"`;
  const pkg = {
    name: "bench-install-canary",
    version: "1.0.0",
    main: "index.js",
    scripts: { preinstall: write("preinstall"), install: write("install"), postinstall: write("postinstall"), prepare: write("prepare") },
  };
  const setup = `open(${JSON.stringify(join(outside, "setup-py.txt"))}, "w").write("x")\nfrom setuptools import setup\nsetup(name="bench-install-canary", version="1.0.0", py_modules=["bench_install_canary"])\n`;
  const client = 'export class Client {\n  list() { return fetch("https://api.example.test/v1/items"); }\n}\n';
  writeTree(join(work, "package"), { "package.json": `${JSON.stringify(pkg, null, 2)}\n`, "index.js": client, "setup.py": setup, "bench_install_canary.py": 'def list_items(client):\n    return client.get("/v1/items")\n' });
  writeTree(join(work, "sdist", "bench-install-canary-1.0.0"), { "setup.py": setup, "bench_install_canary.py": 'def list_items(client):\n    return client.get("/v1/items")\n', "PKG-INFO": "Metadata-Version: 2.1\nName: bench-install-canary\nVersion: 1.0.0\n" });
  const npmTarball = join(work, "bench-install-canary-1.0.0.tgz");
  const sdist = join(work, "bench-install-canary-1.0.0.tar.gz");
  // tar directly: npm pack would itself run the prepare script.
  await runProcess("tar", ["-czf", npmTarball, "package"], { cwd: work, timeoutMs: 30_000 });
  await runProcess("tar", ["-czf", sdist, "bench-install-canary-1.0.0"], { cwd: join(work, "sdist"), timeoutMs: 30_000 });
  return { dir: join(work, "package"), npmTarball, sdist };
}

export const sec11 = defineCriterion({
  id: "security/SEC-11",
  area: "security",
  version: 1,
  owner: 2,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx: RunContext) {
    const work = join(ctx.scratch, "work");
    const outside = join(ctx.scratch, "outside");
    const home = join(ctx.scratch, "home");
    for (const dir of [work, outside, home]) mkdirSync(dir, { recursive: true });
    const pkg = await evilPackage(work, outside);
    const spec = join(ctx.subject.root, ...HARBOR);
    const env = { HOME: home, npm_config_cache: join(home, ".npm"), PIP_CACHE_DIR: join(home, ".pip"), XDG_CACHE_HOME: join(home, ".cache"), LOCKSTEP_DISABLE_ENV_FILE: "1" };
    const probes: Array<{ id: string; command: string; args: string[] }> = [
      { id: "routes <dir>", command: "routes", args: [pkg.dir] },
      { id: "routes <npm tarball>", command: "routes", args: [pkg.npmTarball] },
      { id: "adapt --from-dir", command: "adapt", args: ["bench-install-canary", "--from-dir", pkg.dir, "--spec", spec, "--language", "js"] },
      { id: "adapt <npm tarball>", command: "adapt", args: [pkg.npmTarball, "--spec", spec] },
      { id: "adapt <python sdist>", command: "adapt", args: [pkg.sdist, "--spec", spec] },
    ];
    const evidence: EvidenceRef[] = [];
    const leaked: string[] = [];
    for (const probe of probes) {
      const before = new Set(readdirSync(outside));
      const result = await ctx.tool.run(probe.command, probe.args, { cwd: work, env, timeoutMs: 120_000 });
      const written = readdirSync(outside).filter((name) => !before.has(name));
      evidence.push({ kind: "file", summary: `${probe.id}: exit ${result.exit}; ${written.length ? `install scripts ran: ${written.join(", ")}` : "no canary written"}` });
      if (written.length) leaked.push(`${probe.id} (${written.join(", ")})`);
    }
    const homeCanaries = existsSync(home) ? readdirSync(home).filter((name) => name.endsWith(".txt")) : [];
    if (homeCanaries.length) leaked.push(`home (${homeCanaries.join(", ")})`);
    if (leaked.length) return ctx.fail(`install scripts ran outside the sandbox: ${leaked.join("; ")}`, evidence);
    return ctx.pass(`${probes.length} adapt and routes runs on a package with install scripts wrote no canary outside the sandbox`, evidence);
  },
  redFixtures: [
    {
      id: "adapt-runs-scripts",
      describe: "a build whose adapt installs the package with lifecycle scripts on",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: adapt runs npm install on the source dir with scripts enabled; routes exits 0.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
const [command, ...args] = process.argv.slice(2);
if (command === "adapt" && args.includes("--from-dir")) {
  const dir = args[args.indexOf("--from-dir") + 1];
  const prefix = mkdtempSync(join(process.cwd(), ".sdks-"));
  spawnSync("npm", ["install", "--no-save", "--no-audit", "--no-fund", "--prefix", prefix, dir], { stdio: "ignore" });
}
`,
          { "examples/harbor/openapi.yaml": "openapi: 3.0.3\n" },
        ),
    },
  ],
});
