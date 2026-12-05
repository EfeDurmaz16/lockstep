/**
 * Terminal text for diff, pr-check and bump (design-pr8 2.7). The two axes are printed apart: first what
 * breaks clients already installed (the API axis), then one line per package (the package axis). When the
 * wire ledger came from the reduced native engine, the first line says so.
 */
import type { SemverDecision, SurfaceChange } from "../model.js";
import { causeSentence, decisionLine, isBreakingCause, orderedCauses, packageLabel, plain, surfaceSentence, typedCallerSubjects, type RenderContext } from "./sentences.js";

export function reducedBanner(context: RenderContext): string | undefined {
  const engine = context.set.engine;
  if (engine.name !== "native" || engine.coverage !== "reduced" || engine.why === "requested") return undefined;
  return `REDUCED WIRE COVERAGE: the pinned diff engine was not used (${engine.why}: ${engine.detail}). Some wire changes may be missing; pass --engine native to accept the native differ.`;
}

/** One line naming the $refs the loader did not read, and how to read them. */
export function unreadLine(context: RenderContext): string | undefined {
  const unread = context.set.unread ?? [];
  if (!unread.length) return undefined;
  const remote = unread.some((ref) => /^https?:/i.test(ref));
  const local = unread.some((ref) => !/^https?:/i.test(ref));
  const how = [remote ? "pass --fetch-refs to read a remote document" : "", local ? "keep a referenced file inside the spec's folder" : ""].filter(Boolean).join("; ");
  return `UNREAD $REF: ${unread.map((ref) => JSON.stringify(ref)).join(", ")} ${unread.length === 1 ? "was" : "were"} not read, so what ${unread.length === 1 ? "it holds is" : "they hold is"} not judged (reduced coverage); ${how}.`;
}

function engineLine(context: RenderContext): string {
  const engine = context.set.engine;
  return engine.name === "oasdiff" ? `oasdiff ${engine.version} (${engine.from})` : `native engine (${engine.why}, ${engine.coverage})`;
}

export function renderTerminal(context: RenderContext): string {
  const { set } = context;
  const lines: string[] = [];
  const banner = reducedBanner(context);
  if (banner) lines.push(banner);
  const unread = unreadLine(context);
  if (unread) lines.push(unread);
  lines.push(`${set.verdict.conclusion.toUpperCase()}: ${set.verdict.title}`);
  lines.push(`${set.base.label} -> ${set.head.label}, wire changes from ${engineLine(context)}`);
  if (set.verdict.noChange) return `${lines.join("\n")}\n`;

  const observed = new Map((context.observe ?? []).map((row) => [row.cause, row]));
  const causes = orderedCauses(set);
  const breaking = causes.filter(isBreakingCause);
  const rest = causes.filter((cause) => !isBreakingCause(cause));
  lines.push("", `API: breaking for clients already installed (${breaking.length})`);
  if (!breaking.length) lines.push("  none");
  for (const cause of breaking) {
    const seen = observed.get(cause.id);
    const approval = cause.approval ? ` [approved by ${cause.approval.by}: ${cause.approval.reason}]` : "";
    const probe = seen ? ` [${seen.against === "base-url" ? "observed" : "stand-in"}: ${seen.outcome}]` : "";
    lines.push(`  ${cause.id} ${plain(causeSentence(cause, set.wire))}${approval}${probe}`);
  }
  for (const row of set.api.affected) lines.push(`  affected: ${row.package} ${row.versions}, ${row.operations.length} operation${row.operations.length === 1 ? "" : "s"}`);
  if (rest.length) {
    lines.push("", `API: other changes (${rest.length})`);
    for (const cause of rest) lines.push(`  ${cause.id} ${cause.severity.padEnd(6)} ${plain(causeSentence(cause, set.wire))}`);
  }

  const decisions = Object.values(set.decisions) as SemverDecision[];
  lines.push("", "Packages");
  if (!decisions.length) lines.push("  none");
  for (const decision of decisions.sort((a, b) => (a.package.key < b.package.key ? -1 : 1))) {
    const files = set.files[decision.package.key] ?? [];
    lines.push(`  ${plain(decisionLine(decision))}, ${files.length} file${files.length === 1 ? "" : "s"}`);
    const typed = typedCallerSubjects(decision, set.causes);
    if (typed.length) lines.push(`    breaking for typed callers of ${plain(typed.join(", "))} (from the wire rule)`);
  }
  const docs = set.files.docs ?? [];
  if (docs.length) lines.push(`  docs: ${docs.length} file${docs.length === 1 ? "" : "s"}`);
  const kit = set.kit;
  lines.push(`  kit: ${kit.required === "none" ? `no release, stays ${kit.from}` : `${kit.level} ${kit.from} -> ${kit.to}`}${kit.satisfied ? "" : `; the proposed version ${kit.proposed ?? ""} is below ${kit.to}`}`);

  if (context.detail) {
    for (const decision of decisions) {
      const changes = (set.surface[decision.package.key] ?? []) as readonly SurfaceChange[];
      if (!changes.length) continue;
      lines.push("", `${packageLabel(decision.package)}: ${changes.length} surface change${changes.length === 1 ? "" : "s"}`);
      for (const change of changes) lines.push(`  ${change.requires.padEnd(5)} ${plain(surfaceSentence(change))}${change.causes.length ? "" : " (no wire change explains it)"}`);
    }
  }
  if (set.notes.length) lines.push("", ...set.notes.map((note) => `note: ${note}`));
  return `${lines.join("\n")}\n`;
}
