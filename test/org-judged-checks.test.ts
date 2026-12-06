// The thirteen checks (design PR 10 sections 3.8 and 4.11): one table row per CheckDef with the five outcomes it can
// give, then the inputs that must not turn a check green: a probe that did not run, a not-judged row, a hidden finding.
import { describe, expect, it } from "vitest";
import { makeFinding, type PrecisionTable, type Severity } from "../src/findings/index.js";
import type { FactDetail, FactKind, OrgFact } from "../src/org/facts.js";
import { CHECKS, evaluateChecks, type CheckId } from "../src/org/judged/checks.js";
import { judgedKindOfName, KINDS, type JudgedKind } from "../src/org/judged/kinds.js";
import { openLedger } from "../src/org/judged/ledger.js";
import type { CheckOutcome, CheckResult } from "../src/org/judged/score.js";
import type { JudgedFinding, NotJudged, ProbeRun } from "../src/org/judged/types.js";
import type { RegistryFact } from "../src/org/registry.js";
import type { ApiFamily, OrgInventory, OrgSurface } from "../src/org/types.js";

function surface(name: string, extra: Partial<OrgSurface> = {}): OrgSurface {
  return {
    id: `harbor/${name}`,
    kind: "sdk",
    language: "typescript",
    repo: { host: "github.com", owner: "harbor", name, sha: "a".repeat(40), defaultBranch: "main" },
    dir: "",
    otherPackages: [],
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    provenance: "first-party",
    because: [],
    archived: false,
    pushedAt: "2026-11-01T00:00:00Z",
    description: "",
    manifests: [],
    ...extra,
  };
}

const GENERATED: OrgSurface["generator"] = { generator: "stainless", confidence: "certain", markers: [], also: [] };

function registry(name: string): RegistryFact {
  return { ref: { system: "npm", name }, status: "published", sources: [], versions: 4, deprecated: false, checkedAt: "2026-11-30T00:00:00Z" };
}

/** A published, generated SDK whose registry and release state were read. */
function sdk(name: string, extra: Partial<OrgSurface> = {}): OrgSurface {
  return surface(name, {
    generator: GENERATED,
    package: { system: "npm", name, manifest: "package.json", version: "1.4.0" },
    registry: registry(name),
    release: { state: "released-no-code-since", version: "1.4.0", why: "no code commit since v1.4.0" },
    ...extra,
  });
}

/** An SDK never published: the inventory knows it is not on a registry. */
const unpublished = (name: string): OrgSurface => surface(name, { release: { state: "not-published", why: "no registry has harbor-" + name } });

function family(surfaces: OrgSurface[], extra: Partial<ApiFamily> = {}): ApiFamily {
  return { id: "", name: "harbor", specs: [], surfaces, ...extra };
}

const pair = (extra: Partial<OrgSurface> = {}): ApiFamily => family([sdk("harbor-node", extra), sdk("harbor-python", { language: "python", ...extra })]);
const cliOnly = (): ApiFamily => family([surface("harbor-cli", { kind: "cli", language: "go" })]);
const dependsOnSdk: OrgSurface["dependencies"] = [{ system: "npm", name: "harbor-node", range: "^1.0.0", manifest: "package.json" }];

function inventory(families: ApiFamily[]): OrgInventory {
  return {
    schema: "lockstep.inventory/v1",
    org: "harbor",
    logins: ["harbor"],
    input: { kind: "org", login: "harbor" },
    scannedAt: "2026-11-30T00:00:00.000Z",
    apis: families,
    skipped: [],
    limits: { restCalls: 0, rawFetches: 0, registryCalls: 0, gitFetches: 0, clones: 0, wallMs: 0, offline: true, complete: true },
  };
}

/** 100 of 100 labels at executed-wire for every finding kind: each passes the high bar. */
function reliableTable(): PrecisionTable {
  const cells = KINDS.filter((row) => row.basis === "finding").map((row) => {
    const member = row.members.find((m): m is { kind: string } => typeof m.kind === "string" && judgedKindOfName(m.kind) === row.kind);
    if (!member) throw new Error(`no cell name maps to ${row.kind}`);
    return { kind: member.kind, evidenceClass: "executed-wire" as const, n: 100, defect: 100, trueNotDefect: 0, false: 0, lowerBound: 0 };
  });
  return { schema: "lockstep.precision/v1", corpusHash: "test", date: "2026-12-01", cells };
}

