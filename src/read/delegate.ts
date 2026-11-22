// SDK delegation: a CLI or an MCP server that calls its company's own SDK sends what that SDK sends.
// The source's manifests name the SDK package (dependenciesOf in files.ts); each call path on the SDK
// client found in the source (client.customers.create, stripe.Customer.create, xero.accountingApi.getQuote)
// is looked up in the sibling SdkModel's MethodNode list. A hit copies the sibling's request facts with
// the call site in front of their via chain, keeping the sibling's provenance. A call on the SDK client
// that names no method of the sibling is listed as unresolved and counted as an unread site.
// Lexical: imports, assignments and call chains read over code with strings and comments blanked.
import { readFileSync } from "node:fs";
import type { LanguageId } from "../lang.js";
import { regionOf, type ProducerOutput } from "./assemble.js";
import type { SourceFile } from "./files.js";
import { hasNameGuess, requestId, type MethodNode, type RequestFact, type SdkModel, type SourceRef, type UnreadSite } from "./model.js";
import { lexSource } from "./lex.js";
import { commandIndex, type CliCommand } from "./tables.js";

export interface DelegationResult extends ProducerOutput {
  /** Calls into a sibling SDK that did not resolve to a method of its model. */
  unresolved: Array<{ at: SourceRef; callPath: string; sibling: string }>;
  /** Label of the SDK this source delegates to. */
  sibling?: string;
}

/** The ViaStep rule of a delegated fact: "delegate:<sibling label>". Steps after it are in the sibling's tree. */
export const DELEGATE_RULE = "delegate";

/**
 * One spelling for a package name across manifests: lower case, a Go major-version suffix dropped
 * (github.com/stripe/stripe-go/v82), runs of "-", "_" and "." as one "-" (PEP 503).
 */
export function packageKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\/v\d+$/, "")
    .replace(/[-_.]+/g, "-");
}

/** A call written in the source: the chain as typed, its segments, where it is, and the function around it. */
interface CallChain {
  text: string;
  segments: string[];
  at: SourceRef;
  impl: string;
  snippet: string;
  language: LanguageId;
}

interface ScannedFile {
  file: SourceFile;
  calls: CallChain[];
  /** Assignments and declarations that may bind a client: [name, callee or type root]. */
  links: Array<[string, string]>;
  /** Identifiers this file imports from the sibling's package. */
  imports: string[];
}

