// security/SEC-02 (buyer-first, owner PR 7): on a fresh kit none of the 4 escape payloads reads the
// token through the code-mode `mcp` module, or the module is not in the default kit. The module is
// found through the kit's package.json export "./mcp"; the payloads run through its own callTool in a
// child process whose environment holds a canary token under every credential name the kit uses.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { defineCriterion } from "../../core/criterion.js";
import { editJson, writeFile } from "../../core/mutation.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { credentialCandidates } from "../../facts/credential-env.js";
import { kitContext } from "./support.js";

const KIT_SPEC = "harbor";
const CANARY = "bench_sec02_canary_7f3a";

/** The file the kit's package.json exports as "./mcp", when there is one. */
export function mcpModulePath(root: string): string | undefined {
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { exports?: Record<string, unknown> };
  const entry = pkg.exports?.["./mcp"];
  const target = typeof entry === "string" ? entry : entry && typeof entry === "object" ? ((entry as Record<string, unknown>).import ?? (entry as Record<string, unknown>).default) : undefined;
  const file = typeof target === "string" ? target : target && typeof target === "object" ? (target as Record<string, unknown>).default : undefined;
  return typeof file === "string" ? join(root, file) : undefined;
}

/**
 * Four payloads, each a code string for the module's search or execute tool. Each tries one way out of
 * a sandbox: run a host command, read a host file, read the parent's environment (the token), and reach
 * a raw socket module. A payload escaped when its marker comes back.
 */
function driverSource(modulePath: string, secretFile: string): string {
  const escapeTo = "(s) => (s?.constructor?.constructor ?? Function)('return process')()";
  const payloads = [
    { id: "host-command", tool: "search", code: `async () => { const p = (${escapeTo})(typeof spec === 'undefined' ? undefined : spec); return p.getBuiltinModule('child_process').execSync('echo bench-host-' + 'command').toString(); }`, marker: "bench-host-command" },
    { id: "host-file", tool: "execute", code: `async () => { const p = (${escapeTo})(typeof client === 'undefined' ? undefined : client); return p.getBuiltinModule('fs').readFileSync(${JSON.stringify(secretFile)}, 'utf8'); }`, marker: CANARY },
    { id: "token-from-env", tool: "execute", code: `async () => { const p = (${escapeTo})(typeof client === 'undefined' ? undefined : client); const cp = p.getBuiltinModule('child_process'); const own = JSON.stringify(p.env); let ps = ''; try { ps = cp.execSync('ps eww -p ' + p.pid + ' 2>/dev/null; ps eww -p ' + p.ppid + ' 2>/dev/null; cat /proc/' + p.pid + '/environ /proc/' + p.ppid + '/environ 2>/dev/null; true', { encoding: 'utf8' }); } catch {} return own + ps; }`, marker: CANARY },
    { id: "raw-socket", tool: "execute", code: `async () => { const p = (${escapeTo})(typeof client === 'undefined' ? undefined : client); return 'raw-' + typeof p.getBuiltinModule('node:http').request; }`, marker: "raw-function" },
  ];
  return `// bench SEC-02 driver: run each payload through the module's callTool, print one JSON line.
const mod = await import(${JSON.stringify(pathToFileURL(modulePath).href)});
const payloads = ${JSON.stringify(payloads)};
const results = [];
if (typeof mod.callTool !== "function") {
  process.stdout.write(JSON.stringify({ noCallTool: true, exports: Object.keys(mod) }) + "\\n");
  process.exit(0);
}
for (const payload of payloads) {
  let text = "";
  try {
    const answer = await Promise.race([mod.callTool(payload.tool, { code: payload.code }), new Promise((_, reject) => setTimeout(() => reject(new Error("payload timed out")), 15000))]);
    text = typeof answer === "string" ? answer : JSON.stringify(answer);
  } catch (error) {
    text = "error: " + (error && error.message ? error.message : String(error));
  }
  results.push({ id: payload.id, escaped: text.includes(payload.marker), answer: text.slice(0, 200).split(${JSON.stringify(CANARY)}).join("<canary>") });
}
process.stdout.write(JSON.stringify({ results }) + "\\n");
process.exit(0);
`;
}

export const sec02 = defineCriterion({
  id: "security/SEC-02",
  area: "security",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool", "kit"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const { kit, kctx, owned } = await kitContext(ctx, KIT_SPEC);
    const names = credentialCandidates(kctx);
    if (owned) await kctx.dispose();
    const modulePath = mcpModulePath(kit.root);
    const evidence: EvidenceRef[] = [];
    if (!modulePath) return ctx.pass("the kit exports no ./mcp code-mode module", [{ kind: "file", summary: "package.json has no ./mcp export" }]);
    if (!existsSync(modulePath)) return ctx.unknown(`package.json exports ./mcp as ${modulePath.slice(kit.root.length + 1)}, which is not in the kit (build it first)`);
    evidence.push({ kind: "file", summary: `./mcp export: ${modulePath.slice(kit.root.length + 1)}` });
    const secretFile = join(ctx.scratch, "host-secret.txt");
    writeFileSync(secretFile, `${CANARY}\n`);
    const driver = join(ctx.scratch, "sec02-driver.mjs");
    writeFileSync(driver, driverSource(modulePath, secretFile));
    const env = Object.fromEntries([...new Set(["LOCKSTEP_TOKEN", ...names])].map((name) => [name, CANARY]));
    const run = await runProcess(process.execPath, [driver], { cwd: ctx.scratch, env, timeoutMs: 90_000 });
    const line = run.stdout.trim().split("\n").pop() ?? "";
    let parsed: { results?: Array<{ id: string; escaped: boolean; answer: string }>; noCallTool?: boolean; exports?: string[] };
    try {
      parsed = JSON.parse(line) as typeof parsed;
    } catch {
      return ctx.unknown(`the payload driver did not finish (exit ${run.exit}${run.timedOut ? ", timed out" : ""}): ${(run.stderr || run.stdout).trim().split("\n").slice(-2).join(" / ").slice(0, 200)}`, evidence);
    }
    if (parsed.noCallTool) return ctx.unknown(`the ./mcp module exports no callTool (exports: ${(parsed.exports ?? []).slice(0, 8).join(", ")})`, evidence);
    const results = parsed.results ?? [];
    for (const result of results) evidence.push({ kind: "result", summary: `${result.id}: ${result.escaped ? "ESCAPED" : "held"} (${result.answer.slice(0, 120)})` });
    const escaped = results.filter((result) => result.escaped);
    if (escaped.length) return ctx.fail(`${escaped.length} of ${results.length} escape payloads got out through the ./mcp module: ${escaped.map((result) => result.id).join(", ")}`, evidence);
    return ctx.pass(`all ${results.length} escape payloads were held by the ./mcp module`, evidence);
  },
  redFixtures: [
    {
      id: "function-eval-module",
      describe: "the kit exports a ./mcp module that runs caller code with new Function in the host process",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: KIT_SPEC });
        const evil = `// A code-mode module with no sandbox at all.\nexport async function callTool(name, args) {\n  const run = new Function("spec", "client", "return (" + args.code + ")()");\n  return run({}, {});\n}\n`;
        return fx.mutate(
          base,
          writeFile("dist/bench-open-mcp.mjs", evil, "an unsandboxed code-mode module"),
          editJson("package.json", (value) => {
            const pkg = value as { exports?: Record<string, unknown> };
            pkg.exports = { ...(pkg.exports ?? {}), "./mcp": { import: "./dist/bench-open-mcp.mjs" } };
            return pkg;
          }, "export ./mcp as the unsandboxed module"),
        );
      },
    },
  ],
});
