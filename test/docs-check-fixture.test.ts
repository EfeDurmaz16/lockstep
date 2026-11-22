import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { indexCommanderCli } from "../src/docs-check/cli-source.js";
import { runDocsCheck } from "../src/docs-check/index.js";
import { indexPythonSdk } from "../src/docs-check/py-sdk.js";
import { docsCheckExitCode, formatDocsCheck } from "../src/docs-check/report.js";
import { resolveTsSdk } from "../src/docs-check/ts-check.js";

const root = join(import.meta.dirname, "fixtures", "docs-check");
const specPath = join(root, "openapi.yaml");

function fixtureOptions() {
  return {
    source: join(root, "docs"),
    spec: { path: specPath, ir: parseOpenApi(specPath, readFileSync(specPath, "utf8")) },
    tsSdks: [resolveTsSdk(join(root, "sdk-ts"))],
    pySdks: [indexPythonSdk(join(root, "sdk-py"))],
    cli: { name: "parcel", index: indexCommanderCli(join(root, "cli"), "parcel") },
  };
}

describe("docs-check on a docs folder with 7 good and 3 broken examples", () => {
  it("reports exactly the 3 broken examples and passes the 7 good ones", async () => {
    const report = await runDocsCheck(fixtureOptions());
    const drift = report.examples.filter((example) => example.status === "drift").map((example) => `${example.file}:${example.line}`);
    const ok = report.examples.filter((example) => example.status === "ok").map((example) => `${example.language}@${example.file}:${example.line}`);
    expect(drift).toEqual(["guides/messages.mdx:41", "guides/messages.mdx:47", "guides/messages.mdx:54"]);
    expect(ok).toEqual([
      "http@guides/messages.mdx:18",
      "javascript@guides/messages.mdx:24",
      "cli@guides/messages.mdx:31",
      "curl@quickstart.md:8",
      "typescript@quickstart.md:21",
      "python@quickstart.md:35",
      "json@quickstart.md:46",
    ]);
    expect(report.examples.filter((example) => example.status === "skipped").map((example) => example.reason)).toEqual(["language go is not checked"]);
    expect(report.prose).toEqual([]);
    expect(report.counts.paramDocs).toBe(2);
    expect(docsCheckExitCode(report)).toBe(1);
  });

  it("names what is wrong in each broken example and writes a corrected example", async () => {
    const report = await runDocsCheck(fixtureOptions());
    const byLine = new Map(report.examples.map((example) => [example.line, example]));
    const curl = byLine.get(41)!;
    expect(curl.findings.map((finding) => [finding.kind, finding.line])).toEqual([["unknown-field", 43], ["invalid-enum", 43]]);
    expect(curl.operations).toEqual(["POST /messages"]);
    expect(curl.corrected).toContain(`"subject": "Hello", "priority": "low"`);
    const ts = byLine.get(47)!;
    expect(ts.findings.map((finding) => finding.kind)).toEqual(["unknown-sdk-argument"]);
    expect(ts.corrected).toContain("parcel.messages.list({ status: \"sent\", limit: 10 })");
    const py = byLine.get(54)!;
    expect(py.findings.map((finding) => [finding.kind, finding.expected])).toEqual([["unknown-sdk-argument", "message_id"]]);
    expect(py.corrected).toContain(`client.messages.get(message_id="msg_123")`);
  });

  it("sends the matched good requests to the reference server and records the answers", async () => {
    const report = await runDocsCheck({ ...fixtureOptions(), execute: true });
    const executions = report.examples.flatMap((example) => example.executions.map((execution) => [example.language, execution.method, execution.status]));
    expect(executions).toEqual([
      ["http", "GET", 200],
      ["javascript", "GET", 404],
      ["curl", "POST", undefined],
      ["curl", "POST", 201],
    ]);
    const skippedBroken = report.examples.find((example) => example.line === 41)!.executions[0]!;
    expect(skippedBroken.note).toBe("not sent: static check already failed");
    expect(report.counts.drift).toBe(3);
  });

  it("prints every output format without losing a finding", async () => {
    const report = await runDocsCheck(fixtureOptions());
    expect(formatDocsCheck(report, "text")).toContain("2 pages, 11 code blocks: 10 checked (7 ok, 3 drift), 1 skipped.");
    const json = JSON.parse(formatDocsCheck(report, "json")) as { examples: { findings: Record<string, unknown>[] }[] };
    expect(json.examples.flatMap((example) => example.findings)).toHaveLength(4);
    expect(json.examples.flatMap((example) => example.findings).every((finding) => !("edits" in finding))).toBe(true);
    const repo = join(import.meta.dirname, "..");
    const annotations = formatDocsCheck(report, "github", { workspace: repo }).split("\n").filter((line) => line.startsWith("::error "));
    expect(annotations).toHaveLength(4);
    // GitHub attaches an annotation to the diff only when the path is relative to the repository root.
    expect(annotations.every((line) => line.startsWith("::error file=test/fixtures/docs-check/docs/guides/messages.mdx,line="))).toBe(true);
    expect(formatDocsCheck(report, "github", { workspace: join(repo, "test") }).split("\n")[0]).toMatch(/^::error file=fixtures\/docs-check\/docs\/guides\/messages\.mdx,line=43,/);
    expect(formatDocsCheck(report, "markdown")).toContain("| `guides/messages.mdx:50` | unknown-sdk-argument | error |");
  });
});
