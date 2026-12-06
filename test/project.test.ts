import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { customerTemplatePath, findProject, isCompilerTree, loadProjectFile, packageRoot, parseOwnershipSettings, parseReleaseSettings, resolveInvocationOut, resolveProject, resolveUserPath } from "../src/project.js";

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

describe("the project file's release and ownership blocks", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const project = (yaml: string) => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-project-release-"));
    dirs.push(dir);
    const path = join(dir, "lockstep.yaml");
    writeFileSync(path, yaml);
    return loadProjectFile(path);
  };

  it("reads every release field and the user globs", () => {
    const loaded = project([
      "api:",
      "  spec: openapi.yaml",
      "release:",
      "  mode: pragmatic",
      "  wireOnlyBreak: major",
      "  behavioral: major",
      "  preOneShift: false",
      "  failOn: observed",
      "  rules:",
      "    ts.param.added-optional:",
      "      requires: patch",
      "      reason: options bag members are never positional here",
      "    response-property-removed:",
      "      severity: medium",
      "      reason: clients ignore this field, ticket API-12",
      "ownership:",
      "  user:",
      "    - sdk/helpers/**",
      "    - docs/guides/*.md",
      "",
    ].join("\n"));
    expect(loaded.release).toEqual({
      mode: "pragmatic",
      wireOnlyBreak: "major",
      behavioral: "major",
      preOneShift: false,
      failOn: "observed",
      rules: {
        "ts.param.added-optional": { requires: "patch", reason: "options bag members are never positional here" },
        "response-property-removed": { severity: "medium", reason: "clients ignore this field, ticket API-12" },
      },
    });
    expect(loaded.ownership).toEqual({ user: ["sdk/helpers/**", "docs/guides/*.md"] });
  });

  it("leaves both absent when the file has neither", () => {
    const loaded = project("api:\n  spec: openapi.yaml\n");
    expect(loaded).not.toHaveProperty("release");
    expect(loaded).not.toHaveProperty("ownership");
  });

  it("refuses a rule override without a reason at load", () => {
    expect(() => project("release:\n  rules:\n    go.field.removed:\n      requires: minor\n")).toThrow(/release\.rules\.go\.field\.removed has no reason/);
    expect(() => parseReleaseSettings({ rules: { x: { severity: "info", reason: "   " } } })).toThrow(/has no reason/);
    expect(() => parseReleaseSettings({ rules: { x: { reason: "why" } } })).toThrow(/sets neither requires nor severity/);
  });

  it("refuses unknown keys and values outside each field's set", () => {
    expect(() => parseReleaseSettings({ mode: "loose" })).toThrow(/release\.mode must be compile or pragmatic/);
    expect(() => parseReleaseSettings({ failOn: "always" })).toThrow(/release\.failOn must be breaking, observed or never/);
    expect(() => parseReleaseSettings({ preOneShift: "yes" })).toThrow(/release\.preOneShift must be true or false/);
    expect(() => parseReleaseSettings({ bump: "major" })).toThrow(/release has unknown key: bump/);
    expect(() => parseReleaseSettings({ rules: { x: { requires: "huge", reason: "r" } } })).toThrow(/release\.rules\.x\.requires must be major, minor, patch or none/);
    expect(() => parseReleaseSettings({ rules: { x: { severity: "fatal", reason: "r" } } })).toThrow(/severity must be critical, high, medium, low or info/);
    expect(() => parseReleaseSettings({ rules: { x: { requires: "patch", reason: "r", note: "n" } } })).toThrow(/unknown key: note/);
  });

  it("refuses ownership globs that leave the kit folder", () => {
    expect(() => parseOwnershipSettings({ user: ["../outside/**"] })).toThrow(/must be relative to the kit folder/);
    expect(() => parseOwnershipSettings({ user: ["/etc/*"] })).toThrow(/must be relative to the kit folder/);
    expect(() => parseOwnershipSettings({ user: "sdk/**" })).toThrow(/must be a list of globs/);
    expect(() => parseOwnershipSettings({ team: ["x"] })).toThrow(/unknown key: team/);
    expect(parseOwnershipSettings({ user: [] })).toBeUndefined();
  });
});
