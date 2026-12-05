/**
 * Annotations on the spec file (design-pr8 2.7): one per wire cause, on the line its first located row
 * points at, plus one per package whose release gate fails. The rows carry `rule` and `key` as well, so
 * src/github/output.ts writes them as workflow commands and as SARIF without describing a cause twice.
 */
import type { SemverDecision } from "../model.js";
import { causeAt, causeSentence, headFileLine, decisionLine, isBreakingCause, orderedCauses, plain, type RenderContext } from "./sentences.js";

export interface Annotation {
  path: string;
  line: number;
  level: "error" | "warning" | "notice";
  title: string;
  message: string;
  /** Stable rule id: the engine's rule for a cause, "lockstep/release-gate" for a package. */
  rule: string;
  /** Stable identity across runs: the kernel finding fingerprint for a cause, the package key for a gate. */
  key: string;
}

export function renderAnnotations(context: RenderContext): Annotation[] {
  const { set } = context;
  const specPath = context.specPath ?? set.head.label;
  const failing = set.verdict.conclusion === "failure";
  const out: Annotation[] = [];
  for (const cause of orderedCauses(set)) {
    const at = causeAt(cause, set.wire);
    // Annotations sit on the head file (headFileLine). A row in a sibling file has no line; it lands on
    // line 1 of the spec the check names.
    const line = headFileLine(at);
    const level: Annotation["level"] = isBreakingCause(cause) ? (failing && !cause.approval ? "error" : "warning") : cause.severity === "medium" ? "warning" : "notice";
    out.push({
      path: specPath,
      line: Math.max(1, line ?? 1),
      level,
      title: `${cause.id} ${cause.severity}: ${cause.rule}`,
      message: plain(causeSentence(cause, set.wire)),
      rule: cause.rule,
      key: cause.finding,
    });
  }
  for (const decision of Object.values(set.decisions) as SemverDecision[]) {
    if (decision.gate !== "fail") continue;
    out.push({
      path: specPath,
      line: 1,
      level: "error",
      title: `${decision.package.key}: release gate fails`,
      message: plain(decisionLine(decision)),
      rule: "lockstep/release-gate",
      key: decision.package.key,
    });
  }
  return out;
}
