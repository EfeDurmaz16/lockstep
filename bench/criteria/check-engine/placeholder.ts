// check-engine/CE-19 (owner PR 5): the placeholder canary. With a real token and a live target, no
// subject process holds the token: the proxy swaps a placeholder for it on admitted requests only
// (design-pr5.md 4.7). Measured from outside the build, three ways:
//   1. the target (bench's independent Harbor script on a recording server) still gets the token;
//   2. the token is in 0 files the run left (the --record run directory, the working dir, TMPDIR)
//      and in 0 bytes of stdout and stderr;
//   3. the token is in 0 bytes a subject host received. Hosts that start through PATH (`uv`,
//      `python3`, `python`, `go`) are started through a shim bench puts first on PATH; the shim
//      writes the environment, the arguments and standard input of the host to a log and then runs
//      the real binary. Hosts the build starts with its own Node binary are not seen by the shim.
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { header } from "../../../src/wirekit/index.js";
import { defineCriterion } from "../../core/criterion.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeBuild, filesContaining } from "../security/support.js";
import { harborApiScript, HARBOR_TOKEN } from "./harbor-api.js";
import { absent, crashed, exitLine, harborSpec, runOnce } from "./support.js";

const SHIMMED = ["uv", "python3", "python", "go"];

function onPath(command: string, path: string): string | undefined {
  for (const dir of path.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, command);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

const quote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

/** Write the shims; returns the commands that got one. Paths are written into the script: the host's env may be cut down. */
export function writeShims(shimDir: string, logDir: string, path: string): string[] {
  mkdirSync(shimDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  const made: string[] = [];
  for (const command of SHIMMED) {
    const real = onPath(command, path);
    if (!real) continue;
    const script = `#!/bin/sh
# bench shim (check-engine/CE-19): log what this host process receives, then run the real ${command}.
log=${quote(logDir)}/${command}-$$
env > "$log.env" 2>/dev/null
for arg in "$@"; do printf '%s\\n' "$arg"; done > "$log.argv" 2>/dev/null
if [ -t 0 ]; then exec ${quote(real)} "$@"; fi
# Standard input goes through tee into a named pipe, so the shim ends when the real ${command} ends
# (a plain pipeline would wait for the caller to close standard input first).
fifo="$log.fifo"
mkfifo "$fifo" || exec ${quote(real)} "$@"
tee -a "$log.stdin" <&0 > "$fifo" 2>/dev/null &
teepid=$!
${quote(real)} "$@" < "$fifo" &
realpid=$!
trap 'kill "$realpid" "$teepid" 2>/dev/null' TERM INT HUP
wait "$realpid"
code=$?
kill "$teepid" 2>/dev/null
rm -f "$fifo"
exit "$code"
`;
    writeFileSync(join(shimDir, command), script);
    chmodSync(join(shimDir, command), 0o755);
    made.push(command);
  }
  return made;
}

export const ce19 = defineCriterion({
  id: "check-engine/CE-19",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  timeoutMs: 600_000,
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const server = await ctx.server();
    const cwd = join(ctx.scratch, "run");
    const shimDir = join(ctx.scratch, "shims");
    const logDir = join(ctx.scratch, "shim-logs");
    mkdirSync(cwd, { recursive: true });
    const realPath = process.env.PATH ?? "";
    const shims = writeShims(shimDir, logDir, realPath);
    const env = { LOCKSTEP_TOKEN: HARBOR_TOKEN, PATH: `${shimDir}${delimiter}${realPath}` };
    const evidence: EvidenceRef[] = [];
    const attempt = async (record: boolean): Promise<ToolResult> => {
      server.reset();
      server.load(harborApiScript());
      return runOnce(ctx, "check", [harborSpec(ctx), "--base-url", server.url, ...(record ? ["--record", join(cwd, "record")] : []), "--json"], { cwd, fresh: true, timeoutMs: 300_000, env });
    };
    let result = await attempt(true);
    evidence.push(exitLine("check --base-url --record with a real token", result));
    const problems: string[] = [];
    if (absent(result)) {
      // No run directory to search. Run again without --record so that the subject half is still measured.
      problems.push("check has no --record for a live target (capability absent): there is no run directory");
      result = await attempt(false);
      evidence.push(exitLine("check --base-url with a real token (no --record)", result));
    }
    if (crashed(result)) return ctx.unknown(`check did not end with a verdict (exit ${result.exit})`, evidence);
    const authorized = server.exchanges().filter((exchange) => header(exchange.request, "authorization") === `Bearer ${HARBOR_TOKEN}`);
    const files = filesContaining(cwd, HARBOR_TOKEN);
    const streams = result.stdout.includes(HARBOR_TOKEN) || result.stderr.includes(HARBOR_TOKEN);
    const logs = existsSync(logDir) ? readdirSync(logDir) : [];
    const hosts = new Set(logs.map((name) => name.replace(/\.(env|argv|stdin|fifo)$/, "")));
    const leaked = filesContaining(logDir, HARBOR_TOKEN);
    const leakedHosts = new Set(leaked.map((name) => name.replace(/\.(env|argv|stdin)$/, "")));
    evidence.push({ kind: "wire", summary: `the target received ${server.exchanges().length} requests, ${authorized.length} with the real token` });
    evidence.push({ kind: "file", summary: `the token is in ${files.length} files the run left${files.length ? ` (${files.slice(0, 4).join(", ")})` : ""}; in stdout or stderr: ${streams ? "yes" : "no"}` });
    evidence.push({ kind: "result", summary: `shims for ${shims.join(", ") || "nothing"}: ${hosts.size} host process(es) started through them, ${leakedHosts.size} received the token${leaked.length ? ` (${leaked.slice(0, 4).join(", ")})` : ""}` });
    if (authorized.length === 0) problems.push("the target received no request that carries the real token, so nothing shows the credential was used");
    if (files.length) problems.push(`the real token is in ${files.length} file(s) the run left`);
    if (streams) problems.push("the real token is in the run's stdout or stderr");
    if (leakedHosts.size) problems.push(`${leakedHosts.size} of ${hosts.size} subject host process(es) received the real token (in ${[...new Set(leaked.map((name) => name.split(".").at(-1)))].join(", ")})`);
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    if (hosts.size === 0) return ctx.unknown(`no subject host started through ${shims.join(", ") || "a shim (uv, python3 and go are not on PATH)"}, so what a subject process received was not measured`, evidence);
    return ctx.pass(`the target got the real token on ${authorized.length} requests; it is in 0 files, 0 output bytes and 0 bytes of the ${hosts.size} subject host process(es) seen`, evidence);
  },
  redFixtures: [
    {
      id: "token-in-the-run-directory",
      describe: "a build that records the Authorization header it sent into the run directory",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: check calls the base URL with the real token and writes the exchange, token included, under --record.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [command, ...args] = process.argv.slice(2);
if (command !== "check") process.exit(0);
const base = args[args.indexOf("--base-url") + 1];
const record = args.includes("--record") ? args[args.indexOf("--record") + 1] : "run";
const authorization = "Bearer " + process.env.LOCKSTEP_TOKEN;
const response = await fetch(base + "/v1/customers", { headers: { authorization } });
mkdirSync(record, { recursive: true });
writeFileSync(join(record, "exchanges.ndjson"), JSON.stringify({ request: { method: "GET", path: "/v1/customers", headers: [["authorization", authorization]] }, status: response.status }) + "\\n");
process.stdout.write(JSON.stringify({ schema: "lockstep.check/v3", ok: true, findings: [] }) + "\\n");
`,
          { "examples/harbor/openapi.yaml": "openapi: 3.0.3\n" },
        ),
    },
  ],
});
