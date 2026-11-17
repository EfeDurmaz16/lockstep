// Markdown and single-file HTML renderings of a FleetReport. The HTML has no
// scripts, no external requests and no images, so it can be mailed or attached.
import type { Evidence, Finding, FleetReport, MatrixRow, Severity, Surface } from "./fleet.js";

function dateOnly(iso: string | undefined): string {
  return iso ? iso.slice(0, 10) : "";
}

function evidenceText(evidence: Evidence, labels: Map<string, string>): string {
  const where = evidence.line > 0 ? `${evidence.file}:${evidence.line}` : evidence.file;
  return `${labels.get(evidence.surface) ?? evidence.surface}: ${where}${evidence.where ? ` (${evidence.where})` : ""}`;
}

function coverage(surface: Surface, report: FleetReport): string {
  return report.matrix.length ? `${Math.round((surface.operations / report.matrix.length) * 100)}%` : "";
}

function releaseText(surface: Surface): string {
  if (surface.kind !== "sdk") return "";
  const release = surface.release;
  if (!release) return surface.package ? "not looked up" : "no manifest found";
  if (release.status !== "ok") return release.status === "not-found" ? `not on ${release.registry}` : `lookup failed (${release.detail ?? "error"})`;
  return `${release.latestVersion ?? "?"} on ${release.registry}, ${dateOnly(release.releasedAt) || "date unknown"}`;
}

const VERDICT_TEXT: Record<FleetReport["summary"]["verdict"], string> = {
  "no-drift": "No drift",
  drift: "Drift found",
  "cannot-judge": "Cannot judge",
};

function mdCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function renderMarkdown(report: FleetReport): string {
  const labels = new Map(report.surfaces.map((surface) => [surface.id, surface.label]));
  const lines: string[] = [];
  lines.push(`# ${report.title}`);
  lines.push("");
  lines.push(`**${VERDICT_TEXT[report.summary.verdict]}.** ${report.summary.reason}`);
  lines.push("");
  lines.push(`${report.summary.operations} operations across ${report.surfaces.length} surfaces; ${report.summary.inEverySurface} are in every surface. Reference: ${report.reference === "majority" ? "majority of SDKs (no spec or docs given)" : report.reference}. Generated ${dateOnly(report.generatedAt)}.`);
  lines.push("");
  lines.push("## Surfaces");
  lines.push("");
  lines.push("| Surface | Kind | Operations | Coverage | Latest release | Release lag | Last commit | Read confidence |");
  lines.push("| --- | --- | ---: | ---: | --- | ---: | --- | --- |");
  for (const surface of report.surfaces) {
    lines.push(
      `| ${mdCell(surface.label)} | ${surface.kind}${surface.languages.length ? ` (${surface.languages.join(", ")})` : ""} | ${surface.operations} | ${coverage(surface, report)} | ${mdCell(releaseText(surface))} | ${surface.releaseLagDays !== undefined ? `${surface.releaseLagDays} d` : ""} | ${dateOnly(surface.lastCommit)} | ${surface.judged ? "" : "**not judged**: "}${surface.confidence ? `${surface.confidence.level} (${surface.confidence.extracted} read, ${surface.confidence.unparsed} unread${surface.confidence.methodRatio !== undefined ? `, ${Math.round(surface.confidence.methodRatio * 100)}% of public methods reached` : ""})` : surface.judged ? "" : mdCell(surface.notJudged ?? "")} |`,
    );
  }
  lines.push("");
  lines.push(`## Findings (${report.findings.length})`);
  lines.push("");
  if (report.findings.length === 0) lines.push("None.");
  for (const finding of report.findings) {
    lines.push(`### ${finding.id} [${finding.severity}] ${finding.title}`);
    lines.push("");
    lines.push(finding.detail);
    if (finding.operations.length > 1) lines.push("", `Operations: ${finding.operations.map((shape) => `\`${shape}\``).join(", ")}`);
    if (finding.evidence.length) {
      lines.push("");
      for (const evidence of finding.evidence.slice(0, 12)) lines.push(`- ${evidenceText(evidence, labels)}`);
      if (finding.evidence.length > 12) lines.push(`- and ${finding.evidence.length - 12} more in the JSON report`);
    }
    lines.push("");
  }
  lines.push("## Matrix");
  lines.push("");
  lines.push(`| Operation | ${report.surfaces.map((surface) => mdCell(surface.label)).join(" | ")} |`);
  lines.push(`| --- | ${report.surfaces.map(() => ":---:").join(" | ")} |`);
  for (const row of report.matrix) {
    lines.push(`| \`${row.verb} ${row.path}\` | ${report.surfaces.map((surface) => (row.cells[surface.id]?.present ? "yes" : "**missing**")).join(" | ")} |`);
  }
  if (report.notes.length) {
    lines.push("", "## Notes", "");
    for (const note of report.notes) lines.push(`- ${note}`);
  }
  return `${lines.join("\n")}\n`;
}

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const SEVERITY_LABEL: Record<Severity, string> = { high: "High", medium: "Medium", low: "Low", info: "Note" };

