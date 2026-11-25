import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startHarborServer } from "../../examples/harbor/server.js";
import { loadAuditConfig, runAudit, type AuditRun } from "../../src/audit.js";
import { renderAuditProjectCi } from "../../src/regression.js";
import { packageRoot } from "../../src/project.js";
import { judgeEngine } from "../../src/exit-policy.js";

/** Findings that fail the audit: the ones the engine's verdict lists as gating. */
export function failing(run: AuditRun): AuditRun["verdict"]["findings"] {
  return run.verdict.findings.filter((finding) => run.verdict.gating.includes(finding.fingerprint));
}

function formatAudit(run: AuditRun): string {
  const found = failing(run);
  const lines = [`${run.config.name}: ${found.length} findings that fail the audit, result ${run.verdict.result}, target ${run.target}`];
  for (const finding of found) lines.push(`  ${finding.severity} ${finding.code} ${finding.claim}`);
  lines.push(`exit ${judgeEngine("audit", run.verdict).exit}`);
  return `${lines.join("\n")}\n`;
}

export async function runCiProof(outDir = resolve(packageRoot(), "experiments/ci")): Promise<{ lie: AuditRun; pass: AuditRun }> {
  const root = packageRoot();
  const server = await startHarborServer(0);
  const config = loadAuditConfig(join(root, "examples/harbor/lockstep.yaml"));
  const lie = await runAudit(config, { baseUrl: server.url, token: server.token });
  const pass = await runAudit(
    {
      ...config,
      clients: config.clients?.map((client) =>
        client.id === "published-py"
          ? {
              ...client,
              path: join(root, "examples/harbor/clients/python-fixed/sdk.py"),
              label: "Published Python 0.1.1",
            }
          : client,
      ),
    },
    { baseUrl: server.url, token: server.token },
  );
  await server.close();
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "lockstep.yml"), renderAuditProjectCi(config));
  writeFileSync(join(outDir, "lie.txt"), formatAudit(lie));
  writeFileSync(join(outDir, "pass.txt"), formatAudit(pass));
  writeFileSync(
    join(outDir, "SUMMARY.md"),
    [
      "# CI proof",
      "",
      "Scratch execution of the leftover `ci/lockstep.yml` audit job.",
      "Harbor is a reference environment, not a customer.",
      "Docker/`act` was not used. The audit step ran against a local Harbor HTTP server.",
      "",
      `| Run | Findings | Exit |`,
      `| --- | ---: | ---: |`,
      `| injected Python 0.1.0 lie | ${failing(lie).length} | ${judgeEngine("audit", lie.verdict).exit} |`,
      `| fixed Python 0.1.1 | ${failing(pass).length} | ${judgeEngine("audit", pass.verdict).exit} |`,
      "",
      "See `lie.txt` and `pass.txt`. Tokens are not written.",
      "",
    ].join("\n"),
  );
  return { lie, pass };
}
