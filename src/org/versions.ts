/**
 * Version text as packages, tags and API documents write it: "v1.2.3", "2.0.0b4", "1.22.94", "2025-10",
 * "2020-09-14_1.778.0", "^4.37.0". One place for ordering them, so the fact rules and the inventory agree.
 *
 * Nothing here guesses: a pair that does not compare returns undefined, and the caller says "not compared".
 */
/** A prerelease by its version text: "-alpha", "-beta.2", "rc1", "1.0.0.dev3", "dev-master". */
export function isPrereleaseVersion(version: string): boolean {
  return /-|(^|[.\d])(a|b|rc|alpha|beta|pre|preview|dev)\d*$/i.test(version.replace(/^v/, "")) || /^dev-/.test(version);
}

interface LooseVersion {
  numbers: number[];
  /** The text after the numeric core ("-alpha.74", "b4", ".dev3"); "" for a release. */
  pre: string;
}

/** "v1.2.3" -> [1,2,3]; "2.0.0b4" -> [2,0,0] pre "b4"; "2020-09-14_1.778.0" is not loose (see compareApiVersions). */
function looseVersion(text: string): LooseVersion | undefined {
  const match = /^v?(\d+(?:\.\d+)*)(.*)$/i.exec(text.trim());
  if (!match) return undefined;
  const pre = match[2]!.replace(/^\+.*$/, "");
  if (pre && !/^[-.]?[A-Za-z0-9.-]+$/.test(pre)) return undefined;
  return { numbers: match[1]!.split(".").map(Number), pre };
}

