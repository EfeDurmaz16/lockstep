import { execFileSync } from "node:child_process";
// The PR 2 org scorers (bench/truth/tools/org.ts) on small hand-made label files and reports. Each
// scorer is shown right on a clean case, and a planted fault lowers its score: a missed source
// (G2-01), a wrong provenance (G2-02), a wrong default version (G2-04), a false fact (G2-05, G2-06)
// and a missing artifact name (G2-07). Labels go through a real labels.lock.json.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolResult } from "../core/tools.js";
import { writeLock } from "../truth/lock.js";
import { LabelsLockError } from "../truth/run.js";
import {
  CannotScore,
  crashOf,
  loadKnownDriftArtifact,
  loadOrgLabels,
  percentile,
  recalls,
  registryAnswers,
  replayArgs,
  replaysByOrg,
  sampleShownFacts,
  scoreCanaries,
  scoreClassification,
  scoreContradictedOrgs,
  scoreCrashes,
  scoreDiscovery,
  scoreFactPrecision,
  scoreInstall,
  smokeStale,
  scoreKnownDrift,
  scoreProbe,
  scoreRegistry,
  scoreRegrade,
  scoreSpeed,
  type FactLabel,
  type InventoryOrgLabel,
  type InventorySourceLabel,
  type KnownDriftItem,
  type OrgReplay,
  type OrgReportDoc,
  type OrgReportFact,
  type OrgReportSurface,
  type OrgStoreEntry,
  type OrgStoreIndex,
  type RegistryLabel,
} from "../truth/tools/org.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

const SHA = "0".repeat(40);
const source = (repo: string, over: Partial<InventorySourceLabel> = {}): InventorySourceLabel => ({ labels: [repo.split("/")[1]!], repo, sha: SHA, dir: "", kind: "sdk", language: "python", provenance: "first-party", family: "", regrade: false, ...over });

const ORGS: InventoryOrgLabel[] = [
  {
    org: "acme",
    stratum: "buyer",
    heldOut: false,
    logins: ["acme"],
    sources: [
      source("acme/acme-python", { regrade: true, package: { system: "pypi", name: "acme", backPointer: "match" } }),
      source("acme/acme-node", { language: "typescript", provenance: "vendor-generated", regrade: true }),
      source("acme/acme-empty", { kind: "other", regrade: true }),
    ],
  },
  { org: "globex", stratum: "well-known", heldOut: false, logins: ["globex"], sources: [source("globex/globex-go", { language: "go" }), source("globex/monorepo", { dir: "packages/sdk", language: "typescript" })] },
  { org: "initech", stratum: "buyer", heldOut: true, logins: ["initech"], sources: [source("initech/initech-ruby", { language: "ruby", provenance: "archived" })] },
];

const REGISTRY: RegistryLabel[] = [
  { id: "pypi:acme", system: "pypi", name: "acme", org: "acme", repo: "acme/acme-python", published: true, defaultVersion: "2.1.0", publishedAt: "2026-10-01", readAt: "2026-11-18T08:00:00.000Z" },
  { id: "npm:@acme/node", system: "npm", name: "@acme/node", org: "acme", repo: "acme/acme-node", published: true, defaultVersion: "5.0.0", publishedAt: "2026-09-09", readAt: "2026-11-18T08:00:00.000Z" },
  { id: "nuget:Acme.Net", system: "nuget", name: "Acme.Net", org: "acme", repo: "acme/acme-net", published: false, readAt: "2026-11-18T08:00:00.000Z" },
  { id: "go:github.com/globex/globex-go", system: "go", name: "github.com/globex/globex-go", org: "globex", repo: "globex/globex-go", published: true, defaultVersion: "v1.4.0", publishedAt: "2026-06-30", readAt: "2026-11-18T08:00:00.000Z" },
];

const PROBE = {
  baseUrl: "https://api.jotform.com",
  answer: { status: 400, signal: "body-text", text: "This endpoint is deprecated. Please refer to the Label feature endpoints", replacement: "Label feature endpoints" },
  routes: [
    { id: "jotform-get-user-folders", operationKey: "GET /user/folders", path: "/user/folders", replacement: "Label feature endpoints" },
    { id: "jotform-get-folder-by-id", operationKey: "GET /folder/{id}", path: "/folder/{id}", replacement: "Label feature endpoints" },
  ],
};

