import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { CURSOR_ENVELOPES, CURSOR_KEYS, ENVELOPE_SKIP, NESTED_CURSOR_KEYS } from "../src/graph/semantics/pagination.js";
import { IDEMPOTENCY_HEADER, SAFE_METHODS } from "../src/ir.js";
import { LOOSE_ROW_KEYS } from "../src/schema.js";

// The runtimes cannot import src (design-pr6 decision 4), so each one carries its own copy of the
// generator-wide pagination tables and the idempotency rule. This test reads those copies as text and
// fails when one drifts from the table Lockstep's planner uses. The constants fixtures are checked the same way
// against kitConstants of the Harbor example.
const ROOT = join(import.meta.dirname, "..");
const source = (path: string): string => readFileSync(join(ROOT, path), "utf8");

/** The quoted strings on the one line that declares `name` (every table is written on one line). */
function declared(text: string, name: string, marker: string): { line: string; strings: string[] } {
  const head = `${marker}${name}`;
  const line = text.split("\n").find((candidate) => {
    const trimmed = candidate.trimStart();
    return trimmed.startsWith(head) && /^[\s:=]/.test(trimmed.slice(head.length));
  });
  if (line === undefined) throw new Error(`no declaration of ${name}`);
  const strings = [...line.matchAll(/"([^"]*)"/g)].map((match) => match[1] ?? "");
  return { line, strings };
}

const FLAT = {
  CURSOR_KEYS: [...CURSOR_KEYS],
  CURSOR_ENVELOPES: [...CURSOR_ENVELOPES],
  LOOSE_ROW_KEYS: [...LOOSE_ROW_KEYS],
  ENVELOPE_SKIP: [...ENVELOPE_SKIP],
};
const nestedExtra = NESTED_CURSOR_KEYS.slice(CURSOR_KEYS.length);

describe("runtime tables equal Lockstep's", () => {
  test("the planner's nested keys are CURSOR_KEYS plus a tail, which is how the runtimes spell them", () => {
    expect(NESTED_CURSOR_KEYS.slice(0, CURSOR_KEYS.length)).toEqual([...CURSOR_KEYS]);
  });

  test("TypeScript: runtime/ts/src/pagination.ts and retry.ts", () => {
    const text = source("runtime/ts/src/pagination.ts");
    for (const [name, want] of Object.entries(FLAT)) expect(declared(text, name, "const ").strings, name).toEqual(want);
    const nested = declared(text, "NESTED_CURSOR_KEYS", "const ");
    expect(nested.line).toContain("...CURSOR_KEYS");
    expect(nested.strings).toEqual(nestedExtra);
    const retry = source("runtime/ts/src/retry.ts");
    expect(declared(retry, "IDEMPOTENCY_HEADER", "export const ").strings).toEqual([IDEMPOTENCY_HEADER]);
    // isUnsafe spells the safe methods as comparisons; each one must appear.
    const unsafe = retry.slice(retry.indexOf("export function isUnsafe"));
    for (const method of SAFE_METHODS) expect(unsafe.split("\n").slice(0, 3).join("\n")).toContain(`"${method}"`);
  });

  test("Python: runtime/python/lockstep_runtime/_paging.py", () => {
    const text = source("runtime/python/lockstep_runtime/_paging.py");
    for (const [name, want] of Object.entries(FLAT)) expect(declared(text, name, "").strings, name).toEqual(want);
    const nested = declared(text, "NESTED_CURSOR_KEYS", "");
    expect(nested.line).toContain("*CURSOR_KEYS");
    expect(nested.strings).toEqual(nestedExtra);
  });

  test("Go: runtime/go/internal/runtime/pagination.go and retry.go", () => {
    const text = source("runtime/go/internal/runtime/pagination.go");
    const go = { cursorKeys: FLAT.CURSOR_KEYS, cursorEnvelopes: FLAT.CURSOR_ENVELOPES, looseRowKeys: FLAT.LOOSE_ROW_KEYS, envelopeSkip: FLAT.ENVELOPE_SKIP, nestedCursorKeys: [...NESTED_CURSOR_KEYS] };
    for (const [name, want] of Object.entries(go)) expect(declared(text, name, "").strings, name).toEqual(want);
    expect(declared(source("runtime/go/internal/runtime/retry.go"), "idempotencyHeader", "").strings.map((name) => name.toLowerCase())).toEqual([IDEMPOTENCY_HEADER]);
  });
});

describe("runtime constants fixtures equal kitConstants of the Harbor example", () => {
  const constantsOf = async (target: "ts" | "go"): Promise<unknown> => {
    const { resolveInputs } = await import("../src/kit/inputs.js");
    const { openApi } = await import("../src/graph/lower.js");
    const { planClient } = await import("../src/client/plan.js");
    const { kitConstants } = await import("../src/emit/contract.js");
    const kitDir = join(ROOT, "examples/harbor");
    const inputs = resolveInputs(kitDir, { cwd: kitDir });
    const graph = openApi(inputs.spec.input, { text: inputs.spec.text }).graph;
    const model = planClient(graph, inputs.client, inputs.lock);
    return JSON.parse(JSON.stringify(kitConstants(model, inputs.runtimes.contract, target, inputs.runtimes.packs[target].version)));
  };

  test("TypeScript: runtime/ts/src/constants.ts", async () => {
    // A computed URL keeps runtime/ts (its own tsconfig, .ts specifiers) out of the root program.
    const { CONSTANTS } = (await import(pathToFileURL(join(ROOT, "runtime/ts/src/constants.ts")).href)) as { CONSTANTS: unknown };
    expect(JSON.parse(JSON.stringify(CONSTANTS))).toEqual(await constantsOf("ts"));
  });

  test("Go: the testdata snapshot the Go fixture test decodes (node scripts/pr6/kit-constants.mjs go --out ...)", async () => {
    expect(JSON.parse(source("runtime/go/internal/runtime/testdata/harbor.constants.json"))).toEqual(await constantsOf("go"));
  });
});
