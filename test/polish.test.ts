import { tsSdkSource } from "./helpers/kit-source.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { parseLock } from "../src/lock/v2.js";
import {
  applyPolish,
  draftProposals,
  polishApi,
  proseOnlyDiff,
  stripTsProse,
} from "../src/polish.js";

const SPECS = [
  { id: "harbor", path: "examples/harbor/openapi.yaml" },
  { id: "polar-slice", path: "test/fixtures/polar-slice.yaml" },
  { id: "pokeapi-slice", path: "test/fixtures/pokeapi-slice.yaml" },
] as const;

function load(path: string) {
  const file = resolve(path);
  return parseOpenApi(file, readFileSync(file, "utf8"));
}

describe("polish rejections", () => {
  const ir = load("examples/harbor/openapi.yaml");
  const create = draftProposals(ir).find((row) => row.key.includes("createCustomer"));
  if (!create) throw new Error("expected createCustomer proposal");

  it("rejects extra keys that could retarget a name or signature", () => {
    const result = applyPolish(ir, [{ ...create, method: "retrieve" }]);
    expect(result.rejections.some((row) => row.rule === "extra-keys")).toBe(true);
    expect(result.accepted).toBe(0);
  });

  it("rejects a parameter, field, or error the IR does not contain", () => {
    const result = applyPolish(ir, [
      { key: create.key, docs: { ...create.docs, description: "Uses `WidgetError` and `bananaCount`." } },
    ]);
    expect(result.rejections.some((row) => row.rule === "unknown-term")).toBe(true);
  });

  it("rejects a vendor phrase longer than a short phrase", () => {
    const phrase = "UniqueVendorPhrase About Refunding Disconnected Accounts Immediately Today";
    const result = applyPolish(
      ir,
      [{ key: create.key, docs: { ...create.docs, description: `Returns the customer. ${phrase}` } }],
      { vendorPhrases: [phrase] },
    );
    expect(result.rejections.some((row) => row.rule === "vendor-string")).toBe(true);
  });

  it("rejects a generated surface whose non-prose bytes moved", () => {
    // The native kit's resource module, where a method name is code, not prose.
    const before = generateSurfaces(ir).files["sdk/resources/customers.ts"] ?? "";
    const after = before.replace("  get(", "  retrieve(");
    expect(after).not.toBe(before);
    expect(stripTsProse(before)).not.toBe(stripTsProse(after));
    expect(proseOnlyDiff(before, after)).toBe("non-prose bytes changed");
  });
});

describe("polish run", () => {
  it("polishes Harbor and two real specs, keeps DET, and changes only prose", () => {
    for (const spec of SPECS) {
      const ir = load(spec.path);
      const first = generateSurfaces(ir);
      const lock = parseLock(JSON.parse(first.files["lockstep.lock"] ?? "{}"));
      const polished = polishApi(ir, { lockfile: lock });
      expect(polished.rejections, spec.id).toEqual([]);
      expect(polished.accepted, spec.id).toBeGreaterThan(0);
      const once = generateSurfaces(ir, { lockfile: polished.lock });
      const twice = generateSurfaces(ir, { lockfile: polished.lock });
      expect(tsSdkSource(once.files)).toBe(tsSdkSource(twice.files));
      expect(once.files["lockstep.lock"]).toBe(twice.files["lockstep.lock"]);
      expect(proseOnlyDiff(tsSdkSource(first.files) ?? "", tsSdkSource(once.files) ?? "")).toBeUndefined();
      expect(tsSdkSource(once.files)).toContain("AuthenticationError");
      expect(tsSdkSource(once.files)).toMatch(/@returns Returns /);
      const again = polishApi(ir, { lockfile: polished.lock, proposals: draftProposals(ir) });
      expect(again.noop || JSON.stringify(again.lock.units) === JSON.stringify(polished.lock.units)).toBe(true);
    }
  });
});
