/**
 * The example programs (design-pr7 4.9 and 5.10): one file per docs page and language, every example a tagged
 * region, so the docs include the text the parity run executes. The TypeScript, Python and Go text comes from the
 * language packs (seam S6-5, src/emit/<lang>/snippet.ts over LanguagePack.example). The CLI line and the MCP call
 * are printed here, each by one function, from the kit table's row and the model's ExampleValues. The curl line is
 * printed from PR 5's expected request (seam S5-1), so it cannot disagree with what the `http` column sends.
 *
 * The values are the model's ExampleValues as the catalog holds them; nothing here makes up a value.
 */
import type { AuthPlan, ClientModel, ExampleValues, KitIdentity } from "../client/model.js";
import { expectedRequest } from "../cases/serialize.js";
import type { ExpectedRequest } from "../cases/types.js";
import { contractOf } from "../contract/doc.js";
import type { Contract } from "../contract/types.js";
import { SDK_TARGETS, type SdkTarget } from "../emit/contract.js";
import type { EmitContext, LanguagePack } from "../emit/pack.js";
import { packOf, packRegistry, type PackRegistry } from "../emit/registry.js";
import { goExamplePack } from "../emit/go/snippet.js";
import { pythonExamplePacks } from "../emit/python/snippet.js";
import { tsExamplePack } from "../emit/ts/snippet.js";
import { contractDigest } from "../graph/hash.js";
import type { ApiGraph, GraphIndex } from "../graph/types.js";
import { shellQuote } from "../judge/blame.js";
import type { GenerationInputs } from "../kit/inputs.js";
import { coerceText } from "../kit-runtime/core/coerce.js";
import type { InputRow, KitTable, OperationRow, UseRow } from "../kit-runtime/core/row.js";
import { canonicalJson, isPlainObject as isRecord, resolveUse, typeLookup, type TypeLookup } from "../kit-runtime/core/shapes.js";
import type { OperationKey } from "../match/key.js";
import { projectLoadOptions } from "../project.js";
import type { Digest, SourceDocument } from "../source/document.js";
import type { JsonValue } from "../source/json.js";
import { loadApi } from "../source/load.js";
import { CATALOG_FILE, EXAMPLE_LANGS, examplePages, formatCatalog } from "./catalog.js";
import { currentRecording, formatRecordings, RECORDINGS_FILE } from "./recordings.js";
import { indexSnippets, tagEnd, tagStart, type ExamplePacks, type PackFile, type PackLang } from "./snippets.js";
import type { ExampleCatalog, ExampleEntry, ExampleId, ExampleLang, Recording, RecordingFile } from "./types.js";

/* ------------------------------------------------------------------------
 * What the programs are printed from: the packs over the SDK groups' EmitContexts, PR 5's contract, the digests.
 * --------------------------------------------------------------------- */

const PACK_LANGS: readonly PackLang[] = ["ts", "python", "python-async", "go"];
/** The example languages each SDK target's pack prints. */
const LANGS_OF: Readonly<Record<SdkTarget, readonly PackLang[]>> = Object.freeze({ ts: ["ts"], python: ["python", "python-async"], go: ["go"] });

/** The catalog's entries per docs page and language, in catalog order; pages in the order they first appear. */
export function entriesByPage(catalog: ExampleCatalog, pages: ReadonlyMap<OperationKey, string>): Map<string, Map<ExampleLang, ExampleEntry[]>> {
  const grouped = new Map<string, Map<ExampleLang, ExampleEntry[]>>();
  for (const entry of catalog.entries) {
    const page = pages.get(entry.operation);
    if (page === undefined) throw new Error(`examples: ${entry.id} names ${entry.operation}, which the model has no docs page for`);
    let byLang = grouped.get(page);
    if (!byLang) grouped.set(page, (byLang = new Map()));
    for (const lang of EXAMPLE_LANGS) {
      if (!entry.files[lang]) continue;
      const list = byLang.get(lang);
      if (list) list.push(entry);
      else byLang.set(lang, [entry]);
    }
  }
  return grouped;
}

