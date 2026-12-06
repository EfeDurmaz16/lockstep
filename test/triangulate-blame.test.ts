import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openApi } from "../src/graph/lower.js";
import type { OperationKey } from "../src/match/key.js";
import { specView } from "../src/read/spec-view.js";
import {
  claimsFromSpec,
  lineageOf,
  triangulate,
  type ArtifactClaim,
  type ArtifactId,
  type BlameRule,
  type ClaimValue,
  type LineageFacts,
} from "../src/triangulate/index.js";
import { claim, seeded, shuffle } from "./fixtures/triangulate/helpers.js";

/** A sentence that names a side as out of date: an artifact name right before "is/are out of date". */
const NAMES_STALE = /(spec|docs|API|SDK \S+|CLI \S+|MCP server \S+) (is|are)( the older, so)? out of date/;
const CASES = JSON.parse(readFileSync("test/fixtures/triangulate/cases.json", "utf8"));

function one(claims: readonly ArtifactClaim[], options?: Parameters<typeof triangulate>[1]) {
  const result = triangulate(claims, options);
  expect(result.disagreements).toHaveLength(1);
  return result.disagreements[0]!;
}

describe("triangulate: one case per BlameRule", () => {
  const table: Array<{ rule: BlameRule; claims: ArtifactClaim[]; blamed: ArtifactId[]; blame: string; facts?: LineageFacts }> = [
    { rule: "minority-of-three", claims: [claim("docs", true), claim("sdk:resend-node", true), claim("spec", false)], blamed: ["spec"], blame: "spec" },
    { rule: "api-corroborated", claims: [claim("api", true), claim("docs", true), claim("spec", false)], blamed: ["spec"], blame: "spec" },
    { rule: "documents-against-api", claims: [claim("api", false), claim("docs", true), claim("spec", true)], blamed: ["api"], blame: "api" },
    {
      rule: "version-precedence",
      claims: [claim("sdk:node", true), claim("spec", false)],
      blamed: ["spec"],
      blame: "spec",
      facts: { built: { "sdk:node": { apiVersion: "2.1.5" } }, spec: { apiVersion: "2.1.3" } },
    },
    { rule: "self-contradiction", claims: [claim("docs", "POST", { aspect: "method" }), claim("docs", "PATCH", { aspect: "method" }), claim("spec", "PATCH", { aspect: "method" })], blamed: ["docs"], blame: "docs" },
    { rule: "two-voices", claims: [claim("sdk:node", true), claim("spec", false)], blamed: [], blame: "ambiguous" },
    { rule: "tie", claims: [claim("spec", "string", { aspect: "type" }), claim("docs", "integer", { aspect: "type" }), claim("sdk:node", "number", { aspect: "type" })], blamed: [], blame: "ambiguous" },
    { rule: "low-evidence", claims: [claim("docs", false, { evidenceClass: "static-lexical" }), claim("sdk:node", true), claim("spec", true)], blamed: [], blame: "ambiguous" },
  ];
  for (const row of table) {
    it(row.rule, () => {
      const found = one(row.claims, row.facts ? { facts: row.facts } : {});
      expect(found.verdict.rule).toBe(row.rule);
      expect(found.verdict.blamed).toEqual(row.blamed);
      expect(found.verdict.blame).toBe(row.blame);
      expect(found.verdict.why).not.toMatch(/\u2014/);
      if (row.blamed.length === 0) {
        expect(found.verdict.consensus).toBeUndefined();
        expect(found.verdict.why).not.toMatch(NAMES_STALE);
      }
    });
  }

  it("agree: one value is not a disagreement", () => {
    const result = triangulate([claim("docs", true), claim("spec", true), claim("sdk:node", true)]);
    expect(result).toEqual({ disagreements: [], agreed: 1, singleVoice: 0 });
  });

  it("counts a key only one voice speaks to as singleVoice", () => {
    const facts: LineageFacts = { built: { "sdk:a": { fromSpec: "X" }, "sdk:b": { fromSpec: "X" } } };
    const lineage = lineageOf("sdk:a", facts);
    const result = triangulate([claim("sdk:a", true, { lineage }), claim("sdk:b", true, { lineage })]);
    expect(result).toEqual({ disagreements: [], agreed: 0, singleVoice: 1 });
  });

  it("drops an absent-operation claim on a deprecated operation", () => {
    const op: OperationKey = "GET /legacy";
    const claims = [claim("spec", true, { aspect: "operation", operation: op }), claim("sdk:node", false, { aspect: "operation", operation: op, evidenceClass: "absence-proof" })];
    expect(triangulate(claims).disagreements).toHaveLength(1);
    expect(triangulate(claims, { deprecated: new Set([op]) })).toEqual({ disagreements: [], agreed: 0, singleVoice: 1 });
  });

  it("blamed artifacts of two kinds give blame ambiguous and the text names both", () => {
    const found = one([claim("api", true), claim("sdk:node", true), claim("spec", false), claim("docs", false)]);
    expect(found.verdict.rule).toBe("api-corroborated");
    expect(found.verdict.blamed).toEqual(["docs", "spec"]);
    expect(found.verdict.blame).toBe("ambiguous");
    expect(found.verdict.why).toContain("the docs");
    expect(found.verdict.why).toContain("the spec");
    expect(found.verdict.confidence).toBe("certain");
  });

  it("a stricter minEvidence turns a blame into low-evidence", () => {
    const claims = [claim("docs", true), claim("sdk:node", true), claim("spec", false)];
    expect(one(claims).verdict.rule).toBe("minority-of-three");
    expect(one(claims, { minEvidence: "compiled" }).verdict.rule).toBe("low-evidence");
  });

  it("an absence proof is weaker than static-resolved, so it cannot be blamed by default", () => {
    const op: OperationKey = "POST /x";
    const found = one([
      claim("spec", true, { aspect: "operation", operation: op }),
      claim("docs", true, { aspect: "operation", operation: op }),
      claim("sdk:node", false, { aspect: "operation", operation: op, evidenceClass: "absence-proof" }),
    ]);
    expect(found.verdict.rule).toBe("low-evidence");
    expect(found.verdict.blamed).toEqual([]);
  });

  it("artifacts of one lineage are one voice: two generated SDKs cannot outvote their spec", () => {
    const facts: LineageFacts = { built: { "sdk:a": { fromSpec: "X" }, "sdk:b": { fromSpec: "X" } } };
    const found = one([claim("sdk:a", true, { lineage: lineageOf("sdk:a", facts) }), claim("sdk:b", true, { lineage: lineageOf("sdk:b", facts) }), claim("spec", false)]);
    expect(found.voices).toHaveLength(2);
    expect(found.verdict.rule).toBe("two-voices");
  });

  it("equal declared versions do not decide", () => {
    const facts: LineageFacts = { built: { "sdk:node": { apiVersion: "v2" } }, spec: { apiVersion: "2" } };
    expect(one([claim("sdk:node", true), claim("spec", false)], { facts }).verdict.rule).toBe("two-voices");
  });

  it("release dates decide when versions are not on both sides", () => {
    const facts: LineageFacts = { built: { "sdk:py": { releasedAt: "2026-10-01" } }, spec: { changedAt: "2021-09-07" } };
    const found = one([claim("sdk:py", true), claim("spec", false)], { facts });
    expect(found.verdict.rule).toBe("version-precedence");
    expect(found.verdict.blamed).toEqual(["spec"]);
    expect(found.verdict.confidence).toBe("medium");
  });
});