function labelDir(extra: { facts?: FactLabel[]; orgs?: InventoryOrgLabel[]; registry?: RegistryLabel[] } = {}): string {
  const dir = scratch("org-truth-labels-");
  const envelope = (id: string, tool = "org") => ({ schema: "bench.labels/v1", id, level: "wire", tool, source: "test", provenance: "planted", labeledBy: "test", labeledAt: "2026-11-18" });
  const write = (path: string, body: unknown): void => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), `${JSON.stringify(body, null, 2)}\n`);
  };
  write("wire/org/inventory.json", { ...envelope("wire/org/inventory"), orgs: extra.orgs ?? ORGS });
  write("wire/org/registry.json", { ...envelope("wire/org/registry"), packages: extra.registry ?? REGISTRY });
  write("wire/org/jotform-probe.json", { ...envelope("wire/org/jotform-probe"), ...PROBE });
  write("wire/fleet/known-drift.json", { ...envelope("wire/fleet/known-drift", "fleet"), items: [] });
  if (extra.facts) write("wire/org/facts.json", { ...envelope("wire/org/facts"), facts: extra.facts });
  writeLock(dir);
  return dir;
}

const surface = (repo: string, over: Partial<OrgReportSurface> = {}): OrgReportSurface => {
  const [owner, name] = repo.split("/") as [string, string];
  return { id: repo, kind: "sdk", language: "python", repo: { owner, name, sha: SHA }, dir: "", provenance: "first-party", ...over };
};
const report = (org: string, surfaces: OrgReportSurface[], extra: Partial<OrgReportDoc> = {}): OrgReportDoc => ({
  schema: "lockstep.org-facts/v1",
  inventory: { org, apis: [{ id: "", surfaces, specs: [] }], skipped: [], limits: { complete: true } },
  surfaces: surfaces.map((row) => row.id),
  facts: [],
  ...extra,
});
const entryOf = (org: string, over: Partial<OrgStoreEntry> = {}): OrgStoreEntry => ({ org, file: `${org}.json.gz`, input: org, args: [], stratum: "buyer", heldOut: false, recordedAt: "2026-11-22T10:00:00.000Z", exit: 0, complete: true, wallMs: 1000, ...over });
const result = (over: Partial<ToolResult> = {}): ToolResult => ({ exit: 0, stdout: "", stderr: "", ms: 10, timedOut: false, json: () => ({}), ...over });
const replay = (org: string, doc: OrgReportDoc | undefined, over: Partial<OrgStoreEntry> = {}): OrgReplay => ({ entry: entryOf(org, over), result: result(), ...(doc ? { doc } : { problem: "no report" }) });

/** Every labeled source found with the labeled kind and provenance. */
function cleanReplays(): OrgReplay[] {
  const acme = report("acme", [
    surface("acme/acme-python", { registry: { ref: { system: "pypi", name: "acme" }, status: "published", defaultVersion: "2.1.0", defaultPublishedAt: "2026-10-01T12:00:00Z" } }),
    surface("acme/acme-node", { language: "typescript", provenance: "vendor-generated" }),
  ]);
  acme.inventory.skipped = [{ repo: "acme/acme-empty", reason: "empty-repo" }];
  return [
    replay("acme", acme),
    replay("globex", report("globex", [surface("globex/globex-go", { language: "go" }), surface("globex/monorepo", { dir: "packages/sdk", language: "typescript" })]), { stratum: "well-known" }),
    replay("initech", report("initech", [surface("initech/initech-ruby", { language: "ruby", provenance: "archived" })]), { heldOut: true }),
  ];
}

const line = (measure: { lines: Array<{ key: string }> }, key: string) => measure.lines.find((row) => row.key === key);

describe("labels", () => {
  it("are read only through a matching labels.lock.json", () => {
    const dir = labelDir();
    expect(loadOrgLabels(dir).inventory).toHaveLength(3);
    writeFileSync(join(dir, "wire/org/registry.json"), "{}\n");
    expect(() => loadOrgLabels(dir)).toThrow(LabelsLockError);
  });

  it("known-drift-artifact.json is refused unless it was cut from the locked known-drift.json", () => {
    const labels = loadOrgLabels(labelDir());
    const path = join(scratch("org-truth-kd-"), "kd.json");
    writeFileSync(path, JSON.stringify({ schema: "bench.known-drift-artifact/v1", labelsSha256: "f".repeat(64), items: [] }));
    expect(() => loadKnownDriftArtifact(path, labels)).toThrow(CannotScore);
  });
});

