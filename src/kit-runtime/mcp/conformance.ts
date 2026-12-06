/**
 * The fixtures the official MCP conformance suite calls (design-pr7 5.7), registered only with --conformance. They
 * exist so the suite can grade the protocol layer this server runs on; they never touch the API and are never listed
 * without the flag. Behavior follows the suite's scenario texts at the pinned commit.
 *
 * Neutral values only: server.ts maps them to the official package, so this file does not import it.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isPlainObject as isRecord } from "../core/shapes.js";
import type { ListedTool } from "./app.js";
import type { EraFeatures } from "./era.js";

export interface FixtureContext {
  era: EraFeatures;
  signal: AbortSignal;
  progressToken?: string | number;
  notify(method: string, params: Record<string, unknown>): Promise<void>;
  log(level: string, data: unknown): Promise<void>;
  /** 2025-era push requests. */
  elicit(params: Record<string, unknown>): Promise<unknown>;
  sample(params: Record<string, unknown>): Promise<unknown>;
  inputResponses?: Record<string, unknown>;
  requestState(): string | undefined;
  /** The capabilities of this request: the 2026-07-28 envelope's, else the ones declared at initialize. */
  clientCapabilities(): Record<string, unknown> | undefined;
  /** The log level the request's 2026-07-28 envelope asks for; undefined means the server must not log. */
  logLevel(): string | undefined;
}
export interface InputRequiredValue { inputRequests?: Record<string, unknown>; requestState?: string }
export type FixtureResult = { result: Record<string, unknown> } | { inputRequired: InputRequiredValue };
export interface Fixtures {
  tools: ListedTool[];
  /** Fixtures listed only to a 2026-07-28 request (input-required results, the stateless diagnostics). */
  modernTools: ListedTool[];
  /** undefined when `name` is not a fixture tool. */
  callTool(name: string, args: Record<string, unknown> | undefined, ctx: FixtureContext): Promise<FixtureResult> | undefined;
  handlers: Record<string, (params: Record<string, unknown>, ctx: FixtureContext) => Promise<FixtureResult>>;
  capabilities: Record<string, unknown>;
}

/** A 1x1 red PNG. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
/** A minimal WAV header with no samples. */
const WAV = "UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=";
const NO_ARGS = { type: "object", properties: {}, additionalProperties: false };

function text(value: string, isError = false): FixtureResult {
  return { result: { content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) } };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tool(name: string, description: string, inputSchema: Record<string, unknown> = NO_ARGS): ListedTool {
  return { name, description, inputSchema };
}

/**
 * The suite's JSON Schema 2020-12 fixture (SEP-1613, SEP-2106): tools/list must carry $schema, $defs with an $anchor,
 * allOf/anyOf, if/then/else and additionalProperties as written.
 */
const JSON_SCHEMA_2020_12 = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  $defs: { address: { $anchor: "addressDef", type: "object", properties: { street: { type: "string" }, city: { type: "string" } } } },
  properties: {
    name: { type: "string" },
    address: { $ref: "#/$defs/address" },
    contactMethod: { type: "string", enum: ["phone", "email"] },
    phone: { type: "string" },
    email: { type: "string" },
  },
  allOf: [{ anyOf: [{ required: ["phone"] }, { required: ["email"] }] }],
  if: { properties: { contactMethod: { const: "phone" } }, required: ["contactMethod"] },
  then: { required: ["phone"] },
  else: { required: ["email"] },
  additionalProperties: false,
};

const ELICIT_SCHEMA = {
  type: "object",
  properties: { username: { type: "string", description: "User's response" }, email: { type: "string", description: "User's email address" } },
  required: ["username", "email"],
};

const DEFAULTS_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", default: "John Doe" },
    age: { type: "integer", default: 30 },
    score: { type: "number", default: 95.5 },
    status: { type: "string", enum: ["active", "inactive", "pending"], default: "active" },
    verified: { type: "boolean", default: true },
  },
};

