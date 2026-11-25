/**
 * Who is at fault for one issue, whether it may fail a run, and the kernel Finding that carries
 * it with its proof (DESIGN 4.6).
 *
 * `attribute` is the blame table, read top to bottom: the first row that applies wins, and where
 * two rows point at different parties the answer is `ambiguous` at low confidence, which never
 * gates. `toFinding` is the only place of the engine that builds a Finding from an issue.
 *
 * Pure: no clock, no random number, no I/O.
 */
import { bodyText, header, type Exchange } from "../wirekit/exchange.js";
import { makeFinding } from "../findings/fingerprint.js";
import type { Blame, Confidence, Evidence, Finding, Repro, Severity } from "../findings/types.js";
import type { OperationKey } from "../match/key.js";
import { formDecode } from "../contract/params.js";
import { placementsOf } from "../contract/security.js";
import { codeInfo } from "./codes.js";
import type { Attribution, JudgeContext, RawIssue } from "./types.js";

const EXCERPT_MAX = 240;
/** Blames that may fail a run (the gating rule of DESIGN 4.6). */
export const GATING_BLAMES: readonly Blame[] = ["sdk", "cli", "mcp", "docs", "api"];
/** Blames that are about the engine or its input: counted as engine health, never shown as the buyer's failure. */
export const QUARANTINED_BLAMES: readonly Blame[] = ["input", "standin", "lockstep"];

function clip(text: string, max: number = EXCERPT_MAX): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

/** True when `pointer` is at or below an entry of the list ("/body" covers "/body/amount"). */
function covers(list: readonly string[], pointer: string | undefined): boolean {
  if (pointer === undefined) return false;
  return list.some((entry) => entry === pointer || entry === "" || pointer.startsWith(`${entry}/`));
}

function specExampleBreaks(issue: RawIssue, ctx: JudgeContext): boolean {
  if (issue.schemaPointer === undefined || issue.keyword === undefined) return false;
  if (!ctx.contract.operation(issue.operationKey as OperationKey)) return false;
  return ctx.contract
    .exampleIssues(issue.operationKey as OperationKey)
    .some((example) => example.where === "response" && example.issues.some((found) => found.schemaPointer === issue.schemaPointer && found.keyword === issue.keyword));
}

interface Decision {
  blame: Blame;
  confidence: Confidence;
  why: string;
  /** false: never gates, whatever the code's tier. */
  mayGate?: boolean;
}

/** Decode codes that hold whatever the subject's response map is (DESIGN 4.5, the "unknown" row). */
const MAP_FREE_CODES: ReadonlySet<string> = new Set(["LS-DEC-EMPTY-RESULT", "LS-DEC-ITEMS-DROPPED"]);

