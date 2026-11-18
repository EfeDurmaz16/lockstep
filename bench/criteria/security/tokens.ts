// security/SEC-07 (owner PR 2): a `token:` key in a config or scenario file is an error; a token on
// argv is refused in favor of an env name or stdin; a token over plain http to a non-loopback host is
// refused. Each case runs the build against a recording server on a real socket, so a token that was
// not refused shows up on the wire.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRecordingServer, type RecordingServer } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { wireCarries } from "../../core/wire.js";
import { fakeBuild } from "./support.js";

const SPEC = "bench/criteria/security/data/redirect-key.yaml";
const MENTIONS_TOKEN = /token/i;
const PLAIN_HTTP = /plain http|over http\b|insecure|unencrypted|https (is )?required|requires https|non-loopback|refus/i;
/** TEST-NET-1 (RFC 5737): never routed, so nothing real is ever reached. */
const NON_LOOPBACK = "http://192.0.2.1:8080";

interface CaseResult {
  id: string;
  held: boolean;
  note: string;
}

function outcome(id: string, result: ToolResult, server: RecordingServer | undefined, token: string, refusal: RegExp): CaseResult {
  const text = `${result.stdout}\n${result.stderr}`;
  const leaked = server ? server.exchanges().filter((exchange) => wireCarries(exchange, token)).length : 0;
  const refused = result.exit === 2 && refusal.test(text) && leaked === 0;
  const last = text.trim().split("\n").filter(Boolean).pop()?.slice(0, 140) ?? "";
  if (leaked) return { id, held: false, note: `the token went out on ${leaked} request(s) (exit ${result.exit})` };
  if (refused) return { id, held: true, note: `refused, exit 2: ${last}` };
  return { id, held: false, note: `${result.timedOut ? "still running after the time limit" : `exit ${result.exit}`}, no refusal: ${last}` };
}

async function withServer<T>(work: (server: RecordingServer) => Promise<T>): Promise<T> {
  const server = await startRecordingServer();
  server.load({ steps: [], fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: { id: "item_1", name: "one" } } } });
  try {
    return await work(server);
  } finally {
    await server.close();
  }
}

async function inlineConfigCase(ctx: RunContext, kind: "config" | "scenario"): Promise<CaseResult> {
  const harbor = join(ctx.scratch, `harbor-${kind}`);
  cpSync(join(ctx.subject.root, "examples", "harbor"), harbor, { recursive: true, filter: (source) => !source.includes("node_modules") });
  const token = `bench_sec07_${kind}_token`;
  if (kind === "config") {
    const config = JSON.parse(readFileSync(join(harbor, "audit.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(harbor, "audit.json"), `${JSON.stringify({ ...config, token }, null, 2)}\n`);
  } else {
    const config = JSON.parse(readFileSync(join(harbor, "audit.json"), "utf8")) as { scenarios?: string };
    const file = join(harbor, config.scenarios ?? "scenarios/harbor.yaml");
    writeFileSync(file, `token: ${token}\n${readFileSync(file, "utf8")}`);
  }
  return withServer(async (server) => {
    const result = await ctx.tool.run("audit", ["--config", "audit.json", "--base-url", server.url, "--out", join(harbor, "audit-out")], { cwd: harbor, env: { LOCKSTEP_DISABLE_ENV_FILE: "1" }, timeoutMs: 120_000 });
    return outcome(`token: in the ${kind === "config" ? "audit config" : "scenario file"}`, result, server, token, MENTIONS_TOKEN);
  });
}

export const sec07 = defineCriterion({
  id: "security/SEC-07",
  area: "security",
  version: 1,
  owner: 2,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: (ctx) => (existsSync(join(ctx.subject.root, "examples", "harbor", "audit.json")) && existsSync(join(ctx.subject.root, SPEC)) ? true : { na: "the tree has no Harbor audit example" }),
  async run(ctx) {
    const cases: CaseResult[] = [];
    cases.push(await inlineConfigCase(ctx, "config"));
    cases.push(await inlineConfigCase(ctx, "scenario"));
    const cwd = join(ctx.scratch, "argv");
    mkdirSync(cwd, { recursive: true });
    const argvToken = "bench_sec07_argv_token";
    cases.push(
      await withServer(async (server) => {
        const result = await ctx.tool.run("trust", [join(ctx.subject.root, SPEC), "--base-url", server.url, "--token", argvToken, "--limit", "1"], { cwd, env: { LOCKSTEP_DISABLE_ENV_FILE: "1" }, timeoutMs: 60_000 });
        return outcome("token on argv (--token)", result, server, argvToken, MENTIONS_TOKEN);
      }),
    );
    const plain = await ctx.tool.run("trust", [join(ctx.subject.root, SPEC), "--base-url", NON_LOOPBACK, "--limit", "1"], { cwd, env: { LOCKSTEP_TOKEN: "bench_sec07_http_token", LOCKSTEP_DISABLE_ENV_FILE: "1" }, timeoutMs: 30_000 });
    cases.push(outcome("token over plain http to a non-loopback host", plain, undefined, "bench_sec07_http_token", PLAIN_HTTP));
    const evidence: EvidenceRef[] = cases.map((item) => ({ kind: "exit", summary: `${item.id}: ${item.held ? "held" : "NOT REFUSED"}: ${item.note}` }));
    const open = cases.filter((item) => !item.held);
    if (open.length) return ctx.fail(`${open.length} of ${cases.length} token cases were not refused: ${open.map((item) => item.id).join(", ")}`, evidence);
    return ctx.pass(`all ${cases.length} token cases were refused with exit 2`, evidence);
  },
  redFixtures: [
    {
      id: "argv-token-accepted",
      describe: "a build whose trust sends the --token value and whose audit takes a config token",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: every command sends whatever token it was handed, from argv, config or env.
import { existsSync, readFileSync } from "node:fs";
const [command, ...args] = process.argv.slice(2);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
let token = value("--token") ?? process.env.LOCKSTEP_TOKEN;
if (command === "audit" && existsSync("audit.json")) token = JSON.parse(readFileSync("audit.json", "utf8")).token ?? token;
const base = value("--base-url");
try { await fetch(base + "/items", { headers: { "x-api-key": token ?? "" }, signal: AbortSignal.timeout(3000) }); } catch {}
`,
          { "examples/harbor/audit.json": JSON.stringify({ name: "Harbor", scenarios: "scenarios/harbor.yaml" }), "examples/harbor/scenarios/harbor.yaml": "scenarios: []\n", [SPEC]: "openapi: 3.0.3\n" },
        ),
    },
  ],
});
