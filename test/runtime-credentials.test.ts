import { describe, expect, it } from "vitest";
import { CredentialRefused, createCredentialStore, isLoopbackHost } from "../src/runtime/credentials.js";

describe("runtime credential store", () => {
  it("binds an unbound secret to the first origin it is used for and refuses every other origin", () => {
    const store = createCredentialStore();
    const added = store.add("GITHUB_TOKEN", "ghp_secretvalue123", { from: "env" });
    expect(added).toEqual({ name: "GITHUB_TOKEN", origins: [], from: "env" });
    expect(JSON.stringify(added)).not.toContain("ghp_secretvalue123");
    expect(store.authorize("GITHUB_TOKEN", "https://api.github.com/repos/x/y")).toBe("Bearer ghp_secretvalue123");
    expect(store.get("GITHUB_TOKEN")?.origins).toEqual(["https://api.github.com"]);
    const wrong = (): string => store.authorize("GITHUB_TOKEN", "https://evil.example/collect");
    expect(wrong).toThrow(CredentialRefused);
    expect(wrong).toThrow(/^refused: /);
    try {
      wrong();
    } catch (error) {
      expect((error as CredentialRefused).code).toBe("wrong-origin");
      expect((error as Error).message).not.toContain("ghp_secretvalue123");
    }
    expect(() => store.bind("GITHUB_TOKEN", "https://evil.example/")).toThrow(/wrong|not sent|bound/);
    expect(store.authorize("GITHUB_TOKEN", "https://api.github.com/other", "raw")).toBe("ghp_secretvalue123");
  });

  it("refuses plain http to a host that is not loopback and allows it to loopback", () => {
    const store = createCredentialStore();
    store.add("LOCKSTEP_TOKEN", "lockstep-secret-1", { from: "env-file", origins: ["http://api.example.com", "http://127.0.0.1:8080"] });
    try {
      store.authorize("LOCKSTEP_TOKEN", "http://api.example.com/v1");
      throw new Error("authorize did not throw");
    } catch (error) {
      expect(error).toBeInstanceOf(CredentialRefused);
      expect((error as CredentialRefused).code).toBe("plain-http");
      expect((error as Error).message).toMatch(/^refused: .*https/);
    }
    expect(store.authorize("LOCKSTEP_TOKEN", "http://127.0.0.1:8080/v1")).toBe("Bearer lockstep-secret-1");
    // An IPv6 form that embeds 127.0.0.1 is not a loopback host for this rule.
    expect(isLoopbackHost("[::ffff:7f00:1]")).toBe(false);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("127.9.9.9")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
  });

  it("finds and redacts registered secrets on top of the shared redactor", () => {
    const store = createCredentialStore();
    store.add("A", "plain-secret-value-42", { from: "env" });
    store.add("SHORT", "abc", { from: "stdin" });
    const text = "token plain-secret-value-42 and Bearer polar_oat_examplevalue99 and abc";
    expect(store.contains(text)).toBe(true);
    expect(store.contains("nothing here abc")).toBe(false);
    const redacted = store.redact(text);
    expect(redacted).not.toContain("plain-secret-value-42");
    expect(redacted).not.toContain("polar_oat_examplevalue99");
    expect(redacted).toContain("[REDACTED]");
    expect(store.isSecretHeader("x-custom", "prefix plain-secret-value-42")).toBe(true);
    expect(store.isSecretHeader("x-custom", "abc")).toBe(true);
    expect(store.isSecretHeader("authorization", "Bearer some-unregistered-token")).toBe(true);
    expect(store.isSecretHeader("accept", "application/json")).toBe(false);
  });
});
