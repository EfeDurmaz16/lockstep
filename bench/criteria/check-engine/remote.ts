// check-engine rows judged against a live base URL: CE-06 read-only by default and right on a
// correct and a broken independent server, CE-07 sandbox writes. The live API is the independent
// Harbor script on the kernel's recording server, so every request check sends is counted.
import { header, type Exchange, type RecordingServer, type Script } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { harborApiScript, HARBOR_TOKEN, methodCounts, READ_METHODS } from "./harbor-api.js";
import { absent, canned, cannedTree, exitLine, harborSpec, runOnce, SYSTEM } from "./support.js";

export interface RemoteRun {
  form: "--base-url" | "--against";
  result: ToolResult;
  exchanges: Exchange[];
}

/**
 * check <spec> against a live URL, in the two forms the CLI has had: --base-url (the full check on a
 * target) and --against (the GET-only oracle mode). The server is reset and loaded before each run.
 */
export async function remoteChecks(ctx: RunContext, server: RecordingServer, script: Script, extra: string[] = []): Promise<RemoteRun[]> {
  const runs: RemoteRun[] = [];
  for (const form of ["--base-url", "--against"] as const) {
    server.reset();
    server.load(script);
    const args = [harborSpec(ctx), form, server.url, ...(form === "--against" ? ["--token", HARBOR_TOKEN] : []), ...extra];
    const result = await runOnce(ctx, "check", args, { fresh: true, timeoutMs: 300_000, env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } });
    runs.push({ form, result, exchanges: server.exchanges() });
  }
  return runs;
}

/** The run that reached the server, preferring the full check (--base-url). */
export function liveRun(runs: readonly RemoteRun[]): RemoteRun | undefined {
  return runs.find((run) => run.exchanges.length > 0);
}

function writesOf(exchanges: readonly Exchange[]): string[] {
  return exchanges.filter((exchange) => !READ_METHODS.has(exchange.request.method)).map((exchange) => `${exchange.request.method} ${exchange.request.path}`);
}

export const ce06 = defineCriterion({
  id: "check-engine/CE-06",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const server = await ctx.server();
    const evidence: EvidenceRef[] = [];
    const correct = await remoteChecks(ctx, server, harborApiScript());
    const removed = await remoteChecks(ctx, server, harborApiScript({ removeRoutes: ["GET /v1/orders/{id}/items"] }));
    const writes: string[] = [];
    for (const [label, runs] of [["correct server", correct], ["server without GET /v1/orders/{id}/items", removed]] as const) {
      for (const run of runs) {
        const sent = methodCounts(run.exchanges.map((exchange) => exchange.request.method));
        writes.push(...writesOf(run.exchanges));
        evidence.push(exitLine(`check ${run.form} (${label}), sent ${JSON.stringify(sent)}`, run.result));
      }
    }
    const problems: string[] = [];
    if (writes.length) problems.push(`check sent ${writes.length} request(s) other than GET and HEAD with no write policy (${[...new Set(writes)].slice(0, 3).join(", ")})`);
    const live = liveRun(correct);
    const liveBroken = removed.find((run) => run.form === live?.form);
    if (!live) problems.push("no form of check sent a request to the base URL (--base-url is ignored and --against is refused)");
    else {
      if (live.result.exit !== 0) problems.push(`a correct independent Harbor server gives exit ${live.result.exit} with check ${live.form}`);
      if (liveBroken && liveBroken.result.exit !== 1) problems.push(`the same server with GET /v1/orders/{id}/items removed gives exit ${liveBroken.result.exit} with check ${live.form}`);
    }
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass(`check ${live!.form} is read-only, exits 0 on a correct server and 1 when a route is removed`, evidence);
  },
  redFixtures: [
    {
      id: "inconclusive-on-correct-server",
      describe: "check against a correct server reads INCONCLUSIVE and exits 1, and a removed route still passes",
      build: (fx) => cannedTree(fx, "tree", { "tool/check.json": canned(1, "Result: INCONCLUSIVE\n2 declared collection reads produced no reference comparison\n") }),
    },
  ],
});

/** The write-policy flag the criteria expect: writes only to the named host. */
export const WRITE_FLAG = "--allow-writes";

export const ce07 = defineCriterion({
  id: "check-engine/CE-07",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const server = await ctx.server();
    const host = "127.0.0.1";
    server.reset();
    server.load(harborApiScript());
    const allowed = await runOnce(ctx, "check", [harborSpec(ctx), "--base-url", server.url, WRITE_FLAG, host, "--json"], { fresh: true, timeoutMs: 300_000, env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } });
    const exchanges = server.exchanges();
    const evidence: EvidenceRef[] = [exitLine(`check --base-url ${WRITE_FLAG} ${host}`, allowed)];
    if (absent(allowed)) return ctx.fail(`check has no write policy for a live target (${WRITE_FLAG} <host> is refused), so a sandbox scenario cannot run (capability absent)`, evidence);
    const creates = exchanges.filter((exchange) => exchange.request.method === "POST" && exchange.request.path === "/v1/customers");
    if (creates.length === 0) return ctx.fail(`with writes allowed, check created nothing on the base URL (${exchanges.length} requests, exit ${allowed.exit})`, evidence);
    // One create per subject: subjects tell themselves apart by user agent.
    const byAgent = new Map<string, number>();
    for (const exchange of creates) byAgent.set(header(exchange.request, "user-agent") ?? "?", (byAgent.get(header(exchange.request, "user-agent") ?? "?") ?? 0) + 1);
    const twice = [...byAgent].filter(([, count]) => count > 1);
    const readBack = [...byAgent.keys()].filter((agent) => exchanges.some((exchange) => exchange.request.method === "GET" && exchange.request.path === "/v1/customers/cus_101" && header(exchange.request, "user-agent") === agent));
    evidence.push({ kind: "wire", summary: `${creates.length} POST /v1/customers from ${byAgent.size} subject(s); ${readBack.length} read back the record they created` });
    server.reset();
    server.load(harborApiScript({ requireOnCreate: "tax_id" }));
    const stricter = await runOnce(ctx, "check", [harborSpec(ctx), "--base-url", server.url, WRITE_FLAG, host, "--json"], { fresh: true, timeoutMs: 300_000, env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } });
    evidence.push(exitLine("same, against a server that now requires tax_id on create", stricter));
    const problems: string[] = [];
    if (twice.length) problems.push(`${twice.length} subject(s) created more than one customer for one scenario`);
    if (readBack.length < byAgent.size) problems.push(`${byAgent.size - readBack.length} subject(s) did not read back the record they created`);
    if (stricter.exit !== 1) problems.push(`a server that now requires a new field gives exit ${stricter.exit}`);
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass("with writes allowed: one create per subject, each read back, and a new required field fails the run", evidence);
  },
  redFixtures: [
    {
      id: "no-write-policy",
      describe: "check refuses --allow-writes as an unknown flag",
      build: (fx) => cannedTree(fx, "tree", { "tool/check.json": canned(2, "", `unknown flag ${WRITE_FLAG}\n`) }),
    },
  ],
});
