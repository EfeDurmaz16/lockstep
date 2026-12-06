// Custom code that survives regeneration (design-pr8 3.10, stage K2): the custom-kit fixture through the 20
// scripted spec edits of bench/data/labels/surface/custom-code/plan.json (read only), one generate after each.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { applyKit, customSummary, type ApplyResult } from "../src/kit/apply.js";
import { generateKit } from "../src/kit/generate.js";
import { resolveInputs } from "../src/kit/inputs.js";
import { CUSTOM_FILE, NEW_SUFFIX, readSeal } from "../src/kit/ownership.js";
import { treeOfDir } from "../src/kit/tree.js";
import { verifyExitCode, verifyKit, type VerifyReportV2 } from "../src/kit/verify.js";
import { createRuntimeContext } from "../src/runtime/context.js";

const FIXTURE = resolve("test/fixtures/custom-kit");
const PLAN = resolve("bench/data/labels/surface/custom-code/plan.json");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-custom-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH }, cacheDir: join(scratch, "cache") });

interface FixtureEdit { kind: "add" | "edit" | "delete"; path: string; text?: string; find?: string; replace?: string }
interface PlanEdit { step: number; op: string; target: string; value?: string; overlap: boolean; expectConflicts: number }

const fixture = JSON.parse(readFileSync(join(FIXTURE, "edits.json"), "utf8")) as { edits: FixtureEdit[] };
const plan = JSON.parse(readFileSync(PLAN, "utf8")) as { edits: PlanEdit[]; overlap: { step: number; conflicts: number } };
const helper = fixture.edits.find((edit) => edit.kind === "add")!;
const handEdit = fixture.edits.find((edit) => edit.kind === "edit")!;
const deleted = fixture.edits.find((edit) => edit.kind === "delete")!;

/** `lockstep generate openapi.yaml --out .` in `kit`, in process: resolveInputs, generateKit, applyKit. */
async function generateIn(kit: string, options: { pristine?: boolean; dryRun?: boolean } = {}): Promise<ApplyResult> {
  const spec = join(kit, "openapi.yaml");
  const inputs = resolveInputs(kit, { cwd: kit, project: null, specOverride: spec, sanitizeIds: true });
  const view = legacyApi(spec, { text: inputs.spec.text });
  return applyKit(generateKit(graphOfView(view), inputs, { view }), kit, runtime, options);
}

function verify(kit: string): VerifyReportV2 {
  return verifyKit({ kitDir: kit, cwd: kit });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=k2", "-c", "user.email=k2@test", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
}

type Spec = { info: { version: string }; paths: Record<string, Record<string, any>>; components: { schemas: Record<string, any> } };

/** The plan's spec operations on roles: edited = GET /notes (listNotes), other = POST /notes (createNote), whose response is Note. */
function applyPlanEdit(spec: Spec, edit: PlanEdit): void {
  const edited = spec.paths["/notes"]!.get;
  const other = spec.paths["/notes"]!.post;
  const note = spec.components.schemas.Note;
  const param = (name: string, schema: object) => ({ name, in: "query", required: false, schema });
  switch (`${edit.step}`) {
    case "1": case "10": case "14": case "20":
      spec.info.version = edit.value!;
      return;
    case "2":
      spec.paths["/v1/bench-reports"] = { get: { operationId: "listBenchReports", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } } } };
      return;
    case "3":
      (other.parameters ??= []).push(param("bench_filter", { type: "string" }));
      return;
    case "4":
      note.properties.bench_note = { type: "string" };
      return;
    case "5":
      edited.summary = "Bench summary one";
      return;
    case "6":
      spec.components.schemas.BenchUnused = { type: "object", properties: { label: { type: "string" } } };
      return;
    case "7":
      // The spec has no enum: an optional enum query parameter on the other operation.
      (other.parameters ??= []).push(param("bench_mode", { type: "string", enum: ["a", "b"] }));
      return;
    case "8":
      note.description = "Bench description";
      return;
    case "9":
      spec.paths["/v1/bench-reports/{id}"] = { delete: { operationId: "deleteBenchReport", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "204": { description: "gone" } } } };
      return;
    case "11":
      spec.components.schemas.NoteInput.properties.bench_tag = { type: "string" };
      return;
    case "12":
      delete spec.paths["/v1/bench-reports/{id}"];
      return;
    case "13":
      (edited.parameters ??= []).push(param("bench_overlap", { type: "string" }));
      return;
    case "15":
      note.properties.bench_count = { type: "integer" };
      return;
    case "16":
      other.summary = "Bench summary two";
      return;
    case "17":
      spec.paths["/v1/bench-reports/{id}"] = { get: { operationId: "getBenchReport", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } } } };
      return;
    case "18":
      delete note.properties.bench_note;
      return;
    case "19":
      spec.components.schemas.BenchUnusedTwo = { type: "object", properties: { label: { type: "string" } } };
      return;
    default:
      throw new Error(`plan step ${edit.step} (${edit.op}) has no spec operation here`);
  }
}

