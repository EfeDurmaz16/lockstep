/**
 * Agent-task eval for a generated MCP server.
 *
 * What it measures. A driver is given a task in words and the values a user would
 * supply. It must find the right tool from what the server publishes, call it through
 * the MCP protocol, and recover from errors using only what the server returns. The
 * harness then checks the outcome against the SDK called directly on the same
 * reference server, and counts the tokens the session put in the model's context.
 *
 * What it does not measure. The shipped driver is scripted: it picks tools by word
 * overlap and follows hints by pattern. It is a floor for "can this surface be
 * driven from its own text", not a model's success rate. `AgentDriver` is the seam
 * for a model-backed driver; none is shipped and no model is called here.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ApiIR, Operation, Resource } from "../../src/ir.js";
import { generateSurfaces } from "./compat.js";
import { clientClassName, kitVersion } from "../../src/legacy-emit/plan.js";
import { mcpOperationSeeds, mcpServerAuthSchemes } from "../../src/legacy-emit/mcp-code.js";
import { buildMcpServerPlan, mcpServerBinName, type McpOperationRow, type McpServerConfig, type McpServerPlan } from "../../src/mcp-server.js";
import { connectStdio, type McpToolInfo, type McpToolResult } from "../../src/mcp-client.js";
import { packageNames } from "../../src/package-artifacts.js";
import { exampleBody, seedId, startReferenceServer } from "../../src/serve.js";
import { writeGenerated } from "../../src/write.js";

export type EvalTaskKind = "call" | "paginate" | "recover" | "invalid";

export interface EvalTask {
  id: string;
  kind: EvalTaskKind;
  /** What the user asks for, in words. The driver sees this and `values`, nothing else. */
  intent: string;
  /** Argument values the user supplied, by argument name. */
  values: Record<string, unknown>;
  /** For `invalid`: the corrected value the user gives once the server names the bad field. */
  correction?: { path: string; value: unknown };
  /** Ground truth, hidden from the driver. */
  operation: string;
}

/** One protocol session as a driver sees it. Every call is counted. */
export interface EvalSession {
  tools: McpToolInfo[];
  call(name: string, args: Record<string, unknown>): Promise<McpToolResult>;
}

export interface DriverOutcome {
  /** The operation the driver believes it ran last: a tool name or an operation id. */
  chosen?: string;
  result?: McpToolResult;
  /** Row ids gathered across pages, for `paginate`. */
  rows?: unknown[];
  /** The first error the driver met, for `recover` and `invalid`. */
  firstError?: McpToolResult;
}

export interface AgentDriver {
  name: string;
  run(task: Pick<EvalTask, "kind" | "intent" | "values" | "correction">, session: EvalSession): Promise<DriverOutcome>;
}

export interface EvalTaskResult {
  id: string;
  kind: EvalTaskKind;
  operation: string;
  passed: boolean;
  /** The driver ran the operation the task meant. */
  selected: boolean;
  /** For read calls: the MCP result equals the SDK result, byte for byte as JSON. */
  sdkEqual?: boolean;
  calls: number;
  tokens: number;
  detail: string;
}

export interface McpEvalReport {
  api: string;
  mode: "tools" | "search";
  driver: string;
  /** Where the task wording came from. Derived tasks reuse each operation's own summary, which the tools also show. */
  taskSource: string;
  operations: number;
  tools: number;
  /** Tokens of the tool list a client loads before the first call. */
  listTokens: number;
  tasks: EvalTaskResult[];
  passed: number;
  selected: number;
  sdkCompared: number;
  sdkEqual: number;
  /** Tokens of every call and result, without the tool list. */
  callTokens: number;
  totalTokens: number;
}

function tokensOf(value: unknown): number {
  return Math.ceil(JSON.stringify(value ?? null).length / 4);
}

function words(text: string): string[] {
  return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function payloadOf(result: McpToolResult | undefined): Record<string, unknown> {
  if (!result) return {};
  if (isRecord(result.structuredContent)) return result.structuredContent;
  try {
    const parsed = JSON.parse(result.content[0]?.text ?? "{}") as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function rowsOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value)) {
    for (const item of Object.values(value)) if (Array.isArray(item)) return item;
  }
  return [];
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  let current = target;
  for (const key of keys.slice(0, -1)) {
    if (!isRecord(current[key])) current[key] = {};
    current = current[key] as Record<string, unknown>;
  }
  current[keys.at(-1) ?? path] = value;
}

