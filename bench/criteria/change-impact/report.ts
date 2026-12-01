// change-impact rows on what the reports say: CH-05 breaking methods reached by a breaking change,
// CH-06 the direction of each sentence, CH-07 flags and keywords of a new required parameter, CH-08
// an operationId rename, CH-11 diff --json through a pipe, CH-12 observe counts, CH-13 precision.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { pool } from "../../core/runner.js";
import type { EvidenceRef } from "../../core/types.js";
import { canned, cannedTree, dataPathOf, exitLine, jsonOf, labelsOf, parseJson, printed, runOnce, SYSTEM } from "../check-engine/support.js";
import { asChangeDoc, breakingMethods, changeCount, observeCounts, reportsRename, sentencesOf, showsAddedOperation } from "./changeset.js";
import { bump, ownPairs, pairKits, prCheck, prCheckDoc, type Pair } from "./support.js";

const TOOL = SYSTEM;

// ------------------------------------------------------------------------------------------------
// The real version pairs (wire/change-impact/real-pairs): Acme, Intercom, ... with per change labels.
// ------------------------------------------------------------------------------------------------

interface RealPair {
  id: string;
  /** Relative to bench/data/labels/wire/change-impact/. */
  base: string;
  head: string;
  /** TypeScript method names a breaking change of this pair really reaches. */
  affected?: string[];
  /** Per shown diff row, keyed "<category>:<path>". */
  changes?: Array<{ key: string; class: "defect" | "true-not-defect" | "false"; direction?: "request" | "response" }>;
}
interface RealPairs {
  schema?: string;
  pairs: RealPair[];
}

function realPairs(ctx: RunContext): Array<RealPair & { pair: Pair }> | undefined {
  const file = labelsOf<RealPairs>(ctx, "wire/change-impact/real-pairs");
  if (!file) return undefined;
  const root = dataPathOf(ctx, join("labels", "wire", "change-impact"));
  return file.pairs.map((row) => ({ ...row, pair: { id: row.id, change: `real pair ${row.id}`, base: join(root, row.base), head: join(root, row.head) } }));
}

