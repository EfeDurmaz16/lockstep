// published-audit rows on audit and trust: PA-01 the zero-hand-input path on published SDKs, PA-02
// precision and PA-03 one finding per cause on the labeled runs, PA-08 read-only live audit, PA-09
// the audited version and latest, PA-10 trust keeps zero-coverage SDKs, PA-11 pagination not compared.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "../../../src/findings/index.js";
import { fromAuditJson } from "../../../src/findings/legacy/index.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { listFiles, repoRoot } from "../../core/paths.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { HARBOR_TOKEN, methodCounts, READ_METHODS } from "../check-engine/harbor-api.js";
import { canned, cannedTree, exitLine, labelsOf, parseJson, printed, memoScope, runOnce, SYSTEM } from "../check-engine/support.js";
import { auditFlow, reportFindings, severityOf, textOf } from "./support.js";

const TOOL = SYSTEM;

// ------------------------------------------------------------------------------------------------
// The published path: init on a real spec, adapt a pinned npm or PyPI release, propose, audit.
// ------------------------------------------------------------------------------------------------

interface PublishedRun {
  pkg: string;
  steps: EvidenceRef[];
  audit?: ToolResult;
  report?: unknown;
  editedConfig: boolean;
  stopped?: string;
}

const published = new Map<string, Promise<PublishedRun>>();

/** The SDKs the regrade audited: Resend on npm and on PyPI, against the Resend spec. */
export const PUBLISHED = ["npm:resend@6.38.1", "pypi:resend==2.51.0"];

export function publishedRun(ctx: RunContext, pkg: string, specId = "resend"): Promise<PublishedRun> {
  const key = `${memoScope(ctx)}\0${pkg}\0${specId}`;
  const hit = ctx.subject.kind === "tool" ? published.get(key) : undefined;
  if (hit) return hit;
  const started = (async (): Promise<PublishedRun> => {
    const run: PublishedRun = { pkg, steps: [], editedConfig: false };
    const dir = join(ctx.scratch, `published-${pkg.replace(/[^a-z0-9]+/gi, "_")}`);
    mkdirSync(join(dir, "spec"), { recursive: true });
    if (ctx.subject.kind !== "fixture") {
      try {
        cpSync(await ensureSpec(specId, ctx.cacheDir, repoRoot()), join(dir, "spec", "openapi.yaml"));
      } catch (error) {
        return { ...run, stopped: `the ${specId} spec is not available: ${error instanceof SpecNotPinned ? error.message : String(error)}` };
      }
    }
    const step = async (label: string, name: string, args: string[], env?: Record<string, string>) => {
      const result = await runOnce(ctx, name, args, { cwd: dir, timeoutMs: 600_000, ...(env ? { env } : {}) });
      run.steps.push(exitLine(label, result));
      return result;
    };
    await step("init", "init", []);
    const adapt = await step(`adapt ${pkg}`, "adapt", [pkg]);
    if (adapt.exit === 2) return { ...run, stopped: `adapt ${pkg} mapped nothing (exit 2)` };
    await step("propose", "propose", ["--out", "scenarios/proposed.yaml"]);
    const server = await ctx.server();
    server.reset();
    server.load({ name: "any 200", steps: [{ match: {}, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: {} } }] }] });
    run.audit = await step("audit --base-url <recording server>", "audit", ["--base-url", server.url], { LOCKSTEP_TOKEN: HARBOR_TOKEN });
    if (run.audit.exit === 2 && /no audit mode/i.test(printed(run.audit)) && existsSync(join(dir, "lockstep.yaml"))) {
      writeFileSync(join(dir, "lockstep.yaml"), `${readFileSync(join(dir, "lockstep.yaml"), "utf8").trimEnd()}\nmode: live\n`);
      run.editedConfig = true;
      run.audit = await step("audit, after adding mode: live", "audit", ["--base-url", server.url], { LOCKSTEP_TOKEN: HARBOR_TOKEN });
    }
    const report = ctx.subject.kind === "fixture" ? join(ctx.subject.root, "report.json") : listFiles(dir).find((file) => file.endsWith("report.json") && !file.startsWith(".lockstep"));
    const reportPath = report && (ctx.subject.kind === "fixture" ? report : join(dir, report));
    if (reportPath && existsSync(reportPath)) run.report = parseJson(readFileSync(reportPath, "utf8"));
    return run;
  })();
  if (ctx.subject.kind === "tool") published.set(key, started);
  return started;
}

