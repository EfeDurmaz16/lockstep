// Builds the ChangeSet fixtures under test/fixtures/change/changeset/ from the recorded oasdiff rows.
// Decisions, api, kit and verdict are computed with src/change/decide.ts (from dist: run pnpm build first),
// then reviewed by hand. Run: node test/fixtures/change/changeset/build.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
const HERE = new URL(".", import.meta.url).pathname;
const B = process.env.LOCKSTEP_DIST_SRC ?? join(HERE, "../../../../dist/src");
const { makeFinding } = await import(`${B}/findings/fingerprint.js`);
const { contentDigest } = await import(`${B}/source/document.js`);
const { decidePackage, decideApi, decideKit, verdictOf } = await import(`${B}/change/decide.js`);
const { causeSentence, surfaceSentence } = await import(`${B}/change/render/sentences.js`);
const { DEFAULT_POLICY } = await import(`${B}/change/model.js`);

const ROOT = join(HERE, "..");
const OUT = join(ROOT, "changeset");
mkdirSync(OUT, { recursive: true });
const recorded = (id) => JSON.parse(readFileSync(join(ROOT, "oasdiff/recorded", `${id}.oasdiff.json`), "utf8"));
const specText = (name) => readFileSync(join(ROOT, "oasdiff/specs", name), "utf8");
const graphDigest = (label) => `sha256:${createHash("sha256").update(`graph ${label}`).digest("hex")}`;
const side = (file) => ({ label: `specs/${file}`, digest: contentDigest(specText(file)), graph: graphDigest(file) });

const LEVEL = { 3: "error", 2: "warning", 1: "info" };
const SEVERITY = { error: "high", warning: "medium", info: "info" };
// design-pr8 3.4 SEVERITY_DEVIATIONS (a): a response enum or union that widens is medium.
const WIDENING_RESPONSE = new Set(["response-property-enum-value-added", "response-property-one-of-added"]);

