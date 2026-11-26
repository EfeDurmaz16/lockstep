// cold-start CS-03 (buyer-first, owner PR 5): the first audit on the Resend SDK shows at most 10
// findings and meets PA-02 on them. CS-07 (owner PR 5): no finding text states an expected value
// equal to its observed value. CS-10 (judged, owner PR 9): the README's first example uses a real
// resource name and a plausible value.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "../../../src/findings/index.js";
import { fromAuditJson } from "../../../src/findings/legacy/index.js";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "../architecture/support.js";
import { judgedCriterion } from "../../core/judged.js";
import { exitLine, startServe } from "../security/support.js";
import { cleanRepoWithSpec, resendSpec } from "./first-run.js";

/** The published SDK versions the regrade's first audit used, pinned so the row does not move with releases. */
const RESEND_SDKS = ["npm:resend@6.38.1", "pypi:resend==2.51.0"];
const LABELS = "wire/published-audit/findings";
/** The token the stand-in server expects and the audit sends; not a real credential. */
const AUDIT_TOKEN = "bench_cs03_token";

interface FindingLabel {
  fingerprint: string;
  class: string;
}
/** B3's label file, read defensively: an array, or an object holding one under findings, labels or items. */
function labelRows(raw: unknown): FindingLabel[] {
  const rows = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? ((raw as Record<string, unknown>).findings ?? (raw as Record<string, unknown>).labels ?? (raw as Record<string, unknown>).items) : undefined;
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => row as Record<string, unknown>)
    .filter((row) => typeof row.fingerprint === "string" && typeof (row.class ?? row.label) === "string")
    .map((row) => ({ fingerprint: row.fingerprint as string, class: (row.class ?? row.label) as string }));
}

