// ts-sdk/D2 (buyer-first): every method has JSDoc and an example that compiles. Every @example in the
// shipped declarations is wrapped in an async function next to a declared client and type-checked
// strictly; every operation's method must appear in some example; a parameter the spec describes must
// carry that description.
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFiles } from "../../core/mutation.js";
import { readIr } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { clientImport, declarationFiles, examplesOf, importPath, tscCheck, tsPackage } from "./support.js";

function describedParams(root: string): string[] {
  const ir = readIr(root);
  if (!ir) return [];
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
  // v2: the harness imports the client as its declarations export it (clientImport) and declares it
  // under every receiver name the examples call it by (client, or the lower-cased client name such as
  // stripe); v1 imported it by name and stopped on stripe-node with TS2693. An example that uses a
  // Node built-in module it does not import (fs.createReadStream with no import of fs) is counted with
  // the examples that need an import they do not show, as SDK exports are: the code is right once the
  // reader adds the import line, so it is partial, not broken.
  version: 2,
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

    const imported = await clientImport(ctx.scratch, ctx.subject, pkg.clientExport);
    if (!imported) return ctx.unknown(`the client class ${pkg.clientExport} cannot be imported from the declarations`);
    const receivers = new Set(["client"]);
    const lower = pkg.clientExport.charAt(0).toLowerCase() + pkg.clientExport.slice(1);
    for (const name of [lower, pkg.clientExport.toLowerCase()]) if (unique.some((example) => new RegExp(`\\b${name}\\.[A-Za-z_$]`).test(example.code) && !new RegExp(`\\b(const|let|var)\\s+${name}\\b`).test(example.code))) receivers.add(name);
    const lines = [
      `import * as sdk from ${JSON.stringify(importPath(ctx.scratch, pkg.entry))};`,
      imported.line,
      ...[...receivers].map((name) => `declare const ${name}: InstanceType<typeof ${pkg.clientExport}>;`),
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
    // An example that uses an SDK export it does not import compiles once the reader adds the import:
    // counted apart, as partial, not as broken.
    const exported = new Set(texts.flatMap((text) => [...text.matchAll(/\bexport\s+(?:declare\s+)?(?:class|function|const|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g, ), ...text.matchAll(/\bexport\s*\{([^}]*)\}/g)].flatMap((match) => match[1]!.split(",").map((name) => name.trim().split(/\s+as\s+/).pop()!.replace(/^type\s+/, "")))));
    const nodeModules = new Set(builtinModules.filter((name) => /^[a-z_]+$/.test(name)));
    const needsImport = (message: string): boolean => {
      const name = /Cannot find name '([^']+)'/.exec(message)?.[1];
      return Boolean(name && (exported.has(name) || nodeModules.has(name)));
    };
    const unimported = new Set(result.errors.filter((error) => needsImport(error.message)).map((error) => ranges.find((range) => error.line >= range.from && error.line <= range.to)?.index).filter((index): index is number => index !== undefined));
    const broken = new Set(result.errors.filter((error) => !needsImport(error.message)).map((error) => ranges.find((range) => error.line >= range.from && error.line <= range.to)?.index).filter((index): index is number => index !== undefined));
    const header = result.errors.filter((error) => error.line < (ranges[0]?.from ?? Number.POSITIVE_INFINITY));
    const declText = texts.join("\n").replace(/\n\s*\*\s?/g, " ").replace(/\s+/g, " ");
    const lostParams = describedParams(ctx.subject.root).filter((text) => !declText.includes(text));
    const evidence: EvidenceRef[] = [
      { kind: "typecheck", summary: `${unique.length} examples, ${broken.size} do not compile${broken.size ? `: ${[...broken].slice(0, 3).map((index) => unique[index]!.code.split("\n")[0]).join(" | ")}` : ""}`, data: result.errors.slice(0, 8) },
      { kind: "text", summary: `${rows.length - uncovered.length} of ${rows.length} operations have an example; ${lostParams.length} spec parameter descriptions missing from the JSDoc` },
    ];
    if (header.length) return ctx.unknown(`the example harness itself did not compile: ${header[0]!.message}`, evidence);
    if (broken.size) return ctx.fail(`${broken.size} of ${unique.length} examples do not compile${uncovered.length ? `; ${uncovered.length} of ${rows.length} operations have no example` : ""}`, evidence);
    if (unique.length === 0 || uncovered.length * 2 > rows.length) return ctx.fail(`${uncovered.length} of ${rows.length} operations have no example`, evidence);
    if (unimported.size) evidence.push({ kind: "typecheck", summary: `${unimported.size} examples use an SDK export or a Node built-in module they do not import` });
    if (uncovered.length || lostParams.length || unimported.size) {
      const gaps = [uncovered.length ? `${uncovered.length} operations have no example` : "", lostParams.length ? `${lostParams.length} parameter descriptions from the spec are missing` : "", unimported.size ? `${unimported.size} examples need an import they do not show` : ""].filter(Boolean);
      return ctx.partial(`every example compiles once imported; ${gaps.join(", ")}`, evidence);
    }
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
