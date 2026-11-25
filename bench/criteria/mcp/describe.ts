// mcp section 4.3, descriptions and docs: D1 (tool descriptions name the right object in user words),
// D2 (every parameter described), D3 (server instructions and serverInfo), D4 (one-command install per
// client in the README), D5 (skills with Agent Skills frontmatter).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import { readIr } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { camelWords } from "./naming.js";
import { kitSpec } from "./regen.js";
import { ref } from "./refs.js";
import { packageInfo, repoScopeGap, repoTree, serverDocs } from "./scope.js";
import { noServer } from "./shape.js";
import { isMetaTool, operationSurface, withMcp, type JsonSchema, type McpTool } from "./support.js";

export function singular(word: string): string {
  const lower = word.toLowerCase();
  if (lower.endsWith("ies") && lower.length > 4) return `${lower.slice(0, -3)}y`;
  if (lower.endsWith("sses")) return lower.slice(0, -2);
  if (lower.endsWith("s") && !lower.endsWith("ss") && lower.length > 3) return lower.slice(0, -1);
  return lower;
}

/** Literal path segments of an operation key, as singular words: "GET /v1/orders/{id}/items" -> [["order"], ["item"]]. */
export function pathNouns(opKey: string): string[][] {
  const path = opKey.split(" ")[1] ?? "";
  return path
    .split("/")
    .filter((segment) => segment && !segment.startsWith("{") && !/^v\d+$/i.test(segment) && segment !== "api")
    .map((segment) => camelWords(segment).map(singular));
}

const VERB_OBJECT = /\b(?:create|creates|add|adds|list|lists|enumerate|find|fetch|fetches|read|reads|get|gets|retrieve|retrieves|update|updates|change|changes|delete|deletes|remove|removes|cancel|cancels|send|sends)\s+([^.;:]{1,80})/gi;
/** A last path segment that is an action, not a collection: the object is the parent resource. */
const ACTION_LEAF = /^(duplicate|send|verify|cancel|reply|forward|archive|restore|publish|activate|deactivate|refresh|reset|rotate|test|start|stop|retry|resend|reboot|poweroff|poweron|shutdown|merge|close|open|lock|unlock|approve|reject|submit|claim|unsubscribe|subscribe)$/;
const STOP = new Set(["it", "them", "data", "item", "items", "value", "values", "page", "result", "results", "list", "one", "more"]);

interface Lint {
  tool: string;
  problems: string[];
  meaning: string[];
}

