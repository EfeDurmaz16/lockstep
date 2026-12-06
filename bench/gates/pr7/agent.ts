// G7-17 and G7-18 (design-pr7.md 5.7, 5.13, 9.3): what an agent meets first. G7-17 runs the README's
// MCP install fence in a clean temp dir and asks the server for its tools; a command that names any
// package but the kit's own is never run. G7-18 judges the GitHub tool text against hand labels: the
// tool a 404 result points at, and whether the description names the labeled object and verb.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectStdio } from "../../../src/mcp-client.js";
import { allowlistedEnv, runProcess } from "../../core/proc.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { lastLines, proportion } from "../pr6/context.js";
import { failedKitLine, type KitHandle, type Pr7Context } from "./context.js";
import { fencesOf, installLineOk, kitFacts } from "./docs.js";
import { kitEnv, listTools, openMcp, resultText, windowed, withServer, withTimeout } from "./drive.js";
import { entriesFor, identityOf, mcpExample, readCatalog, readTable, requireKitFile, routeOf, shellWords } from "./kit.js";
import { toolKeys } from "./mcp.js";

// ------------------------------------------------------------------------------------------------
// G7-17: the README install command, in a clean dir, answers tools/list.

const NPM_ENV = (dir: string): Record<string, string> => ({ npm_config_cache: join(dir, "npm-cache"), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" });

/** The README fence marked <!-- static: install --> that starts the MCP server, as command lines. */
export function installFence(kitDir: string, mcpBin: string): string[] | undefined {
  const path = join(kitDir, "README.md");
  if (!existsSync(path)) return undefined;
  for (const fence of fencesOf("README.md", readFileSync(path, "utf8"))) {
    if (!/^<!--\s*static:\s*install\b/.test(fence.marker ?? "") || !fence.body.includes(mcpBin)) continue;
    return fence.body.split("\n").map((line) => line.trim().replace(/^\$\s+/, "")).filter((line) => line && !line.startsWith("#"));
  }
  return undefined;
}

async function step(command: string, args: string[], cwd: string, env: Record<string, string>, what: string): Promise<string | undefined> {
  const result = await runProcess(command, args, { cwd, env, timeoutMs: 900_000 });
  return result.exit === 0 ? undefined : `${what} exited ${result.exit}: ${lastLines(result.stderr || result.stdout)}`;
}

/**
 * What a copy of the kit as shipped leaves out: what an install wrote at the kit root (node_modules) and the bench's
 * own files. A node_modules folder inside the kit (the MCP runtime vendored under agent/runtime) is part of the kit.
 */
export function kitCopyFilter(kitDir: string): (path: string) => boolean {
  const installed = join(kitDir, "node_modules");
  return (path) => path !== installed && !/(^|\/)\.bench[^/]*$/.test(path);
}

/** Runs one kit's install fence; undefined when the server it starts lists at least one tool, else why not. */
export async function tryInstall(ctx: Pr7Context, kit: KitHandle): Promise<{ why?: string; tools?: number }> {
  const identity = identityOf(kit.dir);
  const mcp = identity.bins?.mcp;
  if (!mcp) return { why: "the kit names no MCP bin" };
  const lines = installFence(kit.dir, mcp);
  if (!lines?.length) return { why: "README.md has no <!-- static: install --> fence that starts the MCP server" };
  const facts = kitFacts(kit.dir);
  const stranger = lines.find((line) => !installLineOk(line, facts));
  if (stranger) return { why: `not run: "${stranger}" is not an install line of this kit's own package` };
  const work = ctx.scratch(`install-${kit.specId}`);
  const env = { ...kitEnv(identity, "http://127.0.0.1:9", work), ...NPM_ENV(work) };
  const last = lines.at(-1)!;
  let cwd: string;
  if (last.startsWith("npx ")) {
    // The printed npx command runs where the packed kit is installed, with npm offline: it can resolve
    // only the kit itself, never a package of the same name on the registry.
    const source = join(work, "source");
    cpSync(kit.dir, source, { recursive: true, filter: kitCopyFilter(kit.dir) });
    for (const [command, args, what] of [["npm", ["install"], "npm install in the kit"], ["npm", ["pack", "--pack-destination", work], "npm pack"]] as const) {
      const why = await step(command, [...args], source, env, what);
      if (why) return { why };
    }
    const tarball = readdirSync(work).find((name) => name.endsWith(".tgz"));
    if (!tarball) return { why: "npm pack wrote no tarball" };
    cwd = join(work, "clean");
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, "package.json"), '{ "name": "bench-clean-install", "private": true }\n');
    const why = await step("npm", ["install", join(work, tarball)], cwd, env, "npm install of the packed kit");
    if (why) return { why };
  } else {
    cwd = join(work, "source");
    cpSync(kit.dir, cwd, { recursive: true, filter: kitCopyFilter(kit.dir) });
    for (const line of lines.slice(0, -1)) {
      const words = shellWords(line)!;
      const why = await step(words[0]!, words.slice(1), cwd, env, line);
      if (why) return { why };
    }
  }
  const words = shellWords(last);
  if (!words?.length) return { why: `"${last}" is not one plain command` };
  const quoted = words.map((word) => `'${word.replace(/'/g, "'\\''")}'`).join(" ");
  const runEnv: Record<string, string | undefined> = {};
  for (const name of Object.keys(process.env)) runEnv[name] = undefined;
  Object.assign(runEnv, allowlistedEnv({ ...env, npm_config_offline: "true" }));
  try {
    const client = await withTimeout(connectStdio("/bin/sh", ["-c", `cd '${cwd.replace(/'/g, "'\\''")}' && exec ${quoted}`], { env: runEnv, era: "legacy" }), 120_000, `"${last}"`);
    try {
      const tools = await withTimeout(client.listTools(), 60_000, "tools/list");
      return tools.length ? { tools: tools.length } : { why: "tools/list answered no tool" };
    } finally {
      await client.close();
    }
  } catch (error) {
    return { why: error instanceof Error ? error.message : String(error) };
  }
}