/**
 * The scripted driver. Tool choice: word overlap between the task and each tool's
 * name, title and description. Search surface: ask the server's search tool, take
 * the first hit, read its description, call it. Recovery: follow `next_steps`.
 */
export function scriptedDriver(): AgentDriver {
  const pick = (intent: string, tools: McpToolInfo[]): McpToolInfo | undefined => {
    const terms = new Set(words(intent));
    let best: { tool: McpToolInfo; score: number } | undefined;
    for (const tool of tools) {
      const name = new Set(words(tool.name));
      const text = new Set(words(`${tool.title ?? ""} ${(tool.description ?? "").split(". ")[0] ?? ""}`));
      let score = 0;
      for (const term of terms) score += (name.has(term) ? 2 : 0) + (text.has(term) ? 3 : 0);
      // Prefer the tool that says the least beyond the task: "List orders" over "List order items".
      score -= [...text].filter((word) => !terms.has(word)).length * 0.1;
      if (!best || score > best.score) best = { tool, score };
    }
    return best?.tool;
  };
  const argsFor = (schema: Record<string, unknown> | undefined, values: Record<string, unknown>): Record<string, unknown> => {
    const properties = isRecord(schema?.properties) ? schema.properties : {};
    return Object.fromEntries(Object.entries(values).filter(([name]) => name in properties));
  };

  return {
    name: "scripted (word overlap, follows hints). No model was run.",
    async run(task, session) {
      const searchTool = session.tools.find((tool) => tool.name.endsWith("_search_operations"));
      let invoke: (args: Record<string, unknown>) => Promise<McpToolResult>;
      let chosen: string | undefined;
      let schema: Record<string, unknown> | undefined;
      let listVia: (operation: string) => Promise<McpToolResult>;

      if (searchTool) {
        const prefix = searchTool.name.slice(0, -"_search_operations".length);
        const found = payloadOf(await session.call(searchTool.name, { query: task.intent }));
        const hit = Array.isArray(found.operations) && isRecord(found.operations[0]) ? found.operations[0] : undefined;
        if (!hit || typeof hit.operation !== "string") return {};
        chosen = hit.operation;
        const described = payloadOf(await session.call(`${prefix}_describe_operation`, { operation: chosen }));
        schema = isRecord(described.inputSchema) ? described.inputSchema : undefined;
        const callWith = typeof described.call_with === "string" ? described.call_with : `${prefix}_read`;
        const operation = chosen;
        invoke = (args) => session.call(callWith, { operation, arguments: args });
        listVia = (name) => session.call(`${prefix}_read`, { operation: name, arguments: {} });
      } else {
        const tool = pick(task.intent, session.tools);
        if (!tool) return {};
        chosen = tool.name;
        schema = tool.inputSchema;
        invoke = (args) => session.call(tool.name, args);
        listVia = (name) => session.call(name, {});
      }

      const args = argsFor(schema, task.values);
      let result = await invoke(args);
      let firstError: McpToolResult | undefined;

      if (task.kind === "invalid" && result.isError && task.correction) {
        firstError = result;
        const issues = (payloadOf(result).error as { issues?: string[] } | undefined)?.issues ?? [];
        // Apply the user's correction only if the server named that field.
        if (issues.some((issue) => issue.startsWith(`${task.correction?.path}:`))) {
          setPath(args, task.correction.path, task.correction.value);
          result = await invoke(args);
        }
      }

      if (task.kind === "recover" && result.isError) {
        firstError = result;
        const steps = (payloadOf(result).next_steps as string[] | undefined) ?? [];
        const text = steps.join(" ");
        const named = searchTool
          ? /operation ([A-Za-z0-9_$.-]+\.[A-Za-z0-9_$-]+)/.exec(text)?.[1]
          : session.tools.map((tool) => tool.name).filter((name) => text.includes(name)).sort((a, b) => b.length - a.length)[0];
        if (named) {
          const listed = payloadOf(await listVia(named));
          const first = rowsOf(listed.result)[0];
          const idKey = Object.keys(task.values)[0];
          if (isRecord(first) && idKey && first.id !== undefined) {
            result = await invoke({ ...args, [idKey]: first.id });
          }
        }
      }

      if (task.kind === "paginate") {
        const rows: unknown[] = [];
        for (let page = 0; page < 200; page += 1) {
          const payload = payloadOf(result);
          rows.push(...rowsOf(payload.result));
          const info = isRecord(payload.page) ? payload.page : undefined;
          if (result.isError || !info || info.has_more !== true || typeof info.next_cursor !== "string") break;
          const param = /with ([A-Za-z0-9_.-]+) set to next_cursor/.exec(String(info.hint ?? ""))?.[1];
          if (!param) break;
          result = await invoke({ ...args, [param]: info.next_cursor });
        }
        return { chosen, result, rows };
      }
      return { chosen, result, ...(firstError ? { firstError } : {}) };
    },
  };
}

