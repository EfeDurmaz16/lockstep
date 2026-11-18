// The kit cache: the key covers the build, the spec and the flags. A fake CLI (a real child process
// that writes a kit and counts its generate calls) stands in for dist/src/cli.js.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildHash, buildKit, kitKey, pinnedSpec, SpecNotPinned } from "../core/kits.js";
import { benchEnv } from "../core/paths.js";
import { GenerateFailed, resolveSubject } from "../core/subject.js";

let dir: string;
let cli: string;
let counter: string;

const FAKE_CLI = (counterFile: string) => `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [command, spec, , out] = process.argv.slice(2);
if (command === "generate") {
  appendFileSync(${JSON.stringify(counterFile)}, "generate\\n");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "README.md"), "# kit from " + spec + "\\n");
  process.exit(0);
}
if (command === "surface-manifest") process.exit(2);
if (command === "analyze") { writeFileSync(out, "{}"); process.exit(0); }
process.exit(2);
`;
const generations = (): number => readFileSync(counter, "utf8").split("\n").filter(Boolean).length;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bench-kits-"));
  mkdirSync(join(dir, "dist", "src"), { recursive: true });
  counter = join(dir, "generate-calls.txt");
  writeFileSync(counter, "");
  cli = join(dir, "dist", "src", "cli.js");
  writeFileSync(cli, FAKE_CLI(counter));
  writeFileSync(join(dir, "dist", "src", "other.js"), "export const a = 1;\n");
  writeFileSync(join(dir, "spec.yaml"), "openapi: 3.0.3\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("buildKit", () => {
  it("does not spawn generate a second time for the same build, spec and flags", async () => {
    const cache = join(dir, "cache");
    const first = await buildKit({ specId: `file:${join(dir, "spec.yaml")}`, lockstepCli: cli }, cache);
    expect(first).toMatchObject({ cached: false, exit: 0, manifest: false });
    expect(readFileSync(join(first.dir, "README.md"), "utf8")).toContain("spec.yaml");
    const second = await buildKit({ specId: `file:${join(dir, "spec.yaml")}`, lockstepCli: cli }, cache);
    expect(second).toMatchObject({ cached: true, dir: first.dir, key: first.key });
    expect(generations()).toBe(1);
  });

  it("changes the key when a dist/src file, the spec or the flags change", async () => {
    const spec = join(dir, "spec.yaml");
    const key = kitKey(cli, spec);
    const hash = buildHash(cli);
    writeFileSync(join(dir, "dist", "src", "other.js"), "export const a = 2;\n");
    expect(buildHash(cli)).not.toBe(hash);
    const afterBuild = kitKey(cli, spec);
    expect(afterBuild).not.toBe(key);
    writeFileSync(spec, "openapi: 3.1.0\n");
    expect(kitKey(cli, spec)).not.toBe(afterBuild);
    expect(kitKey(cli, spec, ["--mcp", "classic"])).not.toBe(kitKey(cli, spec));
    const cache = join(dir, "cache");
    await buildKit({ specId: `file:${spec}`, lockstepCli: cli }, cache);
    await buildKit({ specId: `file:${spec}`, lockstepCli: cli, flags: ["--mcp", "classic"] }, cache);
    expect(generations()).toBe(2);
  });

  it("caches a failed generate as failed", async () => {
    writeFileSync(cli, "process.stderr.write('boom\\n'); process.exit(1);\n");
    const cache = join(dir, "cache");
    const first = await buildKit({ specId: `file:${join(dir, "spec.yaml")}`, lockstepCli: cli }, cache);
    expect(first).toMatchObject({ exit: 1, cached: false });
    expect(first.stderrTail).toContain("boom");
    expect(await buildKit({ specId: `file:${join(dir, "spec.yaml")}`, lockstepCli: cli }, cache)).toMatchObject({ exit: 1, cached: true });
  });

  // F1: a generate that fails after writing part of the kit (a v1 surface manifest, no ir.json, as
  // pagerduty's strict-tsc failure does) must still reach the runner as a failed kit, never unresolved.
  it("hands the runner a failed kit even when the failed generate left a partial manifest", async () => {
    writeFileSync(
      cli,
      `import { mkdirSync, writeFileSync } from "node:fs"; import { join } from "node:path";
const [command, , , out] = process.argv.slice(2);
if (command === "generate") { mkdirSync(out, { recursive: true }); writeFileSync(join(out, "surface-manifest.json"), "{}"); process.stderr.write("strict typecheck FAILED: 42 errors\\n"); process.exit(1); }
process.exit(2);
`,
    );
    const env = { ...benchEnv(), cacheDir: join(dir, "cache"), lockstepCli: cli };
    const error = await resolveSubject({ kind: "kit", specId: `file:${join(dir, "spec.yaml")}`, lockstepCli: cli }, env).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GenerateFailed);
    const subject = (error as GenerateFailed).subject;
    expect(subject.generateFailed).toMatch(/strict typecheck FAILED/);
    expect(subject.manifest).toBeUndefined();
  });

  it("resolves house examples, traps and corpus gate ids, and refuses an unpinned id", () => {
    expect(pinnedSpec("harbor").path).toMatch(/examples\/harbor\/openapi\.yaml$/);
    expect(pinnedSpec("trap:title-api")).toMatchObject({ real: false });
    expect(pinnedSpec("resend")).toMatchObject({ real: true });
    expect(pinnedSpec("resend").sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(() => pinnedSpec("no-such-spec")).toThrow(SpecNotPinned);
  });
});
