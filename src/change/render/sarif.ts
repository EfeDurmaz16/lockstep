/**
 * SARIF 2.1.0 for code scanning (design-pr8 2.7): the annotation rows, written by the one SARIF writer
 * (src/github/output.ts toSarif). A cause's partial fingerprint is derived from its kernel finding
 * fingerprint, so a reworded engine message keeps the alert's identity.
 */
import { toSarif } from "../../github/output.js";
import { renderAnnotations } from "./annotations.js";
import type { RenderContext } from "./sentences.js";

export function renderSarif(context: RenderContext): string {
  const rows = renderAnnotations(context).map((row) => ({ level: row.level, file: row.path, line: row.line, title: row.title, message: row.message, rule: row.rule, key: row.key }));
  return `${JSON.stringify(toSarif(rows), null, 2)}\n`;
}
