// mcp section 4.13, versioning and distribution: V1 (a semver server version, equal in serverInfo and
// the package, and a changelog that classifies tool changes), V2 (registry metadata: server.json and a
// Server Card), V3 (buyer-first) drift between the spec and the MCP surface is caught and reported at
// tool level. For V3 the subject's `diff` is run over its own spec and a copy with one operation
// removed, and the reported change must carry an `mcp` surface entry.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { parseSurfaceManifest, type SurfaceManifestV2 } from "../../../src/surface/manifest.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { repoRoot } from "../../core/paths.js";
import { asChangeDoc, isChangeSet, surfaceChanges } from "../change-impact/changeset.js";
import { kitSpec, operationOf, otherOperation, type SpecDoc } from "./regen.js";
import { ref } from "./refs.js";
import { changelogDocs, isSemver, packageInfo, packageRoot, readRoots, repoScopeGap, repoTree } from "./scope.js";
import { noServer } from "./shape.js";
import { helpText, startHttp, withMcp } from "./support.js";

interface DiffChange {
  category?: string;
  operationId?: string;
  path?: string;
  surfaces?: Array<{ surface: string; name: string }>;
}

// v4: a diff killed at its time limit is run once more with the rest of the deadline. A second timeout is a fail
// (a drift tool that hangs is a defect a user hits), not an unknown: v3 made every timeout unknown, so a
// hanging drift tool could hide in the gap counts.
// v5: the diff may print the ChangeSet (design-pr8 2.5) instead of the legacy `changes` list. There the
// removal is a wire cause or a surface change, and the MCP tool level is a surface change of an mcp
// package that names the removed tool. The question is unchanged: is the removed operation reported at
// the MCP tool level. A ChangeSet that reports the removal on other packages only fails as before.
export const v3 = defineCriterion({
  id: "mcp/V3",
  area: "mcp",
  version: 5,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar", "fixture"],
  exemplarRefs: [ref.github("docs/tool-renaming.md", undefined, "detect and alias renamed tools"), ref.github("docs/testing.md", undefined, "toolsnaps detect schema drift")],
  applies(ctx) {
    if (ctx.subject.kind === "fixture" || ctx.subject.kind === "exemplar") return true;
    if (!ctx.subject.lockstepCli) return { na: "the subject has no diff tool to run" };
    return ctx.has("mcp") ? true : { na: "the subject ships no MCP server" };
  },
  async run(ctx) {
    // A published server carries no drift tool; its drift checks live in the producer's repo and CI,
    // which the exemplar lock does not pin. Unknown, never not-applicable: the row asks something of it.
    if (ctx.subject.kind === "exemplar") {
      // v3: the note says what was read. With the source tree pinned (a composite exemplar) the reason is
      // no longer repo scope: bench has no drift tool to run on another producer's tree, and reading a
      // workflow file does not show that a spec change is caught and reported per tool.
      const tree = repoTree(ctx);
      if (tree.ci.length || tree.tests.length) return ctx.unknown(`the exemplar ships no drift tool bench can run over two versions of its API description; its ${tree.ci.length} CI files are not read as proof that drift is caught and reported per tool`);
      return ctx.unknown("the published package carries no drift tool to run; drift detection lives in the producer's repository and CI (repo scope)");
    }
    const evidence: EvidenceRef[] = [];
    let v1 = "a";
    let v2 = "b";
    if (ctx.subject.kind !== "fixture") {
      const spec = kitSpec(ctx.subject.root);
      if (!spec) return ctx.unknown("the kit ships no copy of its spec");
      const removed = otherOperation(ctx.subject.manifest, [ctx.role("get")?.opKey ?? "", ctx.role("list")?.opKey ?? ""]);
      if (!removed) return ctx.unknown("the API has no second operation to remove for a drift check");
      const ext = spec.json ? "json" : "yaml";
      v1 = join(ctx.scratch, `v1.${ext}`);
      v2 = join(ctx.scratch, `v2.${ext}`);
      writeFileSync(v1, spec.text);
      const { parse, stringify } = await import("yaml");
      const doc = (spec.json ? JSON.parse(spec.text) : parse(spec.text)) as Record<string, any>;
      const [method, path] = removed.split("#")[0]!.split(" ");
      if (operationOf(doc as never, removed) && doc.paths?.[path!]) delete doc.paths[path!][method!.toLowerCase()];
      writeFileSync(v2, spec.json ? JSON.stringify(doc, null, 2) : stringify(doc));
      evidence.push({ kind: "file", summary: `removed ${removed} from a copy of the spec` });
    }
    const killed = (run: { exit: number | null | undefined }) => run.exit === null || run.exit === undefined;
    // The first run gets half of what is left of the criterion's deadline, the second run the rest.
    const left = () => Math.max(10_000, ctx.deadline - Date.now() - 5_000);
    const firstLimit = Math.min(120_000, Math.floor(left() / 2));
    let result = await ctx.tool.run("diff", [v1, v2, "--json"], { timeoutMs: firstLimit });
    let secondLimit = 0;
    if (killed(result)) {
      secondLimit = left();
      evidence.push({ kind: "exit", summary: `the diff did not finish within ${Math.round(firstLimit / 1000)} s; run again with ${Math.round(secondLimit / 1000)} s` });
      result = await ctx.tool.run("diff", [v1, v2, "--json"], { timeoutMs: secondLimit });
    }
    let changes: DiffChange[];
    try {
      const doc = asChangeDoc(result.json());
      if (isChangeSet(doc)) {
        const rows = surfaceChanges(doc);
        const tools = rows.filter((row) => row.lang === "mcp" && (row.symbolKind === "tool" || /\.tool\./.test(row.rule ?? "")));
        const removedTool = tools.find((row) => row.change === "removed" || /tool\.removed/.test(row.rule ?? "")) ?? tools[0];
        const reported = (doc?.wire?.length ?? 0) + rows.length;
        const packages = [...new Set(rows.map((row) => row.lang ?? row.package ?? "?"))];
        evidence.push({ kind: "result", summary: `diff printed a ChangeSet: ${doc?.wire?.length ?? 0} wire rows, ${rows.length} surface changes on ${packages.join(", ") || "no package"}; MCP tool changes: ${tools.map((row) => `${row.rule ?? row.change} ${row.before?.name ?? row.after?.name ?? row.symbol ?? ""}`.trim()).join("; ") || "none"}` });
        if (!reported) return ctx.fail("the diff reported no change for a removed operation", evidence);
        if (!removedTool) return ctx.fail("the diff reports the change on other surfaces but not at the MCP tool level", evidence);
        const name = removedTool.before?.name ?? removedTool.after?.name ?? removedTool.symbol ?? "a tool";
        if (!JSON.stringify(doc).toLowerCase().includes("alias")) return ctx.partial(`drift is reported at the MCP tool level (${name}); no tool alias is emitted for renames`, evidence);
        return ctx.pass(`drift between the spec and the MCP surface is reported at the tool level (${name}) with an alias`, evidence);
      }
      changes = (doc as { changes?: DiffChange[] } | undefined)?.changes ?? [];
    } catch {
      if (killed(result)) return ctx.fail(`the diff command did not finish within ${Math.round(firstLimit / 1000)} s, nor within ${Math.round(secondLimit / 1000)} s on a second run: the drift tool hangs on a one-operation change`, evidence);
      return ctx.fail(`the diff command did not return JSON (exit ${result.exit}): ${(result.stderr || result.stdout).slice(0, 160)}`, evidence);
    }
    const removal = changes.find((change) => /remove/i.test(change.category ?? "")) ?? changes[0];
    const surfaces = removal?.surfaces ?? [];
    const mcp = surfaces.find((surface) => surface.surface === "mcp");
    evidence.push({ kind: "result", summary: `diff reported ${changes.length} changes; the change carries surfaces ${surfaces.map((surface) => surface.surface).join(", ") || "none"}` });
    if (!removal) return ctx.fail("the diff reported no change for a removed operation", evidence);
    if (!mcp) return ctx.fail("the diff reports the change on other surfaces but not at the MCP tool level", evidence);
    // An alias for a renamed tool is the remaining gap the regrade names; report it as a partial.
    const hasAlias = JSON.stringify(removal).toLowerCase().includes("alias");
    if (!hasAlias) return ctx.partial(`drift is reported at the MCP tool level (${mcp.name}); no tool alias is emitted for renames`, evidence);
    return ctx.pass(`drift between the spec and the MCP surface is reported at the tool level (${mcp.name}) with an alias`, evidence);
  },
  redFixtures: [
    {
      id: "no-mcp-delta",
      describe: "the diff reports the change on other surfaces but never names the MCP tool",
      async build(fx) {
        return fx.canned(join(repoRoot(), "bench/criteria/mcp/red/v3-no-mcp-delta"));
      },
    },
    {
      id: "changeset-no-mcp-delta",
      describe: "the diff prints a ChangeSet that reports the removal on the wire and the TypeScript package but names no MCP tool",
      async build(fx) {
        return fx.canned(join(repoRoot(), "bench/criteria/mcp/red/v3-changeset-no-mcp-delta"));
      },
    },
  ],
});

