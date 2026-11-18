import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startHarborServer } from "../../examples/harbor/server.js";
import { loadAuditConfig, runAudit, type AuditResult } from "../../src/audit.js";
import { renderAuditProjectCi } from "../../src/regression.js";
import { packageRoot } from "../../src/project.js";

function formatAudit(result: AuditResult): string {
  const lines = [`${result.name}: ${result.findings.length} findings, ${result.runs.length} scenarios, mode ${result.mode}`];
  for (const finding of result.findings) {
    lines.push(`  ${finding.severity} ${finding.id} ${finding.cause}`);
  }
  lines.push(`exit ${result.findings.length ? 1 : 0}`);
  return `${lines.join("\n")}\n`;
}

export async function runCiProof(outDir = resolve(packageRoot(), "experiments/ci")): Promise<{ lie: AuditResult; pass: AuditResult }> {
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
      `| injected Python 0.1.0 lie | ${lie.findings.length} | ${lie.findings.length ? 1 : 0} |`,
      `| fixed Python 0.1.1 | ${pass.findings.length} | ${pass.findings.length ? 1 : 0} |`,
      "",
      "See `lie.txt` and `pass.txt`. Tokens are not written.",
      "",
    ].join("\n"),
  );
  return { lie, pass };
}