const ENUM_SCHEMA = {
  type: "object",
  properties: {
    untitledSingle: { type: "string", enum: ["option1", "option2", "option3"] },
    titledSingle: { type: "string", oneOf: [{ const: "value1", title: "First Option" }, { const: "value2", title: "Second Option" }, { const: "value3", title: "Third Option" }] },
    legacyEnum: { type: "string", enum: ["opt1", "opt2", "opt3"], enumNames: ["Option One", "Option Two", "Option Three"] },
    untitledMulti: { type: "array", items: { type: "string", enum: ["option1", "option2", "option3"] } },
    titledMulti: { type: "array", items: { anyOf: [{ const: "value1", title: "First Choice" }, { const: "value2", title: "Second Choice" }, { const: "value3", title: "Third Choice" }] } },
  },
};

const RESOURCES = [
  { uri: "test://static-text", name: "static-text", title: "Static Text Resource", description: "A static text resource for testing", mimeType: "text/plain" },
  { uri: "test://static-binary", name: "static-binary", title: "Static Binary Resource", description: "A static binary resource (image) for testing", mimeType: "image/png" },
  { uri: "test://watched-resource", name: "watched-resource", title: "Watched Resource", description: "A resource that can be subscribed to", mimeType: "text/plain" },
];

const PROMPTS = [
  { name: "test_simple_prompt", title: "Simple Test Prompt", description: "A simple prompt without arguments" },
  { name: "test_prompt_with_arguments", title: "Prompt With Arguments", description: "A prompt with required arguments", arguments: [{ name: "arg1", description: "First test argument", required: true }, { name: "arg2", description: "Second test argument", required: true }] },
  { name: "test_prompt_with_embedded_resource", title: "Prompt With Embedded Resource", description: "A prompt that includes an embedded resource", arguments: [{ name: "resourceUri", description: "URI of the resource to embed", required: true }] },
  { name: "test_prompt_with_image", title: "Prompt With Image", description: "A prompt that includes image content" },
];

/** Listed only to a 2026-07-28 request: it answers with an input-required result. */
const MRTR_PROMPT = { name: "test_input_required_result_prompt", description: "MRTR: prompt that requires elicitation input" };

/** Reads one elicitation answer, from the 2026-07-28 retry or from a 2025-era push request. */
async function elicitOnce(ctx: FixtureContext, key: string, params: Record<string, unknown>): Promise<{ answer?: unknown; ask?: FixtureResult }> {
  if (ctx.era.resultType) {
    const answer = ctx.inputResponses?.[key];
    if (answer !== undefined) return { answer };
    return { ask: { inputRequired: { inputRequests: { [key]: { method: "elicitation/create", params: { mode: "form", ...params } } } } } };
  }
  return { answer: await ctx.elicit({ mode: "form", ...params }) };
}

/** A protocol error the SDK serializes as is: `code` and `data` reach the client unchanged. */
function protocolError(code: number, message: string, data?: Record<string, unknown>): Error {
  return Object.assign(new Error(message), { code, ...(data ? { data } : {}) });
}

/**
 * Fixture request state, sealed with a key made at start: `<base64url payload>.<hex HMAC-SHA256>`. A state that does
 * not verify is refused (-32602), never read: the client holds the state between rounds and can change it.
 */
function stateSeal(): { seal(payload: Record<string, unknown>): string; open(raw: string | undefined): Record<string, unknown> | undefined } {
  const key = randomBytes(32);
  const mac = (data: string): Buffer => createHmac("sha256", key).update(data).digest();
  return {
    seal(payload) {
      const data = Buffer.from(JSON.stringify({ ...payload, nonce: randomUUID() })).toString("base64url");
      return `${data}.${mac(data).toString("hex")}`;
    },
    open(raw) {
      if (raw === undefined) return undefined;
      // Exact shape first: Node's hex and base64url decoders skip characters outside their alphabet.
      const shape = /^([A-Za-z0-9_-]+)\.([0-9a-f]{64})$/.exec(raw);
      if (!shape) throw protocolError(-32602, "requestState integrity check failed");
      const data = shape[1]!;
      const sent = Buffer.from(shape[2]!, "hex");
      const expected = mac(data);
      if (!timingSafeEqual(sent, expected)) throw protocolError(-32602, "requestState integrity check failed");
      try {
        const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as unknown;
        if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) return payload as Record<string, unknown>;
      } catch {
        /* falls through to the refusal */
      }
      throw protocolError(-32602, "requestState integrity check failed");
    },
  };
}

