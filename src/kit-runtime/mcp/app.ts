/**
 * The MCP front's logic, apart from the protocol (design-pr7 5.7, 5.8): which tools a client sees, and what one call
 * does. server.ts adapts this to the official server package; nothing here knows the wire.
 *
 * A call: the tool is found (an old name resolves with a warning; an unknown one is a protocol error naming up to
 * three close names), its arguments become core RawArgs, and invoke() runs it with the consent this call carries.
 * When the gate asks for approval the call goes to one of three paths: an input request the client's own UI answers
 * (A), the loopback approval page (B), or a refusal that names the operator's switch (C). Every call goes through
 * invoke(); a refused call provably sends nothing.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { randomUUID } from "node:crypto";
import type { ResolvedTarget } from "../core/credentials.js";
import { createDeadline } from "../core/deadline.js";
import { FailureError, makeFailure } from "../core/errors.js";
import { invoke } from "../core/invoke.js";
import type { CommandResult, Failure, NextStep } from "../core/result.js";
import type { ContractEvidenceFile, OperationRow, OpKey, OutputContract, TableSource } from "../core/row.js";
import type { ApprovalRequest } from "../core/safety.js";
import { redact } from "../core/sanitize.js";
import type { SdkBridge, SdkCallInput } from "../core/sdk-bridge.js";
import { editDistance } from "../core/suggest.js";
import type { TypeLookup } from "../core/shapes.js";
import { typesOf, type RawArgs } from "../core/validate.js";
import { approvalText, TooManyApprovals, type ApprovalDesk } from "./approval.js";
import type { McpConfig, McpKitDefaults } from "./config.js";
import { toolDescription } from "./describe.js";
import { resultForEra, toolForEra, type EraFeatures } from "./era.js";
import { consentFor, listed, newNonce, NonceLog, newSealKey, seal, unseal } from "./gate.js";
import { failureResult, reasonStep, shapeResult, type RenderedStep, type ToolResult } from "./results.js";
import { DEFAULT_MAX_LIST_TOKENS, DEFAULT_SEARCH_LIMIT, metaToolNames, metaTools, planToolList, searchOperations, type ListPlan, type MetaToolDefinition, type SurfaceMode } from "./search.js";
import { inSpan, traceContextOf, withTrace } from "./telemetry.js";
import { argLayout, mcpCallable, rawArgsOf, toolDefinition, type ToolAnnotations, type ToolDefinition } from "./tools.js";
import { whoamiResult, whoamiTool } from "./whoami.js";

/** The most events one call of an event-stream tool returns. */
export const MAX_STREAM_EVENTS = 200;
/**
 * The alias warning as an MCP client needs it: core names the CLI path ("items list"), which is not a name this
 * client can call, so the new name here is the tool's.
 */
/** How long an approval request stays answerable. */
export const APPROVAL_TTL_MS = 10 * 60_000;
/** The key of the approval form among a call's input requests. */
export const APPROVAL_INPUT = "approval";

/** What the protocol layer knows about one call. */
export interface CallInfo {
  era: EraFeatures;
  signal: AbortSignal;
  /** The request's _meta (trace context). */
  meta?: unknown;
  /** 2026-07-28 retry: the state the server minted, echoed by the client. */
  requestState?: string;
  /** 2026-07-28 retry (or the legacy shim): the client's answers, by input key. */
  inputResponses?: Record<string, unknown>;
}

/** An input request: a form with one boolean, answered by the client's own UI (path A). */
export interface ApprovalInput { kind: "input"; key: string; title: string; message: string; requestState: string }
export type CallOutcome = { kind: "result"; result: ToolResult } | ApprovalInput;

/** A tool the client asked for that does not exist: a JSON-RPC -32602 error. */
export class UnknownToolError extends Error {
  readonly tool: string;
  readonly suggestions: string[];
  constructor(tool: string, suggestions: string[]) {
    super(`Unknown tool: ${tool.slice(0, 128)}${suggestions.length ? `. Did you mean ${suggestions.join(", ")}?` : ""}`);
    this.name = "UnknownToolError";
    this.tool = tool;
    this.suggestions = suggestions;
  }
}

