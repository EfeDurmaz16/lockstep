// bench truth's reader adapter (bench/truth/tools/read.ts) on recorded `lockstep read --claims --json`
// documents. Both were recorded from small local inputs, never from a held-out source:
//   WIDGETS: `node dist/src/cli.js read widgets-ts --spec widgets.yaml --claims --json` on the build
//     of fd6c8ecc (exit 1). widgets-ts is one TypeScript class written for this test (below), and
//     widgets.yaml declares GET /widgets, GET /widgets/{id}, PUT /widgets/{id}/settings and GET /gadgets.
//     The SDK sends POST for the settings route (verb-drift), never sends /gadgets (missing-in-sdk at
//     absence-proof) and sends GET /ping, which the spec omits (sdk-only).
//   NOT_JUDGED: the same command on test/fixtures/read/claims/sub-client-py against charges.yaml (exit 2).
// The model is trimmed to its label and kind, the claims to their kinds, the evidence paths to file
// names and the not-judged evidence to two rows; the findings are otherwise as printed, and their
// fingerprints are the kernel's (a trimmed field is never part of a fingerprint).
//
//   const BASE = "https://api.widgets.test";
//   export class Widgets {
//     list() { return fetch(`${BASE}/widgets`, { method: "GET" }); }
//     get(id: string) { return fetch(`${BASE}/widgets/${id}`, { method: "GET" }); }
//     update(id: string, body: unknown) { return fetch(`${BASE}/widgets/${id}/settings`, { method: "POST", body: JSON.stringify(body) }); }
//     ping() { return fetch(`${BASE}/ping`, { method: "GET" }); }
//   }
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fingerprint, makeFinding } from "../../src/findings/index.js";
import type { BenchEnv } from "../core/types.js";
import { repoRoot } from "../core/paths.js";
import { exportPrecision } from "../truth/export.js";
import { scoreTool } from "../truth/score.js";
import { checkedFindings, pinOf, READ_FACT_KINDS, READ_KIND_CLASSES, readFindings, readLive, ReadReportError, type CheckedRow } from "../truth/tools/read.js";
import type { LabelFile } from "../truth/types.js";

const WIDGETS = {
  "schema": "lockstep.read/v1",
  "model": {
    "label": "widgets-sdk",
    "kind": "sdk"
  },
  "claims": {
    "judged": true,
    "claims": [
      {
        "kind": "sends",
        "operationKey": "GET /widgets"
      },
      {
        "kind": "sends",
        "operationKey": "GET /widgets/{id}"
      },
      {
        "kind": "absent",
        "operationKey": "GET /gadgets"
      },
      {
        "kind": "verbDiffers",
        "operationKey": "PUT /widgets/{id}/settings"
      },
      {
        "kind": "undocumented"
      }
    ]
  },
  "findings": [
    {
      "tool": "routes",
      "subject": "sdk:widgets-sdk",
      "code": "LS-ROUTES-MISSING-IN-SDK",
      "kind": "missing-in-sdk",
      "claim": "widgets-sdk sends no request for GET /gadgets: nothing in the gadgets region was read or left unread, and no string in 1 file names these segments.",
      "blame": "sdk",
      "operationKey": "GET /gadgets",
      "evidence": [
        {
          "class": "absence-proof",
          "source": "sdk:widgets-sdk",
          "excerpt": "nothing in the gadgets region was read or left unread; no literal in 1 file names gadgets; graph share 1"
        },
        {
          "class": "absence-proof",
          "source": "spec",
          "file": "widgets.yaml",
          "anchor": "listGadgets",
          "excerpt": "GET /gadgets (listGadgets)"
        }
      ],
      "severity": "high",
      "confidence": "high",
      "evidenceClass": "absence-proof",
      "fingerprint": "lsf_beb09ab34826499f"
    },
    {
      "tool": "routes",
      "subject": "sdk:widgets-sdk",
      "code": "LS-ROUTES-VERB-DRIFT",
      "kind": "verb-drift",
      "claim": "widgets-sdk sends POST /widgets/{id}/settings where the spec declares PUT (PUT /widgets/{id}/settings).",
      "blame": "sdk",
      "operationKey": "PUT /widgets/{id}/settings",
      "evidence": [
        {
          "class": "static-resolved",
          "source": "sdk:widgets-sdk",
          "file": "src/index.ts",
          "line": 11,
          "anchor": "Widgets.update",
          "excerpt": "return fetch(`${BASE}/widgets/${id}/settings`, { method: \"POST\", body: JSON.stringify(body) });"
        },
        {
          "class": "static-resolved",
          "source": "spec",
          "file": "widgets.yaml",
          "anchor": "updateWidgetSettings",
          "excerpt": "PUT /widgets/{id}/settings (updateWidgetSettings)"
        }
      ],
      "severity": "high",
      "confidence": "high",
      "anchors": [
        "verb:POST"
      ],
      "evidenceClass": "static-resolved",
      "fingerprint": "lsf_bce5eb664c0dbaa2"
    },
    {
      "tool": "routes",
      "subject": "sdk:widgets-sdk",
      "code": "LS-ROUTES-SDK-ONLY",
      "kind": "sdk-only",
      "claim": "widgets-sdk sends GET /ping, which the spec does not declare.",
      "blame": "spec",
      "operationKey": "GET /ping",
      "evidence": [
        {
          "class": "static-resolved",
          "source": "sdk:widgets-sdk",
          "file": "src/index.ts",
          "line": 14,
          "anchor": "Widgets.ping",
          "excerpt": "return fetch(`${BASE}/ping`, { method: \"GET\" });"
        },
        {
          "class": "static-resolved",
          "source": "spec",
          "excerpt": "no operation of the spec matches GET /ping"
        }
      ],
      "severity": "low",
      "confidence": "high",
      "evidenceClass": "static-resolved",
      "fingerprint": "lsf_8ace35f83f0600de"
    }
  ]
};