describe("triangulate: worked cases of section 4.6", () => {
  it("Resend scheduled_at: docs and the hand-written Node SDK against the spec, spec blamed", () => {
    const { graph } = openApi("test/fixtures/triangulate/resend-emails.yaml");
    const view = specView(graph);
    const key = { operation: CASES.resend.operation as OperationKey, aspect: "response-field" as const, name: CASES.resend.field as string };
    const facts: LineageFacts = { built: {}, spec: { digest: graph.source.digest } };
    const spec = claimsFromSpec(view, [graph], [key], facts);
    expect(spec).toHaveLength(1);
    expect(spec[0]!.value).toBe(false);
    const docs = claim("docs", true, { file: CASES.resend.docsPage, lineage: lineageOf("docs", facts) });
    const sdk = claim(CASES.resend.sdk, true, { file: CASES.resend.sdkSite.file, lineage: lineageOf(CASES.resend.sdk, facts) });
    const found = one([...spec, docs, sdk]);
    expect(found.verdict.rule).toBe("minority-of-three");
    expect(found.verdict.blamed).toEqual(["spec"]);
    expect(found.verdict.blame).toBe("spec");
    expect(found.verdict.confidence).toBe("high");
    expect(found.verdict.why).toBe(
      "The docs and SDK resend-node say the GET /emails/{email_id} response has field scheduled_at, and only the spec says the GET /emails/{email_id} response has no field scheduled_at, so the spec is out of date.",
    );
  });

  const docusign = CASES.docusign;
  const docusignKeys: OperationKey[] = Array.from({ length: docusign.count }, (_, index) => `GET /v2.1/accounts/{accountId}/synthetic_${String(index).padStart(2, "0")}` as OperationKey);
  const docusignClaims = (facts: LineageFacts): ArtifactClaim[] =>
    docusignKeys.flatMap((operation) => [
      ...docusign.sdks.map((sdk: { id: ArtifactId }) => claim(sdk.id, true, { aspect: "operation", operation, lineage: lineageOf(sdk.id, facts) })),
      claim("spec", false, { aspect: "operation", operation }),
    ]);

  it("DocuSign 45 operations: the SDKs are one voice; the spec declares the older version and is blamed", () => {
    const facts: LineageFacts = {
      built: Object.fromEntries(docusign.sdks.map((sdk: { id: ArtifactId; apiVersion: string }) => [sdk.id, { fromSpec: docusign.fromSpec, apiVersion: sdk.apiVersion }])),
      spec: docusign.spec,
    };
    const result = triangulate(docusignClaims(facts), { facts });
    expect(result.disagreements).toHaveLength(45);
    for (const found of result.disagreements) {
      expect(found.voices).toHaveLength(2);
      expect(found.verdict.rule).toBe("version-precedence");
      expect(found.verdict.blamed).toEqual(["spec"]);
    }
  });

  it("DocuSign with no comparable version: two voices, no blame", () => {
    const facts: LineageFacts = { built: Object.fromEntries(docusign.sdks.map((sdk: { id: ArtifactId }) => [sdk.id, { fromSpec: docusign.fromSpec }])), spec: { url: docusign.spec.url } };
    const result = triangulate(docusignClaims(facts), { facts });
    expect(result.disagreements).toHaveLength(45);
    expect(result.disagreements.every((found) => found.verdict.rule === "two-voices" && found.verdict.blamed.length === 0 && found.verdict.blame === "ambiguous")).toBe(true);
  });

  const slack = CASES.slack;
  const slackMethods: string[] = [...slack.named, ...Array.from({ length: slack.count - slack.named.length }, (_, index) => `synthetic.method${index}`)];
  const slackClaims = (extra: ArtifactId | undefined): ArtifactClaim[] =>
    slackMethods.flatMap((method) => {
      const operation = `POST /${method}` as OperationKey;
      return [claim(slack.sdk, true, { aspect: "operation", operation }), claim("spec", false, { aspect: "operation", operation }), ...(extra ? [claim(extra, true, { aspect: "operation", operation })] : [])];
    });

  it("Slack 183 methods: SDK against the 2021 spec alone is two voices", () => {
    const result = triangulate(slackClaims(undefined));
    expect(result.disagreements).toHaveLength(183);
    expect(result.disagreements.every((found) => found.verdict.rule === "two-voices" && found.verdict.blamed.length === 0)).toBe(true);
  });

  it("Slack with the docs, or a second hand-written SDK: minority-of-three, spec blamed", () => {
    for (const extra of ["docs", "sdk:node-slack-sdk"] as ArtifactId[]) {
      const result = triangulate(slackClaims(extra));
      expect(result.disagreements).toHaveLength(183);
      expect(result.disagreements.every((found) => found.verdict.rule === "minority-of-three" && found.verdict.blamed.join() === "spec")).toBe(true);
    }
  });

  it("netlify-mcp PUT on a path the spec has with GET, PATCH and DELETE: a disagreement with no blame", () => {
    const { graph } = openApi("test/fixtures/triangulate/netlify-sites.yaml");
    const view = specView(graph);
    const net = CASES.netlify;
    const facts: LineageFacts = { built: {} };
    const keys = [
      { operation: net.reference as OperationKey, aspect: "method" as const },
      { operation: net.operation as OperationKey, aspect: "operation" as const },
    ];
    const spec = claimsFromSpec(view, [graph], keys, facts);
    expect(spec.map((row) => [row.aspect, row.value])).toEqual([
      ["method", "PATCH"],
      ["operation", false],
    ]);
    const surface = [
      claim(net.surface, "PUT", { aspect: "method", operation: net.reference, file: net.site.file }),
      claim(net.surface, true, { aspect: "operation", operation: net.operation, file: net.site.file }),
    ];
    const result = triangulate([...spec, ...surface]);
    expect(result.disagreements).toHaveLength(2);
    for (const found of result.disagreements) {
      expect(found.verdict.rule).toBe("two-voices");
      expect(found.verdict.blamed).toEqual([]);
      expect(found.verdict.blame).toBe("ambiguous");
      expect(found.verdict.why).toContain("MCP server netlify-mcp");
      expect(found.verdict.why).toContain("the spec");
    }
  });
});

