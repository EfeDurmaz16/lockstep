// read truth: the findings of `lockstep read <source> --spec <file> --claims --json` (schema
// lockstep.read/v1: model, claims, findings) for `bench truth`, as tools/adapt.ts and tools/fleet.ts
// turn their reports. Bench measuring code may not import src/read, so the shape of the JSON is
// written here as the part this file reads, and every finding is checked against the kernel: a
// well-formed Finding, a fingerprint the kernel recomputes, and a kind and evidence class that
// src/read/claims/findings.ts emits. not-judged is a fact about the reading (blame input), not a
// drift claim: it is scored, never exported to precision.json (READ_FACT_KINDS).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fingerprint, isFinding, type Blame, type EvidenceClass, type Finding } from "../../../src/findings/index.js";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { pinnedSource } from "../../core/sources.js";
import { cliToolRunner } from "../../core/tools.js";
import type { BenchEnv } from "../../core/types.js";
import type { ScoredFinding, TruthOutput } from "../types.js";

export const READ_SCHEMA = "lockstep.read/v1";
/** `lockstep read` builds its findings with tool "routes" (src/commands/read.ts findingsOf). */
export const READ_TOOL = "routes";
export const READ_NOT_JUDGED = "not-judged";
/** Kinds that are fact rows: scored, never exported to precision.json. */
export const READ_FACT_KINDS: readonly string[] = [READ_NOT_JUDGED];

/** The finding's own classes, from a fact's provenance (design 2.8): observed, manifest, resolved, dialect. */
const FACT_CLASSES: readonly EvidenceClass[] = ["executed-wire", "registry-fact", "static-resolved", "static-lexical"];

/** Each kind src/read/claims/findings.ts emits, with the evidence classes it can carry. */
export const READ_KIND_CLASSES: Readonly<Record<string, readonly EvidenceClass[]>> = {
  "missing-in-sdk": ["absence-proof"],
  "verb-drift": FACT_CLASSES,
  "prefix-drift": FACT_CLASSES,
  "path-drift": FACT_CLASSES,
  "param-drift": FACT_CLASSES,
  "sdk-only": FACT_CLASSES,
  undocumented: FACT_CLASSES,
  [READ_NOT_JUDGED]: ["inferred"],
};

/** The part of a lockstep.read/v1 document this file reads. */
export interface ReadReport {
  schema: typeof READ_SCHEMA;
  model: { label: string; kind: string };
  claims?: { judged: boolean };
  findings?: unknown[];
}

export class ReadReportError extends Error {}

function readFinding(row: unknown, index: number): ScoredFinding {
  if (!isFinding(row)) throw new ReadReportError(`findings[${index}] is not a kernel Finding`);
  const finding: Finding = row;
  if (finding.tool !== READ_TOOL) throw new ReadReportError(`findings[${index}]: tool ${finding.tool}, lockstep read emits ${READ_TOOL}`);
  const classes = READ_KIND_CLASSES[finding.kind];
  if (!classes) throw new ReadReportError(`findings[${index}]: kind ${finding.kind} is not a reader kind`);
  if (!classes.includes(finding.evidenceClass)) throw new ReadReportError(`findings[${index}]: ${finding.kind} never carries evidence class ${finding.evidenceClass}`);
  const kernel = fingerprint(finding);
  if (kernel !== finding.fingerprint) throw new ReadReportError(`findings[${index}]: fingerprint ${finding.fingerprint} is not the kernel's ${kernel}`);
  const { code, kind, blame, subject, operationKey, anchors, severity, evidenceClass } = finding;
  return { tool: READ_TOOL, code, kind, blame, subject, ...(operationKey !== undefined ? { operationKey } : {}), ...(anchors ? { anchors } : {}), severity, evidenceClass, fingerprint: kernel };
}

/**
 * The findings of one `lockstep read --claims --json` document. A document of another schema, or a
 * finding the reader cannot have written, throws: a recorded output that does not parse is a broken
 * input, never zero findings. A read without --claims has no findings and gives none.
 */
export function readFindings(json: unknown): ScoredFinding[] {
  const doc = json as Partial<ReadReport> | undefined;
  if (!doc || typeof doc !== "object" || doc.schema !== READ_SCHEMA) throw new ReadReportError(`not a ${READ_SCHEMA} document`);
  if (doc.findings === undefined) return [];
  if (!Array.isArray(doc.findings)) throw new ReadReportError("findings is not an array");
  return doc.findings.map(readFinding);
}

// ------------------------------------------------------------------------------------------------
// wire/reader/claims-checked: the hand-checked sample
// ------------------------------------------------------------------------------------------------

/** One hand-checked row as the label file records the finding it judged. */
export interface CheckedRow {
  id: string;
  source: string;
  kind: string;
  evidenceClass: EvidenceClass;
  fingerprint: string;
  operationKey?: string;
}

/** Blame of a reader finding against a spec, the only reference the hand check used (findings.ts claimToFinding). */
function specBlame(kind: string): Blame {
  if (kind === "sdk-only") return "spec";
  if (kind === "undocumented") return "docs";
  if (kind === READ_NOT_JUDGED) return "input";
  return "sdk";
}

