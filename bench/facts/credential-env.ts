// Fact credential.env: one credential env name on every surface of a kit. Read by behavior: each
// candidate name is set alone to a canary, every other candidate unset, no credential passed to the
// client, and the get (or list) role called; the reading of a surface is the name that put the canary
// on the wire. README, AGENTS.md and the kit table (agent/table/index.json) are read as text.
//
// Three readings this fact used to get wrong, each a reason a kit that does read one name was read as
// reading none or two: a basic credential is on the wire base64 encoded, so the canary is looked for
// in the decoded `Authorization: Basic` value too; the spec's own prose that a README quotes between
// the verbatim markers is the provider's text (Adyen's `X-API-Key: YOUR_API_KEY`), not the kit naming
// an env var; and a role whose operation the spec declares public (`security: []`) sends no credential
// by design, so the call goes to a GET the spec does secure when there is one (Notion).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Exchange, WorkerTarget } from "../../src/wirekit/index.js";
import type { OwnedRunContext } from "../core/context.js";
import type { RunContext } from "../core/criterion.js";
import type { Fact, FactReading, FactSource } from "../core/fact.js";
import { readIr, roleWhere, type IrOperation, type RoleBinding } from "../core/roles.js";
import { requestHeader, wireCarries } from "../core/wire.js";

const NAME = /\b[A-Z][A-Z0-9_]*_(?:API_KEY|TOKEN|KEY)\b/g;
// PR 7: the CLI and MCP server are entries (agent/cli.ts, agent/mcp-server.ts) over the kit table, whose index
// (agent/table/index.json) carries the env names both fronts read; the code-mode mcp.ts and cli.ts are gone.
const TEXT_FILES = ["README.md", "AGENTS.md", "CLI.md", "MCP.md", "agent/table/index.json", "agent/cli.ts", "agent/mcp-server.ts"];
const BEHAVIOR: Array<{ source: FactSource; target: WorkerTarget }> = [
  { source: "ts", target: "ts" },
  { source: "python", target: "python" },
  { source: "go", target: "go" },
  { source: "cli", target: "cli" },
  { source: "mcp", target: "mcp" },
];

/** The markers a kit README puts around the spec's own description (src/kit-docs.ts renderReadme). */
const VERBATIM = /<!-- verbatim:start -->[\s\S]*?(?:<!-- verbatim:end -->|$)/g;

/** The kit's own words: the text with every quoted block of the spec's prose taken out. */
export function kitOwnText(text: string): string {
  return text.replace(VERBATIM, "");
}

function textOf(root: string, file: string): string | undefined {
  const path = join(root, file);
  return existsSync(path) ? kitOwnText(readFileSync(path, "utf8")) : undefined;
}

/** The request carries the canary as sent, or inside a base64 `Authorization: Basic` value. */
export function carriesCredential(exchange: Exchange, canary: string): boolean {
  if (wireCarries(exchange, canary)) return true;
  const basic = /^\s*basic\s+(\S+)/i.exec(requestHeader(exchange, "authorization") ?? "")?.[1];
  return basic !== undefined && Buffer.from(basic, "base64").toString("utf8").includes(canary);
}

interface AuthIr {
  authSchemes?: Record<string, { kind?: string }>;
  authRequirements?: Array<{ schemes: unknown[] }>;
  resources: Array<{ operations: Array<IrOperation & { authRequirements?: Array<{ schemes: unknown[] }> }> }>;
}

/**
 * A GET a client sends the credential on: the API declares no scheme (a kit then sends its fallback on
 * every call), or the operation, or the API default it inherits, asks for one. An operation that
 * declares `security: []` is public and sends none.
 */
export function sendsCredential(op: IrOperation & { authRequirements?: Array<{ schemes: unknown[] }> }, ir: Omit<AuthIr, "resources">): boolean {
  if (op.method.toLowerCase() !== "get") return false;
  if (!Object.values(ir.authSchemes ?? {}).some((scheme) => scheme.kind !== "none")) return true;
  return (op.authRequirements ?? ir.authRequirements ?? []).some((alternative) => alternative.schemes.length > 0);
}

/** The get role, else the list role, moved to a GET that sends the credential when the role's own does not. */
function credentialRole(ctx: RunContext): RoleBinding | undefined {
  const name = ctx.role("get") ? "get" : ctx.role("list") ? "list" : undefined;
  if (!name) return undefined;
  const ir = readIr(ctx.subject.root) as AuthIr | undefined;
  if (!ir) return ctx.role(name);
  return roleWhere(ctx, name, (_key, op) => sendsCredential(op, ir));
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
  const role = credentialRole(ctx);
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
    if (result.wire.some((exchange) => carriesCredential(exchange, canary))) reached.push(name);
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
  describe: "one credential env name on every surface: TypeScript, Python, Go, the CLI, the MCP server, the kit table both read, README and AGENTS.md",
  async read(ctx) {
    const candidates = credentialCandidates(ctx);
    if (candidates.length === 0) return [{ source: "ts", unreadable: "no credential env name anywhere in the kit", how: "file" }];
    const readings: FactReading[] = [];
    for (const { source, target } of BEHAVIOR) readings.push(await readSurface(ctx, target, source, candidates));
    const files: Array<{ source: FactSource; file: string }> = [
      { source: "readme", file: "README.md" },
      { source: "agents-md", file: "AGENTS.md" },
      { source: "kit-table", file: "agent/table/index.json" },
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
