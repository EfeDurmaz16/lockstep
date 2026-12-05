/**
 * Release notes for one ReleaseEntry (design-pr8 2.7, 3.11): "### Breaking", "### Features", "### Fixes",
 * each line naming what changed and the packages it touches. The sentence is the one causeSentence writes,
 * so the changelog and the pull request comment say the same thing. Sections: a cause of severity high, or one
 * a breaking surface change names, is Breaking (approved or not: an approval accepts a break, it does not
 * unmake it); a cause whose engine rule
 * names an addition is a Feature; the rest are Fixes. A breaking surface change no cause explains is listed
 * under Breaking as well.
 */
import type { ChangeSet, SurfaceChange, WireCause } from "../model.js";
import { causeSentence, isBreakingCause, orderedCauses, packagesOf, surfaceSentence, targetLabel } from "./sentences.js";

function touches(set: ChangeSet, cause: WireCause): string {
  const names = packagesOf(set, cause.id).map((pkg) => targetLabel(pkg.target));
  return names.length ? ` (${[...new Set(names)].join(", ")})` : "";
}

function isAddition(cause: WireCause): boolean {
  return /(^|-)added$/.test(cause.rule);
}

export function renderNotes(set: ChangeSet): string {
  if (set.verdict.noChange) return "No API change.";
  const breaking: string[] = [];
  const features: string[] = [];
  const fixes: string[] = [];
  const surface = (Object.values(set.surface) as (readonly SurfaceChange[])[]).flat();
  const breaksSource = new Set(surface.filter((change) => change.compat === "breaking").flatMap((change) => change.causes));
  for (const cause of orderedCauses(set)) {
    const line = `- ${causeSentence(cause, set.wire)}${touches(set, cause)}`;
    if (isBreakingCause(cause) || breaksSource.has(cause.id)) breaking.push(line);
    else if (isAddition(cause)) features.push(line);
    else fixes.push(line);
  }
  for (const change of surface) if (change.compat === "breaking" && !change.causes.length) breaking.push(`- ${surfaceSentence(change)}`);
  const sections: string[] = [];
  if (breaking.length) sections.push(["### Breaking", "", ...breaking].join("\n"));
  if (features.length) sections.push(["### Features", "", ...features].join("\n"));
  if (fixes.length) sections.push(["### Fixes", "", ...fixes].join("\n"));
  if (!sections.length) return "Regenerated from the API spec. No API or signature change.";
  return sections.join("\n\n");
}
