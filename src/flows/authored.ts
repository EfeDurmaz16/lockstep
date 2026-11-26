/**
 * Authored flows: the scenario YAML that `check --scenarios` and `audit` take today, read as
 * flows. The format is the one of src/scenario.ts (ScenarioDoc, Scenario, ScenarioStep).
 *
 * Nothing here throws on a bad file: every fault is one line in `problems`. A scenario whose
 * shape is broken or that names an operation the contract does not have is left out of `flows`;
 * a scenario that names a capture nobody made, or an argument the operation does not declare, is
 * kept as written and reported.
 */
import { writesOf } from "../cases/derive.js";
import type { CaseInput, CaseWrites } from "../cases/types.js";
import type { Contract, ContractOperation } from "../contract/types.js";
import type { Use, ValuePath } from "../graph/types.js";
import { arrayOf, objectOf } from "../graph/resolve.js";
import { pageItemsPath } from "../graph/semantics/pagination.js";
import { operationKey, parseOperationKey, type OperationKey } from "../match/key.js";
import { isRecord } from "../source/json.js";
import { escapePointerPart } from "../source/pointers.js";
import { parseYaml } from "../source/yaml.js";
import type { AuthoredFlow, AuthoredStep, CaptureReference, Flow, FlowStep, ParsedAuthoredFlows, ValueRef } from "./types.js";

const SCENARIO_KEYS: ReadonlySet<string> = new Set(["id", "name", "description", "auth", "ignore", "steps"]);
const STEP_KEYS: ReadonlySet<string> = new Set(["id", "name", "operation", "args", "body", "query", "headers", "cookies", "capture", "auth", "expect", "walkPages"]);
/** A whole string value that names a capture: "$customer_id". "$5.00" and "$.id" are not one. */
const CAPTURE_NAME = /^\$([A-Za-z_][A-Za-z0-9_-]*)$/;

/** The operation a step names: an operationId first, then an OperationKey ("GET /v1/orders", any method case). */
export function resolveOperation(contract: Contract, name: string): OperationKey | undefined {
  const byId = contract.index.byOperationId(name)?.key;
  if (byId) return byId;
  const parsed = parseOperationKey(name.trim().replace(/^([A-Za-z]+)\s+/, (_whole, method: string) => `${method.toUpperCase()} `));
  if (!parsed) return undefined;
  const key = operationKey(parsed.method, parsed.path);
  return contract.operation(key) ? key : undefined;
}

/** "$.data.0.id" as a PR 3 ValuePath: ["data", 0, "id"]. "$" is the whole body. */
export function capturePath(path: string): ValuePath {
  return path
    .replace(/^\$\.?/, "")
    .split(".")
    .filter(Boolean)
    .map((part) => (/^\d+$/.test(part) ? Number(part) : part));
}

/** The JSON body an operation answers with on success, as the graph types it. */
export function successBody(contract: Contract, operation: ContractOperation): Use | undefined {
  const node = operation.node;
  const id = node.success?.response ?? node.responses.find((use) => (typeof use.status === "number" && use.status >= 200 && use.status < 300) || use.status === "2XX")?.response;
  if (!id) return undefined;
  const content = contract.index.response(id).content;
  return (content.find((media) => media.kind === "json") ?? content[0])?.type;
}

/**
 * Where a list keeps its rows and what one row is. Undefined when the success body is typed and
 * holds no rows (a GET on a collection path that answers one object). `items` is undefined when
 * the rows are not typed.
 */
export function listRows(contract: Contract, operation: ContractOperation): { itemsPath: ValuePath; items?: Use } | undefined {
  const body = successBody(contract, operation);
  if (!body) return { itemsPath: operation.node.pagination?.value.itemsPath ?? [] };
  const index = contract.index;
  const bare = arrayOf(body, index);
  if (bare) return { itemsPath: [], items: bare.items };
  const paged = operation.node.pagination?.value.itemsPath;
  const itemsPath = paged ?? pageItemsPath(body, index);
  if (!itemsPath.length) return undefined;
  let at: Use | undefined = body;
  for (const key of itemsPath) {
    at = objectOf(at, index)?.fields.find((field) => field.wire === String(key))?.type;
    if (!at) return undefined;
  }
  const rows = arrayOf(at, index);
  if (!rows) return paged ? { itemsPath } : undefined;
  // Without a pagination fact, one object with an array of scalars in it ("team_ids") is not a list.
  if (!paged && !objectOf(rows.items, index)) return undefined;
  return { itemsPath, items: rows.items };
}

