// Review finding R3 (rv-review): the check of a wire repro must exit 1 while the finding stands (design 4.7, gate
// G10-10). Its check is `lockstep read <sdk> --spec <ref> --claims --json | node -e FILTER <kind> '<op>'`, and
// `lockstep read --claims` never writes a finding of kind deprecated-still-shipped (only the judged pipeline makes that
// kind, from a sends claim on a deprecated operation), so the check exited 0, "finding gone", while the SDK still sent
// the call. Also review nit N1: a folder typed in the fleet door has no owner, and the check read `github:/node`.
// Every shown wire repro of the Harbor report is run here as written, with `lockstep` the built CLI.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildJudgedReport } from "../src/org/judged/run.js";
import { buildFactsReport } from "../src/org/report/facts.js";
import { harborFleet, judgedOptions, SDK, testRuntime } from "./fixtures/org-judged/core/harbor.js";

const CLI = resolve("dist/src/cli.js");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-review-repro-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The check as the customer's CI runs it, with `lockstep` the CLI built from this tree. */
function run(check: string): { status: number | null; stderr: string } {
  expect(check.startsWith("lockstep read ")).toBe(true);
  const local = `${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)}${check.slice("lockstep".length)}`;
  const result = spawnSync("sh", ["-c", local], { encoding: "utf8", timeout: 120_000 });
  return { status: result.status, stderr: result.stderr.slice(-300) };
}

async function report() {
  const { inventory, sources } = harborFleet(["node", "python"]);
  const facts = { facts: [], notCompared: [] };
  const factsReport = buildFactsReport(inventory, facts, { version: "0.0.0", now: new Date("2026-12-06T12:00:00Z"), command: "lockstep fleet" });
  return buildJudgedReport({ inventory, facts, factsReport, options: judgedOptions(), sources }, testRuntime());
}

describe("wire repro checks", () => {
  it("exit 1 for every shown wire repro while its finding stands, deprecated-still-shipped included", async () => {
    const rows = (await report()).findings.filter((row) => row.disposition === "shown" && row.fix?.kind === "wireRepro");
    expect(rows.map((row) => row.kind)).toContain("deprecated-still-shipped");
    for (const row of rows) {
      const check = row.fix!.kind === "wireRepro" ? row.fix!.check : "";
      expect(check, "a fleet-door folder is read as typed, never as github:/<label>").not.toContain("github:/");
      const { status, stderr } = run(check);
      expect(status, `${row.kind} ${row.finding.operationKey} on ${row.surface}: ${stderr}`).toBe(1);
    }
  }, 180_000);

  it("exits 0 for deprecated-still-shipped once the SDK no longer sends the operation", async () => {
    const row = (await report()).findings.find((finding) => finding.disposition === "shown" && finding.kind === "deprecated-still-shipped" && finding.surface === "local/node");
    expect(row, "the docs deprecate GET /v1/orders/{id} and node still sends it").toBeDefined();
    const check = row!.fix!.kind === "wireRepro" ? row!.fix!.check : "";
    // The same SDK with the deprecated call removed, read from a copy.
    const copy = join(scratch, "node");
    cpSync(SDK.node, copy, { recursive: true });
    const index = join(copy, "index.js");
    const lines = readFileSync(index, "utf8").split("\n");
    const sends = lines.findIndex((line) => /`\/v1\/orders\/\$\{[^}]+\}`/.test(line) && /"GET"/.test(line));
    expect(sends, "the line of index.js that sends GET /v1/orders/{id}").toBeGreaterThanOrEqual(0);
    lines[sends] = lines[sends]!.replace(/return this\.req\([^;]*\);/, "return undefined;");
    writeFileSync(index, lines.join("\n"));
    expect(check).toContain(SDK.node);
    const { status, stderr } = run(check.replace(SDK.node, copy));
    expect(status, stderr).toBe(0);
  }, 180_000);
});
