// Read-only adapter: `lockstep verify --json` (VerifyReport drift rows) to kernel findings.
// One finding per drifted file. PR 8 deletes this when verify emits Finding
// (bench/data/kernel-debt.json).
import type { DriftRow, VerifyReport } from "../../verify.js";
import type { Finding, Severity } from "../types.js";
import { makeFinding } from "../fingerprint.js";
import { asArray, asObject, codePart, sentence, str } from "./read.js";

const SEVERITY: Record<string, Severity> = {
  stale: "medium",
  edited: "medium",
  missing: "medium",
  orphaned: "low",
  unreadable: "medium",
  untracked: "low",
};

/** Which kit surface a file belongs to, from its path in the kit. */
function surfaceOf(path: string): string {
  if (path.startsWith("go/")) return "kit:go";
  if (path.startsWith("src/") || path.endsWith(".py") || path === "pyproject.toml") return "kit:python";
  if (/^(sdk|dist\/sdk)/.test(path) || path === "package.json") return "kit:ts";
  if (/(^|\/)cli\b/.test(path) || path.startsWith("bin/")) return "kit:cli";
  if (/(^|\/)mcp/.test(path)) return "kit:mcp";
  if (/\.md$/i.test(path) || path.startsWith("docs/")) return "kit:docs";
  return "kit";
}

export function fromVerifyJson(json: unknown): Finding[] {
  const doc = asObject(json, "verify --json output") as Partial<VerifyReport> & Record<string, unknown>;
  if (doc.format !== 1) throw new Error(`verify --json output must have format 1, got ${String(doc.format)}`);
  const fix = Array.isArray(doc.fix) ? doc.fix.map((line) => String(line)) : [];
  return asArray(doc.drift, "verify drift").map((value, index) => {
    const row = asObject(value, `verify drift row ${index}`) as Partial<DriftRow> & Record<string, unknown>;
    const path = str(row.path) ?? "";
    const state = str(row.state) ?? "stale";
    const cause = str(row.cause) ?? "unknown";
    return makeFinding({
      code: `LS-VERIFY-${codePart(state)}`,
      tool: "verify",
      kind: state,
      claim: sentence(`${path} is ${state} (cause: ${cause})`, str(row.detail)),
      blame: "sdk",
      subject: surfaceOf(path),
      evidence: [{ class: "artifact-diff", source: "kit", file: path, ...(str(row.detail) ? { excerpt: str(row.detail) } : {}) }],
      severity: SEVERITY[state] ?? "medium",
      confidence: "certain",
      anchors: [`file:${path}`],
      ...(fix.length ? { fix: { summary: "Regenerate the kit and commit it.", command: fix.join(" && ") } } : {}),
    });
  });
}
