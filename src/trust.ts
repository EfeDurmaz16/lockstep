import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { operationForRef, operationRef, type ApiIR, type Operation } from "./ir.js";
import { compare, runHttp, type Step } from "./harness.js";
import { buyerImpact, type Severity } from "./severity.js";
import {
  defaultRegistryPath,
  formatSurfaceLag,
  lagLabel,
  loadRegistry,
  matchingRegistryPackages,
  surfaceLag,
  type SurfaceLag,
} from "./adapt.js";
import { redactValue, secretsFrom } from "./redact.js";
import { omissionLine } from "./adapter.js";
import { splitWaivedOmissions } from "./overlay.js";

export interface TrustProbe {
  operationId: string;
  method: string;
  path: string;
  status?: number;
  ok: boolean;
}

export interface TrustFinding {
  step: string;
  cause: string;
  severity: Severity;
}

export interface TrustReport {
  name: string;
  version: string;
  baseUrl: string;
  date: string;
  probed: TrustProbe[];
  findings: TrustFinding[];
  surfaceLag: SurfaceLag[];
  /** Omissions the overlay waived so trust could run at all. */
  waivedOmissions?: string[];
  verdict: string;
  lines: string[];
}

const MAX_GETS = 8;

function isProbe(op: Operation): boolean {
  return /health|ready|livez|readyz/i.test(`${op.id} ${op.path}`);
}

export function trustGets(ir: ApiIR, limit = MAX_GETS): Step[] {
  const ops = ir.resources
    .flatMap((resource) => resource.operations)
    .filter((op) => op.method === "get" && !op.destructive && !op.stream)
    .filter((op) => op.pathParams.length === 0 || op.pathParams.length === 1)
    .sort((a, b) => {
      const probe = Number(isProbe(b)) - Number(isProbe(a));
      if (probe) return probe;
      return a.pathParams.length - b.pathParams.length;
    });
  return ops.slice(0, Math.min(limit, MAX_GETS)).map((op) => {
    const args: Record<string, unknown> = {};
    for (const param of op.pathParams) args[param.name] = "1";
    const query: Record<string, string | number | boolean | undefined> = {};
    if (op.pagination?.limitParam || op.queryParams.some((param) => param.name === "limit")) {
      query[op.pagination?.limitParam ?? "limit"] = 2;
    }
    return {
      name: op.id,
      operationId: operationRef(ir, op),
      args,
      query: Object.keys(query).length ? query : undefined,
    };
  });
}

function failedGetLabel(item: TrustProbe): string {
  const status = item.status;
  if (status === 402) return "402 payment required";
  if (status === 401 || status === 403) return `${status} auth`;
  if (status === 404) return "404 missing";
  if (status !== undefined) return String(status);
  return "failed";
}

function failedGetReason(failed: TrustProbe[]): string {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const item of failed) {
    const label = failedGetLabel(item);
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels.join(", ");
}

export function trustVerdict(report: Pick<TrustReport, "findings" | "surfaceLag" | "probed">): string {
  const blocking = report.findings.filter((item) => item.severity !== "informational");
  const lag = report.surfaceLag.filter((item) => item.mapping !== "unavailable" && item.uncovered.length);
  const failed = report.probed.filter((item) => !item.ok);
  if (blocking.length) {
    return `The spec does not match live GET on ${blocking.length} point${blocking.length === 1 ? "" : "s"}. Do not treat the spec as a complete claim.`;
  }
  if (failed.length && !report.findings.length) {
    return `Live GET failed on ${failed.length} path${failed.length === 1 ? "" : "s"} (${failedGetReason(failed)}). Spec-vs-wire ran on the responses that returned.`;
  }
  if (lag.length) {
    return `Required fields held on the GETs we ran. Published client coverage lags the spec.`;
  }
  if (!report.surfaceLag.length) {
    return `Required fields held on the GETs we ran. No published SDK in the registry for this API.`;
  }
  return `Required fields held on the GETs we ran. Known published clients cover the spec operations we could map.`;
}