describe("discovery (G2-01) and classification (G2-02)", () => {
  it("finds every labeled surface by repository and folder, per stratum, held-out on its own line", () => {
    const labels = loadOrgLabels(labelDir());
    const measure = scoreDiscovery(labels, replaysByOrg(cleanReplays()));
    expect(measure.value).toBe(1);
    expect(measure.n).toBe(5);
    expect(measure.lines.filter((row) => row.stratum).map((row) => [row.key, row.successes, row.n])).toEqual([
      ["buyer", 2, 2],
      ["well-known", 2, 2],
      ["held-out", 1, 1],
    ]);
    expect(scoreClassification(labels, replaysByOrg(cleanReplays())).value).toBe(1);
  });

  it("a missed source and a monorepo package read at the wrong folder lower the score", () => {
    const labels = loadOrgLabels(labelDir());
    const replays = cleanReplays();
    replays[0]!.doc!.inventory.apis[0]!.surfaces.splice(1, 1);
    replays[1]!.doc!.inventory.apis[0]!.surfaces[1]!.dir = "";
    const measure = scoreDiscovery(labels, replaysByOrg(replays));
    expect(measure.successes).toBe(3);
    expect(line(measure, "buyer")).toMatchObject({ successes: 1, n: 2 });
    expect(line(measure, "repository listed, folder differs")).toMatchObject({ n: 1 });
  });

  it("an org with no name-only report counts as not found; an --also run is counted apart", () => {
    const labels = loadOrgLabels(labelDir());
    const replays = cleanReplays();
    replays[2] = replay("initech", report("initech", [surface("initech/initech-ruby", { language: "ruby", provenance: "archived" })]), { heldOut: true, args: ["--also", "initech-labs"], file: "initech.also.json.gz" });
    const measure = scoreDiscovery(labels, replaysByOrg(replays));
    expect(line(measure, "held-out")).toMatchObject({ successes: 0, n: 1 });
    expect(line(measure, "not run (no name-only report for the org)")).toMatchObject({ n: 1 });
    expect(line(measure, "with --also logins (orgs that have such a snapshot)")).toMatchObject({ successes: 1, n: 1 });
  });

  it("a wrong provenance lowers the classification score", () => {
    const labels = loadOrgLabels(labelDir());
    const replays = cleanReplays();
    replays[0]!.doc!.inventory.apis[0]!.surfaces[1]!.provenance = "first-party";
    const measure = scoreClassification(labels, replaysByOrg(replays));
    expect(measure.successes).toBe(4);
    expect(line(measure, "provenance differs")).toMatchObject({ n: 1 });
    expect(line(measure, "buyer")).toMatchObject({ successes: 1, n: 2 });
  });

  it("the regrade count takes a labeled other row listed as left out, and only from the name alone", () => {
    const labels = loadOrgLabels(labelDir());
    expect(scoreRegrade(labels, replaysByOrg(cleanReplays()))).toMatchObject({ value: 3, n: 3 });
    const replays = cleanReplays();
    replays[0]!.doc!.inventory.skipped = [{ repo: "acme/acme-empty", reason: "budget" }];
    expect(scoreRegrade(labels, replaysByOrg(replays)).value).toBe(2);
  });
});

