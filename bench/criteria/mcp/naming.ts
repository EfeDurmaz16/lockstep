// mcp section 4.2, naming: N1 (name regex, unique, one case style, word boundaries kept), N2 (a
// service prefix), N3 (unique human titles), N4 (renames keep an alias, deprecated tools leave the list).
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { operationOf, regenerate } from "./regen.js";
import { ref } from "./refs.js";
import { noServer } from "./shape.js";
import { brandWords } from "./scope.js";
import { operationSurface, routeFor, withMcp, type McpTool } from "./support.js";

const NAME = /^[A-Za-z0-9_.-]{1,128}$/;

function caseStyle(name: string): "snake" | "camel" | "kebab" | "dotted" | "mixed" {
  const body = name.replace(/[0-9]/g, "");
  if (/^[a-z_]+$/.test(body)) return "snake";
  if (/^[a-z][a-zA-Z]*$/.test(body)) return "camel";
  if (/^[a-z-]+$/.test(body)) return "kebab";
  if (/^[a-z.]+$/.test(body)) return "dotted";
  return "mixed";
}

/** "listItems" -> ["list", "items"]; "createAmountUpdates" -> ["create", "amount", "updates"]. */
export function camelWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

export const n1 = defineCriterion({
  id: "mcp/N1",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.spec("docs/specification/2026-07-28/server/tools.mdx", 311, "tool name characters"), ref.sentry("docs/contributing/tool-responses.md", 285, "metadata linter name regex")],
  applies: noServer,
  async run(ctx) {
    const surface = await operationSurface(ctx);
    const tools = surface?.tools ?? (await withMcp(ctx, {}, (session) => session.tools()));
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${tools.length} tools${surface?.args.length ? ` with ${surface.args.join(" ")}` : ""}` }];
    const bad = tools.filter((tool) => !NAME.test(tool.name)).map((tool) => tool.name);
    const seen = new Map<string, number>();
    for (const tool of tools) seen.set(tool.name, (seen.get(tool.name) ?? 0) + 1);
    const dupes = [...seen].filter(([, count]) => count > 1).map(([name]) => name);
    const styles = new Map<string, string[]>();
    for (const tool of tools) styles.set(caseStyle(tool.name), [...(styles.get(caseStyle(tool.name)) ?? []), tool.name]);
    const mixed = styles.get("mixed") ?? [];
    const failures = [...(bad.length ? [`${bad.length} names break the regex (${bad.slice(0, 3).join(", ")})`] : []), ...(dupes.length ? [`duplicate names ${dupes.slice(0, 3).join(", ")}`] : []), ...(mixed.length || styles.size > 1 ? [`case styles ${[...styles.keys()].join(", ")} (${mixed.slice(0, 3).join(", ")})`] : [])];
    // Word boundaries: the words of the SDK method name appear in order, joined by the separator.
    const lost: string[] = [];
    for (const row of ctx.subject.manifest?.operations ?? []) {
      const tool = surface?.byKey.get(row.key);
      const method = row.ts?.kind === "ts" ? row.ts.path[row.ts.path.length - 1] : undefined;
      if (!tool || !method) continue;
      const words = camelWords(method);
      const parts = camelWords(tool.name);
      const joined = parts.join(" ");
      if (words.length > 1 && !joined.includes(words.join(" "))) lost.push(`${method} -> ${tool.name}`);
    }
    if (lost.length) evidence.push({ kind: "result", summary: `word boundaries lost: ${lost.slice(0, 5).join(", ")}` });
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    if (lost.length) return ctx.partial(`names are valid, unique and ${[...styles.keys()][0]}; ${lost.length} lose the spec's word boundaries (${lost.slice(0, 3).join(", ")})`, evidence);
    return ctx.pass(`${tools.length} names are valid, unique, one case style (${[...styles.keys()][0]}), word boundaries kept`, evidence);
  },
  redFixtures: [
    {
      id: "mixed-case",
      describe: "one tool name switches to camelCase",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "harbor_orders_list_items", "harbor_orders_listItems", "a mixed-case tool name"));
      },
    },
  ],
});

