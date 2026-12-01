/**
 * The contract of one document: lazy operation objects over the graph, with every schema
 * question answered by the raw document (DESIGN 0.2, 3.1, 4.1).
 *
 * Pointers (DESIGN section 11, question 1; measured in alignment.md b). A graph fact's `pointer`
 * addresses the parameter, media type, header or response OBJECT on OpenAPI 3.x and sometimes the
 * schema itself on Swagger 2. This file therefore never appends "/schema": the schema pointer is
 * `Use.origin` of the fact (`schemaPointerOf`, the one place that decides it).
 */
import { openApi, type LowerOptions } from "../graph/lower.js";
import type { ApiGraph, AuthSchemeDecl, GraphIndex, HeaderDecl, MediaBody, OperationNode, ParamDecl, ParamStyle, SchemeId, Use } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import { compileRoutes, matchRoute, type RouteMatch } from "../match/route.js";
import { specView } from "../read/spec-view.js";
import type { SourceDocument } from "../source/document.js";
import { isRecord, type JsonValue } from "../source/json.js";
import type { LoadOptions } from "../source/load.js";
import { pointerChild, type JsonPointer } from "../source/pointers.js";
import type {
  Contract, ContractBody, ContractLink, ContractMedia, ContractOperation, ContractOptions, ContractParam, ContractRefusedReason,
  ContractResponse, ContractResponseHeader, Direction, ExampleIssue, PartEncoding, WireSafety, SchemaHandle, SecurityAlternative,
} from "./types.js";
import { createValidatorPool, plainStringHandle } from "./validators.js";

export class ContractRefused extends Error {
  readonly reason: ContractRefusedReason;
  constructor(reason: ContractRefusedReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ContractRefused";
    this.reason = reason;
  }
}

/**
 * Words that make a GET, HEAD or OPTIONS unsafe when they are a word of the path's last literal
 * segment or of the operationId (DESIGN 4.1). Data, read by `safetyOf`.
 */
