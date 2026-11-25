import { collectGrowth } from "./memory.js";
import { typescript } from "./typescript-lazy.js";

/**
 * The TypeScript SDK as a tree of modules, one per resource plus a small core.
 *
 * The emitter writes the SDK once, with a marker line wherever one module ends and
 * the next begins. `sdk.ts` is that text with the markers removed. This file turns
 * the same text into the module tree, so the two forms cannot drift: there is one
 * emitter and two layouts of its output.
 *
 * A module imports exactly the top-level names it uses from other modules. Nothing
 * here knows what an operation or a resource is.
 */

/** One emitted module. `path` is relative to the SDK root, such as `resources/orders.ts`. */
export interface TsSdkModule {
  path: string;
  source: string;
}

/** A top-level declaration found in a module. */
interface Declared {
  name: string;
  /** `type` and `interface` are erased at runtime, so they are imported with `import type`. */
  kind: "type" | "class" | "value";
  /** Whether the single-file form exported it. Only these reach the package index. */
  exported: boolean;
}

const DECLARATION = /^(export\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(class|interface|type|const|let|function\*?|enum)\s+([A-Za-z_$][\w$]*)/;

/** Split marked emitter output into raw sections, in order. Text before the first marker is refused. */
export function splitMarkedTsSdk(marked: string, mark: string): TsSdkModule[] {
  const modules = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of marked.split("\n")) {
    if (line.startsWith(mark)) {
      const path = line.slice(mark.length).trim();
      if (!/^[a-z0-9][a-z0-9/-]*\.ts$/.test(path)) throw new Error(`invalid SDK module path ${JSON.stringify(path)}`);
      current = modules.get(path) ?? [];
      modules.set(path, current);
      continue;
    }
    if (!current) {
      if (line.trim() === "") continue;
      throw new Error("SDK source began before any module marker");
    }
    current.push(line);
  }
  return [...modules.entries()].map(([path, lines]) => ({ path, source: `${lines.join("\n").replace(/\s+$/, "")}\n` }));
}

function declarationsOf(source: string): Declared[] {
  const found = new Map<string, Declared>();
  for (const line of source.split("\n")) {
    const hit = DECLARATION.exec(line);
    if (!hit) continue;
    const name = hit[3]!;
    const kind: Declared["kind"] = hit[2] === "type" || hit[2] === "interface" ? "type" : hit[2] === "class" ? "class" : "value";
    const before = found.get(name);
    // An interface merged with a class of the same name is still a runtime value.
    found.set(name, {
      name,
      kind: before && before.kind !== "type" ? before.kind : kind,
      exported: Boolean(hit[1]) || Boolean(before?.exported),
    });
  }
  return [...found.values()];
}

/** Identifiers a module mentions outside comments. A name in a comment must not become an import. */
function identifiersOf(source: string): Set<string> {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n")
    // A name inside a quoted string is data, such as a security scheme called ApiKeyAuth.
    // Template literals are kept: their expressions are code.
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
  return new Set(code.match(/[A-Za-z_$][\w$]*/g) ?? []);
}

function relativeImport(from: string, to: string): string {
  const fromDir = from.split("/").slice(0, -1);
  const toParts = to.split("/");
  let shared = 0;
  while (shared < fromDir.length && shared < toParts.length - 1 && fromDir[shared] === toParts[shared]) shared += 1;
  const up = fromDir.length - shared;
  const rest = toParts.slice(shared).join("/");
  return `${up === 0 ? "./" : "../".repeat(up)}${rest}`;
}

/**
 * Wire the raw sections into importable modules and add the index.
 *
 * Every top-level declaration becomes an export, because another module may need it.
 * The index re-exports only what the single-file form exported, so the public
 * surface of `index.ts` equals the public surface of `sdk.ts`.
 */