function lintDescription(tool: McpTool, opKey: string, apiNouns: Set<string>, specDescription: string | undefined): Lint {
  const text = (tool.description ?? "").trim();
  const problems: string[] = [];
  const meaning: string[] = [];
  if (!text) return { tool: tool.name, problems: ["no description"], meaning };
  if (text.length > 512) problems.push(`${text.length} chars, over 512`);
  if (/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/[\w{}/:.-]*/.test(text)) problems.push("HTTP route noise");
  const nouns = pathNouns(opKey);
  const head = text.slice(0, 120).toLowerCase();
  const own = nouns.flat();
  if (own.length && !own.some((noun) => head.includes(noun) || head.includes(noun.slice(0, Math.max(4, noun.length - 1))))) problems.push(`no resource noun (${own.join(", ")}) in the first 120 chars`);
  const props = Object.keys(tool.inputSchema?.properties ?? {}).filter((name) => name.length > 2 && !["body", "fields", "cursor", "limit"].includes(name));
  // Examples are not prose: a field named in an example call is not a field list (v2: <examples> blocks and fences too).
  const prose = text.split(/Examples?:|<examples>|```/i)[0]!;
  const listed = props.filter((name) => new RegExp(`\\b${name.replace(/[^A-Za-z0-9_]/g, "")}\\b`).test(prose));
  if (listed.length >= 4) problems.push(`lists ${listed.length} input fields`);
  if (specDescription) {
    const probe = specDescription.replace(/[`*_#>[\]()]/g, "").replace(/\s+/g, " ").trim().slice(0, 40).toLowerCase();
    const flat = text.replace(/[`*_#>[\]()]/g, "").replace(/\s+/g, " ").toLowerCase();
    if (probe.length >= 20 && !flat.includes(probe)) problems.push("the spec's description is not used");
  }
  // Meaning: an action verb whose object phrase names another API resource and not this operation's own.
  const leaf = nouns[nouns.length - 1] ?? [];
  const parent = nouns[nouns.length - 2] ?? [];
  const objects = new Set([...leaf, ...(ACTION_LEAF.test(leaf.join(" ")) || leaf.length === 0 ? parent : [])]);
  for (const match of prose.matchAll(VERB_OBJECT)) {
    const phrase = match[1]!.split(/\b(?:of|for|in|on|when|with|to|by|from|that|which|so)\b|[.,;:]/)[0]!.toLowerCase();
    const words = phrase.split(/[^a-z-]+/).filter(Boolean).map(singular);
    if (!words.length || words.some((word) => objects.has(word))) continue;
    const other = words.find((word) => apiNouns.has(word) && !STOP.has(word));
    if (other) meaning.push(`"${match[0].trim().slice(0, 60)}" names ${other}; the operation acts on ${[...objects].join(" ")}`);
  }
  return { tool: tool.name, problems, meaning };
}

export const d1 = defineCriterion({
  id: "mcp/D1",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("docs/contributing/adding-tools.md", 160, "120-char cut, 512 max, do not name input fields"), ref.github("pkg/github/__toolsnaps__/list_issues.snap", 7, "pagination usage in the description")],
  applies: noServer,
  async run(ctx) {
    const surface = await operationSurface(ctx);
    if (!surface || !surface.byKey.size) return ctx.unknown("no per-operation tools were reached to read their descriptions");
    const apiNouns = new Set((ctx.subject.manifest?.operations ?? []).flatMap((row) => pathNouns(row.key).flat()));
    const ir = readIr(ctx.subject.root);
    const irOps = ir?.resources.flatMap((resource) => resource.operations) ?? [];
    const lints: Lint[] = [];
    for (const [key, tool] of surface.byKey) {
      const [method, path] = key.split("#")[0]!.split(" ");
      const op = irOps.find((candidate) => candidate.method.toUpperCase() === method && candidate.path === path) as { summary?: string; description?: string } | undefined;
      const description = op?.description && op.description !== op.summary ? op.description : undefined;
      lints.push(lintDescription(tool, key, apiNouns, description));
    }
    // v2: the rule is about every tool. The tools of the same list that no binding names (an exemplar
    // binds a few of its many) get the checks that need no operation: present, 512 chars, no route noise, no field list.
    const bound = new Set([...surface.byKey.values()].map((tool) => tool.name));
    const others = surface.tools.filter((tool) => !bound.has(tool.name) && !isMetaTool(tool));
    for (const tool of others) lints.push(lintDescription(tool, "", new Set(), undefined));
    const broken = lints.filter((lint) => lint.problems.length);
    const wrong = lints.filter((lint) => lint.meaning.length);
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `${surface.byKey.size} operation tools${surface.args.length ? ` (with ${surface.args.join(" ")})` : ""} and ${others.length} other listed tools: ${broken.length} fail the lint, ${wrong.length} name another object` },
      ...broken.slice(0, 5).map((lint) => ({ kind: "text" as const, summary: `${lint.tool}: ${lint.problems.join("; ")}` })),
      ...wrong.slice(0, 5).map((lint) => ({ kind: "text" as const, summary: `${lint.tool}: ${lint.meaning[0]}` })),
    ];
    const empty = lints.filter((lint) => lint.problems.includes("no description")).length;
    if (empty * 4 >= lints.length || broken.length * 4 >= lints.length * 3) return ctx.fail(`${broken.length} of ${lints.length} descriptions fail the lint (${empty} empty)`, evidence);
    if (broken.length || wrong.length) return ctx.partial(`${broken.length} of ${lints.length} descriptions fail the lint and ${wrong.length} name the wrong object`, evidence);
    return ctx.pass(`${lints.length} descriptions pass the lint and name the operation's own object`, evidence);
  },
  redFixtures: [
    {
      id: "route-noise",
      describe: "every description becomes the HTTP route",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "        description: row.description,\n", '        description: row.method + " " + row.path,\n', "descriptions are the method and path"));
      },
    },
  ],
});

