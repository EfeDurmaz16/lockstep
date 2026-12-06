// The probes of the judged tier (design PR 10 section 3.3): one yes or no question each, answered by one adapter
// under sources/. Each row loads its adapter only when it runs, so importing this file loads no upstream layer.
// runProbes never fails the report: a probe that throws becomes one typed not-judged row.
import type { ReadResult } from "../../read/index.js";
import type { RuntimeContext } from "../../runtime/index.js";
import type { NotCompared, OrgFact } from "../facts.js";
import type { ApiFamily, OrgInventory } from "../types.js";
import type { JudgedKind } from "./kinds.js";
import type { FamilyReference } from "./reference.js";
import type { DocsReference } from "./sources/docs.js";
import { NOT_JUDGED_SIDE, type Candidate, type JudgedOptions, type NotJudged, type ProbeRun } from "./types.js";

export interface ProbeDef {
  id: string;
  /** One yes or no question, shown on the method page. */
  question: string;
  /** public: registries and repository metadata. repo: a checkout is read. sandbox: a key or staging URL is needed. */
  needs: "public" | "repo" | "sandbox";
  kinds: readonly JudgedKind[];
  /** One sentence: what the owner does when the answer is no. */
  remediation: string;
  /** Why the probe cannot run on this context beyond its `needs` (live-deprecation without --probe), or undefined. */
  ready?(ctx: Pick<ProbeContext, "options">): string | undefined;
  run(ctx: ProbeContext): Promise<ProbeOutput>;
  /** Starts loading the adapter, so a caller can overlap that load with the reads; run loads it anyway. */
  warm?(): void;
}

export interface ProbeContext {
  runtime: RuntimeContext;
  inventory: OrgInventory;
  family: ApiFamily;
  facts: { facts: OrgFact[]; notCompared: NotCompared[] };
  /** One read per SDK, CLI and MCP surface of the family, done once and shared by every probe. Absent for a surface that could not be cloned. */
  reads: ReadonlyMap<string, ReadResult>;
  /** The chosen reference, so no adapter chooses or builds one. */
  reference?: FamilyReference;
  /** The docs read once for the family (PR 9's model and the docs-derived reference), when docs were given or found. */
  docs?: DocsReference;
  options: JudgedOptions;
  /** Epoch ms for this probe. */
  deadline: number;
}

export interface ProbeOutput {
  candidates: Candidate[];
  notJudged: NotJudged[];
  ms: number;
}

/** What runProbes returns: the probe outputs joined, plus one row per probe saying whether it ran. */
export interface ProbesResult extends ProbeOutput {
  ran: ProbeRun[];
}

/** What every adapter under sources/ exports as `adapter`: the work of one probe, timed by the caller. */
export type AdapterOutput = Omit<ProbeOutput, "ms">;
export type SourceAdapter = (ctx: ProbeContext, probe: ProbeDef) => Promise<AdapterOutput>;

/** An adapter whose upstream layer is not built, or returned nothing it could read: 0 candidates and one row that says so. */
export function upstreamAbsent(ctx: Pick<ProbeContext, "family">, probe: Pick<ProbeDef, "id">, detail: string): AdapterOutput {
  return { candidates: [], notJudged: [{ family: ctx.family.id, probe: probe.id, code: "upstream-absent", side: NOT_JUDGED_SIDE["upstream-absent"], detail, evidence: [] }] };
}

/** A probe row whose run loads its adapter on first use and times it. */
function probeRow(row: Omit<ProbeDef, "run">, load: () => Promise<{ adapter: SourceAdapter }>): ProbeDef {
  const def: ProbeDef = {
    ...row,
    async run(ctx: ProbeContext): Promise<ProbeOutput> {
      const started = performance.now();
      const { adapter } = await load();
      const output = await adapter(ctx, def);
      return { ...output, ms: Math.round(performance.now() - started) };
    },
    warm(): void {
      load().catch(() => undefined);
    },
  };
  return Object.freeze(def);
}

const reader = (): Promise<{ adapter: SourceAdapter }> => import("./sources/reader.js");
const facts = (): Promise<{ adapter: SourceAdapter }> => import("./sources/facts.js");

