// How much of an SDK's declared surface the old route extractors saw: public methods counted by a
// simpler rule than calls (declarations), and which of them reach a call site. This no longer gates
// anything. Whether a source is judged is the reader's rule in src/read/judge.ts (graph share and
// answer keys); the public-method ratio that used to mark accurately read SDKs "low" is gone.
import { isBareVerb } from "./normalize.js";
import type { CallSite, Confidence, ExtractionConfidence, MethodCoverage, MethodDecl, UnparsedSite } from "./types.js";

/** Methods every language has that never call an API. */
const TRIVIAL = new Set([
  "tostring", "equals", "hashcode", "string", "error", "gostring", "marshaljson", "unmarshaljson", "marshaltext",
  "unmarshaltext", "to_s", "inspect", "to_h", "to_hash", "to_json", "as_json", "jsonserialize", "tojson", "valueof",
  "clone", "compareto", "iterator", "then", "catch", "finally", "offsetget", "offsetset", "offsetexists", "offsetunset",
  "getiterator", "count", "close", "build", "builder", "tobuilder", "describecontents", "writetoparcel",
]);

function last(method: string): string {
  return method.split(".").pop() ?? method;
}

function owner(method: string): string {
  const parts = method.split(".");
  return parts.length > 1 ? parts.slice(0, -1).join(".") : "";
}

export interface CoverageInput {
  methods: MethodDecl[];
  callSites: CallSite[];
  unparsed: UnparsedSite[];
  /** Pass-through transports (Client.get) and transport bodies (executeHttpRequest): plumbing, not API. */
  transportMethods: Set<string>;
  /** Names the call sites call (get, executeGetRequest, fetch_url). A public method by that name with no site of its own is the transport. */
  transportNames: Set<string>;
}

export function computeCoverage(input: CoverageInput): MethodCoverage {
  const holding = new Set<string>();
  const filesWithSites = new Set<string>();
  for (const site of [...input.callSites, ...input.unparsed]) {
    holding.add(`${site.file}#${site.method}`);
    filesWithSites.add(site.file);
  }
  const counted = input.methods.filter((decl) => {
    if (!decl.hasCall) return false;
    // internal/ (a Go rule, and the Stainless convention), _vendor/, _private/: not the public surface.
    if (decl.file.split("/").slice(0, -1).some((segment) => segment === "internal" || segment.startsWith("_"))) return false;
    const name = last(decl.method);
    if (TRIVIAL.has(name.toLowerCase()) || name.startsWith("__")) return false;
    if (input.transportMethods.has(decl.method)) return false;
    // fetch_url in a client whose call sites all go through fetch_url is the transport itself.
    // A bare verb (Emails.get) is an API method that shares a name with the transport, not the transport.
    if (input.transportNames.has(name) && !isBareVerb(name) && !holding.has(`${decl.file}#${decl.method}`)) return false;
    return true;
  });
  const reached = new Set(counted.filter((decl) => holding.has(`${decl.file}#${decl.method}`)).map((decl) => `${decl.file}#${decl.method}`));
  // send() { return this.create() }: a method that calls a reached method of its own object is reached.
  const reachedNames = (): Set<string> => new Set(counted.filter((decl) => reached.has(`${decl.file}#${decl.method}`)).map((decl) => `${decl.file}#${owner(decl.method)}#${last(decl.method)}`));
  for (let round = 0; round < 3; round += 1) {
    const names = reachedNames();
    let grew = false;
    for (const decl of counted) {
      const key = `${decl.file}#${decl.method}`;
      if (reached.has(key)) continue;
      if (decl.selfCalls.some((call) => names.has(`${decl.file}#${owner(decl.method)}#${call}`))) {
        reached.add(key);
        grew = true;
      }
    }
    if (!grew) break;
  }
  const unreached = counted.filter((decl) => !reached.has(`${decl.file}#${decl.method}`));
  const declaringFiles = [...new Set(counted.map((decl) => decl.file))];
  return {
    publicMethods: counted.length,
    reached: reached.size,
    ratio: counted.length === 0 ? 0 : Number((reached.size / counted.length).toFixed(4)),
    unreached: unreached.slice(0, 200).map((decl) => ({ file: decl.file, line: decl.line, method: decl.method })),
    silentFiles: declaringFiles.filter((file) => !filesWithSites.has(file)).sort(),
  };
}

function readLevel(ratio: number, total: number): Confidence {
  return total === 0 ? "low" : ratio >= 0.95 ? "high" : ratio >= 0.8 ? "medium" : "low";
}

/**
 * The read ratio of the old extractors, extracted / (extracted + unparsed), for the views that still show
 * it (adapt's extraction line). It judges nothing: whether a source is judged is src/read/judge.ts's rule,
 * and the public-method ratio that used to lower this level is gone.
 */
export function legacyConfidence(extracted: number, unparsed: number): ExtractionConfidence {
  const total = extracted + unparsed;
  const readRatio = total === 0 ? 0 : Number((extracted / total).toFixed(4));
  const level = readLevel(readRatio, total);
  const basis = total === 0 ? "No call site was read." : `${extracted} of ${total} HTTP-looking calls were read.`;
  return { ratio: readRatio, level, extracted, unparsed, readRatio, basis };
}
