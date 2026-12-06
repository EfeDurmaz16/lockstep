// Gate rows that read one kit's contract files (design-pr7.md 9.3): G7-09 and G7-10 the GitHub CLI
// verbs from cli-surface.json, G7-14 the size of the GitHub MCP server's table and entry files.
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { listFiles } from "../../core/paths.js";
import type { MeasureLine, OrgMeasure } from "../../truth/tools/org.js";
import { count, proportion } from "../pr6/context.js";
import { failedKitLine, type Pr7Context } from "./context.js";
import { binOf, readCliSurface, requireKitFile, type CliCommandView } from "./kit.js";

/** The standard verbs of design 5.5 (rule "kind"), plus replace and search as the gate names them. */
export const STANDARD_VERBS: ReadonlySet<string> = new Set(["list", "get", "create", "update", "delete", "replace", "search"]);

/** The route's last segment when it is a literal that follows a path parameter, kebab and lower case. */
export function pathAction(key: string): string | undefined {
  const path = key.slice(key.indexOf(" ") + 1).split("?")[0]!;
  const segments = path.split("/").filter(Boolean);
  const last = segments.at(-1);
  const before = segments.at(-2);
  if (!last || !before || last.startsWith("{") || !before.startsWith("{")) return undefined;
  return last
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[_\s]+/g, "-")
    .toLowerCase();
}

/** True when the verb is one word and equals the path action as written or in a singular form. */
export function isPathActionVerb(verb: string, key: string): boolean {
  if (verb.includes("-")) return false;
  const action = pathAction(key);
  if (!action || action.includes("-")) return false;
  const forms = new Set([action, action.replace(/ies$/, "y"), action.replace(/es$/, ""), action.replace(/s$/, "")]);
  return forms.has(verb);
}

export const leafVerb = (command: CliCommandView): string => command.path.at(-1) ?? "";
export const verbWords = (verb: string): number => verb.split("-").filter(Boolean).length;

async function githubCommands(ctx: Pr7Context): Promise<{ commands?: CliCommandView[]; line?: MeasureLine }> {
  const kit = await ctx.kit(ctx.oneKit("github"));
  if (!kit.ok) return { line: failedKitLine(kit) };
  requireKitFile(kit, "cli-surface.json", "the CLI section of the surface contract");
  return { commands: readCliSurface(kit.dir)! };
}

/** G7-09: leaf commands whose verb is standard or a one-word path action, over all leaf commands. */
export async function standardVerbs(ctx: Pr7Context): Promise<OrgMeasure> {
  const { commands, line } = await githubCommands(ctx);
  if (!commands) return proportion(0, 0, [line!], ["the github kit did not generate: not met"]);
  let standard = 0;
  let action = 0;
  const others = new Map<string, number>();
  for (const command of commands) {
    const verb = leafVerb(command);
    if (STANDARD_VERBS.has(verb)) standard += 1;
    else if (isPathActionVerb(verb, command.key)) action += 1;
    else others.set(verb, (others.get(verb) ?? 0) + 1);
  }
  const top = [...others].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([verb, n]) => `${verb} ${n}`);
  return proportion(standard + action, commands.length, [
    { key: "standard verb", n: commands.length, successes: standard },
    { key: "one-word path action", n: commands.length, successes: action },
    { key: "other verbs", n: commands.length - standard - action, detail: top.join(", ") },
  ], ctx.subsetNotes());
}

/** G7-10: leaf verbs of four or more words. */
export async function longVerbs(ctx: Pr7Context): Promise<OrgMeasure> {
  const { commands, line } = await githubCommands(ctx);
  if (!commands) return count(Number.NaN, [line!], ["the github kit did not generate: not met"]);
  const long = commands.filter((command) => verbWords(leafVerb(command)) >= 4);
  const longest = [...long].sort((a, b) => leafVerb(b).length - leafVerb(a).length).slice(0, 3).map((command) => command.path.join(" "));
  return count(long.length, [{ key: "leaf commands", n: commands.length }, { key: "verbs of 4 or more words", n: long.length, ...(longest.length ? { detail: `longest: ${longest.join("; ")}` } : {}) }], ctx.subsetNotes());
}

/** G7-14: MB of agent/table/** plus the MCP entry files of the GitHub kit. */
export async function mcpSize(ctx: Pr7Context): Promise<OrgMeasure> {
  const kit = await ctx.kit(ctx.oneKit("github"));
  if (!kit.ok) return count(Number.NaN, [failedKitLine(kit)], ["the github kit did not generate: not met"]);
  requireKitFile(kit, "agent/table/index.json", "the kit table");
  const table = join(kit.dir, "agent", "table");
  const tableBytes = listFiles(table).reduce((sum, rel) => sum + statSync(join(table, rel)).size, 0);
  const entries = listFiles(join(kit.dir, "agent"), (rel) => rel.includes("/"))
    .filter((rel) => /^mcp-server\.[cm]?[jt]s$/.test(rel))
    .map((rel) => join(kit.dir, "agent", rel));
  const bin = binOf(kit.dir, "mcp");
  if (bin) entries.push(bin.path);
  const entryBytes = entries.filter((path) => existsSync(path)).reduce((sum, path) => sum + statSync(path).size, 0);
  const mb = (bytes: number): number => Number((bytes / 1e6).toFixed(3));
  return count(mb(tableBytes + entryBytes), [
    { key: "agent/table/**", n: listFiles(table).length, value: mb(tableBytes), detail: `${tableBytes} bytes` },
    { key: "MCP entry files", n: entries.length, value: mb(entryBytes), detail: entries.map((path) => path.slice(kit.dir.length + 1)).join(", ") || "none found" },
  ], ["MB is 10^6 bytes", ...ctx.subsetNotes()]);
}