/**
 * A capture path as a value reference. The old runner fell back to the first row of a list when
 * the path was not in the body (src/scenario.ts captureValue); the same rule is applied here from
 * the declared shape: on a list whose page object does not declare the first key, the path is
 * read in the first row.
 */
function captureRef(contract: Contract, operation: ContractOperation, path: string): ValueRef {
  const steps = capturePath(path);
  const first = steps[0];
  if (typeof first !== "string" || operation.node.kind.value !== "list") return { from: "body", path: steps };
  const body = successBody(contract, operation);
  const page = objectOf(body, contract.index);
  if (page?.fields.some((field) => field.wire === first)) return { from: "body", path: steps };
  const rows = listRows(contract, operation);
  if (!rows?.items) return { from: "body", path: steps };
  const row = objectOf(rows.items, contract.index);
  return row?.fields.some((field) => field.wire === first) ? { from: "list-item", itemsPath: rows.itemsPath, field: steps } : { from: "body", path: steps };
}

type ArgPlace = "path" | "query" | "header" | "cookie";
const ARG_ORDER: readonly ArgPlace[] = ["path", "query", "header", "cookie"];

/** Where each named argument goes: the first location, in ARG_ORDER, where the operation declares that name. */
function placeArgs(operation: ContractOperation, args: Readonly<Record<string, unknown>>): { placed: Array<{ in: ArgPlace; name: string; value: unknown }>; undeclared: string[] } {
  const placed: Array<{ in: ArgPlace; name: string; value: unknown }> = [];
  const undeclared: string[] = [];
  for (const [name, value] of Object.entries(args)) {
    const where = ARG_ORDER.find((place) => operation.params.some((param) => param.decl.in === place && param.decl.wire === name));
    if (where) placed.push({ in: where, name, value });
    else undeclared.push(name);
  }
  return { placed, undeclared };
}

const INPUT_KEY: Readonly<Record<CaptureReference["in"], string>> = { path: "path", query: "query", header: "headers", cookie: "cookies", body: "body" };

function scan(value: unknown, trail: Array<string | number>, found: (name: string, trail: Array<string | number>) => void): void {
  if (typeof value === "string") {
    const match = CAPTURE_NAME.exec(value);
    if (match) found(match[1]!, trail);
    return;
  }
  if (Array.isArray(value)) value.forEach((item, at) => scan(item, [...trail, at], found));
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) scan(item, [...trail, key], found);
}

/**
 * Every place in a step whose value is "$name". Arguments are placed by the operation's own
 * declaration; one the operation does not declare is not listed.
 */
export function captureReferences(step: AuthoredStep, operation: ContractOperation): CaptureReference[] {
  const out: CaptureReference[] = [];
  const add = (where: CaptureReference["in"], name: string, value: unknown): void =>
    scan(value, [], (capture, trail) => {
      const below = where === "body" ? trail : [name, ...trail];
      out.push({ pointer: `/${INPUT_KEY[where]}${below.map((part) => `/${escapePointerPart(String(part))}`).join("")}`, in: where, name: where === "body" ? trail.join(".") : name, capture });
    });
  for (const arg of placeArgs(operation, step.args ?? {}).placed) add(arg.in, arg.name, arg.value);
  for (const [name, value] of Object.entries(step.query ?? {})) add("query", name, value);
  for (const [name, value] of Object.entries(step.headers ?? {})) add("header", name, value);
  for (const [name, value] of Object.entries(step.cookies ?? {})) add("cookie", name, value);
  if (step.body !== undefined) add("body", "", step.body);
  return out;
}

