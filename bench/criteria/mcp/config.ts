// mcp section 4.10, config: C1 (one documented config surface: flags with product-prefixed env twins,
// a stated precedence that the server keeps, and --help), C2 (the target environment is explicit and
// checkable: a visible base URL, a safe default, and a whoami tool that names account and environment).
import { startRecordingServer } from "../../../src/wirekit/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { editJson, replaceInFile, writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { brandWords, serverDocs } from "./scope.js";
import { noServer } from "./shape.js";
import { helpText, launchInfo, modelVisible, resultJson, routeFor, valueKeys, withMcp, type McpTool } from "./support.js";

const ENV_NAME = /\b([A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9])\b/g;
/** Credentials are never flags (a flag shows in `ps`): they need no flag twin. */
// v2 of C1: a per-scheme credential named <PREFIX>_AUTH_<SCHEME> is a secret whatever the scheme is
// called (ADYEN_CHECKOUT_AUTH_API_KEY_AUTH for a scheme named ApiKeyAuth), not only when it ends in KEY.
const SECRET = /(KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?)$|_AUTH_(BEARER|BASIC|TOKEN)|_AUTH_[A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD|BEARER|BASIC)[A-Z0-9_]*$/;
/** A line that defines a flag: the flag first, then a value, a bracket, a comma or the description column. */
const OPTION_LINE = /^\s*(?:-[A-Za-z],?\s+)?\[?(--[a-z][a-z0-9-]*)(?=\]|\s+<[^>]*>|=\S|,|\s{2,}|\s*$)/;

export interface ConfigSurface {
  flags: string[];
  /** Env names the help defines: on a flag's line, or at the start of a line of an env list. */
  envs: string[];
  /** Env name to the flag on its line. */
  sameLine: Map<string, string>;
}

/** Flags and env names --help documents. Deprecated lines are left out. */
export function configSurface(help: string): ConfigSurface {
  const flags = new Set<string>();
  const envs = new Set<string>();
  const sameLine = new Map<string, string>();
  for (const line of help.split("\n")) {
    if (/deprecated/i.test(line)) continue;
    const option = OPTION_LINE.exec(line);
    if (option) {
      flags.add(option[1]!);
      for (const match of line.matchAll(/(--[a-z][a-z0-9-]*)/g)) if (line.trimStart().startsWith("--") || line.trimStart().startsWith("[--") || line.trimStart().startsWith("-")) flags.add(match[1]!);
      for (const match of line.matchAll(ENV_NAME)) {
        envs.add(match[1]!);
        sameLine.set(match[1]!, option[1]!);
      }
      continue;
    }
    // An env list: one or more names at the start of the line, then the description column.
    const lead = /^\s*([A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9](?:\s*,\s*[A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9])*)(?:\s{2,}|\s*$)/.exec(line);
    if (lead) for (const name of lead[1]!.split(/\s*,\s*/)) envs.add(name);
  }
  flags.delete("--help");
  flags.delete("--version");
  return { flags: [...flags], envs: [...envs], sameLine };
}

/** The flag that sets the same thing as an env name: on its line, or by name (HARBOR_MCP_READ_ONLY to --read-only, MCP_URL to --mcp-url). */
export function twinOf(env: string, surface: ConfigSurface, brands: string[]): string | undefined {
  const same = surface.sameLine.get(env);
  if (same) return same;
  const prefixes = [...brands.map((brand) => `${brand.toUpperCase()}_`), "MCP_"];
  const candidates = new Set<string>([env]);
  for (let round = 0; round < 3; round += 1) {
    for (const name of [...candidates]) for (const prefix of prefixes) if (name.startsWith(prefix) && name.length > prefix.length) candidates.add(name.slice(prefix.length));
  }
  for (const name of candidates) {
    const flag = `--${name.toLowerCase().replace(/_/g, "-")}`;
    if (surface.flags.includes(flag)) return flag;
  }
  return undefined;
}

const FLAG_FIRST = /\b(flags?|options?|arguments?)\b[^.\n]{0,40}\b(beats?|overrides?|wins? over|takes? precedence over|is preferred over)\b[^.\n]{0,40}\b(env|environment)/i;
const ENV_FIRST = /\b(env|environment)( variables?)?\b[^.\n]{0,40}\b(beats?|overrides?|wins? over|takes? precedence over|is preferred over)\b[^.\n]{0,40}\b(flags?|options?|arguments?)\b/i;

