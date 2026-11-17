// How much of an SDK's declared surface the route reader actually saw.
//
// The read ratio (extracted / (extracted + unparsed)) cannot see a call style the
// reader does not know: such calls are neither read nor reported, so an SDK the
// reader cannot read at all scores 100%. Public methods are counted by a
// different, simpler rule (declarations, not calls), so they are an independent
// denominator: an SDK with 70 public methods and 1 call site is not understood,
// whatever the read ratio says.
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

const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

function readLevel(ratio: number, total: number): Confidence {
  return total === 0 ? "low" : ratio >= 0.95 ? "high" : ratio >= 0.8 ? "medium" : "low";
}

/**
 * Method coverage is lower than the read ratio even when the reader is perfect: SDKs declare
 * helpers, builders and convenience overloads that never call the API. The thresholds sit below
 * what fully read SDKs measure (see docs/fleet.md) and far above what an unread call style gives.
 */
export const METHOD_HIGH = 0.6;
export const METHOD_MEDIUM = 0.35;

function methodLevel(ratio: number): Confidence {
  return ratio >= METHOD_HIGH ? "high" : ratio >= METHOD_MEDIUM ? "medium" : "low";
}

export function confidenceOf(extracted: number, unparsed: number, coverage?: MethodCoverage): ExtractionConfidence {
  const total = extracted + unparsed;
  const readRatio = total === 0 ? 0 : Number((extracted / total).toFixed(4));
  const byRead = readLevel(readRatio, total);
  const hasMethods = coverage !== undefined && coverage.publicMethods > 0;
  const byMethods = hasMethods ? methodLevel(coverage.ratio) : undefined;
  const level = byMethods !== undefined && RANK[byMethods] < RANK[byRead] ? byMethods : byRead;
  const ratio = hasMethods ? Math.min(readRatio, coverage.ratio) : readRatio;
  let basis: string;
  if (total === 0) basis = "No call site was read.";
  else if (byMethods !== undefined && RANK[byMethods] < RANK[byRead]) {
    basis = `${coverage!.reached} of ${coverage!.publicMethods} public methods reach a call site this reader could see; the rest use a call style it does not read.`;
  } else if (RANK[byRead] < 2) basis = `${unparsed} of ${total} HTTP-looking calls could not be read.`;
  else basis = hasMethods ? `${coverage!.reached} of ${coverage!.publicMethods} public methods reach a call site, and ${extracted} of ${total} calls were read.` : `${extracted} of ${total} calls were read; no public method declarations were found to check against.`;
  return { ratio: Number(ratio.toFixed(4)), level, extracted, unparsed, readRatio, ...(hasMethods ? { methodRatio: coverage.ratio } : {}), basis };
}