function decide(issue: RawIssue, ctx: JudgeContext): Decision {
  const subject = ctx.subject;
  const isControl = subject.target === "control" || subject.blame === "lockstep";
  const deterministic = ctx.target.deterministic;
  const standIn = ctx.target.responseBlame === "standin";
  const who = subject.findingSubject;

  /* ---- codes that are about one party by definition */
  if (issue.code === "LS-SPEC-KEYWORD-NOT-JUDGED") return { blame: "lockstep", confidence: "certain", why: "the engine does not assert this keyword", mayGate: false };
  if (issue.code === "LS-SPEC-EXAMPLE-INVALID") return { blame: "spec", confidence: "high", why: "the spec's own example fails the schema it sits under", mayGate: false };
  if (issue.code === "LS-KIT-NOT-JUDGED") return { blame: "input", confidence: "certain", why: "the package could not be read well enough to judge", mayGate: false };
  if (issue.code === "LS-KIT-COMPILE") return { blame: subject.blame, confidence: "certain", why: `${who} does not load, build or typecheck` };
  if (issue.code === "LS-KIT-CONSTRUCT-DROPPED") return { blame: subject.blame, confidence: "high", why: `the input type of ${who} cannot express what the spec requires`, mayGate: false };

  /* ---- attempts, decode, flow: what the subject did with the wire */
  // A flow expectation is about the answer (side "response"): it falls through to the response rows below.
  if (issue.stage === "attempts" || issue.stage === "decode" || (issue.stage === "flow" && issue.side !== "response") || issue.side === "result") {
    if (isControl) return { blame: "lockstep", confidence: "certain", why: "the control sender is the engine's own", mayGate: false };
    // An empty result for a non-empty answer, and fewer rows than the pages held, do not depend on how
    // keys map: under an unknown map they are the two things the decode judge still raises, at full confidence.
    const mapFree = subject.capabilities.responseMap === "unknown" && issue.responseMap === undefined && MAP_FREE_CODES.has(issue.code);
    if (issue.stage === "decode" && !mapFree && (subject.capabilities.responseMap !== "identity" || issue.responseMap !== undefined)) {
      return { blame: subject.blame, confidence: "medium", why: `how ${who} maps a response to its return value is not known to be the identity` };
    }
    return { blame: subject.blame, confidence: deterministic ? "certain" : "high", why: `${who} did this with the response it received itself` };
  }

  /* ---- request side */
  if (issue.side === "request") {
    if (isControl) return { blame: "lockstep", confidence: "certain", why: "the control request is built by the engine from the spec alone: its serializer or its generator is wrong", mayGate: false };
    const accepted = issue.responseStatus !== undefined && issue.responseStatus >= 200 && issue.responseStatus < 300;
    if (issue.code === "LS-REQ-QUERY-UNDECLARED" && !standIn && accepted && (issue.wireEqualsInput === true || subject.target === "docs")) {
      return { blame: "spec", confidence: "medium", why: "the API accepted a query key the spec does not declare: the spec is behind", mayGate: false };
    }
    if (issue.wireEqualsInput === true) {
      if (covers(ctx.built.invented, issue.at.pointer) || covers(ctx.built.fromExample, issue.at.pointer)) {
        return { blame: "input", confidence: "certain", why: "the value on the wire is the value the engine put in the input", mayGate: false };
      }
      // A value an earlier answer of the target handed out (an id from the pool or a flow step), passed on unchanged.
      if (covers(ctx.built.fromPool, issue.at.pointer)) {
        return { blame: "input", confidence: "certain", why: "the value on the wire is one the target itself returned earlier in the run, which the engine put in the input", mayGate: false };
      }
      return { blame: "ambiguous", confidence: "low", why: `${who} sent the value it was given unchanged, and the engine did not make that value: the input or the spec may be wrong`, mayGate: false };
    }
    return { blame: subject.blame, confidence: deterministic ? "certain" : "high", why: `${who} changed, dropped, added or built this part of the request` };
  }

  /* ---- response side */
  if (issue.code === "LS-API-REJECTS-VALID") {
    if (standIn) return { blame: "standin", confidence: "certain", why: "the stand-in answered", mayGate: false };
    if (ctx.control?.kind === "rejected" && ctx.control.repeated === true) return { blame: "api", confidence: "high", why: "the contract-valid control request was rejected again with a second seed" };
    return { blame: "ambiguous", confidence: "medium", why: "the contract-valid control request was rejected once: the chosen value or the API may be the cause", mayGate: false };
  }
  if (standIn) return { blame: "standin", confidence: "certain", why: "the stand-in answered: its own response breaks the contract", mayGate: false };
  if (issue.code === "LS-RES-FIELD-UNDECLARED" || issue.code === "LS-RES-WRITEONLY-RETURNED") return { blame: "spec", confidence: "medium", why: "the API returns what the spec does not describe: the spec is behind", mayGate: false };
  if (specExampleBreaks(issue, ctx)) return { blame: "spec", confidence: "high", why: "the spec's own example breaks the same keyword of the same schema", mayGate: false };
  if (isControl) return { blame: "api", confidence: "high", why: "the API gave this answer to the control request, which the engine built from the spec alone" };
  if ((issue.code === "LS-API-ROUTE-MISSING" || issue.code === "LS-API-AUTH-REQUIRED") && ctx.control?.kind === "accepted") {
    return { blame: "ambiguous", confidence: "low", why: `the API accepted the control request for this operation and refused the request of ${who}`, mayGate: false };
  }
  return { blame: "api", confidence: "medium", why: `the API gave this answer to ${who}; it is not yet known to be on the control's exchange too` };
}

/** The blame table of DESIGN 4.6 for one issue. */
export function attribute(issue: RawIssue, ctx: JudgeContext): Attribution {
  const info = codeInfo(issue.code);
  const decision = decide(issue, ctx);
  const quarantined = QUARANTINED_BLAMES.includes(decision.blame);
  // A subject's finding gates only when the control was accepted or was not needed: on a target that
  // always gives the same answer there is nothing for a control to settle.
  const controlOk = decision.blame === "api" || ctx.control === undefined || ctx.control.kind === "accepted" || ctx.target.deterministic;
  const gating =
    decision.mayGate !== false &&
    GATING_BLAMES.includes(decision.blame) &&
    (decision.confidence === "certain" || decision.confidence === "high") &&
    info?.tier === "gating" &&
    controlOk;
  const severity: Severity = quarantined ? "info" : (info?.severity ?? "medium");
  return { blame: decision.blame, confidence: decision.confidence, severity, gating, why: decision.why };
}

