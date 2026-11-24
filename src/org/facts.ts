/**
 * Facts about one org: statements a person can check by opening two links, with no judgment about who is wrong.
 * Each rule of design-pr2.md 5.6 reads only the inventory (and the probe result), so the same inventory always
 * gives the same facts. A rule writes its refusals first: a comparison it will not make becomes a NotCompared row,
 * never a fact.
 *
 * A fact is a kernel Finding (tool "org", severity "info") plus a typed detail. Versions and dates go into the
 * claim and the detail, never into the anchors, so a fact keeps its fingerprint when the versions move.
 */
import { makeFinding, type Blame, type Evidence, type EvidenceClass, type Finding, type FindingCode } from "../findings/index.js";
import { asVerb, cleanPath, routeShape } from "../match/route.js";
import type { GeneratorId } from "../read/dialects/fingerprint.js";
import { baseName, type Manifest } from "../read/manifests/types.js";
import { DEFAULT_ENDPOINTS } from "../runtime/index.js";
import { DESCRIPTION_DEPRECATED, deprecationPhrase } from "./classify.js";
import { githubRepoOf, nativeRegistryUrl, registryPageUrl } from "./registry.js";
import { repoLink } from "./repo-view.js";
import { detailSentence, networkLine } from "./report/wording.js";
import type { ApiFamily, OrgInventory, OrgSurface, PackageRef, ProbeResult } from "./types.js";
import { apiVersionForm, compareApiVersions, comparePep440, compareReleaseVersions, compareVersionsByParts, daysBetween, isGoPseudoVersion, isPlaceholderVersion, isPrereleaseVersion, majorOf, rangeAdmits, rangeFloor } from "./versions.js";

export type FactKind =
  | "api-version-lag"
  | "generator-input-lag"
  | "manifest-endpoint-gap"
  | "release-lag"
  | "registry-vs-repo-mismatch"
  | "dead-package-pointer"
  | "deprecated-or-archived-still-installable"
  | "surface-pins-old-sdk"
  | "endpoint-deprecated-live";

export const FACT_KINDS: readonly FactKind[] = [
  "api-version-lag",
  "generator-input-lag",
  "manifest-endpoint-gap",
  "release-lag",
  "registry-vs-repo-mismatch",
  "dead-package-pointer",
  "deprecated-or-archived-still-installable",
  "surface-pins-old-sdk",
  "endpoint-deprecated-live",
];

export type FactDetail =
  | { kind: "api-version-lag"; family: string; scope?: string; surface: string; values: Array<{ surface: string; apiVersion: string; link: string }>; newest: string }
  | { kind: "generator-input-lag"; family: string; generator: GeneratorId; field: "specHash" | "endpointCount" | "specVersion"; scope?: string; values: Array<{ surface: string; value: string; link: string }> }
  | { kind: "manifest-endpoint-gap"; family: string; has: string; lacks: string; hasFile: string; lacksFile: string; count: number; total: number; operations: Array<{ key: string; link?: string }>; byPrefix: Array<{ prefix: string; count: number }> }
  | {
      kind: "release-lag";
      surface: string;
      package: PackageRef;
      version: string;
      publishedAt: string;
      ageDays: number;
      tag?: string;
      codeCommitsSince?: number;
      docOnlyCommitsSince?: number;
      oldestCodeCommitAt?: string;
      /** Set when the history after the tag is longer than one walk lists: the counts are of the newest this many commits. */
      commitsListed?: number;
      /** A version tag the repository holds that was not taken as this package's release (see ReleaseState.tagSkipped). */
      tagSkipped?: string;
      compareLink?: string;
      registryLink: string;
    }
  | { kind: "registry-vs-repo-mismatch"; surface: string; package: PackageRef; declared: string; published: string; direction: "repo-ahead" | "registry-ahead"; manifest: string; manifestLink: string; registryLink: string }
  | { kind: "dead-package-pointer"; surface: string; package: PackageRef; version: string; publishedAt?: string; pointsTo: string; status: number; registryLink: string }
  | {
      kind: "deprecated-or-archived-still-installable";
      surface: string;
      repo: string;
      state: "archived" | "deprecated";
      stateText: string;
      /** The part of a README or description line that says it is deprecated, quoted when the whole line cannot be. */
      statePhrase?: string;
      stateLine?: number;
      stateFrom: "archive-flag" | "description" | "readme" | "registry";
      package: PackageRef;
      version: string;
      stateLink: string;
      registryLink: string;
    }
  | { kind: "surface-pins-old-sdk"; surface: string; sdkSurface: string; sdk: PackageRef; range: string; pinned: string; latest: string; pinnedAt?: string; latestAt?: string; manifest: string; manifestLink: string; registryLink: string }
  | { kind: "endpoint-deprecated-live"; operationKey: string; url: string; status: number; signal: "deprecation-header" | "sunset-header" | "link-rel" | "body-text"; text: string; replacement?: string; calledBy: string[]; listedAt?: string };

export interface OrgFact {
  kind: FactKind;
  finding: Finding;
  detail: FactDetail;
  /** False when a show rule held it back (design-pr2.md 5.7). Hidden facts stay in the JSON. */
  shown: boolean;
  hiddenBecause?: string;
}

/** Every reason a comparison was not made. wording.ts has one sentence for each. */
export const NOT_COMPARED_REASONS = [
  "single-surface",
  "no-answer-key",
  "different-generators",
  "different-scope",
  "prefix-unresolved",
  "manifest-unreadable",
  "package-unresolved",
  "registry-unknown",
  "budget",
  "no-base-url",
  "probe-off",
] as const;

export type NotComparedReason = (typeof NOT_COMPARED_REASONS)[number];

export interface NotCompared {
  family: string;
  surfaces: string[];
  what: FactKind;
  reason: NotComparedReason;
  detail: string;
}

/** What the command knows about the probe when it did not produce a result. */
export interface ProbeNote {
  reason: "probe-off" | "no-base-url";
  detail: string;
}

export interface DeriveExtra {
  probe?: ProbeResult;
  probeNote?: ProbeNote;
}

export interface FactRule {
  kind: FactKind;
  derive(inventory: OrgInventory, extra: DeriveExtra): { facts: OrgFact[]; notCompared: NotCompared[] };
}

const CODES: Record<FactKind, FindingCode> = {
  "api-version-lag": "LS-ORG-API-VERSION-LAG",
  "generator-input-lag": "LS-ORG-GENERATOR-INPUT-LAG",
  "manifest-endpoint-gap": "LS-ORG-MANIFEST-ENDPOINT-GAP",
  "release-lag": "LS-ORG-RELEASE-LAG",
  "registry-vs-repo-mismatch": "LS-ORG-REGISTRY-REPO-MISMATCH",
  "dead-package-pointer": "LS-ORG-DEAD-PACKAGE-POINTER",
  "deprecated-or-archived-still-installable": "LS-ORG-ARCHIVED-INSTALLABLE",
  "surface-pins-old-sdk": "LS-ORG-PINS-OLD-SDK",
  "endpoint-deprecated-live": "LS-ORG-ENDPOINT-DEPRECATED-LIVE",
};