// Contrast on #FDFDFD: ink #111 19:1, secondary #55575C 7.2:1, tertiary #6B6E75 5.0:1,
// accent text #1E56F0 5.4:1, danger #A5341E 6.6:1. Structure reads without color:
// a missing cell is a word, a present cell is a filled mark.
const CSS = `
:root{--ground:#FDFDFD;--surface:#FFF;--sunk:#F1F1F1;--line:#E8E8E8;--ink:#111214;--ink2:#55575C;--ink3:#6B6E75;--accent:#1E56F0;--wash:#EEF3FF;--danger:#A5341E;--danger-wash:rgba(165,52,30,.10)}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ground);color:var(--ink);font:400 15px/1.5 Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-feature-settings:"tnum"}
main{max-width:1120px;margin:0 auto;padding:40px 20px 72px}
h1,h2,.eyebrow,.num,.when{font-family:"Space Grotesk",Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
h1{font-size:28px;line-height:1.2;font-weight:600;margin:0 0 8px;letter-spacing:-.01em}
h2{font-size:13px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--ink2);margin:48px 0 16px}
p{margin:0}
.eyebrow{font-size:13px;font-weight:500;color:var(--ink2);margin-bottom:8px}
.lede{color:var(--ink2);max-width:72ch}
.verdict{display:inline-block;font-weight:600;color:var(--ink)}
.verdict.drift{color:var(--danger)}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:24px;margin-top:32px;padding-top:24px;border-top:1px solid var(--line)}
.stat .num{font-size:36px;line-height:1.1;font-weight:600;letter-spacing:-.02em}
.stat .label{color:var(--ink2);font-size:13px;margin-top:4px}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid var(--line);border-radius:12px;background:var(--surface)}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;padding:10px 14px;border-bottom:1px solid var(--line);vertical-align:top;white-space:nowrap}
tr:last-child td{border-bottom:0}
th{font-weight:500;color:var(--ink2);font-size:13px;background:var(--surface);position:sticky;top:0}
td.n,th.n{text-align:right}
td.wrap{white-space:normal;min-width:180px}
.sub{color:var(--ink3);font-size:13px}
code,.op{font-family:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px}
.verb{display:inline-block;min-width:52px;color:var(--ink2);font-weight:500}
.finding{padding:20px 0;border-bottom:1px solid var(--line)}
.finding:first-of-type{border-top:1px solid var(--line)}
.finding h3{font-size:16px;line-height:1.4;font-weight:600;margin:0 0 6px;overflow-wrap:anywhere}
.finding p{color:var(--ink2);max-width:80ch}
.meta{display:flex;gap:12px;align-items:baseline;font-size:13px;color:var(--ink3);margin-bottom:6px}
.sev{font-weight:600;color:var(--ink2)}
.sev.high{color:var(--danger)}
details{margin-top:10px}
summary{cursor:pointer;color:var(--accent);font-size:13px;font-weight:500;width:fit-content}
summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
details ul{margin:8px 0 0;padding:0;list-style:none}
details li{font-size:13px;color:var(--ink2);padding:3px 0;overflow-wrap:anywhere}
details li b{font-weight:500;color:var(--ink)}
.matrix td.cell,.matrix th.cell{text-align:center}
.matrix td.miss{background:var(--danger-wash);color:var(--danger);font-weight:500;font-size:12px}
.matrix td.has{color:var(--ink)}
.matrix tr.group td{background:var(--sunk);font-weight:500;color:var(--ink2);font-size:13px;padding:6px 14px}
.matrix td:first-child,.matrix th:first-child{position:sticky;left:0;background:var(--surface);box-shadow:1px 0 0 var(--line)}
.matrix tr.group td:first-child{background:var(--sunk)}
.notes{color:var(--ink2);font-size:13px;padding-left:18px;max-width:90ch}
.notes li{margin:4px 0}
footer{margin-top:48px;color:var(--ink3);font-size:13px}
@media (max-width:720px){main{padding:24px 16px 56px}h1{font-size:22px}.stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:20px 16px}.stat .num{font-size:28px}th,td{padding:8px 10px}.matrix td:first-child,.matrix th:first-child{max-width:190px;white-space:normal;overflow-wrap:anywhere}}
`;

function findingHtml(finding: Finding, labels: Map<string, string>): string {
  const evidence = finding.evidence.length
    ? `<details><summary>Evidence (${finding.evidence.length})</summary><ul>${finding.evidence
        .map((item) => `<li><b>${esc(labels.get(item.surface) ?? item.surface)}</b> <code>${esc(item.line > 0 ? `${item.file}:${item.line}` : item.file)}</code>${item.where ? ` ${esc(item.where.slice(0, 140))}` : ""}</li>`)
        .join("")}</ul></details>`
    : "";
  const operations = finding.operations.length > 1 ? `<details><summary>Operations (${finding.operations.length})</summary><ul>${finding.operations.map((shape) => `<li><code>${esc(shape)}</code></li>`).join("")}</ul></details>` : "";
  return `<article class="finding"><div class="meta"><span>${finding.id}</span><span class="sev ${finding.severity}">${SEVERITY_LABEL[finding.severity]}</span><span>${esc(finding.kind.replace(/-/g, " "))}</span></div><h3>${esc(finding.title)}</h3><p>${esc(finding.detail)}</p>${operations}${evidence}</article>`;
}