export const cs03 = defineCriterion({
  id: "cold-start/CS-03",
  area: "cold-start",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "nightly",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const spec = await resendSpec(ctx);
    const dir = await cleanRepoWithSpec(ctx, "api", spec);
    const step = async (name: string, args: string[], timeoutMs = 300_000) => {
      const result = await ctx.tool.run(name, args, { cwd: dir, timeoutMs, env: { LOCKSTEP_DISABLE_ENV_FILE: "1", LOCKSTEP_TOKEN: AUDIT_TOKEN } });
      evidence.push({ kind: "exit", summary: exitLine(`lockstep ${[name, ...args].join(" ")}`, result, 1) });
      return result;
    };
    // The stranger's path, as the tool directs it: init, map the published SDKs, set live mode, propose, audit.
    await step("init", []);
    for (const sdk of RESEND_SDKS) await step("adapt", [sdk]);
    const project = join(dir, "lockstep.yaml");
    if (existsSync(project) && !/^mode:/m.test(readFileSync(project, "utf8"))) appendFileSync(project, "\nmode: live\n");
    await step("propose", []);
    const out = join(dir, "lockstep-audit");
    let auditExit: number | null = null;
    if (ctx.subject.kind === "fixture") auditExit = (await step("audit", ["--base-url", "http://127.0.0.1:9", "--out", out])).exit;
    else {
      const serve = await startServe(ctx, spec, { cwd: dir, env: { LOCKSTEP_TOKEN: AUDIT_TOKEN } });
      if (!serve) return ctx.unknown("lockstep serve did not start on the Resend spec", evidence);
      try {
        auditExit = (await step("audit", ["--base-url", serve.url, "--out", out], 600_000)).exit;
      } finally {
        await serve.stop();
      }
    }
    // A canned fixture cannot write files, so its audit report sits in the tree.
    const reportPath = ctx.subject.kind === "fixture" ? join(ctx.subject.root, "audit-report.json") : join(out, "report.json");
    if (!existsSync(reportPath)) return ctx.fail(`the first audit wrote no report (exit ${auditExit})`, evidence);
    let findings: Finding[];
    try {
      findings = fromAuditJson(JSON.parse(readFileSync(reportPath, "utf8")));
    } catch (error) {
      return ctx.unknown(`the audit report does not read as findings: ${error instanceof Error ? error.message : String(error)}`, evidence);
    }
    const bySeverity = new Map<string, number>();
    for (const finding of findings) bySeverity.set(finding.severity, (bySeverity.get(finding.severity) ?? 0) + 1);
    evidence.push({ kind: "finding", summary: `first audit: ${findings.length} findings (${[...bySeverity].map(([severity, count]) => `${count} ${severity}`).join(", ")})` });
    if (findings.length > 10) return ctx.fail(`the first audit shows ${findings.length} findings, above 10`, evidence);
    const labels = labelRows(ctx.labels(LABELS));
    if (labels.length === 0) return ctx.unknown(`${findings.length} findings (at most 10), but the ${LABELS} labels are not committed, so PA-02 cannot be judged`, evidence);
    const high = findings.filter((finding) => finding.severity === "critical" || finding.severity === "high");
    const judged = high.map((finding) => labels.find((label) => label.fingerprint === finding.fingerprint)).filter((label): label is FindingLabel => Boolean(label));
    if (judged.length < high.length) return ctx.unknown(`${high.length - judged.length} of ${high.length} high findings have no label`, evidence);
    const defects = judged.filter((label) => label.class === "defect").length;
    const precision = judged.length ? defects / judged.length : 1;
    evidence.push({ kind: "label", summary: `${defects} of ${judged.length} high findings are labeled defect (precision ${precision.toFixed(2)})` });
    if (precision < 0.9) return ctx.fail(`${findings.length} findings, but high-finding precision on class defect is ${precision.toFixed(2)}, below 0.9`, evidence);
    return ctx.pass(`${findings.length} findings, high-finding precision ${precision.toFixed(2)}`, evidence);
  },
  redFixtures: [
    {
      id: "ninety-eight-findings",
      describe: "the first audit shows 98 findings",
      build: (fx) => {
        const findings = Array.from({ length: 98 }, (_, index) => ({ id: `F${index + 1}`, title: "Published Python disagrees", severity: index < 77 ? "high" : "low", class: "client", clientId: "published-py", scenarioId: "s", stepId: "t", operationId: "listThings", cause: "request header content-type: HTTP absent, client \"application/json\"" }));
        return fakeTree(fx, "tree", {
          "resend.yaml": "openapi: 3.1.0\n",
          "tool/init.json": JSON.stringify({ exit: 0 }),
          "tool/adapt.json": JSON.stringify({ exit: 0 }),
          "tool/propose.json": JSON.stringify({ exit: 0 }),
          "tool/audit.json": JSON.stringify({ exit: 1, stdout: "98 findings\n" }),
          "audit-report.json": JSON.stringify({ name: "Resend", mode: "live", findings }),
        });
      },
    },
  ],
});