describe("registry (G2-04)", () => {
  const answers = (replays: OrgReplay[], store = scratch("org-truth-store-")) => registryAnswers(replays, store);

  it("status, default version and publish day must all match; a package nobody looked up is not run, never correct", () => {
    const labels = loadOrgLabels(labelDir());
    const measure = scoreRegistry(labels, answers(cleanReplays()));
    expect(measure).toMatchObject({ successes: 1, n: 4 });
    expect(line(measure, "not run (no replay looked the package up)")).toMatchObject({ n: 3 });
  });

  it("reads the other lookups from the snapshot, and a wrong default version lowers the score", () => {
    const labels = loadOrgLabels(labelDir());
    const store = scratch("org-truth-store-");
    const entries: Array<{ key: Record<string, string>; storedAt: string; value: Record<string, unknown> }> = [
      { key: { kind: "pkg", system: "npm", name: "@acme/node" }, storedAt: "2026-11-22T10:00:00Z", value: { ref: { system: "npm", name: "@acme/node" }, status: "published", defaultVersion: "5.0.0", defaultPublishedAt: "2026-09-09T01:00:00Z" } },
      { key: { kind: "pkg", system: "nuget", name: "acme.net" }, storedAt: "2026-11-22T10:00:00Z", value: { ref: { system: "nuget", name: "acme.net" }, status: "not-found" } },
      { key: { kind: "pkg", system: "go", name: "github.com/globex/globex-go" }, storedAt: "2026-11-22T10:00:00Z", value: { ref: { system: "go", name: "github.com/globex/globex-go" }, status: "published", defaultVersion: "v1.4.0", defaultPublishedAt: "2026-06-30T00:00:00Z" } },
    ];
    writeFileSync(join(store, "acme.json.gz"), gzipSync(JSON.stringify({ schema: "lockstep.fact-store/v1", entries })));
    const replays = cleanReplays();
    expect(scoreRegistry(labels, answers(replays, store))).toMatchObject({ successes: 4, n: 4, value: 1 });
    entries[2]!.value.defaultVersion = "v1.3.9";
    writeFileSync(join(store, "acme.json.gz"), gzipSync(JSON.stringify({ schema: "lockstep.fact-store/v1", entries })));
    const lowered = scoreRegistry(labels, answers(replays, store));
    expect(lowered.successes).toBe(3);
    expect(lowered.notes.some((note) => note.includes("go:github.com/globex/globex-go"))).toBe(true);
  });

  it("an answer naming a release after the label was read is moved since labeling, not correct", () => {
    const labels = loadOrgLabels(labelDir());
    const replays = cleanReplays();
    replays[0]!.doc!.inventory.apis[0]!.surfaces[0]!.registry = { ref: { system: "pypi", name: "ACME" }, status: "published", defaultVersion: "2.2.0", defaultPublishedAt: "2026-11-20T09:00:00Z" };
    const measure = scoreRegistry(labels, answers(replays));
    expect(measure.successes).toBe(0);
    expect(line(measure, "moved since labeling (a release after readAt; not counted as correct)")).toMatchObject({ n: 1 });
  });
});

const fact = (kind: string, fingerprint: string, detail: Record<string, unknown>, evidence: Array<Record<string, unknown>> = []): OrgReportFact => ({ kind, shown: true, detail: { kind, ...detail }, finding: { fingerprint, claim: `${kind} claim`, subject: "sdk:python", evidence } });