/**
 * The programs the language packs print, kept as text. An SDK group hands its EmitContext over once its pack has
 * emitted (capturingPacks below), and every program of that target's languages is printed then, from the plan the
 * pack emitted; the context is not kept, so the pack's emitter state is freed as it was before.
 */
export interface PackPrograms {
  capture(target: SdkTarget, ctx: EmitContext): void;
  /** The program of one page in one pack language; throws when its SDK group never handed its context over. */
  program(lang: PackLang, page: string): string;
  /** The files beside a pack language's programs (the wirekit adapter, the Go module). */
  support(lang: PackLang): readonly PackFile[];
}

export function packPrograms(model: ClientModel, catalog: ExampleCatalog): PackPrograms {
  const texts = new Map<string, string>();
  const supports = new Map<PackLang, readonly PackFile[]>();
  const captured = new Set<SdkTarget>();
  let grouped: Map<string, Map<ExampleLang, ExampleEntry[]>> | undefined;
  return {
    capture(target, ctx) {
      if (captured.has(target)) return;
      captured.add(target);
      grouped ??= entriesByPage(catalog, examplePages(model));
      const packs: ExamplePacks | Partial<ExamplePacks> = target === "ts" ? { ts: tsExamplePack(ctx) } : target === "python" ? pythonExamplePacks(ctx) : { go: goExamplePack(ctx) };
      for (const lang of LANGS_OF[target]) {
        const pack = packs[lang]!;
        const pages: Array<{ page: string; ids: ExampleId[] }> = [];
        for (const [page, byLang] of grouped) {
          const entries = byLang.get(lang);
          if (!entries?.length) continue;
          texts.set(`${lang}\u0000${page}`, pack.program(page, entries));
          pages.push({ page, ids: entries.map((entry) => entry.id) });
        }
        supports.set(lang, pages.length ? pack.support(pages) : []);
      }
    },
    program(lang, page) {
      const text = texts.get(`${lang}\u0000${page}`);
      if (text === undefined) throw new Error(`examples: no ${lang} program of the ${page} page (the ${lang === "python-async" ? "python" : lang} SDK group did not hand its context over before the docs rendered)`);
      return text;
    },
    support: (lang) => supports.get(lang) ?? [],
  };
}

/**
 * The product's language packs, each handing its EmitContext to `programs` once it has emitted, so the example
 * programs print from the plan the SDK group already built (seam S6-5) instead of planning the SDK a second time.
 * sdkGroups (src/emit/registry.ts) takes it as its `registry` option; the packs themselves are unchanged.
 */
export function capturingPacks(programs: PackPrograms): PackRegistry {
  return packRegistry(SDK_TARGETS.map((target): LanguagePack => {
    const pack = packOf(target);
    if (!pack) throw new Error(`examples: no pack is registered for ${target}`);
    return {
      ...pack,
      emit(ctx) {
        const result = pack.emit(ctx);
        programs.capture(target, ctx);
        return result;
      },
    };
  }));
}

export interface ExampleDeps {
  readonly programs: PackPrograms;
  /** What a client that follows the document sends for an example (PR 5's expectedRequest); undefined for GraphQL. */
  request(entry: ExampleEntry): ExpectedRequest | undefined;
  /** contractDigest of an operation: a recording counts only while it is the operation's current one. */
  contractDigest(key: OperationKey): Digest;
}

/** The generation's parts the deps are built from. generateKit holds every one of them. */
export interface ExampleSourceInputs {
  readonly graph: ApiGraph;
  readonly index: GraphIndex;
  readonly inputs: GenerationInputs;
  /** The spec as the caller loaded it (src/graph/legacy.ts documentOfView). Absent: loaded again from the inputs. */
  readonly doc?: SourceDocument;
}

/** A value built on the first call and kept. */
function lazy<T>(build: () => T): () => T {
  let held: { value: T } | undefined;
  return () => (held ??= { value: build() }).value;
}