interface Sampled {
  row: McpOperationRow;
  op: Operation;
  resource: Resource;
}

function intentOf(row: McpOperationRow, values: Record<string, unknown>): string {
  const named = Object.entries(values)
    .filter(([name, value]) => name !== "body" && (typeof value === "string" || typeof value === "number"))
    .map(([name, value]) => `${name} ${String(value)}`);
  return `${row.summary}${named.length ? ` for ${named.join(", ")}` : ""}`;
}

/** The operation ids a tasks file may name. */
export function mcpEvalOperationIds(api: ApiIR, config?: McpServerConfig): string[] {
  return buildMcpServerPlan(api, mcpOperationSeeds(api), { config, version: kitVersion(api), authSchemes: mcpServerAuthSchemes(api) }).operations.map((row) => row.id);
}

/** What a derived task's wording is, said in every report so a reader does not mistake it for a blind test. */
export const DERIVED_TASK_SOURCE = "derived from the spec: each call task is the operation's own summary, which the tool text also carries, so \"right operation\" is close to a lookup. Pass --tasks to word tasks independently.";

/**
 * Parse a tasks file: a JSON array of { intent, operation, values?, kind?, id? }.
 * kind defaults to call; only call tasks are accepted from a file, because the
 * other kinds need setup the file cannot describe.
 */
export function parseEvalTasks(raw: unknown, operations: readonly string[]): EvalTask[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("--tasks must be a JSON array of tasks");
  return raw.map((item, index) => {
    const where = `--tasks[${index}]`;
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error(`${where} must be an object`);
    const task = item as Record<string, unknown>;
    if (typeof task.intent !== "string" || !task.intent.trim()) throw new Error(`${where}.intent must be a non-empty string`);
    if (typeof task.operation !== "string" || !operations.includes(task.operation)) {
      throw new Error(`${where}.operation must be an operation id such as ${operations[0] ?? "orders.list"}, got ${JSON.stringify(task.operation)}`);
    }
    if (task.kind !== undefined && task.kind !== "call") throw new Error(`${where}.kind: only call tasks can come from a file`);
    if (task.values !== undefined && (typeof task.values !== "object" || task.values === null || Array.isArray(task.values))) throw new Error(`${where}.values must be an object`);
    return {
      id: typeof task.id === "string" && task.id ? task.id : `file:${index}:${task.operation}`,
      kind: "call" as const,
      intent: task.intent.trim(),
      values: (task.values as Record<string, unknown> | undefined) ?? {},
      operation: task.operation,
    };
  });
}

/**
 * Tasks derived from the API itself, so the harness runs on any spec the reference
 * server can serve. Deterministic: same IR, same tasks, in resource order. The
 * wording is the operation's own summary: see DERIVED_TASK_SOURCE.
 */
