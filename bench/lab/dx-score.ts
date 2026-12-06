import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ApiIR } from "../../src/ir.js";
import { specView, viewKit } from "../../test/helpers/kit-gen.js";
import { declaredPythonPackages } from "../../src/package-artifacts.js";
import { writeGenerated } from "../../src/write.js";
import { parseDxSpec, type DxKind, type DxRule, type DxSurface } from "./dx-spec.js";

export const DX_SCORE_VERSION = "dx-score-0.1";

export const DX_SCORING_SET = [
  { id: "harbor", spec: "examples/harbor/openapi.yaml" },
  { id: "widget", spec: "examples/widget/openapi.yaml" },
  { id: "polar-slice", spec: "test/fixtures/polar-slice.yaml" },
  { id: "pokeapi-slice", spec: "test/fixtures/pokeapi-slice.yaml" },
  { id: "sse", spec: "test/fixtures/sse.yaml" },
] as const;

export const DX_EXEMPLARS = [
  { id: "stripe", npm: "stripe" },
  { id: "polar", npm: "@polar-sh/sdk" },
  { id: "cloudflare", npm: "cloudflare" },
  { id: "square", npm: "square" },
  { id: "adyen", npm: "@adyen/api-library" },
] as const;

export type DxStatus = "pass" | "fail" | "na" | "human";

export interface DxResult {
  id: string;
  surface: DxSurface;
  kind: DxKind;
  title: string;
  status: DxStatus;
  detail: string;
}

export interface DxBucket {
  pass: number;
  applicable: number;
  score: number;
  ids: string[];
  fail: string[];
}

export interface DxReport {
  root: string;
  kit: boolean;
  house: boolean;
  results: DxResult[];
  surfaces: Partial<Record<DxSurface, DxBucket>>;
  standard: DxBucket;
  total: DxBucket;
  failing: string[];
}

interface Caps {
  lists: boolean;
  unsafe: boolean;
  files: boolean;
  stream: boolean;
  refresh: boolean;
  schemes: number;
  retries: boolean;
}

interface ScoreCtx {
  root: string;
  kit: boolean;
  ts: string;
  py: string;
  cli: string;
  mcp: string;
  docs: string;
  skills: string;
  agents: string;
  pkg?: Record<string, unknown>;
  ir?: ApiIR;
  /** The SDK and CLI name of each operation, from a contract kit's surface-contract.json. */
  names?: Array<{ key: string; ts?: unknown; cli?: unknown }>;
  caps: Caps;
  present: Set<DxSurface>;
}

const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|mts|cts|md|py|json)$/;
const SKIP_DIR = new Set(["node_modules", ".git", "dist", "coverage", "__pycache__"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function walkFiles(root: string, rel = "", out: string[] = [], depth = 0): string[] {
  if (depth > 7) return out;
  const dir = rel ? join(root, rel) : root;
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIR.has(entry.name)) continue;
      walkFiles(root, rel ? `${rel}/${entry.name}` : entry.name, out, depth + 1);
      continue;
    }
    if (TEXT_EXT.test(entry.name) || /\.d\.ts$/.test(entry.name) || entry.name === "py.typed") {
      out.push(rel ? `${rel}/${entry.name}` : entry.name);
    }
  }
  return out;
}

function isCliPath(name: string): boolean {
  return /(^|\/)cli\.ts$/.test(name) || /(^|\/)bin\//.test(name);
}

const PACKAGE_PREFIXES = [
  "errors/",
  "core/",
  "src/core/",
  "src/models/errors/",
  "src/lib/",
  "esm/",
  "lib/src/httpClient/",
  "lib/src/typings/apiError",
  "lib/src/constants/",
  "lib/src/config.",
  "lib/src/client.",
];

function readIf(root: string, rel: string, out: Record<string, string>, budget: { bytes: number }): void {
  if (out[rel]) return;
  const path = join(root, rel);
  if (!existsSync(path) || statSync(path).size > 400_000) return;
  const body = readFileSync(path, "utf8");
  if (budget.bytes + body.length > 700_000) return;
  out[rel] = body;
  budget.bytes += body.length;
}

