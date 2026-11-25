import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { loadAuditConfig } from "../src/audit.js";
import { parseOpenApi } from "./helpers/compat.js";
import { executeScenario, parseScenarioDoc } from "../src/scenario.js";
import { captureRegressionInputs } from "../src/regression.js";
import { isolatedPythonEnv, spawnSyncPython } from "../src/python-floor.js";

const ROOT = resolve("examples/whop");
const VERSION = "1.0.14";
const API_VERSION = "2026-08-21-1";
const NPM_INTEGRITY = "sha512-IrHJLB/ICIPK3UjXkuJZ7OdoFL3QZMQIJkYJGYmewK5am1V7KuJKagvzMr5CmNCS93L+Jx84b5xxSt1YcXNqjQ==";
const PYTHON_WHEEL_SHA256 = "dcaad37c98fb803bcb5e6ca1c13e2ffc460c9aa34df0b704e807869db5f39244";
const PACKAGE_SMOKE = process.env.LOCKSTEP_WHOP_PACKAGE_TEST === "1";

const USER = {
  balance: null,
  balance_history: null,
  banner: null,
  bio: null,
  created_at: "2026-08-30T00:00:00.000Z",
  earnings_usd: null,
  email: null,
  id: "user_test",
  name: null,
  profile_picture: { url: "https://example.invalid/avatar.png" },
  social_accounts: [],
  staff: null,
  username: "j",
  verification: {},
  whop_partner_enabled_at: null,
};

function text(path: string): string {
  return readFileSync(resolve(path), "utf8");
}