// v2: the methods listed as breaking come from the legacy impact.surfaces or from the ChangeSet's
// TypeScript surface changes that are breaking or need a major (a parameter change counts for its method).
export const ch05 = defineCriterion({
  id: "change-impact/CH-05",
  area: "change-impact",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const intercom = realPairs(ctx)?.find((row) => row.id === "intercom" && row.affected);
    if (!intercom) return ctx.unknown("the Intercom pair with its affected set (wire/change-impact/real-pairs) is not committed yet");
    const listed = breakingMethods(asChangeDoc(jsonOf(await prCheck(ctx, intercom.pair))), "typescript");
    const breaking = listed.names;
    if (!breaking.length) return ctx.unknown(`pr-check listed no breaking TypeScript method on the Intercom pair${listed.unresolved ? ` (${listed.unresolved} breaking changes with no method)` : ""}`);
    const bare = (name: string): string => name.replace(/^(client|sdk)\./, "");
    const affected = new Set((intercom.affected ?? []).map(bare));
    const inSet = breaking.filter((name) => affected.has(bare(name))).length;
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${inSet} of ${breaking.length} breaking methods are in the labeled affected set${listed.unresolved ? `; ${listed.unresolved} breaking changes name no method` : ""}` }];
    if (inSet / breaking.length >= 0.95) return ctx.pass(`${inSet} of ${breaking.length} breaking methods are reached by a breaking change`, evidence);
    return ctx.fail(`${breaking.length - inSet} of ${breaking.length} methods marked breaking are not in the labeled affected set`, evidence);
  },
  redFixtures: [
    {
      id: "substring-attribution",
      describe: "pr-check marks 175 Intercom methods breaking where a breaking change reaches 35",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/real-pairs.json": JSON.stringify({ pairs: [{ id: "intercom", base: "a.yaml", head: "b.yaml", affected: ["client.contacts.create"] }] }),
          "tool/pr-check.json": canned(1, JSON.stringify({ impact: { surfaces: [{ surface: "typescript", methods: [{ name: "client.contacts.create", breaking: true }, { name: "client.admins.list", breaking: true }, { name: "client.teams.list", breaking: true }] }] } })),
        }),
    },
    {
      id: "changeset-substring-attribution",
      describe: "pr-check --json prints a ChangeSet that marks three TypeScript methods breaking where one is reached",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/real-pairs.json": JSON.stringify({ pairs: [{ id: "intercom", base: "a.yaml", head: "b.yaml", affected: ["client.contacts.create"] }] }),
          "tool/pr-check.json": canned(
            1,
            JSON.stringify({
              format: "lockstep.changeset/1", wire: [], causes: [], decisions: {}, findings: [],
              surface: {
                "ts:intercom": [
                  { package: "ts:intercom", symbol: "ts:client.contacts.create(email)", symbolKind: "param", change: "now-required", compat: "breaking", requires: "major" },
                  { package: "ts:intercom", symbol: "ts:client.admins.list", symbolKind: "method", change: "type-changed", compat: "breaking", requires: "major", before: { name: "client.admins.list", kind: "method" } },
                  { package: "ts:intercom", symbol: "ts:client.teams.list", symbolKind: "method", change: "type-changed", compat: "breaking", requires: "major", before: { name: "client.teams.list", kind: "method" } },
                ],
              },
            }),
          ),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CH-06: every sentence states the direction of the change. A sentence about a response change
// that only talks about requests, or a request change that only talks about reading, is wrong.
// ------------------------------------------------------------------------------------------------

const REQUEST_CUE = /\brequests?\b|\bsend(s|ing)?\b|\bsent\b|\bcallers?\b.*\b(pass|send)|\brejected\b|\baccepts?\b/i;
const RESPONSE_CUE = /\bread(s|ing)?\b|\breturn(s|ed)?\b|\bresponses?\b|\bparse[sd]?\b|\bdecod/i;

export function wrongDirection(sentence: string, direction: "request" | "response"): boolean {
  const request = REQUEST_CUE.test(sentence);
  const response = RESPONSE_CUE.test(sentence);
  return direction === "response" ? request && !response : response && !request;
}

// v2: the sentences are the legacy annotations and changelog lines, and the ChangeSet's wire texts and
// surface sentences (pr-check --json and bump --json print the ChangeSet, which has no annotations).
// v3: every own pair must give at least one sentence. v2 judged only the sentences it got, so a build that
// printed nothing about a change (its wire rows dropped) passed with fewer sentences.
export const ch06 = defineCriterion({
  id: "change-impact/CH-06",
  area: "change-impact",
  version: 3,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const own = ownPairs(ctx, join(ctx.scratch, "pairs")).pairs.filter((pair) => pair.direction);
    const evidence: EvidenceRef[] = [];
    const wrong: string[] = [];
    const silent: string[] = [];
    let judged = 0;
    await pool(own, 3, async (pair) => {
      const sentences = sentencesOf(asChangeDoc(jsonOf(await prCheck(ctx, pair))), asChangeDoc(jsonOf(await bump(ctx, pair))));
      if (!sentences.length) {
        silent.push(pair.id);
        evidence.push({ kind: "result", summary: `${pair.id} (${pair.direction} side): no sentence about the change` });
      }
      for (const sentence of sentences) {
        judged += 1;
        if (wrongDirection(sentence, pair.direction!)) {
          wrong.push(pair.id);
          evidence.push({ kind: "text", summary: `${pair.id} (${pair.direction} side): "${sentence.slice(0, 120)}"` });
        }
      }
    });
    const acme = realPairs(ctx)?.find((row) => row.id === "acme" && row.changes?.some((change) => change.direction));
    if (wrong.length) return ctx.fail(`${wrong.length} sentence(s) describe the wrong side of the wire (${[...new Set(wrong)].join(", ")})`, evidence);
    if (silent.length) return ctx.fail(`${silent.length} of ${own.length} own pair(s) give no sentence about their change (${silent.sort().join(", ")})`, evidence);
    if (!acme) return ctx.unknown(`${judged} sentences on own pairs state the right side; the labeled Acme pair is not committed yet`, evidence);
    return ctx.pass(`${judged} sentences state the direction of their change`, evidence);
  },
  redFixtures: [
    {
      id: "response-required-said-as-request",
      describe: "a response field that becomes required is explained as Requests without it are rejected",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/pr-check.json": canned(1, JSON.stringify({ annotations: [{ title: "C01 breaking: now required", message: "phone is now required in Customer. Requests without it are rejected." }] })),
          "tool/bump.json": canned(0, JSON.stringify({ changelog: "" })),
        }),
    },
    {
      id: "changeset-response-said-as-request",
      describe: "a ChangeSet surface sentence explains a response field that becomes required as a request rule",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/pr-check.json": canned(1, JSON.stringify({ format: "lockstep.changeset/1", wire: [], causes: [], decisions: {}, findings: [], surface: { "ts:harbor": [{ package: "ts:harbor", symbol: "ts:Customer.phone", symbolKind: "field", change: "now-required", sentence: "TypeScript: Customer.phone is now required. Requests without it are rejected." }] } })),
          "tool/bump.json": canned(0, JSON.stringify({ format: "lockstep.changeset/1", wire: [], causes: [], decisions: {}, findings: [], surface: {} })),
        }),
    },
    {
      id: "changeset-says-nothing",
      describe: "pr-check and bump print ChangeSets with no wire text and no sentence on every own pair",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/pr-check.json": canned(0, JSON.stringify({ format: "lockstep.changeset/1", wire: [], causes: [], decisions: {}, findings: [], surface: {} })),
          "tool/bump.json": canned(0, JSON.stringify({ format: "lockstep.changeset/1", wire: [], causes: [], decisions: {}, findings: [], surface: {} })),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CH-07: a newly required parameter is reported with the CLI flag and the Python keyword.
// ------------------------------------------------------------------------------------------------

export const ch07 = defineCriterion({
  id: "change-impact/CH-07",
  area: "change-impact",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const [pair] = ownPairs(ctx, join(ctx.scratch, "pairs"), ["H05-required-query"]).pairs;
    if (!pair) return ctx.unknown("the own pair H05-required-query is stale (its edit no longer matches the Harbor spec)");
    let flag = "--region";
    let keyword = "region";
    if (ctx.subject.kind !== "fixture") {
      const { head } = await pairKits(ctx, pair);
      const row = head.manifest?.operations.find((operation) => operation.key === "GET /v1/orders");
      const cli = (row?.cli as { flags?: Record<string, string> } | undefined)?.flags?.region;
      const py = (row?.python as { kwargs?: { query?: Array<{ wire: string; name: string }> } } | undefined)?.kwargs?.query?.find((field) => field.wire === "region")?.name;
      if (!cli || !py) return ctx.unknown("the new kit's manifest has no CLI flag or Python keyword for region");
      flag = cli;
      keyword = py;
    }
    const result = await prCheck(ctx, pair);
    const text = `${printed(result)}\n${prCheckDoc(result)?.comment ?? ""}`;
    const hasFlag = text.includes(flag);
    const hasKeyword = new RegExp(`\\b${keyword}=|python[^\\n]*\\b${keyword}\\b|\\b${keyword}\\b[^\\n]*python`, "i").test(text);
    const evidence: EvidenceRef[] = [exitLine("pr-check on Harbor plus a required region query", result), { kind: "text", summary: `names ${flag}: ${hasFlag}; names the Python keyword ${keyword}: ${hasKeyword}` }];
    if (!hasFlag || !hasKeyword) return ctx.fail(`pr-check does not name ${[!hasFlag ? `the CLI flag ${flag}` : "", !hasKeyword ? `the Python keyword ${keyword}` : ""].filter(Boolean).join(" or ")}`, evidence);
    return ctx.pass(`pr-check names ${flag} and the Python keyword ${keyword}`, evidence);
  },
  redFixtures: [
    {
      id: "no-flag-named",
      describe: "pr-check lists the command orders list but never the flag --region",
      build: (fx) => cannedTree(fx, "tree", { "tool/pr-check.json": canned(0, JSON.stringify({ verdict: { conclusion: "success", title: "No API change in this spec edit" }, comment: "orders list" })) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CH-08: an operationId change on an existing method and path is a rename, not an added operation.
// ------------------------------------------------------------------------------------------------

// v2: a rename is a legacy rename row, a wire row about the operation id, or a renamed surface change of
// the ChangeSet; "shown as added" is a legacy added row, or an added endpoint or an added method with no
// rename beside it.
export const ch08 = defineCriterion({
  id: "change-impact/CH-08",
  area: "change-impact",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const [pair] = ownPairs(ctx, join(ctx.scratch, "pairs"), ["H29-operation-id-renamed"]).pairs;
    if (!pair) return ctx.unknown("the own pair H29-operation-id-renamed is stale");
    let oldName = "orders.listItems";
    let newName = "orders.listItemsOfOrder";
    if (ctx.subject.kind !== "fixture") {
      const kits = await pairKits(ctx, pair);
      const name = (subject: typeof kits.base) => ((subject.manifest?.operations.find((operation) => operation.key === "GET /v1/orders/{id}/items")?.ts as { path?: string[] } | undefined)?.path ?? []).join(".");
      oldName = name(kits.base);
      newName = name(kits.head);
      if (!oldName || !newName) return ctx.unknown("a kit's manifest has no TypeScript name for GET /v1/orders/{id}/items");
    }
    const result = await prCheck(ctx, pair);
    const doc = prCheckDoc(result);
    const changeDoc = asChangeDoc(jsonOf(result));
    const rows = doc?.report?.changes ?? changeDoc?.wire ?? [];
    const rename = reportsRename(changeDoc);
    const added = showsAddedOperation(changeDoc);
    const text = `${printed(result)}\n${doc?.comment ?? ""}`;
    const named = text.includes(oldName) && text.includes(newName);
    const evidence: EvidenceRef[] = [exitLine("pr-check on Harbor with listOrderItems renamed", result), { kind: "result", summary: `${rows.length} change rows; rename row: ${rename}; shown as added: ${added}; names ${oldName} and ${newName}: ${named}` }];
    const problems: string[] = [];
    if (!rename) problems.push("no rename is reported");
    if (added) problems.push("the operation is shown as added");
    if (!named) problems.push(`the old and new SDK names (${oldName}, ${newName}) are not both printed`);
    if (problems.length) return ctx.fail(`an operationId change on an existing path: ${problems.join("; ")}`, evidence);
    return ctx.pass(`reported as a rename from ${oldName} to ${newName}`, evidence);
  },
  redFixtures: [
    {
      id: "rename-as-added",
      describe: "pr-check lists the renamed operation as an added method and says nothing of the old one",
      build: (fx) => cannedTree(fx, "tree", { "tool/pr-check.json": canned(0, JSON.stringify({ report: { changes: [{ id: "C01", kind: "safe", category: "added-operation" }] }, impact: { surfaces: [{ surface: "typescript", methods: [{ name: "client.orders.listItemsOfOrder", status: "added" }] }] } })) }),
    },
    {
      id: "changeset-rename-as-added",
      describe: "a ChangeSet lists the renamed operation as a removed and an added method, with no rename",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/pr-check.json": canned(
            1,
            JSON.stringify({
              format: "lockstep.changeset/1", wire: [], causes: [], decisions: {}, findings: [],
              surface: {
                "ts:harbor": [
                  { package: "ts:harbor", symbol: "ts:client.orders.listItems", symbolKind: "method", change: "removed", before: { name: "client.orders.listItems", kind: "method" } },
                  { package: "ts:harbor", symbol: "ts:client.orders.listItemsOfOrder", symbolKind: "method", change: "added", after: { name: "client.orders.listItemsOfOrder", kind: "method" } },
                ],
              },
            }),
          ),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CH-11: diff --json written to a pipe is complete, valid JSON that holds every change.
// ------------------------------------------------------------------------------------------------

/** A synthetic pair big enough that the JSON is far past a pipe buffer: n resources, one field renamed in each. */
export function bigPair(dir: string, n: number): Pair {
  const spec = (field: string) => {
    const lines = ["openapi: 3.0.3", "info: { title: Bulk, version: '1' }", "paths:"];
    for (let i = 0; i < n; i += 1) {
      lines.push(`  /v1/r${i}/{id}:`, "    get:", `      operationId: getR${i}`, "      parameters:", "        - { name: id, in: path, required: true, schema: { type: string } }", "      responses:", "        '200':", "          description: ok", "          content:", "            application/json:", "              schema:", `                $ref: '#/components/schemas/R${i}'`);
    }
    lines.push("components:", "  schemas:");
    for (let i = 0; i < n; i += 1) lines.push(`    R${i}:`, "      type: object", `      required: [id, ${field}]`, "      properties:", "        id: { type: string }", `        ${field}: { type: string }`, "        note: { type: string }");
    return `${lines.join("\n")}\n`;
  };
  const base = join(dir, "bulk-v1.yaml");
  const head = join(dir, "bulk-v2.yaml");
  writeFileSync(base, spec("label"));
  writeFileSync(head, spec("title"));
  return { id: "bulk", change: `${n} required response fields renamed`, base, head };
}

// v2: the changes are the legacy changes array or the ChangeSet's wire rows plus surface changes.
export const ch11 = defineCriterion({
  id: "change-impact/CH-11",
  area: "change-impact",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const n = 300;
    const pair = bigPair(ctx.scratch, n);
    const result = await runOnce(ctx, "diff", [pair.base, pair.head, "--json"], { timeoutMs: 180_000, fresh: true });
    const evidence: EvidenceRef[] = [exitLine(`diff --json on ${n} renamed fields, read through a pipe`, result), { kind: "result", summary: `${result.stdout.length} bytes on stdout` }];
    const doc = asChangeDoc(parseJson(result.stdout));
    if (!doc) return ctx.fail(`diff --json through a pipe is not valid JSON (${result.stdout.length} bytes; cut short?)`, evidence);
    const count = changeCount(doc);
    if (count < n) return ctx.fail(`diff --json through a pipe holds ${count} changes for ${n} renamed fields`, evidence);
    return ctx.pass(`diff --json through a pipe is valid and holds ${count} changes`, evidence);
  },
  redFixtures: [
    {
      id: "pipe-truncated",
      describe: "diff --json through a pipe stops after 512 bytes",
      build: (fx) => cannedTree(fx, "tree", { "tool/diff.json": canned(0, `{\n  "mode": "predicted",\n  "changes": [\n    { "id": "C001", "kind": "breaking", "category": "field-re`) }),
    },
    {
      id: "changeset-pipe-truncated",
      describe: "a ChangeSet written to a pipe stops after 1024 bytes",
      build: (fx) => cannedTree(fx, "tree", { "tool/diff.json": canned(1, JSON.stringify({ format: "lockstep.changeset/1", wire: Array.from({ length: 40 }, (_, index) => ({ rule: "response-required-property-removed", level: "error", direction: "response", text: `removed the required property label from the response of getR${index}` })) }).slice(0, 1024)) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CH-12: observe mode counts equal the labels of the observe set. CH-13: precision on real pairs.
// ------------------------------------------------------------------------------------------------

interface ObserveSet {
  schema?: string;
  pairs: Array<{ id: string; base: string; head: string; observedFailures: number; predictedBreaking: number }>;
}

// v2: the counts are the legacy observedFailures and breaking, or the ChangeSet's observe block and
// api.breaking (design bend of stage L0: a ChangeSet made with --observe carries observe.observedFailures).
export const ch12 = defineCriterion({
  id: "change-impact/CH-12",
  area: "change-impact",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const set = labelsOf<ObserveSet>(ctx, "wire/change-impact/observe");
    if (!set) return ctx.unknown("the observe set (wire/change-impact/observe) is not committed yet");
    const root = dataPathOf(ctx, join("labels", "wire", "change-impact"));
    const evidence: EvidenceRef[] = [];
    const off: string[] = [];
    for (const row of set.pairs) {
      const result = await runOnce(ctx, "diff", [join(root, row.base), join(root, row.head), "--observe", "--json"], { timeoutMs: 300_000 });
      const counts = observeCounts(asChangeDoc(jsonOf(result)));
      evidence.push({ kind: "result", summary: `${row.id}: observed ${counts.observed ?? "?"} (label ${row.observedFailures}), predicted breaking ${counts.breaking ?? "?"} (label ${row.predictedBreaking})` });
      if (counts.observed !== row.observedFailures || counts.breaking !== row.predictedBreaking) off.push(row.id);
    }
    if (off.length) return ctx.fail(`observe counts differ from the labels on ${off.join(", ")}`, evidence);
    return ctx.pass(`observe counts equal the labels on ${set.pairs.length} pairs`, evidence);
  },
  redFixtures: [
    {
      id: "observe-overclaims",
      describe: "observe counts 9 failures on the Acme pair, including a safe enum-added change, where the label says 7",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/observe.json": JSON.stringify({ pairs: [{ id: "acme", base: "a.yaml", head: "b.yaml", observedFailures: 7, predictedBreaking: 8 }] }),
          "tool/diff.json": canned(1, JSON.stringify({ observedFailures: 9, breaking: 8 })),
        }),
    },
    {
      id: "changeset-observe-missing",
      describe: "diff --observe --json prints a ChangeSet with 8 breaking causes and no observed count",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/observe.json": JSON.stringify({ pairs: [{ id: "acme", base: "a.yaml", head: "b.yaml", observedFailures: 7, predictedBreaking: 8 }] }),
          "tool/diff.json": canned(1, JSON.stringify({ format: "lockstep.changeset/1", wire: [], surface: {}, api: { breaking: ["wc_1", "wc_2", "wc_3", "wc_4", "wc_5", "wc_6", "wc_7", "wc_8"] } })),
        }),
    },
  ],
});

export const ch13 = defineCriterion({
  id: "change-impact/CH-13",
  area: "change-impact",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const pairs = realPairs(ctx)?.filter((row) => row.changes?.length);
    if (!pairs?.length) return ctx.unknown("the labeled real pairs (wire/change-impact/real-pairs) are not committed yet");
    let shown = 0;
    let defect = 0;
    let unlabeled = 0;
    const evidence: EvidenceRef[] = [];
    for (const row of pairs) {
      const doc = jsonOf(await runOnce(ctx, "diff", [row.pair.base, row.pair.head, "--json"], { timeoutMs: 300_000 })) as { changes?: Array<{ kind?: string; category?: string; path?: string }> } | undefined;
      const labels = new Map((row.changes ?? []).map((change) => [change.key, change.class]));
      for (const change of (doc?.changes ?? []).filter((item) => item.kind === "breaking")) {
        const label = labels.get(`${change.category}:${change.path}`);
        if (!label) {
          unlabeled += 1;
          continue;
        }
        shown += 1;
        if (label === "defect") defect += 1;
      }
    }
    evidence.push({ kind: "result", summary: `${defect} of ${shown} labeled breaking rows are defects; ${unlabeled} shown rows have no label` });
    if (shown === 0) return ctx.unknown("no shown breaking row matched a label", evidence);
    if (unlabeled > shown * 0.1) return ctx.unknown(`${unlabeled} shown breaking rows have no label; relabel before judging precision`, evidence);
    const precision = defect / shown;
    if (precision >= 0.9) return ctx.pass(`precision on class defect ${precision.toFixed(2)} (${defect} of ${shown})`, evidence);
    return ctx.fail(`precision on class defect ${precision.toFixed(2)} (${defect} of ${shown}, at least 0.9 needed)`, evidence);
  },
  redFixtures: [
    {
      id: "direction-blind-breaking",
      describe: "diff shows response enum removals and nullable request fields as breaking, labeled not defects",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "labels/wire/change-impact/real-pairs.json": JSON.stringify({ pairs: [{ id: "acme", base: "a.yaml", head: "b.yaml", changes: [{ key: "enum-removed:schema.Widget.state", class: "false" }, { key: "nullable:schema.WidgetUpdate.description", class: "false" }, { key: "required-added:schema.NewWidget.owner_id", class: "defect" }] }] }),
          "tool/diff.json": canned(0, JSON.stringify({ changes: [{ kind: "breaking", category: "enum-removed", path: "schema.Widget.state" }, { kind: "breaking", category: "nullable", path: "schema.WidgetUpdate.description" }, { kind: "breaking", category: "required-added", path: "schema.NewWidget.owner_id" }] })),
        }),
    },
  ],
});
