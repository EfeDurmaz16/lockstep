import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadAuditConfig,
  runAudit,
  writeAuditFolder,
  type AuditResult,
} from "../src/audit.js";
import { parseOpenApi } from "./helpers/compat.js";

function traceFile(out: string, scenario: string): string {
  const name = readdirSync(join(out, "traces")).find((entry) => entry === `${scenario}.json` || entry.startsWith(`${scenario}-`));
  if (!name) throw new Error(`no trace for ${scenario} in ${join(out, "traces")}`);
  return join(out, "traces", name);
}


const SPEC = [
  "openapi: 3.0.3",
  "info: { title: Output Hygiene, version: '1' }",
  "paths: {}",
  "",
].join("\n");

function resultOf(specPath: string): AuditResult {
  const ir = parseOpenApi(specPath, SPEC);
  return {
    name: "Output Hygiene",
    mode: "static",
    date: "2026-08-30",
    ir,
    operations: ir.source.operationCount,
    resources: ir.resources.length,
    auth: ir.auth,
    generated: false,
    tsCompile: true,
    pyCompile: true,
    packages: [],
    runs: [],
    findings: [],
  };
}

describe("audit output hygiene", () => {
  it("removes stale managed evidence and reproduces the loaded config", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-output-"));
    const specPath = join(root, "openapi.yaml");
    const configPath = join(root, "customer audit's.yaml");
    const out = join(root, "out");
    writeFileSync(specPath, SPEC);
    writeFileSync(
      configPath,
      [
        "name: Output Hygiene",
        "mode: static",
        "spec: ./openapi.yaml",
        "",
      ].join("\n"),
    );
    const config = loadAuditConfig(configPath);
    writeAuditFolder(out, resultOf(specPath), SPEC, {}, config);
    for (const folder of ["findings", "traces", "scenarios", "ci", "artifacts"]) {
      mkdirSync(join(out, folder), { recursive: true });
      writeFileSync(join(out, folder, "stale.txt"), "stale\n");
    }

    writeAuditFolder(out, resultOf(specPath), SPEC, {}, config);

    expect(readdirSync(join(out, "findings"))).toEqual([]);
    expect(readdirSync(join(out, "traces"))).toEqual([]);
    expect(readdirSync(join(out, "scenarios"))).toEqual([]);
    expect(existsSync(join(out, "artifacts"))).toBe(false);
    expect(existsSync(join(out, "ci", "stale.txt"))).toBe(false);
    expect(existsSync(join(out, ".lockstep-audit.json"))).toBe(true);
    const reproduce = readFileSync(join(out, "reproduce.sh"), "utf8");
    const hint = basename(configPath).replaceAll("'", `'\"'\"'`);
    expect(reproduce).toContain(`CONFIG='${hint}'`);
    expect(reproduce).not.toContain(root);
    expect(reproduce).not.toContain("examples/harbor/audit.json");
  });

  it("refuses to clean a non-empty directory Lockstep does not own", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-unowned-"));
    const specPath = join(root, "openapi.yaml");
    const out = join(root, "project");
    const unrelated = join(out, "ci", "keep.txt");
    writeFileSync(specPath, SPEC);
    mkdirSync(join(out, "ci"), { recursive: true });
    writeFileSync(unrelated, "keep\n");

    expect(() =>
      writeAuditFolder(
        out,
        resultOf(specPath),
        SPEC,
        {},
        { name: "Output Hygiene", mode: "static", spec: specPath },
      )
    ).toThrow(/no Lockstep ownership marker/);
    expect(readFileSync(unrelated, "utf8")).toBe("keep\n");
  });

  it("rejects token environment names that are unsafe in reproduce.sh", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-token-env-"));
    const specPath = join(root, "openapi.yaml");
    const configPath = join(root, "lockstep.yaml");
    writeFileSync(specPath, SPEC);
    writeFileSync(
      configPath,
      [
        "name: Output Hygiene",
        "mode: static",
        "spec: ./openapi.yaml",
        'tokenEnv: "TOKEN}; touch injected; #"',
        "",
      ].join("\n"),
    );

    expect(() => loadAuditConfig(configPath)).toThrow(/shell-safe environment variable name/);
  });

  it("rejects scalar redaction key configuration instead of silently disabling it", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-redact-config-"));
    const specPath = join(root, "openapi.yaml");
    const configPath = join(root, "lockstep.yaml");
    writeFileSync(specPath, SPEC);
    writeFileSync(
      configPath,
      [
        "name: Output Hygiene",
        "mode: static",
        "spec: ./openapi.yaml",
        "redactExtraKeys: email",
        "",
      ].join("\n"),
    );

    expect(() => loadAuditConfig(configPath)).toThrow(/redactExtraKeys must be an array of non-empty strings/);
  });

  it("does not infer output ownership from legacy-looking filenames", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-legacy-lookalike-"));
    const specPath = join(root, "openapi.yaml");
    const out = join(root, "unowned-report");
    const files = ["report.json", "README.md", "EXECUTIVE.md", "FINDINGS.md", "matrix.md", "keep-user-data.txt"];
    writeFileSync(specPath, SPEC);
    mkdirSync(out);
    for (const name of files) writeFileSync(join(out, name), `unrelated ${name}\n`);

    expect(() =>
      writeAuditFolder(
        out,
        resultOf(specPath),
        SPEC,
        {},
        { name: "Output Hygiene", mode: "static", spec: specPath },
      )
    ).toThrow(/no Lockstep ownership marker/);
    for (const name of files) {
      expect(readFileSync(join(out, name), "utf8")).toBe(`unrelated ${name}\n`);
    }
  });

  it("keeps the previous bundle and removes staging when a rewrite fails", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-atomic-"));
    const specPath = join(root, "openapi.yaml");
    const scenarioPath = join(root, "invalid.yaml");
    const out = join(root, "out");
    writeFileSync(specPath, SPEC);
    writeFileSync(scenarioPath, "scenarios: [\n");
    const result = resultOf(specPath);
    const config = { name: "Output Hygiene", mode: "static" as const, spec: specPath };
    writeAuditFolder(out, result, SPEC, {}, config);
    const previous = readFileSync(join(out, "report.json"), "utf8");

    expect(() =>
      writeAuditFolder(out, result, SPEC, {}, { ...config, scenarios: scenarioPath })
    ).toThrow();
    expect(readFileSync(join(out, "report.json"), "utf8")).toBe(previous);
    expect(readdirSync(root).filter((name) => name.startsWith(".out.tmp-"))).toEqual([]);
  });

  it("removes generated execution temp files when final output is rejected", async () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-generated-cleanup-"));
    const specPath = join(root, "openapi.yaml");
    const out = join(root, "unowned");
    writeFileSync(specPath, SPEC);
    mkdirSync(out);
    writeFileSync(join(out, "keep.txt"), "keep\n");
    const generatedPrefix = `lockstep-audit-generated-${process.pid}-`;
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith(generatedPrefix)).sort();

    await expect(
      runAudit(
        { name: "Output Hygiene", mode: "static", spec: specPath, includeGenerated: true },
        { out },
      ),
    ).rejects.toThrow(/no Lockstep ownership marker/);

    const after = readdirSync(tmpdir()).filter((name) => name.startsWith(generatedPrefix)).sort();
    expect(after).toEqual(before);
    expect(readFileSync(join(out, "keep.txt"), "utf8")).toBe("keep\n");
  });

  it("refuses omitted operations before generating or executing audit artifacts", async () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-omitted-"));
    const specPath = join(root, "openapi.yaml");
    writeFileSync(
      specPath,
      [
        "openapi: 3.1.0",
        "info: { title: Range, version: '1' }",
        "paths:",
        "  /jobs:",
        "    post:",
        "      operationId: createJob",
        "      responses:",
        "        '2XX': { description: accepted }",
        "",
      ].join("\n"),
    );
    const pythonPrefix = `lockstep-audit-python-${process.pid}-`;
    const generatedPrefix = `lockstep-audit-generated-${process.pid}-`;
    const before = readdirSync(tmpdir())
      .filter((name) => name.startsWith(pythonPrefix) || name.startsWith(generatedPrefix))
      .sort();

    await expect(runAudit({ name: "Range", mode: "static", spec: specPath })).rejects.toThrow(
      /POST \/jobs - success response range 2XX is not supported; exact success status required/,
    );

    const after = readdirSync(tmpdir())
      .filter((name) => name.startsWith(pythonPrefix) || name.startsWith(generatedPrefix))
      .sort();
    expect(after).toEqual(before);

    const waived = await runAudit({
      name: "Range",
      mode: "static",
      spec: specPath,
      overlay: { waiveOmissions: ["POST /jobs"] },
    });
    expect(waived.waivedOmissions).toEqual([
      "POST /jobs - success response range 2XX is not supported; exact success status required",
    ]);
  }, 120_000);

  it("uses the run clock instead of a hard-coded audit date", async () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-date-"));
    const specPath = join(root, "openapi.yaml");
    writeFileSync(specPath, SPEC);
    const pythonPrefix = `lockstep-audit-python-${process.pid}-`;
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith(pythonPrefix)).sort();

    const result = await runAudit(
      { name: "Output Hygiene", mode: "static", spec: specPath },
      { now: () => new Date("2031-04-05T23:59:58.000Z") },
    );

    expect(result.date).toBe("2031-04-05");
    const after = readdirSync(tmpdir()).filter((name) => name.startsWith(pythonPrefix)).sort();
    expect(after).toEqual(before);
  });

  it("applies configured redaction key names to written findings", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-extra-keys-"));
    const specPath = join(root, "openapi.yaml");
    const scenarioPath = join(root, "scenarios.yaml");
    const out = join(root, "out");
    writeFileSync(specPath, SPEC);
    writeFileSync(
      scenarioPath,
      [
        "email: person@example.test",
        "amount: 4200",
        "account_id: acct_private",
        "",
      ].join("\n"),
    );
    const result = resultOf(specPath);
    result.findings.push({
      id: "F01",
      title: "published client returned private fields",
      severity: "high",
      class: "client",
      client: "Published SDK",
      step: "read account",
      cause: "response shape differs",
      expected: { email: "person@example.test", amount: 4200 },
      observed: { account_id: "acct_private" },
      impact: "buyer-visible mismatch",
      reproduce: "lockstep audit",
      confidence: "high",
    });

    writeAuditFolder(
      out,
      result,
      SPEC,
      {},
      {
        name: "Output Hygiene",
        mode: "static",
        spec: specPath,
        scenarios: scenarioPath,
        redactExtraKeys: ["email", "amount", "account_id"],
      },
    );

    for (const path of [
      join(out, "report.json"),
      join(out, "FINDINGS.md"),
      join(out, "findings", "f01.md"),
      join(out, "report.html"),
      join(out, "scenarios", "used.yaml"),
    ]) {
      const text = readFileSync(path, "utf8");
      expect(text, path).not.toContain("person@example.test");
      expect(text, path).not.toContain("4200");
      expect(text, path).not.toContain("acct_private");
      expect(text, path).toContain("[REDACTED]");
    }
  });

  it("redacts a configured key that names a payload boundary", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-payload-boundary-"));
    const specPath = join(root, "openapi.yaml");
    const out = join(root, "out");
    writeFileSync(specPath, SPEC);
    const result = resultOf(specPath);
    result.runs.push({
      scenario: "boundary",
      steps: [
        {
          operation: "getThing",
          body: { inner: "STEP_BODY_SECRET" },
          args: { inner: "ARGS_SECRET" },
          query: { inner: "STEP_QUERY_SECRET" },
          headers: { inner: "STEP_HEADER_SECRET" },
        },
      ] as never,
      report: {
        ok: true,
        oracle: "http",
        observations: [
          {
            surface: "http",
            step: "boundary",
            ok: true,
            value: { inner: "OBS_VALUE_SECRET" },
            request: { method: "GET", url: "http://example.test/", headers: {}, body: { inner: "REQ_BODY_SECRET" } },
            response: { status: 200, headers: {}, body: { inner: "RESP_BODY_SECRET" } },
          },
        ],
        mismatches: [],
      },
    } as never);

    writeAuditFolder(out, result, SPEC, {}, {
      name: "Output Hygiene",
      mode: "static",
      spec: specPath,
      redactExtraKeys: ["body", "args", "query", "headers", "value"],
    });

    const trace = readFileSync(traceFile(out, "boundary"), "utf8");
    for (const secret of [
      "STEP_BODY_SECRET",
      "ARGS_SECRET",
      "STEP_QUERY_SECRET",
      "STEP_HEADER_SECRET",
      "OBS_VALUE_SECRET",
      "REQ_BODY_SECRET",
      "RESP_BODY_SECRET",
    ]) {
      expect(trace, secret).not.toContain(secret);
    }
    expect(JSON.parse(trace).report.observations).toHaveLength(1);
  });

  it("redacts a configured key that collides with an audit envelope field", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-audit-envelope-collision-"));
    const specPath = join(root, "openapi.yaml");
    const out = join(root, "out");
    writeFileSync(specPath, SPEC);
    const result = resultOf(specPath);
    result.runs.push({
      scenario: "read account",
      steps: [],
      report: {
        ok: true,
        oracle: "http",
        observations: [
          { surface: "http", step: "read account", ok: true, value: { report: "acct_private" } },
        ],
        mismatches: [],
      },
    });

    writeAuditFolder(out, result, SPEC, {}, {
      name: "Output Hygiene",
      mode: "static",
      spec: specPath,
      redactExtraKeys: ["report"],
    });

    const trace = readFileSync(traceFile(out, "read-account"), "utf8");
    expect(trace).not.toContain("acct_private");
    expect(trace).toContain("[REDACTED]");
    expect(JSON.parse(trace).report.observations).toHaveLength(1);
    expect(readFileSync(join(out, "EXECUTIVE.md"), "utf8")).toContain("Scenarios: 1");
  });
});