export function buildEvalTasks(api: ApiIR, plan: McpServerPlan, limit = 40): EvalTask[] {
  const seeds = mcpOperationSeeds(api);
  const sampled: Sampled[] = [];
  plan.operations.forEach((row, index) => {
    const seed = seeds[index];
    if (!seed || row.unsupported || row.access === "destructive" || seed.op.stream || seed.op.graphql) return;
    if (seed.op.pathParams.length > 1) return;
    if ([...seed.op.queryParams, ...seed.op.headerParams].some((param) => param.required)) return;
    sampled.push({ row, op: seed.op, resource: seed.resource });
  });
  const valuesFor = ({ row, op, resource }: Sampled): Record<string, unknown> => {
    const values: Record<string, unknown> = {};
    const param = op.pathParams[0];
    if (param) {
      // The reference server's seed id, in the type the parameter declares.
      const id = seedId(resource, 1, api.schemas);
      const declared = param.schema.kind === "ref" ? api.schemas[param.schema.name] : param.schema;
      values[param.name] = declared?.kind === "string" ? String(id) : id;
    }
    if (op.body && row.required.includes("body")) values.body = exampleBody(op, api.schemas);
    return values;
  };
  const tasks: EvalTask[] = [];
  // Round-robin over resources so a cap still touches the whole catalog.
  const byResource = new Map<string, Sampled[]>();
  for (const item of sampled) byResource.set(item.row.resource, [...(byResource.get(item.row.resource) ?? []), item]);
  const queues = [...byResource.values()].map((items) => [...items]);
  const calls: Sampled[] = [];
  while (queues.some((queue) => queue.length) && calls.length < limit) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next && calls.length < limit) calls.push(next);
    }
  }
  for (const item of calls) {
    const values = valuesFor(item);
    tasks.push({ id: `call:${item.row.id}`, kind: "call", intent: intentOf(item.row, values), values, operation: item.row.id });
  }
  const paged = sampled.find(({ row, op }) => row.pagination?.cursorPath && row.pagination.limitParam && op.pathParams.length === 0);
  if (paged?.row.pagination?.limitParam) {
    const values = { [paged.row.pagination.limitParam]: 2 };
    tasks.push({ id: `paginate:${paged.row.id}`, kind: "paginate", intent: `${paged.row.summary}, every page`, values, operation: paged.row.id });
  }
  const getter = sampled.find(({ row, op }) => row.access === "read" && op.kind === "get" && op.pathParams.length === 1 && row.listOperation && row.listOperation !== row.id
    && sampled.some((other) => other.row.id === row.listOperation && other.op.pathParams.length === 0));
  if (getter) {
    const name = getter.op.pathParams[0]?.name ?? "id";
    const values = { [name]: "does_not_exist_0" };
    tasks.push({ id: `recover:${getter.row.id}`, kind: "recover", intent: intentOf(getter.row, {}), values, operation: getter.row.id });
  }
  const creator = sampled.find(({ row, op }) => {
    if (row.access !== "write" || op.kind !== "create" || !row.required.includes("body")) return false;
    const body = exampleBody(op, api.schemas);
    return Object.values(body).some((value) => typeof value === "string");
  });
  if (creator) {
    const good = exampleBody(creator.op, api.schemas);
    const field = Object.keys(good).find((key) => typeof good[key] === "string");
    if (field) {
      const values = { ...valuesFor(creator), body: { ...good, [field]: 12345 } };
      tasks.push({
        id: `invalid:${creator.row.id}`,
        kind: "invalid",
        intent: intentOf(creator.row, values),
        values,
        correction: { path: `body.${field}`, value: good[field] },
        operation: creator.row.id,
      });
    }
  }
  return tasks;
}

type SdkClient = Record<string, unknown>;

/** What the kit's surface-contract.json says about one operation: its TypeScript method path and its fields. */
interface ContractOperation {
  readonly operationId: string;
  readonly names: { readonly ts?: { readonly path: readonly string[] } };
  readonly fields: readonly { readonly id: string; readonly in: string; readonly wire: string; readonly names: { readonly ts?: string } }[];
}

/**
 * Call the native SDK directly for the same operation and values: the ground truth an MCP result is compared with.
 * The native method (design-pr6 4.12) takes the path arguments, then one params object keyed by the contract's
 * TypeScript names. A list resolves to a Page; the MCP tool answers with the page's body, so that is the truth.
 */
async function sdkCall(client: SdkClient, contract: ContractOperation, values: Record<string, unknown>): Promise<unknown> {
  const path = contract.names.ts?.path ?? [];
  let owner: unknown = client;
  for (const segment of path.slice(0, -1)) owner = isRecord(owner) ? owner[segment] : undefined;
  const method = isRecord(owner) ? owner[path.at(-1) ?? ""] : undefined;
  if (typeof method !== "function") throw new Error(`SDK has no ${path.join(".")}`);
  const args: unknown[] = contract.fields.filter((field) => field.in === "path").map((field) => values[field.wire]);
  const params: Record<string, unknown> = {};
  for (const field of contract.fields) {
    if (field.in === "path" || !field.names.ts) continue;
    // The MCP tool takes the whole body as `body` and a body field by its wire name, as the SDK does.
    const value = field.id === "body" ? values.body : field.in === "body" && isRecord(values.body) && values[field.wire] === undefined ? values.body[field.wire] : values[field.wire];
    if (value !== undefined) params[field.names.ts] = value;
  }
  if (contract.fields.some((field) => field.in !== "path" && field.names.ts)) args.push(params);
  const value: unknown = await (method as (...rest: unknown[]) => Promise<unknown>).apply(owner, args);
  return isRecord(value) && typeof value.getNextPage === "function" ? value.body : value;
}

