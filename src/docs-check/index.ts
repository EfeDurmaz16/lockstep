import type { ApiIR, Operation } from "../ir.js";
import { startReferenceServer, type ServeHandle } from "../serve.js";
import { checkHttpCall, checkResponseValue, type CallIssue } from "./check-http.js";
import { checkCliInvocation, type CliIndex } from "./cli-source.js";
import { executeCall, REFERENCE_EXECUTION_TOKEN } from "./execute.js";
import { extractPage } from "./extract.js";
import { pythonHttpCalls } from "./py-parse.js";
import { checkPythonSdkCalls, readPythonScript, type PySdkIndex } from "./py-sdk.js";
import { parseCliInvocations, parseCurlCalls, parseHttpBlock, type HttpCall } from "./shell.js";
import { allFieldNames, buildSpecIndex, hostIsApi, markDeclaredOpenObjects, routeDocPath, nearestName, objectView, opLabel, specServers, swallowedMessage, swallowedSegment, type SpecIndex } from "./spec.js";
import { crawlDocs, readLocalDocs, type CrawlOptions } from "./source.js";
import { checkScriptExamples, type TsSdk } from "./ts-check.js";
import type {
  CodeBlock,
  CrawlStats,
  DocPage,
  DocsCheckReport,
  ExampleResult,
  ExtractedPage,
  Finding,
  ParamDoc,
  TextEdit,
} from "./types.js";

export interface DocsCheckOptions {
  /** Folder, file, or http(s) URL of the docs. */
  source: string;
  /** `text`: the raw spec, read once to tell objects that declare additionalProperties from closed ones. */
  spec?: { path: string; ir: ApiIR; text?: string };
  tsSdks?: TsSdk[];
  pySdks?: PySdkIndex[];
  cli?: { name: string; index?: CliIndex };
  /** Send matched curl and HTTP examples to the spec-derived reference server. */
  execute?: boolean;
  /** Send matched safe-method examples to this live base URL instead. */
  baseUrl?: string;
  /** Live token (from LOCKSTEP_TOKEN). Never written to the report. */
  token?: string;
  /** Extra hosts that count as this API in example URLs. */
  hosts?: string[];
  crawl?: Partial<CrawlOptions>;
  /** Pages to check instead of reading `source`; for tests. */
  pages?: DocPage[];
}

function lineOfOffset(code: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset && i < code.length; i += 1) if (code.charCodeAt(i) === 10) line += 1;
  return line;
}

function toFinding(block: CodeBlock, issue: CallIssue, operation?: string): Finding {
  const inner = issue.offset !== undefined ? lineOfOffset(block.code, issue.offset) : issue.line;
  return {
    kind: issue.kind,
    severity: issue.severity,
    file: block.file,
    line: block.line + inner,
    language: block.language,
    operation: issue.operation ?? operation,
    message: issue.message,
    found: issue.found,
    expected: issue.expected,
    edits: issue.edits,
    blockId: block.id,
  };
}

