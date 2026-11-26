// planClient on the large specs (design-pr3 6.2 M1, gate AR-15): Stripe, GitHub, Cloudflare and DocuSign lowered by
// openApi and planned in process on the default heap, measure-only. Opt in with LOCKSTEP_LARGE_SPECS, a JSON file
// mapping an id to a spec path; LOCKSTEP_LARGE_SPEC=<id> picks one, so each spec can run in its own worker and its
// resident memory is its own. Prints one line per spec: operations, decls, ledger rows, wall time and RSS.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { openApi } from "../src/graph/lower.js";
import { planClient } from "../src/client/plan.js";

const listed = process.env.LOCKSTEP_LARGE_SPECS ? (JSON.parse(readFileSync(process.env.LOCKSTEP_LARGE_SPECS, "utf8")) as Record<string, string>) : {};
const only = process.env.LOCKSTEP_LARGE_SPEC;
const specs = Object.entries(listed).filter(([id]) => !only || id === only);

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

describe.runIf(specs.length > 0)("planClient on the large specs", () => {
  it.each(specs)("%s", (id, path) => {
    const start = process.memoryUsage().rss;
    let t = performance.now();
    const { graph } = openApi(path);
    const lowered = performance.now() - t;
    const graphRss = process.memoryUsage().rss;
    t = performance.now();
    const model = planClient(graph, { identity: {}, mcpMode: "code" });
    const planned = performance.now() - t;
    const end = process.memoryUsage().rss;
    expect(model.operations.size).toBe(graph.operations.size);
    const omitted = model.ledger.filter((row) => row.status === "omitted").length;
    console.log(`${id}: ${model.operations.size} operations, ${graph.types.size} decls, ${model.ledger.length} ledger rows (${omitted} omitted); `
      + `openApi ${lowered.toFixed(0)} ms, planClient ${planned.toFixed(0)} ms; RSS ${mb(start)} at start, ${mb(graphRss)} after the graph, ${mb(end)} after the plan`);
  }, 600_000);
});