function factDetail(kind: FactKind, on: OrgSurface): FactDetail {
  const pkg = { system: on.package?.system ?? "npm", name: on.package?.name ?? on.repo.name };
  const registryLink = `https://www.npmjs.com/package/${pkg.name}`;
  switch (kind) {
    case "release-lag":
      return { kind, surface: on.id, package: pkg, version: "1.4.0", publishedAt: "2026-01-01T00:00:00Z", ageDays: 330, codeCommitsSince: 12, registryLink };
    case "registry-vs-repo-mismatch":
      return { kind, surface: on.id, package: pkg, declared: "1.5.0", published: "1.4.0", direction: "repo-ahead", manifest: "package.json", manifestLink: `https://github.com/${on.id}/blob/main/package.json`, registryLink };
    case "dead-package-pointer":
      return { kind, surface: on.id, package: pkg, version: "1.4.0", pointsTo: "https://github.com/harbor/gone", status: 404, registryLink };
    case "deprecated-or-archived-still-installable":
      return { kind, surface: on.id, repo: on.id, state: "archived", stateText: "archived", stateFrom: "archive-flag", package: pkg, version: "1.4.0", stateLink: `https://github.com/${on.id}`, registryLink };
    default:
      throw new Error(`no detail builder for ${kind}`);
  }
}

function fact(kind: FactKind, on: OrgSurface, shown = true): OrgFact {
  const finding = makeFinding({
    code: `LS-ORG-${kind.toUpperCase()}`,
    tool: "org",
    kind,
    claim: `${kind} on ${on.id}`,
    blame: "sdk",
    subject: `sdk:${on.language}`,
    evidence: [{ class: "registry-fact", source: on.id, file: `https://www.npmjs.com/package/${on.repo.name}`, excerpt: kind }],
    severity: "info",
    confidence: "certain",
    anchors: [on.id],
  });
  return { kind, finding, detail: factDetail(kind, on), shown };
}

function judged(kind: JudgedKind, on: string, severity: Severity, extra: Partial<JudgedFinding> = {}): JudgedFinding {
  const finding = makeFinding({
    code: "LS-ORG-JUDGED-TEST",
    tool: "org",
    kind,
    claim: `${kind} on ${on}`,
    blame: "sdk",
    subject: on,
    evidence: [{ class: "static-lexical", source: on, file: "src/client.ts", line: 12 }],
    severity,
    confidence: "high",
    anchors: [on],
  });
  return { finding, kind, family: "", surface: on, basis: "finding", disposition: "shown", shownSeverity: severity, ...extra };
}

interface Situation {
  family: ApiFamily;
  facts?: OrgFact[];
  findings?: JudgedFinding[];
  notJudged?: NotJudged[];
  probes?: ProbeRun[];
  /** false: an empty precision table, so no finding kind is measured. */
  reliable?: boolean;
}

function evaluate(situation: Situation): CheckResult[] {
  const table: PrecisionTable = situation.reliable === false ? { schema: "lockstep.precision/v1", corpusHash: "test", date: "2026-12-01", cells: [] } : reliableTable();
  return evaluateChecks({
    inventory: inventory([situation.family]),
    findings: situation.findings ?? [],
    notJudged: situation.notJudged ?? [],
    ledger: openLedger(table),
    facts: situation.facts ?? [],
    ...(situation.probes ? { probes: situation.probes } : {}),
  });
}

function resultOf(id: CheckId, situation: Situation): CheckResult {
  const found = evaluate(situation).find((row) => row.id === id);
  if (!found) throw new Error(`no result for ${id}`);
  return found;
}

type Cases = Record<CheckOutcome, () => Situation>;

/** A fact check: one fact on one of two subjects is partial, one on each is fail, an unread state is unknown. */
function factCases(kind: FactKind, clean: () => ApiFamily, none: () => ApiFamily, unread: () => ApiFamily): Cases {
  return {
    pass: () => ({ family: clean() }),
    partial: () => {
      const f = clean();
      return { family: f, facts: [fact(kind, f.surfaces[0]!)] };
    },
    fail: () => {
      const f = clean();
      return { family: f, facts: f.surfaces.map((s) => fact(kind, s)) };
    },
    unknown: () => ({ family: unread() }),
    "not-applicable": () => ({ family: none() }),
  };
}

/** A finding check: a shown medium finding is partial, a shown high one is fail, an unmeasured kind is unknown. */
function findingCases(kind: JudgedKind, clean: () => ApiFamily, none: () => ApiFamily, on: (f: ApiFamily) => string = (f) => f.surfaces[0]!.id): Cases {
  return {
    pass: () => ({ family: clean() }),
    partial: () => {
      const f = clean();
      return { family: f, findings: [judged(kind, on(f), "medium")] };
    },
    fail: () => {
      const f = clean();
      return { family: f, findings: [judged(kind, on(f), "high")] };
    },
    unknown: () => ({ family: clean(), reliable: false }),
    "not-applicable": () => ({ family: none() }),
  };
}