/** The accepted elicitation answer's string field, or undefined when the response is not an accepted form. */
function elicited(response: unknown, field: string): string | undefined {
  if (!isRecord(response) || response.action !== "accept" || !isRecord(response.content)) return undefined;
  const value = response.content[field];
  return typeof value === "string" ? value : undefined;
}

function sampledText(response: unknown): string | undefined {
  const content = isRecord(response) ? response.content : undefined;
  return isRecord(content) && typeof content.text === "string" ? content.text : undefined;
}

function rootsOf(response: unknown): unknown[] | undefined {
  return isRecord(response) && Array.isArray(response.roots) ? response.roots : undefined;
}

function form(message: string, properties: Record<string, unknown>): Record<string, unknown> {
  return { method: "elicitation/create", params: { mode: "form", message, requestedSchema: { type: "object", properties, required: Object.keys(properties) } } };
}

function sampling(prompt: string, maxTokens: number): Record<string, unknown> {
  return { method: "sampling/createMessage", params: { messages: [{ role: "user", content: { type: "text", text: prompt } }], maxTokens } };
}

const LIST_ROOTS = { method: "roots/list", params: {} };

export function conformanceFixtures(): Fixtures {
  const tools: ListedTool[] = [
    tool("test_simple_text", "Tests simple text content response"),
    tool("test_image_content", "Tests image content response"),
    tool("test_audio_content", "Tests audio content response"),
    tool("test_embedded_resource", "Tests embedded resource content response"),
    tool("test_multiple_content_types", "Tests response with multiple content types (text, image, resource)"),
    tool("test_tool_with_logging", "Tests tool that emits log messages during execution"),
    tool("test_tool_with_progress", "Tests tool that reports progress notifications"),
    tool("test_error_handling", "Tests error response handling"),
    tool("test_sampling", "Tests server-initiated sampling", { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] }),
    tool("test_elicitation", "Tests server-initiated elicitation", { type: "object", properties: { message: { type: "string" } }, required: ["message"] }),
    tool("test_elicitation_sep1034_defaults", "Tests elicitation with default values (SEP-1034)"),
    tool("test_elicitation_sep1330_enums", "Tests elicitation with enum schema improvements (SEP-1330)"),
    tool("json_schema_2020_12_tool", "Tool with JSON Schema 2020-12 features", JSON_SCHEMA_2020_12),
  ];
  const modernTools: ListedTool[] = [
    tool("test_missing_capability", "Test tool requiring sampling"),
    tool("test_input_required_result_elicitation", "MRTR: returns InputRequiredResult with elicitation request"),
    tool("test_input_required_result_sampling", "MRTR: returns InputRequiredResult with sampling request"),
    tool("test_input_required_result_list_roots", "MRTR: returns InputRequiredResult with roots/list request"),
    tool("test_input_required_result_request_state", "MRTR: returns InputRequiredResult with requestState"),
    tool("test_input_required_result_multiple_inputs", "MRTR: returns InputRequiredResult with multiple input requests"),
    tool("test_input_required_result_multi_round", "MRTR: multi-round InputRequiredResult workflow"),
    tool("test_input_required_result_tampered_state", "MRTR: HMAC-signed requestState integrity test"),
    tool("test_input_required_result_capabilities", "MRTR: respects client capabilities in inputRequests"),
    tool("test_streaming_elicitation", "Diagnostic tool validating response progress streams"),
    tool("test_logging_tool", "Diagnostic logging validator tool"),
  ];
  const state = stateSeal();
  const ask = (inputRequests: Record<string, unknown>, payload?: Record<string, unknown>): FixtureResult => ({
    inputRequired: { inputRequests, ...(payload ? { requestState: state.seal(payload) } : {}) },
  });
  const confirm = { confirm: form("Please confirm", { ok: { type: "boolean" } }) };
  const confirmed = (response: unknown): boolean => isRecord(response) && response.action === "accept" && isRecord(response.content) && response.content.ok === true;
  const calls: Record<string, (args: Record<string, unknown>, ctx: FixtureContext) => Promise<FixtureResult>> = {
    test_simple_text: async () => text("This is a simple text response for testing."),
    json_schema_2020_12_tool: async () => text("JSON Schema 2020-12 tool called."),
    test_image_content: async () => ({ result: { content: [{ type: "image", data: PNG, mimeType: "image/png" }] } }),
    test_audio_content: async () => ({ result: { content: [{ type: "audio", data: WAV, mimeType: "audio/wav" }] } }),
    test_embedded_resource: async () => ({ result: { content: [{ type: "resource", resource: { uri: "test://embedded-resource", mimeType: "text/plain", text: "This is an embedded resource content." } }] } }),
    test_multiple_content_types: async () => ({
      result: {
        content: [
          { type: "text", text: "Multiple content types test:" },
          { type: "image", data: PNG, mimeType: "image/png" },
          { type: "resource", resource: { uri: "test://mixed-content-resource", mimeType: "application/json", text: JSON.stringify({ test: "data", value: 123 }) } },
        ],
      },
    }),
    test_tool_with_logging: async (_args, ctx) => {
      for (const [index, message] of ["Tool execution started", "Tool processing data", "Tool execution completed"].entries()) {
        if (index) await sleep(50);
        await ctx.notify("notifications/message", { level: "info", data: message }).catch(() => undefined);
      }
      return text("Tool with logging executed successfully");
    },
    test_tool_with_progress: async (_args, ctx) => {
      for (const [index, progress] of [0, 50, 100].entries()) {
        if (index) await sleep(50);
        if (ctx.progressToken !== undefined) await ctx.notify("notifications/progress", { progressToken: ctx.progressToken, progress, total: 100, message: `Completed step ${progress} of 100` }).catch(() => undefined);
      }
      return text(String(ctx.progressToken ?? 0));
    },
    test_error_handling: async () => text("This tool intentionally returns an error for testing", true),
    test_sampling: async (args, ctx) => {
      const params = { messages: [{ role: "user", content: { type: "text", text: String(args.prompt ?? "") } }], maxTokens: 100 };
      let answer: unknown;
      if (ctx.era.resultType) {
        answer = ctx.inputResponses?.sampling;
        if (answer === undefined) return { inputRequired: { inputRequests: { sampling: { method: "sampling/createMessage", params } } } };
      } else answer = await ctx.sample(params);
      const content = (answer as { content?: { text?: string } } | undefined)?.content;
      return text(`LLM response: ${content?.text ?? JSON.stringify(content ?? null)}`);
    },
    test_elicitation: async (args, ctx) => {
      const step = await elicitOnce(ctx, "elicitation", { message: String(args.message ?? ""), requestedSchema: ELICIT_SCHEMA });
      if (step.ask) return step.ask;
      const answer = step.answer as { action?: string; content?: unknown };
      return text(`User response: action=${answer?.action}, content=${JSON.stringify(answer?.content ?? {})}`);
    },
    test_elicitation_sep1034_defaults: async (_args, ctx) => {
      const step = await elicitOnce(ctx, "elicitation", { message: "Test client default value handling - please accept with defaults", requestedSchema: DEFAULTS_SCHEMA });
      if (step.ask) return step.ask;
      const answer = step.answer as { action?: string; content?: unknown };
      return text(`Elicitation completed: action=${answer?.action}, content=${JSON.stringify(answer?.content ?? {})}`);
    },
    test_elicitation_sep1330_enums: async (_args, ctx) => {
      const step = await elicitOnce(ctx, "elicitation", { message: "Test enum schema improvements - please select options", requestedSchema: ENUM_SCHEMA });
      if (step.ask) return step.ask;
      const answer = step.answer as { action?: string; content?: unknown };
      return text(`Elicitation completed: action=${answer?.action}, content=${JSON.stringify(answer?.content ?? {})}`);
    },
  };
  const modernCalls: Record<string, (args: Record<string, unknown>, ctx: FixtureContext) => Promise<FixtureResult>> = {
    test_missing_capability: async (_args, ctx) => {
      if (!isRecord(ctx.clientCapabilities()?.sampling)) {
        throw protocolError(-32021, "This tool needs the client's sampling capability, which the request does not declare", { requiredCapabilities: { sampling: {} } });
      }
      return text("Success");
    },
    test_input_required_result_elicitation: async (_args, ctx) => {
      const name = elicited(ctx.inputResponses?.user_name, "name");
      if (name === undefined) return ask({ user_name: form("What is your name?", { name: { type: "string" } }) });
      return text(`Hello, ${name}!`);
    },
    test_input_required_result_sampling: async (_args, ctx) => {
      const answer = sampledText(ctx.inputResponses?.sample_request);
      if (answer === undefined) return ask({ sample_request: sampling("What is the capital of France?", 100) });
      return text(`Sampling result: ${answer}`);
    },
    test_input_required_result_list_roots: async (_args, ctx) => {
      const roots = rootsOf(ctx.inputResponses?.roots_request);
      if (roots === undefined) return ask({ roots_request: LIST_ROOTS });
      return text(`Found ${roots.length} root(s)`);
    },
    test_input_required_result_request_state: async (_args, ctx) => {
      const held = state.open(ctx.requestState());
      if (held?.kind === "request-state" && confirmed(ctx.inputResponses?.confirm)) return text("state-ok: requestState validated");
      return ask(confirm, { kind: "request-state" });
    },
    test_input_required_result_multiple_inputs: async (_args, ctx) => {
      const held = state.open(ctx.requestState());
      const name = elicited(ctx.inputResponses?.user_name, "name");
      const greeting = sampledText(ctx.inputResponses?.greeting);
      const roots = rootsOf(ctx.inputResponses?.client_roots);
      if (held?.kind === "multiple-inputs" && name !== undefined && greeting !== undefined && roots !== undefined) {
        return text(`Name: ${name}; Greeting: ${greeting}; Roots: ${roots.length}`);
      }
      return ask(
        { user_name: form("What is your name?", { name: { type: "string" } }), greeting: sampling("Generate a greeting", 50), client_roots: LIST_ROOTS },
        { kind: "multiple-inputs" },
      );
    },
    test_input_required_result_multi_round: async (_args, ctx) => {
      const held = state.open(ctx.requestState());
      const step1 = () => ask({ step1: form("Step 1: What is your name?", { name: { type: "string" } }) }, { round: 1 });
      if (held?.round === 1) {
        const name = elicited(ctx.inputResponses?.step1, "name");
        if (name === undefined) return step1();
        return ask({ step2: form("Step 2: What is your favorite color?", { color: { type: "string" } }) }, { round: 2, name });
      }
      if (held?.round === 2 && typeof held.name === "string") {
        const color = elicited(ctx.inputResponses?.step2, "color");
        if (color !== undefined) return text(`Multi-round complete for ${held.name} who likes ${color}`);
      }
      return step1();
    },
    test_input_required_result_tampered_state: async (_args, ctx) => {
      const held = state.open(ctx.requestState());
      if (held?.kind === "tamper-test" && ctx.inputResponses?.confirm !== undefined) return text("integrity-ok: state verified");
      return ask(confirm, { kind: "tamper-test" });
    },
    test_input_required_result_capabilities: async (_args, ctx) => {
      state.open(ctx.requestState());
      const received = Object.keys(ctx.inputResponses ?? {});
      if (received.length > 0) return text(`capabilities-ok: received ${received.join(",")}`);
      const declared = ctx.clientCapabilities() ?? {};
      const requests: Record<string, unknown> = {
        ...(isRecord(declared.elicitation) ? { elicit_input: form("Elicitation input", { value: { type: "string" } }) } : {}),
        ...(isRecord(declared.sampling) ? { sample_input: sampling("Sample request", 50) } : {}),
      };
      if (Object.keys(requests).length === 0) return text("No supported capabilities declared");
      return ask(requests, { kind: "capabilities-test" });
    },
    test_streaming_elicitation: async (_args, ctx) => {
      if (ctx.progressToken !== undefined) await ctx.notify("notifications/progress", { progressToken: ctx.progressToken, progress: 50, total: 100 }).catch(() => undefined);
      return text("Streaming complete");
    },
    test_logging_tool: async (_args, ctx) => {
      if (ctx.logLevel() !== undefined) await ctx.log("info", "Diagnostic trace logging activated").catch(() => undefined);
      return text("Logging evaluated");
    },
  };
  const read = (uri: string): Record<string, unknown> | undefined => {
    if (uri === "test://static-text") return { uri, mimeType: "text/plain", text: "This is the content of the static text resource." };
    if (uri === "test://static-binary") return { uri, mimeType: "image/png", blob: PNG };
    if (uri === "test://watched-resource") return { uri, mimeType: "text/plain", text: "Watched resource content" };
    const template = /^test:\/\/template\/([^/]+)\/data$/.exec(uri);
    if (template) return { uri, mimeType: "application/json", text: JSON.stringify({ id: template[1], templateTest: true, data: `Data for ID: ${template[1]}` }) };
    return undefined;
  };
  const handlers: Fixtures["handlers"] = {
    "resources/list": async () => ({ result: { resources: RESOURCES } }),
    "resources/templates/list": async () => ({ result: { resourceTemplates: [{ uriTemplate: "test://template/{id}/data", name: "template", title: "Resource Template", description: "A resource template with parameter substitution", mimeType: "application/json" }] } }),
    "resources/read": async (params) => {
      const uri = String(params.uri ?? "");
      const found = read(uri);
      if (!found) throw Object.assign(new Error(`Resource not found: ${uri}`), { code: -32602, data: { uri } });
      return { result: { contents: [found] } };
    },
    "resources/subscribe": async () => ({ result: {} }),
    "resources/unsubscribe": async () => ({ result: {} }),
    "prompts/list": async (_params, ctx) => ({ result: { prompts: ctx.era.resultType ? [...PROMPTS, MRTR_PROMPT] : PROMPTS } }),
    "prompts/get": async (params, ctx) => {
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, string>;
      switch (name) {
        case MRTR_PROMPT.name: {
          const context = elicited(ctx.inputResponses?.user_context, "context");
          if (context === undefined) return ask({ user_context: form("What context should the prompt use?", { context: { type: "string" } }) });
          return { result: { messages: [{ role: "user", content: { type: "text", text: `Prompt with context: ${context}` } }] } };
        }
        case "test_simple_prompt":
          return { result: { messages: [{ role: "user", content: { type: "text", text: "This is a simple prompt for testing." } }] } };
        case "test_prompt_with_arguments":
          return { result: { messages: [{ role: "user", content: { type: "text", text: `Prompt with arguments: arg1='${args.arg1 ?? ""}', arg2='${args.arg2 ?? ""}'` } }] } };
        case "test_prompt_with_embedded_resource":
          return { result: { messages: [{ role: "user", content: { type: "resource", resource: { uri: args.resourceUri ?? "test://example-resource", mimeType: "text/plain", text: "Embedded resource content for testing." } } }, { role: "user", content: { type: "text", text: "Please process the embedded resource above." } }] } };
        case "test_prompt_with_image":
          return { result: { messages: [{ role: "user", content: { type: "image", data: PNG, mimeType: "image/png" } }, { role: "user", content: { type: "text", text: "Please analyze the image above." } }] } };
        default:
          throw Object.assign(new Error(`Unknown prompt: ${name}`), { code: -32602 });
      }
    },
    "completion/complete": async () => ({ result: { completion: { values: [], total: 0, hasMore: false } } }),
    "logging/setLevel": async () => ({ result: {} }),
  };
  return {
    tools,
    modernTools,
    callTool(name, args, ctx) {
      const call = calls[name] ?? modernCalls[name];
      return call ? call(args ?? {}, ctx) : undefined;
    },
    handlers,
    capabilities: { resources: { subscribe: true, listChanged: false }, prompts: { listChanged: false }, logging: {}, completions: {} },
  };
}
