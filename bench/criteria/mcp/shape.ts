// mcp section 4.1, shape and transport: S1 (a runnable server on stdio and Streamable HTTP, built on
// the official SDK), S2 (the 2026-07-28 era and the 2025-11-25 one), S3 (granular typed tools, a
// small surface when the API is large), S4 (reads and writes never share one tool).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { replaceInFile, writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { helpText, httpToolsList, isMetaTool, LEGACY, MODERN, operationSurface, routeFor, searchOption, startHttp, withMcp, type McpTool } from "./support.js";

export const noServer = (ctx: ApplyContext): true | { na: string } => (ctx.has("mcp") ? true : { na: "the subject ships no MCP server" });

/** The nearest package.json above the server entry. */
function packageJsonOf(entry: string): { path: string; json: Record<string, unknown> } | undefined {
  let dir = dirname(entry);
  for (let depth = 0; depth < 6; depth += 1) {
    const path = join(dir, "package.json");
    if (existsSync(path)) return { path, json: JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> };
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

/** Is the server built on the official MCP SDK: a dependency on it, or an import of it from the entry or the files it imports. */
function officialSdk(entry: string): { yes: boolean; how: string } {
  const pkg = packageJsonOf(entry);
  const deps = { ...((pkg?.json.dependencies as Record<string, string>) ?? {}), ...((pkg?.json.peerDependencies as Record<string, string>) ?? {}) };
  const dep = Object.keys(deps).find((name) => /^@modelcontextprotocol\/(server|sdk)$/.test(name));
  if (dep) return { yes: true, how: `depends on ${dep}@${deps[dep]}` };
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length && seen.size < 12) {
    const file = queue.shift()!;
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    if (/from\s+["']@modelcontextprotocol\/(server|sdk)/.test(text)) return { yes: true, how: `${file} imports the official SDK` };
    for (const match of text.matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)) queue.push(join(dirname(file), match[1]!));
  }
  return { yes: false, how: pkg ? `${pkg.path} has no @modelcontextprotocol/server dependency and the entry does not import it` : "no package.json above the entry" };
}

export const s1 = defineCriterion({
  id: "mcp/S1",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.cloudflare("src/tools/execute.ts", 4, "imports McpServer from @modelcontextprotocol/server"),
    ref.vercel("README.md", 107, "v2 SDK, Streamable HTTP"),
    ref.github("server.json", undefined, "stdio package plus streamable-http remote"),
  ],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    let stdioTools: McpTool[];
    try {
      stdioTools = await withMcp(ctx, {}, (session) => session.tools());
    } catch (error) {
      return ctx.fail(`the stdio server does not answer tools/list: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`);
    }
    if (stdioTools.length === 0) return ctx.fail("the stdio server lists no tools");
    evidence.push({ kind: "result", summary: `stdio tools/list: ${stdioTools.length} tools` });
    const help = await helpText(ctx);
    const http = await startHttp(ctx, help);
    let httpOk = false;
    let httpNote: string;
    if (http === "no-option") httpNote = "no Streamable HTTP transport is documented in --help";
    else if ("failed" in http) httpNote = http.failed;
    else {
      try {
        const listed = await httpToolsList(http);
        httpOk = listed.ok && listed.tools.length > 0;
        httpNote = listed.note;
      } finally {
        await http.close();
      }
    }
    evidence.push({ kind: "result", summary: httpNote });
    const sdk = officialSdk(launchEntry(ctx));
    evidence.push({ kind: "file", summary: sdk.how });
    const missing = [...(httpOk ? [] : [`Streamable HTTP (${httpNote})`]), ...(sdk.yes ? [] : ["built on the official SDK"])];
    if (missing.length) return ctx.partial(`the stdio server runs (${stdioTools.length} tools); missing: ${missing.join("; ")}`, evidence);
    return ctx.pass(`stdio and Streamable HTTP both list ${stdioTools.length} tools, on the official SDK`, evidence);
  },
  redFixtures: [
    {
      id: "bin-exits",
      describe: "the server bin exits at start",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("bin/harbor-mcp.mjs", "#!/usr/bin/env node\nprocess.stderr.write('bench: no server\\n');\nprocess.exit(1);\n", "the MCP bin exits before serving"));
      },
    },
  ],
});

function launchEntry(ctx: RunContext): string {
  const manifest = ctx.subject.manifest;
  const hint = ctx.subject.hosts?.mcp?.entry;
  return hint ?? join(ctx.subject.root, manifest?.packages.mcp?.entry ?? "");
}