/** "expected X, observed Y", "HTTP X, client Y" and "expected X but got Y" pairs in a text. */
export function valuePairs(text: string): Array<{ expected: string; observed: string; phrase: string }> {
  const out: Array<{ expected: string; observed: string; phrase: string }> = [];
  const patterns = [/expected ([^,;\n"]+?), (?:observed|got|saw|received) ([^,;\n"]+?)(?=$|[,;\n"]|\\n)/g, /expected ([^,;\n"]+?) but (?:observed|got|saw|received) ([^,;\n"]+?)(?=$|[,;\n"]|\\n)/g, /HTTP ([^,;\n"]+?), client ([^,;\n"]+?)(?=$|[,;\n"]|\\n|; client got)/g];
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) out.push({ expected: match[1]!.trim(), observed: match[2]!.trim(), phrase: match[0].slice(0, 120) });
  return out;
}

/** Every string inside a parsed JSON value. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) strings(item, out);
  return out;
}

export const cs07 = defineCriterion({
  id: "cold-start/CS-07",
  area: "cold-start",
  // v2: also reads a finding's claim. The audit report is lockstep.check/v3 since PR 5 and carries its
  // text in claim, not title, cause and impact, so v1 read no pair from the demo and answered unknown.
  version: 2,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const texts: Array<{ source: string; text: string }> = [];
    // check on a recovered draft with form-encoded bodies (the shape a stranger with no spec gets from recover).
    const cwd = join(ctx.scratch, "check");
    mkdirSync(cwd, { recursive: true });
    const draft = join(ctx.subject.root, "bench", "criteria", "cold-start", "data", "recovered-forms.json");
    const check = await ctx.tool.run("check", [draft, "--json"], { cwd, timeoutMs: 120_000 });
    evidence.push({ kind: "exit", summary: `lockstep check <recovered draft> --json: exit ${check.exit}` });
    try {
      texts.push(...strings(JSON.parse(check.stdout)).map((text) => ({ source: "check", text })));
    } catch {
      texts.push({ source: "check", text: `${check.stdout}\n${check.stderr}` });
    }
    // The audit demo's findings (published clients against the reference server).
    const demoDir = join(ctx.scratch, "demo");
    mkdirSync(demoDir, { recursive: true });
    const demo = await ctx.tool.run("audit", ["--demo"], { cwd: demoDir, timeoutMs: 120_000 });
    evidence.push({ kind: "exit", summary: `lockstep audit --demo: exit ${demo.exit}` });
    const auditDir = join(demoDir, "lockstep-audit");
    for (const name of existsSync(auditDir) ? readdirSync(auditDir) : []) {
      const report = join(auditDir, name, "report.json");
      if (!existsSync(report)) continue;
      const doc = JSON.parse(readFileSync(report, "utf8")) as { findings?: Array<Record<string, unknown>> };
      for (const finding of doc.findings ?? []) {
        texts.push(...strings({ title: finding.title, cause: finding.cause, impact: finding.impact, claim: finding.claim }).map((text) => ({ source: `audit ${name}`, text })));
        if (finding.expected !== undefined && finding.observed !== undefined && JSON.stringify(finding.expected) === JSON.stringify(finding.observed)) {
          texts.push({ source: `audit ${name}`, text: `expected ${JSON.stringify(finding.expected)}, observed ${JSON.stringify(finding.observed)}` });
        }
      }
    }
    if (ctx.subject.kind === "fixture") texts.push(...[demo.stdout, check.stdout].map((text) => ({ source: "canned", text })));
    const pairs = texts.flatMap(({ source, text }) => valuePairs(text).map((pair) => ({ ...pair, source })));
    const equal = pairs.filter((pair) => pair.expected === pair.observed);
    const distinct = [...new Map(equal.map((pair) => [pair.phrase, pair])).values()];
    evidence.push({ kind: "finding", summary: `${pairs.length} expected/observed pairs read; ${equal.length} state the same value on both sides${distinct.length ? ` (${distinct.slice(0, 3).map((pair) => `${pair.source}: "${pair.phrase}"`).join("; ")})` : ""}` });
    if (pairs.length === 0) return ctx.unknown("no finding text with an expected and an observed value was produced", evidence);
    if (equal.length) return ctx.fail(`${equal.length} finding texts state an expected value equal to the observed one, for example "${distinct[0]!.phrase}"`, evidence);
    return ctx.pass(`${pairs.length} expected/observed pairs, none equal`, evidence);
  },
  redFixtures: [
    {
      id: "string-vs-string",
      describe: "a check finding says expected string, observed string",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "bench/criteria/cold-start/data/recovered-forms.json": "{}\n",
          "tool/check.json": JSON.stringify({ exit: 1, stdout: "generated Python / create-form: request body: variation at $: expected string, observed string\n" }),
          "tool/audit.json": JSON.stringify({ exit: 0, stdout: "" }),
        }),
    },
  ],
});

export const cs10 = judgedCriterion({
  id: "cold-start/CS-10",
  area: "cold-start",
  owner: 9,
  buyerFirst: false,
  procedure:
    "generate the Resend kit with this build, open README.md, read the first code example, and record pass only when its resource and method names are ones the Resend API really has (not a placeholder such as inboxe or object_1) and every literal value looks like data a user would send (an email address for an email field, not from_1)",
});
