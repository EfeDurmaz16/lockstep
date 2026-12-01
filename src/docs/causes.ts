// Root causes of docs findings. One mistake on a docs site usually shows up many times: a curl tab that drops a
// field the other tabs send is a finding per tab and per page, and a Markdown twin that lacks the shell sample is
// a finding per page. A cause groups the findings that repeat one fact, so a reader sees how many fixes there
// are, not only how many findings. Every finding stays in the report; a cause only counts and points at them.
//
// The rule. Two findings share a cause when they have the same code and the same found and expected values once
// the parts that only say where the fact was seen are taken out:
//   - the page (it is never part of the key);
//   - the operation, when it is written inside a value ("Request body breaks the schema on POST /x");
//   - the tab language that leads a tab-mismatch value ("ruby: body field stream"), since every tab that
//     disagrees with the same tab is one disagreement;
//   - the order of the language list in a twin-lossy value.
// The operation key itself is not part of the cause: the same wrong value on two operations (a body field
// "stream" in the curl tab of /v1/chat and of /v2/chat) is one template or one generator mistake. A finding with
// no found and no expected value has nothing to compare, so its cause is its code, operation and kind.
import type { Finding, FindingCode } from "../findings/types.js";

export interface DocsCause {
  /** code, then the found and the expected shape, joined by " | ". */
  key: string;
  code: FindingCode;
  /** Findings with this cause. */
  count: number;
  /** The fingerprint of the first finding with this cause, in report order. */
  example: string;
}

const OPERATION_TEXT = /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S*/g;
const TAB_LANGUAGE = /^[A-Za-z0-9#+._-]+: /;
const TWIN_LANGUAGES = /^(.*) as on the HTML page$/;

function anchorValue(finding: Finding, prefix: "found:" | "expected:"): string | undefined {
  const hit = (finding.anchors ?? []).find((anchor) => anchor.startsWith(prefix));
  return hit === undefined ? undefined : hit.slice(prefix.length);
}

function shapeOf(finding: Finding, value: string | undefined): string {
  if (value === undefined) return "-";
  let shape = value.replace(OPERATION_TEXT, "<op>");
  if (finding.kind === "tab-mismatch") shape = shape.replace(TAB_LANGUAGE, "");
  if (finding.kind === "twin-lossy") shape = shape.replace(TWIN_LANGUAGES, (_all, list: string) => `${list.split(", ").sort().join(", ")} as on the HTML page`);
  return shape.replace(/\s+/g, " ").trim();
}

/** The cause key of one finding (see the rule above). */
export function causeKey(finding: Finding): string {
  const found = anchorValue(finding, "found:");
  const expected = anchorValue(finding, "expected:");
  if (found === undefined && expected === undefined) return [finding.code, finding.operationKey ?? "-", finding.kind].join(" | ");
  return [finding.code, shapeOf(finding, found), shapeOf(finding, expected)].join(" | ");
}

/** The causes of a list of findings, most findings first, then by key. */
export function docsCauses(findings: readonly Finding[]): DocsCause[] {
  const byKey = new Map<string, DocsCause>();
  for (const finding of findings) {
    const key = causeKey(finding);
    const cause = byKey.get(key);
    if (cause) cause.count += 1;
    else byKey.set(key, { key, code: finding.code, count: 1, example: finding.fingerprint });
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
