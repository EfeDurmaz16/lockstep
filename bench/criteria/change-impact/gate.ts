// change-impact buyer-first rows on the pull request gate: CH-01 never "No API change" when code
// changes, CH-02 detection on the 40 labeled changes, CH-03 the semver call against compile truth,
// CH-04 printed names that exist in a kit.
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { pool } from "../../core/runner.js";
import type { EvidenceRef } from "../../core/types.js";
import { canned, cannedTree, harborSpec, harborV2Spec, jsonOf, labelsOf, printed, runOnce, SYSTEM } from "../check-engine/support.js";
import { asChangeDoc, changeCount, dottedMatch, goKey, highCauseRules, isChangeSet, levelsByLanguage, printedNames, reportedRules, saysNoChange } from "./changeset.js";
import { bareName, bump, codeDiff, fixtureKit, labeledSingles, manifestNames, ownPairs, pairKits, prCheck, type Pair } from "./support.js";

const TOOL = SYSTEM;

// ------------------------------------------------------------------------------------------------
// CH-01: pr-check never says "No API change" when the two kits' SDK, CLI or MCP code differs.
// ------------------------------------------------------------------------------------------------

// v2: reads the ChangeSet of design-pr8.md 2.5 as well as the legacy document. A ChangeSet says
// "No API change" by verdict.noChange or by the words; a ChangeSet success that lists changes is not one
// (v1 counted every success with no report.changes as "No API change", which a ChangeSet never has).
// v3: a labeled break is not let through quietly either. On every single of bucket break, each oasdiff rule
// the label rates high must come back as a high cause; v2 only looked for the words, so a build that dropped
// every breaking wire row and still listed some change passed.
export const ch01 = defineCriterion({
  id: "change-impact/CH-01",
  area: "change-impact",
  version: 3,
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
    const quiet: string[] = [];
    let judged = 0;
    await pool(pairs, 3, async (pair) => {
      const result = await prCheck(ctx, pair);
      const doc = asChangeDoc(jsonOf(result));
      const wanted = pair.bucket === "break" ? (pair.oasdiff ?? []).filter((row) => row.severity === "high").map((row) => row.rule) : [];
      if (wanted.length) {
        const high = highCauseRules(doc);
        const missing = wanted.filter((rule) => !high.has(rule));
        if (missing.length) {
          quiet.push(pair.id);
          evidence.push({ kind: "result", summary: `${pair.id} (${pair.change}): no high cause for the labeled break ${missing.join(", ")}` });
        }
      }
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
    if (quiet.length) return ctx.fail(`pr-check reports no high cause for the labeled break on ${quiet.length} single(s): ${quiet.sort().slice(0, 8).join(", ")}`, evidence);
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
    {
      id: "changeset-no-change-with-code-diff",
      describe: "pr-check --json prints a ChangeSet with verdict.noChange true while the SDK file changed",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/pr-check.json": canned(0, JSON.stringify({ format: "lockstep.changeset/1", wire: [], causes: [], surface: {}, decisions: {}, findings: [], verdict: { conclusion: "success", title: "Lockstep", noChange: true, reducedCoverage: false } })),
          "kits/H05-required-query/base/sdk/resources/orders.ts": "export function list(params?: { cursor?: string }) {}\n",
          "kits/H05-required-query/head/sdk/resources/orders.ts": "export function list(params: { region: string; cursor?: string }) {}\n",
        }),
    },
    {
      id: "labeled-break-without-high-cause",
      describe: "pr-check lists a change on a labeled break single but no high cause for the labeled rule (the breaking oasdiff rows were dropped)",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/singles.json": JSON.stringify({ base: "acme-v1.yaml", cases: [{ id: "T05", change: "new required query parameter region", bucket: "break", spec: "specs/T05.yaml", judged: [{ kind: "new-required-request-parameter", note: "oasdiff high new-required-request-parameter on a break change", match: { severity: "high" } }] }] }),
          "tool/pr-check.json": canned(1, JSON.stringify({ format: "lockstep.changeset/1", wire: [{ rule: "request-parameter-description-changed", level: "info", text: "changed a description" }], causes: [{ rule: "request-parameter-description-changed", severity: "info" }], surface: {}, decisions: {}, findings: [{}], verdict: { conclusion: "failure", title: "1 API change", noChange: false, reducedCoverage: false } })),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CH-02: diff reports at least 38 of the 40 labeled changes (partial from 32).
// ------------------------------------------------------------------------------------------------

// v2: a ChangeSet reports a change through its wire rows, its surface changes or its findings (v1 read
// only the legacy changes array, so every ChangeSet counted as nothing detected).
// v3: a single counts as detected only when the change the label names is reported: every oasdiff rule its
// label carries is a wire rule of the ChangeSet (a native twin counts as its rule). v2 counted any row at
// all, so a build that lost the labeled change and reported a neighbor passed. A single whose label names
// no oasdiff rule (a path hole rename) still needs some change; a legacy document is read as in v2.
export const ch02 = defineCriterion({
  id: "change-impact/CH-02",
  area: "change-impact",
  version: 3,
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
      const doc = asChangeDoc(jsonOf(result));
      if (changeCount(doc) === 0) {
        missed.push(pair.id);
        return;
      }
      const labeled = pair.oasdiff ?? [];
      if (!isChangeSet(doc) || !labeled.length) return;
      const reported = reportedRules(doc);
      if (labeled.some((row) => !reported.has(row.rule))) missed.push(pair.id);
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
    {
      id: "changeset-empty-on-singles",
      describe: "diff --json prints an empty ChangeSet on every labeled single",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/singles.json": JSON.stringify({ base: "acme-v1.yaml", cases: Array.from({ length: 40 }, (_, index) => ({ id: `T${String(index + 1).padStart(2, "0")}`, change: "one change", bucket: "break", spec: `single/T${index + 1}.yaml` })) }),
          "tool/diff.json": canned(0, JSON.stringify({ format: "lockstep.changeset/1", wire: [], causes: [], surface: {}, decisions: {}, findings: [], verdict: { conclusion: "success", title: "Lockstep", noChange: true, reducedCoverage: false } })),
        }),
    },
    {
      id: "changeset-reports-another-change",
      describe: "diff --json reports a wire row on every labeled single, but never the rule the label names",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/singles.json": JSON.stringify({ base: "acme-v1.yaml", cases: Array.from({ length: 40 }, (_, index) => ({ id: `T${String(index + 1).padStart(2, "0")}`, change: "one change", bucket: "break", spec: `single/T${index + 1}.yaml`, judged: [{ kind: "api-path-removed-without-deprecation", note: "oasdiff high api-path-removed-without-deprecation on a break change", match: { severity: "high" } }] })) }),
          "tool/diff.json": canned(0, JSON.stringify({ format: "lockstep.changeset/1", wire: [{ rule: "endpoint-added", level: "info", text: "endpoint added" }], causes: [], surface: {}, decisions: {}, findings: [{}], verdict: { conclusion: "success", title: "1 API change, none breaking", noChange: false, reducedCoverage: false } })),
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

// v2: the level per language is the ChangeSet decision's required level (before the pre-1.0 shift: compile
// truth is about the break, not the version policy), or the legacy sdks[].level.
export const ch03 = defineCriterion({
  id: "change-impact/CH-03",
  area: "change-impact",
  version: 2,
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
      const levels = levelsByLanguage(asChangeDoc(jsonOf(await bump(ctx, pair))));
      for (const lang of LANGS) {
        if (!row[lang]) continue;
        tally[lang]!.breaks += 1;
        const level = levels[lang];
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
    {
      id: "changeset-shifted-level",
      describe: "bump --json prints a ChangeSet whose Go decision requires minor on a Go compile break (TypeScript and Python major)",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/singles.json": JSON.stringify({ base: "acme-v1.yaml", cases: [{ id: "T05", change: "new required query param", bucket: "break", spec: "single/T05.yaml" }] }),
          "labels/surface/change-impact/compile-breaks.json": JSON.stringify({ cases: [{ id: "T05", typescript: 3, python: 2, go: 2 }] }),
          "tool/bump.json": canned(
            0,
            JSON.stringify({
              format: "lockstep.changeset/1",
              wire: [],
              surface: {},
              decisions: {
                "ts:acme": { package: { key: "ts:acme", target: "ts", name: "acme", version: "0.1.0" }, required: "major", level: "minor" },
                "python:acme": { package: { key: "python:acme", target: "python", name: "acme", version: "0.1.0" }, required: "major", level: "minor" },
                "go:github.com/acme/acme-go": { package: { key: "go:github.com/acme/acme-go", target: "go", name: "github.com/acme/acme-go", version: "0.1.0" }, required: "minor", level: "patch" },
              },
            }),
          ),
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

// v2: names come from the legacy impact.surfaces or from the ChangeSet's surface changes (methods,
// commands, tools; a flag change counts as a flag of its command). Go names compare in one form
// ("(*WidgetsService).List" and "Widgets.List" are the same method); TypeScript and Python names compare
// on whole dotted segments, because the two shapes prefix the client differently.
export const ch04 = defineCriterion({
  id: "change-impact/CH-04",
  area: "change-impact",
  version: 2,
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
      const rows = printedNames(asChangeDoc(jsonOf(await prCheck(ctx, pair))));
      if (!rows.length) return;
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
      for (const method of rows) {
        const key = SURFACE_KEYS[method.surface];
        if (!key) continue;
        if (method.name) {
          const row = (counts[method.surface] ??= { printed: 0, found: 0, wrong: new Set() });
          row.printed += 1;
          const known = [...names.head[key], ...names.base[key]];
          const bare = key === "cli" ? method.name : bareName(method.name);
          const found = known.includes(bare) || (key === "go" ? known.some((name) => goKey(name) === goKey(method.name)) : key !== "cli" && dottedMatch(method.name, known));
          if (found) row.found += 1;
          else row.wrong.add(method.name);
        }
        for (const flag of method.flags) {
          const flags = (counts.flags ??= { printed: 0, found: 0, wrong: new Set() });
          flags.printed += 1;
          if (names.head.flags.has(flag) || names.base.flags.has(flag)) flags.found += 1;
          else flags.wrong.add(flag);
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
    {
      id: "changeset-names-not-in-kit",
      describe: "pr-check --json prints a ChangeSet whose Go method and CLI flag names are not in either kit",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/manifest-names.json": JSON.stringify({ go: ["Customers.Create", "Customers.Get"], typescript: ["customers.create"], cli: ["customers list"], flags: ["--limit"] }),
          "tool/pr-check.json": canned(
            1,
            JSON.stringify({
              format: "lockstep.changeset/1",
              wire: [],
              surface: {
                "go:github.com/acme/acme-go": [{ package: "go:github.com/acme/acme-go", symbol: "go:CreateCustomer", symbolKind: "method", change: "removed", before: { name: "CreateCustomer", kind: "method" } }],
                "cli:acme": [{ package: "cli:acme", symbol: "cli:customers list --region", symbolKind: "flag", change: "added", after: { name: "--regions", kind: "flag" } }],
                "ts:acme": [{ package: "ts:acme", symbol: "ts:client.customers.create", symbolKind: "method", change: "removed", before: { name: "client.customers.create", kind: "method" } }],
              },
            }),
          ),
        }),
    },
  ],
});