interface PropertyCount {
  total: number;
  described: number;
  long: string[];
  repeats: string[];
  undescribed: string[];
}

/** A property's description: its own, else the one on its non-null anyOf or oneOf branch (how zod writes an optional nullable field). */
function descriptionOf(schema: JsonSchema): string {
  if (typeof schema.description === "string" && schema.description.trim()) return schema.description.trim();
  for (const branch of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) if (branch.type !== "null" && typeof branch.description === "string" && branch.description.trim()) return branch.description.trim();
  return "";
}

function countProperties(schema: JsonSchema | undefined, path: string, out: PropertyCount, depth = 0): PropertyCount {
  if (!schema || depth > 8) return out;
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    const where = path ? `${path}.${name}` : name;
    out.total += 1;
    const description = descriptionOf(child);
    if (description) {
      out.described += 1;
      if (description.length > 256) out.long.push(where);
      const values = (child.enum ?? []).map(String);
      if (values.length >= 3 && values.every((value) => description.includes(value))) out.repeats.push(where);
    } else if (out.undescribed.length < 50) out.undescribed.push(where);
    countProperties(child, where, out, depth + 1);
    if (child.items) countProperties(child.items, `${where}[]`, out, depth + 1);
  }
  return out;
}

/** Parameters and top-level body properties the spec itself describes (resolving local $refs once). */
function specDescribed(root: string): number | undefined {
  const spec = kitSpec(root);
  if (!spec) return undefined;
  const doc = (spec.json ? JSON.parse(spec.text) : parse(spec.text)) as Record<string, any>;
  const resolve = (node: any): any => (node && typeof node.$ref === "string" ? node.$ref.split("/").slice(1).reduce((acc: any, key: string) => acc?.[key], doc) : node);
  let count = 0;
  for (const item of Object.values((doc.paths ?? {}) as Record<string, any>)) {
    for (const [method, op] of Object.entries(item ?? {})) {
      if (!/^(get|post|put|patch|delete|head|options)$/.test(method) || !op) continue;
      for (const param of [...(item.parameters ?? []), ...((op as any).parameters ?? [])]) if (resolve(param)?.description) count += 1;
      const content = resolve((op as any).requestBody)?.content ?? {};
      const schema = resolve((Object.values(content)[0] as any)?.schema);
      for (const property of Object.values(schema?.properties ?? {})) if (resolve(property)?.description) count += 1;
    }
  }
  return count;
}

export const d2 = defineCriterion({
  id: "mcp/D2",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("docs/contributing/adding-tools.md", 183, "parameter descriptions"), ref.github("pkg/github/__toolsnaps__/list_issues.snap", undefined, "direction: rules on the dependent field")],
  applies: noServer,
  async run(ctx) {
    const surface = await operationSurface(ctx);
    if (!surface || !surface.byKey.size) return ctx.unknown("no per-operation tools were reached to read their schemas");
    const count: PropertyCount = { total: 0, described: 0, long: [], repeats: [], undescribed: [] };
    // v2: every operation tool of the list, bound or not (an exemplar binds a few of its many tools).
    const bound = new Set([...surface.byKey.values()].map((tool) => tool.name));
    const tools = [...surface.byKey.values(), ...surface.tools.filter((tool) => !bound.has(tool.name) && !isMetaTool(tool))];
    for (const tool of tools) countProperties(tool.inputSchema, tool.name, count);
    const spec = specDescribed(ctx.subject.root);
    const evidence: EvidenceRef[] = [
      { kind: "result", summary: `${count.described} of ${count.total} input properties of ${tools.length} tools described (nested included); the spec describes ${spec ?? "?"} parameters and top-level body fields` },
      ...(count.undescribed.length ? [{ kind: "text" as const, summary: `undescribed: ${count.undescribed.slice(0, 8).join(", ")}` }] : []),
    ];
    if (count.total === 0) return ctx.unknown("the operation tools declare no input properties", evidence);
    if (count.described === 0 || (spec !== undefined && spec > 0 && count.described * 2 < spec)) return ctx.fail(`${count.described} of ${count.total} properties described, while the spec describes ${spec ?? 0}`, evidence);
    const flaws = [...(count.described < count.total ? [`${count.total - count.described} undescribed`] : []), ...(count.long.length ? [`${count.long.length} over 256 chars`] : []), ...(count.repeats.length ? [`${count.repeats.length} repeat their enum list`] : [])];
    if (flaws.length) return ctx.partial(`${count.described} of ${count.total} properties described; ${flaws.join(", ")}`, evidence);
    return ctx.pass(`all ${count.total} input properties carry a description under 256 chars`, evidence);
  },
  redFixtures: [
    {
      id: "no-param-docs",
      describe: "every property description is stripped from the tool schemas",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "resend" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", '\\"description\\":', '\\"bench_dropped\\":', "rename every description key in the operation table"));
      },
    },
  ],
});