describe("fact precision (G2-05) and contradicted orgs (G2-06)", () => {
  const withFacts = (): OrgReplay[] => {
    const replays = cleanReplays();
    replays[0]!.doc!.facts = [fact("release-lag", "lsf_a1", { surface: "acme/acme-python", package: { system: "pypi", name: "acme" }, version: "2.1.0", publishedAt: "2026-10-01T12:00:00Z" }), fact("api-version-lag", "lsf_a2", { surface: "acme/acme-node" })];
    replays[2]!.doc!.facts = [fact("deprecated-or-archived-still-installable", "lsf_i1", { surface: "initech/initech-ruby", state: "archived", package: { system: "rubygems", name: "initech" }, version: "1.0.0" })];
    return replays;
  };
  const verdicts = (falseOne?: string): FactLabel[] =>
    ["lsf_a1", "lsf_a2", "lsf_i1"].map((fingerprint) => ({ id: fingerprint, org: fingerprint.startsWith("lsf_i") ? "initech" : "acme", kind: "x", fingerprint, verdict: fingerprint === falseOne ? "false" : "true", settledBy: "https://example.test" }));

  it("cannot run without facts.json", () => {
    const labels = loadOrgLabels(labelDir());
    expect(() => scoreFactPrecision(labels, withFacts())).toThrow(CannotScore);
    expect(() => scoreContradictedOrgs(labels, withFacts())).toThrow(CannotScore);
  });

  it("is true over judged, held-out on its own line, and a false fact lowers it", () => {
    const clean = scoreFactPrecision(loadOrgLabels(labelDir({ facts: verdicts() })), withFacts());
    expect(clean).toMatchObject({ successes: 3, n: 3, value: 1 });
    expect(line(clean, "held-out")).toMatchObject({ successes: 1, n: 1 });
    const planted = scoreFactPrecision(loadOrgLabels(labelDir({ facts: verdicts("lsf_a2") })), withFacts());
    expect(planted).toMatchObject({ successes: 2, n: 3 });
    expect(scoreContradictedOrgs(loadOrgLabels(labelDir({ facts: verdicts() })), withFacts()).value).toBe(0);
    const contradicted = scoreContradictedOrgs(loadOrgLabels(labelDir({ facts: verdicts("lsf_a2") })), withFacts());
    expect(contradicted.value).toBe(1);
    expect(contradicted.lines[0]).toMatchObject({ key: "acme" });
  });

  it("reads the ruling field as the verdict, counts unverifiable as never true, and refuses a label it cannot read", () => {
    const asRuling = (labels: FactLabel[]): FactLabel[] => labels.map(({ verdict, ...rest }) => ({ ...rest, ruling: verdict! }));
    expect(scoreFactPrecision(loadOrgLabels(labelDir({ facts: asRuling(verdicts()) })), withFacts())).toMatchObject({ successes: 3, n: 3 });
    const planted = loadOrgLabels(labelDir({ facts: asRuling(verdicts("lsf_a2")) }));
    expect(scoreFactPrecision(planted, withFacts())).toMatchObject({ successes: 2, n: 3 });
    expect(scoreContradictedOrgs(planted, withFacts()).value).toBe(1);
    const unsure = verdicts().map((label) => (label.fingerprint === "lsf_a1" ? { ...label, verdict: "unverifiable" as const } : label));
    const measured = scoreFactPrecision(loadOrgLabels(labelDir({ facts: unsure })), withFacts());
    expect(measured).toMatchObject({ successes: 2, n: 3 });
    expect(line(measured, "unverifiable (counted, never as true)")).toMatchObject({ n: 1 });
    expect(scoreContradictedOrgs(loadOrgLabels(labelDir({ facts: unsure })), withFacts()).value).toBe(0);
    const disagree = verdicts().map((label, i) => (i === 0 ? { ...label, ruling: "false" as const } : label));
    expect(() => loadOrgLabels(labelDir({ facts: disagree }))).toThrow(/label lsf_a1 needs one ruling/);
    const none = verdicts().map(({ verdict: _verdict, ...rest }, i) => (i === 0 ? rest : { ...rest, verdict: "true" as const }));
    expect(() => loadOrgLabels(labelDir({ facts: none }))).toThrow(/label lsf_a1 needs one ruling/);
  });

  // Review of 2026-11-25: a label matched by fingerprint alone judged every later sentence of that fact. A planted
  // fault (README commits counted as code) changed the sentences and the score did not move.
  it("treats a label whose sentence changed as unjudged, the scan-relative day count aside", () => {
    const judged = (claims: Record<string, string>): FactLabel[] => verdicts("lsf_a2").map((label) => ({ ...label, sentence: claims[label.fingerprint] ?? `${label.fingerprint === "lsf_i1" ? "deprecated-or-archived-still-installable" : label.fingerprint === "lsf_a1" ? "release-lag" : "api-version-lag"} claim` }));
    const replays = withFacts();
    expect(scoreFactPrecision(loadOrgLabels(labelDir({ facts: judged({}) })), replays)).toMatchObject({ successes: 2, n: 3 });
    expect(scoreContradictedOrgs(loadOrgLabels(labelDir({ facts: judged({}) })), replays).value).toBe(1);
    // The false fact's sentence was corrected: its label no longer judges it, so it is neither false nor true.
    replays[0]!.doc!.facts[1]!.finding.claim = "api-version-lag claim, corrected";
    const corrected = loadOrgLabels(labelDir({ facts: judged({}) }));
    expect(() => scoreFactPrecision(corrected, replays)).toThrow(/2 of 3 labels match a shown fact with the sentence they judged/);
    expect(scoreContradictedOrgs(corrected, replays).value).toBe(0);
    // A day later the same claim says one more day: still the sentence the label judged.
    const day = withFacts();
    day[0]!.doc!.facts[0]!.finding.claim = "acme 2.1.0 on PyPI was published on 2026-10-01, 48 days before this scan.";
    const dated = loadOrgLabels(labelDir({ facts: judged({ lsf_a1: "acme 2.1.0 on PyPI was published on 2026-10-01, 47 days before this scan." }) }));
    expect(scoreFactPrecision(dated, day)).toMatchObject({ successes: 2, n: 3 });
  });

  it("cannot score a sample that most shown facts lie outside of", () => {
    const replays = withFacts();
    const many = Array.from({ length: 13 }, (_, i) => fact("release-lag", `lsf_new${i}`, { surface: "acme/acme-python" }));
    replays[0]!.doc!.facts.push(...many);
    expect(() => scoreFactPrecision(loadOrgLabels(labelDir({ facts: verdicts() })), replays)).toThrow(/3 of 16 shown facts carry one \(needs 0\.2\)/);
    replays[0]!.doc!.facts.splice(-1);
    expect(scoreFactPrecision(loadOrgLabels(labelDir({ facts: verdicts() })), replays)).toMatchObject({ successes: 3, n: 3 });
  });

  it("counts an org whose fact or not-published state the inventory or registry labels contradict", () => {
    const labels = loadOrgLabels(labelDir({ facts: verdicts() }));
    const replays = withFacts();
    (replays[0]!.doc!.facts[0]!.detail as Record<string, unknown>).version = "1.9.0";
    replays[1]!.doc!.inventory.apis[0]!.surfaces[0]!.release = { state: "not-published", why: "no manifest" };
    const orgs = scoreContradictedOrgs(labels, replays);
    expect(orgs.value).toBe(1);
    expect(orgs.lines[0]!.detail).toContain("the registry label says 2.1.0");
    replays[0]!.doc!.inventory.apis[0]!.surfaces[0]!.release = { state: "not-published", why: "no manifest" };
    const more = scoreContradictedOrgs(labels, replays);
    expect(more.lines.find((row) => row.key === "acme")!.n).toBe(2);
    expect(more.notes).toContain("2 of 2 shown not-published states sit on a labeled source; a false one on the other 0 is not seen by this row");
    replays[2]!.doc!.facts[0]!.detail.state = "deprecated";
    expect(scoreContradictedOrgs(labels, replays).value).toBe(1);
  });
});

