// Hand-built surface truth (design-pr9.md 7.2 G9-01, G9-03, G9-15): the pinned CLI and MCP sources of
// bench/data/corpus/handbuilt.lock.json, the four known items of wire/surface/known.json and the
// hosted-only servers of wire/surface/hosted.json. A run gives one audit-surface report per surface;
// this file only reads the label files and scores the reports. Nothing here clones or connects.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "../../../src/findings/index.js";

/** The part of src/surface-audit's SurfaceAuditReport this file reads (bench imports only the kernel from src). */
export interface SurfaceReportShape {
  audited: boolean;
  notAudited?: { code: string; detail: string };
  findings: ReadonlyArray<Pick<Finding, "code" | "kind">>;
  facts: ReadonlyArray<Pick<Finding, "code" | "kind">>;
}

export const HANDBUILT_LOCK = "corpus/handbuilt.lock.json";
export const SURFACE_KNOWN = "labels/wire/surface/known.json";
export const SURFACE_HOSTED = "labels/wire/surface/hosted.json";

export interface PinnedSurface {
  org: string;
  label: string;
  kind: "cli" | "mcp";
  repo: string;
  sha: string;
  dir?: string;
}
export interface HostedSurface {
  id: string;
  org: string;
  label: string;
  kind: "mcp";
  repo: string;
  sha: string | null;
  url: string | null;
  expect: { audited: false; reason: "hosted-no-source-no-token"; findings: 0 };
}
export interface KnownItem {
  id: string;
  surface?: PinnedSurface | { kind: "cli" | "mcp"; label: string; repo: string; sha: string; dir?: string };
  surfaces?: Array<{ kind: "cli" | "mcp"; label: string; repo: string; sha: string; dir?: string }>;
  expect: { code: string; kind: string };
}

function readJson<T>(path: string): T | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : undefined;
}

/** dataDir is bench/data. */
export function readHandbuilt(dataDir: string): { sources: PinnedSurface[]; hosted: HostedSurface[] } | undefined {
  return readJson(join(dataDir, HANDBUILT_LOCK));
}
export function readKnown(dataDir: string): { items: KnownItem[] } | undefined {
  return readJson(join(dataDir, SURFACE_KNOWN));
}
export function readHosted(dataDir: string): { items: HostedSurface[] } | undefined {
  return readJson(join(dataDir, SURFACE_HOSTED));
}

/** The key a runner files a report under: repo, folder and sha. */
export function surfaceKey(surface: { repo: string; sha: string | null; dir?: string }): string {
  return `${surface.repo}#${surface.dir ?? ""}@${surface.sha ?? "hosted"}`;
}

export type Reports = ReadonlyMap<string, SurfaceReportShape | undefined>;

/** G9-01: pinned sources whose report says audited. A missing report is not audited. */
export function scoreAudited(sources: readonly PinnedSurface[], reports: Reports): { sources: number; audited: number; notAudited: Array<{ key: string; why: string }> } {
  const notAudited: Array<{ key: string; why: string }> = [];
  let audited = 0;
  for (const source of sources) {
    const key = surfaceKey(source);
    const report = reports.get(key);
    if (report?.audited) audited += 1;
    else notAudited.push({ key, why: report ? `${report.notAudited?.code ?? "not audited"}: ${report.notAudited?.detail ?? ""}`.trim() : "no report" });
  }
  return { sources: sources.length, audited, notAudited };
}

/** G9-03: an item is met when every one of its surfaces reports a finding or fact of the expected kind. */
export function scoreKnown(items: readonly KnownItem[], reports: Reports): { items: number; met: number; missed: string[] } {
  const missed: string[] = [];
  for (const item of items) {
    const surfaces = item.surfaces ?? (item.surface ? [item.surface] : []);
    const ok = surfaces.length > 0 && surfaces.every((surface) => {
      const report = reports.get(surfaceKey(surface));
      return [...(report?.findings ?? []), ...(report?.facts ?? [])].some((finding) => finding.kind === item.expect.kind || finding.code === item.expect.code);
    });
    if (!ok) missed.push(item.id);
  }
  return { items: items.length, met: items.length - missed.length, missed };
}

/** G9-15: a hosted item is met when it is reported not audited with the hosted reason and no finding. */
export function scoreHosted(items: readonly HostedSurface[], reports: Reports): { items: number; met: number; missed: string[] } {
  const missed = items
    .filter((item) => {
      const report = reports.get(surfaceKey(item));
      return !(report && !report.audited && report.notAudited?.code === item.expect.reason && report.findings.length === 0);
    })
    .map((item) => item.id);
  return { items: items.length, met: items.length - missed.length, missed };
}
