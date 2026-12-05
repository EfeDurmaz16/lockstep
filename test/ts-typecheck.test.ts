import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { editKit, engineCheck } from "./helpers/engine-check.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";

const SURFACES = ["sdk.ts", "cli.ts", "mcp.ts"];

// A property that is not on the type and a string assigned to a number: the two shapes
// every type level bug in the generated SDK has taken. Neither one changes the emitted JS.
const PLANTED = `
interface PlantedRow { id: string }
const plantedRow: PlantedRow = { id: 42 };
export const plantedLie = (plantedRow as PlantedRow & Record<string, never>).missing;
`;

function transpileErrors(source: string, fileName: string): number {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const scans = (file as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  const result = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, strict: true },
    reportDiagnostics: true,
    fileName,
  });
  return [...scans, ...(result.diagnostics ?? [])].filter((row) => row.category === ts.DiagnosticCategory.Error).length;
}

/**
 * The kit with PLANTED appended to its first resource module. Since PR 6 sdk.ts is a re-export of the sdk/
 * module tree, so the plant goes where a type bug would live: a module the entry files reach by import.
 */
function plant(files: Record<string, string>): { poisoned: Record<string, string>; module: string } {
  const module = Object.keys(files).filter((path) => /^sdk\/resources\/[^/]+\.ts$/.test(path)).sort()[0]!;
  return { poisoned: { ...files, [module]: `${files[module] ?? ""}${PLANTED}` }, module };
}

function kit(id: string, path: string): { ir: ReturnType<typeof parseOpenApi>; files: Record<string, string> } {
  const ir = parseOpenApi(id, readFileSync(resolve(path), "utf8"));
  return { ir, files: generateSurfaces(ir, { sanitizeIds: true }).files };
}

function written(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-typecheck-"));
  writeGenerated(dir, files);
  return dir;
}

function corpusSpecs(): { id: string; path: string }[] {
  const out: { id: string; path: string }[] = [];
  const fixtures = resolve("test/fixtures");
  for (const name of readdirSync(fixtures).sort()) {
    const path = join(fixtures, name);
    if (statSync(path).isDirectory()) continue;
    if (/\.(ya?ml|json)$/.test(name)) out.push({ id: name.replace(/\.(openapi\.)?(ya?ml|json)$/, ""), path });
  }
  for (const name of readdirSync(resolve("examples")).sort()) {
    for (const file of ["openapi.yaml", "openapi.yml", "openapi.json"]) {
      const path = resolve("examples", name, file);
      if (existsSync(path)) out.push({ id: name, path });
    }
  }
  return out;
}

// Known red on main. Owned by other fixes, not by this gate. Each entry must name the bug.
// When the fix lands the fixture goes green and this test fails until its entry is deleted.
// A red fixture fails this suite, and so does a listed fixture that starts compiling,
// so this record forces its own cleanup rather than rotting. The unresolved ref entry
// and the pokeapi-slice cursor entry are already gone that way.
const KNOWN_STRICT_FAILURES: Record<string, string> = {};

describe("generated TypeScript is typechecked, not transpiled", () => {
  // The gate is only worth anything where the kit is consumed. A packed install resolves
  // node's ambient types from lockstep's own dependencies or from nowhere.
  it("ships node's ambient types as a runtime dependency", () => {
    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.["@types/node"]).toBeDefined();
    expect(pkg.devDependencies?.["@types/node"]).toBeUndefined();
  });


  it("catches a type error that the transpiler emits without complaint", () => {
    const { files } = kit("widget", "examples/widget/openapi.yaml");
    const { poisoned, module } = plant(files);

    expect(transpileErrors(poisoned[module] ?? "", module)).toBe(0);

    const errors = strictTypeErrors(written(poisoned), SURFACES);
    expect(errors, "node types must be installed for this suite").toBeDefined();
    // The error names the module by its path in the kit: sdk/resources/x.ts, not a bare x.ts that
    // sdk/models/x.ts also answers to.
    expect(errors?.map((row) => row.file)).toContain(module);
    expect(errors?.map((row) => row.message).join("\n")).toMatch(/TS2322|TS2339/);
  });

  it("reports nothing on a kit that typechecks", () => {
    const { files } = kit("widget", "examples/widget/openapi.yaml");
    expect(strictTypeErrors(written(files), SURFACES)).toEqual([]);
  });

  it("turns the local check red when a generated surface does not typecheck", async () => {
    const { module } = plant(kit("harbor", "examples/harbor/openapi.yaml").files);
    const report = await engineCheck("examples/harbor/openapi.yaml", { edit: (dir) => editKit(dir, module, (text) => `${text}${PLANTED}`) });
    expect(report.ok).toBe(false);
    expect(report.failures.filter((line) => line.startsWith("LS-KIT-COMPILE "))).not.toEqual([]);
    expect(report.gating.find((finding) => finding.code === "LS-KIT-COMPILE")?.claim).toContain(module);
  }, 180_000);

  it("keeps the local check green on a kit that typechecks", async () => {
    const report = await engineCheck("examples/harbor/openapi.yaml");
    expect(report.ok, report.failures.join("\n") || report.text).toBe(true);
  }, 180_000);

  // One test per spec, not one loop over all of them: the TypeScript compiler is synchronous, and the 46 strict
  // compiles in one test held the worker's event loop 61 to 74 s on a CI runner, past the 60 s vitest gives its
  // worker RPC ("Timeout calling onTaskUpdate", see test/helpers/yield-between-tests.ts). The loop turns between tests.
  describe("strict compiles every fixture and example kit except the known failures", () => {
    for (const spec of corpusSpecs()) {
      it(spec.id, () => {
        const errors = strictTypeErrors(written(generateSurfaces(parseOpenApi(spec.id, readFileSync(spec.path, "utf8")), { sanitizeIds: true }).files), SURFACES);
        const known = KNOWN_STRICT_FAILURES[spec.id];
        if (known) expect(errors?.length, `${spec.id} now compiles, drop it from KNOWN_STRICT_FAILURES (${known})`).toBeTruthy();
        else expect(errors?.map((row) => `${row.file}:${row.line} ${row.message}`) ?? []).toEqual([]);
      }, 60_000);
    }
  });
});