/** Sibling kinds, strongest first: a weaker sibling fact on a pair already covered by a shown stronger one is hidden. */
const SIBLING_ORDER: readonly FactKind[] = ["api-version-lag", "generator-input-lag", "manifest-endpoint-gap"];

type Derived = { facts: OrgFact[]; notCompared: NotCompared[] };

function factSubject(surface: OrgSurface): string {
  return `${surface.kind}:${surface.language}`;
}

function repoAnchor(surface: OrgSurface): string {
  return `repo:${surface.repo.owner}/${surface.repo.name}${surface.dir ? `#${surface.dir}` : ""}`;
}

/** The manifest link at the line a value was read from. */
function manifestLink(manifest: Manifest, field?: string): string {
  const line = field ? manifest.at[field] : undefined;
  return line && !manifest.link.includes("#") ? `${manifest.link}#L${line}` : manifest.link;
}

/** A person's link to the surface's repository at the scanned commit. */
function treeLink(surface: OrgSurface): string {
  const base = `https://github.com/${surface.repo.owner}/${surface.repo.name}`;
  if (!surface.repo.sha) return base;
  return `${base}/tree/${surface.repo.sha}${surface.dir ? `/${surface.dir}` : ""}`;
}

function packageAnchor(ref: PackageRef): string {
  return `pkg:${ref.system}/${ref.name}`;
}

function curlOf(ref: PackageRef): string {
  return `curl -sS '${nativeRegistryUrl(DEFAULT_ENDPOINTS, ref)}'`;
}

/** The link a ClassEvidence file stands for: a URL as it is (only an https one counts as a link), a path as a line in the repository. */
export function evidenceLink(repo: OrgSurface["repo"], file: string, line?: number): string {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(file) ? file : repoLink(repo, file, line);
}

/** A link a reader is sent to: https only. A fact needs two of them to be shown. */
export function isHttpsLink(text: string | undefined): text is string {
  return typeof text === "string" && /^https:\/\//i.test(text);
}

interface FactInput {
  kind: FactKind;
  detail: FactDetail;
  blame: Blame;
  subject: string;
  evidenceClass: EvidenceClass;
  /** Exactly the evidence a person opens: [link, excerpt] pairs. */
  sides: Array<{ source: string; link: string; line?: number; excerpt?: string }>;
  anchors: string[];
  confidence?: "certain" | "high";
  curl?: string;
  operationKey?: string;
  shown: boolean;
  hiddenBecause?: string;
}

function fact(input: FactInput): OrgFact {
  const evidence: Evidence[] = input.sides.map((side) => ({
    class: input.evidenceClass,
    source: side.source,
    file: side.link,
    ...(side.line !== undefined ? { line: side.line } : {}),
    ...(side.excerpt ? { excerpt: side.excerpt } : {}),
  }));
  const finding = makeFinding({
    code: CODES[input.kind],
    tool: "org",
    kind: input.kind,
    claim: detailSentence(input.detail),
    blame: input.blame,
    subject: input.subject,
    ...(input.operationKey ? { operationKey: input.operationKey } : {}),
    evidence,
    severity: "info",
    confidence: input.confidence ?? "certain",
    ...(input.curl ? { repro: { curl: input.curl } } : {}),
    anchors: input.anchors,
  });
  // Every shown fact has two links a person can open; a fact with fewer is kept in the JSON, hidden.
  const links = input.sides.filter((side) => isHttpsLink(side.link)).length;
  const shown = input.shown && links >= 2;
  const hiddenBecause = !input.shown ? input.hiddenBecause : links < 2 ? "fewer than two evidence links could be built" : undefined;
  return { kind: input.kind, finding, detail: input.detail, shown, ...(hiddenBecause ? { hiddenBecause } : {}) };
}

