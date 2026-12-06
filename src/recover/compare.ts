// Static sources compared with each other, for recover's review list: the verb, prefix and parameter disagreements
// between SDK call sites and docs samples. A copy of the steps of the old fleet matrix (src/routes/fleet.ts, removed
// in PR 10 when `lockstep fleet` moved to the judged pipeline) that recover read: normalize each source's routes
// (shared base path stripped, keyed by verb and path shape), join a docs example value with the SDK parameter in
// the same position, leave out a source read too thinly to compare, build the matrix, then prefix drift, verb drift
// and parameter-name drift, ranked as the fleet ranked them. Presence, release and verdict steps are not here:
// recover decides presence from its own sources and traffic.
import type { LanguageId } from "../lang.js";
import { paramKey, pathShape } from "../match/route.js";
import type { DocsExtraction } from "../routes/docs.js";
import type { ExtractionConfidence, HttpVerb, RouteExtraction } from "../routes/types.js";

export interface Evidence {
  surface: string;
  /** File path inside the source, or the docs URL. */
  file: string;
  line: number;
  /** SDK method, or the docs snippet. */
  where?: string;
  /** Docs only: the nearest heading or id. */
  anchor?: string;
  /** Docs only: the endpoint was read from the middle of a sentence. */
  prose?: boolean;
}

export type SurfaceConfidence = Pick<ExtractionConfidence, "ratio" | "level" | "extracted" | "unparsed"> & Partial<Pick<ExtractionConfidence, "readRatio" | "methodRatio" | "basis">>;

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

export interface SurfaceInput {
  id: string;
  kind: "sdk" | "docs" | "spec";
  label: string;
  source: string;
  languages?: LanguageId[];
  routes: SurfaceRoute[];
  confidence?: SurfaceConfidence;
}

export type ComparisonKind = "verb-drift" | "prefix-drift" | "param-drift";

export interface Comparison {
  kind: ComparisonKind;
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  /** Route shapes the disagreement covers. */
  operations: string[];
  /** Sources on the minority or wrong side. */
  surfaces: string[];
  evidence: Evidence[];
}

/** A source reading fewer operations than this share of the median SDK is not compared. */
const THIN_SURFACE_SHARE = 0.3;
const VERSION_SEGMENT = /^(v\d+(\.\d+)?|api)$/i;
const SEVERITY_WEIGHT = { high: 3000, medium: 2000, low: 1000 } as const;
const KIND_WEIGHT: Record<ComparisonKind, number> = { "verb-drift": 500, "prefix-drift": 450, "param-drift": 300 };

