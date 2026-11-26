import { describe, expect, it } from "vitest";
import { STANDIN_INVALID_HEADER } from "../src/contract/marks.js";
import { openContract } from "../src/contract/doc.js";
import { GATING_BLAMES, exitCodeOf } from "../src/verdict/verdict.js";
import { header } from "../src/wirekit/exchange.js";
import { lines, standInRun } from "./support/standin-run.js";

// The stand-in, the control subject, the judge and the verdict together, on real sockets. A sender
// that follows the document, judged as the control and as an SDK, must not fail a run against the
// stand-in; an answer the stand-in itself got wrong is quarantined and never the buyer's failure.

describe("a run against the stand-in, sent by the control", () => {
  it.each([["Harbor", "examples/harbor/openapi.yaml"], ["the stand-in fixture", "test/fixtures/standin/depot.yaml"], ["the cases fixture", "test/fixtures/cases/shop.yaml"]])("%s: nothing gates, nothing is blamed on the sender or the API, exit 0", async (_name, path) => {
    const contract = openContract(path);
    const run = await standInRun(contract);
    expect(run.calls.length).toBeGreaterThan(contract.keys().length);
    expect(lines(run.findings.filter((finding) => GATING_BLAMES.includes(finding.blame)))).toEqual([]);
    expect(run.verdict.gating).toEqual([]);
    expect(run.verdict.result).toBe("pass");
    expect(exitCodeOf(run.verdict)).toBe(0);
    // The run proved something: both senders have proven cells, and the stand-in did not mark an answer.
    expect(run.verdict.coverage.bySubject.control!.proven).toBeGreaterThan(0);
    expect(run.verdict.coverage.bySubject.faithful!.proven).toBeGreaterThan(0);
    expect(run.target.stats().invalid).toBe(0);
  });

  it("Harbor: every operation is proven on both senders", async () => {
    const contract = openContract("examples/harbor/openapi.yaml");
    const run = await standInRun(contract);
    expect(run.refusedInputs).toEqual([]);
    expect(run.verdict.operations.filter((row) => row.status !== "proven").map((row) => `${row.operation} ${row.status}`)).toEqual([]);
    expect(run.verdict.coverage.proven).toBe(contract.keys().length);
  });

  it("an answer the stand-in got wrong is marked on the wire, blamed on the stand-in, quarantined, and the run still passes", async () => {
    const contract = openContract("test/fixtures/standin/broken.yaml");
    const run = await standInRun(contract);
    expect(run.target.stats().invalid).toBeGreaterThan(0);
    const marked = run.calls.flatMap((call) => (call.result.kind === "ran" ? call.result.records : [])).filter((record) => record.exchange.response && header(record.exchange.response, STANDIN_INVALID_HEADER) !== undefined);
    expect(marked.length).toBe(run.target.stats().invalid);
    const response = run.findings.filter((finding) => finding.code.startsWith("LS-RES-"));
    expect(response.length).toBeGreaterThan(0);
    expect([...new Set(response.map((finding) => finding.blame))]).toEqual(["standin"]);
    expect(run.verdict.quarantined.length).toBeGreaterThan(0);
    expect(run.verdict.gating).toEqual([]);
    expect(exitCodeOf(run.verdict)).toBe(0);
    // A marked answer proves nothing about the operation.
    const impossible = run.verdict.operations.find((row) => row.operation === "GET /impossible")!;
    expect(impossible.subjects.map((cell) => cell.status)).not.toContain("proven");
  });
});
