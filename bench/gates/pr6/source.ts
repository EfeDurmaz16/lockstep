// Gate rows that read the source tree (design-pr6.md 9.5): G6-11 templates and text patching,
// G6-13 the pack rule, G6-19 the deleted paths of design 6.7. The worktree is inputs.repoRoot.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { count, lastLines, type Pr6Context } from "./context.js";

/**
 * G6-11 first half: runtime lines held in template strings, by scripts/pr6/count-template-lines.mjs's
 * own scanner (scripts/pr6/lib/templates.mjs) over its three files. A file that is gone counts 0; G6-19
 * checks that the template entry points left src with it.
 */
export async function templateLines(ctx: Pr6Context): Promise<OrgMeasure> {
  const root = ctx.inputs.repoRoot;
  const lib = join(root, "scripts", "pr6", "lib", "templates.mjs");
  if (!existsSync(lib)) throw new CannotScore("not measured: scripts/pr6/lib/templates.mjs is missing");
  const program = `
import { existsSync } from "node:fs";
import { join } from "node:path";
import { scanTemplates, TEMPLATE_FILES } from ${JSON.stringify(lib)};
const root = ${JSON.stringify(root)};
const rows = Object.entries(TEMPLATE_FILES).map(([language, file]) => existsSync(join(root, file)) ? { language, file, present: true, templateLines: scanTemplates(root, file).templateLines } : { language, file, present: false, templateLines: 0 });
process.stdout.write(JSON.stringify(rows));
`;
  const result = await runProcess(process.execPath, ["--input-type=module", "-e", program], { cwd: root, timeoutMs: 120_000 });
  if (result.exit !== 0) throw new CannotScore(`the template scanner failed (exit ${result.exit}): ${lastLines(result.stderr)}`);
  const rows = JSON.parse(result.stdout) as Array<{ language: string; file: string; present: boolean; templateLines: number }>;
  const lines: MeasureLine[] = rows.map((row) => ({ key: row.language, n: row.templateLines, detail: row.present ? row.file : `${row.file} is gone` }));
  return count(rows.reduce((sum, row) => sum + row.templateLines, 0), lines, []);
}

/** Runs one vitest file of the worktree and returns its json report, or CannotScore when the file is absent. */
async function vitestFile(ctx: Pr6Context, file: string): Promise<{ total: number; failed: number; names: string[] }> {
  const root = ctx.inputs.repoRoot;
  if (!existsSync(join(root, file))) throw new CannotScore(`not measured: ${file} does not exist yet`);
  const dir = mkdtempSync(join(ctx.scratch("vitest"), "r-"));
  try {
    const out = join(dir, "vitest.json");
    const result = await runProcess("pnpm", ["exec", "vitest", "run", file, "--reporter=json", `--outputFile=${out}`], { cwd: root, env: ctx.childEnv(dir), timeoutMs: 900_000 });
    if (!existsSync(out)) throw new CannotScore(`vitest wrote no report for ${file} (exit ${result.exit}): ${lastLines(result.stderr)}`);
    const report = JSON.parse(readFileSync(out, "utf8")) as { numTotalTests?: number; numFailedTests?: number; testResults?: Array<{ assertionResults?: Array<{ status?: string; fullName?: string }> }> };
    const names = (report.testResults ?? []).flatMap((entry) => (entry.assertionResults ?? []).filter((assertion) => assertion.status === "failed").map((assertion) => assertion.fullName ?? "?"));
    return { total: report.numTotalTests ?? 0, failed: report.numFailedTests ?? names.length, names };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A row measured by one test file: failing tests; a file with no test cannot be judged. */
function testFileRow(file: string, what: string) {
  return async (ctx: Pr6Context): Promise<OrgMeasure> => {
    const report = await vitestFile(ctx, file);
    if (!report.total) throw new CannotScore(`not measured: ${file} holds no test`);
    return count(report.failed, [{ key: file, n: report.total, value: report.failed, ...(report.names.length ? { detail: report.names.slice(0, 5).join("; ") } : {}) }], [`${what}: measured as the failing tests of ${file}`]);
  };
}

/** G6-11 second half: regex rewrite sites outside the allowlist, as test/no-text-patching.test.ts finds them. */
export const textPatching = testFileRow("test/no-text-patching.test.ts", "regex rewrite sites");

/** G6-13: a stub pack emits through LanguagePack touching no file outside its folder and the registry. */
export const packRule = testFileRow("test/pack-stub.test.ts", "files changed outside the stub folder and the registry");

// ------------------------------------------------------------------------------------------------
// G6-19: the paths and symbols design 6.7 deletes.

export const DELETED_FILES = [
  "src/legacy-emit/ts.ts",
  "src/legacy-emit/ts-runtime.ts",
  "src/legacy-emit/py.ts",
  "src/legacy-emit/py-types.ts",
  "src/py-sdk/runtime.ts",
  "src/py-sdk/linker.ts",
  "src/py-sdk/brand.ts",
  "src/py-sdk/names.ts",
  "src/py-sdk/entry.ts",
  "src/go/runtime.ts",
  "src/go/emit.ts",
  "src/go/model.ts",
  "src/go/format.ts",
  "src/go/names.ts",
  "src/legacy-emit/go.ts",
  "src/go/gate.ts",
  "src/legacy-emit/webhooks.ts",
  "src/emit/switch",
] as const;

/** Names that leave src with the files above (design 6.7), searched as words in every src file. */
export const DELETED_SYMBOLS = ["generateTsSdkMarked", "tsListAll", "tsPagesWalker", "generatePySdk", "pyListAllFn", "pyShadowSafeClass", "FORM_MARSHAL_TS", "reportKitCompile", "reportGoGate", "applyErrorNames", "SDK_EMITTER"] as const;

export async function deletedPaths(ctx: Pr6Context): Promise<OrgMeasure> {
  const root = ctx.inputs.repoRoot;
  const lines: MeasureLine[] = [];
  let present = 0;
  for (const path of DELETED_FILES) {
    if (!existsSync(join(root, path))) continue;
    present += 1;
    lines.push({ key: path, n: 1, detail: "present" });
  }
  const sources = listFiles(join(root, "src")).filter((path) => path.endsWith(".ts"));
  const texts = sources.map((path) => ({ path, text: readFileSync(join(root, "src", path), "utf8") }));
  for (const symbol of DELETED_SYMBOLS) {
    const pattern = new RegExp(`\\b${symbol}\\b`);
    const where = texts.filter((entry) => pattern.test(entry.text)).map((entry) => `src/${entry.path}`);
    if (!where.length) continue;
    present += 1;
    lines.push({ key: symbol, n: where.length, detail: where.slice(0, 3).join(", ") });
  }
  return count(present, lines, [`${DELETED_FILES.length} paths and ${DELETED_SYMBOLS.length} names of design 6.7`]);
}
