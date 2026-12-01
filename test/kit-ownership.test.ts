// Ownership and the seal (design-pr8 2.9, stage K2).
import { describe, expect, it } from "vitest";
import { ARTIFACT_MANIFEST_FILE, manifestFile, type ArtifactManifestV2 } from "../src/kit/manifest.js";
import { classify, CUSTOM_FILE, emptySeal, formatSeal, IGNORE_FILE, isUntracked, ownershipOf, parseIgnore, readSeal } from "../src/kit/ownership.js";
import { treeOfFiles } from "../src/kit/tree.js";
import type { ProjectConfig } from "../src/project.js";

const DIGEST = `sha256:${"0".repeat(64)}` as const;
const A = "a".repeat(64);
const B = "b".repeat(64);

function previous(paths: string[]): ArtifactManifestV2 {
  return {
    format: 2,
    generator: { name: "lockstep", version: "0.0.0-test", contract: 1, tree: DIGEST },
    graph: DIGEST,
    inputs: { fingerprint: DIGEST, spec: DIGEST, project: null, lock: null, release: DIGEST, pins: DIGEST },
    files: paths.map((path) => manifestFile(path, path)),
  };
}

describe("ownershipOf and classify", () => {
  const tree = treeOfFiles({ [IGNORE_FILE]: "# local notes\ndist/\n*.log\nsdk/vendored.ts  # pinned by hand\n", "src/acme/client.py": "" });
  const ownership = ownershipOf(tree, ["src/acme/client.py", "sdk/client.ts", "dist/sdk.mjs", "custom/generated.ts"], previous(["src/acme/old.py", "sdk/vendored.ts"]), undefined);

  it("counts the new kit and the old record as generated, and derives the owned dirs from them", () => {
    expect([...ownership.generated].sort()).toEqual(["custom/generated.ts", "dist/sdk.mjs", "sdk/client.ts", "sdk/vendored.ts", "src/acme/client.py", "src/acme/old.py"]);
    expect(ownership.owned).toEqual(["dist", "src/acme"]);
    expect(ownership.user).toEqual(["custom/**", "src/lib/**"]);
    expect(ownership.ignored).toEqual(["dist/**", "**/*.log", "sdk/vendored.ts"]);
  });

  it("orders state, ignored, the user's globs, then generated; a path nobody generated is the user's", () => {
    expect(classify(CUSTOM_FILE, ownership)).toBe("state");
    expect(classify(".lockstep/pristine/sdk/client.ts", ownership)).toBe("state");
    expect(classify("sdk/client.ts.lockstep-new", ownership)).toBe("state");
    expect(classify("dist/sdk.mjs", ownership)).toBe("ignored");
    expect(classify("sdk/deep/debug.log", ownership)).toBe("ignored");
    expect(classify("sdk/vendored.ts", ownership)).toBe("ignored");
    expect(classify("custom/generated.ts", ownership)).toBe("user");
    expect(classify("src/lib/x.py", ownership)).toBe("user");
    expect(classify("sdk/client.ts", ownership)).toBe("generated");
    expect(classify("src/acme/old.py", ownership)).toBe("generated");
    expect(classify("notes/todo.md", ownership)).toBe("user");
  });

  it("calls a file untracked only inside an owned dir, when nothing generated, ignored or the user's globs claim it", () => {
    expect(isUntracked("src/acme/helpers.py", ownership)).toBe(true);
    expect(isUntracked("src/acme/client.py", ownership)).toBe(false);
    expect(isUntracked("dist/extra.js", ownership)).toBe(false);
    expect(isUntracked("sdk/helpers/own.ts", ownership)).toBe(false);
    expect(isUntracked("src/acme/run.log", ownership)).toBe(false);
  });

  it("takes ownership.user from the project", () => {
    const project = { ownership: { user: ["src/acme/extra/**"] } } as unknown as ProjectConfig;
    const own = ownershipOf(tree, ["src/acme/client.py"], undefined, project);
    expect(own.user).toEqual(["src/acme/extra/**"]);
    expect(classify("src/acme/extra/a.py", own)).toBe("user");
    expect(isUntracked("src/acme/extra/a.py", own)).toBe(false);
    expect(classify("custom/x.ts", own)).toBe("user");
    expect(isUntracked("src/acme/other.py", own)).toBe(true);
  });

  it("reads .lockstepignore lines: comments, a leading ./ or /, folder and bare-name globs", () => {
    expect(parseIgnore(undefined)).toEqual([]);
    expect(parseIgnore("\n# c\n./docs/\n/README.md\nfoo\n")).toEqual(["docs/**", "README.md", "**/foo"]);
  });

  it("never classifies the record itself as anything but generated when the kit writes it", () => {
    const own = ownershipOf(treeOfFiles({}), [ARTIFACT_MANIFEST_FILE], undefined, undefined);
    expect(classify(ARTIFACT_MANIFEST_FILE, own)).toBe("generated");
  });
});

describe("the seal", () => {
  it("is empty when the kit has none, and round-trips with sorted keys", () => {
    expect(readSeal(treeOfFiles({}))).toEqual(emptySeal());
    const seal = { schema: "lockstep.custom/1" as const, files: { "z.ts": { kind: "edit" as const, base: A, mine: B }, "a.py": { kind: "delete" as const, base: A } } };
    const text = formatSeal(seal);
    expect(Object.keys(JSON.parse(text).files)).toEqual(["a.py", "z.ts"]);
    expect(text.endsWith("}\n")).toBe(true);
    expect(readSeal(treeOfFiles({ [CUSTOM_FILE]: text }))).toEqual(seal);
    expect(formatSeal(readSeal(treeOfFiles({ [CUSTOM_FILE]: text })))).toBe(text);
  });

  it("refuses a seal that is damaged, so it seals nothing", () => {
    const bad = (files: unknown, schema = "lockstep.custom/1") => () => readSeal(treeOfFiles({ [CUSTOM_FILE]: JSON.stringify({ schema, files }) }));
    expect(() => readSeal(treeOfFiles({ [CUSTOM_FILE]: "{" }))).toThrow(/not JSON/);
    expect(bad({}, "other")).toThrow(/schema/);
    expect(bad({ "../x": { kind: "delete", base: A } })).toThrow(/unsafe path/);
    expect(bad({ "a.ts": { kind: "edit", base: A } })).toThrow(/mine must be a sha256/);
    expect(bad({ "a.ts": { kind: "edit", base: "x", mine: B } })).toThrow(/base must be a sha256/);
    expect(bad({ "a.ts": { kind: "delete", base: A, mine: B } })).toThrow(/a delete has no mine/);
    expect(bad({ "a.ts": { kind: "rename", base: A } })).toThrow(/edit or delete/);
  });
});