function argsOf(text) {
  return [...text.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
}
function directionOf(rule) {
  return rule.includes("request") ? "request" : rule.includes("response") ? "response" : "none";
}
function lineOf(file, needle) {
  const lines = specText(file).split("\n");
  const at = lines.findIndex((line) => line.includes(needle));
  return at < 0 ? undefined : at + 1;
}

/**
 * spec: one of { single, rule, owner?, needle?, deviation? }. Rows of that single with that rule become one cause.
 */
function buildWire(specs, headFile, baseFile) {
  const wire = [];
  const causes = [];
  for (const spec of specs) {
    const rows = spec.rows ?? recorded(spec.single).filter((row) => row.id === spec.rule);
    if (!rows.length) throw new Error(`no rows for ${spec.single} ${spec.rule}`);
    const indexes = [];
    for (const row of rows) {
      const level = typeof row.level === "number" ? LEVEL[row.level] : row.level;
      const removedSide = /removed|deleted|decreased/.test(row.id);
      const file = removedSide ? baseFile : headFile;
      const line = spec.needle ? lineOf(file, spec.needle) : undefined;
      // A removal's headLine: the head line of an enclosing node the head still holds. The fixture takes the
      // operation's path key (the real builder walks the pointer up, src/change/changeset.ts nearestHeadLine).
      const headLine = removedSide && line ? lineOf(headFile, `${row.path}:`) : undefined;
      indexes.push(wire.length);
      wire.push({
        rule: row.id,
        level,
        direction: directionOf(row.id),
        effect: spec.effect ?? "unknown",
        operationKey: `${row.operation} ${row.path}`,
        ...(row.operationId ? { operationId: { before: row.operationId, after: row.operationId } } : {}),
        location: spec.location ?? { in: "operation" },
        args: argsOf(row.text),
        argsRecovered: true,
        text: row.text,
        ...(spec.owner ? { owner: spec.owner } : {}),
        ...(line ? { at: { side: removedSide ? "base" : "head", pointer: spec.pointer ?? "", file: "openapi.yaml", line, ...(headLine ? { headLine } : {}) } } : {}),
        fingerprint: createHash("sha256").update(`${row.id} ${row.operation} ${row.path} ${row.text}`).digest("hex").slice(0, 12),
        source: spec.source ?? "oasdiff",
      });
    }
    const first = wire[indexes[0]];
    let severity = SEVERITY[first.level];
    if (WIDENING_RESPONSE.has(first.rule)) severity = "medium";
    const ownerPath = spec.owner?.path ?? [];
    const args = first.args.filter((arg) => !arg.includes("/"));
    const id = `wc_${createHash("sha256").update(JSON.stringify([first.rule, spec.owner?.type ?? "", ownerPath, args, ...(spec.owner || args.length ? [] : indexes.map((i) => wire[i].operationKey))])).digest("hex").slice(0, 12)}`;
    const operations = [...new Set(indexes.map((i) => wire[i].operationKey))].sort();
    const cause = { id, rule: first.rule, level: first.level, direction: first.direction, severity, ...(spec.owner ? { owner: spec.owner } : {}), args, rows: indexes, operations, finding: "" };
    const claim = causeSentence(cause, wire);
    const finding = makeFinding({
      code: "LS-CHANGE-WIRE",
      tool: "diff",
      kind: first.rule,
      claim,
      blame: "spec",
      subject: "spec",
      ...(operations.length === 1 ? { operationKey: operations[0] } : {}),
      evidence: indexes.slice(0, 5).map((i) => ({ class: "declared", source: "spec", file: "openapi.yaml", ...(wire[i].at?.line ? { line: wire[i].at.line } : {}) })),
      severity,
      confidence: first.source === "oasdiff" ? "certain" : "high",
      anchors: [spec.owner?.type, ownerPath.join("."), ...args].filter((a) => a),
    });
    cause.finding = finding.fingerprint;
    if (spec.label) cause.label = spec.label;
    causes.push({ cause, finding });
  }
  return { wire, causes };
}

function pkg(target, name, version) {
  return { key: `${target}:${name}`, target, name, version };
}

function assemble({ name, base, head, engine, specs, packages, files, surface = {}, approvals = {}, snapshots = {}, proposed, notes = [], policy = DEFAULT_POLICY, labels }) {
  const { wire, causes: built } = buildWire(specs, head.file, base.file);
  for (const { cause } of built) {
    const how = approvals[cause.label];
    if (how) cause.approval = how;
  }
  const causeList = built.map(({ cause }) => {
    const { label, ...rest } = cause;
    return rest;
  });
  const labelMap = Object.fromEntries(built.filter(({ cause }) => cause.label).map(({ cause }) => [cause.label, cause.id]));
  const surfaceOut = {};
  const findings = built.map(({ finding }) => finding);
  for (const [key, changes] of Object.entries(surface)) {
    surfaceOut[key] = changes.map((change) => {
      const causesFor = (change.causeLabels ?? []).map((label) => labelMap[label]);
      const { causeLabels, ...rest } = change;
      const draft = { ...rest, causes: causesFor, finding: "" };
      const finding = makeFinding({
        code: "LS-CHANGE-SURFACE",
        tool: "diff",
        kind: change.rule,
        claim: surfaceSentence(draft),
        blame: causesFor.length ? "spec" : "lockstep",
        subject: `sdk:${key.split(":")[0]}`,
        ...(change.operation ? { operationKey: change.operation } : {}),
        evidence: [{ class: change.evidence === "witness-confirmed" ? "compiled" : change.evidence === "model" ? "declared" : "inferred", source: `kit:${key.split(":")[0]}` }],
        severity: change.compat === "breaking" ? "high" : change.compat === "behavioral" ? "medium" : "info",
        confidence: change.evidence === "witness-confirmed" ? "certain" : "high",
        anchors: [change.symbol, change.change],
      });
      draft.finding = finding.fingerprint;
      findings.push(finding);
      return draft;
    });
  }
  const silent = {};
  const unexplained = {};
  const decisions = {};
  for (const [key, spec] of Object.entries(packages)) {
    const changes = surfaceOut[key] ?? [];
    silent[key] = spec.silentLabels ? spec.silentLabels.map((l) => labelMap[l]) : [];
    unexplained[key] = changes.filter((c) => !c.causes.length).map((c) => c.finding);
    decisions[key] = decidePackage(spec.ref, changes, silent[key], files[key] ?? [], causeList, policy, spec.facts ?? {});
  }
  const api = decideApi(causeList, Object.values(decisions), snapshots);
  const kit = decideKit(Object.values(decisions), base.kitVersion, proposed, policy);
  const partial = { causes: causeList, surface: surfaceOut, decisions, files, api, kit, engine };
  const verdict = verdictOf(partial, policy);
  const set = {
    format: "lockstep.changeset/1",
    base: side(base.file),
    head: { ...side(head.file), ...(head.commit ? { commit: head.commit } : {}) },
    engine,
    wire,
    causes: causeList,
    surface: surfaceOut,
    decisions,
    silentWire: silent,
    unexplained,
    files,
    snapshots: {},
    witness: {},
    api,
    kit,
    verdict,
    findings,
    notes,
  };
  writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify(set, null, 2)}\n`);
  if (labels) writeFileSync(join(OUT, `${name}.labels.json`), `${JSON.stringify(Object.fromEntries(Object.entries(labels).map(([k, v]) => [k, { cause: labelMap[k], ...v }])), null, 2)}\n`);
  return set;
}

const OASDIFF = { name: "oasdiff", version: "1.38.0", sha256: "0".repeat(64), from: "cache", table: "1.38.0" };
const W = { type: "c:Widget", path: [] };
const NW = (p) => ({ type: "c:NewWidget", path: [p] });
const WP = (p) => ({ type: "c:Widget", path: [p] });
const SDKS = (v) => ({
  [`ts:@acme/sdk`]: { ref: pkg("ts", "@acme/sdk", v), facts: { surfaceLedger: "missing" } },
  [`python:acme`]: { ref: pkg("python", "acme", v), facts: { surfaceLedger: "missing" } },
  [`go:github.com/acme/acme-go`]: { ref: pkg("go", "github.com/acme/acme-go", v), facts: { surfaceLedger: "missing" } },
});
const delta = (path, status = "changed", added = 3, removed = 1) => ({ path, status, added, removed });

/* ---------------- Acme combined pair: the 23 changes the old diff listed. ---------------- */
const acmeSpecs = [
  { label: "C28", single: "T04", rule: "api-path-removed-without-deprecation", needle: "/v1/reports" },
  { label: "C28b", single: "T04", rule: "endpoint-added", needle: "/v1/analytics/reports" },
  { label: "C29", source: "native", rows: [{ id: "lockstep/path-parameter-renamed", level: "info", operation: "GET", path: "/v1/users/{id}", operationId: "getUser", text: "renamed the `path` request parameter `user_id` to `id`" }], location: { in: "param", where: "path", name: "id" }, needle: "/v1/users/{id}" },
  { label: "C27", single: "T01", rule: "api-path-removed-without-deprecation", needle: "/v1/legacy/export" },
  { label: "C19", single: "T12", rule: "request-property-enum-value-removed", owner: NW("color"), location: { in: "body", path: ["color"] } },
  { label: "C24", single: "T10", rule: "new-required-request-property", owner: NW("owner_id"), location: { in: "body", path: ["owner_id"] }, needle: "owner_id:" },
  { label: "C21", single: "T11", rule: "request-property-removed", owner: NW("size"), location: { in: "body", path: ["size"] }, needle: "size:" },
  { label: "C22", single: "T34", rule: "request-property-type-changed", owner: NW("tags"), location: { in: "body", path: ["tags", "items"] }, needle: "        tags:" },
  { label: "C08", single: "T38", rule: "response-property-became-required", owner: WP("color"), location: { in: "response", status: "200", path: ["color"] } },
  { label: "C01", single: "T16", rule: "response-property-became-nullable", owner: WP("description"), location: { in: "response", status: "200", path: ["description"] } },
  { label: "C05", single: "T14a", rule: "response-optional-property-removed", owner: WP("legacy_code"), location: { in: "response", status: "200", path: ["legacy_code"] }, needle: "legacy_code" },
  { label: "C02", single: "T15", rule: "response-property-type-changed", owner: WP("price"), location: { in: "response", status: "200", path: ["price"] }, needle: "price:" },
  { label: "C03", single: "T21", rule: "response-property-enum-value-removed", owner: WP("state"), location: { in: "response", status: "200", path: ["state"] } },
  { label: "C09", single: "T35", rule: "response-optional-property-removed", owner: { type: "c:WidgetPage", path: ["next_cursor"] }, location: { in: "response", status: "200", path: ["next_cursor"] }, needle: "next_cursor" },
  { label: "C41", single: "T20", rule: "response-success-status-removed", location: { in: "response", status: "201", path: [] } },
  { label: "C41b", single: "T20", rule: "response-success-status-added", location: { in: "response", status: "200", path: [] } },
  { label: "C74", single: "T28", rule: "endpoint-deprecated" },
  { label: "C56", single: "T30", rule: "response-non-success-status-removed", location: { in: "response", status: "404", path: [] } },
  { label: "C23", single: "T37", rule: "request-property-became-optional", owner: NW("name"), location: { in: "body", path: ["name"] } },
  { label: "C07", single: "T19", rule: "response-property-became-optional", owner: WP("created_at"), location: { in: "response", status: "200", path: ["created_at"] } },
  { label: "C75", single: "T02", rule: "endpoint-added", needle: "/v1/teams" },
  { label: "C20", single: "T13", rule: "request-property-enum-value-added", owner: NW("color"), location: { in: "body", path: ["color"] } },
  { label: "C04", single: "T17", rule: "response-property-enum-value-added", owner: WP("state"), location: { in: "response", status: "200", path: ["state"] } },
  { label: "C06", single: "T18", rule: "response-optional-property-added", owner: WP("updated_at"), location: { in: "response", status: "200", path: ["updated_at"] }, needle: "updated_at" },
  { label: "C10", single: "T35", rule: "response-optional-property-added", owner: { type: "c:WidgetPage", path: ["next_page_token"] }, location: { in: "response", status: "200", path: ["next_page_token"] }, needle: "next_page_token" },
];
// The side of the wire each of the 23 changes is on (regrade/change-impact.md 4.5 names the 5 the old writer got wrong).
const acmeSides = {
  C28: "operation", C29: "request", C27: "operation", C19: "request", C24: "request", C21: "request", C22: "request",
  C08: "response", C01: "response", C05: "response", C02: "response", C03: "response", C09: "response",
  C41: "response", C74: "operation", C56: "response", C23: "request", C07: "response", C75: "operation",
  C20: "request", C04: "response", C06: "response", C10: "response",
};
const acmeFiles = {
  "ts:@acme/sdk": [delta("sdk/resources/widgets.ts", "changed", 40, 22), delta("sdk/types.ts", "changed", 18, 9), delta("sdk/resources/teams.ts", "added", 30, 0)],
  "python:acme": [delta("python/acme/resources/widgets.py", "changed", 35, 20), delta("python/acme/types.py", "changed", 12, 8)],
  "go:github.com/acme/acme-go": [delta("go/widgets.go", "changed", 28, 17), delta("go/types.go", "changed", 15, 6)],
  docs: [delta("docs/reference.md", "changed", 50, 31)],
  release: [],
};
assemble({
  name: "acme",
  base: { file: "acme-v1.yaml", kitVersion: "1.4.2" },
  head: { file: "acme-v2.yaml", commit: "6f9db3e4c2a1b0d9e8f7a6b5c4d3e2f1a0b9c8d7" },
  engine: OASDIFF,
  specs: acmeSpecs,
  packages: SDKS("1.4.2"),
  files: acmeFiles,
  labels: Object.fromEntries(Object.entries(acmeSides).map(([k, v]) => [k, { side: v }])),
});

/* ---------------- No change. ---------------- */
assemble({
  name: "no-change",
  base: { file: "acme-v1.yaml", kitVersion: "1.4.2" },
  head: { file: "acme-v1.yaml" },
  engine: OASDIFF,
  specs: [],
  packages: SDKS("1.4.2"),
  files: { "ts:@acme/sdk": [], "python:acme": [], "go:github.com/acme/acme-go": [], docs: [], release: [] },
});

/* ---------------- Docs only: no wire or signature change, generated text moves. ---------------- */
assemble({
  name: "docs-only",
  base: { file: "acme-v1.yaml", kitVersion: "1.4.2" },
  head: { file: "T33.yaml" },
  engine: OASDIFF,
  specs: [],
  packages: SDKS("1.4.2"),
  files: { "ts:@acme/sdk": [delta("sdk/resources/widgets.ts", "changed", 1, 1)], "python:acme": [], "go:github.com/acme/acme-go": [], docs: [delta("docs/reference.md", "changed", 2, 2)], release: [] },
  notes: ["Built by hand: a description edit, so the engine reports nothing while two generated files move."],
});

/* ---------------- Reduced coverage: the native engine, one additive change. ---------------- */
assemble({
  name: "reduced",
  base: { file: "acme-v1.yaml", kitVersion: "1.4.2" },
  head: { file: "T18.yaml" },
  engine: { name: "native", why: "no-binary", coverage: "reduced", detail: "oasdiff 1.38.0 is not in the cache and --offline was passed" },
  specs: [{ label: "T18", single: "T18", rule: "response-optional-property-added", owner: WP("updated_at"), location: { in: "response", status: "200", path: ["updated_at"] }, source: "native", needle: "updated_at" }],
  packages: SDKS("1.4.2"),
  files: { "ts:@acme/sdk": [delta("sdk/types.ts", "changed", 2, 0)], "python:acme": [delta("python/acme/types.py", "changed", 2, 0)], "go:github.com/acme/acme-go": [delta("go/types.go", "changed", 2, 0)], docs: [], release: [] },
});

/* ---------------- Pre-1.0: a required query parameter, approved by label; the CLI ledger proves the flag. ---------------- */
const cliRef = pkg("cli", "acme", "0.3.1");
assemble({
  name: "pre-one",
  base: { file: "acme-v1.yaml", kitVersion: "0.3.1" },
  head: { file: "T05.yaml" },
  engine: OASDIFF,
  specs: [{ label: "T05", single: "T05", rule: "new-required-request-parameter", location: { in: "param", where: "query", name: "region" }, needle: "name: region" }],
  approvals: { T05: { by: "label", reason: "the pull request carries the label lockstep:breaking-ok" } },
  packages: { ...SDKS("0.3.1"), "cli:acme": { ref: cliRef, facts: { surfaceLedger: "built" } } },
  surface: {
    "cli:acme": [{
      package: "cli:acme",
      symbol: "cli:widgets list --region",
      symbolKind: "flag",
      change: "added",
      variance: "in",
      rule: "cli.flag.added-required",
      requires: "major",
      compat: "breaking",
      evidence: "model",
      after: { id: "cli:widgets list --region", name: "--region", kind: "flag", parent: "cli:widgets list", param: { kind: "flag", required: true }, variance: "in", origin: [{ operation: "GET /v1/widgets", field: "query:region" }] },
      operation: "GET /v1/widgets",
      causeLabels: ["T05"],
      sentence: "CLI: widgets list now requires --region.",
    }],
  },
  files: { "ts:@acme/sdk": [delta("sdk/resources/widgets.ts", "changed", 6, 2)], "python:acme": [delta("python/acme/resources/widgets.py", "changed", 5, 2)], "go:github.com/acme/acme-go": [delta("go/widgets.go", "changed", 4, 1)], "cli:acme": [delta("cli/commands/widgets.ts", "changed", 7, 1)], docs: [], release: [] },
});

/* ---------------- Go major without /v2: a removed request field, proven by a witness line. ---------------- */
const goRef = pkg("go", "github.com/acme/acme-go", "1.4.2");
assemble({
  name: "go-major",
  base: { file: "acme-v1.yaml", kitVersion: "1.4.2" },
  head: { file: "T11.yaml" },
  engine: OASDIFF,
  specs: [{ label: "T11", single: "T11", rule: "request-property-removed", owner: NW("size"), location: { in: "body", path: ["size"] }, needle: "size:" }],
  packages: { "go:github.com/acme/acme-go": { ref: goRef, facts: { goModule: "github.com/acme/acme-go", surfaceLedger: "built" } } },
  surface: {
    "go:github.com/acme/acme-go": [{
      package: "go:github.com/acme/acme-go",
      symbol: "go:NewWidget.Size",
      symbolKind: "field",
      change: "removed",
      variance: "in",
      rule: "go.field.removed",
      requires: "major",
      compat: "breaking",
      evidence: "witness-confirmed",
      before: { id: "go:NewWidget.Size", name: "NewWidget.Size", kind: "field", parent: "go:NewWidget", type: { t: "pointer", of: { t: "prim", name: "string" } }, variance: "in", origin: [{ type: "c:NewWidget", wire: "size" }] },
      operation: "POST /v1/widgets",
      causeLabels: ["T11"],
      witness: [{ id: "w_newwidget_size", line: 12, message: "unknown field Size in struct literal of type acme.NewWidget", code: "MissingLitField" }],
      sentence: "Go: NewWidget.Size was removed.",
      hint: "Stop setting Size; the API no longer reads it.",
    }],
  },
  files: { "go:github.com/acme/acme-go": [delta("go/types.go", "changed", 0, 3)], docs: [], release: [] },
});
writeFileSync(join(OUT, "go-major.witness.json"), `${JSON.stringify({
  base: [{ package: "go:github.com/acme/acme-go", target: "go", lines: [
    { id: "w_newwidget_name", symbols: ["go:NewWidget.Name"], line: 11, text: "_ = acme.NewWidget{Name: \"w\"}" },
    { id: "w_newwidget_size", symbols: ["go:NewWidget.Size"], line: 12, text: "_ = acme.NewWidget{Size: acme.String(\"large\")}" },
  ] }],
  head: [{ package: "go:github.com/acme/acme-go", target: "go", lines: [
    { id: "w_newwidget_name", symbols: ["go:NewWidget.Name"], line: 11, text: "_ = acme.NewWidget{Name: \"w\"}" },
  ] }],
}, null, 2)}\n`);
console.log("ok");