describe("known-drift recall (G2-07) and the Jotform probe (G2-08)", () => {
  const item: KnownDriftItem = { id: "corpus-ai-01", org: "acme", factKind: "manifest-endpoint-gap", mustName: [["acme/acme-node"], ["api.md"]] };
  const gap = (lacksFile: string) => fact("manifest-endpoint-gap", "lsf_g1", { has: "acme/acme-python", lacks: "acme/acme-node", lacksFile, operations: [] }, [{ class: "artifact-diff", source: "sdk:typescript", file: `https://github.com/acme/acme-node/blob/${SHA}/${lacksFile}` }]);

  it("recalls an item when every mustName group names one of the fact's files or links", () => {
    expect(recalls(item, gap("api.md"))).toBe(true);
    expect(recalls(item, { ...gap("api.md"), shown: false })).toBe(false);
    expect(recalls({ ...item, factKind: "api-version-lag" }, gap("api.md"))).toBe(false);
    expect(recalls({ ...item, factKind: "api-version-lag", alsoAccept: ["manifest-endpoint-gap"] }, gap("api.md"))).toBe(true);
  });

  it("a fact that does not name the artifact lowers recall", () => {
    const replays = cleanReplays();
    replays[0]!.doc!.facts = [gap("api.md")];
    expect(scoreKnownDrift([item], replaysByOrg(replays)).value).toBe(1);
    replays[0]!.doc!.facts = [gap("reference.md")];
    expect(scoreKnownDrift([item], replaysByOrg(replays))).toMatchObject({ value: 0, successes: 0 });
  });

  it("the probe counts folder routes shown deprecated with the labeled replacement text", () => {
    const labels = loadOrgLabels(labelDir());
    const dir = scratch("org-truth-probe-");
    const path = join(dir, "jotform.json");
    expect(() => scoreProbe(labels, path)).toThrow(CannotScore);
    const live = (operationKey: string, replacement?: string) => fact("endpoint-deprecated-live", `lsf_${operationKey.length}`, { operationKey, status: 400, signal: "body-text", text: "This endpoint is deprecated.", ...(replacement ? { replacement } : {}) });
    writeFileSync(path, JSON.stringify(report("jotform", [], { facts: [live("GET /folder/{folderID}", "the Label feature endpoints")] })));
    expect(scoreProbe(labels, path)).toMatchObject({ value: 1, n: 2 });
    writeFileSync(path, JSON.stringify(report("jotform", [], { facts: [live("GET /folder/{folderID}")] })));
    expect(scoreProbe(labels, path).value).toBe(0);
  });
});

