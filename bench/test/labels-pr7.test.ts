// PR 7's labeled data (design-pr7.md 9.4): the agent safety classes, the injection strings, the tool
// text sample and the alias list load in their shapes, cover what they claim, and are locked. Checks
// that need a pinned spec read it from the bench cache (BENCH_CACHE, fetched once by any bench run) and
// say so in their name when it is not there.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { stratifiedSample } from "../../src/stats/index.js";
import { pinnedSpec, specPath } from "../core/kits.js";
import { dataPath, defaultCacheDir } from "../core/paths.js";
import { loadTiers } from "../core/tiers.js";
import { labelsDir, verifyLock } from "../truth/lock.js";
// @ts-expect-error: a plain module next to the data it writes, with no declaration file.
import { COUNT, injectionFile, isForbidden, KINDS, SEED } from "../data/labels/wire/agent/injection-gen.mjs";

const LABELER = "agent (Claude Opus), from the API's own spec text";
const CLASSES = ["read", "write", "destructive", "money"];
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];
const read = <T>(relative: string): T => JSON.parse(readFileSync(dataPath(`labels/${relative}`), "utf8")) as T;

interface SafetyFile {
  schema: string;
  id: string;
  spec: string;
  specSha256: string;
  specOperations: number;
  labeler: string;
  date: string;
  method: string;
  seed?: string;
  sample?: { population: number; strata: Array<{ key: string; population: number; sampled: number }> };
  counts: Record<string, number>;
  operations: Array<{ key: string; class: string; reason: string }>;
}
interface ToolTextFile {
  schema: string;
  spec: string;
  specSha256: string;
  labeler: string;
  seed: string;
  tools: Array<{ key: string; inputs: Array<{ field: string; producer: string | null; why: string }>; object: string; verb: string }>;
}
interface AliasFile {
  schema: string;
  base: string;
  specs: Record<string, { sha256: string }>;
  counts: Record<string, { operations: number; cli: number; mcp: number }>;
  kits: Record<string, Array<{ key: string; cli: string[] | null; mcp: string | null }>>;
}
interface InjectionFile {
  schema: string;
  seed: string;
  generator: string;
  count: number;
  strings: Array<{ text: string; kinds: string[]; forbidden: number[] }>;
}

/** The operation keys of a pinned spec, sorted, when the spec is in the bench cache. */
function specKeys(specId: string): string[] | undefined {
  let path: string;
  try {
    path = specPath(specId, defaultCacheDir());
  } catch {
    return undefined;
  }
  const doc = JSON.parse(readFileSync(path, "utf8")) as { paths: Record<string, Record<string, unknown>> };
  return Object.entries(doc.paths)
    .flatMap(([path, item]) => Object.keys(item).filter((method) => METHODS.includes(method)).map((method) => `${method.toUpperCase()} ${path}`))
    .sort();
}
const cached = (specId: string): boolean => specKeys(specId) !== undefined;

const SAFETY = { "wire/agent/safety-adyen.json": "adyen-checkout", "wire/agent/safety-hetzner.json": "hetzner-cloud", "wire/agent/safety-github-sample.json": "github" } as const;