/**
 * The captures an authored flow makes, in step order. Shared by toFlow and buildFlowGraph so the
 * two read a capture the same way.
 */
export function capturesOf(authored: AuthoredFlow, contract: Contract): Array<{ step: number; operationKey: OperationKey; name: string; value: ValueRef }> {
  const out: Array<{ step: number; operationKey: OperationKey; name: string; value: ValueRef }> = [];
  authored.steps.forEach((step, at) => {
    const key = resolveOperation(contract, step.operation);
    const operation = key ? contract.operation(key) : undefined;
    if (!key || !operation) return;
    for (const [name, path] of Object.entries(step.capture ?? {})) out.push({ step: at, operationKey: key, name, value: captureRef(contract, operation, path) });
  });
  return out;
}

function stepLabel(scenario: string, step: Readonly<Record<string, unknown>>, at: number): string {
  const name = typeof step.id === "string" && step.id ? step.id : `${at + 1}`;
  return `scenario ${scenario} step ${name}`;
}

const isPlainMap = (value: unknown): value is Record<string, unknown> => isRecord(value);

/** Reads one step. Shape faults go to `problems`; the returned step is undefined when it cannot be used. */
function readStep(raw: unknown, label: string, problems: string[]): AuthoredStep | undefined {
  if (!isPlainMap(raw)) {
    problems.push(`${label}: a step must be a mapping`);
    return undefined;
  }
  if (typeof raw.operation !== "string" || !raw.operation.trim()) {
    problems.push(`${label}: needs an operation (an operationId or "METHOD /path")`);
    return undefined;
  }
  let usable = true;
  const bad = (text: string): void => {
    problems.push(`${label}: ${text}`);
    usable = false;
  };
  for (const key of Object.keys(raw)) if (!STEP_KEYS.has(key)) problems.push(`${label}: unknown key ${key}`);
  const step: AuthoredStep = { operation: raw.operation.trim() };
  if (raw.id !== undefined) {
    if (typeof raw.id === "string" && raw.id.trim()) step.id = raw.id;
    else bad("id must be a nonempty string");
  }
  if (typeof raw.name === "string") step.name = raw.name;
  for (const key of ["args", "query", "cookies"] as const) {
    if (raw[key] === undefined) continue;
    if (isPlainMap(raw[key])) step[key] = raw[key];
    else bad(`${key} must be a mapping`);
  }
  if (raw.headers !== undefined) {
    if (isPlainMap(raw.headers)) step.headers = Object.fromEntries(Object.entries(raw.headers).map(([name, value]) => [name, String(value)]));
    else bad("headers must be a mapping");
  }
  if (raw.body !== undefined) step.body = raw.body;
  if (raw.capture !== undefined) {
    if (isPlainMap(raw.capture) && Object.values(raw.capture).every((path) => typeof path === "string")) step.capture = raw.capture as Record<string, string>;
    else bad("capture must map a name to a path such as $.id");
  }
  if (raw.auth !== undefined) {
    if (typeof raw.auth === "boolean") step.auth = raw.auth;
    else bad("auth must be true or false");
  }
  if (raw.expect !== undefined) {
    if (isPlainMap(raw.expect) && (raw.expect.status === undefined || (typeof raw.expect.status === "number" && Number.isInteger(raw.expect.status)))) {
      step.expect = raw.expect.status === undefined ? {} : { status: raw.expect.status as number };
    } else bad("expect.status must be a whole number");
  }
  if (raw.walkPages !== undefined) {
    if (typeof raw.walkPages === "number" && Number.isInteger(raw.walkPages) && raw.walkPages > 0) step.walkPages = raw.walkPages;
    else bad("walkPages must be a whole number above 0");
  }
  return usable ? step : undefined;
}

/**
 * Reads the scenario YAML (or JSON) format check and audit take today. `operation` may be an
 * operationId or an OperationKey. Never throws.
 */
export function parseAuthoredFlows(text: string, contract: Contract): ParsedAuthoredFlows {
  const { flows, problems } = readFlows(text, contract);
  return { flows, problems };
}

