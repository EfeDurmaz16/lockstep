// The fleet matrix: operation by surface, with no spec required.
//
// A surface is one SDK, the docs, or a spec. Every surface is reduced to a set
// of routes (verb + path shape); the matrix says which surface has which route,
// and the findings name the disagreements with file:line evidence on each side.
import type { DocsExtraction } from "./docs.js";
import { paramKey, pathShape } from "../match/route.js";
import type { ReleaseInfo } from "./registry.js";
import type { LanguageId } from "../lang.js";
import type { ExtractionConfidence, HttpVerb, PackageIdentity, RouteExtraction } from "./types.js";

export interface Evidence {
  surface: string;
  /** File path inside the surface, or the docs URL. */
  file: string;
  line: number;
  /** SDK method, or the docs snippet. */
  where?: string;
  /** Docs only: the nearest heading or id, used instead of the line in HTML. */
  anchor?: string;
  /** Docs only: the endpoint was read from the middle of a sentence, not a sample, heading or table. */
  prose?: boolean;
}

/** file:line, or file and its anchor for HTML docs, where a minified page puts everything on one line. */
export function evidenceLocation(evidence: Pick<Evidence, "file" | "line" | "anchor">): string {
  if (evidence.anchor) return `${evidence.file} ${evidence.anchor}`;
  return evidence.line > 0 ? `${evidence.file}:${evidence.line}` : evidence.file;
}

export interface Surface {
  id: string;
  kind: "sdk" | "docs" | "spec";
  label: string;
  source: string;
  languages: LanguageId[];
  operations: number;
  /** Prefix shared by this surface's routes that was removed before comparing, for example /v1. */
  basePath?: string;
  package?: PackageIdentity;
  release?: ReleaseInfo;
  lastCommit?: string;
  /** Days between this SDK's latest release and the newest release in the fleet. */
  releaseLagDays?: number;
  /** Days between the latest release and the report date. */
  releaseAgeDays?: number;
  /** Days of commits after the latest release, when the source is a git checkout. */
  unreleasedDays?: number;
  confidence?: SurfaceConfidence;
  /**
   * False when this surface is left out of every route comparison: nothing was read from it, its
   * extraction confidence is low, or it reads far fewer operations than the rest of the fleet. Its
   * column stays in the matrix; no missing, only-in, verb or parameter finding is built from it.
   */
  judged: boolean;
  /** Why the surface was not judged. */
  notJudged?: string;
}

export type SurfaceConfidence = Pick<ExtractionConfidence, "ratio" | "level" | "extracted" | "unparsed"> & Partial<Pick<ExtractionConfidence, "readRatio" | "methodRatio" | "basis">>;

/** A surface reading fewer operations than this share of the fleet's median is not judged. */
export const THIN_SURFACE_SHARE = 0.3;

export interface MatrixCell {
  present: boolean;
  /** Named path as this surface writes it. */
  path?: string;
  evidence: Evidence[];
  query: string[];
  body: string[];
  /** True when the parameter lists are complete enough to compare. */
  paramsKnown: boolean;
}

export interface MatrixRow {
  verb: HttpVerb;
  /** Representative named path. */
  path: string;
  shape: string;
  cells: Record<string, MatrixCell>;
  presentIn: string[];
  missingIn: string[];
}

export type FindingKind =
  | "verb-drift"
  | "prefix-drift"
  | "missing-in-sdk"
  | "undocumented"
  | "sdk-only"
  | "param-drift"
  | "unreleased-changes"
  | "stale-release"
  | "not-published"
  | "low-confidence"
  | "not-judged";

export type Severity = "high" | "medium" | "low" | "info";

export interface Finding {
  id: string;
  kind: FindingKind;
  severity: Severity;
  title: string;
  detail: string;
  /** Route shapes this finding covers. Empty for release findings. */
  operations: string[];
  /** Surfaces on the wrong or minority side. */
  surfaces: string[];
  evidence: Evidence[];
  rank: number;
}

export interface FleetReport {
  schema: "lockstep.fleet/v1";
  title: string;
  generatedAt: string;
  /** What the matrix treats as the reference: a spec, the docs, or the majority of SDKs. */
  reference: "spec" | "docs" | "majority";
  surfaces: Surface[];
  matrix: MatrixRow[];
  findings: Finding[];
  summary: {
    verdict: "no-drift" | "drift" | "cannot-judge";
    reason: string;
    operations: number;
    inEverySurface: number;
    findings: Record<Severity, number>;
  };
  notes: string[];
}