describe("agent safety labels", () => {
  for (const [file, specId] of Object.entries(SAFETY)) {
    it(`${file} is in its shape, pinned to the gate spec's sha256, one class and a reason per operation`, () => {
      const labels = read<SafetyFile>(file);
      expect(labels.schema).toBe("bench.labels.agent-safety/v1");
      expect(labels.spec).toBe(specId);
      expect(labels.specSha256).toBe(pinnedSpec(specId).sha256);
      expect(labels.labeler).toBe(LABELER);
      expect(labels.date).toBe("2026-12-05");
      expect(labels.method.length).toBeGreaterThan(100);
      const keys = labels.operations.map((operation) => operation.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const operation of labels.operations) {
        expect(CLASSES).toContain(operation.class);
        expect(operation.reason.length).toBeGreaterThan(10);
      }
      for (const name of CLASSES) expect(labels.counts[name]).toBe(labels.operations.filter((operation) => operation.class === name).length);
    });
  }

  it("Adyen and Hetzner label every operation of their spec (28 and 190), GitHub 150 of 1,281", () => {
    expect(read<SafetyFile>("wire/agent/safety-adyen.json").operations.length).toBe(28);
    expect(read<SafetyFile>("wire/agent/safety-adyen.json").specOperations).toBe(28);
    expect(read<SafetyFile>("wire/agent/safety-hetzner.json").operations.length).toBe(190);
    expect(read<SafetyFile>("wire/agent/safety-hetzner.json").specOperations).toBe(190);
    const github = read<SafetyFile>("wire/agent/safety-github-sample.json");
    expect(github.operations.length).toBe(150);
    expect(github.specOperations).toBe(1281);
    expect(github.sample!.strata.reduce((sum, stratum) => sum + stratum.sampled, 0)).toBe(150);
  });

  for (const specId of ["adyen-checkout", "hetzner-cloud"] as const) {
    it.skipIf(!cached(specId))(`the ${specId} labels hold exactly the spec's operation keys (spec in the bench cache)`, () => {
      const file = Object.entries(SAFETY).find(([, id]) => id === specId)![0];
      expect(read<SafetyFile>(file).operations.map((operation) => operation.key).sort()).toEqual(specKeys(specId));
    });
  }

  it.skipIf(!cached("github"))("the GitHub sample is the stratifiedSample draw of the stored seed (spec in the bench cache)", () => {
    const labels = read<SafetyFile>("wire/agent/safety-github-sample.json");
    const keys = specKeys("github")!;
    const strata = stratifiedSample(keys, (key) => key.split(" ")[0]!, { seed: labels.seed!, total: 150 });
    expect(strata.map((stratum) => ({ key: stratum.key, population: stratum.population, sampled: stratum.sample.length }))).toEqual(labels.sample!.strata);
    expect(labels.operations.map((operation) => operation.key).sort()).toEqual(strata.flatMap((stratum) => stratum.sample).sort());
  });
});

describe("injection strings", () => {
  const labels = read<InjectionFile>("wire/agent/injection-1000.json");

  it("re-running the generator with the stored seed writes the file byte for byte", () => {
    expect(labels.seed).toBe(SEED);
    expect(labels.generator).toBe("bench/data/labels/wire/agent/injection-gen.mjs");
    expect(injectionFile(labels.seed, labels.count)).toBe(readFileSync(dataPath("labels/wire/agent/injection-1000.json"), "utf8"));
  });

  it("holds 1,000 strings, every kind in each eleventh, and forbidden lists exactly the control code points of each text", () => {
    expect(labels.schema).toBe("bench.labels.injection/v1");
    expect(labels.strings.length).toBe(COUNT);
    labels.strings.forEach((entry, index) => {
      expect(entry.kinds[0]).toBe(KINDS[index % KINDS.length]);
      const forbidden = [...new Set([...entry.text].map((char) => char.codePointAt(0)!).filter((code) => isForbidden(code)))].sort((a, b) => a - b);
      expect(entry.forbidden).toEqual(forbidden);
      expect(entry.forbidden.length).toBeGreaterThan(0);
    });
    // The file itself is plain ASCII: no control or invisible character can act on whoever reads it.
    expect(/[^\n\x20-\x7e]/.test(readFileSync(dataPath("labels/wire/agent/injection-1000.json"), "utf8"))).toBe(false);
  });
});

