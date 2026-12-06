// PR 5's engine run against a sandbox or staging URL to candidates (design PR 10 section 1, stage J2). Only with
// --sandbox-base-url (runProbes writes the needs-sandbox row without one). The family's SDK checkouts become PR 5's
// published subjects (`check --published <folder>`: PR 5 copies each folder before it builds anything, so the checkout
// is never changed), the control sends what the spec says, and both go to the sandbox. Read-only by default (PR 5
// policy): a write goes out only when the sandbox says writes are allowed, and only to the sandbox's own host. The
// shown findings of PR 5's verdict become candidates unchanged, on the surface whose checkout sent them. This file
// only reads PR 5's verdict; it never judges an exchange itself. PR 5 runs each subject on this machine, so an SDK
// Lockstep fetched itself (a clone or a registry package) is never a subject: only a folder the user gave runs, until
// the run happens in a container (founder limit D4).
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { CheckOptions } from "../../../engine/types.js";
import type { OperationKey } from "../../../match/key.js";
import type { ReadResult } from "../../../read/index.js";
import type { PublishedRef } from "../../../subjects/types.js";
import type { Verdict } from "../../../verdict/types.js";
import type { OrgSurface } from "../../types.js";
import { type ProbeContext, type ProbeDef, type SourceAdapter, upstreamAbsent } from "../probes.js";
import { NOT_JUDGED_SIDE, type Candidate, type NotJudged, type NotJudgedCode } from "../types.js";
import type { SurfaceRead } from "./reader.js";
import { checkoutOf } from "./surface-audit.js";

type Out = { candidates: Candidate[]; notJudged: NotJudged[] };

/** A source Lockstep fetched itself, as the pipeline shows it: a clone (github:) or a registry package (npm:, pypi:). */
const FETCHED = /^(github|npm|pypi):/;

/** The source a read was taken from, as shown, when the pipeline kept it. A bare PR 4 read is a folder the caller gave. */
function shownSourceOf(read: ReadResult | undefined): string | undefined {
  const shown = (read as (ReadResult & Partial<Pick<SurfaceRead, "shownSource">>) | undefined)?.shownSource;
  return typeof shown === "string" ? shown : undefined;
}

/** A family-level row for why the run judged nothing: missing input when it is about a credential, else the engine's. */
function familyRow(at: { family: string; probe: string }, detail: string): NotJudged {
  const code: NotJudgedCode = /credential|token/i.test(detail) ? "needs-sandbox" : "upstream-absent";
  return { family: at.family, probe: at.probe, code, side: NOT_JUDGED_SIDE[code], detail, evidence: [] };
}

/**
 * PR 5's verdict as candidates and rows. Pure. `subjects` maps PR 5's subject id ("npm:harbor-node") to the surface
 * whose checkout it is. A finding of another subject (the control) or a quarantined one (blame standin or lockstep:
 * engine health, never the SDK's) is not a candidate. A subject with no judged operation gets one row naming why.
 */
export function verdictToJudged(verdict: Verdict, subjects: ReadonlyMap<string, OrgSurface>, at: { family: string; probe: string }): Out {
  const out: Out = { candidates: [], notJudged: [] };
  if (verdict.result === "cannot-judge") {
    // PR 5's reason is general ("no call could be made"); its first notes say which (a write the sandbox refused).
    const notes = verdict.notes.slice(0, 2);
    out.notJudged.push(familyRow(at, `the sandbox run judged nothing: ${verdict.cannotJudge ?? "no reason given"}${notes.length ? ` (${notes.join("; ")})` : ""}`));
    return out;
  }
  for (const finding of verdict.findings) {
    const surface = subjects.get(finding.subject.replace(/^sdk:/, ""));
    if (!surface) continue;
    out.candidates.push({ finding, family: at.family, surface: surface.id, ...(finding.operationKey ? { operationKey: finding.operationKey as OperationKey } : {}) });
  }
  for (const [id, surface] of subjects) {
    const judged = verdict.operations.some((row) => row.subjects.some((cell) => cell.subject === id && cell.judged));
    if (judged) continue;
    const why = verdict.notes.find((note) => note.includes(id)) ?? verdict.notes[0] ?? "no operation was judged";
    out.notJudged.push({ family: at.family, surface: surface.id, probe: at.probe, code: "upstream-absent", side: NOT_JUDGED_SIDE["upstream-absent"], detail: `the sandbox run judged no operation on ${surface.id}: ${why}`, evidence: [] });
  }
  return out;
}

