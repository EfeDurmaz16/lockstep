// G7-20 (design-pr7.md 9.3): runtime held in strings. Lines inside String.raw literals of more than
// 200 lines under src that hold CLI or MCP runtime. The TypeScript parser finds the literals, so a
// backtick inside a comment or a nested template cannot fool the count.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { listFiles } from "../../core/paths.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { count } from "../pr6/context.js";
import type { Pr7Context } from "./context.js";

/** A literal longer than this many lines counts (design 9.3). */
export const MIN_LITERAL_LINES = 200;

export interface RawLiteral {
  file: string;
  /** 1-based lines of the opening and the closing backtick. */
  startLine: number;
  endLine: number;
  /** Lines strictly between the two backticks. */
  inside: number;
  kind?: "cli" | "mcp";
}

/**
 * What runtime a literal holds, read from its text: a CLI runtime reads process.argv and sets an exit
 * code; an MCP runtime answers the JSON-RPC methods tools/list or tools/call. Anything else (a Python
 * host, a CI template, a fixture) is not counted.
 */
export function runtimeKind(text: string): "cli" | "mcp" | undefined {
  if (/["'`]tools\/(call|list)["'`]/.test(text)) return "mcp";
  if (/\bprocess\.argv\b/.test(text) && /\bprocess\.exit(Code)?\b/.test(text)) return "cli";
  return undefined;
}

/** Every String.raw literal of one file with its line span and kind. */
export function rawLiterals(file: string, text: string): RawLiteral[] {
  if (!text.includes("String.raw")) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const out: RawLiteral[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTaggedTemplateExpression(node) && node.tag.getText(source) === "String.raw") {
      const start = source.getLineAndCharacterOfPosition(node.template.getStart(source)).line + 1;
      const end = source.getLineAndCharacterOfPosition(node.template.getEnd() - 1).line + 1;
      const kind = runtimeKind(node.template.getText(source));
      out.push({ file, startLine: start, endLine: end, inside: Math.max(0, end - start - 1), ...(kind ? { kind } : {}) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** The literals that count: more than 200 lines and CLI or MCP runtime. */
export function runtimeLiterals(root: string): RawLiteral[] {
  const out: RawLiteral[] = [];
  for (const path of listFiles(join(root, "src"))) {
    if (!path.endsWith(".ts") || path.endsWith(".d.ts")) continue;
    for (const literal of rawLiterals(`src/${path}`, readFileSync(join(root, "src", path), "utf8"))) {
      if (literal.kind && literal.endLine - literal.startLine + 1 > MIN_LITERAL_LINES) out.push(literal);
    }
  }
  return out;
}

export async function runtimeStrings(ctx: Pr7Context): Promise<OrgMeasure> {
  if (!existsSync(join(ctx.inputs.repoRoot, "src"))) throw new CannotScore(`not measured: ${ctx.inputs.repoRoot} has no src dir`);
  const literals = runtimeLiterals(ctx.inputs.repoRoot);
  const lines: MeasureLine[] = literals.map((literal) => ({ key: literal.file, n: literal.inside, detail: `${literal.kind} runtime, String.raw from line ${literal.startLine} to ${literal.endLine}` }));
  return count(
    literals.reduce((sum, literal) => sum + literal.inside, 0),
    lines,
    [`String.raw literals of more than ${MIN_LITERAL_LINES} lines under src whose text is CLI runtime (process.argv and an exit code) or MCP runtime (tools/list or tools/call)`],
  );
}