/** What the hand edit changes inside the method body: list() sends limit 50 unless the caller sets one. */
const EDIT_BEFORE = " { params: params ?? {} },";
const EDIT_AFTER = " { params: { limit: 50, ...params } },";

/**
 * The planted overlap this test adds (step "13b"): the edited operation's response becomes a named schema, so the
 * generated line the hand edit sits on changes too (`call<NoteList>`). Plan step 13 (a new optional query
 * parameter on the edited operation) does not touch that line in this emitter: the TypeScript method passes
 * `params` through and the parameter lands in the params type and the descriptor above it, so a correct merge of
 * step 13 is clean (reported to the label owner).
 */
function plantOverlap(spec: Spec): void {
  spec.components.schemas.NoteList = { type: "array", items: { $ref: "#/components/schemas/Note" } };
  spec.paths["/notes"]!.get.responses["200"].content["application/json"].schema = { $ref: "#/components/schemas/NoteList" };
}

/** The user's resolution of a marked conflict: every block keeps both sides, the generated lines with the hand edit applied. */
function resolveKeepingBoth(text: string): string {
  return text.replace(/^<{7} [^\n]*\n([\s\S]*?)^\|{7} [^\n]*\n[\s\S]*?^={7}\n([\s\S]*?)^>{7} [^\n]*\n/gm, (_all, _mine: string, theirs: string) =>
    theirs.split(EDIT_BEFORE).join(EDIT_AFTER));
}