/** A scenario file read for its shape alone, before any spec is known: what audit and diff load. */
export interface ScenarioFile extends ParsedAuthoredFlows {
  name?: string;
  /** The file's own `token` line. The engine never reads it; audit registers it as a credential. */
  token?: string;
  /** The problems that left a scenario out, or the whole file unread. A caller that must not run a partial file throws on these. */
  fatal: string[];
}

/**
 * The one reader of the scenario format. Without a contract only the shape is checked; with one,
 * operations, arguments and captures are checked too (`parseAuthoredFlows`). Never throws.
 */
export function readScenarioFile(text: string): ScenarioFile {
  return readFlows(text, undefined);
}

function readFlows(text: string, contract: Contract | undefined): ScenarioFile {
  const problems: string[] = [];
  const fatal: string[] = [];
  let raw: unknown;
  try {
    raw = text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
  } catch (error) {
    const line = `the scenario file does not parse: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`;
    return { flows: [], problems: [line], fatal: [line] };
  }
  if (!isPlainMap(raw) || !Array.isArray(raw.scenarios)) return { flows: [], problems: ["the scenario file needs a scenarios array"], fatal: ["the scenario file needs a scenarios array"] };

  const flows: AuthoredFlow[] = [];
  const scenarioIds = new Set<string>();
  raw.scenarios.forEach((entry: unknown, position: number) => {
    if (!isPlainMap(entry) || typeof entry.name !== "string" || !entry.name.trim()) {
      problems.push(`scenario ${position + 1}: every scenario needs a nonempty name`);
      fatal.push(`scenario ${position + 1}: every scenario needs a nonempty name`);
      return;
    }
    const name = entry.name;
    let usable = true;
    const before = problems.length;
    const bad = (line: string): void => {
      problems.push(line);
      usable = false;
    };
    for (const key of Object.keys(entry)) if (!SCENARIO_KEYS.has(key)) problems.push(`scenario ${name}: unknown key ${key}`);
    if (entry.id !== undefined) {
      if (typeof entry.id !== "string" || !entry.id.trim()) bad(`scenario ${name}: id must be a nonempty string`);
      else if (scenarioIds.has(entry.id)) bad(`scenario ${name}: duplicate scenario id ${entry.id}`);
      else scenarioIds.add(entry.id);
    }
    if (entry.auth !== undefined && typeof entry.auth !== "boolean") bad(`scenario ${name}: auth must be true or false`);
    if (entry.ignore !== undefined && !(Array.isArray(entry.ignore) && entry.ignore.every((item) => typeof item === "string"))) bad(`scenario ${name}: ignore must be a list of field names`);
    if (!Array.isArray(entry.steps)) {
      problems.push(`scenario ${name}: needs a steps array`);
      fatal.push(`scenario ${name}: needs a steps array`);
      return;
    }

    const steps: AuthoredStep[] = [];
    const stepIds = new Set<string>();
    const captured = new Set<string>();
    entry.steps.forEach((rawStep: unknown, at: number) => {
      const label = stepLabel(name, isPlainMap(rawStep) ? rawStep : {}, at);
      const step = readStep(rawStep, label, problems);
      if (!step) {
        usable = false;
        return;
      }
      if (step.id !== undefined) {
        if (stepIds.has(step.id)) bad(`scenario ${name}: duplicate step id ${step.id}`);
        stepIds.add(step.id);
      }
      if (!contract) {
        steps.push(step);
        return;
      }
      const key = resolveOperation(contract, step.operation);
      const operation = key ? contract.operation(key) : undefined;
      if (!operation) {
        bad(`${label}: unknown operation ${step.operation}`);
        return;
      }
      for (const arg of placeArgs(operation, step.args ?? {}).undeclared) problems.push(`${label}: ${operation.key} declares no parameter named ${arg}`);
      for (const reference of captureReferences(step, operation)) {
        if (!captured.has(reference.capture)) problems.push(`${label}: unknown capture $${reference.capture} at ${reference.pointer} (no earlier step of this scenario captures it)`);
      }
      // An undeclared argument is not placed, so a capture named in it is checked here.
      for (const arg of placeArgs(operation, step.args ?? {}).undeclared) {
        scan(step.args?.[arg], [], (capture) => {
          if (!captured.has(capture)) problems.push(`${label}: unknown capture $${capture} in argument ${arg} (no earlier step of this scenario captures it)`);
        });
      }
      for (const capture of Object.keys(step.capture ?? {})) captured.add(capture);
      steps.push(step);
    });
    if (!usable) {
      fatal.push(...problems.slice(before));
      return;
    }
    flows.push({
      ...(typeof entry.id === "string" ? { id: entry.id } : {}),
      name,
      ...(typeof entry.description === "string" ? { description: entry.description } : {}),
      ...(typeof entry.auth === "boolean" ? { auth: entry.auth } : {}),
      ...(Array.isArray(entry.ignore) ? { ignore: entry.ignore as string[] } : {}),
      steps,
    });
  });
  return {
    flows,
    problems,
    fatal,
    ...(typeof raw.name === "string" ? { name: raw.name } : {}),
    ...(typeof raw.token === "string" ? { token: raw.token } : {}),
  };
}

