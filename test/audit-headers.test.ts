import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { clientLines, clientRows, configuredAuditSurfaceLag, loadAuditConfig, renderAuditReport, writeAuditFolder, type AuditClient } from "../src/audit.js";
import {
  defaultRegistryPath,
  loadRegistry,
  matchingRegistryPackages,
  surfaceLag,
  type AdaptRegistry,
} from "../src/adapt.js";
import { parseOpenApi } from "./helpers/compat.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { quietRun } from "./fixtures/audit-engine/support.js";

describe("audit headers", () => {
  it("reads api.headers from lockstep.yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-headers-"));
    writeFileSync(join(dir, "openapi.yaml"), "openapi: 3.0.3\ninfo: { title: T, version: '1' }\npaths: {}\n");
    writeFileSync(
      join(dir, "lockstep.yaml"),
      [
        "name: T",
        "mode: live",
        "api:",
        "  spec: ./openapi.yaml",
        "  baseUrl: https://example.test",
        "  headers:",
        '    Api-Version-Date: "2026-07-20"',
        "",
      ].join("\n"),
    );
    const config = loadAuditConfig(join(dir, "lockstep.yaml"));
    expect(config.headers).toEqual({ "Api-Version-Date": "2026-07-20" });
  });
});

describe("audit client versions", () => {
  it("names the version an SDK declares on disk when the config names none, and never invents one", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-client-version-"));
    mkdirSync(join(root, "sdks", "acme_py"), { recursive: true });
    writeFileSync(join(root, "sdks", "acme_py", "__init__.py"), '"""Acme."""\n__version__ = "1.4.0"\n');
    mkdirSync(join(root, "sdks", "plain_py"), { recursive: true });
    writeFileSync(join(root, "sdks", "plain_py", "__init__.py"), "VERSION = (1, 4)\n");
    const client = (pkg: string, version?: string): AuditClient => ({
      id: pkg, label: pkg, language: "py", path: join(root, "adapters", `${pkg}.py`), className: "C", kind: "published", package: pkg,
      ...(version ? { version } : {}), provenance: { ecosystem: "local", artifact: join(root, "sdks") },
    });
    const rows = clientRows([client("acme_py"), client("plain_py"), client("acme_py", "9.9.9")], []);
    expect(rows.map((row) => row.version)).toEqual(["1.4.0", undefined, "9.9.9"]);
    const text = clientLines({ clients: rows }).join("\n");
    expect(text).toContain("acme_py (acme_py), py, version 1.4.0; whether this is the latest release is not known");
    expect(text).toContain("plain_py (plain_py), py, no version; version not declared, so it cannot be compared with the latest release");
  });

  it("says whether the audited version is the latest when a registry metadata file is on disk", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-client-latest-"));
    writeFileSync(join(root, "old.json"), JSON.stringify({ "dist-tags": { latest: "2.0.0" } }));
    writeFileSync(join(root, "same.json"), JSON.stringify({ info: { version: "1.0.0" } }));
    const client = (id: string, metadata: string): AuditClient => ({
      id, label: id, language: "ts", path: join(root, `${id}.ts`), className: "C", kind: "published", package: "acme", version: "1.0.0",
      provenance: { ecosystem: "npm", lockfile: join(root, "lock"), artifact: root, metadata: join(root, metadata), integrity: "sha512-x" },
    });
    const rows = clientRows([client("behind", "old.json"), client("current", "same.json"), client("unknown", "none.json")], [{ subject: "unknown", detail: "Cannot find module" }]);
    expect(rows.map((row) => row.latest)).toEqual([{ version: "2.0.0", isLatest: false }, { version: "1.0.0", isLatest: true }, undefined]);
    expect(rows.map((row) => row.findingSubject)).toEqual(["sdk:npm:acme", "sdk:npm:acme", "sdk:npm:acme"]);
    const lines = clientLines({ clients: rows });
    expect(lines[0]).toContain("not the latest release, which is 2.0.0");
    expect(lines[1]).toContain("this is the latest release");
    expect(lines[2]).toContain("did not load: Cannot find module");
  });
});