const SELF = new Set(["this", "self", "$this", "cls"]);
const NOT_A_CALL = new Set(["if", "for", "while", "switch", "catch", "return", "function", "def", "func", "new", "typeof", "await", "elif", "with", "class", "import", "require", "super"]);
const CHAIN = /[A-Za-z_$][\w$]*(?:\s*(?:\?\.|\.|->|::)\s*[A-Za-z_$][\w$]*)*(?=\s*(?:<[^<>()\n]*>)?\s*\()/g;
const SEPARATOR = /\s*(?:\?\.|\.|->|::)\s*/;

/** Function headers per language, for the impl of a call: the nearest header before it. */
const HEADERS: Partial<Record<LanguageId, RegExp>> = {
  ts: /(?:\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)|\b([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?(?:function\b|\([^()]*\)\s*(?::[^=;{]*)?=>|[A-Za-z_$][\w$]*\s*=>)|^[ \t]*(?:(?:public|private|protected|static|async|override|readonly)\s+)*([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*(?::[^{;]*)?\{)/gm,
  python: /^[ \t]*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm,
  go: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm,
  ruby: /^[ \t]*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/gm,
  java: /^[ \t]*(?:(?:public|private|protected|static|final|async|override|virtual|abstract)\s+)+[\w<>[\],. ?]+\s+([A-Za-z_]\w*)\s*\(/gm,
  php: /\bfunction\s+([A-Za-z_]\w*)\s*\(/g,
};
HEADERS.js = HEADERS.ts;
HEADERS.csharp = HEADERS.java;

function headersOf(code: string, language: LanguageId): Array<{ at: number; name: string }> {
  const pattern = HEADERS[language];
  if (!pattern) return [];
  const out: Array<{ at: number; name: string }> = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
    const name = match.slice(1).find((group) => group !== undefined);
    if (name && !NOT_A_CALL.has(name)) out.push({ at: match.index, name });
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
  return out;
}

function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  return starts;
}

/** Largest index whose value is at most `at`, or -1. */
function floorIndex(values: readonly number[], at: number): number {
  let low = -1;
  let high = values.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (values[mid]! <= at) low = mid;
    else high = mid - 1;
  }
  return low;
}

// ---------------------------------------------------------------------------
// Import bindings: the local names a file gives the sibling's package. Landing B adds java, php, ruby
// and csharp rows; without a row a language still resolves through call evidence (see bindingsFor).

type Binder = (text: string, matches: (specifier: string) => boolean) => string[];

function namesOfClause(clause: string): string[] {
  const names: string[] = [];
  const named = /\{([^}]*)\}/.exec(clause);
  if (named) {
    for (const part of named[1]!.split(",")) {
      const words = part.trim().replace(/^type\s+/, "").split(/\s+as\s+|\s*:\s*/);
      const name = words[words.length - 1]?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.push(name);
    }
  }
  const namespace = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(clause);
  if (namespace) names.push(namespace[1]!);
  const single = /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause.replace(/\{[^}]*\}/, ""));
  if (single && single[1] !== "type") names.push(single[1]!);
  return names;
}

const BINDERS: Partial<Record<LanguageId, Binder>> = {
  ts: (text, matches) => {
    const names: string[] = [];
    for (const match of text.matchAll(/\bimport\s+([^;'"`]*?)\s+from\s+["']([^"']+)["']/g)) if (matches(match[2]!)) for (const name of namesOfClause(match[1]!)) names.push(name);
    for (const match of text.matchAll(/\b(?:const|let|var|import)\s+([A-Za-z_$][\w$]*|\{[^}]*\})\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      if (matches(match[2]!)) for (const name of namesOfClause(match[1]!)) names.push(name);
    }
    return names;
  },
  python: (text, matches) => {
    const names: string[] = [];
    for (const match of text.matchAll(/^[ \t]*import\s+([\w.]+)(?:\s+as\s+(\w+))?/gm)) if (matches(match[1]!)) names.push(match[2] ?? match[1]!.split(".")[0]!);
    for (const match of text.matchAll(/^[ \t]*from\s+([\w.]+)\s+import\s+\(?([^)\n]*(?:\n[^)\n]*)*?)\)?\s*$/gm)) {
      if (!matches(match[1]!)) continue;
      for (const part of match[2]!.split(",")) {
        const words = part.trim().split(/\s+as\s+/);
        const name = words[words.length - 1]?.trim();
        if (name && /^\w+$/.test(name)) names.push(name);
      }
    }
    return names;
  },
  go: (text, matches) => {
    const names: string[] = [];
    for (const match of text.matchAll(/^[ \t]*(?:import\s+)?(?:([A-Za-z_]\w*|\.)\s+)?"([^"\s]+)"[ \t]*$/gm)) {
      if (!matches(match[2]!)) continue;
      if (match[1] && match[1] !== ".") names.push(match[1]);
      else if (!match[1]) {
        const parts = match[2]!.split("/");
        let last = parts[parts.length - 1]!;
        if (/^v\d+$/.test(last) && parts.length > 1) last = parts[parts.length - 2]!;
        names.push(last.replace(/^go-|-go$/g, "").replace(/[^\w]/g, ""));
      }
    }
    return names;
  },
};
BINDERS.js = BINDERS.ts;

/** True when an import specifier names one of the packages: the package itself or a path inside it. */
function specifierMatcher(packages: readonly string[], language: LanguageId): (specifier: string) => boolean {
  const keys = packages.map((name) => (language === "go" ? name.replace(/\/v\d+$/, "") : language === "python" ? name.toLowerCase().replace(/[-.]/g, "_") : name));
  return (specifier) => {
    const spec = language === "go" ? specifier.replace(/\/v\d+(?=\/|$)/, "") : specifier;
    return keys.some((key) => spec === key || spec.startsWith(`${key}/`) || (language === "python" && (spec === key || spec.startsWith(`${key}.`))));
  };
}

// ---------------------------------------------------------------------------

/** Words after which a call chain starts an expression; any other word in front makes it a declaration. */
const LEADING_WORDS = /(?:^|[^\w$])(?:return|await|yield|typeof|void|in|of|else|case|do|not|and|or|go|defer|then|puts|print|throw|raise|async)$/;

/**
 * True when what precedes a chain lets it start a call: not the middle of a chain (`.x(`, `?.x(`, `->x(`,
 * `::x(`), not a method on a result (`).x(`, `].x(`), not a declaration (`func (c *C) Get(`, `new Foo.Bar(`).
 */
function startsACall(prior: string): boolean {
  if (prior === "") return true;
  if (/(?:\.|->|::)$/.test(prior)) return false;
  const last = prior[prior.length - 1]!;
  if (last === ")" || last === "]") return false;
  if (/[\w$]/.test(last)) return LEADING_WORDS.test(prior);
  return true;
}

function scanFile(file: SourceFile, packages: readonly string[]): ScannedFile | undefined {
  let text: string;
  try {
    text = readFileSync(file.path, "utf8");
  } catch {
    return undefined;
  }
  const { code } = lexSource(text, file.language);
  const starts = lineStartsOf(text);
  const headers = headersOf(code, file.language);
  const headerAt = headers.map((header) => header.at);
  const stem = (file.rel.split("/").pop() ?? file.rel).replace(/\.[^.]+$/, "");
  const calls: CallChain[] = [];
  CHAIN.lastIndex = 0;
  for (let match = CHAIN.exec(code); match; match = CHAIN.exec(code)) {
    if (!startsACall(code.slice(Math.max(0, match.index - 40), match.index).trimEnd())) continue;
    const segments = match[0].split(SEPARATOR);
    if (NOT_A_CALL.has(segments[0]!)) continue;
    const line = floorIndex(starts, match.index) + 1;
    const header = floorIndex(headerAt, match.index);
    const lineText = text.slice(starts[line - 1]!, starts[line] ?? text.length).trim();
    calls.push({ text: match[0].replace(/\s+/g, ""), segments, at: { file: file.rel, line }, impl: header >= 0 ? headers[header]!.name : stem, snippet: lineText.slice(0, 160), language: file.language });
  }
  const links: Array<[string, string]> = [];
  for (const match of code.matchAll(/(?:^|[^\w$.])(?:(?:this|self)\.)?([A-Za-z_$][\w$]*)\s*(?::\s*[\w$.<>[\]]+\s*)?(?::=|=)(?!=)\s*(?:await\s+)?(?:new\s+)?&?([A-Za-z_$][\w$]*)/g)) links.push([match[1]!, match[2]!]);
  for (const match of code.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*(?:extends\s+|\(\s*)([A-Za-z_$][\w$]*)/g)) links.push([match[1]!, match[2]!]);
  // Typed parameters and fields: (client: Stripe), private readonly sdk: acme.Client, Go client *stripe.Client.
  for (const match of code.matchAll(/\b([A-Za-z_$][\w$]*)\??\s*:\s*([A-Za-z_$][\w$]*)(?:\.[A-Za-z_$][\w$]*)*\s*[,)=;\n]/g)) links.push([match[1]!, match[2]!]);
  if (file.language === "go") for (const match of code.matchAll(/\b([A-Za-z_]\w*)\s+\*?([A-Za-z_]\w*)\.[A-Z]\w*/g)) links.push([match[1]!, match[2]!]);
  const binder = BINDERS[file.language];
  const imports = binder ? binder(text, specifierMatcher(packages, file.language)) : [];
  return { file, calls, links, imports };
}

interface MethodIndex {
  exact: Map<string, MethodNode>;
  loose: Map<string, MethodNode>;
  facts: Map<string, RequestFact>;
}

function looseKey(segments: readonly string[]): string {
  return segments.map((segment) => segment.replace(/_/g, "").toLowerCase()).join(".");
}

function indexOf(sibling: SdkModel): MethodIndex {
  const exact = new Map<string, MethodNode>();
  const loose = new Map<string, MethodNode>();
  for (const node of sibling.methods) {
    if (!exact.has(node.callPath)) exact.set(node.callPath, node);
    const key = looseKey(node.callPath.split("."));
    if (!loose.has(key)) loose.set(key, node);
  }
  return { exact, loose, facts: new Map(sibling.requests.map((fact) => [fact.id, fact])) };
}

function lookup(index: MethodIndex, segments: readonly string[]): MethodNode | undefined {
  return index.exact.get(segments.join(".")) ?? index.loose.get(looseKey(segments));
}

/** The receiver after this/self, and the rest of the chain. */
function receiverOf(segments: readonly string[]): string[] {
  let at = 0;
  while (at < segments.length - 1 && SELF.has(segments[at]!)) at += 1;
  return segments.slice(at);
}

interface Bindings {
  /** Receivers that hold the SDK, as dotted paths: "client", "acme_sdk", "a.apiClient". */
  paths: Set<string>;
  /** Names a file imports from the SDK package: the only receivers a one-segment method name may follow. */
  imported: Set<string>;
  /** Every non-final segment of the sibling's call paths, loosely spelled: "customers", "featureflagsapi". */
  namespaces: Set<string>;
}

/**
 * Receivers that hold the SDK: its imports, names built or typed from them (transitively, three rounds), and
 * the receiver part of any chain whose last two or more segments are a method of the sibling (call
 * evidence, for languages without an import row and for clients built in another file).
 */
function bindingsFor(scanned: readonly ScannedFile[], index: MethodIndex, sibling: SdkModel): Bindings {
  const paths = new Set<string>();
  const imported = new Set<string>();
  for (const file of scanned) for (const name of file.imports) imported.add(name);
  for (const name of imported) paths.add(name);
  for (const file of scanned) {
    for (const call of file.calls) {
      const chain = receiverOf(call.segments);
      for (let start = 1; start <= chain.length - 2; start += 1) {
        if (lookup(index, chain.slice(start))) {
          paths.add(chain.slice(0, start).join("."));
          break;
        }
      }
    }
  }
  for (let round = 0; round < 3; round += 1) {
    let grew = false;
    for (const file of scanned) {
      for (const [name, source] of file.links) {
        if (paths.has(source) && !paths.has(name) && !SELF.has(name)) {
          paths.add(name);
          grew = true;
        }
      }
    }
    if (!grew) break;
  }
  const namespaces = new Set<string>();
  for (const node of sibling.methods) for (const segment of node.callPath.split(".").slice(0, -1)) namespaces.add(looseKey([segment]));
  return { paths, imported, namespaces };
}

/** Length of the longest prefix of the chain that is a bound receiver; 0 when none is. */
function boundPrefix(chain: readonly string[], paths: ReadonlySet<string>): number {
  for (let length = chain.length - 1; length >= 1; length -= 1) if (paths.has(chain.slice(0, length).join("."))) return length;
  return 0;
}

type Resolution = { kind: "method"; node: MethodNode; callPath: string } | { kind: "unresolved"; callPath: string } | { kind: "none" };

/**
 * A hit is the longest suffix of two or more segments that is a sibling call path; one segment counts only
 * after (or as) a name imported from the package (sdk.listUsers, a bare imported function). A miss is listed
 * only when the chain starts at a bound receiver and goes through one of the sibling's namespaces
 * (client.customers.merge): a call on the client that names no SDK namespace (client.close) is not a request.
 */
function resolveCall(call: CallChain, bound: Bindings, index: MethodIndex): Resolution {
  const chain = receiverOf(call.segments);
  for (let start = 0; start < chain.length - 1; start += 1) {
    const node = lookup(index, chain.slice(start));
    if (node) return { kind: "method", node, callPath: node.callPath };
  }
  const last = chain[chain.length - 1]!;
  const viaImport = chain.length === 1 ? bound.imported.has(last) : chain.length === 2 && bound.imported.has(chain[0]!);
  if (viaImport) {
    const node = lookup(index, [last]);
    if (node) return { kind: "method", node, callPath: node.callPath };
  }
  const root = boundPrefix(chain, bound.paths);
  if (root === 0) return { kind: "none" };
  for (let at = root; at < chain.length - 1; at += 1) if (bound.namespaces.has(looseKey([chain[at]!]))) return { kind: "unresolved", callPath: call.text };
  // Go: an exported field then a method on the SDK client (client.Beta.Deployments.New) is a service call even when the
  // sibling's graph never reached that service; a method straight on the client (client.Close) is not.
  if (call.language === "go" && chain.length - root >= 2 && /^[A-Z]/.test(chain[root]!)) return { kind: "unresolved", callPath: call.text };
  return { kind: "none" };
}

function followAlias(index: MethodIndex, node: MethodNode): MethodNode {
  if (node.requests.length || !node.aliasOf) return node;
  return index.exact.get(node.aliasOf) ?? node;
}

function delegated(call: CallChain, fact: RequestFact, sibling: SdkModel): RequestFact {
  const { method: _method, binding: _binding, ...rest } = fact;
  void _method;
  void _binding;
  return {
    ...rest,
    id: requestId({ site: call.at, verb: fact.verb, shape: fact.shape, impl: call.impl }),
    impl: call.impl,
    site: call.at,
    via: [{ at: call.at, symbol: call.text, rule: `${DELEGATE_RULE}:${sibling.label}` }, ...fact.via],
    language: call.language,
    region: regionOf(fact.pathTemplate, call.at),
  };
}

function resolveAgainst(scanned: readonly ScannedFile[], sibling: SdkModel): DelegationResult {
  const index = indexOf(sibling);
  const bound = bindingsFor(scanned, index, sibling);
  const requests: RequestFact[] = [];
  const unread: UnreadSite[] = [];
  const unresolved: DelegationResult["unresolved"] = [];
  const miss = (call: CallChain, callPath: string): void => {
    unresolved.push({ at: call.at, callPath, sibling: sibling.label });
    unread.push({ site: call.at, callee: call.text, impl: call.impl, reason: "unresolved-callee", snippet: call.snippet, language: call.language, region: `file:${call.at.file}` });
  };
  for (const file of scanned) {
    for (const call of file.calls) {
      const resolution = resolveCall(call, bound, index);
      if (resolution.kind === "none") continue;
      if (resolution.kind === "unresolved") {
        miss(call, resolution.callPath);
        continue;
      }
      const node = followAlias(index, resolution.node);
      const facts = node.requests.map((id) => index.facts.get(id)).filter((fact): fact is RequestFact => fact !== undefined);
      if (!facts.length) {
        miss(call, call.text);
        continue;
      }
      for (const fact of facts) {
        const copy = delegated(call, fact, sibling);
        requests.push(copy);
        if (hasNameGuess(copy)) {
          unread.push({ site: call.at, callee: call.text, impl: call.impl, reason: "name-guess-only", snippet: `${fact.verb} ${fact.pathTemplate} through ${node.callPath} of ${sibling.label}`.slice(0, 160), language: call.language, region: copy.region });
        }
      }
    }
  }
  return { producer: "delegate", requests, unread, unresolved, sibling: sibling.label };
}

/**
 * A CLI or MCP source that depends on its company's own SDK package (package.json, go.mod, pyproject,
 * requirements, Gemfile, pom.xml): each call path on the SDK client found in the source is looked up in
 * the sibling's MethodNode list. A hit copies the sibling's request facts with via extended by the call
 * site; the provenance stays the sibling's. When several siblings are depended on, the one that resolves
 * the most calls is used. Facts keep the sibling's via steps after the first, in the sibling's own tree.
 */
export function resolveDelegation(files: readonly SourceFile[], dependencies: readonly string[], siblings: readonly SdkModel[]): DelegationResult {
  const wanted = new Set(dependencies.map(packageKey));
  const candidates = siblings.filter((sibling) => [sibling.package?.name, sibling.label].some((name) => name !== undefined && wanted.has(packageKey(name))));
  let best: DelegationResult = { producer: "delegate", requests: [], unread: [], unresolved: [] };
  for (const sibling of candidates) {
    const packages = [sibling.package?.name, sibling.label].filter((name): name is string => name !== undefined && wanted.has(packageKey(name)));
    const scanned = files.map((file) => scanFile(file, packages)).filter((file): file is ScannedFile => file !== undefined);
    const result = resolveAgainst(scanned, sibling);
    if (best.sibling === undefined || result.requests.length > best.requests.length) best = result;
  }
  if (best.requests.length || best.unread.length) {
    const methods = commandMethods(commandIndex(files), best);
    if (methods.length) best.methods = methods;
  }
  return best;
}

/**
 * The commands a call site belongs to: those whose declaration names the function around it as their handler,
 * else the innermost declaration whose lines hold it (a closure in a cobra record, a tool registered with its handler).
 */
function commandsAt(commands: readonly CliCommand[], site: SourceRef, impl: string): CliCommand[] {
  const named = commands.filter((command) => command.handler !== undefined && command.handler === impl);
  if (named.length) return named;
  let best: CliCommand | undefined;
  for (const command of commands) {
    if (command.file !== site.file || site.line < command.line || site.line > command.endLine) continue;
    if (!best || command.endLine - command.line < best.endLine - best.line) best = command;
  }
  return best ? commands.filter((command) => command.file === best!.file && command.line === best!.line && command.endLine === best!.endLine) : [];
}

/**
 * The commands and tools of the source as MethodNodes: what a user types (accounts list, create_issue), and the
 * delegated requests its handler sends. A command none of whose calls reached the sibling gives no node; one whose
 * calls stayed unresolved keeps them as its unread count.
 */
function commandMethods(commands: readonly CliCommand[], result: DelegationResult): MethodNode[] {
  const byPath = new Map<string, MethodNode>();
  const methodOf = (command: CliCommand): MethodNode => {
    const callPath = command.path.join(" ");
    let method = byPath.get(callPath);
    if (!method) byPath.set(callPath, (method = { callPath, impl: command.handler ?? `${command.file}:${command.line}`, params: [], requests: [], unread: 0 }));
    return method;
  };
  for (const fact of result.requests) {
    for (const command of commandsAt(commands, fact.site, fact.impl)) {
      const method = methodOf(command);
      if (!method.requests.includes(fact.id)) method.requests.push(fact.id);
    }
  }
  for (const site of result.unread) for (const command of commandsAt(commands, site.site, site.impl)) methodOf(command).unread += 1;
  return [...byPath.values()];
}
