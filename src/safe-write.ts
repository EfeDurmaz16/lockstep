import {
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

let tempSequence = 0;

function contained(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function checkedTarget(root: string, rel: string): { root: string; target: string } {
  if (!rel || isAbsolute(rel) || rel.includes("\\") || rel.split("/").includes("..")) {
    throw new Error(`unsafe generated path ${JSON.stringify(rel)}`);
  }
  const resolvedRoot = resolve(root);
  const target = resolve(resolvedRoot, rel);
  if (!contained(resolvedRoot, target)) throw new Error(`generated path escapes root: ${rel}`);
  return { root: resolvedRoot, target };
}

function requireDirectory(path: string, label: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error(`${label} must not be a symlink`);
  if (!stat.isDirectory()) throw new Error(`${label} must be a directory`);
}

/** Create and validate a directory below a caller-owned root without following
 * symlinks in any generated path component. */
export function ensureSafeDirectory(root: string, rel = "."): string {
  const resolvedRoot = resolve(root);
  if (!existsSync(resolvedRoot)) mkdirSync(resolvedRoot, { recursive: true });
  requireDirectory(resolvedRoot, "generated root");
  const rootReal = realpathSync(resolvedRoot);
  if (rel === ".") return resolvedRoot;
  const { target } = checkedTarget(resolvedRoot, rel);
  const tail = relative(resolvedRoot, target).split(sep).filter(Boolean);
  let current = resolvedRoot;
  for (const segment of tail) {
    current = join(current, segment);
    try {
      requireDirectory(current, `generated directory ${relative(resolvedRoot, current)}`);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? (error as NodeJS.ErrnoException).code : undefined;
      if (code !== "ENOENT") throw error;
      try {
        mkdirSync(current);
      } catch (mkdirError) {
        const mkdirCode = mkdirError && typeof mkdirError === "object" && "code" in mkdirError
          ? (mkdirError as NodeJS.ErrnoException).code
          : undefined;
        if (mkdirCode !== "EEXIST") throw mkdirError;
      }
      requireDirectory(current, `generated directory ${relative(resolvedRoot, current)}`);
    }
    const currentReal = realpathSync(current);
    if (!contained(rootReal, currentReal)) throw new Error(`generated directory escapes root: ${relative(resolvedRoot, current)}`);
  }
  return target;
}

function requireRegularFile(path: string, label: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error(`${label} must not be a symlink`);
  if (!stat.isFile()) throw new Error(`${label} must be a regular file`);
}

function createCompleteTemp(parent: string, target: string, contents: string | Buffer): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const suffix = `${process.pid}-${tempSequence += 1}`;
    const temp = join(parent, `.${basename(target)}.lockstep-${suffix}.tmp`);
    let fd: number | undefined;
    try {
      fd = openSync(temp, "wx", 0o666);
      writeFileSync(fd, contents);
      closeSync(fd);
      fd = undefined;
      return temp;
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      const code = error && typeof error === "object" && "code" in error ? (error as NodeJS.ErrnoException).code : undefined;
      if (code !== "EEXIST") {
        if (existsSync(temp)) unlinkSync(temp);
        throw error;
      }
    }
  }
  throw new Error(`could not reserve an atomic temporary file for ${basename(target)}`);
}

/** Atomically replace a generated regular file. Existing symlinks and special
 * files are rejected before any bytes are written. */
export function atomicWriteGenerated(root: string, rel: string, contents: string | Buffer): void {
  const { root: resolvedRoot, target } = checkedTarget(root, rel);
  ensureSafeDirectory(resolvedRoot, relative(resolvedRoot, dirname(target)) || ".");
  if (existsSync(target)) requireRegularFile(target, `generated file ${rel}`);
  const temp = createCompleteTemp(dirname(target), target, contents);
  try {
    ensureSafeDirectory(resolvedRoot, relative(resolvedRoot, dirname(target)) || ".");
    renameSync(temp, target);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

/** Materialize a complete file exactly once. An equal existing regular file is
 * accepted; changed files, symlinks, directories, and devices fail closed. */
export function writeImmutableGenerated(root: string, rel: string, contents: Buffer | string, changedMessage: string): void {
  const { root: resolvedRoot, target } = checkedTarget(root, rel);
  ensureSafeDirectory(resolvedRoot, relative(resolvedRoot, dirname(target)) || ".");
  if (existsSync(target)) {
    requireRegularFile(target, `proved artifact ${rel}`);
    const existing = readFileSync(target);
    const expected = typeof contents === "string" ? Buffer.from(contents) : contents;
    if (!existing.equals(expected)) throw new Error(changedMessage);
    return;
  }
  const temp = createCompleteTemp(dirname(target), target, contents);
  try {
    ensureSafeDirectory(resolvedRoot, relative(resolvedRoot, dirname(target)) || ".");
    linkSync(temp, target);
  } catch (error) {
    if (existsSync(target)) {
      requireRegularFile(target, `proved artifact ${rel}`);
      const existing = readFileSync(target);
      const expected = typeof contents === "string" ? Buffer.from(contents) : contents;
      if (existing.equals(expected)) return;
    }
    throw error;
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

export function readRegularFile(path: string, label: string): Buffer {
  requireRegularFile(path, label);
  return readFileSync(path);
}

/** Read a regular file below a caller-owned root without following symlinks in
 * any path component. */
export function readRegularFileWithin(root: string, rel: string, label: string): Buffer {
  const { root: resolvedRoot, target } = checkedTarget(root, rel);
  requireDirectory(resolvedRoot, `${label} root`);
  const rootReal = realpathSync(resolvedRoot);
  const parentRel = relative(resolvedRoot, dirname(target));
  let current = resolvedRoot;
  for (const segment of parentRel.split(sep).filter(Boolean)) {
    current = join(current, segment);
    requireDirectory(current, `${label} directory ${relative(resolvedRoot, current)}`);
    if (!contained(rootReal, realpathSync(current))) throw new Error(`${label} path escapes root`);
  }
  requireRegularFile(target, label);
  if (!contained(rootReal, realpathSync(target))) throw new Error(`${label} path escapes root`);
  return readFileSync(target);
}
