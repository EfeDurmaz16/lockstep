// change-impact buyer-first rows on the pull request gate: CH-01 never "No API change" when code
// changes, CH-02 detection on the 40 labeled changes, CH-03 the semver call against compile truth,
// CH-04 printed names that exist in a kit.
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { pool } from "../../core/runner.js";
import type { EvidenceRef } from "../../core/types.js";
import { canned, cannedTree, harborSpec, harborV2Spec, jsonOf, labelsOf, printed, runOnce, SYSTEM } from "../check-engine/support.js";
import { bareName, bump, codeDiff, fixtureKit, labeledSingles, manifestNames, ownPairs, pairKits, prCheck, prCheckDoc, saysNoChange, type Pair } from "./support.js";

const TOOL = SYSTEM;

// ------------------------------------------------------------------------------------------------
// CH-01: pr-check never says "No API change" when the two kits' SDK, CLI or MCP code differs.
// ------------------------------------------------------------------------------------------------

export const ch01 = defineCriterion({
  id: "change-impact/CH-01",
  area: "change-impact",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const labeled = labeledSingles(ctx);
    const own = ownPairs(ctx, join(ctx.scratch, "pairs"));
    const pairs: Pair[] = [...(labeled ?? []), ...own.pairs];
    const evidence: EvidenceRef[] = [];
    const lies: string[] = [];
    let judged = 0;
    await pool(pairs, 3, async (pair) => {
      const result = await prCheck(ctx, pair);
      const doc = prCheckDoc(result);
      if (!saysNoChange(doc, printed(result))) {
        judged += 1;
        return;
      }
      const kits = ctx.subject.kind === "fixture" ? { base: fixtureKit(ctx, pair.id, "base"), head: fixtureKit(ctx, pair.id, "head") } : await pairKits(ctx, pair);
      if (!kits.base || !kits.head) return;
      judged += 1;
      const changed = codeDiff(kits.base, kits.head);
      if (changed.length) {
        lies.push(pair.id);
        evidence.push({ kind: "result", summary: `${pair.id} (${pair.change}): pr-check says no API change, ${changed.length} code files differ (${changed.slice(0, 3).join(", ")})` });
      }
    });
    evidence.unshift({ kind: "result", summary: `${pairs.length} pairs (${labeled?.length ?? 0} labeled, ${own.pairs.length} own)${own.stale.length ? `, stale own edits: ${own.stale.join(", ")}` : ""}` });
    if (lies.length) return ctx.fail(`pr-check prints "No API change" on ${lies.length} pair(s) whose generated code differs: ${lies.slice(0, 6).join(", ")}`, evidence);
    if (!labeled) return ctx.unknown(`no false "No API change" on ${judged} own pairs; the 40 labeled singles (wire/change-impact/singles) are not committed yet`, evidence);
    return ctx.pass(`no "No API change" on any of ${judged} pairs whose code differs`, evidence);
  },
  redFixtures: [
    {
      id: "no-api-change-with-code-diff",
      describe: "pr-check passes a new required query parameter with No API change while the SDK file changed",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/pr-check.json": canned(0, JSON.stringify({ verdict: { conclusion: "success", title: "No API change in this spec edit" }, report: { changes: [] } })),
          "kits/H05-required-query/base/sdk/resources/orders.ts": "export function list(params?: { cursor?: string }) {}\n",
          "kits/H05-required-query/head/sdk/resources/orders.ts": "export function list(params: { region: string; cursor?: string }) {}\n",
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CH-02: diff reports at least 38 of the 40 labeled changes (partial from 32).
// ------------------------------------------------------------------------------------------------

function diffChanges(json: unknown): number {
  const doc = json as { changes?: unknown[] } | undefined;
  return Array.isArray(doc?.changes) ? doc.changes.length : 0;
}

export const ch02 = defineCriterion({
  id: "change-impact/CH-02",
  area: "change-impact",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const labeled = labeledSingles(ctx);
    if (!labeled) return ctx.unknown("the 40 labeled singles (wire/change-impact/singles) are not committed yet");
    const missed: string[] = [];
    await pool(labeled, 4, async (pair) => {
      const result = await runOnce(ctx, "diff", [pair.base, pair.head, "--json"], { timeoutMs: 120_000 });
      if (diffChanges(jsonOf(result)) === 0) missed.push(pair.id);
    });
    const found = labeled.length - missed.length;
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `diff reports ${found} of ${labeled.length} labeled changes; missed ${missed.sort().slice(0, 12).join(", ")}` }];
    if (found >= 38) return ctx.pass(`diff reports ${found} of ${labeled.length} labeled changes`, evidence);
    if (found >= 32) return ctx.partial(`diff reports ${found} of ${labeled.length} labeled changes (38 needed)`, evidence);
    return ctx.fail(`diff reports ${found} of ${labeled.length} labeled changes (38 needed, 32 for partial)`, evidence);
  },
  redFixtures: [
    {
      id: "detects-22-of-40",
      describe: "diff finds nothing on the labeled singles (the 18 parameter, union and constraint changes it misses today, and more)",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/singles.json": JSON.stringify({ base: "acme-v1.yaml", cases: Array.from({ length: 40 }, (_, index) => ({ id: `T${String(index + 1).padStart(2, "0")}`, change: "one change", bucket: "break", spec: `single/T${index + 1}.yaml` })) }),
          "tool/diff.json": canned(0, JSON.stringify({ changes: [] })),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CH-03: bump says major for every labeled compile break, per language, at least 95%.
// ------------------------------------------------------------------------------------------------

interface CompileBreaks {
  schema?: string;
  /** Error counts of one fixed v1 caller built against the kit of v1 plus the change. */
  cases: Array<{ id: string; typescript?: number; python?: number; go?: number }>;
}
const LANGS = ["typescript", "python", "go"] as const;

export const ch03 = defineCriterion({
  id: "change-impact/CH-03",
  area: "change-impact",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const breaks = labelsOf<CompileBreaks>(ctx, "surface/change-impact/compile-breaks");
    const singles = labeledSingles(ctx);
    if (!breaks || !singles) return ctx.unknown("the compile-break labels (surface/change-impact/compile-breaks) or the labeled singles are not committed yet");
    const tally = Object.fromEntries(LANGS.map((lang) => [lang, { breaks: 0, major: 0, missed: [] as string[] }]));
    await pool(breaks.cases, 4, async (row) => {
      const pair = singles.find((single) => single.id === row.id);
      if (!pair) return;
      const doc = jsonOf(await bump(ctx, pair)) as { sdks?: Array<{ surface?: string; level?: string }> } | undefined;
      for (const lang of LANGS) {
        if (!row[lang]) continue;
        tally[lang]!.breaks += 1;
        const level = doc?.sdks?.find((sdk) => sdk.surface === lang)?.level;
        if (level === "major") tally[lang]!.major += 1;
        else tally[lang]!.missed.push(`${row.id} ${level ?? "none"}`);
      }
    });
    const evidence: EvidenceRef[] = LANGS.map((lang) => ({ kind: "result", summary: `${lang}: major on ${tally[lang]!.major} of ${tally[lang]!.breaks} compile breaks${tally[lang]!.missed.length ? ` (missed ${tally[lang]!.missed.slice(0, 6).join(", ")})` : ""}` }));
    const short = LANGS.filter((lang) => tally[lang]!.breaks > 0 && tally[lang]!.major / tally[lang]!.breaks < 0.95);
    if (short.length) return ctx.fail(`bump misses major on compile breaks in ${short.join(", ")}`, evidence);
    return ctx.pass("bump says major on at least 95% of the compile breaks in every language", evidence);
  },
  redFixtures: [
    {
      id: "patch-on-go-break",
      describe: "bump calls a new required query parameter a patch while the Go caller stops compiling",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/singles.json": JSON.stringify({ base: "acme-v1.yaml", cases: [{ id: "T05", change: "new required query param", bucket: "break", spec: "single/T05.yaml" }] }),
          "labels/surface/change-impact/compile-breaks.json": JSON.stringify({ cases: [{ id: "T05", typescript: 3, python: 2, go: 2 }] }),
          "tool/bump.json": canned(0, JSON.stringify({ sdks: [{ surface: "typescript", level: "patch" }, { surface: "python", level: "patch" }, { surface: "go", level: "patch" }] })),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CH-04: every method, flag and tool name pr-check prints exists in the new or old kit.
// ------------------------------------------------------------------------------------------------

const SURFACE_KEYS: Record<string, keyof ReturnType<typeof manifestNames>> = { typescript: "typescript", python: "python", go: "go", cli: "cli", mcp: "mcp" };

async function namePairs(ctx: RunContext): Promise<Pair[]> {
  const own = ownPairs(ctx, join(ctx.scratch, "pairs"), ["H05-required-query", "H29-operation-id-renamed", "H10-required-body-field"]).pairs;
  const v2 = { id: "harbor-v1-v2", change: "examples/harbor v1 to v2", base: harborSpec(ctx), head: harborV2Spec(ctx) };
  return [v2, ...own, ...(labeledSingles(ctx) ?? [])];
}

export const ch04 = defineCriterion({
  id: "change-impact/CH-04",
  area: "change-impact",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const pairs = await namePairs(ctx);
    const evidence: EvidenceRef[] = [];
    const counts: Record<string, { printed: number; found: number; wrong: Set<string> }> = {};
    await pool(pairs, 3, async (pair) => {
      const doc = prCheckDoc(await prCheck(ctx, pair));
      if (!doc?.impact?.surfaces) return;
      let names: { base: ReturnType<typeof manifestNames>; head: ReturnType<typeof manifestNames> };
      if (ctx.subject.kind === "fixture") {
        const fixtureNames = labelsOf<Record<string, string[]>>(ctx, "manifest-names") ?? {};
        const set = manifestNames(undefined);
        for (const [key, list] of Object.entries(fixtureNames)) for (const name of list) set[key as keyof typeof set].add(name);
        names = { base: set, head: set };
      } else {
        const kits = await pairKits(ctx, pair);
        names = { base: manifestNames(kits.base.manifest), head: manifestNames(kits.head.manifest) };
      }
      for (const surface of doc.impact.surfaces) {
        const key = SURFACE_KEYS[surface.surface];
        if (!key) continue;
        const row = (counts[surface.surface] ??= { printed: 0, found: 0, wrong: new Set() });
        for (const method of surface.methods ?? []) {
          if (!method.name) continue;
          row.printed += 1;
          const bare = key === "cli" || key === "go" ? method.name : bareName(method.name);
          if (names.head[key].has(bare) || names.base[key].has(bare)) row.found += 1;
          else row.wrong.add(method.name);
          for (const flag of method.flags ?? []) {
            const flags = (counts.flags ??= { printed: 0, found: 0, wrong: new Set() });
            flags.printed += 1;
            if (names.head.flags.has(flag) || names.base.flags.has(flag)) flags.found += 1;
            else flags.wrong.add(flag);
          }
        }
      }
    });
    let printedTotal = 0;
    let foundTotal = 0;
    for (const [surface, row] of Object.entries(counts)) {
      printedTotal += row.printed;
      foundTotal += row.found;
      evidence.push({ kind: "result", summary: `${surface}: ${row.found} of ${row.printed} printed names exist in a kit${row.wrong.size ? ` (not found: ${[...row.wrong].slice(0, 5).join(", ")})` : ""}` });
    }
    if (printedTotal === 0) return ctx.unknown("pr-check printed no method names on the pairs", evidence);
    const share = foundTotal / printedTotal;
    if (share >= 0.98) return ctx.pass(`${foundTotal} of ${printedTotal} printed names exist in the old or new kit`, evidence);
    return ctx.fail(`${printedTotal - foundTotal} of ${printedTotal} printed names exist in neither kit (${(share * 100).toFixed(0)}%, at least 98% needed)`, evidence);
  },
  redFixtures: [
    {
      id: "go-names-from-operation-ids",
      describe: "pr-check prints Go names like CreateCustomer where the Go SDK has Customers.Create",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/manifest-names.json": JSON.stringify({ go: ["Customers.Create", "Customers.Get"], typescript: ["customers.create"] }),
          "tool/pr-check.json": canned(1, JSON.stringify({ impact: { surfaces: [{ surface: "go", methods: [{ name: "CreateCustomer" }, { name: "GetCustomer" }] }, { surface: "typescript", methods: [{ name: "client.customers.create" }] }] } })),
        }),
    },
  ],
});