/** The probes of v1, in the order the method page lists them. */
export const PROBES: readonly ProbeDef[] = Object.freeze([
  probeRow(
    {
      id: "sdk-sends-reference",
      question: "Does each SDK send every operation of the reference, with the same verb and path?",
      needs: "repo",
      kinds: ["endpoint-missing-in-sdk", "verb-or-path-differs", "params-differ", "sdk-calls-undocumented", "deprecated-still-shipped"],
      remediation: "Add the operations the SDK lacks and send each one with the verb and path the reference gives, or regenerate the SDK from the reference.",
    },
    reader,
  ),
  probeRow(
    {
      id: "generator-input-current",
      question: "Were the generated SDKs built from the same, newest API description?",
      needs: "public",
      kinds: ["api-version-lag", "generator-input-lag"],
      remediation: "Regenerate the SDKs that are behind from the newest API description and release them.",
    },
    facts,
  ),
  probeRow(
    {
      id: "surface-pins-current-sdk",
      question: "Does each CLI and MCP server depend on a current version of the company's SDK?",
      needs: "public",
      kinds: ["surface-pins-old-sdk"],
      remediation: "Raise the SDK version range in the CLI or MCP server manifest and release it.",
    },
    facts,
  ),
  probeRow(
    {
      id: "release-state",
      question: "Is what the registry serves what the repository holds?",
      needs: "public",
      kinds: ["release-lag", "registry-vs-repo-mismatch", "dead-package-pointer"],
      remediation: "Release the code merged since the last release, and point each package at the repository that holds its source.",
    },
    facts,
  ),
  probeRow(
    {
      id: "docs-samples-hold",
      question: "Do the code samples in the docs match the reference and the SDKs?",
      needs: "repo",
      kinds: ["docs-sample-wrong"],
      remediation: "Correct each sample that differs from the reference or the SDK it calls, and run the samples in CI.",
    },
    () => import("./sources/docs.js"),
  ),
  probeRow(
    {
      id: "handbuilt-surface-current",
      question: "Do the hand-built CLI commands and MCP tools call operations that still exist?",
      needs: "repo",
      kinds: ["mcp-tool-stale"],
      remediation: "Point each command or tool at an operation the reference still has, with its verb and path.",
    },
    () => import("./sources/surface-audit.js"),
  ),
  probeRow(
    {
      id: "types-agree",
      question: "Do sibling SDKs name the same response fields?",
      needs: "repo",
      kinds: ["types-differ"],
      remediation: "Use the field names of the reference in every SDK of the family.",
    },
    () => import("./sources/surface-diff.js"),
  ),
  probeRow(
    {
      id: "live-deprecation",
      question: "Does the live API say an operation the SDKs call is deprecated?",
      needs: "public",
      kinds: ["deprecated-still-shipped"],
      remediation: "Move the SDK calls to the replacement the API names, then remove the deprecated call.",
      ready: (ctx) => (ctx.options.probe ? undefined : "the live probe runs only with --probe"),
    },
    () => import("./sources/probe.js"),
  ),
  probeRow(
    {
      id: "sandbox-evidence",
      question: "Run against the sandbox, does each SDK send what the reference says and decode what the API returns?",
      needs: "sandbox",
      kinds: ["endpoint-missing-in-sdk", "verb-or-path-differs", "params-differ", "types-differ"],
      remediation: "Change the requests and decoders the sandbox run names, using its recorded exchanges as the test.",
    },
    () => import("./sources/evidence.js"),
  ),
]);

/** Starts loading the adapters of the probes these options let run (whether a repo probe has reads is not known yet). */
export function warmProbes(probes: readonly ProbeDef[], options: JudgedOptions): void {
  for (const probe of probes) {
    if (probe.needs === "sandbox" && !options.sandbox) continue;
    if (probe.ready?.({ options }) !== undefined) continue;
    probe.warm?.();
  }
}

/** Why a probe cannot run on this context, or undefined when it can. */
function notReady(probe: ProbeDef, ctx: ProbeContext): string | undefined {
  if (probe.needs === "sandbox" && !ctx.options.sandbox) return "needs a sandbox or staging base URL (--sandbox-base-url)";
  if (probe.needs === "repo" && ctx.reads.size === 0) return "no surface of the family was read";
  return probe.ready?.(ctx);
}

/**
 * Runs every probe whose `needs` is satisfied, one after another in list order. A sandbox probe with no sandbox adds
 * one needs-sandbox row for the family. A probe that throws becomes one NotJudged row with code "upstream-absent" and
 * the message in detail; it never fails the report. Each probe gets readDeadlineMs from its own start as its deadline.
 */
export async function runProbes(ctx: Omit<ProbeContext, "deadline">, probes: readonly ProbeDef[] = PROBES): Promise<ProbesResult> {
  const out: ProbesResult = { candidates: [], notJudged: [], ms: 0, ran: [] };
  for (const probe of probes) {
    const probeCtx: ProbeContext = { ...ctx, deadline: Date.now() + ctx.options.budget.readDeadlineMs };
    const why = notReady(probe, probeCtx);
    if (why !== undefined) {
      const rows: NotJudged[] = probe.needs === "sandbox" && !ctx.options.sandbox ? [{ family: ctx.family.id, probe: probe.id, code: "needs-sandbox", side: NOT_JUDGED_SIDE["needs-sandbox"], detail: why, evidence: [] }] : [];
      out.notJudged.push(...rows);
      out.ran.push({ probe: probe.id, family: ctx.family.id, ran: false, why, ms: 0, candidates: 0, notJudged: rows.length });
      continue;
    }
    const started = performance.now();
    let output: ProbeOutput;
    try {
      output = await probe.run(probeCtx);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output = { ...upstreamAbsent(ctx, probe, `the ${probe.id} probe stopped: ${message}`), ms: Math.round(performance.now() - started) };
    }
    out.candidates.push(...output.candidates);
    out.notJudged.push(...output.notJudged);
    out.ms += output.ms;
    out.ran.push({ probe: probe.id, family: ctx.family.id, ran: true, ms: output.ms, candidates: output.candidates.length, notJudged: output.notJudged.length });
  }
  return out;
}