export async function sandboxEvidence(ctx: ProbeContext, probe: Pick<ProbeDef, "id">): Promise<Out> {
  const sandbox = ctx.options.sandbox;
  if (!sandbox) return { candidates: [], notJudged: [{ family: ctx.family.id, probe: probe.id, code: "needs-sandbox", side: NOT_JUDGED_SIDE["needs-sandbox"], detail: "needs a sandbox or staging base URL (--sandbox-base-url)", evidence: [] }] };
  const spec = (ctx.options.spec ?? []).filter((ref) => !/^https?:\/\//i.test(ref)).map((ref) => resolve(ctx.runtime.cwd, ref)).find((path) => existsSync(path) && statSync(path).isFile());
  if (!spec) return { candidates: [], notJudged: [{ family: ctx.family.id, probe: probe.id, code: "no-reference", side: NOT_JUDGED_SIDE["no-reference"], detail: "the sandbox run checks each request against a spec file, and no --spec file on disk was given", evidence: [] }] };

  const { parsePublishedRef, publishedExtra } = await import("../../../subjects/published.js");
  const surfaceOf = new Map<PublishedRef, OrgSurface>();
  const held: NotJudged[] = [];
  for (const surface of ctx.family.surfaces) {
    if (surface.kind !== "sdk") continue;
    const shown = shownSourceOf(ctx.reads.get(surface.id));
    if (shown && FETCHED.test(shown)) {
      held.push({ family: ctx.family.id, surface: surface.id, probe: probe.id, code: "upstream-absent", side: NOT_JUDGED_SIDE["upstream-absent"], detail: `${surface.id} was fetched by Lockstep (${shown}), and a fetched SDK is not run on this machine; give its folder as a local source to run it against the sandbox`, evidence: [] });
      continue;
    }
    const root = checkoutOf(ctx.reads.get(surface.id));
    const ref = root ? parsePublishedRef(root, root) : undefined;
    if (ref && !("bad" in ref)) surfaceOf.set(ref, surface);
  }
  if (!surfaceOf.size) return held.length ? { candidates: [], notJudged: held } : upstreamAbsent(ctx, probe, "no SDK of this API was read from a checkout with a package.json, pyproject.toml or setup.py, so none can be run against the sandbox");

  const [{ planCheck }, { runCheck }, { CONTROL_ID }] = await Promise.all([import("../../../engine/plan.js"), import("../../../engine/run.js"), import("../../../subjects/control.js")]);
  const refs = [...surfaceOf.keys()];
  const extra = publishedExtra(refs);
  // PR 5's subject ids ("npm:harbor-node", a second of one name "#2"), each to the surface whose checkout it runs.
  const subjects = new Map([...extra.refs].flatMap(([id, ref]) => (surfaceOf.has(ref) ? [[id, surfaceOf.get(ref)!] as const] : [])));
  const options: CheckOptions = {
    spec,
    cwd: ctx.runtime.workspace.scratch("org-sandbox-evidence"),
    subjects: [CONTROL_ID],
    published: refs,
    extra,
    baseUrl: sandbox.baseUrl,
    ...(sandbox.writes ? { allowWrites: [new URL(sandbox.baseUrl).host] } : {}),
    ...(sandbox.credential ? { credential: sandbox.credential } : {}),
    tool: "check",
  };
  const plan = await planCheck(options, ctx.runtime);
  if ("cannotJudge" in plan) return { candidates: [], notJudged: [...held, familyRow({ family: ctx.family.id, probe: probe.id }, `the sandbox run could not start: ${plan.cannotJudge}`)] };
  const verdict = await runCheck(plan, options, ctx.runtime);
  const out = verdictToJudged(verdict, subjects, { family: ctx.family.id, probe: probe.id });
  return { candidates: out.candidates, notJudged: [...held, ...out.notJudged] };
}

export const adapter: SourceAdapter = (ctx, probe) => sandboxEvidence(ctx, probe);
