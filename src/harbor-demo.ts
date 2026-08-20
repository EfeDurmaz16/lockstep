import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startHarborServer } from "../examples/harbor/server.js";
import { loadAuditConfig, runAudit, type AuditFinding, type AuditResult } from "./audit.js";
import { packageRoot } from "./project.js";

export interface HarborDemo {
  before: AuditResult;
  after: AuditResult;
  url: string;
}

export interface HarborDemoSlice {
  name: string;
  date: string;
  findings: Pick<AuditFinding, "severity" | "id" | "title" | "step" | "cause">[];
  runs: { length: number };
}

export function renderHarborDemoHtml(before: HarborDemoSlice, after: HarborDemoSlice): string {
  const findingRows = before.findings
    .map(
      (finding) =>
        `<tr><td>${escape(finding.severity)}</td><td>${escape(finding.step)}</td><td>${escape(finding.cause)}</td></tr>`,
    )
    .join("");
  const afterRows = after.findings
    .map(
      (finding) =>
        `<tr><td>${escape(finding.severity)}</td><td>${escape(finding.step)}</td><td>${escape(finding.cause)}</td></tr>`,
    )
    .join("");
  const afterBody = `<p class="${after.findings.length ? "fail" : "ok"}">${after.findings.length} findings on ${after.runs.length} scenarios.${
    after.findings.length === 0 ? " Published Python matches HTTP on these scenarios." : ""
  }</p>${
    afterRows
      ? `<table><thead><tr><th>Severity</th><th>Step</th><th>Cause</th></tr></thead><tbody>${afterRows}</tbody></table>`
      : ""
  }`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Harbor before / after</title>
  <style>
    :root { --ink:#1f1f1f; --muted:#6f6f6f; --seam:#d8d8d8; --canvas:#fdfdfd; --danger:#a5341e; --ok:#2f6340; }
    * { box-sizing: border-box; }
    body { margin:0; background:var(--canvas); color:var(--ink); font:18px/1.45 ui-sans-serif, system-ui, sans-serif; }
    main { max-width: 920px; padding: 40px 28px 64px; }
    h1 { font-size: 40px; letter-spacing:-0.03em; margin: 0 0 8px; }
    .muted { color: var(--muted); }
    .nums { display:grid; grid-template-columns:repeat(4,1fr); border:1px solid var(--seam); margin: 28px 0; }
    .nums div { padding:18px; border-right:1px solid var(--seam); }
    .nums div:last-child { border-right:0; }
    .num { font-size:36px; margin:0; font-variant-numeric:tabular-nums; }
    table { width:100%; border-collapse:collapse; }
    th,td { text-align:left; padding:8px 0; border-bottom:1px solid var(--seam); }
    .ok { color: var(--ok); }
    .fail { color: var(--danger); }
  </style>
</head>
<body>
  <main>
    <p class="muted">LOCKSTEP · REFERENCE DEMO</p>
    <h1>Harbor before / after</h1>
    <p>Lockstep reference environment. Not a customer. ${escape(before.date)}.</p>
    <p class="muted">Regenerate with <code>lockstep audit --demo</code>. Numbers below are the finding counts from that run.</p>
    <div class="nums">
      <div><p class="num fail">${before.findings.length}</p><p class="muted">before findings</p></div>
      <div><p class="num ok">${after.findings.length}</p><p class="muted">after findings</p></div>
      <div><p class="num">${before.runs.length}</p><p class="muted">before scenarios</p></div>
      <div><p class="num">${after.runs.length}</p><p class="muted">after scenarios</p></div>
    </div>
    <h2>Before</h2>
    <p class="fail">${before.findings.length} findings on ${before.runs.length} scenarios.</p>
    <table>
      <thead><tr><th>Severity</th><th>Step</th><th>Cause</th></tr></thead>
      <tbody>${findingRows}</tbody>
    </table>
    <h2>After</h2>
    ${afterBody}
    <p class="muted">${escape(before.name)}. HTTP is the oracle. This page does not invent counts.</p>
  </main>
</body>
</html>
`;
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function surfaceLine(result: AuditResult, needle: string): string {
  const n = result.findings.filter((finding) => finding.client.includes(needle)).length;
  return n ? `FAIL (${n} findings)` : "PASS";
}

export async function runHarborDemo(outRoot = resolve(process.cwd(), "lockstep-audit"), fixtureRoot = packageRoot()): Promise<HarborDemo> {
  const server = await startHarborServer(0);
  const config = loadAuditConfig(join(fixtureRoot, "examples/harbor/audit.json"));
  const beforeDir = resolve(outRoot, "harbor-before");
  const afterDir = resolve(outRoot, "harbor-after");
  mkdirSync(beforeDir, { recursive: true });
  mkdirSync(afterDir, { recursive: true });

  const before = await runAudit(config, {
    baseUrl: server.url,
    token: server.token,
    out: beforeDir,
  });
  before.before = { ok: before.findings.length === 0, findings: before.findings.length };

  const fixed = {
    ...config,
    clients: config.clients?.map((client) =>
      client.id === "published-py"
        ? { ...client, id: "published-py-fixed", label: "Published Python 0.1.1", path: join(fixtureRoot, "examples/harbor/clients/python-fixed/sdk.py"), version: "0.1.1" }
        : client,
    ),
  };
  const after = await runAudit(fixed, {
    baseUrl: server.url,
    token: server.token,
    out: afterDir,
  });
  after.after = { ok: after.findings.length === 0, findings: after.findings.length };
  after.before = { ok: false, findings: before.findings.length };

  const website = resolve(outRoot, "apps/web/public/audit/example");
  if (existsSync(resolve(outRoot, "apps/web"))) {
    mkdirSync(website, { recursive: true });
    copyFileSync(resolve(beforeDir, "report.html"), resolve(website, "index.html"));
  }

  writeFileSync(resolve(outRoot, "harbor-demo.html"), renderHarborDemoHtml(before, after));
  writeFileSync(
    resolve(outRoot, "harbor-before-after.md"),
    [
      "# Harbor before / after",
      "",
      "Lockstep reference environment. Not a customer.",
      "",
      "| | Before | After |",
      "| --- | --- | --- |",
      `| Published TypeScript | ${surfaceLine(before, "Published TypeScript")} | ${surfaceLine(after, "Published TypeScript")} |`,
      `| Published Python | ${surfaceLine(before, "Published Python")} | ${surfaceLine(after, "Published Python")} |`,
      `| Scenarios | ${before.runs.length} | ${after.runs.length} |`,
      "",
      "Before findings:",
      "",
      ...before.findings.map((finding) => `- ${finding.severity} ${finding.step}: ${finding.cause}`),
      "",
      "Regenerate: `lockstep audit --demo`.",
      "",
    ].join("\n"),
  );

  await server.close();
  return { before, after, url: server.url };
}
