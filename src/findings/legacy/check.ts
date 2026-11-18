// Read-only adapter: `lockstep check --json` (lockstep.check/v2) to kernel findings.
// Failed operation rows and raw-spec oracle violations become findings. PR 5 deletes this
// when check emits Finding directly (bench/data/kernel-debt.json).
import type { CheckJson } from "../../check.js";
import type { Blame, Finding } from "../types.js";
import { makeFinding } from "../fingerprint.js";
import { asArray, asObject, asOperationKey, codePart, num, sentence, str } from "./read.js";

/** "<scenario> / generated <Language> / <step>: <category>: <detail>", the cause format of a client disagreement. */
const CLIENT_CAUSE = /^(.+?) \/ generated ([^/]+?) \/ (.+?): ([a-z][a-z0-9 -]*): (.*)$/s;

function surfaceOf(language: string): string {
  const lower = language.toLowerCase();
  if (lower.startsWith("typescript")) return "kit:ts";
  if (lower.startsWith("python")) return "kit:python";
  if (lower === "go") return "kit:go";
  if (lower.includes("cli")) return "kit:cli";
  if (lower.includes("mcp")) return "kit:mcp";
  return `kit:${lower.replace(/[^a-z0-9]+/g, "-")}`;
}

/** Which side sent the request the raw oracle rejected. Both: the shared scenario input or the spec, so it is not decided here. */
function violationBlame(agents: readonly string[]): { blame: Blame; subject: string } {
  const harness = agents.some((agent) => /harness/i.test(agent));
  const client = agents.some((agent) => !/harness/i.test(agent));
  if (harness && client) return { blame: "ambiguous", subject: "kit" };
  if (harness) return { blame: "lockstep", subject: "lockstep:harness" };
  return { blame: "sdk", subject: "kit" };
}

export function fromCheckJson(json: unknown): Finding[] {
  const doc = asObject(json, "check --json output") as Partial<CheckJson> & Record<string, unknown>;
  if (doc.schema !== "lockstep.check/v2") throw new Error(`check --json output must have schema lockstep.check/v2, got ${String(doc.schema)}`);
  const out: Finding[] = [];
  const oracle = doc.oracle ? asObject(doc.oracle, "check oracle") : {};
  const violations = Array.isArray(oracle.violations) ? oracle.violations : [];
  const violated = new Set(violations.map((value) => str(asObject(value, "oracle violation").operation)));

  for (const [index, value] of asArray(doc.operations ?? [], "check operations").entries()) {
    const row = asObject(value, `check operation ${index}`);
    if (row.status !== "failed") continue;
    const operation = str(row.operation) ?? "";
    const operationKey = asOperationKey(operation);
    for (const cause of asArray(row.causes ?? [], `check operation ${index} causes`).map((item) => String(item))) {
      // The oracle's own violations are read from oracle.violations below; the row repeats them.
      if (cause.startsWith("oracle:") && violated.has(operation)) continue;
      const parsed = CLIENT_CAUSE.exec(cause);
      const surface = parsed ? surfaceOf(parsed[2]!) : "kit";
      const kind = parsed ? parsed[4]!.trim().replace(/\s+/g, "-") : cause.startsWith("oracle:") ? "oracle" : "operation-failed";
      out.push(
        makeFinding({
          code: cause.startsWith("oracle:") ? "LS-CHECK-ORACLE" : "LS-CHECK-MISMATCH",
          tool: "check",
          kind,
          claim: sentence(operation, cause),
          blame: "sdk",
          subject: surface,
          ...(operationKey ? { operationKey } : {}),
          evidence: [{ class: "executed-wire", source: surface, excerpt: cause }],
          severity: "high",
          confidence: "high",
          ...(parsed ? { anchors: [`scenario:${parsed[1]!.trim()}`, `step:${parsed[3]!.trim()}`] } : {}),
        }),
      );
    }
  }

  for (const [index, value] of violations.entries()) {
    const row = asObject(value, `oracle violation ${index}`);
    const operation = str(row.operation) ?? "";
    const operationKey = asOperationKey(operation);
    const agents = Array.isArray(row.agents) ? row.agents.map((agent) => String(agent)) : [];
    const { blame, subject } = violationBlame(agents);
    const kind = str(row.kind) ?? "violation";
    const parameter = row.parameter && typeof row.parameter === "object" ? (row.parameter as { in?: unknown; name?: unknown }) : undefined;
    // Identity from structured fields only, never the message: rewording a check message must not
    // void a baseline entry or a label keyed by fingerprint. A violation with no parameter or field
    // path is the kind (in the fingerprint already) on this operation in this phase.
    const field = str(row.field) ?? str(row.pointer) ?? str(row.path);
    const anchors = [
      ...(parameter ? [`parameter:${String(parameter.in)}:${String(parameter.name)}`] : []),
      ...(field ? [`field:${field}`] : []),
      `phase:${str(row.phase) ?? "unknown"}`,
    ];
    out.push(
      makeFinding({
        code: `LS-CHECK-ORACLE-${codePart(kind)}`,
        tool: "check",
        kind,
        claim: sentence(`${operation} sent a request the spec does not accept`, str(row.message)),
        blame,
        subject,
        ...(operationKey ? { operationKey } : {}),
        evidence: [
          {
            class: "executed-wire",
            source: "api",
            ...(str(row.message) ? { excerpt: `${str(row.message)} (${num(row.count) ?? 1} requests, phase ${str(row.phase) ?? "unknown"})` } : {}),
          },
        ],
        severity: "medium",
        confidence: "high",
        anchors,
      }),
    );
  }
  return out;
}
