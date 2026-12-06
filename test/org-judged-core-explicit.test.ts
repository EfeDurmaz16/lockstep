// The fleet door (design PR 10 section 3.11): typed `label=source` arguments become one family, local folders keep
// their place ("local/<label>"), a git checkout of a GitHub repository takes the org door's id, and the inventory
// ends in the same judged pipeline.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { distinctLabels, explicitInventory, inventoryFromSources, parseSources, splitLabel } from "../src/org/judged/explicit.js";
import { PROBES } from "../src/org/judged/probes.js";
import { judgeInventory } from "../src/org/judged/run.js";
import { memoryFactStore } from "../src/org/store.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { judgedOptions, NO_FACTS_REPORT, SDK, testRuntime } from "./fixtures/org-judged/core/harbor.js";

/** The fixture SDKs copied out of this repository, so no folder is inside a git checkout. */
function copies(): Record<keyof typeof SDK, string> {
  const root = mkdtempSync(join(tmpdir(), "lockstep-explicit-"));
  for (const [label, dir] of Object.entries(SDK)) cpSync(dir, join(root, label), { recursive: true });
  return { node: join(root, "node"), python: join(root, "python"), opaque: join(root, "opaque") };
}

const store = memoryFactStore(() => new Date("2026-12-06T12:00:00Z"));

describe("labels", () => {
  it("splits a leading name= and leaves npm:pkg and drive letters alone", () => {
    expect(splitLabel("node=./sdk")).toEqual({ label: "node", source: "./sdk" });
    expect(splitLabel("npm:harbor-node")).toEqual({ source: "npm:harbor-node" });
    expect(splitLabel("C:\\sdk")).toEqual({ source: "C:\\sdk" });
    expect(parseSources(["a=x", "y"], "cli")).toEqual([{ label: "a", source: "x", kind: "cli" }, { source: "y", kind: "cli" }]);
  });

  it("makes shared labels distinct by language, then by source", () => {
    expect(distinctLabels([{ label: "harbor", languages: ["javascript"], source: "a" }, { label: "harbor", languages: ["python"], source: "b" }, { label: "other", languages: [], source: "c" }])).toEqual(["harbor (javascript)", "harbor (python)", "other"]);
    expect(distinctLabels([{ label: "harbor", languages: ["python"], source: "a" }, { label: "harbor", languages: ["python"], source: "b" }])).toEqual(["harbor (a)", "harbor (b)"]);
  });
});

describe("explicitInventory", () => {
  it("builds one family of local surfaces with the typed label, else the package name, and lists what it cannot read", async () => {
    const dirs = copies();
    const { inventory, sources } = await explicitInventory([{ label: "node", source: dirs.node }, { source: dirs.python }, { label: "gone", source: join(dirs.node, "missing") }], testRuntime(), { title: "harbor", registry: false, store });
    const family = inventory.apis[0]!;
    expect(family.surfaces.map((surface) => [surface.id, surface.kind, surface.language, surface.package?.name])).toEqual([
      ["local/node", "sdk", "javascript", "harbor-node"],
      ["local/harbor-py", "sdk", "python", "harbor-py"],
    ]);
    expect(family.surfaces.every((surface) => surface.registry === undefined)).toBe(true);
    expect(inventory.skipped).toEqual([{ repo: `gone=${join(dirs.node, "missing")}`, reason: "unreadable", detail: expect.stringContaining("is not a folder") }]);
    expect(inventory.limits.complete).toBe(false);
    expect(sources.get("local/harbor-py")).toEqual({ root: dirs.python, label: "harbor-py", shown: dirs.python });
    expect((await inventoryFromSources([{ label: "node", source: dirs.node }], testRuntime(), { registry: false, store })).apis[0]!.surfaces.map((surface) => surface.id)).toEqual(["local/node"]);
    expect(family.docsUrl).toBeUndefined();
    // --docs is the family's docs, so the docs check applies on a fleet door run.
    expect((await inventoryFromSources([{ label: "node", source: dirs.node }], testRuntime(), { registry: false, store, docs: "./docs" })).apis[0]!.docsUrl).toBe("./docs");
  });

  it("gives a git checkout whose origin is on GitHub the org door's id, with the folder inside it", async () => {
    const dirs = copies();
    const repo = join(dirs.node, "..");
    const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    git("init", "-q");
    git("-c", "user.email=t@example.test", "-c", "user.name=t", "-c", "commit.gpgsign=false", "add", ".");
    git("-c", "user.email=t@example.test", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
    git("remote", "add", "origin", "https://github.com/harbor/harbor-sdks.git");
    const runtime = createRuntimeContext({ processEnv: { PATH: process.env.PATH }, cacheDir: mkdtempSync(join(tmpdir(), "lockstep-explicit-cache-")) });
    const { inventory } = await explicitInventory([{ label: "node", source: dirs.node }], runtime, { registry: false, store });
    const [surface] = inventory.apis[0]!.surfaces;
    expect(surface).toMatchObject({ id: "harbor/harbor-sdks#node", dir: "node", repo: { owner: "harbor", name: "harbor-sdks", sha: git("rev-parse", "HEAD").trim() } });

    // Review S7: a change git has not committed under the folder means the commit does not hold what was read, so
    // the folder stays local, with no commit link. A change in another folder of the checkout does not count.
    writeFileSync(join(dirs.python, "uncommitted.txt"), "elsewhere\n");
    const other = await explicitInventory([{ label: "node", source: dirs.node }], runtime, { registry: false, store });
    expect(other.inventory.apis[0]!.surfaces[0]).toMatchObject({ id: "harbor/harbor-sdks#node" });
    for (const change of [() => writeFileSync(join(dirs.node, "untracked.js"), "// new\n"), () => git("add", ".")]) {
      change();
      const dirty = await explicitInventory([{ label: "node", source: dirs.node }], runtime, { registry: false, store });
      const [local] = dirty.inventory.apis[0]!.surfaces;
      expect(local!.id).toBe("local/node");
      expect(local!.repo).not.toMatchObject({ owner: "harbor", name: "harbor-sdks" });
      expect(local!.repo?.sha ?? "").toBe("");
    }
  });

  it("ends in the same judged pipeline as the org door", async () => {
    const dirs = copies();
    const { inventory, sources } = await explicitInventory(parseSources([`node=${dirs.node}`, `python=${dirs.python}`, `opaque=${dirs.opaque}`]), testRuntime(), { registry: false, store });
    const probes = PROBES.filter((probe) => probe.id === "sdk-sends-reference");
    const core = await judgeInventory({ inventory, facts: { facts: [], notCompared: [] }, factsReport: NO_FACTS_REPORT, options: judgedOptions(), sources }, testRuntime(), { probes });
    expect(core.matrix.columns.map((column) => column.viewId)).toEqual(["docs", "sdk:node", "sdk:opaque", "sdk:python", "spec"]);
    expect(core.findings.find((row) => row.finding.operationKey === "PUT /v1/customers/{id}")).toMatchObject({ surface: "local/node", disposition: "shown" });
    expect(core.notJudged.filter((row) => row.surface === "local/opaque").map((row) => row.side)).toEqual(["reader"]);
  });
});