/** The server's own version and name: the initialize reply, else server/discover. */
async function serverIdentity(ctx: RunContext): Promise<Record<string, unknown>> {
  const legacy = await withMcp(ctx, { era: "legacy" }, async (session) => (session.handshake?.serverInfo ?? undefined) as Record<string, unknown> | undefined).catch(() => undefined);
  if (legacy && Object.keys(legacy).length) return legacy;
  const modern = await withMcp(ctx, { era: "modern" }, async (session) => {
    const reply = await session.request("server/discover", {});
    const meta = (reply?.result?._meta ?? {}) as Record<string, unknown>;
    return (meta["io.modelcontextprotocol/serverInfo"] ?? reply?.result?.serverInfo) as Record<string, unknown> | undefined;
  }).catch(() => undefined);
  return modern ?? {};
}

/**
 * The release flow a kit documents for a spec change: the spec inside a copy of the kit is edited,
 * `bump --base-spec <old> --write` names the release, `generate` in the kit writes it. A build
 * without bump falls back to `generate <new> --previous <old>`.
 */
async function release(ctx: RunContext, edit: (doc: SpecDoc) => void): Promise<{ dir: string; manifest?: SurfaceManifestV2; log: string } | { unknown: string }> {
  const spec = kitSpec(ctx.subject.root);
  if (!spec) return { unknown: "the kit ships no copy of its spec" };
  const work = join(ctx.scratch, "release");
  const dir = join(work, "kit");
  mkdirSync(work, { recursive: true });
  cpSync(ctx.subject.root, dir, { recursive: true, filter: (source) => !/\/node_modules(\/|$)/.test(source) });
  const base = join(work, `v1.${spec.json ? "json" : "yaml"}`);
  writeFileSync(base, spec.text);
  const doc = (spec.json ? JSON.parse(spec.text) : parseYaml(spec.text)) as SpecDoc;
  edit(doc);
  const inKit = join(dir, spec.path.slice(ctx.subject.root.length + 1));
  writeFileSync(inKit, spec.json ? JSON.stringify(doc, null, 2) : stringifyYaml(doc));
  const bump = await ctx.tool.run("bump", ["--base-spec", base, "--write"], { cwd: dir, timeoutMs: 120_000 });
  const generated = bump.exit === 0 ? await ctx.tool.run("generate", [], { cwd: dir, timeoutMs: 300_000 }) : await ctx.tool.run("generate", [inKit, "--out", dir, "--previous", base], { cwd: work, timeoutMs: 300_000 });
  if (generated.exit !== 0) return { unknown: `generate after the spec change failed (exit ${generated.exit}): ${(generated.stderr || generated.stdout).split("\n").slice(-2).join(" ").slice(0, 200)}` };
  const surface = await ctx.tool.run("surface-manifest", [inKit, "--out", join(work, "surface-manifest.v2.json")], { cwd: work, timeoutMs: 300_000 });
  const manifestPath = join(work, "surface-manifest.v2.json");
  const manifest = surface.exit === 0 && existsSync(manifestPath) ? parseSurfaceManifest(readFileSync(manifestPath, "utf8")) : undefined;
  const log = `bump exit ${bump.exit}${bump.exit === 0 ? `: ${bump.stdout.trim().split("\n").slice(-1)[0]?.slice(0, 120) ?? ""}` : " (fell back to generate --previous)"}`;
  return { dir, ...(manifest ? { manifest } : {}), log };
}

