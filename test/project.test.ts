import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { customerTemplatePath, findProject, isCompilerTree, loadProjectFile, packageRoot, resolveInvocationOut, resolveProject, resolveUserPath } from "../src/project.js";

describe("project config", () => {
  it("loads api.spec, generate.out, and evolve paths from lockstep.yaml", () => {
    const project = loadProjectFile(resolve("lockstep.yaml"));
    expect(project.name).toBe("Harbor");
    expect(project.spec).toBe(resolve("examples/harbor/openapi.yaml"));
    expect(project.generateOut).toBe(resolve("generated/harbor"));
    expect(project.pythonFloor).toBe("3.9");
    expect(project.evolve?.before).toBe(resolve("examples/harbor/openapi.yaml"));
    expect(project.evolve?.after).toBe(resolve("examples/harbor/openapi-v2.yaml"));
    expect(project.evolve?.scenarios).toBe(resolve("examples/harbor/scenarios/harbor.yaml"));
  });

  it("finds lockstep.yaml in the working directory", () => {
    const found = findProject(process.cwd());
    expect(found?.path).toBe(resolve("lockstep.yaml"));
    expect(found?.spec).toBe(resolve("examples/harbor/openapi.yaml"));
  });

  it("resolves the customer template from the package root", () => {
    expect(packageRoot()).toBe(resolve("."));
    expect(customerTemplatePath()).toBe(resolve("examples/customer/lockstep.yaml"));
  });

  it("publishes the CLI and fixtures, not compiled tests", async () => {
    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as {
      files: string[];
      scripts: { build: string };
      bin: { lockstep: string };
    };
    expect(pkg.files).toContain("bin/lockstep.mjs");
    expect(pkg.bin.lockstep).toBe("./bin/lockstep.mjs");
    expect(pkg.files).toContain("dist/src");
    expect(pkg.files).toContain("examples/customer");
    expect(pkg.files).toContain("examples/harbor");
    expect(pkg.files).toContain("examples/jikan");
    expect(pkg.files.some((entry) => entry.includes("test"))).toBe(false);
    expect(pkg.scripts.build).toContain("tsconfig.build.json");
  });

  it("does not invent a project when the directory has no config", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-project-"));
    expect(findProject(dir)).toBeUndefined();
  });

  it("loads an explicit config path", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-project-"));
    const path = join(dir, "lockstep.yaml");
    writeFileSync(
      path,
      [
        "name: Acme",
        "api:",
        "  spec: ./openapi.yaml",
        "  tokenEnv: ACME_TOKEN",
        "generate:",
        "  out: ./out",
        "evolve:",
        "  before: ./v1.yaml",
        "  after: ./v2.yaml",
        "",
      ].join("\n"),
    );
    const project = findProject(dir, path);
    expect(project?.name).toBe("Acme");
    expect(project?.tokenEnv).toBe("ACME_TOKEN");
    expect(project?.spec).toBe(resolve(dir, "openapi.yaml"));
    expect(project?.generateOut).toBe(resolve(dir, "out"));
    expect(project?.evolve?.before).toBe(resolve(dir, "v1.yaml"));
  });

  it("does not load Harbor when the compiler cwd is not the user's directory", () => {
    const invoked = mkdtempSync(join(tmpdir(), "lockstep-invoked-"));
    writeFileSync(
      join(invoked, "lockstep.yaml"),
      ["name: Grain", "api:", "  spec: ./openapi.json", ""].join("\n"),
    );
    const compiler = packageRoot();
    expect(isCompilerTree(compiler)).toBe(true);
    const project = resolveProject(compiler, invoked);
    expect(project?.name).toBe("Grain");
    expect(project?.spec).toBe(resolve(invoked, "openapi.json"));
    expect(resolveProject(compiler, mkdtempSync(join(tmpdir(), "lockstep-empty-")))).toBeUndefined();
  });

  it("resolves a relative spec that exists in the invoked directory", () => {
    const invoked = mkdtempSync(join(tmpdir(), "lockstep-spec-"));
    const spec = join(invoked, "openapi.json");
    writeFileSync(spec, "{}\n");
    expect(resolveUserPath("./openapi.json", packageRoot(), invoked)).toBe(spec);
  });

  it("writes a missing relative out path into the invoked directory (F02)", () => {
    const invoked = mkdtempSync(join(tmpdir(), "lockstep-out-"));
    const compiler = packageRoot();
    expect(resolveInvocationOut("./scenarios/proposed.yaml", compiler, invoked)).toBe(join(invoked, "scenarios/proposed.yaml"));
    expect(resolveInvocationOut("./adapters/typescript.ts", compiler, invoked)).toBe(join(invoked, "adapters/typescript.ts"));
    expect(resolveUserPath("./scenarios/proposed.yaml", compiler, invoked)).toBe(resolve(compiler, "scenarios/proposed.yaml"));
  });
});
