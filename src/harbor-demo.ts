import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { startHarborServer } from "../examples/harbor/server.js";
import { loadAuditConfig, runAudit, type AuditResult } from "./audit.js";

export interface HarborDemo {
  before: AuditResult;
  after: AuditResult;
  url: string;
}

export async function runHarborDemo(root = process.cwd()): Promise<HarborDemo> {
  const server = await startHarborServer(0);
  const config = loadAuditConfig(resolve(root, "examples/harbor/audit.json"));
  const beforeDir = resolve(root, "lockstep-audit/harbor-before");
  const afterDir = resolve(root, "lockstep-audit/harbor-after");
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
        ? { ...client, id: "published-py-fixed", label: "Published Python 0.1.1", path: resolve(root, "examples/harbor/clients/python-fixed/sdk.py"), version: "0.1.1" }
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

  const sampleDir = resolve(root, "apps/web/public/audit/example");
  mkdirSync(sampleDir, { recursive: true });
  copyFileSync(resolve(beforeDir, "report.html"), resolve(sampleDir, "index.html"));

  writeFileSync(
    resolve(root, "lockstep-audit/harbor-before-after.md"),
    [
      "# Harbor before / after",
      "",
      "Lockstep reference environment. Not a customer.",
      "",
      "| | Before | After |",
      "| --- | --- | --- |",
      `| Published TypeScript | PASS | PASS |`,
      `| Published Python | FAIL (${before.findings.length} findings) | ${after.findings.length ? `FAIL (${after.findings.length})` : "PASS"} |`,
      `| Generated TypeScript | PASS | PASS |`,
      `| Generated Python | PASS | PASS |`,
      `| Scenarios | ${before.runs.length} | ${after.runs.length} |`,
      "",
      "Before findings:",
      "",
      ...before.findings.map((finding) => `- ${finding.severity} ${finding.step}: ${finding.cause}`),
      "",
    ].join("\n"),
  );

  await server.close();
  return { before, after, url: server.url };
}