export const d3 = defineCriterion({
  id: "mcp/D3",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("docs/mcp/harnesses.md", 57, "instructions load at session start"), ref.sentry("docs/contributing/tool-responses.md", 289, "serverInfo fields checked")],
  applies: noServer,
  async run(ctx) {
    let instructions: string | undefined;
    let info: Record<string, unknown> = {};
    await withMcp(ctx, { era: "modern" }, async (session) => {
      const reply = await session.request("server/discover", {});
      if (typeof reply?.result?.instructions === "string") instructions = reply.result.instructions;
      const meta = (reply?.result?._meta ?? {}) as Record<string, unknown>;
      info = (meta["io.modelcontextprotocol/serverInfo"] ?? reply?.result?.serverInfo ?? {}) as Record<string, unknown>;
    }).catch(() => undefined);
    // The initialize reply carries the same fields for older clients.
    const legacy = await withMcp(ctx, { era: "legacy" }, async (session) => session.handshake).catch(() => undefined);
    if (!instructions && typeof legacy?.instructions === "string") instructions = legacy.instructions;
    if (!Object.keys(info).length && legacy?.serverInfo) info = legacy.serverInfo as Record<string, unknown>;
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `instructions ${instructions ? `${instructions.length} chars: ${instructions.slice(0, 120)}` : "absent"}; serverInfo keys ${Object.keys(info).join(", ") || "none"}` }];
    if (!instructions) return ctx.fail("the server sends no instructions", evidence);
    const gaps: string[] = [];
    if (instructions.length > 1500) gaps.push(`instructions are ${instructions.length} chars, over 1,500`);
    if (/(^|\s)#{1,6}\s/.test(instructions)) gaps.push("instructions carry raw markdown headings");
    for (const key of ["name", "title", "version", "websiteUrl", "icons"]) if (info[key] === undefined) gaps.push(`serverInfo has no ${key}`);
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(`instructions in ${instructions.length} chars; serverInfo has name, title, version, websiteUrl, icons`, evidence);
  },
  redFixtures: [
    {
      id: "no-instructions",
      describe: "the server sends no instructions",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "export function instructionsFor(surface) {\n", "export function instructionsFor(surface) {\n    return undefined;\n", "instructions are never built"));
      },
    },
  ],
});

/** Markdown files a user reads first: README*, then any top-level *.md that talks about MCP. */
export function installDocs(root: string): Array<{ file: string; text: string }> {
  const files = listFiles(root).filter((file) => !file.includes("/") && /\.md$/i.test(file));
  const readme = files.filter((file) => /^readme/i.test(file));
  const mcp = files.filter((file) => !/^readme/i.test(file) && /mcp/i.test(file));
  return [...readme, ...mcp].map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }));
}

