// `lockstep verify --json` to kernel findings. Format 2 (src/kit/verify.ts) carries its own Finding list,
// which is read as it is. Format 1 (Lockstep before PR 8: one drift row per file) is still converted, one
// finding per drifted file, so recorded outputs of older builds keep reading.
import type { Finding, Severity } from "../types.js";
import { isFinding, makeFinding } from "../fingerprint.js";
import { asArray, asObject, codePart, sentence, str } from "./read.js";

/** A format 1 drift row, as verify printed it before format 2. */
interface DriftRowV1 {
  path?: unknown;
  state?: unknown;
  cause?: unknown;
  detail?: unknown;
}

const SEVERITY: Record<string, Severity> = {
  stale: "medium",
  edited: "medium",
  missing: "medium",
  orphaned: "low",
  unreadable: "medium",
  untracked: "low",
};

/** Which kit surface a file belongs to, from its path in the kit. kit/verify.ts names its findings' subjects with it. */
export function kitSurfaceOf(path: string): string {
  if (path.startsWith("go/")) return "kit:go";
  if (path.startsWith("src/") || path.endsWith(".py") || path === "pyproject.toml") return "kit:python";
  if (/^(sdk|dist\/sdk)/.test(path) || path === "package.json") return "kit:ts";
  if (/(^|\/)cli\b/.test(path) || path.startsWith("bin/")) return "kit:cli";
  if (/(^|\/)mcp/.test(path)) return "kit:mcp";
  if (/\.md$/i.test(path) || path.startsWith("docs/")) return "kit:docs";
  return "kit";
}

export function fromVerifyJson(json: unknown): Finding[] {
  const doc = asObject(json, "verify --json output");
  if (doc.format === 2) {
    return asArray(doc.findings, "verify findings").map((value, index) => {
      if (!isFinding(value)) throw new Error(`verify finding ${index} is not a kernel Finding`);
      return value;
    });
  }
  if (doc.format !== 1) throw new Error(`verify --json output must have format 1 or 2, got ${String(doc.format)}`);
  const fix = Array.isArray(doc.fix) ? doc.fix.map((line) => String(line)) : [];
  return asArray(doc.drift, "verify drift").map((value, index) => {
    const row = asObject(value, `verify drift row ${index}`) as DriftRowV1;
    const path = str(row.path) ?? "";
    const state = str(row.state) ?? "stale";
    const cause = str(row.cause) ?? "unknown";
    return makeFinding({
      code: `LS-VERIFY-${codePart(state)}`,
      tool: "verify",
      kind: state,
      claim: sentence(`${path} is ${state} (cause: ${cause})`, str(row.detail)),
      blame: "sdk",
      subject: kitSurfaceOf(path),
      evidence: [{ class: "artifact-diff", source: "kit", file: path, ...(str(row.detail) ? { excerpt: str(row.detail) } : {}) }],
      severity: SEVERITY[state] ?? "medium",
      confidence: "certain",
      anchors: [`file:${path}`],
      ...(fix.length ? { fix: { summary: "Regenerate the kit and commit it.", command: fix.join(" && ") } } : {}),
    });
  });
}
