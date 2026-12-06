// The judged pipeline end to end on what the adversarial reviews of PR 10 found unguarded (fix-review stage):
// T5  the evidence check and the stub-spec refusal, at the level of judgeInventory, with a passing precision table;
// T2  an omission row is a fact only when its absence clears the evidence check and the show rule;
// T1  the matrix says "lacks" only for an absence the report states;
// S1  a run that held candidates back and shows nothing cannot say "no drift".
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PROBES } from "../src/org/judged/probes.js";
import { judgeInventory } from "../src/org/judged/run.js";
import type { JudgedCore, JudgedOptions } from "../src/org/judged/types.js";
import { renderJudgedHtml } from "../src/org/report/page.js";
import { judgeDoor } from "./fixtures/org-judged/door.js";
import { emptyTable, harborFleet, judgedOptions, NO_FACTS_REPORT, SDK, SPEC, testRuntime } from "./fixtures/org-judged/core/harbor.js";

const READER = PROBES.filter((probe) => probe.id === "sdk-sends-reference");
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-review-pipeline-"));
  scratch.push(dir);
  return dir;
}

/** The Harbor node and python SDKs, copied so a test can change one; `edit` gets the copied node folder. */
function harborCopy(edit: (node: string) => void = () => undefined): { node: string; python: string; root: string } {
  const root = temp();
  cpSync(SDK.node, join(root, "node"), { recursive: true });
  cpSync(SDK.python, join(root, "python"), { recursive: true });
  edit(join(root, "node"));
  return { node: join(root, "node"), python: join(root, "python"), root };
}

async function judge(dirs: { node: string; python: string }, options: JudgedOptions): Promise<JudgedCore> {
  const { inventory, sources } = harborFleet(["node", "python"]);
  sources.set("local/node", { root: dirs.node, label: "node", shown: dirs.node });
  sources.set("local/python", { root: dirs.python, label: "python", shown: dirs.python });
  return judgeInventory({ inventory, facts: { facts: [], notCompared: [] }, factsReport: NO_FACTS_REPORT, options, sources }, testRuntime(), { probes: READER });
}

describe("the evidence check in the pipeline (review T5)", () => {
  it("hides a finding whose SDK-side line does not carry the route, even with a passing precision table", async () => {
    // update() builds its path in a helper 70 lines above the class, so the request line names no segment of the route.
    const dirs = harborCopy((node) => {
      const file = join(node, "index.js");
      const text = readFileSync(file, "utf8")
        .replace("update(id, p) { return this.req(\"PUT\", `/v1/customers/${encodeURIComponent(id)}`, p); }", "update(id, p) {\n    const where = customerPath(id);\n    return this.req(\"PUT\", where, p);\n  }")
        .replace("class Base {", `function customerPath(id) {\n  return \`/v1/customers/\${encodeURIComponent(id)}\`;\n}\n${"// filler\n".repeat(70)}class Base {`);
      writeFileSync(file, text);
    });
    const core = await judge(dirs, judgedOptions());
    const put = core.findings.find((row) => row.finding.operationKey === "PUT /v1/customers/{id}");
    expect(put).toMatchObject({ disposition: "hidden", hiddenBecause: "evidence-incomplete" });
    expect(put!.precision).toBeUndefined();
    // The unchanged SDK shows the same finding: the evidence check, not the ledger, is what held it back.
    const plain = await judge({ node: SDK.node, python: SDK.python }, judgedOptions());
    expect(plain.findings.find((row) => row.finding.operationKey === "PUT /v1/customers/{id}")).toMatchObject({ disposition: "shown" });
  }, 120_000);
});

describe("the stub-spec refusal in the pipeline (review T5)", () => {
  const noReference = (): JudgedOptions => {
    const { spec: _spec, docs: _docs, ...rest } = judgedOptions();
    void _spec;
    void _docs;
    return rest;
  };

  it("does not choose an embedded spec under 30 percent of the widest SDK's requests, and takes the next reference", async () => {
    const stub = ["openapi: 3.0.3", "info: { title: harbor, version: 1.0.0 }", "paths:", "  /v1/customers:", "    get:", "      responses: { '200': { description: ok } }", ""].join("\n");
    const dirs = harborCopy((node) => writeFileSync(join(node, "openapi.yaml"), stub));
    const core = await judge(dirs, noReference());
    expect(core.references[0]?.from.kind).not.toBe("embedded-spec");
    expect(core.references[0]?.from.kind).toBe("consensus");
  }, 120_000);

  it("chooses the same embedded spec when it is the whole spec", async () => {
    const dirs = harborCopy((node) => cpSync(SPEC, join(node, "openapi.yaml")));
    const core = await judge(dirs, noReference());
    expect(core.references[0]?.from).toMatchObject({ kind: "embedded-spec", link: "local/node/openapi.yaml" });
  }, 120_000);
});