const ADDED = /\b(add(ed|s)?|new)\b/i;
const REMOVED = /\b(remov(ed|es)?|delet(ed|es)?|drop(ped|s)?)\b/i;
const BREAKING = /\bbreaking\b|\bmajor\b/i;

/** Lines of a changelog that name a tool and classify its change. */
function classified(changelog: string, tools: string[]): Array<{ tool: string; line: string }> {
  const out: Array<{ tool: string; line: string }> = [];
  for (const line of changelog.split("\n")) {
    for (const tool of tools) if (tool && line.includes(tool) && (ADDED.test(line) || REMOVED.test(line) || /\brenam/i.test(line) || BREAKING.test(line))) out.push({ tool, line: line.trim() });
  }
  return out;
}

function majorBumped(before: string | undefined, after: string | undefined): boolean {
  if (!isSemver(before) || !isSemver(after)) return false;
  const [a0, a1] = before.replace(/^v/, "").split(".").map(Number) as [number, number];
  const [b0, b1] = after.replace(/^v/, "").split(".").map(Number) as [number, number];
  return a0 === 0 ? b0 > 0 || b1 > a1 : b0 > a0;
}

export const v1 = defineCriterion({
  id: "mcp/V1",
  area: "mcp",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("docs/tool-renaming.md", undefined, "automated alias table"), ref.sentry("packages/mcp-core/src/toolDefinitions.json", undefined, "deprecated field per tool")],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const info = await serverIdentity(ctx);
    const version = typeof info.version === "string" ? info.version : undefined;
    const pkg = packageInfo(ctx);
    evidence.push({ kind: "result", summary: `serverInfo.version ${version ?? "absent"}; package ${pkg?.name ?? "?"} version ${pkg?.version ?? "?"}` });
    if (!version) return ctx.fail("serverInfo carries no version", evidence);
    if (!isSemver(version)) return ctx.fail(`serverInfo.version ${version} is not semver`, evidence);
    const gaps: string[] = [];
    if (pkg?.version && pkg.version !== version) gaps.push(`serverInfo says ${version}, the package ${pkg.version}`);
    if (!pkg?.version) gaps.push("the package carries no version");
    if (ctx.subject.lockstepCli) {
      // Regenerate across a spec change: one operation removed, one added. The changelog must name both tools and flag the break.
      const manifest = ctx.subject.manifest;
      const removedKey = otherOperation(manifest, [ctx.role("get")?.opKey ?? "", ctx.role("list")?.opKey ?? ""]);
      const removedRow = manifest?.operations.find((row) => row.key === removedKey);
      const removedTool = removedRow?.mcp?.kind === "mcp" && removedRow.mcp.mode === "tool" ? removedRow.mcp.tool : undefined;
      const template = manifest?.operations.find((row) => row.key.startsWith("GET ") && !row.key.includes("{") && row.key !== removedKey)?.key;
      if (!removedKey || !removedTool || !template) return ctx.unknown("the API has no operation to remove and none to copy for a changelog check", evidence);
      const regen = await release(ctx, (doc: SpecDoc) => {
        const [method, path] = removedKey.split("#")[0]!.split(" ");
        if (doc.paths?.[path!]) delete doc.paths[path!]![method!.toLowerCase()];
        const copy = structuredClone(operationOf(doc, template)!);
        copy.operationId = "benchAddedReport";
        copy.summary = "List bench reports";
        doc.paths = { ...(doc.paths ?? {}), "/bench-added-reports": { get: copy } };
      });
      if ("unknown" in regen) return ctx.unknown(regen.unknown, evidence);
      evidence.push({ kind: "exit", summary: regen.log });
      const addedRow = regen.manifest?.operations.find((row) => row.key === "GET /bench-added-reports");
      const addedTool = addedRow?.mcp?.kind === "mcp" && addedRow.mcp.mode === "tool" ? addedRow.mcp.tool : undefined;
      const changelogPath = ["CHANGELOG.md", "CHANGES.md"].map((name) => join(regen.dir, name)).find((path) => existsSync(path));
      const changelog = changelogPath ? readFileSync(changelogPath, "utf8") : "";
      const lines = classified(changelog, [removedTool, addedTool ?? ""]);
      const removedNamed = lines.some((entry) => entry.tool === removedTool && REMOVED.test(entry.line));
      const addedNamed = Boolean(addedTool) && lines.some((entry) => entry.tool === addedTool && ADDED.test(entry.line));
      const breaking = BREAKING.test(changelog);
      const before = pkg?.version;
      const afterPath = join(regen.dir, "package.json");
      const after = existsSync(afterPath) ? ((JSON.parse(readFileSync(afterPath, "utf8")) as { version?: string }).version) : undefined;
      const bumped = majorBumped(before, after);
      evidence.push({ kind: "file", summary: `after removing ${removedKey} (${removedTool}) and adding GET /bench-added-reports (${addedTool ?? "no tool"}): changelog ${changelogPath ? `${changelog.length} chars` : "absent"}, removed tool ${removedNamed ? "named" : "not named"}, added tool ${addedNamed ? "named" : "not named"}, breaking ${breaking ? "flagged" : "not flagged"}; version ${before ?? "?"} -> ${after ?? "?"}` });
      if (!removedNamed || !addedNamed) gaps.push("the changelog does not classify the tool changes");
      if (!breaking) gaps.push("the changelog does not flag the removal as breaking");
      if (!bumped) gaps.push(`a breaking change leaves the version at ${after ?? "?"} (from ${before ?? "?"})`);
    } else {
      // v2: the changelog is looked for in the whole tree, not only at the top (a monorepo keeps it next
      // to the package its release tool versions). A tree bench can read that holds none has no changelog:
      // partial, where v1 said unknown. Only a package-only exemplar is still unknown (repo scope).
      const changelogs = changelogDocs(ctx);
      if (!changelogs.length) {
        const scope = repoScopeGap(ctx, repoTree(ctx), "the changelog");
        if (scope && !gaps.length) return ctx.unknown(`serverInfo and the package agree on ${version}; ${scope}`, evidence);
        if (scope) return ctx.partial(`${gaps.join("; ")}; ${scope}`, evidence);
        return ctx.partial(`serverInfo.version ${version} is semver; ${[...gaps, "the subject ships no changelog"].join("; ")}`, evidence);
      }
      const tools = await withMcp(ctx, {}, (session) => session.tools()).catch(() => []);
      const lines = classified(changelogs.map((doc) => doc.text).join("\n"), tools.map((tool) => tool.name));
      evidence.push({ kind: "file", summary: `${changelogs.map((doc) => doc.file).join(", ")}: ${lines.length} lines classify a tool change` });
      if (!lines.length) gaps.push("the changelog does not classify tool changes");
    }
    if (gaps.length) return ctx.partial(`serverInfo.version ${version} is semver; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`serverInfo and the package agree on ${version}; the changelog classifies tool changes${ctx.subject.lockstepCli ? " and a breaking change bumps the version" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "no-semver",
      describe: "the server reports a version that is not semver",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", /("title": "Harbor",\n\s*"version": )"[^"]*"/, '$1"dev"', "serverInfo.version becomes dev"));
      },
    },
  ],
});

