import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { kitIdentity } from "../src/client/identity.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { graphOfView } from "../src/graph/legacy.js";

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
  it("types a oneOf object|array request body as the union, so both shapes compile", () => {
    const ir = specView(
      "union-body",
      readFileSync(resolve("test/fixtures/union-body.yaml"), "utf8"),
    );
    const files = viewKit(ir).files;
    expect(tsErrors(files["sdk/resources/restrictions.ts"] ?? "")).toEqual([]);
    // Through the compiler: an object with results and a bare array are both accepted, a string is not.
    const dir = mkdtempSync(join(tmpdir(), "union-body-"));
    writeGenerated(dir, files);
    const client = kitIdentity(graphOfView(ir)).clientClass.ts;
    writeFileSync(join(dir, "probe.ts"), `import { ${client} } from "./sdk.ts";
const client = new ${client}({ apiKey: "k" });
export const object = client.restrictions.replace({ body: { results: [{ id: "a" }], size: 1 } });
export const array = client.restrictions.replace({ body: [{ id: "a" }] });
// @ts-expect-error a string is neither branch
export const wrong = client.restrictions.replace({ body: "x" });
`);
    expect(strictTypeErrors(dir, ["probe.ts"])).toEqual([]);
  });
});
