/**
 * Migration notes for one major (design-pr8 2.7, 3.11): per broken symbol, the witness line that failed on
 * the new kit (before) and the same symbol's line from the head witness (after). Nothing is invented: with
 * no witness programs there is nothing to show and the result is undefined. The table part of the
 * migration report (migrate, M1) is deferred.
 *
 * The text sits under renderMigration's "## [version] - date" heading, so it uses ### and below.
 */
import type { ChangeSet, PackageKey, SemverDecision, SurfaceChange, SurfaceTarget } from "../model.js";
import { packageLabel, surfaceSentence } from "./sentences.js";

/** One line of a generated caller program. The shape witness/program.ts WitnessLine must satisfy. */
export interface MigrationLine {
  /** Stable across base and head: the same id means the same use of the same symbol. */
  id: string;
  symbols: readonly string[];
  line: number;
  text: string;
}

/** A witness program for one package. The shape witness/program.ts WitnessProgram must satisfy. */
export interface MigrationProgram {
  package: PackageKey;
  target: "ts" | "python" | "go";
  lines: readonly MigrationLine[];
}

const FENCE: Readonly<Record<SurfaceTarget, string>> = { ts: "ts", python: "python", go: "go", cli: "sh", mcp: "json" };

export function renderMigrationNotes(set: ChangeSet, programs: { base: readonly MigrationProgram[]; head: readonly MigrationProgram[] }): string | undefined {
  if (!programs.base.length && !programs.head.length) return undefined;
  const sections: string[] = [];
  const decisions = (Object.values(set.decisions) as SemverDecision[]).sort((a, b) => (a.package.key < b.package.key ? -1 : 1));
  for (const decision of decisions) {
    const key = decision.package.key;
    const base = programs.base.find((program) => program.package === key);
    if (!base) continue;
    const head = programs.head.find((program) => program.package === key);
    const changes = ((set.surface[key] ?? []) as readonly SurfaceChange[]).filter((change) => change.witness?.length);
    if (!changes.length) continue;
    const parts: string[] = [`### ${packageLabel(decision.package)}`];
    for (const change of changes) {
      const failed = change.witness!.map((failure) => base.lines.find((line) => line.id === failure.id)).filter((line): line is MigrationLine => line !== undefined);
      if (!failed.length) continue;
      const after = failed.map((line) => head?.lines.find((candidate) => candidate.id === line.id));
      const fence = FENCE[decision.package.target];
      const body = [
        `#### \`${change.before?.name ?? change.symbol}\``,
        "",
        surfaceSentence(change),
        "",
        "Before:",
        "",
        `\`\`\`${fence}`,
        ...failed.map((line) => line.text),
        "```",
        "",
      ];
      const known = after.filter((line): line is MigrationLine => line !== undefined);
      if (known.length) body.push("After:", "", `\`\`\`${fence}`, ...known.map((line) => line.text), "```");
      else body.push("After: the new kit has no line for this use; the symbol is gone.");
      if (change.hint) body.push("", change.hint);
      parts.push(body.join("\n"));
    }
    if (parts.length > 1) sections.push(parts.join("\n\n"));
  }
  return sections.length ? sections.join("\n\n") : undefined;
}
