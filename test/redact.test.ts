import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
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
    expect(redactString("left secret-value right", ["secret-value"])).toBe(`left ${REDACTED} right`);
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
});
