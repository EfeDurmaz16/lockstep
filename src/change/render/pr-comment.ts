/**
 * The sticky pull request comment (design-pr8 2.7). Same layout as the comment `pr-check` wrote before the
 * change engine (header, one bold verdict line, the spec line, the change tables, the per-package table,
 * the kit line, collapsible detail, the footer), now with the two axes apart. The marker text is unchanged,
 * so the comment already on a pull request is found and updated in place.
 */
import { cell } from "../../github/output.js";
import { BODY_LIMIT, marker } from "../../github/upsert.js";
import type { SemverDecision, SurfaceChange, WireCause } from "../model.js";
import { BREAKING_OK_LABEL } from "../approvals.js";
import { causeAt, causeSentence, headFileLine, isBreakingCause, orderedCauses, packageLabel, packagesOf, releasePhrase, surfaceSentence, targetLabel, type RenderContext } from "./sentences.js";

export function commentMarker(specPath: string): string {
  return marker("pr-check", specPath);
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function where(context: RenderContext, cause: WireCause): string {
  // The comment names lines of the head spec, as the annotations do.
  const line = headFileLine(causeAt(cause, context.set.wire));
  const file = context.specPath ?? context.set.head.label;
  return line ? `\`${file}:${line}\`` : `\`${file}\``;
}

function causeTable(context: RenderContext, causes: readonly WireCause[], breaking: boolean): string[] {
  const observed = new Map((context.observe ?? []).map((row) => [row.cause, row]));
  const probed = observed.size > 0;
  const head = `| Id | What changed | Where | Packages${breaking ? " | Approved" : ""}${probed ? " | Probe" : ""} |`;
  const rule = `| --- | --- | --- | ---${breaking ? " | ---" : ""}${probed ? " | ---" : ""} |`;
  return [
    head,
    rule,
    ...causes.map((cause) => {
      const packages = packagesOf(context.set, cause.id).map((pkg) => targetLabel(pkg.target));
      const approval = breaking ? ` | ${cause.approval ? cell(`${cause.approval.by}: ${cause.approval.reason}`) : "no"}` : "";
      const seen = observed.get(cause.id);
      const probe = probed ? ` | ${seen ? `${seen.against === "base-url" ? "observed" : "stand-in"} ${seen.outcome}` : "not probed"}` : "";
      return `| ${cause.id} | ${cell(causeSentence(cause, context.set.wire))} | ${where(context, cause)} | ${cell(packages.join(", ") || "none")}${approval}${probe} |`;
    }),
  ];
}

function filesCell(context: RenderContext, decision: SemverDecision): string {
  const files = context.set.files[decision.package.key] ?? [];
  if (!files.length) return "unchanged";
  const names = files.map((file) => `\`${file.path}\``);
  return names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", ");
}

function footer(context: RenderContext): string {
  const head = context.set.head.commit;
  const at = head ? ` for \`${head.slice(0, 7)}\`` : "";
  return `<sub>Lockstep pr-check${at}. This comment is updated in place on every push. Cause ids match \`lockstep diff\`.</sub>`;
}