export async function runTrust(
  ir: ApiIR,
  options: { baseUrl: string; token?: string; limit?: number; registry?: string; waiveOmissions?: string[] },
): Promise<TrustReport> {
  const { waived, refused } = splitWaivedOmissions(ir.omitted, options.waiveOmissions);
  if (refused.length) {
    throw new Error([
      "trust refuses an incomplete IR:",
      ...refused.map((row) => `- ${omissionLine(row)}`),
    ].join("\n"));
  }
  const steps = trustGets(ir, options.limit);
  const http = steps.length
    ? await runHttp(ir, steps, { baseUrl: options.baseUrl, token: options.token })
    : [];
  const report = compare(http, [], ir.schemas);
  const findings: TrustFinding[] = report.mismatches
    .filter((item) => item.label === "spec")
    .map((item) => ({ step: item.step, cause: item.cause, severity: item.severity }));
  const probed: TrustProbe[] = http.map((row, index) => {
    const ref = steps[index]?.operationId;
    const op = ref ? operationForRef(ir, ref) : undefined;
    return {
      operationId: steps[index]?.operationId ?? row.step,
      method: "GET",
      path: op?.path ?? row.request?.url ?? row.step,
      status: row.status,
      ok: row.ok,
    };
  });
  const registryPath = options.registry ? resolve(options.registry) : defaultRegistryPath();
  const surfaceLags = matchingRegistryPackages(ir, loadRegistry(registryPath)).map((entry) =>
    surfaceLag(ir, entry.mappings, entry.package, entry.language),
  );
  const draft: TrustReport = {
    name: ir.name,
    version: ir.version,
    baseUrl: options.baseUrl,
    date: "2026-08-21",
    probed,
    findings,
    surfaceLag: surfaceLags,
    ...(waived.length ? { waivedOmissions: waived.map(omissionLine) } : {}),
    verdict: "",
    lines: [],
  };
  draft.verdict = trustVerdict(draft);
  draft.lines = formatTrust(draft).trimEnd().split("\n");
  return draft;
}