/** Not public: shared with plan.ts. Least to most severe. */
export const WRITE_RANK: readonly CaseWrites[] = ["none", "creates", "mutates", "deletes"];

// writesOf lives in src/cases/derive.ts: cases and flows read one rule.
export { writesOf };

/**
 * An authored flow as a Flow of kind "authored": step order kept, captures as `bind` entries,
 * `expect.status` as a status expectation, `walkPages` as an iterate step. Throws when a step
 * names an operation the contract does not have; parseAuthoredFlows never returns such a flow.
 */
export function toFlow(authored: AuthoredFlow, contract: Contract): Flow {
  const captures = capturesOf(authored, contract);
  let writes: CaseWrites = "none";
  const steps = authored.steps.map((step, at): FlowStep => {
    const key = resolveOperation(contract, step.operation);
    const operation = key ? contract.operation(key) : undefined;
    if (!key || !operation) throw new Error(`authored flow ${authored.name}: step ${at + 1} names an operation the contract does not have: ${step.operation}`);
    const mine = writesOf(operation);
    if (WRITE_RANK.indexOf(mine) > WRITE_RANK.indexOf(writes)) writes = mine;

    const input: Partial<CaseInput> = {};
    const put = (where: "path" | "query" | "cookies", name: string, value: unknown): void => {
      input[where] = { ...input[where], [name]: value };
    };
    const header = (name: string, value: unknown): void => {
      input.headers = { ...input.headers, [name]: String(value) };
    };
    for (const arg of placeArgs(operation, step.args ?? {}).placed) {
      if (arg.in === "header") header(arg.name, arg.value);
      else put(arg.in === "cookie" ? "cookies" : arg.in, arg.name, arg.value);
    }
    for (const [name, value] of Object.entries(step.query ?? {})) put("query", name, value);
    for (const [name, value] of Object.entries(step.headers ?? {})) header(name, value);
    for (const [name, value] of Object.entries(step.cookies ?? {})) put("cookies", name, value);
    if (step.body !== undefined) input.body = step.body;

    const bind: FlowStep["bind"] = {};
    for (const reference of captureReferences(step, operation)) {
      // The latest earlier step that made the capture, as the old runner's bindings map did.
      const source = captures.filter((capture) => capture.name === reference.capture && capture.step < at).at(-1);
      if (source) bind[reference.pointer] = { step: source.step, value: source.value };
    }
    return {
      operationKey: key,
      gen: "required",
      mode: step.walkPages !== undefined ? "iterate" : "call",
      bind,
      ...(Object.keys(input).length ? { input } : {}),
      expect: step.expect?.status !== undefined ? [{ kind: "status", status: step.expect.status }] : [],
      ...(step.walkPages !== undefined ? { pages: step.walkPages } : {}),
      ...(step.auth === false || authored.auth === false ? { auth: false as const } : {}),
    };
  });
  return { id: authored.id ?? authored.name, kind: "authored", steps, writes, teardown: [] };
}