export async function install(ctx: Pr7Context): Promise<OrgMeasure> {
  const lines: MeasureLine[] = [];
  let started = 0;
  const kits = ctx.gateKits(ctx.gate.installKits);
  for (const specId of kits) {
    const kit = await ctx.kit(specId);
    if (!kit.ok) {
      lines.push(failedKitLine(kit));
      continue;
    }
    requireKitFile(kit, "agent/table/index.json", "the PR 7 kit whose README prints the MCP install command");
    const result = await tryInstall(ctx, kit);
    if (!result.why) started += 1;
    lines.push({ key: specId, n: 1, successes: result.why ? 0 : 1, detail: result.why ?? `${result.tools} tools listed` });
  }
  return proportion(started, kits.length, lines, ctx.subsetNotes());
}

// ------------------------------------------------------------------------------------------------
// G7-18: tool text against tools/list on the GitHub kit.

export interface ToolTextLabels {
  schema: "bench.labels.tool-text/v1";
  tools: Array<{ key: string; inputs: Array<{ field: string; producer: string | null }>; object: string; verb: string }>;
}

const VERB_FORMS: Record<string, string[]> = {
  list: ["list", "lists", "listing", "lists all"],
  get: ["get", "gets", "retrieve", "retrieves", "fetch", "fetches", "return", "returns", "read", "reads", "show", "shows", "look up", "looks up"],
  create: ["create", "creates", "add", "adds", "make", "makes", "open", "opens", "start", "starts"],
  update: ["update", "updates", "edit", "edits", "modify", "modifies", "change", "changes", "set", "sets"],
  delete: ["delete", "deletes", "remove", "removes"],
  replace: ["replace", "replaces", "set", "sets"],
  search: ["search", "searches", "find", "finds"],
};

const wordsOf = (text: string): string => ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

/** True when the description names the object (singular or plural) and the verb (or a form of it). */
export function descriptionNames(description: string, object: string, verb: string): boolean {
  const text = wordsOf(description);
  const base = wordsOf(object).trim();
  const objects = new Set([base, `${base}s`, `${base}es`, base.replace(/y$/, "ies"), base.replace(/s$/, ""), base.replace(/ies$/, "y")]);
  const verbs = VERB_FORMS[verb] ?? [verb, `${verb}s`, `${verb}es`, `${verb.replace(/e$/, "")}ing`];
  return [...objects].some((form) => form && text.includes(` ${form} `)) && verbs.some((form) => text.includes(` ${wordsOf(form).trim()} `));
}

interface TextJudgement {
  /** Why the github kit could not be judged (its generate failed): the rows are not met. */
  failed?: string;
  found: number;
  wrongDescriptions: string[];
  called: number;
  wrongHints: string[];
  notCalled: string[];
}

