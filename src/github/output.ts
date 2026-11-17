import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";

/**
 * Output adapters for a GitHub Actions run: workflow-command annotations, the
 * job summary, and SARIF. All three take the same Annotation rows, so a
 * finding is described once and shown wherever the reader is looking.
 */

export type AnnotationLevel = "error" | "warning" | "notice";

export interface Annotation {
  level: AnnotationLevel;
  /** Path relative to the repository root, forward slashes. */
  file: string;
  /** 1-based. */
  line: number;
  title: string;
  message: string;
  /** Stable id of the rule, e.g. `lockstep/nullable`. Used by SARIF. */
  rule: string;
  /** Stable id of this finding across runs, for SARIF fingerprints. */
  key: string;
}

/**
 * GitHub shows at most 10 error and 10 warning annotations per step and drops
 * the rest without saying so. We stop at the cap and say how many were cut.
 */
export const ANNOTATIONS_PER_LEVEL = 10;

function escapeData(text: string): string {
  return text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function escapeProperty(text: string): string {
  return escapeData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

/** One workflow command line. Escaping matters: an unescaped newline in a message would start a second command. */
export function annotationCommand(annotation: Annotation): string {
  const properties = [
    `file=${escapeProperty(annotation.file)}`,
    `line=${annotation.line}`,
    `title=${escapeProperty(annotation.title)}`,
  ].join(",");
  return `::${annotation.level} ${properties}::${escapeData(annotation.message)}`;
}

export function annotationCommands(annotations: readonly Annotation[]): string[] {
  const lines: string[] = [];
  for (const level of ["error", "warning", "notice"] as const) {
    const rows = annotations.filter((annotation) => annotation.level === level);
    for (const row of rows.slice(0, ANNOTATIONS_PER_LEVEL)) lines.push(annotationCommand(row));
    const cut = rows.length - ANNOTATIONS_PER_LEVEL;
    if (cut > 0) {
      lines.push(`::notice title=${escapeProperty("Lockstep")}::${escapeData(`${cut} more ${level} annotations were not shown. GitHub shows ${ANNOTATIONS_PER_LEVEL} per step. The job summary lists all of them.`)}`);
    }
  }
  return lines;
}

/** A step summary may hold 1 MiB. Past that GitHub drops the whole upload, so cut it ourselves. */
export const SUMMARY_LIMIT_BYTES = 1024 * 1024 - 2048;

export function fitSummary(markdown: string): string {
  if (Buffer.byteLength(markdown, "utf8") <= SUMMARY_LIMIT_BYTES) return markdown;
  const note = "\n\n_Cut to fit the 1 MiB job summary limit. Run the command locally for the full report._\n";
  let cut = markdown.slice(0, SUMMARY_LIMIT_BYTES);
  while (Buffer.byteLength(cut, "utf8") > SUMMARY_LIMIT_BYTES - note.length) cut = cut.slice(0, -1024);
  return `${cut}${note}`;
}

/** Append to the job summary. Returns false when there is no summary file (not in Actions). */
export function appendJobSummary(path: string | undefined, markdown: string): boolean {
  if (!path) return false;
  appendFileSync(path, `${fitSummary(markdown).trimEnd()}\n\n`);
  return true;
}

interface SarifResult {
  ruleId: string;
  level: "error" | "warning" | "note";
  message: { text: string };
  locations: Array<{ physicalLocation: { artifactLocation: { uri: string }; region: { startLine: number } } }>;
  partialFingerprints: Record<string, string>;
}

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: Array<{
    tool: { driver: { name: string; informationUri: string; rules: Array<{ id: string; shortDescription: { text: string } }> } };
    results: SarifResult[];
  }>;
}

/** SARIF 2.1.0, the format GitHub code scanning uploads accept. */
export function toSarif(annotations: readonly Annotation[]): SarifLog {
  const rules = new Map<string, string>();
  for (const annotation of annotations) if (!rules.has(annotation.rule)) rules.set(annotation.rule, annotation.title);
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: {
        driver: {
          name: "lockstep",
          informationUri: "https://github.com/EfeDurmaz16/lockstep",
          rules: [...rules].sort(([a], [b]) => a.localeCompare(b)).map(([id, text]) => ({ id, shortDescription: { text } })),
        },
      },
      results: annotations.map((annotation) => ({
        ruleId: annotation.rule,
        level: annotation.level === "notice" ? "note" : annotation.level,
        message: { text: annotation.message },
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: annotation.file },
            region: { startLine: Math.max(1, annotation.line) },
          },
        }],
        partialFingerprints: { lockstepFinding: createHash("sha256").update(annotation.key).digest("hex").slice(0, 32) },
      })),
    }],
  };
}

/** Escape text for a Markdown table cell. */
export function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}
