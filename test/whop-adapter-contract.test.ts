import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { clientSubjects, loadAuditConfig } from "../src/audit.js";
import { openContract } from "../src/contract/doc.js";
import { resolveOperation } from "../src/flows/authored.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { parseScenarioDoc } from "../src/scenario.js";
import { header } from "../src/wirekit/exchange.js";
import type { Script } from "../src/wirekit/script.js";
import { parseOpenApi } from "./helpers/compat.js";
import { callOf, subjectsOnSessions } from "./support/subjects-on-sessions.js";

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

    // Each configured client is the subject an audit starts (clientSubjects), on its own recording server.
    const config = loadAuditConfig(resolve(ROOT, "lockstep.yaml"));
    const step = parseScenarioDoc(text(`${ROOT}/scenarios/whop.yaml`)).scenarios[0]!.steps[0]!;
    expect(step).toMatchObject({ operation: "getUser", args: { id: "j" } });
    const contract = openContract(resolve(ROOT, "openapi.yaml"));
    const operationKey = resolveOperation(contract, step.operation)!;
    expect(operationKey).toBe("GET /users/{id}");
    const scratch = mkdtempSync(join(tmpdir(), "lockstep-whop-smoke-"));
    const runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
    const clients = clientSubjects(config.clients ?? [], config.headers ?? {}, runtime);
    const ids = (config.clients ?? []).map((client) => client.id);
    expect(ids).toEqual(["published-ts", "published-py"]);
    const bench = await subjectsOnSessions(ids, (deps) => clients.extra!.start(deps), { contract, runtime, scratch, credential: "test-token", basePath: "/api/v1" });
    try {
      const script: Script = { steps: [{ match: { method: "GET", path: "/api/v1/users/j" }, respond: [{ status: 200, body: { json: USER } }] }] };
      for (const id of ids) {
        const subject = bench.subject(id);
        expect(subject.loadFailure(), id).toBeUndefined();
        const got = await subject.invoke(callOf(`smoke-${id}`, operationKey, script, { path: step.args as Record<string, unknown> }));
        expect(got.kind, id).toBe("ran");
        if (got.kind !== "ran") continue;
        expect(got.outcome.kind, JSON.stringify(got.outcome)).toBe("value");
        if (got.outcome.kind === "value") expect(got.outcome.value, id).toMatchObject({ id: "user_test", username: "j" });
        expect(got.records.map((record) => ({
          method: record.exchange.request.method,
          path: record.exchange.request.path,
          authorization: header(record.exchange.request, "authorization"),
          apiVersion: header(record.exchange.request, "api-version-date"),
        })), id).toEqual([{ method: "GET", path: "/api/v1/users/j", authorization: "Bearer test-token", apiVersion: API_VERSION }]);
      }
    } finally {
      await bench.close();
      clients.cleanup();
      await runtime.workspace.dispose();
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 120_000);
});
