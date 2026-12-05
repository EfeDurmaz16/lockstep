/**
 * The docs a kit ships to the API's own users and their agents: README.md, the
 * per-resource reference, api.md, llms.txt, llms-full.txt, AGENTS.md and skills.
 * Maintainer mechanics (regenerate, publish, check) live in MAINTAINING.md, so
 * the README reads like the API's SDK, not like the generator's build log.
 *
 * Every fenced example in README.md is executed by check claim 4 against the
 * reference server, or carries an `unrunnable` label the claim counts. Values come
 * from example-synth.ts through doc-calls.ts, ids from the reference store.
 */
import type { TsBinding } from "./emit/ts/calls.js";
import type { ApiIR, Operation, Param, Resource, Schema } from "./ir.js";
import { IDEMPOTENCY_HEADER, operationAnswersNothing, SAFE_METHODS } from "./ir.js";
import { jsIdent, pyIdent } from "./ident.js";
import { asObject, declaredArg, resolveSchema, scalarKind } from "./schema.js";
import { itemSchema, notFoundStatus, referenceExample, seedRecord, bodySurvivesEncoding } from "./legacy-emit/reference-values.js";
import { kitValidationTables } from "./kit-validate.js";
import { omissionLine } from "./adapter.js";
import { fidelityReadme } from "./fidelity.js";
import { IR_FORMAT, irSha256Of } from "./release-artifacts.js";
import { docsAuthScheme } from "./legacy-emit/shared.js";
import { isAuthFallbackView } from "./legacy-emit/adapter.js";
import { legacyOrigin } from "./graph/legacy.js";
import { rawBodyMedia } from "./graph/resolve.js";
import { buildDocCall, cliLine, seededPathValue, synthOptionsFor, type DocCall, type DocCallNames } from "./doc-calls.js";
import { containsFile, synthesizeParam, type ExampleHints, type Scalar } from "./example-synth.js";
import { renderLlmsTxt, renderSkillFrontmatter, skillName, type LlmsLink } from "./llms-txt.js";
import type { SurfaceOperationPlan, SurfacePlan } from "./legacy-emit/plan.js";

export type KitMcpMode = "code" | "classic";

export interface KitDocsNames {
  readonly npm: string;
  readonly npmBin: string;
  readonly pythonDistribution: string;
  readonly pythonImport: string;
}

/**
 * Which registries the project declared it publishes to (`publish.npm.name`,
 * `publish.pypi.distribution` in lockstep.yaml). A name derived from the spec
 * title is not a registry name: it may already belong to someone else, so the
 * docs only say `npm install <name>` when the project owns that name.
 */
export interface KitRegistries {
  readonly npm: boolean;
  readonly pypi: boolean;
}

/** The kit's brand strings in its docs: the product, the env prefix and the one credential and base URL names. */
export interface KitBrand {
  /** The product name: the spec title without trailing "API", "REST API", "Documentation". */
  readonly product: string;
  /** `HARBOR` for `Harbor`, `ELEVENLABS` for `ElevenLabs API Documentation`. */
  readonly envPrefix: string;
  readonly apiKeyEnv: string;
  readonly baseUrlEnv: string;
}

export interface KitDocsInput {
  readonly api: ApiIR;
  /** The kit identity's brand strings (src/client/identity.ts), the names every surface reads. */
  readonly brand: KitBrand;
  readonly plan: SurfacePlan;
  readonly names: KitDocsNames;
  /** Absent means nothing is declared: every install line points at this folder. */
  readonly registries?: KitRegistries;
  readonly className: string;
  readonly asyncClassName: string;
  readonly version: string;
  readonly pythonFloor: string;
  readonly nodeFloor: string;
  readonly mode: KitMcpMode;
  readonly mcpCap: number;
  readonly hints?: ExampleHints;
  /** Reference page per namespace; filled by renderKitDocs so every link agrees. */
  readonly pages?: ReadonlyMap<string, string>;
  /** The single code-mode skill folder when the API is too large for one skill per namespace. */
  readonly codeModeSkill?: string;
  /** `naming.errors` from lockstep.yaml: generated class name -> customer name. */
  readonly errorNames?: Readonly<Record<string, string>>;
  /** TypeScript surface map lines for AGENTS.md, one per namespace. */
  readonly agentSurface: readonly string[];
  /** Whether an op has a generated auto-pager. */
  readonly isPageable: (op: Operation) => boolean;
  readonly pagerName: { readonly js: string; readonly py: string; readonly jsDeprecated: string };
  readonly changelog: string;
  readonly migration?: string;
  /** How the kit CLI (#93) takes an operation's arguments: positional path ids and flag names. */
  readonly cliShape?: (plan: SurfaceOperationPlan) => { positional: readonly string[]; flags: Readonly<Record<string, string>> } | undefined;
  /** The native TypeScript method an operation's examples call (design-pr6): its binding. */
  readonly tsShape?: (plan: SurfaceOperationPlan) => TsBinding | undefined;
  /** The native Python method's accessor chain from the client, the method name last (design-pr6). */
  readonly pyPath?: (plan: SurfaceOperationPlan) => readonly string[] | undefined;
  /** The variables the kit CLI reads. They follow its command name, not the API title. */
  readonly cliEnv?: { readonly apiKey: string; readonly baseUrl: string };
}

/** One README or reference example with its predicted reference-server output. */
export interface DocExample {
  readonly resource: Resource;
  readonly op: Operation;
  readonly plan: SurfaceOperationPlan;
  readonly call: DocCall;
  readonly expected?: unknown;
  readonly runnable: boolean;
}

const MAX_REFERENCE_ENUM = 6;
const SOURCE_NAME = (api: ApiIR): "openapi.yaml" | "schema.graphql" => (api.source.openapi === "graphql" ? "schema.graphql" : "openapi.yaml");

/** Operations this package generates. The spec may declare more; the README lists the rest under "Not in this package". */
function modeledCount(api: ApiIR): number {
  return api.resources.reduce((total, resource) => total + resource.operations.length, 0);
}

function authKind(api: ApiIR): string {
  return docsAuthScheme(api).kind;
}

function hasAuth(api: ApiIR): boolean {
  return authKind(api) !== "none";
}

/**
 * The spec declares no scheme, but the kit carries the auth fallback (DECISIONS.md 2026-11-22, decision 3):
 * every surface sends the one credential only when it is set. The docs still say the API declares no
 * authentication, as they did before the fallback, and name the credential as optional.
 */
function fallbackAuthOnly(api: ApiIR): boolean {
  return hasAuth(api) && isAuthFallbackView(api);
}

function fallbackCredentialSentence(api: ApiIR, env: string): string {
  return `If your deployment needs a key anyway, set \`${env}\`. The SDKs, the CLI and the MCP server send it only when it is set. ${authSentence(api)}`;
}

function namesOf(input: KitDocsInput, plan: SurfaceOperationPlan): DocCallNames {
  const binding = input.tsShape?.(plan);
  const pyPath = input.pyPath?.(plan);
  return {
    ts: { ...plan.semantic.ts, ...(binding ? { binding } : {}) },
    py: { ...plan.semantic.py, ...(pyPath ? { chain: pyPath } : {}) },
    cli: { ...plan.cli, ...(input.cliShape?.(plan) ?? {}) },
  };
}

/** The accessor an operation's resource is reached by from `client`, in the native SDKs when they nest it. */
function accessorsOf(input: KitDocsInput, plan: SurfaceOperationPlan): { ts: string; py: string } {
  const tsPath = input.tsShape?.(plan)?.path;
  const pyPath = input.pyPath?.(plan);
  return {
    ts: tsPath && tsPath.length > 1 ? ["client", ...tsPath.slice(0, -1)].join(".") : `client.${jsIdent(plan.semantic.ts.resource)}`,
    py: pyPath && pyPath.length > 1 ? ["client", ...pyPath.slice(0, -1)].join(".") : `client.${plan.semantic.py.resource}`,
  };
}

/** The variable the kit CLI reads its key from. */
function cliKeyEnv(input: KitDocsInput, brand: KitBrand): string {
  return input.cliEnv?.apiKey ?? brand.apiKeyEnv;
}

function planFor(input: KitDocsInput, resource: Resource, op: Operation): SurfaceOperationPlan | undefined {
  return input.plan.operations.find((row) =>
    row.sourceResource === resource.name && row.operationId === op.id && row.method === op.method.toUpperCase() && row.path === op.path,
  );
}

function errorName(input: KitDocsInput, base: string): string {
  return input.errorNames?.[base] ?? base;
}

/** The class a status maps to in both SDKs. Mirrors `errorFromStatus`; check claim 4 runs the 404 row. */
export const STATUS_ERRORS: ReadonlyArray<{ status: string; name: string; when: string }> = [
  { status: "400", name: "BadRequestError", when: "The request was malformed. `err.param` names the field when the API says." },
  { status: "401", name: "AuthenticationError", when: "The API key is missing or wrong." },
  { status: "403", name: "ForbiddenError", when: "The key is valid but not allowed to do this." },
  { status: "404", name: "NotFoundError", when: "The resource does not exist." },
  { status: "409", name: "ConflictError", when: "The request conflicts with the current state. Retried when safe." },
  { status: "422", name: "UnprocessableEntityError", when: "A field failed validation. `err.param` names it." },
  { status: "429", name: "RateLimitError", when: "Too many requests. `retryAfter` holds the wait when the API sends one." },
  { status: "5xx", name: "InternalServerError", when: "The API failed. Retried when safe." },
  { status: "none", name: "ApiConnectionError", when: "The network failed before a response arrived." },
  { status: "none", name: "TimeoutError", when: "The request ran past its timeout." },
];

