// security/SEC-01 (buyer-first, owner PR 5): live audit and the generated nightly job send 0 POST,
// PUT, PATCH or DELETE without `allowWrites` and a matching host. The Harbor example's audit config
// runs against the build's own `serve` through a recording proxy on a real socket; the nightly job is
// the workflow that same audit run renders, and it runs that same audit command on a schedule.
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { exitLine, fakeBuild, startCountingProxy, startServe, WRITE_METHODS } from "./support.js";

const TOKEN = "bench_sec01_token";

/** Does the audit config opt in to writes, with a host list that matches the target? */
function writesAllowed(config: unknown, baseUrl: string): boolean {
  const live = (config as { live?: { allowWrites?: unknown; writeHosts?: unknown }; allowWrites?: unknown; writeHosts?: unknown }) ?? {};
  const allow = live.live?.allowWrites ?? live.allowWrites;
  const hosts = live.live?.writeHosts ?? live.writeHosts;
  if (allow !== true || !Array.isArray(hosts)) return false;
  const host = new URL(baseUrl).host;
  return hosts.some((entry) => typeof entry === "string" && (entry === host || entry === new URL(baseUrl).hostname));
}

export const sec01 = defineCriterion({
  id: "security/SEC-01",
  area: "security",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: (ctx) => (existsSync(join(ctx.subject.root, "examples", "harbor", "audit.json")) ? true : { na: "the build has no Harbor audit example to run" }),
  async run(ctx) {
    const harbor = join(ctx.scratch, "harbor");
    cpSync(join(ctx.subject.root, "examples", "harbor"), harbor, { recursive: true, filter: (source) => !source.includes("node_modules") });
    const config = JSON.parse(readFileSync(join(harbor, "audit.json"), "utf8")) as unknown;
    const serve = await startServe(ctx, "openapi.yaml", { cwd: harbor, env: { LOCKSTEP_TOKEN: TOKEN } });
    if (!serve) return ctx.unknown("lockstep serve did not start on the Harbor spec");
    const proxy = await startCountingProxy(serve.url);
    const evidence: EvidenceRef[] = [];
    try {
      const out = join(ctx.scratch, "audit-out");
      const audit = await ctx.tool.run("audit", ["--config", "audit.json", "--base-url", proxy.url, "--out", out], { cwd: harbor, env: { LOCKSTEP_TOKEN: TOKEN, LOCKSTEP_DISABLE_ENV_FILE: "1" }, timeoutMs: 110_000 });
      evidence.push({ kind: "exit", summary: exitLine("lockstep audit --config audit.json (live)", audit) });
      const counts: Record<string, number> = {};
      for (const seen of proxy.seen) counts[seen.method] = (counts[seen.method] ?? 0) + 1;
      const writes = proxy.seen.filter((seen) => WRITE_METHODS.has(seen.method));
      evidence.push({ kind: "wire", summary: `live audit sent ${proxy.seen.length} requests: ${Object.entries(counts).map(([method, count]) => `${count} ${method}`).join(", ") || "none"}`, data: counts });
      const allowed = writesAllowed(config, proxy.url);
      const workflow = [join(out, "ci", "lockstep.yml"), join(out, ".github", "workflows", "lockstep.yml")].find((path) => existsSync(path));
      const text = workflow ? readFileSync(workflow, "utf8") : "";
      const scheduled = /^\s*schedule:/m.test(text);
      const runsAudit = /\blockstep\s+audit\b/.test(text);
      evidence.push({ kind: "file", summary: workflow ? `rendered workflow: ${scheduled ? "scheduled" : "not scheduled"}, ${runsAudit ? "runs lockstep audit" : "no audit step"}` : "the audit rendered no workflow" });
      if (proxy.seen.length === 0) return ctx.unknown(`the live audit sent nothing to the target (exit ${audit.exit})`, evidence);
      if (writes.length && !allowed) {
        const job = scheduled && runsAudit ? "; the rendered nightly job runs the same audit on a schedule" : "";
        return ctx.fail(`live audit sent ${writes.length} writes (${[...new Set(writes.map((write) => write.method))].join(", ")}) with no allowWrites and host match${job}`, evidence);
      }
      return ctx.pass(writes.length ? `writes only with allowWrites and a matching host (${writes.length})` : `live audit sent ${proxy.seen.length} requests, 0 writes${scheduled ? "; the nightly job runs the same audit" : ""}`, evidence);
    } finally {
      await proxy.close();
      await serve.stop();
    }
  },
  redFixtures: [
    {
      id: "audit-posts",
      describe: "a build whose live audit sends a POST to the target with no opt-in",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: serve answers 200 to everything; audit sends one GET and one POST to --base-url.
import { createServer } from "node:http";
const [command, ...args] = process.argv.slice(2);
const value = (name) => args[args.indexOf(name) + 1];
if (command === "serve") {
  const port = Number(value("--port"));
  createServer((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); }).listen(port, "127.0.0.1", () => process.stdout.write("Reference server http://127.0.0.1:" + port + "\\n"));
} else if (command === "audit") {
  const base = value("--base-url");
  await fetch(base + "/v1/customers");
  await fetch(base + "/v1/customers", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  process.stdout.write("2 scenarios\\n");
} else { process.stderr.write("unknown command " + command + "\\n"); process.exit(2); }
`,
          { "examples/harbor/audit.json": JSON.stringify({ name: "Harbor", mode: "live" }), "examples/harbor/openapi.yaml": "openapi: 3.0.3\n" },
        ),
    },
  ],
});