export const n2 = defineCriterion({
  id: "mcp/N2",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("tools/typescript/src/shared/tools.ts", undefined, "stripe_api_search style service prefix"), ref.sentry("docs/contributing/adding-tools.md", undefined, "search_sentry_tools")],
  applies: noServer,
  async run(ctx) {
    const tools = await withMcp(ctx, {}, (session) => session.tools());
    if (!tools.length) return ctx.fail("the server lists no tools");
    // v2: the prefix the rule asks for is the service's name (a brand word of the API, its package or its
    // bin), not whatever first word most tools share: verb-first names (get_, find_) share a word too.
    const brand = brandWords(ctx);
    const prefixOf = (name: string): string | undefined => brand.find((word) => new RegExp(`^${word}[_.-]`, "i").test(name));
    const prefixed = tools.filter((tool) => prefixOf(tool.name));
    const without = tools.filter((tool) => !prefixOf(tool.name)).map((tool) => tool.name);
    const firstWords = new Map<string, number>();
    for (const tool of tools) firstWords.set(tool.name.split(/[_.-]/)[0]!.toLowerCase(), (firstWords.get(tool.name.split(/[_.-]/)[0]!.toLowerCase()) ?? 0) + 1);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `service words ${brand.join(", ") || "none"}; ${prefixed.length} of ${tools.length} tools start with one; first words: ${[...firstWords].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([word, count]) => `${word} x${count}`).join(", ")}` }];
    if (!brand.length) return ctx.unknown("the subject names no service (API name, package or bin) to check the prefix against", evidence);
    if (!prefixed.length) return ctx.fail(`no tool starts with the service name (${brand.join(", ")}): ${without.slice(0, 4).join(", ")}`, evidence);
    if (without.length) return ctx.fail(`${without.length} of ${tools.length} tools lack the service prefix (${without.slice(0, 4).join(", ")})`, evidence);
    return ctx.pass(`all ${tools.length} tools start with the service prefix ${prefixOf(tools[0]!.name)}_`, evidence);
  },
  redFixtures: [
    {
      id: "unprefixed-tool",
      describe: "one tool loses the service prefix",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "harbor_health_get", "health_get", "a tool without the service prefix"));
      },
    },
  ],
});

function titleOf(tool: McpTool): string | undefined {
  const title = tool.title ?? (typeof tool.annotations?.title === "string" ? tool.annotations.title : undefined);
  return title?.trim() || undefined;
}

