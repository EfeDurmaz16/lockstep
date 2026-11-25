/**
 * Ambient authority left in src: code that reads process.env, calls the global fetch, or imports
 * node:child_process, node:http or node:https on its own instead of taking a RuntimeContext. The
 * sites are found with the TypeScript parser, so text inside a string or a template (the code the
 * emitters write into a customer's kit) never counts.
 *
 * ambient-allowlist.json names every legacy file with its count per kind and the PR that owns it.
 * The list only shrinks: a new site is a problem, and a row whose count went down is stale until it
 * is lowered, so the next change cannot quietly spend the room the last one freed.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";

export type AmbientKind = "process.env" | "fetch" | "child_process" | "http";

export interface AmbientSite {
  file: string;
  kind: AmbientKind;
  count: number;
}

export interface AmbientAllowRow {
  file: string;
  kind: AmbientKind;
  max: number;
  ownerPr: number;
  why: string;
}

export interface AmbientLintResult {
  ok: boolean;
  problems: Array<{ file: string; kind: AmbientKind; count: number; allowed: number; message: string }>;
  stale: AmbientAllowRow[];
}

/** Paths whose code is the runtime itself, or text written into a customer's kit. Posix, relative to the repo root. */
const EXEMPT_PREFIXES = ["src/runtime/", "src/kit-runtime/"];
const CHILD_PROCESS_MODULES = new Set(["node:child_process", "child_process"]);
const HTTP_MODULES = new Set(["node:http", "node:https", "http", "https", "node:http2", "http2"]);
export const AMBIENT_ALLOWLIST_PATH = "src/runtime/ambient-allowlist.json";

function posix(path: string): string {
  return path.split(sep).join("/");
}

function sourceFilesUnder(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFilesUnder(path, out);
    else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

function moduleKind(specifier: string): AmbientKind | undefined {
  if (CHILD_PROCESS_MODULES.has(specifier)) return "child_process";
  if (HTTP_MODULES.has(specifier)) return "http";
  return undefined;
}

/** Counts per kind in one file's source text. */
export function ambientCounts(fileName: string, text: string): Partial<Record<AmbientKind, number>> {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const counts: Partial<Record<AmbientKind, number>> = {};
  const tally = (kind: AmbientKind): void => {
    counts[kind] = (counts[kind] ?? 0) + 1;
  };
  const isFetchName = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === "fetch") ||
    (ts.isPropertyAccessExpression(node) && node.name.text === "fetch" && ts.isIdentifier(node.expression) && node.expression.text === "globalThis");
  const visitNode = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "env" && ts.isIdentifier(node.expression) && node.expression.text === "process") tally("process.env");
    else if (ts.isCallExpression(node) && isFetchName(node.expression)) tally("fetch");
    else if (ts.isAsExpression(node) && isFetchName(node.expression)) tally("fetch");
    else if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const kind = moduleKind(node.moduleSpecifier.text);
      if (kind && !(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)) tally(kind);
    } else if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]!)) {
      const callee = node.expression;
      const loads = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require");
      const kind = loads ? moduleKind((node.arguments[0] as ts.StringLiteral).text) : undefined;
      if (kind) tally(kind);
    }
    ts.forEachChild(node, visitNode);
  };
  visitNode(source);
  return counts;
}

/** Every ambient site under src/**, one row per file and kind, sorted. */
export function ambientSites(repoRoot: string): AmbientSite[] {
  const src = join(repoRoot, "src");
  const out: AmbientSite[] = [];
  for (const path of sourceFilesUnder(src)) {
    const file = posix(relative(repoRoot, path));
    if (EXEMPT_PREFIXES.some((prefix) => file.startsWith(prefix))) continue;
    const counts = ambientCounts(file, readFileSync(path, "utf8"));
    for (const kind of Object.keys(counts).sort() as AmbientKind[]) out.push({ file, kind, count: counts[kind]! });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.kind.localeCompare(b.kind));
}

export function readAmbientAllowlist(repoRoot: string): AmbientAllowRow[] {
  const path = join(repoRoot, AMBIENT_ALLOWLIST_PATH);
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { rows?: AmbientAllowRow[] };
  return parsed.rows ?? [];
}

/** A site outside the allowlist, or a count above `max`, is a problem. A row whose file is gone or whose count went
 *  down is `stale`: the test fails until the row is lowered or removed, so the list only shrinks. */
export function ambientLint(repoRoot: string): AmbientLintResult {
  const rows = readAmbientAllowlist(repoRoot);
  const key = (file: string, kind: AmbientKind): string => `${file}\u0000${kind}`;
  const allowed = new Map(rows.map((row) => [key(row.file, row.kind), row]));
  const sites = ambientSites(repoRoot);
  const seen = new Map(sites.map((site) => [key(site.file, site.kind), site.count]));
  const problems: AmbientLintResult["problems"] = [];
  for (const site of sites) {
    const row = allowed.get(key(site.file, site.kind));
    if (!row) {
      problems.push({ ...site, allowed: 0, message: `${site.file}: ${site.count} ${site.kind} site(s) outside the runtime; take a RuntimeContext instead (src/runtime)` });
    } else if (site.count > row.max) {
      problems.push({ ...site, allowed: row.max, message: `${site.file}: ${site.count} ${site.kind} site(s), the allowlist holds ${row.max}; the list only shrinks` });
    }
  }
  const stale = rows.filter((row) => (seen.get(key(row.file, row.kind)) ?? 0) < row.max);
  return { ok: problems.length === 0 && stale.length === 0, problems, stale };
}
