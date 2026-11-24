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
import { writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { operationOf, otherOperation, regenerate, type SpecDoc } from "../mcp/regen.js";
import { carriesRepo, docRoot, readText, REPO_SCOPE } from "./probe.js";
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

interface ShippedEntry {
  heading: string;
  /** 1-based line of the heading in the changelog. */
  line: number;
  grouped: boolean;
  linked: boolean;
  /** Lines that report a change to the API surface (under a breaking or features group, not a dependency, CI, docs or internal scope). */
  changes: Array<{ line: number; text: string; named: boolean }>;
}

const CHANGE_GROUP = /break|feature|added|addition|\bnew\b/i;
const NOT_SURFACE = /^\*\*(deps[\w-]*|ci|internal|build|docs?|chore|test|tests|examples?|readme|release|lint|style)(\([^)]*\))?:?\*\*/i;

/**
 * Whether a changelog line names an operation or a field in a form a reader can search for: a code
 * span, a dotted member path (client.files.list), an HTTP method and path, or a snake_case or camelCase
 * identifier. Link targets and the trailing "(#123) (abc1234)" references are not part of the text.
 */
export function namesOperationOrField(line: string): boolean {
  const text = line
    .replace(/\(\[[^\]]*\]\([^)]*\)\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*[-*]\s*/, "")
    .replace(/^\*\*[^*]*\*\*\s*/, "");
  return /`[^`]+`/.test(text) || /\b[a-z_]\w*(\.[A-Za-z_]\w*)+\(?/.test(text) || /\b(GET|POST|PUT|PATCH|DELETE)\s+\/\S+/.test(text) || /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/.test(text) || /\b[a-z]+[A-Z][A-Za-z0-9]*\b/.test(text);
}

/** Grouping, pull request links and the surface-change lines of the newest entries of a shipped changelog. */
export function shippedEntries(changelog: string, count: number): ShippedEntry[] {
  const lines = changelog.split("\n");
  const starts = lines.map((line, index) => (/^##\s/.test(line) ? index : -1)).filter((index) => index >= 0);
  const out: ShippedEntry[] = [];
  for (const [position, start] of starts.slice(0, count).entries()) {
    const end = starts[position + 1] ?? lines.length;
    const body = lines.slice(start, end);
    const entry = body.join("\n");
    const changes: ShippedEntry["changes"] = [];
    let group = "";
    for (const [offset, line] of body.entries()) {
      const trimmed = line.trim();
      if (/^###\s|^\*\*[^*]+\*\*:?\s*$/.test(trimmed)) {
        group = trimmed;
        continue;
      }
      const item = /^[-*]\s+(.*)$/.exec(trimmed)?.[1];
      if (!item || !CHANGE_GROUP.test(group) || NOT_SURFACE.test(item)) continue;
      changes.push({ line: start + offset + 1, text: item.replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, "").slice(0, 120), named: namesOperationOrField(item) });
    }
    out.push({ heading: body[0]!.trim(), line: start + 1, grouped: /^###\s|^\*\*[^*]+\*\*:?\s*$/m.test(entry), linked: PR_LINK.test(entry), changes });
  }
  return out;
}

// v2: a subject with no generator build (a published SDK) is judged from the changelog it ships: the
// newest entries must be grouped and linked to pull requests; whether every changed operation and field
// is named needs two pinned releases and their specs, so the row stays unknown when the rest holds.
// v1 did not run on exemplars at all.
// v3: the shipped changelog is also read for what it does name. A line under a breaking or features
// group that reports a change to the API surface and names no operation or field (no code span, member
// path, HTTP route or identifier: "update Images and admin types") breaks the rule as written, whatever
// the two releases' specs say: fail when no such line names one (the regenerated-kit path fails an
// entry that does not name the removed operation), partial when some do. When every such line names
// one, whether the list is complete still needs two pinned releases: unknown, as in v2.
export const v2 = defineCriterion({
  id: "docs/V2",
  area: "docs",
  version: 3,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("CHANGELOG.md", 3, "per-release entry grouped into Features and Bug Fixes, each line linked"), ref.stripe("CHANGELOG.md", 628, "breaking items marked, link to the migration guide")],
  applies(ctx) {
    return (ctx.subject.manifest?.operations.length ?? 0) >= 2 ? true : { na: "the API has one operation, so nothing can be removed for a change" };
  },
  async run(ctx) {
    if (!ctx.subject.lockstepCli) {
      const dir = docRoot(ctx.subject.root);
      const file = ["CHANGELOG.md", "CHANGES.md", "HISTORY.md"].find((name) => readText(join(dir, name)) !== undefined);
      const text = file ? readText(join(dir, file)) : undefined;
      if (text === undefined || !file) return carriesRepo(ctx.subject) ? ctx.fail("the subject ships no changelog") : ctx.unknown(`no changelog ships in the package; ${REPO_SCOPE}`);
      const entries = shippedEntries(text, 5);
      const evidence: EvidenceRef[] = [{ kind: "file", summary: `the newest ${entries.length} changelog entries: ${entries.map((entry) => `${entry.heading.slice(0, 40)} (${entry.grouped ? "grouped" : "no groups"}, ${entry.linked ? "linked" : "no PR link"})`).join("; ")}` }];
      if (!entries.length) return ctx.fail("the changelog has no release entry", evidence);
      const changes = entries.flatMap((entry) => entry.changes);
      const unnamed = changes.filter((change) => !change.named);
      if (changes.length) evidence.push({ kind: "file", summary: `${file}: ${changes.length} lines under a breaking or features group report a change to the API surface; ${unnamed.length} name no operation or field${unnamed.length ? `: ${unnamed.slice(0, 5).map((change) => `line ${change.line} "${change.text}"`).join("; ")}` : ""}` });
      const gaps = [
        ...(entries.every((entry) => entry.grouped) ? [] : [`${entries.filter((entry) => !entry.grouped).length} of ${entries.length} newest entries have no group headings`]),
        ...(entries.every((entry) => entry.linked) ? [] : [`${entries.filter((entry) => !entry.linked).length} of ${entries.length} newest entries link no pull request`]),
        ...(unnamed.length ? [`${unnamed.length} of ${changes.length} feature and breaking lines in the newest ${entries.length} entries name no changed operation or field`] : []),
      ];
      // As on a regenerated kit, a changelog that names none of the changes it reports fails the row's core.
      if (changes.length && unnamed.length === changes.length) return ctx.fail(gaps.join("; "), evidence);
      if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
      return ctx.unknown(`the newest ${entries.length} entries are grouped and linked to pull requests; whether each changed operation and field is named with its class needs two pinned releases and their specs, which the exemplar lock does not pin`, evidence);
    }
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
      id: "shipped-entries-name-nothing",
      describe: "a subject with no generator ships a grouped, linked changelog whose feature lines name no operation or field",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const mutated = await fx.mutate(
          base,
          writeFile(
            "CHANGELOG.md",
            [
              "# Changelog",
              "",
              "## [0.3.0](https://example.test/compare/v0.2.0...v0.3.0) (2026-11-01)",
              "",
              "### Features",
              "",
              "* **api:** update orders and customer types ([#12](https://example.test/pull/12))",
              "",
              "## [0.2.0](https://example.test/compare/v0.1.0...v0.2.0) (2026-10-01)",
              "",
              "### Features",
              "",
              "* **api:** api update ([#9](https://example.test/pull/9))",
              "",
            ].join("\n"),
            "a shipped changelog that reports API changes without naming one",
          ),
        );
        // No generator: the subject is judged from the changelog it ships.
        const { lockstepCli: _generator, ...shipped } = mutated;
        return shipped;
      },
    },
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
