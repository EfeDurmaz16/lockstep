import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The runtime is vendored byte for byte (design decision 4): every import is relative and stays inside
// src, the core path uses no Node built-in, and no kit identity or generator interpolation is left in
// any file but the constants fixture.

const src = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const files = readdirSync(src).filter((name) => name.endsWith(".ts")).sort();
const text = (name: string): string => readFileSync(join(src, name), "utf8");
const specifiers = (source: string): string[] => [...source.matchAll(/\b(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/g)].map((match) => match[1]!);

test("the files of design 1.1 are all there", () => {
  const expected = ["api-promise", "auth", "client", "constants", "descriptor", "errors", "hooks", "index", "log", "multipart", "oauth", "otel", "pagination", "platform", "redact", "request", "retry", "streaming", "testing", "webhooks"];
  assert.deepEqual(files, expected.map((name) => `${name}.ts`));
});

test("imports are relative .ts paths to files in src; only testing.ts imports Node built-ins", () => {
  for (const name of files) {
    for (const specifier of specifiers(text(name))) {
      if (name === "testing.ts" && specifier.startsWith("node:")) continue;
      assert.match(specifier, /^\.\/[a-z-]+\.ts$/, `${name} imports ${specifier}`);
      assert.ok(files.includes(specifier.slice(2)), `${name} imports a missing file ${specifier}`);
    }
  }
});

test("the core path reads no Node global", () => {
  for (const name of files.filter((file) => file !== "testing.ts")) {
    const source = text(name);
    assert.doesNotMatch(source, /(?<![.\w])(?:process|Buffer|require|__dirname)\s*[.(]/, name);
  }
});

test("no generator interpolation and no kit identity outside the constants fixture", () => {
  const generator = /\$\{(?:JSON\.stringify|brand\.|api\.|TS_|IDEMPOTENCY_HEADER_JSON|credentialNames|okBody|logicalReturn|coreName|className|compiledAuthSchemes)/;
  for (const name of files) {
    const source = text(name);
    assert.doesNotMatch(source, generator, name);
    if (name !== "constants.ts") assert.doesNotMatch(source, /harbor/i, name);
  }
});