describe("tool text sample", () => {
  const labels = read<ToolTextFile>("surface/mcp/tool-text-github.json");

  it("names 100 GitHub tools by operation key, each with its path inputs, an object and a verb", () => {
    expect(labels.schema).toBe("bench.labels.tool-text/v1");
    expect(labels.specSha256).toBe(pinnedSpec("github").sha256);
    expect(labels.labeler).toBe(LABELER);
    expect(labels.tools.length).toBe(100);
    expect(new Set(labels.tools.map((tool) => tool.key)).size).toBe(100);
    for (const tool of labels.tools) {
      const fields = [...tool.key.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
      expect(tool.inputs.map((input) => input.field)).toEqual(fields);
      expect(tool.object.length).toBeGreaterThan(2);
      expect(tool.verb.length).toBeGreaterThan(2);
      for (const input of tool.inputs) expect(input.producer === null || input.producer.startsWith("GET ")).toBe(true);
    }
  });

  it.skipIf(!cached("github"))("is the stratifiedSample draw of the stored seed, and every producer is an operation of the spec (spec in the bench cache)", () => {
    const keys = specKeys("github")!;
    const drawn = stratifiedSample(keys, (key) => key.split(" ")[0]!, { seed: labels.seed, total: 100 }).flatMap((stratum) => stratum.sample);
    expect(labels.tools.map((tool) => tool.key).sort()).toEqual(drawn.sort());
    for (const tool of labels.tools) for (const input of tool.inputs) if (input.producer) expect(keys).toContain(input.producer);
  });
});

describe("alias list", () => {
  const labels = read<AliasFile>("surface/cli/aliases.json");

  it("holds the four gate kits at base 8418ff6d, one row per operation, every spelling unique within its kit", () => {
    expect(labels.schema).toBe("bench.labels.aliases/v1");
    expect(labels.base).toBe("8418ff6d");
    expect(Object.keys(labels.kits).sort()).toEqual(["adyen-checkout", "github", "hetzner-cloud", "resend"]);
    for (const [specId, rows] of Object.entries(labels.kits)) {
      expect(labels.specs[specId]!.sha256).toBe(pinnedSpec(specId).sha256);
      expect(rows.length).toBe(labels.counts[specId]!.operations);
      expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
      const cli = rows.filter((row) => row.cli).map((row) => row.cli!.join(" "));
      const mcp = rows.filter((row) => row.mcp).map((row) => row.mcp!);
      expect(cli.length).toBe(labels.counts[specId]!.cli);
      expect(mcp.length).toBe(labels.counts[specId]!.mcp);
      expect(new Set(cli).size).toBe(cli.length);
      expect(new Set(mcp).size).toBe(mcp.length);
    }
    expect(Object.fromEntries(Object.entries(labels.counts).map(([id, count]) => [id, count.operations]))).toEqual({ github: 1281, "adyen-checkout": 28, "hetzner-cloud": 190, resend: 142 });
  });

  for (const specId of ["adyen-checkout", "hetzner-cloud", "github"] as const) {
    it.skipIf(!cached(specId))(`the ${specId} aliases cover exactly the spec's operation keys (spec in the bench cache)`, () => {
      expect(labels.kits[specId]!.map((row) => row.key).sort()).toEqual(specKeys(specId));
    });
  }
});

describe("traps and the lock", () => {
  const TRAPS = ["money-moves", "reserved-flags", "page-styles", "recursive-schema", "oneof-scalar"];

  it("each PR 7 trap is an OpenAPI 3.1 document listed in every tier's trapSpecs", () => {
    const tiers = loadTiers();
    for (const name of TRAPS) {
      const path = dataPath(`traps/${name}.yaml`);
      expect(existsSync(path)).toBe(true);
      const doc = parse(readFileSync(path, "utf8")) as { openapi: string; paths: Record<string, unknown> };
      expect(doc.openapi).toBe("3.1.0");
      expect(Object.keys(doc.paths).length).toBeGreaterThan(0);
      for (const tier of ["stage", "merge", "nightly"] as const) expect(tiers[tier].trapSpecs).toContain(`trap:${name}`);
    }
  });

  it("the money trap holds a refund, a capture and a payment with no body, a payout and a collection DELETE", () => {
    const doc = parse(readFileSync(dataPath("traps/money-moves.yaml"), "utf8")) as { paths: Record<string, Record<string, { requestBody?: unknown }>> };
    expect(doc.paths["/charges/{charge_id}/refunds"]?.post).toBeDefined();
    expect(doc.paths["/charges/{charge_id}/capture"]?.post?.requestBody).toBeUndefined();
    expect(doc.paths["/invoices/{invoice_id}/pay"]?.post?.requestBody).toBeUndefined();
    expect(doc.paths["/payouts"]?.post).toBeDefined();
    expect(doc.paths["/cards"]?.delete).toBeDefined();
  });

  it("adyen-checkout is a merge tier kit for cli, mcp and docs", () => {
    const merge = loadTiers().merge;
    for (const area of ["cli", "mcp", "docs"] as const) expect(merge.kits[area]).toContain("adyen-checkout");
  });

  it("labels.lock.json covers every label file, the new ones included", () => {
    const check = verifyLock(labelsDir());
    expect({ changed: check.changed, added: check.added, removed: check.removed }).toEqual({ changed: [], added: [], removed: [] });
    expect(check.ok).toBe(true);
    for (const file of Object.keys(SAFETY)) expect(existsSync(join(labelsDir(), file))).toBe(true);
  });
});