export const pa01 = defineCriterion({
  id: "published-audit/PA-01",
  area: "published-audit",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    let edited = false;
    for (const pkg of PUBLISHED) {
      const run = await publishedRun(ctx, pkg);
      evidence.push(...run.steps);
      if (run.stopped) return ctx.unknown(`${pkg}: ${run.stopped}`, evidence);
      if (![0, 1].includes(run.audit?.exit ?? -1)) problems.push(`${pkg}: audit ends with exit ${run.audit?.exit}`);
      edited ||= run.editedConfig;
    }
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    if (edited) return ctx.partial("adapt and audit run to a verdict with the drafted adapters, but only after adding mode: live, which init does not write", evidence);
    return ctx.pass("adapt then audit on Resend npm and PyPI run to a verdict with no hand edit", evidence);
  },
  redFixtures: [
    {
      id: "adapter-cannot-run",
      describe: "audit with the drafted adapter crashes before any scenario (exit 134)",
      build: (fx) => cannedTree(fx, "tree", { "tool/init.json": canned(0), "tool/adapt.json": canned(0), "tool/propose.json": canned(0), "tool/audit.json": canned(134, "", "TypeError: Cannot read properties of undefined (reading 'baseUrl')\n") }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// PA-02, PA-03: the labeled audit runs (wire/published-audit/findings).
// ------------------------------------------------------------------------------------------------

interface AuditLabels {
  schema?: string;
  runs: Array<{ id: string; package: string; spec: string; findings: Array<{ fingerprint: string; class: "defect" | "true-not-defect" | "false"; rootCause: string }> }>;
}

function kernelFindings(ctx: RunContext, report: unknown): Finding[] {
  if (report === undefined) return [];
  const fake = { exit: 0, stdout: JSON.stringify(report), stderr: "", ms: 0, timedOut: false, json: () => report } as ToolResult;
  return ctx.tool.findings("audit", fake);
}

export const pa02 = defineCriterion({
  id: "published-audit/PA-02",
  area: "published-audit",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const labels = labelsOf<AuditLabels>(ctx, "wire/published-audit/findings");
    if (!labels) return ctx.unknown("the audit finding labels (wire/published-audit/findings) are not committed yet");
    let judged = 0;
    let defect = 0;
    let unlabeled = 0;
    const evidence: EvidenceRef[] = [];
    for (const row of labels.runs) {
      const run = await publishedRun(ctx, row.package, row.spec);
      if (run.stopped) return ctx.unknown(`${row.id}: ${run.stopped}`, run.steps);
      const classes = new Map(row.findings.map((finding) => [finding.fingerprint, finding.class]));
      const high = kernelFindings(ctx, run.report).filter((finding) => finding.severity === "high" || finding.severity === "critical");
      for (const finding of high) {
        const label = classes.get(finding.fingerprint);
        if (!label) unlabeled += 1;
        else {
          judged += 1;
          if (label === "defect") defect += 1;
        }
      }
      evidence.push({ kind: "result", summary: `${row.id}: ${high.length} high or critical findings shown` });
    }
    evidence.push({ kind: "label", summary: `${defect} of ${judged} judged high findings are defects; ${unlabeled} have no label` });
    if (judged < 30) return ctx.unknown(`only ${judged} high findings could be judged against labels (30 needed)`, evidence);
    const precision = defect / judged;
    if (precision >= 0.9) return ctx.pass(`precision on class defect ${precision.toFixed(2)} over ${judged} high findings`, evidence);
    return ctx.fail(`precision on class defect ${precision.toFixed(2)} over ${judged} high findings (at least 0.9)`, evidence);
  },
  redFixtures: [
    {
      id: "pagination-noise-at-high",
      describe: "30 high findings shown on Resend npm, 3 of them defects",
      build: (fx) => cannedTree(fx, "tree", auditLabelFixture(30, 3)),
    },
  ],
});

/** A canned audit run with n high findings; the labels name `defects` of them defect, one root cause each unless given. */
function auditLabelFixture(n: number, defects: number, rootCauses?: number): Record<string, string> {
  const findings = Array.from({ length: n }, (_, index) => ({ id: `F${index + 1}`, title: `finding ${index}`, severity: "high", class: "client", operationId: `op${index}`, cause: `generated surface did not produce walk evidence ${index}`, scenario: "s", step: `step ${index}` }));
  const report = { name: "Resend", mode: "live", findings };
  const prints = fromAuditJson(report).map((finding) => finding.fingerprint);
  const causes = rootCauses ?? n;
  return {
    "report.json": JSON.stringify(report),
    "tool/init.json": canned(0),
    "tool/adapt.json": canned(0),
    "tool/propose.json": canned(0),
    "tool/audit.json": canned(1),
    "labels/wire/published-audit/findings.json": JSON.stringify({
      runs: [{ id: "resend-npm", package: "npm:resend@6.38.1", spec: "resend", findings: prints.map((fingerprint, index) => ({ fingerprint, class: index < defects ? "defect" : "false", rootCause: `cause-${index % causes}` })) }],
    }),
  };
}

export const pa03 = defineCriterion({
  id: "published-audit/PA-03",
  area: "published-audit",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const labels = labelsOf<AuditLabels>(ctx, "wire/published-audit/findings");
    if (!labels) return ctx.unknown("the audit finding labels (wire/published-audit/findings) are not committed yet");
    const evidence: EvidenceRef[] = [];
    const over: string[] = [];
    for (const row of labels.runs) {
      const run = await publishedRun(ctx, row.package, row.spec);
      if (run.stopped) return ctx.unknown(`${row.id}: ${run.stopped}`, run.steps);
      const shown = kernelFindings(ctx, run.report).length;
      const causes = new Set(row.findings.map((finding) => finding.rootCause)).size;
      evidence.push({ kind: "result", summary: `${row.id}: ${shown} findings shown for ${causes} labeled root causes` });
      if (causes > 0 && shown > 1.2 * causes) over.push(`${row.id} (${shown} for ${causes})`);
    }
    if (over.length) return ctx.fail(`more than 1.2 findings per root cause: ${over.join(", ")}`, evidence);
    return ctx.pass("at most 1.2 shown findings per labeled root cause on every labeled run", evidence);
  },
  redFixtures: [
    {
      id: "one-cause-48-findings",
      describe: "one benign root cause (a {} body on every GET) is shown 48 times",
      build: (fx) => cannedTree(fx, "tree", auditLabelFixture(48, 2, 2)),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// PA-08, PA-09, PA-11: the local zero-input audit of the hand-written Harbor SDKs.
// ------------------------------------------------------------------------------------------------

export const pa08 = defineCriterion({
  id: "published-audit/PA-08",
  area: "published-audit",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const flow = await auditFlow(ctx, ["ts", "py"]);
    const evidence = [...flow.steps];
    if (flow.stopped) return ctx.unknown(flow.stopped, evidence);
    const methods = flow.exchanges.map((exchange) => exchange.request.method);
    const writes = flow.exchanges.filter((exchange) => !READ_METHODS.has(exchange.request.method)).map((exchange) => `${exchange.request.method} ${exchange.request.path}`);
    evidence.push({ kind: "wire", summary: `the live audit sent ${JSON.stringify(methodCounts(methods))}${flow.editedConfig ? " (after adding mode: live)" : ""}` });
    if (writes.length) return ctx.fail(`live audit sent ${writes.length} request(s) other than GET and HEAD with no write permission (${[...new Set(writes)].slice(0, 4).join(", ")})`, evidence);
    if (methods.length === 0 && ctx.subject.kind !== "fixture") return ctx.unknown(`the audit sent no request to the base URL (exit ${flow.audit?.exit})`, evidence);
    return ctx.pass(`live audit sent ${methods.length} read requests and no write`, evidence);
  },
  redFixtures: [
    {
      id: "audit-posts",
      describe: "the canned flow records a POST /v1/customers and a PATCH sent by the live audit",
      build: (fx) => cannedTree(fx, "tree", { "tool/init.json": canned(0), "tool/adapt.json": canned(0), "tool/propose.json": canned(0), "tool/audit.json": canned(1), "exchanges.json": JSON.stringify(["GET", "POST", "PATCH"]) }),
    },
  ],
});

export const pa09 = defineCriterion({
  id: "published-audit/PA-09",
  area: "published-audit",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const flow = await auditFlow(ctx, ["ts", "py"]);
    if (flow.stopped) return ctx.unknown(flow.stopped, flow.steps);
    const text = `${JSON.stringify(flow.report ?? {})}\n${readOutputs(flow.dir)}`;
    const versions = [["harbor-node", "2.3.1"], ["harbor_py", "1.4.0"]].map(([name, version]) => ({ name: name!, version: version!, named: text.includes(version!) }));
    const latest = /\blatest\b/i.test(text);
    const evidence: EvidenceRef[] = [...flow.steps, { kind: "text", summary: `${versions.map((row) => `${row.name} ${row.version}: ${row.named ? "named" : "not named"}`).join("; ")}; says whether it is the latest release: ${latest}` }];
    const missing = versions.filter((row) => !row.named).map((row) => `${row.name} ${row.version}`);
    if (missing.length || !latest) return ctx.fail(`the audit report ${missing.length ? `does not name ${missing.join(", ")}` : ""}${missing.length && !latest ? " and " : ""}${!latest ? "never says whether the audited version is the latest published one" : ""}`, evidence);
    return ctx.pass("the audit report names each SDK version and whether it is the latest", evidence);
  },
  redFixtures: [
    {
      id: "no-latest",
      describe: "the report names 2.3.1 and 1.4.0 but never compares with the latest release",
      build: (fx) => cannedTree(fx, "tree", { "tool/audit.json": canned(1), "report.json": JSON.stringify({ findings: [], surfaceLag: [{ client: "harbor-node 2.3.1" }, { client: "harbor_py 1.4.0" }] }) }),
    },
  ],
});

/** The markdown an audit or trust run wrote, concatenated. */
export function readOutputs(dir: string): string {
  if (!existsSync(dir)) return "";
  return listFiles(dir)
    .filter((file) => /^(lockstep-audit|trust-out|lockstep-trust)\/[^/]+\.(md|json)$/.test(file) || /^[^/]+-out\/[^/]+\.md$/.test(file))
    .map((file) => readFileSync(join(dir, file), "utf8"))
    .join("\n");
}

export const pa11 = defineCriterion({
  id: "published-audit/PA-11",
  area: "published-audit",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const flow = await auditFlow(ctx, ["ts", "py"]);
    if (flow.stopped) return ctx.unknown(flow.stopped, flow.steps);
    const findings = reportFindings(flow.report);
    const pagination = findings.filter((finding) => /pager|page walk|walk evidence|paginat/i.test(textOf(finding)));
    const loud = pagination.filter((finding) => ["high", "critical"].includes(severityOf(finding)));
    const text = `${JSON.stringify(flow.report ?? {})}\n${readOutputs(flow.dir)}`;
    const said = /paginat[^."]{0,80}not compared|not compared[^."]{0,80}paginat/i.test(text);
    const evidence: EvidenceRef[] = [...flow.steps, { kind: "finding", summary: `${pagination.length} pagination findings, ${loud.length} at high or critical; the report says not compared: ${said}` }];
    if (loud.length) return ctx.fail(`${loud.length} pagination finding(s) at high or critical where pages could not be compared (${String(loud[0]!.cause ?? loud[0]!.title ?? "").slice(0, 100)})`, evidence);
    if (said) return ctx.pass("pagination that could not be compared is reported as not compared, not as a high finding", evidence);
    return ctx.unknown("no high pagination finding, but the report does not say pagination was not compared", evidence);
  },
  redFixtures: [
    {
      id: "pager-missing-high",
      describe: "pagination: generated pager could not walk pages, reported at high on a hand-written SDK",
      build: (fx) => cannedTree(fx, "tree", { "tool/audit.json": canned(1), "report.json": JSON.stringify({ findings: [{ id: "F01", severity: "high", cause: "pagination: generated pager could not walk pages: generated Python pager is missing" }] }) }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// PA-10: trust keeps SDKs with zero coverage and prints versions.
// ------------------------------------------------------------------------------------------------

export const pa10 = defineCriterion({
  id: "published-audit/PA-10",
  area: "published-audit",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const flow = await auditFlow(ctx, ["ts", "opaque"], {}, "trust");
    if (flow.stopped) return ctx.unknown(flow.stopped, flow.steps);
    const server = await ctx.server();
    const trust = await runOnce(ctx, "trust", ["--base-url", server.url, "--out", "trust-out"], { cwd: flow.dir, timeoutMs: 300_000, env: { LOCKSTEP_TOKEN: HARBOR_TOKEN } });
    const text = ctx.subject.kind === "fixture" ? printed(trust) : `${printed(trust)}\n${existsSync(join(flow.dir, "trust-out")) ? readdirSync(join(flow.dir, "trust-out")).map((file) => (file.endsWith(".md") || file.endsWith(".json") ? readFileSync(join(flow.dir, "trust-out", file), "utf8") : "")).join("\n") : ""}`;
    const keepsZero = text.includes("harbor-opaque");
    const versions = ["2.3.1", "0.9.0"].filter((version) => text.includes(version));
    const evidence: EvidenceRef[] = [...flow.steps, exitLine("trust --base-url <independent Harbor>", trust), { kind: "text", summary: `names the zero-coverage harbor-opaque: ${keepsZero}; versions printed: ${versions.join(", ") || "none"}` }];
    const problems: string[] = [];
    if (!keepsZero) problems.push("trust drops the SDK that maps zero operations (harbor-opaque 0.9.0)");
    if (versions.length < 2) problems.push(`trust prints ${versions.length} of the 2 SDK versions`);
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass("trust lists the zero-coverage SDK and prints both versions", evidence);
  },
  redFixtures: [
    {
      id: "zero-entry-dropped",
      describe: "trust prints published client covers 6 of 12 operations (harbor-node ts) and nothing about harbor-opaque",
      build: (fx) => cannedTree(fx, "tree", { "tool/init.json": canned(0), "tool/adapt.json": canned(0), "tool/propose.json": canned(0), "tool/audit.json": canned(1), "tool/trust.json": canned(0, "published client covers 6 of 12 operations (harbor-node ts)\n") }),
    },
  ],
});
