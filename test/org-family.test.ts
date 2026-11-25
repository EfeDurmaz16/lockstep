// Which surfaces are siblings (design-pr2.md 5.6): the stem of a repository name, merges by spec hash or URL, a lone
// stem folded into the main family, and specs attached to the family of their repository.
import { describe, expect, it } from "vitest";
import { familyStem, groupFamilies, languageLibraryName, orgTokensOf } from "../src/org/family.js";
import type { SpecRef } from "../src/org/types.js";
import { manifest, SHA, surface } from "./fixtures/org/facts/inventory.js";

const ACME = orgTokensOf(["acme"]);

function grouped(families: ReturnType<typeof groupFamilies>): Array<[string, string[]]> {
  return families.map((family) => [family.id, family.surfaces.map((row) => row.id)]);
}

describe("org families", () => {
  it("strips the company, language and role words from repository names", () => {
    const tokens = orgTokensOf(["getbrevo"], ["brevo"]);
    expect(tokens).toContain("brevo");
    expect(familyStem("brevo-python", undefined, tokens)).toBe("");
    // DataDog/datadogpy (hand check, 2026-11-25): the company's name and a language word with no separator.
    expect(familyStem("datadogpy", undefined, orgTokensOf(["DataDog"]))).toBe("");
    expect(languageLibraryName("datadogpy", orgTokensOf(["DataDog"]))).toBe("named");
    // A short login is never split off an ordinary word, and a rest that is not a language stays one word.
    expect(languageLibraryName("ably-gopy", orgTokensOf(["ably"]))).toBeUndefined();
    expect(familyStem("datadogtrace", undefined, orgTokensOf(["DataDog"]))).toBe("datadogtrace");
    expect(familyStem("jotform-api-nodejs", undefined, orgTokensOf(["jotform"]))).toBe("");
    expect(familyStem("docusign-esign-python-client", undefined, orgTokensOf(["docusign"]))).toBe("esign");
  });

  it("merges stems that share a spec hash and folds a lone stem into the main family", () => {
    const a = surface("acme/acme-node", { manifests: [manifest(".stats.yml", "acme", "acme-node", { kind: "stats", specHash: "same" })] });
    const b = surface("acme/acme-payments-python", { manifests: [manifest(".stats.yml", "acme", "acme-payments-python", { kind: "stats", specHash: "same" })] });
    const c = surface("acme/acme-widgets-go", {});
    const families = groupFamilies([a, b, c], [], ACME, { name: "acme" });
    expect(grouped(families)).toEqual([["", ["acme/acme-node", "acme/acme-payments-python", "acme/acme-widgets-go"]]]);
  });

  it("takes the stem from the package when the repository name says nothing, and from the folder of a part", () => {
    expect(familyStem("acme-node", "@acme/payments", ACME)).toBe("payments");
    expect(familyStem("acme-esign-node", "@acme/payments", ACME)).toBe("esign");
    const part = surface("acme/acme-sdks#packages/rooms", {});
    const root = surface("acme/acme-sdks", {});
    const other = surface("acme/acme-rooms-python", { language: "python" });
    expect(grouped(groupFamilies([root, part, other], [], ACME))).toEqual([
      ["", ["acme/acme-sdks"]],
      ["rooms", ["acme/acme-rooms-python", "acme/acme-sdks#packages/rooms"]],
    ]);
  });

  it("keeps two APIs apart: stems with two surfaces each, and a lone stem that shares a word with another family", () => {
    const families = groupFamilies(
      [surface("acme/acme-esign-node", {}), surface("acme/acme-esign-python", { language: "python" }), surface("acme/acme-rooms-node", {}), surface("acme/acme-rooms-java", { language: "java" }), surface("acme/acme-rooms-admin-go", { language: "go" }), surface("acme/acme-node", {})],
      [],
      ACME,
    );
    expect(grouped(families)).toEqual([
      ["", ["acme/acme-node"]],
      ["esign", ["acme/acme-esign-node", "acme/acme-esign-python"]],
      ["rooms", ["acme/acme-rooms-java", "acme/acme-rooms-node"]],
      ["rooms-admin", ["acme/acme-rooms-admin-go"]],
    ]);
  });

  it("merges by spec URL, and attaches a spec to the family of its repository or to the only family", () => {
    const url = "https://storage.example.test/acme/openapi.yml";
    const a = surface("acme/acme-node", { manifests: [manifest(".stats.yml", "acme", "acme-node", { kind: "stats", specUrl: url })] });
    const b = surface("acme/acme-billing-python", { language: "python", manifests: [manifest(".stats.yml", "acme", "acme-billing-python", { kind: "stats", specUrl: url })] });
    const c = surface("acme/acme-esign-node", {});
    const d = surface("acme/acme-esign-java", { language: "java" });
    const spec = (name: string): SpecRef => ({ repo: { host: "github.com", owner: "acme", name, sha: SHA, defaultBranch: "main" }, path: "openapi.yaml" });
    const families = groupFamilies([a, b, c, d], [spec("acme-esign-openapi"), spec("acme-openapi")], ACME);
    expect(grouped(families)).toEqual([
      ["", ["acme/acme-billing-python", "acme/acme-node"]],
      ["esign", ["acme/acme-esign-java", "acme/acme-esign-node"]],
    ]);
    expect(families.map((family) => family.specs.map((row) => row.repo?.name))).toEqual([["acme-openapi"], ["acme-esign-openapi"]]);
    const only = groupFamilies([a], [spec("acme-esign-openapi")], ACME);
    expect(only.map((family) => [family.id, family.specs.length])).toEqual([["", 1]]);
  });
});
