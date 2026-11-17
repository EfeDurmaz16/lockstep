/**
 * Read the CLI's own words into numbers and failure classes. Everything here is a
 * pure function of captured text, so each rule has a test with a real failing input.
 */

export interface InspectReading {
  operations: number;
  resources: number;
  omitted: number;
  omittedByClass: Record<string, number>;
  omittedLines: string[];
}

/** Parse `lockstep inspect` text: the summary line and the omitted-operations list. */
export function readInspect(stdout: string): InspectReading | undefined {
  const head = /^(\d+) operations? · (\d+) resources?/m.exec(stdout);
  if (!head) return undefined;
  const omittedHeader = /^(\d+) spec operations? omitted\s*$/m.exec(stdout);
  const omittedLines: string[] = [];
  if (omittedHeader) {
    const tail = stdout.slice((omittedHeader.index ?? 0) + omittedHeader[0].length);
    for (const line of tail.split("\n")) {
      if (/^- [A-Z]+ \S+/.test(line)) omittedLines.push(line.slice(2));
      else if (line.trim() !== "" && omittedLines.length > 0) break;
    }
  }
  const omittedByClass: Record<string, number> = {};
  for (const line of omittedLines) {
    const key = omissionClass(line);
    omittedByClass[key] = (omittedByClass[key] ?? 0) + 1;
  }
  return {
    operations: Number(head[1]),
    resources: Number(head[2]),
    omitted: omittedHeader ? Number(omittedHeader[1]) : 0,
    omittedByClass,
    omittedLines,
  };
}

/** Class of one omitted operation, from the reason the compiler printed for it. */
export function omissionClass(line: string): string {
  const reason = line.replace(/^[A-Z]+ \S+ - /, "");
  if (/GET request body/i.test(reason)) return "get-body";
  if (/not addressable|share a request|same request|twin/i.test(reason)) return "twin";
  if (/form body|bracket-encode/i.test(reason)) return "form-body";
  if (/security|auth|credential|scheme/i.test(reason)) return "auth";
  if (/multipart|binary|octet|stream|content type|media type/i.test(reason)) return "media-type";
  if (/response/i.test(reason)) return "response";
  if (/param/i.test(reason)) return "parameter";
  if (/method/i.test(reason)) return "method";
  return "other";
}

/** A crash is the runtime giving up, not the compiler refusing. It is its own class everywhere. */
export function crashClass(text: string): string | undefined {
  if (/Invalid string length/.test(text)) return "crash-string-length";
  if (/heap out of memory|JavaScript heap|Allocation failed/i.test(text)) return "crash-oom";
  if (/Maximum call stack size exceeded/.test(text)) return "crash-stack";
  return undefined;
}

/** Class of a refused parse, from the error the CLI printed. */
export function parseFailureClass(output: string): string {
  const crash = crashClass(output);
  if (crash) return `parse-${crash}`;
  if (/security requirement|securitySchemes|security scheme|unknown scheme|oauth2|scopes|auth/i.test(output)) return "parse-auth";
  if (/\$ref|could not resolve|unresolved|dangling|pointer/i.test(output)) return "parse-ref";
  if (/YAML|Unexpected token|in JSON|JSON at position|not valid JSON|parse error/i.test(output)) return "parse-syntax";
  if (/swagger|openapi version|unsupported version/i.test(output)) return "parse-version";
  if (/no operations|no paths/i.test(output)) return "parse-empty";
  return "parse-error";
}

export function generateFailureClass(output: string): string {
  const crash = crashClass(output);
  if (crash) return `generate-${crash}`;
  return "generate-error";
}

export interface TypecheckReading {
  errors: number;
  codes: Record<string, number>;
  first?: string;
}

/** Count `error TSnnnn` diagnostics from `tsc --pretty false`. */
export function readTsc(output: string): TypecheckReading {
  const codes: Record<string, number> = {};
  let errors = 0;
  let first: string | undefined;
  for (const line of output.split("\n")) {
    const match = /error (TS\d+):/.exec(line);
    if (!match) continue;
    errors += 1;
    const code = match[1] as string;
    codes[code] = (codes[code] ?? 0) + 1;
    first ??= line.trim();
  }
  return { errors, codes, ...(first ? { first } : {}) };
}

/** Keep only the most frequent codes so a table row stays one line. */
export function topCodes(codes: Record<string, number>, limit = 4): Record<string, number> {
  return Object.fromEntries(Object.entries(codes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit));
}

/** Class of a failed `check`, from its report text. */
export function checkFailureClass(output: string): string {
  const crash = crashClass(output);
  if (crash) return `check-${crash}`;
  if (/not run[;,]? .*(omitted|incomplete)|IR is incomplete/i.test(output)) return "check-refused-omissions";
  if (/INCONCLUSIVE/.test(output)) return "check-inconclusive";
  // Older builds print "Claim N", current ones "Check N".
  const claim = /^✗ (?:Check|Claim) (\d)/m.exec(output);
  if (claim) return `check-claim-${claim[1]}`;
  if (/^✗ Proposal/m.test(output) || /no runnable scenarios|no scenarios/i.test(output)) return "check-no-scenarios";
  if (/^✗ Generation/m.test(output)) return "check-generation";
  if (/^✗ API/m.test(output)) return "check-parse";
  return "check-error";
}

/** The first failed claim and the line or two under it, which name the cause. */
export function checkFailureDetail(stdout: string): string | undefined {
  const notRun = /^\s+(not run[^\n]*)/m.exec(stdout)?.[1];
  if (notRun) return notRun.trim();
  const block = /^✗ (?:Check|Claim) \d[^\n]*\n((?:[ \t]+[^\n]*\n?){1,2})/m.exec(stdout)?.[1];
  return block ? block.split("\n").map((line) => line.trim()).filter(Boolean).join("; ") : undefined;
}

/** The findings count printed under the first failed claim ("21 findings"). */
export function checkFindings(stdout: string): number | undefined {
  const count = /^✗ (?:Check|Claim) \d[^\n]*\n[ \t]+(\d+) findings?\b/m.exec(stdout)?.[1];
  return count === undefined ? undefined : Number(count);
}

/** The first line worth showing a reviewer: an error message, not a stack frame. */
export function firstLine(text: string, limit = 220): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^at |^node:internal|^\^+$|^Node\.js v\d/.test(line));
  const preferred = lines.find((line) => /error|fail|refus|invalid|not |cannot|unknown|✗/i.test(line)) ?? lines[0] ?? "";
  return preferred.length > limit ? `${preferred.slice(0, limit - 3)}...` : preferred;
}