export const SIDE_EFFECT_WORDS: ReadonlySet<string> = new Set(["send", "trigger", "export", "run", "sync", "retry", "execute", "cancel"]);

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/** camelCase, snake_case, kebab-case and dotted text as lower-case words. */
function wordsOf(text: string): string[] {
  return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function lastLiteralSegment(path: string): string {
  const literal = path.split("/").filter((segment) => segment && !segment.includes("{"));
  return literal[literal.length - 1] ?? "";
}

function safetyOf(node: OperationNode, sideEffectGets: ReadonlySet<string>): WireSafety {
  const method = node.route.method.toUpperCase();
  if (method === "PUT") return "idempotent";
  if (method === "DELETE") return "destructive";
  if (!SAFE_METHODS.has(method)) return "unsafe";
  if (sideEffectGets.has(node.key) || (node.operationId && sideEffectGets.has(node.operationId.value))) return "unsafe";
  const words = [...wordsOf(lastLiteralSegment(node.route.path)), ...wordsOf(node.operationId?.value ?? "")];
  return words.some((word) => SIDE_EFFECT_WORDS.has(word)) ? "unsafe" : "safe";
}

/** The pointer of the schema a graph fact was typed from. The one place that answers DESIGN 11.1. */
function schemaPointerOf(use: Use): JsonPointer {
  return use.origin;
}

const STYLES: ReadonlySet<string> = new Set<ParamStyle["style"]>(["simple", "form", "spaceDelimited", "pipeDelimited", "deepObject", "label", "matrix", "tsv"]);

function encodingOf(raw: unknown): Readonly<Record<string, PartEncoding>> | undefined {
  if (!isRecord(raw) || !isRecord(raw.encoding)) return undefined;
  const out: Record<string, PartEncoding> = {};
  for (const [name, value] of Object.entries(raw.encoding)) {
    if (!isRecord(value)) continue;
    const part: PartEncoding = {};
    if (typeof value.contentType === "string") part.contentType = value.contentType;
    if (typeof value.style === "string" && STYLES.has(value.style)) part.style = value.style as ParamStyle["style"];
    if (typeof value.explode === "boolean") part.explode = value.explode;
    out[name] = part;
  }
  return out;
}

/** Splits declared examples into the ones that pass `schema` in `direction` and the ones that do not. */
function judgeExamples(examples: readonly JsonValue[] | undefined, schema: SchemaHandle | undefined, direction: Direction): { valid: JsonValue[]; invalid: { example: JsonValue; issues: ReturnType<SchemaHandle["validate"]> }[] } {
  const valid: JsonValue[] = [];
  const invalid: { example: JsonValue; issues: ReturnType<SchemaHandle["validate"]> }[] = [];
  for (const example of examples ?? []) {
    const issues = schema ? schema.validate(example, direction) : [];
    if (issues.length === 0) valid.push(example);
    else invalid.push({ example, issues });
  }
  return { valid, invalid };
}

/** `build()` run on first read and kept. */
function lazy<T>(build: () => T): () => T {
  let done = false;
  let value: T | undefined;
  return () => {
    if (!done) {
      value = build();
      done = true;
    }
    return value as T;
  };
}

/** loadApi + lowerApi + indexGraph (PR 3 openApi) + contractOf. Throws ContractRefused for GraphQL and for a document PR 3 refuses. */
export function openContract(input: string, options: LoadOptions & LowerOptions & ContractOptions = {}): Contract {
  let opened: { doc: SourceDocument; graph: ApiGraph; index: GraphIndex };
  try {
    opened = openApi(input, options);
  } catch (error) {
    // A file that cannot be read is not a verdict about its content.
    if (isRecord(error) && typeof error.code === "string" && /^E[A-Z]+$/.test(error.code)) throw error;
    throw new ContractRefused("not-openapi", `${input}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return contractOf(opened.doc, opened.graph, opened.index, options);
}

export function contractOf(doc: SourceDocument, graph: ApiGraph, index: GraphIndex, options: ContractOptions = {}): Contract {
  if (doc.dialect === "graphql") throw new ContractRefused("graphql", `${doc.input}: the check engine reads OpenAPI and Swagger 2; this document is GraphQL SDL`);
  if (graph.operations.size === 0) throw new ContractRefused("no-operations", `${doc.input}: the document declares no operation Lockstep can call`);

  const pool = createValidatorPool(doc, options);
  const basePaths: readonly string[] = specView(graph).basePaths;
  const keys: readonly OperationKey[] = [...graph.operations.keys()];
  const table = compileRoutes([...graph.operations.values()].map((node) => ({ method: node.route.method, path: node.route.path, value: node.key })), { basePaths });
  const sideEffectGets = new Set(options.sideEffectGets ?? []);
  const built = new Map<OperationKey, ContractOperation>();
  const exampleIssues = new Map<OperationKey, readonly ExampleIssue[]>();
  const byPointer = lazy(() => new Map([...graph.operations.values()].map((node) => [node.pointer as string, node.key])));

  const param = (decl: ParamDecl): ContractParam => {
    const raw = doc.get(decl.pointer);
    // A {name} the document never declares: the graph points the synthesized parameter at the path item.
    const declared = isRecord(raw) && typeof raw.name === "string";
    const schema = declared ? pool.handle(schemaPointerOf(decl.type)) : plainStringHandle(decl.pointer);
    const content = declared && isRecord(raw.content) ? Object.keys(raw.content)[0] : undefined;
    const examples = lazy(() => judgeExamples(decl.examples, schema, "request").valid);
    return {
      decl,
      schema,
      allowReserved: declared && raw.allowReserved === true,
      allowEmptyValue: declared && raw.allowEmptyValue === true,
      ...(content !== undefined ? { contentMediaType: content } : {}),
      get examples() {
        return examples();
      },
    };
  };

  const media = (body: MediaBody, direction: Direction): ContractMedia => {
    const schema = body.type ? pool.handle(schemaPointerOf(body.type)) : undefined;
    const encoding = encodingOf(doc.get(body.pointer));
    const examples = lazy(() => judgeExamples(body.examples, schema, direction).valid);
    return {
      mediaType: body.mediaType,
      kind: body.kind,
      ...(schema ? { schema } : {}),
      ...(encoding ? { encoding } : {}),
      get examples() {
        return examples();
      },
      pointer: body.pointer,
    };
  };

  const header = (decl: HeaderDecl): ContractResponseHeader => ({ wire: decl.wire, required: decl.required, schema: pool.handle(schemaPointerOf(decl.type)) });

  const linkTarget = (raw: Readonly<Record<string, unknown>>): OperationKey | undefined => {
    if (typeof raw.operationId === "string") return index.byOperationId(raw.operationId)?.key;
    if (typeof raw.operationRef === "string" && raw.operationRef.startsWith("#")) return byPointer().get(raw.operationRef);
    return undefined;
  };

  /** Links are not in the graph (diagnostic response.links): read from the raw response object. A link with no resolvable target is left out. */
  const links = (responsePointer: JsonPointer): ContractLink[] => {
    const raw = doc.get(responsePointer);
    if (!isRecord(raw) || !isRecord(raw.links)) return [];
    const out: ContractLink[] = [];
    for (const [name, written] of Object.entries(raw.links)) {
      let pointer = pointerChild(responsePointer, "links", name);
      let link: unknown = written;
      if (isRecord(link) && typeof link.$ref === "string" && link.$ref.startsWith("#")) {
        pointer = link.$ref as JsonPointer;
        link = doc.get(pointer);
      }
      if (!isRecord(link)) continue;
      const target = linkTarget(link);
      if (!target) continue;
      const parameters: Record<string, string> = {};
      if (isRecord(link.parameters)) {
        for (const [input, expression] of Object.entries(link.parameters)) if (typeof expression === "string") parameters[input] = expression;
      }
      out.push({ name, target, parameters, ...(typeof link.requestBody === "string" ? { requestBody: link.requestBody } : {}), pointer });
    }
    return out;
  };

  const schemeDecl = (id: SchemeId): AuthSchemeDecl => graph.auth.schemes.get(id) ?? { kind: "unsupported", raw: id };

  const security = (node: OperationNode): SecurityAlternative[] => {
    // `degraded`: the graph's requirements are a fallback a client can send, not what the operation wrote.
    if (node.auth.degraded !== undefined) {
      const own = doc.get(pointerChild(node.pointer, "security"));
      const written = Array.isArray(own) ? own : Array.isArray(doc.root.security) ? doc.root.security : undefined;
      if (written) {
        return written.filter(isRecord).map((group) => ({
          schemes: Object.entries(group).map(([id, scopes]) => ({
            id,
            decl: schemeDecl(id),
            scopes: Array.isArray(scopes) ? scopes.filter((scope): scope is string => typeof scope === "string") : [],
          })),
        }));
      }
    }
    return node.auth.requirements.map((requirement) => ({
      schemes: requirement.schemes.map((use) => ({ id: use.scheme, decl: schemeDecl(use.scheme), scopes: use.scopes })),
    }));
  };

  const operation = (key: OperationKey): ContractOperation | undefined => {
    const known = built.get(key);
    if (known) return known;
    const node = graph.operations.get(key);
    if (!node) return undefined;
    const body: ContractBody | undefined = node.body
      ? { required: node.body.required, media: node.body.media.map((entry) => media(entry, "request")) }
      : undefined;
    const responses: ContractResponse[] = node.responses.map((use) => {
      const decl = index.response(use.response);
      return {
        status: use.status,
        headers: decl.headers.map(header),
        media: decl.content.map((entry) => media(entry, "response")),
        links: links(decl.pointer),
        pointer: decl.pointer,
        usePointer: use.pointer,
      };
    });
    const made: ContractOperation = {
      key,
      node,
      safety: safetyOf(node, sideEffectGets),
      params: node.params.map(param),
      ...(body ? { body } : {}),
      responses,
      security: security(node),
    };
    built.set(key, made);
    return made;
  };

  const examplesOf = (key: OperationKey): readonly ExampleIssue[] => {
    const known = exampleIssues.get(key);
    if (known) return known;
    const op = operation(key);
    const node = graph.operations.get(key);
    const out: ExampleIssue[] = [];
    if (op && node) {
      for (const item of op.params) {
        for (const bad of judgeExamples(item.decl.examples, item.schema, "request").invalid) {
          out.push({ operation: key, where: "param", pointer: item.decl.pointer, name: item.decl.wire, example: bad.example, issues: bad.issues });
        }
      }
      (node.body?.media ?? []).forEach((entry, at) => {
        for (const bad of judgeExamples(entry.examples, op.body?.media[at]?.schema, "request").invalid) {
          out.push({ operation: key, where: "request-body", pointer: entry.pointer, name: entry.mediaType, example: bad.example, issues: bad.issues });
        }
      });
      node.responses.forEach((use, at) => {
        index.response(use.response).content.forEach((entry, mediaAt) => {
          for (const bad of judgeExamples(entry.examples, op.responses[at]?.media[mediaAt]?.schema, "response").invalid) {
            out.push({ operation: key, where: "response", pointer: entry.pointer, name: entry.mediaType, status: use.status, example: bad.example, issues: bad.issues });
          }
        });
      });
    }
    exampleIssues.set(key, out);
    return out;
  };

  return {
    digest: doc.digest,
    dialect: doc.dialect,
    doc,
    graph,
    index,
    basePaths,
    keys: () => keys,
    operation,
    route: (method: string, rawPath: string): RouteMatch<OperationKey> => matchRoute(table, method, rawPath),
    exampleIssues: examplesOf,
    notJudged: () => pool.notJudgedAll(),
    stats: () => ({ operationsBuilt: built.size, validatorsCompiled: pool.compiled(), compileMs: Math.round(pool.compileMs()) }),
  };
}