export function errorClassForStatus(status: number): string {
  if (status === 401) return "AuthenticationError";
  if (status === 403) return "ForbiddenError";
  if (status === 429) return "RateLimitError";
  if (status === 400) return "BadRequestError";
  if (status === 422) return "UnprocessableEntityError";
  if (status === 404) return "NotFoundError";
  if (status === 409) return "ConflictError";
  if (status >= 500) return "InternalServerError";
  return "ApiError";
}

function itemFields(api: ApiIR, op: Operation): string[] {
  const item = itemSchema(op.success, api.schemas, op.pagination?.itemsPath) ?? op.success;
  return Object.keys(asObject(item, api.schemas)?.properties ?? {});
}

/**
 * Required query values the reference server answers predictably. A key that names
 * an item field filters the served rows, so it takes the first seeded record's value.
 * Returns undefined when a required value cannot be predicted.
 */
function predictableQuery(api: ApiIR, resource: Resource, op: Operation): Record<string, Scalar> | undefined {
  const fields = itemFields(api, op);
  const seeded = seedRecord(resource, 1, api.schemas);
  const synth = synthOptionsFor(api, resource);
  const out: Record<string, Scalar> = {};
  for (const param of op.queryParams) {
    if (!param.required) continue;
    if (fields.includes(param.name)) {
      const value = seeded[param.name];
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return undefined;
      out[param.name] = value;
      continue;
    }
    const declared = declaredArg(param);
    if (declared === undefined && typeof (param.schema as { format?: unknown }).format === "string") return undefined;
    const value = declared ?? synthesizeParam(param, synth);
    // A list filter has no single predicted page on the reference server.
    if (Array.isArray(value)) return undefined;
    out[param.name] = value as Scalar;
  }
  return out;
}

function headersPredictable(op: Operation, keySupplied: boolean): boolean {
  return [...op.headerParams, ...op.cookieParams].every((param) =>
    !param.required || (keySupplied && param.name.toLowerCase() === IDEMPOTENCY_HEADER) || declaredArg(param) !== undefined,
  );
}

export function docExample(
  input: KitDocsInput,
  resource: Resource,
  op: Operation,
  options: { idempotencyKey?: { ts: string; py: string }; tsOptions?: string; pyExtra?: string[]; pathValue?: (param: Param) => Scalar } = {},
): DocExample | undefined {
  const plan = planFor(input, resource, op);
  if (!plan) return undefined;
  const brand = input.brand;
  const query = predictableQuery(input.api, resource, op);
  const tsCall = buildDocCall(input.api, resource, op, namesOf(input, plan), {
    hints: input.hints,
    apiKeyEnv: brand.apiKeyEnv,
    ...(query ? { query } : {}),
    ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey.ts } : {}),
    ...(options.tsOptions ? { tsOptions: options.tsOptions } : {}),
    ...(options.pyExtra ? { pyExtra: options.pyExtra } : {}),
    ...(options.pathValue ? { pathValue: options.pathValue } : {}),
  });
  const call = options.idempotencyKey
    ? {
        ...tsCall,
        py: buildDocCall(input.api, resource, op, namesOf(input, plan), {
          hints: input.hints,
          ...(query ? { query } : {}),
          idempotencyKey: options.idempotencyKey.py,
          ...(options.pyExtra ? { pyExtra: options.pyExtra } : {}),
          ...(options.pathValue ? { pathValue: options.pathValue } : {}),
        }).py,
      }
    : tsCall;
  const body = call.args.body;
  const bodyRecord = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
  const filter = query && Object.keys(query).length ? query : undefined;
  // The reference server answers reads from its seeded store and creates by
  // shaping the sent body, so those are the calls whose output can be printed.
  // A create whose body is not an object has nothing to shape, and a success that
  // answers nothing (operationAnswersNothing) prints nothing: the typed clients return nothing.
  const predictable = !op.stream && !operationAnswersNothing(op) && (op.kind === "get" || op.kind === "list" || (op.kind === "create" && (!op.body || bodyRecord !== undefined)));
  const expected = !predictable
    ? undefined
    : op.kind === "create"
      ? referenceExample(input.api, resource, op, filter, bodyRecord ?? {})
      : referenceExample(input.api, resource, op, filter);
  // The reference server answers the seeded row and the predicted filter. A path or
  // query value moved to fit the spec (an enum, a pattern) asks for something else.
  const seededPath = call.args.path.every(({ name, value }) => {
    const param = op.pathParams.find((item) => item.name === name);
    return !param || options.pathValue !== undefined || value === seededPathValue(input.api, resource, param);
  });
  const predictedQuery = !query || Object.entries(query).every(([name, value]) => call.args.query[name] === value);
  const runnable =
    expected !== undefined &&
    query !== undefined &&
    seededPath &&
    predictedQuery &&
    headersPredictable(op, Boolean(options.idempotencyKey)) &&
    !containsFile(body) &&
    (!bodyRecord || bodySurvivesEncoding(op, bodyRecord));
  return { resource, op, plan, call: call as DocCall, ...(expected !== undefined ? { expected } : {}), runnable };
}

function allOps(api: ApiIR): Array<{ resource: Resource; op: Operation }> {
  return api.resources.flatMap((resource) => resource.operations.map((op) => ({ resource, op })));
}

function safeRead(op: Operation): boolean {
  return !op.stream && op.method !== "delete" && !op.destructive;
}

/** The write a reader came to make: a create on the busiest resource, top-level first.
 *  With `fallback`, an unrunnable create comes back when none runs, so a README with
 *  no runnable call still shows one labeled example instead of none. */
export function primaryWrite(input: KitDocsInput, fallback = false): DocExample | undefined {
  const sizes = new Map(input.api.resources.map((resource) => [resource.name, resource.operations.length]));
  const candidates = allOps(input.api)
    .filter(({ op }) => op.kind === "create" && !op.stream && !op.graphql && op.method !== "delete")
    .sort((left, right) =>
      Number(left.op.pathParams.length > 0) - Number(right.op.pathParams.length > 0)
      || (sizes.get(right.resource.name) ?? 0) - (sizes.get(left.resource.name) ?? 0),
    );
  let first: DocExample | undefined;
  for (const { resource, op } of candidates) {
    const example = docExample(input, resource, op);
    first ??= example;
    if (example?.runnable) return example;
  }
  return fallback ? first : undefined;
}

/** A read that runs: a get by id, else a top-level list, else any get. */
export function primaryRead(input: KitDocsInput, prefer?: Resource): DocExample | undefined {
  const tiers: Array<(op: Operation) => boolean> = [
    (op) => op.kind === "get" && op.pathParams.length > 0,
    (op) => op.kind === "list" && op.pathParams.length === 0,
    (op) => op.kind === "get",
    (op) => op.kind === "list",
  ];
  const ordered = prefer ? [...input.api.resources].sort((a, b) => Number(b === prefer) - Number(a === prefer)) : input.api.resources;
  let fallback: DocExample | undefined;
  for (const tier of tiers) {
    for (const resource of ordered) {
      for (const op of resource.operations) {
        if (!safeRead(op) || !tier(op)) continue;
        const example = docExample(input, resource, op);
        if (!example) continue;
        fallback ??= example;
        if (example.runnable) return example;
      }
    }
  }
  return fallback;
}

function varName(resource: Resource, op: Operation, lang: "js" | "py"): string {
  const base = op.kind === "list" ? (resource.name || "rows") : (resource.singular || "result");
  const ident = lang === "js"
    ? jsIdent(base.replace(/[-_\s]+([a-zA-Z0-9])/g, (_, char: string) => char.toUpperCase()))
    : pyIdent(base.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[-\s]+/g, "_").toLowerCase());
  return ["client", "json", "os", "asyncio", "err", "ids", "patient"].includes(ident) || !ident ? "result" : ident;
}

function fence(lang: string, body: string, setup = false): string[] {
  return [...(setup ? ["<!-- setup -->"] : []), `\`\`\`${lang}`, body.replace(/\n+$/, ""), "```", ""];
}

function jsonFence(value: unknown): string[] {
  return fence("json", JSON.stringify(value, null, 2));
}

/** Lines a documented output may take. A longer one is projected to a few fields. */
export const OUTPUT_LINE_BUDGET = 40;
/** Characters a CLI example's one-line output may take. */
const CLI_OUTPUT_BUDGET = 600;
const PROJECTED_FIELDS = ["id", "name", "title", "email", "status", "state", "type", "object", "created_at", "createdAt", "created"];

/**
 * What a README example prints. Usually the whole response; when that runs past
 * OUTPUT_LINE_BUDGET (Vercel's project is thousands of lines), the example prints
 * `id` plus up to three salient required fields instead, so the README stays
 * readable and claim 4 still compares every printed value.
 */
