import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { REDACTED, redactString, redactValue } from "../src/redact.js";
import { startHarborServer } from "../examples/harbor/server.js";
import { loadAuditConfig, runAudit } from "../src/audit.js";

describe("redact", () => {
  it("redacts bearer headers, token keys, and known secret values", () => {
    expect(redactString("Bearer harbor_test_key")).toBe(REDACTED);
    expect(redactString("Authorization: Bearer polar_oat_exampletokenvalue")).toBe(
      `Authorization: ${REDACTED}`,
    );
    expect(redactValue({ authorization: "Bearer abc", email: "ada@example.com" })).toEqual({
      authorization: REDACTED,
      email: "ada@example.com",
    });
    expect(redactValue({ token: "secret-value", ok: true })).toEqual({ token: REDACTED, ok: true });
    expect(redactValue({
      response_api_key: "response-key",
      nested: { signingCredential: "credential-value", webhook_signature: "signature-value" },
    })).toEqual({
      response_api_key: REDACTED,
      nested: { signingCredential: REDACTED, webhook_signature: REDACTED },
    });
    expect(redactString("left secret-value right", ["secret-value"])).toBe(`left ${REDACTED} right`);
  });

  it("redacts custom key names recursively without changing unrelated values", () => {
    expect(
      redactValue(
        {
          Email: "ada@example.com",
          billing: {
            AMOUNT: 4200,
            currency: "usd",
          },
          accounts: [{ Account_Id: "acct_123", active: true }],
        },
        [],
        ["email", "amount", "account_id"],
      ),
    ).toEqual({
      Email: REDACTED,
      billing: {
        AMOUNT: REDACTED,
        currency: "usd",
      },
      accounts: [{ Account_Id: REDACTED, active: true }],
    });
  });

  it("redacts signature and id-token key families whatever the vendor calls them", () => {
    expect(
      redactValue({
        signature: "3a7f0c11d9",
        "x-signature": "3a7f0c11d9",
        "x-hub-signature-256": "sha256=3a7f0c11d9",
        "stripe-signature": "t=1,v1=3a7f0c11d9",
        id_token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
        session_token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
        jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
        signatory: "ada",
      }),
    ).toEqual({
      signature: REDACTED,
      "x-signature": REDACTED,
      "x-hub-signature-256": REDACTED,
      "stripe-signature": REDACTED,
      id_token: REDACTED,
      session_token: REDACTED,
      jwt: REDACTED,
      signatory: "ada",
    });
  });

  it("keeps literal extra redaction separate from custom key redaction", () => {
    expect(
      redactValue(
        {
          note: "account secret-value",
          custom_secret: "redact by key",
          untouched: "safe",
        },
        ["secret-value"],
        ["CUSTOM_SECRET"],
      ),
    ).toEqual({
      note: `account ${REDACTED}`,
      custom_secret: REDACTED,
      untouched: "safe",
    });
  });

  it("does not write Harbor tokens into the audit folder", async () => {
    const server = await startHarborServer(0);
    const out = mkdtempSync(join(tmpdir(), "lockstep-redact-"));
    await runAudit(loadAuditConfig(resolve("examples/harbor/audit.json")), {
      baseUrl: server.url,
      token: server.token,
      out,
    });
    await server.close();

    const files = [
      join(out, "report.json"),
      join(out, "report.html"),
      join(out, "FINDINGS.md"),
      join(out, "scenarios", "used.yaml"),
      join(out, "reproduce.sh"),
      ...readdirSync(join(out, "traces")).map((name) => join(out, "traces", name)),
    ];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toContain("harbor_test_key");
      expect(text, file).not.toMatch(/Bearer\s+[A-Za-z0-9._~+/-]{8,}/);
    }
    expect(readFileSync(join(out, "reproduce.sh"), "utf8")).toContain("LOCKSTEP_TOKEN");
  }, 60_000);

  it("keeps a signed-request header out of recorded traces", async () => {
    const hmac = "3a7f0c11d9e4b6a8f2c5b0d7e9a1c3f5b7d9e1a3";
    const server = createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.headers["x-signature"] !== hmac) {
        response.statusCode = 401;
        response.end(JSON.stringify({ error: "unsigned" }));
        return;
      }
      response.end(JSON.stringify({ echo: "ok" }));
    });
    await new Promise<void>((resolvePromise, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolvePromise);
    });

    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("test server did not bind TCP");
      const root = mkdtempSync(join(tmpdir(), "lockstep-signature-header-"));
      const specPath = join(root, "openapi.yaml");
      const scenarioPath = join(root, "scenarios.yaml");
      const out = join(root, "audit");
      writeFileSync(
        specPath,
        [
          "openapi: 3.0.3",
          "info: { title: Signed Request, version: '1' }",
          "paths:",
          "  /echo:",
          "    get:",
          "      operationId: getEcho",
          "      responses:",
          "        '200':",
          "          description: ok",
          "          content:",
          "            application/json:",
          "              schema:",
          "                type: object",
          "                properties: { echo: { type: string } }",
          "",
        ].join("\n"),
      );
      writeFileSync(
        scenarioPath,
        ["name: Signed Request", "scenarios:", "  - name: echo", "    steps:", "      - operation: getEcho", ""].join("\n"),
      );

      const result = await runAudit(
        { name: "Signed Request", mode: "live", spec: specPath, scenarios: scenarioPath },
        {
          baseUrl: `http://127.0.0.1:${address.port}`,
          out,
          headers: { "X-Signature": hmac },
        },
      );

      expect(result.runs[0]?.report.observations[0]?.status).toBe(200);
      const traces = readdirSync(join(out, "traces")).map((name) => join(out, "traces", name));
      expect(traces.length).toBeGreaterThan(0);
      for (const file of traces) {
        const text = readFileSync(file, "utf8");
        expect(text, file).not.toContain(hmac);
        expect(text, file).toContain(REDACTED);
      }
    } finally {
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  }, 60_000);

  it("uses a scenario token for both execution and evidence scrubbing", async () => {
    const token = "inline-scenario-credential-314159";
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      response.setHeader("content-type", "application/json");
      if (url.pathname !== "/echo" || url.searchParams.get("api_key") !== token) {
        response.statusCode = 401;
        response.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      response.end(JSON.stringify({ echo: token }));
    });
    await new Promise<void>((resolvePromise, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolvePromise);
    });

    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("test server did not bind TCP");
      const root = mkdtempSync(join(tmpdir(), "lockstep-scenario-token-"));
      const specPath = join(root, "openapi.yaml");
      const scenarioPath = join(root, "scenarios.yaml");
      const out = join(root, "audit");
      writeFileSync(
        specPath,
        [
          "openapi: 3.0.3",
          "info: { title: Scenario Token, version: '1' }",
          "components:",
          "  securitySchemes:",
          "    token: { type: apiKey, in: query, name: api_key }",
          "security: [{ token: [] }]",
          "paths:",
          "  /echo:",
          "    get:",
          "      operationId: getEcho",
          "      parameters:",
          "        - { in: query, name: marker, schema: { type: string } }",
          "      responses:",
          "        '200':",
          "          description: ok",
          "          content:",
          "            application/json:",
          "              schema:",
          "                type: object",
          "                properties: { echo: { type: string } }",
          "",
        ].join("\n"),
      );
      writeFileSync(
        scenarioPath,
        [
          "name: Scenario Token",
          `token: ${token}`,
          "scenarios:",
          "  - name: echo",
          "    steps:",
          "      - operation: getEcho",
          "        query:",
          `          marker: ${token}`,
          "",
        ].join("\n"),
      );

      const result = await runAudit(
        { name: "Scenario Token", mode: "live", spec: specPath, scenarios: scenarioPath },
        { baseUrl: `http://127.0.0.1:${address.port}`, out },
      );

      expect(result.runs[0]?.report.observations[0]?.status).toBe(200);
      const files = [
        join(out, "scenarios", "used.yaml"),
        ...readdirSync(join(out, "traces")).map((name) => join(out, "traces", name)),
      ];
      for (const file of files) expect(readFileSync(file, "utf8"), file).not.toContain(token);
    } finally {
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  }, 60_000);
});
