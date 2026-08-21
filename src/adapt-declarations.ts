import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set([
  "node_modules",
  "net",
  "crypto",
  "platform",
  "internal",
  "test",
  "tests",
  "fixtures",
  "response",
  "__tests__",
  ".git",
]);

const SKIP_METHODS = new Set([
  "constructor",
  "toString",
  "valueOf",
  "inspect",
  "then",
  "catch",
  "finally",
  "on",
  "off",
  "once",
  "emit",
  "addListener",
  "removeListener",
  "setMaxListeners",
  "listeners",
  "rawListeners",
  "prependListener",
  "listenerCount",
  "eventNames",
  "request",
  "rawRequest",
  "paginate",
  "defaults",
  "endpoint",
]);

const FILE_PREFIX_SKIP = new Set([
  "esm",
  "cjs",
  "dist",
  "dist-types",
  "lib",
  "src",
  "types",
  "resources",
  "generated",
  "rest",
  "request",
  "index",
]);

function pascalToCamel(raw: string): string {
  if (!raw) return raw;
  return raw[0]!.toLowerCase() + raw.slice(1);
}

function isIdent(name: ts.PropertyName | ts.DeclarationName | undefined): name is ts.Identifier {
  return Boolean(name && ts.isIdentifier(name));
}

function typeRefName(node: ts.TypeNode | undefined): string {
  if (!node) return "";
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) return node.typeName.text;
  if (ts.isTypeReferenceNode(node) && ts.isQualifiedName(node.typeName)) return node.typeName.right.text;
  return "";
}

function hasCallSignature(node: ts.TypeNode | undefined): boolean {
  if (!node) return false;
  if (ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node)) return true;
  if (ts.isTypeLiteralNode(node)) return node.members.some((member) => ts.isCallSignatureDeclaration(member));
  if (ts.isParenthesizedTypeNode(node)) return hasCallSignature(node.type);
  if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
    return node.types.some((item) => hasCallSignature(item));
  }
  return /Method|Callback|Handler|Endpoint/i.test(typeRefName(node));
}

function typeLiteral(node: ts.TypeNode | undefined): ts.TypeLiteralNode | undefined {
  if (!node) return undefined;
  if (ts.isTypeLiteralNode(node)) return node;
  if (ts.isParenthesizedTypeNode(node)) return typeLiteral(node.type);
  return undefined;
}

export function fileNamespace(rel: string): string {
  const parts = rel
    .replace(/\\/g, "/")
    .replace(/\.d\.ts$/i, "")
    .split("/")
    .filter((part) => part && !FILE_PREFIX_SKIP.has(part.toLowerCase()) && !/^v\d/i.test(part) && part !== "index");
  const camel: string[] = [];
  for (const part of parts) {
    const next = pascalToCamel(part);
    if (camel.at(-1)?.toLowerCase() === next.toLowerCase()) continue;
    camel.push(next);
  }
  return camel.join(".");
}

function classNamespace(name: string): string {
  if (/^(Methods|RestEndpointMethods)$/i.test(name)) return "";
  return pascalToCamel(name.replace(/(Resource|ListInstance|Context|Instance|Client)$/g, "") || name);
}

function walkTypeMembers(members: readonly ts.TypeElement[], prefix: string, out: string[]): void {
  for (const member of members) {
    if (ts.isMethodSignature(member) && isIdent(member.name)) {
      pushPath(out, prefix, member.name.text);
      continue;
    }
    if (!ts.isPropertySignature(member) || !isIdent(member.name)) continue;
    const name = member.name.text;
    if (hasCallSignature(member.type)) {
      pushPath(out, prefix, name);
      continue;
    }
    const literal = typeLiteral(member.type);
    if (literal) walkTypeMembers(literal.members, prefix ? `${prefix}.${name}` : name, out);
  }
}

function pushPath(out: string[], prefix: string, leaf: string): void {
  if (!leaf || leaf.startsWith("_") || SKIP_METHODS.has(leaf)) return;
  out.push(prefix ? `${prefix}.${leaf}` : leaf);
}

