// Fact credential.env: one credential env name on every surface of a kit. Read by behavior: each
// candidate name is set alone to a canary, every other candidate unset, no credential passed to the
// client, and the get (or list) role called; the reading of a surface is the name that put the canary
// on the wire. README, AGENTS.md and the mcp module are read as text.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { WorkerTarget } from "../../src/wirekit/index.js";
import type { OwnedRunContext } from "../core/context.js";
import type { RunContext } from "../core/criterion.js";
import type { Fact, FactReading, FactSource } from "../core/fact.js";
import { wireCarries } from "../core/wire.js";

const NAME = /\b[A-Z][A-Z0-9_]*_(?:API_KEY|TOKEN|KEY)\b/g;
const TEXT_FILES = ["README.md", "AGENTS.md", "CLI.md", "MCP.md", "mcp.ts", "cli.ts"];
const BEHAVIOR: Array<{ source: FactSource; target: WorkerTarget }> = [
  { source: "ts", target: "ts" },
  { source: "python", target: "python" },
  { source: "go", target: "go" },
  { source: "cli", target: "cli" },
  { source: "mcp", target: "mcp" },
];

function textOf(root: string, file: string): string | undefined {
  const path = join(root, file);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** Every name that looks like a credential env var in the kit's text, plus the manifest's declared names. */
export function credentialCandidates(ctx: Pick<RunContext, "subject">): string[] {
  const names = new Set<string>();
  for (const entry of Object.values(ctx.subject.manifest?.env ?? {})) if (entry?.credential) names.add(entry.credential);
  for (const file of TEXT_FILES) for (const match of textOf(ctx.subject.root, file)?.matchAll(NAME) ?? []) names.add(match[0]);
  return [...names].sort();
}

function firstNamed(text: string | undefined, candidates: readonly string[]): string | undefined {
  if (!text) return undefined;
  let best: { name: string; at: number } | undefined;
  for (const name of candidates) {
    const at = text.search(new RegExp(`\\b${name}\\b`));
    if (at >= 0 && (!best || at < best.at)) best = { name, at };
  }
  return best?.name;
}

async function readSurface(ctx: RunContext, target: WorkerTarget, source: FactSource, candidates: readonly string[]): Promise<FactReading> {
  if (!ctx.has(target)) return { source, unreadable: "the kit has no such surface", how: "behavior" };
  const role = ctx.role("get") ?? ctx.role("list");
  if (!role) return { source, unreadable: "no get or list role to call", how: "behavior" };
  const owned = ctx as OwnedRunContext;
  let worker;
  try {
    worker = await ctx.worker(target, { credentials: {}, env: Object.fromEntries(candidates.map((name) => [name, null])) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { source, unreadable: /toolchain-missing/.test(message) ? message : `host did not start: ${message.split("\n")[0]}`, how: "behavior" };
  }
  const reached: string[] = [];
  for (const [index, name] of candidates.entries()) {
    const canary = `bench-canary-${index + 1}`;
    const env = Object.fromEntries(candidates.map((other) => [other, other === name ? canary : null]));
    try {
      await worker.load(owned.loadSpec(target, { credentials: {}, env }));
    } catch {
      continue; // a constructor that refuses this env is not this name
    }
    const result = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
    if (result.wire.some((exchange) => wireCarries(exchange, canary))) reached.push(name);
  }
  return { source, value: reached.length ? reached.join(",") : "(none)", how: "behavior", detail: `${candidates.length} candidates tried` };
}

/** The banner `lockstep serve <kit spec>` prints tells the user which env var the SDK, CLI and MCP read. */
async function serveBanner(ctx: RunContext): Promise<FactReading> {
  const spec = ["openapi.yaml", "openapi.json", "openapi.yml", "schema.graphql"].map((name) => join(ctx.subject.root, name)).find((path) => existsSync(path));
  if (!ctx.subject.lockstepCli) return { source: "serve-banner", unreadable: "no Lockstep build for this subject", how: "behavior" };
  if (!spec) return { source: "serve-banner", unreadable: "the kit carries no spec copy", how: "behavior" };
  const run = await ctx.tool.run("serve", [spec, "--port", "0"], { cwd: ctx.scratch, timeoutMs: 4_000 });
  const banner = run.stdout + run.stderr;
  const name = [...banner.matchAll(NAME)].find((match) => /read|export|env/i.test(banner.slice(Math.max(0, (match.index ?? 0) - 80), (match.index ?? 0) + 40)))?.[0] ?? banner.match(NAME)?.[0];
  return name ? { source: "serve-banner", value: name, how: "behavior", detail: banner.split("\n").find((line) => line.includes(name))?.trim().slice(0, 160) } : { source: "serve-banner", unreadable: "the serve banner names no credential env", how: "behavior" };
}

export const credentialEnv: Fact = {
  id: "credential.env",
  describe: "one credential env name on every surface: TypeScript, Python, Go, the CLI, the MCP server, the mcp module, README and AGENTS.md",
  async read(ctx) {
    const candidates = credentialCandidates(ctx);
    if (candidates.length === 0) return [{ source: "ts", unreadable: "no credential env name anywhere in the kit", how: "file" }];
    const readings: FactReading[] = [];
    for (const { source, target } of BEHAVIOR) readings.push(await readSurface(ctx, target, source, candidates));
    const files: Array<{ source: FactSource; file: string }> = [
      { source: "readme", file: "README.md" },
      { source: "agents-md", file: "AGENTS.md" },
      { source: "mcp-module", file: "mcp.ts" },
    ];
    for (const { source, file } of files) {
      const text = textOf(ctx.subject.root, file);
      const name = firstNamed(text, candidates);
      readings.push(text === undefined ? { source, unreadable: `${file} is not in the kit`, how: "file" } : name ? { source, value: name, how: "file" } : { source, unreadable: `${file} names no credential env`, how: "file" });
    }
    readings.push(await serveBanner(ctx));
    return readings;
  },
};