/**
 * The findings a hand-checked sample judged, rebuilt from its rows: the recorded output of the set.
 * The sample was drawn from the findings `lockstep read --claims --json` showed at the labeled build,
 * so the shown findings of a sampled case are exactly its rows. A row records kind, evidence class,
 * fingerprint and operation; code and blame follow from the kind on a spec reference. Severity,
 * subject and anchors are not recorded: severity is "info" and subject names the source, and no
 * label of the set matches on them (its labels match on fingerprint). Recall in this mode is 1 by
 * construction; only the live run measures recall.
 */
export function checkedFindings(rows: readonly CheckedRow[]): ScoredFinding[] {
  return rows.map((row) => {
    if (!READ_KIND_CLASSES[row.kind]?.includes(row.evidenceClass)) throw new ReadReportError(`${row.id}: ${row.kind} at ${row.evidenceClass} is not a reader finding`);
    if (!/^lsf_[0-9a-f]{16}$/.test(row.fingerprint)) throw new ReadReportError(`${row.id}: fingerprint ${row.fingerprint} is not a kernel fingerprint`);
    return {
      tool: READ_TOOL,
      code: `LS-ROUTES-${row.kind.toUpperCase()}` as const,
      kind: row.kind,
      blame: specBlame(row.kind),
      subject: `sdk:${row.source}`,
      ...(row.operationKey ? { operationKey: row.operationKey } : {}),
      severity: "info",
      evidenceClass: row.evidenceClass,
      fingerprint: row.fingerprint,
    };
  });
}

// ------------------------------------------------------------------------------------------------
// live: lockstep read on each sampled source at its pinned commit, against its pinned spec
// ------------------------------------------------------------------------------------------------

export interface ReadCase {
  /** The label case id. */
  id: string;
  /** owner/repo@sha, or a fleets.lock.json source (its repo, its label, or org/label). */
  source: string;
  /** A spec id of the bench spec lock, or a path (absolute or under the repo root). */
  spec: string;
}

interface FleetLock {
  orgs: Array<{ org: string; sources: Array<{ label: string; repo: string; sha: string }> }>;
}

/** The repo and commit of a source, or why there is none. */
export function pinOf(source: string, lock: FleetLock): { repo: string; sha: string } | { missing: string } {
  const at = /^([\w.-]+\/[\w.-]+)@([0-9a-f]{40})$/.exec(source);
  if (at) return { repo: at[1]!, sha: at[2]! };
  const hits = lock.orgs.flatMap((org) => org.sources.filter((row) => row.repo === source || row.label === source || `${org.org}/${row.label}` === source));
  const pins = [...new Map(hits.map((row) => [`${row.repo}@${row.sha}`, row])).values()];
  if (pins.length === 1) return { repo: pins[0]!.repo, sha: pins[0]!.sha };
  return { missing: pins.length ? `${source} names ${pins.length} pinned sources in fleets.lock.json` : `${source} is not pinned in fleets.lock.json` };
}

async function specPath(env: BenchEnv, spec: string): Promise<string | { missing: string }> {
  const path = isAbsolute(spec) ? spec : join(env.repoRoot, spec);
  if (existsSync(path)) return path;
  try {
    return await ensureSpec(spec, env.cacheDir, env.repoRoot);
  } catch (error) {
    return { missing: error instanceof SpecNotPinned ? error.message : String(error) };
  }
}

/**
 * The build under test's `lockstep read --claims --json` on every case, the command the hand check
 * judged. A case whose source or spec cannot be had keeps no output (its labels count as missed,
 * never as found); a run that prints no lockstep.read/v1 JSON keeps a note.
 */
export async function readLive(env: BenchEnv, cases: readonly ReadCase[], read: (json: unknown) => ScoredFinding[] = readFindings): Promise<Map<string, TruthOutput>> {
  const lock = JSON.parse(readFileSync(join(env.repoRoot, "bench", "data", "corpus", "fleets.lock.json"), "utf8")) as FleetLock;
  const out = new Map<string, TruthOutput>();
  const root = join(env.cacheDir, "truth-live");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "read-"));
  try {
    for (const row of cases) {
      const pin = pinOf(row.source, lock);
      if ("missing" in pin) {
        out.set(row.id, { note: pin.missing });
        continue;
      }
      const spec = await specPath(env, row.spec);
      if (typeof spec !== "string") {
        out.set(row.id, { note: spec.missing });
        continue;
      }
      let local: string;
      try {
        local = await pinnedSource(env.cacheDir, pin.repo, pin.sha);
      } catch (error) {
        out.set(row.id, { note: `could not fetch ${pin.repo}@${pin.sha}: ${error instanceof Error ? error.message : String(error)}` });
        continue;
      }
      const cwd = mkdtempSync(join(dir, "case-"));
      const tmp = join(cwd, ".tmp");
      mkdirSync(tmp, { recursive: true });
      const result = await cliToolRunner(env.lockstepCli).run("read", [local, "--spec", spec, "--claims", "--json"], { cwd, env: { TMPDIR: tmp }, timeoutMs: 600_000 });
      let json: unknown;
      try {
        json = result.json();
      } catch {
        out.set(row.id, { note: `read exit ${result.exit}, no JSON` });
        continue;
      }
      out.set(row.id, { findings: read(json) });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}