export function surfaceFromExtraction(id: string, extraction: RouteExtraction): SurfaceInput {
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

/** A leading /v1 (or /api) that at least 80% of a source's routes share is the base path, not part of the route. */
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

function listLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

interface Source {
  id: string;
  kind: SurfaceInput["kind"];
  label: string;
  operations: number;
  confidence?: SurfaceConfidence;
  judged: boolean;
}

interface Cell {
  present: boolean;
  path?: string;
  evidence: Evidence[];
  query: string[];
  body: string[];
  paramsKnown: boolean;
}

interface Row {
  verb: HttpVerb;
  path: string;
  shape: string;
  cells: Record<string, Cell>;
  presentIn: string[];
  missingIn: string[];
}

/** The verb, prefix and parameter disagreements between static sources, highest rank first. */
export function compareStaticSources(inputs: readonly SurfaceInput[]): Comparison[] {
  // 1. Normalize every source's routes: strip the shared base path, key by verb + shape.
  const sources: Source[] = [];
  const perSource = new Map<string, Map<string, SurfaceRoute[]>>();
  for (const input of inputs) {
    const base = basePathOf(input.routes);
    const byShape = new Map<string, SurfaceRoute[]>();
    for (const route of input.routes) {
      const path = base && route.path.startsWith(`${base}/`) ? route.path.slice(base.length) : route.path;
      const shape = `${route.verb} ${pathShape(path)}`;
      byShape.set(shape, [...(byShape.get(shape) ?? []), { ...route, path }]);
    }
    perSource.set(input.id, byShape);
    sources.push({ id: input.id, kind: input.kind, label: input.label, operations: byShape.size, ...(input.confidence ? { confidence: input.confidence } : {}), judged: true });
  }

  // 2. Docs samples use example values where SDKs have a parameter (/system/plan/FREE vs /system/plan/{plan}).
  //    When a docs-only shape matches exactly one SDK shape that way, join them.
  const sdkShapes = new Set<string>();
  for (const source of sources) if (source.kind !== "docs") for (const shape of perSource.get(source.id)!.keys()) sdkShapes.add(shape);
  for (const source of sources.filter((entry) => entry.kind === "docs")) {
    const routes = perSource.get(source.id)!;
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
    source.operations = routes.size;
  }

  // 2b. A source read too thinly to compare (no routes, low extraction confidence, far under the median SDK) is
  //     left out: comparing its column would turn every gap into drift.
  const sdkCounts = sources.filter((source) => source.kind === "sdk").map((source) => source.operations).sort((a, b) => a - b);
  const median = sdkCounts.length ? (sdkCounts.length % 2 ? sdkCounts[(sdkCounts.length - 1) / 2]! : (sdkCounts[sdkCounts.length / 2 - 1]! + sdkCounts[sdkCounts.length / 2]!) / 2) : 0;
  for (const source of sources) {
    const thin = source.kind === "sdk" && sdkCounts.length >= 2 && source.operations < THIN_SURFACE_SHARE * median;
    source.judged = !(source.operations === 0 || (source.kind === "sdk" && source.confidence?.level === "low") || thin);
  }
  const judgedIds = new Set(sources.filter((source) => source.judged).map((source) => source.id));

  // 3. The matrix, over the judged sources only.
  const allShapes = new Set<string>();
  for (const routes of perSource.values()) for (const shape of routes.keys()) allShapes.add(shape);
  const rows: Row[] = [...allShapes]
    .sort((a, b) => a.split(" ")[1]!.localeCompare(b.split(" ")[1]!) || a.localeCompare(b))
    .map((shape) => {
      const cells: Record<string, Cell> = {};
      const presentIn: string[] = [];
      const missingIn: string[] = [];
      let path = "";
      for (const source of sources) {
        const list = perSource.get(source.id)!.get(shape);
        if (!list) {
          cells[source.id] = { present: false, evidence: [], query: [], body: [], paramsKnown: false };
          missingIn.push(source.id);
          continue;
        }
        presentIn.push(source.id);
        // Prefer an SDK's parameter names over the docs' for the row label.
        if (!path || (source.kind === "sdk" && !path.includes("{"))) path = list[0]!.path;
        cells[source.id] = {
          present: true,
          path: list[0]!.path,
          evidence: list.map((route) => ({ surface: source.id, file: route.file, line: route.line, ...(route.where ? { where: route.where } : {}), ...(route.anchor ? { anchor: route.anchor } : {}), ...(route.prose ? { prose: true } : {}) })),
          query: [...new Set(list.flatMap((route) => route.query))],
          body: [...new Set(list.flatMap((route) => route.body))],
          paramsKnown: list.every((route) => route.paramsKnown),
        };
      }
      return { verb: shape.split(" ")[0] as HttpVerb, path, shape, cells, presentIn: presentIn.filter((id) => judgedIds.has(id)), missingIn: missingIn.filter((id) => judgedIds.has(id)) };
    })
    .filter((row) => row.presentIn.length > 0);

  const byId = new Map(sources.map((source) => [source.id, source]));
  const label = (id: string): string => byId.get(id)?.label ?? id;
  const judged = sources.filter((source) => source.judged);
  const sdks = judged.filter((source) => source.kind === "sdk");
  const rowByShape = new Map(rows.map((row) => [row.shape, row]));
  const consumed = new Set<string>();
  const found: Comparison[] = [];

  // 4a. Prefix drift: /v1/user/logout in one place, /user/logout in the others.
  for (const row of rows) {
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
    const carrying = offenders.map((id) => ({ id, count: rows.filter((other) => other.presentIn.includes(id) && (other.shape.split(" ")[1] ?? "").startsWith(`/${first}/`)).length }));
    const prefixCount = carrying.every((entry) => entry.count === 1)
      ? `It is the only route of ${listLabels(offenders.map(label))} that carries that prefix`
      : `${listLabels(carrying.map((entry) => `${label(entry.id)} carries it on ${entry.count} route(s)`))}`;
    found.push({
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

  // 4b. Verb drift: two sources reach the same path with different verbs, and neither has the other's.
  const byPath = new Map<string, Row[]>();
  for (const row of rows) {
    if (consumed.has(row.shape)) continue;
    const path = row.shape.split(" ")[1]!;
    byPath.set(path, [...(byPath.get(path) ?? []), row]);
  }
  for (const [path, onPath] of byPath) {
    if (onPath.length < 2) continue;
    const verbsOf = (id: string): string => onPath.filter((row) => row.presentIn.includes(id)).map((row) => row.verb).sort().join("+");
    const groups = new Map<string, string[]>();
    for (const source of judged) {
      const verbs = verbsOf(source.id);
      if (verbs) groups.set(verbs, [...(groups.get(verbs) ?? []), source.id]);
    }
    const sets = [...groups.keys()].map((key) => new Set(key.split("+")));
    const keys = [...groups.keys()];
    let conflict: [string, string] | undefined;
    for (let a = 0; a < sets.length && !conflict; a += 1) {
      for (let b = a + 1; b < sets.length; b += 1) {
        const aOnly = [...sets[a]!].filter((verb) => !sets[b]!.has(verb));
        const bOnly = [...sets[b]!].filter((verb) => !sets[a]!.has(verb));
        // When some source has verbs from both sides, both operations exist and the two sources are each just
        // incomplete. That is a presence gap, not a verb disagreement.
        const bothExist = sets.some((set) => aOnly.some((verb) => set.has(verb)) && bOnly.some((verb) => set.has(verb)));
        if (aOnly.length && bOnly.length && !bothExist) {
          conflict = [keys[a]!, keys[b]!];
          break;
        }
      }
    }
    if (!conflict) continue;
    const sides = [...conflict].sort((a, b) => groups.get(b)!.length - groups.get(a)!.length);
    const minority = groups.get(sides[1]!)!;
    const involved = onPath.filter((row) => [...sides[0]!.split("+"), ...sides[1]!.split("+")].includes(row.verb) && !(sides[0]!.split("+").includes(row.verb) && sides[1]!.split("+").includes(row.verb)));
    for (const row of involved) consumed.add(row.shape);
    found.push({
      kind: "verb-drift",
      severity: "high",
      title: `${onPath[0]!.path}: ${listLabels(groups.get(sides[0]!)!.map(label))} ${groups.get(sides[0]!)!.length > 1 ? "send" : "sends"} ${sides[0]!.replace(/\+/g, " and ")}, ${listLabels(minority.map(label))} ${minority.length > 1 ? "send" : "sends"} ${sides[1]!.replace(/\+/g, " and ")}`,
      detail: `Surfaces disagree on the HTTP verb for ${path}. One live request settles which side the API accepts; until then at least one of them is calling an endpoint that may not exist.`,
      operations: involved.map((row) => row.shape),
      surfaces: minority,
      evidence: involved.flatMap((row) => row.presentIn.flatMap((id) => row.cells[id]!.evidence.slice(0, 1))),
    });
  }

  // 4d. Parameter names: compared only between SDKs whose lists were read completely.
  for (const row of rows) {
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
    found.push({
      kind: "param-drift",
      severity: "medium",
      title: `${row.verb} ${row.path}: parameter names differ between ${listLabels(known.map((sdk) => sdk.label))}`,
      detail: `Parameters sent by some SDKs and not others: ${differences.join("; ")}.`,
      operations: [row.shape],
      surfaces: [...off],
      evidence: known.flatMap((sdk) => row.cells[sdk.id]!.evidence.slice(0, 1)),
    });
  }

  // The fleet's ranking: severity, then kind, then how many operations and sources the finding covers.
  const rank = (finding: Comparison): number => SEVERITY_WEIGHT[finding.severity] + KIND_WEIGHT[finding.kind] + Math.min(finding.operations.length, 50) + Math.min(finding.surfaces.length, 9);
  return found.map((finding) => ({ finding, rank: rank(finding) })).sort((a, b) => b.rank - a.rank || a.finding.title.localeCompare(b.finding.title)).map((entry) => entry.finding);
}
