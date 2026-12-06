// The Python SDK checker of v1 docs-check (judge/py-legacy), on an index built from the Python frontend's facts, as a judge, for what PR 4's method graph cannot judge
// yet: the keys of a dict argument against a TypedDict parameter, and keys read from a TypedDict result
// (unknown-response-field). It runs on Python blocks that import a Python SDK given with a local root. Kinds the
// graph-based SDK judge (judge/sdk.ts) already reports for keyword arguments are left to it, so one mistake is one
// issue. Delete this file and judge/py-legacy once PR 4's MethodNode carries TypedDict keys and return types (a
// core change request).
import type { Evidence } from "../../findings/types.js";
import type { DocBlock, SdkCall } from "../types.js";
import { blockEvidence, outsideReason } from "./common.js";
import { pySdkIndexOf } from "../../read/legacy/py-index.js";
import { checkPythonSdkCalls, readPythonScript, type PySdkIndex } from "./py-legacy/py-sdk.js";
import type { DocsIssue, Judge, JudgeInput, Observation } from "./types.js";

/** The kinds sdk.ts reports from keyword arguments; py-legacy keeps them only when the key is not a keyword argument. */
const ARGUMENT_KINDS = new Set(["unknown-sdk-argument", "missing-sdk-argument"]);
/** Kinds the graph judge always covers. */
const GRAPH_KINDS = new Set(["unknown-sdk-method", "invalid-sdk-value"]);

async function pySdksOf(input: JudgeInput): Promise<Array<{ artifact: string; index: PySdkIndex }>> {
  const out: Array<{ artifact: string; index: PySdkIndex }> = [];
  for (const entry of input.sdks) {
    if (entry.language !== "python" || !entry.root) continue;
    try {
      out.push({ artifact: entry.artifact, index: await pySdkIndexOf(entry.root, entry.read?.model.package?.name) });
    } catch {
      // No package found under the root: the graph judge still reads its model.
    }
  }
  return out;
}

/** Keyword argument names the block's lowered SDK calls pass: sdk.ts judges those. */
function keywordNames(block: DocBlock): Set<string> {
  const out = new Set<string>();
  for (const call of block.lowered.filter((item): item is SdkCall => item.kind === "sdk")) {
    const dict = call.args.length === 1 && call.args[0]?.t === "obj";
    if (!dict) for (const name of Object.keys(call.named)) out.add(name);
  }
  return out;
}

export const sdkPyJudge: Judge = {
  id: "sdk-py",
  async run(input: JudgeInput): Promise<Observation> {
    const observation: Observation = { judge: "sdk-py", judged: [], notJudged: [], issues: [], claims: [] };
    const sdks = await pySdksOf(input);
    if (!sdks.length) return observation;
    for (const block of input.model.blocks) {
      if (block.language !== "python") continue;
      if (!sdks.some(({ index }) => new RegExp(`(^|\\n)\\s*(from|import)\\s+${index.packageName.replace(/[.]/g, "\\.")}\\b`).test(block.code))) continue;
      if (outsideReason(block)) continue;
      const outcome = checkPythonSdkCalls(readPythonScript(block.code), sdks.map(({ index }) => index), block.code);
      if (!outcome.sdk) continue;
      // A block the checker could not follow in full is left to the graph judge's verdict, never passed here.
      if (!outcome.skipped && !outcome.unfollowed.length) observation.judged.push(block.id);
      const artifact = sdks.find(({ index }) => index.packageName === outcome.sdk)?.artifact ?? `sdk:${outcome.sdk}`;
      const keywords = keywordNames(block);
      for (const issue of outcome.issues) {
        if (GRAPH_KINDS.has(issue.kind)) continue;
        if (ARGUMENT_KINDS.has(issue.kind) && keywords.has(issue.found ?? issue.expected ?? "")) continue;
        const span = issue.offset !== undefined ? { start: issue.offset, end: issue.offset + (issue.found?.length ?? 1) } : undefined;
        const sdkEvidence: Evidence = { class: "static-resolved", source: artifact, excerpt: issue.message.slice(0, 240) };
        const edit = issue.edits?.length === 1 ? issue.edits[0] : undefined;
        const done: DocsIssue = {
          kind: issue.kind,
          blocks: [block.id],
          ...(issue.found !== undefined ? { found: issue.found } : {}),
          ...(issue.expected !== undefined ? { expected: issue.expected } : {}),
          evidence: [blockEvidence(block, "static-resolved", span), sdkEvidence],
          severity: issue.severity === "error" ? "high" : "medium",
          ...(edit ? { edit: { block: block.id, ...edit } } : {}),
        };
        observation.issues.push(done);
      }
    }
    return observation;
  },
};
