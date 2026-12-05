// buildChangeSet plans each side's client model only when something reads it (the CLI and MCP ledgers, an
// extractor, a kit), and at most once per side: the kits reuse the model the ledgers planned.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const plans = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/client/plan.js", async (original) => {
  const real = await original<typeof import("../src/client/plan.js")>();
  return {
    ...real,
    planClient: (...args: Parameters<typeof real.planClient>) => {
      plans.count += 1;
      return real.planClient(...args);
    },
  };
});

const { buildChangeSet } = await import("../src/change/changeset.js");
const { DEFAULT_POLICY } = await import("../src/change/model.js");
const { inputsOf } = await import("../src/kit/inputs.js");
const { createRuntimeContext } = await import("../src/runtime/context.js");
type ChangeInput = import("../src/change/changeset.js").ChangeInput;

const SPECS = resolve("test/fixtures/change/oasdiff/specs");
const runtime = createRuntimeContext({
  cwd: mkdtempSync(join(tmpdir(), "lockstep-changeset-plan-")),
  processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
  now: () => new Date("2026-12-01T00:00:00Z"),
});

function pair(base: string, head: string, extra: Partial<ChangeInput> = {}): ChangeInput {
  const side = (name: string) => inputsOf({}, { cwd: SPECS, project: null, specOverride: join(SPECS, name), specText: readFileSync(join(SPECS, name), "utf8") });
  return { base: side(base), head: side(head), policy: DEFAULT_POLICY, labels: { base, head }, ...extra };
}

beforeEach(() => {
  plans.count = 0;
});

describe("client model planning in buildChangeSet", () => {
  it("plans nothing for SDK-only targets that need no kit, and decides those packages as a full run does", async () => {
    const only = await buildChangeSet(pair("acme-v1.yaml", "acme-v2.yaml", { targets: ["ts", "python", "go"] }), runtime, { engine: "native" });
    expect(plans.count).toBe(0);
    const all = await buildChangeSet(pair("acme-v1.yaml", "acme-v2.yaml"), runtime, { engine: "native" });
    expect(Object.keys(only.decisions).sort()).toEqual(Object.keys(all.decisions).filter((key) => !/^(cli|mcp):/.test(key)).sort());
    for (const key of Object.keys(only.decisions)) expect(only.decisions[key as keyof typeof only.decisions]).toEqual(all.decisions[key as keyof typeof all.decisions]);
    expect([only.base, only.head]).toEqual([all.base, all.head]);
  });

  it("plans each side once when the CLI and MCP ledgers and both kits are built", async () => {
    const set = await buildChangeSet(pair("acme-v1.yaml", "acme-v2.yaml", { files: true }), runtime, { engine: "native" });
    expect(plans.count).toBe(2);
    expect(Object.values(set.files).some((rows) => rows.length > 0)).toBe(true);
  });

  it("plans each side once on a pair with no change, where the kits prove it", async () => {
    const set = await buildChangeSet(pair("acme-v1.yaml", "acme-v1.yaml"), runtime, { engine: "native" });
    expect(set.causes).toEqual([]);
    expect(plans.count).toBe(2);
  });
});