describe("canaries, speed, crashes and install", () => {
  it("a canary is closed only when every one of its tests passed", () => {
    const tests = [
      ...[1, 2, 3, 4, 6].map((at) => ({ title: `C${at} (Sx): something`, ancestorTitles: ["security canaries"], status: "passed" })),
      { title: "routes github: stops a clone", ancestorTitles: ["security canaries", "C5 (N8): caps"], status: "passed" },
      { title: "routes npm: stops a tarball", ancestorTitles: ["security canaries", "C5 (N8): caps"], status: "failed" },
      { title: "N2: a .env that sets GITHUB_API_URL", ancestorTitles: ["security canaries"], status: "failed" },
    ];
    const measure = scoreCanaries({ testResults: [{ assertionResults: tests }] });
    expect(measure.value).toBe(5);
    expect(line(measure, "C5")).toMatchObject({ successes: 0, detail: "1 of 2 tests passed" });
    expect(() => scoreCanaries({})).toThrow(CannotScore);
  });

  it("speed is the nearest-rank p95, from org-speed or else the index recordings", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 100], 95)).toBe(19);
    const data = scratch("org-truth-data-");
    const index: OrgStoreIndex = { schema: "lockstep.org-store-index/v1", recordedWith: "x", recordedAt: "x", entries: [entryOf("a", { wallMs: 5000 }), entryOf("b", { wallMs: 40_000 }), entryOf("b", { wallMs: 900_000, args: ["--also", "c"] })] };
    const fallback = scoreSpeed(data, "facts", index);
    expect(fallback.value).toBe(40_000);
    expect(fallback.notes[0]).toContain("index.json");
    expect(fallback.notes[1]).toContain("2 of 2 rows carry no clone count");
    index.entries[0]!.clones = 12;
    expect(scoreSpeed(data, "facts", index).lines.find((row) => row.key.startsWith("runs that made a clone"))).toMatchObject({ key: "runs that made a clone (of 1 with a count)", n: 1 });
    expect(() => scoreSpeed(data, "artifacts", index)).toThrow(CannotScore);
    mkdirSync(join(data, "corpus", "org-speed"), { recursive: true });
    writeFileSync(join(data, "corpus", "org-speed", "2026-11-23.json"), JSON.stringify({ schema: "lockstep.org-speed/v1", depth: "artifacts", token: false, seed: "s", rows: [{ org: "a", wallMs: 70_000, clones: 3 }] }));
    expect(scoreSpeed(data, "artifacts", index)).toMatchObject({ value: 70_000, n: 1 });
  });

  it("a stack trace or a signal is a crash; an exit 2 partial report is not", () => {
    expect(crashOf(result({ exit: 2, stderr: "lockstep org: the report is partial\n" }))).toBeUndefined();
    expect(crashOf(result({ exit: 1, stderr: "TypeError: x is undefined\n    at run (file:///a/dist/src/org/facts.js:12:5)\n" }))).toBe("printed a stack trace");
    expect(crashOf(result({ exit: null }))).toBe("ended on a signal");
    const index: OrgStoreIndex = { schema: "lockstep.org-store-index/v1", recordedWith: "x", recordedAt: "x", entries: [entryOf("a"), entryOf("b", { exit: null })] };
    const crashed = { ...replay("a", undefined), result: result({ exit: 134 }) };
    expect(scoreCrashes(index, [replay("a", report("a", [])), crashed]).value).toBe(2);
  });

  it("install needs both the tarball and the image to print the version the tag names", () => {
    const dir = scratch("org-truth-smoke-");
    const repo = smokeRepo(dir);
    const path = join(dir, "smoke.json");
    expect(() => scoreInstall(undefined, repo.root)).toThrow(CannotScore);
    writeFileSync(path, JSON.stringify({ schema: "lockstep.release-smoke/v1", tag: "v0.3.0-rc.0", commit: repo.head, expected: "0.3.0-rc.0", tarball: { exit: 0, version: "0.3.0-rc.0" }, image: { exit: 0, version: "0.3.0-rc.0" } }));
    expect(scoreInstall(path, repo.root).value).toBe(2);
    writeFileSync(path, JSON.stringify({ schema: "lockstep.release-smoke/v1", tag: "v0.3.0-rc.0", commit: repo.head, expected: "0.3.0-rc.0", tarball: { exit: 0, version: "0.3.0-rc.0" }, image: { exit: 125, version: null } }));
    expect(scoreInstall(path, repo.root).value).toBe(1);
  });

  // Review of 2026-11-25: G2-13 was met from a record in /tmp written before the last commits, with no commit in it.
  it("install refuses a record that names no commit, or a commit whose release files changed since", () => {
    const dir = scratch("org-truth-smoke-stale-");
    const repo = smokeRepo(dir);
    const path = join(dir, "smoke.json");
    const record = (commit: unknown) => JSON.stringify({ schema: "lockstep.release-smoke/v1", tag: "v0.3.0", ...(commit !== undefined ? { commit } : {}), expected: "0.3.0", tarball: { exit: 0, version: "0.3.0" }, image: { exit: 0, version: "0.3.0" } });
    writeFileSync(path, record(undefined));
    expect(() => scoreInstall(path, repo.root)).toThrow(/names no source commit/);
    writeFileSync(path, record("0".repeat(40)));
    expect(() => scoreInstall(path, repo.root)).toThrow(/is not in/);
    const first = repo.head;
    repo.commit({ "src/x.ts": "export {};\n" });
    writeFileSync(path, record(first));
    expect(scoreInstall(path, repo.root).value).toBe(2);
    repo.commit({ "release/smoke.sh": "#!/bin/sh\necho changed\n" });
    expect(() => scoreInstall(path, repo.root)).toThrow(/changed between/);
    expect(smokeStale(repo.head, repo.root)).toBeUndefined();
  });

});