export interface McpEvalOptions {
  mode: "tools" | "search";
  config?: McpServerConfig;
  driver?: AgentDriver;
  /** Tasks written by people, worded independently of the tool text. Default: derived from the spec. */
  tasks?: EvalTask[];
  /** Cap on call tasks. Default 40. */
  limit?: number;
  /** Keep the generated kit on disk (for debugging). Default false. */
  keep?: boolean;
}

/**
 * Generate the kit, start the reference server, spawn the kit's own server binary
 * over stdio and run every task through the protocol.
 */
export async function runMcpEval(api: ApiIR, options: McpEvalOptions): Promise<McpEvalReport> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-mcp-eval-"));
  const files = generateSurfaces(api, { mcpServer: options.config }).files;
  writeGenerated(dir, files);
  const plan = buildMcpServerPlan(api, mcpOperationSeeds(api), { config: options.config, version: kitVersion(api), authSchemes: mcpServerAuthSchemes(api) });
  const bin = join(dir, "bin", `${mcpServerBinName(packageNames(api).npmBin)}.mjs`);
  const reference = await startReferenceServer(api);
  const env = {
    [`${plan.identity.envPrefix}_BASE_URL`]: reference.url,
    [plan.identity.auth.tokenEnv]: reference.token,
  };
  const client = await connectStdio(process.execPath, [bin, "--mode", options.mode], { env });
  const driver = options.driver ?? scriptedDriver();
  try {
    const tools = await client.listTools();
    const sdkModule = (await import(pathToFileURL(join(dir, "dist", "sdk", "index.mjs")).href)) as Record<string, new (settings: { baseUrl: string; apiKey?: string }) => unknown>;
    const Client = sdkModule[clientClassName(api)];
    if (!Client) throw new Error("generated SDK has no client class");
    // The native client takes its credential as apiKey (design-pr6 4.12); the legacy client took token.
    const sdk = new Client({ baseUrl: reference.url, apiKey: reference.token }) as SdkClient;
    const contractOps = new Map((JSON.parse(files["surface-contract.json"] ?? "{}") as { operations?: ContractOperation[] }).operations?.map((op) => [op.operationId, op]) ?? []);
    const contractOf = (op: Operation): ContractOperation => {
      const found = contractOps.get(op.id);
      if (!found) throw new Error(`surface-contract.json has no operation ${op.id}`);
      return found;
    };
    const seeds = mcpOperationSeeds(api);
    const opOf = new Map(plan.operations.map((row, index) => [row.id, { row, op: seeds[index]?.op, sdkVerb: seeds[index]?.verb ?? row.verb }]));
    const results: EvalTaskResult[] = [];

    for (const task of options.tasks ?? buildEvalTasks(api, plan, options.limit)) {
      reference.reset();
      let calls = 0;
      let tokens = 0;
      const session: EvalSession = {
        tools,
        async call(name, args) {
          calls += 1;
          tokens += tokensOf({ name, arguments: args });
          const result = await client.callTool(name, args);
          tokens += Math.ceil((result.content[0]?.text ?? "").length / 4);
          return result;
        },
      };
      const expected = opOf.get(task.operation);
      let outcome: DriverOutcome = {};
      let crashed: string | undefined;
      try {
        outcome = await driver.run({ kind: task.kind, intent: task.intent, values: task.values, correction: task.correction }, session);
      } catch (error) {
        crashed = error instanceof Error ? error.message : String(error);
      }
      const selected = Boolean(expected && (outcome.chosen === expected.row.id || outcome.chosen === expected.row.tool));
      const payload = payloadOf(outcome.result);
      const ok = Boolean(outcome.result && !outcome.result.isError && selected && !crashed);
      let passed = ok;
      let sdkEqual: boolean | undefined;
      let detail = crashed ?? (outcome.result ? (outcome.result.isError ? `error: ${(outcome.result.content[0]?.text ?? "").slice(0, 420)}` : "ok") : "driver made no call");
      if (!selected && !crashed) detail = `chose ${outcome.chosen ?? "nothing"}, expected ${task.operation}`;

      if (ok && expected?.op) {
        if (task.kind === "call" && expected.row.access === "read") {
          reference.reset();
          const truth = await sdkCall(sdk, contractOf(expected.op), task.values);
          sdkEqual = JSON.stringify(payload.result) === JSON.stringify(truth ?? null);
          passed = sdkEqual;
          if (!sdkEqual) detail = "MCP result differs from the SDK result";
        } else if (task.kind === "call") {
          reference.reset();
          const truth = await sdkCall(sdk, contractOf(expected.op), task.values);
          const same = JSON.stringify(Object.keys(isRecord(payload.result) ? payload.result : {}).sort()) === JSON.stringify(Object.keys(isRecord(truth) ? truth : {}).sort());
          passed = same;
          if (!same) detail = "MCP write result has different keys than the SDK result";
        } else if (task.kind === "paginate") {
          reference.reset();
          const truth = rowsOf(await sdkCall(sdk, contractOf(expected.op), { [expected.row.pagination?.limitParam ?? "limit"]: 1000 }));
          const got = (outcome.rows ?? []).map((row) => (isRecord(row) ? row.id : row));
          const want = truth.map((row) => (isRecord(row) ? row.id : row));
          passed = calls > 1 && JSON.stringify(got) === JSON.stringify(want);
          detail = passed ? `visited ${got.length} rows over ${calls} calls` : `visited ${got.length} rows, the API has ${want.length}`;
        } else if (task.kind === "recover") {
          passed = Boolean(outcome.firstError);
          detail = passed ? "404, followed next_steps to the list, retried with a real id" : "expected a first error to recover from";
        } else if (task.kind === "invalid") {
          passed = Boolean(outcome.firstError);
          detail = passed ? `server named ${task.correction?.path}; corrected call succeeded` : "the invalid call was not rejected";
        }
      }
      results.push({ id: task.id, kind: task.kind, operation: task.operation, passed, selected, ...(sdkEqual === undefined ? {} : { sdkEqual }), calls, tokens, detail });
    }

    const listTokens = tokensOf(tools);
    const callTokens = results.reduce((sum, row) => sum + row.tokens, 0);
    return {
      api: api.name,
      mode: options.mode,
      driver: driver.name,
      taskSource: options.tasks ? `${options.tasks.length} tasks from a file, worded by people` : DERIVED_TASK_SOURCE,
      operations: plan.operations.length,
      tools: tools.length,
      listTokens,
      tasks: results,
      passed: results.filter((row) => row.passed).length,
      selected: results.filter((row) => row.selected).length,
      sdkCompared: results.filter((row) => row.sdkEqual !== undefined).length,
      sdkEqual: results.filter((row) => row.sdkEqual === true).length,
      callTokens,
      totalTokens: listTokens + callTokens,
    };
  } finally {
    await client.close();
    await reference.close();
    if (!options.keep) rmSync(dir, { recursive: true, force: true });
  }
}