const REGISTRY_TYPES = ["npm", "pypi", "oci", "nuget", "mcpb"];
const TRANSPORTS = ["stdio", "streamable-http", "sse"];

/** server.json from the server's package or the subject root. */
function serverJson(ctx: RunContext): { path: string; value?: Record<string, unknown>; error?: string } | undefined {
  for (const root of readRoots(ctx)) {
    const path = join(root, "server.json");
    if (!existsSync(path)) continue;
    try {
      return { path, value: JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> };
    } catch (error) {
      return { path, error: error instanceof Error ? error.message : String(error) };
    }
  }
  return undefined;
}

const RELEASE_CONFIG = /^(\.craft\.ya?ml|\.releaserc(\.[a-z]+)?|release-please-config\.json|\.goreleaser\.ya?ml)$/;

/**
 * Where the producer's release tooling writes the release version into server.json, as "file:line", or
 * undefined. A repository's server.json is often committed with an older version and stamped at
 * release: Craft's `mcp-registry` target with a `manifest`, or a CI line that edits server.json's
 * version (jq, yq or sed) before publishing. The committed copy then need not equal the package version.
 */
function versionStamp(ctx: RunContext, manifestName: string): string | undefined {
  for (const root of readRoots(ctx)) {
    let names: string[] = [];
    try {
      names = readdirSync(root).filter((name) => RELEASE_CONFIG.test(name));
    } catch {
      continue;
    }
    for (const name of names) {
      const lines = readFileSync(join(root, name), "utf8").split("\n");
      for (let index = 0; index < lines.length; index += 1) {
        if (/name:\s*mcp-registry\b/.test(lines[index]!) && lines.slice(index, index + 4).some((line) => line.includes(manifestName))) return `${name}:${index + 1}`;
      }
    }
  }
  for (const file of repoTree(ctx).ci) {
    const lines = file.text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (line.includes(manifestName) && /\b(jq|yq|sed)\b/.test(line) && /version/i.test(line)) return `${file.file}:${index + 1}`;
    }
  }
  return undefined;
}

