import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnv, parseEnvText } from "../src/env.js";
import { REDACTED, redactString } from "../src/redact.js";

describe("env", () => {
  it("loads KEY=value and a bare Polar OAT without requiring a key name", () => {
    const parsed = parseEnvText("LOCKSTEP_TOKEN=from-key\n");
    expect(parsed.LOCKSTEP_TOKEN).toBe("from-key");
    const bare = parseEnvText("polar_oat_exampletokenvalue\n");
    expect(bare.LOCKSTEP_TOKEN).toBe("polar_oat_exampletokenvalue");
    expect(bare.POLAR_ACCESS_TOKEN).toBe("polar_oat_exampletokenvalue");
  });

  it("redacts Polar OATs", () => {
    expect(redactString("Authorization: Bearer polar_oat_exampletokenvalue")).toContain(REDACTED);
    expect(redactString("polar_oat_exampletokenvalue")).toBe(REDACTED);
  });

  it("does not read env files when the corpus child disable marker is set", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-env-disabled-"));
    writeFileSync(join(root, ".env"), "LOCKSTEP_SENTINEL=must-not-load\n");
    const previousMarker = process.env.LOCKSTEP_DISABLE_ENV_FILE;
    const previousSentinel = process.env.LOCKSTEP_SENTINEL;
    delete process.env.LOCKSTEP_SENTINEL;
    process.env.LOCKSTEP_DISABLE_ENV_FILE = "1";
    try {
      expect(loadEnv(root)).toEqual({});
      expect(process.env.LOCKSTEP_SENTINEL).toBeUndefined();
    } finally {
      if (previousMarker === undefined) delete process.env.LOCKSTEP_DISABLE_ENV_FILE;
      else process.env.LOCKSTEP_DISABLE_ENV_FILE = previousMarker;
      if (previousSentinel === undefined) delete process.env.LOCKSTEP_SENTINEL;
      else process.env.LOCKSTEP_SENTINEL = previousSentinel;
    }
  });
});