export function declarationPathsFromText(text: string, fileName = "types.d.ts"): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const fileNs = fileNamespace(fileName);
  const useFileNs = !/methods\.d\.ts$|method-types\.d\.ts$/i.test(fileName.replace(/\\/g, "/"));
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name) {
      const classNs = useFileNs && fileNs ? fileNs : classNamespace(node.name.text);
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member) && isIdent(member.name)) {
          pushPath(out, classNs, member.name.text);
        } else if (ts.isPropertyDeclaration(member) && isIdent(member.name)) {
          const literal = typeLiteral(member.type);
          if (hasCallSignature(member.type)) pushPath(out, classNs, member.name.text);
          else if (literal) walkTypeMembers(literal.members, `${classNs}.${member.name.text}`, out);
        }
      }
    } else if (ts.isInterfaceDeclaration(node) || (ts.isTypeAliasDeclaration(node) && node.type && ts.isTypeLiteralNode(node.type))) {
      const members = ts.isInterfaceDeclaration(node) ? node.members : (node as ts.TypeAliasDeclaration).type && ts.isTypeLiteralNode((node as ts.TypeAliasDeclaration).type)
        ? ((node as ts.TypeAliasDeclaration).type as ts.TypeLiteralNode).members
        : [];
      const typeName = node.name.text;
      const skipFile = /Methods|RestEndpoint/i.test(typeName) || !useFileNs;
      walkTypeMembers(members, skipFile ? "" : fileNs, out);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const aliases = out
    .filter((path) => path.startsWith("methods."))
    .map((path) => path.slice("methods.".length));
  return [...new Set([...out, ...aliases])];
}

function shouldSkipDir(name: string, hasEsm: boolean): boolean {
  if (SKIP_DIRS.has(name)) return true;
  if (name === "cjs" && hasEsm) return true;
  return false;
}

function collectDts(root: string, hasEsm: boolean, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || out.length > 800) return out;
  let entries: string[] = [];
  try {
    entries = readdirSync(root);
  } catch {
    return out;
  }
  const esmHere = entries.includes("esm");
  for (const name of entries) {
    if (shouldSkipDir(name, hasEsm || esmHere)) continue;
    const path = join(root, name);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      continue;
    }
    if (stat.isDirectory()) collectDts(path, hasEsm || esmHere, out, depth + 1);
    else if (name.endsWith(".d.ts") && !name.endsWith(".d.ts.map")) out.push(path);
  }
  return out;
}

function importedPackages(pkgDir: string): string[] {
  const names = new Set<string>();
  const dts = collectDts(pkgDir, existsSync(join(pkgDir, "esm"))).slice(0, 20);
  for (const file of dts) {
    const text = readFileSync(file, "utf8").slice(0, 20_000);
    for (const match of text.matchAll(/from\s+["'](@?[^"']+)["']/g)) {
      const spec = match[1] ?? "";
      if (spec.startsWith(".") || spec.startsWith("node:")) continue;
      names.add(spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  return [...names];
}

export function declarationPathsFromPackage(pkgDir: string, extraRoots: string[] = []): string[] {
  const roots = [pkgDir, ...extraRoots].filter((dir) => existsSync(dir));
  const paths: string[] = [];
  for (const root of roots) {
    const files = collectDts(root, existsSync(join(root, "esm")));
    for (const file of files) {
      if (file.includes(`${root}/node_modules/`)) continue;
      const rel = relative(root, file);
      if (/\/response\//i.test(rel) || /error/i.test(rel.split("/").pop() ?? "")) continue;
      try {
        paths.push(...declarationPathsFromText(readFileSync(file, "utf8"), rel));
      } catch {
        continue;
      }
    }
  }
  return [...new Set(paths)];
}

export function declarationPathsForPackage(pkgDir: string, sandbox?: string): string[] {
  const extras: string[] = [];
  if (sandbox) {
    for (const name of importedPackages(pkgDir)) {
      extras.push(join(sandbox, "node_modules", ...name.split("/")));
    }
  }
  return declarationPathsFromPackage(pkgDir, extras);
}