interface OutputPlan {
  readonly ts: (variable: string) => string;
  readonly py: (variable: string) => string;
  readonly expected: unknown;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function outputPlan(input: KitDocsInput, example: DocExample): OutputPlan {
  const whole: OutputPlan = {
    ts: (variable) => `console.log(JSON.stringify(${variable}, null, 2));`,
    py: (variable) => `print(json.dumps(${variable}, indent=2, default=lambda model: model.to_dict()))`,
    expected: example.expected,
  };
  const expected = example.expected;
  if (!isPlainRecord(expected) || JSON.stringify(expected, null, 2).split("\n").length <= OUTPUT_LINE_BUDGET) return whole;
  // Only fields the response type declares as required, so `result.id` typechecks.
  const resolved = resolveSchema(example.op.success, input.api.schemas);
  if (resolved.kind !== "object") return whole;
  const scalar = (key: string) => {
    const value = expected[key];
    return value === null || ["string", "number", "boolean"].includes(typeof value);
  };
  const required = resolved.required.filter((key) => resolved.properties[key] && key in expected && scalar(key));
  const keys = [...PROJECTED_FIELDS.filter((key) => required.includes(key)), ...required.filter((key) => !PROJECTED_FIELDS.includes(key))].slice(0, 4);
  if (!keys.length) return whole;
  const tsKey = (key: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key));
  const tsRead = (variable: string, key: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${variable}.${key}` : `${variable}[${JSON.stringify(key)}]`);
  return {
    ts: (variable) => `console.log(JSON.stringify({ ${keys.map((key) => `${tsKey(key)}: ${tsRead(variable, key)}`).join(", ")} }, null, 2));`,
    py: (variable) => `print(json.dumps({${keys.map((key) => `${JSON.stringify(key)}: ${variable}[${JSON.stringify(key)}]`).join(", ")}}, indent=2))`,
    expected: Object.fromEntries(keys.map((key) => [key, expected[key]])),
  };
}

function unrunnable(lang: "ts" | "python" | "sh", body: string): string[] {
  return fence(lang, `${lang === "ts" ? "//" : "#"} unrunnable\n${body}`);
}

function tsClientConstruction(input: KitDocsInput, brand: KitBrand, extra: string[] = []): string {
  return [
    `const client = new ${input.className}({`,
    `  baseUrl: process.env.${brand.baseUrlEnv} ?? ${JSON.stringify(input.api.baseUrl)},`,
    ...(hasAuth(input.api) ? [`  apiKey: process.env.${brand.apiKeyEnv},`] : []),
    ...extra.map((line) => `  ${line}`),
    "});",
  ].join("\n");
}

function pyClientConstruction(input: KitDocsInput, brand: KitBrand, className = input.className, extra: string[] = [], indent = ""): string {
  const args = [
    `base_url=os.environ.get(${JSON.stringify(brand.baseUrlEnv)}) or ${JSON.stringify(input.api.baseUrl)}`,
    ...(hasAuth(input.api) ? [`api_key=os.environ.get(${JSON.stringify(brand.apiKeyEnv)})`] : []),
    ...extra,
  ];
  return [`${indent}client = ${className}(`, ...args.map((arg) => `${indent}    ${arg},`), `${indent})`].join("\n");
}

function tsSetup(input: KitDocsInput, brand: KitBrand): string {
  return [`import { ${input.className} } from ${JSON.stringify(input.names.npm)};`, "", tsClientConstruction(input, brand)].join("\n");
}

function pySetup(input: KitDocsInput, brand: KitBrand): string {
  return ["import json", "import os", "", `from ${input.names.pythonImport} import ${input.className}`, "", pyClientConstruction(input, brand)].join("\n");
}

function tsUploadImport(input: KitDocsInput, example: DocExample): string[] {
  return example.call.usesUpload ? [`import { Upload } from ${JSON.stringify(input.names.npm)};`] : [];
}

/** TS, Python, and one shared output fence for a call. */
function callFences(input: KitDocsInput, example: DocExample): string[] {
  const tsVar = varName(example.resource, example.op, "js");
  const pyVar = varName(example.resource, example.op, "py");
  const output = outputPlan(input, example);
  const paged = input.isPageable(example.op);
  const ts = [...tsUploadImport(input, example), paged ? `const ${tsVar} = (await ${example.call.ts}).body;` : `const ${tsVar} = await ${example.call.ts};`, output.ts(tsVar)].join("\n");
  const py = example.call.py ? [paged ? `${pyVar} = ${example.call.py}.first_page().body` : `${pyVar} = ${example.call.py}`, output.py(pyVar)].join("\n") : undefined;
  if (!example.runnable || example.expected === undefined) {
    return [...unrunnable("ts", ts), ...(py ? unrunnable("python", py) : [])];
  }
  return [...fence("ts", ts), ...(py ? fence("python", py) : []), "Output:", "", ...jsonFence(output.expected)];
}

function title(op: Operation, fallback: string): string {
  const raw = (op.summary ?? "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
  return raw || fallback;
}

/** The folder a reader installs from before a registry release. */
export function kitFolder(input: KitDocsInput): string {
  return `/path/to/${input.names.npm.split("/").at(-1) ?? input.names.npm}-kit`;
}

/** The install command for one language: the registry only when the project declared it. */
export function installCommand(input: KitDocsInput, lang: "ts" | "py"): string {
  if (lang === "ts") return input.registries?.npm ? `npm install ${input.names.npm}` : `npm install ${kitFolder(input)}`;
  return input.registries?.pypi ? `pip install ${input.names.pythonDistribution}` : `pip install ${kitFolder(input)}`;
}

/** Registries the project has not declared, so installs come from the folder. */
function unpublished(input: KitDocsInput): string[] {
  return [...(input.registries?.npm ? [] : ["npm"]), ...(input.registries?.pypi ? [] : ["PyPI"])];
}

function installSection(input: KitDocsInput): string[] {
  const pending = unpublished(input);
  return [
    "## Installation",
    "",
    ...(pending.length
      ? [`This package is not published to ${pending.join(" or ")} yet. Install it from this folder; \`${kitFolder(input)}\` below is where the folder sits on your machine.`, ""]
      : []),
    "TypeScript or JavaScript:",
    "",
    ...fence("bash", installCommand(input, "ts")),
    "Python:",
    "",
    ...fence("bash", installCommand(input, "py")),
    "### Requirements",
    "",
    `Node.js ${input.nodeFloor} or later, or Python ${input.pythonFloor} or later. The Python package installs a sync client, \`${input.className}\`, and an async one, \`${input.asyncClassName}\`.`,
    "",
  ];
}

function authSentence(api: ApiIR): string {
  const scheme = docsAuthScheme(api);
  if (scheme.kind === "bearer") return `It is sent as a bearer token in the \`Authorization\` header.`;
  if (scheme.kind === "basic") return `It is sent as the HTTP Basic username with an empty password.`;
  if (scheme.kind === "apiKey") return `It is sent in the \`${scheme.name ?? "X-API-Key"}\` ${scheme.in === "query" ? "query parameter" : scheme.in === "cookie" ? "cookie" : "header"}.`;
  return "";
}

function authSection(input: KitDocsInput, brand: KitBrand): string[] {
  if (!hasAuth(input.api) || fallbackAuthOnly(input.api)) {
    return [
      "## Configuration",
      "",
      `This API does not declare authentication. Requests go to \`${input.api.baseUrl}\`. Set \`${brand.baseUrlEnv}\` to send them somewhere else, such as a sandbox.`,
      "",
      ...(fallbackAuthOnly(input.api) ? [fallbackCredentialSentence(input.api, brand.apiKeyEnv), ""] : []),
    ];
  }
  return [
    "## Authentication",
    "",
    `Keep your ${brand.product} API key in the environment, never in code:`,
    "",
    ...fence("bash", `export ${brand.apiKeyEnv}="your-api-key"`),
    `The examples below read \`${brand.apiKeyEnv}\` and pass it to the client as \`apiKey\` (TypeScript) or \`api_key\` (Python). ${authSentence(input.api)}`,
    "",
    `Requests go to \`${input.api.baseUrl}\`. Set \`${brand.baseUrlEnv}\` to send them somewhere else, such as a sandbox.`,
    "",
  ];
}

function usageSection(input: KitDocsInput, brand: KitBrand, write: DocExample | undefined, read: DocExample | undefined): string[] {
  const lines = ["## Usage", "", "Create a client once and reuse it.", "", ...fence("ts", tsSetup(input, brand), true), ...fence("python", pySetup(input, brand), true)];
  for (const example of [write, read]) {
    if (!example) continue;
    const verb = example === write ? "Create" : example.op.kind === "list" ? "List" : "Fetch";
    lines.push(`### ${title(example.op, `${verb} ${example.resource.singular}`)}`, "", ...callFences(input, example));
  }
  const asyncExample = write ?? read;
  if (asyncExample?.runnable && asyncExample.call.py && asyncExample.expected !== undefined) {
    const pyVar = varName(asyncExample.resource, asyncExample.op, "py");
    const output = outputPlan(input, asyncExample);
    lines.push(
      "### Async",
      "",
      `\`${input.asyncClassName}\` has the same methods. Await each call.`,
      "",
      ...fence("python", [
        "import asyncio",
        "import json",
        "import os",
        "",
        `from ${input.names.pythonImport} import ${input.asyncClassName}`,
        "",
        "",
        "async def main() -> None:",
        `    async with ${input.asyncClassName}(`,
        `        base_url=os.environ.get(${JSON.stringify(brand.baseUrlEnv)}) or ${JSON.stringify(input.api.baseUrl)},`,
        ...(hasAuth(input.api) ? [`        api_key=os.environ.get(${JSON.stringify(brand.apiKeyEnv)}),`] : []),
        "    ) as client:",
        input.isPageable(asyncExample.op) ? `        ${pyVar} = (await ${asyncExample.call.py}).body` : `        ${pyVar} = await ${asyncExample.call.py}`,
        `        ${output.py(pyVar)}`,
        "",
        "",
        "asyncio.run(main())",
      ].join("\n")),
      "Output:",
      "",
      ...jsonFence(output.expected),
    );
  }
  return lines;
}

function itemHasRequiredId(api: ApiIR, op: Operation): boolean {
  const item = itemSchema(op.success, api.schemas, op.pagination?.itemsPath);
  const object = item ? asObject(item, api.schemas) : undefined;
  return Boolean(object?.required.includes("id") && object.properties.id);
}

