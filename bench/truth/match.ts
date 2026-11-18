// One matcher for labels against findings. A match with no field set matches nothing, so an
// empty label can never claim every finding.
import type { FindingMatch, ScoredFinding } from "./types.js";

const KEYS = ["code", "kind", "operationKey", "subject", "fingerprint", "severity"] as const;

export function matches(finding: ScoredFinding, match: FindingMatch): boolean {
  let any = false;
  for (const key of KEYS) {
    const want = match[key];
    if (want === undefined) continue;
    any = true;
    if (finding[key] !== want) return false;
  }
  if (match.anchor !== undefined) {
    any = true;
    if (!(finding.anchors ?? []).includes(match.anchor)) return false;
  }
  return any;
}