describe("Whop Fern adapter contract", () => {
  it("pins the npm package, lock entry, and audit provenance to one artifact", () => {
    const pkg = JSON.parse(text(`${ROOT}/package.json`)) as { dependencies: Record<string, string> };
    const lock = JSON.parse(text(`${ROOT}/package-lock.json`)) as {
      packages: Record<string, { version?: string; integrity?: string }>;
    };
    const config = parseYaml(text(`${ROOT}/lockstep.yaml`)) as {
      api: { headers: Record<string, string> };
      clients: Array<{
        id: string;
        package?: string;
        pythonRuntime?: string;
        version: string;
        provenance: Record<string, string>;
      }>;
    };
    const client = config.clients.find((item) => item.id === "published-ts");
    const ir = parseOpenApi(resolve(ROOT, "openapi.yaml"), text(`${ROOT}/openapi.yaml`));

    expect(pkg.dependencies["@whop/sdk"]).toBe(VERSION);
    expect(lock.packages["node_modules/@whop/sdk"]).toMatchObject({ version: VERSION, integrity: NPM_INTEGRITY });
    expect(config.api.headers["Api-Version-Date"]).toBe(API_VERSION);
    expect(client).toMatchObject({
      package: "@whop/sdk",
      version: VERSION,
      provenance: { ecosystem: "npm", integrity: NPM_INTEGRITY },
    });
    expect(ir.authSchemes).toEqual({
      BearerAuth: { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" },
    });
    expect(ir.authRequirements).toEqual([{ schemes: [{ name: "BearerAuth", scopes: [] }] }]);
  });

  it("pins the Python package and wheel hash in the generated dependency lock", () => {
    const requirements = text(`${ROOT}/requirements.lock`);
    const config = parseYaml(text(`${ROOT}/lockstep.yaml`)) as {
      clients: Array<{ id: string; package?: string; version: string; provenance: Record<string, string> }>;
    };
    const client = config.clients.find((item) => item.id === "published-py");
    const loaded = loadAuditConfig(resolve(ROOT, "lockstep.yaml"));

    expect(requirements).toContain(`whop-sdk==${VERSION}`);
    expect(requirements).toContain(`--hash=sha256:${PYTHON_WHEEL_SHA256}`);
    expect(client).toMatchObject({
      package: "whop-sdk",
      pythonRuntime: "3.10",
      version: VERSION,
      provenance: { ecosystem: "pypi", integrity: `sha256:${PYTHON_WHEEL_SHA256}` },
    });
    const loadedPython = loaded.clients?.find((item) => item.id === "published-py");
    expect(loadedPython?.pythonRuntime).toBe("3.10");
    expect(loadedPython?.provenance?.artifact).toBe(resolve(ROOT, ".pydeps"));
  });

  it("rejects invalid or non-Python runtime selectors", () => {
    const invalid = [
      { id: "py-low", language: "py", pythonRuntime: "3.8" },
      { id: "py-patch", language: "py", pythonRuntime: "3.10.4" },
      { id: "py-latest", language: "py", pythonRuntime: "latest" },
      { id: "py-major", language: "py", pythonRuntime: "3" },
      { id: "py-number", language: "py", pythonRuntime: 3.1 },
      { id: "ts-runtime", language: "ts", pythonRuntime: "3.10" },
    ];
    for (const client of invalid) {
      const dir = mkdtempSync(join(tmpdir(), "lockstep-python-runtime-"));
      const configPath = join(dir, "lockstep.json");
      writeFileSync(configPath, JSON.stringify({
        name: "Runtime fixture",
        mode: "live",
        spec: "./openapi.yaml",
        clients: [{
          ...client,
          label: client.id,
          path: "./adapter.py",
          className: "PublishedClient",
          kind: "published",
        }],
      }));
      expect(() => loadAuditConfig(configPath)).toThrow(new RegExp(`audit client ${client.id}`));
    }
  });

  it("uses the verified Fern constructors and leaves the historical no-version input pinned", () => {
    const typescript = text(`${ROOT}/adapters/typescript.ts`);
    const python = text(`${ROOT}/adapters/python.py`);
    const noVersion = text("experiments/whop/lockstep-no-version.yaml");
    const scenario = parseYaml(text(`${ROOT}/scenarios/whop.yaml`)) as {
      scenarios: Array<{ id?: string; steps: Array<{ id?: string }> }>;
    };

    expect(typescript).toContain("new WhopClient({");
    expect(typescript).toContain(`apiVersionDate: "${API_VERSION}"`);
    expect(typescript).toContain("users.retrieve({ id: String(id) })");
    expect(typescript).not.toMatch(/apiKey|baseURL|version: "2026-07-20"/);
    expect(python).toContain("token=token");
    expect(python).toContain(`api_version_date="${API_VERSION}"`);
    expect(python).not.toMatch(/api_key=|version="2026-07-20"/);
    expect(noVersion).toContain("mode: static");
    expect(noVersion).toContain("non-executable");
    expect(noVersion).not.toContain("clients:");
    expect(scenario.scenarios.every((item) => item.id && item.steps.every((step) => step.id))).toBe(true);
  });

  it.runIf(PACKAGE_SMOKE)("executes both installed 1.0.14 adapters against local HTTP", async () => {
    const tsPackage = resolve(ROOT, "node_modules/@whop/sdk/package.json");
    const pyPackage = resolve(ROOT, ".pydeps/whop_sdk/__init__.py");
    expect(existsSync(tsPackage)).toBe(true);
    expect(existsSync(pyPackage)).toBe(true);

    const requests: Array<{ method?: string; url?: string; authorization?: string; apiVersion?: string }> = [];
    const server = createServer((request, response) => {
      requests.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        apiVersion: request.headers["api-version-date"] as string | undefined,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(USER));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

    try {
      const address = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
      const ir = parseOpenApi(resolve(ROOT, "openapi.yaml"), text(`${ROOT}/openapi.yaml`));
      const config = loadAuditConfig(resolve(ROOT, "lockstep.yaml"));
      const scenario = parseScenarioDoc(text(`${ROOT}/scenarios/whop.yaml`)).scenarios[0]!;
      const run = await executeScenario(ir, scenario, {
        baseUrl,
        token: "test-token",
        headers: config.headers,
      }, config.clients ?? []);
      const ts = run.report.observations.find((item) => item.surface === "ts");
      const py = run.report.observations.find((item) => item.surface === "py");

      expect(run.report.ok).toBe(true);
      expect(ts).toMatchObject({ ok: true, value: { id: "<string>", username: "<string>" } });
      expect(py).toMatchObject({ ok: true, value: { id: "<string>", username: "<string>" } });
      expect(requests).toHaveLength(3);
      expect(requests).toEqual([
        {
          method: "GET",
          url: "/api/v1/users/j",
          authorization: "Bearer test-token",
          apiVersion: API_VERSION,
        },
        {
          method: "GET",
          url: "/api/v1/users/j",
          authorization: "Bearer test-token",
          apiVersion: API_VERSION,
        },
        {
          method: "GET",
          url: "/api/v1/users/j",
          authorization: "Bearer test-token",
          apiVersion: API_VERSION,
        },
      ]);
    } finally {
      await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()));
    }
  });

  it.runIf(PACKAGE_SMOKE)("attributes the complete installed Python environment without ambient resolution", () => {
    const config = loadAuditConfig(resolve(ROOT, "lockstep.yaml"));
    const artifact = resolve(ROOT, ".pydeps");
    const versionProbe = spawnSyncPython(["-c", "import platform; print(platform.python_version())"], {
      encoding: "utf8",
      floor: "3.10",
      withRuntimeDependencies: false,
      env: isolatedPythonEnv({ pythonPath: artifact }),
    });
    expect(versionProbe.status).toBe(0);
    config.regressionCi = {
      installCommand: "npm ci",
      auditCommand: "./node_modules/.bin/lockstep",
      nodeVersion: process.versions.node,
      pythonVersion: String(versionProbe.stdout).trim(),
      baseUrlEnv: "LOCKSTEP_BASE_URL",
      baseUrlSecret: "LOCKSTEP_BASE_URL",
      tokenSecret: "WHOP_API_KEY",
      environment: "audit-sandbox",
    };

    const snapshot = captureRegressionInputs(config);
    const python = snapshot.clients.find((item) => item.id === "published-py");
    expect(python?.provenance).toMatchObject({
      ecosystem: "pypi",
      artifact: { path: "examples/whop/.pydeps", files: expect.any(Number) },
      runtime: {
        version: config.regressionCi.pythonVersion,
        dependencies: { httpx: "0.28.1", "whop-sdk": VERSION },
      },
    });
    expect(python?.provenance.artifact.files).toBeGreaterThan(100);
  }, 30_000);
});
