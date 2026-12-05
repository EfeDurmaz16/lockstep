import assert from "node:assert/strict";
import { test } from "node:test";
import { detectPlatform, envValue } from "../src/platform.ts";

test("node: the running host is detected without importing a built-in", () => {
  const info = detectPlatform();
  assert.equal(info.runtime, "node");
  assert.equal(info.runtimeVersion, process.versions.node);
  assert.notEqual(info.os, "unknown");
  assert.notEqual(info.arch, "unknown");
});

test("deno, bun, edge, workers, browser and an empty scope", () => {
  assert.deepEqual(detectPlatform({ Deno: { version: { deno: "2.1.0" }, build: { os: "darwin", arch: "aarch64" } } }), { runtime: "deno", runtimeVersion: "2.1.0", os: "macos", arch: "arm64" });
  assert.deepEqual(detectPlatform({ Bun: { version: "1.2.0" }, process: { versions: { node: "22.0.0", bun: "1.2.0" }, platform: "linux", arch: "x64" } }), { runtime: "bun", runtimeVersion: "1.2.0", os: "linux", arch: "x64" });
  assert.equal(detectPlatform({ EdgeRuntime: "edge-runtime" }).runtime, "edge");
  assert.equal(detectPlatform({ navigator: { userAgent: "Cloudflare-Workers" } }).runtime, "edge");
  assert.equal(detectPlatform({ navigator: { userAgent: "Mozilla/5.0" }, document: {} }).runtime, "browser");
  assert.deepEqual(detectPlatform({}), { runtime: "unknown", runtimeVersion: "unknown", os: "unknown", arch: "unknown" });
  assert.equal(detectPlatform({ process: { versions: { node: "26.0.0" }, platform: "win32", arch: "riscv64" } }).arch, "other:riscv64");
});

test("env: an unset or empty variable is undefined", () => {
  process.env.LOCKSTEP_RUNTIME_TEST_ENV = "v";
  assert.equal(envValue("LOCKSTEP_RUNTIME_TEST_ENV"), "v");
  process.env.LOCKSTEP_RUNTIME_TEST_ENV = "";
  assert.equal(envValue("LOCKSTEP_RUNTIME_TEST_ENV"), undefined);
  delete process.env.LOCKSTEP_RUNTIME_TEST_ENV;
  assert.equal(envValue("LOCKSTEP_RUNTIME_TEST_ENV"), undefined);
});
