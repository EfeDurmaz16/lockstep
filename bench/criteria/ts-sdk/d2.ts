// ts-sdk/D2 (buyer-first): every method has JSDoc and an example that compiles. Every @example in the
// shipped declarations is wrapped in an async function next to a declared client and type-checked
// strictly; every operation's method must appear in some example; a parameter the spec describes must
// carry that description.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFiles } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { declarationFiles, examplesOf, importPath, tscCheck, tsPackage } from "./support.js";

interface IrParam {
  name: string;
  description?: string;
}
interface IrOp {
  pathParams: IrParam[];
  queryParams: IrParam[];
}

function describedParams(root: string): string[] {
  const path = join(root, "ir.json");
  if (!existsSync(path)) return [];
  const ir = JSON.parse(readFileSync(path, "utf8")) as { resources: Array<{ operations: IrOp[] }> };
  const out = new Set<string>();
  for (const op of ir.resources.flatMap((resource) => resource.operations)) {
    for (const param of [...op.pathParams, ...op.queryParams]) {
      const text = param.description?.replace(/\s+/g, " ").trim();
      if (text && text.length >= 12) out.add(text.slice(0, 40));
    }
  }
  return [...out];
}

export const d2 = defineCriterion({
  id: "ts-sdk/D2",
  area: "ts-sdk",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("src/resources/models.ts", 19, "@example const modelInfo = await client.models.retrieve('model_id')")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return tsPackage(ctx.subject) ? true : { na: "the manifest names no TypeScript entry" };
  },
  async run(ctx) {
    const pkg = tsPackage(ctx.subject)!;
    const files = declarationFiles(ctx.subject);
    if (files.length === 0) return ctx.fail("the package ships no declaration files");
    const texts = files.map((file) => readFileSync(file, "utf8"));
    const examples = texts.flatMap((text, index) => examplesOf(text).map((example) => ({ ...example, file: files[index]! })));
    const seen = new Set<string>();
    const unique = examples.filter((example) => (seen.has(example.code) ? false : (seen.add(example.code), true)));
    const rows = (ctx.subject.manifest?.operations ?? []).filter((row) => row.ts);
    const uncovered = rows.filter((row) => !unique.some((example) => example.code.includes(`.${row.ts!.path.join(".")}(`))).map((row) => row.key);

    const lines = [
      `import * as sdk from ${JSON.stringify(importPath(ctx.scratch, pkg.entry))};`,
      `import { ${pkg.clientExport} } from ${JSON.stringify(importPath(ctx.scratch, pkg.entry))};`,
      `declare const client: InstanceType<typeof ${pkg.clientExport}>;`,
      "void sdk;",
    ];
    const ranges: Array<{ from: number; to: number; index: number }> = [];
    unique.forEach((example, index) => {
      const from = lines.length + 1;
      lines.push(`export async function example${index}(): Promise<void> {`);
      for (const line of example.code.split("\n")) lines.push(`  ${line.replace(/^\s*import\s.*$/, "")}`);
      lines.push("}");
      ranges.push({ from, to: lines.length, index });
    });
    const result = unique.length ? await tscCheck(ctx.scratch, `${lines.join("\n")}\n`) : { ran: true, exit: 0, errors: [], output: "" };
    if (!result.ran) return ctx.unknown(result.output);
    const broken = new Set(result.errors.map((error) => ranges.find((range) => error.line >= range.from && error.line <= range.to)?.index).filter((index): index is number => index !== undefined));
    const header = result.errors.filter((error) => error.line < (ranges[0]?.from ?? Number.POSITIVE_INFINITY));
    const declText = texts.join("\n").replace(/\s+/g, " ");
    const lostParams = describedParams(ctx.subject.root).filter((text) => !declText.includes(text));
    const evidence: EvidenceRef[] = [
      { kind: "typecheck", summary: `${unique.length} examples, ${broken.size} do not compile${broken.size ? `: ${[...broken].slice(0, 3).map((index) => unique[index]!.code.split("\n")[0]).join(" | ")}` : ""}`, data: result.errors.slice(0, 8) },
      { kind: "text", summary: `${rows.length - uncovered.length} of ${rows.length} operations have an example; ${lostParams.length} spec parameter descriptions missing from the JSDoc` },
    ];
    if (header.length) return ctx.unknown(`the example harness itself did not compile: ${header[0]!.message}`, evidence);
    if (broken.size) return ctx.fail(`${broken.size} of ${unique.length} examples do not compile`, evidence);
    if (unique.length === 0 || uncovered.length * 2 > rows.length) return ctx.fail(`${uncovered.length} of ${rows.length} operations have no example`, evidence);
    if (uncovered.length || lostParams.length) return ctx.partial(`every example compiles; ${uncovered.length} operations have no example${lostParams.length ? `, ${lostParams.length} parameter descriptions from the spec are missing` : ""}`, evidence);
    return ctx.pass(`all ${unique.length} examples compile and every operation has one`, evidence);
  },
  redFixtures: [
    {
      id: "examples-do-not-compile",
      describe: "the method examples call the client with an expression that does not parse",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["dist/sdk/resources/*.d.mts"], /\* await client\.(\w+)\.(\w+)\(/g, "* await client.$1.$2({ ...: }, ", "examples pass a broken object literal"));
      },
    },
  ],
});
