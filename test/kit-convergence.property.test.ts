// Convergence (design-pr8 5.2, stage K2): seeded sequences of what happens to a kit between generations, then
// one final generate. After it: verify exits 0, a second generate writes nothing, and the inputs fingerprint the
// record holds is the one the inputs give now. 20 seeds by default; LOCKSTEP_CONVERGENCE_SEEDS=200 for the gate.
//
// The steps, over the custom-kit fixture: edit the spec, change info.version, bump the release (a hand-written
// .lockstep/release.json: bump --write is not on this branch's generate path yet), generate, upgrade --accept-all,
// edit the names: config in the kit's lockstep.yaml, hand edit a generated file, delete a generated file, add a
// user file. A conflict is resolved the way a user would (keep their side, delete a side file) before the checks.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { applyKit, type ApplyResult } from "../src/kit/apply.js";
import { generateKit } from "../src/kit/generate.js";
import { inputDigests, inputsFingerprint, projectLoadOptions, resolveInputs } from "../src/kit/inputs.js";
import { readArtifactManifest } from "../src/kit/manifest.js";
import { NEW_SUFFIX } from "../src/kit/ownership.js";
import { formatRelease, readRelease, RELEASE_FILE, RELEASE_SCHEMA, withEntry } from "../src/kit/release.js";
import { treeOfDir } from "../src/kit/tree.js";
import { formatVerify, verifyExitCode, verifyKit } from "../src/kit/verify.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { seededRandom } from "../src/stats/sample.js";
import { applyUpgrade } from "../src/upgrade.js";

const SEEDS = Number(process.env.LOCKSTEP_CONVERGENCE_SEEDS ?? 20);
const STEPS = 6;
const FIXTURE = resolve("test/fixtures/custom-kit/openapi.yaml");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-converge-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH }, cacheDir: join(scratch, "cache") });

type Step = "spec" | "version" | "bump" | "generate" | "upgrade" | "names" | "hand-edit" | "delete" | "user-file";
const STEP_KINDS: readonly Step[] = ["spec", "version", "bump", "generate", "upgrade", "names", "hand-edit", "delete", "user-file"];
const EDITABLE = ["sdk/resources/notes.ts", "src/notes/resources/notes.py", "go/notes.go", "README.md", "cli.ts"];
const DELETABLE = ["quickstart.py", "quickstart.mjs", "AGENTS.md", "go/example_test.go"];
const USER_FILES = ["custom/extra.ts", "sdk/helpers/own.ts", "notes/todo.md"];

/** The inputs and kit of `lockstep generate` run in the kit folder, the project resolved from it as verify resolves it. */
function generation(kit: string) {
  const spec = join(kit, "openapi.yaml");
  const inputs = resolveInputs(kit, { cwd: kit, specOverride: spec, sanitizeIds: true });
  const view = legacyApi(spec, { text: inputs.spec.text, ...projectLoadOptions(inputs.project) });
  return { inputs, view };
}

async function generateIn(kit: string): Promise<ApplyResult> {
  const { inputs, view } = generation(kit);
  return applyKit(generateKit(graphOfView(view), inputs, { view }), kit, runtime, inputs.project ? { project: inputs.project } : {});
}

function rewrite(path: string, change: (text: string) => string): void {
  writeFileSync(path, change(readFileSync(path, "utf8")));
}

function specEdit(kit: string, random: () => number, n: number): void {
  const path = join(kit, "openapi.yaml");
  const spec = parse(readFileSync(path, "utf8")) as { paths: Record<string, Record<string, any>>; components: { schemas: Record<string, any> } };
  const roll = random();
  if (roll < 0.35) spec.components.schemas.Note.properties[`field_${n}`] = { type: random() < 0.5 ? "string" : "integer" };
  else if (roll < 0.6) (spec.paths["/notes"]!.post.parameters ??= []).push({ name: `q_${n}`, in: "query", schema: { type: "string" } });
  else if (roll < 0.8) spec.paths[`/extra-${n}`] = { get: { operationId: `getExtra${n}`, responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } } } };
  else spec.paths["/notes"]!.get.summary = `List notes (${n})`;
  writeFileSync(path, stringify(spec));
}

/** The user's resolution: keep their side of every marked block, and their file over a side file. */
function resolveConflicts(kit: string, result: ApplyResult): void {
  for (const row of result.conflicts) {
    const path = join(kit, row.path);
    rmSync(`${path}${NEW_SUFFIX}`, { force: true });
    if (existsSync(path)) rewrite(path, (text) => text.replace(/^<{7} [^\n]*\n([\s\S]*?)^\|{7} [^\n]*\n[\s\S]*?^={7}\n[\s\S]*?^>{7} [^\n]*\n/gm, (_all, mine: string) => mine));
  }
}

