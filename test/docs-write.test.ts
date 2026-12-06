// docs-check --write (design PR 9 section 3.8, acceptance 6.2 E3): local sources only, findings blamed on
// docs only, a unique replacement only, and applying a plan twice leaves the file as the first time did.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Blame, Finding } from "../src/findings/types.js";
import type { DocsModel } from "../src/docs/types.js";
import { applyEdits, planEdits, toPatch } from "../src/docs/write.js";

const E3 = join(import.meta.dirname, "fixtures/docs/models/e3");
const MODEL = JSON.parse(readFileSync(join(E3, "write.json"), "utf8")) as DocsModel;
const roots: string[] = [];

function site(): string {
  const root = mkdtempSync(join(tmpdir(), "lockstep-docs-write-"));
  roots.push(root);
  cpSync(join(E3, "site"), root, { recursive: true });
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function codeOf(id: string): string {
  return MODEL.blocks.find((block) => block.id === id)!.code;
}
function finding(id: string, blame: Blame, edit?: { block: string; find: string; text: string }): Finding {
  const fix = edit
    ? { summary: "replace", edit: { file: edit.block, start: codeOf(edit.block).indexOf(edit.find), end: codeOf(edit.block).indexOf(edit.find) + edit.find.length, text: edit.text } }
    : undefined;
  return {
    code: "LS-DOCS-UNKNOWN-FIELD",
    tool: "docs-check",
    kind: "unknown-field",
    claim: "fixture",
    blame,
    subject: "docs",
    evidence: [{ class: "static-resolved", source: "docs" }],
    evidenceClass: "static-resolved",
    severity: "medium",
    confidence: "high",
    fingerprint: id,
    ...(edit ? { anchors: [edit.block] } : {}),
    ...(fix ? { fix } : {}),
  };
}

const FINDINGS: Finding[] = [
  finding("f-typo", "docs", { block: "db_qs_send", find: '"form"', text: '"from"' }),
  finding("f-path", "docs", { block: "db_qs_list", find: "/email", text: "/emails" }),
  finding("f-spec", "spec", { block: "db_qs_again", find: "/email", text: "/emails" }),
  finding("f-generated", "docs", { block: "db_ref_list", find: "/email", text: "/emails" }),
  finding("f-remote", "docs", { block: "db_remote", find: "POST", text: "PUT" }),
  finding("f-nofix", "docs"),
  finding("f-overlap", "docs", { block: "db_qs_send", find: '"form": "a', text: '"from": "a' }),
];

describe("planEdits", () => {
  it("keeps only unique local fixes blamed on docs, with a reason for every other finding", () => {
    const plan = planEdits(FINDINGS, MODEL, site());
    expect(plan.edits.map((edit) => edit.finding)).toEqual(["f-typo", "f-path"]);
    expect(Object.fromEntries(plan.skipped.map((skip) => [skip.finding, skip.reason]))).toEqual({
      "f-spec": "blame-not-docs",
      "f-generated": "generated-page",
      "f-remote": "not-local",
      "f-nofix": "ambiguous-fix",
      "f-overlap": "overlaps",
    });
  });

  it("maps a block offset to the one place the block sits, using the fence line when the code repeats", () => {
    const root = site();
    const text = readFileSync(join(root, "docs/quickstart.md"), "utf8");
    const plan = planEdits(FINDINGS, MODEL, root);
    const path = plan.edits.find((edit) => edit.finding === "f-path")!;
    // db_qs_list and db_qs_again hold the same code; the edit lands in the first, under "## List emails".
    expect(text.slice(path.start, path.end)).toBe("/email");
    expect(text.lastIndexOf("## List emails\n", path.start)).toBeGreaterThan(-1);
    expect(text.indexOf("## List emails again")).toBeGreaterThan(path.start);
  });

  it("calls a fix ambiguous when the block's code is no longer in the file once", () => {
    const root = site();
    writeFileSync(join(root, "docs/quickstart.md"), "# Quickstart\n\nnothing here\n");
    const plan = planEdits([FINDINGS[0]!], MODEL, root);
    expect(plan.skipped).toEqual([{ finding: "f-typo", reason: "ambiguous-fix" }]);
  });
});

describe("applyEdits and toPatch", () => {
  it("applies once; a second apply writes nothing and leaves the same file", () => {
    const root = site();
    const plan = planEdits(FINDINGS, MODEL, root);
    expect(applyEdits(plan, root)).toEqual(["docs/quickstart.md"]);
    const once = readFileSync(join(root, "docs/quickstart.md"), "utf8");
    expect(once).toContain('-d \'{"from": "a@acme.test"');
    expect(once).toContain("## List emails\n\n```bash\ncurl -X GET https://api.acme.test/emails\n```");
    expect(once).toContain("## List emails again\n\n```bash\ncurl -X GET https://api.acme.test/email\n```");
    expect(applyEdits(plan, root)).toEqual([]);
    expect(readFileSync(join(root, "docs/quickstart.md"), "utf8")).toBe(once);
  });

  it("refuses a file that changed since the plan", () => {
    const root = site();
    const plan = planEdits(FINDINGS, MODEL, root);
    writeFileSync(join(root, "docs/quickstart.md"), readFileSync(join(root, "docs/quickstart.md"), "utf8").replace("Bearer", "Token"));
    expect(() => applyEdits(plan, root)).toThrow(/changed since the edits were planned/);
  });

  it("writes a unified diff of the same edits, and none once they are in", () => {
    const root = site();
    const plan = planEdits(FINDINGS, MODEL, root);
    const patch = toPatch(plan, root);
    expect(patch).toContain("--- a/docs/quickstart.md\n+++ b/docs/quickstart.md\n");
    expect(patch).toContain(`-  -d '{"form": "a@acme.test", "to": "b@acme.test"}'`);
    expect(patch).toContain(`+  -d '{"from": "a@acme.test", "to": "b@acme.test"}'`);
    expect(patch).toContain("+curl -X GET https://api.acme.test/emails");
    applyEdits(plan, root);
    expect(toPatch(plan, root)).toBe("");
  });
});