export function exampleDeps(source: ExampleSourceInputs, programs: PackPrograms): ExampleDeps {
  // PR 5's contract reads the raw document: the spec text is parsed again (about 40 ms on GitHub's), and the
  // graph and its index are the generation's own. A GraphQL document has no contract.
  const contract = lazy((): Contract | undefined => {
    const { spec, project } = source.inputs;
    const doc = source.doc ?? loadApi(spec.input, { text: spec.text, ...projectLoadOptions(project) });
    return doc.dialect === "graphql" ? undefined : contractOf(doc, source.graph, source.index);
  });
  return {
    programs,
    request(entry) {
      const operation = contract()?.operation(entry.operation);
      return operation ? expectedRequest(operation, caseInput(entry.values), "") : undefined;
    },
    contractDigest: (key) => contractDigest(source.index, { operation: key }),
  };
}

function caseInput(values: ExampleValues): { path: Record<string, unknown>; query: Record<string, unknown>; headers: Record<string, string>; cookies: Record<string, unknown>; body?: unknown } {
  return { path: { ...values.path }, query: { ...values.query }, headers: { ...values.headers }, cookies: {}, ...(values.body !== undefined ? { body: values.body } : {}) };
}

/* ------------------------------------------------------------------------
 * The CLI line and the MCP call, from the row and the values.
 * --------------------------------------------------------------------- */