export const n3 = defineCriterion({
  id: "mcp/N3",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("docs/contributing/tool-responses.md", 297, "unique non-empty title enforced")],
  applies: noServer,
  async run(ctx) {
    const surface = await operationSurface(ctx);
    const tools = surface?.tools ?? (await withMcp(ctx, {}, (session) => session.tools()));
    const untitled = tools.filter((tool) => !titleOf(tool)).map((tool) => tool.name);
    const byTitle = new Map<string, string[]>();
    for (const tool of tools) if (titleOf(tool)) byTitle.set(titleOf(tool)!.toLowerCase(), [...(byTitle.get(titleOf(tool)!.toLowerCase()) ?? []), tool.name]);
    const dupes = [...byTitle].filter(([, names]) => names.length > 1);
    const machine = tools.filter((tool) => titleOf(tool) && /^[a-z0-9_.-]+$/.test(titleOf(tool)!) && /[_.]/.test(titleOf(tool)!)).map((tool) => tool.name);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${tools.length} tools, ${untitled.length} untitled, ${dupes.length} shared titles, ${machine.length} identifier-like titles` }];
    if (untitled.length || dupes.length) return ctx.fail([untitled.length ? `${untitled.length} untitled (${untitled.slice(0, 3).join(", ")})` : "", dupes.length ? `shared titles: ${dupes.slice(0, 3).map(([title, names]) => `"${title}" on ${names.join(", ")}`).join("; ")}` : ""].filter(Boolean).join("; "), evidence);
    if (machine.length) return ctx.partial(`${machine.length} titles read as identifiers (${machine.slice(0, 3).join(", ")})`, evidence);
    return ctx.pass(`all ${tools.length} tools have a unique human title`, evidence);
  },
  redFixtures: [
    {
      id: "shared-title",
      describe: "two tools carry the same title",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "Fetch a customer", "Fetch an order", "the customer get tool takes the order get tool's title"));
      },
    },
  ],
});

export const n4 = defineCriterion({
  id: "mcp/N4",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("docs/tool-renaming.md", undefined, "deprecated tool aliases"), ref.github("pkg/github/deprecated_tool_aliases.go"), ref.sentry("docs/contributing/adding-tools.md", 10, "deprecated tools leave tools/list")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    return ctx.role("get") || ctx.role("list") ? true : { na: "the API has no get or list operation to rename" };
  },
  async run(ctx) {
    // v2: an exemplar is judged too. A published server has no generator to rename an operation with,
    // so the rename needs two releases of it: unknown, not left out (left out made the area ungraded).
    if (!ctx.subject.lockstepCli) return ctx.unknown("no generator to rename an operation with; a rename check on a published server needs two of its releases");
    const renamed = (ctx.role("get") ?? ctx.role("list"))!;
    const deprecated = ctx.role("list") && ctx.role("list")!.opKey !== renamed.opKey ? ctx.role("list")! : ctx.role("create");
    const evidence: EvidenceRef[] = [];
    const route = await withMcp(ctx, {}, (session) => routeFor(ctx, session, renamed.opKey));
    const row = ctx.subject.manifest?.operations.find((candidate) => candidate.key === renamed.opKey);
    if (!route || !row) return ctx.unknown(`no tool runs ${renamed.opKey} on the default surface`);
    const oldName = route.tool;
    const regen = await regenerate(ctx, "n4", (doc) => {
      const op = operationOf(doc, renamed.opKey);
      const id = String(op?.operationId ?? row.operationId);
      if (op) op.operationId = `lookup${id.charAt(0).toUpperCase()}${id.slice(1)}`;
      const dep = deprecated ? operationOf(doc, deprecated.opKey) : undefined;
      if (dep) dep.deprecated = true;
    });
    if ("unknown" in regen) return ctx.unknown(regen.unknown);
    const call = await withMcp(ctx, { root: regen.dir }, async (session) => session.call(oldName, route.args(renamed.args), { script: { steps: [{ match: renamed.match, respond: [renamed.ok()] }] } }));
    const surface = await operationSurface(ctx, { root: regen.dir, ...(regen.manifest ? { manifest: regen.manifest } : {}) });
    const listedNames = new Set((surface?.tools ?? []).map((tool) => tool.name));
    const depListed = deprecated && surface ? surface.byKey.has(deprecated.opKey) : undefined;
    const newRow = regen.manifest?.operations.find((candidate) => candidate.key === renamed.opKey);
    const newName = newRow?.mcp?.kind === "mcp" && newRow.mcp.mode === "tool" ? newRow.mcp.tool : undefined;
    const stillListed = route.via === "direct" && listedNames.has(oldName);
    const resolves = Boolean(call.result) && !call.result?.isError && !call.error && call.wire.length > 0;
    evidence.push({ kind: "result", summary: `after renaming the operationId of ${renamed.opKey}: the tool is now ${newName ?? "?"}; ${oldName} ${stillListed ? "still listed" : "not listed"}, calling it ${resolves ? "reached the API" : `gave ${call.error?.message ?? (call.result?.isError ? "an error result" : "no API request")}`}` });
    evidence.push({ kind: "result", summary: `deprecated ${deprecated?.opKey ?? "(none)"}: ${depListed === undefined ? "not checked" : depListed ? "still in the operation tools" : "left the operation tools"}` });
    if (newName === oldName && route.via === "direct") evidence.push({ kind: "result", summary: "the tool name did not change with the operationId (names are frozen)" });
    const renameOk = stillListed || resolves;
    const deprecateOk = depListed === false;
    if (renameOk && deprecateOk) return ctx.pass("a renamed operation keeps its old tool name callable and a deprecated operation leaves tools/list", evidence);
    if (renameOk || deprecateOk) return ctx.partial(renameOk ? "the old tool name still resolves, but the deprecated tool stays in tools/list" : "the deprecated tool leaves tools/list, but a renamed operation breaks its old tool name", evidence);
    return ctx.fail(`renaming the operationId breaks ${oldName} with no alias, and the deprecated tool stays listed`, evidence);
  },
  redFixtures: [
    {
      id: "rename-breaks",
      describe: "a generator build whose kit breaks tool names on rename (the base kit, which has no alias table)",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "export const GROUPS = JSON.parse(", "export const GROUPS_BENCH = 1;\nexport const GROUPS = JSON.parse(", "mark the copy (the rename itself is applied by the criterion)"));
      },
    },
  ],
});

export const namingCriteria = [n1, n2, n3, n4];
