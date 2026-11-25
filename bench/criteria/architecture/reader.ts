// architecture AR-14 (design-pr4.md 9.2): src/routes and src/adapt read the spec only through
// src/read/spec-view.ts: no parseOpenApi reference and no import of the yaml package there. A static
// read of the tree, in the pattern of AR-08 (source.ts). Comments and string bodies do not count.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { codeOnly } from "../../core/lint.js";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree, sourceFiles, type SourceFile } from "./support.js";

const TOOL = ["tool", "fixture"] as const;
const FOLDERS = ["src/routes", "src/adapt"];
const SEAM = "src/read/spec-view.ts";

/** An import of the yaml package (or a subpath): import ... from, export ... from, import(), require(), bare import. */
const YAML_IMPORT = /\b(?:import|export)\b[^;]*?\bfrom\s*["']yaml(?:\/[^"']*)?["']|\bimport\s*\(\s*["']yaml(?:\/[^"']*)?["']\s*\)|\brequire\s*\(\s*["']yaml(?:\/[^"']*)?["']\s*\)|\bimport\s*["']yaml(?:\/[^"']*)?["']/g;

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

/** file:line of every parseOpenApi reference in code (an import binding or a call). */
export function parseOpenApiSites(file: SourceFile): string[] {
  const code = codeOnly(file.text);
  return [...code.matchAll(/\bparseOpenApi\b/g)].map((match) => `${file.path}:${lineAt(code, match.index)}`);
}

/** file:line of every yaml import whose keyword is code (not inside a comment or a string). */
export function yamlImports(file: SourceFile): string[] {
  const code = codeOnly(file.text);
  return [...file.text.matchAll(YAML_IMPORT)].filter((match) => code.slice(match.index, match.index + 6) === file.text.slice(match.index, match.index + 6)).map((match) => `${file.path}:${lineAt(file.text, match.index)}`);
}

export const ar14 = defineCriterion({
  id: "architecture/AR-14",
  area: "architecture",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const files = FOLDERS.flatMap((folder) => sourceFiles(ctx.subject.root, folder));
    const calls = files.flatMap(parseOpenApiSites);
    const imports = files.flatMap(yamlImports);
    const seam = existsSync(join(ctx.subject.root, SEAM));
    const evidence: EvidenceRef[] = [
      { kind: "file", summary: `${files.length} files in ${FOLDERS.join(" and ")}: ${calls.length} parseOpenApi references, ${imports.length} yaml imports; ${SEAM} ${seam ? "exists" : "is missing"}`, data: { parseOpenApi: calls.slice(0, 10), yaml: imports.slice(0, 10) } },
    ];
    if (!files.length) return ctx.unknown(`no TypeScript file under ${FOLDERS.join(" or ")}`, evidence);
    const problems = [
      calls.length ? `${calls.length} parseOpenApi reference(s) (${calls.slice(0, 3).join(", ")})` : "",
      imports.length ? `${imports.length} yaml import(s) (${imports.slice(0, 3).join(", ")})` : "",
      seam ? "" : `${SEAM} does not exist`,
    ].filter(Boolean);
    if (problems.length) return ctx.fail(`src/routes and src/adapt do not read the spec through ${SEAM} only: ${problems.join("; ")}`, evidence);
    return ctx.pass(`0 parseOpenApi references and 0 yaml imports in ${files.length} files; the spec comes through ${SEAM}`, evidence);
  },
  redFixtures: [
    {
      id: "own-spec-readers",
      describe: "routes/command.ts calls parseOpenApi and adapt/project.ts imports yaml, next to an existing spec-view.ts",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "src/routes/command.ts": 'import { readFileSync } from "node:fs";\nimport { parseOpenApi } from "../parse.js";\n// the old path: parseOpenApi(file) is gone from comments too\nexport const load = (file: string) => parseOpenApi(file, readFileSync(file, "utf8"));\n',
          "src/adapt/project.ts": 'import { isMap, parseDocument } from "yaml";\nexport const doc = (text: string) => isMap(parseDocument(text).contents);\n',
          "src/read/spec-view.ts": "export const view = 1;\n",
        }),
    },
  ],
});
