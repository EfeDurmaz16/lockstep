// How much of a generated SDK's own answer key (its embedded spec, endpoint table or method
// reference) the read requests cover. A key read at 0.9 or more judges the source by itself.
import { compileRoutes } from "../match/route.js";
import { matchTemplate } from "../match/template.js";
import type { AnswerKey } from "./inputs.js";
import { hasNameGuess, type AnswerKeyResult, type RequestFact } from "./model.js";

/**
 * Rows matched by at least one request (matchTemplate exact or hole-literal), requests that match no
 * row, and recall = matched / operations (0 when the key is empty). A name-guessed request never counts.
 */
export function answerKeyRecall(requests: readonly RequestFact[], key: AnswerKey, basePaths: readonly string[] = []): AnswerKeyResult {
  const table = compileRoutes(key.operations.map((operation, index) => ({ method: operation.verb, path: operation.path, value: index })), { basePaths });
  const matched = new Set<number>();
  let extra = 0;
  for (const fact of requests) {
    if (hasNameGuess(fact)) continue;
    let hit = false;
    for (const match of matchTemplate(table, fact.verb, fact.pathTemplate, { basePaths })) {
      if (match.kind !== "exact" && match.kind !== "hole-literal") break;
      matched.add(match.value);
      hit = true;
    }
    if (!hit) extra += 1;
  }
  const operations = key.operations.length;
  return { kind: key.kind, source: key.source, operations, matched: matched.size, extra, recall: operations === 0 ? 0 : Number((matched.size / operations).toFixed(4)) };
}