export interface ListedTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
}

export interface McpApp {
  /** tools/list for one client. */
  listTools(era: EraFeatures): Promise<ListedTool[]>;
  callTool(name: string, args: unknown, info: CallInfo): Promise<CallOutcome>;
  /** The surface the server chose, decided on first use. */
  mode(): Promise<SurfaceMode>;
  close(): Promise<void>;
}

export interface AppOptions {
  table: TableSource;
  sdk: SdkBridge;
  target: ResolvedTarget;
  config: McpConfig;
  defaults: McpKitDefaults;
  contracts?: ContractEvidenceFile;
  transport: "stdio" | "http";
  /** The loopback approval page (path B); absent when disabled. */
  desk?: ApprovalDesk;
  /** One line of JSON per event, on stderr. */
  log(event: Record<string, unknown>): void;
  now?(): number;
  newId?(): string;
}

const UNVERIFIED: OutputContract = Object.freeze({ status: "unverified", evidence: [] }) as OutputContract;

/** Up to three names closest to `wanted`. */
export function closestNames(wanted: string, names: Iterable<string>, count = 3): string[] {
  const target = wanted.toLowerCase();
  return [...names]
    .map((name) => ({ name, score: editDistance(target, name.toLowerCase()) - (name.toLowerCase().includes(target) || target.includes(name.toLowerCase()) ? 3 : 0) }))
    .filter((entry) => entry.score <= Math.max(3, Math.floor(target.length / 2)))
    .sort((a, b) => a.score - b.score || (a.name < b.name ? -1 : 1))
    .slice(0, count)
    .map((entry) => entry.name);
}

function textOf(failure: Failure, extra: Record<string, unknown> = {}, steps?: RenderedStep[]): CallOutcome {
  return { kind: "result", result: failureResult(failure, [], steps, extra) };
}