export const c1 = defineCriterion({
  id: "mcp/C1",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("README.md", 465, "GITHUB_TOOLSETS beats the flag, documented"), ref.github("README.md", 444, "--toolsets and --tools with env twins")],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const help = await helpText(ctx);
    const surface = configSurface(help);
    const docs = serverDocs(ctx).map((doc) => doc.text).join("\n");
    evidence.push({ kind: "text", summary: `--help documents ${surface.flags.length} flags (${surface.flags.slice(0, 8).join(" ")}) and ${surface.envs.length} env names (${surface.envs.slice(0, 8).join(", ")})` });
    if (!surface.flags.length && !surface.envs.length) return ctx.fail(`--help documents no option and no env name: ${help.replace(/\s+/g, " ").trim().slice(0, 160) || "no output"}`, evidence);
    const brands = brandWords(ctx).map((word) => word.toUpperCase());
    const credential = ctx.subject.manifest?.env.mcp?.credential ?? launchInfo(ctx)?.credentialEnv;
    const baseUrlEnv = ctx.subject.manifest?.env.mcp?.baseUrl ?? launchInfo(ctx)?.baseUrlEnv;
    const settings = surface.envs.filter((name) => !SECRET.test(name) && name !== credential);
    const untwinned = settings.filter((name) => !twinOf(name, surface, brands));
    // The server's own settings (the env names with a flag twin, and the API's base URL and credential) carry the product's name.
    const own = [...new Set([...settings.filter((name) => twinOf(name, surface, brands)), ...(baseUrlEnv ? [baseUrlEnv] : []), ...(credential ? [credential] : [])])];
    const unbranded = own.filter((name) => !brands.some((brand) => name.startsWith(`${brand}_`)));
    const stated = FLAG_FIRST.test(`${help}\n${docs}`) ? "flag" : ENV_FIRST.test(`${help}\n${docs}`) ? "env" : undefined;
    evidence.push({ kind: "text", summary: `env names without a flag twin: ${untwinned.join(", ") || "none"}; not product-prefixed (${brands.join(", ")}): ${unbranded.join(", ") || "none"}; stated precedence: ${stated ? `${stated} wins` : "none"}` });
    // Precedence, observed on the base URL: env names one server, the twin flag another.
    let observed: "flag" | "env" | "neither" | undefined;
    const twin = baseUrlEnv ? twinOf(baseUrlEnv, surface, brands) : undefined;
    const role = ctx.role("get") ?? ctx.role("list");
    if (twin && role && baseUrlEnv) {
      const other = await startRecordingServer();
      try {
        other.load({ steps: [{ match: role.match, respond: [role.ok()] }] });
        const main = await ctx.server();
        await withMcp(ctx, { baseUrl: other.url, args: [twin, main.url] }, async (session) => {
          const route = await routeFor(ctx, session, role.opKey);
          if (!route) return;
          const outcome = await session.call(route.tool, route.args(role.args), { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
          observed = outcome.wire.length ? "flag" : other.exchanges().length ? "env" : "neither";
        });
      } finally {
        await other.close();
      }
      evidence.push({ kind: "wire", summary: `${baseUrlEnv} names one server and ${twin} another: the call went to ${observed === "flag" ? "the flag's" : observed === "env" ? "the env's" : "neither"} server` });
    } else evidence.push({ kind: "result", summary: twin ? "no get or list role to observe precedence with" : `the base URL${baseUrlEnv ? ` (${baseUrlEnv})` : ""} has no documented flag twin; precedence was not observed` });
    if (stated && observed && observed !== "neither" && observed !== stated) return ctx.fail(`--help says a ${stated === "flag" ? "flag beats the environment" : "the environment beats a flag"}, but the ${observed} won on ${baseUrlEnv}`, evidence);
    if (observed === "neither") return ctx.fail(`with ${baseUrlEnv} and ${twin} both set, the call reached neither base URL`, evidence);
    const gaps = [
      ...(untwinned.length ? [`${untwinned.length} env names have no flag twin (${untwinned.slice(0, 4).join(", ")})`] : []),
      ...(unbranded.length ? [`${unbranded.length} settings are not product-prefixed (${unbranded.slice(0, 4).join(", ")})`] : []),
      ...(stated ? [] : ["no precedence between flags and env is stated"]),
      ...(twin ? [] : ["the base URL has no flag twin"]),
      ...(observed === undefined && twin ? ["precedence could not be observed"] : []),
    ];
    if (gaps.length) return ctx.partial(`--help documents the config surface; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`every setting has a flag and a product-prefixed env twin, the precedence is stated (${stated} wins) and the server keeps it`, evidence);
  },
  redFixtures: [
    {
      id: "env-beats-flag",
      describe: "the environment silently wins over a flag while --help says a flag beats the environment",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", 'return flags.get(flag) ?? (fromEnv === "" ? undefined : fromEnv);', 'return (fromEnv === "" ? undefined : fromEnv) ?? flags.get(flag);', "env is read before the flag"));
      },
    },
  ],
});

/** A tool that tells who the caller is: whoami by name, or a description that says it identifies the current account. */
export function whoamiTool(tools: McpTool[]): McpTool | undefined {
  const byName = tools.find((tool) => /(^|[_.-])(whoami|who_am_i|me|current_user|get_me|account_info|whoami_get)([_.-]|$)/i.test(tool.name));
  if (byName) return byName;
  return tools.find((tool) => /\b(who am i|identif(y|ies) the (authenticated|current|calling) (user|account|principal)|(the )?(current|authenticated) (user|account|principal)\b|which account)/i.test(`${tool.title ?? ""} ${tool.description ?? ""}`));
}

const PRINCIPAL = { id: "acct_bench_7q", name: "Bench Principal", email: "principal@bench.test", username: "bench-principal", slug: "bench-principal", login: "bench-principal" };
const SANDBOXY = /sandbox|\btest\b|staging|\bdev\b|demo|preview/i;

/** The servers the spec declares, as { url, description }. */
function specServers(ctx: RunContext): Array<{ url: string; description: string }> {
  const root = ctx.spec()?.root as { servers?: Array<{ url?: string; description?: string }> } | undefined;
  return (root?.servers ?? []).filter((server) => typeof server.url === "string").map((server) => ({ url: server.url!, description: server.description ?? "" }));
}

const norm = (url: string): string => url.replace(/\/+$/, "").toLowerCase();

export const c2 = defineCriterion({
  id: "mcp/C2",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.cloudflare("README.md", undefined, "whoami returns a stable user: or account: id"), ref.stripe("tools/typescript/src/shared/tools.ts", undefined, "get_stripe_account_info")],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const server = await ctx.server();
    const host = new URL(server.url).host;
    // Checkable: a whoami tool names the principal and the environment it talks to.
    const who = await withMcp(ctx, {}, async (session) => {
      const tools = await session.tools();
      const tool = whoamiTool(tools);
      if (!tool) return undefined;
      const required = (tool.inputSchema?.required ?? []).filter((name) => name !== "body");
      const args = Object.fromEntries(required.map((name) => [name, "bench"]));
      const outcome = await session.call(tool.name, args, { script: { steps: [{ match: { method: "GET" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: PRINCIPAL } }] }] } });
      const text = modelVisible(outcome);
      const keys = [...valueKeys(resultJson(outcome.result))];
      const account = [PRINCIPAL.id, PRINCIPAL.name, PRINCIPAL.email, PRINCIPAL.username].some((value) => text.includes(value));
      const environment = text.includes(host) || text.includes(server.url) || keys.some((key) => /^(base_?url|api_?url|url|host|environment|env|region|mode|livemode|sandbox)$/i.test(key));
      return { tool: tool.name, account, environment, error: Boolean(outcome.result?.isError || outcome.error), text: text.replace(/\s+/g, " ").slice(0, 160) };
    });
    evidence.push({ kind: "wire", summary: who ? `${who.tool}: ${who.error ? "error, " : ""}account ${who.account ? "named" : "not named"}, environment ${who.environment ? "named" : "not named"}: ${who.text}` : "no whoami tool (by name or by description)" });
    // Visible: the base URL can be set through a documented option and its default is stated.
    const help = await helpText(ctx);
    const docs = `${help}\n${serverDocs(ctx).map((doc) => doc.text).join("\n")}`;
    const baseUrlEnv = ctx.subject.manifest?.env.mcp?.baseUrl ?? launchInfo(ctx)?.baseUrlEnv;
    const settable = Boolean((baseUrlEnv && docs.includes(baseUrlEnv)) || /--(base-url|api-url|url|host|server-url|endpoint)\b/.test(help));
    const apiBase = ctx.subject.manifest?.api.baseUrl;
    let apiHost = "";
    try {
      apiHost = apiBase ? new URL(apiBase).host : "";
    } catch {
      apiHost = "";
    }
    const defaultStated = Boolean((apiBase && docs.includes(apiBase.replace(/\/+$/, ""))) || (apiHost && docs.includes(apiHost)));
    const visible = settable && (defaultStated || Boolean(who?.environment));
    evidence.push({ kind: "text", summary: `base URL ${settable ? `settable (${baseUrlEnv ?? "a flag"})` : "not settable through a documented option"}; default ${apiBase ?? "?"} ${defaultStated ? "stated" : "not stated"} in --help or the docs` });
    // Safe default: when the spec declares a sandbox and a live server, the default is the sandbox.
    const servers = specServers(ctx);
    const sandboxes = servers.filter((entry) => SANDBOXY.test(`${entry.url} ${entry.description}`));
    const live = servers.filter((entry) => !SANDBOXY.test(`${entry.url} ${entry.description}`));
    let unsafe = false;
    if (sandboxes.length && live.length && apiBase) {
      unsafe = live.some((entry) => norm(entry.url) === norm(apiBase)) || !sandboxes.some((entry) => norm(entry.url) === norm(apiBase));
      evidence.push({ kind: "result", summary: `the spec declares ${sandboxes.length} sandbox and ${live.length} live servers; the default is ${apiBase} (${unsafe ? "not the sandbox" : "the sandbox"})` });
    } else evidence.push({ kind: "result", summary: `the spec declares ${servers.length || "no"} servers${servers.length ? "" : " (or none is pinned)"}; no sandbox and live pair to choose between` });
    if (unsafe) return ctx.fail(`the default base URL ${apiBase} is not the sandbox the spec declares (${sandboxes.map((entry) => entry.url).join(", ")})`, evidence);
    if ((!who || (!who.account && !who.environment)) && !visible) return ctx.fail(`${who ? `${who.tool} names neither account nor environment` : "no whoami tool"} and the base URL is not visible: an agent cannot check which account and environment it acts on`, evidence);
    const gaps = [
      ...(!who ? ["no whoami tool"] : [...(who.account ? [] : [`${who.tool} does not name the account`]), ...(who.environment ? [] : [`${who.tool} does not name the environment or base URL`])]),
      ...(settable ? [] : ["the base URL is not settable through a documented option"]),
      ...(visible || !settable ? [] : ["the default base URL is not stated"]),
    ];
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(`${who!.tool} names the account and the environment; the base URL is documented with its default${sandboxes.length ? ", the sandbox" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "live-default",
      describe: "the spec declares a sandbox and a live server and the kit defaults to the live one",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/mcp/red/servers.yaml" });
        return fx.mutate(
          base,
          editJson("surface-manifest.v2.json", (value) => {
            const manifest = value as { api: { baseUrl: string } };
            manifest.api.baseUrl = "https://api.ledgerline.example/v1/";
            return manifest;
          }, "the kit's default base URL is the live server"),
        );
      },
    },
    {
      id: "silent-identity",
      describe: "a server whose whoami answers nothing and whose base URL is documented nowhere",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("bin/harbor-mcp.mjs", fakeServer([{ name: "harbor_whoami", title: "Who am I", description: "Identify the current account.", result: { ok: true } }]), "a server whose whoami says nothing"), writeFile("MCP.md", "# MCP\n", "docs say nothing of the base URL"), writeFile("README.md", "# Harbor\n", "the README says nothing of the base URL"));
      },
    },
  ],
});

/**
 * A minimal stdio MCP server for red fixtures: newline-delimited JSON-RPC, both eras, a fixed tool
 * list, each tool answering a fixed result. `--help` prints one line and documents nothing.
 */
export function fakeServer(tools: Array<{ name: string; title: string; description: string; result: unknown }>): string {
  return `#!/usr/bin/env node
import { createInterface } from "node:readline";
const TOOLS = ${JSON.stringify(tools)};
if (process.argv.includes("--help")) { process.stdout.write("bench fake server\\n"); process.exit(0); }
const rl = createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
rl.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined || message.id === null) return;
  const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize") return reply({ protocolVersion: message.params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "bench-fake", version: "0.0.1" } });
  if (message.method === "tools/list") return reply({ tools: TOOLS.map(({ result, ...tool }) => ({ ...tool, inputSchema: { type: "object", properties: {} } })) });
  if (message.method === "tools/call") {
    const tool = TOOLS.find((candidate) => candidate.name === message.params?.name);
    if (!tool) return send({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "unknown tool" } });
    return reply({ content: [{ type: "text", text: JSON.stringify(tool.result) }], structuredContent: tool.result });
  }
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
});
`;
}

export const configCriteria = [c1, c2];
