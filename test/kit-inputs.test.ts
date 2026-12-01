// Generation inputs (design-pr3 3.12 and 4.18, M2.2): resolveInputs is the one options builder. On Harbor (a
// project file), Widget (a spec named on the command line, no project) and a kit holding a v1 lock it reads the
// project, the spec text exactly once, the lock (migrating v1 with notes), the release state and the action pin;
// inputsFingerprint is stable across calls, blind to where files sit, and moves with any option. No HTTP: inputs
// are files.
import fs, { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { planClient } from "../src/client/plan.js";
import { contractDigest } from "../src/graph/hash.js";
import { openApi } from "../src/graph/lower.js";
import { resolveInputs, type Invocation } from "../src/kit/inputs.js";
import { inputsFingerprint } from "./support/inputs-fingerprint.js";
import { formatRelease, RELEASE_FILE, RELEASE_SCHEMA } from "../src/kit/release.js";
import { formatLock, LOCK_FORMAT, lockFrom } from "../src/lock/v2.js";
import { contentDigest } from "../src/source/document.js";
import { parseReleaseManifest, proofInputs, proveArtifactManifest } from "../src/artifact-proof.js";
import { commandGeneration } from "../src/commands/shared.js";
import { repoSources, targetInputs } from "../src/train/plan.js";
import { graphOfView } from "../src/graph/legacy.js";
import { generateKit, writeKit } from "../src/kit/generate.js";
import { loadProjectFile } from "../src/project.js";
import { verifyInputs } from "../src/kit/verify.js";

const HARBOR_DIR = resolve("examples/harbor");
const WIDGET = resolve("examples/widget/openapi.yaml");
const LOCK_V1 = resolve("test/fixtures/lock-v1/harbor-polished");
const dirs: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-kit-inputs-"));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

/** resolveInputs with a count of how often each path was read. */
function counted(kitDir: string, invocation: Invocation): { inputs: ReturnType<typeof resolveInputs>; reads: Map<string, number> } {
  const reads = new Map<string, number>();
  const real = fs.readFileSync;
  vi.spyOn(fs, "readFileSync").mockImplementation(((path: fs.PathOrFileDescriptor, options?: unknown) => {
    const key = resolve(String(path));
    reads.set(key, (reads.get(key) ?? 0) + 1);
    return real(path, options as never);
  }) as typeof fs.readFileSync);
  syncBuiltinESMExports();
  try {
    return { inputs: resolveInputs(kitDir, invocation), reads };
  } finally {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  }
}

describe("resolveInputs", () => {
  it("reads Harbor's project file and spec, once, and writes the kit-root project file only into a folder without one", () => {
    const kit = scratch();
    const { inputs, reads } = counted(kit, { cwd: HARBOR_DIR });
    const spec = join(HARBOR_DIR, "openapi.yaml");
    expect(inputs.spec.input).toBe(spec);
    expect(inputs.spec.text).toBe(readFileSync(spec, "utf8"));
    expect(inputs.spec.digest).toBe(contentDigest(inputs.spec.text));
    expect(reads.get(spec)).toBe(1);
    expect(inputs.project?.name).toBe("Harbor");
    expect(inputs.client.identity.tokenEnv).toBe("LOCKSTEP_TOKEN");
    expect(inputs.options).toMatchObject({ sanitizeIds: true, pythonLie: false, strict: false, pythonFloor: "3.9", writeProjectFile: true });
    expect(inputs.options.style).toEqual({ fullDocs: true, conventionalOrder: false, blankLineRhythm: false });
    expect(inputs.options.mcpServer?.tokenEnv).toBe("LOCKSTEP_TOKEN");
    expect(inputs.lock).toBeUndefined();
    expect(inputs.lockNotes).toEqual([]);
    // info.version 2026-08 is not a package version npm and Python share, so the kit is 0.1.0, as today.
    expect(inputs.release).toEqual({ schema: RELEASE_SCHEMA, version: "0.1.0", entries: [] });
    expect(inputs.generator.name).toBe("lockstep");
    expect(inputs.pins).toEqual({});
  });

  it("takes Widget from the command line with no project file", () => {
    const kit = scratch();
    const { inputs, reads } = counted(kit, { cwd: kit, specOverride: WIDGET, mcpMode: "classic", sanitizeIds: false, version: "1.4.0" });
    expect(reads.get(WIDGET)).toBe(1);
    expect(inputs.project).toBeUndefined();
    expect(inputs.client.mcpMode).toBe("classic");
    expect(inputs.client.identity.version).toBe("1.4.0");
    expect(inputs.release.version).toBe("1.4.0");
    expect(inputs.options.sanitizeIds).toBe(false);
    expect(inputs.options.mcpServer).toBeUndefined();
    expect(inputs.options.registries).toEqual({ npm: false, pypi: false });
  });

  it("migrates a kit's v1 lock against its stored spec copy and keeps the notes", () => {
    const { inputs, reads } = counted(LOCK_V1, { cwd: LOCK_V1 });
    expect(inputs.options.writeProjectFile).toBe(false);
    expect(inputs.lock?.format).toBe(LOCK_FORMAT);
    expect(inputs.lockNotes[0]).toContain("lock format 1 migrated to format 2");
    expect(Object.values(inputs.lock!.units).filter((unit) => unit.polishVersion).length).toBe(12);
    // The spec is the kit's own copy here, so the one file is read once for the spec and once more as the stored copy.
    expect(reads.get(join(LOCK_V1, "openapi.yaml"))).toBe(2);
    expect(reads.get(join(LOCK_V1, "lockstep.lock"))).toBe(1);
  });

  it("migrates against the current spec, and says so, when the kit has no stored copy", () => {
    const kit = scratch();
    copyFileSync(join(LOCK_V1, "lockstep.lock"), join(kit, "lockstep.lock"));
    const { inputs, reads } = counted(kit, { cwd: kit, specOverride: join(LOCK_V1, "openapi.yaml") });
    expect(reads.get(join(LOCK_V1, "openapi.yaml"))).toBe(1);
    expect(inputs.lockNotes[0]).toContain("no stored spec copy");
    expect(inputs.lockNotes[1]).toContain("lock format 1 migrated to format 2");
  });

  it("migrates on the graph the project's hints setting gives, so a unit's contract is the one generation reads", () => {
    // Polar's slice carries x-speakeasy-pagination, which the graph reads as an owner hint unless `hints: off`.
    const spec = readFileSync(resolve("test/fixtures/hints/polar-slice.json"), "utf8");
    const key = "GET /v1/events/names" as const;
    const v1Lock = JSON.stringify({
      format: 1, polishVersion: "", modelId: "", promptHash: "",
      units: {
        [`op:${key} events:list_names`]: {
          kind: "operation", key: `op:${key} events:list_names`, sourceHash: "0".repeat(64), resource: "events", method: "list_names",
          alias: { js: "listNames", py: "list_names" }, httpMethod: "GET", path: "/v1/events/names",
          docs: { summary: "List event names", params: {}, returns: "ok" }, polishVersion: "", modelId: "", promptHash: "",
        },
      },
    });
    const contractOf = (hints: "on" | "off" | undefined): string => {
      const kit = scratch();
      writeFileSync(join(kit, "openapi.yaml"), spec);
      writeFileSync(join(kit, "lockstep.lock"), v1Lock);
      writeFileSync(join(kit, "lockstep.yaml"), `name: Polar Slice\napi:\n  spec: ./openapi.yaml\n${hints ? `hints: ${hints}\n` : ""}`);
      const unit = resolveInputs(kit, { cwd: kit }).lock?.units["op:id:events:list_names"];
      expect(unit?.kind).toBe("operation");
      return unit!.contract;
    };
    const lowered = (readOwnerHints: boolean): string => {
      const { index } = openApi("openapi.yaml", { text: spec, readOwnerHints });
      return contractDigest(index, { operation: key });
    };
    expect(lowered(false)).not.toBe(lowered(true));
    expect(contractOf("off")).toBe(lowered(false));
    expect(contractOf("on")).toBe(lowered(true));
    expect(contractOf(undefined)).toBe(lowered(true));
  });

  it("reads a format 2 lock as it is, with no notes", () => {
    const kit = scratch();
    const { graph, index } = openApi(WIDGET);
    const lock = lockFrom(planClient(graph, { identity: {}, mcpMode: "code" }), index);
    writeFileSync(join(kit, "lockstep.lock"), formatLock(lock));
    const { inputs } = counted(kit, { cwd: kit, specOverride: WIDGET });
    expect(inputs.lock).toEqual(JSON.parse(formatLock(lock)));
    expect(inputs.lockNotes).toEqual([]);
  });

  it("reads release.json when the kit has one, and its version becomes the kit's", () => {
    const kit = scratch();
    fs.mkdirSync(join(kit, ".lockstep"));
    writeFileSync(join(kit, RELEASE_FILE), formatRelease({ schema: RELEASE_SCHEMA, version: "2.1.0", entries: [{ version: "2.1.0", notes: "Two." }] }));
    const { inputs } = counted(kit, { cwd: kit, specOverride: WIDGET });
    expect(inputs.release.version).toBe("2.1.0");
    expect(inputs.client.identity.version).toBe("2.1.0");
  });

  it("reads info.version from JSON, block YAML, flow YAML and quoted values", () => {
    const kit = scratch();
    const version = (specText: string, specOverride = "spec.yaml"): string => resolveInputs(kit, { cwd: kit, specOverride, specText }).release.version;
    expect(version('{"openapi":"3.0.3","info":{"title":"T","version":"2.3.4"},"paths":{}}', "spec.json")).toBe("2.3.4");
    expect(version("openapi: 3.0.3\ninfo:\n  title: T\n  # a comment\n\n  version: '1.2.0'\npaths: {}\n")).toBe("1.2.0");
    expect(version("openapi: 3.0.3\ninfo: {title: T, version: 3.0.1}\npaths: {}\n")).toBe("3.0.1");
    // A YAML number is not a string version: the graph reads it as 0.0.0, and so does the release state.
    expect(version("openapi: 3.0.3\ninfo:\n  title: T\n  version: 1.0\npaths: {}\n")).toBe("0.0.0");
    const { graph } = openApi("spec.yaml", { text: "openapi: 3.0.3\ninfo:\n  title: T\n  version: 1.0\npaths: {}\n" });
    expect(graph.api.version).toBe("0.0.0");
  });

  it("refuses a missing --previous file with generate's message, and reads one that exists", () => {
    const kit = scratch();
    expect(() => resolveInputs(kit, { cwd: HARBOR_DIR, previousSpec: "nope.yaml" })).toThrow(/nope\.yaml not found\. --previous takes the earlier OpenAPI or GraphQL file/);
    const inputs = resolveInputs(kit, { cwd: HARBOR_DIR, previousSpec: "openapi-v2.yaml" });
    expect(inputs.previousSpec?.text).toBe(readFileSync(join(HARBOR_DIR, "openapi-v2.yaml"), "utf8"));
  });

  it("refuses when there is no spec at all", () => {
    const kit = scratch();
    expect(() => resolveInputs(kit, { cwd: kit })).toThrow(/Need an OpenAPI file/);
  });
});

describe("inputsFingerprint", () => {
  it("is stable across two calls", () => {
    const kit = scratch();
    const first = resolveInputs(kit, { cwd: HARBOR_DIR });
    const second = resolveInputs(kit, { cwd: HARBOR_DIR });
    expect(second).toEqual(first);
    expect(inputsFingerprint(second)).toBe(inputsFingerprint(first));
    expect(inputsFingerprint(resolveInputs(LOCK_V1, { cwd: LOCK_V1 }))).toBe(inputsFingerprint(resolveInputs(LOCK_V1, { cwd: LOCK_V1 })));
  });

  it("does not count where the spec sits, only its text", () => {
    const kit = scratch();
    const copy = join(scratch(), "widget.yaml");
    copyFileSync(WIDGET, copy);
    expect(inputsFingerprint(resolveInputs(kit, { cwd: kit, specOverride: copy }))).toBe(inputsFingerprint(resolveInputs(kit, { cwd: kit, specOverride: WIDGET })));
  });

  it("changes when any one option, the spec text, the lock or the release changes", () => {
    const kit = scratch();
    const base: Invocation = { cwd: kit, specOverride: WIDGET };
    const reference = inputsFingerprint(resolveInputs(kit, base));
    const variants: Invocation[] = [
      { ...base, sanitizeIds: false },
      { ...base, mcpMode: "classic" },
      { ...base, pythonLie: true },
      { ...base, strict: true },
      { ...base, version: "9.0.0" },
      { ...base, specText: `${readFileSync(WIDGET, "utf8")}\n` },
      { ...base, previousSpec: WIDGET },
    ];
    const prints = variants.map((variant) => inputsFingerprint(resolveInputs(kit, variant)));
    for (const print of prints) expect(print).not.toBe(reference);
    expect(new Set(prints).size).toBe(prints.length);

    writeFileSync(join(kit, "CHANGELOG.md"), "# Changelog\n\n## [0.1.0]\n\nFirst.\n");
    expect(inputsFingerprint(resolveInputs(kit, base))).not.toBe(reference);
  });
});

describe("the six call paths of today resolve one kit to one inputsFingerprint (design-pr3 M2.2)", () => {
  it("generate, verify, sync through the train's repository reader, upgrade, polish and the publish proof", async () => {
    // One kit that is its own project (generate.out: .): Harbor's spec copy and the user's lockstep.yaml, generated once.
    const kit = scratch();
    copyFileSync(join(HARBOR_DIR, "openapi.yaml"), join(kit, "openapi.yaml"));
    writeFileSync(join(kit, "lockstep.yaml"), ["name: Harbor", "api:", "  spec: ./openapi.yaml", "  tokenEnv: HARBOR_API_KEY", "generate:", "  out: .", ""].join("\n"));
    const project = loadProjectFile(join(kit, "lockstep.yaml"));
    const text = readFileSync(join(kit, "openapi.yaml"), "utf8");
    const first = commandGeneration([], project, kit, project.spec!, text);
    writeKit(generateKit(graphOfView(first.view), first.inputs, first.loaded), kit);

    // generate, polish and upgrade: the commands' one builder, with the flags each passes when none is given.
    const generate = commandGeneration([], project, kit, project.spec!, text, { pythonLie: false, strict: false }).inputs;
    const polish = commandGeneration([], project, kit, project.spec!, text).inputs;
    const upgrade = commandGeneration([], project, kit, project.spec!, text).inputs;
    // verify: the inputs verifyKit regenerates from.
    const verify = verifyInputs(kit, { cwd: kit, project, specOverride: project.spec!, sanitizeIds: true });
    // sync: the kit's files as a target repository holds them, read the way the release train reads them.
    const release = parseReleaseManifest(JSON.parse(readFileSync(join(kit, "release-manifest.json"), "utf8")));
    const repo = await repoSources(async (name) => (existsSync(join(kit, name)) ? readFileSync(join(kit, name), "utf8") : undefined));
    const sync = targetInputs(repo.sources, { cwd: kit, project, spec: { input: project.spec!, text } });
    // The publish proof: the project read back from the kit and its release facts.
    const proof = proofInputs(kit, release);

    const reference = inputsFingerprint(generate);
    const paths = { verify, sync, upgrade, polish, proof };
    for (const [name, inputs] of Object.entries(paths)) expect(inputsFingerprint(inputs), name).toBe(reference);
    // And they regenerate the kit as it is on disk.
    const proved = proveArtifactManifest(kit, release);
    expect(proved).toContain("generated file hashes agree");
  });
});
