// Shared by count-template-lines.mjs and render-legacy-runtime.mjs: where the three legacy runtime templates
// live, and a TypeScript AST walk over their template strings. Read only; the templates are not edited.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

export const TEMPLATE_FILES = {
  ts: "src/legacy-emit/ts-runtime.ts",
  python: "src/py-sdk/runtime.ts",
  go: "src/go/runtime.ts",
};

/** Every template literal and every `${...}` span in one file, with the enclosing function. */
export function scanTemplates(root, file) {
  const text = readFileSync(join(root, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const lineOf = (pos) => source.getLineAndCharacterOfPosition(pos).line + 1;
  const templateLines = new Set();
  const spans = [];
  let templates = 0;
  const visit = (node, fn) => {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) fn = node.name.getText(source);
    if (ts.isVariableDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) fn = `${fn}.${node.name.getText(source)}`;
    if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      templates++;
      for (let line = lineOf(node.getStart(source)); line <= lineOf(node.getEnd()); line++) templateLines.add(line);
    }
    if (ts.isTemplateSpan(node)) {
      spans.push({ line: lineOf(node.getStart(source)), fn, expr: node.expression.getText(source).replace(/\s+/g, " ") });
    }
    ts.forEachChild(node, (child) => visit(child, fn));
  };
  visit(source, "(module)");
  return { file, lines: text.split("\n").length - (text.endsWith("\n") ? 1 : 0), templates, templateLines: templateLines.size, spans };
}