/** Apply non-overlapping edits from last to first. Overlaps keep the first edit seen. */
export function applyEdits(code: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = code;
  let floor = Number.POSITIVE_INFINITY;
  const seen = new Set<string>();
  for (const edit of sorted) {
    const key = `${edit.start}:${edit.end}:${edit.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (edit.end > floor) continue;
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    floor = edit.start;
  }
  return out;
}

function parseJsonLoose(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const stripped = text
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,\s*([}\]])/g, "$1")
      .replace(/\.\.\.\s*,?/g, "");
    return JSON.parse(stripped);
  }
}

interface PageContext {
  extracted: ExtractedPage;
  /** Operations the page's request examples resolved to, in order. */
  ops: Operation[];
}

function skipped(block: CodeBlock, reason: string): ExampleResult {
  return { id: block.id, file: block.file, line: block.line, language: block.language, title: block.title, status: "skipped", reason, operations: [], checkedAgainst: [], code: block.code, findings: [], executions: [] };
}

function otherLanguageReason(block: CodeBlock): string {
  if (block.language === "json") return "JSON that is not a response sample";
  if (block.lang && ["bash", "sh", "shell", "zsh", "console", "terminal", ""].includes(block.lang)) return "shell without a curl or CLI call";
  return `language ${block.lang || "unlabeled"} is not checked`;
}

/** Check one docs source end to end. Pure of process exits; the command decides the exit code. */
export async function runDocsCheck(options: DocsCheckOptions): Promise<DocsCheckReport> {
  const notes: string[] = [];
  let crawl: CrawlStats | undefined;
  let pages = options.pages;
  if (!pages) {
    if (/^https?:\/\//i.test(options.source)) {
      const crawled = await crawlDocs(options.source, options.crawl);
      pages = crawled.pages;
      crawl = crawled.stats;
      if (crawl.limitHit) notes.push(`stopped at --max-pages ${options.crawl?.maxPages ?? 50}; more pages exist in scope`);
    } else pages = readLocalDocs(options.source);
  }
  const index: SpecIndex | undefined = options.spec ? buildSpecIndex(options.spec.ir, options.hosts, options.spec.text !== undefined ? specServers(options.spec.text) : undefined) : undefined;
  if (options.spec?.text) markDeclaredOpenObjects(options.spec.ir.schemas, options.spec.text);
  const tsSdks = options.tsSdks ?? [];
  const pySdks = options.pySdks ?? [];
  const cliName = options.cli?.name;
  const extracted = pages.map((page) => extractPage(page, { cliName }));
  const contexts = extracted.map((page): PageContext => ({ extracted: page, ops: [] }));

  const results = new Map<string, ExampleResult>();
  const httpToExecute: { block: CodeBlock; call: HttpCall; op: Operation; path: string }[] = [];
  const begin = (block: CodeBlock): ExampleResult => {
    const result: ExampleResult = { id: block.id, file: block.file, line: block.line, language: block.language, title: block.title, status: "ok", operations: [], checkedAgainst: [], code: block.code, findings: [], executions: [] };
    results.set(block.id, result);
    return result;
  };

  /** Per block: calls checked in full, and why others were only partly checked. A block with only partial checks is not ok. */
  const coverage = new Map<string, { full: number; partial: string[] }>();
  const cover = (block: CodeBlock, full: number, partial: string[] = []): void => {
    const entry = coverage.get(block.id) ?? { full: 0, partial: [] };
    entry.full += full;
    entry.partial.push(...partial);
    coverage.set(block.id, entry);
  };

  const checkCalls = (block: CodeBlock, result: ExampleResult, calls: HttpCall[], context: PageContext): number => {
    if (!index) return 0;
    let checked = 0;
    const foreign: string[] = [];
    for (const call of calls) {
      const outcome = checkHttpCall(index, call, block.code);
      if (outcome.skipped) {
        foreign.push(outcome.skipped);
        continue;
      }
      checked += 1;
      if (outcome.partial) cover(block, 0, [outcome.partial]);
      else cover(block, 1);
      if (!result.checkedAgainst.includes("spec")) result.checkedAgainst.push("spec");
      if (outcome.op) {
        const label = opLabel(outcome.op);
        if (!result.operations.includes(label)) result.operations.push(label);
        context.ops.push(outcome.op);
        if (outcome.matchedPath && (options.execute || options.baseUrl)) httpToExecute.push({ block, call, op: outcome.op, path: outcome.matchedPath });
      }
      result.findings.push(...outcome.issues.map((issue) => toFinding(block, issue, outcome.op ? opLabel(outcome.op) : undefined)));
    }
    if (!checked && foreign.length) result.reason = foreign[0];
    return checked;
  };

  const scriptInputs: { block: CodeBlock; context: PageContext }[] = [];
  const responseBlocks: { block: CodeBlock; context: PageContext; previous?: ExampleResult }[] = [];

  for (const context of contexts) {
    let lastRequest: ExampleResult | undefined;
    for (const block of context.extracted.blocks) {
      if (block.language === "curl" || block.language === "http") {
        const result = begin(block);
        const calls = block.language === "curl" ? parseCurlCalls(block.code) : parseHttpBlock(block.code);
        if (!calls.length) Object.assign(result, { status: "skipped", reason: `no ${block.language} request could be read` });
        else if (!index) Object.assign(result, { status: "skipped", reason: "no spec given" });
        else if (!checkCalls(block, result, calls, context)) Object.assign(result, { status: "skipped", reason: result.reason ?? "no request to this API" });
        lastRequest = result;
        continue;
      }
      if (block.language === "typescript" || block.language === "javascript") {
        begin(block);
        scriptInputs.push({ block, context });
        lastRequest = results.get(block.id);
        continue;
      }
      if (block.language === "python") {
        const result = begin(block);
        const script = readPythonScript(block.code);
        const calls = pythonHttpCalls(script, block.code);
        let checked = checkCalls(block, result, calls, context);
        const sdk = checkPythonSdkCalls(script, pySdks, block.code);
        cover(block, sdk.followed, sdk.unfollowed);
        if (sdk.sdkCalls) {
          checked += sdk.sdkCalls;
          result.checkedAgainst.push(`sdk:${sdk.sdk} (python)`);
        }
        result.findings.push(...sdk.issues.map((issue) => toFinding(block, issue)));
        if (!checked && !sdk.issues.length) {
          const pkg = script.imports.map((item) => item.module.split(".")[0]!).find((name) => !["os", "sys", "json", "requests", "httpx", "asyncio", "typing", "datetime", "base64", "pathlib", "time"].includes(name));
          Object.assign(result, { status: "skipped", reason: result.reason ?? (pkg && !pySdks.some((sdk) => sdk.packageName === pkg) ? `imports ${pkg}; no Python --sdk for it` : "no SDK or HTTP call found") });
        }
        lastRequest = result;
        continue;
      }
      if (block.language === "cli") {
        const result = begin(block);
        if (!options.cli?.index) {
          Object.assign(result, { status: "skipped", reason: `no --cli-source for ${cliName}` });
          continue;
        }
        const invocations = parseCliInvocations(block.code, options.cli.name);
        for (const invocation of invocations) result.findings.push(...checkCliInvocation(options.cli.index, invocation).map((issue) => toFinding(block, issue)));
        result.checkedAgainst.push(`cli:${options.cli.name}`);
        if (!invocations.length) Object.assign(result, { status: "skipped", reason: "no CLI call could be read" });
        continue;
      }
      if (block.language === "json" && block.role === "response") {
        const result = begin(block);
        responseBlocks.push({ block, context, previous: lastRequest });
        void result;
        continue;
      }
      results.set(block.id, skipped(block, otherLanguageReason(block)));
    }
  }

  if (scriptInputs.length) {
    const outcomes = checkScriptExamples(scriptInputs.map(({ block }) => ({ id: block.id, code: block.code, language: block.language as "typescript" | "javascript" })), tsSdks);
    for (const { block, context } of scriptInputs) {
      const result = results.get(block.id)!;
      const outcome = outcomes.get(block.id)!;
      let checked = checkCalls(block, result, outcome.httpCalls, context);
      if (outcome.sdkCalls && !outcome.skipped) {
        cover(block, outcome.sdkCalls);
        checked += outcome.sdkCalls;
        result.checkedAgainst.push(`sdk:${outcome.sdk} (${block.language})`);
      }
      result.findings.push(...outcome.issues.map((issue) => toFinding(block, issue)));
      if (!checked && !outcome.issues.length) {
        const external = outcome.imported.filter((spec) => !spec.startsWith(".") && !spec.startsWith("node:"));
        Object.assign(result, {
          status: "skipped",
          reason: outcome.skipped ?? result.reason ?? (external.length && !outcome.sdk ? `imports ${external.join(", ")}; no TypeScript --sdk for it` : "no SDK or HTTP call found"),
        });
      }
    }
  }

  for (const { block, context, previous } of responseBlocks) {
    const result = results.get(block.id)!;
    if (!index) {
      Object.assign(result, { status: "skipped", reason: "no spec given" });
      continue;
    }
    if (block.status !== undefined && block.status >= 300) {
      Object.assign(result, { status: "skipped", reason: `error response sample (${block.status})` });
      continue;
    }
    let op: Operation | undefined;
    const fromPrevious = previous && previous.file === block.file && previous.operations.length === 1 ? previous.operations[0] : undefined;
    if (fromPrevious) op = index.ops.find((candidate) => opLabel(candidate) === fromPrevious);
    const distinct = [...new Set(context.ops)];
    if (!op && distinct.length === 1) op = distinct[0];
    const pageEndpoint = context.extracted.pageEndpoint;
    if (!op && pageEndpoint) {
      const route = routeDocPath(index, pageEndpoint.method, pageEndpoint.path.replace(/^https?:\/\/[^/]+/, ""));
      if (route.kind === "match") op = route.op;
    }
    if (!op) {
      Object.assign(result, { status: "skipped", reason: "response sample with no single request on the page to tie it to" });
      continue;
    }
    let value: unknown;
    try {
      value = parseJsonLoose(block.code);
    } catch {
      Object.assign(result, { status: "skipped", reason: "response sample is not JSON" });
      continue;
    }
    if (looksLikeErrorBody(value)) {
      Object.assign(result, { status: "skipped", reason: "error response sample" });
      continue;
    }
    result.operations.push(opLabel(op));
    result.checkedAgainst.push("spec");
    for (const miss of checkResponseValue(value, op.success, index.ir.schemas)) {
      const key = miss.path.at(-1)!;
      const at = block.code.indexOf(`"${key}"`);
      result.findings.push({
        kind: "unknown-response-field",
        severity: "error",
        file: block.file,
        line: block.line + (at === -1 ? 0 : lineOfOffset(block.code, at)),
        language: "json",
        operation: opLabel(op),
        message: `response field ${miss.path.join(".")} is not in the ${opLabel(op)} response schema${miss.suggestion ? `; did you mean ${miss.suggestion}?` : ""}`,
        found: miss.path.join("."),
        expected: miss.suggestion,
        edits: at !== -1 && miss.suggestion ? [{ start: at, end: at + key.length + 2, text: `"${miss.suggestion}"` }] : undefined,
        blockId: block.id,
      });
    }
  }

  const prose: Finding[] = [];
  let paramDocs = 0;
  if (index) {
    for (const context of contexts) {
      const seen = new Set<string>();
      for (const mention of context.extracted.endpoints) {
        const url = /^https?:\/\//.test(mention.path) ? new URL(mention.path.replace(/[{}]/g, (c) => encodeURIComponent(c))) : undefined;
        if (url && !hostIsApi(index, url.host)) continue;
        const path = url ? decodeURIComponent(url.pathname) : mention.path;
        const key = `${mention.method} ${path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const route = routeDocPath(index, mention.method, path);
        const swallowed = route.kind === "none" ? undefined : swallowedSegment(index, route.kind === "match" ? route.op.path : route.template, route.path);
        if (swallowed) {
          prose.push({ kind: "unknown-endpoint", severity: "warning", file: mention.file, line: mention.line, language: "prose", message: swallowedMessage(mention.method, path, swallowed), found: key });
          continue;
        }
        if (route.kind === "match") {
          if (mention.source !== "prose") context.ops.push(route.op);
          continue;
        }
        prose.push({
          kind: route.kind === "none" ? "unknown-endpoint" : "wrong-method",
          severity: "error",
          file: mention.file,
          line: mention.line,
          language: "prose",
          message: route.kind === "none"
            ? `${key} is named in the docs but is not in the spec${route.nearest ? `; closest is ${route.nearest.method} ${route.nearest.path}` : ""}`
            : `${route.template} does not accept ${mention.method}; the spec declares ${route.allowed.join(", ")}`,
          found: key,
          expected: route.kind === "none" ? (route.nearest ? `${route.nearest.method} ${route.nearest.path}` : undefined) : route.allowed.join(", "),
        });
      }
      const distinct = [...new Set(context.ops)];
      for (const param of context.extracted.params) {
        const op = opForParam(index, param, distinct);
        if (!op || param.nested || param.location === "header" || sdkOnly(param)) continue;
        paramDocs += 1;
        const finding = checkParamDoc(index, op, param);
        if (finding) prose.push(finding);
      }
    }
  }

  if (httpToExecute.length) {
    let server: ServeHandle | undefined;
    try {
      const target = options.baseUrl
        ? { kind: "live" as const, baseUrl: options.baseUrl, token: options.token }
        : await (async () => {
          server = await startReferenceServer(options.spec!.ir, 0);
          return { kind: "reference" as const, baseUrl: server.url, token: REFERENCE_EXECUTION_TOKEN };
        })();
      for (const { block, call, op, path } of httpToExecute) {
        const result = results.get(block.id)!;
        if (result.findings.some((finding) => finding.severity === "error")) {
          result.executions.push({ target: target.kind, method: call.method, url: path, note: "not sent: static check already failed" });
          continue;
        }
        const { result: execution, issue } = await executeCall(target, options.spec!.ir, call, op, path);
        result.executions.push(execution);
        if (issue) result.findings.push(toFinding(block, issue, opLabel(op)));
      }
    } finally {
      if (server) await (server as ServeHandle).close();
    }
  }

  const examples = [...results.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  for (const example of examples) {
    if (example.status === "skipped") continue;
    const covered = coverage.get(example.id);
    if (!example.findings.length && covered && !covered.full && covered.partial.length) {
      // Nothing was wrong in what could be read, but the interesting part could not be read: not a pass.
      Object.assign(example, { status: "skipped", reason: covered.partial[0] });
      continue;
    }
    if (example.findings.length) {
      example.status = "drift";
      const edits = example.findings.flatMap((finding) => finding.edits ?? []);
      if (edits.length) example.corrected = applyEdits(example.code, edits);
    }
  }
  const unmatchedHost = index ? foreignHost(examples, index) : undefined;
  if (unmatchedHost) {
    notes.push(`${unmatchedHost.skipped} of ${unmatchedHost.requests} curl and HTTP examples call ${unmatchedHost.host}, which no spec server names, so they were not checked. If it is this API, rerun with --host ${unmatchedHost.host}`);
  }
  const all = [...examples.flatMap((example) => example.findings), ...prose];
  const checked = examples.filter((example) => example.status !== "skipped").length;
  if (!index) notes.push("no spec given: curl, HTTP and response samples were not checked");
  if (!tsSdks.length) notes.push("no TypeScript --sdk given: TypeScript and JavaScript SDK calls were not checked");
  if (!pySdks.length) notes.push("no Python --sdk given: Python SDK calls were not checked");
  return {
    version: 1,
    source: options.source,
    spec: options.spec?.path,
    sdks: [...tsSdks.map((sdk) => `${sdk.name} (ts: ${sdk.entry})`), ...pySdks.map((sdk) => `${sdk.packageName} (python: ${sdk.root})`)],
    cli: cliName,
    counts: {
      pages: pages.length,
      examples: examples.length,
      checked,
      ok: examples.filter((example) => example.status === "ok").length,
      drift: examples.filter((example) => example.status === "drift").length,
      skipped: examples.filter((example) => example.status === "skipped").length,
      paramDocs,
      findings: all.length,
      errors: all.filter((finding) => finding.severity === "error").length,
      warnings: all.filter((finding) => finding.severity === "warning").length,
    },
    examples,
    prose,
    crawl,
    ...(unmatchedHost ? { unmatchedHost } : {}),
    notes,
  };
}