export function formatMcpEval(reports: McpEvalReport[]): string {
  const lines: string[] = [];
  const first = reports[0];
  if (!first) return "no eval was run\n";
  lines.push(`# MCP eval: ${first.api}`, "");
  lines.push(`Driver: ${first.driver}`);
  lines.push(`Tasks: ${first.taskSource}`);
  lines.push("Each task runs through the MCP protocol against the kit's own server binary over stdio, on the reference server. Tokens are characters / 4.", "");
  lines.push("| Mode | Operations | Tools | Tool list tokens | Tasks | Passed | Right operation | MCP = SDK (reads) | Call tokens | Tokens per task | Session total |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const report of reports) {
    const per = report.tasks.length ? Math.round(report.callTokens / report.tasks.length) : 0;
    lines.push(`| ${report.mode} | ${report.operations} | ${report.tools} | ${report.listTokens} | ${report.tasks.length} | ${report.passed} | ${report.selected} | ${report.sdkEqual}/${report.sdkCompared} | ${report.callTokens} | ${per} | ${report.totalTokens} |`);
  }
  for (const report of reports) {
    const failed = report.tasks.filter((row) => !row.passed);
    lines.push("", `## ${report.mode}: ${report.passed}/${report.tasks.length} passed`, "");
    if (!failed.length) lines.push("No failures.");
    for (const row of failed.slice(0, 40)) lines.push(`- FAIL ${row.id}: ${row.detail}`);
    if (failed.length > 40) lines.push(`- ... and ${failed.length - 40} more`);
    const special = report.tasks.filter((row) => row.kind !== "call");
    for (const row of special) lines.push(`- ${row.passed ? "pass" : "FAIL"} ${row.id}: ${row.detail} (${row.calls} calls, ${row.tokens} tokens)`);
  }
  return `${lines.join("\n")}\n`;
}
