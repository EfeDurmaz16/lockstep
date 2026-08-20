import type { ConformanceReport, Mismatch, Observation } from "./harness.js";
import { buyerImpact } from "./severity.js";

function fieldLine(prefix: string, value: unknown): string[] {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value).map(([key, item]) => `${prefix}${key} = ${JSON.stringify(item)}`);
  }
  return [`${prefix}${JSON.stringify(value)}`];
}

function pickOracle(report: ConformanceReport, step: string): Observation | undefined {
  return report.observations.find((item) => item.surface === "http" && item.step === step);
}

function pickSurface(report: ConformanceReport, step: string, surface: string, clientId?: string): Observation | undefined {
  return report.observations.find((item) => {
    if (item.step !== step) return false;
    if (clientId) return item.clientId === clientId;
    return item.surface === surface;
  });
}

export function formatFailure(report: ConformanceReport, mismatch: Mismatch): string {
  const http = pickOracle(report, mismatch.step);
  const ts = pickSurface(report, mismatch.step, "ts");
  const failed = pickSurface(report, mismatch.step, mismatch.surface, mismatch.clientId);
  const who = mismatch.label ?? mismatch.surface;
  const lines = [
    `FAIL  ${mismatch.step}`,
    "",
    "HTTP",
    http?.request ? `${http.request.method} ${safePath(http.request.url)}` : "direct HTTP",
    `status: ${http?.status ?? "unknown"}`,
    http?.ok ? "PASS" : `FAIL ${http?.error ?? ""}`.trim(),
    "",
    "TypeScript",
    ts ? (ts.ok ? "PASS" : `FAIL ${ts.error ?? ""}`.trim()) : "not run",
    "",
    who,
    failed?.request ? `${failed.request.method} ${safePath(failed.request.url)}` : "",
    failed?.ok === false ? `FAIL ${failed.error ?? mismatch.cause}` : "FAIL",
    "",
    "Difference",
    "-----------",
    "HTTP:",
    ...fieldLine("", mismatch.expected),
    "",
    `${who}:`,
    ...fieldLine("", mismatch.observed),
    "",
    "Likely cause",
    "------------",
    mismatch.cause,
    "",
    "Severity",
    "--------",
    `${mismatch.severity}`,
    buyerImpact(mismatch.severity),
    "",
    "Confidence",
    "----------",
    "high",
    "",
  ];
  return lines.join("\n");
}

function safePath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

export function formatFailures(report: ConformanceReport): string {
  if (report.ok) return "all surfaces agreed with HTTP.\n";
  return report.mismatches.map((mismatch) => formatFailure(report, mismatch)).join("\n");
}
