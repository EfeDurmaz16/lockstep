// Names and placeholders the docs judges share: the one "did you mean" (levenshtein, nearestName, moved from
// v1 docs-check spec.ts), what a docs page writes where an id, a value or a host goes, and a docs path cleaned of
// its host. Every docs file that needs one of these imports it from here. levenshtein is the one edit distance in
// src (recover/build.ts uses it too); the generated CLI carries its own copy in the cli-kit/runtime.ts template text.


export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = temp;
    }
  }
  return row[b.length]!;
}

/** The closest name by edit distance, case and separator blind, if it is close enough to be a rename or typo. */
export function nearestName(name: string, choices: Iterable<string>): string | undefined {
  const fold = (value: string) => value.toLowerCase().replace(/[-_\s]/g, "");
  const target = fold(name);
  let best: string | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const choice of choices) {
    if (choice === name) continue;
    const folded = fold(choice);
    if (folded === target) return choice;
    const distance = levenshtein(target, folded);
    const prefix = folded.startsWith(target) || target.startsWith(folded) || (target.length >= 2 && folded.endsWith(target)) || (folded.length >= 2 && target.endsWith(folded));
    const score = prefix ? Math.min(distance, 2) - 0.5 : distance;
    if (score < bestScore) {
      bestScore = score;
      best = choice;
    }
  }
  if (!best) return undefined;
  const limit = Math.max(2, Math.floor(Math.max(target.length, fold(best).length) * 0.4));
  return bestScore <= limit ? best : undefined;
}


const DOC_PLACEHOLDER = /^(\{\{?[^}]+\}?\}|:[A-Za-z_][\w-]*|<[^>]+>|\$\{?[A-Za-z_][\w]*\}?|\[[^\]]+\]|%[A-Za-z_]+%|[A-Z][A-Z0-9_]{2,}|YOUR_[\w]+)$/;

/** A path segment a docs page writes where an id goes: {id}, :id, <ID>, {{id}}, $ID, YOUR_ID. */
export function isDocPlaceholder(segment: string): boolean {
  return DOC_PLACEHOLDER.test(segment);
}

const VALUE_PLACEHOLDER = /^(\{\{.*\}\}|<.*>|\$\{?[A-Za-z_][\w]*\}?|YOUR_[\w]+|\.\.\.|…|xxx+|string|value)$|^\[.*\]$/i;

/** A literal that stands for "put your value here": "<email>", "string", "...". Never judged as a value. */
export function isValuePlaceholder(value: unknown): boolean {
  return typeof value === "string" && VALUE_PLACEHOLDER.test(value.trim());
}

/** The path of a wire call with the host gone, one leading slash, no trailing slash. */
export function cleanDocPath(path: string): string {
  let out = path.replace(/^https?:\/\/[^/]*/i, "").replace(/[?#].*$/, "").replace(/\/{2,}/g, "/");
  if (out.length > 1) out = out.replace(/\/+$/, "");
  return out.startsWith("/") ? out : `/${out}`;
}

/** A host written as a placeholder at the start of a URL: $HOST, ${HOST}, {{baseUrl}}, <host>, {host}, %HOST%, YOUR_DOMAIN, [host]. */
export const PLACEHOLDER_HOST = /^(\$\{?[A-Za-z_][\w]*\}?|\{\{[^}]+\}\}|<[^>]+>|\{[^}]+\}|%[A-Z_]+%|YOUR_[A-Z_]+|\[[^\]]+\])/;