const withDocs = (): ApiFamily => ({ ...pair(), docsUrl: "https://docs.harbor.test" });
const cliOnSdk = (): ApiFamily => family([sdk("harbor-node"), surface("harbor-cli", { kind: "cli", language: "go", dependencies: dependsOnSdk })]);
const handBuilt = (): ApiFamily => family([surface("harbor-cli", { kind: "cli", language: "go" }), surface("harbor-mcp", { kind: "mcp" })]);

const TABLE: ReadonlyArray<[CheckId, Cases]> = [
  [
    "sdks-published",
    {
      pass: () => ({ family: pair() }),
      partial: () => ({ family: family([sdk("harbor-node"), unpublished("harbor-python")]) }),
      fail: () => ({ family: family([unpublished("harbor-node"), unpublished("harbor-python")]) }),
      unknown: () => ({ family: family([surface("harbor-node"), surface("harbor-python")]) }),
      "not-applicable": () => ({ family: cliOnly() }),
    },
  ],
  ["release-follows-code", factCases("release-lag", pair, cliOnly, () => pair({ release: { state: "unknown", why: "no tag" } }))],
  ["registry-matches-repo", factCases("registry-vs-repo-mismatch", pair, cliOnly, () => pair({ registry: undefined }))],
  ["package-pointers-live", factCases("dead-package-pointer", pair, cliOnly, () => pair({ registry: undefined }))],
  ["archived-says-so", factCases("deprecated-or-archived-still-installable", () => pair({ archived: true }), pair, () => pair({ archived: true, registry: undefined }))],
  ["sdks-built-from-current-input", findingCases("generator-input-lag", pair, () => family([sdk("harbor-node"), sdk("harbor-python", { generator: { generator: "none", confidence: "none", markers: [], also: [] } })]))],
  ["reference-operations-in-sdks", findingCases("endpoint-missing-in-sdk", pair, cliOnly)],
  ["verb-and-path-agree", findingCases("verb-or-path-differs", pair, cliOnly)],
  ["no-deprecated-calls", findingCases("deprecated-still-shipped", pair, cliOnly)],
  ["docs-samples-hold", findingCases("docs-sample-wrong", withDocs, pair, () => "docs")],
  ["cli-mcp-pin-current-sdk", findingCases("surface-pins-old-sdk", cliOnSdk, cliOnly, (f) => f.surfaces[1]!.id)],
  ["handbuilt-tools-current", findingCases("mcp-tool-stale", handBuilt, () => family([surface("harbor-cli", { kind: "cli", generator: GENERATED })]), (f) => f.surfaces[1]!.id)],
  ["types-agree", findingCases("types-differ", pair, () => family([sdk("harbor-node")]))],
];

const OUTCOMES: readonly CheckOutcome[] = ["pass", "partial", "fail", "unknown", "not-applicable"];

describe("sdks-published asks a registry (review T6)", () => {
  it("is unknown when the SDKs have a package manifest and no registry was read (--no-registry)", () => {
    const offline = { registry: undefined, release: { state: "unknown" as const, why: "no registry was asked" } };
    const f = family([sdk("harbor-node", offline), sdk("harbor-python", { language: "python", ...offline })]);
    const row = resultOf("sdks-published", { family: f });
    expect(row.outcome).toBe("unknown");
    expect(row.evidence).toEqual([]);
  });

  it("is unknown for a manifest whose registry answer was unknown", () => {
    const f = family([sdk("harbor-node", { registry: { ...registry("harbor-node"), status: "unknown" } })]);
    expect(resultOf("sdks-published", { family: f }).outcome).toBe("unknown");
  });
});

describe("evaluateChecks: one row per check, five outcomes each", () => {
  it("covers every CheckDef in CHECKS order", () => {
    expect(TABLE.map(([id]) => id)).toEqual(CHECKS.map((def) => def.id));
  });

  for (const [id, cases] of TABLE) {
    for (const outcome of OUTCOMES) {
      it(`${id}: ${outcome}`, () => {
        const result = resultOf(id, cases[outcome]());
        expect(result.outcome).toBe(outcome);
        expect(result.note).not.toBe("");
        if (outcome === "partial" || outcome === "fail") expect(result.evidence.length).toBeGreaterThan(0);
        if (outcome === "not-applicable") expect(result).toMatchObject({ judged: [], notJudged: [], findings: [] });
      });
    }
  }
});

