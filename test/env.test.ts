import { describe, expect, it } from "vitest";
import { parseEnvText } from "../src/env.js";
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
});
