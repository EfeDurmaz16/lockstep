// The fleet door for tests: typed label=source arguments through explicitInventory, the facts and buildJudgedReport,
// with every reader kind passing the precision bar (core/harbor.ts passingTable) so the judgment shows what it finds.
// The CLI reads src/data/precision.json, which today holds every reader kind back; these tests judge the rules, not
// the ledger. Also writes small hand-written SDKs (one fetch per method) for the cases that need a fleet of a shape.
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrecisionTable } from "../../../src/findings/index.js";
import { deriveFacts } from "../../../src/org/facts.js";
import { explicitInventory, parseSources } from "../../../src/org/judged/explicit.js";
import { buildJudgedReport } from "../../../src/org/judged/run.js";
import { DEFAULT_JUDGED_BUDGET } from "../../../src/org/judged/types.js";
import { toFleetV1, type FleetV1 } from "../../../src/org/report/fleet-view.js";
import { buildFactsReport } from "../../../src/org/report/facts.js";
import type { JudgedReport } from "../../../src/org/report/model.js";
import { memoryFactStore } from "../../../src/org/store.js";
import { createRuntimeContext, type RuntimeContext } from "../../../src/runtime/index.js";
import { passingTable } from "./core/harbor.js";

const NOW = new Date("2026-12-06T12:00:00Z");

export interface DoorRun {
  report: JudgedReport;
  view: FleetV1;
}

/** Judges `sources` (label=path, relative to `cwd`) as `lockstep fleet` would, with no registry. */
export async function judgeDoor(cwd: string, sources: readonly string[], options: { spec?: string[]; docs?: string; runtime?: RuntimeContext; precision?: PrecisionTable } = {}): Promise<DoorRun> {
  const runtime = options.runtime ?? createRuntimeContext({ processEnv: {}, cwd, cacheDir: mkdtempSync(join(tmpdir(), "lockstep-door-cache-")), now: () => NOW });
  const { inventory, sources: local } = await explicitInventory(parseSources(sources), runtime, { registry: false, store: memoryFactStore(() => NOW), ...(options.docs ? { docs: options.docs } : {}) });
  const facts = deriveFacts(inventory);
  const factsReport = buildFactsReport(inventory, facts, { version: runtime.version, now: NOW, command: "lockstep fleet" });
  const judged = { ...(options.spec ? { spec: options.spec } : {}), ...(options.docs ? { docs: options.docs } : {}), prove: false, budget: { ...DEFAULT_JUDGED_BUDGET }, precision: options.precision ?? passingTable() };
  const report = await buildJudgedReport({ inventory, facts, factsReport, options: judged, sources: local }, runtime);
  return { report, view: toFleetV1(report) };
}

/** A copy of `dir` in a fresh temporary folder, so no source is inside this repository's git checkout. */
export function copyOf(dir: string): string {
  const root = mkdtempSync(join(tmpdir(), "lockstep-door-"));
  cpSync(dir, root, { recursive: true });
  return root;
}

/**
 * Small JavaScript SDKs under one fresh folder: each `name` gets a package.json and an index.js with one method per
 * "VERB /path" that calls fetch on https://api.example.test<path> ({id} becomes the method's argument). Returns the
 * folder; pass `name=name` sources with it as cwd.
 */
export function smallSdks(sdks: Readonly<Record<string, readonly string[]>>): string {
  const root = mkdtempSync(join(tmpdir(), "lockstep-door-sdks-"));
  for (const [name, routes] of Object.entries(sdks)) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", main: "index.js" }));
    const methods = routes.map((route, index) => {
      const [verb, path] = route.split(" ");
      return `  m${index}(id) {\n    return fetch(\`https://api.example.test${path!.replace("{id}", "${id}")}\`, { method: "${verb}" });\n  }`;
    });
    writeFileSync(join(dir, "index.js"), `class Client {\n${methods.join("\n")}\n}\nmodule.exports = { Client };\n`);
  }
  return root;
}