describe("omission rows and the show rule (review T2)", () => {
  const items = (core: JudgedCore) => core.findings.filter((row) => row.kind === "endpoint-missing-in-sdk" && row.omission?.reason === "absent-in-all-siblings");

  it("prints an absence as a fact row only when its kind clears the show rule", async () => {
    const shown = await judge({ node: SDK.node, python: SDK.python }, judgedOptions());
    expect(items(shown).length).toBeGreaterThan(0);
    expect(items(shown).every((row) => row.disposition === "fact")).toBe(true);
    // The same absences with no measured cell: held back, the ruling kept in the JSON, no fact row.
    const held = await judge({ node: SDK.node, python: SDK.python }, judgedOptions({ precision: emptyTable() }));
    expect(items(held).map((row) => row.finding.fingerprint).sort()).toEqual(items(shown).map((row) => row.finding.fingerprint).sort());
    for (const row of items(held)) expect(row).toMatchObject({ disposition: "hidden", hiddenBecause: "kind-not-reliable" });
    expect(held.findings.filter((row) => row.disposition === "fact" && row.omission && row.omission.reason !== "owner-annotation")).toEqual([]);
  }, 120_000);

  it("keeps the owner's own annotation as a fact row with no measured cell", async () => {
    const annotations = { version: 1 as const, annotations: [{ reason: "intentional" as const, surface: "local/node", operation: "POST /v1/shipments", note: "python only" }], from: ".lockstep/annotations.yml" };
    const core = await judge({ node: SDK.node, python: SDK.python }, judgedOptions({ precision: emptyTable(), annotations }));
    expect(core.findings.find((row) => row.surface === "local/node" && row.finding.operationKey === "POST /v1/shipments" && row.kind === "endpoint-missing-in-sdk")).toMatchObject({ disposition: "fact", omission: { reason: "owner-annotation" } });
  }, 120_000);
});

describe("the matrix states only the absences the report states (review T1)", () => {
  it("says lacks with a passing table, and not confirmed when the same absences are held back", async () => {
    const shown = await judge({ node: SDK.node, python: SDK.python }, judgedOptions());
    expect(shown.matrix.rows.find((row) => row.key === "POST /v1/shipments")).toMatchObject({ missingIn: ["local/node"], notConfirmed: [] });
    const held = await judge({ node: SDK.node, python: SDK.python }, judgedOptions({ precision: emptyTable() }));
    expect(held.matrix.rows.flatMap((row) => row.missingIn)).toEqual([]);
    expect(held.matrix.rows.find((row) => row.key === "POST /v1/shipments")).toMatchObject({ missingIn: [], notConfirmed: ["local/node"] });
  }, 120_000);

  it("prints no lacks cell on the page, and the view cannot say no drift, when every absence is held back (review S1)", async () => {
    const root = temp();
    const run = await judgeDoor(root, [`node=${SDK.node}`, `python=${SDK.python}`], { spec: [SPEC], precision: emptyTable() });
    expect(run.report.findings.filter((row) => row.disposition === "shown")).toEqual([]);
    expect(run.report.findings.some((row) => row.hiddenBecause === "kind-not-reliable")).toBe(true);
    expect(renderJudgedHtml(run.report)).not.toMatch(/<td>lacks<\/td>/);
    expect(run.view.matrix.flatMap((row) => row.missingIn)).toEqual([]);
    expect(run.view.summary).toMatchObject({ verdict: "cannot-judge", exit: 2 });
    expect(run.view.summary.reason).toMatch(/held back/);
    // With the passing table the page states the absences it shows.
    const passing = await judgeDoor(root, [`node=${SDK.node}`, `python=${SDK.python}`], { spec: [SPEC] });
    expect(renderJudgedHtml(passing.report)).toMatch(/<td>lacks<\/td>/);
  }, 120_000);
});