export function formatTrust(report: TrustReport): string {
  const lines = [
    "LOCKSTEP TRUST",
    "",
    `${report.name} ${report.version}`,
    `base ${report.baseUrl}`,
    `GET probes ${report.probed.length}`,
    `spec-vs-wire ${report.findings.length}`,
    "",
    report.verdict,
    "",
  ];
  if (report.waivedOmissions?.length) {
    lines.push("Waived omissions, named by overlay waiveOmissions. Trust ran without them");
    for (const row of report.waivedOmissions) {
      lines.push(`  waived ${row}`);
    }
    lines.push("");
  }
  if (report.findings.length) {
    lines.push("Spec vs wire");
    for (const finding of report.findings.slice(0, 12)) {
      lines.push(`  ${finding.severity} ${finding.step}: ${finding.cause}`);
    }
    lines.push("");
  }
  if (report.surfaceLag.length) {
    for (const lag of report.surfaceLag) {
      lines.push(
        lag.mapping === "unavailable"
          ? `published client mapping unavailable (${lagLabel(lag)}): ${lag.reason}`
          : `published client covers ${lag.covered} of ${lag.total} operations (${lag.package})`,
      );
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function writeTrustFolder(out: string, report: TrustReport, token?: string): void {
  const extras = secretsFrom(token);
  const safe = redactValue(report, extras) as TrustReport;
  mkdirSync(out, { recursive: true });
  const verdict = [
    "# Trust",
    "",
    `${safe.name} ${safe.version}`,
    "",
    safe.verdict,
    "",
    `Base URL: ${safe.baseUrl}`,
    `GET probes: ${safe.probed.length}`,
    `Spec-vs-wire findings: ${safe.findings.length}`,
    "",
    ...(safe.waivedOmissions?.length
      ? [
        "Waived omissions, named by overlay waiveOmissions. Trust ran without them:",
        ...safe.waivedOmissions.map((row) => `- ${row}`),
        "",
      ]
      : []),
    "This folder is for the integrator. It does not require an account.",
    "Only GET was sent. Tokens are not written here.",
    "",
  ].join("\n");
  writeFileSync(join(out, "VERDICT.md"), `${verdict}\n`);
  writeFileSync(join(out, "README.md"), `${verdict}\nRead spec-wire.md and surface-lag.md next.\n`);
  writeFileSync(
    join(out, "spec-wire.md"),
    safe.findings.length
      ? `# Spec vs wire\n\n${safe.findings.map((item) => `- ${item.severity} ${item.step}: ${item.cause} (${buyerImpact(item.severity)})`).join("\n")}\n`
      : "# Spec vs wire\n\nNo spec mismatches on the GETs that returned a body.\n",
  );
  writeFileSync(
    join(out, "surface-lag.md"),
    safe.surfaceLag.length
      ? `# Surface lag\n\n${safe.surfaceLag.map((lag) => formatSurfaceLag(lag)).join("\n")}`
      : "# Surface lag\n\nNo published SDK in the adapter registry matched this spec.\n",
  );
  writeFileSync(join(out, "report.json"), `${JSON.stringify(safe, null, 2)}\n`);
  writeFileSync(join(out, "report.html"), renderTrustHtml(safe));
  if (token && JSON.stringify(safe).includes(token)) {
    throw new Error("trust folder leaked a token");
  }
}

function renderTrustHtml(report: TrustReport): string {
  const findings = report.findings
    .map((item) => `<li><strong>${escape(item.severity)}</strong> ${escape(item.step)}: ${escape(item.cause)}</li>`)
    .join("");
  const lags = report.surfaceLag
    .map((lag) =>
      lag.mapping === "unavailable"
        ? `<li>${escape(lagLabel(lag))} mapping unavailable: ${escape(lag.reason)}</li>`
        : `<li>${escape(lagLabel(lag))} covers ${lag.covered} of ${lag.total}</li>`,
    )
    .join("");
  const probes = report.probed
    .map((row) => `<tr><td>GET</td><td>${escape(row.path)}</td><td>${row.status ?? ""}</td><td>${row.ok ? "ok" : "fail"}</td></tr>`)
    .join("");
  const waived = (report.waivedOmissions ?? []).map((row) => `<li>${escape(row)}</li>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Lockstep trust · ${escape(report.name)}</title>
  <style>
    body { margin: 0; font: 16px/1.5 ui-sans-serif, system-ui, sans-serif; color: #1f1f1f; background: #fdfdfd; }
    main { max-width: 800px; padding: 32px 24px; }
    h1 { font-size: 36px; letter-spacing: -0.03em; }
    .muted { color: #6f6f6f; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid #d8d8d8; }
  </style>
</head>
<body>
  <main>
    <p class="muted">LOCKSTEP · INTEGRATOR TRUST</p>
    <h1>${escape(report.name)}</h1>
    <p>${escape(report.verdict)}</p>
    <p class="muted">${escape(report.baseUrl)} · GET only · tokens are not written</p>
    ${waived ? `<h2>Waived omissions</h2><p class="muted">Named by overlay waiveOmissions. Trust ran without them.</p><ul>${waived}</ul>` : ""}
    <h2>Probes</h2>
    <table><thead><tr><th>Method</th><th>Path</th><th>Status</th><th>Result</th></tr></thead><tbody>${probes}</tbody></table>
    <h2>Spec vs wire</h2>
    ${findings ? `<ul>${findings}</ul>` : "<p>No spec mismatches on the GETs that returned a body.</p>"}
    <h2>Surface lag</h2>
    ${lags ? `<ul>${lags}</ul>` : "<p>No published SDK in the registry matched this spec.</p>"}
  </main>
</body>
</html>
`;
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
