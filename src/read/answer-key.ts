// How much of a generated SDK's own answer key (its embedded spec, endpoint table, method reference
// or stats file) the read requests cover. A key with rows read at 0.9 or more judges the source by
// itself; a key that states only a count never does (keyJudges).
import { compileRoutes } from "../match/route.js";
import { matchTemplate } from "../match/template.js";
import type { AnswerKey } from "./inputs.js";
import { hasNameGuess, type AnswerKeyResult, type RequestFact } from "./model.js";

/** A URL fragment is never sent: Speakeasy writes "/x#initiate" to keep two operations on one path apart. */
function withoutFragment(path: string): string {
  return path.replace(/#[^/]*$/, "");
}

/**
 * Rows matched by at least one request (matchTemplate exact or hole-literal), requests that match no
 * row, and recall = matched / operations (0 when the key is empty). A name-guessed request never counts.
 * A key that states only a count (a stats file, a method list without verbs and paths) is compared by
 * number: matched is the count of distinct request routes up to the stated count, recall is that over
 * the count (capped at 1), and extra is the routes above the count. Any N distinct routes reach N, whatever
 * they are, so such a result carries countOnly and judges nothing (together-py: 195 distinct routes, among
 * them upload helpers, filled a count of 179 at graph share 0.68).
 */
export function answerKeyRecall(requests: readonly RequestFact[], key: AnswerKey, basePaths: readonly string[] = []): AnswerKeyResult {
  const read = requests.filter((fact) => !hasNameGuess(fact));
  if (key.operations.length === 0 && key.count !== undefined && key.count > 0) {
    const routes = new Set(read.map((fact) => fact.shape)).size;
    const matched = Math.min(routes, key.count);
    return { kind: key.kind, source: key.source, operations: key.count, matched, extra: Math.max(0, routes - key.count), recall: Number((matched / key.count).toFixed(4)), countOnly: true };
  }
  const table = compileRoutes(
    key.operations.map((operation, index) => ({ method: operation.verb, path: withoutFragment(operation.path), value: index })),
    { basePaths },
  );
  const matched = new Set<number>();
  // One match per distinct request route: a generated SDK sends the same route from a sync and an async client.
  const rowsOf = new Map<string, number[]>();
  let extra = 0;
  for (const fact of read) {
    const route = `${fact.verb} ${fact.pathTemplate}`;
    let rows = rowsOf.get(route);
    if (!rows) {
      rows = [];
      for (const match of matchTemplate(table, fact.verb, fact.pathTemplate, { basePaths })) {
        if (match.kind !== "exact" && match.kind !== "hole-literal") break;
        rows.push(match.value);
      }
      rowsOf.set(route, rows);
    }
    for (const row of rows) matched.add(row);
    if (!rows.length) extra += 1;
  }
  const operations = key.operations.length;
  return { kind: key.kind, source: key.source, operations, matched: matched.size, extra, recall: operations === 0 ? 0 : Number((matched.size / operations).toFixed(4)) };
}