function paginationSection(input: KitDocsInput): string[] {
  const namespaceCounts = new Map<string, number>();
  for (const { resource, op } of allOps(input.api)) {
    if (!input.isPageable(op)) continue;
    const plan = planFor(input, resource, op);
    if (plan) namespaceCounts.set(plan.semantic.ts.resource, (namespaceCounts.get(plan.semantic.ts.resource) ?? 0) + 1);
  }
  if (!namespaceCounts.size) return [];
  const lines = [
    "## Pagination",
    "",
    `List methods return one page. \`${input.pagerName.js}()\` walks every page and yields one row at a time, so memory stays flat however long the list is. Python's \`${input.pagerName.py}()\` is a plain iterator (an async iterator on \`${input.asyncClassName}\`).`,
    "",
  ];
  const candidate = allOps(input.api).find(({ resource, op }) => {
    const plan = planFor(input, resource, op);
    return input.isPageable(op) && op.pagination?.location !== "body" && !op.graphql && plan && namespaceCounts.get(plan.semantic.ts.resource) === 1
      && !op.pathParams.length && !op.queryParams.some((param) => param.required) && !op.headerParams.some((param) => param.required);
  });
  if (!candidate) return lines;
  const plan = planFor(input, candidate.resource, candidate.op)!;
  // No page size: the seeded rows fit one default page, so the documented output
  // does not depend on how this API spells its continuation (next_cursor,
  // has_more plus last_id, a page number). Claim 1 owns multi-page walks.
  const pathArgs = candidate.op.pathParams.map((param) => seededPathValue(input.api, candidate.resource, param));
  const tsArgs = pathArgs.map((value) => JSON.stringify(value)).join(", ");
  const pyArgs = pathArgs.map((value) => JSON.stringify(value)).join(", ");
  const accessors = accessorsOf(input, plan);
  const tsMember = `${accessors.ts}.${input.pagerName.js}(${tsArgs})`;
  const pyMember = `${accessors.py}.${input.pagerName.py}(${pyArgs})`;
  const singular = jsIdent(candidate.resource.singular || "row");
  const row = ["client", "ids", "count"].includes(singular) ? "row" : singular;
  const pyRow = pyIdent(row.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase());
  const useIds = itemHasRequiredId(input.api, candidate.op);
  // The walk serves every seeded row the reference store holds, in the order the
  // list handler sorts them. Pages only split that sequence.
  const seeded = [1, 2, 3, 4, 5]
    .map((index) => seedRecord(candidate.resource, index, input.api.schemas))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const expected = useIds ? seeded.map((record) => record.id) : { count: seeded.length };
  const predictable = candidate.op.pagination?.style === "cursor" || candidate.op.pagination?.style === "offset" || candidate.op.pagination?.style === "page";
  const ts = useIds
    ? [`const ids: unknown[] = [];`, `for await (const ${row} of ${tsMember}) {`, `  ids.push(${row}.id);`, "}", "console.log(JSON.stringify(ids));"].join("\n")
    : [`let count = 0;`, `for await (const _ of ${tsMember}) count += 1;`, "console.log(JSON.stringify({ count }));"].join("\n");
  const py = useIds
    ? [`ids = [${pyRow}["id"] for ${pyRow} in ${pyMember}]`, "print(json.dumps(ids))"].join("\n")
    : [`count = sum(1 for _ in ${pyMember})`, 'print(json.dumps({"count": count}))'].join("\n");
  if (!predictable) return [...lines, ...unrunnable("ts", ts), ...unrunnable("python", py)];
  return [
    ...lines,
    `This walks \`${candidate.op.method.toUpperCase()} ${candidate.op.path}\`:`,
    "",
    ...fence("ts", ts),
    ...fence("python", py),
    "Output:",
    "",
    ...fence("json", JSON.stringify(expected)),
  ];
}

function errorsSection(input: KitDocsInput): string[] {
  const lines = [
    "## Errors",
    "",
    `Every failed call throws (TypeScript) or raises (Python) a subclass of \`${errorName(input, "ApiError")}\`. Each carries \`status\`, \`code\` (the API's error code), \`requestId\` (\`request_id\` in Python) and the parsed \`body\`.`,
    "",
    "| Status | Class | When |",
    "| --- | --- | --- |",
    ...STATUS_ERRORS.map((row) => `| ${row.status} | \`${errorName(input, row.name)}\` | ${row.when} |`),
    "",
  ];
  const requestIds = [
    "### Request IDs",
    "",
    `The \`x-request-id\` response header is kept on every error as \`requestId\` (\`request_id\` in Python). Quote it when you report a failed call to the ${input.brand.product} team.`,
    "",
  ];
  // A lookup miss is documented only where it is a 404: an operation that declares
  // 404 first, else one that declares no client error at all (HTTP's default, and
  // what the reference server answers). One that declares other 4xx but not 404
  // would print BadRequestError under a sentence about a missing id.
  const lookups = allOps(input.api).filter(({ op }) =>
    op.kind === "get" && op.pathParams.length > 0 && !op.stream && !op.graphql
      && !op.headerParams.some((param) => param.required) && !op.queryParams.some((param) => param.required),
  );
  const target = lookups.find(({ op }) => op.errorStatuses.includes(404))
    ?? lookups.find(({ op }) => !op.errorStatuses.some((status) => status >= 400 && status < 500));
  if (!target) return [...lines, ...requestIds];
  const identity = target.op.pathParams.at(-1)!;
  const kind = scalarKind(identity.schema, input.api.schemas);
  const resolved = resolveSchema(identity.schema, input.api.schemas);
  if (resolved.kind === "string" && resolved.enum?.length) return [...lines, ...requestIds];
  const missing: Scalar = kind === "integer" || kind === "number" ? 999999 : `missing_${(target.resource.singular || "item").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase()}`;
  const example = docExample(input, target.resource, target.op, {
    pathValue: (param) => (param === identity ? missing : seededPathValue(input.api, target.resource, param)),
  });
  if (!example) return [...lines, ...requestIds];
  const status = notFoundStatus(target.op);
  const expected = { error: errorName(input, errorClassForStatus(status)), status };
  const base = errorName(input, "ApiError");
  return [
    ...lines,
    "A lookup for an id that does not exist:",
    "",
    ...fence("ts", [
      `import { ${base} } from ${JSON.stringify(input.names.npm)};`,
      "",
      "try {",
      `  await ${example.call.ts};`,
      "} catch (err) {",
      `  if (!(err instanceof ${base})) throw err;`,
      "  console.log(JSON.stringify({ error: err.name, status: err.status }));",
      "}",
    ].join("\n")),
    ...(example.call.py
      ? fence("python", [
          `from ${input.names.pythonImport} import ${base}`,
          "",
          "try:",
          `    ${example.call.py}`,
          `except ${base} as err:`,
          '    print(json.dumps({"error": type(err).__name__, "status": err.status}))',
        ].join("\n"))
      : []),
    "Output:",
    "",
    ...fence("json", JSON.stringify(expected)),
    ...requestIds,
  ];
}

function retriesSection(input: KitDocsInput, brand: KitBrand, read: DocExample | undefined): string[] {
  const lines = [
    "## Retries and timeouts",
    "",
    "Reads, and writes the spec marks idempotent, are retried twice by default on a connection error, 408, 409, 429 or 5xx, with exponential backoff that honors `Retry-After`. Any other write goes out once unless it carries an idempotency key, because replaying it could act twice.",
    "",
    "The default timeout is 80 seconds per attempt: `timeout` is in milliseconds in TypeScript and in seconds in Python. Set both on the client, or per call.",
    "",
  ];
  if (!read?.runnable || read.expected === undefined || !read.call.py) return lines;
  const example = docExample(input, read.resource, read.op, { tsOptions: "{ timeout: 5_000 }", pyExtra: ["timeout=5.0"] });
  if (!example?.runnable) return lines;
  const tsVar = varName(read.resource, read.op, "js");
  const pyVar = varName(read.resource, read.op, "py");
  const output = outputPlan(input, example);
  // A list returns its first page, as in callFences: the documented output is that page's body.
  const paged = input.isPageable(read.op);
  return [
    ...lines,
    ...fence("ts", [
      `import { ${input.className} } from ${JSON.stringify(input.names.npm)};`,
      "",
      tsClientConstruction(input, brand, ["maxRetries: 4,", "timeout: 20_000,"]),
      paged ? `const ${tsVar} = (await ${example.call.ts}).body;` : `const ${tsVar} = await ${example.call.ts};`,
      output.ts(tsVar),
    ].join("\n")),
    ...fence("python", [
      "import json",
      "import os",
      "",
      `from ${input.names.pythonImport} import ${input.className}`,
      "",
      pyClientConstruction(input, brand, input.className, ["max_retries=4", "timeout=20.0"]),
      paged ? `${pyVar} = ${example.call.py}.first_page().body` : `${pyVar} = ${example.call.py}`,
      output.py(pyVar),
    ].join("\n")),
    "Output:",
    "",
    ...jsonFence(output.expected),
  ];
}

function idempotencySection(input: KitDocsInput): string[] {
  const rows = allOps(input.api).filter(({ op }) => op.headerParams.some((param) => param.required && param.name.toLowerCase() === IDEMPOTENCY_HEADER));
  if (!rows.length) return [];
  const writes = allOps(input.api).filter(({ op }) => !SAFE_METHODS.includes(op.method.toUpperCase() as (typeof SAFE_METHODS)[number]));
  const lines = [
    "## Idempotency",
    "",
    "A write is only safe to repeat when the server can recognize the repeat. The client sends the key you pass and never invents one, because a key it invented would not survive the crash that makes you retry. With no key, the request goes out once and its failure comes back to you.",
    "",
    `\`Idempotency-Key\` is required on ${rows.length} of the ${writes.length} write operations. Derive the value from something stable in your own system, such as an order id, not from a value that dies with the process.`,
    "",
  ];
  const picked = rows.find(({ op }) => !op.pathParams.length) ?? rows[0]!;
  const example = docExample(input, picked.resource, picked.op, { idempotencyKey: { ts: "orderId", py: "order_id" } });
  if (!example) return lines;
  const tsVar = varName(picked.resource, picked.op, "js");
  const pyVar = varName(picked.resource, picked.op, "py");
  const output = outputPlan(input, example);
  const ts = [...tsUploadImport(input, example), 'const orderId = "order-1001";', `const ${tsVar} = await ${example.call.ts};`, output.ts(tsVar)].join("\n");
  const py = example.call.py ? ['order_id = "order-1001"', `${pyVar} = ${example.call.py}`, output.py(pyVar)].join("\n") : undefined;
  if (!example.runnable || example.expected === undefined) return [...lines, ...unrunnable("ts", ts), ...(py ? unrunnable("python", py) : [])];
  return [...lines, ...fence("ts", ts), ...(py ? fence("python", py) : []), "Output:", "", ...jsonFence(output.expected)];
}

