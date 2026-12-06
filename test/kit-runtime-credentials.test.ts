// Where a call goes and what it carries (design-pr7 4.4, 5.6, stage R1): the base URL and credential order, no
// fallback from an explicit value, a set-and-empty or non-URL base URL refused as config_invalid, a stored credential
// bound to its origin, and the profile file written 0600 in a 0700 directory. The core reads no process.env.
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readProfiles, removeProfile, resolveTarget, writeProfile, type TargetInputs } from "../src/kit-runtime/core/credentials.js";
import { FailureError } from "../src/kit-runtime/core/errors.js";
import type { IdentityRow } from "../src/kit-runtime/core/row.js";
import { planTable, specFor } from "./fixtures/kit-runtime/harness.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-credentials-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let dirs = 0;
const configDir = (): string => join(scratch, `config-${(dirs += 1)}`);

const identity: IdentityRow = {
  ...planTable(specFor("harbor")!).identity,
  servers: [{ url: "https://api.harbor.example", production: true }, { url: "https://sandbox.harbor.example", name: "sandbox" }],
  baseUrl: "https://api.harbor.example",
  extraCredentialEnv: { tenantKey: "HARBOR_TENANT_KEY" },
};

function inputs(partial: Partial<TargetInputs> = {}): TargetInputs {
  return { flags: {}, env: {}, configDir: partial.configDir ?? configDir(), ...partial };
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof FailureError) return `${error.failure.reason}: ${error.failure.message}`;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("resolveTarget", () => {
  it("takes the base URL from the flag, then the env, then the profile, then the spec", () => {
    const dir = configDir();
    writeProfile(dir, "default", { baseUrl: "https://profile.harbor.example" });
    expect(resolveTarget(identity, inputs({ configDir: dir, flags: { baseUrl: "https://flag.harbor.example" }, env: { HARBOR_BASE_URL: "https://env.harbor.example" } }))).toMatchObject({ baseUrl: "https://flag.harbor.example", baseUrlSource: "flag" });
    expect(resolveTarget(identity, inputs({ configDir: dir, env: { HARBOR_BASE_URL: "https://env.harbor.example" } }))).toMatchObject({ baseUrl: "https://env.harbor.example", baseUrlSource: "env" });
    expect(resolveTarget(identity, inputs({ configDir: dir }))).toMatchObject({ baseUrl: "https://profile.harbor.example", baseUrlSource: "profile", profile: "default" });
    expect(resolveTarget(identity, inputs())).toMatchObject({ baseUrl: "https://api.harbor.example", baseUrlSource: "spec", production: true });
    expect(resolveTarget(identity, inputs({ flags: { baseUrl: "https://sandbox.harbor.example" } })).production).toBe(false);
  });

  it("refuses a base URL that is set and empty or not an http URL, and never falls back from it", () => {
    expect(refusal(() => resolveTarget(identity, inputs({ env: { HARBOR_BASE_URL: "" } })))).toMatch(/^config_invalid: HARBOR_BASE_URL is set and empty/);
    expect(refusal(() => resolveTarget(identity, inputs({ flags: { baseUrl: "  " } })))).toMatch(/^config_invalid: --base-url is set and empty/);
    expect(refusal(() => resolveTarget(identity, inputs({ flags: { baseUrl: "ftp://x.example" } })))).toMatch(/^config_invalid: --base-url is not an http or https URL/);
    expect(refusal(() => resolveTarget(identity, inputs({ env: { HARBOR_BASE_URL: "not a url" } })))).toMatch(/^config_invalid/);
  });

  it("takes the credential from stdin, then the env, then the profile, and refuses an empty one", () => {
    const dir = configDir();
    writeProfile(dir, "default", { baseUrl: "https://api.harbor.example", credential: "sk_profile_0001" });
    expect(resolveTarget(identity, inputs({ configDir: dir, stdinToken: "sk_stdin_0001\n", env: { HARBOR_API_KEY: "sk_env_0001" } })).credential).toEqual({ env: "HARBOR_API_KEY", value: "sk_stdin_0001", source: "stdin" });
    expect(resolveTarget(identity, inputs({ configDir: dir, env: { HARBOR_API_KEY: "sk_env_0001" } })).credential).toEqual({ env: "HARBOR_API_KEY", value: "sk_env_0001", source: "env" });
    expect(resolveTarget(identity, inputs({ configDir: dir })).credential).toEqual({ env: "HARBOR_API_KEY", value: "sk_profile_0001", source: "profile" });
    expect(refusal(() => resolveTarget(identity, inputs({ configDir: dir, env: { HARBOR_API_KEY: "" } })))).toMatch(/^config_invalid: HARBOR_API_KEY is set and empty/);
    expect(refusal(() => resolveTarget(identity, inputs({ stdinToken: "\n" })))).toMatch(/^config_invalid/);
    expect(resolveTarget(identity, inputs({ env: { HARBOR_TENANT_KEY: "tenant_0001" } })).extra).toEqual({ tenantKey: "tenant_0001" });
  });

  it("never sends a stored credential to another origin", () => {
    const dir = configDir();
    writeProfile(dir, "default", { baseUrl: "https://api.harbor.example", credential: "sk_profile_0002" });
    const elsewhere = resolveTarget(identity, inputs({ configDir: dir, flags: { baseUrl: "https://evil.example" } }));
    expect(elsewhere.baseUrl).toBe("https://evil.example");
    expect(elsewhere.credential).toBeUndefined();
    const sameOrigin = resolveTarget(identity, inputs({ configDir: dir, flags: { baseUrl: "https://api.harbor.example/v2" } }));
    expect(sameOrigin.credential?.source).toBe("profile");
  });

  it("refuses a profile that was named and does not exist", () => {
    expect(refusal(() => resolveTarget(identity, inputs({ flags: { profile: "staging" } })))).toMatch(/^config_invalid: there is no profile named staging/);
    expect(refusal(() => resolveTarget(identity, inputs({ env: { HARBOR_PROFILE: "" } })))).toMatch(/^config_invalid/);
  });
});