/**
 * The one host most request examples call when no spec server names it: a
 * templated or missing `servers` entry, or docs that use a different domain.
 * Reported when the spec has no literal host, or when that host takes more
 * than half of the curl and HTTP examples, so a silent skip cannot pass as green.
 */
function foreignHost(examples: ExampleResult[], index: SpecIndex): DocsCheckReport["unmatchedHost"] {
  const requests = examples.filter((example) => example.language === "curl" || example.language === "http");
  const counts = new Map<string, number>();
  for (const example of requests) {
    const host = example.status === "skipped" ? /^calls (\S+), not the spec server$/.exec(example.reason ?? "")?.[1] : undefined;
    if (host) counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!top) return undefined;
  if (index.concreteHost && top[1] * 2 <= requests.length) return undefined;
  return { host: top[0], skipped: top[1], requests: requests.length };
}

/** `{"statusCode": 422, "message": ...}` and friends: an error sample, not the success shape. */
function looksLikeErrorBody(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value as object).map((key) => key.toLowerCase());
  const status = keys.some((key) => ["statuscode", "status_code", "code", "error", "errors", "error_code", "type"].includes(key));
  const message = keys.some((key) => ["message", "detail", "error_description", "title"].includes(key));
  return status && message && keys.length <= 5;
}

