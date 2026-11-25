// `hints: off` (design-pr3 decision 2) on a kit, end to end through the built CLI: the owner's x-speakeasy-* keys
// are not read anywhere, so the kit's graph.ndjson holds no owner-hint fact and the paging comes from inference,
// while `hints: on` keeps them. verify and the publish proof read the spec with the same setting, so a hints-off
// kit verifies and proves. Before this, only the name solver honored the setting: the lowerer still read the
// hints, and graph.ndjson was byte for byte the same with hints on and off.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { proveArtifactManifest, parseReleaseManifest } from "../src/artifact-proof.js";

const CLI = resolve("dist/src/cli.js");
const SPEC = resolve("test/fixtures/hints/polar-slice.json");
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A project folder whose lockstep.yaml sets `hints`, generated into ./kit. */
function project(hints: "on" | "off"): { dir: string; kit: string; run: (...args: string[]) => ReturnType<typeof spawnSync> } {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-hints-${hints}-`));
  dirs.push(dir);
  copyFileSync(SPEC, join(dir, "openapi.json"));
  writeFileSync(join(dir, "lockstep.yaml"), `api:\n  spec: openapi.json\ngenerate:\n  out: kit\nhints: ${hints}\n`);
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
  return { dir, kit: join(dir, "kit"), run };
}

describe("hints: off on a kit", () => {
  const on = project("on");
  const off = project("off");

  it("keeps owner-hint facts out of graph.ndjson only when off", () => {
    for (const side of [on, off]) {
      const result = side.run("generate", "--skip-go-gate");
      expect(result.status, String(result.stderr)).toBe(0);
    }
    const graphOn = readFileSync(join(on.kit, "graph.ndjson"), "utf8");
    const graphOff = readFileSync(join(off.kit, "graph.ndjson"), "utf8");
    expect(graphOn).toContain('"owner-hint"');
    expect(graphOff).not.toContain('"owner-hint"');
    expect(graphOff).not.toBe(graphOn);
  });

  it("verifies and proves a hints-off kit", () => {
    const verify = off.run("verify");
    expect(verify.status, `${String(verify.stdout)}${String(verify.stderr)}`).toBe(0);
    const release = parseReleaseManifest(JSON.parse(readFileSync(join(off.kit, "release-manifest.json"), "utf8")));
    expect(proveArtifactManifest(off.kit, release)).toContain("generated file hashes agree");
  });
});