function scalarText(value: JsonValue): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function isPlainObject(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * One flag and its value as argv words: a list of scalars repeats the flag when the flag is a list (the CLI reads one
 * word of a union of text and list as text, so there the list is one JSON word); an object of a body field is its
 * leaves as --parent.child, where a list is one JSON word (the CLI sets a nested field once, so a repeated one keeps
 * its last word).
 */
function flagWords(flag: string, value: JsonValue, nested: boolean, list = true): string[] {
  if (Array.isArray(value)) {
    return list && value.every((item) => item === null || typeof item !== "object") ? value.map((item) => `${flag}=${scalarText(item)}`) : [`${flag}=${JSON.stringify(value)}`];
  }
  if (isPlainObject(value)) {
    if (!nested || Object.keys(value).length === 0) return [`${flag}=${JSON.stringify(value)}`];
    return Object.entries(value).flatMap(([key, item]) => flagWords(`${flag}.${key}`, item, true, false));
  }
  return [`${flag}=${scalarText(value)}`];
}

/** The type of a member inside an object or map type, as the CLI finds a nested flag's (parse.ts childUse). */
function memberUse(use: UseRow | undefined, wire: string, types: TypeLookup): UseRow | undefined {
  if (!use) return undefined;
  try {
    const { shape } = resolveUse(use, types);
    if (shape.k === "object") return shape.fields.find((field) => field.wire === wire)?.type ?? (typeof shape.extra === "object" ? shape.extra.values : undefined);
    if (shape.k === "map") return shape.values;
  } catch {
    return undefined;
  }
  return undefined;
}

/** One word's value as the CLI reads it (parse.ts coerce): JSON or text for a member no type names, null where the type holds it. */
function wordValue(text: string, use: UseRow | undefined, types: TypeLookup): { ok: true; value: unknown } | { ok: false } {
  if (!use) {
    try {
      return { ok: true, value: JSON.parse(text) as unknown };
    } catch {
      return { ok: true, value: text };
    }
  }
  try {
    if (text === "null" && resolveUse(use, types).nullable) return { ok: true, value: null };
    const out = coerceText(text, use, types);
    return out.ok ? out : { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * The value the kit's CLI reads from one body input's flag words (src/kit-runtime/cli/parse.ts: a list flag's words
 * one item each, one JSON word for a JSON kind, --parent.child set once per path), or undefined when it reads none or
 * refuses one. A word a JSON flag would read from a file or stdin (`@path`, `-`) is refused here.
 */
function cliReads(input: InputRow, words: readonly string[], types: TypeLookup): unknown {
  const flag = input.flag!;
  const texts: string[] = [];
  const nested: Array<{ path: string[]; text: string }> = [];
  for (const word of words) {
    const eq = word.indexOf("=");
    const name = word.slice(0, eq);
    const text = word.slice(eq + 1);
    if (name === flag) texts.push(text);
    else nested.push({ path: name.slice(flag.length + 1).split("."), text });
  }
  let shape: string | undefined;
  let items: UseRow | undefined;
  try {
    const resolved = resolveUse(input.type, types).shape;
    shape = resolved.k;
    if (resolved.k === "array") items = resolved.items;
  } catch {
    return undefined;
  }
  let value: unknown;
  if (texts.length) {
    if (items && !(texts.length === 1 && texts[0]!.trim().startsWith("["))) {
      const list: unknown[] = [];
      for (const text of texts) {
        const item = wordValue(text, items, types);
        if (!item.ok) return undefined;
        list.push(item.value);
      }
      value = list;
    } else {
      if (texts.length > 1) return undefined;
      const text = texts[0]!;
      if ((shape === "object" || shape === "map" || shape === "array" || shape === "tuple") && (text === "-" || text.startsWith("@"))) return undefined;
      const read = wordValue(text, input.type, types);
      if (!read.ok) return undefined;
      value = read.value;
    }
  }
  if (nested.length) {
    if (value !== undefined && !isRecord(value)) return undefined;
    const target: Record<string, unknown> = isRecord(value) ? value : {};
    for (const entry of nested) {
      let at = target;
      let use: UseRow | undefined = input.type;
      for (const [depth, part] of entry.path.entries()) {
        use = memberUse(use, part, types);
        if (depth === entry.path.length - 1) {
          const read = wordValue(entry.text, use, types);
          if (!read.ok) return undefined;
          at[part] = read.value;
        } else {
          const next = at[part];
          at = isRecord(next) ? next : (at[part] = {}) as Record<string, unknown>;
        }
      }
    }
    value = target;
  }
  return value;
}

/** Whether an input's flag is a list flag, which the CLI reads repeated (an array type, through aliases). */
function listFlag(input: InputRow, types: TypeLookup | undefined): boolean {
  if (!types) return true;
  try {
    return resolveUse(input.type, types).shape.k === "array";
  } catch {
    return true;
  }
}

/** The value an input row takes from the example values, by where it is sent. */
function inputValue(input: InputRow, values: ExampleValues): JsonValue | undefined {
  switch (input.in) {
    case "path": return values.path[input.wire];
    case "query": return values.query[input.wire];
    case "header": return values.headers[input.wire];
    case "cookie": return undefined;
    case "body": {
      if (!input.bodyPath?.length) return values.body;
      return isPlainObject(values.body) ? values.body[input.bodyPath[0]!] : undefined;
    }
  }
}

/**
 * The argv of an example's CLI line, after the bin: the command path, positionals in InputRow.position order, the
 * flags of the other inputs, the top-level body fields as flags (an object's leaves as --parent.child), and a body
 * the row takes whole, or the members no field flag carries, as --data. `extra` is the purpose's addition (the
 * planned pager flag of a page walk).
 */
export function cliArgv(row: OperationRow, values: ExampleValues, extra: readonly string[] = [], types?: TypeLookup): string[] {
  const positionals = row.inputs.filter((input) => input.position !== undefined).sort((a, b) => a.position! - b.position!);
  const flags: string[] = [];
  const carried = new Set<string>();
  let whole = false;
  for (const input of row.inputs) {
    if (input.position !== undefined) continue;
    if (input.in === "body" && !input.bodyPath?.length) {
      whole = true;
      continue;
    }
    const value = inputValue(input, values);
    if (value === undefined || !input.flag) continue;
    // A body value with a line break or another control character would split the example over lines (a zone
    // file): it goes in --data, where JSON escapes it, so every example stays one line.
    if (input.in === "body" && hasControl(value)) continue;
    const words = flagWords(input.flag, value, input.in === "body", listFlag(input, types));
    // A body value the CLI would read back as another value goes in --data, where its JSON is the value: an empty
    // list (no word), a map key with a dot (README.md is two path parts), a union member whose text reads as another
    // variant ("0" as a number, a JSON text as an object), a null (`--flag=null` reads as the word to a person).
    if (input.in === "body" && types && (hasNull(value) || canonicalJson(cliReads(input, words, types)) !== canonicalJson(value))) continue;
    if (input.in === "body") carried.add(input.bodyPath![0]!);
    flags.push(...words);
  }
  if (values.body !== undefined && row.body) {
    if (whole || !isPlainObject(values.body)) flags.push(`--data=${typeof values.body === "string" && row.body.encoding !== "json" ? values.body : JSON.stringify(values.body)}`);
    else {
      const rest = Object.fromEntries(Object.entries(values.body).filter(([key]) => !carried.has(key)));
      if (Object.keys(rest).length) flags.push(`--data=${JSON.stringify(rest)}`);
    }
  }
  const words = positionals.map((input) => scalarText(inputValue(input, values) ?? `<${input.wire}>`));
  // A positional that starts with "-" follows "--", so the flags go first.
  const dashed = words.some((word) => word.startsWith("-"));
  return [...row.cli.path, ...extra, ...(dashed ? [...flags, "--", ...words] : [...words, ...flags])];
}

/** Whether a value is or holds a null. */
function hasNull(value: JsonValue): boolean {
  if (value === null) return true;
  if (Array.isArray(value)) return value.some(hasNull);
  return typeof value === "object" ? Object.values(value).some(hasNull) : false;
}

/** Whether a value holds a control character (a line break, a tab) anywhere in its text. */
function hasControl(value: JsonValue): boolean {
  // eslint-disable-next-line no-control-regex
  if (typeof value === "string") return /[\u0000-\u001f\u007f]/.test(value);
  if (Array.isArray(value)) return value.some(hasControl);
  return value !== null && typeof value === "object" ? Object.values(value).some(hasControl) : false;
}

/** One argv word as a user types it: a `--flag=value` word quotes its value only. */
function typedWord(word: string): string {
  const flag = /^(--[A-Za-z0-9][A-Za-z0-9._-]*=)([\s\S]*)$/.exec(word);
  return flag ? `${flag[1]}${shellQuote(flag[2]!)}` : shellQuote(word);
}

/** The CLI line as a user types it. */
export function cliLine(bin: string, argv: readonly string[]): string {
  return [bin, ...argv].map(typedWord).join(" ");
}

/** An example's MCP call: the row's tool, path, query, header and cookie values under their tool properties, the body as `body`. */
export function mcpCall(row: OperationRow, values: ExampleValues): { tool: string; arguments: Record<string, JsonValue> } {
  const args: Record<string, JsonValue> = {};
  for (const input of row.inputs) {
    if (input.in === "body") continue;
    const value = inputValue(input, values);
    if (value !== undefined) args[input.arg] = value;
  }
  if (values.body !== undefined) args.body = values.body;
  return { tool: row.mcp.tool, arguments: args };
}

/* ------------------------------------------------------------------------
 * The curl line, from the expected request.
 * --------------------------------------------------------------------- */

function authWords(auth: AuthPlan, query: string[]): string[] {
  const first = auth.alternatives[0];
  const placements = first ? first.map((item) => ({ placement: item.placement, env: item.env })) : auth.fallback ? [{ placement: auth.fallback.placement, env: auth.fallback.env }] : [];
  const out: string[] = [];
  for (const { placement, env } of placements) {
    if (placement === "bearer") out.push("-H", `"Authorization: Bearer $${env}"`);
    else if (placement === "basic") out.push("-u", `"$${env}"`);
    else if ("header" in placement) out.push("-H", `${shellQuote(`${placement.header}: `)}"$${env}"`);
    else if ("query" in placement) query.push(`${encodeURIComponent(placement.query)}=$${env}`);
    else out.push("-b", `${shellQuote(`${placement.cookie}=`)}"$${env}"`);
  }
  return out;
}

/**
 * An example as one curl command: the expected request's method, path, query and body, the declared header values,
 * the operation's constant headers, and the credential from its environment name. The origin is the kit's base URL
 * environment name with the spec's base URL as its default. Continued over lines with a backslash.
 */
export function curlCommand(request: ExpectedRequest, row: OperationRow, auth: AuthPlan, identity: Pick<KitIdentity, "baseUrlEnv">, baseUrl: string, values: ExampleValues): string {
  const query = request.query.map(([name, value]) => `${name}=${value}`);
  const credential = authWords(auth, query);
  const url = `"\${${identity.baseUrlEnv}:-${baseUrl.replace(/\/+$/, "")}}${request.path}${query.length ? `?${query.join("&")}` : ""}"`;
  const lines: string[][] = [["curl", "-X", request.method, url]];
  if (credential.length) for (let at = 0; at < credential.length; at += 2) lines.push([credential[at]!, credential[at + 1]!]);
  for (const input of row.inputs) {
    if (input.in !== "header") continue;
    const value = values.headers[input.wire];
    if (value !== undefined) lines.push(["-H", shellQuote(`${input.wire}: ${value}`)]);
  }
  for (const [name, value] of Object.entries(row.dispatch?.headers ?? {})) lines.push(["-H", shellQuote(`${name}: ${value}`)]);
  const body = request.body;
  if (body) {
    if (body.parts) {
      for (const part of body.parts) lines.push(["-F", shellQuote(part.filename !== undefined ? `${part.name}=@${part.filename}` : `${part.name}=${part.text ?? ""}`)]);
    } else {
      lines.push(["-H", shellQuote(`Content-Type: ${body.mediaType}`)]);
      if (body.json !== undefined) lines.push(["-d", shellQuote(JSON.stringify(body.json))]);
      else if (body.form) lines.push(["-d", shellQuote(body.form.map(([name, value]) => `${name}=${value}`).join("&"))]);
      else lines.push(["--data-binary", typeof values.body === "string" ? shellQuote(values.body) : "@body.bin"]);
    }
  }
  return lines.map((words, index) => `${index === 0 ? "" : "  "}${words.join(" ")}`).join(" \\\n");
}

/* ------------------------------------------------------------------------
 * The programs of a generation.
 * --------------------------------------------------------------------- */

export interface ExampleProgram {
  readonly lang: ExampleLang;
  readonly path: string;
  readonly text: string;
  readonly ids: readonly ExampleId[];
}

/** Every example of a kit as files, the text the docs include, and the recordings that still hold. */
export interface ExampleSet {
  readonly catalog: ExampleCatalog;
  /** The program files, page by page in model order and language by language. Built on the first call and kept. */
  programs(): readonly ExampleProgram[];
  /** Every file under examples/: the programs, each pack's support files, the catalog, the recordings. */
  files(): readonly PackFile[];
  /** The included text of one example in one language: its tagged region (the MCP call as JSON). */
  snippet(id: ExampleId, lang: ExampleLang): string | undefined;
  /** The recording of an example, when the kit has one made against the operation's current contract. */
  recording(id: ExampleId): Recording | undefined;
  /** Recordings the kit holds that no longer match their operation's contract. */
  staleRecordings(): number;
}

const SHELL_HEADER = "# Generated by Lockstep. Do not edit by hand.";

function shellProgram(page: string, what: string, regions: ReadonlyArray<{ id: ExampleId; text: string }>): string {
  return [
    SHELL_HEADER,
    `# The ${page} examples ${what}, one command each. \`lockstep parity\` runs each one; the docs include the lines between its tags.`,
    ...regions.flatMap((region) => ["", `# ${tagStart(region.id)}`, region.text, `# ${tagEnd(region.id)}`]),
    "",
  ].join("\n");
}

export function exampleSet(model: ClientModel, table: KitTable, catalog: ExampleCatalog, deps: ExampleDeps, recordings?: RecordingFile): ExampleSet {
  const rows = new Map(table.operations.map((row) => [row.key, row] as const));
  const pages = examplePages(model);
  const byId = new Map(catalog.entries.map((entry) => [entry.id, entry] as const));
  if (catalog.graph !== model.graph) throw new Error(`examples: the catalog is of graph ${catalog.graph}, the model of ${model.graph}`);
  const rowOf = (entry: ExampleEntry): OperationRow => {
    const row = rows.get(entry.operation);
    if (!row) throw new Error(`examples: ${entry.id} names ${entry.operation}, which the kit table has no row for`);
    return row;
  };
  const bin = model.identity.bins.cli;
  const types = typeLookup(table.types);
  const cliText = (entry: ExampleEntry): string => {
    const contract = model.operations.get(entry.operation)!;
    const row = rowOf(entry);
    // A page walk adds what the CLI's planned pager adds to the command (PageStrategy.symbols.cli: "--all").
    const pager = entry.purpose === "page" ? contract.page?.symbols.cli?.path.slice(row.cli.path.length) ?? [] : [];
    return cliLine(bin, cliArgv(row, entry.values, pager, types));
  };
  const curlText = (entry: ExampleEntry): string => {
    const request = deps.request(entry);
    if (!request) throw new Error(`examples: ${entry.id} has a curl example and the document has no expected request for ${entry.operation}`);
    return curlCommand(request, rowOf(entry), model.operations.get(entry.operation)!.auth, model.identity, table.identity.baseUrl, entry.values);
  };

  const programs = lazy((): ExampleProgram[] => {
    const out: ExampleProgram[] = [];
    for (const [page, byLang] of entriesByPage(catalog, pages)) {
      for (const lang of EXAMPLE_LANGS) {
        const entries = byLang.get(lang);
        if (!entries?.length) continue;
        const path = entries[0]!.files[lang]!.path;
        const ids = entries.map((entry) => entry.id);
        let text: string;
        if (lang === "cli") text = shellProgram(page, `as ${bin} commands`, entries.map((entry) => ({ id: entry.id, text: cliText(entry) })));
        else if (lang === "curl") text = shellProgram(page, "as curl commands", entries.map((entry) => ({ id: entry.id, text: curlText(entry) })));
        else if (lang === "mcp") text = `${JSON.stringify(Object.fromEntries(entries.map((entry) => [entry.id, mcpCall(rowOf(entry), entry.values)])), null, 2)}\n`;
        else text = deps.programs.program(lang, page);
        out.push({ lang, path, text, ids });
      }
    }
    return out;
  });

  const snippets = lazy(() => {
    const out = new Map<string, string>();
    for (const program of programs()) {
      if (program.lang === "mcp") {
        const calls = JSON.parse(program.text) as Record<string, unknown>;
        for (const id of program.ids) out.set(`${id}\u0000mcp`, JSON.stringify(calls[id], null, 2));
        continue;
      }
      for (const [tag, text] of indexSnippets(program.text)) out.set(`${tag}\u0000${program.lang}`, text);
    }
    return out;
  });

  const current = lazy(() => {
    const out = new Map<ExampleId, Recording>();
    let stale = 0;
    for (const [id, recording] of Object.entries(recordings?.entries ?? {})) {
      const entry = byId.get(id);
      const kept = entry ? currentRecording(recording, deps.contractDigest(entry.operation)) : undefined;
      if (kept) out.set(id, kept);
      else stale += 1;
    }
    return { out, stale };
  });

  return {
    catalog,
    programs,
    files: () => {
      const support = PACK_LANGS.flatMap((lang) => deps.programs.support(lang));
      return [
        ...programs().map((program) => ({ path: program.path, text: program.text })),
        ...support,
        { path: CATALOG_FILE, text: formatCatalog(catalog) },
        ...(recordings ? [{ path: RECORDINGS_FILE, text: formatRecordings(recordings) }] : []),
      ];
    },
    snippet: (id, lang) => snippets().get(`${id}\u0000${lang}`),
    recording: (id) => current().out.get(id),
    staleRecordings: () => current().stale,
  };
}
