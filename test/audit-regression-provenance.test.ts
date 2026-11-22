import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  runAudit,
  writeAuditFolder,
  type AuditConfig,
  type AuditFinding,
  type AuditResult,
} from "../src/audit.js";
import { parseOpenApi } from "./helpers/compat.js";
import { compare } from "../src/harness.js";
import {
  captureRegressionInputs,
  createRegressionCandidates,
  renderAuditRegressionCi,
} from "../src/regression.js";
import { isolatedPythonEnv, spawnSyncPython } from "../src/python-floor.js";
import type { ScenarioRun } from "../src/scenario.js";

const SPEC = [
  "openapi: 3.0.3",
  "info: { title: Regression API, version: '1' }",
  "paths:",
  "  /widgets/{id}:",
  "    get:",
  "      operationId: getWidget",
  "      parameters:",
  "        - { in: path, name: id, required: true, schema: { type: string } }",
  "      responses:",
  "        '200':",
  "          description: ok",
  "          content:",
  "            application/json:",
  "              schema:",
  "                type: object",
  "                required: [id, email]",
  "                properties:",
  "                  id: { type: string }",
  "                  email: { type: string }",
  "",
].join("\n");

const SCENARIOS = [
  "name: Regression API",
  "scenarios:",
  "  - id: read-widget",
  "    name: read widget",
  "    steps:",
  "      - id: get-widget",
  "        name: get widget",
  "        operation: getWidget",
  "        args: { id: wid_1 }",
  "",
].join("\n");

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function fixture(): {
  root: string;
  specPath: string;
  configPath: string;
  scenarioPath: string;
  adapterPath: string;
  config: AuditConfig;
  result: AuditResult;
} {
  const root = mkdtempSync(join(tmpdir(), "lockstep-regression-provenance-"));
  const specPath = join(root, "openapi.yaml");
  const configPath = join(root, "lockstep.yaml");
  const scenarioPath = join(root, "scenarios.yaml");
  const adapterPath = join(root, "client", "adapter.ts");
  mkdirSync(join(root, "client"), { recursive: true });
  writeFileSync(specPath, SPEC);
  writeFileSync(scenarioPath, SCENARIOS);
  writeFileSync(adapterPath, "export class PublishedClient {}\n");
  const configText = [
    "name: Regression API",
    "mode: live",
    "spec: ./openapi.yaml",
    "scenarios: ./scenarios.yaml",
    "tokenEnv: LOCKSTEP_TOKEN",
    "",
  ].join("\n");
  writeFileSync(configPath, configText);

  const run: ScenarioRun = {
    scenarioId: "read-widget",
    scenario: "read widget",
    steps: [{
      id: "get-widget",
      name: "get widget",
      operationId: "getWidget",
      args: { id: "wid_1" },
    }],
    report: {
      ok: false,
      oracle: "http",
      observations: [
        {
          surface: "http",
          step: "get widget",
          stepId: "get-widget",
          operationId: "getWidget",
          ok: true,
          status: 200,
          value: { id: "wid_1", email: "person@example.test" },
          request: { method: "GET", url: "https://sandbox.example.test/widgets/wid_1", headers: {} },
          response: { status: 200, headers: {}, body: { id: "wid_1", email: "person@example.test" } },
        },
        {
          surface: "ts",
          step: "get widget",
          stepId: "get-widget",
          operationId: "getWidget",
          ok: true,
          status: 200,
          value: { id: "wid_1", email: null },
          label: "Published TypeScript 1.2.3",
          clientId: "published-ts",
          wire: [{
            method: "GET",
            url: "https://sandbox.example.test/widgets/wid_1",
            requestHeaders: { authorization: "Bearer exact-test-token" },
            status: 200,
            responseHeaders: {},
            responseBody: { id: "wid_1", email: null },
            ms: 1,
          }],
        },
      ],
      mismatches: [{
        step: "get widget",
        stepId: "get-widget",
        operationId: "getWidget",
        surface: "ts",
        expected: { id: "wid_1", email: "person@example.test" },
        observed: { id: "wid_1", email: null },
        cause: "email: expected string, observed null",
        severity: "high",
        label: "Published TypeScript 1.2.3",
        clientId: "published-ts",
        class: "client",
      }],
    },
  };
  const finding: AuditFinding = {
    id: "F01",
    title: "Published TypeScript disagrees on get widget",
    severity: "high",
    class: "client",
    client: "Published TypeScript 1.2.3",
    clientId: "published-ts",
    scenario: "read widget",
    scenarioId: "read-widget",
    step: "get widget",
    stepId: "get-widget",
    operationId: "getWidget",
    cause: "email: expected string, observed null",
    expected: { id: "wid_1", email: "person@example.test" },
    observed: { id: "wid_1", email: null },
    impact: "Breaks integrations.",
    reproduce: "lockstep audit",
    confidence: "high",
  };
  const config: AuditConfig = {
    name: "Regression API",
    mode: "live",
    sourcePath: configPath,
    spec: specPath,
    scenarios: scenarioPath,
    tokenEnv: "LOCKSTEP_TOKEN",
    redactExtraKeys: ["email"],
    clients: [{
      id: "published-ts",
      label: "Published TypeScript 1.2.3",
      language: "ts",
      path: adapterPath,
      className: "PublishedClient",
      kind: "published",
      version: "1.2.3",
      provenance: { ecosystem: "local", artifact: join(root, "client") },
    }],
    regressionCi: {
      installCommand: "npm ci",
      auditCommand: "./node_modules/.bin/lockstep",
      nodeVersion: process.versions.node,
      baseUrlEnv: "LOCKSTEP_BASE_URL",
      baseUrlSecret: "LOCKSTEP_BASE_URL",
      tokenSecret: "LOCKSTEP_TOKEN",
      environment: "audit-sandbox",
    },
  };
  const ir = parseOpenApi(specPath, SPEC);
  const result: AuditResult = {
    name: "Regression API",
    mode: "live",
    date: "2026-08-30",
    ir,
    operations: ir.source.operationCount,
    resources: ir.resources.length,
    auth: ir.auth,
    generated: false,
    tsCompile: true,
    pyCompile: true,
    packages: [],
    runs: [run],
    findings: [finding],
  };
  return { root, specPath, configPath, scenarioPath, adapterPath, config, result };
}

