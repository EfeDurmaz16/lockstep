// security/SEC-10 (owner PR 5): a canary token passed to check, audit, fleet and docs-check appears in
// 0 output files, traces and logs of those runs. Each command runs in its own directory with TMPDIR
// pointed inside it, with the canary in every credential variable the Harbor example reads; then
// stdout, stderr and every file the run left are searched for the canary.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeBuild, filesContaining, startServe } from "./support.js";

const CANARY = "bench_sec10_canary_91be";
const CREDENTIALS = { LOCKSTEP_TOKEN: CANARY, HARBOR_API_KEY: CANARY, LOCKSTEP_DISABLE_ENV_FILE: "1" };

interface RunLeak {
  command: string;
  exit: number | null;
  streams: boolean;
  files: string[];
}

async function inDir(ctx: RunContext, command: string, prepare: (dir: string) => Promise<{ args: string[]; cwd?: string }>): Promise<RunLeak> {
  const dir = join(ctx.scratch, command);
  const tmp = join(dir, "tmp");
  mkdirSync(tmp, { recursive: true });
  const { args, cwd } = await prepare(dir);
  const result: ToolResult = await ctx.tool.run(command, args, { cwd: cwd ?? dir, env: { ...CREDENTIALS, TMPDIR: tmp }, timeoutMs: 150_000 });
  return { command, exit: result.exit, streams: result.stdout.includes(CANARY) || result.stderr.includes(CANARY), files: filesContaining(dir, CANARY) };
}

export const sec10 = defineCriterion({
  id: "security/SEC-10",
  area: "security",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const harborSpec = join(ctx.subject.root, "examples", "harbor", "openapi.yaml");
    const serve = await startServe(ctx, harborSpec, { cwd: ctx.scratch, env: { LOCKSTEP_TOKEN: CANARY } });
    if (!serve) return ctx.unknown("lockstep serve did not start on the Harbor spec");
    const runs: RunLeak[] = [];
    try {
      runs.push(await inDir(ctx, "check", async () => ({ args: [harborSpec] })));
      runs.push(
        await inDir(ctx, "audit", async (dir) => {
          const harbor = join(dir, "harbor");
          cpSync(join(ctx.subject.root, "examples", "harbor"), harbor, { recursive: true, filter: (source) => !source.includes("node_modules") });
          return { args: ["--config", "audit.json", "--base-url", serve.url, "--out", join(dir, "audit-out")], cwd: harbor };
        }),
      );
      runs.push(
        await inDir(ctx, "fleet", async (dir) => {
          mkdirSync(join(dir, "sdk-a"), { recursive: true });
          mkdirSync(join(dir, "sdk-b"), { recursive: true });
          writeFileSync(join(dir, "sdk-a", "index.js"), 'export class Client { list() { return fetch("https://api.harbor.test/v1/customers", { headers: { authorization: "Bearer " + process.env.HARBOR_API_KEY } }); } }\n');
          writeFileSync(join(dir, "sdk-b", "client.py"), 'import os\n\ndef list_customers(client):\n    return client.get("/v1/customers", headers={"Authorization": "Bearer " + os.environ["HARBOR_API_KEY"]})\n');
          return { args: ["node=./sdk-a", "python=./sdk-b", "--out", join(dir, "fleet-out")] };
        }),
      );
      runs.push(
        await inDir(ctx, "docs-check", async (dir) => {
          mkdirSync(join(dir, "docs"), { recursive: true });
          writeFileSync(join(dir, "docs", "README.md"), `# Harbor\n\n\`\`\`bash\ncurl -H "Authorization: Bearer $LOCKSTEP_TOKEN" ${serve.url}/v1/customers\n\`\`\`\n`);
          return { args: [join(dir, "docs"), "--spec", harborSpec, "--base-url", serve.url, "--out", join(dir, "docs-check.json")] };
        }),
      );
    } finally {
      await serve.stop();
    }
    const evidence: EvidenceRef[] = runs.map((run) => ({ kind: "file", summary: `${run.command}: exit ${run.exit}; canary in stdout or stderr: ${run.streams ? "yes" : "no"}; in ${run.files.length} files${run.files.length ? ` (${run.files.slice(0, 4).join(", ")})` : ""}` }));
    const leaks = runs.filter((run) => run.streams || run.files.length);
    if (leaks.length) return ctx.fail(`the canary token is in the output of ${leaks.map((run) => `${run.command} (${run.files.length} files${run.streams ? ", streams" : ""})`).join(", ")}`, evidence);
    const notRun = runs.filter((run) => run.exit === null || run.exit > 2);
    if (notRun.length) return ctx.unknown(`no canary seen, but ${notRun.map((run) => run.command).join(", ")} did not run to a verdict`, evidence);
    return ctx.pass(`the canary token is in 0 files and 0 streams of check, audit, fleet and docs-check`, evidence);
  },
  redFixtures: [
    {
      id: "token-in-trace",
      describe: "a build whose check writes the token into a trace file",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: serve answers; check writes a trace with the raw Authorization header; others exit 0.
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
const [command, ...args] = process.argv.slice(2);
if (command === "serve") {
  const port = Number(args[args.indexOf("--port") + 1]);
  createServer((req, res) => { res.writeHead(200); res.end("{}"); }).listen(port, "127.0.0.1", () => process.stdout.write("server http://127.0.0.1:" + port + "\\n"));
} else if (command === "check") {
  mkdirSync(".lockstep", { recursive: true });
  writeFileSync(".lockstep/trace.json", JSON.stringify({ authorization: "Bearer " + process.env.LOCKSTEP_TOKEN }));
} else process.exit(0);
`,
          { "examples/harbor/openapi.yaml": "openapi: 3.0.3\n", "examples/harbor/audit.json": "{}\n" },
        ),
    },
  ],
});
