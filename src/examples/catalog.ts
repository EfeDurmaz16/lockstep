/**
 * The example catalog (design-pr7 5.10): one entry per call of one operation with one set of values, from the
 * model alone. Ids come from the one id rule (src/examples/types.ts exampleIdOf), so they are stable across
 * regenerations and the kit table lists the same ids. Values are the model's ExampleValues, never recomputed. A
 * language has no example of an entry only for a reason the model states: the ledger omits the operation on that
 * target, or a CLI stream; or, for curl, a reason the generation states (CatalogOptions.curlSkip).
 *
 * Every example of one docs page and language is a region of one program file (cut C3), at the path this file
 * names. Pure.
 */
import type { ClientModel, ExampleValues, OperationContract } from "../client/model.js";
import type { TargetId } from "../client/targets/registry.js";
import type { LedgerRow } from "../client/ledger.js";
import { kebab, words } from "../client/names/words.js";
import type { OperationKey } from "../match/key.js";
import type { JsonValue } from "../source/json.js";
import type { CallMode } from "../wirekit/protocol.js";
import { examplePurposesOf, exampleIdOf, type ExampleCatalog, type ExampleEntry, type ExampleLang, type ExamplePurpose } from "./types.js";

export const CATALOG_SCHEMA = "lockstep.examples/1" as const;
/** Kit paths of the catalog and of the example programs. */
export const EXAMPLES_DIR = "examples";
export const CATALOG_FILE = `${EXAMPLES_DIR}/catalog.yaml`;

/** Every language an example is written in, in the order the docs show them. */
export const EXAMPLE_LANGS: readonly ExampleLang[] = Object.freeze(["ts", "python", "python-async", "go", "cli", "curl", "mcp"] as const);

/** Where the examples of one docs page live, per language. */
const PROGRAM_PATH: Readonly<Record<ExampleLang, (page: string) => string>> = Object.freeze({
  ts: (page) => `${EXAMPLES_DIR}/ts/${page}.ts`,
  python: (page) => `${EXAMPLES_DIR}/python/${page}.py`,
  "python-async": (page) => `${EXAMPLES_DIR}/python_async/${page}.py`,
  go: (page) => `${EXAMPLES_DIR}/go/${page}.go`,
  cli: (page) => `${EXAMPLES_DIR}/cli/${page}.sh`,
  curl: (page) => `${EXAMPLES_DIR}/curl/${page}.sh`,
  mcp: (page) => `${EXAMPLES_DIR}/mcp/${page}.json`,
});

export function programPath(lang: ExampleLang, page: string): string {
  return PROGRAM_PATH[lang](page);
}

/** The model target whose ledger decides whether a language has the operation. curl is plain HTTP: always. */
const TARGET_OF: Readonly<Record<ExampleLang, TargetId | undefined>> = Object.freeze({
  ts: "ts", python: "python", "python-async": "python", go: "go", cli: "cli", mcp: "mcp", curl: undefined,
});

/** The exclusion text the parity gate allows for a CLI stream (bench/data/gates/pr7-parity-exclusions.json). */
export const CLI_STREAM_SKIP = "streams are not shown as a CLI example";

/** Page slugs no program may take: the support files beside them. */
const RESERVED_PAGES = new Set(["examples", "_adapter", "catalog", "recordings"]);

/**
 * The file slug of every docs page (OperationContract.docs.page): its words in kebab case, joined by "-"
 * ("floatingIps/actions" is "floating-ips-actions"). Two pages that spell the same get "-2", "-3" in model order.
 */
export function examplePages(model: ClientModel): Map<OperationKey, string> {
  const slugOf = new Map<string, string>();
  const taken = new Set<string>();
  const out = new Map<OperationKey, string>();
  for (const contract of model.operations.values()) {
    const key = contract.docs.page.join("\u0000");
    let slug = slugOf.get(key);
    if (slug === undefined) {
      const base = kebab(contract.docs.page.flatMap((segment) => words(segment))) || "api";
      slug = RESERVED_PAGES.has(base) ? `${base}-page` : base;
      for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
      taken.add(slug);
      slugOf.set(key, slug);
    }
    out.set(contract.key, slug);
  }
  return out;
}

function modeOf(contract: OperationContract, purpose: ExamplePurpose): CallMode {
  if (purpose === "page") return "iterate";
  if (purpose === "stream" || contract.response.kind === "sse") return "stream";
  return "call";
}

/**
 * The values of one purpose: the operation's ExampleValues as the model holds them. The stream example of an
 * operation that answers JSON or a stream asks for the stream: its declared flag is set.
 */