function groupOf(row: MatrixRow): string {
  const segments = row.shape.split(" ")[1]!.split("/").filter((segment) => segment && segment !== "{}");
  return `/${segments[0] ?? ""}`;
}

export function renderHtml(report: FleetReport): string {
  const labels = new Map(report.surfaces.map((surface) => [surface.id, surface.label]));
  const counts = report.summary.findings;
  const surfaceRows = report.surfaces
    .map((surface) => {
      const lag = surface.releaseLagDays !== undefined ? `${surface.releaseLagDays} d` : "";
      const unreleased = surface.unreleasedDays && surface.unreleasedDays > 30 ? `<div class="sub">${surface.unreleasedDays} d of unreleased commits</div>` : "";
      return `<tr><td><b>${esc(surface.label)}</b><div class="sub">${esc(surface.kind)}${surface.languages.length ? `, ${esc(surface.languages.join(", "))}` : ""}</div></td><td class="n">${surface.operations}<div class="sub">${coverage(surface, report)} of all</div></td><td>${esc(releaseText(surface))}${unreleased}</td><td class="n when">${lag}</td><td class="when">${dateOnly(surface.lastCommit)}</td><td>${surface.judged ? "" : `<b>not judged</b><div class="sub">${esc(surface.notJudged ?? "")}</div>`}${surface.confidence ? `${esc(surface.confidence.level)}<div class="sub">${surface.confidence.extracted} read, ${surface.confidence.unparsed} unread${surface.confidence.methodRatio !== undefined ? `, ${Math.round(surface.confidence.methodRatio * 100)}% of public methods reached` : ""}</div>` : ""}</td></tr>`;
    })
    .join("");
  let lastGroup = "";
  const matrixRows = report.matrix
    .map((row) => {
      const group = groupOf(row);
      const header = group !== lastGroup ? `<tr class="group"><td colspan="${report.surfaces.length + 1}">${esc(group)}</td></tr>` : "";
      lastGroup = group;
      const cells = report.surfaces
        .map((surface) => {
          const cell = row.cells[surface.id];
          if (!cell?.present) return `<td class="cell miss">missing</td>`;
          const first = cell.evidence[0];
          const title = first ? `${first.file}${first.line > 0 ? `:${first.line}` : ""}` : "";
          return `<td class="cell has" title="${esc(title)}"><span aria-label="present">&#9679;</span></td>`;
        })
        .join("");
      return `${header}<tr><td class="op"><span class="verb">${row.verb}</span>${esc(row.path)}</td>${cells}</tr>`;
    })
    .join("");
  const findings = report.findings.length ? report.findings.map((finding) => findingHtml(finding, labels)).join("") : `<p class="lede">No findings.</p>`;
  const notes = report.notes.length ? `<h2>Limits of this run</h2><ul class="notes">${report.notes.map((note) => `<li>${esc(note)}</li>`).join("")}</ul>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(report.title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<div class="eyebrow">Fleet drift report, ${dateOnly(report.generatedAt)}</div>
<h1>${esc(report.title)}</h1>
<p class="lede"><span class="verdict ${report.summary.verdict === "drift" ? "drift" : ""}">${VERDICT_TEXT[report.summary.verdict]}.</span> ${esc(report.summary.reason)} Compared against ${report.reference === "majority" ? "the majority of SDKs, because no spec or docs were given" : `the ${report.reference}`}.</p>
<section class="stats" aria-label="Summary">
<div class="stat"><div class="num">${report.summary.operations}</div><div class="label">operations seen</div></div>
<div class="stat"><div class="num">${report.summary.inEverySurface}</div><div class="label">in every surface</div></div>
<div class="stat"><div class="num">${counts.high}</div><div class="label">high findings</div></div>
<div class="stat"><div class="num">${counts.medium + counts.low}</div><div class="label">medium and low</div></div>
</section>
<h2>Surfaces</h2>
<div class="scroll"><table><thead><tr><th>Surface</th><th class="n">Operations</th><th>Latest release</th><th class="n">Release lag</th><th>Last commit</th><th>Read confidence</th></tr></thead><tbody>${surfaceRows}</tbody></table></div>
<h2>Findings, most important first</h2>
${findings}
<h2>Operation by surface</h2>
<div class="scroll"><table class="matrix"><thead><tr><th>Operation</th>${report.surfaces.map((surface) => `<th class="cell">${esc(surface.label)}</th>`).join("")}</tr></thead><tbody>${matrixRows}</tbody></table></div>
${notes}
<footer>Read statically from source and public registries. Nothing was installed or executed. Schema ${report.schema}.</footer>
</main>
</body>
</html>
`;
}