function render(context: RenderContext, detail: boolean): string {
  const { set } = context;
  const specPath = context.specPath ?? set.head.label;
  const lines: string[] = [commentMarker(specPath), "## Lockstep: API change impact", ""];
  const icon = set.verdict.conclusion === "failure" ? "Failing" : set.verdict.conclusion === "neutral" ? "Not checked" : "Passing";
  const action = set.verdict.conclusion === "failure" && set.api.breaking.length
    ? ` If these are intended, add the label \`${BREAKING_OK_LABEL}\` to this pull request and rerun the check, or approve each one with \`lockstep pr-check --approve <fingerprint> --reason <text>\`. Otherwise change the spec so existing clients keep working.`
    : "";
  lines.push(`**${icon}: ${set.verdict.title}.**${action}`, "");
  if (set.verdict.reducedCoverage) {
    const engine = set.engine;
    if (set.unread?.length) lines.push(`> **Unread \`$ref\`.** ${set.unread.map((ref) => `\`${ref}\``).join(", ")} ${set.unread.length === 1 ? "was" : "were"} not read, so the parts of the spec behind ${set.unread.length === 1 ? "it" : "them"} are not judged. Pass \`--fetch-refs\` to read a remote document.`, "");
    if (engine.name !== "native" || engine.why !== "requested") lines.push(`> **Reduced wire coverage.** The pinned diff engine was not used${engine.name === "native" ? ` (${engine.why}: ${engine.detail})` : ""}. Some wire changes may be missing.`, "");
  }
  const engine = set.engine.name === "oasdiff" ? `oasdiff ${set.engine.version}` : "the native engine";
  lines.push(`\`${specPath}\`: ${set.base.label} to ${set.head.label}. Wire changes from ${engine}.`, "");
  if (set.verdict.noChange) {
    lines.push("No wire change, no signature change and no generated file change.", "", footer(context));
    return `${lines.join("\n")}\n`;
  }

  const causes = orderedCauses(set);
  const breaking = causes.filter(isBreakingCause);
  const rest = causes.filter((cause) => !isBreakingCause(cause));
  lines.push(`### Breaking for clients already installed (${breaking.length})`, "");
  if (breaking.length) {
    lines.push(...causeTable(context, breaking, true), "");
    for (const row of set.api.affected) {
      const shown = row.causes.length > 3 ? `${row.causes.slice(0, 3).join(", ")} and ${row.causes.length - 3} more` : row.causes.join(", ");
      lines.push(`- \`${row.package}\` ${row.versions}: ${plural(row.operations.length, "operation")} (${shown})`);
    }
    if (set.api.affected.length) lines.push("");
  } else {
    lines.push("No change breaks a client already installed.", "");
  }
  if (rest.length) lines.push(`### Other changes (${rest.length})`, "", ...causeTable(context, rest, false), "");

  const decisions = (Object.values(set.decisions) as SemverDecision[]).sort((a, b) => (a.package.key < b.package.key ? -1 : 1));
  lines.push("### What changes in each package", "");
  lines.push("| Package | Release | Files that regenerate |", "| --- | --- | --- |");
  for (const decision of decisions) lines.push(`| ${cell(packageLabel(decision.package))} | ${cell(releasePhrase(decision))} | ${cell(filesCell(context, decision))} |`);
  const docs = set.files.docs ?? [];
  if (docs.length) lines.push(`| Docs | ships with the kit | ${cell(plural(docs.length, "file"))} |`);
  lines.push("");
  const kit = set.kit;
  lines.push(
    kit.required === "none"
      ? "The generated kit needs no release."
      : `The generated kit releases as one version: **${kit.from} to ${kit.to}** (${kit.required === kit.level ? kit.level : `${kit.required}; below 1.0 that is a ${kit.level}`}).${kit.satisfied ? "" : ` The proposed version ${kit.proposed ?? ""} is below ${kit.to}.`}`,
    "",
  );

  if (detail) {
    for (const decision of decisions) {
      const changes = (set.surface[decision.package.key] ?? []) as readonly SurfaceChange[];
      const files = set.files[decision.package.key] ?? [];
      if (!changes.length && !files.length) continue;
      lines.push(`<details><summary>${cell(packageLabel(decision.package))}: ${plural(changes.length, "surface change")}, ${plural(files.length, "file")}</summary>`, "");
      for (const change of changes) lines.push(`- ${surfaceSentence(change)} (${change.requires}${change.causes.length ? `, ${change.causes.join(", ")}` : ", no wire change explains it"})`);
      if (changes.length && files.length) lines.push("");
      for (const file of files) lines.push(`- \`${file.path}\` ${file.status} (+${file.added} -${file.removed})`);
      lines.push("", "</details>");
    }
    lines.push("");
  }
  if (set.notes.length) lines.push(...set.notes.map((note) => `- ${note}`), "");
  lines.push(footer(context));
  return `${lines.join("\n")}\n`;
}

/** The comment, cut to GitHub's size limit by dropping detail first, then rows. */
export function renderComment(context: RenderContext): string {
  const full = render(context, context.detail);
  if (full.length <= BODY_LIMIT) return full;
  const short = render(context, false);
  if (short.length <= BODY_LIMIT) return short;
  const note = "\n\n_Cut to fit GitHub's comment size limit. The job summary has the full report._\n";
  return `${short.slice(0, BODY_LIMIT - note.length - 8).trimEnd()}${note}`;
}
