/**
 * The one HTML escape for text and attribute values: &, <, >, " and '. src/org/report/html.ts uses it; the private
 * copies in trust.ts, audit.ts, harbor-demo.ts, corpus-gate/report.ts and routes/render.ts belong to other pull
 * requests and move here when their owners next change those files.
 */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
