/**
 * `lockstep explain <code>`: the words of the code table for one finding code.
 * One source: CODES in src/judge/codes.ts. Nothing about a code is written here.
 */
import { codeInfo } from "../judge/codes.js";

/** undefined for a code the table does not hold. The code is matched as written, after trimming and upper-casing. */
export function explainCode(code: string): string | undefined {
  const info = codeInfo(code.trim().toUpperCase());
  if (!info) return undefined;
  return [
    `${info.code}  ${info.title}`,
    `kind ${info.kind}; default severity ${info.severity}; ${info.tier === "gating" ? "fails a run when the blame and the confidence allow it" : "advisory, never fails a run"}`,
    "",
    info.explain,
    "",
    `Fix. ${info.fix}`,
    "",
  ].join("\n");
}