const NOT_JUDGED = {
  "schema": "lockstep.read/v1",
  "model": {
    "label": "sub-client-py",
    "kind": "sdk",
    "abstain": {
      "code": "call-style-unread"
    }
  },
  "claims": {
    "judged": false,
    "claims": []
  },
  "findings": [
    {
      "tool": "routes",
      "subject": "sdk:sub-client-py",
      "code": "LS-ROUTES-NOT-JUDGED",
      "kind": "not-judged",
      "claim": "sub-client-py is not judged: 2 of 7 sites read, under the 0.8 bar; most unread calls go through _session.request (5) (call-style-unread).",
      "blame": "input",
      "evidence": [
        {
          "class": "inferred",
          "source": "sdk:sub-client-py",
          "file": "notes_sub/_table.py",
          "line": 14,
          "excerpt": "2 of 7 sites read, under the 0.8 bar; most unread calls go through _session.request (5)"
        },
        {
          "class": "inferred",
          "source": "sdk:sub-client-py",
          "file": "notes_sub/_table.py",
          "line": 18,
          "excerpt": "2 of 7 sites read, under the 0.8 bar; most unread calls go through _session.request (5)"
        }
      ],
      "severity": "info",
      "confidence": "certain",
      "anchors": [
        "reason:call-style-unread"
      ],
      "evidenceClass": "inferred",
      "fingerprint": "lsf_f9dc0f5d19a58382"
    }
  ]
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe("readFindings", () => {
  it("keeps every finding of a judged read with its kind, evidence class and the kernel's fingerprint", () => {
    const findings = readFindings(WIDGETS);
    expect(findings.map((finding) => `${finding.kind} ${finding.evidenceClass} ${finding.operationKey}`)).toEqual([
      "missing-in-sdk absence-proof GET /gadgets",
      "verb-drift static-resolved PUT /widgets/{id}/settings",
      "sdk-only static-resolved GET /ping",
    ]);
    for (const finding of findings) {
      expect(finding.tool).toBe("routes");
      expect(finding.fingerprint).toBe(fingerprint(finding));
    }
    expect(findings.map((finding) => finding.fingerprint)).toEqual(WIDGETS.findings.map((finding) => finding.fingerprint));
    expect(findings[1]).toMatchObject({ code: "LS-ROUTES-VERB-DRIFT", blame: "sdk", subject: "sdk:widgets-sdk", anchors: ["verb:POST"], severity: "high" });
  });

  it("reads the one not-judged finding of a source the reader abstains on, as a fact row", () => {
    const findings = readFindings(NOT_JUDGED);
    expect(findings.map((finding) => [finding.kind, finding.evidenceClass, finding.blame])).toEqual([["not-judged", "inferred", "input"]]);
    expect(READ_FACT_KINDS).toEqual(["not-judged"]);
  });

  it("gives no finding for a read without --claims", () => {
    expect(readFindings({ schema: "lockstep.read/v1", model: { label: "x", kind: "sdk" } })).toEqual([]);
  });

  it("refuses a document of another schema, a moved fingerprint, a kind or class the reader never emits, and another tool", () => {
    expect(() => readFindings({ schema: "lockstep.fleet/v1", findings: [] })).toThrow(ReadReportError);
    expect(() => readFindings(undefined)).toThrow(/lockstep.read\/v1/);

    const moved = copy(WIDGETS);
    moved.findings[0]!.fingerprint = "lsf_0000000000000000";
    expect(() => readFindings(moved)).toThrow(/is not the kernel's/);

    const base = { tool: "routes" as const, subject: "sdk:widgets-sdk", blame: "sdk" as const, claim: "x", operationKey: "GET /gadgets", severity: "high" as const, confidence: "high" as const };
    const wrongClass = makeFinding({ ...base, code: "LS-ROUTES-MISSING-IN-SDK", kind: "missing-in-sdk", evidence: [{ class: "static-lexical", source: "sdk:widgets-sdk", excerpt: "x" }] });
    expect(() => readFindings({ ...WIDGETS, findings: [wrongClass] })).toThrow(/never carries evidence class static-lexical/);
    const unknownKind = makeFinding({ ...base, code: "LS-ROUTES-BODY-FIELD", kind: "body-field", evidence: [{ class: "static-resolved", source: "x", excerpt: "x" }] });
    expect(() => readFindings({ ...WIDGETS, findings: [unknownKind] })).toThrow(/not a reader kind/);
    const fleet = makeFinding({ ...base, tool: "fleet", code: "LS-FLEET-MISSING-IN-SDK", kind: "missing-in-sdk", evidence: [{ class: "absence-proof", source: "x", excerpt: "x" }] });
    expect(() => readFindings({ ...WIDGETS, findings: [fleet] })).toThrow(/tool fleet/);
    expect(() => readFindings({ ...WIDGETS, findings: [{ kind: "missing-in-sdk" }] })).toThrow(/not a kernel Finding/);
  });

  it("names the evidence classes findings.ts gives each kind: an absence is always absence-proof", () => {
    expect(READ_KIND_CLASSES["missing-in-sdk"]).toEqual(["absence-proof"]);
    expect(Object.keys(READ_KIND_CLASSES).sort()).toEqual(["missing-in-sdk", "not-judged", "param-drift", "path-drift", "prefix-drift", "sdk-only", "undocumented", "verb-drift"]);
  });
});

describe("scoring a read", () => {
  // One case judging the recorded widgets read by fingerprint, as wire/reader/claims-checked does.
  const [missing, verb, sdkOnly] = WIDGETS.findings.map((finding) => finding.fingerprint) as [string, string, string];
  const file: LabelFile = {
    schema: "bench.labels/v1",
    id: "wire/reader/test",
    level: "wire",
    tool: "routes",
    source: "test",
    cases: [
      {
        id: "widgets",
        input: { kind: "sdk", ref: "widgets-ts against widgets.yaml" },
        expect: [{ id: "widgets/gadgets", match: { fingerprint: missing }, class: "defect" }],
        judged: [
          { match: { fingerprint: missing }, class: "defect", kind: "missing-in-sdk", evidenceClass: "absence-proof" },
          { match: { fingerprint: verb }, class: "false", kind: "verb-drift", evidenceClass: "static-resolved" },
          { match: { fingerprint: sdkOnly }, class: "true-not-defect", kind: "sdk-only", evidenceClass: "static-resolved" },
        ],
        provenance: "recorded",
        labeledBy: "test",
        labeledAt: "2026-11-25",
      },
      { id: "sub-client", input: { kind: "sdk", ref: "sub-client-py" }, expect: [], judged: [], provenance: "recorded", labeledBy: "test", labeledAt: "2026-11-25" },
    ],
  };

  it("gives one cell per kind and evidence class, and keeps the unlabeled not-judged row out of every cell", () => {
    const score = scoreTool(file, new Map([["widgets", { findings: readFindings(WIDGETS) }], ["sub-client", { findings: readFindings(NOT_JUDGED) }]]));
    expect([score.found, score.expected, score.judgedShown, score.unjudged]).toEqual([1, 1, 3, 1]);
    expect(score.byKind.map((cell) => `${cell.kind} ${cell.evidenceClass} ${cell.n}/${cell.defect}/${cell.trueNotDefect}/${cell.false}`)).toEqual([
      "missing-in-sdk absence-proof 1/1/0/0",
      "sdk-only static-resolved 1/0/1/0",
      "verb-drift static-resolved 1/0/0/1",
    ]);
    const table = exportPrecision([score], "hash", "2026-11-25");
    expect(table.cells.find((cell) => cell.kind === "missing-in-sdk")).toMatchObject({ evidenceClass: "absence-proof", n: 1, defect: 1 });
    expect(table.cells.some((cell) => cell.kind === "not-judged")).toBe(false);
  });

  // export.ts excludes only adapt's FACT_KINDS today; READ_FACT_KINDS joins them through the
  // coreChangeRequest bench/truth/export.ts hunk of the S6 calibration stage.
  it.skip("keeps a labeled not-judged row out of precision.json (skipped: export.ts does not read READ_FACT_KINDS until the S6 core change lands)", () => {
    const labeled: LabelFile = { ...file, cases: [{ ...file.cases[1]!, judged: [{ match: { kind: "not-judged" }, class: "defect", kind: "not-judged", evidenceClass: "inferred" }] }] };
    const score = scoreTool(labeled, new Map([["sub-client", { findings: readFindings(NOT_JUDGED) }]]));
    expect(score.byKind.map((cell) => cell.kind)).toEqual(["not-judged"]);
    expect(exportPrecision([score], "hash", "2026-11-25").cells).toEqual([]);
  });
});

describe("checkedFindings: the recorded output of the hand-checked sample", () => {
  const rows: CheckedRow[] = WIDGETS.findings.map((finding, index) => ({ id: `row-${index}`, source: "widgets-sdk", kind: finding.kind, evidenceClass: finding.evidenceClass as CheckedRow["evidenceClass"], fingerprint: finding.fingerprint, operationKey: finding.operationKey }));

  it("rebuilds each sampled row as a shown finding with the row's kind, class and fingerprint", () => {
    const rebuilt = checkedFindings(rows);
    const read = readFindings(WIDGETS);
    expect(rebuilt.map((finding) => [finding.kind, finding.evidenceClass, finding.fingerprint, finding.operationKey, finding.code, finding.blame])).toEqual(
      read.map((finding) => [finding.kind, finding.evidenceClass, finding.fingerprint, finding.operationKey, finding.code, finding.blame]),
    );
  });

  it("refuses a row the reader could not have shown", () => {
    expect(() => checkedFindings([{ ...rows[0]!, evidenceClass: "static-lexical" }])).toThrow(/not a reader finding/);
    expect(() => checkedFindings([{ ...rows[0]!, fingerprint: "abc" }])).toThrow(/not a kernel fingerprint/);
  });
});

describe("live: which pinned source and spec a case reads", () => {
  const lock = {
    orgs: [
      { org: "acme", sources: [{ label: "acme-go", repo: "acme/acme-go", sha: "a".repeat(40) }] },
      { org: "beta", sources: [{ label: "sdk", repo: "beta/sdk-a", sha: "b".repeat(40) }, { label: "sdk2", repo: "beta/sdk-b", sha: "c".repeat(40) }] },
      { org: "gamma", sources: [{ label: "sdk", repo: "gamma/sdk", sha: "d".repeat(40) }] },
    ],
  };

  it("takes owner/repo@sha as written, else one fleets.lock.json source by repo, label or org/label", () => {
    expect(pinOf(`x/y@${"e".repeat(40)}`, lock)).toEqual({ repo: "x/y", sha: "e".repeat(40) });
    expect(pinOf("acme/acme-go", lock)).toEqual({ repo: "acme/acme-go", sha: "a".repeat(40) });
    expect(pinOf("acme-go", lock)).toEqual({ repo: "acme/acme-go", sha: "a".repeat(40) });
    expect(pinOf("gamma/sdk", lock)).toEqual({ repo: "gamma/sdk", sha: "d".repeat(40) });
    expect(pinOf("sdk", lock)).toEqual({ missing: "sdk names 2 pinned sources in fleets.lock.json" });
    expect(pinOf("nobody/none", lock)).toEqual({ missing: "nobody/none is not pinned in fleets.lock.json" });
  });

  it("keeps no findings for a case whose source or spec it cannot have, and never runs the CLI for it", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "truth-read-"));
    dirs.push(cacheDir);
    const env: BenchEnv = { repoRoot: repoRoot(), cacheDir, lockstepCli: join(cacheDir, "no-cli.js"), commit: "test", dirty: false, jobs: 1 };
    const out = await readLive(env, [
      { id: "unpinned", source: "nobody/none", spec: "examples/harbor/openapi.yaml" },
      { id: "no-spec", source: `x/y@${"e".repeat(40)}`, spec: "no-such-spec-id" },
    ]);
    expect(out.get("unpinned")).toEqual({ note: "nobody/none is not pinned in fleets.lock.json" });
    expect(out.get("no-spec")?.findings).toBeUndefined();
    expect(out.get("no-spec")?.note).toMatch(/no-such-spec-id/);
  });
});