export function createMcpApp(options: AppOptions): McpApp {
  const { table, sdk, target, config, defaults } = options;
  const identity = table.identity;
  const policy = config.policy;
  const now = options.now ?? (() => Date.now());
  const newId = options.newId ?? (() => randomUUID());
  const sealKey = newSealKey();
  const nonces = new NonceLog();
  const contradicted = new Set<OpKey>();
  const names = metaToolNames(identity);

  interface Index { rows: OperationRow[]; byTool: Map<string, OperationRow>; byAlias: Map<string, OperationRow>; toolOf: Map<OpKey, string> }
  let index: Promise<Index> | undefined;
  const loadIndex = (): Promise<Index> => (index ??= (async () => {
    const rows: OperationRow[] = [];
    const byTool = new Map<string, OperationRow>();
    const byAlias = new Map<string, OperationRow>();
    const toolOf = new Map<OpKey, string>();
    for await (const row of table.all()) {
      if (!mcpCallable(row) || !listed(row, policy)) continue;
      if (byTool.has(row.mcp.tool)) continue;
      rows.push(row);
      byTool.set(row.mcp.tool, row);
      toolOf.set(row.key, row.mcp.tool);
    }
    for (const row of rows) for (const alias of row.mcp.aliases ?? []) if (!byTool.has(alias) && !byAlias.has(alias)) byAlias.set(alias, row);
    return { rows, byTool, byAlias, toolOf };
  })());

  const contractOf = (row: OperationRow): OutputContract => (contradicted.has(row.key) ? { status: "contradicted", evidence: [] } : options.contracts?.operations[row.key] ?? UNVERIFIED);
  const describe = async (row: OperationRow): Promise<string> => {
    const { toolOf } = await loadIndex();
    return toolDescription(row, (key) => toolOf.get(key));
  };

  // The list plan: from the kit's defaults when the policy is the default one (measured at generate on the same
  // function), else measured now over the listed rows.
  let plan: Promise<ListPlan> | undefined;
  const defaultPolicy = !policy.readOnly && !policy.toolsets?.length && !policy.tools?.length;
  const loadPlan = (): Promise<ListPlan> => (plan ??= (async () => {
    const { rows, toolOf } = await loadIndex();
    // The generator measured the default list with the contracts it embedded; any other setting is measured here.
    const sameSettings = defaultPolicy && config.outputSchemas === "verified" && config.mode === (defaults.mode ?? "auto") && config.maxListTokens === (defaults.maxListTokens ?? DEFAULT_MAX_LIST_TOKENS);
    if (sameSettings && defaults.listMode !== undefined && defaults.listTokens !== undefined && defaults.toolChars !== undefined) {
      return { mode: defaults.listMode, tokens: defaults.listTokens, toolChars: defaults.toolChars, tools: rows.length };
    }
    const types = new Map<OpKey, TypeLookup>();
    for (const row of rows) types.set(row.key, await typesOf(table, row));
    return planToolList({ rows, typesFor: (row) => types.get(row.key)!, describe: (row) => toolDescription(row, (key) => toolOf.get(key)), contractOf, outputSchemas: config.outputSchemas, alwaysListed: metaList().map(metaForList) }, { mode: config.mode, maxListTokens: config.maxListTokens });
  })());

  const definitionOf = async (row: OperationRow, era: EraFeatures, toolChars: number): Promise<ToolDefinition> =>
    toolDefinition(row, await typesOf(table, row), contractOf(row), era, { maxAdvertisedChars: toolChars, description: await describe(row), outputSchemas: config.outputSchemas });

  const metaList = (): MetaToolDefinition[] => [whoamiTool(names.whoami, identity)];
  // --output-schemas never: no tool declares one, the fixed shapes of the meta tools included.
  const metaForList = (meta: MetaToolDefinition): MetaToolDefinition => {
    if (config.outputSchemas !== "never") return { ...meta };
    const { outputSchema: _output, ...rest } = meta;
    void _output;
    return rest;
  };

  /* ---------------- next steps ---------------- */

  const argumentsOf = (row: OperationRow, args: Partial<SdkCallInput>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const places = [["path", args.path], ["query", args.query], ["header", args.headers], ["cookie", args.cookies]] as const;
    for (const [where, values] of places) {
      for (const [wire, value] of Object.entries(values ?? {})) {
        const input = row.inputs.find((candidate) => candidate.in === where && candidate.wire.toLowerCase() === wire.toLowerCase());
        if (input) out[input.arg] = value;
      }
    }
    if (args.body !== undefined && row.body) out.body = args.body;
    return out;
  };
  const renderSteps = async (steps: readonly NextStep[]): Promise<RenderedStep[]> => {
    const { toolOf } = await loadIndex();
    const out: RenderedStep[] = [];
    for (const step of steps) {
      const tool = step.op ? toolOf.get(step.op) : undefined;
      const row = step.op && tool ? await table.operation(step.op) : undefined;
      if (row && tool) out.push({ tool, ...(step.args ? { arguments: argumentsOf(row, step.args) } : {}), ...(step.text ? { text: step.text } : {}) });
      else if (step.text) out.push({ text: step.text });
    }
    return out;
  };

  /* ---------------- one call of one row ---------------- */

  // An event stream is read until it ends, MAX_STREAM_EVENTS events, or the result budget, whichever comes first;
  // the events are the result.
  const drain = async (result: CommandResult): Promise<CommandResult> => {
    if (!result.ok) return result;
    const events: unknown[] = [];
    const maxChars = config.maxResultTokens * 4;
    let chars = 0;
    let cut = false;
    const iterator = (result.data as AsyncIterable<unknown>)[Symbol.asyncIterator]();
    try {
      for (;;) {
        const next = await iterator.next();
        if (next.done) break;
        events.push(next.value);
        chars += JSON.stringify(next.value ?? null).length;
        if (events.length >= MAX_STREAM_EVENTS || chars > maxChars) {
          cut = true;
          break;
        }
      }
    } catch (error) {
      if (error instanceof FailureError) return { ok: false, failure: error.failure, meta: result.meta };
      throw error;
    } finally {
      if (cut) await iterator.return?.();
    }
    const warnings = cut ? [...result.meta.warnings, { kind: "truncated" as const, message: `the event stream was closed after ${events.length} events to stay within the result budget` }] : result.meta.warnings;
    return { ok: true, data: events, meta: { ...result.meta, warnings } };
  };

  const run = async (row: OperationRow, raw: Parameters<typeof invoke>[1], info: CallInfo, approved: { id: string; argsDigest: string } | undefined, alias: string | undefined): Promise<CommandResult> => {
    const deadline = createDeadline(config.timeoutMs, info.signal);
    const stream = row.response.kind === "sse";
    const result = await invoke(row, raw, {
      table,
      sdk,
      target,
      consent: consentFor(row, policy, approved),
      deadline,
      surface: "mcp",
      mode: stream ? "stream" : "call",
      dryRun: false,
      strip: true,
      newId,
      ...(alias !== undefined ? { alias } : {}),
    });
    return stream ? await drain(result) : result;
  };

  const redactedArgs = (args: unknown): string => {
    const secrets = [target.credential?.value, ...Object.values(target.extra)].filter((value): value is string => typeof value === "string" && value !== "");
    return redact(JSON.stringify(args ?? {}), secrets).slice(0, 4000);
  };

  const finish = async (row: OperationRow, result: CommandResult, era: EraFeatures, fields: string[] | undefined, raw?: RawArgs): Promise<CallOutcome> => {
    if (!result.ok) {
      const steps = await renderSteps(result.failure.next);
      const { toolOf } = await loadIndex();
      const said = reasonStep(row, result.failure, raw, (key) => toolOf.get(key));
      return { kind: "result", result: failureResult(result.failure, result.meta.warnings, said ? [...steps, said] : steps) };
    }
    if (result.meta.drift?.length) {
      contradicted.add(row.key);
      // One line per drift event: the operation and the paths, never a value.
      options.log({ event: "drift", operation: row.key, tool: row.mcp.tool, paths: result.meta.drift.slice(0, 20).map((note) => note.instancePath) });
    }
    const narrow = row.inputs.filter((input) => input.role === "page-size").map((input) => input.arg).join(", ") || undefined;
    const shaped = shapeResult(result, row, era, {
      maxResultTokens: config.maxResultTokens,
      ...(fields ? { fields } : {}),
      contract: contractOf(row),
      outputSchemas: config.outputSchemas,
      types: await typesOf(table, row),
      ...(narrow ? { narrow } : {}),
    });
    return { kind: "result", result: resultForEra(shaped, era) };
  };

  const callRow = async (row: OperationRow, args: unknown, info: CallInfo, alias?: string): Promise<CallOutcome> => {
    const layout = argLayout(row);
    const parsed = rawArgsOf(row, layout, args);
    if (!parsed.ok) {
      const first = parsed.fields[0]!;
      return textOf(makeFailure("validation", `The arguments are not valid: ${first.message}${parsed.fields.length > 1 ? ` (and ${parsed.fields.length - 1} more)` : ""}. Nothing was sent.`, { fields: parsed.fields }));
    }
    const { raw, fields, approvalId } = parsed;

    // Path A, second round: the state this server sealed, and the client's answer to the form.
    if (info.requestState !== undefined) {
      const state = unseal(info.requestState, sealKey, now(), nonces);
      if (!state || state.tool !== row.mcp.tool) {
        return textOf(makeFailure("approval_required", "The approval state is not valid: it was changed, it expired, or it was used. Call the tool again to ask for a new approval. Nothing was sent."));
      }
      const answer = info.inputResponses?.[APPROVAL_INPUT];
      const content = typeof answer === "object" && answer !== null ? (answer as { action?: unknown; content?: unknown }) : undefined;
      const accepted = content?.action === "accept" && typeof content.content === "object" && content.content !== null && (content.content as Record<string, unknown>).approve === true;
      if (!accepted) return textOf(makeFailure("approval_declined", `The approval of ${row.mcp.tool} was declined. Nothing was sent.`));
      return finish(row, await run(row, raw, info, { id: state.nonce, argsDigest: state.argsDigest }, alias), info.era, fields, raw);
    }

    const first = await run(row, raw, info, undefined, alias);
    if (first.ok || first.failure.reason !== "approval_required") return finish(row, first, info.era, fields, raw);
    const request = first.failure.detail?.request as ApprovalRequest | undefined;
    if (!request) return finish(row, first, info.era, fields, raw);

    // Path B, second round: an approval id the page approved for exactly these arguments.
    if (approvalId !== undefined) {
      const outcome = options.desk ? options.desk.consume(approvalId, row.mcp.tool, request.argsDigest) : "unknown";
      if (outcome === "approved") return finish(row, await run(row, raw, info, { id: approvalId, argsDigest: request.argsDigest }, alias), info.era, fields, raw);
      if (outcome === "declined") return textOf(makeFailure("approval_declined", `A human declined this call of ${row.mcp.tool} on the approval page. Nothing was sent.`));
      if (outcome === "pending") return textOf(makeFailure("approval_required", `The approval ${approvalId} is still waiting for a human. Ask the user to open the approval page and approve, then call again. Nothing was sent.`));
      return textOf(makeFailure("approval_required", `The approval ${approvalId.slice(0, 40)} is not for these arguments, was already used, or does not exist. Call the tool without ${layout.approval ?? "approval_id"} to ask for a new approval. Nothing was sent.`));
    }

    const ask = { tool: row.mcp.tool, request, arguments: redactedArgs(args) };
    // Path A: the client's own UI asks the human.
    if (info.era.inputRequired) {
      const text = approvalText(ask);
      const state = seal({ tool: row.mcp.tool, argsDigest: request.argsDigest, exp: now() + APPROVAL_TTL_MS, nonce: newNonce() }, sealKey);
      return { kind: "input", key: APPROVAL_INPUT, title: text.title, message: text.message, requestState: state };
    }
    // Path B: the loopback page, on stdio only. Its link goes to the operator's log and never into the result: a model
    // that holds the link can open the page and approve its own call.
    if (options.desk && options.transport === "stdio") {
      try {
        const opened = await options.desk.open(ask);
        options.log({ event: "approval-requested", tool: row.mcp.tool, id: opened.id, summary: request.summary, url: opened.url, expiresAt: new Date(opened.expiresAt).toISOString() });
        const argName = layout.approval ?? "approval_id";
        return textOf(makeFailure("approval_required", `${row.mcp.tool} needs a human's approval for this exact call. The MCP server wrote an approval link to its log for the user; ask the user to open it and approve approval ${opened.id}, then call ${row.mcp.tool} again with the same arguments and ${argName} set to ${opened.id}. Nothing was sent.`), {
          approval: { id: opened.id, expiresAt: new Date(opened.expiresAt).toISOString(), summary: request.summary },
        }, [{ text: `ask the user to approve ${opened.id} on the approval page the MCP server's log links, then call ${row.mcp.tool} again with ${argName}: "${opened.id}"` }]);
      } catch (error) {
        if (error instanceof TooManyApprovals) {
          return textOf(makeFailure("approval_required", `${row.mcp.tool} needs a human's approval, and ${error.waiting} approvals are already waiting. Ask the user to answer them, or wait for them to expire, before asking again. Nothing was sent.`), { approval: { summary: request.summary } });
        }
        options.log({ event: "approval-page-failed", message: error instanceof Error ? error.message : String(error) });
      }
    }
    // Path C: only the operator can allow it.
    return textOf(makeFailure("approval_required", `${row.mcp.tool} needs a human's approval for each call, and this client cannot show an approval form. An operator can allow it at start with --allow-unapproved ${row.cli.path.length ? row.cli.path.join(".") : row.mcp.tool}. Nothing was sent.`), { approval: { summary: request.summary } });
  };

  const findRow = async (name: string): Promise<{ row: OperationRow; alias?: string }> => {
    const { byTool, byAlias, rows } = await loadIndex();
    const row = byTool.get(name);
    if (row) return { row };
    const aliased = byAlias.get(name);
    if (aliased) return { row: aliased, alias: name };
    const mode = await loadPlan();
    const candidates = mode.mode === "tools" ? rows.map((candidate) => candidate.mcp.tool) : [];
    throw new UnknownToolError(name, closestNames(name, [...candidates, ...Object.values(names)]));
  };

  const runInSearch = async (args: unknown, info: CallInfo, readOnly: boolean): Promise<CallOutcome> => {
    const given = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
    if (typeof given.tool !== "string" || given.tool === "") return textOf(makeFailure("validation", "tool is required: a tool name from the search results. Nothing was sent.", { fields: [{ path: "tool", message: "tool is required", code: "required" }] }));
    const { byTool, byAlias } = await loadIndex();
    const row = byTool.get(given.tool) ?? byAlias.get(given.tool);
    if (!row) return textOf(makeFailure("not_found", `There is no listed tool named ${given.tool.slice(0, 128)}; search for it first. Nothing was sent.`));
    if (readOnly && row.safety.class !== "read") return textOf(makeFailure("usage", `${row.mcp.tool} changes data; run it with ${names.write}. Nothing was sent.`));
    return callRow(row, given.arguments ?? {}, info, byTool.has(given.tool) ? undefined : given.tool);
  };

  const jsonResult = (value: unknown, era: EraFeatures): CallOutcome => ({
    kind: "result",
    result: resultForEra({ content: [{ type: "text", text: JSON.stringify(value) }], ...(era.structuredContent && typeof value === "object" && value !== null && !Array.isArray(value) ? { structuredContent: value as Record<string, unknown> } : {}) }, era),
  });

  return {
    async listTools(era) {
      const current = await loadPlan();
      const { rows } = await loadIndex();
      const tools: ListedTool[] = [];
      if (current.mode === "tools") for (const row of rows) tools.push(toolForEra(await definitionOf(row, era, current.toolChars), era));
      else for (const meta of metaTools(identity)) tools.push(toolForEra(metaForList(meta), era));
      for (const meta of metaList()) tools.push(toolForEra(metaForList(meta), era));
      return tools;
    },
    async callTool(name, args, info) {
      const trace = traceContextOf(info.meta);
      return withTrace(trace, () => inSpan(`tools/call ${name}`, { "mcp.tool.name": name }, async (): Promise<CallOutcome> => {
        if (name === names.whoami) return jsonResult(whoamiResult(identity, target, config, (await loadPlan()).mode, info.era.version), info.era);
        const current = await loadPlan();
        if (current.mode === "search" || config.mode === "search") {
          const given = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
          if (name === names.search) {
            if (typeof given.query !== "string" || given.query.trim() === "") return textOf(makeFailure("validation", "query is required. Nothing was sent.", { fields: [{ path: "query", message: "query is required", code: "required" }] }));
            const limit = typeof given.limit === "number" && Number.isInteger(given.limit) ? given.limit : DEFAULT_SEARCH_LIMIT;
            const { byTool } = await loadIndex();
            return jsonResult({ results: await searchOperations(table, given.query, limit, (row) => byTool.get(row.mcp.tool) === row) }, info.era);
          }
          if (name === names.describe) {
            const { byTool, byAlias } = await loadIndex();
            const row = typeof given.tool === "string" ? byTool.get(given.tool) ?? byAlias.get(given.tool) : undefined;
            if (!row) return textOf(makeFailure("not_found", `There is no listed tool named ${String(given.tool ?? "").slice(0, 128)}; search for it first.`));
            const definition = await definitionOf(row, info.era, current.toolChars);
            return jsonResult({ ...definition, access: row.safety.class, run: row.safety.class === "read" ? names.read : names.write }, info.era);
          }
          if (name === names.read) return runInSearch(args, info, true);
          if (name === names.write) return runInSearch(args, info, false);
        }
        const found = await findRow(name);
        return callRow(found.row, args, info, found.alias);
      }, (outcome) => (outcome.kind === "result" && outcome.result.isError ? "error" : undefined)));
    },
    async mode() {
      return (await loadPlan()).mode;
    },
    async close() {
      await options.desk?.close();
    },
  };
}