describe("triangulate: properties (seeded)", () => {
  const ARTIFACTS: ArtifactId[] = ["spec", "docs", "api", "sdk:a", "sdk:b", "cli:c", "mcp:m"];
  const VALUES: ClaimValue[] = [true, false, "GET", "POST", 200, 201, null];
  const ASPECTS = ["operation", "method", "status", "response-field", "type"] as const;

  it("exactly two voices and no version facts: nothing is blamed", () => {
    const random = seeded(9001);
    for (let round = 0; round < 500; round += 1) {
      const pool = shuffle(ARTIFACTS, random);
      const [a, b] = [pool[0]!, pool[1]!];
      const values = shuffle(VALUES, random);
      const aspect = ASPECTS[Math.floor(random() * ASPECTS.length)]!;
      const claims: ArtifactClaim[] = [];
      // Each voice may hold several artifacts of one lineage, all saying the voice's one value.
      for (const [lineageArtifact, value] of [[a, values[0]!], [b, values[1]!]] as const) {
        // The live API is always its own lineage "api", so the API rules are exercised too.
        const members = [lineageArtifact, ...pool.slice(2).filter((artifact) => artifact !== "api" && random() < 0.2)];
        const lineage = lineageArtifact === "api" ? "api" : `L-${lineageArtifact}`;
        for (const artifact of members) {
          if (claims.some((row) => row.artifact === artifact)) continue;
          const evidenceClass = (["executed-wire", "static-resolved", "static-lexical", "absence-proof", "declared"] as const)[Math.floor(random() * 5)]!;
          claims.push(claim(artifact, value, { aspect, lineage, evidenceClass }));
        }
      }
      const result = triangulate(shuffle(claims, random));
      expect(result.disagreements).toHaveLength(1);
      expect(result.disagreements[0]!.voices).toHaveLength(2);
      expect(result.disagreements[0]!.verdict.blamed).toEqual([]);
      expect(result.disagreements[0]!.verdict.blame).toBe("ambiguous");
    }
  });

  it("any permutation of the input gives equal output", () => {
    const random = seeded(4242);
    for (let round = 0; round < 200; round += 1) {
      const claims: ArtifactClaim[] = [];
      const count = 1 + Math.floor(random() * 14);
      for (let index = 0; index < count; index += 1) {
        const artifact = ARTIFACTS[Math.floor(random() * ARTIFACTS.length)]!;
        const operation = (random() < 0.5 ? "GET /a" : "POST /b") as OperationKey;
        const aspect = ASPECTS[Math.floor(random() * ASPECTS.length)]!;
        const value = VALUES[Math.floor(random() * 3)]!;
        claims.push(claim(artifact, value, { aspect, operation, lineage: random() < 0.3 ? "shared" : artifact, file: `f${index}` }));
      }
      const facts: LineageFacts = { built: { "sdk:a": { apiVersion: "1.0" }, "sdk:b": { apiVersion: "2.0" } }, spec: { apiVersion: "1.5" } };
      const expected = triangulate(claims, { facts });
      for (let again = 0; again < 3; again += 1) expect(triangulate(shuffle(claims, random), { facts })).toEqual(expected);
    }
  });
});