export function linkTsSdkModules(sections: TsSdkModule[]): TsSdkModule[] {
  const declared = new Map<string, Declared[]>();
  const owner = new Map<string, { path: string; decl: Declared }>();
  for (const section of sections) {
    const rows = declarationsOf(section.source);
    declared.set(section.path, rows);
    for (const decl of rows) {
      const taken = owner.get(decl.name);
      if (taken && taken.path !== section.path) {
        throw new Error(`SDK modules ${taken.path} and ${section.path} both declare ${decl.name}`);
      }
      owner.set(decl.name, { path: section.path, decl });
    }
  }
  const linked = sections.map((section) => {
    const mine = new Set((declared.get(section.path) ?? []).map((decl) => decl.name));
    const used = identifiersOf(section.source);
    const imports = new Map<string, string[]>();
    for (const name of [...used].sort()) {
      const from = owner.get(name);
      if (!from || mine.has(name)) continue;
      // A class is always imported as a value: guessing that it is only named as a type
      // would break at runtime the day a module constructs it.
      const typeOnly = from.decl.kind === "type";
      const list = imports.get(from.path) ?? [];
      list.push(typeOnly ? `type ${name}` : name);
      imports.set(from.path, list);
    }
    const header = [...imports.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, names]) => `import { ${names.join(", ")} } from ${JSON.stringify(relativeImport(section.path, path))};`);
    const body = section.source
      .split("\n")
      .map((line) => {
        const hit = DECLARATION.exec(line);
        return hit && !hit[1] ? `export ${line}` : line;
      })
      .join("\n");
    return { path: section.path, source: `${header.length ? `${header.join("\n")}\n\n` : ""}${body}` };
  });
  const indexOf = (indexPath: string, members: TsSdkModule[]): TsSdkModule => ({
    path: indexPath,
    source: `${members
      .map((section) => {
        const names = (declared.get(section.path) ?? [])
          .filter((decl) => decl.exported)
          .map((decl) => (decl.kind === "type" ? `type ${decl.name}` : decl.name));
        return names.length ? `export { ${names.join(", ")} } from ${JSON.stringify(relativeImport(indexPath, section.path))};` : "";
      })
      .filter(Boolean)
      .join("\n")}\n`,
  });
  // The core's own index: a caller who takes one resource gets the client core, the
  // error classes and the option types from one subpath, without the resources.
  const core = sections.filter((section) => section.path.startsWith("core/") && section.path !== "core/index.ts");
  return [
    ...linked,
    ...(core.length ? [indexOf("core/index.ts", core)] : []),
    indexOf("index.ts", sections),
  ];
}

/** The module tree for a kit, keyed by kit-relative path under `sdk/`. */
export function tsSdkModuleFiles(marked: string, mark: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const module of linkTsSdkModules(splitMarkedTsSdk(marked, mark))) files[`sdk/${module.path}`] = module.source;
  return files;
}

function rewriteImportExtensions(source: string, extension: string): string {
  return source.replace(/(from\s+")(\.{1,2}\/[^"]+)\.ts(")/g, `$1$2${extension}$3`);
}

/**
 * Compile the module tree to ESM, one output file per module, so a bundler can drop
 * every resource the application never imports. Declarations sit next to each file.
 */
export function compileTsSdkModules(files: Record<string, string>): Record<string, string> {
  const emitted: Record<string, string> = {};
  for (const [path, source] of Object.entries(files)) {
    if (!path.startsWith("sdk/") || !path.endsWith(".ts")) continue;
    const base = `dist/${path.slice(0, -3)}`;
    const text = rewriteImportExtensions(source, ".mjs");
    // Each pass parses the module again and leaves the tree behind (src/memory.ts).
    collectGrowth();
    emitted[`${base}.mjs`] = typescript().transpileModule(text, {
      compilerOptions: { module: typescript().ModuleKind.ESNext, target: typescript().ScriptTarget.ES2022, verbatimModuleSyntax: true },
      fileName: `${path.slice(0, -3)}.mts`,
      reportDiagnostics: false,
    }).outputText;
    collectGrowth();
    const declaration = typescript().transpileDeclaration(text, {
      compilerOptions: { target: typescript().ScriptTarget.ES2022 },
      fileName: `${path.slice(0, -3)}.mts`,
      reportDiagnostics: false,
    }).outputText;
    // transpileDeclaration cannot infer: a declaration without an annotation becomes any,
    // and a strict consumer would never see the hole. Fail generation instead.
    const degraded = declaration
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
      .split("\n")
      .filter((line) => !/^\s*\/\//.test(line) && /(?:[:<|(,]\s*)any\b/.test(line));
    if (degraded.length) {
      throw new Error(`SDK module ${path} declares any (annotate it): ${degraded.map((line) => line.trim()).join("; ")}`);
    }
    emitted[`${base}.d.mts`] = declaration;
  }
  return emitted;
}
