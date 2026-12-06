// PR 9's hand-built CLI and MCP audit to candidates (mcp-tool-stale) (design PR 10 section 1, stage J2). Each hand-built
// CLI and MCP server of the family that was read is audited by PR 9's auditSurface on its checkout, against the
// family's reference, with the family's judged SDKs as siblings. Blame, severity and evidence are PR 9's and are never
// computed here (X20): each finding becomes a candidate unchanged. A surface PR 9 did not audit becomes one not-judged
// row with PR 9's reason. No binary is started (no black box) and no host is probed unless the run has --probe.
import { existsSync, statSync } from "node:fs";
import type { OperationKey } from "../../../match/key.js";
import type { ReadResult } from "../../../read/index.js";
import type { NotAuditedCode, SurfaceAuditReport } from "../../../surface-audit/types.js";
import type { ApiFamily, OrgSurface } from "../../types.js";
import { upstreamAbsent, type ProbeContext, type ProbeDef, type SourceAdapter } from "../probes.js";
import { NOT_JUDGED_SIDE, type Candidate, type NotJudged, type NotJudgedCode } from "../types.js";

/** The CLIs and MCP servers of a family no generator wrote (the same subjects as the handbuilt-tools-current check). */
export function handBuiltSurfaces(family: ApiFamily): OrgSurface[] {
  return family.surfaces.filter((surface) => (surface.kind === "cli" || surface.kind === "mcp") && surface.generator.confidence === "none");
}

/** PR 9's reason a surface was not audited, as a not-judged code. source-not-judged carries PR 4's own code in its detail. */
const CODE_OF: Readonly<Record<NotAuditedCode, NotJudgedCode>> = {
  "hosted-no-source-no-token": "no-source-in-repo",
  "no-entries-found": "call-style-unread",
  "entries-unlinked": "call-style-unread",
  "source-not-judged": "reader-failed",
  "no-reference": "no-reference",
  "blackbox-failed": "reader-failed",
};

function isCode(text: string): text is NotJudgedCode {
  return Object.hasOwn(NOT_JUDGED_SIDE, text);
}

/** One PR 9 report as candidates and rows. Pure: the findings go through unchanged, blame and severity included. */
export function auditToJudged(report: SurfaceAuditReport, at: { family: string; surface: string; probe: string }): { candidates: Candidate[]; notJudged: NotJudged[] } {
  const candidates: Candidate[] = report.findings.map((finding) => ({
    finding,
    family: at.family,
    surface: at.surface,
    ...(finding.operationKey ? { operationKey: finding.operationKey as OperationKey } : {}),
  }));
  const notJudged: NotJudged[] = [];
  if (!report.audited) {
    const why = report.notAudited ?? { code: "no-entries-found" as const, detail: "the surface audit gave no reason" };
    let code = CODE_OF[why.code];
    if (why.code === "source-not-judged") {
      const inner = /\(([a-z-]+)\)/.exec(why.detail)?.[1];
      if (inner && isCode(inner)) code = inner;
    }
    notJudged.push({ family: at.family, surface: at.surface, probe: at.probe, code, side: NOT_JUDGED_SIDE[code], detail: `not audited: ${why.detail} (${why.code})`, evidence: [] });
  }
  return { candidates, notJudged };
}

/**
 * The folder a surface was read from, when it is on disk: the pipeline's read keeps it as `root` (sources/reader.ts
 * SurfaceRead); PR 4's reader alone keeps the folder it was given as the model's source.
 */
export function checkoutOf(read: ReadResult | undefined): string | undefined {
  if (!read) return undefined;
  const kept = (read as ReadResult & { root?: unknown }).root;
  const folder = typeof kept === "string" ? kept : read.model.source;
  return folder && existsSync(folder) && statSync(folder).isDirectory() ? folder : undefined;
}

export async function auditFamily(ctx: ProbeContext, probe: Pick<ProbeDef, "id">): Promise<{ candidates: Candidate[]; notJudged: NotJudged[] }> {
  const subjects = handBuiltSurfaces(ctx.family);
  const read = subjects.filter((surface) => ctx.reads.has(surface.id));
  if (!read.length) return upstreamAbsent(ctx, probe, subjects.length ? `none of the ${subjects.length} hand-built CLIs and MCP servers was read` : "no hand-built CLI or MCP server of this API was read");
  const { auditSurface } = await import("../../../surface-audit/index.js");
  const siblings = ctx.family.surfaces
    .filter((surface) => surface.kind === "sdk")
    .map((surface) => ctx.reads.get(surface.id))
    .filter((result): result is ReadResult => result !== undefined && !result.model.abstain);
  const out: { candidates: Candidate[]; notJudged: NotJudged[] } = { candidates: [], notJudged: [] };
  for (const surface of read) {
    const at = { family: ctx.family.id, surface: surface.id, probe: probe.id };
    const root = checkoutOf(ctx.reads.get(surface.id));
    if (!root) {
      out.notJudged.push({ ...at, code: "upstream-absent", side: NOT_JUDGED_SIDE["upstream-absent"], detail: `the checkout of ${surface.id} is not on disk, so the surface audit could not read it`, evidence: [] });
      continue;
    }
    const left = ctx.deadline - Date.now();
    if (left <= 0) {
      out.notJudged.push({ ...at, code: "budget", side: NOT_JUDGED_SIDE.budget, detail: "the read deadline passed before the surface audit ran", evidence: [] });
      continue;
    }
    const report = await auditSurface(
      {
        kind: surface.kind === "cli" ? "cli" : "mcp",
        label: surface.repo.name,
        root,
        ...(ctx.reference ? { reference: ctx.reference.model } : {}),
        ...(siblings.length ? { siblings: siblings.map((sibling) => sibling.model), siblingReads: siblings } : {}),
        probe: ctx.options.probe !== undefined,
        deadlineMs: left,
      },
      ctx.runtime,
    );
    const judged = auditToJudged(report, at);
    out.candidates.push(...judged.candidates);
    out.notJudged.push(...judged.notJudged);
  }
  return out;
}

export const adapter: SourceAdapter = (ctx, probe) => auditFamily(ctx, probe);