function cliSection(input: KitDocsInput, brand: KitBrand, write: DocExample | undefined, read: DocExample | undefined): string[] {
  const bin = input.names.npmBin;
  const lines = [
    "## Command line",
    "",
    `The npm package installs a \`${bin}\` command with the same resources and methods, in kebab-case. Path ids are positional, in path order; the body goes in \`--data\` or field flags. \`--json\` prints one JSON value, \`--jsonl\` prints one row per line for lists, and \`${bin} <resource> --help\` lists every command with its flags. \`${bin} help exit-codes\` lists the exit codes.`,
    "",
    ...(hasAuth(input.api)
      ? [`The CLI reads its key from \`${cliKeyEnv(input, brand)}\`${input.cliEnv ? ` and its base URL from \`${input.cliEnv.baseUrl}\`` : ""}, or from a profile \`${bin} auth login\` saves. [\`CLI.md\`](CLI.md) is the full reference.`, ""]
      : [`[\`CLI.md\`](CLI.md) is the full CLI reference.`, ""]),
  ];
  // The CLI prints the whole response on one line, so the example is the first
  // runnable call whose output a reader can take in: the write, the read, then any read.
  const fits = (row: DocExample | undefined): row is DocExample =>
    Boolean(row?.runnable && row.call.cli && row.expected !== undefined && JSON.stringify(row.expected).length <= CLI_OUTPUT_BUDGET);
  const example = [write, read].find(fits) ?? smallReads(input).find(fits);
  if (!example?.call.cli || example.expected === undefined) return lines;
  return [
    ...lines,
    ...fence("sh", cliLine(bin, example.call.cli)),
    "Output:",
    "",
    ...fence("json", JSON.stringify(example.expected)),
    `Shell completion: \`${bin} completion bash\` (also \`zsh\`, \`fish\`, \`powershell\`).`,
    "",
  ];
}

/** Runnable reads beyond the lead ones, top-level first, a bounded number. */
function smallReads(input: KitDocsInput, limit = 24): DocExample[] {
  const out: DocExample[] = [];
  const ops = allOps(input.api)
    .filter(({ op }) => safeRead(op) && (op.kind === "get" || op.kind === "list") && !op.graphql)
    .sort((left, right) => left.op.pathParams.length - right.op.pathParams.length);
  for (const { resource, op } of ops.slice(0, limit)) {
    const example = docExample(input, resource, op);
    if (example?.runnable) out.push(example);
  }
  return out;
}

function agentsSection(input: KitDocsInput): string[] {
  const tools = input.mode === "classic"
    ? `one tool per operation (${modeledCount(input.api)} tools)`
    : "two tools, `search` over the operation catalog and `execute` to run code against the SDK";
  return [
    "## AI agents",
    "",
    `The package exports an MCP tool module, \`${input.names.npm}/mcp\`, with ${tools}. Agents that read files should start with \`AGENTS.md\`, the skills in \`skills/\`, and \`llms.txt\`.`,
    "",
  ];
}

function advancedSection(input: KitDocsInput): string[] {
  const lines = [
    "## Advanced",
    "",
    "### Raw methods",
    "",
    "Resource methods are the primary surface. `client.raw` keeps the positional operation methods for exact wire-level integration; positional body and query bags are not part of the resource API.",
    "",
    "### Response validation",
    "",
    "By default methods return the decoded JSON body. In Python, pass `validate=True` or `strict_response_validation=True` and responses parse into exported Pydantic v2 models; unknown response fields are kept, and strict mode rejects coercion.",
    "",
  ];
  if (kitValidationTables(input.api)) {
    lines.push(
      "Pass `validate: true` (TypeScript) or `validate=True` (Python) to the constructor and every JSON response is checked against the spec's success schema; a missing required field or a retyped value throws `ValidationError` naming the path. Unknown extra fields pass. Streams, GraphQL, and responses with a vendor-specific success media type are not validated.",
      "",
    );
  }
  return lines;
}

function webhooksSection(input: KitDocsInput): string[] {
  const webhooks = input.api.webhooks;
  if (!webhooks?.events.length) return [];
  const lines = ["## Webhooks", "", `Your server receives these: ${webhooks.events.map((event) => `\`${event.name}\``).join(", ")}.`, ""];
  const signature = webhooks.signature;
  if (!signature) {
    return [...lines, "No signature scheme is declared for these deliveries, so this package ships their payload types and no verifier.", ""];
  }
  return [
    ...lines,
    `Deliveries are signed with ${signature.algorithm} over \`${signature.signedPayload}\`. The secret comes from \`${signature.secretEnv}\`. Do not commit it.`,
    "",
    "Pass the raw request body. A re-serialized object is not the bytes that were signed. Every failure throws or raises; there is no return value that means unverified.",
    "",
    ...unrunnable("ts", [
      `import { verifyWebhook, WebhookVerificationError } from ${JSON.stringify(`${input.names.npm}/webhooks`)};`,
      "",
      "try {",
      "  const event = verifyWebhook(rawBody, request.headers);",
      "} catch (error) {",
      "  if (error instanceof WebhookVerificationError) return new Response(null, { status: 400 });",
      "  throw error;",
      "}",
    ].join("\n")),
    ...unrunnable("python", [
      `from ${input.names.pythonImport}.webhooks import WebhookVerificationError, verify_webhook`,
      "",
      "try:",
      "    event = verify_webhook(raw_body, request.headers)",
      "except WebhookVerificationError:",
      "    return Response(status_code=400)",
    ].join("\n")),
  ];
}

interface NamespaceGroup {
  readonly name: string;
  readonly rows: ReadonlyArray<{ resource: Resource; op: Operation; plan: SurfaceOperationPlan }>;
}

function namespaces(input: KitDocsInput): NamespaceGroup[] {
  const groups = new Map<string, Array<{ resource: Resource; op: Operation; plan: SurfaceOperationPlan }>>();
  for (const { resource, op } of allOps(input.api)) {
    const plan = planFor(input, resource, op);
    if (!plan) continue;
    const rows = groups.get(plan.semantic.ts.resource) ?? [];
    rows.push({ resource, op, plan });
    groups.set(plan.semantic.ts.resource, rows);
  }
  return [...groups.entries()].map(([name, rows]) => ({ name, rows }));
}

/**
 * The anchor GitHub (and most Markdown renderers) give a heading: lowercase, every
 * character that is not a letter, digit, space, hyphen or underscore dropped,
 * spaces turned into hyphens. No camelCase splitting: `## listAdminApiKeys` is
 * `#listadminapikeys`. Links and headings both go through this one function.
 */
export function headingAnchor(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
}

export function referencePath(namespace: string): string {
  return `reference/${skillName(namespace)}.md`;
}

/**
 * One reference page per namespace. Two namespaces that slug alike (ElevenLabs has
 * `text_to_speech` and `textToSpeech`) would otherwise write the same file, and
 * the second page would silently replace the first.
 */
export function referencePaths(namespaceNames: readonly string[]): Map<string, string> {
  const used = new Set<string>();
  const out = new Map<string, string>();
  for (const name of namespaceNames) {
    const base = skillName(name);
    let slug = base;
    for (let index = 2; used.has(slug); index += 1) slug = `${base}-${index}`;
    used.add(slug);
    out.set(name, `reference/${slug}.md`);
  }
  return out;
}

/** The page a namespace's reference lives on, collision-free across the kit. */
function pagePath(input: KitDocsInput, namespace: string): string {
  return input.pages?.get(namespace) ?? referencePath(namespace);
}

/** The input with its reference page map, computed once from the namespaces. */
function withPages(input: KitDocsInput): KitDocsInput {
  return input.pages ? input : { ...input, pages: referencePaths(namespaces(input).map((group) => group.name)) };
}

function referenceSection(input: KitDocsInput): string[] {
  const groups = namespaces(input);
  return [
    "## Reference",
    "",
    "Every method, with parameters, return type, errors and an example in each language: [`api.md`](api.md). One page per resource:",
    "",
    "| Resource | Methods |",
    "| --- | --- |",
    ...groups.map((group) => {
      const methods = group.rows.map((row) => row.plan.semantic.ts.method);
      const shown = methods.slice(0, 12).map((name) => `\`${name}\``).join(", ");
      return `| [\`${group.name}\`](${pagePath(input, group.name)}) | ${shown}${methods.length > 12 ? `, and ${methods.length - 12} more` : ""} |`;
    }),
    "",
  ];
}

function versioningSection(input: KitDocsInput): string[] {
  return [
    "## Versioning",
    "",
    `This package follows semantic versioning. A change that can break your code, such as a removed or renamed method, a newly required parameter, or a narrowed type, ships in a new major version and is listed in [\`CHANGELOG.md\`](CHANGELOG.md)${input.migration ? " with before and after code in [`MIGRATION.md`](MIGRATION.md)" : ""}. New operations and optional fields ship in minor versions.`,
    "",
    `This is version ${input.version}, built from ${input.api.name} ${input.api.version}.`,
    "",
  ];
}