function decodeDeeplinkConfig(link: string): unknown {
  const config = /[?&]config=([^&\s)"'`]+)/.exec(link)?.[1];
  if (config) {
    try {
      return JSON.parse(Buffer.from(decodeURIComponent(config), "base64").toString("utf8"));
    } catch {
      try {
        return JSON.parse(decodeURIComponent(config));
      } catch {
        return undefined;
      }
    }
  }
  const query = link.split("?")[1];
  if (query) {
    try {
      return JSON.parse(decodeURIComponent(query));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export const d4 = defineCriterion({
  id: "mcp/D4",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("README.md", undefined, "install per client"), ref.vercel("README.md", undefined, "npx add-mcp")],
  applies: noServer,
  async run(ctx) {
    // v2: the docs of the package that ships the server (a published artifact unpacks under its own
    // folder), a generic config block in any client's shape, and the server named by bin or package.
    const docs = serverDocs(ctx);
    if (!docs.length) return ctx.fail("no README or MCP doc at the package root");
    const all = docs.map((doc) => doc.text).join("\n");
    const bin = ctx.subject.manifest?.packages.mcp?.bin;
    const pkgName = packageInfo(ctx)?.name;
    const clients: Record<string, boolean> = {
      "Claude Code": /claude mcp add\b/.test(all),
      Codex: /codex mcp add\b/.test(all),
      "Cursor deeplink": /cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install|cursor\.com\/install-mcp/.test(all),
      "VS Code deeplink": /vscode:mcp\/install|vscode-insiders:mcp\/install|vscode\.dev\/redirect\/mcp\/install/.test(all),
      "connector (Claude or ChatGPT)": /claude\.ai\/(settings\/)?connectors|chatgpt\.com\/.*connector|custom connector/i.test(all),
      "generic config block": /"(mcpServers|servers|mcp_servers)"\s*:/.test(all) || /\{\s*"command"\s*:\s*"[^"]+"\s*,\s*"args"\s*:/.test(all) || /\{\s*"type"\s*:\s*"(http|streamable-http)"\s*,\s*"url"\s*:/.test(all),
    };
    const links = [...all.matchAll(/(cursor:\/\/[^\s)"'`]+|vscode(?:-insiders)?:mcp\/install\?[^\s)"'`]+|https:\/\/[^\s)"'`]*vscode\.dev\/redirect\/mcp\/install\?[^\s)"'`]+)/g)].map((match) => match[1]!);
    const badLinks = links.filter((link) => decodeDeeplinkConfig(link) === undefined);
    const namesServer = bin || pkgName ? Boolean((bin && all.includes(bin)) || (pkgName && all.includes(pkgName))) : true;
    const readmeLinks = docs.find((doc) => /(^|\/)readme/i.test(doc.file));
    const readmeMentions = readmeLinks ? /claude mcp add|mcpServers|MCP\.md|"command"\s*:/i.test(readmeLinks.text) || Boolean(bin && readmeLinks.text.includes(bin)) || Boolean(pkgName && readmeLinks.text.includes(pkgName)) : false;
    const missing = Object.entries(clients).filter(([, present]) => !present).map(([name]) => name);
    const evidence: EvidenceRef[] = [
      { kind: "file", summary: `read ${docs.map((doc) => doc.file).join(", ")}; present: ${Object.entries(clients).filter(([, p]) => p).map(([n]) => n).join(", ") || "none"}` },
      { kind: "file", summary: `deeplinks ${links.length} (${badLinks.length} do not decode); server bin ${bin ?? "?"} ${namesServer ? "named" : "not named"}; README ${readmeMentions ? "points at the server" : "does not point at the server install"}` },
    ];
    const present = Object.values(clients).filter(Boolean).length;
    if (present === 0) return ctx.fail("no MCP install command or config block in the README or MCP docs", evidence);
    if (missing.length || badLinks.length || !namesServer || !readmeMentions) {
      return ctx.partial([missing.length ? `missing: ${missing.join(", ")}` : "", badLinks.length ? `${badLinks.length} deeplinks do not decode` : "", !namesServer ? "the commands do not name the server bin" : "", !readmeMentions ? "the README does not point at the server install" : ""].filter(Boolean).join("; "), evidence);
    }
    return ctx.pass("one-command installs for every major client, decodable deeplinks and a generic config block", evidence);
  },
  redFixtures: [
    {
      id: "no-install-docs",
      describe: "the MCP doc loses its install section and the README says nothing of the server",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("MCP.md", "# Harbor MCP server\n\nAsk your administrator.\n", "an MCP doc with no install path"));
      },
    },
  ],
});

