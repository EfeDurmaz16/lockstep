/**
 * A unified diff writer with no dependency, for the docs-check --write dry-run patch file
 * (moved from src/github/patch.ts, which PR 8 deleted with the old sync).
 * `git apply` accepts its output. Line matching is a plain LCS, bounded so two
 * very large files fall back to a whole-file replacement instead of using
 * quadratic memory.
 */

export interface PatchFile {
  path: string;
  before?: string;
  after?: string;
}

type Op = { kind: " " | "-" | "+"; line: string };

const LCS_CELL_LIMIT = 4_000_000;

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function diffLines(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const head: Op[] = a.slice(0, start).map((line) => ({ kind: " ", line }));
  const tail: Op[] = a.slice(endA).map((line) => ({ kind: " ", line }));
  const left = a.slice(start, endA);
  const right = b.slice(start, endB);
  const middle: Op[] = [];
  if (left.length * right.length > LCS_CELL_LIMIT) {
    for (const line of left) middle.push({ kind: "-", line });
    for (const line of right) middle.push({ kind: "+", line });
    return [...head, ...middle, ...tail];
  }
  const width = right.length + 1;
  const table = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i * width + j] = left[i] === right[j]
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      middle.push({ kind: " ", line: left[i] ?? "" });
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      middle.push({ kind: "-", line: left[i] ?? "" });
      i += 1;
    } else {
      middle.push({ kind: "+", line: right[j] ?? "" });
      j += 1;
    }
  }
  for (; i < left.length; i += 1) middle.push({ kind: "-", line: left[i] ?? "" });
  for (; j < right.length; j += 1) middle.push({ kind: "+", line: right[j] ?? "" });
  return [...head, ...middle, ...tail];
}

function hunks(ops: Op[], context = 3): string[] {
  const out: string[] = [];
  const changed = ops.map((op, index) => (op.kind === " " ? -1 : index)).filter((index) => index >= 0);
  if (!changed.length) return out;
  let group: number[] = [];
  const groups: number[][] = [];
  for (const index of changed) {
    const last = group[group.length - 1];
    if (last !== undefined && index - last > context * 2) {
      groups.push(group);
      group = [];
    }
    group.push(index);
  }
  groups.push(group);
  // Line numbers before each op, for both sides.
  const oldAt: number[] = [];
  const newAt: number[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (const op of ops) {
    oldAt.push(oldLine);
    newAt.push(newLine);
    if (op.kind !== "+") oldLine += 1;
    if (op.kind !== "-") newLine += 1;
  }
  for (const rows of groups) {
    const from = Math.max(0, (rows[0] ?? 0) - context);
    const to = Math.min(ops.length, (rows[rows.length - 1] ?? 0) + context + 1);
    const slice = ops.slice(from, to);
    const oldCount = slice.filter((op) => op.kind !== "+").length;
    const newCount = slice.filter((op) => op.kind !== "-").length;
    const oldStart = oldCount ? oldAt[from] ?? 1 : (oldAt[from] ?? 1) - 1;
    const newStart = newCount ? newAt[from] ?? 1 : (newAt[from] ?? 1) - 1;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) out.push(`${op.kind}${op.line}`);
  }
  return out;
}

function noNewlineFix(lines: string[], text: string | undefined, kinds: string): string[] {
  // git marks a final line without a newline; generated files always end with one, so only flag the odd case.
  if (text === undefined || text === "" || text.endsWith("\n")) return lines;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (kinds.includes((lines[i] ?? "")[0] ?? "")) {
      lines.splice(i + 1, 0, "\\ No newline at end of file");
      break;
    }
  }
  return lines;
}

/** One file's section of a git-style unified diff. Empty string when nothing changed. */
export function filePatch(file: PatchFile): string {
  if (file.before === file.after) return "";
  const ops = diffLines(splitLines(file.before ?? ""), splitLines(file.after ?? ""));
  let body = hunks(ops);
  body = noNewlineFix(body, file.before, " -");
  body = noNewlineFix(body, file.after, " +");
  const header = [`diff --git a/${file.path} b/${file.path}`];
  if (file.before === undefined) header.push("new file mode 100644");
  if (file.after === undefined) header.push("deleted file mode 100644");
  header.push(`--- ${file.before === undefined ? "/dev/null" : `a/${file.path}`}`);
  header.push(`+++ ${file.after === undefined ? "/dev/null" : `b/${file.path}`}`);
  return `${[...header, ...body].join("\n")}\n`;
}

export function unifiedPatch(files: readonly PatchFile[]): string {
  return files.map(filePatch).join("");
}
