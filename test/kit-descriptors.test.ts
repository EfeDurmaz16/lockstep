/**
 * `lockstep vectors descriptors` (gate G6-17): the descriptors each language rendered in a generated kit, read back
 * from the kit's files, equal descriptorJson for the spec, and a rendered value that drifts is reported.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const CLI = join(ROOT, "dist/src/cli.js");
const SPEC = join(ROOT, "examples/harbor/openapi.yaml");

interface Dump {
  schema: string;
  targets: Record<"ts" | "python" | "go", { files: string[]; rendered: Record<string, unknown>; expected: Record<string, unknown>; errors: string[] }>;
  problems: { target: string; key: string; problem: string }[];
  errors: string[];
}

const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-descriptors-"));
const kit = join(scratch, "kit");
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function cli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: scratch, encoding: "utf8", env: { ...process.env, TMPDIR: scratch } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function dump(): { status: number | null; json: Dump } {
  const result = cli(["vectors", "descriptors", SPEC, "--kit", kit, "--json"]);
  return { status: result.status, json: JSON.parse(result.stdout) as Dump };
}

/** Replace the first match of `pattern` in the first file under `dir` (by name) that has one. */
function mutate(dir: string, extension: string, pattern: RegExp, replacement: string): void {
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(extension)) continue;
    const path = join(dir, name);
    const text = readFileSync(path, "utf8");
    if (!pattern.test(text)) continue;
    writeFileSync(path, text.replace(pattern, replacement));
    return;
  }
  throw new Error(`no ${pattern} in ${dir}`);
}

describe("lockstep vectors descriptors", () => {
  beforeAll(() => {
    const generated = cli(["generate", SPEC, "--out", kit, "--skip-gates"]);
    expect(generated.status, generated.stderr).toBe(0);
  }, 300_000);

  test("every rendered descriptor of the Harbor kit reads back to descriptorJson in all three languages", () => {
    const { status, json } = dump();
    expect(json.schema).toBe("lockstep.kit-descriptors/v1");
    expect(json.problems).toEqual([]);
    expect(json.errors).toEqual([]);
    for (const target of ["ts", "python", "go"] as const) {
      const row = json.targets[target];
      expect(Object.keys(row.expected).length).toBeGreaterThan(0);
      expect(Object.keys(row.rendered).sort()).toEqual(Object.keys(row.expected).sort());
      expect(row.rendered).toEqual(row.expected);
    }
    expect(status).toBe(0);
  }, 120_000);

  test("a rendered value that drifts is reported for that language and operation, exit 1", () => {
    const pkg = readdirSync(join(kit, "src")).find((name) => !name.startsWith("."))!;
    mutate(join(kit, "sdk", "resources"), ".ts", /"retry":"safe"/, "\"retry\":\"never\"");
    mutate(join(kit, "src", pkg, "resources"), ".py", /"retry": "safe"/, "\"retry\": \"never\"");
    mutate(join(kit, "go"), ".go", /Retry:(\s+)"safe"/, "Retry:$1\"never\"");
    const { status, json } = dump();
    expect(status).toBe(1);
    expect(json.problems.map((problem) => `${problem.target} ${problem.problem}`).sort()).toEqual(["go differs", "python differs", "ts differs"]);
  }, 120_000);
});
