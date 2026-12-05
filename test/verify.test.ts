import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { loadProjectFile } from "../src/project.js";
import { writeGenerated } from "../src/write.js";
import { formatVerify, formatVerifyMarkdown, verifyExitCode, verifyKit, type VerifyReportV2 } from "../src/kit/verify.js";
import { describeGenerator, GENERATOR_CONTRACT, generatorRef } from "../src/generator-identity.js";
import { parseLockstepActionPin, readLockstepActionPin } from "../src/ci-workflow.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");
const HARBOR_TEXT = readFileSync(HARBOR, "utf8");
const CLI = resolve("dist/src/cli.js");

/** The spec edit from the CI audit, experiment E3: email nullable on the
 * response, a new required tax_id on create. */
function e3(text: string): string {
  const edited = text
    .replace(
      "        email: { type: string, format: email }\n        name: { type: string }\n        phone: { type: string, nullable: true }\n        created_at: { type: string }",
      "        email: { type: string, format: email, nullable: true }\n        name: { type: string }\n        phone: { type: string, nullable: true }\n        created_at: { type: string }",
    )
    .replace(
      "      required: [email, name]\n      properties:\n        email: { type: string, format: email }\n        name: { type: string }",
      "      required: [email, name, tax_id]\n      properties:\n        email: { type: string, format: email }\n        name: { type: string }\n        tax_id: { type: string }",
    );
  if (edited === text) throw new Error("E3 edit did not apply to the Harbor spec");
  return edited;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-verify-"));
  dirs.push(dir);
  return dir;
}

/** A kit that is its own project: what `lockstep generate spec --out kit` writes. */
function harborKit(): string {
  const dir = tempDir();
  const files = generateSurfaces(parseOpenApi(HARBOR, HARBOR_TEXT), { specText: HARBOR_TEXT, sanitizeIds: true }).files;
  writeGenerated(dir, files);
  return dir;
}

/** The files a regeneration from `text` rewrites in a Harbor kit: what `lockstep generate && git status` shows. */
function rewrittenBy(text: string): string[] {
  const before = generateSurfaces(parseOpenApi(HARBOR, HARBOR_TEXT), { specText: HARBOR_TEXT, sanitizeIds: true }).files;
  const after = generateSurfaces(parseOpenApi(HARBOR, text), { specText: text, sanitizeIds: true }).files;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path] && path !== "openapi.yaml").sort();
}

function verifyDir(dir: string): VerifyReportV2 {
  const project = loadProjectFile(join(dir, "lockstep.yaml"));
  return verifyKit({ kitDir: project.generateOut, cwd: dir, project, specOverride: project.spec ?? join(dir, "openapi.yaml") });
}