/** Fields the docs say exist only in one SDK (`react`, "Only available in the Node.js SDK") are not HTTP fields. */
function sdkOnly(param: ParamDoc): boolean {
  return /\bonly (available|supported|works) (in|with|for|on) the [\w. ]*sdk\b|\bsdk[- ]only\b/i.test(param.description ?? "");
}

function opForParam(index: SpecIndex, param: ParamDoc, pageOps: Operation[]): Operation | undefined {
  if (param.endpoint) {
    const url = /^https?:\/\//.test(param.endpoint.path) ? param.endpoint.path.replace(/^https?:\/\/[^/]+/, "") : param.endpoint.path;
    const route = routeDocPath(index, param.endpoint.method, url);
    if (route.kind === "match") return route.op;
    return undefined;
  }
  return pageOps.length === 1 ? pageOps[0] : undefined;
}

function checkParamDoc(index: SpecIndex, op: Operation, param: ParamDoc): Finding | undefined {
  const schemas = index.ir.schemas;
  const label = opLabel(op);
  const base = { file: param.file, line: param.line, language: "prose" as const, operation: label };
  const leaf = param.name.split(/\.|\[\]\.?/).filter(Boolean).at(-1)!;
  const bodyView = objectView(op.body, schemas);
  const bodyAll = allFieldNames(op.body, schemas);
  const responseAll = allFieldNames(op.success, schemas);
  const query = op.queryParams.map((p) => p.name);
  const path = op.pathParams.map((p) => p.name);
  const headers = op.headerParams.map((p) => p.name.toLowerCase());
  if (param.location === "header" || param.nested || sdkOnly(param)) return undefined;
  if (param.location === "response") {
    if (responseAll.has(leaf) || !objectView(op.success, schemas)?.closed && !responseAll.size) return undefined;
    if (!responseAll.size) return undefined;
    const suggestion = nearestName(leaf, responseAll);
    return { ...base, kind: "unknown-response-field", severity: "error", message: `documented response field ${param.name} is not in the ${label} response schema${suggestion ? `; did you mean ${suggestion}?` : ""}`, found: param.name, expected: suggestion };
  }
  if (param.location === "path") {
    // Docs often rename path parameters (`id` for `email_id`) or document alternatives (`id` or `email`); only a
    // path parameter on a route with none is drift.
    if (path.length) return undefined;
    return { ...base, kind: "unknown-param", severity: "warning", message: `documented path parameter ${param.name}, but ${label} has no path parameters`, found: param.name };
  }
  if (param.location === "query") {
    if (query.includes(leaf)) return requiredMismatch(base, param, op.queryParams.find((p) => p.name === leaf)!.required);
    const suggestion = nearestName(leaf, query);
    return { ...base, kind: "unknown-param", severity: "error", message: `documented query parameter ${param.name} is not declared for ${label}${suggestion ? `; did you mean ${suggestion}?` : ""}`, found: param.name, expected: suggestion };
  }
  if (param.location === "body") {
    if (!op.body) return { ...base, kind: "unknown-field", severity: "error", message: `documented body field ${param.name}, but ${label} takes no request body`, found: param.name };
    if (!param.nested && bodyView?.properties[leaf]) return requiredMismatch(base, param, bodyView.required.includes(leaf));
    if (bodyAll.has(leaf) || !bodyView?.closed) return undefined;
    const suggestion = nearestName(leaf, param.nested ? bodyAll : Object.keys(bodyView.properties));
    return { ...base, kind: "unknown-field", severity: "error", message: `documented body field ${param.name} is not in the ${label} request schema${suggestion ? `; did you mean ${suggestion}?` : ""}`, found: param.name, expected: suggestion };
  }
  // No location stated: accept a match anywhere in the request.
  if (query.includes(leaf) || path.includes(leaf) || bodyAll.has(leaf) || headers.includes(leaf.toLowerCase())) {
    if (!param.nested && bodyView?.properties[leaf]) return requiredMismatch(base, param, bodyView.required.includes(leaf));
    return undefined;
  }
  if (responseAll.has(leaf)) return undefined;
  if (!bodyView?.closed && op.body) return undefined;
  const suggestion = nearestName(leaf, [...query, ...path, ...bodyAll]);
  return { ...base, kind: "unknown-param", severity: "error", message: `documented parameter ${param.name} is not in the ${label} request${suggestion ? `; did you mean ${suggestion}?` : ""}`, found: param.name, expected: suggestion };
}

function requiredMismatch(base: Pick<Finding, "file" | "line" | "language" | "operation">, param: ParamDoc, specRequired: boolean): Finding | undefined {
  if (param.required === undefined || param.required === specRequired) return undefined;
  return {
    ...base,
    kind: "required-mismatch",
    severity: "warning",
    message: `the docs mark ${param.name} ${param.required ? "required" : "optional"}; the spec marks it ${specRequired ? "required" : "optional"}`,
    found: param.required ? "required" : "optional",
    expected: specRequired ? "required" : "optional",
  };
}