/** A git repository with release/ and package.json, for the smoke record's commit check. */
function smokeRepo(dir: string): { root: string; head: string; commit(files: Record<string, string>): void } {
  const root = join(dir, "repo");
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]): string => execFileSync("git", ["-C", root, ...args], { env, encoding: "utf8" }).trim();
  mkdirSync(root, { recursive: true });
  git("init", "-q", "-b", "main");
  const out = {
    root,
    head: "",
    commit(files: Record<string, string>): void {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(root, path, ".."), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      git("add", "-A");
      git("commit", "-q", "-m", "x");
      out.head = git("rev-parse", "HEAD");
    },
  };
  out.commit({ "package.json": "{}\n", "release/smoke.sh": "#!/bin/sh\n" });
  return out;
}

describe("replays and the fact sample", () => {
  it("a replay drops the recording's own flags and keeps --also", () => {
    expect(replayArgs("/store", entryOf("postmark", { file: "postmark.also.json.gz", args: ["--also", "ActiveCampaign", "--record", "x.json.gz", "--json", "--out", "o"] }))).toEqual(["postmark", "--also", "ActiveCampaign", "--offline", "--store", "/store/postmark.also.json.gz", "--json"]);
  });

  it("the same seed gives the same sample, with the seed and the strata written in", () => {
    const replays = cleanReplays();
    replays[0]!.doc!.facts = Array.from({ length: 30 }, (_, at) => fact(at % 2 ? "release-lag" : "api-version-lag", `lsf_${at}`, { registryLink: `https://example.test/${at}` }));
    replays[1]!.doc!.facts = Array.from({ length: 10 }, (_, at) => fact("release-lag", `lsf_g${at}`, {}));
    const index: OrgStoreIndex = { schema: "lockstep.org-store-index/v1", recordedWith: "x", recordedAt: "2026-11-22", entries: replays.map((row) => row.entry) };
    const one = sampleShownFacts(replays, index, "abc", "7", 12);
    expect(one.seed).toBe("7");
    expect(one.population).toBe(40);
    expect(one.facts).toHaveLength(12);
    expect(one.strata.map((stratum) => stratum.key)).toEqual(["api-version-lag/buyer", "release-lag/buyer", "release-lag/well-known"]);
    expect(sampleShownFacts(replays, index, "abc", "7", 12)).toEqual(one);
    expect(sampleShownFacts(replays, index, "abc", "8", 12).facts.map((row) => row.id)).not.toEqual(one.facts.map((row) => row.id));
  });
});