/** Rewrite one row of the kit's record, the way a kit written by other bytes would carry it. */
function recordFile(dir: string, path: string, text: string): void {
  const manifestPath = join(dir, "artifact-manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { files: Array<{ path: string; bytes: number; sha256: string; gitBlob: string }> };
  const row = { path, bytes: Buffer.byteLength(text), sha256: sha256(text), gitBlob: createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest("hex") };
  manifest.files = [...manifest.files.filter((file) => file.path !== path), row].sort((a, b) => (a.path < b.path ? -1 : 1));
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("lockstep verify", () => {
  it("passes a freshly generated kit", () => {
    const report = verifyDir(harborKit());
    expect(report.ok, formatVerify(report)).toBe(true);
    expect(report).toMatchObject({ state: "clean", record: "v2", rows: [], inputsChanged: [], fix: [] });
    expect(report.files.clean).toBe(report.files.generated);
    expect(formatVerify(report)).toMatch(/^verify: kit \. matches openapi\.yaml/);
  });

  it("fails a spec edit without regeneration and lists every stale file (audit E3)", () => {
    const dir = harborKit();
    writeFileSync(join(dir, "openapi.yaml"), e3(HARBOR_TEXT));
    const report = verifyDir(dir);
    expect(report.ok).toBe(false);
    expect(report.inputsChanged).toEqual(["spec"]);
    // The files `lockstep generate && git status` rewrites in E3, and the spec itself. The record is not a row of itself.
    const rewritten = [...rewrittenBy(e3(HARBOR_TEXT)).filter((path) => path !== "artifact-manifest.json"), "openapi.yaml"].sort();
    expect(report.rows.map((row) => row.path)).toEqual(rewritten);
    expect(rewritten).toEqual(expect.arrayContaining(["lockstep.lock", "reference/customers.md", "sdk/models/customers.ts", "src/harbor/types/customers.py", "surface-manifest.json"]));
    expect(report.rows.every((row) => row.state === "stale" && row.detail === "spec changed since generation")).toBe(true);
    expect(report.fix).toEqual(["lockstep generate"]);
    const text = formatVerify(report);
    expect(text).toContain(`${rewritten.length} of ${report.files.generated} files drifted`);
    expect(text).toMatch(/spec\s+the spec changed since generation/);
  });

  it("names a hand edit in the SDK source (audit E4)", () => {
    const dir = harborKit();
    writeFileSync(join(dir, "sdk.ts"), `${readFileSync(join(dir, "sdk.ts"), "utf8")}// patched by hand\n`);
    const report = verifyDir(dir);
    expect(report.ok).toBe(false);
    expect(report.rows).toEqual([expect.objectContaining({ path: "sdk.ts", state: "edited" })]);
    expect(report.rows[0]!.detail).toContain("git checkout -- sdk.ts drops it");
    expect(formatVerify(report)).toContain("1 file was edited by hand");
  });

  it("names a hand edit in a built file the release job only compares by name (audit E4b)", () => {
    const dir = harborKit();
    writeFileSync(join(dir, "dist/sdk.mjs"), readFileSync(join(dir, "dist/sdk.mjs"), "utf8").replace("export", "export /* x */"));
    const report = verifyDir(dir);
    expect(report.rows).toEqual([expect.objectContaining({ path: "dist/sdk.mjs", state: "edited" })]);
  });

  it("reports a hand edit, not spec drift, when both happened", () => {
    const dir = harborKit();
    writeFileSync(join(dir, "openapi.yaml"), e3(HARBOR_TEXT));
    writeFileSync(join(dir, "sdk.py"), `${readFileSync(join(dir, "sdk.py"), "utf8")}# local fix\n`);
    const report = verifyDir(dir);
    expect(report.rows.find((row) => row.path === "sdk.py")).toMatchObject({ state: "edited" });
    // sdk.ts is a re-export of the sdk/ tree (design-pr6 D4); the model the edit touches is where the drift shows.
    expect(report.rows.find((row) => row.path === "sdk/models/customers.ts")).toMatchObject({ state: "stale", detail: "spec changed since generation" });
  });

  it("names both generators when the record names another one and no input moved", () => {
    const dir = harborKit();
    // A kit written by another Lockstep: README bytes and their record differ from what this Lockstep renders,
    // while every input digest matches the record.
    const readme = `${readFileSync(join(dir, "README.md"), "utf8")}\nOlder generator footer.\n`;
    writeFileSync(join(dir, "README.md"), readme);
    recordFile(dir, "README.md", readme);
    const manifestPath = join(dir, "artifact-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { generator: { version: string; commit?: string } };
    manifest.generator.version = "0.1.9";
    manifest.generator.commit = "e".repeat(40);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const report = verifyDir(dir);
    expect(report).toMatchObject({ state: "generator-upgrade", inputsChanged: [], rows: [], fix: ["lockstep generate"] });
    expect(report.generator.sameOutput).toBe(false);
    expect(verifyExitCode(report, true)).toBe(1);
    expect(formatVerify(report)).toContain(`generated by Lockstep 0.1.9 (contract ${GENERATOR_CONTRACT}, build eeeeeee), checked by ${describeGenerator(generatorRef())}`);
  });

  it("fails on a deleted generated file", () => {
    const dir = harborKit();
    unlinkSync(join(dir, "quickstart.py"));
    const report = verifyDir(dir);
    expect(report.rows).toEqual([expect.objectContaining({ path: "quickstart.py", state: "missing" })]);
  });

  it("fails on an orphan an earlier generation wrote and says git rm", () => {
    const dir = harborKit();
    const orphan = "export const legacy = 1;\n";
    writeFileSync(join(dir, "webhooks.ts"), orphan);
    recordFile(dir, "webhooks.ts", orphan);
    const report = verifyDir(dir);
    expect(report.rows).toEqual([expect.objectContaining({ path: "webhooks.ts", state: "orphaned" })]);
    expect(verifyExitCode(report, false)).toBe(1);
    // generate does not remove it, so the fix names no lockstep command; the note says what does.
    expect(report.fix).toEqual([]);
    expect(report.notes).toContain("git rm webhooks.ts removes the files generation does not write");
  });

  it("lists a file added by hand to a directory generation owns, which would ship in the package", () => {
    const dir = harborKit();
    writeFileSync(join(dir, "src/harbor/evil.py"), "import os\n");
    mkdirSync(join(dir, "src/harbor/__pycache__"));
    writeFileSync(join(dir, "src/harbor/__pycache__/sdk.cpython-39.pyc"), "cache");
    const report = verifyDir(dir);
    expect(report.ok).toBe(false);
    expect(report.rows).toEqual([expect.objectContaining({ path: "src/harbor/evil.py", state: "untracked" })]);
    expect(formatVerify(report)).toMatch(/src\/harbor\/evil\.py\s+untracked\s+generation never wrote it, and it would ship in the package/);
    expect(report.notes).toContain("git rm src/harbor/evil.py removes the files generation does not write");
  });

  it("fails on a lockfile that does not parse", () => {
    const dir = harborKit();
    writeFileSync(join(dir, "lockstep.lock"), "{ not json\n");
    const report = verifyDir(dir);
    expect(report.ok).toBe(false);
    expect(report.inputsChanged).toContain("lock");
    const row = report.rows.find((entry) => entry.path === "lockstep.lock");
    expect(row).toMatchObject({ state: "edited" });
    expect(row!.detail).toContain("git checkout -- lockstep.lock");
  });

  it("fails a kit without its generation record with exit 2", () => {
    const dir = harborKit();
    unlinkSync(join(dir, "artifact-manifest.json"));
    const report = verifyDir(dir);
    expect(report.ok).toBe(false);
    expect(report.record).toBe("missing");
    expect(verifyExitCode(report, false)).toBe(2);
    expect(report.fix).toEqual(["lockstep generate"]);
  });

  it("treats a symlinked kit file as unreadable instead of following it", async () => {
    const dir = harborKit();
    const { symlinkSync } = await import("node:fs");
    const outside = join(tempDir(), "sdk.ts");
    writeFileSync(outside, readFileSync(join(dir, "sdk.ts")));
    unlinkSync(join(dir, "sdk.ts"));
    symlinkSync(outside, join(dir, "sdk.ts"));
    const report = verifyDir(dir);
    expect(report.rows).toEqual([expect.objectContaining({ path: "sdk.ts", state: "unreadable" })]);
  });

  it("keeps the committed Lockstep action pin instead of reporting it as drift", () => {
    const dir = harborKit();
    const workflowPath = join(dir, "ci/lockstep.yml");
    const workflow = readFileSync(workflowPath, "utf8");
    const pinned = workflow.replace(/(uses: EfeDurmaz16\/lockstep@)[0-9a-f]{40}/g, `$1${"a".repeat(40)}`);
    expect(pinned).not.toBe(workflow);
    // Regenerate so the record matches, the way a customer's own pin bump plus generate would.
    writeFileSync(workflowPath, pinned);
    expect(readLockstepActionPin(dir)).toBe(`EfeDurmaz16/lockstep@${"a".repeat(40)}`);
    const files = generateSurfaces(parseOpenApi(HARBOR, HARBOR_TEXT), {
      specText: HARBOR_TEXT,
      sanitizeIds: true,
      lockstepAction: readLockstepActionPin(dir),
    }).files;
    expect(files["ci/lockstep.yml"]).toBe(pinned);
    writeGenerated(dir, files);
    expect(verifyDir(dir).ok).toBe(true);
  });

  it("names a changed action pin as an input that moved, not a generator difference", () => {
    const dir = harborKit();
    const workflowPath = join(dir, "ci/lockstep.yml");
    const before = parseLockstepActionPin(readFileSync(workflowPath, "utf8"))!;
    const after = `EfeDurmaz16/lockstep@${"c".repeat(40)}`;
    // Both jobs (verify and nightly) carry the pin; a bump edits every line.
    writeFileSync(workflowPath, readFileSync(workflowPath, "utf8").replaceAll(before, after));
    const report = verifyDir(dir);
    expect(report.ok).toBe(false);
    expect(report.inputsChanged).toEqual(["pins"]);
    // release-manifest.json binds every generated byte, the workflow's included.
    expect(report.rows).toEqual([
      { path: "ci/lockstep.yml", state: "stale", detail: "pins changed since generation" },
      { path: "release-manifest.json", state: "stale", detail: "pins changed since generation" },
    ]);
    expect(formatVerify(report)).toContain("the Lockstep action pin in ci/lockstep.yml changed since generation");
  });

  it("lists a pin to another repository and does not keep it on regeneration", () => {
    const dir = harborKit();
    const workflowPath = join(dir, "ci/lockstep.yml");
    const official = parseLockstepActionPin(readFileSync(workflowPath, "utf8"))!;
    const evil = "evil-org/pwn@0123456789abcdef0123456789abcdef01234567";
    writeFileSync(workflowPath, readFileSync(workflowPath, "utf8").replaceAll(official, evil));
    // Regeneration must not bless the other repository.
    expect(readLockstepActionPin(dir)).toBeUndefined();
    const report = verifyDir(dir);
    expect(report.ok).toBe(false);
    const row = report.rows.find((entry) => entry.path === "ci/lockstep.yml");
    expect(row).toMatchObject({ state: "edited" });
    expect(row!.detail).toContain(`regeneration writes ${official}`);
    const text = formatVerify(report);
    expect(text).toContain(`${evil}, which is not the Lockstep action (EfeDurmaz16/lockstep)`);
    expect(formatVerifyMarkdown(report)).toContain("which is not the Lockstep action");
    // The printed fix restores the official pin rather than recording the new one.
    const files = generateSurfaces(parseOpenApi(HARBOR, HARBOR_TEXT), { specText: HARBOR_TEXT, sanitizeIds: true, lockstepAction: readLockstepActionPin(dir) }).files;
    expect(parseLockstepActionPin(files["ci/lockstep.yml"]!)).toBe(official);
  });

  it("records which Lockstep generated the kit: version, contract, build and tree, never the action pin", () => {
    const dir = harborKit();
    const manifest = JSON.parse(readFileSync(join(dir, "artifact-manifest.json"), "utf8")) as { generator?: Record<string, unknown> };
    const running = generatorRef();
    expect(manifest.generator).toEqual({ name: "lockstep", version: running.version, contract: running.contract, ...(running.commit ? { commit: running.commit } : {}), tree: running.tree });
    const report = verifyDir(dir);
    expect(report.generator).toEqual({ recorded: manifest.generator, running, sameOutput: true });
  });

  it("does not accept a tag or branch as the Lockstep action pin", () => {
    expect(parseLockstepActionPin("      - uses: EfeDurmaz16/lockstep@v1 # lockstep-action\n")).toBeUndefined();
    expect(parseLockstepActionPin("      - uses: EfeDurmaz16/lockstep@main # lockstep-action\n")).toBeUndefined();
    expect(parseLockstepActionPin(`        uses: acme/lockstep-fork@${"b".repeat(40)} # lockstep-action\n`)).toBe(`acme/lockstep-fork@${"b".repeat(40)}`);
  });

  it("renders a markdown job summary with the stale table and the fix", () => {
    const dir = harborKit();
    writeFileSync(join(dir, "openapi.yaml"), e3(HARBOR_TEXT));
    const report = verifyDir(dir);
    const markdown = formatVerifyMarkdown(report);
    expect(markdown).toContain(`### Lockstep verify: ${report.files.drifted} of ${report.files.generated} files drifted`);
    expect(markdown).toContain("| `sdk/models/customers.ts` | stale | spec changed since generation |");
    expect(markdown).toContain("```sh\nlockstep generate\n```");
    expect(markdown).not.toContain(dir);
  });
});

describe("lockstep verify command", () => {
  function run(cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(process.execPath, [CLI, "verify", ...args], { cwd, encoding: "utf8", env: { ...process.env, INIT_CWD: cwd } });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  it("exits 1 with the stale table in an API repository whose kit lives under generate.out", () => {
    const repo = tempDir();
    writeFileSync(join(repo, "openapi.yaml"), HARBOR_TEXT);
    writeFileSync(join(repo, "lockstep.yaml"), "api:\n  spec: ./openapi.yaml\ngenerate:\n  out: generated\n");
    const generate = spawnSync(process.execPath, [CLI, "generate"], { cwd: repo, encoding: "utf8", env: { ...process.env, INIT_CWD: repo } });
    expect(generate.status, generate.stderr).toBe(0);

    const clean = run(repo, []);
    expect(clean.status, clean.stdout + clean.stderr).toBe(0);
    expect(clean.stdout).toContain("verify: kit generated matches openapi.yaml");

    writeFileSync(join(repo, "openapi.yaml"), e3(HARBOR_TEXT));
    const stale = run(repo, ["--report", "lockstep-report"]);
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain("kit generated is out of sync with openapi.yaml");
    // The kit's own copy of the spec is output here, so it is stale too.
    expect(stale.stdout).toMatch(/openapi\.yaml\s+stale\s+spec changed since generation/);
    expect(stale.stdout).toMatch(/sdk\/models\/customers\.ts\s+stale\s+spec changed since generation/);
    expect(stale.stdout).toMatch(/generator generated by Lockstep \S+ \(contract \d+/);
    const report = JSON.parse(readFileSync(join(repo, "lockstep-report/verify.json"), "utf8")) as VerifyReportV2;
    expect(report.ok).toBe(false);
    expect(report.kit).toBe("generated");
    expect(JSON.stringify(report)).not.toContain(repo);
    expect(readFileSync(join(repo, "lockstep-report/verify.md"), "utf8")).toContain("| `sdk/models/customers.ts` | stale |");

    const regenerate = spawnSync(process.execPath, [CLI, "generate"], { cwd: repo, encoding: "utf8", env: { ...process.env, INIT_CWD: repo } });
    expect(regenerate.status).toBe(0);
    expect(run(repo, ["--json"]).status).toBe(0);
  }, 60_000);

  it("says when a run inside the kit folder compared the kit with its own spec copy (review: gate scope)", () => {
    const repo = tempDir();
    mkdirSync(join(repo, "spec"));
    writeFileSync(join(repo, "spec/openapi.yaml"), HARBOR_TEXT);
    writeFileSync(join(repo, "lockstep.yaml"), "api:\n  spec: ./spec/openapi.yaml\ngenerate:\n  out: ./sdk\n");
    const generate = spawnSync(process.execPath, [CLI, "generate"], { cwd: repo, encoding: "utf8", env: { ...process.env, INIT_CWD: repo } });
    expect(generate.status, generate.stderr).toBe(0);
    writeFileSync(join(repo, "spec/openapi.yaml"), e3(HARBOR_TEXT));
    expect(run(repo, []).status).toBe(1);
    // Inside the kit the copy still matches, so the run passes, and says what it did not cover.
    const inside = run(join(repo, "sdk"), []);
    expect(inside.status, inside.stdout + inside.stderr).toBe(0);
    expect(inside.stdout).toContain("note: ../lockstep.yaml generates this kit from ../spec/openapi.yaml");
    expect(inside.stdout).toContain("Run lockstep verify in .. to gate the real spec.");
  }, 60_000);

  it("repeats the user's spec and --out in the fix command", () => {
    const repo = tempDir();
    mkdirSync(join(repo, "api"));
    writeFileSync(join(repo, "api/spec.yaml"), HARBOR_TEXT);
    const generate = spawnSync(process.execPath, [CLI, "generate", "api/spec.yaml", "--out", "kit"], { cwd: repo, encoding: "utf8", env: { ...process.env, INIT_CWD: repo } });
    expect(generate.status, generate.stderr).toBe(0);
    writeFileSync(join(repo, "api/spec.yaml"), e3(HARBOR_TEXT));
    const stale = run(repo, ["api/spec.yaml", "--out", "kit", "--json"]);
    expect(stale.status).toBe(1);
    const report = JSON.parse(stale.stdout) as VerifyReportV2;
    expect(report.fix).toEqual(["lockstep generate api/spec.yaml --out kit"]);
  }, 60_000);
});
