// The docs model: every code block of a site classified, lowered to the request it shows, and bound to an
// operation (design PR 9 section 4.4). buildDocsModel is a thin loop: each fetched page goes through the
// platform adapter (extractPage), and modelFromExtractions does the work on the raw blocks, so it can be
// driven from adapter output or from hand-written extractions alike.
import { createHash } from "node:crypto";
import { LANGUAGES, type LanguageId } from "../lang.js";
import { parseOperationKey, type OperationKey } from "../match/key.js";
import { fromMatches } from "../read/eval/program.js";
import type { RequestFact, SdkModel } from "../read/model.js";
import type { SpecView } from "../read/spec-view.js";
import { extractPage } from "./adapters/index.js";
import { htmlParserReady } from "./adapters/html.js";
import type { FetchedPage, PageExtraction, RawBlock } from "./adapters/types.js";
import { bindGroups, idSlotsOf, operationFor } from "./bind.js";
import { parseFenceContract } from "./fence.js";
import { findHoles, holeTable, type HoleTable } from "./holes.js";
import { classifyHost, hostName, inferApiHosts, strongestHost, type HostContext } from "./hosts.js";
import { lowerCli } from "./lower/cli-call.js";
import { lowerCurl } from "./lower/curl.js";
import { lowerHttp } from "./lower/http.js";
import { responseReadsOf } from "./lower/reads.js";
import { lowerResponse } from "./lower/response.js";
import { lowerSdkBatch } from "./lower/sdk-call.js";
import { readHttpSnippet, readOutOfScopeSnippet } from "./readers/http/index.js";
import type { BlockKind, CliCall, DocBlock, DocsModel, EndpointRef, HostClass, Lowered, PageRef, Platform, SiteManifest, TabGroup, WireCall } from "./types.js";
import type { SurfaceEntry, SurfaceInventory } from "../surface-audit/types.js";
import { cliEntryOf, commandTree } from "./judge/cli.js";

export interface ModelInputs {
  site: SiteManifest;
  pages: AsyncIterable<FetchedPage>;
  spec?: SpecView;
  hosts?: readonly string[];
  sdks: ReadonlyArray<{ name: string; language: LanguageId; model?: SdkModel }>;
  cliBins: readonly string[];
  /** The CLI's inventory (--cli-source): a documented CLI call resolves to the operation its command reaches. */
  cliInventory?: SurfaceInventory;
  scratch: string;
}

/** One page as an adapter returned it. */
export interface ExtractedPage {
  page: PageRef;
  extraction: PageExtraction & { adapter: Platform; ok: boolean };
}

export type ModelCore = Omit<ModelInputs, "pages">;

// ---------------------------------------------------------------------------
// Identity