function omittedSection(input: KitDocsInput): string[] {
  // An operation with a raw text or bytes body is refused by the legacy view the CLI, MCP and docs read, but the
  // SDKs send it (src/graph/legacy.ts rawBodyRefusal): the README says so instead of calling it not covered.
  const graph = legacyOrigin(input.api)?.graph;
  const sdkOnly = (pointer: string | undefined): boolean => graph !== undefined && pointer !== undefined
    && [...graph.operations.values()].some((node) => node.pointer === pointer && rawBodyMedia(node.body) !== undefined);
  const rows = input.api.omitted ?? [];
  const omitted = rows.filter((row) => !sdkOnly(row.pointer));
  const partial = rows.filter((row) => sdkOnly(row.pointer));
  // Constructs kept with less fidelity than the spec states (#80): a pass is a pass for what the kit carries.
  const reduced = fidelityReadme(input.api);
  if (!omitted.length && !partial.length && !reduced.length) return [];
  return [
    "## Not in this package",
    "",
    ...(omitted.length
      ? [`The spec declares ${omitted.length} operation${omitted.length === 1 ? "" : "s"} this package does not cover yet:`, "", ...omitted.map((row) => `- ${omissionLine(row)}`), ""]
      : []),
    ...(partial.length
      ? [`The SDKs send ${partial.length === 1 ? "this operation's" : "these operations'"} raw request body; the CLI and the MCP server do not cover ${partial.length === 1 ? "it" : "them"} yet:`, "", ...partial.map((row) => `- ${row.method ? `${row.method.toUpperCase()} ` : ""}${row.path}`), ""]
      : []),
    ...reduced,
    ...(reduced.length ? [""] : []),
  ];
}

export function renderReadme(rawInput: KitDocsInput): string {
  const input = withPages(rawInput);
  const brand = input.brand;
  const runnableWrite = primaryWrite(input);
  const read = primaryRead(input, runnableWrite?.resource);
  const write = runnableWrite ?? (read ? undefined : primaryWrite(input, true));
  const description = input.api.description?.trim();
  const lines = [
    `# ${brand.product}`,
    "",
    // The spec's own prose, fenced off: a code block in it is the provider's, not an example we run.
    ...(description ? ["<!-- verbatim:start -->", description, "<!-- verbatim:end -->", ""] : []),
    `Typed TypeScript and Python clients for the ${brand.product} API, with a \`${input.names.npmBin}\` command line and MCP tools for agents. ${modeledCount(input.api)} operations across ${input.api.resources.length} resources. A Go module is generated beside them in \`go/\`; its quickstart is \`go/README.md\`.`,
    "",
    ...installSection(input),
    ...authSection(input, brand),
    ...usageSection(input, brand, write, read),
    ...paginationSection(input),
    ...errorsSection(input),
    ...retriesSection(input, brand, read),
    ...idempotencySection(input),
    ...cliSection(input, brand, write, read),
    ...agentsSection(input),
    ...webhooksSection(input),
    ...advancedSection(input),
    ...referenceSection(input),
    ...versioningSection(input),
    ...omittedSection(input),
    "## Maintainers",
    "",
    "[`MAINTAINING.md`](MAINTAINING.md) explains how this package is regenerated, checked and released. The Go module in `go/` is gated by gofmt, go vet, go build and go test when the package is generated.",
    "",
  ];
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

/** Regenerate, publish and check mechanics, for the team that owns the kit. */
export function renderMaintaining(input: KitDocsInput): string {
  const sourceName = SOURCE_NAME(input.api);
  const graphqlSource = sourceName === "schema.graphql";
  const attestation = JSON.stringify({ format: 1, initialRelease: true, version: input.version, irSha256: irSha256Of(input.api), irFormat: IR_FORMAT }, null, 2);
  return `${[
    `# Maintaining the ${input.api.name} SDKs`,
    "",
    "This folder is generated by Lockstep from the API spec. Users read `README.md`; this page is for the team that owns and releases it.",
    "",
    "## Ownership",
    "",
    hasAuth(input.api) && !fallbackAuthOnly(input.api)
      ? "You own this folder. Nothing here requires calling Lockstep. Keep API keys in the environment and out of this folder."
      : "You own this folder. Nothing here requires calling Lockstep. This API does not declare authentication.",
    "",
    `The npm name is \`${input.names.npm}\`. The pip name is \`${input.names.pythonDistribution}\`. The Python import is \`${input.names.pythonImport}\`.`,
    "",
    `Before the first release, install from this folder: \`pnpm add /path/to/${input.names.npm}-kit\` or \`python -m pip install /path/to/${input.names.pythonDistribution}-kit\`.`,
    "",
    "## Regenerate",
    "",
    `Keep \`${sourceName}\` and \`lockstep.yaml\` in this folder.`,
    graphqlSource
      ? "When generation starts from a GraphQL file, `schema.graphql` is a copy of that input SDL, with a final newline added when needed. It is not emitted from the IR."
      : "When generation starts from an OpenAPI file, `openapi.yaml` is a copy of that input text, with a final newline added when needed. It is not emitted from the IR.",
    "",
    "```bash",
    "lockstep generate",
    "```",
    "",
    "That rewrites the surfaces in place. Review the diff. Then `lockstep check`.",
    "",
    "To write a changelog entry and a migration guide for a spec change, pass the previous spec:",
    "",
    "```bash",
    "lockstep generate --previous /path/to/previous-openapi.yaml",
    "```",
    "",
    "## What `lockstep check` verifies",
    "",
    "`lockstep check` regenerates fresh temporary surfaces from the spec and runs four sampled checks against its reference server: generated SDKs match HTTP, selected CLI calls match the SDK, selected MCP calls match the SDK, and every README example runs and prints its documented output. It supplies sampled evidence about a fresh temporary regeneration, not the exact files in this folder.",
    "",
    "The README shows the sync and async Python clients. A fresh temporary generation represents both in `lockstep check`; that command does not read this kit.",
    "",
    "## Publish",
    "",
    "First release:",
    "",
    "```bash",
    "lockstep publish --npm --pypi --initial-release",
    "```",
    "",
    "Later releases must pass the previous reviewed manifest:",
    "",
    "```bash",
    "lockstep publish --npm --pypi --previous-manifest /path/to/previous-release-manifest.json",
    "```",
    "",
    "Dry run by default: it proves the kit strict-compiles, builds the artifacts, and shows what would upload. Add `--live` to publish the same proved bytes with your own npm and twine credentials. The version comes from the spec when it is semver, else from `publish.version` in `lockstep.yaml`.",
    "",
    "For the first CI release, review and commit `.lockstep-initial-release.json` with these exact contents:",
    "",
    "```json",
    attestation,
    "```",
    "",
    "The attestation binds the first release to this version and IR hash. Later CI runs read the previous `release-manifest.json` from Git history and ignore the attestation.",
    "",
    "## Maintenance",
    "",
    "On every spec change:",
    "",
    `1. Update \`${sourceName}\`.`,
    "2. `lockstep generate --previous <old spec>` writes the new surfaces, a changelog entry and the migration guide.",
    "3. `lockstep check` regenerates fresh temporary surfaces from that spec and runs four sampled checks against its reference server. It does not read this kit or its lockfile.",
    "4. `lockstep diff --observe` records predicted drift.",
    "5. `lockstep audit` compares published clients to live HTTP after adapters are wired.",
    "",
    "Copy `ci/lockstep.yml` into `.github/workflows/` when this kit is its own repository. On every pull request it installs the pinned Lockstep, runs `lockstep verify` (fails when a file here is stale against the spec or was edited by hand), and runs `lockstep check`. Nightly it runs `lockstep trust` against the live API. When this kit lives inside the API repository, use Lockstep's `examples/github/lockstep.yml` at the repository root instead: verify run inside this folder compares the kit with its own `openapi.yaml` copy, not with the API's spec.",
    "",
    "## Limits",
    "",
    "This kit ships generated surfaces. It does not claim to beat a hand-written SDK. Go is gated by gofmt, go vet, go build and go test at generation and is replayed by `lockstep check` when a Go toolchain is installed. `lockstep check` supplies sampled evidence about a fresh temporary regeneration, not the exact files in this folder.",
    "",
  ].join("\n")}`;
}

function typeLabel(schema: Schema, schemas: Record<string, Schema>, depth = 0): string {
  if (depth > 4) return "object";
  if (schema.kind === "ref") return schema.name;
  if (schema.kind === "object" && schema.name) return schema.name;
  const resolved = resolveSchema(schema, schemas);
  const nullable = "nullable" in resolved && resolved.nullable ? " or null" : "";
  switch (resolved.kind) {
    case "string": {
      if (resolved.enum?.length) {
        const shown = resolved.enum.slice(0, MAX_REFERENCE_ENUM).map((value) => `\`${JSON.stringify(value)}\``).join(", ");
        return `one of ${shown}${resolved.enum.length > MAX_REFERENCE_ENUM ? `, and ${resolved.enum.length - MAX_REFERENCE_ENUM} more` : ""}${nullable}`;
      }
      return `string${resolved.format ? ` (${resolved.format})` : ""}${nullable}`;
    }
    case "integer":
    case "number":
    case "boolean":
      return `${resolved.kind}${nullable}`;
    case "array":
      return `array of ${typeLabel(resolved.items, schemas, depth + 1)}${nullable}`;
    case "union":
      return `${resolved.variants.map((variant) => typeLabel(variant, schemas, depth + 1)).join(" or ")}${nullable}`;
    case "object":
      return `${resolved.name ?? "object"}${nullable}`;
    default:
      return "any JSON";
  }
}

function cell(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
}

function paramRows(input: KitDocsInput, op: Operation): string[] {
  const rows: string[] = [];
  const push = (name: string, where: string, schema: Schema, required: boolean, description?: string) => {
    rows.push(`| \`${name}\` | ${where} | ${cell(typeLabel(schema, input.api.schemas))} | ${required ? "yes" : "no"} | ${cell(description)} |`);
  };
  for (const param of op.pathParams) push(param.name, "path", param.schema, true, param.description);
  for (const param of op.queryParams) push(param.name, "query", param.schema, param.required, param.description);
  for (const param of op.headerParams) push(param.name, "header", param.schema, param.required, param.description);
  for (const param of op.cookieParams) push(param.name, "cookie", param.schema, param.required, param.description);
  const body = op.body ? asObject(op.body, input.api.schemas) : undefined;
  if (body) {
    for (const [name, schema] of Object.entries(body.properties)) push(name, "body", schema, body.required.includes(name), body.descriptions?.[name]);
  } else if (op.body) {
    push("body", "body", op.body, op.bodyRequired);
  }
  return rows.length ? ["| Name | In | Type | Required | Description |", "| --- | --- | --- | --- | --- |", ...rows, ""] : [];
}

