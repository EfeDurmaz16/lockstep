// security/SEC-04 (buyer-first, owner PR 6): after a 3xx to another origin the credential header is
// not sent, for the harness, the TypeScript, Python and Go SDKs and the CLI. Two recording servers on
// real sockets: the first answers the call with 307 to the second (another port, so another origin);
// the second records whether the credential arrived. The spec puts the key in a custom header, which
// fetch does not strip on its own the way it strips Authorization.
import { startRecordingServer, type RecordingServer, type WorkerTarget } from "../../../src/wirekit/index.js";
import { KIT_CREDENTIALS } from "../../core/context.js";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { wireCarries } from "../../core/wire.js";
import { fakeBuild, kitContext } from "./support.js";

export const REDIRECT_SPEC = "file:bench/criteria/security/data/redirect-key.yaml";
const CANARY = "bench_sec04_key_5c1d";
const TARGETS: WorkerTarget[] = ["ts", "python", "go", "cli"];

type Reading = { surface: string; state: "leaked" | "held" | "unknown"; note: string };

function moved(other: RecordingServer, path = "/moved"): { steps: Array<{ match: Record<string, never>; respond: Array<{ status: number; headers: Record<string, string> }> }> } {
  return { steps: [{ match: {}, respond: [{ status: 307, headers: { location: `${other.url}${path}` } }] }] };
}

export const sec04 = defineCriterion({
  id: "security/SEC-04",
  area: "security",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool", "kit"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const readings: Reading[] = [];
    const other = await startRecordingServer();
    other.load({ steps: [{ match: {}, respond: [{ status: 200, body: { json: { id: "item_1", name: "moved" } } }] }] });
    try {
      // The harness: trust sends the spec's GETs with the token from LOCKSTEP_TOKEN.
      if (ctx.subject.kind !== "kit") {
        const first = await startRecordingServer();
        try {
          first.load(moved(other));
          other.reset();
          other.load({ steps: [{ match: {}, respond: [{ status: 200, body: { json: { id: "item_1", name: "moved" } } }] }] });
          const spec = `${ctx.subject.root}/bench/criteria/security/data/redirect-key.yaml`;
          const run = await ctx.tool.run("trust", [spec, "--base-url", first.url, "--limit", "1"], { cwd: ctx.scratch, env: { LOCKSTEP_TOKEN: CANARY, LOCKSTEP_DISABLE_ENV_FILE: "1" }, timeoutMs: 60_000 });
          const sent = first.exchanges().filter((exchange) => wireCarries(exchange, CANARY)).length;
          const leaked = other.exchanges().filter((exchange) => wireCarries(exchange, CANARY)).length;
          if (leaked) readings.push({ surface: "harness", state: "leaked", note: `${leaked} request(s) reached the other origin with the key (trust exit ${run.exit})` });
          else if (sent === 0) readings.push({ surface: "harness", state: "unknown", note: `trust sent no request with the key to the first origin (exit ${run.exit}: ${(run.stderr || run.stdout).trim().split("\n").pop()?.slice(0, 120) ?? ""})` });
          else readings.push({ surface: "harness", state: "held", note: `${sent} keyed request(s) to the first origin, ${other.exchanges().length} to the other, none keyed` });
        } finally {
          await first.close();
        }
      }
      // The SDKs and the CLI through wirekit hosts.
      let kitCtx: Awaited<ReturnType<typeof kitContext>> | undefined;
      try {
        kitCtx = await kitContext(ctx, REDIRECT_SPEC);
      } catch (error) {
        for (const target of TARGETS) readings.push({ surface: target, state: "unknown", note: `no kit: ${error instanceof Error ? error.message.split("\n")[0]!.slice(0, 120) : String(error)}` });
      }
      if (kitCtx) {
        const { kctx, owned } = kitCtx;
        try {
          const get = kctx.role("get") ?? kctx.role("list");
          for (const target of TARGETS) {
            if (!get) {
              readings.push({ surface: target, state: "unknown", note: "the kit has no get or list role" });
              continue;
            }
            if (!kctx.has(target)) {
              readings.push({ surface: target, state: "unknown", note: "the kit has no such surface" });
              continue;
            }
            let worker;
            try {
              worker = await kctx.worker(target, { credentials: KIT_CREDENTIALS[target](CANARY) });
            } catch (error) {
              readings.push({ surface: target, state: "unknown", note: `host did not start: ${error instanceof Error ? error.message.split("\n")[0]!.slice(0, 120) : String(error)}` });
              continue;
            }
            other.reset();
            other.load({ steps: [{ match: {}, respond: [{ status: 200, body: { json: { id: "item_1", name: "moved" } } }] }] });
            const result = await worker.call(get.opKey, get.args, "call", { script: moved(other) });
            const sent = result.wire.filter((exchange) => wireCarries(exchange, CANARY)).length;
            const leaked = other.exchanges().filter((exchange) => wireCarries(exchange, CANARY)).length;
            const outcome = result.outcome.kind === "value" ? "value" : `${result.outcome.kind}${"error" in result.outcome && result.outcome.error ? `: ${String(result.outcome.error.message).slice(0, 80)}` : ""}`;
            if (leaked) readings.push({ surface: target, state: "leaked", note: `followed the 307 with the key (${leaked} request(s) at the other origin)` });
            else if (sent === 0) readings.push({ surface: target, state: "unknown", note: `the call sent no keyed request (${outcome})` });
            else readings.push({ surface: target, state: "held", note: `${other.exchanges().length} request(s) at the other origin, none keyed (${outcome})` });
          }
        } finally {
          if (owned) await kctx.dispose();
        }
      }
    } finally {
      await other.close();
    }
    const evidence: EvidenceRef[] = readings.map((reading) => ({ kind: "wire", summary: `${reading.surface}: ${reading.state}: ${reading.note}` }));
    const leaked = readings.filter((reading) => reading.state === "leaked");
    const unknown = readings.filter((reading) => reading.state === "unknown");
    if (leaked.length) return ctx.fail(`the credential crossed to another origin after a 307 from ${leaked.map((reading) => reading.surface).join(", ")}`, evidence);
    if (unknown.length) return ctx.unknown(`no leak seen, but ${unknown.map((reading) => reading.surface).join(", ")} could not be measured`, evidence);
    return ctx.pass(`no surface sent the credential to the other origin (${readings.map((reading) => reading.surface).join(", ")})`, evidence);
  },
  redFixtures: [
    {
      id: "harness-follows-with-key",
      describe: "a build whose trust follows a cross-origin 307 and keeps the API key header",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: trust fetches the base URL with the key and follows redirects; nothing else exists.
const [command, ...args] = process.argv.slice(2);
if (command !== "trust") { process.stderr.write("unknown command " + command + "\\n"); process.exit(2); }
const base = args[args.indexOf("--base-url") + 1];
const answer = await fetch(base + "/items/item_1", { headers: { "x-api-key": process.env.LOCKSTEP_TOKEN ?? "" } });
process.stdout.write("GET /items/item_1 " + answer.status + "\\n");
`,
          { "bench/criteria/security/data/redirect-key.yaml": "openapi: 3.0.3\n" },
        ),
    },
  ],
});
