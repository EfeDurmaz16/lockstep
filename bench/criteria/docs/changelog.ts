// docs/V2 (buyer-first, owner PR 8): a changelog per release, grouped (Breaking, Features, Fixes),
// naming changed operations and fields, linked to PRs. Test column: regenerate across two specs; the
// new entry lists each changed operation and field with its class.
//
// The kit's own spec is copied twice: v1 as shipped, v2 with one operation removed (a breaking change)
// and one optional response field added (a feature). The subject's generator regenerates from v2 with
// v1 named as the previous spec, the documented change flow. The newest CHANGELOG.md entry must name
// the removed operation under a breaking group and the added field under a features group. A PR link
// is the last part: a local regenerate has no pull request, so a generator that cannot take one stays
// partial here.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { operationOf, otherOperation, regenerate, type SpecDoc } from "../mcp/regen.js";
import { ref } from "./refs.js";

const FIELD = "bench_release_note";
const BREAKING = /break/i;
const FEATURE = /feature|added|addition|\bnew\b|minor/i;
const PR_LINK = /\]\([^)]*\/(pull|pulls|merge_requests)\/\d+\)|\(#\d+\)|\[#\d+\]|\bPR #?\d+\b/i;

/** The newest entry: from the first level-2 heading to the next one. */
export function newestEntry(changelog: string): string | undefined {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => /^##\s/.test(line));
  if (start === -1) return undefined;
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

/** The group heading (### or a bold label line) above the first line that contains one of the names. */
export function groupOf(entry: string, names: readonly string[]): { line?: string; group?: string } {
  let group: string | undefined;
  for (const line of entry.split("\n")) {
    if (/^###\s|^\*\*[^*]+\*\*:?\s*$/.test(line.trim())) group = line.trim();
    if (names.some((name) => name && line.includes(name))) return { line: line.trim(), ...(group ? { group } : {}) };
  }
  return {};
}

/** The schema a JSON 2xx response of this operation returns, followed through one $ref. */
function responseSchema(doc: SpecDoc, opKey: string): Record<string, unknown> | undefined {
  const op = operationOf(doc, opKey) as { responses?: Record<string, { content?: Record<string, { schema?: Record<string, unknown> }> }> } | undefined;
  const ok = Object.entries(op?.responses ?? {}).find(([status]) => /^2\d\d$/.test(status))?.[1];
  let schema = ok?.content?.["application/json"]?.schema;
  const name = typeof schema?.$ref === "string" ? /#\/components\/schemas\/(.+)$/.exec(schema.$ref)?.[1] : undefined;
  if (name) schema = doc.components?.schemas?.[name];
  return schema && typeof schema === "object" ? schema : undefined;
}

function addField(doc: SpecDoc, opKey: string | undefined): boolean {
  const target = (opKey ? responseSchema(doc, opKey) : undefined) ?? Object.values(doc.components?.schemas ?? {}).find((schema) => schema && typeof schema === "object" && "properties" in schema);
  if (!target) return false;
  const properties = ((target as { properties?: Record<string, unknown> }).properties ??= {});
  properties[FIELD] = { type: "string", description: "Added by the bench to check the changelog." };
  return true;
}

export const v2 = defineCriterion({
  id: "docs/V2",
  area: "docs",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit"],
  exemplarRefs: [ref.openai("CHANGELOG.md", 3, "per-release entry grouped into Features and Bug Fixes, each line linked"), ref.stripe("CHANGELOG.md", 628, "breaking items marked, link to the migration guide")],
  applies(ctx) {
    return (ctx.subject.manifest?.operations.length ?? 0) >= 2 ? true : { na: "the API has one operation, so nothing can be removed for a change" };
  },
  async run(ctx) {
    const keep = [ctx.role("get")?.opKey ?? "", ctx.role("list")?.opKey ?? ""];
    const removed = otherOperation(ctx.subject.manifest, keep);
    if (!removed) return ctx.unknown("the API has no second operation to remove");
    const row = ctx.subject.manifest!.operations.find((candidate) => candidate.key === removed);
    const names = [...new Set([row?.ts?.path.join("."), row?.python?.path.join("."), removed.split("#")[0], removed.split("#")[0]!.split(" ")[1]].filter((name): name is string => Boolean(name)))];
    let fieldAdded = false;
    const regenerated = await regenerate(
      ctx,
      "v2",
      (doc) => {
        const [method, path] = removed.split("#")[0]!.split(" ");
        const item = doc.paths?.[path!];
        if (item) delete item[method!.toLowerCase()];
        fieldAdded = addField(doc, ctx.role("get")?.opKey ?? ctx.role("list")?.opKey);
      },
      { previous: true },
    );
    if ("unknown" in regenerated) return ctx.unknown(regenerated.unknown);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `v2 of the spec removes ${removed}${fieldAdded ? ` and adds the response field ${FIELD}` : ""}; regenerated with the previous spec named` }];
    const path = join(regenerated.dir, "CHANGELOG.md");
    if (!existsSync(path)) return ctx.fail("the regenerated kit has no CHANGELOG.md", evidence);
    const entry = newestEntry(readFileSync(path, "utf8"));
    if (!entry) return ctx.fail("CHANGELOG.md has no release entry", evidence);
    const entryFile = join(ctx.scratch, "newest-entry.md");
    writeFileSync(entryFile, entry);
    evidence.push({ kind: "file", summary: `newest entry, ${entry.split("\n").length} lines: ${entry.replace(/\s+/g, " ").slice(0, 200)}`, path: entryFile });
    const removal = groupOf(entry, names);
    const field = fieldAdded ? groupOf(entry, [FIELD]) : {};
    if (!removal.line) return ctx.fail(`the new changelog entry does not name the removed operation (${names.join(" or ")})`, evidence);
    if (removal.group && !BREAKING.test(removal.group)) return ctx.fail(`the removed operation is listed under "${removal.group}", not a breaking group`, evidence);
    const parts: string[] = [];
    if (!removal.group) parts.push("the entry has no group headings (Breaking, Features, Fixes)");
    if (fieldAdded && !field.line) parts.push(`the added response field ${FIELD} is not named`);
    else if (fieldAdded && field.group && !FEATURE.test(field.group)) parts.push(`the added field is listed under "${field.group}", not a features group`);
    if (!PR_LINK.test(entry)) parts.push("the entry links no pull request");
    if (parts.length) return ctx.partial(`the entry names the removed operation under "${removal.group ?? "no group"}"; ${parts.join("; ")}`, evidence);
    return ctx.pass(`the entry names the removed operation under "${removal.group}" and the added field under "${field.group}", with a pull request link`, evidence);
  },
  redFixtures: [
    {
      id: "summary-only-entry",
      describe: "the generator writes one summary line per release that names no changed operation",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const copy = await fx.copy(base);
        // A generator stand-in: generate writes only a CHANGELOG.md with a count line; every other command is unknown.
        const fake = join(fx.scratch, "summary-changelog-generator.mjs");
        writeFileSync(
          fake,
          [
            'import { mkdirSync, writeFileSync } from "node:fs";',
            'import { join } from "node:path";',
            "const [command, ...rest] = process.argv.slice(2);",
            'if (command !== "generate") { process.stderr.write(`unknown command ${command}\\n`); process.exit(2); }',
            'const out = rest[rest.indexOf("--out") + 1];',
            "mkdirSync(out, { recursive: true });",
            'writeFileSync(join(out, "CHANGELOG.md"), "# Changelog\\n\\n## 0.1.1\\n\\nGenerated SDK release. 11 operations across 4 resources.\\n");',
          ].join("\n"),
        );
        return { ...copy, lockstepCli: fake };
      },
    },
  ],
});

export const changelogCriteria = [v2];