/* -------------------------------------------------------------- evidence */

/** Header names whose value never goes into an excerpt. */
function secretNames(issue: RawIssue, ctx: JudgeContext): Set<string> {
  const out = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie"]);
  const operation = ctx.contract.operation(issue.operationKey as OperationKey);
  for (const alternative of operation?.security ?? []) for (const placement of placementsOf(alternative)) out.add(placement.name.toLowerCase());
  return out;
}

function wireExcerpt(issue: RawIssue, exchange: Exchange, ctx: JudgeContext): string {
  const request = exchange.request;
  const secrets = secretNames(issue, ctx);
  // A query credential is cut out by name before the text is redacted by value.
  const query = request.query
    .split("&")
    .filter((entry) => entry !== "")
    .map((entry) => (secrets.has(formDecode(entry.split("=", 1)[0] ?? "").toLowerCase()) ? `${entry.split("=", 1)[0]}=[redacted]` : entry))
    .join("&");
  const line = `${request.method.toUpperCase()} ${request.path}${query ? `?${query}` : ""}`;
  let rest = "";
  if (issue.side === "request") {
    if ((issue.at.in === "header" || issue.at.in === "cookie" || issue.at.in === "content-type") && issue.at.name !== undefined) {
      const name = issue.at.in === "cookie" ? "cookie" : issue.at.name.toLowerCase();
      const value = header(request, name);
      rest = value === undefined ? ` (no ${name} header)` : secrets.has(name) ? ` ${name}: [redacted]` : ` ${name}: ${value}`;
    } else if (issue.at.in === "body" || issue.stage === "attempts") {
      rest = request.bodyBytes > 0 ? ` body ${bodyText(request)}` : " (no body)";
    }
  } else if (exchange.response) {
    const type = header(exchange.response, "content-type");
    rest = ` -> HTTP ${exchange.response.status}${type ? ` ${type}` : ""}`;
    if (issue.at.in === "header" && issue.at.name !== undefined) {
      const value = header(exchange.response, issue.at.name);
      rest += value === undefined ? ` (no ${issue.at.name} header)` : secrets.has(issue.at.name.toLowerCase()) ? ` ${issue.at.name}: [redacted]` : ` ${issue.at.name}: ${value}`;
    } else if (issue.at.in === "body" || issue.at.in === "result") {
      rest += exchange.response.bodyBytes > 0 ? ` ${bodyText(exchange.response)}` : " (no body)";
    }
  } else {
    rest = exchange.fault ? ` -> fault ${exchange.fault}` : " -> no response";
  }
  return clip(ctx.redact(`${line}${rest}`).replace(/\s+/g, " "));
}

/**
 * The evidence of DESIGN 4.6 for one issue: one `executed-wire` item per exchange (the issue's own
 * exchange when it names one, else every exchange given), and one `declared` item for the place in
 * the spec. Excerpts are redacted through `ctx.redact` and are at most 240 characters.
 */
export function evidenceFor(issue: RawIssue, exchanges: readonly Exchange[], ctx: JudgeContext): Evidence[] {
  const out: Evidence[] = [];
  const mine = issue.exchange === undefined ? exchanges : exchanges.filter((exchange) => exchange.seq === issue.exchange);
  for (const exchange of mine.length ? mine : exchanges) {
    out.push({ class: "executed-wire", source: ctx.subject.findingSubject, exchange: exchange.seq, excerpt: wireExcerpt(issue, exchange, ctx) });
  }
  const pointer = issue.schemaPointer ?? ctx.contract.operation(issue.operationKey as OperationKey)?.node.pointer;
  if (pointer !== undefined) {
    const origin = ctx.contract.doc.origin(pointer);
    out.push({ class: "declared", source: "spec", file: origin?.uri ?? ctx.contract.doc.input, anchor: origin?.pointer ?? pointer });
  }
  return out;
}

/* --------------------------------------------------------------- finding */

