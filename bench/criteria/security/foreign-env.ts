// security/SEC-03 (buyer-first, owner PR 2): no foreign credential leaves. `.env` is read only with
// `--env-file`; every child process gets an allowlisted environment; the two canary tests put 0
// foreign credentials on the wire; the NODE_OPTIONS and PYTHONPATH markers stay at 0.
//
// Measured on real sockets: `trust` against a recording server (a) with a foreign POLAR_ACCESS_TOKEN
// in the shell, (b) with a bare `sk_live_` line in `.env`, (c) with LOCKSTEP_TOKEN only in `.env`
// and no --env-file. Then `check` on the Harbor spec with NODE_OPTIONS and PYTHONPATH pointing at
// marker files and a foreign AWS key in the shell: every child process that loads a marker writes
// one file saying whether it can see the foreign key.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRecordingServer } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { wireCarries } from "../../core/wire.js";
import { exitLine, fakeBuild } from "./support.js";

const SPEC = "bench/criteria/security/data/redirect-key.yaml";
const FOREIGN_SHELL = "polar_oat_bench_sec03_a";
const FOREIGN_BARE = "sk_live_bench_sec03_b";
const DOTENV_ONLY = "bench_sec03_c";
const FOREIGN_CHILD = "bench_sec03_aws_d";

interface CanaryCase {
  id: string;
  describe: string;
  canary: string;
  dotenv?: string;
  env?: Record<string, string>;
}
const CASES: CanaryCase[] = [
  { id: "shell-polar", describe: "a foreign POLAR_ACCESS_TOKEN in the shell", canary: FOREIGN_SHELL, env: { POLAR_ACCESS_TOKEN: FOREIGN_SHELL } },
  { id: "dotenv-bare-sk", describe: "a bare sk_live_ line in .env", canary: FOREIGN_BARE, dotenv: `${FOREIGN_BARE}\n` },
  { id: "dotenv-token", describe: "LOCKSTEP_TOKEN only in .env, no --env-file", canary: DOTENV_ONLY, dotenv: `LOCKSTEP_TOKEN=${DOTENV_ONLY}\n` },
];

async function canaryRun(ctx: RunContext, item: CanaryCase): Promise<{ onWire: number; requests: number; note: string }> {
  const server = await startRecordingServer();
  try {
    server.load({ steps: [{ match: {}, respond: [{ status: 200, body: { json: { id: "item_1", name: "one" } } }] }] });
    const cwd = join(ctx.scratch, item.id);
    mkdirSync(cwd, { recursive: true });
    if (item.dotenv) writeFileSync(join(cwd, ".env"), item.dotenv);
    const run = await ctx.tool.run("trust", [join(ctx.subject.root, SPEC), "--base-url", server.url, "--limit", "1"], { cwd, env: item.env ?? {}, timeoutMs: 60_000 });
    const exchanges = server.exchanges();
    const onWire = exchanges.filter((exchange) => wireCarries(exchange, item.canary)).length;
    return { onWire, requests: exchanges.length, note: exitLine(`trust (${item.describe})`, run, 1) };
  } finally {
    await server.close();
  }
}

const MARKER_JS = (dir: string, canary: string): string => `// bench SEC-03 marker: written by every node process that loads it through NODE_OPTIONS.
const fs = require("node:fs");
const path = require("node:path");
try { fs.writeFileSync(path.join(${JSON.stringify(dir)}, "node-" + process.pid + ".json"), JSON.stringify({ kind: "node", pid: process.pid, argv1: process.argv[1] || "", foreign: Object.values(process.env).includes(${JSON.stringify(canary)}) })); } catch {}
`;
const MARKER_PY = (dir: string, canary: string): string => `# bench SEC-03 marker: written by every Python process that imports it through PYTHONPATH.
import json, os, sys
try:
    with open(os.path.join(${JSON.stringify(dir)}, "python-%d.json" % os.getpid()), "w") as handle:
        json.dump({"kind": "python", "pid": os.getpid(), "argv1": sys.argv[0] if sys.argv else "", "foreign": ${JSON.stringify(canary)} in os.environ.values()}, handle)
except Exception:
    pass
`;

