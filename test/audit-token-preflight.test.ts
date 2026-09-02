import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAuditConfig, loadScenarios, runAudit } from "../src/audit.js";

const SPEC = [
  "openapi: 3.0.3",
  "info: { title: Token Preflight, version: '1' }",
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
  "                required: [id]",
  "                properties:",
  "                  id: { type: string }",
  "",
].join("\n");

const SCENARIOS = [
  "scenarios:",
  "  - name: read widget",
  "    steps:",
  "      - name: get widget",
  "        operation: getWidget",
  "        args: { id: wid_1 }",
  "",
].join("\n");

const UNAUTHENTICATED_SCENARIOS = [
  "scenarios:",
  "  - name: read widget",
  "    auth: false",
  "    steps:",
  "      - name: get widget",
  "        operation: getWidget",
  "        args: { id: wid_1 }",
  "",
].join("\n");

const STEP_OPT_OUT_SCENARIOS = [
  "scenarios:",
  "  - name: read widget",
  "    steps:",
  "      - name: get widget",
  "        operation: getWidget",
  "        auth: false",
  "        args: { id: wid_1 }",
  "",
].join("\n");

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function fixture(
  tokenEnv?: string,
  scenarios: string = SCENARIOS,
  withClient: boolean = tokenEnv !== undefined,
): Promise<{ configPath: string; requests: () => number }> {
  let requestCount = 0;
  const server = createServer((_request, response) => {
    requestCount += 1;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ id: "wid_1" }));
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  const root = mkdtempSync(join(tmpdir(), "lockstep-token-preflight-"));
  writeFileSync(join(root, "openapi.yaml"), SPEC);
  writeFileSync(join(root, "scenarios.yaml"), scenarios);
  if (withClient) {
    mkdirSync(join(root, "client"));
    writeFileSync(
      join(root, "client", "adapter.ts"),
      `export class PublishedClient {
  constructor(_baseUrl: string, token?: string) {
    if (!token) throw new Error("published client token is required");
  }
  getWidget(id: string): { id: string } { return { id }; }
}
`,
    );
  }
  const configPath = join(root, "lockstep.yaml");
  writeFileSync(configPath, [
    "name: Token Preflight",
    "mode: live",
    "api:",
    "  spec: ./openapi.yaml",
    `  baseUrl: http://127.0.0.1:${address.port}`,
    ...(tokenEnv ? [`  tokenEnv: ${tokenEnv}`] : []),
    "scenarios: ./scenarios.yaml",
    ...(withClient ? [
      "clients:",
      "  - id: published-ts",
      "    label: Published TypeScript",
      "    language: ts",
      "    path: ./client/adapter.ts",
      "    className: PublishedClient",
      "    kind: published",
      "    version: 1.0.0",
      "    provenance:",
      "      ecosystem: local",
      "      artifact: ./client",
    ] : []),
    "",
  ].join("\n"));
  return { configPath, requests: () => requestCount };
}

describe("audit token preflight", () => {
  it("fails configured authentication before making an HTTP request", async () => {
    const tokenEnv = `LOCKSTEP_MISSING_TOKEN_${process.pid}`;
    delete process.env[tokenEnv];
    const fx = await fixture(tokenEnv);
    const config = loadAuditConfig(fx.configPath);

    expect(config.tokenEnvConfigured).toBe(true);
    await expect(runAudit(config)).rejects.toThrow(`live audit configuration needs a token from ${tokenEnv}`);
    expect(fx.requests()).toBe(0);
  });

  it("does not invent an authentication requirement for an unauthenticated config", async () => {
    const fx = await fixture();
    const config = loadAuditConfig(fx.configPath);

    expect(config.tokenEnv).toBe("LOCKSTEP_TOKEN");
    expect(config.tokenEnvConfigured).toBe(false);
    const result = await runAudit(config);
    expect(result.findings).toEqual([]);
    expect(fx.requests()).toBe(1);
  }, 30_000);

  it("does not require a configured token when every scenario opts out of authentication", async () => {
    const tokenEnv = `LOCKSTEP_MISSING_TOKEN_${process.pid}`;
    delete process.env[tokenEnv];
    const fx = await fixture(tokenEnv, UNAUTHENTICATED_SCENARIOS, false);
    const config = loadAuditConfig(fx.configPath);

    expect(config.tokenEnvConfigured).toBe(true);
    const result = await runAudit(config);
    expect(result.findings).toEqual([]);
    expect(fx.requests()).toBe(1);
  }, 30_000);

  it("does not require a configured token when every step opts out of authentication", async () => {
    const tokenEnv = `LOCKSTEP_MISSING_TOKEN_${process.pid}`;
    delete process.env[tokenEnv];
    const fx = await fixture(tokenEnv, STEP_OPT_OUT_SCENARIOS, false);
    const config = loadAuditConfig(fx.configPath);

    const result = await runAudit(config);
    expect(result.findings).toEqual([]);
    expect(fx.requests()).toBe(1);
  }, 30_000);

  it("keeps the checked-in customer template runnable without a token", () => {
    const config = loadAuditConfig(resolve("examples/customer/lockstep.yaml"));
    expect(config.tokenEnvConfigured).toBe(true);
    expect(loadScenarios(config.scenarios!).scenarios.every((scenario) => scenario.auth === false)).toBe(true);
  });

  it("keeps the public Jikan audit configuration unauthenticated", () => {
    const config = loadAuditConfig(resolve("examples/jikan/lockstep.yaml"));
    expect(config.tokenEnvConfigured).toBe(false);
  });
});