function exampleBlocks(input: KitDocsInput, example: DocExample): string[] {
  const tsVar = varName(example.resource, example.op, "js");
  const pyVar = varName(example.resource, example.op, "py");
  const out = [
    ...fence("ts", [...tsUploadImport(input, example), `const ${tsVar} = await ${example.call.ts};`].join("\n")),
    ...(example.call.py ? fence("python", `${pyVar} = ${example.call.py}`) : []),
  ];
  if (example.call.cli) out.push(...fence("sh", cliLine(input.names.npmBin, example.call.cli)));
  out.push(...fence("bash", example.call.curl));
  return out;
}

function referencePage(input: KitDocsInput, group: NamespaceGroup): { page: string; examples: DocExample[] } {
  const first = group.rows[0]!;
  const lines = [
    `# ${group.name}`,
    "",
    `TypeScript \`client.${jsIdent(group.name)}\`, Python \`client.${first.plan.semantic.py.resource}\`, CLI \`${input.names.npmBin} ${first.plan.cli.resource}\`. Examples assume a client from the README's Usage section.`,
    "",
  ];
  const examples: DocExample[] = [];
  for (const { resource, op, plan } of group.rows) {
    lines.push(`## ${plan.semantic.ts.method}`, "", `\`${op.method.toUpperCase()} ${op.path}\``, "");
    if (op.deprecated) lines.push("**Deprecated.** The spec marks this operation deprecated; plan to move off it.", "");
    const summary = op.summary?.replace(/\s+/g, " ").trim();
    if (summary) lines.push(summary.endsWith(".") ? summary : `${summary}.`, "");
    const description = op.description?.replace(/\s+/g, " ").trim();
    if (description && description !== summary) lines.push(description, "");
    lines.push(...paramRows(input, op));
    lines.push(`Returns ${op.stream ? "a stream of server-sent events" : `\`${cell(typeLabel(op.success, input.api.schemas))}\``} (${op.successStatus}).${op.successDescription ? ` ${cell(op.successDescription)}` : ""}`, "");
    const errors = [...new Set(op.errorStatuses.filter((status) => status >= 400))].sort((a, b) => a - b);
    if (errors.length) lines.push(`Errors: ${errors.map((status) => `${status} \`${errorName(input, errorClassForStatus(status))}\``).join(", ")}.`, "");
    if (input.isPageable(op)) lines.push(`Walk every page with \`client.${jsIdent(group.name)}.${input.pagerName.js}()\` (see the README's Pagination section).`, "");
    const example = docExample(input, resource, op);
    if (example) {
      examples.push(example);
      lines.push(...exampleBlocks(input, example));
    }
  }
  return { page: `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`, examples };
}

function renderApiIndex(input: KitDocsInput, groups: NamespaceGroup[]): string {
  const lines = [`# ${input.brand.product} API reference`, "", `${modeledCount(input.api)} operations. TypeScript names below; Python uses the same namespaces in snake_case.`, ""];
  for (const group of groups) {
    lines.push(`## ${group.name}`, "", "| Method | HTTP | Summary |", "| --- | --- | --- |");
    for (const { op, plan } of group.rows) {
      lines.push(`| [\`${plan.semantic.ts.method}\`](${pagePath(input, group.name)}#${headingAnchor(plan.semantic.ts.method)}) | \`${op.method.toUpperCase()} ${op.path}\` | ${cell(op.summary)} |`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function renderAgentsMd(input: KitDocsInput, write: DocExample | undefined, read: DocExample | undefined): string {
  const brand = input.brand;
  const sourceName = SOURCE_NAME(input.api);
  const example = write?.runnable ? write : read;
  const mcpText = input.mode === "classic"
    ? `Classic dispatch exposes one tool definition and dispatch branch per modeled operation through shared \`callTool\`, ${modeledCount(input.api)} tools. It refuses more than ${input.mcpCap} modeled operations.`
    : `Code-mode dispatch exposes two tool definitions, \`search\` and \`execute\`, over the full catalog. Search returns at most ${input.mcpCap} catalog rows per call. The catalog lives in process, not in the model context.`;
  const executeCode = example ? `async () => ${example.call.ts}` : "async () => spec.length";
  const pagination = input.api.resources.some((resource) => resource.operations.some((op) => input.isPageable(op)))
    ? [
        "## Pagination",
        "",
        `\`${input.pagerName.js}(query, opts)\` is an async iterator: \`for await (const row of client.x.${input.pagerName.js}({ limit }, { signal }))\`. \`opts\` applies timeout, retries, and abort to every request in the walk. \`await client.x.${input.pagerName.jsDeprecated}(query, opts)\` returns every row as one array; it walks all pages first and buffers them, so prefer ${input.pagerName.js} for large collections. Do not read \`.length\` off a ${input.pagerName.js} result; only ${input.pagerName.jsDeprecated} returns an array.`,
        "",
      ]
    : [];
  const lines = [
    "# Agent notes",
    "",
    `This folder is the ${brand.product} SDK kit: a TypeScript SDK (\`sdk.ts\`, ${input.registries?.npm ? "npm" : "package name, not on npm yet,"} \`${input.names.npm}\`), a Python SDK (\`src/${input.names.pythonImport.split(".").join("/")}/\`, ${input.registries?.pypi ? "pip" : "distribution name, not on PyPI yet,"} \`${input.names.pythonDistribution}\`), the \`${input.names.npmBin}\` CLI (\`cli.ts\`), and the \`mcp.ts\` dispatch module. It covers ${modeledCount(input.api)} operations on ${input.api.resources.length} resources. The customer owns this folder. Nothing here calls a generator service.`,
    "",
    `## Calling the ${brand.product} API`,
    "",
    `When a task needs the ${brand.product} API, call it through these surfaces, not raw HTTP. Do not invent operations or ids: list or create first, or ask the user. Confirm with the user before any delete.`,
    "",
    ...(fallbackAuthOnly(input.api)
      ? [`- This API does not declare authentication. If a key is needed anyway, read it from \`${brand.apiKeyEnv}\` and pass it as \`apiKey\` (TypeScript) or \`api_key\` (Python); the CLI reads \`${cliKeyEnv(input, brand)}\` itself. Every surface sends it only when it is set. Never print it, log it, or write it into this folder, reports, or traces.`]
      : hasAuth(input.api)
      ? [`- Credentials: read the key from \`${brand.apiKeyEnv}\` and pass it as \`apiKey\` (TypeScript) or \`api_key\` (Python). The CLI reads \`${cliKeyEnv(input, brand)}\` itself. Never print it, log it, or write it into this folder, reports, or traces.`]
      : ["- This API does not declare authentication."]),
    `- Base URL: \`${input.api.baseUrl}\`. \`${brand.baseUrlEnv}\` points the examples at a sandbox.`,
    "- Errors are typed by status (`NotFoundError`, `RateLimitError`, ...). A 4xx other than 408, 409 and 429 will not succeed on retry; fix the input instead.",
    "",
    ...(example
      ? [
          "TypeScript:",
          "",
          "```ts",
          tsSetup(input, brand),
          `const result = await ${example.call.ts};`,
          "```",
          "",
          ...(example.call.py ? ["Python:", "", "```python", pySetup(input, brand), `result = ${example.call.py}`, "```", ""] : []),
          ...(example.call.cli ? ["CLI:", "", "```sh", cliLine(input.names.npmBin, example.call.cli), "```", ""] : []),
        ]
      : []),
    "## MCP",
    "",
    `${mcpText} The module has no JSON-RPC transport or server entrypoint. Credentials come from the environment variables named in the \`AUTH_SCHEMES\` table at the top of \`mcp.ts\`; the token never enters the code sandbox.`,
    "",
    ...(input.mode === "classic" ? [] : ["```json", JSON.stringify({ name: "execute", arguments: { code: executeCode } }), "```", ""]),
    "## Surface",
    "",
    `TypeScript members below; Python mirrors them in snake_case on the same namespaces. Each namespace has a reference page in \`reference/\`. ${input.codeModeSkill ? `One skill, \`skills/${input.codeModeSkill}/SKILL.md\`, covers the whole API through search and execute.` : "Each namespace also has a skill in `skills/`."}`,
    "",
    ...input.agentSurface,
    "",
    ...pagination,
    "## Commands",
    "",
    "Inside this folder:",
    "",
    "- Smoke test the TypeScript package: `npm test`",
    "- Smoke test the Python package: `python -m pip install . && python tests/smoke.py`",
    "",
    "Maintenance, with the Lockstep CLI installed:",
    "",
    "- Test: `lockstep check`",
    "- Regenerate: `lockstep generate`",
    "- Accept a naming bump: `lockstep upgrade`",
    "- Inspect: `lockstep inspect`",
    "- Drift: `lockstep diff --observe`",
    "- Published clients: `lockstep audit`",
    "",
    `On every spec change: update \`${sourceName}\`, regenerate, check, then \`diff --observe\`. Wire adapters before audit.`,
    "",
  ];
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

function skillDescription(input: KitDocsInput, group: NamespaceGroup): string {
  const brand = input.brand;
  const verbs = [...new Set(group.rows.map(({ op }) => op.kind === "action" ? op.method.toUpperCase() === "POST" ? "run actions on" : "change" : op.kind === "get" ? "fetch" : op.kind))]
    .map((verb) => verb === "list" ? "list" : verb === "create" ? "create" : verb === "update" ? "update" : verb === "delete" ? "delete" : verb);
  const noun = group.name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  const list = verbs.length > 1 ? `${verbs.slice(0, -1).join(", ")} and ${verbs.at(-1)}` : verbs[0] ?? "use";
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} ${brand.product} ${noun} with the ${input.names.npmBin} CLI, the ${input.names.npm} TypeScript SDK or the ${input.names.pythonDistribution} Python SDK. Use when a task involves ${brand.product} ${noun}.`;
}

function renderSkill(input: KitDocsInput, group: NamespaceGroup, dir: string): string {
  const brand = input.brand;
  const lines = [
    `# ${brand.product} ${group.name}`,
    "",
    `Commands for ${brand.product} ${group.name}. Output is JSON when piped; use \`--fields\` to keep it small and \`--jsonl\` for lists.${hasAuth(input.api) ? ` The CLI reads its key from \`${cliKeyEnv(input, brand)}\`; never print the key.` : ""}`,
    "",
  ];
  for (const { op, plan } of group.rows) {
    const headers = op.headerParams.map((param) => param.name).join(", ");
    const positional = input.cliShape?.(plan)?.positional ?? op.pathParams.map((param) => param.name);
    const args = positional.map((name) => ` <${name}>`).join("");
    lines.push(`- \`${plan.cli.resource} ${plan.cli.command}${args}\`: ${op.method.toUpperCase()} ${op.path}${op.summary ? ` - ${op.summary.replace(/\s+/g, " ").trim()}` : ""}${headers ? ` Headers: ${headers}.` : ""}`);
  }
  const example = group.rows.map(({ resource, op }) => (safeRead(op) || op.kind === "create" ? docExample(input, resource, op) : undefined)).find((row) => row?.call.cli);
  if (example?.call.cli) {
    lines.push("", "Example:", "", "```sh", cliLine(input.names.npmBin, example.call.cli), "```");
    lines.push("", "Same call in TypeScript:", "", "```ts", `const result = await ${example.call.ts};`, "```");
  }
  lines.push("", `Full parameters: \`${pagePath(input, group.name)}\`.`, "Path parameters are positional, in path order. Do not invent identifiers. If a required one is missing, find it with the list command or ask.", "");
  return `${renderSkillFrontmatter({ name: dir, description: skillDescription(input, group) })}\n${lines.join("\n")}`;
}

