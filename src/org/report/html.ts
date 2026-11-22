/**
 * The facts report as one static HTML file: inline CSS, the system font stack, one accent color (links), no
 * script, no remote asset, no image, no animation. The only URLs in the file are evidence links (https only).
 * Tables scroll inside their own box, so the page holds at 375 px.
 */
import type { OrgFactsReport } from "./facts.js";
import { LABELS, SECTION_TITLES } from "./wording.js";
import { reportView, type Cell } from "./view.js";

const CSS = `
:root{--canvas:#FDFDFD;--surface:#FFFFFF;--wash:#F1F1F1;--seam:#D8D8D8;--text:#1F1F1F;--muted:#6F6F6F;--link:#1E56F0}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--canvas);color:var(--text);font:400 15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,Roboto,"Helvetica Neue",Arial,sans-serif;font-feature-settings:"tnum"}
main{max-width:920px;margin:0 auto;padding:40px 20px 64px}
h1{font-size:28px;line-height:1.2;font-weight:600;margin:4px 0 16px;overflow-wrap:anywhere}
h2{font-size:19px;font-weight:600;margin:48px 0 12px}
h3{font-size:15px;font-weight:600;margin:28px 0 8px}
p,li{overflow-wrap:anywhere}
a{color:var(--link);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:2px}
.eyebrow{margin:0;color:var(--muted);font-size:13px;font-weight:500;letter-spacing:.02em}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0 0 12px;font-size:14px}
dl.meta dt{color:var(--muted)}
dl.meta dd{margin:0;overflow-wrap:anywhere}
.status{margin:4px 0;color:var(--muted);font-size:14px}
ul.plain{list-style:none;padding:0;margin:0}
ul.plain li{padding:6px 0;border-top:1px solid var(--seam)}
ul.plain li:first-child{border-top:0}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid var(--seam);border-radius:8px;background:var(--surface)}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{text-align:left;padding:8px 12px;border-top:1px solid var(--seam);white-space:nowrap;vertical-align:top}
thead th{border-top:0;color:var(--muted);font-weight:500;background:var(--wash)}
ol.facts{padding-left:20px;margin:0}
ol.facts>li{padding:10px 0 12px;border-top:1px solid var(--seam)}
ol.facts>li:first-child{border-top:0}
.sentence{margin:0 0 6px}
.check{margin:0;font-size:13px;color:var(--muted)}
.check a{display:inline-block;margin-right:12px;max-width:100%;overflow-wrap:anywhere}
pre{margin:6px 0 0;padding:8px 10px;background:var(--wash);border-radius:6px;font:12px/1.5 ui-monospace,"SF Mono",Menlo,Consolas,monospace;overflow-x:auto;max-width:100%}
details{margin-top:16px;font-size:14px}
summary{cursor:pointer;color:var(--muted)}
footer{margin-top:48px;padding-top:16px;border-top:1px solid var(--seam);font-size:13px;color:var(--muted)}
footer dl.meta{font-size:13px}
@media (max-width:480px){main{padding:24px 16px 48px}h1{font-size:24px}dl.meta{grid-template-columns:1fr;gap:0}dl.meta dd{margin-bottom:8px}}
`.trim();

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function linked(value: Cell): string {
  return value.link ? `<a href="${escapeHtml(value.link)}" rel="noreferrer">${escapeHtml(value.text)}</a>` : escapeHtml(value.text);
}

function meta(rows: ReadonlyArray<{ label: string; value: string }>): string {
  return `<dl class="meta">${rows.map((row) => `<dt>${escapeHtml(row.label)}</dt><dd>${escapeHtml(row.value)}</dd>`).join("")}</dl>`;
}

export function renderFactsHtml(report: OrgFactsReport): string {
  const view = reportView(report);
  const out: string[] = [];
  out.push(
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(`${LABELS.eyebrow}: ${view.title}`)}</title>`,
    `<style>${CSS}</style>`,
    "</head>",
    "<body>",
    "<main>",
    "<header>",
    `<p class="eyebrow">${escapeHtml(LABELS.eyebrow)}</p>`,
    `<h1>${escapeHtml(view.title)}</h1>`,
    meta(view.header),
    `<h3>${escapeHtml(LABELS.logins)}</h3>`,
    `<ul class="plain">${view.logins.map((row) => `<li>${linked(row)}</li>`).join("")}</ul>`,
    ...view.status.map((line) => `<p class="status">${escapeHtml(line)}</p>`),
    "</header>",
  );

  out.push(`<section id="found"><h2>${escapeHtml(SECTION_TITLES.found)}</h2>`);
  if (view.emptyFound) out.push(`<p>${escapeHtml(view.emptyFound)}</p>`);
  for (const family of view.families) {
    out.push(`<h3>${escapeHtml(family.title)}</h3>`);
    if (family.rows.length) {
      out.push(
        '<div class="scroll"><table>',
        `<thead><tr>${LABELS.columns.map((name) => `<th scope="col">${escapeHtml(name)}</th>`).join("")}</tr></thead>`,
        `<tbody>${family.rows.map((row) => `<tr>${row.map((value) => `<td>${linked(value)}</td>`).join("")}</tr>`).join("")}</tbody>`,
        "</table></div>",
      );
    }
    if (family.specs.length) out.push(`<p class="status">${escapeHtml(LABELS.specs)}</p><ul class="plain">${family.specs.map((spec) => `<li>${linked(spec)}</li>`).join("")}</ul>`);
  }
  if (view.skipped.length) {
    out.push(`<details><summary>${escapeHtml(view.skippedTitle)}</summary><ul class="plain">${view.skipped.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul></details>`);
  }
  out.push("</section>");

  out.push(`<section id="facts"><h2>${escapeHtml(SECTION_TITLES.facts)}</h2>`);
  if (view.emptyFacts) out.push(`<p>${escapeHtml(view.emptyFacts)}</p>`);
  for (const group of view.factGroups) {
    out.push(`<h3>${escapeHtml(group.title)}</h3>`, '<ol class="facts">');
    for (const fact of group.facts) {
      out.push(
        "<li>",
        `<p class="sentence">${escapeHtml(fact.sentence)}</p>`,
        `<p class="check">${escapeHtml(SECTION_TITLES.check)}: ${fact.links.map(linked).join(" ")}</p>`,
        ...(fact.curl ? [`<pre>${escapeHtml(fact.curl)}</pre>`] : []),
        "</li>",
      );
    }
    out.push("</ol>");
  }
  if (view.hiddenFacts) out.push(`<p class="status">${escapeHtml(view.hiddenFacts)}</p>`);
  out.push("</section>");

  out.push(`<section id="not-compared"><h2>${escapeHtml(SECTION_TITLES.notCompared)}</h2>`);
  out.push(view.notCompared.length ? `<ul class="plain">${view.notCompared.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>` : `<p>${escapeHtml(LABELS.nothingSkipped)}</p>`);
  out.push("</section>");

  out.push(`<section id="notes"><h2>${escapeHtml(SECTION_TITLES.notes)}</h2><ul class="plain">${view.notes.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul></section>`);

  out.push(`<footer><p class="eyebrow">${escapeHtml(SECTION_TITLES.footer)}</p>${meta(view.footer)}</footer>`);
  out.push("</main>", "</body>", "</html>", "");
  return out.join("\n");
}