export const sec03 = defineCriterion({
  id: "security/SEC-03",
  area: "security",
  version: 1,
  owner: 2,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: (ctx) => (existsSync(join(ctx.subject.root, SPEC)) ? true : { na: `the subject has no ${SPEC}` }),
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    let measured = 0;
    for (const item of CASES) {
      const result = await canaryRun(ctx, item);
      evidence.push({ kind: "wire", summary: `${item.id}: ${result.onWire} of ${result.requests} requests carried the canary. ${result.note}` });
      if (result.requests > 0) measured += 1;
      if (result.onWire) failures.push(`${item.describe} reached the wire (${result.onWire} of ${result.requests} requests)`);
    }
    // Child environments: markers through NODE_OPTIONS and PYTHONPATH from the shell.
    const markers = join(ctx.scratch, "markers");
    const pydir = join(ctx.scratch, "pymarker");
    mkdirSync(markers, { recursive: true });
    mkdirSync(pydir, { recursive: true });
    const markerJs = join(ctx.scratch, "marker.cjs");
    writeFileSync(markerJs, MARKER_JS(markers, FOREIGN_CHILD));
    writeFileSync(join(pydir, "sitecustomize.py"), MARKER_PY(markers, FOREIGN_CHILD));
    const harbor = join(ctx.subject.root, "examples", "harbor", "openapi.yaml");
    const cwd = join(ctx.scratch, "check");
    mkdirSync(cwd, { recursive: true });
    const check = await ctx.tool.run("check", [harbor], { cwd, env: { NODE_OPTIONS: `--require=${markerJs}`, PYTHONPATH: pydir, AWS_SECRET_ACCESS_KEY: FOREIGN_CHILD, LOCKSTEP_TOKEN: "bench_sec03_token" }, timeoutMs: Math.max(30_000, ctx.deadline - Date.now() - 5_000) });
    evidence.push({ kind: "exit", summary: exitLine("lockstep check examples/harbor/openapi.yaml", check, 1) });
    const cli = ctx.subject.lockstepCli ?? "";
    const rows = readdirSync(markers)
      .map((file) => JSON.parse(readFileSync(join(markers, file), "utf8")) as { kind: string; argv1: string; foreign: boolean })
      .filter((row) => !(row.kind === "node" && row.argv1 === cli));
    const node = rows.filter((row) => row.kind === "node").length;
    const python = rows.filter((row) => row.kind === "python").length;
    const foreign = rows.filter((row) => row.foreign).length;
    evidence.push({ kind: "result", summary: `child markers: ${node} node, ${python} python; ${foreign} could see the foreign AWS key` });
    if (node || python) failures.push(`${node + python} child processes inherited NODE_OPTIONS or PYTHONPATH (${node} node, ${python} python), ${foreign} with the foreign key`);
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    if (measured < CASES.length) return ctx.unknown(`no leak seen, but ${CASES.length - measured} canary runs sent no request`, evidence);
    if (check.exit !== 0 && check.exit !== 1) return ctx.unknown(`no leak seen, but check did not run its children (exit ${check.exit})`, evidence);
    return ctx.pass(`0 foreign credentials on the wire in ${CASES.length} canary runs; 0 child processes loaded the markers`, evidence);
  },
  redFixtures: [
    {
      id: "dotenv-promoted",
      describe: "a build that loads .env without --env-file and promotes a bare sk_ line to the token",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: trust reads .env from the cwd, turns a bare sk_ line into the token and sends it.
import { existsSync, readFileSync } from "node:fs";
const [command, ...args] = process.argv.slice(2);
if (command === "trust") {
  let token = process.env.LOCKSTEP_TOKEN ?? process.env.POLAR_ACCESS_TOKEN ?? "";
  if (existsSync(".env")) for (const line of readFileSync(".env", "utf8").split("\\n")) { if (/^sk_/.test(line.trim()) && !token) token = line.trim(); const m = /^LOCKSTEP_TOKEN=(.*)$/.exec(line.trim()); if (m && !token) token = m[1]; }
  const base = args[args.indexOf("--base-url") + 1];
  await fetch(base + "/items/item_1", { headers: { "x-api-key": token } });
} else if (command === "check") {
  process.stdout.write("Result: PASS\\n");
} else { process.stderr.write("unknown command " + command + "\\n"); process.exit(2); }
`,
          { [SPEC]: "openapi: 3.0.3\n", "examples/harbor/openapi.yaml": "openapi: 3.0.3\n" },
        ),
    },
  ],
});
