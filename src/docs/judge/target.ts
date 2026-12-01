// The one file under src/docs that imports PR 5 modules (src/judge, src/contract, src/targets, src/cases,
// src/subjects). Design PR 9 sections 3.7 and 11.
//
// Stage T0 wrote the DocsTarget port with a placeholder openDocsTarget (stage E2, e2-target-run-live,
// writes it) and two real static helpers the spec judge (stage E1) uses now: openDocsContract and
// judgeWireRequest, which judge a request a docs block describes with PR 5's request judge, without sending it.
import type { BuiltMap, CaseInput } from "../../cases/types.js";
import { openContract } from "../../contract/doc.js";
import type { Contract } from "../../contract/types.js";
import type { Finding, Tool } from "../../findings/types.js";
import type { ApiGraph } from "../../graph/types.js";
import { judge, type JudgeContext } from "../../judge/index.js";
import type { OperationKey } from "../../match/key.js";
import type { RuntimeContext } from "../../runtime/context.js";
import type { JsonValue } from "../../source/json.js";
import type { SubjectSpec } from "../../subjects/types.js";
import type { Exchange, WireRequest } from "../../wirekit/exchange.js";
import type { WireCall } from "../types.js";

export interface DocsTarget {
  kind: "standin" | "live";
  /** Where a redirected request goes. */
  baseUrl: string;
  /** Hosts whose requests are redirected to baseUrl. */
  apiHosts: readonly string[];
  /** True for live. */
  readOnly: boolean;
  /** Sends one lowered request through the recording proxy. Refuses a method the policy forbids and returns "refused". */
  send(call: WireCall, options: { fill: (hole: number) => JsonValue | undefined; credential?: string; dropCredentials?: boolean }): Promise<Exchange | { refused: string }>;
  /** Marks a point in the recording; since() returns the exchanges recorded after it. Used around a run of snippet code. */
  mark(): number;
  since(mark: number): Exchange[];
  /** Contract findings for one exchange, from PR 5's judge. Request-side only when the exchange has no response. */
  judge(exchange: Exchange): Finding[];
  close(): Promise<void>;
}

export function openDocsTarget(
  ctx: RuntimeContext,
  options: { graphs: readonly ApiGraph[]; apiHosts: readonly string[]; mode: "standin" | { live: string }; credential?: string },
): Promise<DocsTarget> {
  void ctx;
  void options;
  throw new Error("not built: stage e2-target-run-live (openDocsTarget)");
}

/**
 * The PR 5 contract of one spec file, for judgeWireRequest. A path or a URL as openContract reads it; throws
 * ContractRefused for GraphQL and for a document PR 3 refuses. An ApiGraph alone cannot become a contract:
 * the contract answers schema questions from the raw document, which the graph does not keep.
 */
export function openDocsContract(spec: string): Contract {
  return openContract(spec);
}

/** The docs subject as PR 5's judge sees it: blamed as docs, every field sent as given. Mirrors subjects/docs.ts. */
const DOCS_SUBJECT: SubjectSpec = Object.freeze({
  id: "docs",
  target: "docs",
  source: "committed",
  root: "",
  findingSubject: "docs",
  blame: "docs",
  capabilities: { pager: "unknown", responseMap: "identity", bodyComplete: true, modes: ["call"] },
  idempotency: "never",
}) as SubjectSpec;

const NOTHING_BUILT: BuiltMap = Object.freeze({ invented: [], fromExample: [], fromPool: [] });

function emptyInput(): CaseInput {
  return { path: {}, query: {}, headers: {}, cookies: {} };
}

export interface JudgeWireOptions {
  /** The operation the block is bound to; absent: the route decides, as for a v1 fence. */
  operation?: OperationKey;
  /** Removes secrets from excerpts. Default: the text unchanged (a docs request holds placeholders, not secrets). */
  redact?: (text: string) => string;
  /** Default "docs-check". */
  tool?: Tool;
}

/**
 * Request-side findings for one request a docs block describes, from PR 5's judge on an exchange with no
 * response: route, method, security, headers, query and body against the contract, nothing about a
 * response. `request.path` holds no query (the query goes in `request.query`, raw, without "?"), as on the
 * wire. Nothing is sent. The findings carry PR 5 codes and kinds; pr5-kinds.ts maps them to the docs kinds.
 * Their blame and subject are PR 5's for a docs subject; the docs judges decide blame again (design decision 5).
 */
export function judgeWireRequest(contract: Contract, request: WireRequest, options: JudgeWireOptions = {}): Finding[] {
  const exchange: Exchange = { seq: 0, attempt: 0, stepIndex: -1, request, clientAborted: false, startedMs: 0, durationMs: 0 };
  const ctx: JudgeContext = {
    contract,
    tool: options.tool ?? "docs-check",
    subject: DOCS_SUBJECT,
    call: { callId: "docs:static", operationKey: options.operation ?? "", input: emptyInput(), mode: "call" },
    built: NOTHING_BUILT,
    target: { kind: "stand-in", deterministic: true, responseBlame: "standin" },
    redact: options.redact ?? ((text) => text),
  };
  return judge(exchange, contract, ctx);
}