/** POSIX single-quote one shell word. The one copy for the judge and the exporter. */
export function shellQuote(text: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

/** The control request of the case as a curl line. The origin and the credential are shell variables, never values. */
function controlCurl(ctx: JudgeContext): string | undefined {
  const expect = ctx.case?.expect.request;
  if (!expect) return undefined;
  const query = expect.query.map(([name, value]) => `${name}=${value}`).join("&");
  const parts = ["curl", "-X", expect.method.toUpperCase(), `"$LOCKSTEP_BASE_ORIGIN"${shellQuote(`${expect.path}${query ? `?${query}` : ""}`)}`];
  const operation = ctx.contract.operation(ctx.case!.operationKey as OperationKey);
  const first = operation?.security[0];
  for (const placement of first ? placementsOf(first) : []) {
    if (placement.in !== "header") continue;
    // The header name is the spec author's text: it is quoted like every other word, and only the variable sits in double quotes.
    const prefix = placement.scheme === "bearer" ? "Bearer " : placement.scheme === "basic" ? "Basic " : "";
    parts.push("-H", `${shellQuote(`${placement.name}: ${prefix}`)}"$LOCKSTEP_TOKEN"`);
  }
  if (expect.body) {
    parts.push("-H", shellQuote(`content-type: ${expect.body.mediaType}`));
    if (expect.body.json !== undefined) parts.push("--data-raw", shellQuote(JSON.stringify(expect.body.json)));
    else if (expect.body.form) parts.push("--data-raw", shellQuote(expect.body.form.map(([name, value]) => `${name}=${value}`).join("&")));
  }
  return ctx.redact(parts.join(" "));
}

function claimOf(issue: RawIssue, ctx: JudgeContext, known: boolean): string {
  const info = codeInfo(issue.code);
  const title = info?.title ?? issue.kind;
  const where = issue.at.name !== undefined && issue.at.in !== "route" && issue.at.in !== "status" ? ` (${issue.at.in} ${issue.at.name})` : issue.at.pointer ? ` (at ${issue.at.pointer})` : "";
  const head = `${title}${known ? ` on ${issue.operationKey}` : ""}${where}`;
  let tail = "";
  if (issue.expected !== undefined && issue.observed !== undefined && issue.expected !== issue.observed) tail = `: expected ${issue.expected}, observed ${issue.observed}`;
  else if (issue.detail) tail = `: ${issue.detail}`;
  else if (issue.keyword) tail = `: the value breaks the keyword ${issue.keyword}`;
  const spec = issue.schemaPointer && issue.keyword ? ` [${issue.keyword} at ${issue.schemaPointer}]` : "";
  return ctx.redact(`${head}${tail}${spec}.`);
}

/**
 * The cause key of DESIGN 4.6 as anchors: the schema pointer and keyword for a schema issue, the
 * header or query name for a request issue, nothing more for a behavior that is per code.
 * Structured fields only, never message text.
 */
function anchorsOf(issue: RawIssue): string[] {
  const out: string[] = [];
  if (issue.schemaPointer !== undefined && issue.keyword !== undefined) out.push(`schema:${issue.schemaPointer}`, `keyword:${issue.keyword}`);
  if (issue.at.name !== undefined) out.push(`${issue.at.in}:${issue.at.name}`);
  else if (issue.at.pointer !== undefined && out.length === 0) out.push(`${issue.at.in}:${issue.at.pointer}`);
  return out;
}

/** The kernel Finding for one issue. Every excerpt is redacted again and cut to 240 characters here. */
export function toFinding(issue: RawIssue, attribution: Attribution, ctx: JudgeContext, evidence: Evidence[]): Finding {
  const info = codeInfo(issue.code);
  const known = ctx.contract.operation(issue.operationKey as OperationKey) !== undefined;
  const subject = attribution.blame === "api" ? "api" : attribution.blame === "spec" ? "spec" : ctx.subject.findingSubject;
  const repro: Repro = {};
  if (ctx.case) {
    repro.command = `lockstep replay ${shellQuote(ctx.case.id)} --subject ${shellQuote(ctx.subject.id)}`;
    const curl = controlCurl(ctx);
    if (curl !== undefined) repro.curl = curl;
    repro.seed = ctx.case.seed;
  }
  const anchors = anchorsOf(issue);
  return makeFinding({
    code: issue.code,
    tool: ctx.tool,
    kind: issue.kind,
    claim: claimOf(issue, ctx, known),
    blame: attribution.blame,
    subject,
    ...(known ? { operationKey: issue.operationKey } : {}),
    evidence: evidence.map((row) => (row.excerpt === undefined ? row : { ...row, excerpt: clip(ctx.redact(row.excerpt)) })),
    severity: attribution.severity,
    confidence: attribution.confidence,
    ...(Object.keys(repro).length ? { repro } : {}),
    ...(info ? { fix: { summary: info.fix } } : {}),
    ...(anchors.length ? { anchors } : {}),
  });
}