describe("the profile file", () => {
  it("is written 0600 in a 0700 directory, binds a credential to an origin, and keeps other profiles", () => {
    const dir = configDir();
    writeProfile(dir, "default", { baseUrl: "https://api.harbor.example", credential: "sk_0003" });
    writeProfile(dir, "staging", { baseUrl: "https://sandbox.harbor.example" });
    if (process.platform !== "win32") {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, "profiles.json")).mode & 0o777).toBe(0o600);
    }
    expect(readProfiles(dir)).toEqual({
      default: { baseUrl: "https://api.harbor.example", credential: "sk_0003", origin: "https://api.harbor.example" },
      staging: { baseUrl: "https://sandbox.harbor.example", origin: "https://sandbox.harbor.example" },
    });
    expect(() => writeProfile(dir, "loose", { credential: "sk_0004" })).toThrow(FailureError);
    expect(removeProfile(dir, "staging")).toBe(true);
    expect(Object.keys(readProfiles(dir))).toEqual(["default"]);
  });

  it("refuses a file that holds a credential and that other users can read, and a file that is not its format", () => {
    const dir = configDir();
    writeProfile(dir, "default", { baseUrl: "https://api.harbor.example", credential: "sk_0005" });
    if (process.platform !== "win32") {
      chmodSync(join(dir, "profiles.json"), 0o644);
      expect(refusal(() => readProfiles(dir))).toMatch(/other users can read it/);
    }
    writeFileSync(join(dir, "profiles.json"), JSON.stringify({ schema: "other", profiles: {} }), { mode: 0o600 });
    expect(refusal(() => readProfiles(dir))).toMatch(/^config_invalid/);
  });

  it("is read from the config dir the caller gives: no core file reads the process environment", () => {
    for (const file of readdirSync("src/kit-runtime/core").filter((name) => name.endsWith(".ts"))) {
      expect(readFileSync(join("src/kit-runtime/core", file), "utf8"), file).not.toMatch(/process\.env|process\[["']env/);
    }
  });
});
