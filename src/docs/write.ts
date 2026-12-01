// docs-check --write (design PR 9 sections 3.8 and 9 X9): edits in place, or a patch file, for local docs
// sources only, for findings blamed on docs only, and only when the replacement lands on one place. Opening
// a pull request is the sync flow's job, not this file's.
import type { Finding } from "../findings/types.js";
import { unifiedPatch } from "../github/patch.js";
import { atomicWriteGenerated, readRegularFileWithin } from "../safe-write.js";
import type { DocBlock, DocsModel, PageRef } from "./types.js";

export interface DocsEdit {
  file: string;
  start: number;
  end: number;
  text: string;
  /** The finding's fingerprint. */
  finding: string;
  /** The text the edit replaces, as read when planned: applying checks it, so a file that moved is never edited blind. */
  before: string;
}

export type EditSkipReason = "not-local" | "blame-not-docs" | "ambiguous-fix" | "overlaps" | "generated-page";

export interface EditPlan {
  edits: DocsEdit[];
  skipped: Array<{ finding: string; reason: EditSkipReason }>;
}

function readText(root: string, file: string): string | undefined {
  try {
    return readRegularFileWithin(root, file, "docs source").toString("utf8");
  } catch {
    return undefined;
  }
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/** Where a block's code sits in its file: the one occurrence, or the one that starts on the anchor's fence line or the next. */
function blockOffset(text: string, block: DocBlock): number | undefined {
  if (!block.code) return undefined;
  const found: number[] = [];
  for (let at = text.indexOf(block.code); at >= 0; at = text.indexOf(block.code, at + 1)) found.push(at);
  if (found.length === 1) return found[0];
  const line = block.anchor.line;
  if (line === undefined) return undefined;
  const near = found.filter((at) => {
    const start = lineAt(text, at);
    return start === line || start === line + 1;
  });
  return near.length === 1 ? near[0] : undefined;
}

type Planned = { edit: DocsEdit } | { reason: EditSkipReason };

function planOne(finding: Finding, blocks: ReadonlyMap<string, DocBlock>, pages: ReadonlyMap<string, PageRef>, root: string): Planned {
  if (finding.blame !== "docs") return { reason: "blame-not-docs" };
  const fix = finding.fix?.edit;
  if (!fix || fix.start < 0 || fix.end < fix.start) return { reason: "ambiguous-fix" };
  const block = blocks.get(fix.file) ?? (finding.anchors ?? []).map((anchor) => blocks.get(anchor)).find((b): b is DocBlock => b !== undefined);
  const pageUrl = block?.anchor.page ?? fix.file;
  const page = pages.get(pageUrl);
  if (page?.kind === "reference-generated") return { reason: "generated-page" };
  const local = block ? block.anchor.rendition === "local-file" : page?.foundBy.includes("local") === true;
  if (!local) return { reason: "not-local" };
  const text = readText(root, pageUrl);
  if (text === undefined) return { reason: "not-local" };

  let start: number;
  let end: number;
  if (block && fix.file === block.id) {
    // Offsets inside the block's code, mapped to the file through the block's one place in it.
    if (fix.end > block.code.length) return { reason: "ambiguous-fix" };
    const base = blockOffset(text, block);
    if (base === undefined) return { reason: "ambiguous-fix" };
    start = base + fix.start;
    end = base + fix.end;
  } else if (fix.file === pageUrl) {
    start = fix.start;
    end = fix.end;
  } else {
    return { reason: "ambiguous-fix" };
  }
  if (end > text.length) return { reason: "ambiguous-fix" };
  return { edit: { file: pageUrl, start, end, text: fix.text, finding: finding.fingerprint, before: text.slice(start, end) } };
}

/** Only local sources. Only findings blamed on docs. Only a unique replacement. Offsets are file offsets, mapped from the block span. */
export function planEdits(findings: readonly Finding[], model: DocsModel, root: string): EditPlan {
  const blocks = new Map(model.blocks.map((block) => [block.id, block]));
  const pages = new Map(model.site.pages.map((page) => [page.url, page]));
  const plan: EditPlan = { edits: [], skipped: [] };
  for (const finding of findings) {
    const planned = planOne(finding, blocks, pages, root);
    if ("reason" in planned) {
      plan.skipped.push({ finding: finding.fingerprint, reason: planned.reason });
      continue;
    }
    const edit = planned.edit;
    // The first finding to claim a span keeps it; a later edit that touches it (or inserts at the same point) is skipped.
    const clash = plan.edits.some(
      (other) => other.file === edit.file && (other.start === edit.start || (edit.start < other.end && other.start < edit.end)),
    );
    if (clash) plan.skipped.push({ finding: finding.fingerprint, reason: "overlaps" });
    else plan.edits.push(edit);
  }
  return plan;
}

/** The file's text with its edits applied, or unchanged when they already are. Throws when the file is in neither state. */
function editedText(file: string, text: string, edits: readonly DocsEdit[]): { after: string; applied: boolean } {
  const ascending = [...edits].sort((a, b) => a.start - b.start);
  if (ascending.every((edit) => text.slice(edit.start, edit.end) === edit.before)) {
    let after = text;
    for (const edit of [...ascending].reverse()) after = after.slice(0, edit.start) + edit.text + after.slice(edit.end);
    return { after, applied: false };
  }
  let shift = 0;
  const done = ascending.every((edit) => {
    const at = edit.start + shift;
    shift += edit.text.length - (edit.end - edit.start);
    return text.slice(at, at + edit.text.length) === edit.text;
  });
  if (done) return { after: text, applied: true };
  throw new Error(`${file} changed since the edits were planned; plan them again`);
}

function byFile(plan: EditPlan): Map<string, DocsEdit[]> {
  const files = new Map<string, DocsEdit[]>();
  for (const edit of plan.edits) files.set(edit.file, [...(files.get(edit.file) ?? []), edit]);
  return files;
}

/** Applies in descending offset order per file through src/safe-write.ts. Returns the files written; a file whose edits are already in is not written again. */
export function applyEdits(plan: EditPlan, root: string): string[] {
  const written: string[] = [];
  for (const [file, edits] of byFile(plan)) {
    const text = readRegularFileWithin(root, file, "docs source").toString("utf8");
    const { after, applied } = editedText(file, text, edits);
    if (applied || after === text) continue;
    atomicWriteGenerated(root, file, after);
    written.push(file);
  }
  return written;
}

/** A unified diff of the plan against the files as they are, for a fix pull request. Empty when nothing would change. */
export function toPatch(plan: EditPlan, root: string): string {
  const files = [...byFile(plan)].map(([file, edits]) => {
    const before = readRegularFileWithin(root, file, "docs source").toString("utf8");
    return { path: file, before, after: editedText(file, before, edits).after };
  });
  return unifiedPatch(files);
}