export const v2 = defineCriterion({
  id: "mcp/V2",
  area: "mcp",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("server.json", 1, "schema 2025-12-11, packages and remotes"), ref.spec("docs/seps/2127-mcp-server-cards.mdx", 55, "<streamable-http-url>/server-card")],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const pkg = packageInfo(ctx);
    const found = serverJson(ctx);
    if (!found) {
      const note = `no server.json for the MCP Registry${pkg?.mcpName ? ` (the package claims the registry name ${pkg.mcpName})` : ""}`;
      if (ctx.subject.kind === "exemplar") return ctx.unknown(`${note}; a published package hands server.json to the registry, not to its users, so it is read in the producer's repository (repo scope)`);
      return ctx.fail(note);
    }
    if (!found.value) return ctx.fail(`server.json does not parse: ${found.error}`);
    const doc = found.value;
    const problems: string[] = [];
    if (!/server\.schema\.json/.test(String(doc.$schema ?? ""))) problems.push("$schema does not name the registry server schema");
    if (typeof doc.name !== "string" || !/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(doc.name)) problems.push(`name ${JSON.stringify(doc.name ?? null)} is not a namespaced registry name`);
    if (typeof doc.description !== "string" || !doc.description) problems.push("no description");
    if (!isSemver(doc.version)) problems.push(`version ${JSON.stringify(doc.version ?? null)} is not semver`);
    else if (pkg?.version && doc.version !== pkg.version) {
      // v2: a server.json read from the producer's repository (not from the package that ships) may be
      // stamped at release. When the release tooling is seen to write its version, the committed
      // version is reported and not counted; with no such tooling the difference is a problem as before.
      const stamp = found.path.startsWith(`${packageRoot(ctx)}/`) ? undefined : versionStamp(ctx, "server.json");
      if (stamp) evidence.push({ kind: "file", summary: `the committed server.json says ${String(doc.version)}, the package ${pkg.version}; the release tooling writes the version at publish (${stamp})` });
      else problems.push(`version ${String(doc.version)} differs from the package's ${pkg.version}`);
    }
    const packages = Array.isArray(doc.packages) ? (doc.packages as Array<Record<string, unknown>>) : [];
    const remotes = Array.isArray(doc.remotes) ? (doc.remotes as Array<Record<string, unknown>>) : [];
    if (!packages.length && !remotes.length) problems.push("no packages and no remotes");
    for (const entry of packages) {
      if (!REGISTRY_TYPES.includes(String(entry.registryType))) problems.push(`package registryType ${String(entry.registryType)} is unknown`);
      if (typeof entry.identifier !== "string" || !entry.identifier) problems.push("a package has no identifier");
      if (!TRANSPORTS.includes(String((entry.transport as Record<string, unknown> | undefined)?.type))) problems.push("a package has no transport type");
      if (entry.registryType === "npm" && pkg?.name && entry.identifier !== pkg.name) problems.push(`npm identifier ${String(entry.identifier)} is not the package ${pkg.name}`);
      if (entry.registryType === "npm" && pkg && pkg.mcpName !== doc.name) problems.push(`package.json mcpName ${pkg.mcpName ?? "(absent)"} does not match ${String(doc.name)}: the registry cannot verify the package`);
    }
    for (const entry of remotes) if (!TRANSPORTS.includes(String(entry.type)) || typeof entry.url !== "string") problems.push("a remote has no transport type or url");
    evidence.push({ kind: "file", summary: `${found.path.slice(ctx.subject.root.length + 1)}: name ${String(doc.name)}, version ${String(doc.version)}, ${packages.length} packages, ${remotes.length} remotes; ${problems.length} problems` });
    // The Server Card, when the server has an HTTP transport.
    const http = await startHttp(ctx, await helpText(ctx));
    let card: "n/a" | "served" | "missing" = "n/a";
    if (http !== "no-option" && !("failed" in http)) {
      try {
        const reply = await http.get(`${http.url.replace(/\/$/, "")}/server-card`);
        let value: Record<string, unknown> = {};
        try {
          value = JSON.parse(reply.text) as Record<string, unknown>;
        } catch {
          value = {};
        }
        card = reply.status === 200 && typeof value.name === "string" && typeof value.version === "string" ? "served" : "missing";
        evidence.push({ kind: "wire", summary: `GET ${http.url}/server-card: ${reply.status}${card === "served" ? `, ${String(value.name)} ${String(value.version)}` : ""}` });
      } finally {
        await http.close();
      }
    } else evidence.push({ kind: "result", summary: "no HTTP transport: a Server Card describes remote servers only" });
    if (problems.length >= 3 || problems.some((problem) => /no packages and no remotes|not a namespaced/.test(problem))) return ctx.fail(`server.json is not usable by the registry: ${problems.slice(0, 4).join("; ")}`, evidence);
    const gaps = [...problems, ...(card === "missing" ? ["the HTTP transport serves no Server Card at /server-card"] : [])];
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(`server.json is valid for the registry${card === "served" ? " and the HTTP transport serves a Server Card" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "bare-server-json",
      describe: "server.json names the server and nothing else",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("server.json", `${JSON.stringify({ name: "harbor" }, null, 2)}\n`, "a server.json the registry cannot use"));
      },
    },
  ],
});

export const versioningCriteria = [v1, v2, v3];