function byId<T extends { id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ------------------------------------------------------------------------------------------------
// Sibling rules (inside one family)
// ------------------------------------------------------------------------------------------------

/**
 * The form two API versions must share to be compared: "number", "v-number", or a date with its number of parts
 * ("date:2" for 2025-10, "date:3" for 2026-07-01), so a month is never ordered against a day.
 */
function apiVersionKey(value: string): string | undefined {
  const form = apiVersionForm(value);
  return form === "date" ? `date:${value.trim().split(/[-_]/).length}` : form;
}

/**
 * One API version per surface: a surface that states two different versions in one scope is left out with a
 * "different-scope" row, because which one to compare would be a guess.
 */
function oneVersionPerSurface<T extends { surface: OrgSurface; value: string }>(rows: readonly T[], family: string, label: string, out: Derived): T[] {
  const bySurface = new Map<string, T[]>();
  for (const row of rows) bySurface.set(row.surface.id, [...(bySurface.get(row.surface.id) ?? []), row]);
  const kept: T[] = [];
  for (const [id, group] of bySurface) {
    const values = [...new Set(group.map((row) => row.value))];
    if (values.length > 1) {
      out.notCompared.push({ family, surfaces: [id], what: "api-version-lag", reason: "different-scope", detail: `${id} states more than one ${label} (${values.join(", ")})` });
      continue;
    }
    kept.push(group[0]!);
  }
  return kept;
}

function apiVersionLag(inventory: OrgInventory): Derived {
  const out: Derived = { facts: [], notCompared: [] };
  for (const family of inventory.apis) {
    const rows = family.surfaces.flatMap((surface) => surface.manifests.filter((manifest) => manifest.apiVersion?.trim()).map((manifest) => ({ surface, manifest, value: manifest.apiVersion!.trim(), scope: manifest.scope ?? "" })));
    if (!rows.length) continue;
    const scopes = [...new Set(rows.map((row) => row.scope))].sort();
    for (const scope of scopes) {
      const entries = oneVersionPerSurface(
        rows.filter((row) => row.scope === scope),
        family.id,
        `API version${scope ? ` for ${scope}` : ""}`,
        out,
      );
      if (entries.length < 2) {
        if (entries.length === 1 && family.surfaces.length >= 2) {
          out.notCompared.push({ family: family.id, surfaces: entries.map((entry) => entry.surface.id), what: "api-version-lag", reason: "no-answer-key", detail: `only ${entries[0]!.surface.id} states an API version${scope ? ` for ${scope}` : ""}` });
        }
        continue;
      }
      const forms = new Set(entries.map((entry) => apiVersionKey(entry.value)));
      if (forms.size !== 1 || forms.has(undefined)) {
        out.notCompared.push({ family: family.id, surfaces: entries.map((entry) => entry.surface.id), what: "api-version-lag", reason: "different-scope", detail: `they are written in different forms (${entries.map((entry) => entry.value).join(", ")})` });
        continue;
      }
      const newest = entries.reduce((best, entry) => (compareApiVersions(entry.value, best.value)! > 0 ? entry : best));
      const values = entries.map((entry) => ({ surface: entry.surface.id, apiVersion: entry.value, link: manifestLink(entry.manifest, "apiVersion") }));
      for (const entry of entries) {
        if (compareApiVersions(entry.value, newest.value)! >= 0) continue;
        out.facts.push(
          fact({
            kind: "api-version-lag",
            detail: { kind: "api-version-lag", family: family.id, ...(scope ? { scope } : {}), surface: entry.surface.id, values, newest: newest.value },
            blame: "ambiguous",
            subject: factSubject(entry.surface),
            evidenceClass: "artifact-diff",
            sides: [
              { source: factSubject(entry.surface), link: manifestLink(entry.manifest, "apiVersion"), excerpt: `API version ${entry.value}` },
              { source: factSubject(newest.surface), link: manifestLink(newest.manifest, "apiVersion"), excerpt: `API version ${newest.value}` },
            ],
            anchors: [repoAnchor(entry.surface), `family:${family.id}`, ...(scope ? [`scope:${scope}`] : [])],
            shown: true,
          }),
        );
      }
    }
  }
  return out;
}

const INPUT_FIELDS = ["specHash", "specVersion", "endpointCount"] as const;
type InputField = (typeof INPUT_FIELDS)[number];

const FIELD_LABELS: Record<InputField, { one: string; many: string }> = {
  specHash: { one: "spec hash", many: "spec hashes" },
  specVersion: { one: "spec version", many: "spec versions" },
  endpointCount: { one: "endpoint count", many: "endpoint counts" },
};

function fieldValue(manifest: Manifest, field: InputField): string | undefined {
  const value = manifest[field];
  return value === undefined || String(value).trim() === "" ? undefined : String(value).trim();
}

/** Two values that mean the same input: hashes compare without case, spec versions without a leading "v". */
function sameInput(field: InputField): (value: string) => string {
  if (field === "specHash") return (value) => value.toLowerCase();
  if (field === "specVersion") return (value) => value.replace(/^v(?=\d)/i, "");
  return (value) => value;
}

/**
 * Where an input value was read: the lock file's name for a gen-lock (gen.lock's docChecksum and workflow.lock's
 * sourceRevisionDigest hash different things), else the answer-key kind. Values compare only from one source.
 */
function inputSource(manifest: Manifest): string {
  return manifest.kind === "gen-lock" ? baseName(manifest.file) : manifest.kind;
}

function generatorInputLag(inventory: OrgInventory): Derived {
  const out: Derived = { facts: [], notCompared: [] };
  for (const family of inventory.apis) {
    const known = family.surfaces.filter((surface) => surface.generator.confidence !== "none" && !["none", "unknown"].includes(surface.generator.generator));
    const groups = new Map<GeneratorId, OrgSurface[]>();
    for (const surface of known) groups.set(surface.generator.generator, [...(groups.get(surface.generator.generator) ?? []), surface]);
    const withInput = family.surfaces.filter((surface) => surface.manifests.some((manifest) => INPUT_FIELDS.some((field) => fieldValue(manifest, field) !== undefined)));
    if (withInput.length >= 2 && ![...groups.values()].some((group) => group.filter((surface) => withInput.includes(surface)).length >= 2)) {
      out.notCompared.push({
        family: family.id,
        surfaces: withInput.map((surface) => surface.id),
        what: "generator-input-lag",
        reason: "different-generators",
        detail: withInput.map((surface) => `${surface.id} ${surface.generator.generator}`).join(", "),
      });
    }
    for (const [generator, group] of [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (group.length < 2) continue;
      const hashSides = new Set(group.filter((surface) => surface.manifests.some((manifest) => fieldValue(manifest, "specHash"))));
      for (const field of INPUT_FIELDS) {
        // A count is compared only between surfaces with no hash: a hash already says whether the inputs differ.
        const members = field === "endpointCount" ? group.filter((surface) => !hashSides.has(surface)) : group;
        const same = sameInput(field);
        const all = members
          .flatMap((surface) => surface.manifests.map((manifest) => ({ surface, manifest, value: fieldValue(manifest, field), source: inputSource(manifest), scope: field === "specVersion" ? (manifest.scope ?? "") : "" })))
          .filter((row): row is typeof row & { value: string } => row.value !== undefined)
          .sort((a, b) => byId(a.surface, b.surface));
        // A surface whose own files disagree about one input is left out: which file the generator read would be a
        // guess. A spec version is info.version wherever it is written, so it is checked across files (a file with no
        // scope against any scope); a hash or a count only inside one kind of file, which hashes or counts one thing.
        const clashes = (a: (typeof all)[number], b: (typeof all)[number]): boolean => (field === "specVersion" || a.source === b.source) && (a.scope === b.scope || !a.scope || !b.scope) && same(a.value) !== same(b.value);
        const torn = new Set<string>();
        for (const surface of members) {
          const own = all.filter((row) => row.surface === surface);
          if (!own.some((a) => own.some((b) => clashes(a, b)))) continue;
          torn.add(surface.id);
          out.notCompared.push({ family: family.id, surfaces: [surface.id], what: "generator-input-lag", reason: "different-scope", detail: `${surface.id} states more than one ${FIELD_LABELS[field].one} (${[...new Set(own.map((row) => `${row.value} in ${row.manifest.file}`))].join(", ")})` });
        }
        const rows = all.filter((row) => !torn.has(row.surface.id));
        if (!rows.length) continue;
        // Values compare from one kind of file: the one most surfaces state, then inside each scope of it.
        const sources = [...new Set(rows.map((row) => row.source))].map((source) => ({ source, surfaces: new Set(rows.filter((row) => row.source === source).map((row) => row.surface.id)).size }));
        const best = sources.sort((a, b) => b.surfaces - a.surfaces || (a.source < b.source ? -1 : 1))[0]!;
        if (best.surfaces < 2) {
          // The hashed surfaces were left out of the count on purpose; "only X states a count" would not be true.
          if (field === "endpointCount" && hashSides.size) continue;
          const stating = [...new Set(rows.map((row) => row.surface.id))].sort();
          const where = stating.map((id) => `${id} in ${rows.find((row) => row.surface.id === id)!.manifest.file}`);
          const detail = stating.length === 1 ? `only ${where[0]} states a ${FIELD_LABELS[field].one}` : `the ${FIELD_LABELS[field].many} come from different files (${where.join(", ")})`;
          out.notCompared.push({ family: family.id, surfaces: group.map((surface) => surface.id), what: "generator-input-lag", reason: "no-answer-key", detail });
          continue;
        }
        const chosen = rows.filter((row) => row.source === best.source);
        for (const scope of [...new Set(chosen.map((row) => row.scope))].sort()) {
          const seen = new Set<string>();
          const values = chosen.filter((row) => row.scope === scope && !seen.has(row.surface.id) && Boolean(seen.add(row.surface.id)));
          if (values.length < 2 || new Set(values.map((row) => same(row.value))).size < 2) continue;
          const kinds = new Set(values.map((row) => row.surface.kind));
          out.facts.push(
            fact({
              kind: "generator-input-lag",
              detail: { kind: "generator-input-lag", family: family.id, generator, field, ...(scope ? { scope } : {}), values: values.map((row) => ({ surface: row.surface.id, value: row.value, link: manifestLink(row.manifest, field) })) },
              blame: "ambiguous",
              subject: kinds.size === 1 ? [...kinds][0]! : "surface",
              evidenceClass: "artifact-diff",
              sides: values.map((row) => ({ source: factSubject(row.surface), link: manifestLink(row.manifest, field), excerpt: `${field} ${row.value}` })),
              anchors: [...values.map((row) => repoAnchor(row.surface)), `family:${family.id}`, `field:${field}`, `generator:${generator}`, ...(scope ? [`scope:${scope}`] : [])],
              shown: true,
            }),
          );
        }
      }
    }
  }
  return out;
}

interface Side {
  surface: OrgSurface;
  manifest: Manifest;
  /** Shapes with the side's shared prefix removed, mapped to the operation key and link they came from. */
  stripped: Map<string, { key: string; link?: string }>;
  unstripped: Set<string>;
  prefix: string;
}

/** Shapes of one answer key, and the longest leading run of static segments every operation shares (/v1). */
function sideOf(surface: OrgSurface, manifest: Manifest): Side | undefined {
  const rows: Array<{ verb: string; segments: string[]; key: string; link?: string }> = [];
  for (const operation of manifest.operations ?? []) {
    const verb = asVerb(operation.verb);
    const clean = cleanPath(operation.path);
    if (!verb || !clean) continue;
    const shape = routeShape(verb, clean.path);
    const path = shape.slice(verb.length + 1);
    rows.push({ verb, segments: path.split("/").filter(Boolean), key: `${verb} ${clean.path}`, ...(operation.line ? { link: `${manifest.link}#L${operation.line}` } : {}) });
  }
  if (!rows.length) return undefined;
  let prefix: string[] = [];
  const first = rows[0]!.segments;
  for (let i = 0; i < first.length - 1; i += 1) {
    const segment = first[i]!;
    if (segment === "{}" || !rows.every((row) => row.segments.length > i + 1 && row.segments[i] === segment)) break;
    prefix = first.slice(0, i + 1);
  }
  const stripped = new Map<string, { key: string; link?: string }>();
  const unstripped = new Set<string>();
  for (const row of rows) {
    unstripped.add(`${row.verb} /${row.segments.join("/")}`);
    const shape = `${row.verb} /${row.segments.slice(prefix.length).join("/")}`;
    if (!stripped.has(shape)) stripped.set(shape, { key: row.key, ...(row.link ? { link: row.link } : {}) });
  }
  return { surface, manifest, stripped, unstripped, prefix: prefix.length ? `/${prefix.join("/")}` : "" };
}

function difference(a: Iterable<string>, b: ReadonlySet<string> | ReadonlyMap<string, unknown>): string[] {
  return [...a].filter((item) => !b.has(item)).sort();
}

function manifestEndpointGap(inventory: OrgInventory): Derived {
  const out: Derived = { facts: [], notCompared: [] };
  for (const family of inventory.apis) {
    const sides: Side[] = [];
    for (const surface of [...family.surfaces].sort(byId)) {
      const manifest = [...surface.manifests].filter((candidate) => candidate.operations?.length).sort((a, b) => (b.operations?.length ?? 0) - (a.operations?.length ?? 0) || (a.file < b.file ? -1 : 1))[0];
      const side = manifest ? sideOf(surface, manifest) : undefined;
      if (side) sides.push(side);
    }
    if (sides.length < 2) {
      if (sides.length === 1 && family.surfaces.length >= 2) {
        out.notCompared.push({ family: family.id, surfaces: family.surfaces.map((surface) => surface.id), what: "manifest-endpoint-gap", reason: "no-answer-key", detail: `only ${sides[0]!.surface.id} ships a list of operations (${sides[0]!.manifest.file})` });
      }
      continue;
    }
    // Pairs that pass every refusal, then one reference per group of compared surfaces: a surface that was compared
    // with no one (another generator) does not hold back the gaps between two surfaces that were compared.
    const compared: Array<{ left: Side; right: Side; gapLR: string[]; gapRL: string[] }> = [];
    for (let i = 0; i < sides.length; i += 1) {
      for (let j = i + 1; j < sides.length; j += 1) {
        const left = sides[i]!;
        const right = sides[j]!;
        const pair = [left.surface.id, right.surface.id];
        const sameGenerator = left.surface.generator.generator === right.surface.generator.generator && !["none", "unknown"].includes(left.surface.generator.generator);
        const bothSpecs = left.manifest.kind === "embedded-spec" && right.manifest.kind === "embedded-spec";
        if (!sameGenerator && !bothSpecs) {
          out.notCompared.push({ family: family.id, surfaces: pair, what: "manifest-endpoint-gap", reason: "different-generators", detail: `${left.surface.id} ${left.surface.generator.generator} (${left.manifest.file}), ${right.surface.id} ${right.surface.generator.generator} (${right.manifest.file})` });
          continue;
        }
        const gapLR = difference(left.stripped.keys(), right.stripped);
        const gapRL = difference(right.stripped.keys(), left.stripped);
        const tooFar = (gap: string[], a: Side, back: string[], b: Side): boolean => gap.length > 0.5 * a.stripped.size || (gap.length > 0 && back.length > 0.3 * b.stripped.size);
        if (tooFar(gapLR, left, gapRL, right) || tooFar(gapRL, right, gapLR, left)) {
          out.notCompared.push({ family: family.id, surfaces: pair, what: "manifest-endpoint-gap", reason: "different-scope", detail: `${left.surface.id} lists ${gapLR.length} of ${left.stripped.size} operations the other does not, and ${right.surface.id} ${gapRL.length} of ${right.stripped.size}` });
          continue;
        }
        if (left.prefix !== right.prefix) {
          const rawLR = difference(left.unstripped, right.unstripped).length;
          const rawRL = difference(right.unstripped, left.unstripped).length;
          const moved = (raw: number, cut: number): boolean => Math.abs(raw - cut) > 0.2 * Math.max(raw, 1);
          if (moved(rawLR, gapLR.length) || moved(rawRL, gapRL.length)) {
            out.notCompared.push({ family: family.id, surfaces: pair, what: "manifest-endpoint-gap", reason: "prefix-unresolved", detail: `${left.surface.id} writes paths under "${left.prefix || "/"}", ${right.surface.id} under "${right.prefix || "/"}"` });
            continue;
          }
        }
        compared.push({ left, right, gapLR, gapRL });
      }
    }
    const group = new Map<Side, Side>(sides.map((side) => [side, side]));
    const root = (side: Side): Side => {
      let at = side;
      while (group.get(at) !== at) at = group.get(at)!;
      return at;
    };
    for (const { left, right } of compared) group.set(root(left), root(right));
    const references = new Map<Side, Side>();
    for (const side of sides.filter((candidate) => compared.some((row) => row.left === candidate || row.right === candidate))) {
      const best = references.get(root(side));
      if (!best || side.stripped.size > best.stripped.size || (side.stripped.size === best.stripped.size && byId(side.surface, best.surface) < 0)) references.set(root(side), side);
    }
    for (const { left, right, gapLR, gapRL } of compared) {
      const reference = references.get(root(left))!;
      for (const [has, lacks, gap] of [
        [left, right, gapLR],
        [right, left, gapRL],
      ] as const) {
        if (!gap.length) continue;
        const operations = gap.slice(0, 25).map((shape) => has.stripped.get(shape)!);
        const prefixes = new Map<string, number>();
        // Grouped by the first segment after the shared prefix, and named with that prefix, so the group is a path
        // the file holds: launchdarkly's "/api/v2", not "/v2".
        for (const shape of gap) {
          const first = `${has.prefix}/${shape.split(" ")[1]!.split("/").filter(Boolean)[0] ?? ""}`;
          prefixes.set(first, (prefixes.get(first) ?? 0) + 1);
        }
        const byPrefix = [...prefixes.entries()].map(([prefix, count]) => ({ prefix, count })).sort((a, b) => b.count - a.count || (a.prefix < b.prefix ? -1 : 1));
        const isReference = has === reference;
        out.facts.push(
          fact({
            kind: "manifest-endpoint-gap",
            detail: { kind: "manifest-endpoint-gap", family: family.id, has: has.surface.id, lacks: lacks.surface.id, hasFile: has.manifest.file, lacksFile: lacks.manifest.file, count: gap.length, total: has.stripped.size, operations, byPrefix },
            blame: "ambiguous",
            subject: factSubject(lacks.surface),
            evidenceClass: "artifact-diff",
            sides: [
              { source: factSubject(has.surface), link: has.manifest.link, excerpt: `${has.stripped.size} operations listed` },
              { source: factSubject(lacks.surface), link: lacks.manifest.link, excerpt: `${lacks.stripped.size} operations listed` },
            ],
            anchors: [repoAnchor(lacks.surface), `family:${family.id}`, `has:${has.surface.repo.owner}/${has.surface.repo.name}${has.surface.dir ? `#${has.surface.dir}` : ""}`],
            shown: isReference,
            ...(isReference ? {} : { hiddenBecause: `only gaps against ${reference.surface.id}, the compared surface with the most listed operations, are shown` }),
          }),
        );
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Surface rules
// ------------------------------------------------------------------------------------------------

/**
 * The repository the registry names as the source of the default version, when it is another GitHub repository: the
 * package is then published from there, and this repository's release state, version or archive flag do not
 * describe it. A rule about the surface's package holds such a fact back.
 */
function publishedElsewhere(surface: OrgSurface): string | undefined {
  const source = githubRepoOf(surface.registry?.sourceRepo?.url);
  if (!source || (source.owner === surface.repo.owner.toLowerCase() && source.name === surface.repo.name.toLowerCase())) return undefined;
  return `${source.owner}/${source.name}`;
}

function elsewhereLine(surface: OrgSurface): string {
  const name = [surface.package?.name ?? "the package", surface.registry?.defaultVersion].filter(Boolean).join(" ");
  return `${name} names ${publishedElsewhere(surface)} as its source repository`;
}

/**
 * Why the surface's package is not known to be its repository's, when the registry does not say so: it names no
 * source repository, or one that is not on GitHub. A registry package that shares a manifest's name may be another
 * project's (stagger and ssf on RubyGems and sprocket on PyPI are), so a fact that pairs the repository with the
 * package is held back. A Go module path names its repository and needs no such pointer.
 */
function pairingDoubt(surface: OrgSurface, logins: readonly string[]): string | undefined {
  const registry = surface.registry;
  if (!surface.package || surface.package.system === "go" || !registry) return undefined;
  if (ownNamespace(surface.package, [surface.repo.owner, ...logins])) return undefined;
  const name = [surface.package.name, registry.defaultVersion].filter(Boolean).join(" ");
  const url = registry.sourceRepo?.url;
  if (!url) return `${name} names no source repository on the registry, so it is not known to be the package of ${surface.repo.owner}/${surface.repo.name}`;
  if (!githubRepoOf(url)) return `${name} names ${url} as its source, not a GitHub repository`;
  return undefined;
}

/**
 * A package name inside a namespace the registry gives only to its owner: an npm scope (@descope/angular-sdk) or a
 * Maven group (com.coinbase.android), named for the company's login. Such a package is the company's even when
 * its metadata names no repository. PyPI and RubyGems names have no owner namespace, so they get no such pass.
 */
function ownNamespace(ref: PackageRef, logins: readonly string[]): boolean {
  const tokens = new Set(logins.map((login) => login.toLowerCase()).flatMap((login) => [login, login.replace(/-/g, "")]));
  if (ref.system === "npm") {
    const scope = /^@([^/]+)\//.exec(ref.name)?.[1]?.toLowerCase();
    return scope !== undefined && (tokens.has(scope) || tokens.has(scope.replace(/-/g, "")));
  }
  if (ref.system === "maven") return ref.name.split(":")[0]!.toLowerCase().split(".").some((segment) => tokens.has(segment));
  return false;
}

/** The fact rules about a surface's own package hold a fact back for either reason: published elsewhere, or not paired. */
function packageDoubt(surface: OrgSurface, logins: readonly string[]): string | undefined {
  return publishedElsewhere(surface) ? elsewhereLine(surface) : pairingDoubt(surface, logins);
}

/**
 * A version the registry published after its default version that also orders above it: then the default is not
 * the last release. A Go pseudo-version is a commit the proxy serves, not a release, and a lower version published
 * later (a backport, a 0.0.0 canary) does not make the default older.
 */
function newerThanDefault(surface: OrgSurface): { version: string; publishedAt: string } | undefined {
  const registry = surface.registry;
  const latest = registry?.latestAny;
  if (!registry?.defaultVersion || !registry.defaultPublishedAt || !latest?.publishedAt || latest.version === registry.defaultVersion) return undefined;
  if (isGoPseudoVersion(latest.version) || (compareVersionsByParts(latest.version, registry.defaultVersion) ?? 0) <= 0) return undefined;
  // A prerelease after a released default (0.7.0rc0 after 0.6.0) is not the next release; after a prerelease
  // default (dev.13 after dev.3) it is.
  if (isPrereleaseVersion(latest.version) && !isPrereleaseVersion(registry.defaultVersion)) return undefined;
  return latest.publishedAt > registry.defaultPublishedAt ? { version: latest.version, publishedAt: latest.publishedAt } : undefined;
}

function allSurfaces(inventory: OrgInventory): Array<{ family: ApiFamily; surface: OrgSurface }> {
  return inventory.apis.flatMap((family) => [...family.surfaces].sort(byId).map((surface) => ({ family, surface })));
}

function releaseLag(inventory: OrgInventory): Derived {
  const out: Derived = { facts: [], notCompared: [] };
  for (const { family, surface } of allSurfaces(inventory)) {
    const registry = surface.registry;
    if (!surface.package) {
      if (surface.release?.state === "unknown") out.notCompared.push({ family: family.id, surfaces: [surface.id], what: "release-lag", reason: "package-unresolved", detail: surface.release.why });
      continue;
    }
    if (!registry || registry.status !== "published") {
      if (registry?.status === "unknown") out.notCompared.push({ family: family.id, surfaces: [surface.id], what: "release-lag", reason: "registry-unknown", detail: `${surface.package.system}:${surface.package.name}${registry.detail ? `: ${registry.detail}` : ""}` });
      continue;
    }
    if (!registry.defaultVersion || !registry.defaultPublishedAt) continue;
    const ageDays = daysBetween(registry.defaultPublishedAt, inventory.scannedAt);
    if (ageDays === undefined) continue;
    const release = surface.release;
    const code = release?.codeCommitsSince;
    if (ageDays < 365 && !(code !== undefined && code >= 1)) continue;
    const oldestAge = daysBetween(release?.oldestCodeCommitAt, inventory.scannedAt);
    const byAge = ageDays >= 365 && !surface.archived;
    const byCommits = code !== undefined && code >= 5 && oldestAge !== undefined && oldestAge >= 90;
    const newer = newerThanDefault(surface);
    // A Go pseudo-version names a commit the proxy serves: no release was made, so no release date can be stated.
    const pseudo = surface.package.system === "go" && isGoPseudoVersion(registry.defaultVersion) ? `the default version ${registry.defaultVersion} is a Go pseudo-version, a commit and not a tagged release` : undefined;
    const doubt = packageDoubt(surface, inventory.logins) ?? pseudo ?? (newer ? `${newer.version} was published on ${newer.publishedAt.slice(0, 10)}, after the default version ${registry.defaultVersion}, so the default is not the last release` : undefined);
    const ref: PackageRef = { system: surface.package.system, name: surface.package.name };
    const registryLink = registryPageUrl(ref, registry.defaultVersion);
    const secondLink = release?.compareLink ?? treeLink(surface);
    out.facts.push(
      fact({
        kind: "release-lag",
        detail: {
          kind: "release-lag",
          surface: surface.id,
          package: ref,
          version: registry.defaultVersion,
          publishedAt: registry.defaultPublishedAt,
          ageDays,
          ...(release?.tag ? { tag: release.tag } : {}),
          ...(code !== undefined ? { codeCommitsSince: code } : {}),
          ...(release?.docOnlyCommitsSince !== undefined ? { docOnlyCommitsSince: release.docOnlyCommitsSince } : {}),
          ...(release?.oldestCodeCommitAt ? { oldestCodeCommitAt: release.oldestCodeCommitAt } : {}),
          ...(release?.commitsListed !== undefined ? { commitsListed: release.commitsListed } : {}),
          ...(release?.tagSkipped ? { tagSkipped: release.tagSkipped } : {}),
          ...(release?.compareLink ? { compareLink: release.compareLink } : {}),
          registryLink,
        },
        blame: "sdk",
        subject: factSubject(surface),
        evidenceClass: "registry-fact",
        sides: [
          { source: `registry:${ref.system}`, link: registryLink, excerpt: `${registry.defaultVersion} published ${registry.defaultPublishedAt.slice(0, 10)}` },
          { source: factSubject(surface), link: secondLink, excerpt: code !== undefined ? `${release?.commitsListed !== undefined ? "at least " : ""}${code} code commits since ${release?.tag ?? "the release"}` : `default branch at ${surface.repo.sha.slice(0, 12)}` },
        ],
        anchors: [repoAnchor(surface), packageAnchor(ref)],
        curl: curlOf(ref),
        shown: (byAge || byCommits) && !doubt,
        ...(doubt
          ? { hiddenBecause: doubt }
          : byAge || byCommits
            ? {}
            : { hiddenBecause: surface.archived && ageDays >= 365 ? "the repository is archived" : "younger than a year, and fewer than 5 code commits since the release or the oldest of them is younger than 90 days" }),
      }),
    );
  }
  return out;
}

/** The numeric core is 0.0.0 ("0.0.0", "0.0.0-development"): a placeholder a release tool replaces, not a release. */
function isZeroVersion(version: string): boolean {
  return compareReleaseVersions(version.trim().split(/[-+]/)[0]!, "0.0.0") === 0;
}

function registryVsRepoMismatch(inventory: OrgInventory): Derived {
  const out: Derived = { facts: [], notCompared: [] };
  for (const { surface } of allSurfaces(inventory)) {
    const declared = surface.package?.declaredVersion?.trim();
    const published = surface.registry?.status === "published" ? surface.registry.defaultVersion?.trim() : undefined;
    if (!surface.package || !declared || !published) continue;
    // A registry whose default is a prerelease has no released number to compare (and two prereleases do not order
    // reliably: dev.13 against dev.3); two versions that do not both parse have no direction. Nothing is said.
    if (isPrereleaseVersion(published)) continue;
    const order = surface.package.system === "pypi" ? comparePep440(declared, published) : compareReleaseVersions(declared, published);
    if (order === undefined || order === 0) continue;
    const direction = order > 0 ? "repo-ahead" : "registry-ahead";
    const ref: PackageRef = { system: surface.package.system, name: surface.package.name };
    // The file the version was read from: a Gradle build's version may live in gradle.properties.
    const versionFile = surface.package.versionFile ?? surface.package.manifest;
    const link = repoLink(surface.repo, versionFile);
    const registryLink = registryPageUrl(ref, published);
    const managed = surface.releaseManagedBy;
    // design-pr2.md 5.6: repo-ahead is shown only for a released number the repository does not hand to a release
    // tool. registry-ahead is shown, except for a 0.0.0 placeholder and for semantic-release, which never writes the
    // released number back to the repository: there the manifest is not meant to hold it.
    const latest = surface.registry?.latestAny;
    const hiddenBecause = packageDoubt(surface, inventory.logins)
      ?? (direction === "repo-ahead" && latest && latest.version === declared
        ? `${declared} is published on the registry${latest.publishedAt ? ` (${latest.publishedAt.slice(0, 10)})` : ""}; only the version the registry marks default is older`
        : undefined)
      ?? (direction === "repo-ahead" && isPlaceholderVersion(declared)
        ? `the manifest holds ${declared}, a prerelease or placeholder, not a released number`
        : direction === "repo-ahead" && managed
          ? `${managed.tool} owns the version in the manifest (${managed.file})`
          : direction === "registry-ahead" && isZeroVersion(declared)
            ? `the manifest holds ${declared}, a placeholder that a release tool replaces`
            : direction === "registry-ahead" && managed?.tool === "semantic-release"
              ? `semantic-release does not write the released version back to the manifest (${managed.file})`
              : undefined);
    out.facts.push(
      fact({
        kind: "registry-vs-repo-mismatch",
        detail: { kind: "registry-vs-repo-mismatch", surface: surface.id, package: ref, declared, published, direction, manifest: versionFile, manifestLink: link, registryLink },
        blame: "sdk",
        subject: factSubject(surface),
        evidenceClass: "registry-fact",
        sides: [
          { source: factSubject(surface), link, excerpt: `version ${declared}` },
          { source: `registry:${ref.system}`, link: registryLink, excerpt: `default version ${published}` },
        ],
        anchors: [repoAnchor(surface), packageAnchor(ref), `direction:${direction}`],
        curl: curlOf(ref),
        shown: !hiddenBecause,
        ...(hiddenBecause ? { hiddenBecause } : {}),
      }),
    );
  }
  return out;
}

function deadPackagePointer(inventory: OrgInventory): Derived {
  const out: Derived = { facts: [], notCompared: [] };
  const seen = new Set<string>();
  /** One fact per package and target: the default version and a prerelease naming the same repository are one fact. */
  const stated = new Set<string>();
  for (const { family, surface } of allSurfaces(inventory)) {
    for (const pointer of surface.pointers ?? []) {
      const id = `${pointer.package.system}:${pointer.package.name}@${pointer.version}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const target = `${pointer.package.system}:${pointer.package.name}>${pointer.repo.toLowerCase()}`;
      const gone = pointer.pageStatus === 404;
      if (gone !== !pointer.resolves) {
        out.notCompared.push({ family: family.id, surfaces: [surface.id], what: "dead-package-pointer", reason: "registry-unknown", detail: `${id} names ${pointer.url}: the page answered ${pointer.pageStatus || "nothing"} and git ${pointer.resolves ? "found" : "did not find"} the repository` });
        continue;
      }
      if (!gone || stated.has(target)) continue;
      stated.add(target);
      out.facts.push(
        fact({
          kind: "dead-package-pointer",
          detail: { kind: "dead-package-pointer", surface: surface.id, package: pointer.package, version: pointer.version, ...(pointer.publishedAt ? { publishedAt: pointer.publishedAt } : {}), pointsTo: pointer.url, status: pointer.pageStatus, registryLink: pointer.registryLink },
          blame: "sdk",
          subject: factSubject(surface),
          evidenceClass: "registry-fact",
          sides: [
            { source: `registry:${pointer.package.system}`, link: pointer.registryLink, excerpt: `${pointer.version} names ${pointer.url}` },
            { source: "github", link: `https://github.com/${pointer.repo}`, excerpt: `HTTP ${pointer.pageStatus}` },
          ],
          anchors: [packageAnchor(pointer.package), `target:https://github.com/${pointer.repo.toLowerCase()}`],
          curl: `curl -sSI 'https://github.com/${pointer.repo}'`,
          shown: true,
        }),
      );
    }
  }
  return out;
}

function deprecatedStillInstallable(inventory: OrgInventory): Derived {
  const out: Derived = { facts: [], notCompared: [] };
  for (const { surface } of allSurfaces(inventory)) {
    if (surface.provenance !== "archived" && surface.provenance !== "deprecated") continue;
    const registry = surface.registry;
    if (!surface.package || registry?.status !== "published" || registry.deprecated || !registry.defaultVersion) continue;
    const state = surface.provenance;
    const evidence = surface.because.find((row) => row.rule.startsWith(`provenance:${state}`));
    if (!evidence) continue;
    const from: "archive-flag" | "description" | "readme" | "registry" = evidence.rule === "provenance:archived" ? "archive-flag" : evidence.rule === "provenance:deprecated-description" ? "description" : evidence.rule === "provenance:deprecated-readme" ? "readme" : "registry";
    // The registry itself marking the package deprecated is not "installable with no mark".
    if (from === "registry") continue;
    const stateLink = evidence.file ? evidenceLink(surface.repo, evidence.file, evidence.line) : treeLink(surface);
    const ref: PackageRef = { system: surface.package.system, name: surface.package.name };
    const registryLink = registryPageUrl(ref, registry.defaultVersion);
    const doubt = packageDoubt(surface, inventory.logins);
    out.facts.push(
      fact({
        kind: "deprecated-or-archived-still-installable",
        detail: {
          kind: "deprecated-or-archived-still-installable",
          surface: surface.id,
          repo: `${surface.repo.owner}/${surface.repo.name}`,
          state,
          stateText: evidence.text ?? "",
          ...(from === "readme" && evidence.text && deprecationPhrase(evidence.text) ? { statePhrase: deprecationPhrase(evidence.text) } : {}),
          ...(from === "description" && evidence.text && DESCRIPTION_DEPRECATED.exec(evidence.text) ? { statePhrase: DESCRIPTION_DEPRECATED.exec(evidence.text)![0] } : {}),
          ...(evidence.line !== undefined ? { stateLine: evidence.line } : {}),
          stateFrom: from,
          package: ref,
          version: registry.defaultVersion,
          stateLink,
          registryLink,
        },
        blame: surface.kind,
        subject: factSubject(surface),
        evidenceClass: "registry-fact",
        sides: [
          { source: factSubject(surface), link: stateLink, ...(evidence.line !== undefined ? { line: evidence.line } : {}), ...(evidence.text ? { excerpt: evidence.text } : {}) },
          { source: `registry:${ref.system}`, link: registryLink, excerpt: `${registry.defaultVersion}, no deprecation mark` },
        ],
        anchors: [repoAnchor(surface), packageAnchor(ref), `state:${state}`],
        confidence: from === "readme" || from === "description" ? "high" : "certain",
        curl: curlOf(ref),
        shown: !doubt,
        ...(doubt ? { hiddenBecause: doubt } : {}),
      }),
    );
  }
  return out;
}

function surfacePinsOldSdk(inventory: OrgInventory): Derived {
  const out: Derived = { facts: [], notCompared: [] };
  const sdks = new Map<string, OrgSurface>();
  for (const { surface } of allSurfaces(inventory)) {
    if (surface.kind === "sdk" && surface.package && surface.registry?.status === "published") sdks.set(`${surface.package.system}:${surface.package.name.toLowerCase()}`, surface);
  }
  for (const { surface } of allSurfaces(inventory)) {
    if (surface.kind !== "cli" && surface.kind !== "mcp") continue;
    for (const dependency of surface.dependencies ?? []) {
      const sdk = sdks.get(`${dependency.system}:${dependency.name.toLowerCase()}`);
      if (!sdk || sdk === surface || !sdk.registry?.defaultVersion) continue;
      const pinned = rangeFloor(dependency.range);
      const latest = sdk.registry.defaultVersion;
      if (!pinned) continue;
      const order = compareReleaseVersions(pinned, latest);
      if (order === undefined || order >= 0) continue;
      const majorDiffers = majorOf(pinned) !== majorOf(latest);
      const gapDays = daysBetween(dependency.pinnedPublishedAt, sdk.registry.defaultPublishedAt);
      // A range that admits the default version installs it on a fresh install: the old floor is true, and moot.
      const admitsLatest = rangeAdmits(dependency.range, latest) === true;
      const show = !admitsLatest && (majorDiffers || (gapDays !== undefined && gapDays >= 180));
      const ref: PackageRef = { system: dependency.system, name: sdk.package!.name };
      const link = repoLink(surface.repo, dependency.manifest);
      const registryLink = registryPageUrl(ref, latest);
      out.facts.push(
        fact({
          kind: "surface-pins-old-sdk",
          detail: {
            kind: "surface-pins-old-sdk",
            surface: surface.id,
            sdkSurface: sdk.id,
            sdk: ref,
            range: dependency.range,
            pinned,
            latest,
            ...(dependency.pinnedPublishedAt ? { pinnedAt: dependency.pinnedPublishedAt } : {}),
            ...(sdk.registry.defaultPublishedAt ? { latestAt: sdk.registry.defaultPublishedAt } : {}),
            manifest: dependency.manifest,
            manifestLink: link,
            registryLink,
          },
          blame: surface.kind,
          subject: surface.kind,
          evidenceClass: "declared",
          sides: [
            { source: factSubject(surface), link, excerpt: `${dependency.name} ${dependency.range}` },
            { source: `registry:${ref.system}`, link: registryLink, excerpt: `default version ${latest}` },
          ],
          anchors: [repoAnchor(surface), `sdk:${ref.system}/${ref.name}`],
          curl: curlOf(ref),
          shown: show,
          ...(show ? {} : { hiddenBecause: admitsLatest ? `the range ${dependency.range} allows the default version ${latest}` : "same major version, and the lowest allowed version is less than 180 days older than the default version (or its date is not known)" }),
        }),
      );
    }
  }
  return out;
}

function endpointDeprecatedLive(_inventory: OrgInventory, extra: DeriveExtra): Derived {
  const out: Derived = { facts: [], notCompared: [] };
  const probe = extra.probe;
  if (!probe) {
    const note = extra.probeNote ?? { reason: "probe-off" as const, detail: "the probe runs only with --probe" };
    out.notCompared.push({ family: "", surfaces: [], what: "endpoint-deprecated-live", reason: note.reason, detail: note.detail });
    return out;
  }
  if (probe.stoppedBy === "budget" && probe.skipped > 0) {
    out.notCompared.push({ family: "", surfaces: [], what: "endpoint-deprecated-live", reason: "budget", detail: `${probe.sent} requests sent, ${probe.skipped} routes left for the request budget` });
  }
  for (const observation of probe.observations) {
    if (observation.outcome !== "deprecated" || !observation.signal) continue;
    const calledBy = observation.calledBy ?? [];
    out.facts.push(
      fact({
        kind: "endpoint-deprecated-live",
        detail: {
          kind: "endpoint-deprecated-live",
          operationKey: observation.operationKey,
          url: observation.url,
          status: observation.status,
          signal: observation.signal,
          text: observation.text ?? "",
          ...(observation.replacement ? { replacement: observation.replacement } : {}),
          calledBy,
          ...(observation.listedAt ? { listedAt: observation.listedAt } : {}),
        },
        blame: "api",
        subject: "api",
        operationKey: observation.operationKey,
        evidenceClass: "executed-wire",
        sides: [
          { source: "api", link: observation.url, excerpt: `HTTP ${observation.status}: ${observation.text ?? ""}` },
          { source: calledBy[0] ?? "docs", link: observation.listedAt ?? "", excerpt: `${observation.operationKey} is listed here` },
        ],
        anchors: [],
        curl: `curl -sS -H 'accept: application/json' '${observation.url}'`,
        shown: true,
      }),
    );
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Rows that are about the run, not one rule
// ------------------------------------------------------------------------------------------------

function runRows(inventory: OrgInventory): NotCompared[] {
  const rows: NotCompared[] = [];
  for (const family of inventory.apis) {
    if (family.surfaces.length === 1) rows.push({ family: family.id, surfaces: [family.surfaces[0]!.id], what: "manifest-endpoint-gap", reason: "single-surface", detail: `${family.surfaces[0]!.id} is the only surface of this API` });
    for (const surface of family.surfaces) {
      for (const failure of surface.manifestFailures ?? []) rows.push({ family: family.id, surfaces: [surface.id], what: "manifest-endpoint-gap", reason: "manifest-unreadable", detail: `${failure.path}: ${failure.error}` });
    }
  }
  if (!inventory.limits.complete) {
    const left = inventory.skipped.filter((row) => row.reason === "budget").length;
    const why = inventory.limits.stoppedBy || !inventory.limits.networkErrors ? `the run stopped (${inventory.limits.stoppedBy ?? "incomplete"})` : networkLine(inventory.limits.networkErrors);
    rows.push({ family: "", surfaces: [], what: "manifest-endpoint-gap", reason: "budget", detail: `${why}${left ? `; ${left} repositories were not read` : ""}` });
  }
  return rows;
}

export const FACT_RULES: readonly FactRule[] = [
  { kind: "api-version-lag", derive: (inventory) => apiVersionLag(inventory) },
  { kind: "generator-input-lag", derive: (inventory) => generatorInputLag(inventory) },
  { kind: "manifest-endpoint-gap", derive: (inventory) => manifestEndpointGap(inventory) },
  { kind: "release-lag", derive: (inventory) => releaseLag(inventory) },
  { kind: "registry-vs-repo-mismatch", derive: (inventory) => registryVsRepoMismatch(inventory) },
  { kind: "dead-package-pointer", derive: (inventory) => deadPackagePointer(inventory) },
  { kind: "deprecated-or-archived-still-installable", derive: (inventory) => deprecatedStillInstallable(inventory) },
  { kind: "surface-pins-old-sdk", derive: (inventory) => surfacePinsOldSdk(inventory) },
  { kind: "endpoint-deprecated-live", derive: endpointDeprecatedLive },
];

/** The surface pairs a sibling fact is about. */
function pairsOf(fact: OrgFact): string[] {
  const pairKey = (a: string, b: string): string => [a, b].sort().join("\0");
  const detail = fact.detail;
  if (detail.kind === "api-version-lag") {
    return detail.values.filter((row) => row.apiVersion === detail.newest).map((row) => pairKey(detail.surface, row.surface));
  }
  if (detail.kind === "generator-input-lag") {
    const same = sameInput(detail.field);
    const out: string[] = [];
    for (const a of detail.values) for (const b of detail.values) if (a.surface < b.surface && same(a.value) !== same(b.value)) out.push(pairKey(a.surface, b.surface));
    return out;
  }
  if (detail.kind === "manifest-endpoint-gap") return [pairKey(detail.has, detail.lacks)];
  return [];
}

/** A sibling fact whose every pair already has a shown fact of a stronger kind is hidden (design-pr2.md 5.7). */
function hideCovered(facts: OrgFact[]): OrgFact[] {
  const covered = new Map<string, FactKind>();
  const ordered = [...facts].sort((a, b) => SIBLING_ORDER.indexOf(a.kind) - SIBLING_ORDER.indexOf(b.kind));
  const result = new Map<OrgFact, OrgFact>();
  for (const item of ordered) {
    const rank = SIBLING_ORDER.indexOf(item.kind);
    const pairs = pairsOf(item);
    if (rank < 0 || !item.shown || !pairs.length) {
      result.set(item, item);
      continue;
    }
    const stronger = pairs.map((pair) => covered.get(pair)).filter((kind): kind is FactKind => kind !== undefined && SIBLING_ORDER.indexOf(kind) < rank);
    if (stronger.length === pairs.length) {
      result.set(item, { ...item, shown: false, hiddenBecause: `the same surfaces already have a shown ${stronger[0]} fact` });
      continue;
    }
    for (const pair of pairs) if (!covered.has(pair)) covered.set(pair, item.kind);
    result.set(item, item);
  }
  return facts.map((item) => result.get(item) ?? item);
}

export function deriveFacts(inventory: OrgInventory, extra: DeriveExtra = {}): { facts: OrgFact[]; notCompared: NotCompared[] } {
  const facts: OrgFact[] = [];
  const notCompared: NotCompared[] = runRows(inventory);
  for (const rule of FACT_RULES) {
    const derived = rule.derive(inventory, extra);
    facts.push(...derived.facts);
    notCompared.push(...derived.notCompared);
  }
  return { facts: hideCovered(facts), notCompared };
}
