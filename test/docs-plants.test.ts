// G9-09, executed half, as a test: every Harbor docs plant of bench/data/plants/docs/plants.json (curl, Go
// net/http, TypeScript and Python pages, 38 plants) is reported on its own block with the planted kind, and the
// 16 controls (clean page, another valid enum value, another id, a localhost block) give no finding at all.
// Static mode, in process, against examples/harbor/openapi.yaml and the two hand-written Harbor SDKs.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readDocsPlants, scorePlants, type DocsControl, type DocsPlant } from "../bench/truth/tools/docs.js";
import { checkDocs } from "../src/docs/index.js";
import { sdkMayName } from "../src/docs/judge/sdk-text.js";
import { createRuntimeContext } from "../src/runtime/context.js";

const ROOT = join(import.meta.dirname, "..");
const DATA = join(ROOT, "bench", "data");
const HAND = join(ROOT, "bench", "criteria", "published-audit", "fixtures", "hand");
const work = mkdtempSync(join(tmpdir(), "ls-docs-plants-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const loaded = readDocsPlants(DATA);
if (!loaded) throw new Error("bench/data/plants/docs/plants.json is missing");

async function kindsFor(entry: DocsPlant | DocsControl): Promise<string[]> {
  const dir = mkdtempSync(join(work, "p-"));
  cpSync(join(DATA, "plants", "docs", "pages"), join(dir, "pages"), { recursive: true });
  if (entry.mutation) {
    const file = join(dir, entry.mutation.file);
    const text = readFileSync(file, "utf8");
    expect(text.split(entry.mutation.find).length - 1).toBe(1);
    writeFileSync(file, text.replace(entry.mutation.find, entry.mutation.replace));
  }
  const report = await checkDocs(
    {
      source: join(dir, entry.page),
      spec: [join(ROOT, "examples", "harbor", "openapi.yaml")],
      sdks: [`ts:${join(HAND, "ts", "harbor-node")}`, `py:${join(HAND, "py", "harbor_py")}`],
      hosts: ["api.harbor.test"],
      mode: "static",
      run: false,
      format: "json",
      set: {},
      agentDocs: false,
    } as Parameters<typeof checkDocs>[0],
    createRuntimeContext({ cwd: dir, processEnv: {} }),
  );
  const planted = "kind" in entry && typeof (entry as DocsPlant).expect === "object";
  if (!planted || !entry.mutation) return report.findings.filter((finding) => finding.severity !== "info").map((finding) => `${finding.kind}:${finding.severity}`);
  const needle = entry.mutation.replace.trim().split("\n")[0]!;
  const byPrint = new Map(report.findings.map((finding) => [finding.fingerprint, finding.kind]));
  const blocks = report.examples.filter((example) => (example.code ?? "").includes(needle));
  expect([entry.id, blocks.length > 0]).toEqual([entry.id, true]);
  return blocks.flatMap((example) => (example.findings ?? []).map((print) => byPrint.get(print as string) ?? String(print)));
}

describe("docs-check on the Harbor docs plants (G9-09 executed half, static mode)", () => {
  it("finds every planted kind on its block and leaves every control clean", async () => {
    const outcomes = new Map<string, string[]>();
    for (const entry of [...loaded.plants, ...loaded.controls]) outcomes.set(entry.id, await kindsFor(entry));
    const score = scorePlants(loaded.plants, loaded.controls, outcomes);
    expect({ missed: score.missed, noisy: score.noisyControls.map((id) => [id, outcomes.get(id)]) }).toEqual({ missed: [], noisy: [] });
    expect(score.executed).toEqual({ plants: 38, caught: 38 });
    expect(score.controls).toEqual({ controls: 16, clean: 16 });
  }, 300_000);
});

describe("an SDK may rename response fields (judge/sdk-text.ts)", () => {
  it("a read is the SDK's business when the SDK writes the name or converts key case", () => {
    expect(sdkMayName(join(HAND, "ts", "harbor-node"), "createdAt")).toBe(false);
    expect(sdkMayName(join(HAND, "ts", "harbor-node"), "customers")).toBe(true);
    const renaming = mkdtempSync(join(work, "sdk-"));
    writeFileSync(join(renaming, "index.js"), "const camelcaseKeys = require('camelcase-keys');\nmodule.exports = (body) => camelcaseKeys(body, { deep: true });\n");
    expect(sdkMayName(renaming, "createdAt")).toBe(true);
  });
});