function valuesOf(contract: OperationContract, purpose: ExamplePurpose): ExampleValues {
  const values = contract.examples;
  const response = contract.response;
  if (purpose !== "stream" || response.kind !== "jsonOrSse") return values;
  if (response.flag.in === "query") return { ...values, query: { ...values.query, [response.flag.name]: true } };
  const body = values.body !== null && typeof values.body === "object" && !Array.isArray(values.body) ? values.body : {};
  return { ...values, body: { ...(body as Record<string, JsonValue>), [response.flag.name]: true } };
}

/** Why the ledger omits an operation on a target, in words the parity gate reads as a ledger omission. */
function omission(rows: ReadonlyMap<string, LedgerRow>, key: OperationKey, target: TargetId): string {
  const why = rows.get(`${key}\u0000${target}`)?.why;
  return `the ledger omits ${key} on the ${target} target${why ? `: ${why}` : ""}`;
}

/** True when some calling target keeps the operation. An operation every target omits has no example. */
function kept(contract: OperationContract): boolean {
  return (["ts", "python", "go", "cli", "mcp"] as const).some((target) => contract.names[target] !== undefined);
}

export interface CatalogOptions {
  /**
   * Why no entry has a curl example: the curl line is printed from the document's expected request, which a GraphQL
   * document does not have and a generation without the spec text cannot read.
   */
  readonly curlSkip?: string;
}

export function buildCatalog(model: ClientModel, options: CatalogOptions = {}): ExampleCatalog {
  const omitted = new Map<string, LedgerRow>();
  for (const row of model.ledger) if (row.status === "omitted") omitted.set(`${row.subject}\u0000${row.target}`, row);
  const pages = examplePages(model);
  const entries: ExampleEntry[] = [];
  for (const contract of model.operations.values()) {
    if (!kept(contract)) continue;
    const page = pages.get(contract.key)!;
    for (const purpose of examplePurposesOf(contract)) {
      const id = exampleIdOf(contract, purpose);
      const mode = modeOf(contract, purpose);
      const files: ExampleEntry["files"] = {};
      const skip: ExampleEntry["skip"] = {};
      for (const lang of EXAMPLE_LANGS) {
        const target = TARGET_OF[lang];
        if (target && contract.names[target] === undefined) skip[lang] = omission(omitted, contract.key, target);
        else if (lang === "cli" && mode === "stream") skip[lang] = CLI_STREAM_SKIP;
        else if (lang === "curl" && options.curlSkip !== undefined) skip[lang] = options.curlSkip;
        else files[lang] = { path: programPath(lang, page), tag: id };
      }
      entries.push({ id, operation: contract.key, purpose, values: valuesOf(contract, purpose), mode, files, skip });
    }
  }
  return { schema: CATALOG_SCHEMA, graph: model.graph, entries };
}

/**
 * examples/catalog.yaml. The catalog is JSON, which is YAML: one parser reads it in every language, and writing it
 * costs one JSON.stringify on a large API.
 */
export function formatCatalog(catalog: ExampleCatalog): string {
  return `# Generated by Lockstep. Do not edit by hand.\n# Every example of this kit: where its tested text lives per language, and why a language has none.\n${JSON.stringify(catalog, null, 2)}\n`;
}

/**
 * Reads examples/catalog.yaml (formatCatalog's output: `#` comment lines, then the catalog as JSON). A text Lockstep
 * did not write gives the reason instead of a catalog.
 */
export function parseCatalog(text: string, file: string = CATALOG_FILE): { catalog: ExampleCatalog } | { problem: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.split("\n").filter((line) => !line.startsWith("#")).join("\n"));
  } catch (error) {
    return { problem: `${file} is not a catalog Lockstep wrote: ${error instanceof Error ? error.message : String(error)}` };
  }
  const catalog = parsed as Partial<ExampleCatalog> | null;
  if (!catalog || catalog.schema !== CATALOG_SCHEMA || typeof catalog.graph !== "string" || !Array.isArray(catalog.entries)) {
    return { problem: `${file} is not a ${CATALOG_SCHEMA} catalog` };
  }
  for (const entry of catalog.entries) {
    if (typeof entry?.id !== "string" || typeof entry.operation !== "string" || typeof entry.files !== "object" || typeof entry.values !== "object") {
      return { problem: `${file} has an entry without id, operation, values or files` };
    }
  }
  return { catalog: catalog as ExampleCatalog };
}

/** The entries of a catalog by id. */
export function entriesById(catalog: ExampleCatalog): Map<string, ExampleEntry> {
  return new Map(catalog.entries.map((entry) => [entry.id, entry] as const));
}
