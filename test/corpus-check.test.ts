import { describe, expect, it } from "vitest";
import { checkCorpusManifest } from "../src/corpus-check.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The sweep must survive its worst children: a passing spec, a claim failure,
// a crash before any verdict, and a hang. One isolated child each.
const FAKE_CLI = `
const file = process.argv[3] ?? "";
if (file.endsWith("pass.json")) {
  console.log(JSON.stringify({ ok: true, claims: [{ id: "1", title: "SDK equals HTTP", ok: true, detail: "" }] }));
} else if (file.endsWith("fail.json")) {
  console.log(JSON.stringify({ ok: false, claims: [{ id: "1", title: "SDK equals HTTP", ok: false, detail: "3 findings" }] }));
  process.exit(1);
} else if (file.endsWith("crash.json")) {
  console.error("TypeError: boom");
  process.exit(1);
} else {
  setTimeout(() => {}, 60000);
}
`;

function makeLab(): { manifest: string; cli: string } {
  const dir = mkdtempSync(join(tmpdir(), "corpus-check-"));
  const cli = join(dir, "fake-cli.js");
  writeFileSync(cli, FAKE_CLI);
  const specs = ["pass", "fail", "crash", "hang"].map((name) => {
    const file = join(dir, `${name}.json`);
    writeFileSync(file, "{}");
    return { name, file };
  });
  const manifest = join(dir, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ specs: [...specs, { name: "unfetched", file: join(dir, "absent.json") }] }));
  return { manifest, cli };
}

describe("corpus-check", () => {
  it("aggregates pass, claim failure, crash, hang, and missing without dying", async () => {
    const lab = makeLab();
    const report = await checkCorpusManifest(lab.manifest, { cliPath: lab.cli, jobs: 4, timeoutMs: 2000 });
    expect(report.attempted).toBe(4);
    expect(report.clean).toBe(1);
    expect(report.missing).toEqual(["unfetched"]);
    const byName = new Map(report.results.map((row) => [row.name, row]));
    expect(byName.get("pass")?.ok).toBe(true);
    expect(byName.get("fail")?.claims[0]?.detail).toBe("3 findings");
    expect(byName.get("crash")?.error).toContain("boom");
    expect(byName.get("hang")?.error).toContain("killed after 2s");
    expect(report.claimFailures.find((f) => f.title === "SDK equals HTTP")?.count).toBe(1);
    expect(report.claimFailures.find((f) => f.title === "no verdict")?.count).toBe(2);
  }, 20000);
});