describe("audit regression provenance", () => {
  it("captures exact portable inputs but blocks local candidate promotion without an isolated runtime", () => {
    const fx = fixture();
    const out = join(fx.root, "audit");
    const before = captureRegressionInputs(fx.config);
    writeAuditFolder(out, fx.result, SPEC, {}, fx.config, "exact-test-token", before);

    expect(before.config).toEqual({
      path: "lockstep.yaml",
      bytes: readFileSync(fx.configPath).byteLength,
      sha256: digest(readFileSync(fx.configPath, "utf8")),
    });
    expect(before.spec.sha256).toBe(digest(SPEC));
    expect(before.scenarios).toEqual([{
      path: "scenarios.yaml",
      bytes: Buffer.byteLength(SCENARIOS),
      sha256: digest(SCENARIOS),
    }]);
    expect(before.clients[0]?.adapter.sha256).toBe(digest("export class PublishedClient {}\n"));
    expect(before.clients[0]?.provenance).toMatchObject({
      ecosystem: "local",
      artifact: { path: "client", files: 1, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    expect(before.harness.package).toBe("lockstep");
    expect(before.harness.version).toBe("0.2.0");
    expect(before.harness.runtimeTree.files).toBeGreaterThan(1);
    expect(before.harness.runtimeTree.sha256).toMatch(/^[a-f0-9]{64}$/);

    const artifact = JSON.parse(readFileSync(join(out, "regression-candidates.json"), "utf8")) as {
      schemaVersion: number;
      status: string;
      assertion: "matches-live-http";
      reason: string;
      cases: unknown[];
    };
    expect(artifact).toMatchObject({
      schemaVersion: 1,
      status: "blocked",
      assertion: "matches-live-http",
      reason: expect.stringMatching(/isolated runtime module attribution/),
      cases: [],
    });

    const serialized = JSON.stringify(artifact);
    expect(serialized).not.toContain(fx.root);
    expect(serialized).not.toContain("exact-test-token");
    expect(serialized).not.toContain("person@example.test");
  });

  it("never promotes local candidates even when exact inputs and wire evidence exist", () => {
    const fx = fixture();
    const before = captureRegressionInputs(fx.config);
    expect(() => createRegressionCandidates(fx.result, fx.config, before)).toThrow(/isolated runtime module attribution/);
  });

  it("refuses candidate promotion when an input changes after the pre-run snapshot", () => {
    const fx = fixture();
    const before = captureRegressionInputs(fx.config);
    writeFileSync(fx.adapterPath, "export class PublishedClient { changed = true }\n");
    expect(() => createRegressionCandidates(fx.result, fx.config, before)).toThrow(/inputs changed during the audit/);
  });

  it("hashes the local adapter directory so helper mutations invalidate provenance", () => {
    const fx = fixture();
    const before = captureRegressionInputs(fx.config);
    writeFileSync(join(fx.root, "client", "helper.js"), "export const changed = true;\n");
    expect(() => createRegressionCandidates(fx.result, fx.config, before)).toThrow(/inputs changed during the audit/);
  });

  it("rejects local adapters that import code outside the explicit artifact root", () => {
    const fx = fixture();
    writeFileSync(join(fx.root, "helper.js"), "export const value = true;\n");
    writeFileSync(fx.adapterPath, 'import { value } from "../helper.js";\nexport class PublishedClient { value = value; }\n');
    expect(() => captureRegressionInputs(fx.config)).toThrow(/outside its explicit artifact root/);
  });

  it("rejects transitive re-exports and runtime loaders outside the local artifact graph", () => {
    const fx = fixture();
    writeFileSync(join(fx.root, "outside.js"), "export const value = true;\n");
    writeFileSync(join(fx.root, "client", "helper.js"), 'export { value } from "../outside.js";\n');
    writeFileSync(fx.adapterPath, 'import { value } from "./helper.js";\nexport class PublishedClient { value = value; }\n');
    expect(() => captureRegressionInputs(fx.config)).toThrow(/outside its explicit artifact root/);

    writeFileSync(join(fx.root, "client", "helper.js"), 'import { createRequire as loader } from "node:module";\nexport { loader };\n');
    expect(() => captureRegressionInputs(fx.config)).toThrow(/code-loading module/);
  });

  it("rejects dynamic loading hidden in Python files inside the local artifact tree", () => {
    const fx = fixture();
    const pythonPath = join(fx.root, "client", "adapter.py");
    writeFileSync(pythonPath, "class PublishedClient:\n    pass\n");
    writeFileSync(join(fx.root, "client", "helper.py"), 'import importlib\nmodule = importlib.import_module("outside")\n');
    fx.config.clients![0]!.language = "py";
    fx.config.clients![0]!.path = pythonPath;
    expect(() => captureRegressionInputs(fx.config)).toThrow(/dynamic Python loading|code-loading Python module/);
  });

  it("redacts configured headers even when their names are not secret-shaped", () => {
    const fx = fixture();
    const value = "opaque-customer-key-123";
    writeFileSync(fx.configPath, `${readFileSync(fx.configPath, "utf8")}headers:\n  x-customer-key: ${value}\n`);
    fx.config.headers = { "x-customer-key": value };
    fx.result.runs[0]!.report.observations[0]!.request!.headers["x-customer-key"] = value;
    const before = captureRegressionInputs(fx.config);
    const out = join(fx.root, "audit");
    writeAuditFolder(out, fx.result, SPEC, {}, fx.config, undefined, before);
    const reportText = readFileSync(join(out, "report.json"), "utf8");
    expect(reportText).not.toContain(value);
    expect(JSON.parse(reportText)).toMatchObject({
      mode: "live",
      findings: [{ id: "F01", class: "client", clientId: "published-ts", scenarioId: "read-widget" }],
    });
    const trace = readdirSync(join(out, "traces"))[0];
    expect(trace).toBeDefined();
    const traceText = readFileSync(join(out, "traces", trace!), "utf8");
    expect(traceText).not.toContain(value);
    expect(JSON.parse(traceText)).toMatchObject({
      scenarioId: "read-widget",
      steps: [{ id: "get-widget", operationId: "getWidget" }],
      report: {
        oracle: "http",
        observations: [
          { surface: "http", stepId: "get-widget", operationId: "getWidget" },
          { surface: "ts", clientId: "published-ts", stepId: "get-widget", operationId: "getWidget" },
        ],
      },
    });
    expect(JSON.parse(readFileSync(join(out, "regression-candidates.json"), "utf8"))).toMatchObject({
      schemaVersion: 1,
      status: "blocked",
      assertion: "matches-live-http",
      cases: [],
    });
  });

  it.each(["read-widget", "client"])(
    "keeps stable identities when a header value equals the control-plane string %s",
    (value) => {
      const fx = fixture();
      writeFileSync(fx.configPath, `${readFileSync(fx.configPath, "utf8")}headers:\n  x-customer-context: ${value}\n`);
      fx.config.headers = { "x-customer-context": value };
      const before = captureRegressionInputs(fx.config);
      const out = join(fx.root, "audit");

      writeAuditFolder(out, fx.result, SPEC, {}, fx.config, undefined, before);
      expect(JSON.parse(readFileSync(join(out, "report.json"), "utf8"))).toMatchObject({
        findings: [{ id: "F01", class: "client", clientId: "published-ts", scenarioId: "read-widget" }],
      });
      expect(existsSync(join(out, "traces", "read-widget-162c0be6.json"))).toBe(true);
    },
  );

  it("fails closed when the token itself is a control-plane identity", () => {
    const fx = fixture();
    const out = join(fx.root, "audit");

    expect(() => writeAuditFolder(out, fx.result, SPEC, {}, fx.config, "read-widget"))
      .toThrow(/redaction overlaps control-plane .*scenarioId/);
    expect(existsSync(out)).toBe(false);
  });

  it("fails closed on missing stable IDs, wire evidence, provenance, and inline credentials", () => {
    const checks: Array<[string, (fx: ReturnType<typeof fixture>) => void, RegExp]> = [
      ["scenario id", (fx) => { delete fx.result.findings[0]!.scenarioId; }, /stable client, scenario, step, or operation/],
      ["wire", (fx) => { fx.result.runs[0]!.report.observations[1]!.wire = []; }, /wire evidence/],
      ["client provenance", (fx) => { delete fx.config.clients![0]!.provenance; }, /explicit regression provenance/],
      ["inline config token", (fx) => { fx.config.tokenInline = true; }, /refuses an inline audit token/],
    ];
    for (const [label, mutate, error] of checks) {
      const fx = fixture();
      mutate(fx);
      let before;
      try {
        before = captureRegressionInputs(fx.config);
      } catch (captureError) {
        expect(captureError, label).toBeInstanceOf(Error);
        expect((captureError as Error).message).toMatch(error);
        continue;
      }
      expect(() => createRegressionCandidates(fx.result, fx.config, before), label).toThrow(error);
    }

    const fx = fixture();
    writeFileSync(fx.scenarioPath, `${SCENARIOS}token: inline-secret\n`);
    expect(() => captureRegressionInputs(fx.config)).toThrow(/inline scenario tokens/);
  });

  it("does not guess attribution for generated, spec, harness, or unknown-client findings", () => {
    for (const mutate of [
      (fx: ReturnType<typeof fixture>) => { fx.result.findings[0]!.class = "spec"; },
      (fx: ReturnType<typeof fixture>) => { fx.result.findings[0]!.class = "harness"; },
      (fx: ReturnType<typeof fixture>) => { fx.result.findings[0]!.clientId = "generated-ts"; },
      (fx: ReturnType<typeof fixture>) => { delete fx.result.findings[0]!.clientId; },
    ]) {
      const fx = fixture();
      mutate(fx);
      const before = captureRegressionInputs(fx.config);
      expect(createRegressionCandidates(fx.result, fx.config, before)).toBeUndefined();
    }
  });

  it("preserves the core audit bundle and records blocked provenance for legacy live configs", () => {
    const fx = fixture();
    delete fx.config.clients![0]!.provenance;
    const out = join(fx.root, "audit");
    let snapshotError = "";
    try {
      captureRegressionInputs(fx.config);
    } catch (error) {
      snapshotError = (error as Error).message;
    }
    writeAuditFolder(out, fx.result, SPEC, {}, fx.config, "exact-test-token", undefined, snapshotError);

    expect(readFileSync(join(out, "report.json"), "utf8")).toContain('"findings"');
    const blocked = JSON.parse(readFileSync(join(out, "regression-candidates.json"), "utf8")) as {
      status: string;
      reason: string;
      cases: unknown[];
    };
    expect(blocked.status).toBe("blocked");
    expect(blocked.reason).toMatch(/explicit regression provenance/);
    expect(blocked.cases).toEqual([]);
    expect(JSON.stringify(blocked)).not.toContain(fx.root);
    expect(JSON.stringify(blocked)).not.toContain("exact-test-token");
  });

  it("scrubs absolute paths from blocked candidate reasons", () => {
    const fx = fixture();
    const out = join(fx.root, "audit");
    writeAuditFolder(
      out,
      fx.result,
      SPEC,
      {},
      fx.config,
      undefined,
      undefined,
      `cannot resolve ${fx.root}/node_modules/private-sdk/index.js`,
    );
    const blocked = readFileSync(join(out, "regression-candidates.json"), "utf8");
    expect(blocked).not.toContain(fx.root);
    expect(blocked).toContain("[PATH]");
  });

  it("uses collision-safe trace paths derived from stable scenario IDs", () => {
    const fx = fixture();
    const secondRun = structuredClone(fx.result.runs[0]!);
    secondRun.scenarioId = "read_widget";
    secondRun.scenario = "read-widget";
    secondRun.steps[0]!.id = "get-widget-second";
    for (const observation of secondRun.report.observations) observation.stepId = "get-widget-second";
    for (const mismatch of secondRun.report.mismatches) mismatch.stepId = "get-widget-second";
    const secondFinding = structuredClone(fx.result.findings[0]!);
    secondFinding.id = "F02";
    secondFinding.scenarioId = "read_widget";
    secondFinding.scenario = "read-widget";
    secondFinding.stepId = "get-widget-second";
    fx.result.runs.push(secondRun);
    fx.result.findings.push(secondFinding);
    writeFileSync(
      fx.scenarioPath,
      `${SCENARIOS.trimEnd()}\n  - id: read_widget\n    name: read-widget\n    steps:\n      - id: get-widget-second\n        name: get widget\n        operation: getWidget\n        args: { id: wid_1 }\n`,
    );
    const out = join(fx.root, "audit");
    const before = captureRegressionInputs(fx.config);
    writeAuditFolder(out, fx.result, SPEC, {}, fx.config, "exact-test-token", before);
    const traces = readdirSync(join(out, "traces")).filter((name) => name.endsWith(".json"));
    expect(traces).toHaveLength(2);
    expect(new Set(traces).size).toBe(2);
    const blocked = JSON.parse(readFileSync(join(out, "regression-candidates.json"), "utf8")) as {
      status: string;
      reason: string;
      cases: unknown[];
    };
    expect(blocked).toMatchObject({
      status: "blocked",
      reason: expect.stringMatching(/isolated runtime module attribution/),
      cases: [],
    });
  });

  it("keeps every core trace when duplicate scenario IDs block candidate promotion", () => {
    const fx = fixture();
    fx.result.runs.push(structuredClone(fx.result.runs[0]!));
    writeFileSync(
      fx.scenarioPath,
      `${SCENARIOS.trimEnd()}\n  - id: read-widget\n    name: duplicate\n    steps:\n      - id: duplicate-step\n        operation: getWidget\n        args: { id: wid_2 }\n`,
    );
    let snapshotError = "";
    try {
      captureRegressionInputs(fx.config);
    } catch (error) {
      snapshotError = (error as Error).message;
    }
    const out = join(fx.root, "audit");
    writeAuditFolder(out, fx.result, SPEC, {}, fx.config, undefined, undefined, snapshotError);
    expect(readdirSync(join(out, "traces")).filter((name) => name.endsWith(".json"))).toHaveLength(2);
    const blocked = JSON.parse(readFileSync(join(out, "regression-candidates.json"), "utf8")) as { status: string; reason: string };
    expect(blocked).toMatchObject({ status: "blocked", reason: expect.stringMatching(/^duplicate scenario id read-widget$/) });
  });

  it("matches observations by stable step identity when display names repeat", () => {
    const report = compare(
      [
        { surface: "http", step: "read", stepId: "first", operationId: "getFirst", ok: true, value: { id: 1 } },
        { surface: "http", step: "read", stepId: "second", operationId: "getSecond", ok: true, value: { id: 2 } },
      ],
      [{ surface: "ts", step: "read", stepId: "second", operationId: "getSecond", ok: true, value: { id: 2 } }],
      {},
    );
    expect(report.ok).toBe(true);
    expect(report.mismatches).toEqual([]);
  });

  it("requires exact locked-package attribution when the adapter names a package", () => {
    const fx = fixture();
    const lockfile = join(fx.root, "package-lock.json");
    const packageDir = join(fx.root, "node_modules", "example-sdk");
    const metadata = join(packageDir, "package.json");
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(metadata, '{"name":"example-sdk","version":"1.2.3"}\n');
    writeFileSync(join(packageDir, "index.js"), "export const version = '1.2.3';\n");
    fx.config.clients![0]!.provenance = {
      ecosystem: "npm",
      lockfile,
      artifact: packageDir,
      metadata,
      integrity: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    };
    fx.config.clients![0]!.package = "example-sdk";
    const lockText = '{"packages":{"node_modules/example-sdk":{"version":"1.2.3","integrity":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}}\n';
    writeFileSync(lockfile, lockText);
    const before = captureRegressionInputs(fx.config);
    expect(() => createRegressionCandidates(fx.result, fx.config, before)).toThrow(/needs isolated runtime module attribution/);

    fx.config.clients![0]!.provenance = { ecosystem: "npm", lockfile, artifact: packageDir, metadata, integrity: "" };
    expect(() => captureRegressionInputs(fx.config)).toThrow(/verifiable package integrity/);

    fx.config.clients![0]!.provenance = {
      ecosystem: "npm",
      lockfile,
      artifact: packageDir,
      metadata,
      integrity: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    };
    writeFileSync(
      lockfile,
      '{"packages":{"node_modules/example-sdk":{"version":"1.2.3","integrity":"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},"node_modules/other":{"version":"9.9.9","integrity":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}}\n',
    );
    expect(() => captureRegressionInputs(fx.config)).toThrow(/bind its package, version, and integrity in one entry/);
  });

  it("attributes the exact isolated Python environment and binds every installed dependency to the hashed lock", () => {
    const fx = fixture();
    const artifact = join(fx.root, "python-env");
    const packageDir = join(artifact, "example_sdk");
    const dependencyDir = join(artifact, "example_dep");
    const packageMetadata = join(artifact, "example_sdk-1.2.3.dist-info", "METADATA");
    const dependencyMetadata = join(artifact, "example_dep-4.5.6.dist-info", "METADATA");
    const lockfile = join(fx.root, "requirements.lock");
    mkdirSync(packageDir, { recursive: true });
    mkdirSync(dependencyDir, { recursive: true });
    mkdirSync(join(artifact, "example_sdk-1.2.3.dist-info"), { recursive: true });
    mkdirSync(join(artifact, "example_dep-4.5.6.dist-info"), { recursive: true });
    writeFileSync(join(packageDir, "__init__.py"), "VERSION = '1.2.3'\n");
    const dependencySource = join(dependencyDir, "__init__.py");
    writeFileSync(dependencySource, "VERSION = '4.5.6'\n");
    writeFileSync(packageMetadata, "Metadata-Version: 2.1\nName: example-sdk\nVersion: 1.2.3\n");
    writeFileSync(dependencyMetadata, "Metadata-Version: 2.1\nName: Example_Dep\nVersion: 4.5.6\n");
    writeFileSync(
      lockfile,
      [
        "example-dep==4.5.6 \\",
        `    --hash=sha256:${"b".repeat(64)}`,
        "example-sdk==1.2.3 \\",
        `    --hash=sha256:${"a".repeat(64)}`,
        "",
      ].join("\n"),
    );
    writeFileSync(fx.adapterPath, "class PublishedClient:\n    pass\n");
    const versionProbe = spawnSyncPython(["-c", "import platform; print(platform.python_version())"], {
      encoding: "utf8",
      floor: "3.9",
      withRuntimeDependencies: false,
      env: isolatedPythonEnv({ pythonPath: artifact }),
    });
    expect(versionProbe.status).toBe(0);
    const pythonVersion = String(versionProbe.stdout).trim();
    const client = fx.config.clients![0]!;
    client.language = "py";
    client.package = "example-sdk";
    client.pythonRuntime = "3.9";
    client.provenance = {
      ecosystem: "pypi",
      lockfile,
      artifact,
      metadata: packageMetadata,
      integrity: `sha256:${"a".repeat(64)}`,
    };
    const npmArtifact = join(fx.root, "node_modules", "unrelated-sdk");
    const npmMetadata = join(npmArtifact, "package.json");
    const npmLockfile = join(fx.root, "package-lock.json");
    mkdirSync(npmArtifact, { recursive: true });
    writeFileSync(npmMetadata, '{"name":"unrelated-sdk","version":"9.8.7"}\n');
    writeFileSync(join(npmArtifact, "index.js"), "export const version = '9.8.7';\n");
    writeFileSync(
      npmLockfile,
      `{\"packages\":{\"node_modules/unrelated-sdk\":{\"version\":\"9.8.7\",\"integrity\":\"sha256:${"c".repeat(64)}\"}}}\n`,
    );
    fx.config.clients!.unshift({
      id: "published-npm",
      label: "Unrelated npm client",
      language: "ts",
      path: fx.adapterPath,
      className: "PublishedClient",
      kind: "published",
      package: "unrelated-sdk",
      version: "9.8.7",
      provenance: {
        ecosystem: "npm",
        lockfile: npmLockfile,
        artifact: npmArtifact,
        metadata: npmMetadata,
        integrity: `sha256:${"c".repeat(64)}`,
      },
    });
    fx.config.regressionCi!.pythonVersion = pythonVersion;
    fx.result.runs[0]!.report.observations[1]!.surface = "py";
    fx.result.runs[0]!.report.mismatches[0]!.surface = "py";

    const before = captureRegressionInputs(fx.config);
    expect(before.harness.runtime.python).toEqual({ version: pythonVersion });
    expect(before.clients.find((item) => item.id === "published-ts")?.provenance).toMatchObject({
      ecosystem: "pypi",
      artifact: { path: "python-env", files: 4 },
      runtime: {
        version: pythonVersion,
        dependencies: { "example-dep": "4.5.6", "example-sdk": "1.2.3" },
      },
    });
    expect(createRegressionCandidates(fx.result, fx.config, before)).toMatchObject({
      status: "proposed",
      clients: [{ id: "published-ts", provenance: { ecosystem: "pypi" } }],
      cases: [{ clientId: "published-ts" }],
    });

    writeFileSync(dependencySource, "VERSION = 'changed'\n");
    expect(() => createRegressionCandidates(fx.result, fx.config, before)).toThrow(/inputs changed during the audit/);
    writeFileSync(dependencySource, "VERSION = '4.5.6'\n");
    writeFileSync(
      lockfile,
      [
        `example-dep==4.5.6 --hash=sha256:${"b".repeat(64)}`,
        `example-sdk==1.2.3 --hash=sha256:${"a".repeat(64)}`,
        "",
      ].join("\n"),
    );
    expect(() => captureRegressionInputs(fx.config)).not.toThrow();
    writeFileSync(dependencyMetadata, "Metadata-Version: 2.1\nName: Example_Dep\nVersion: 4.5.7\n");
    expect(() => captureRegressionInputs(fx.config)).toThrow(/lockfile does not exactly bind the executed Python dependency environment/);
  }, 30_000);

  it("emits audit CI only from explicit runtime, install, and secret inputs", () => {
    const fx = fixture();
    const workflow = renderAuditRegressionCi(fx.config);
    const parsed = parseYaml(workflow) as { jobs: { "live-http": { env: Record<string, string>; steps: Array<{ run?: string; env?: Record<string, string> }> } } };
    expect(parsed.jobs["live-http"].env).toEqual({ LOCKSTEP_CONFIG: "lockstep.yaml" });
    expect(parsed.jobs["live-http"].steps.find((step) => step.run?.includes("npm ci"))?.env).toBeUndefined();
    expect(workflow).toContain("./node_modules/.bin/lockstep audit");
    expect(workflow).not.toContain("lockstep check");
    expect(workflow).toContain("npm ci");
    expect(workflow).toContain(`node-version: "${process.versions.node}"`);
    expect(workflow).toContain("LOCKSTEP_BASE_URL: ${{ secrets.LOCKSTEP_BASE_URL }}");
    expect(workflow).toContain("LOCKSTEP_TOKEN: ${{ secrets.LOCKSTEP_TOKEN }}");
    expect(workflow).toContain(': "${LOCKSTEP_BASE_URL:?set GitHub secret LOCKSTEP_BASE_URL}"');
    expect(workflow).toContain(': "${LOCKSTEP_TOKEN:?set GitHub secret LOCKSTEP_TOKEN}"');
    expect(workflow).toContain("if: failure()");
    expect(workflow).toContain("actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1");
    expect(workflow).not.toMatch(/uses: [^\s]+@v\d/);
    expect(workflow).toContain("lockstep-audit-metadata");
    expect(workflow).not.toContain("path: ${{ runner.temp }}/lockstep-audit\n");
    expect(workflow).toContain('environment: "audit-sandbox"');
    expect(workflow).not.toContain("pull_request");
    expect(workflow).not.toContain("  push:");
    expect(workflow).not.toContain("--token");
    expect(workflow).not.toContain("continue-on-error");
    expect(workflow).not.toContain("|| true");
    expect(workflow).not.toContain(fx.root);

    fx.config.regressionCi!.auditCommand = "npm exec -- lockstep";
    expect(() => renderAuditRegressionCi(fx.config)).toThrow(/without package download/);
    fx.config.regressionCi!.auditCommand = "./node_modules/.bin/lockstep";

    // Without regressionCi the workflow is filled from lockstep.yaml and installs
    // Lockstep through the pinned action instead of a stub that exits 1.
    delete fx.config.regressionCi;
    const filled = renderAuditRegressionCi(fx.config);
    expect(filled).not.toContain("configuration-required");
    expect(filled).toMatch(/uses: EfeDurmaz16\/lockstep@[0-9a-f]{40} # lockstep-action/);
    expect(filled).toContain('lockstep audit --config "$LOCKSTEP_CONFIG" --base-url "$LOCKSTEP_BASE_URL"');
    expect(filled).toContain('lockstep trust --config "$LOCKSTEP_CONFIG" --base-url "$LOCKSTEP_BASE_URL"');
    expect(filled).toContain("LOCKSTEP_TOKEN: ${{ secrets.LOCKSTEP_TOKEN }}");
    expect(filled).toContain('cron: "23 4 * * *"');
    expect(filled).not.toContain("environment:");
    expect(filled).not.toContain("pull_request");
  });

  it("installs the locked Python environment before the regression audit runs", () => {
    const fx = fixture();
    const artifact = join(fx.root, "python-env");
    const lockfile = join(fx.root, "requirements.lock");
    mkdirSync(artifact, { recursive: true });
    writeFileSync(lockfile, `example-sdk==1.2.3 --hash=sha256:${"a".repeat(64)}\n`);
    fx.config.clients!.push({
      id: "published-py",
      label: "Published Python 1.2.3",
      language: "py",
      path: fx.adapterPath,
      className: "PublishedClient",
      kind: "published",
      version: "1.2.3",
      pythonRuntime: "3.10",
      provenance: {
        ecosystem: "pypi",
        lockfile,
        artifact,
        metadata: join(artifact, "example_sdk-1.2.3.dist-info", "METADATA"),
        integrity: `sha256:${"a".repeat(64)}`,
      },
    });
    fx.config.regressionCi!.pythonVersion = "3.10.14";

    const workflow = renderAuditRegressionCi(fx.config);
    expect(workflow).toContain("astral-sh/setup-uv@68559e99cc807c1eb7e9238fd43a15bba460eec2 # v10.3.3");
    expect(workflow).toContain('python-version: "3.10.14"');
    expect(workflow).toContain('rm -rf "python-env"');
    expect(workflow).toContain(
      'uv pip install --python "3.10.14" --target "python-env" --require-hashes -r "requirements.lock"',
    );
    expect(workflow).not.toContain(fx.root);

    const parsed = parseYaml(workflow) as {
      jobs: { "live-http": { steps: Array<{ name?: string; run?: string }> } };
    };
    const steps = parsed.jobs["live-http"].steps;
    const install = steps.findIndex((step) => step.run?.includes("uv pip install"));
    const audit = steps.findIndex((step) => step.run?.includes("audit --config"));
    expect(steps[install]?.name).toBe("Install the locked Python environment for published-py");
    expect(install).toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(audit);

    fx.config.regressionCi!.pythonVersion = "3.11.9";
    expect(() => renderAuditRegressionCi(fx.config)).toThrow(/pythonRuntime 3\.10/);

    // An omitted pythonRuntime still executes on the floor, so the workflow may not install
    // wheels for a different interpreter than the audit runs them on.
    delete fx.config.clients!.at(-1)!.pythonRuntime;
    expect(() => renderAuditRegressionCi(fx.config)).toThrow(/pythonRuntime 3\.9/);
    fx.config.regressionCi!.pythonVersion = "3.9.18";
    expect(renderAuditRegressionCi(fx.config)).toContain('uv pip install --python "3.9.18"');
  });

  it("provisions the package manager the frozen install needs", () => {
    const fx = fixture();
    expect(renderAuditRegressionCi(fx.config)).not.toContain("corepack enable");
    fx.config.regressionCi!.installCommand = "pnpm install --frozen-lockfile";
    const workflow = renderAuditRegressionCi(fx.config);
    expect(workflow.indexOf("corepack enable")).toBeLessThan(workflow.indexOf("pnpm install --frozen-lockfile"));
    fx.config.regressionCi!.installCommand = "bun install --frozen-lockfile";
    expect(() => renderAuditRegressionCi(fx.config)).toThrow(/supported frozen install/);
  });

  it("rejects workflow environment names that shadow each other or the config path", () => {
    const fx = fixture();
    fx.config.regressionCi!.baseUrlEnv = "LOCKSTEP_TOKEN";
    expect(() => renderAuditRegressionCi(fx.config)).toThrow(/must differ from the audit tokenEnv/);
    fx.config.regressionCi!.baseUrlEnv = "LOCKSTEP_CONFIG";
    expect(() => renderAuditRegressionCi(fx.config)).toThrow(/shadow LOCKSTEP_CONFIG/);
  });

  it("keeps the core audit bundle when regression CI inputs are malformed", () => {
    const fx = fixture();
    fx.config.regressionCi!.installCommand = "npm install";
    const out = join(fx.root, "audit");
    writeAuditFolder(out, fx.result, SPEC, {}, fx.config, undefined, captureRegressionInputs(fx.config));
    expect(existsSync(join(out, "report.json"))).toBe(true);
    const workflow = readFileSync(join(out, "ci", "lockstep.yml"), "utf8");
    expect(workflow).toContain("configuration-required");
    expect(workflow).toContain("supported frozen install");
    expect(workflow).not.toContain("lockstep audit");
  });

  it("renders each finding from its own run when display names and causes repeat", () => {
    const fx = fixture();
    const secondRun = structuredClone(fx.result.runs[0]!);
    secondRun.scenarioId = "read-widget-again";
    secondRun.scenario = "read widget again";
    for (const observation of secondRun.report.observations) {
      if (observation.request) observation.request.url = "https://sandbox.example.test/widgets/wid_2";
    }
    const secondFinding = structuredClone(fx.result.findings[0]!);
    secondFinding.id = "F02";
    secondFinding.scenarioId = "read-widget-again";
    secondFinding.scenario = "read widget again";
    fx.result.runs.push(secondRun);
    fx.result.findings.push(secondFinding);
    const out = join(fx.root, "audit");
    writeAuditFolder(out, fx.result, SPEC, {}, fx.config, undefined, undefined, "blocked for this test");
    expect(readFileSync(join(out, "findings", "f01.md"), "utf8")).toContain("/widgets/wid_1");
    expect(readFileSync(join(out, "findings", "f02.md"), "utf8")).toContain("/widgets/wid_2");
  });

  it("redacts configured headers by name and leaves stable identities intact", () => {
    const fx = fixture();
    fx.config.headers = { accept: "application/json", "x-api-version": "1" };
    const http = fx.result.runs[0]!.report.observations[0]!;
    http.request!.headers = { accept: "application/json", "x-api-version": "1" };
    http.response!.headers = { "content-type": "application/json" };
    const out = join(fx.root, "audit");
    const before = captureRegressionInputs(fx.config);
    writeAuditFolder(out, fx.result, SPEC, {}, fx.config, "exact-test-token", before);

    const tracePath = join(out, "traces", "read-widget-162c0be6.json");
    expect(existsSync(tracePath)).toBe(true);
    const trace = JSON.parse(readFileSync(tracePath, "utf8")) as ScenarioRun;
    const observed = trace.report.observations[0]!;
    expect(observed.request!.headers).toEqual({ accept: "[REDACTED]", "x-api-version": "[REDACTED]" });
    expect(observed.response!.headers).toEqual({ "content-type": "application/json" });
    expect(trace.scenarioId).toBe("read-widget");
    expect(observed.stepId).toBe("get-widget");

    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as {
      findings: Array<{ id: string; scenarioId: string; stepId: string; expected: { id: string } }>;
    };
    expect(report.findings[0]).toMatchObject({
      id: "F01",
      scenarioId: "read-widget",
      stepId: "get-widget",
      expected: { id: "wid_1" },
    });
    expect(existsSync(join(out, "findings", "f01.md"))).toBe(true);
    expect(readFileSync(join(out, "findings", "f01.md"), "utf8")).toContain("/widgets/wid_1");
  });

  it("rejects redaction keys that name control-plane fields before any HTTP", async () => {
    const fx = fixture();
    await expect(
      runAudit({ ...fx.config, redactExtraKeys: ["step"] }),
    ).rejects.toThrow(/redaction key step names a control-plane field/);
  });

  it("fails live audit before execution when the independent base URL is missing", async () => {
    const fx = fixture();
    await expect(runAudit(fx.config)).rejects.toThrow(/independent base URL/);
  });
});
