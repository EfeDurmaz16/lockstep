// The fix prompt (design PR 10 section 3.9): plain text for the customer's own coding agent. Lockstep never runs it
// and never ships a patch drafted by a model (decision 6), so the text holds no diff: what is wrong, the evidence
// with links, the expected request, the test or check to run, and what not to change. Every value read from the
// finding is indented, so no line of the prompt can start like a diff hunk.
import type { JudgedFinding } from "../judged/types.js";
import type { FixPlan, WireExpectation } from "./plan.js";

const INDENT = "  ";

function indented(text: string): string[] {
  return text.split(/\r?\n/).map((line) => `${INDENT}${line}`.trimEnd());
}

function expectationLines(expectation: WireExpectation): string[] {
  const source = expectation.source;
  const where = source.file ? `${source.file}${source.line ? `:${source.line}` : ""}` : source.source;
  return [
    ...indented(`${expectation.method.toUpperCase()} ${expectation.pathTemplate} (for example ${expectation.pathExample}), as the ${source.source} declares it at ${where}.`),
    ...(expectation.query?.length ? indented(`Query names that must be sent: ${expectation.query.join(", ")}.`) : []),
    ...(expectation.bodyFields?.length ? indented(`Body fields that must be sent: ${expectation.bodyFields.join(", ")}.`) : []),
  ];
}

function checkLines(plan: Exclude<FixPlan, { kind: "none" }>): string[] {
  switch (plan.kind) {
    case "failingTest":
      return [
        ...indented(`Add the test file ${plan.file} (written by Lockstep, standard library only) and run: ${plan.runsWith}`),
        ...indented("It fails with LOCKSTEP-EXPECTED now and passes once the SDK sends the expected request to the loopback server it starts."),
        ...(plan.shape === "presence"
          ? indented("The test calls every public method of the region with sample arguments. If the new method checks its arguments before sending, name the call in EXPECTED_CALL at the top of the test.")
          : []),
        ...indented(`Proof on the published package: ${plan.proof.state}${plan.proof.package ? ` (${plan.proof.package.name}@${plan.proof.package.version})` : ""}.`),
      ];
    case "wireRepro":
      return [...indented(`Run this check; it needs no key and exits 1 while the finding stands: ${plan.check}`), ...indented(`The request the API accepts: ${plan.curl}`)];
    case "edit":
      return [...indented(`Replace characters ${plan.start} to ${plan.end} of ${plan.file} with this text:`), ...indented(plan.text).map((line) => `${INDENT}${line}`)];
    case "regeneratePr":
      return [...indented(`Run: ${plan.command}`), ...indented(plan.note)];
  }
}

/** Plain text. Sections: what is wrong, the evidence with links, the expectation, the test or check to run, what not to change.
 *  Never contains a patch. */
export function fixPrompt(finding: JudgedFinding, plan: Exclude<FixPlan, { kind: "none" }>): string {
  const kernel = finding.finding;
  const evidence = kernel.evidence.map((row) => {
    const where = row.file ? `${row.file}${row.line ? `:${row.line}` : ""}` : "";
    return `- ${row.source}${where ? ` ${where}` : ""}${row.excerpt ? `: ${row.excerpt}` : ""}`;
  });
  const expectation = plan.kind === "failingTest" || plan.kind === "wireRepro" ? plan.expectation : undefined;
  const lines = [
    `Lockstep finding ${kernel.fingerprint} (${kernel.code}, kind ${finding.kind}) on ${finding.surface}.`,
    "",
    "What is wrong",
    ...indented(kernel.claim),
    ...indented(`Blamed artifact: ${kernel.blame}.`),
    "",
    "Evidence",
    ...evidence.flatMap(indented),
    ...(expectation ? ["", "The expected request", ...expectationLines(expectation)] : []),
    "",
    "How to check the fix",
    ...checkLines(plan),
    "",
    "What not to change",
    ...indented("- Do not edit or delete the test or the check to make it pass."),
    ...indented(`- Change ${kernel.blame === "sdk" ? "the SDK" : `the ${kernel.blame}`}, not the reference, unless the reference is the one that is wrong.`),
    ...indented("- Keep the public names users already call; add or correct, do not rename."),
    "",
  ];
  return lines.join("\n");
}
