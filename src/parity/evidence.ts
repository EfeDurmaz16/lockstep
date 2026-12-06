/**
 * The one seam to PR 5 (design-pr7 seams S5-1 and S5-2). A catalog entry becomes a case: the input PR 5's
 * serializer reads, and the script the recording server answers every surface with. A recorded exchange is judged
 * against the spec by PR 5's judge. Nothing else in src/parity names a PR 5 symbol.
 */
import { DEFAULT_IDEMPOTENCY_HEADER } from "../contract/marks.js";
import type { Contract, ContractOperation } from "../contract/types.js";
import { caseScript } from "../cases/serialize.js";
import type { BuiltMap, CaseInput, Variant } from "../cases/types.js";
import type { ExampleCatalog, ExampleEntry, ExampleId } from "../examples/types.js";
import type { Finding } from "../findings/types.js";
import { judge } from "../judge/index.js";
import type { OperationKey } from "../match/key.js";
import type { SubjectSpec } from "../subjects/types.js";
import type { Exchange } from "../wirekit/exchange.js";
import type { Script } from "../wirekit/script.js";
import { defaultText, type WireContext } from "./normalize.js";

/** One seed for every surface: each one gets the same answer. */
export const PARITY_SEED = 1;

export interface ParityCase {
  entry: ExampleEntry;
  operation: ContractOperation;
  input: CaseInput;
  /** The recording server's answer to every surface. */
  script: Script;
  /** Where the input came from, for blame: a synthesized value is the engine's, a spec example the spec's. */
  built: BuiltMap;
  /** The operation's items path when it pages. */
  itemsPath?: readonly (string | number)[];
  /** Set when the stand-in answers with something other than a generated value, and why (emptyListAnswer). */
  answer?: string;
}

export interface CatalogCases {
  cases: Map<ExampleId, ParityCase>;
  /** Examples no case could be made for, and why. */
  refused: Map<ExampleId, string>;
}

/** The kernel CallArgs of an example's values. */
export function caseInputOf(entry: ExampleEntry): CaseInput {
  const { values } = entry;
  return { path: { ...values.path }, query: { ...values.query }, headers: { ...values.headers }, cookies: {}, ...(values.body !== undefined ? { body: values.body } : {}) };
}

function builtOf(entry: ExampleEntry, input: CaseInput): BuiltMap {
  const pointers = [
    ...Object.keys(input.path).map((name) => `/path/${name}`),
    ...Object.keys(input.query).map((name) => `/query/${name}`),
    ...Object.keys(input.headers).map((name) => `/headers/${name}`),
    ...(input.body !== undefined ? ["/body"] : []),
  ];
  const none: string[] = [];
  return entry.values.source === "synth" ? { invented: pointers, fromExample: none, fromPool: none } : { invented: none, fromExample: pointers, fromPool: none };
}

/**
 * The operation with an empty list as the example of each JSON success answer whose schema holds one, or undefined
 * when none does. For an answer no value can be generated for: GitHub's event payload is a oneOf whose public-event
 * branch has no required member, so every generated payload matches two branches and fails the schema, and the
 * spec's own example fails it for the same reason. An empty list is a value the schema holds; every surface is still
 * compared on the wire and on what it returns, with no item to decode.
 */
export function emptyListAnswer(operation: ContractOperation): ContractOperation | undefined {
  let changed = false;
  const responses = operation.responses.map((response) => {
    const success = typeof response.status === "number" ? response.status >= 200 && response.status <= 299 : response.status === "2XX" || response.status === "default";
    if (!success) return response;
    const media = response.media.map((entry) => {
      if (entry.kind !== "json" || entry.examples.length || !entry.schema || entry.schema.validate([], "response").length) return entry;
      changed = true;
      return { ...entry, examples: [[]] };
    });
    return { ...response, media };
  });
  return changed ? { ...operation, responses } : undefined;
}

/**
 * One case per catalog entry. A paged operation is answered with one page, so a surface that walks every page and
 * one that reads the first page send the same first request; the page and offset schemes add the empty page that
 * ends a walk. An answer no value can be generated for is an empty list when the schema holds one (emptyListAnswer),
 * and the case says so.
 */
export function casesFromCatalog(catalog: ExampleCatalog, contract: Contract, basePath: string): CatalogCases {
  const cases = new Map<ExampleId, ParityCase>();
  const refused = new Map<ExampleId, string>();
  for (const entry of catalog.entries) {
    const operation = contract.operation(entry.operation as OperationKey);
    if (!operation) {
      refused.set(entry.id, `the spec has no operation ${entry.operation}`);
      continue;
    }
    if (entry.purpose === "not-found") {
      refused.set(entry.id, "parity has no script for a not-found example");
      continue;
    }
    const input = caseInputOf(entry);
    const fact = operation.node.pagination?.value;
    const variant: Variant = fact ? { kind: "pages", pages: 1, perPage: 2 } : { kind: "none" };
    let script = caseScript(operation, input, PARITY_SEED, variant, basePath);
    // A pagination fact PR 5 cannot page (no field names the next cursor): one plain answer, which ends any walk.
    if (!script.ok && fact) script = caseScript(operation, input, PARITY_SEED, { kind: "none" }, basePath);
    let answer: string | undefined;
    if (!script.ok) {
      const empty = emptyListAnswer(operation);
      const retried = empty ? caseScript(empty, input, PARITY_SEED, { kind: "none" }, basePath) : undefined;
      if (retried?.ok) {
        answer = `the stand-in answered an empty list, the one value the schema holds that could be made (${script.reason})`;
        script = retried;
      }
    }
    if (!script.ok) {
      refused.set(entry.id, `no answer can be made for it: ${script.reason}`);
      continue;
    }
    cases.set(entry.id, { entry, operation, input, script: script.value, built: builtOf(entry, input), ...(fact ? { itemsPath: fact.itemsPath } : {}), ...(answer ? { answer } : {}) });
  }
  return { cases, refused };
}

/** What normalWire needs to know of an operation. */
export function wireContextOf(operation: ContractOperation, credential: string): WireContext {
  // query-default: only a default the spec itself declares on the parameter.
  const queryDefaults = operation.params.flatMap((param): Array<[string, string]> => {
    const text = param.decl.in === "query" ? defaultText(param.decl.default) : undefined;
    return text === undefined ? [] : [[param.decl.wire, text]];
  });
  return {
    credential,
    headers: operation.params.filter((param) => param.decl.in === "header").map((param) => param.decl.wire.toLowerCase()),
    idempotencyHeader: (operation.node.retry.idempotencyHeader?.value ?? DEFAULT_IDEMPOTENCY_HEADER).toLowerCase(),
    ...(queryDefaults.length ? { queryDefaults } : {}),
  };
}

/**
 * The spec's verdict on what one surface sent and received, by PR 5's judge. Findings about the stand-in's own
 * answer and about the engine's input are dropped: parity judges the surfaces.
 */
export function judgeParity(exchanges: readonly Exchange[], contract: Contract, call: { id: string; case: ParityCase; subject: SubjectSpec }): Finding[] {
  const ctx = {
    contract,
    tool: "parity" as const,
    subject: call.subject,
    call: { callId: call.id, operationKey: call.case.operation.key, input: call.case.input, mode: call.case.entry.mode },
    built: call.case.built,
    target: { kind: "stand-in" as const, deterministic: true, responseBlame: "standin" as const },
    redact: (text: string) => text,
  };
  return exchanges.flatMap((exchange) => judge(exchange, contract, ctx)).filter((finding) => finding.blame !== "standin" && finding.blame !== "input");
}