describe("custom code survives regeneration (plan.json, 20 spec edits)", () => {
  it("keeps the helper, the hand edit and the delete; lists exactly the planted overlap; converges to 0 writes", async () => {
    const kit = join(scratch, "kit");
    mkdirSync(kit, { recursive: true });
    cpSync(join(FIXTURE, "openapi.yaml"), join(kit, "openapi.yaml"));
    git(kit, "init", "-q");
    const first = await generateIn(kit);
    expect(first.conflicts).toEqual([]);
    expect(verify(kit).state).toBe("clean");
    git(kit, "add", "-A");
    git(kit, "commit", "-qm", "generate");

    // The user's three changes.
    mkdirSync(join(kit, "sdk/helpers"), { recursive: true });
    writeFileSync(join(kit, helper.path), helper.text!);
    const editedPath = join(kit, handEdit.path);
    const generated = readFileSync(editedPath, "utf8");
    expect(generated.split(handEdit.find!).length - 1).toBe(1);
    writeFileSync(editedPath, generated.replace(handEdit.find!, handEdit.replace!));
    rmSync(join(kit, deleted.path));

    // Unsealed: verify fails and names generate (F7, DM-02 stays green).
    const unsealed = verify(kit);
    expect(verifyExitCode(unsealed, false)).toBe(1);
    expect(unsealed.rows.find((row) => row.path === handEdit.path)?.state).toBe("edited");
    expect(unsealed.rows.find((row) => row.path === deleted.path)?.state).toBe("missing");
    expect(unsealed.fix).toEqual(["lockstep generate"]);

    // generate seals them, writing only the seal and the pristine copy.
    const seal = await generateIn(kit);
    expect(seal.conflicts).toEqual([]);
    expect(customSummary(seal)).toBe(`kept 1 custom edit (${handEdit.path}), 1 custom delete, 0 conflicts`);
    expect(seal.written).toEqual([CUSTOM_FILE, `.lockstep/pristine/${handEdit.path}`]);
    const sealed = verify(kit);
    expect(sealed.state).toBe("custom");
    expect(verifyExitCode(sealed, false)).toBe(0);
    git(kit, "add", "-A");
    git(kit, "commit", "-qm", "seal");

    const observed: Array<{ step: string; conflicts: string[]; written: string[]; outcome?: string }> = [];
    expect(plan.edits).toHaveLength(20);
    const steps: Array<{ id: string; edit?: PlanEdit }> = plan.edits.flatMap((edit) => edit.step === plan.overlap.step ? [{ id: `${edit.step}`, edit }, { id: `${edit.step}b` }] : [{ id: `${edit.step}`, edit }]);
    for (const { id, edit } of steps) {
      const spec = parse(readFileSync(join(kit, "openapi.yaml"), "utf8")) as Spec;
      if (edit) applyPlanEdit(spec, edit);
      else plantOverlap(spec);
      writeFileSync(join(kit, "openapi.yaml"), stringify(spec));
      const result = await generateIn(kit);
      const outcome = result.outcomes.find((row) => row.path === handEdit.path)?.result;
      observed.push({ step: id, conflicts: result.conflicts.map((row) => row.path), written: result.written, ...(outcome ? { outcome } : {}) });
      // After every regeneration: the helper is byte-identical, the deleted file stays deleted.
      expect(readFileSync(join(kit, helper.path), "utf8"), `step ${id}`).toBe(helper.text);
      expect(existsSync(join(kit, deleted.path)), `step ${id}`).toBe(false);
      if (result.conflicts.length) {
        // The user resolves the markers, keeping both changes, and runs generate once more.
        for (const row of result.conflicts) {
          const path = join(kit, row.path);
          expect(row.result).toBe("conflict");
          expect(verify(kit).rows.find((r) => r.path === row.path)?.state).toBe("conflict");
          writeFileSync(path, resolveKeepingBoth(readFileSync(path, "utf8")));
        }
        const again = await generateIn(kit);
        expect(again.conflicts, `step ${id} after resolving`).toEqual([]);
      }
      expect(readFileSync(editedPath, "utf8"), `step ${id}`).toContain(EDIT_AFTER);
      const report = verify(kit);
      expect({ step: id, state: report.state, rows: report.rows.filter((row) => row.state !== "custom" && row.state !== "custom-deleted") }).toEqual({ step: id, state: "custom", rows: [] });
      git(kit, "add", "-A");
      git(kit, "commit", "-qm", `step ${id}`);
    }

    // Exactly one conflict over the run: the planted overlap, on the file that holds the hand edit.
    const conflicted = observed.filter((row) => row.conflicts.length);
    expect(conflicted.map((row) => row.step)).toEqual([`${plan.overlap.step}b`]);
    expect(conflicted[0]!.conflicts).toEqual([handEdit.path]);
    // Plan step 13 merged cleanly: the new parameter lands in the edited file's params type, apart from the edit.
    const thirteen = observed.find((row) => row.step === `${plan.overlap.step}`)!;
    expect(thirteen.conflicts).toEqual([]);
    expect(thirteen.written).toContain(handEdit.path);
    expect(thirteen.outcome).toBe("merged");
    // Every step kept the edit as it was, merged it onto new bytes, or (13b) conflicted and was resolved.
    for (const row of observed) expect(["kept-custom", "merged", "conflict"], row.step).toContain(row.outcome);

    // A regeneration with no change writes 0 files: by the result, by mtime and by git status.
    const before = new Map(treeOfDir(kit).list().map((path) => [path, statSync(join(kit, path)).mtimeMs]));
    const idle = await generateIn(kit);
    expect(idle.written).toEqual([]);
    expect(idle.removed).toEqual([]);
    for (const [path, mtime] of before) expect(statSync(join(kit, path)).mtimeMs, path).toBe(mtime);
    expect(git(kit, "status", "--porcelain")).toBe("");
    expect(verify(kit).state).toBe("custom");
    expect(Object.keys(readSeal(treeOfDir(kit)).files).sort()).toEqual([deleted.path, handEdit.path].sort());
  }, 600_000);

  it("--dry-run writes nothing and --pristine drops every sealed edit and delete", async () => {
    const kit = join(scratch, "pristine");
    mkdirSync(kit, { recursive: true });
    cpSync(join(FIXTURE, "openapi.yaml"), join(kit, "openapi.yaml"));
    await generateIn(kit);
    writeFileSync(join(kit, handEdit.path), readFileSync(join(kit, handEdit.path), "utf8").replace(handEdit.find!, handEdit.replace!));
    rmSync(join(kit, deleted.path));
    mkdirSync(join(kit, "sdk/helpers"), { recursive: true });
    writeFileSync(join(kit, helper.path), helper.text!);
    const dry = await generateIn(kit, { dryRun: true });
    expect(dry.written).toEqual([CUSTOM_FILE, `.lockstep/pristine/${handEdit.path}`]);
    expect(existsSync(join(kit, CUSTOM_FILE))).toBe(false);
    await generateIn(kit);
    expect(verify(kit).state).toBe("custom");
    const pristine = await generateIn(kit, { pristine: true });
    expect(pristine.written.sort()).toEqual([deleted.path, handEdit.path].sort());
    expect(pristine.removed).toEqual([CUSTOM_FILE, `.lockstep/pristine/${handEdit.path}`]);
    expect(verify(kit).state).toBe("clean");
    expect(readFileSync(join(kit, helper.path), "utf8")).toBe(helper.text);
    // Only the runtime stamp (design-pr6) stays in .lockstep/: no seal, no saved pristine copy.
    expect(readdirSync(join(kit, ".lockstep"))).toEqual(["runtime.json"]);
  }, 120_000);

  it("a conflict with no base leaves the new bytes beside the file until the user resolves it", async () => {
    const kit = join(scratch, "nobase");
    mkdirSync(kit, { recursive: true });
    cpSync(join(FIXTURE, "openapi.yaml"), join(kit, "openapi.yaml"));
    await generateIn(kit);
    // An edit, then a spec change that rewrites the same file, with no seal, no saved copy and no git history.
    writeFileSync(join(kit, handEdit.path), readFileSync(join(kit, handEdit.path), "utf8").replace(handEdit.find!, handEdit.replace!));
    const spec = parse(readFileSync(join(kit, "openapi.yaml"), "utf8")) as Spec;
    spec.paths["/notes"]!.get.summary = "Changed summary";
    writeFileSync(join(kit, "openapi.yaml"), stringify(spec));
    const result = await generateIn(kit);
    expect(result.conflicts.map((row) => [row.path, row.result])).toEqual([[handEdit.path, "conflict"]]);
    expect(result.conflicts[0]!.note).toMatch(/^no base/);
    const side = join(kit, `${handEdit.path}${NEW_SUFFIX}`);
    expect(readFileSync(side, "utf8")).toContain("Changed summary");
    expect(verify(kit).rows.find((row) => row.path === handEdit.path)?.state).toBe("conflict");
    // A second generate does not seal the unresolved file.
    const again = await generateIn(kit);
    expect(again.written).toEqual([]);
    expect(again.conflicts).toHaveLength(1);
    // Resolved by hand: the side file's bytes with the edit, the side file deleted, generate once more.
    writeFileSync(join(kit, handEdit.path), readFileSync(side, "utf8").replace(handEdit.find!, handEdit.replace!));
    rmSync(side);
    const done = await generateIn(kit);
    expect(done.conflicts).toEqual([]);
    expect(done.kept).toEqual([handEdit.path]);
    expect(verify(kit).state).toBe("custom");
  }, 120_000);
});