async function runStep(kit: string, step: Step, random: () => number, n: number): Promise<void> {
  switch (step) {
    case "spec":
      return specEdit(kit, random, n);
    case "version":
      return rewrite(join(kit, "openapi.yaml"), (text) => text.replace(/^( {2}version: ).*$/m, `$1${1 + Math.floor(random() * 3)}.${n}.0`));
    case "bump": {
      const { inputs } = generation(kit);
      const { state } = readRelease(kit, inputs.project, "1.0.0");
      const [major, minor] = state.version.split(".").map(Number);
      const version = `${major ?? 0}.${(minor ?? 0) + 1}.0`;
      const next = withEntry({ ...state, schema: RELEASE_SCHEMA, version }, { version, date: "2026-12-01", level: "minor", notes: `- step ${n}\n` });
      mkdirSync(dirname(join(kit, RELEASE_FILE)), { recursive: true });
      writeFileSync(join(kit, RELEASE_FILE), formatRelease(next));
      return;
    }
    case "generate": {
      const result = await generateIn(kit);
      if (random() < 0.5) resolveConflicts(kit, result);
      return;
    }
    case "upgrade": {
      const { inputs, view } = generation(kit);
      if (!inputs.lock) return;
      const upgraded = applyUpgrade(view, inputs.lock, inputs.client, "all");
      if (!upgraded.accepted.length) return;
      await applyKit(generateKit(graphOfView(view), { ...inputs, lock: upgraded.lock }, { view }), kit, runtime, inputs.project ? { project: inputs.project } : {});
      return;
    }
    case "names": {
      const path = join(kit, "lockstep.yaml");
      if (!existsSync(path)) return;
      const project = (parse(readFileSync(path, "utf8")) ?? {}) as Record<string, unknown>;
      project.names = { verbs: { list: random() < 0.5 ? "all" : "browse" } };
      writeFileSync(path, stringify(project));
      return;
    }
    case "hand-edit": {
      const path = join(kit, EDITABLE[Math.floor(random() * EDITABLE.length)]!);
      if (!existsSync(path)) return;
      const comment = path.endsWith(".py") ? "#" : path.endsWith(".md") ? "<!--" : "//";
      rewrite(path, (text) => `${comment} hand edit ${n}${comment === "<!--" ? " -->" : ""}\n${text}`);
      return;
    }
    case "delete":
      rmSync(join(kit, DELETABLE[Math.floor(random() * DELETABLE.length)]!), { force: true });
      return;
    case "user-file": {
      const path = join(kit, USER_FILES[Math.floor(random() * USER_FILES.length)]!);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `written by hand at step ${n}\n`);
      return;
    }
  }
}

describe(`kit convergence (${SEEDS} seeded sequences of ${STEPS} steps)`, () => {
  it("after a final generate: verify exits 0, a second generate writes nothing, the record's fingerprint is the inputs'", async () => {
    const base = join(scratch, "base");
    mkdirSync(base, { recursive: true });
    cpSync(FIXTURE, join(base, "openapi.yaml"));
    await generateIn(base);
    for (let seed = 0; seed < SEEDS; seed += 1) {
      const random = seededRandom(`k2-converge-${seed}`);
      const kit = join(scratch, `seed-${seed}`);
      cpSync(base, kit, { recursive: true });
      const steps: Step[] = Array.from({ length: STEPS }, () => STEP_KINDS[Math.floor(random() * STEP_KINDS.length)]!);
      for (const [n, step] of steps.entries()) await runStep(kit, step, random, n);
      const label = `seed ${seed}: ${steps.join(", ")}`;

      let final = await generateIn(kit);
      if (final.conflicts.length) {
        resolveConflicts(kit, final);
        final = await generateIn(kit);
      }
      expect(final.conflicts, label).toEqual([]);
      const report = verifyKit({ kitDir: kit, cwd: kit });
      expect(verifyExitCode(report, false), `${label}\n${formatVerify(report)}`).toBe(0);
      const again = await generateIn(kit);
      expect({ label, written: again.written, removed: again.removed }).toEqual({ label, written: [], removed: [] });
      const { inputs } = generation(kit);
      const record = readArtifactManifest(treeOfDir(kit));
      expect(record.ok, label).toBe(true);
      const tree = treeOfDir(kit);
      if (record.ok) expect(inputsFingerprint(inputDigests(inputs, (path) => tree.read(path))), label).toBe(record.manifest.inputs.fingerprint);
      rmSync(kit, { recursive: true, force: true });
    }
  }, 1_800_000);
});
