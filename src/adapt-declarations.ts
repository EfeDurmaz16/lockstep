import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type ts from "typescript";
import { typescript } from "./typescript-lazy.js";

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

// Plumbing the root client exposes next to its resources. Only skipped at the
// root: `get` on a sub-resource is a real operation, `client.get(path)` is not.
const ROOT_PLUMBING = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
  "trace",
  "fetch",
  "buildurl",
  "buildrequest",
  "withoptions",
  "withrawresponse",
  "getapilist",
  "requestapilist",
  "passthrough",
  "credentials",
  "logger",
  "log",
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
  return Boolean(name && typescript().isIdentifier(name));
}

function typeRefName(node: ts.TypeNode | undefined): string {
  if (!node) return "";
  if (typescript().isTypeReferenceNode(node) && typescript().isIdentifier(node.typeName)) return node.typeName.text;
  if (typescript().isTypeReferenceNode(node) && typescript().isQualifiedName(node.typeName)) return node.typeName.right.text;
  return "";
}

function hasCallSignature(node: ts.TypeNode | undefined): boolean {
  if (!node) return false;
  if (typescript().isFunctionTypeNode(node) || typescript().isConstructorTypeNode(node)) return true;
  if (typescript().isTypeLiteralNode(node)) return node.members.some((member) => typescript().isCallSignatureDeclaration(member));
  if (typescript().isParenthesizedTypeNode(node)) return hasCallSignature(node.type);
  if (typescript().isUnionTypeNode(node) || typescript().isIntersectionTypeNode(node)) {
    return node.types.some((item) => hasCallSignature(item));
  }
  return /Method|Callback|Handler|Endpoint/i.test(typeRefName(node));
}

function typeLiteral(node: ts.TypeNode | undefined): ts.TypeLiteralNode | undefined {
  if (!node) return undefined;
  if (typescript().isTypeLiteralNode(node)) return node;
  if (typescript().isParenthesizedTypeNode(node)) return typeLiteral(node.type);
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
    if (typescript().isMethodSignature(member) && isIdent(member.name)) {
      pushPath(out, prefix, member.name.text);
      continue;
    }
    if (!typescript().isPropertySignature(member) || !isIdent(member.name)) continue;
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
  const source = typescript().createSourceFile(fileName, text, typescript().ScriptTarget.Latest, true, typescript().ScriptKind.TS);
  const fileNs = fileNamespace(fileName);
  const useFileNs = !/methods\.d\.ts$|method-types\.d\.ts$/i.test(fileName.replace(/\\/g, "/"));
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (typescript().isClassDeclaration(node) && node.name) {
      const classNs = useFileNs && fileNs ? fileNs : classNamespace(node.name.text);
      for (const member of node.members) {
        if (typescript().isMethodDeclaration(member) && isIdent(member.name)) {
          pushPath(out, classNs, member.name.text);
        } else if (typescript().isPropertyDeclaration(member) && isIdent(member.name)) {
          const literal = typeLiteral(member.type);
          if (hasCallSignature(member.type)) pushPath(out, classNs, member.name.text);
          else if (literal) walkTypeMembers(literal.members, `${classNs}.${member.name.text}`, out);
        }
      }
    } else if (typescript().isInterfaceDeclaration(node) || (typescript().isTypeAliasDeclaration(node) && node.type && typescript().isTypeLiteralNode(node.type))) {
      const members = typescript().isInterfaceDeclaration(node) ? node.members : (node as ts.TypeAliasDeclaration).type && typescript().isTypeLiteralNode((node as ts.TypeAliasDeclaration).type)
        ? ((node as ts.TypeAliasDeclaration).type as ts.TypeLiteralNode).members
        : [];
      const typeName = node.name.text;
      const skipFile = /Methods|RestEndpoint/i.test(typeName) || !useFileNs;
      walkTypeMembers(members, skipFile ? "" : fileNs, out);
    }
    typescript().forEachChild(node, visit);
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

function manifestTypeCandidates(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.endsWith(".d.ts") || value.endsWith(".d.mts") || value.endsWith(".d.cts")) out.push(value);
    return;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return;
  const record = value as Record<string, unknown>;
  for (const key of ["types", "typings", "require", "import", "node", "default"]) {
    if (key in record) manifestTypeCandidates(record[key], out);
  }
}

/** The declaration file a consumer's compiler would load for `import pkg from "pkg"`. */
export function packageTypesEntry(pkgDir: string): string | undefined {
  const candidates: string[] = [];
  try {
    const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as Record<string, unknown>;
    const exportsField = manifest.exports;
    if (exportsField && typeof exportsField === "object" && !Array.isArray(exportsField)) {
      const root = (exportsField as Record<string, unknown>)["."] ?? exportsField;
      manifestTypeCandidates(root, candidates);
    }
    manifestTypeCandidates(manifest.types, candidates);
    manifestTypeCandidates(manifest.typings, candidates);
  } catch {
    /* no manifest: fall through to the conventional entries */
  }
  candidates.push("index.d.ts", "dist/index.d.ts", "dist/cjs/index.d.ts", "dist/esm/index.d.ts");
  for (const candidate of candidates) {
    const path = resolve(pkgDir, candidate);
    if (existsSync(path)) return path;
  }
  return undefined;
}