function judgeToolText(ctx: Pr7Context): Promise<TextJudgement> {
  return ctx.once("tool-text", async () => {
    const labels = ctx.label<ToolTextLabels>(ctx.gate.labels.toolText, "bench.labels.tool-text/v1");
    const kit = await ctx.kit(ctx.oneKit("github"));
    const out: TextJudgement = { found: 0, wrongDescriptions: [], called: 0, wrongHints: [], notCalled: [] };
    if (!kit.ok) return { ...out, failed: failedKitLine(kit).detail ?? "generate failed" };
    requireKitFile(kit, "examples/catalog.yaml", "the examples the 404 calls start from");
    const catalog = readCatalog(kit.dir)!;
    const keyOf = toolKeys(kit.dir, readTable(kit.dir));
    await withServer(async (server) => {
      const env = kitEnv(identityOf(kit.dir), server.url, ctx.scratch("tool-text"));
      const session = await openMcp(kitBin(kit), ["--mode", "tools"], env);
      try {
        const tools = await listTools(session);
        const toolByRoute = new Map(tools.map((tool) => [routeOf(keyOf(tool) ?? ""), tool]));
        const names = tools.map((tool) => String(tool.name));
        const producerTool = (producer: string): string | undefined => (producer.includes(" ") ? (toolByRoute.get(routeOf(producer))?.name as string | undefined) : producer);
        for (const label of labels.tools) {
          const tool = toolByRoute.get(routeOf(label.key));
          if (!tool) {
            out.wrongDescriptions.push(`${label.key}: no tool`);
            continue;
          }
          out.found += 1;
          if (!descriptionNames(String(tool.description ?? ""), label.object, label.verb)) out.wrongDescriptions.push(`${String(tool.name)}: not "${label.verb} ${label.object}"`);
          const example = entriesFor(catalog, label.key).map((entry) => mcpExample(kit.dir, entry)).find((found) => found?.tool === tool.name);
          if (!example) {
            out.notCalled.push(`${String(tool.name)} (no example)`);
            continue;
          }
          const { value, wire } = await windowed(server, `text-${out.called + out.notCalled.length}`, () => session.request("tools/call", { name: String(tool.name), arguments: example.arguments }));
          if (!wire.length) {
            out.notCalled.push(`${String(tool.name)} (refused before the wire)`);
            continue;
          }
          out.called += 1;
          const text = resultText(value.result);
          const named = names.filter((name) => name !== tool.name && new RegExp(`(^|[^\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\w-])`).test(text));
          const allowed = new Set(label.inputs.map((input) => (input.producer ? producerTool(input.producer) : undefined)).filter((name): name is string => Boolean(name)));
          const wrong = named.filter((name) => !allowed.has(name));
          if (wrong.length) out.wrongHints.push(`${String(tool.name)} points at ${wrong.join(", ")}`);
        }
      } finally {
        await session.close();
      }
    }, { fallback: { status: 404, headers: { "content-type": "application/json" }, body: { json: { message: "Not Found", documentation_url: "https://docs.github.com/rest" } } } });
    return out;
  });
}

function kitBin(kit: KitHandle): string {
  const path = join(kit.dir, "bin", `${identityOf(kit.dir).bins?.mcp ?? ""}.mjs`);
  if (!existsSync(path)) throw new CannotScore(`not measured: the ${kit.specId} kit has no MCP launcher ${path}`);
  return path;
}

/** G7-18.hints: called labeled tools whose 404 result names a tool that is not a labeled producer. */
export async function toolHints(ctx: Pr7Context): Promise<OrgMeasure> {
  const judged = await judgeToolText(ctx);
  if (judged.failed) return proportion(0, 0, [{ key: "github", n: 0, detail: judged.failed }], ["the github kit did not generate: not met"]);
  const notes = [...ctx.subsetNotes(), "the share is of wrong hints: a smaller value is better"];
  if (judged.notCalled.length) notes.push(`${judged.notCalled.length} labeled tools not called: ${judged.notCalled.slice(0, 3).join(", ")}`);
  const measure = proportion(judged.wrongHints.length, judged.called, [{ key: "wrong 404 hint targets", n: judged.called, successes: judged.wrongHints.length, ...(judged.wrongHints.length ? { detail: judged.wrongHints.slice(0, 3).join("; ") } : {}) }], notes);
  return measure;
}

/** G7-18.descriptions: labeled tools whose description does not name the labeled object and verb. */
export async function toolDescriptions(ctx: Pr7Context): Promise<OrgMeasure> {
  const judged = await judgeToolText(ctx);
  if (judged.failed) return proportion(0, 0, [{ key: "github", n: 0, detail: judged.failed }], ["the github kit did not generate: not met"]);
  const n = judged.found + judged.wrongDescriptions.filter((entry) => entry.endsWith(": no tool")).length;
  return proportion(judged.wrongDescriptions.length, n, [{ key: "wrong descriptions", n, successes: judged.wrongDescriptions.length, ...(judged.wrongDescriptions.length ? { detail: judged.wrongDescriptions.slice(0, 3).join("; ") } : {}) }], [...ctx.subsetNotes(), "the share is of wrong descriptions: a smaller value is better; a labeled operation with no tool counts as wrong"]);
}