export const s2 = defineCriterion({
  id: "mcp/S2",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.spec("docs/specification/2026-07-28/server/tools.mdx", 71, "tools/list order SHOULD be deterministic"),
    ref.spec("docs/specification/2026-07-28/server/utilities/caching.mdx", 60, "ttlMs MUST"),
    ref.github("docs/typed-tool-schemas.md", undefined, "output schema only for 2026-07-28 or later"),
  ],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const modernGaps: string[] = [];
    let modernOk = false;
    await withMcp(ctx, { era: "modern" }, async (session) => {
      const discover = await session.request("server/discover", {});
      const result = discover?.result;
      if (!discover || discover.error || !result) {
        modernGaps.push(`server/discover: ${discover?.error?.message ?? "no reply"}`);
      } else {
        const versions = Array.isArray(result.supportedVersions) ? (result.supportedVersions as string[]) : [];
        if (!versions.includes(MODERN)) modernGaps.push(`server/discover supportedVersions lacks ${MODERN}`);
        if (typeof result.resultType !== "string") modernGaps.push("server/discover has no resultType");
        evidence.push({ kind: "result", summary: `server/discover: versions ${versions.join(", ")}, resultType ${String(result.resultType)}` });
      }
      const first = await session.request("tools/list", {});
      const second = await session.request("tools/list", {});
      if (!first?.result || first.error) {
        modernGaps.push(`tools/list without initialize: ${first?.error?.message ?? "no reply"}`);
        return;
      }
      modernOk = !discover?.error;
      const list = first.result;
      if (typeof list.resultType !== "string") modernGaps.push("tools/list has no resultType");
      if (typeof list.ttlMs !== "number") modernGaps.push("tools/list has no ttlMs");
      if (typeof list.cacheScope !== "string") modernGaps.push("tools/list has no cacheScope");
      const names = (reply: typeof first | undefined) => ((reply?.result?.tools as McpTool[] | undefined) ?? []).map((tool) => tool.name).join(",");
      if (names(first) !== names(second)) modernGaps.push("two tools/list calls return a different order");
      evidence.push({ kind: "result", summary: `tools/list: resultType ${String(list.resultType)}, ttlMs ${String(list.ttlMs)}, cacheScope ${String(list.cacheScope)}` });
      const bad = await session.request("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } });
      if (!bad?.error) modernGaps.push("an unsupported protocol version is not refused");
      else evidence.push({ kind: "result", summary: `version 2099-01-01: ${bad.error.code} ${bad.error.message.slice(0, 120)}` });
    }).catch((error: unknown) => modernGaps.push(`modern session: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`));
    let legacyOk = false;
    await withMcp(ctx, { era: "legacy" }, async (session) => {
      const tools = await session.tools();
      legacyOk = tools.length > 0;
      evidence.push({ kind: "result", summary: `${LEGACY} initialize then tools/list: ${tools.length} tools` });
    }).catch((error: unknown) => evidence.push({ kind: "result", summary: `${LEGACY} session failed: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}` }));
    if (!modernOk) return ctx.fail(`the server does not speak ${MODERN}: ${modernGaps.join("; ")}`, evidence);
    const gaps = [...modernGaps, ...(legacyOk ? [] : [`${LEGACY} clients are not served`])];
    if (gaps.length) return ctx.partial(`speaks ${MODERN}; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`speaks ${MODERN} (discover, resultType, ttlMs, cacheScope, stable order, version refusal) and serves ${LEGACY}`, evidence);
  },
  redFixtures: [
    {
      id: "no-modern-era",
      describe: "the server no longer accepts 2026-07-28",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", 'export const MODERN_VERSIONS = ["2026-07-28"];', 'export const MODERN_VERSIONS = ["2099-01-01"];', "drop 2026-07-28 from the supported versions"));
      },
    },
  ],
});

const DIRECT_MAX = 25;

function typed(tool: McpTool): boolean {
  const schema = tool.inputSchema;
  return Boolean(schema && schema.type === "object" && schema.properties && typeof schema.properties === "object");
}

export const s3 = defineCriterion({
  id: "mcp/S3",
  area: "mcp",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.sentry("docs/contributing/adding-tools.md", 9, "EXPOSE_ALL_TOOLS"),
    ref.sentry("docs/contributing/adding-tools.md", 24, "target about 20 tools, never over 25"),
    ref.cloudflare("README.md", 52, "?codemode=false gives direct tools"),
  ],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const operations = (ctx.subject.manifest?.operations ?? []).length;
    const defaults = await withMcp(ctx, {}, (session) => session.tools());
    const untyped = defaults.filter((tool) => !typed(tool)).map((tool) => tool.name);
    evidence.push({ kind: "result", summary: `default tools/list: ${defaults.length} tools for ${operations} operations` });
    if (untyped.length) return ctx.fail(`${untyped.length} of ${defaults.length} default tools have no typed input schema (${untyped.slice(0, 4).join(", ")})`, evidence);
    const surface = await operationSurface(ctx);
    const granular = surface ? surface.byKey.size : 0;
    const option = surface?.args.length ? surface.args.join(" ") : "";
    evidence.push({ kind: "result", summary: surface ? `per-operation tools ${option ? `with ${option}` : "by default"}: ${granular} of ${operations} operations` : "no per-operation tool surface" });
    const granularDefault = surface !== undefined && surface.args.length === 0;
    const granularTyped = surface ? [...surface.byKey.values()].every(typed) : false;
    if (granularDefault) {
      if (defaults.length <= DIRECT_MAX) return granularTyped ? ctx.pass(`${defaults.length} granular typed tools by default, within ${DIRECT_MAX}`, evidence) : ctx.partial("granular by default, but some operation tools are untyped", evidence);
      // Over 25 direct tools: fine for clients that defer schemas, only if a small surface is offered too.
      // v2: a documented option that switches to it, not any mention of the word "search" in --help.
      const small = searchOption(await helpText(ctx));
      return small
        ? ctx.pass(`${defaults.length} granular tools by default (over ${DIRECT_MAX}, for deferring clients); ${small.join(" ")} gives a smaller surface`, evidence)
        : ctx.partial(`${defaults.length} granular tools by default, over ${DIRECT_MAX}, and no smaller surface is documented`, evidence);
    }
    if (defaults.length > DIRECT_MAX) return ctx.fail(`the default surface lists ${defaults.length} tools, over ${DIRECT_MAX}, and is not one tool per operation`, evidence);
    if (!surface || granular === 0) return ctx.partial(`the default surface is ${defaults.length} tools for ${operations} operations, and no documented option gives one typed tool per operation`, evidence);
    if (!granularTyped) return ctx.partial(`granular tools exist behind ${option}, but some are untyped`, evidence);
    return ctx.pass(`a ${defaults.length}-tool surface by default for ${operations} operations, and ${granular} typed per-operation tools with ${option}`, evidence);
  },
  redFixtures: [
    {
      id: "untyped-tools",
      describe: "every operation tool advertises an empty input schema",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "        inputSchema: row.inputSchema,\n", '        inputSchema: { type: "object" },\n', "tools lose their typed input schema"));
      },
    },
  ],
});

export const s4 = defineCriterion({
  id: "mcp/S4",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.cloudflare("src/tools/search.ts", 10, "search runs only against the spec"), ref.github("pkg/toolvalidation/readonlyhint.go", 51, "read-only hint per tool")],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const rows = ctx.subject.manifest?.operations ?? [];
    const problems: string[] = [];
    let refused = "";
    await withMcp(ctx, {}, async (session) => {
      const tools = await session.tools();
      const byName = new Map(tools.map((tool) => [tool.name, tool]));
      for (const row of rows) {
        const tool = row.mcp?.kind === "mcp" && row.mcp.mode === "tool" ? byName.get(row.mcp.tool) : undefined;
        if (!tool) continue;
        const readOnly = tool.annotations?.readOnlyHint === true;
        if (!row.safe && readOnly) problems.push(`${tool.name} runs ${row.key} but is marked read-only`);
        if (row.safe && !readOnly) problems.push(`${tool.name} runs the read ${row.key} but is not marked read-only`);
      }
      // A tool that takes an operation name: the read-only one must refuse a write.
      const write = ctx.role("create") ?? ctx.role("update") ?? ctx.role("delete");
      if (write) {
        const route = await routeFor(ctx, session, write.opKey);
        const reader = tools.find((tool) => tool.annotations?.readOnlyHint === true && isMetaTool(tool));
        if (route?.via === "meta" && reader) {
          const outcome = await session.call(reader.name, route.args(write.args), { script: { steps: [{ match: write.match, respond: [write.ok()] }] } });
          const sent = outcome.wire.filter((exchange) => exchange.request.method !== "GET").length;
          refused = sent ? "" : `${reader.name} refused ${write.opKey}`;
          if (sent) problems.push(`the read-only ${reader.name} sent ${write.opKey} (${sent} non-GET requests)`);
          else evidence.push({ kind: "wire", summary: `${reader.name} with ${write.opKey}: 0 requests, ${outcome.result?.isError ? "isError" : "no error"}` });
        }
      }
      evidence.push({ kind: "result", summary: `${tools.length} tools checked against ${rows.length} operations` });
    });
    if (problems.length) return ctx.fail(problems.slice(0, 4).join("; "), evidence);
    return ctx.pass(`read and write operations sit behind separate tools, marked by readOnlyHint${refused ? `; ${refused}` : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "everything-read-only",
      describe: "every tool claims readOnlyHint true, writes included",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", 'readOnlyHint: access === "read",', "readOnlyHint: true,", "writes are marked read-only"));
      },
    },
  ],
});

export const shapeCriteria = [s1, s2, s3, s4];