describe("audit surface lag", () => {
  it("uses only exact configured package, language, and version mappings", () => {
    const spec = [
      "openapi: 3.0.3",
      "info: { title: Widgets, version: '1' }",
      "paths:",
      "  /v1/widgets:",
      "    get:",
      "      operationId: widgets:list",
      "      responses:",
      "        '200': { description: ok }",
      "",
    ].join("\n");
    const ir = parseOpenApi("widgets", spec);
    const mapping = {
      operationId: "widgets:list",
      method: "get",
      path: "/v1/widgets",
      target: "widgets.list",
      confidence: "high" as const,
    };
    const registry: AdaptRegistry = {
      version: 1,
      updated: "2026-08-30",
      packages: {
        "wrong-sdk": { package: "wrong-sdk", language: "ts", version: "1.0.0", mappings: [mapping] },
        "expected-sdk": { package: "expected-sdk", language: "py", version: "1.0.0", mappings: [mapping] },
      },
    };
    const clients: AuditClient[] = [
      {
        id: "published",
        label: "Expected SDK",
        language: "ts",
        path: "/tmp/expected.ts",
        className: "Expected",
        kind: "published",
        package: "expected-sdk",
        version: "1.0.0",
      },
      {
        id: "local",
        label: "Local fixture",
        language: "ts",
        path: "/tmp/local.ts",
        className: "Local",
        kind: "published",
        provenance: { ecosystem: "local", artifact: "/tmp/local" },
      },
    ];

    const unavailable = configuredAuditSurfaceLag(ir, clients, registry);
    expect(unavailable).toHaveLength(2);
    expect(unavailable[0]).toMatchObject({
      package: "expected-sdk",
      language: "ts",
      mapping: "unavailable",
      reason: "reviewed mapping language is py",
    });
    expect(unavailable[1]).toMatchObject({
      package: "Local fixture",
      mapping: "unavailable",
      reason: "audit client is a local artifact with no registry-attributable package",
    });
    expect(unavailable.map((row) => row.package)).not.toContain("wrong-sdk");

    registry.packages["ts:expected-sdk@1.0.0"] = {
      package: "expected-sdk",
      language: "ts",
      version: "1.0.0",
      mappings: [mapping],
    };
    expect(configuredAuditSurfaceLag(ir, clients, registry)).toEqual([
      expect.objectContaining({ package: "expected-sdk", language: "ts", covered: 1, total: 1 }),
      expect.objectContaining({ package: "Local fixture", mapping: "unavailable" }),
    ]);
  });

  it("names an unversioned reviewed mapping as the reason it is unavailable", () => {
    const spec = "openapi: 3.0.3\ninfo: { title: T, version: '1' }\npaths: {}\n";
    const ir = parseOpenApi("empty", spec);
    const rows = configuredAuditSurfaceLag(ir, [{
      id: "sdk",
      label: "SDK",
      language: "ts",
      path: "/tmp/sdk.ts",
      className: "Sdk",
      kind: "published",
      package: "sdk",
      version: "1.0.0",
    }], {
      version: 1,
      updated: "2026-08-30",
      packages: { sdk: { package: "sdk", language: "ts", mappings: [] } },
    });
    expect(rows[0]).toMatchObject({
      mapping: "unavailable",
      reason: "reviewed mapping version unversioned does not match audited version 1.0.0",
    });
  });

  it("reports unavailable instead of borrowing a mapping from another version", () => {
    const spec = "openapi: 3.0.3\ninfo: { title: T, version: '1' }\npaths: {}\n";
    const ir = parseOpenApi("empty", spec);
    const registry: AdaptRegistry = {
      version: 1,
      updated: "2026-08-30",
      packages: {
        sdk: { package: "sdk", language: "ts", version: "1.0.0", mappings: [] },
      },
    };
    const rows = configuredAuditSurfaceLag(ir, [{
      id: "sdk",
      label: "SDK 2",
      language: "ts",
      path: "/tmp/sdk.ts",
      className: "Sdk",
      kind: "published",
      package: "sdk",
      version: "2.0.0",
    }], registry);
    expect(rows[0]).toMatchObject({
      mapping: "unavailable",
      reason: "reviewed mapping version 1.0.0 does not match audited version 2.0.0",
    });

    const out = join(mkdtempSync(join(tmpdir(), "lockstep-unavailable-lag-")), "audit");
    writeAuditFolder(out, quietRun({ name: "Empty", mode: "static", spec: "empty.yaml" }, { surfaceLag: rows }), createRuntimeContext({ cwd: out, processEnv: {} }));
    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as {
      surfaceLag: Array<Record<string, unknown>>;
    };
    expect(report.surfaceLag[0]).toMatchObject({
      package: "sdk",
      mapping: "unavailable",
      reason: "reviewed mapping version 1.0.0 does not match audited version 2.0.0",
    });
    expect(report.surfaceLag[0]).not.toHaveProperty("covered");
    expect(report.surfaceLag[0]).not.toHaveProperty("total");
    const text = readFileSync(join(out, "REPORT.md"), "utf8");
    expect(text).toContain("published client mapping unavailable");
    expect(text).not.toContain("published client covers 0 of 0 operations");
  });

  it("reports each configured version of the same package separately", () => {
    const spec = [
      "openapi: 3.0.3",
      "info: { title: Widgets, version: '1' }",
      "paths:",
      "  /widgets:",
      "    get:",
      "      operationId: widgets:list",
      "      responses:",
      "        '200': { description: ok }",
      "",
    ].join("\n");
    const ir = parseOpenApi("widgets", spec);
    const registry: AdaptRegistry = {
      version: 1,
      updated: "2026-08-30",
      packages: {
        sdk: {
          package: "sdk",
          language: "ts",
          version: "1.0.0",
          mappings: [{
            operationId: "widgets:list",
            method: "get",
            path: "/widgets",
            target: "widgets.list",
            confidence: "high",
          }],
        },
      },
    };
    const client = (id: string, version: string): AuditClient => ({
      id,
      label: `SDK ${version}`,
      language: "ts",
      path: `/tmp/${id}.ts`,
      className: "Sdk",
      kind: "published",
      package: "sdk",
      version,
    });

    const rows = configuredAuditSurfaceLag(ir, [client("v2", "2.0.0"), client("v1", "1.0.0")], registry);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      package: "sdk",
      version: "2.0.0",
      mapping: "unavailable",
      reason: "reviewed mapping version 1.0.0 does not match audited version 2.0.0",
    });
    expect(rows[1]).toMatchObject({ package: "sdk", version: "1.0.0", covered: 1, total: 1 });

    const out = join(mkdtempSync(join(tmpdir(), "lockstep-versioned-lag-")), "audit");
    writeAuditFolder(out, quietRun({ name: "Versioned", mode: "static", spec: "widgets.yaml" }, { surfaceLag: rows }), createRuntimeContext({ cwd: out, processEnv: {} }));
    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as {
      surfaceLag: Array<Record<string, unknown>>;
    };
    expect(report.surfaceLag.map((row) => row.version)).toEqual(["2.0.0", "1.0.0"]);
    const rendered = readFileSync(join(out, "REPORT.md"), "utf8");
    expect(rendered).toContain("sdk ts 2.0.0");
    expect(rendered).toContain("sdk ts 1.0.0");
  });

  it("does not let a missing-package label suppress a valid package", () => {
    const spec = "openapi: 3.0.3\ninfo: { title: T, version: '1' }\npaths: {}\n";
    const ir = parseOpenApi("empty", spec);
    const base = {
      language: "ts" as const,
      className: "Sdk",
      kind: "published" as const,
      version: "1.0.0",
    };
    const rows = configuredAuditSurfaceLag(ir, [
      { ...base, id: "missing", label: "sdk", path: "/tmp/missing.ts" },
      { ...base, id: "valid", label: "SDK", path: "/tmp/valid.ts", package: "sdk" },
    ], {
      version: 1,
      updated: "2026-08-30",
      packages: {
        sdk: { package: "sdk", language: "ts", version: "1.0.0", mappings: [] },
      },
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ mapping: "unavailable", reason: "audit client does not declare a package" });
    expect(rows[1]).toMatchObject({ package: "sdk", version: "1.0.0", covered: 0, total: 0 });
    expect(rows[1]?.mapping).toBeUndefined();
  });

  it("fails closed when a registry entry declares a different package than the key", () => {
    const spec = "openapi: 3.0.3\ninfo: { title: T, version: '1' }\npaths: {}\n";
    const ir = parseOpenApi("empty", spec);
    const rows = configuredAuditSurfaceLag(ir, [{
      id: "expected",
      label: "Expected SDK",
      language: "ts",
      path: "/tmp/expected.ts",
      className: "Expected",
      kind: "published",
      package: "expected-sdk",
      version: "1.0.0",
    }], {
      version: 1,
      updated: "2026-08-30",
      packages: {
        "expected-sdk": {
          package: "wrong-sdk",
          language: "ts",
          version: "1.0.0",
          mappings: [],
        },
      },
    });

    expect(rows).toEqual([
      expect.objectContaining({
        package: "expected-sdk",
        mapping: "unavailable",
        reason: "no reviewed adapter mapping for this package",
      }),
    ]);
  });

  it("binds each language of one package name to its own reviewed mapping", () => {
    const spec = [
      "openapi: 3.0.3",
      "info: { title: Widgets, version: '1' }",
      "paths:",
      "  /widgets:",
      "    get:",
      "      operationId: widgets:list",
      "      responses:",
      "        '200': { description: ok }",
      "",
    ].join("\n");
    const ir = parseOpenApi("widgets", spec);
    const mapping = {
      operationId: "widgets:list",
      method: "get",
      path: "/widgets",
      target: "widgets.list",
      confidence: "high" as const,
    };
    const registry: AdaptRegistry = {
      version: 2,
      updated: "2026-08-30",
      packages: {
        "ts:twin-sdk@1.0.0": { package: "twin-sdk", language: "ts", version: "1.0.0", mappings: [mapping] },
        "py:twin-sdk@1.0.0": { package: "twin-sdk", language: "py", version: "1.0.0", mappings: [mapping] },
      },
    };
    const client = (id: string, language: "ts" | "py"): AuditClient => ({
      id,
      label: `twin ${language}`,
      language,
      path: `/tmp/${id}`,
      className: "Twin",
      kind: "published",
      package: "twin-sdk",
      version: "1.0.0",
    });
    expect(configuredAuditSurfaceLag(ir, [client("ts", "ts"), client("py", "py")], registry)).toEqual([
      expect.objectContaining({ package: "twin-sdk", language: "ts", covered: 1, total: 1 }),
      expect.objectContaining({ package: "twin-sdk", language: "py", covered: 1, total: 1 }),
    ]);
  });

  it("writes published-client coverage into the audit folder", () => {
    const spec = readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8");
    const ir = parseOpenApi("polar-slice", spec);
    const entry = matchingRegistryPackages(ir, loadRegistry(defaultRegistryPath()))[0];
    if (!entry) throw new Error("polar registry missing");
    const lag = surfaceLag(ir, entry.mappings, entry.package, entry.language);
    const out = join(mkdtempSync(join(tmpdir(), "lockstep-lag-")), "audit");
    const run = quietRun({ name: "Polar Slice", mode: "static", spec: resolve("test/fixtures/polar-slice.yaml") }, { surfaceLag: [lag] });
    writeAuditFolder(out, run, createRuntimeContext({ cwd: out, processEnv: {} }));
    const text = readFileSync(join(out, "REPORT.md"), "utf8");
    expect(text).toMatch(/published client covers \d+ of \d+ operations/);
    expect(text).toContain("GET /v1/health");
    expect(renderAuditReport(run)).toBe(text);
  });
});