/** Built per call: reading the compiler's enums when this file loads would load the compiler for every command. */
function entryCompilerOptions(): ts.CompilerOptions {
  return {
    noEmit: true,
    skipLibCheck: true,
    skipDefaultLibCheck: true,
    target: typescript().ScriptTarget.ESNext,
    moduleResolution: typescript().ModuleResolutionKind.Bundler,
    module: typescript().ModuleKind.ESNext,
    types: [],
  };
}

interface RootSurface {
  name: string;
  aliased: boolean;
  paths: string[];
}

/**
 * Reads the client surface out of a package's shipped declarations. Nothing is
 * imported and no constructor runs: prototype getters that lazily build a
 * sub-client are just typed members here, which an instantiated object hides.
 */
export function declarationPathsFromEntry(entry: string): string[] {
  const program = typescript().createProgram([entry], entryCompilerOptions());
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  const moduleSymbol = source ? checker.getSymbolAtLocation(source) : undefined;
  if (!moduleSymbol) return [];

  const shipped = (symbol: ts.Symbol): boolean =>
    (symbol.declarations ?? []).some((decl) => !program.isSourceFileDefaultLibrary(decl.getSourceFile()));

  const instanceTypeOf = (symbol: ts.Symbol): ts.Type | undefined => {
    if (symbol.flags & typescript().SymbolFlags.Class) return checker.getDeclaredTypeOfSymbol(symbol);
    // `export = StripeConstructor` and other `new (): Client` factory shapes.
    const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (!decl) return undefined;
    const ctors = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(symbol, decl), typescript().SignatureKind.Construct);
    return ctors[0]?.getReturnType();
  };

  const roots = new Map<ts.Symbol, RootSurface>();
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const symbol = exported.flags & typescript().SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    if (roots.has(symbol) || !shipped(symbol)) continue;
    const instance = instanceTypeOf(symbol);
    if (!instance) continue;
    const exportName = exported.getName();
    const paths: string[] = [];
    const onPath = new Set<ts.Symbol>();
    const walk = (type: ts.Type, prefix: string, depth: number): void => {
      // No depth cap: onPath breaks cycles so the walk always terminates, and a silent
      // depth limit is exactly the kind of quiet truncation that drops real operations.
      // The path budget is the only backstop, and it bounds output, not depth.
      if (paths.length > 4000) return;
      for (const prop of checker.getPropertiesOfType(type)) {
        const name = prop.getName();
        if (name.startsWith("_") || SKIP_METHODS.has(name)) continue;
        if (depth === 0 && ROOT_PLUMBING.has(name.toLowerCase())) continue;
        const decl = prop.valueDeclaration ?? prop.declarations?.[0];
        if (!decl) continue;
        if (typescript().getCombinedModifierFlags(decl) & (typescript().ModifierFlags.Private | typescript().ModifierFlags.Protected)) continue;
        if (program.isSourceFileDefaultLibrary(decl.getSourceFile())) continue;
        const propType = checker.getTypeOfSymbolAtLocation(prop, decl);
        const next = prefix ? `${prefix}.${name}` : name;
        if (checker.getSignaturesOfType(propType, typescript().SignatureKind.Call).length > 0) {
          paths.push(next);
          continue;
        }
        // Descend only into types the package itself declares. A `number` or a
        // `Headers` resolves into the default library, and walking one invents
        // methods the API never had.
        const propSymbol = propType.getSymbol();
        // Track the descent path, not a global set: a shared sub-client type under two
        // properties must be walked under both, while a real cycle is still cut.
        if (!propSymbol || onPath.has(propSymbol) || !shipped(propSymbol)) continue;
        onPath.add(propSymbol);
        walk(propType, next, depth + 1);
        onPath.delete(propSymbol);
      }
    };
    walk(instance, "", 0);
    roots.set(symbol, { name: exportName, aliased: exportName === "default" || exportName === "export=", paths });
  }

  const ranked = [...roots.values()].sort(
    (a, b) => b.paths.length - a.paths.length || Number(b.aliased) - Number(a.aliased) || a.name.localeCompare(b.name),
  );
  return ranked[0]?.paths ?? [];
}

export function declarationPathsForPackage(pkgDir: string, sandbox?: string): string[] {
  const entry = packageTypesEntry(pkgDir);
  if (entry) {
    const fromEntry = declarationPathsFromEntry(entry);
    if (fromEntry.length > 0) return fromEntry;
  }
  const extras: string[] = [];
  if (sandbox) {
    for (const name of importedPackages(pkgDir)) {
      extras.push(join(sandbox, "node_modules", ...name.split("/")));
    }
  }
  return declarationPathsFromPackage(pkgDir, extras);
}

/** True when the package ships any .d.ts, so a failure is a read problem and not an absence. */
export function hasDeclarations(pkgDir: string): boolean {
  if (packageTypesEntry(pkgDir)) return true;
  return collectDts(pkgDir, existsSync(join(pkgDir, "esm"))).length > 0;
}
