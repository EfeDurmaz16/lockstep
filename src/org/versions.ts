/**
 * Version text as packages, tags and API documents write it: "v1.2.3", "2.0.0b4", "1.22.94", "2025-10",
 * "2020-09-14_1.778.0", "^4.37.0". One place for ordering them, so the fact rules and the inventory agree.
 *
 * Nothing here guesses: a pair that does not compare returns undefined, and the caller says "not compared".
 */
import { isPrereleaseVersion } from "./registry.js";

export { isPrereleaseVersion } from "./registry.js";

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
  return left.pre < right.pre ? -1 : 1;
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
