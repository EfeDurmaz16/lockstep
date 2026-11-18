// Helpers shared by the docs criteria: shipped-file reading, a strict tsc runner over a consumer
// snippet, fenced-code extraction from markdown, and small readers over a kit's user docs. Nothing
// here names an operation; callers pass role bindings and the manifest.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { WorkerTarget } from "../../../src/wirekit/index.js";
import { globMatch } from "../../core/mutation.js";
import { listFiles, repoRoot } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { Subject } from "../../core/types.js";

export interface Pkg {
  dir: string;
  json: Record<string, unknown>;
  path: string;
}

/** The nearest package.json at or above a file. */
export function packageOf(file: string): Pkg | undefined {
  let dir = dirname(file);
  for (let depth = 0; depth < 8; depth += 1) {
    const path = join(dir, "package.json");
    if (existsSync(path)) return { dir, path, json: JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> };
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

/** The TS SDK package entry (absolute), its client export and package dir. */
export function tsPackage(subject: Subject): { entry: string; clientExport: string; dir: string } | undefined {
  const pkg = subject.manifest?.packages.ts;
  const hint = subject.hosts?.ts;
  const entry = hint?.entry ?? (pkg ? join(subject.root, pkg.entry) : undefined);
  const clientExport = hint?.client?.export ?? pkg?.clientExport;
  if (!entry || !clientExport) return undefined;
  return { entry, clientExport, dir: dirname(entry) };
}

/** The declaration files (.d.ts, .d.mts, .d.cts) of a package. */
export function declarationFiles(dir: string): string[] {
  return listFiles(dir)
    .filter((file) => /\.d\.(m|c)?ts$/.test(file))
    .map((file) => join(dir, file));
}

/** Files npm would ship: package.json#files (dirs or globs) plus README; every file when files is absent. */
export function shippedFiles(pkg: Pkg): string[] {
  const files = (pkg.json.files as string[] | undefined) ?? undefined;
  const all = listFiles(pkg.dir);
  if (!files?.length) return all;
  return all.filter((file) => /^readme(\.md)?$/i.test(file) || file === "package.json" || files.some((entry) => file === entry || file.startsWith(`${entry.replace(/\/$/, "")}/`) || globMatch(entry, file)));
}

export interface Fence {
  lang: string;
  code: string;
  /** The HTML comment tag just above the fence, if any (<!-- setup -->). */
  tag?: string;
  line: number;
}

/** Fenced code blocks in a markdown file, with the language and any preceding snippet tag. */
export function fences(markdown: string): Fence[] {
  const lines = markdown.split("\n");
  const out: Fence[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const open = /^```(\w[\w-]*)/.exec(lines[index]!);
    if (!open) continue;
    const body: string[] = [];
    let end = index + 1;
    while (end < lines.length && !/^```\s*$/.test(lines[end]!)) {
      body.push(lines[end]!);
      end += 1;
    }
    const tagLine = lines.slice(Math.max(0, index - 2), index).reverse().find((line) => /<!--\s*[\w-]+\s*-->/.test(line));
    const tag = tagLine ? /<!--\s*([\w-]+)\s*-->/.exec(tagLine)?.[1] : undefined;
    out.push({ lang: open[1]!.toLowerCase(), code: body.join("\n"), ...(tag ? { tag } : {}), line: index + 1 });
    index = end;
  }
  return out;
}

const TSC = join(repoRoot(), "node_modules", "typescript", "bin", "tsc");

/** Strict tsc over consumer files that import the shipped SDK. Returns the diagnostics (empty when clean). */
export async function tscCheck(scratch: string, pkgDir: string, files: Record<string, string>): Promise<{ ok: boolean; output: string }> {
  const dir = join(scratch, `tsc-${Math.random().toString(16).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const tsconfig = {
    compilerOptions: {
      strict: true,
      noEmit: true,
      module: "nodenext",
      moduleResolution: "nodenext",
      target: "es2022",
      lib: ["es2023", "dom"],
      skipLibCheck: true,
      types: ["node"],
      typeRoots: [join(repoRoot(), "node_modules", "@types"), join(pkgDir, "node_modules", "@types")],
    },
    include: Object.keys(files),
  };
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
  const result = await runProcess(process.execPath, [TSC, "-p", join(dir, "tsconfig.json")], { cwd: dir, timeoutMs: 120_000 });
  return { ok: result.exit === 0, output: `${result.stdout}\n${result.stderr}`.trim() };
}

/** A consumer import line for the TS SDK: `import { Client } from "<pkg or path>";`. */
export function importLine(subject: Subject): string | undefined {
  const pkg = tsPackage(subject);
  if (!pkg) return undefined;
  const name = subject.manifest?.packages.ts?.name;
  const from = name ?? pkg.entry;
  return `import { ${pkg.clientExport} } from ${JSON.stringify(from)};`;
}

export const SURFACE_LABEL: Record<WorkerTarget, string> = {
  ts: "TypeScript",
  python: "Python",
  "python-async": "Python async",
  go: "Go",
  cli: "CLI",
  mcp: "MCP",
};
