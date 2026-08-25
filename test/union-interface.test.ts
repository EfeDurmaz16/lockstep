import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";

function tsErrors(source: string): string[] {
  const file = ts.createSourceFile("sdk.ts", source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const scans = (file as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  const result = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, strict: true },
    reportDiagnostics: true,
    fileName: "sdk.ts",
  });
  return [...scans, ...(result.diagnostics ?? [])]
    .filter((item) => item.category === ts.DiagnosticCategory.Error)
    .map((item) => ts.flattenDiagnosticMessageText(item.messageText, "\n"));
}

describe("union-typed named TypeScript types", () => {
  it("does not emit an interface for a oneOf object|array request body", () => {
    const ir = parseOpenApi(
      "union-body",
      readFileSync(resolve("test/fixtures/union-body.yaml"), "utf8"),
    );
    const sdk = generateSurfaces(ir).files["sdk.ts"] ?? "";
    // Scoped to one declaration. A lazy span across the whole file matches any earlier
    // interface paired with a later union, which is a different fact.
    expect(sdk).not.toMatch(/export interface \w+Body \{(?:(?!\nexport )[\s\S])*?\n\} \| /);
    expect(sdk).toMatch(/export type \w+Body = \{/);
    expect(tsErrors(sdk)).toEqual([]);
  });
});