function loadText(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const budget = { bytes: 0 };
  for (const rel of ["sdk.ts", "sdk.py", "cli.ts", "mcp.ts", "agent/cli.ts", "agent/mcp-server.ts", "README.md", "readme.md", "ir.json", "AGENTS.md", "package.json"]) {
    readIf(root, rel, out, budget);
  }
  // Since PR 7 a kit's CLI and MCP server are agent/cli.ts and agent/mcp-server.ts over the shipped kit runtime: the
  // CLI rules read the runtime's CLI sources beside the entry file.
  const cliRuntime = join(root, "agent", "runtime", "cli");
  if (existsSync(cliRuntime)) for (const rel of walkFiles(cliRuntime)) if (rel.endsWith(".ts")) readIf(root, `agent/runtime/cli/${rel}`, out, budget);
  const skillsRoot = join(root, "skills");
  if (existsSync(skillsRoot)) {
    for (const rel of walkFiles(skillsRoot)) readIf(root, `skills/${rel}`, out, budget);
  }
  if (out["sdk.ts"]) {
    // Since PR 6 a kit's sdk.ts and sdk.py are re-exports of module trees: read the trees the rules scan
    // (the TypeScript `sdk/` folder, the Python package under `src/`, whose `_sync` twin is generated from
    // `_async` and adds nothing to read).
    if (existsSync(join(root, "sdk"))) for (const rel of walkFiles(join(root, "sdk"))) if (rel.endsWith(".ts")) readIf(root, `sdk/${rel}`, out, budget);
    if (existsSync(join(root, "src"))) for (const rel of walkFiles(join(root, "src"))) if (rel.endsWith(".py") && !rel.includes("/_sync/")) readIf(root, `src/${rel}`, out, budget);
    return out;
  }

  const pkg = readJson(join(root, "package.json"));
  if (typeof pkg?.types === "string") readIf(root, pkg.types.replace(/^\.\//, ""), out, budget);
  if (typeof pkg?.main === "string") readIf(root, pkg.main.replace(/^\.\//, ""), out, budget);
  if (typeof pkg?.typings === "string") readIf(root, pkg.typings.replace(/^\.\//, ""), out, budget);
  for (const rel of ["index.d.ts", "index.ts", "src/index.ts", "src/client.ts", "client.ts", "bin/cli"]) {
    readIf(root, rel, out, budget);
  }
  for (const rel of walkFiles(root)) {
    if (PACKAGE_PREFIXES.some((prefix) => rel.startsWith(prefix) || rel.includes(`/${prefix}`))) {
      readIf(root, rel, out, budget);
    }
  }
  return out;
}

function joinMatching(files: Record<string, string>, test: (name: string) => boolean): string {
  return Object.entries(files)
    .filter(([name]) => test(name))
    .map(([, body]) => body)
    .join("\n");
}

function has(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

function declaresNoAuthentication(text: string): boolean {
  return [
    /\bno (?:authentication|authorization|credentials?|api[_ -]?keys?|tokens?)(?: is| are)? required\b/i,
    /\b(?:authentication|authorization)(?: is)?(?:\s*:\s*|\s+)none\b/i,
    /\b(?:authentication|authorization) is not required\b/i,
    /\b(?:public\s+)?(?:api|service|endpoint)\s+(?:requires?|uses?)\s+no (?:authentication|credentials?|api[_ -]?keys?|tokens?)\b/i,
    /\bdoes not (?:declare|require|use) (?:authentication|authorization|credentials?|api[_ -]?keys?|tokens?)\b/i,
  ].some((pattern) => pattern.test(text));
}

/** Each operation's SDK and CLI name from a contract kit's surface-contract.json, or undefined. */
function loadNames(root: string): ScoreCtx["names"] {
  const contract = readJson(join(root, "surface-contract.json"));
  if (!contract || !Array.isArray(contract.operations)) return undefined;
  return contract.operations.filter(isRecord).map((row) => {
    const names = isRecord(row.names) ? row.names : {};
    return { key: String(row.key), ts: names.ts, cli: names.cli };
  });
}

function loadIr(files: Record<string, string>): ApiIR | undefined {
  const raw = files["ir.json"];
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !Array.isArray(value.resources)) return undefined;
    return value as unknown as ApiIR;
  } catch {
    return undefined;
  }
}

function capsFrom(ir: ApiIR | undefined, ts: string, py: string): Caps {
  const ops = ir?.resources.flatMap((resource) => resource.operations) ?? [];
  const lists = ir
    ? ops.some((op) => op.kind === "list" || Boolean(op.pagination))
    : has(ts + py, /AsyncIterable|autoPaging|paginate|listAll|list_all|hasNextPage|getNextPage|Page</);
  const unsafe = ir ? ops.some((op) => op.method !== "get") : has(ts, /\b(post|put|patch|delete|create)\b/i);
  const files = ir
    ? JSON.stringify(ir).includes("binary") || /file/i.test(JSON.stringify(ops.map((op) => op.id)))
    : has(ts, /multipart|Uploadable|toFile|FormData|FileData/);
  const stream = ir ? ops.some((op) => op.stream) : has(ts, /event-stream|fromSSEResponse|parseSse|text\/event-stream/);
  const refresh = has(ts, /refreshToken|refresh_token/);
  const schemes = ir ? (ir.auth === "none" ? 0 : 1) : has(ts, /apiKey|accessToken|secretKey/) ? 1 : 0;
  const retries = has(ts + py, /maxRetries|max_network_retries|maxNetworkRetries|retryConfig|autoRetry|retry\s*=/);
  return { lists, unsafe, files, stream, refresh, schemes, retries };
}

function detectKit(files: Record<string, string>): boolean {
  return Boolean(files["sdk.ts"] && (files["cli.ts"] || files["mcp.ts"] || files["agent/cli.ts"] || files["agent/mcp-server.ts"]));
}

/** The kit's CLI sources: the legacy cli.ts, or the contract CLI's entry file and the runtime CLI it runs. */
function isAgentCliPath(name: string): boolean {
  return name === "agent/cli.ts" || name.startsWith("agent/runtime/cli/");
}

function presentSurfaces(kit: boolean, pkg: Record<string, unknown> | undefined, ts: string, py: string, cli: string, mcp: string, docs: string): Set<DxSurface> {
  if (kit) return new Set(["TS", "PY", "CLI", "MCP", "DOC", "PKG"]);
  const out = new Set<DxSurface>();
  if (ts.trim()) out.add("TS");
  if (py.trim()) out.add("PY");
  const hasBin = typeof pkg?.bin === "string" || isRecord(pkg?.bin);
  const migrateOnly = has(cli, /migrate/) && !has(cli, /--json/);
  if (hasBin && cli.trim() && !migrateOnly && has(cli, /--json|resource <verb>/)) out.add("CLI");
  if (mcp.trim()) out.add("MCP");
  if (docs.trim()) out.add("DOC");
  if (pkg) out.add("PKG");
  return out;
}

function bucket(results: DxResult[], kinds: DxKind[]): DxBucket {
  const rows = results.filter((row) => kinds.includes(row.kind) && (row.status === "pass" || row.status === "fail"));
  const pass = rows.filter((row) => row.status === "pass").length;
  const applicable = rows.length;
  return {
    pass,
    applicable,
    score: applicable ? Math.round((1000 * pass) / applicable) / 10 : 0,
    ids: rows.map((row) => row.id),
    fail: rows.filter((row) => row.status === "fail").map((row) => row.id),
  };
}

function ok(detail: string): { status: DxStatus; detail: string } {
  return { status: "pass", detail };
}

function bad(detail: string): { status: DxStatus; detail: string } {
  return { status: "fail", detail };
}

function na(detail: string): { status: DxStatus; detail: string } {
  return { status: "na", detail };
}

function checkRule(rule: DxRule, ctx: ScoreCtx): { status: DxStatus; detail: string } {
  if (!ctx.present.has(rule.surface)) return na("surface absent");
  if (rule.checkKind === "human") return { status: "human", detail: rule.check };
  switch (rule.id) {
    case "TS-01":
      return has(ctx.ts, /status(Code)?|http_status/) && has(ctx.ts, /requestId|request_id|requestID/)
        ? ok("status and request id fields")
        : bad("error type missing status or request id");
    case "TS-02":
      return has(ctx.ts, /RateLimit|AuthenticationError|StripeCardError|BadRequestError|APIError\.generate|TimeoutError|Ratelimit/)
        ? ok("named error subclasses or generator")
        : bad("no auth/rate-limit/timeout subclasses");
    case "TS-03":
      if (!ctx.caps.retries) return na("no retry implementation");
      return has(ctx.ts, /Retry-After|retry-after/) && has(ctx.ts, /jitter|JITTER|Math\.random/)
        ? ok("jitter and Retry-After")
        : bad("retries without jitter or Retry-After");
    case "TS-04":
      if (!ctx.caps.retries && !has(ctx.ts, /maxRetries|maxNetworkRetries|retryConfig|autoRetry/)) {
        return na("retries absent");
      }
      return has(ctx.ts, /maxRetries|maxNetworkRetries|retryConfig|autoRetry|max_network_retries/)
        ? ok("retry limit option")
        : bad("retry limit not overridable");
    case "TS-05":
      if (!ctx.caps.unsafe) return na("no unsafe methods");
      return has(ctx.ts, /idempotenc|Idempotency-Key/) ? ok("idempotency option") : bad("no idempotency key");
    case "TS-06":
      return has(ctx.ts, /timeout|timeoutInSeconds|connectionTimeout/)
        ? ok("timeout option")
        : bad("no timeout option");
    case "TS-07":
      if (!ctx.caps.lists) return na("no list pages");
      return has(ctx.ts, /AsyncIterable|asyncIterator|autoPaging|paginate|listAll|hasNextPage|getNextPage/)
        ? ok("iterator or paginate")
        : bad("list is not iterable");
    case "TS-08":
      return has(ctx.ts, /process\.env|apiKey|accessToken|token\??:|CLOUDFLARE_API|OPENAI_API|POLAR_ACCESS|SQUARE_ACCESS|STRIPE/)
        ? ok("constructor or env auth")
        : bad("no constructor/env auth");
    case "TS-09":
      if (ctx.caps.schemes <= 1 && !ctx.caps.refresh) return na("one static scheme");
      return ctx.caps.refresh || has(ctx.ts, /refreshToken|acceptsToken|accessToken/)
        ? ok("named schemes or refresh")
        : bad("multiple schemes not named");
    case "TS-10":
      return has(ctx.ts, /lastResponse|withRawResponse|asResponse|withResponse/)
        ? ok("raw response accessor")
        : bad("no raw response on success");
    case "TS-11":
      if (!ctx.caps.files) return na("no file bodies");
      return has(ctx.ts, /multipart|Uploadable|toFile|FormData|FileData|ReadStream/)
        ? ok("uploadable type")
        : bad("upload is not typed");
    case "TS-12":
      if (!ctx.caps.stream) return na("no stream or binary download");
      return has(ctx.ts, /event-stream|fromSSEResponse|parseSse|StripeStreamResponse|ReadableStream/)
        ? ok("stream helper")
        : bad("stream ops have no iterator");
    case "TS-13":
      return has(ctx.ts, /By[A-Z][A-Za-z]+By[A-Z]|postV1[A-Z]/)
        ? bad("path leftovers in method names")
        : ok("no ByXByY or postV1 names");
    case "TS-14":
      return has(ctx.ts, /\/\*\*/) ? ok("JSDoc present") : bad("no JSDoc on public surface");
    case "TS-15":
      return /Parameters<\s*\w+\s*\[\s*["']/.test(ctx.ts)
        ? bad("resource methods use Parameters<> passthrough")
        : ok("visible method signatures");
    case "TS-16":
      return has(ctx.ts, /@example\b/) ? ok("per-method examples") : bad("no @example on public methods");
    case "TS-17":
      return /(?:readonly\s+)?(?:code|type|param)\??\s*[:=]/.test(ctx.ts) &&
        /(?:readonly\s+)?(?:headers|body|error)\??\s*[:=]/.test(ctx.ts)
        ? ok("branchable error fields")
        : bad("errors lack code/type/param or body/headers");
    case "TS-18": {
      const named = ctx.ts.match(/export class \w+(Error|Exception)\b/g) ?? [];
      if (named.length < 2) return na("no error subclasses");
      const stubs = ctx.ts.match(
        /export class \w+ extends \w+ \{\s*constructor\([^)]*\) \{\s*super\([^;]*\);\s*this\.name = "[^"]+";\s*\}\s*\}/g,
      ) ?? [];
      return stubs.length >= 2 ? bad("identical error stubs") : ok("error subclasses are distinct");
    }
    case "PY-01":
      return has(ctx.py, /request_id/) && has(ctx.py, /status/)
        ? ok("request_id and status")
        : bad("error missing request_id or status");
    case "PY-02":
      if (has(ctx.py, /class Async[A-Z]/) && !has(ctx.py, /async def /)) return bad("async class without async methods");
      return has(ctx.py, /Async[A-Z]|async def |sync and async|PolarAsync|AsyncOpenAI|AsyncAnthropic/) || has(ctx.docs, /sync|async/i)
        ? ok("sync/async stated or both shipped")
        : bad("sync vs async not stated");
    case "PY-03":
      if (!ctx.caps.lists) return na("no list pages");
      return has(ctx.py, /auto_paging|paginate|list_all|__aiter__|__iter__/)
        ? ok("python pager")
        : bad("no python iterator");
    case "PY-04":
      if (!ctx.caps.retries) return na("no retry implementation");
      return has(ctx.py, /Retry-After|retry-after/) && has(ctx.py, /jitter|random\.random/) && has(ctx.py, /max_retries|max_network_retries/)
        ? ok("python retry policy")
        : bad("python retries missing jitter or cap");
    case "PY-05":
      if (!ctx.caps.stream) return na("no stream ops");
      return has(ctx.py, /__enter__|contextmanager|with_streaming/)
        ? ok("stream closer")
        : bad("stream helper does not close");
    case "PY-06":
      return has(ctx.py, /\bexcept\b|raise /) && !has(ctx.py, /data,\s*error/)
        ? ok("exceptions, not result tuples")
        : bad("python errors are not exceptions");
    case "PY-07":
      return has(ctx.py, /with_raw_response|last_response|last_request/)
        ? ok("raw accessor")
        : bad("no python raw response");
    case "PY-08":
      return has(ctx.py, /os\.environ|getenv|os\.environ\.get/)
        ? ok("env auth")
        : bad("constructor does not read env");
    case "CLI-01":
      // A use, not a declaration: the kit runtime's CLI returns EXIT.failure (the legacy cli-kit threw CliFailure(EXIT.failure, ...)).
      return has(ctx.cli, /exit\(1\)|os\.Exit\(1\)|CliFailure\(EXIT\.failure,|return EXIT\.failure;/) ? ok("non-zero on failure") : bad("no exit 1");
    case "CLI-02":
      return has(ctx.cli, /--json/) && has(ctx.cli, /stdout|process\.stdout|JSON\.stringify/)
        ? ok("json flag and stdout")
        : bad("no json-on-stdout");
    case "CLI-03":
      return has(ctx.cli, /exit\(1\)|CliFailure\(EXIT\.failure,|return EXIT\.failure;/) ? ok("error path exits 1") : bad("api errors may exit 0");
    case "CLI-04":
      return has(ctx.cli, /process\.env|--token|--config|LOCKSTEP_TOKEN|profile/)
        ? ok("env or profile")
        : bad("no profile/env override");
    case "CLI-05":
      return has(ctx.cli, /complete -F|compdef|Register-ArgumentCompleter|__fish_use_subcommand/)
        ? ok("completion command")
        : bad("no completion");
    case "CLI-07": {
      if (!ctx.ir && ctx.names) {
        const missing = ctx.names.filter((row) => !row.ts || !row.cli).map((row) => row.key).slice(0, 3);
        return missing.length ? bad(`no SDK or CLI name for ${missing.join(", ")}`) : ok("every operation has an SDK and a CLI name (surface-contract.json)");
      }
      if (!ctx.ir) return has(ctx.cli, /resource/) ? ok("resource verbs") : bad("cannot prove resource=sdk names");
      const missing = ctx.ir.resources.filter((resource) => !ctx.cli.includes(resource.name)).slice(0, 3);
      return missing.length ? bad(`cli missing ${missing.map((item) => item.name).join(", ")}`) : ok("cli resources match");
    }
    case "CLI-08":
      return has(ctx.cli, /jsonl|JSON\.stringify/) ? ok("json/jsonl") : bad("no deterministic json emit");
    case "MCP-01": {
      const tools = ctx.mcp.match(/"name":\s*"(search|execute|docs)"/g) ?? [];
      const many = (ctx.mcp.match(/"name":\s*"/g) ?? []).length;
      if (many === 0) return bad("no tools list");
      return many <= 15 && tools.length >= 2 ? ok(`${many} meta tools`) : bad(`tool count ${many}`);
    }
    case "MCP-02": {
      const listed = ctx.mcp.match(/export const tools = (\[[\s\S]*?\]) as const/)?.[1] ?? "";
      const many = (listed.match(/"name":\s*"/g) ?? []).length;
      const ops = ctx.ir?.source.operationCount ?? 0;
      if (many === 0) return bad("no tools list");
      if (many > 15) return bad(`tool count ${many}`);
      if (ops > 15 && many >= ops) return bad("tools grow with operations");
      return ok(`${many} tools for ${ops} ops`);
    }
    case "MCP-03":
      return has(ctx.mcp, /catalog|spec/) && has(ctx.mcp, /"path"/)
        ? ok("catalog has paths")
        : bad("catalog missing or invented");
    case "MCP-04":
      return has(ctx.mcp, /execute/) && has(ctx.mcp, /client/)
        ? ok("execute uses the sdk")
        : bad("execute does not call the sdk");
    case "MCP-05":
      return has(ctx.skills, /^# |^name:/m) && existsSync(join(ctx.root, "skills"))
        ? ok("SKILL.md present")
        : bad("no skills pack");
    case "MCP-06":
      return ctx.agents.includes("generate") || ctx.agents.includes("check") || ctx.agents.includes("pnpm")
        ? ok("AGENTS.md has commands")
        : bad("no AGENTS.md with commands");
    case "MCP-07":
      return has(ctx.ts + ctx.mcp + ctx.docs, /reveal secrets/)
        ? bad("docs say debug reveals tokens")
        : ok("no token-leak debug copy");
    case "MCP-08":
      return has(ctx.mcp, /isError:\s*true/) ? ok("isError tool result") : bad("no isError on tool failure");
    case "DOC-01":
      // This proxy stands in for a first page that teaches install and the API's real auth contract.
      // It would be wrong if an auth-free API had to invent an environment variable to pass.
      return has(ctx.docs, /npm |pnpm |pip |import /) &&
        (has(ctx.docs, /TOKEN|api[_-]?key|process\.env/i) || declaresNoAuthentication(ctx.docs))
        ? ok("install and auth in first page")
        : bad("quickstart missing install or auth");
    case "DOC-02": {
      const fences = [...ctx.docs.matchAll(/```[\s\S]*?```/g)].map((row) => row[0]).join("\n");
      return has(fences, /YOUR_VALUE_HERE|: *["']string["']/) ? bad("YOUR_VALUE_HERE or JSON string sentinels") : ok("no dummy sentinels");
    }
    case "DOC-03":
      return has(ctx.docs, /sk_live|rk_live/) ? bad("live key in docs") : ok("no live keys");
    case "DOC-05": {
      const fence = ctx.docs.match(/```\s*(?:ts|typescript|js|javascript)\n([\s\S]*?)```/);
      if (!fence) return na("no ts snippet");
      if (/unrunnable/i.test(fence[1] ?? "")) return na("first snippet unrunnable");
      const name = fence[1]?.match(/new\s+([A-Z][A-Za-z0-9_]*)/)?.[1];
      if (!name) return bad("first snippet has no constructor");
      const exported =
        new RegExp(`\\b(export |declare )?(default )?class ${name}\\b`).test(ctx.ts) ||
        new RegExp(`export \\{[^}]*\\b${name}\\b`).test(ctx.ts) ||
        new RegExp(`export \\{ default as ${name}\\b`).test(ctx.ts);
      return exported ? ok("docs constructor exists") : bad("docs constructor missing from package");
    }
    case "DOC-07":
      if (!has(ctx.docs, /```/)) return na("no fenced examples");
      if (!has(ctx.docs, /```json|expected output|Expected output/)) return na("docs do not claim example output");
      return ok("example output is documented");
    case "DOC-08":
      // Every example is either labeled unrunnable or documents its output. A
      // README whose examples all run has nothing to label, so the label alone
      // is not the test.
      if (!has(ctx.docs, /```/)) return na("no examples");
      if (has(ctx.docs, /```ts\n(?!\/\/ unrunnable)/) && !has(ctx.docs, /```json/)) {
        return bad("runnable examples have no documented output");
      }
      return ok("examples labeled or documented");
    case "PKG-01": {
      if (!ctx.pkg || !isRecord(ctx.pkg.exports)) return bad("no exports map");
      if (!ctx.kit) return ok("exports map");
      const leaf = ctx.pkg.exports["."];
      // A native kit (design-pr6) has one condition-free root at the compiled tree's index: the tree is ESM only and
      // Node 22.12 loads it from require() as well, so the engines floor must reach 22.12.
      if (isRecord(leaf) && leaf.types === "./dist/sdk/index.d.mts" && leaf.default === "./dist/sdk/index.mjs" && !("import" in leaf) && !("require" in leaf)) {
        const floor = /^>=\s*(\d+)(?:\.(\d+))?/.exec(String((ctx.pkg.engines as Record<string, unknown> | undefined)?.node ?? ""));
        const major = Number(floor?.[1] ?? 0);
        const minor = Number(floor?.[2] ?? 0);
        if (major > 22 || (major === 22 && minor >= 12)) return ok("compiled ESM module tree, loaded by import and require(esm)");
        return bad("kit ESM-only exports need an engines floor of node >=22.12 for require(esm)");
      }
      const esm = isRecord(leaf) && isRecord(leaf.import) ? leaf.import : undefined;
      const cjs = isRecord(leaf) && isRecord(leaf.require) ? leaf.require : undefined;
      // A kit with the module tree points its ESM root at the tree's index (one class graph).
      const esmSingle = esm?.types === "./dist/sdk.d.mts" && esm.default === "./dist/sdk.mjs";
      const esmTree = esm?.types === "./dist/sdk/index.d.mts" && esm.default === "./dist/sdk/index.mjs";
      if (!esmSingle && !esmTree) {
        return bad("kit ESM exports must point at compiled SDK artifacts");
      }
      if (cjs?.types !== "./dist/sdk.d.cts" || cjs.default !== "./dist/sdk.cjs") {
        return bad("kit CJS exports must point at compiled SDK artifacts");
      }
      if (has(ctx.ts, /constructor\s*\(\s*private readonly/)) return bad("sdk.ts uses parameter properties");
      return ok("dual ESM and CJS compiled exports");
    }
    case "PKG-02":
      if (!ctx.pkg) return bad("no package.json");
      return typeof ctx.pkg.types === "string" || JSON.stringify(ctx.pkg.exports ?? {}).includes("types")
        ? ok("types entry")
        : bad("no types");
    case "PKG-03":
      return ctx.pkg && (ctx.pkg.sideEffects === false || JSON.stringify(ctx.pkg.exports ?? {}).includes("tree-shakable"))
        ? ok("sideEffects or tree-shake entry")
        : bad("no tree-shake contract");
    case "PKG-04":
      return isRecord(ctx.pkg?.engines) && typeof ctx.pkg.engines.node === "string"
        ? ok("engines.node")
        : bad("no engines.node");
    case "PKG-05":
      if (!ctx.present.has("PY") || !ctx.py.trim()) return na("no python package");
      if (ctx.kit) {
        // The marker must ship inside the package pyproject.toml declares
        // (src/<import>), which is the only directory the wheel installs.
        const pyproject = existsSync(join(ctx.root, "pyproject.toml")) ? readFileSync(join(ctx.root, "pyproject.toml"), "utf8") : "";
        const packaged = declaredPythonPackages(pyproject).packages.find((pkg) => existsSync(join(ctx.root, pkg, "__init__.py")));
        return packaged && existsSync(join(ctx.root, packaged, "py.typed"))
          ? ok(`${packaged}/py.typed`)
          : bad("no py.typed inside the declared import package");
      }
      {
        // A marker under docs/ or a fixture types nothing. It counts only when it
        // sits beside Python modules, which is where an installer looks for it.
        const names = walkFiles(ctx.root);
        const typed = names.some((name) => {
          if (!name.endsWith("/py.typed")) return false;
          const dir = name.slice(0, -"py.typed".length);
          return names.some((sibling) => sibling.startsWith(dir) && sibling.endsWith(".py"));
        });
        return typed ? ok("py.typed inside an import package") : bad("no py.typed inside an import package");
      }
    case "PKG-06":
      return has(ctx.docs + ctx.ts, /adapters\/node|Missing adapter/)
        ? bad("required adapter side-effect import")
        : ok("one import constructs");
    case "PKG-07":
      return has(ctx.ts + ctx.py + ctx.cli, /user-agent|User-Agent|user_agent/i)
        ? ok("user-agent set")
        : bad("no user-agent");
    case "PKG-08":
      if (!ctx.pkg) return bad("no package.json");
      return ctx.pkg.type === "module" || ctx.pkg.type === "commonjs"
        ? ok("type is set")
        : bad("package type unset");
    default:
      return bad("no checker");
  }
}

export function scoreDirectory(root: string, options?: { specPath?: string; house?: boolean }): DxReport {
  const specPath = options?.specPath ?? resolve("bench/lab/docs/dx-spec.md");
  const rules = parseDxSpec(readFileSync(specPath, "utf8"));
  const abs = resolve(root);
  const files = loadText(abs);
  const pkg = readJson(join(abs, "package.json"));
  const kit = detectKit(files);
  const house = options?.house ?? kit;
  const ts = joinMatching(files, (name) => /\.(ts|tsx|d\.ts|js|mjs)$/.test(name) && !/cli\.ts$|mcp\.ts$/.test(name) && !name.startsWith("agent/"));
  const py = joinMatching(files, (name) => name.endsWith(".py"));
  const cli = files["cli.ts"] ?? (files["agent/cli.ts"] ? joinMatching(files, isAgentCliPath) : joinMatching(files, isCliPath));
  const mcp = files["mcp.ts"] ?? files["agent/mcp-server.ts"] ?? "";
  const docs = joinMatching(files, (name) => /readme/i.test(name));
  const skills = joinMatching(files, (name) => name.startsWith("skills/") && name.endsWith(".md"));
  const agents = files["AGENTS.md"] ?? "";
  const ir = loadIr(files);
  const names = loadNames(abs);
  const caps = capsFrom(ir, ts, py);
  const present = presentSurfaces(kit, pkg, ts, py, cli, mcp, docs);
  const ctx: ScoreCtx = { root: abs, kit, ts, py, cli, mcp, docs, skills, agents, pkg, ir, ...(names ? { names } : {}), caps, present };
  const results = rules.map((rule) => {
    if (rule.kind === "house" && !house && rule.surface !== "MCP" && rule.surface !== "DOC") {
      return { id: rule.id, surface: rule.surface, kind: rule.kind, title: rule.title, status: "na" as const, detail: "house not scored on exemplars" };
    }
    if (rule.kind === "house" && !house) {
      const verdict = checkRule(rule, ctx);
      if (verdict.status === "na" || !present.has(rule.surface)) {
        return { id: rule.id, surface: rule.surface, kind: rule.kind, title: rule.title, status: "na" as const, detail: verdict.detail };
      }
      return { id: rule.id, surface: rule.surface, kind: rule.kind, title: rule.title, status: "na" as const, detail: `house reported: ${verdict.status} ${verdict.detail}` };
    }
    const verdict = checkRule(rule, ctx);
    return { id: rule.id, surface: rule.surface, kind: rule.kind, title: rule.title, status: verdict.status, detail: verdict.detail };
  });
  const surfaces: Partial<Record<DxSurface, DxBucket>> = {};
  for (const surface of ["TS", "PY", "CLI", "MCP", "DOC", "PKG"] as const) {
    surfaces[surface] = bucket(
      results.filter((row) => row.surface === surface),
      house ? ["standard", "house"] : ["standard"],
    );
  }
  const standard = bucket(results, ["standard"]);
  const total = bucket(results, house ? ["standard", "house"] : ["standard"]);
  return { root: abs, kit, house, results, surfaces, standard, total, failing: total.fail };
}

export function formatDxScore(report: DxReport): string {
  const lines = [`dx-score ${report.root}${report.kit ? " kit" : " package"}`, ""];
  for (const surface of ["TS", "PY", "CLI", "MCP", "DOC", "PKG"] as const) {
    const row = report.surfaces[surface];
    if (!row) continue;
    lines.push(`${surface.padEnd(4)} ${row.pass}/${row.applicable}  ${row.score}`);
  }
  lines.push(`std  ${report.standard.pass}/${report.standard.applicable}  ${report.standard.score}`);
  lines.push(`all  ${report.total.pass}/${report.total.applicable}  ${report.total.score}`);
  if (report.failing.length) lines.push(`fail ${report.failing.join(" ")}`);
  const human = report.results.filter((row) => row.status === "human").map((row) => row.id);
  if (human.length) lines.push(`human ${human.join(" ")}`);
  return `${lines.join("\n")}\n`;
}

export function generateScoringKit(repo: string, id: string, specRel: string, outRoot: string): string {
  const spec = resolve(repo, specRel);
  const ir = specView(id, readFileSync(spec, "utf8"));
  const dest = join(outRoot, id);
  mkdirSync(dest, { recursive: true });
  writeGenerated(dest, viewKit(ir).files);
  return dest;
}

export function scoreScoringSet(repo: string, specPath?: string): { id: string; report: DxReport }[] {
  const out = join(repo, "experiments/dx-score/generated");
  mkdirSync(out, { recursive: true });
  return DX_SCORING_SET.map((entry) => {
    const dest = generateScoringKit(repo, entry.id, entry.spec, out);
    return { id: entry.id, report: scoreDirectory(dest, { specPath: specPath ?? join(repo, "bench/lab/docs/dx-spec.md"), house: true }) };
  });
}

export function resolveExemplarPackage(vendorRoot: string, npm: string): string | undefined {
  const dest = join(vendorRoot, "node_modules", ...npm.split("/"));
  return existsSync(join(dest, "package.json")) ? dest : undefined;
}

export function scoreExemplars(vendorRoot: string, specPath?: string): { id: string; npm: string; version?: string; report?: DxReport; missing?: boolean }[] {
  return DX_EXEMPLARS.map((entry) => {
    const dest = resolveExemplarPackage(vendorRoot, entry.npm);
    if (!dest) return { id: entry.id, npm: entry.npm, missing: true };
    const pkg = readJson(join(dest, "package.json"));
    return {
      id: entry.id,
      npm: entry.npm,
      version: typeof pkg?.version === "string" ? pkg.version : undefined,
      report: scoreDirectory(dest, { specPath, house: false }),
    };
  });
}

export function averageScore(reports: DxReport[], key: "standard" | "total"): number {
  if (!reports.length) return 0;
  const sum = reports.reduce((acc, report) => acc + report[key].score, 0);
  return Math.round((10 * sum) / reports.length) / 10;
}

export function formatDxBaseline(md: { id: string; report: DxReport }[], me: { id: string; npm: string; version?: string; report?: DxReport; missing?: boolean }[]): string {
  const mdAvg = averageScore(md.map((row) => row.report), "total");
  const meReports = me.flatMap((row) => (row.report ? [row.report] : []));
  const meAvg = averageScore(meReports, "standard");
  const lines = [
    `# DX score baseline`,
    "",
    `Generated ${new Date().toISOString().slice(0, 10)} by ${DX_SCORE_VERSION}. Same checkers for kits and exemplars.`,
    "",
    `MD (Lockstep kits, standard plus house, auto): **${mdAvg}** over ${md.length} specs (${DX_SCORING_SET.map((item) => item.id).join(", ")}).`,
    `ME (exemplar packages, standard, auto): **${meAvg}** over ${meReports.length} of ${DX_EXEMPLARS.length} vendors.`,
    "",
    "## Kits",
    "",
    "| Spec | Score | Fail |",
    "| --- | ---: | --- |",
  ];
  for (const row of md) {
    lines.push(`| ${row.id} | ${row.report.total.score} | ${row.report.failing.join(" ") || "none"} |`);
  }
  lines.push("", "## Exemplars", "", "| Vendor | Score | Fail |", "| --- | ---: | --- |");
  for (const row of me) {
    if (!row.report) {
      lines.push(`| ${row.id} (${row.npm}) | missing | install the package to score |`);
      continue;
    }
    lines.push(`| ${row.id}${row.version ? ` ${row.version}` : ""} | ${row.report.standard.score} | ${row.report.standard.fail.join(" ") || "none"} |`);
  }
  const harborFails = md.find((row) => row.id === "harbor")?.report.failing ?? [];
  lines.push(
    "",
    "## Work order (K4 to K8)",
    "",
    "Rules Lockstep fails on Harbor, in surface order. This is the close list, not a suggestion to change the rubric.",
    "",
    harborFails.length ? harborFails.map((id) => `- ${id}`).join("\n") : "- none",
    "",
  );
  const ruleIds = [...new Set([...md.flatMap((row) => row.report.results.map((item) => item.id))])];
  lines.push("", "## Gap by rule", "", "| Rule | Harbor | Stripe | Polar | Cloudflare | Square | Adyen |", "| --- | --- | --- | --- | --- | --- | --- |");
  const harbor = md.find((row) => row.id === "harbor")?.report;
  const byVendor = Object.fromEntries(me.map((row) => [row.id, row.report]));
  for (const id of ruleIds) {
    const cell = (report: DxReport | undefined) => {
      const item = report?.results.find((row) => row.id === id);
      return item?.status ?? "na";
    };
    lines.push(
      `| ${id} | ${cell(harbor)} | ${cell(byVendor.stripe)} | ${cell(byVendor.polar)} | ${cell(byVendor.cloudflare)} | ${cell(byVendor.square)} | ${cell(byVendor.adyen)} |`,
    );
  }
  lines.push(
    "",
    "## Notes",
    "",
    "Human rules CLI-06, DOC-04, DOC-06 are listed as human and are not in the totals.",
    "House rules TS-16, MCP-04, and DOC-08 count in MD only.",
    "A TypeScript-only package is not failed for missing CLI, MCP, or Python.",
    "A migrate-only package bin is not a product CLI.",
    "DOC-02 allows named placeholders such as YOUR_API_KEY. It fails YOUR_VALUE_HERE and JSON \"string\" sentinels.",
    "DOC-07 is N/A when the page does not claim example output.",
    "TS-03 and TS-04 are N/A when the client has no retry implementation.",
    "This file does not retune a rule because Lockstep failed it.",
    `Exemplar packages: ${me.map((row) => `${row.npm}${row.version ? `@${row.version}` : ""}`).join(", ")}.`,
    "",
  );
  return `${lines.join("\n")}\n`;
}

export function writeDxBaseline(repo: string, specPath?: string): { md: number; me: number; path: string } {
  const spec = specPath ?? join(repo, "bench/lab/docs/dx-spec.md");
  const kits = scoreScoringSet(repo, spec);
  const vendor = join(repo, "experiments/dx-score/vendor");
  const exemplars: { id: string; npm: string; version?: string; report?: DxReport; missing?: boolean }[] = existsSync(vendor)
    ? scoreExemplars(vendor, spec)
    : DX_EXEMPLARS.map((entry) => ({ id: entry.id, npm: entry.npm, missing: true }));
  const report = formatDxBaseline(kits, exemplars);
  const dir = join(repo, "experiments/dx-score");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "REPORT.md"), report);
  writeFileSync(
    join(dir, "results.json"),
    `${JSON.stringify(
      {
        version: DX_SCORE_VERSION,
        md: kits.map((row) => ({ id: row.id, score: row.report.total.score, standard: row.report.standard.score, fail: row.report.failing })),
        me: exemplars.map((row) => ({
          id: row.id,
          npm: row.npm,
          version: row.version,
          score: row.report?.standard.score,
          fail: row.report?.standard.fail,
          missing: row.missing ?? false,
        })),
      },
      null,
      2,
    )}\n`,
  );
  return { md: averageScore(kits.map((row) => row.report), "total"), me: averageScore(exemplars.flatMap((row) => (row.report ? [row.report] : [])), "standard"), path: join(dir, "REPORT.md") };
}
