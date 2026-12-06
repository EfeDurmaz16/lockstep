// The two words a generated test prints (design PR 10 section 4.8). A proof is "failed-as-expected" only when the
// output holds EXPECTED_MARKER: a request reached the loopback server and none matched. NOT_SENT_MARKER says the
// test could not drive the SDK at all, which is never a proof of the finding.

export const EXPECTED_MARKER = "LOCKSTEP-EXPECTED";
export const NOT_SENT_MARKER = "LOCKSTEP-NOT-SENT";

/** The expectation as every template embeds it: the method, the path with sample values, and the names that must be present. */
export interface ExpectedRequest {
  method: string;
  path: string;
  /** Server path prefixes a request may carry in front of `path` ("/v1"). */
  basePaths: string[];
  query: string[];
  body: string[];
}

/** One line of text as comment lines of a language: no line break inside, at most 200 characters a line. */
export function commentLines(prefix: string, lines: readonly string[]): string {
  return lines
    .flatMap((line) => line.replace(/\r?\n/g, " ").match(/.{1,200}(\s|$)|.{1,200}/g) ?? [""])
    .map((line) => `${prefix} ${line.trimEnd()}`.trimEnd())
    .join("\n");
}

/**
 * The failure line of a test that ran and found the finding standing, as each template prints it ("LOCKSTEP-EXPECTED:
 * expected one POST /v1/shipments ..." or "... no method sent GET /v1/orders/x1/items ..."). Matched on the printed
 * message, not on the bare word: a traceback that quotes the test's own source line must not count.
 */
export const EXPECTED_OUTPUT = /LOCKSTEP-EXPECTED: (?:expected one|no method sent) [A-Z]+ \//;