/** YAML frontmatter of a markdown file, or undefined. */
export function frontmatter(text: string): Record<string, unknown> | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return undefined;
  try {
    const value = parse(match[1]!) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The agent-tool config dirs of a repository (.claude, .agents, .codex, .cursor, .github, ...): skills
 * there are for the agents that work on the repository, not skills the producer ships to its users.
 */
const CONTRIBUTOR_DIR = /(^|\/)\.(agents?|claude|codex|cursor|windsurf|gemini|opencode|github|vscode|devcontainer)\//;

/**
 * SKILL.md files the subject ships. v3 of D5: skills under a repository's own agent-tool config dirs
 * are left out (a source tree read next to the package would otherwise pass on its contributor skills).
 */
export function skillFiles(root: string): string[] {
  return listFiles(root).filter((file) => /(^|\/)SKILL\.md$/.test(file) && !file.startsWith("dist/") && !CONTRIBUTOR_DIR.test(file));
}

export const d5 = defineCriterion({
  id: "mcp/D5",
  area: "mcp",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("skills/stripe-pay/SKILL.md", 1, "frontmatter with name and description"), ref.cloudflare("README.md", undefined, "Skills section")],
  applies: noServer,
  async run(ctx) {
    const files = skillFiles(ctx.subject.root);
    const listedSkills = await withMcp(ctx, {}, async (session) => {
      const reply = await session.request("skills/list", {});
      return reply?.result && !reply.error ? (((reply.result.skills as Array<Record<string, unknown>> | undefined) ?? []) as Array<Record<string, unknown>>) : undefined;
    }).catch(() => undefined);
    const served = listedSkills !== undefined;
    if (!files.length) {
      // v2: skills ship from the producer's repository or a plugin as often as in the package (the
      // exemplars' own skills dirs are repo paths). A published package that carries no SKILL.md, no
      // skills/list and no source tree says nothing either way: unknown, like the other repo-scope rows.
      if (listedSkills?.length) {
        const named = listedSkills.filter((skill) => typeof skill.name === "string" && skill.name && typeof skill.description === "string" && skill.description).length;
        const evidence: EvidenceRef[] = [{ kind: "result", summary: `skills/list: ${listedSkills.length} skills, ${named} with name and description; no SKILL.md in the package` }];
        if (named === listedSkills.length) return ctx.pass(`${named} skills served over skills/list with name and description`, evidence);
        return named ? ctx.partial(`${listedSkills.length - named} of ${listedSkills.length} served skills lack name or description`, evidence) : ctx.fail("no served skill has a name and description", evidence);
      }
      const gap = repoScopeGap(ctx, repoTree(ctx), "the skills it ships");
      if (gap) return ctx.unknown(`the package carries no SKILL.md and the server serves no skills over skills/list; ${gap}`);
      return ctx.fail("the kit ships no SKILL.md");
    }
    const bad: string[] = [];
    for (const file of files) {
      const meta = frontmatter(readFileSync(join(ctx.subject.root, file), "utf8"));
      if (!meta || typeof meta.name !== "string" || !meta.name || typeof meta.description !== "string" || !meta.description) bad.push(file);
    }
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${files.length - bad.length} of ${files.length} SKILL.md files have name and description frontmatter (${files.slice(0, 3).join(", ")}); skills/list ${served ? "served" : "not served (optional)"}` }];
    if (bad.length === files.length) return ctx.fail(`no SKILL.md has valid frontmatter (${bad.slice(0, 3).join(", ")})`, evidence);
    if (bad.length) return ctx.partial(`${bad.length} of ${files.length} skills lack name or description frontmatter`, evidence);
    return ctx.pass(`${files.length} skills with name and description frontmatter${served ? ", also served over skills/list" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "no-frontmatter",
      describe: "every SKILL.md loses its frontmatter",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["skills/*/SKILL.md"], /^---\n[\s\S]*?\n---\n/, "", "strip the frontmatter"));
      },
    },
  ],
});

export const describeCriteria = [d1, d2, d3, d4, d5];