export interface SurfaceInput {
  id: string;
  kind: "sdk" | "docs" | "spec";
  label: string;
  source: string;
  languages?: LanguageId[];
  routes: SurfaceRoute[];
  package?: PackageIdentity;
  release?: ReleaseInfo;
  lastCommit?: string;
  confidence?: SurfaceConfidence;
}

export interface SurfaceRoute {
  verb: HttpVerb;
  path: string;
  query: string[];
  body: string[];
  paramsKnown: boolean;
  file: string;
  line: number;
  where?: string;
  anchor?: string;
  prose?: boolean;
}

export function surfaceFromExtraction(id: string, extraction: RouteExtraction, release?: ReleaseInfo): SurfaceInput {
  return {
    id,
    kind: "sdk",
    label: extraction.label,
    source: extraction.source,
    languages: extraction.languages,
    routes: extraction.callSites.map((site) => ({
      verb: site.verb,
      path: site.path,
      query: site.query,
      body: site.body,
      paramsKnown: site.paramsEvidence !== "none" && !site.paramsOpen,
      file: site.file,
      line: site.line,
      where: site.method,
    })),
    ...(extraction.package ? { package: extraction.package } : {}),
    ...(release ? { release } : {}),
    ...(extraction.lastCommit ? { lastCommit: extraction.lastCommit } : {}),
    confidence: extraction.confidence,
  };
}

export function surfaceFromDocs(docs: DocsExtraction): SurfaceInput {
  // Samples that name another host (a webhook target in an example) are not this API.
  const counts = new Map<string, number>();
  for (const endpoint of docs.endpoints) if (endpoint.host) counts.set(endpoint.host, (counts.get(endpoint.host) ?? 0) + 1);
  const mainHost = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return {
    id: "docs",
    kind: "docs",
    label: "docs",
    source: docs.source,
    routes: docs.endpoints
      .filter((endpoint) => !endpoint.host || endpoint.host === mainHost)
      .map((endpoint) => ({
        verb: endpoint.verb,
        path: endpoint.path,
        query: endpoint.query,
        body: endpoint.body,
        paramsKnown: false,
        file: endpoint.file,
        line: endpoint.line,
        where: endpoint.snippet,
        ...(endpoint.anchor ? { anchor: endpoint.anchor } : {}),
        ...(endpoint.context === "prose" ? { prose: true } : {}),
      })),
  };
}

const VERSION_SEGMENT = /^(v\d+(\.\d+)?|api)$/i;

/** A leading /v1 (or /api) that at least 80% of a surface's routes share is the base path, not part of the route. */
function basePathOf(routes: SurfaceRoute[]): string | undefined {
  if (routes.length < 3) return undefined;
  const counts = new Map<string, number>();
  for (const route of routes) {
    const first = route.path.split("/")[1] ?? "";
    if (VERSION_SEGMENT.test(first) && route.path.split("/").length > 2) counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] / routes.length >= 0.8 ? `/${best[0]}` : undefined;
}

function days(from: string, to: string): number {
  return Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000);
}

function dateOnly(iso: string | undefined): string {
  return iso ? new Date(iso).toISOString().slice(0, 10) : "unknown";
}

/** The reader's answers, asked by buildFleet when given (design section 6). Without them the older rules apply. */
export interface FleetReaderHooks {
  judged(surfaceId: string): { judged: true } | { judged: false; reason: string };
  /** Asked for each (judged SDK surface, operation shape) the matrix would report as missing. */
  absent(surfaceId: string, shape: string): "proven" | "unproven";
  /** False when the docs or consensus reference is too thin for `undocumented` and `sdk-only` findings. */
  referenceCovers(): boolean;
}

export interface FleetOptions {
  title?: string;
  /** Report date; injectable so tests and reruns are reproducible. */
  now?: Date;
  /** A release this many days behind the newest one in the fleet is reported. Default 365. */
  staleDays?: number;
  notes?: string[];
  reader?: FleetReaderHooks;
}

const SEVERITY_WEIGHT: Record<Severity, number> = { high: 3000, medium: 2000, low: 1000, info: 0 };
const KIND_WEIGHT: Record<FindingKind, number> = {
  "verb-drift": 500,
  "prefix-drift": 450,
  "missing-in-sdk": 400,
  "param-drift": 300,
  undocumented: 250,
  "unreleased-changes": 200,
  "stale-release": 150,
  "sdk-only": 100,
  "not-published": 50,
  "low-confidence": 40,
  "not-judged": 60,
};

function resourceOf(shape: string): string {
  const path = shape.split(" ")[1] ?? "/";
  const segments = path.split("/").filter((segment) => segment && segment !== "{}");
  return `/${segments[0] ?? ""}`;
}

function listLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

