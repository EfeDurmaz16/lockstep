// What an editor shows: the TypeScript language service over a consumer file that imports the shipped
// SDK, asked for the hover (quick info) of each expression. A method's hover carries its doc comment
// and its tags (@deprecated); a field's hover carries the field's doc comment. No file of the SDK is
// read by name: the compiler resolves every symbol from the package's own declarations.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";

export interface HoverResult {
  /** The expression asked about. */
  expr: string;
  found: boolean;
  doc: string;
  tags: Array<{ name: string; text: string }>;
  display: string;
}

const SCRIPT = String.raw`// bench docs hover: the language service's quick info for marked expressions.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const [tsPath, file, markersPath] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const ts = require(tsPath);
const markers = JSON.parse(readFileSync(markersPath, "utf8"));
const text = readFileSync(file, "utf8");
const options = { strict: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022, skipLibCheck: true, noEmit: true, allowJs: false, types: [] };
const host = {
  getScriptFileNames: () => [file],
  getScriptVersion: () => "1",
  getScriptSnapshot: (name) => { try { return ts.ScriptSnapshot.fromString(name === file ? text : readFileSync(name, "utf8")); } catch { return undefined; } },
  getCurrentDirectory: () => process.cwd(),
  getCompilationSettings: () => options,
  getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
  fileExists: ts.sys.fileExists,
  readFile: ts.sys.readFile,
  readDirectory: ts.sys.readDirectory,
  directoryExists: ts.sys.directoryExists,
  getDirectories: ts.sys.getDirectories,
};
const service = ts.createLanguageService(host, ts.createDocumentRegistry());
const out = [];
for (const marker of markers) {
  const position = text.indexOf(marker.needle) + marker.offset;
  const info = position >= marker.offset ? service.getQuickInfoAtPosition(file, position) : undefined;
  out.push({
    expr: marker.expr,
    found: Boolean(info) && /\((method|property|getter|accessor|alias|function)\)/.test(ts.displayPartsToString(info.displayParts ?? [])),
    doc: info ? ts.displayPartsToString(info.documentation ?? []) : "",
    tags: info ? (info.tags ?? []).map((tag) => ({ name: tag.name, text: ts.displayPartsToString(tag.text ?? []) })) : [],
    display: info ? ts.displayPartsToString(info.displayParts ?? []).slice(0, 400) : "",
  });
}
process.stdout.write(JSON.stringify(out));
`;

/**
 * Hover each expression. `prelude` declares what the expressions use (an import and a `declare const`);
 * each expression is written on its own line as `void (<expr>);` and the hover is taken on its last
 * identifier.
 */
export async function hover(scratch: string, prelude: string, exprs: readonly string[]): Promise<{ results?: HoverResult[]; error?: string }> {
  const dir = join(scratch, `hover-${Math.random().toString(16).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  const lines = exprs.map((expr, index) => `void (${expr}); // bench-marker-${index}`);
  const source = `${prelude}\n${lines.join("\n")}\n`;
  const file = join(dir, "consumer.mts");
  writeFileSync(file, source);
  const markers = exprs.map((expr, index) => {
    const line = lines[index]!;
    const last = /([A-Za-z_$][\w$]*)\s*\)?\s*$/.exec(expr);
    const offset = last ? `void (`.length + expr.lastIndexOf(last[1]!) : `void (`.length;
    return { expr, needle: line, offset };
  });
  const markersPath = join(dir, "markers.json");
  writeFileSync(markersPath, JSON.stringify(markers));
  const script = join(dir, "hover.mjs");
  writeFileSync(script, SCRIPT);
  const tsPath = join(repoRoot(), "node_modules", "typescript", "lib", "typescript.js");
  const run = await runProcess(process.execPath, [script, tsPath, file, markersPath], { cwd: dir, timeoutMs: 180_000 });
  if (run.exit !== 0) return { error: `the language service exited ${run.exit}: ${run.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 300)}` };
  try {
    return { results: JSON.parse(run.stdout) as HoverResult[] };
  } catch {
    return { error: "the language service printed no JSON" };
  }
}

/** A consumer prelude that types `client` as an instance of the SDK's client class. */
export function clientPrelude(entry: string, clientExport: string): string {
  return `import { ${clientExport} as BenchClient } from ${JSON.stringify(entry)};\ndeclare const client: InstanceType<typeof BenchClient>;\ntype BenchAwaited<T> = T extends PromiseLike<infer U> ? BenchAwaited<U> : T;\n`;
}

/** Text that is not a description: empty, or a generator's placeholder. */
export function filler(doc: string): boolean {
  const text = doc.replace(/\s+/g, " ").trim();
  return !text || /^(ok|path parameter\.?|query parameter\.?|request body\.?|the (\w+ )?in the path\.?|returns? ok\.?|todo\.?|no description\.?)$/i.test(text);
}