/** -1, 0 or 1; undefined when either side is not a dotted number. A release sorts after its prereleases. */
export function compareReleaseVersions(a: string, b: string): number | undefined {
  const left = looseVersion(a);
  const right = looseVersion(b);
  if (!left || !right) return undefined;
  const length = Math.max(left.numbers.length, right.numbers.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left.numbers[i] ?? 0) - (right.numbers[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  // Prerelease identifiers in order, numbers as numbers: "dev.13" after "dev.3" (it compared as text before).
  return compareVersionsByParts(a, b) ?? (left.pre < right.pre ? -1 : 1);
}

/** The leading number of a version ("v13.4.0" -> 13); undefined when there is none. */
export function majorOf(version: string): number | undefined {
  const parsed = looseVersion(version);
  return parsed ? parsed.numbers[0] : undefined;
}

/**
 * The lowest version a dependency range allows, when the range names one: "^4.37.0" -> "4.37.0", "~1.2" -> "1.2",
 * ">=2.0.0,<3" -> "2.0.0", "13.4.0" -> "13.4.0", "v1.8.0" (go.mod) -> "v1.8.0". undefined for "*", "latest", a URL
 * or a git reference.
 */
export function rangeFloor(range: string): string | undefined {
  const text = range.trim();
  if (!text || /^(\*|x|latest|next)$/i.test(text) || /:\/\/|^git|^file:|^link:|^workspace:/i.test(text)) return undefined;
  const first = text.split(/\s*\|\|\s*/)[0]!;
  const lower = /(?:^|[\s,])(?:\^|~>?|>=|==|=|~=)?\s*(v?\d+(?:\.\d+)*(?:[-.]?[A-Za-z][A-Za-z0-9.]*)?)/.exec(first);
  if (!lower) return undefined;
  // "<3" alone is an upper bound, not a floor.
  if (/^\s*</.test(first) && !/>=?/.test(first)) return undefined;
  return lower[1];
}

export type ApiVersionForm = "date" | "number" | "v-number";

/**
 * The form of an API version: a date ("2025-10", "2026-07-01", "2024_10"), a bare number ("71"), or "v<number>"
 * ("v72", "v2.1"). undefined for anything else ("2020-09-14_1.778.0", "1.0.0").
 */
export function apiVersionForm(value: string): ApiVersionForm | undefined {
  const text = value.trim();
  if (/^\d{4}[-_]\d{2}(?:[-_]\d{2})?$/.test(text)) return "date";
  if (/^\d{1,4}$/.test(text)) return "number";
  if (/^v\d+(?:\.\d+)?$/i.test(text)) return "v-number";
  return undefined;
}

/** -1, 0 or 1 between two API versions of the same form; undefined when the forms differ or are unknown. */
export function compareApiVersions(a: string, b: string): number | undefined {
  const form = apiVersionForm(a);
  if (!form || form !== apiVersionForm(b)) return undefined;
  if (form === "date") {
    const left = a.trim().replace(/_/g, "-");
    const right = b.trim().replace(/_/g, "-");
    return left === right ? 0 : left < right ? -1 : 1;
  }
  return compareReleaseVersions(a.replace(/^v/i, ""), b.replace(/^v/i, ""));
}

/** True for a version that should never be read as a released number: a prerelease, "0.0.0", or a semantic-release placeholder. */
export function isPlaceholderVersion(version: string): boolean {
  const text = version.trim();
  return isPrereleaseVersion(text) || /^v?0\.0\.0(?:$|[-+])/.test(text);
}

/** Whole days from `from` to `to` (ISO times), rounded down; undefined when either is not a time. */
export function daysBetween(from: string | undefined, to: string | undefined): number | undefined {
  if (!from || !to) return undefined;
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return Math.floor((end - start) / 86_400_000);
}

interface Pep440Version {
  release: number[];
  /** a (0), b (1) or rc (2), with its number. */
  pre?: [number, number];
  post?: number;
  dev?: number;
}

const PEP440 = /^v?(\d+(?:\.\d+)*)(?:[-_.]?(a|alpha|b|beta|c|rc|pre|preview)[-_.]?(\d*))?(?:-(\d+)|[-_.]?(?:post|rev|r)[-_.]?(\d*))?(?:[-_.]?dev[-_.]?(\d*))?(?:\+[a-z0-9.]+)?$/;

/** A Python version in PEP 440's normal form, from the spellings PEP 440 accepts ("2.19.4-3" is "2.19.4.post3"). */
function pep440(text: string): Pep440Version | undefined {
  const match = PEP440.exec(text.trim().toLowerCase());
  if (!match) return undefined;
  const phase = match[2] ? (/^(a|alpha)$/.test(match[2]) ? 0 : /^(b|beta)$/.test(match[2]) ? 1 : 2) : undefined;
  const post = match[4] ?? match[5];
  return {
    release: match[1]!.split(".").map(Number),
    ...(phase !== undefined ? { pre: [phase, Number(match[3] || 0)] as [number, number] } : {}),
    ...(post !== undefined ? { post: Number(post || 0) } : {}),
    ...(match[6] !== undefined ? { dev: Number(match[6] || 0) } : {}),
  };
}

/**
 * -1, 0 or 1 between two Python versions by PEP 440 (dev < a < b < rc < release < post), so two spellings of one
 * version compare equal. undefined when either is not a PEP 440 version.
 */
export function comparePep440(a: string, b: string): number | undefined {
  const left = pep440(a);
  const right = pep440(b);
  if (!left || !right) return undefined;
  const key = (version: Pep440Version): number[] => [
    version.pre ? version.pre[0] : version.dev !== undefined && version.post === undefined ? -1 : 3,
    version.pre ? version.pre[1] : 0,
    version.post ?? -1,
    version.dev ?? Number.MAX_SAFE_INTEGER,
  ];
  const length = Math.max(left.release.length, right.release.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left.release[i] ?? 0) - (right.release[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  const [l, r] = [key(left), key(right)];
  for (let i = 0; i < l.length; i += 1) if (l[i] !== r[i]) return Math.sign(l[i]! - r[i]!);
  return 0;
}

/** A Go pseudo-version (v0.178.1-0.20261029144255-9f93a8f48a82): a commit the proxy can serve, not a release. */
export function isGoPseudoVersion(version: string): boolean {
  return /(^|[-.])(0\.)?\d{14}-[0-9a-f]{12}$/.test(version.trim());
}

/**
 * -1, 0 or 1 by the numeric core, then the prerelease identifiers in order, numbers as numbers ("dev.13" after
 * "dev.3", "beta.4" after "beta.0"); a release after its prereleases. undefined when either is not a dotted number.
 */
export function compareVersionsByParts(a: string, b: string): number | undefined {
  const parse = (text: string): { core: number[]; pre: string[] } | undefined => {
    const match = /^v?(\d+(?:\.\d+)*)(?:[-.]?([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(text.trim());
    return match ? { core: match[1]!.split(".").map(Number), pre: match[2] ? match[2].split(/[.-]/).filter(Boolean) : [] } : undefined;
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return undefined;
  for (let i = 0; i < Math.max(left.core.length, right.core.length); i += 1) {
    const diff = (left.core[i] ?? 0) - (right.core[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  if (!left.pre.length || !right.pre.length) return left.pre.length === right.pre.length ? 0 : left.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i += 1) {
    const l = left.pre[i];
    const r = right.pre[i];
    if (l === undefined || r === undefined) return l === undefined ? -1 : 1;
    if (l === r) continue;
    const ln = /^\d+$/.test(l);
    const rn = /^\d+$/.test(r);
    if (ln && rn) return Math.sign(Number(l) - Number(r));
    if (ln !== rn) return ln ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

/**
 * True when a dependency range admits `version`, so a fresh install can resolve to it; false when it does not;
 * undefined when the range is not one of the forms read here. Read: npm and Cargo-style "^1.2.3", "~1.2.3",
 * RubyGems "~> 1.2", comparator lists (">=1.2.0 <2", ">=1.2,<2", "==1.2.3"), and a bare version (exact).
 * Only the first "||" alternative is read when it admits; any alternative that admits is enough.
 */
export function rangeAdmits(range: string, version: string): boolean | undefined {
  const target = version.trim();
  if (compareVersionsByParts(target, target) === undefined) return undefined;
  const alternatives = range.trim().split(/\s*\|\|\s*/).filter(Boolean);
  if (!alternatives.length) return undefined;
  let unread = false;
  for (const alternative of alternatives) {
    const admits = alternativeAdmits(alternative, target);
    if (admits) return true;
    if (admits === undefined) unread = true;
  }
  return unread ? undefined : false;
}

function alternativeAdmits(text: string, version: string): boolean | undefined {
  const cmp = (a: string, b: string): number | undefined => compareVersionsByParts(a, b);
  const parts = (core: string): number[] => core.replace(/^v/, "").split(/[-+]/)[0]!.split(".").map(Number);
  const caret = /^\^\s*(v?\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?)$/.exec(text);
  const tilde = /^~(?!>)\s*(v?\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?)$/.exec(text);
  const pessimistic = /^~>\s*(v?\d+(?:\.\d+){0,3})$/.exec(text);
  const upper = (floor: string, bump: number[]): boolean | undefined => {
    const low = cmp(version, floor);
    if (low === undefined) return undefined;
    if (low < 0) return false;
    const have = parts(version);
    for (let i = 0; i < bump.length; i += 1) if ((have[i] ?? 0) !== bump[i]) return false;
    // A prerelease of the next version is not inside the range.
    return !isPrereleaseVersion(version) || isPrereleaseVersion(floor);
  };
  if (caret) {
    const floor = parts(caret[1]!);
    const lead = floor.findIndex((part, index) => part !== 0 || index === floor.length - 1);
    return upper(caret[1]!, floor.slice(0, Math.max(lead, 0) + 1));
  }
  if (tilde) {
    const floor = parts(tilde[1]!);
    return upper(tilde[1]!, floor.slice(0, floor.length > 1 ? 2 : 1));
  }
  if (pessimistic) {
    const floor = parts(pessimistic[1]!);
    return upper(pessimistic[1]!, floor.slice(0, Math.max(floor.length - 1, 1)));
  }
  const comparators = text.split(/\s*,\s*|\s+(?=[<>=!~])/).filter(Boolean);
  if (!comparators.length) return undefined;
  for (const comparator of comparators) {
    const match = /^(>=|<=|>|<|==|=|!=)?\s*(v?\d+(?:\.\d+)*(?:[-.]?[0-9A-Za-z.]+)?)$/.exec(comparator);
    if (!match) return undefined;
    const order = cmp(version, match[2]!);
    if (order === undefined) return undefined;
    const op = match[1] ?? "=";
    const holds = op === ">=" ? order >= 0 : op === "<=" ? order <= 0 : op === ">" ? order > 0 : op === "<" ? order < 0 : op === "!=" ? order !== 0 : order === 0;
    if (!holds) return false;
  }
  return true;
}