export function buildFleet(inputs: SurfaceInput[], options: FleetOptions = {}): FleetReport {
  const now = options.now ?? new Date();
  const staleDays = options.staleDays ?? 365;
  const notes = [...(options.notes ?? [])];

  // 1. Normalize every surface's routes: strip the shared base path, key by verb + shape.
  const surfaces: Surface[] = [];
  const perSurface = new Map<string, Map<string, SurfaceRoute[]>>();
  for (const input of inputs) {
    const base = basePathOf(input.routes);
    const byShape = new Map<string, SurfaceRoute[]>();
    for (const route of input.routes) {
      const path = base && route.path.startsWith(`${base}/`) ? route.path.slice(base.length) : route.path;
      const shape = `${route.verb} ${pathShape(path)}`;
      const list = byShape.get(shape) ?? [];
      list.push({ ...route, path });
      byShape.set(shape, list);
    }
    perSurface.set(input.id, byShape);
    surfaces.push({
      id: input.id,
      kind: input.kind,
      label: input.label,
      source: input.source,
      languages: input.languages ?? [],
      operations: byShape.size,
      ...(base ? { basePath: base } : {}),
      ...(input.package ? { package: input.package } : {}),
      ...(input.release ? { release: input.release } : {}),
      ...(input.lastCommit ? { lastCommit: input.lastCommit } : {}),
      ...(input.confidence ? { confidence: input.confidence } : {}),
      judged: true,
    });
  }

  // 2. Docs samples use example values where SDKs have a parameter (/system/plan/FREE vs
  //    /system/plan/{plan}). When a docs-only shape matches exactly one SDK shape that way, join them.
  const sdkShapes = new Set<string>();
  for (const surface of surfaces) if (surface.kind !== "docs") for (const shape of perSurface.get(surface.id)!.keys()) sdkShapes.add(shape);
  for (const surface of surfaces.filter((entry) => entry.kind === "docs")) {
    const routes = perSurface.get(surface.id)!;
    for (const [shape, list] of [...routes.entries()]) {
      if (sdkShapes.has(shape)) continue;
      const [verb, path = ""] = shape.split(" ");
      const segments = path.split("/");
      const matches = [...sdkShapes].filter((candidate) => {
        const [candidateVerb, candidatePath = ""] = candidate.split(" ");
        const other = candidatePath.split("/");
        if (candidateVerb !== verb || other.length !== segments.length) return false;
        let differs = 0;
        for (let index = 0; index < other.length; index += 1) {
          if (other[index] === segments[index]) continue;
          if (other[index] !== "{}") return false;
          differs += 1;
        }
        return differs === 1;
      });
      if (matches.length === 1) {
        routes.delete(shape);
        routes.set(matches[0]!, [...(routes.get(matches[0]!) ?? []), ...list]);
      }
    }
    surface.operations = routes.size;
  }

  // 2b. Which surfaces can be judged. A reader that does not understand an SDK's call style reads
  //     a handful of operations from it; comparing that column would turn every gap into drift.
  const sdkCounts = surfaces.filter((surface) => surface.kind === "sdk").map((surface) => surface.operations).sort((a, b) => a - b);
  const median = sdkCounts.length ? (sdkCounts.length % 2 ? sdkCounts[(sdkCounts.length - 1) / 2]! : (sdkCounts[sdkCounts.length / 2 - 1]! + sdkCounts[sdkCounts.length / 2]!) / 2) : 0;
  const reader = options.reader;
  for (const surface of surfaces) {
    const verdict = reader && surface.kind === "sdk" ? reader.judged(surface.id) : undefined;
    if (verdict && !verdict.judged) surface.notJudged = `not judged: ${verdict.reason}`;
    else if (surface.operations === 0) surface.notJudged = "no routes could be read from it";
    else if (!reader && surface.kind === "sdk" && surface.confidence?.level === "low") {
      surface.notJudged = `extraction confidence is low: ${surface.confidence.basis ?? `${surface.confidence.unparsed} call site(s) could not be read`}`;
    } else if (!reader && surface.kind === "sdk" && sdkCounts.length >= 2 && surface.operations < THIN_SURFACE_SHARE * median) {
      surface.notJudged = `it reads ${surface.operations} operation(s) against a fleet median of ${median}, which is more likely a call style the reader misses than a smaller SDK`;
    }
    surface.judged = surface.notJudged === undefined;
  }
  const byIdEarly = new Map(surfaces.map((surface) => [surface.id, surface]));
  const isJudged = (id: string): boolean => byIdEarly.get(id)?.judged ?? false;

  // 3. The matrix.
  const allShapes = new Set<string>();
  for (const routes of perSurface.values()) for (const shape of routes.keys()) allShapes.add(shape);
  const matrix: MatrixRow[] = [...allShapes]
    .sort((a, b) => a.split(" ")[1]!.localeCompare(b.split(" ")[1]!) || a.localeCompare(b))
    .map((shape) => {
      const cells: Record<string, MatrixCell> = {};
      const presentIn: string[] = [];
      const missingIn: string[] = [];
      let path = "";
      for (const surface of surfaces) {
        const list = perSurface.get(surface.id)!.get(shape);
        if (!list) {
          cells[surface.id] = { present: false, evidence: [], query: [], body: [], paramsKnown: false };
          missingIn.push(surface.id);
          continue;
        }
        presentIn.push(surface.id);
        // Prefer an SDK's parameter names over the docs' for the row label.
        if (!path || (surface.kind === "sdk" && !path.includes("{"))) path = list[0]!.path;
        cells[surface.id] = {
          present: true,
          path: list[0]!.path,
          evidence: list.map((route) => ({ surface: surface.id, file: route.file, line: route.line, ...(route.where ? { where: route.where } : {}), ...(route.anchor ? { anchor: route.anchor } : {}), ...(route.prose ? { prose: true } : {}) })),
          query: [...new Set(list.flatMap((route) => route.query))],
          body: [...new Set(list.flatMap((route) => route.body))],
          paramsKnown: list.every((route) => route.paramsKnown),
        };
      }
      return { verb: shape.split(" ")[0] as HttpVerb, path, shape, cells, presentIn, missingIn };
    });

  const byId = new Map(surfaces.map((surface) => [surface.id, surface]));
  const label = (id: string): string => byId.get(id)?.label ?? id;
  const judgedSurfaces = surfaces.filter((surface) => surface.judged);
  const sdks = judgedSurfaces.filter((surface) => surface.kind === "sdk");
  const reference: FleetReport["reference"] = judgedSurfaces.some((surface) => surface.kind === "spec") ? "spec" : judgedSurfaces.some((surface) => surface.kind === "docs") ? "docs" : "majority";
  const referenceIds = judgedSurfaces.filter((surface) => surface.kind === reference).map((surface) => surface.id);
  const findings: Omit<Finding, "id" | "rank">[] = [];
  const consumed = new Set<string>();
  // Route findings see only judged surfaces; rows that only an unjudged surface has drop out.
  const judgedRows: MatrixRow[] = matrix
    .map((row) => ({ ...row, presentIn: row.presentIn.filter(isJudged), missingIn: row.missingIn.filter(isJudged) }))
    .filter((row) => row.presentIn.length > 0);
  const rowByShape = new Map(judgedRows.map((row) => [row.shape, row]));

  // 4a. Prefix drift: /v1/user/logout in one place, /user/logout in the others.
  for (const row of judgedRows) {
    const [, path = ""] = row.shape.split(" ");
    const first = path.split("/")[1] ?? "";
    if (!VERSION_SEGMENT.test(first)) continue;
    const twin = rowByShape.get(`${row.verb} ${path.slice(first.length + 1)}`);
    if (!twin) continue;
    const offenders = row.presentIn;
    const others = twin.presentIn.filter((id) => !offenders.includes(id));
    if (others.length === 0) continue;
    consumed.add(row.shape);
    const onlyDocs = offenders.every((id) => byId.get(id)!.kind === "docs");
    // Say how many routes of each offender carry the prefix, counted, not assumed.
    const carrying = offenders.map((id) => ({ id, count: judgedRows.filter((other) => other.presentIn.includes(id) && (other.shape.split(" ")[1] ?? "").startsWith(`/${first}/`)).length }));
    const prefixCount = carrying.every((entry) => entry.count === 1)
      ? `It is the only route of ${listLabels(offenders.map(label))} that carries that prefix`
      : `${listLabels(carrying.map((entry) => `${label(entry.id)} carries it on ${entry.count} route(s)`))}`;
    findings.push({
      kind: "prefix-drift",
      severity: onlyDocs ? "low" : "high",
      title: `${listLabels(offenders.map(label))} ${offenders.length > 1 ? "use" : "uses"} ${row.verb} ${row.path}; ${listLabels(others.map(label))} ${others.length > 1 ? "use" : "uses"} ${twin.path}`,
      detail: `The same operation is written with and without the /${first} prefix. ${prefixCount}, so one of the two URLs is likely wrong for the configured base URL.`,
      operations: [row.shape, twin.shape],
      surfaces: offenders,
      evidence: [...offenders.flatMap((id) => row.cells[id]!.evidence), ...others.flatMap((id) => twin.cells[id]!.evidence.slice(0, 1))],
    });
    // The twin row is the same disagreement seen from the other side; it gets no finding of its own.
    consumed.add(twin.shape);
  }

  // 4b. Verb drift: two surfaces reach the same path with different verbs, and neither has the other's.
  const byPath = new Map<string, MatrixRow[]>();
  for (const row of judgedRows) {
    if (consumed.has(row.shape)) continue;
    const path = row.shape.split(" ")[1]!;
    byPath.set(path, [...(byPath.get(path) ?? []), row]);
  }
  for (const [path, rows] of byPath) {
    if (rows.length < 2) continue;
    const verbsOf = (id: string): string => rows.filter((row) => row.presentIn.includes(id)).map((row) => row.verb).sort().join("+");
    const groups = new Map<string, string[]>();
    for (const surface of judgedSurfaces) {
      const verbs = verbsOf(surface.id);
      if (verbs) groups.set(verbs, [...(groups.get(verbs) ?? []), surface.id]);
    }
    const sets = [...groups.keys()].map((key) => new Set(key.split("+")));
    let conflict: [string, string] | undefined;
    const keys = [...groups.keys()];
    for (let a = 0; a < sets.length && !conflict; a += 1) {
      for (let b = a + 1; b < sets.length; b += 1) {
        const onlyA = [...sets[a]!].some((verb) => !sets[b]!.has(verb));
        const onlyB = [...sets[b]!].some((verb) => !sets[a]!.has(verb));
        // When some surface has verbs from both sides, both operations exist and the two
        // surfaces are each just incomplete. That is a presence gap, not a verb disagreement.
        const aOnly = [...sets[a]!].filter((verb) => !sets[b]!.has(verb));
        const bOnly = [...sets[b]!].filter((verb) => !sets[a]!.has(verb));
        const bothExist = sets.some((set) => aOnly.some((verb) => set.has(verb)) && bOnly.some((verb) => set.has(verb)));
        if (onlyA && onlyB && !bothExist) {
          conflict = [keys[a]!, keys[b]!];
          break;
        }
      }
    }
    if (!conflict) continue;
    const [left, right] = conflict;
    const sides = [left, right].sort((a, b) => groups.get(b)!.length - groups.get(a)!.length);
    const minority = groups.get(sides[1]!)!;
    const involved = rows.filter((row) => [...sides[0]!.split("+"), ...sides[1]!.split("+")].includes(row.verb) && !(sides[0]!.split("+").includes(row.verb) && sides[1]!.split("+").includes(row.verb)));
    for (const row of involved) consumed.add(row.shape);
    findings.push({
      kind: "verb-drift",
      severity: "high",
      title: `${rows[0]!.path}: ${listLabels(groups.get(sides[0]!)!.map(label))} ${groups.get(sides[0]!)!.length > 1 ? "send" : "sends"} ${sides[0]!.replace(/\+/g, " and ")}, ${listLabels(minority.map(label))} ${minority.length > 1 ? "send" : "sends"} ${sides[1]!.replace(/\+/g, " and ")}`,
      detail: `Surfaces disagree on the HTTP verb for ${path}. One live request settles which side the API accepts; until then at least one of them is calling an endpoint that may not exist.`,
      operations: involved.map((row) => row.shape),
      surfaces: minority,
      evidence: involved.flatMap((row) => row.presentIn.flatMap((id) => row.cells[id]!.evidence.slice(0, 1))),
    });
  }

  // 4c. Presence: grouped by resource and by the set of surfaces that lack the routes.
  interface Bucket { kind: FindingKind; severity: Severity; rows: MatrixRow[]; surfaces: string[]; resource: string; }
  const buckets = new Map<string, Bucket>();
  // With the reader, an SDK lacks a route only when its absence is proven; the rest are counted per surface.
  const unproven = new Map<string, string[]>();
  const proven = (id: string, row: MatrixRow): boolean => {
    if (reader!.absent(id, row.shape) === "proven") return true;
    unproven.set(id, [...(unproven.get(id) ?? []), row.shape]);
    return false;
  };
  const put = (kind: FindingKind, severity: Severity, row: MatrixRow, all: string[]): void => {
    const ids = kind === "missing-in-sdk" && reader ? all.filter((id) => proven(id, row)) : all;
    if (ids.length === 0 || (reader && (kind === "undocumented" || kind === "sdk-only") && !reader.referenceCovers())) return;
    const resource = resourceOf(row.shape);
    const key = `${kind}|${severity}|${ids.join(",")}|${resource}`;
    const bucket = buckets.get(key) ?? { kind, severity, rows: [], surfaces: ids, resource };
    bucket.rows.push(row);
    buckets.set(key, bucket);
  };
  const docsCoverage = reference === "docs" && judgedRows.length > 0 ? judgedRows.filter((row) => referenceIds.some((id) => row.presentIn.includes(id))).length / judgedRows.length : 1;
  if (reference === "docs" && docsCoverage < 0.3) notes.push(`The docs surface lists only ${Math.round(docsCoverage * 100)}% of the operations the SDKs call, so "undocumented" findings are reported at low severity. The docs source is probably incomplete.`);
  for (const row of judgedRows) {
    if (consumed.has(row.shape)) continue;
    const sdkPresent = sdks.filter((sdk) => row.presentIn.includes(sdk.id)).map((sdk) => sdk.id);
    const sdkMissing = sdks.filter((sdk) => row.missingIn.includes(sdk.id)).map((sdk) => sdk.id);
    const inReference = referenceIds.some((id) => row.presentIn.includes(id));
    if (reference !== "majority") {
      // A route the docs only mention in a sentence ("We removed GET /legacy/users") is weak evidence.
      const onlyProse = reference === "docs" && referenceIds.every((id) => !row.cells[id]?.present || row.cells[id]!.evidence.every((item) => item.prose));
      if (inReference && sdkMissing.length > 0) put("missing-in-sdk", onlyProse ? "low" : sdkPresent.length === 0 ? "high" : "medium", row, sdkMissing);
      else if (!inReference && sdkPresent.length > 0) {
        if (sdkPresent.length >= 2 || sdks.length === 1) put("undocumented", docsCoverage < 0.3 ? "low" : "medium", row, sdkPresent);
        else put("sdk-only", "low", row, sdkPresent);
      }
      continue;
    }
    if (sdkMissing.length === 0) continue;
    if (sdks.length === 2) put("missing-in-sdk", "medium", row, sdkMissing);
    else if (sdkPresent.length === 1) put("sdk-only", "low", row, sdkPresent);
    else put("missing-in-sdk", sdkPresent.length * 2 >= sdks.length ? "medium" : "low", row, sdkMissing);
  }
  for (const bucket of buckets.values()) {
    const count = bucket.rows.length;
    const ops = count === 1 ? `${bucket.rows[0]!.verb} ${bucket.rows[0]!.path}` : `${bucket.resource}: ${count} operations`;
    const names = listLabels(bucket.surfaces.map(label));
    const everySdk = bucket.surfaces.length === sdks.length && sdks.length > 1;
    let title: string;
    let detail: string;
    if (bucket.kind === "missing-in-sdk") {
      const source = reference === "majority" ? "other SDKs" : reference === "docs" ? "the docs" : "the spec";
      title = `${ops} in ${source}, missing in ${everySdk ? "every SDK" : names}`;
      detail = everySdk ? `${source === "the docs" ? "The docs document" : `${source[0]!.toUpperCase()}${source.slice(1)} declare`} ${count === 1 ? "this operation" : "these operations"} and no SDK can call ${count === 1 ? "it" : "them"}. Users of every SDK have to write raw HTTP.` : `${names} ${bucket.surfaces.length > 1 ? "have" : "has"} no call site for ${count === 1 ? "this operation" : "these operations"}, which ${source} ${reference === "majority" ? "implement" : "declare"}.`;
    } else if (bucket.kind === "undocumented") {
      title = `${ops} called by ${names}, not in ${reference === "docs" ? "the docs" : "the spec"}`;
      detail = `Either ${reference === "docs" ? "the docs are" : "the spec is"} missing ${count === 1 ? "an operation" : "operations"} the API serves, or these SDKs call routes that no longer exist.`;
    } else {
      title = `${ops} only in ${names}`;
      detail = `No other surface has ${count === 1 ? "this route" : "these routes"}. It is either newer than the rest of the fleet or left over from an older API.`;
    }
    findings.push({
      kind: bucket.kind,
      severity: bucket.severity,
      title,
      detail,
      operations: bucket.rows.map((row) => row.shape),
      surfaces: bucket.surfaces,
      evidence: bucket.rows.flatMap((row) => row.presentIn.flatMap((id) => row.cells[id]!.evidence.slice(0, 1))).slice(0, 40),
    });
  }

  // 4d. Parameter names: compared only between SDKs whose lists were read completely.
  for (const row of judgedRows) {
    const known = sdks.filter((sdk) => row.cells[sdk.id]?.present && row.cells[sdk.id]!.paramsKnown);
    if (known.length < 2) continue;
    const names = (id: string): Map<string, string> => new Map([...row.cells[id]!.query, ...row.cells[id]!.body].map((name) => [paramKey(name), name]));
    const union = new Map<string, string>();
    for (const sdk of known) for (const [key, name] of names(sdk.id)) union.set(key, name);
    const differences: string[] = [];
    const off = new Set<string>();
    for (const [key, name] of union) {
      const lacking = known.filter((sdk) => !names(sdk.id).has(key));
      if (lacking.length === 0 || lacking.length === known.length) continue;
      differences.push(`${name} (not in ${listLabels(lacking.map((sdk) => sdk.label))})`);
      for (const sdk of lacking) off.add(sdk.id);
    }
    if (differences.length === 0) continue;
    findings.push({
      kind: "param-drift",
      severity: "medium",
      title: `${row.verb} ${row.path}: parameter names differ between ${listLabels(known.map((sdk) => sdk.label))}`,
      detail: `Parameters sent by some SDKs and not others: ${differences.join("; ")}.`,
      operations: [row.shape],
      surfaces: [...off],
      evidence: known.flatMap((sdk) => row.cells[sdk.id]!.evidence.slice(0, 1)),
    });
  }

  // 4e. Releases: these do not depend on reading routes, so every SDK takes part.
  const allSdks = surfaces.filter((surface) => surface.kind === "sdk");
  const released = allSdks.filter((sdk) => sdk.release?.status === "ok" && sdk.release.releasedAt);
  const newest = released.map((sdk) => sdk.release!.releasedAt!).sort().pop();
  for (const sdk of allSdks) {
    const release = sdk.release;
    if (release?.status === "ok" && release.releasedAt) {
      sdk.releaseAgeDays = days(release.releasedAt, now.toISOString());
      if (newest) sdk.releaseLagDays = days(release.releasedAt, newest);
      if (sdk.lastCommit) {
        const ahead = days(release.releasedAt, sdk.lastCommit);
        if (ahead > 0) sdk.unreleasedDays = ahead;
      }
      if ((sdk.unreleasedDays ?? 0) > 30) {
        findings.push({
          kind: "unreleased-changes",
          severity: "medium",
          title: `${sdk.label}: source is ${sdk.unreleasedDays} days ahead of the last release`,
          detail: `The last commit is dated ${dateOnly(sdk.lastCommit)} but ${release.registry} still serves ${release.latestVersion}, released ${dateOnly(release.releasedAt)}. Users installing from the registry do not get what this report read from source.`,
          operations: [],
          surfaces: [sdk.id],
          evidence: [{ surface: sdk.id, file: release.url, line: 0, where: `${release.latestVersion} released ${dateOnly(release.releasedAt)}` }],
        });
      }
      if ((sdk.releaseLagDays ?? 0) > staleDays) {
        const newestSdk = released.find((entry) => entry.release!.releasedAt === newest);
        findings.push({
          kind: "stale-release",
          severity: (sdk.releaseLagDays ?? 0) > staleDays * 2 ? "medium" : "low",
          title: `${sdk.label}: last release is ${sdk.releaseLagDays} days behind ${newestSdk?.label ?? "the newest SDK"}`,
          detail: `${release.registry} latest is ${release.latestVersion}, released ${dateOnly(release.releasedAt)}. The newest release in this fleet is dated ${dateOnly(newest)}.`,
          operations: [],
          surfaces: [sdk.id],
          evidence: [{ surface: sdk.id, file: release.url, line: 0, where: `${release.latestVersion} released ${dateOnly(release.releasedAt)}` }],
        });
      }
    } else if (release && release.status === "not-found") {
      findings.push({
        kind: "not-published",
        severity: "info",
        title: `${sdk.label}: ${release.name} is not on ${release.registry}`,
        detail: `The manifest names ${release.name}, but the registry has no such package (${release.detail ?? "not found"}). Users can only install this SDK from source.`,
        operations: [],
        surfaces: [sdk.id],
        evidence: [{ surface: sdk.id, file: release.url, line: 0 }],
      });
    }
    const notConfirmed = unproven.get(sdk.id) ?? [];
    if (reader && notConfirmed.length) {
      findings.push({
        kind: "low-confidence",
        severity: "info",
        title: `${notConfirmed.length} operation(s) not confirmed absent in ${sdk.label}`,
        detail: `No request for ${notConfirmed.length === 1 ? "this operation" : "these operations"} was read from ${sdk.label}, but the absence is not proven: a string in the source names the route, or code that could hold it was not read. They are not reported as missing; run lockstep read ${sdk.source} to see what was read.`,
        operations: notConfirmed,
        surfaces: [sdk.id],
        evidence: [],
      });
    } else if (!reader && sdk.judged && sdk.confidence && sdk.confidence.level !== "high" && sdk.confidence.extracted > 0) {
      findings.push({
        kind: "low-confidence",
        severity: "info",
        title: `${sdk.label}: ${sdk.confidence.unparsed} call site(s) could not be read`,
        detail: `Extraction confidence is ${sdk.confidence.level} (${Math.round(sdk.confidence.ratio * 100)}%). Routes reported as missing in this SDK may be among the unread call sites; run lockstep routes on it to see them.`,
        operations: [],
        surfaces: [sdk.id],
        evidence: [],
      });
    }
  }

  for (const surface of surfaces.filter((entry) => !entry.judged)) {
    findings.push({
      kind: "not-judged",
      severity: "info",
      title: `${surface.label}: not compared, ${surface.notJudged}`,
      detail: `No missing, only-in, verb or parameter finding is built from ${surface.label}, so its gaps are not reported as drift. Run lockstep routes ${surface.source} to see what was read and what was not.`,
      operations: [],
      surfaces: [surface.id],
      evidence: [],
    });
  }

  const ranked: Finding[] = findings
    .map((finding) => ({ ...finding, rank: SEVERITY_WEIGHT[finding.severity] + KIND_WEIGHT[finding.kind] + Math.min(finding.operations.length, 50) + Math.min(finding.surfaces.length, 9) }))
    .sort((a, b) => b.rank - a.rank || a.title.localeCompare(b.title))
    .map((finding, index) => ({ id: `F${String(index + 1).padStart(2, "0")}`, ...finding }));

  // 4z. A prefix-drift pair is one operation written two ways (/v1/user/logout in the docs, /user/logout in an
  //     SDK whose /v1 base was stripped): the finding above names the disagreement, and the matrix keeps one row
  //     for the operation, so a surface on either side covers it. Each cell keeps its own surface's spelling.
  const reported = matrix.slice();
  for (const finding of findings) {
    if (finding.kind !== "prefix-drift") continue;
    const [prefixed, plain] = finding.operations;
    const at = reported.findIndex((row) => row.shape === prefixed);
    const twinAt = reported.findIndex((row) => row.shape === plain);
    if (at === -1 || twinAt === -1) continue;
    const row = reported[at]!;
    const twin = reported[twinAt]!;
    const cells: Record<string, MatrixCell> = {};
    for (const surface of surfaces) cells[surface.id] = twin.cells[surface.id]?.present ? twin.cells[surface.id]! : row.cells[surface.id]!;
    const presentIn = surfaces.filter((surface) => cells[surface.id]!.present).map((surface) => surface.id);
    reported[twinAt] = { ...twin, cells, presentIn, missingIn: surfaces.filter((surface) => !cells[surface.id]!.present).map((surface) => surface.id) };
    reported.splice(at, 1);
  }

  // 5. Verdict. Drift found between judged surfaces is drift; "no drift" is only said when every
  //    surface was judged.
  const unjudged = surfaces.filter((surface) => !surface.judged);
  const counts: Record<Severity, number> = { high: 0, medium: 0, low: 0, info: 0 };
  for (const finding of ranked) counts[finding.severity] += 1;
  const drift = counts.high + counts.medium + counts.low;
  const notJudgedText = unjudged.map((surface) => `${surface.label} (${surface.notJudged})`).join("; ");
  let verdict: FleetReport["summary"]["verdict"];
  let reason: string;
  if (judgedSurfaces.length < 2) {
    verdict = "cannot-judge";
    reason = `Only ${judgedSurfaces.length} surface(s) can be compared; a comparison needs at least two.${unjudged.length ? ` Not judged: ${notJudgedText}.` : ""}`;
  } else if (drift > 0) {
    verdict = "drift";
    reason = `${drift} drift finding(s): ${counts.high} high, ${counts.medium} medium, ${counts.low} low.${unjudged.length ? ` Not judged: ${notJudgedText}.` : ""}`;
  } else if (unjudged.length > 0) {
    verdict = "cannot-judge";
    reason = `No drift between the ${judgedSurfaces.length} judged surfaces, but ${notJudgedText}. Fix or drop that source and run again.`;
  } else {
    verdict = "no-drift";
    reason = "Every surface has the same operations, verbs and readable parameter names, and no release is stale.";
  }

  return {
    schema: "lockstep.fleet/v1",
    title: options.title ?? "SDK fleet drift",
    generatedAt: now.toISOString(),
    reference,
    surfaces,
    matrix: reported,
    findings: ranked,
    summary: { verdict, reason, operations: reported.length, inEverySurface: reported.filter((row) => row.missingIn.length === 0).length, findings: counts },
    notes,
  };
}