function hex16(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

/** "db_" + first 16 hex of sha256 over [page, headingPath, tab label, flavor, ordinal]. No line, no code text. */
export function blockId(page: string, headingPath: readonly string[], tab: RawBlock["tab"], ordinal: number): string {
  return `db_${hex16([page, headingPath, tab?.label ?? "", tab?.flavor ?? "", ordinal])}`;
}

// ---------------------------------------------------------------------------
// Syntax and language

const LANGUAGE_ALIASES: Record<string, LanguageId> = {
  ts: "ts", typescript: "ts", tsx: "ts", mts: "ts",
  js: "js", javascript: "js", jsx: "js", node: "js", nodejs: "js", "node.js": "js", mjs: "js", cjs: "js",
  py: "python", python: "python", python3: "python", py3: "python",
  go: "go", golang: "go",
  java: "java",
  php: "php",
  rb: "ruby", ruby: "ruby",
  cs: "csharp", csharp: "csharp", "c#": "csharp", dotnet: "csharp", ".net": "csharp",
};
const CURL_LANGS = new Set(["curl"]);
const SHELL_LANGS = new Set(["bash", "sh", "shell", "zsh", "console", "terminal", "shell-session", "shellsession", "fish", "cli"]);
const JSON_LANGS = new Set(["json", "jsonc", "json5"]);
/** Languages with no LanguageId: lowered as language-out-of-scope and counted apart (design 9, X7). */
const OTHER_CODE = new Set([
  "rust", "rs", "swift", "kotlin", "kt", "elixir", "ex", "exs", "dart", "cpp", "c++", "c", "scala", "clojure", "perl", "r", "lua",
  "objective-c", "objc", "haskell", "fsharp", "f#", "vb", "vbnet", "groovy", "erlang", "crystal", "zig", "ocaml", "powershell", "ps1",
]);

export function languageOf(lang: string): LanguageId | undefined {
  const id = LANGUAGE_ALIASES[lang];
  return id && LANGUAGES.some((info) => info.id === id) ? id : undefined;
}

function firstLine(code: string): string {
  return code.split("\n").find((line) => line.trim() && !/^\s*#/.test(line))?.trim() ?? "";
}

/** Syntax from the fence token, then from the first non-blank line. */
export function syntaxOf(lang: string, code: string): DocBlock["syntax"] {
  const line = firstLine(code).replace(/^\$\s+/, "");
  const curlFirst = /^(?:[A-Za-z_]\w*=\S*\s+)*(?:sudo\s+)?curl\b/.test(line);
  if (CURL_LANGS.has(lang)) return "curl";
  if (SHELL_LANGS.has(lang)) return curlFirst ? "curl" : "shell";
  if (lang === "http") return "http";
  if (JSON_LANGS.has(lang)) return "json";
  if (LANGUAGE_ALIASES[lang] || OTHER_CODE.has(lang)) return "code";
  if (lang) return "text";
  if (curlFirst) return "curl";
  if (/^[A-Z]+\s+\S+(\s+HTTP\/[\d.]+)?$/.test(line)) return "http";
  if (/^[{[]/.test(line)) return "json";
  if (/^\$\s/.test(firstLine(code))) return "shell";
  return "text";
}

// ---------------------------------------------------------------------------
// Kind

const INSTALL_LINE = new RegExp(
  [
    String.raw`^(?:sudo\s+)?(?:npm|pnpm|yarn|bun|npx\s+jsr|pip3?|pipx|uv|poetry|composer|gem|bundle|mvn|gradle|brew|cargo|deno)\b`,
    String.raw`^(?:sudo\s+)?go\s+(?:get|install|mod)\b`,
    String.raw`^(?:sudo\s+)?dotnet\s+(?:add|tool\s+install)\b`,
    String.raw`^(?:sudo\s+)?(?:python3?\s+-m\s+pip)\b`,
    String.raw`^(?:sudo\s+)?curl\b.*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b`,
  ].join("|"),
);

/** Every command line is a package manager call (npm install, pip install, go get, curl ... | sh). */
export function isInstall(code: string): boolean {
  const lines = code
    .replace(/\\\r?\n/g, " ")
    .split("\n")
    .map((line) => line.trim().replace(/^[$>]\s+/, ""))
    .filter((line) => line && !line.startsWith("#") && !line.startsWith("//"));
  return lines.length > 0 && lines.every((line) => INSTALL_LINE.test(line));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The text of a block names an API host or imports a given SDK package (case-insensitive). */
function namesApi(code: string, apiHosts: readonly string[], packages: readonly string[]): boolean {
  const lower = code.toLowerCase();
  if (apiHosts.some((host) => host && lower.includes(host.toLowerCase()))) return true;
  return packages.some((name) => {
    const pkg = escapeRegExp(name.toLowerCase());
    return new RegExp(String.raw`(["'/<]${pkg}["'/>]|\b(?:import|from|require|use|using|include)\b[\s(]*["']?${pkg}\b)`, "i").test(lower);
  });
}

// ---------------------------------------------------------------------------
// The core

interface Pending {
  block: Omit<DocBlock, "kind" | "hostClass" | "lowered" | "holes"> & { lowered: Lowered[] };
  table: HoleTable;
  raw: RawBlock;
  page: PageRef;
}

function responseHint(raw: RawBlock): boolean {
  const said = [raw.title, raw.tab?.label, raw.headingPath.at(-1)].filter((text): text is string => !!text);
  return said.some((text) => /\b(response|responses|returns?|result|output)\b/i.test(text)) || said.some((text) => /^\s*[1-5]\d{2}\b/.test(text));
}

function isCall(lowered: readonly Lowered[]): boolean {
  return lowered.some((item) => item.kind === "wire" || item.kind === "sdk" || item.kind === "cli");
}

/** The prose sentence an adapter kept before a block. */
function proseOf(raw: RawBlock): string | undefined {
  return raw.proseBefore;
}

/**
 * Classify, lower and bind the raw blocks of already extracted pages. buildDocsModel feeds it from the adapters; a test
 * feeds it hand-written extractions.
 */
export async function modelFromExtractions(pages: AsyncIterable<ExtractedPage> | Iterable<ExtractedPage>, core: ModelCore): Promise<DocsModel> {
  const started = performance.now();
  const pending: Pending[] = [];
  const groupsRaw: Array<{ page: PageRef; source: TabGroup["source"]; operation?: OperationKey; members: number[] }> = [];
  const extraction: DocsModel["extraction"] = [];
  const params: DocsModel["params"] = [];
  const endpoints: EndpointRef[] = [];
  const pageEndpoints = new Map<string, EndpointRef>();
  const pageOperations = new Map<string, EndpointRef[]>();
  const pageRefs: PageRef[] = [];
  const proseById = new Map<string, string>();

  for await (const { page, extraction: extracted } of pages) {
    pageRefs.push(page);
    const ordinals = new Map<string, number>();
    let count = 0;
    for (const group of extracted.groups) {
      const members: number[] = [];
      for (const raw of group.blocks) {
        const key = JSON.stringify([raw.headingPath, raw.tab?.label ?? ""]);
        const ordinal = ordinals.get(key) ?? 0;
        ordinals.set(key, ordinal + 1);
        const lang = raw.lang.trim().toLowerCase().split(/[\s,{]/, 1)[0] ?? "";
        const language = languageOf(lang);
        const syntax = syntaxOf(lang, raw.code);
        const id = blockId(page.url, raw.headingPath, raw.tab, ordinal);
        const prose = proseOf(raw);
        if (prose) proseById.set(id, prose);
        members.push(pending.length);
        pending.push({
          block: {
            id,
            legacyId: `${page.url}:${raw.line ?? 0}`,
            anchor: { page: page.url, headingPath: [...raw.headingPath], ordinal, ...(raw.tab ? { tab: { ...raw.tab } } : {}), ...(raw.line !== undefined ? { line: raw.line } : {}), rendition: raw.rendition },
            lang,
            ...(language ? { language } : {}),
            syntax,
            ...(raw.title !== undefined ? { title: raw.title } : {}),
            code: raw.code,
            contract: parseFenceContract(raw.info, raw.commentBefore, raw.title, raw.code),
            lowered: [],
          },
          table: holeTable(raw.code, findHoles(raw.code, syntax)),
          raw,
          page,
        });
        count += 1;
      }
      groupsRaw.push({ page, source: group.source, ...(group.operation ? { operation: group.operation } : {}), members });
    }
    extraction.push({ page: page.url, adapter: extracted.adapter, blocks: count, ...(extracted.platformCount !== undefined ? { platformCount: extracted.platformCount } : {}), ok: extracted.ok, ...(extracted.notes.length ? { note: extracted.notes.join("; ") } : {}) });
    params.push(...extracted.params);
    endpoints.push(...extracted.endpoints);
    if (extracted.pageEndpoint) {
      pageEndpoints.set(page.url, extracted.pageEndpoint);
      if (!extracted.endpoints.includes(extracted.pageEndpoint)) endpoints.push(extracted.pageEndpoint);
    }
    pageOperations.set(page.url, extracted.endpoints);
  }

  // Lowering: shell, curl and raw HTTP now; code in one batch per language family; JSON last, since a sample that
  // follows a request is a response.
  const code: number[] = [];
  for (const [index, item] of pending.entries()) {
    const { syntax, code: text, language, lang } = item.block;
    if (syntax === "curl" || syntax === "shell") {
      const calls: Lowered[] = [...lowerCurl(text, item.table), ...lowerCli(text, core.cliBins, item.table)];
      item.block.lowered = calls.length ? calls.sort((a, b) => ("span" in a && "span" in b ? a.span.start - b.span.start : 0)) : [{ kind: "none", reason: "no-call-found", detail: "shell without a curl or CLI call" }];
    } else if (syntax === "http") {
      const calls = lowerHttp(text, item.table);
      item.block.lowered = calls.length ? calls : [{ kind: "none", reason: "parse-failed", detail: "no HTTP request line" }];
    } else if (syntax === "code" && language) {
      code.push(index);
    } else if (syntax === "code") {
      // A language with no LanguageId is read only by a raw-HTTP template written for it (Swift URLSession).
      const read = readOutOfScopeSnippet(text, lang);
      item.block.lowered = read ? [read] : [{ kind: "none", reason: "language-out-of-scope", detail: `${lang} has no LanguageId` }];
    } else if (syntax === "text") {
      item.block.lowered = [{ kind: "none", reason: "no-call-found", detail: lang ? `${lang} is not code` : "unlabeled text" }];
    }
  }
  const sdks = core.sdks;
  const lowered = await lowerSdkBatch(
    code.map((index) => ({ code: pending[index]!.block.code, language: pending[index]!.block.language!, holes: pending[index]!.table })),
    { packages: sdks, scratch: core.scratch },
  );
  // An SDK method resolves to the SDK's own route template (POST /contacts/{email}/segments/{segmentId}); with a
  // spec, the call names the spec operation that template matches, so judges and claims key it as the binder does.
  const specKey = (call: Lowered): Lowered => {
    if (call.kind !== "sdk" || !call.resolved?.operation || !core.spec) return call;
    const parsed = parseOperationKey(call.resolved.operation);
    const key = parsed ? operationFor(parsed.method, parsed.path, undefined, { table: core.spec.table, basePaths: core.spec.basePaths }) : undefined;
    return key && key !== call.resolved.operation ? { ...call, resolved: { ...call.resolved, operation: key } } : call;
  };
  // A CLI call resolves through the CLI's inventory: the command's entry, the one request it reaches, the spec
  // operation that request matches. An entry that reaches no request, or several, resolves to none.
  const cliTree = core.cliInventory && core.cliBins[0] ? commandTree(core.cliInventory, core.cliBins[0]) : undefined;
  const delegated = (entry: SurfaceEntry): RequestFact[] | undefined => {
    // An entry that delegates to an SDK the run was given reaches what that SDK method reaches: resend-cli's
    // "api-keys create" calls resend.apiKeys.create, and the CLI's own request list also holds its login exchange.
    if (!entry.delegates) return undefined;
    const sdk = core.sdks.find((item) => item.model?.label === entry.delegates!.sibling)?.model;
    const path = entry.delegates.callPath;
    const method = sdk?.methods.find((item) => item.callPath === path || item.callPath === path.split(".").slice(1).join("."));
    if (!sdk || !method) return undefined;
    return method.requests.map((id) => sdk.requests.find((fact) => fact.id === id)).filter((fact) => fact !== undefined);
  };
  const cliKey = (call: CliCall): CliCall => {
    const entry = cliTree ? cliEntryOf(cliTree, call) : undefined;
    if (!entry || !core.cliInventory) return call;
    const facts = delegated(entry) ?? entry.requests.map((id) => core.cliInventory!.model.requests.find((fact) => fact.id === id)).filter((fact) => fact !== undefined);
    const shapes = new Set(facts.map((fact) => fact.shape));
    const fact = shapes.size === 1 ? facts[0] : undefined;
    const operation = fact && core.spec ? operationFor(fact.verb, fact.pathTemplate, undefined, { table: core.spec.table, basePaths: core.spec.basePaths }) : undefined;
    return { ...call, resolved: { entry: entry.name, ...(operation ? { operation } : {}) } };
  };
  for (const item of pending) item.block.lowered = item.block.lowered.map((call) => (call.kind === "cli" ? cliKey(call) : call));
  const withReads = (calls: Lowered[], block: { code: string; language?: LanguageId }): Lowered[] =>
    calls.map(specKey).map((call) => {
      if ((call.kind !== "wire" && call.kind !== "sdk") || !block.language) return call;
      const reads = responseReadsOf(block.code, block.language, call.span, call.kind);
      return reads.length ? { ...call, responseReads: reads } : call;
    });
  code.forEach((index, at) => {
    const item = pending[index]!;
    const found = lowered[at] ?? [];
    if (isCall(found)) {
      item.block.lowered = withReads(found.filter((call) => call.kind !== "none"), item.block);
      return;
    }
    const read = readHttpSnippet(item.block.code, item.block.language);
    if (read.kind === "wire") {
      item.block.lowered = withReads([read], item.block);
      return;
    }
    const failed = found.find((call) => call.kind === "none" && call.reason === "parse-failed");
    const noFrontend = found.some((call) => call.kind === "none" && call.reason === "no-call-found");
    item.block.lowered = [failed ?? (noFrontend ? read : { kind: "none", reason: "no-call-found", detail: "no SDK or HTTP call found" })];
  });
  for (const [index, item] of pending.entries()) {
    if (item.block.syntax !== "json") continue;
    const previous = index > 0 ? pending[index - 1] : undefined;
    const follows = previous !== undefined && previous.page === item.page && isCall(previous.block.lowered);
    if (responseHint(item.raw) || follows) {
      item.block.lowered = [lowerResponse(item.block.code, item.raw.title ?? item.raw.tab?.label)];
    } else {
      item.block.lowered = [{ kind: "none", reason: "no-call-found", detail: "JSON that is not marked as a response" }];
    }
  }

  // Hosts: the user's, the spec's, else inferred from reference pages (all pages when none is marked reference).
  const specServers = core.spec?.baseUrl ? [hostName(core.spec.baseUrl)] : [];
  let apiHosts = [...new Set([...(core.hosts ?? []).map(hostName), ...specServers])].filter(Boolean);
  if (!apiHosts.length) {
    const reference = new Set(pageRefs.filter((page) => page.kind.startsWith("reference")).map((page) => page.url));
    const view = (only?: Set<string>) => pending.filter((item) => !only || only.has(item.page.url)).map((item) => ({ lowered: item.block.lowered }) as DocBlock);
    apiHosts = inferApiHosts(view(reference.size ? reference : undefined));
  }
  const context: HostContext = { apiHosts, specServers, userHosts: core.hosts ?? [] };
  const packages = sdks.map((sdk) => sdk.name);
  const apiNames = new Set(
    [...packages, ...apiHosts.map((host) => host.split(".").slice(-2, -1)[0] ?? ""), ...(core.spec?.title ? [core.spec.title.split(/\s+/)[0]!] : [])]
      .map((name) => name.toLowerCase())
      .filter((name) => name.length >= 3),
  );
  const sdkIsApi = (pkg: string) => packages.some((name) => fromMatches(pkg, name) || pkg.split(/[/.@-]/).includes(name)) || pkg.toLowerCase().split(/[/.@-]/).some((part) => apiNames.has(part));

  const blocks: DocBlock[] = pending.map((item) => {
    const { block } = item;
    const classes: HostClass[] = [];
    for (const call of block.lowered) {
      if (call.kind === "wire") classes.push(classifyHost(call.host, context));
      if (call.kind === "sdk") classes.push(sdkIsApi(call.package) ? "api" : "third-party");
      if (call.kind === "cli") classes.push("api");
    }
    const unreadable = block.lowered.every((call) => call.kind === "none");
    const named = unreadable && namesApi(block.code, apiHosts, packages);
    const hostClass: HostClass = strongestHost(classes) ?? (named ? "api" : "unknown");
    let kind: BlockKind;
    if (block.lowered.some((call) => call.kind === "response")) kind = "response-sample";
    else if ((block.syntax === "shell" || block.syntax === "curl" || block.syntax === "text") && isInstall(block.code)) kind = "install";
    else if (classes.length && (hostClass === "api" || hostClass === "unknown")) kind = "api";
    else if (named) kind = "api";
    else if (classes.length) kind = "app-code";
    else if (block.syntax === "code" && block.lowered.every((call) => call.kind === "none" && call.reason === "no-call-found")) kind = "app-code";
    else kind = "other";
    return { ...block, kind, hostClass, holes: [...item.table.holes] };
  });

  const tabGroups: TabGroup[] = groupsRaw.map((group) => {
    const members = group.members.map((index) => blocks[index]!);
    return {
      id: `tg_${hex16(["tab-group", members.map((block) => block.id)])}`,
      page: group.page.url,
      headingPath: [...(members[0]?.anchor.headingPath ?? [])],
      blocks: members,
      source: group.source,
      ...(group.operation ? { operation: group.operation } : {}),
    };
  });
  // Where the site's own request examples put ids: a plain word there names a route the spec lacks (bind.ts).
  const idSlots = idSlotsOf(
    blocks.filter((block) => block.hostClass !== "third-party" && block.hostClass !== "localhost").flatMap((block) => block.lowered.filter((call): call is WireCall => call.kind === "wire")),
    core.spec?.table,
  );
  const groups = bindGroups(
    tabGroups.filter((group) => group.blocks.length > 0),
    {
      ...(core.spec ? { table: core.spec.table } : {}),
      basePaths: core.spec?.basePaths ?? [],
      idSlots,
      pageEndpoints,
      pageOperations,
      prose: (block) => proseById.get(block.id),
    },
  );

  const outOfScope = blocks.filter((block) => block.lowered.some((call) => call.kind === "none" && call.reason === "language-out-of-scope")).length;
  return {
    schema: "lockstep.docs-model/v1",
    site: core.site,
    groups,
    blocks,
    params,
    endpoints,
    extraction,
    apiHosts,
    ...(idSlots.size ? { idSlots: [...idSlots].sort() } : {}),
    stats: {
      pages: pageRefs.length,
      blocks: blocks.length,
      apiRelevant: blocks.filter((block) => block.kind === "api").length,
      lowered: blocks.filter((block) => block.lowered.some((call) => call.kind !== "none")).length,
      outOfScopeLanguage: outOfScope,
      ms: Math.round(performance.now() - started),
    },
  };
}

/** For each fetched page: the platform adapter, then the classify, lower and bind core. */
export async function buildDocsModel(inputs: ModelInputs): Promise<DocsModel> {
  const { pages, ...core } = inputs;
  async function* extracted(): AsyncIterable<ExtractedPage> {
    for await (const page of pages) {
      // parse5 loads with the first page that has an HTML rendition (docs/adapters/html.ts).
      if (page.renditions.some((rendition) => rendition.rendition === "html" || /html/i.test(rendition.contentType) || /^\s*</.test(rendition.text))) await htmlParserReady();
      yield { page: page.ref, extraction: extractPage(page, inputs.site) };
    }
  }
  return modelFromExtractions(extracted(), core);
}
