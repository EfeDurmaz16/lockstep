import { describe, expect, it } from "vitest";
import { parseNpmPackJson } from "../src/npm-pack.js";

const entry = { filename: "a-1.0.0.tgz", files: [{ path: "package.json" }, { path: "index.js" }], size: 10 };

describe("npm pack --json", () => {
  it("reads npm 11's array and npm 12's object keyed by package name", () => {
    expect(parseNpmPackJson(JSON.stringify([entry], null, 2)).files).toEqual(["package.json", "index.js"]);
    expect(parseNpmPackJson(JSON.stringify({ a: entry }, null, 2)).filename).toBe("a-1.0.0.tgz");
  });

  it("skips lifecycle output that contains [ or { before the JSON", () => {
    const stdout = `> a@1.0.0 prepack\n> node build.mjs {quiet} [x]\n\n${JSON.stringify([entry], null, 2)}\n`;
    expect(parseNpmPackJson(stdout).filename).toBe("a-1.0.0.tgz");
  });

  it("skips a JSON-shaped log line before the pack JSON", () => {
    const stdout = `{"level":"info","msg":"built"}\n${JSON.stringify({ a: entry }, null, 2)}`;
    expect(parseNpmPackJson(stdout).filename).toBe("a-1.0.0.tgz");
  });

  it("refuses output with no JSON, or JSON for more than one package", () => {
    expect(() => parseNpmPackJson("> a@1.0.0 prepack\nnothing here\n")).toThrow("npm pack did not return JSON");
    expect(() => parseNpmPackJson(JSON.stringify([entry, entry]))).toThrow("describes 2 packages, expected 1");
  });
});