describe("evaluateChecks: what must not read as a pass", () => {
  it("a finding check whose probe did not run is unknown, with the reason", () => {
    const probes: ProbeRun[] = [{ probe: "sdk-sends-reference", family: "", ran: false, why: "no reference", ms: 0, candidates: 0, notJudged: 1 }];
    const result = resultOf("reference-operations-in-sdks", { family: pair(), probes });
    expect(result.outcome).toBe("unknown");
    expect(result.note).toContain("did not run: no reference");
    expect(resultOf("reference-operations-in-sdks", { family: pair(), probes: [{ ...probes[0]!, ran: true }] }).outcome).toBe("pass");
  });

  it("a family-level not-judged row makes the check unknown; a surface row drops that surface and its findings", () => {
    const f = pair();
    const [node, python] = f.surfaces as [OrgSurface, OrgSurface];
    const row = (surface?: string): NotJudged => ({ family: "", ...(surface ? { surface } : {}), probe: "reference", code: "no-reference", side: "input", detail: "no spec and no docs", evidence: [] });
    expect(resultOf("reference-operations-in-sdks", { family: f, notJudged: [row()] }).outcome).toBe("unknown");
    const dropped = resultOf("reference-operations-in-sdks", { family: f, notJudged: [{ ...row(python.id), probe: "read", code: "dynamic-dispatch" }], findings: [judged("endpoint-missing-in-sdk", python.id, "high")] });
    expect(dropped).toMatchObject({ outcome: "pass", judged: [node.id], notJudged: [python.id], findings: [] });
    const all = resultOf("reference-operations-in-sdks", { family: f, notJudged: [{ ...row(node.id), probe: "read" }, { ...row(python.id), probe: "read" }] });
    expect(all.outcome).toBe("unknown");
  });

  it("a check read from two probes stays judged while one of them still judged the family", () => {
    const row = (probe: string): NotJudged => ({ family: "", probe, code: "upstream-absent", side: "reader", detail: `${probe} judged nothing`, evidence: [] });
    const f = pair();
    const shipped = judged("deprecated-still-shipped", f.surfaces[0]!.id, "high");
    expect(resultOf("no-deprecated-calls", { family: f, notJudged: [row("live-deprecation")], findings: [shipped] }).outcome).toBe("fail");
    expect(resultOf("no-deprecated-calls", { family: f, notJudged: [row("live-deprecation"), row("sdk-sends-reference")], findings: [shipped] })).toMatchObject({ outcome: "unknown", note: "not judged: live-deprecation judged nothing" });
    // A probe that did not run does not count as one that judged.
    const probes: ProbeRun[] = [
      { probe: "sdk-sends-reference", family: "", ran: true, ms: 1, candidates: 1, notJudged: 1 },
      { probe: "live-deprecation", family: "", ran: false, why: "the live probe runs only with --probe", ms: 0, candidates: 0, notJudged: 0 },
    ];
    expect(resultOf("no-deprecated-calls", { family: f, probes, notJudged: [row("sdk-sends-reference")], findings: [shipped] }).outcome).toBe("unknown");
  });

  it("hidden findings, other kinds, unshown facts and facts hidden as findings do not count", () => {
    const f = pair();
    const node = f.surfaces[0]!;
    const hidden = judged("endpoint-missing-in-sdk", node.id, "high", { disposition: "hidden", hiddenBecause: "kind-not-reliable" });
    const other = judged("types-differ", node.id, "high");
    expect(resultOf("reference-operations-in-sdks", { family: f, findings: [hidden, other] }).outcome).toBe("pass");
    const lag = fact("release-lag", node);
    expect(resultOf("release-follows-code", { family: f, facts: [fact("release-lag", node, false)] }).outcome).toBe("pass");
    const hiddenAsFinding = { ...judged("release-lag", node.id, "info"), finding: lag.finding, disposition: "hidden" as const, hiddenBecause: "baseline" as const };
    expect(resultOf("release-follows-code", { family: f, facts: [lag], findings: [hiddenAsFinding] }).outcome).toBe("pass");
  });

  it("three facts fail a fact check even when they touch one of several subjects", () => {
    const f = family([sdk("harbor-node"), sdk("harbor-python", { language: "python" }), sdk("harbor-go", { language: "go" })]);
    const node = f.surfaces[0]!;
    const three = ["a", "b", "c"].map((tag) => {
      const one = fact("dead-package-pointer", node);
      return { ...one, finding: { ...one.finding, fingerprint: `${one.finding.fingerprint}-${tag}` } };
    });
    expect(resultOf("package-pointers-live", { family: f, facts: three.slice(0, 2) }).outcome).toBe("partial");
    expect(resultOf("package-pointers-live", { family: f, facts: three }).outcome).toBe("fail");
  });

  it("gives one result per family and check, in order, and the same results for the same input", () => {
    const situation: Situation = { family: pair(), findings: [judged("types-differ", "harbor/harbor-node", "medium")] };
    const two = evaluateChecks({ inventory: inventory([pair(), { ...cliOnly(), id: "esign" }]), findings: [], notJudged: [], ledger: openLedger(reliableTable()), facts: [] });
    expect(two.map((row) => `${row.family}:${row.id}`)).toEqual([...CHECKS.map((def) => `:${def.id}`), ...CHECKS.map((def) => `esign:${def.id}`)]);
    expect(JSON.stringify(evaluate(situation))).toBe(JSON.stringify(evaluate(situation)));
  });
});
