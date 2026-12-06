// The wire repro of a fix plan (design PR 10 section 4.7): what the API accepts as one curl line, and a check the
// customer's CI can run with no key that exits 1 while the finding stands. The curl line is never run against a live
// API by Lockstep; it shows the request. The check is PR 4's reader (`lockstep read --claims --json`) filtered to the
// finding's kind and operation. Every word is quoted with the one shell quoting of src/judge/blame.ts.
import type { Finding } from "../../findings/index.js";
import { shellQuote } from "../../judge/blame.js";
import type { WireExpectation } from "./plan.js";

/** What the check reads: the SDK as `lockstep read` takes it, and the reference beside it. */
export interface ReproTarget {
  /** A folder, npm:<name>, pypi:<name> or github:<owner>/<repo>. Default "<sdk>", a placeholder the reader fills in. */
  source?: string;
}

/**
 * Exit 1 when the read holds a finding of this kind on this operation, 0 when it does not, 2 when nothing could be read
 * (no JSON, or the reader did not judge the source). The kind "sends" asks the read's claims instead: exit 1 while the
 * source still sends the operation.
 */
const FILTER =
  'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{let r;try{r=JSON.parse(s)}catch{process.exit(2)}' +
  "const c=r.claims||{};if(c.judged===false)process.exit(2);const k=process.argv[1],o=process.argv[2];" +
  'const hit=k==="sends"?(c.claims||[]).some((x)=>x.kind==="sends"&&x.operationKey===o):(r.findings||[]).some((f)=>f.kind===k&&f.operationKey===o);process.exit(hit?1:0)})';

/**
 * What the check looks for in `lockstep read --claims --json`, by the finding's kind. A kind the reader writes as a
 * finding (missing-in-sdk, verb-drift, param-drift, ...) is looked for as itself. deprecated-still-shipped is made by
 * the judged pipeline from a sends claim on a deprecated operation, and the reader never writes it: the check asks
 * whether the source still sends the operation (review R3).
 */
const CHECK_KIND: Readonly<Record<string, string>> = { "deprecated-still-shipped": "sends" };

/** The word the check's filter is given for a finding: the kind `lockstep read --claims` reports it as. */
export function checkKindOf(finding: Pick<Finding, "kind">): string {
  return CHECK_KIND[finding.kind] ?? finding.kind;
}

function referenceFlag(expectation: WireExpectation): string[] {
  const file = expectation.source.file;
  if (!file) return ["--spec", "<spec>"];
  if (expectation.source.source === "docs") return ["--docs", file];
  return ["--spec", file];
}

export function wireReproFor(expectation: WireExpectation, baseUrl: string | undefined, finding: Finding, target: ReproTarget = {}): { curl: string; check: string } {
  const method = expectation.method.toUpperCase();
  const query = (expectation.query ?? []).map((name) => `${encodeURIComponent(name)}=x`).join("&");
  const path = `${expectation.pathExample}${query ? `?${query}` : ""}`;
  const url = baseUrl ? shellQuote(`${baseUrl.replace(/\/+$/, "")}${path}`) : `"$BASE_URL"${shellQuote(path)}`;
  const curl = ["curl", "-sS", "-X", method, url, "-H", '"Authorization: Bearer $TOKEN"'];
  if (expectation.bodyFields?.length) {
    const body = JSON.stringify(Object.fromEntries(expectation.bodyFields.map((name) => [name, "x"])));
    curl.push("-H", shellQuote("content-type: application/json"), "-d", shellQuote(body));
  }
  const read = ["lockstep", "read", shellQuote(target.source ?? "<sdk>"), ...referenceFlag(expectation).map(shellQuote), "--claims", "--json"];
  const filter = ["node", "-e", shellQuote(FILTER), shellQuote(checkKindOf(finding)), shellQuote(finding.operationKey ?? `${method} ${expectation.pathTemplate}`)];
  return { curl: curl.join(" "), check: `${read.join(" ")} | ${filter.join(" ")}` };
}