function renderCodeModeSkill(input: KitDocsInput, groups: NamespaceGroup[], dir: string): string {
  const brand = input.brand;
  // A list needs no identifier, so the example cannot teach an agent to invent one.
  const read = allOps(input.api)
    .filter(({ op }) => op.kind === "list" && !op.pathParams.length && safeRead(op) && !op.queryParams.some((param) => param.required) && !op.headerParams.some((param) => param.required))
    .map(({ resource, op }) => docExample(input, resource, op))
    .find((row) => row !== undefined);
  const shown = groups.slice(0, 40).map((group) => group.name).join(", ");
  const more = groups.length > 40 ? `, and ${groups.length - 40} more` : "";
  const description = `Call the ${brand.product} API (${modeledCount(input.api)} operations) through MCP search and execute tools or the ${input.names.npmBin} CLI without loading every endpoint into context. Use when a task involves ${brand.product}.`;
  return `${renderSkillFrontmatter({ name: dir, description })}
# ${brand.product} code mode

Do not load every endpoint into context. This API has ${modeledCount(input.api)} operations on ${input.api.resources.length} resources.

## MCP

Two tools.${hasAuth(input.api) ? " Credentials come from the environment variables named in the `AUTH_SCHEMES` table in `mcp.ts`. Never write them into this folder." : " This API does not declare authentication."}

1. \`search\`: pass a JavaScript async function. \`spec\` is the catalog ({resource, verb, method, path, summary, pathParams, queryParams, body, operationId}). Return only matching rows.
2. \`execute\`: pass a JavaScript async function. \`client\` is the generated SDK. Call the method at \`client.<resource>.<verb>\` (resource may be a dotted chain) with the path values first, then one params object. For no token, \`new Client({ baseUrl: options.baseUrl })\`.

Example search: \`async () => spec.filter((op) => op.resource === ${JSON.stringify(groups[0]?.name ?? "customers")})\`
Example execute: \`${read ? `async () => ${read.call.ts}` : "async () => undefined"}\`

## CLI

\`${input.names.npmBin} <resource> <verb> [ids] --json\`${hasAuth(input.api) ? `, with the key in \`${cliKeyEnv(input, brand)}\`` : ""}. Resources include ${shown}${more}.

Path parameters are positional, in path order. Output is JSON when piped; use \`--fields\` to keep it small and \`--jsonl\` for lists.
Do not invent identifiers. If a required one is missing, find it with the list command or ask.
`;
}

export interface KitDocsOutput {
  readonly files: Record<string, string>;
  /** Every example the docs show, for the validity gate. */
  readonly examples: readonly DocExample[];
}

/** Skill folder for a namespace: product-prefixed so skills from two APIs never collide once installed. */
export function skillDir(brand: KitBrand, namespace: string): string {
  return skillName(`${brand.envPrefix}-${namespace}`);
}

export function renderKitDocs(rawInput: KitDocsInput, skillPerResourceMax: number): KitDocsOutput {
  const input = withPages(rawInput);
  const groups = namespaces(input);
  const files: Record<string, string> = {};
  const examples: DocExample[] = [];
  files["README.md"] = renderReadme(input);
  files["MAINTAINING.md"] = renderMaintaining(input);
  const pages: Array<{ path: string; title: string; notes: string; text: string }> = [];
  for (const group of groups) {
    const { page, examples: shown } = referencePage(input, group);
    const path = pagePath(input, group.name);
    files[path] = page;
    examples.push(...shown);
    pages.push({ path, title: group.name, notes: `${group.rows.length} method${group.rows.length === 1 ? "" : "s"}: ${group.rows.slice(0, 8).map((row) => row.plan.semantic.ts.method).join(", ")}${group.rows.length > 8 ? ", ..." : ""}`, text: page });
  }
  files["api.md"] = renderApiIndex(input, groups);
  const write = primaryWrite(input);
  const read = primaryRead(input, write?.resource);
  const codeMode = input.api.resources.length > skillPerResourceMax;
  const codeModeDir = skillName(`${input.brand.envPrefix}-code-mode`);
  files["AGENTS.md"] = renderAgentsMd(codeMode ? { ...input, codeModeSkill: codeModeDir } : input, write, read);
  const skillPaths: string[] = [];
  if (codeMode) {
    const dir = codeModeDir;
    files[`skills/${dir}/SKILL.md`] = renderCodeModeSkill(input, groups, dir);
    skillPaths.push(`skills/${dir}/SKILL.md`);
  } else {
    for (const group of groups) {
      const dir = skillDir(input.brand, group.name);
      files[`skills/${dir}/SKILL.md`] = renderSkill(input, group, dir);
      skillPaths.push(`skills/${dir}/SKILL.md`);
    }
  }
  files["CHANGELOG.md"] = input.changelog;
  if (input.migration) files["MIGRATION.md"] = input.migration;
  const brand = input.brand;
  const summary = `Typed TypeScript and Python SDKs, the \`${input.names.npmBin}\` CLI and MCP tools for the ${brand.product} API: ${modeledCount(input.api)} operations across ${input.api.resources.length} resources.`;
  const details = [
    `Install with \`${installCommand(input, "ts")}\` or \`${installCommand(input, "py")}\`${unpublished(input).length ? ` (not on ${unpublished(input).join(" or ")} yet; the path is this folder)` : ""}.${hasAuth(input.api) ? ` Authenticate by passing the key from \`${brand.apiKeyEnv}\` as \`apiKey\` (TypeScript) or \`api_key\` (Python).` : ""} Requests go to \`${input.api.baseUrl}\` unless \`${brand.baseUrlEnv}\` says otherwise.`,
  ];
  const docsLinks: LlmsLink[] = [
    { title: "README", url: "README.md", notes: "install, authentication, the first call, pagination, errors, retries, CLI" },
    { title: "API reference", url: "api.md", notes: "every method with its HTTP route" },
    { title: "Agent notes", url: "AGENTS.md", notes: "how an agent should call this API through the SDK, CLI or MCP tools" },
  ];
  const optional: LlmsLink[] = [
    { title: "Changelog", url: "CHANGELOG.md", notes: "what changed in each version" },
    ...(input.migration ? [{ title: "Migration guide", url: "MIGRATION.md", notes: "before and after code for breaking changes" }] : []),
    ...skillPaths.map((path) => ({ title: path.split("/")[1] ?? path, url: path, notes: "Agent Skill" })),
    { title: "llms-full.txt", url: "llms-full.txt", notes: "every page above in one file" },
  ];
  files["llms.txt"] = renderLlmsTxt({
    title: brand.product,
    summary,
    details,
    sections: [
      { name: "Docs", links: docsLinks },
      { name: "Reference", links: pages.map((page) => ({ title: page.title, url: page.path, notes: page.notes })) },
      { name: "Optional", links: optional },
    ],
  });
  const fullOrder = ["README.md", "AGENTS.md", "api.md", ...pages.map((page) => page.path), "CHANGELOG.md", ...(input.migration ? ["MIGRATION.md"] : [])];
  // API users read llms-full.txt; the AGENTS.md commands for maintaining the kit folder stay out of it.
  const forUsers = (path: string): string => {
    const text = files[path] ?? "";
    return path === "AGENTS.md" ? text.split("\n## Commands\n")[0]! : text;
  };
  files["llms-full.txt"] = `# ${brand.product}\n\n> ${summary}\n\n${fullOrder.map((path) => `<!-- source: ${path} -->\n\n${forUsers(path).trim()}\n`).join("\n")}`;
  if (write) examples.push(write);
  if (read) examples.push(read);
  return { files, examples };
}
