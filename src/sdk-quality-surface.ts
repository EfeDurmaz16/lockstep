import { spawnSync } from "node:child_process";
import type { LanguageWord } from "./client/targets/registry.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import ts from "typescript";
import { clientClassName, type SurfaceOperationPlan, type SurfacePlan } from "./legacy-emit/plan.js";
import {
  operationRef,
  operationsOf,
  type ApiIR,
  type Operation,
  type Schema,
} from "./ir.js";
import { legacyNames } from "./legacy-emit/adapter.js";
import { asObject, listItemsPath, unionArraySchema } from "./schema.js";

export type PublicSurfaceLanguage = LanguageWord<"ts" | "python">;
export type PublicSurfaceParameterLocation = "path" | "body" | "query" | "header" | "cookie" | "control";
export type PublicSurfaceTypeEscape = "any" | "Any" | "unknown" | "object" | "SimpleNamespace";

export interface PublicSurfaceParameter {
  name: string;
  wireNames: string[];
  location: PublicSurfaceParameterLocation;
  required: boolean;
  keywordOnly: boolean;
  type: string;
  typeEscapes: PublicSurfaceTypeEscape[];
  /** The property names of the parameter's type (a TypeScript params object). */
  members?: string[];
}

export interface PublicSurfaceDocumentationEvidence {
  present: boolean;
  summary: string;
  parameters: string[];
  returns: boolean;
  throws: boolean;
}

export interface PublicSurfaceCompletionEvidence {
  client: boolean;
  resource: boolean;
  operation: boolean;
}

export interface PublicSurfaceCallable {
  coordinate: string;
  present: boolean;
  async: boolean;
  completion: PublicSurfaceCompletionEvidence;
  parameters: PublicSurfaceParameter[];
  returnType: string;
  returnTypeEscapes: PublicSurfaceTypeEscape[];
  documentation: PublicSurfaceDocumentationEvidence;
  typeEscapes: PublicSurfaceTypeEscape[];
}

export interface PublicSurfaceCapabilities {
  pagination: { present: boolean; coordinates: string[] };
  auth: { clientConfiguration: boolean; required: boolean };
  stream: { present: boolean; coordinates: string[] };
  error: { apiError: boolean; documented: boolean };
}

export interface PublicSurfaceOperation {
  operationRef: string;
  operationId: string;
  primary: PublicSurfaceCallable;
  raw: PublicSurfaceCallable;
  asyncPrimary?: PublicSurfaceCallable;
  asyncRaw?: PublicSurfaceCallable;
  syncAsyncParity: { applicable: boolean; primary: boolean; raw: boolean };
  capabilities: PublicSurfaceCapabilities;
  typeEscapes: PublicSurfaceTypeEscape[];
}

export interface PublicSurfaceManifest {
  format: 1;
  language: PublicSurfaceLanguage;
  artifact: string;
  client: string;
  diagnostics: string[];
  operations: PublicSurfaceOperation[];
  unplannedCoordinates: string[];
  typeEscapes: PublicSurfaceTypeEscape[];
  /** The surface-contract.json operations the coordinates were planned from. */
  surfaceContract: ContractOperation[];
}

export interface PublicSurfaceMismatch {
  language: PublicSurfaceLanguage;
  operationRef?: string;
  code: string;
  expected: unknown;
  actual: unknown;
}

export interface PublicSurfaceComparison {
  ok: boolean;
  mismatches: PublicSurfaceMismatch[];
}

export interface PublicSurfaceGateResult extends PublicSurfaceComparison {
  manifests: PublicSurfaceManifest[];
}

interface ExpectedParameter {
  name: string;
  wireNames: string[];
  location: PublicSurfaceParameterLocation;
  required: boolean;
}

interface InspectedSignature {
  present: boolean;
  async: boolean;
  parameters: Array<{ name: string; required: boolean; keywordOnly: boolean; type: string; typeEscapes: PublicSurfaceTypeEscape[]; members?: string[] }>;
  returnType: string;
  returnTypeEscapes: PublicSurfaceTypeEscape[];
  documentation: PublicSurfaceDocumentationEvidence;
  typeEscapes: PublicSurfaceTypeEscape[];
}

const EMPTY_DOCUMENTATION: PublicSurfaceDocumentationEvidence = Object.freeze({
  present: false,
  summary: "",
  parameters: [],
  returns: false,
  throws: false,
});

const TYPE_ESCAPE_ORDER: readonly PublicSurfaceTypeEscape[] = ["any", "Any", "unknown", "object", "SimpleNamespace"];

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedUnique<T extends string>(values: Iterable<T>): T[] {
  return [...new Set(values)].sort(compareText);
}

function sortedEscapes(values: Iterable<PublicSurfaceTypeEscape>): PublicSurfaceTypeEscape[] {
  const found = new Set(values);
  return TYPE_ESCAPE_ORDER.filter((value) => found.has(value));
}

/** One field of an operation as the kit's surface contract names it per language. */
interface NativeField {
  id: string;
  in: "path" | "query" | "header" | "cookie" | "body";
  wire: string;
  required: boolean;
  ts?: string;
  python?: string;
}

/** The native coordinates of one operation: the accessor chain and method per language, and its fields. */
interface NativeOperation {
  ts: string[];
  python: string[];
  fields: NativeField[];
}

interface SurfaceRow {
  op: Operation;
  plan: SurfaceOperationPlan;
  ref: string;
  native: NativeOperation;
}

export interface ContractOperation {
  key: string;
  operationId: string;
  names: { ts?: { path: string[] }; python?: { path: string[] } };
  fields: Array<{ id: string; in: NativeField["in"]; wire: string; required: boolean; names: { ts?: string; python?: string } }>;
}

/**
 * The kit's surface-contract.json, the public surface the client model planned (design-pr6 4.12). The gate reads
 * the planned chains and names from it and checks the sold declarations against them; the IR still decides what
 * each operation must accept and return.
 */
function contractOperations(files: Readonly<Record<string, string>>): ContractOperation[] {
  const text = files["surface-contract.json"];
  if (text === undefined) throw new Error("surface-contract.json is required for public-surface inspection");
  const parsed = JSON.parse(text) as { schema?: string; operations?: ContractOperation[] };
  if (parsed.schema !== "lockstep.surface-contract/v2" || !Array.isArray(parsed.operations)) {
    throw new Error("surface-contract.json is not a lockstep.surface-contract/v2 document");
  }
  return parsed.operations;
}

interface ManifestPackages {
  ts?: { clientExport?: string };
  python?: { clientClass?: string; asyncClientClass?: string };
}

/** The client names surface-manifest.v2.json gives the packages; the legacy plan's name when a kit has none. */
function manifestPackages(files: Readonly<Record<string, string>>): ManifestPackages {
  const text = files["surface-manifest.v2.json"];
  if (text === undefined) return {};
  return (JSON.parse(text) as { packages?: ManifestPackages }).packages ?? {};
}

function typescriptClientName(api: ApiIR, files: Readonly<Record<string, string>>): string {
  return manifestPackages(files).ts?.clientExport ?? clientClassName(api);
}

function pythonClientNames(api: ApiIR, files: Readonly<Record<string, string>>): { sync: string; async: string } {
  const python = manifestPackages(files).python;
  return { sync: python?.clientClass ?? clientClassName(api), async: python?.asyncClientClass ?? `Async${clientClassName(api)}` };
}

function nativeOperation(contract: readonly ContractOperation[], op: Operation): NativeOperation {
  const route = `${op.method.toUpperCase()} ${op.path}`;
  const matches = contract.filter((candidate) =>
    candidate.operationId === op.id && (candidate.key === route || candidate.key.startsWith(`${route}#`)));
  if (matches.length !== 1) throw new Error(`surface contract has ${matches.length} entries for ${route} ${op.id}`);
  const entry = matches[0]!;
  const ts = entry.names.ts?.path;
  const python = entry.names.python?.path;
  if (!ts?.length || !python?.length) throw new Error(`surface contract names no TypeScript or Python method for ${route}`);
  return {
    ts: [...ts],
    python: [...python],
    fields: entry.fields.map((field) => ({
      id: field.id,
      in: field.in,
      wire: field.wire,
      required: field.required,
      ...(field.names.ts ? { ts: field.names.ts } : {}),
      ...(field.names.python ? { python: field.names.python } : {}),
    })),
  };
}

function operationRows(api: ApiIR, plan: SurfacePlan, files: Readonly<Record<string, string>>): SurfaceRow[] {
  if (plan.version !== 1) throw new Error(`unsupported SurfacePlan version ${String(plan.version)}`);
  const operations = operationsOf(api);
  if (plan.operations.length !== operations.length) {
    throw new Error(`SurfacePlan operation count ${plan.operations.length} differs from IR count ${operations.length}`);
  }
  const identities = plan.operations.map((candidate) =>
    `${candidate.sourceResource}\0${candidate.operationId}\0${candidate.method}\0${candidate.path}`,
  );
  if (new Set(identities).size !== identities.length) throw new Error("SurfacePlan contains duplicate operation identities");
  const contract = contractOperations(files);
  const used = new Set<SurfaceOperationPlan>();
  const rows = operations.map((op) => {
    const matches = plan.operations.filter((candidate) =>
      candidate.operationId === op.id
      && candidate.method === op.method.toUpperCase()
      && candidate.path === op.path,
    );
    if (matches.length > 1) throw new Error(`SurfacePlan operation is ambiguous for ${op.method.toUpperCase()} ${op.path}`);
    const planned = matches[0];
    if (!planned) throw new Error(`surface plan missing ${op.method.toUpperCase()} ${op.path}`);
    used.add(planned);
    return { op, plan: planned, ref: operationRef(api, op), native: nativeOperation(contract, op) };
  });
  if (used.size !== plan.operations.length) throw new Error("SurfacePlan contains an operation outside the IR");
  return rows.sort((left, right) => compareText(left.ref, right.ref));
}

function effectiveAuthRequired(api: ApiIR, op: Operation): boolean {
  const requirements = op.authRequirements ?? api.authRequirements;
  if (requirements) return requirements.length > 0 && !requirements.some((alternative) => alternative.schemes.length === 0);
  return (api.authScheme?.kind ?? api.auth) !== "none";
}

const TYPESCRIPT_REQUEST_OBJECT_NAMES = new Set(["input", "params", "request"]);

/** The wire name a field stands for: the whole body is "body". */
function fieldWire(field: NativeField): string {
  return field.in === "body" && field.id === "body" ? "body" : field.wire;
}

function fieldLocation(field: NativeField): PublicSurfaceParameterLocation {
  return field.in;
}

/**
 * The TypeScript call shape (design-pr6 4.12): path values positional in URL order, then one params object for the
 * query, header, cookie and body fields, then the runtime's RequestOptions.
 */
/** The fields a language spells: one the plan gives no name there (a header the runtime sets from an option) is not an argument. */
function spelled(row: SurfaceRow, language: "ts" | "python"): NativeField[] {
  return row.native.fields.filter((field) => field[language] !== undefined);
}

function typescriptExpectedParameters(row: SurfaceRow): ExpectedParameter[] {
  const paths = spelled(row, "ts").filter((field) => field.in === "path");
  const rest = spelled(row, "ts").filter((field) => field.in !== "path");
  return [
    ...paths.map((field): ExpectedParameter => ({ name: field.ts ?? field.wire, wireNames: [field.wire], location: "path", required: true })),
    ...(rest.length ? [{
      name: "params",
      wireNames: sortedUnique(rest.map(fieldWire)),
      location: "body" as const,
      required: rest.some((field) => field.required),
    }] : []),
    { name: "options", wireNames: [], location: "control", required: false },
  ];
}

/** The TypeScript names the params object must declare, one per non-path field. */
function typescriptRequestMembers(row: SurfaceRow): string[] {
  return sortedUnique(spelled(row, "ts").filter((field) => field.in !== "path").map((field) => field.ts ?? field.wire));
}

/**
 * The Python call shape: path values positional, every other field keyword-only (required ones first, so a reader
 * sees what a call must pass), then the request options.
 */
function pythonExpectedParameters(row: SurfaceRow): ExpectedParameter[] {
  const keyword = spelled(row, "python").filter((field) => field.in !== "path");
  return [
    ...spelled(row, "python").filter((field) => field.in === "path").map((field): ExpectedParameter => ({
      name: field.python ?? field.wire,
      wireNames: [field.wire],
      location: "path",
      required: true,
    })),
    ...[...keyword.filter((field) => field.required), ...keyword.filter((field) => !field.required)].map((field): ExpectedParameter => ({
      name: field.python ?? field.wire,
      wireNames: [fieldWire(field)],
      location: fieldLocation(field),
      required: field.required,
    })),
    { name: "**request_options", wireNames: [], location: "control", required: false },
  ];
}

function attachExpectedParameters(
  inspected: InspectedSignature,
  expected: readonly ExpectedParameter[],
): PublicSurfaceParameter[] {
  const named = new Set(inspected.parameters.map((parameter) => parameter.name));
  return inspected.parameters.map((parameter, index) => {
    // By name; else the planned slot at the same position when no other parameter claims it by name. A parameter
    // that takes a control slot's place is still a wire input: only the planned option names are controls.
    const positional = expected[index];
    const contract = expected.find((candidate) => candidate.name === parameter.name)
      ?? (positional && !named.has(positional.name) && positional.location !== "control" ? positional : undefined);
    return {
      name: parameter.name,
      wireNames: contract?.wireNames ?? [],
      location: contract?.location ?? "body",
      required: parameter.required,
      keywordOnly: parameter.keywordOnly,
      type: parameter.type,
      typeEscapes: parameter.typeEscapes,
      ...(parameter.members ? { members: parameter.members } : {}),
    };
  });
}

function callable(
  coordinate: string,
  inspected: InspectedSignature,
  completion: PublicSurfaceCompletionEvidence,
  expected: readonly ExpectedParameter[],
): PublicSurfaceCallable {
  return {
    coordinate,
    present: inspected.present,
    async: inspected.async,
    completion,
    parameters: attachExpectedParameters(inspected, expected),
    returnType: inspected.returnType,
    returnTypeEscapes: inspected.returnTypeEscapes,
    documentation: inspected.documentation,
    typeEscapes: inspected.typeEscapes,
  };
}

function signaturesEqual(left: PublicSurfaceCallable | undefined, right: PublicSurfaceCallable | undefined): boolean {
  if (!left || !right || !left.present || !right.present) return false;
  // The async twin returns the Async spelling of the same runtime wrapper (AsyncPaginator, AsyncStream).
  const twin = (type: string): string => type.replace(/\b(?:Sync|Async)(Paginator|Page|Stream)\b/g, "$1");
  return JSON.stringify({ parameters: left.parameters, returnType: twin(left.returnType) })
    === JSON.stringify({ parameters: right.parameters, returnType: twin(right.returnType) });
}

function operationEscapes(operation: Omit<PublicSurfaceOperation, "typeEscapes">): PublicSurfaceTypeEscape[] {
  return sortedEscapes([
    ...operation.primary.typeEscapes,
    ...operation.raw.typeEscapes,
    ...(operation.asyncPrimary?.typeEscapes ?? []),
    ...(operation.asyncRaw?.typeEscapes ?? []),
  ]);
}

interface TypeScriptInspection {
  completions: (coordinate: string) => Map<string, { deprecated: boolean }>;
  inspect: (coordinate: string) => InspectedSignature;
  /** Whether the value a coordinate's call returns has every named member (asResponse, withResponse). */
  returnHas: (coordinate: string, members: readonly string[]) => boolean;
  exported: Set<string>;
  clientAuth: boolean;
  diagnostics: string[];
}

const SOLD_ROOT = "/__lockstep_public_surface__";
/** The sold TypeScript entry: package.json's root export resolves its declarations here. */
const TYPESCRIPT_ARTIFACT = "dist/sdk.d.mts";
/** Client options that carry a credential (runtime/ts ClientOptions): the client can be configured to authenticate. */
const TYPESCRIPT_CREDENTIAL_OPTIONS = ["apiKey", "token", "auth", "username", "password", "clientId", "clientSecret", "credentials"];

function typeScriptInspection(files: Readonly<Record<string, string>>, client: string, coordinates: readonly string[]): TypeScriptInspection {
  const declarationPath = `${SOLD_ROOT}/${TYPESCRIPT_ARTIFACT}`;
  const probePath = `${SOLD_ROOT}/probe.mts`;
  // Every declaration the package ships: the entry re-exports the module tree under dist/sdk/.
  const virtual = new Map<string, string>();
  for (const [path, text] of Object.entries(files)) {
    // The SDK entry and its module tree; the CLI and MCP declarations beside it are other surfaces.
    if ((path === TYPESCRIPT_ARTIFACT || path.startsWith("dist/sdk/")) && path.endsWith(".d.mts")) virtual.set(`${SOLD_ROOT}/${path}`, text);
  }
  const directories = new Set<string>();
  for (const path of virtual.keys()) {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) directories.add(path.slice(0, at));
  }
  const completionCoordinates = sortedUnique([
    "client",
    ...coordinates.flatMap((coordinate) => {
      const pieces = coordinate.split(".");
      return pieces.slice(1, -1).map((_, index) => pieces.slice(0, index + 2).join("."));
    }),
  ]);
  const completionLines = completionCoordinates.map((coordinate, index) => `${coordinate}.__lockstep_completion_${index};`);
  const signatureLines = sortedUnique(coordinates).map((coordinate) => `${coordinate};`);
  const probeText = [
    `import type { ${client} } from "./dist/sdk.mjs";`,
    `declare const client: ${client};`,
    ...completionLines,
    ...signatureLines,
    "",
  ].join("\n");
  virtual.set(probePath, probeText);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    types: [],
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.asynciterable.d.ts"],
  };
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => [...virtual.keys()],
    getScriptVersion: () => "1",
    getScriptSnapshot: (fileName) => {
      const text = virtual.get(fileName) ?? (fileName.startsWith(SOLD_ROOT) ? undefined : ts.sys.readFile(fileName));
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => SOLD_ROOT,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (compilerOptions) => ts.getDefaultLibFilePath(compilerOptions),
    // The sold tree is closed: nothing under the probe root resolves from disk.
    fileExists: (fileName) => virtual.has(fileName) || (!fileName.startsWith(SOLD_ROOT) && ts.sys.fileExists(fileName)),
    readFile: (fileName) => virtual.get(fileName) ?? (fileName.startsWith(SOLD_ROOT) ? undefined : ts.sys.readFile(fileName)),
    directoryExists: (name) => directories.has(name) || name === SOLD_ROOT || (!name.startsWith(SOLD_ROOT) && ts.sys.directoryExists(name)),
    getDirectories: (name) => name.startsWith(SOLD_ROOT) ? [] : ts.sys.getDirectories(name),
    readDirectory: ts.sys.readDirectory,
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  const program = service.getProgram();
  const checker = program?.getTypeChecker();
  const declaration = program?.getSourceFile(declarationPath);
  const probe = program?.getSourceFile(probePath);
  if (!program || !checker || !declaration || !probe) throw new Error("TypeScript LanguageService did not load the sold declaration");
  const sold = [...virtual.keys()].filter((path) => path !== probePath);
  for (const path of sold) {
    const syntax = service.getSyntacticDiagnostics(path);
    if (syntax.length) throw new Error(`sold TypeScript declaration ${path.slice(SOLD_ROOT.length + 1)} is not syntactically valid: ${ts.flattenDiagnosticMessageText(syntax[0]!.messageText, "\n")}`);
  }
  const declarationDiagnostics = [
    ...sold.flatMap((path) => service.getSemanticDiagnostics(path).map((diagnostic) =>
      `${path.slice(SOLD_ROOT.length + 1)}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`)),
    // The probe imports the client from the entry: a client the entry does not export is a diagnostic too.
    ...service.getSemanticDiagnostics(probePath)
      .filter((diagnostic) => diagnostic.start !== undefined && diagnostic.start < probeText.indexOf("\n"))
      .map((diagnostic) => `probe: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`),
  ];
  const soldFiles = new Set(sold.map((path) => program.getSourceFile(path)).filter((file): file is ts.SourceFile => Boolean(file)));

  const completionPositions = new Map<string, number>();
  completionCoordinates.forEach((coordinate, index) => {
    const marker = `__lockstep_completion_${index}`;
    const markerAt = probeText.indexOf(marker);
    if (markerAt < 0) throw new Error(`completion marker missing for ${coordinate}`);
    completionPositions.set(coordinate, markerAt);
  });
  const completions = (coordinate: string): Map<string, { deprecated: boolean }> => {
    const position = completionPositions.get(coordinate);
    if (position === undefined) return new Map();
    return new Map((service.getCompletionsAtPosition(probePath, position, {})?.entries ?? [])
      .filter((entry) => entry.kind === ts.ScriptElementKind.memberFunctionElement || entry.kind === ts.ScriptElementKind.memberVariableElement
        || entry.kind === ts.ScriptElementKind.memberGetAccessorElement || entry.kind === ts.ScriptElementKind.memberAccessorVariableElement)
      .map((entry) => [entry.name, { deprecated: (entry.kindModifiers ?? "").split(",").includes("deprecated") }]));
  };

  const accessByCoordinate = new Map<string, ts.PropertyAccessExpression>();
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) {
      const text = node.getText(probe);
      if (coordinates.includes(text)) accessByCoordinate.set(text, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(probe);

  const collectTypeEscapes = (type: ts.Type, seen = new Set<ts.Type>()): PublicSurfaceTypeEscape[] => {
    if (seen.has(type)) return [];
    seen.add(type);
    const out: PublicSurfaceTypeEscape[] = [];
    if (type.flags & ts.TypeFlags.Any) out.push("any");
    if (type.flags & ts.TypeFlags.Unknown) out.push("unknown");
    const symbol = type.aliasSymbol ?? type.getSymbol();
    if (symbol?.getName() === "SimpleNamespace") out.push("SimpleNamespace");
    if (type.isUnionOrIntersection()) {
      for (const item of type.types) out.push(...collectTypeEscapes(item, seen));
    }
    const refs = type as ts.TypeReference;
    for (const argument of checker.getTypeArguments(refs)) out.push(...collectTypeEscapes(argument, seen));
    for (const argument of type.aliasTypeArguments ?? []) out.push(...collectTypeEscapes(argument, seen));
    // Models and params types: what the kit declares, not the runtime it vendors under sdk/core.
    const declarations = symbol?.declarations?.filter((item) => soldFiles.has(item.getSourceFile()) && !item.getSourceFile().fileName.includes("/dist/sdk/core/")) ?? [];
    for (const item of declarations) {
      if (ts.isTypeAliasDeclaration(item)) out.push(...collectTypeEscapes(checker.getTypeFromTypeNode(item.type), seen));
      if (ts.isInterfaceDeclaration(item) || ts.isTypeLiteralNode(item)) {
        for (const member of item.members) {
          if (ts.isPropertySignature(member) && member.type) out.push(...collectTypeEscapes(checker.getTypeFromTypeNode(member.type), seen));
          if (ts.isIndexSignatureDeclaration(member)) out.push(...collectTypeEscapes(checker.getTypeFromTypeNode(member.type), seen));
        }
      }
    }
    if (type.flags & ts.TypeFlags.Object && symbol?.flags !== undefined && symbol.flags & ts.SymbolFlags.TypeLiteral) {
      for (const property of type.getProperties()) {
        const node = property.valueDeclaration ?? property.declarations?.[0];
        if (node) out.push(...collectTypeEscapes(checker.getTypeOfSymbolAtLocation(property, node), seen));
      }
    }
    return sortedEscapes(out);
  };

  // A type as its structure reads: a model alias (ResponseSchema = Array<Customer>) is spelled out one level, also
  // inside the runtime's APIPromise<T> and PagePromise<Item, Body>, so the gate sees an array where the spec has one.
  const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;
  const expand = (type: ts.Type, node: ts.Node): string => checker.typeToString(type, node, flags | ts.TypeFormatFlags.InTypeAlias);
  const shown = (type: ts.Type, node: ts.Node): string => {
    const wrapper = type.getSymbol();
    const args = type.flags & ts.TypeFlags.Object ? checker.getTypeArguments(type as ts.TypeReference) : [];
    if (wrapper && args.length && soldFiles.has(wrapper.declarations?.[0]?.getSourceFile() as ts.SourceFile) && wrapper.declarations?.[0]?.getSourceFile().fileName.includes("/dist/sdk/core/")) {
      return `${wrapper.getName()}<${args.map((arg) => expand(arg, node)).join(", ")}>`;
    }
    return expand(type, node);
  };
  const absent: InspectedSignature = { present: false, async: true, parameters: [], returnType: "", returnTypeEscapes: [], documentation: EMPTY_DOCUMENTATION, typeEscapes: [] };
  const signatureOf = (coordinate: string): { access: ts.PropertyAccessExpression; symbol: ts.Symbol; signature: ts.Signature } | undefined => {
    const access = accessByCoordinate.get(coordinate);
    if (!access) return undefined;
    const symbol = checker.getSymbolAtLocation(access.name);
    const type = checker.getTypeAtLocation(access);
    const signature = checker.getSignaturesOfType(type, ts.SignatureKind.Call)[0];
    return symbol && signature ? { access, symbol, signature } : undefined;
  };
  const inspect = (coordinate: string): InspectedSignature => {
    const found = signatureOf(coordinate);
    if (!found) return absent;
    const { access, symbol, signature } = found;
    const parameters = signature.parameters.map((parameter) => {
      const declarationNode = parameter.valueDeclaration ?? parameter.declarations?.[0] ?? access;
      const parameterType = checker.getTypeOfSymbolAtLocation(parameter, declarationNode);
      const declarationWithQuestion = declarationNode as ts.ParameterDeclaration;
      // Only a params type the kit declares has members to compare; a string or the runtime's RequestOptions does not.
      const own = checker.getNonNullableType(parameterType);
      const ownSymbol = own.aliasSymbol ?? own.getSymbol();
      const declared = Boolean(ownSymbol?.declarations?.some((item) => soldFiles.has(item.getSourceFile()) && !item.getSourceFile().fileName.includes("/dist/sdk/core/")));
      const members = declared ? own.getProperties().map((property) => property.getName()) : undefined;
      return {
        name: parameter.getName(),
        required: !(parameter.flags & ts.SymbolFlags.Optional) && !declarationWithQuestion.questionToken && !declarationWithQuestion.initializer,
        keywordOnly: false,
        type: shown(parameterType, declarationNode),
        typeEscapes: collectTypeEscapes(parameterType),
        ...(members ? { members: sortedUnique(members) } : {}),
      };
    });
    const returnType = signature.getReturnType();
    const tags = symbol.getJsDocTags(checker);
    // The summary is the first line; the route and the description follow it in the same comment.
    const summary = ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim().split("\n", 1)[0]?.trim() ?? "";
    const docs = {
      present: Boolean(summary || tags.length),
      summary,
      parameters: sortedUnique(tags.filter((tag) => tag.name === "param").map((tag) => {
        const text = typeof tag.text === "string" ? tag.text : ts.displayPartsToString(tag.text);
        return text.trim().split(/\s+/, 1)[0] ?? "";
      }).filter(Boolean)),
      returns: tags.some((tag) => tag.name === "returns" || tag.name === "return"),
      throws: tags.some((tag) => tag.name === "throws" || tag.name === "throw"),
    };
    return {
      present: true,
      async: true,
      parameters,
      returnType: shown(returnType, access),
      returnTypeEscapes: collectTypeEscapes(returnType),
      documentation: docs,
      typeEscapes: sortedEscapes([...parameters.flatMap((parameter) => parameter.typeEscapes), ...collectTypeEscapes(returnType)]),
    };
  };
  const returnHas = (coordinate: string, members: readonly string[]): boolean => {
    const found = signatureOf(coordinate);
    if (!found) return false;
    const returned = found.signature.getReturnType();
    return members.every((member) => Boolean(returned.getProperty(member)));
  };

  const moduleSymbol = checker.getSymbolAtLocation(declaration);
  const exports = moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : [];
  const exported = new Set(exports.map((symbol) => symbol.getName()));
  const exportedClient = exports.find((symbol) => symbol.getName() === client);
  const clientSymbol = exportedClient && exportedClient.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exportedClient) : exportedClient;
  const typeCarriesAuth = (type: ts.Type): boolean => TYPESCRIPT_CREDENTIAL_OPTIONS.some((name) => Boolean(type.getProperty(name)));
  const clientAuth = Boolean(clientSymbol?.declarations?.some((clientDeclaration) =>
    ts.isClassDeclaration(clientDeclaration) && clientDeclaration.members.some((member) =>
      ts.isConstructorDeclaration(member) && member.parameters.some((parameter) => {
        if (ts.isIdentifier(parameter.name) && TYPESCRIPT_CREDENTIAL_OPTIONS.includes(parameter.name.text)) return true;
        return Boolean(parameter.type && typeCarriesAuth(checker.getTypeFromTypeNode(parameter.type)));
      })),
  ));
  return { completions, inspect, returnHas, exported, clientAuth, diagnostics: sortedUnique(declarationDiagnostics) };
}

function completionEvidence(
  inspection: TypeScriptInspection,
  coordinate: string,
): PublicSurfaceCompletionEvidence {
  const parts = coordinate.split(".");
  const parent = parts.slice(0, -1).join(".");
  const operation = parts.at(-1) ?? "";
  // Every accessor on the way: client.orders, then client.orders.items.
  const chain = parts.slice(1, -1).every((member, index) => inspection.completions(parts.slice(0, index + 1).join(".")).has(member));
  return {
    client: chain,
    resource: parts.length === 2 || inspection.completions(parent).has(operation),
    operation: inspection.inspect(coordinate).present,
  };
}

/** A pager alias the plan puts beside a list (`paginate`, `paginateItems`, `paginate_items`): the same call, named for `for await`. */
function isPagerAlias(name: string): boolean {
  return /^paginate(?:[A-Z_][A-Za-z0-9_]*)?$/.test(name);
}

/** The item a native pager yields: TypeScript PagePromise<Item, Body>, Python SyncPaginator[Item] or AsyncPaginator[Item]. */
function pagerItemType(type: string, language: PublicSurfaceLanguage): string | undefined {
  const names = language === "typescript" ? ["PagePromise", "Page"] : ["SyncPaginator", "AsyncPaginator", "SyncPage", "AsyncPage"];
  return genericTypeArguments(type.trim(), names)?.arguments[0];
}

/** The event a native stream yields: TypeScript APIPromise<Stream<Event>>, Python Stream[Event] or AsyncStream[Event]. */
function streamEventType(type: string, language: PublicSurfaceLanguage): string | undefined {
  let current = type.trim();
  if (language === "typescript") current = genericTypeArgument(current, ["APIPromise", "Promise"])?.argument ?? current;
  return genericTypeArguments(current, language === "typescript" ? ["Stream"] : ["Stream", "AsyncStream"])?.arguments[0];
}

function pagerMatches(api: ApiIR, op: Operation, type: string, language: PublicSurfaceLanguage): boolean {
  const item = pagerItemType(type, language);
  return item !== undefined && kindsCompatible(schemaTypeKinds(api, paginationItemSchema(api, op)), inspectedTypeKinds(item, language));
}

function streamMatches(api: ApiIR, op: Operation, type: string, language: PublicSurfaceLanguage): boolean {
  const event = streamEventType(type, language);
  return event !== undefined && kindsCompatible(expectedReturnTypeKinds(api, op, language), inspectedTypeKinds(event, language));
}

function primaryCoordinate(row: SurfaceRow, language: PublicSurfaceLanguage, asyncClient = false): string {
  const path = language === "typescript" ? row.native.ts : row.native.python;
  return `${asyncClient ? "asyncClient" : "client"}.${path.join(".")}`;
}

/** The raw response of a TypeScript call: the same method's APIPromise, read with asResponse() or withResponse(). */
function typescriptRawCoordinate(row: SurfaceRow): string {
  return `${primaryCoordinate(row, "typescript")}().asResponse`;
}

/** The raw response of a Python call: the resource's with_raw_response view of the same method. */
function pythonRawCoordinate(row: SurfaceRow, asyncClient = false): string {
  const path = row.native.python;
  return `${asyncClient ? "asyncClient" : "client"}.${[...path.slice(0, -1), "with_raw_response", path.at(-1)!].join(".")}`;
}

/** Every accessor chain the plan puts operations under, parents included: ["orders"], ["orders", "items"]. */
function resourceChains(rows: readonly SurfaceRow[], language: PublicSurfaceLanguage): string[][] {
  const out = new Map<string, string[]>();
  for (const row of rows) {
    const path = language === "typescript" ? row.native.ts : row.native.python;
    for (let length = 1; length < path.length; length += 1) out.set(path.slice(0, length).join("."), path.slice(0, length));
  }
  return [...out.values()].sort((left, right) => compareText(left.join("."), right.join(".")));
}

export function inspectTypeScriptPublicSurface(
  api: ApiIR,
  files: Readonly<Record<string, string>>,
  plan: SurfacePlan = legacyNames(api).surface,
): PublicSurfaceManifest {
  const artifact = TYPESCRIPT_ARTIFACT;
  if (files[artifact] === undefined) throw new Error(`${artifact} is required for TypeScript public-surface inspection`);
  const rows = operationRows(api, plan, files);
  const chains = resourceChains(rows, "typescript");
  const pagerCandidates = (row: SurfaceRow): string[] => isExpectedPageable(api, row.op)
    ? [primaryCoordinate(row, "typescript")]
    : [];
  const coordinates = sortedUnique(rows.flatMap((row) => [primaryCoordinate(row, "typescript"), ...pagerCandidates(row)]));
  const client = typescriptClientName(api, files);
  const first = typeScriptInspection(files, client, coordinates);
  // Pager aliases are found on the resource, then inspected beside the primary they repeat.
  const aliases = new Map<string, string[]>();
  for (const row of rows) {
    if (!isExpectedPageable(api, row.op)) continue;
    const parent = primaryCoordinate(row, "typescript").split(".").slice(0, -1).join(".");
    aliases.set(row.ref, [...first.completions(parent).keys()].filter(isPagerAlias).map((name) => `${parent}.${name}`));
  }
  const inspection = aliases.size
    ? typeScriptInspection(files, client, sortedUnique([...coordinates, ...[...aliases.values()].flat()]))
    : first;
  const operations = rows.map((row): PublicSurfaceOperation => {
    const coordinate = primaryCoordinate(row, "typescript");
    const expected = typescriptExpectedParameters(row);
    const primaryInspected = inspection.inspect(coordinate);
    const completion = completionEvidence(inspection, coordinate);
    const primary = callable(coordinate, primaryInspected, completion, expected);
    const rawPresent = primaryInspected.present && inspection.returnHas(coordinate, ["asResponse", "withResponse"]);
    const raw = callable(
      typescriptRawCoordinate(row),
      rawPresent ? { ...primaryInspected, returnType: "Promise<Response>", returnTypeEscapes: [], documentation: EMPTY_DOCUMENTATION, typeEscapes: sortedEscapes(primaryInspected.parameters.flatMap((parameter) => parameter.typeEscapes)) } : { ...primaryInspected, present: false },
      completion,
      expected,
    );
    const pagers = aliases.get(row.ref) ?? [];
    const pageable = isExpectedPageable(api, row.op);
    const paginationCoordinates = pageable ? [coordinate, ...pagers] : [];
    const paginationPresent = pageable && primaryInspected.present
      && pagerMatches(api, row.op, primaryInspected.returnType, "typescript")
      && pagers.every((pager) => {
        const alias = inspection.inspect(pager);
        return alias.present && alias.returnType === primaryInspected.returnType
          && JSON.stringify(alias.parameters) === JSON.stringify(primaryInspected.parameters);
      });
    const streamCoordinates = row.op.stream ? [coordinate] : [];
    const streamPresent = Boolean(row.op.stream) && primaryInspected.present && streamMatches(api, row.op, primaryInspected.returnType, "typescript");
    const base = {
      operationRef: row.ref,
      operationId: row.op.id,
      primary,
      raw,
      syncAsyncParity: { applicable: false, primary: true, raw: true },
      capabilities: {
        pagination: { present: paginationPresent, coordinates: paginationCoordinates },
        auth: { clientConfiguration: inspection.clientAuth, required: effectiveAuthRequired(api, row.op) },
        stream: { present: streamPresent, coordinates: streamCoordinates },
        error: { apiError: inspection.exported.has("ApiError"), documented: primary.documentation.throws },
      },
    };
    return { ...base, typeEscapes: operationEscapes(base) };
  });
  const planned = new Set(operations.flatMap((operation) => [
    operation.primary.coordinate,
    ...operation.capabilities.pagination.coordinates,
  ]));
  const accessors = new Set(chains.map((chain) => `client.${chain.join(".")}`));
  const actualCoordinates = chains.flatMap((chain) => {
    const parent = `client.${chain.join(".")}`;
    return [...inspection.completions(parent)]
      // A deprecated alias of a renamed method is planned (TargetSymbol.aliases) and says so where it is declared.
      .filter(([, entry]) => !entry.deprecated)
      .map(([name]) => `${parent}.${name}`)
      .filter((member) => !accessors.has(member));
  });
  return {
    format: 1,
    language: "typescript",
    artifact,
    client,
    diagnostics: inspection.diagnostics,
    operations,
    unplannedCoordinates: sortedUnique(actualCoordinates.filter((coordinate) => !planned.has(coordinate))),
    typeEscapes: sortedEscapes(operations.flatMap((operation) => operation.typeEscapes)),
    surfaceContract: contractOperations(files),
  };
}

function isExpectedPageable(
  api: ApiIR,
  op: Operation,
): boolean {
  if (!op.pagination || op.kind !== "list" || op.pathParams.length > 0 || op.stream || op.graphql) return false;
  if (op.pagination.location === "body") {
    if (op.bodyEncoding !== undefined && op.bodyEncoding !== "json") return false;
  } else if (op.body && op.bodyRequired) {
    return false;
  }
  const direct = unionArraySchema(op.success, api.schemas);
  if (direct) return true;
  const path = op.pagination.itemsPath ?? listItemsPath(op.success, api.schemas);
  let current = op.success;
  if (path !== "$") {
    for (const segment of path.replace(/^\$\.?/, "").split(".").filter(Boolean)) {
      const field = asObject(current, api.schemas)?.properties[segment];
      if (!field) return false;
      current = field;
    }
  }
  return true;
}

function splitTopLevel(value: string, separator: string): string[] {
  const out: string[] = [];
  const opens = new Set(["<", "[", "(", "{"]);
  const closes = new Set([">", "]", ")", "}"]);
  let depth = 0;
  let start = 0;
  let quote: "\"" | "'" | undefined;
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }
    if (opens.has(char)) depth += 1;
    else if (closes.has(char)) depth -= 1;
    else if (char === separator && depth === 0) {
      out.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  out.push(value.slice(start).trim());
  return out.filter(Boolean);
}

function genericTypeArguments(type: string, names: readonly string[]): { name: string; arguments: string[] } | undefined {
  const trimmed = type.trim();
  for (const name of names) {
    if (!trimmed.startsWith(`${name}<`) && !trimmed.startsWith(`${name}[`)) continue;
    const open = trimmed[name.length];
    const close = open === "<" ? ">" : "]";
    let depth = 0;
    for (let index = name.length; index < trimmed.length; index += 1) {
      const char = trimmed[index];
      if (char === open) depth += 1;
      if (char === close) {
        depth -= 1;
        if (depth === 0) {
          const arguments_ = splitTopLevel(trimmed.slice(name.length + 1, index), ",");
          return { name, arguments: arguments_ };
        }
      }
    }
  }
  return undefined;
}

function genericTypeArgument(type: string, names: readonly string[]): { name: string; argument: string } | undefined {
  const match = genericTypeArguments(type, names);
  return match ? { name: match.name, argument: match.arguments[0] ?? "" } : undefined;
}

function paginationItemSchema(api: ApiIR, op: Operation): Schema {
  const direct = unionArraySchema(op.success, api.schemas);
  const path = op.pagination?.itemsPath ?? listItemsPath(op.success, api.schemas);
  if (path === "$" && direct) return direct.items;
  let current = op.success;
  for (const segment of path.replace(/^\$\.?/, "").split(".").filter(Boolean)) {
    const field = asObject(current, api.schemas)?.properties[segment];
    if (!field) return { kind: "any" };
    current = field;
  }
  return unionArraySchema(current, api.schemas)?.items ?? { kind: "any" };
}

interface PythonAstParameter {
  name: string;
  required: boolean;
  keywordOnly: boolean;
  annotation: string;
  typeEscapes: PublicSurfaceTypeEscape[];
}

interface PythonAstMethod {
  async: boolean;
  /** Set on a class-level alias (paginate = list): the method it repeats. */
  aliasOf?: string;
  parameters: PythonAstParameter[];
  returns: string;
  returnEscapes: PublicSurfaceTypeEscape[];
  doc: string;
}

interface PythonAstClass {
  methods: Record<string, PythonAstMethod>;
  attributes: Record<string, string>;
  /** Base class names as written, for resolving inherited members. */
  bases?: string[];
  /** The methods the class itself declares, without the ones it inherits. */
  own?: string[];
  doc?: string;
  /** Whether the class or a package base class documents a Raises section for every method. */
  raises?: boolean;
}

interface PythonAstManifest {
  classes: Record<string, PythonAstClass>;
  /** Module-level `Name: TypeAlias = ...` declarations across the package. */
  aliases?: Record<string, string>;
}

const PYTHON_AST_SCRIPT = String.raw`
import ast, json, sys

with open(sys.argv[1], "r", encoding="utf-8") as artifact:
    source = artifact.read()
module = ast.parse(source, filename="installed-package/__init__.py", type_comments=True)
escapes = {"Any", "SimpleNamespace", "object"}
imports = {}
type_aliases = {}

for top in module.body:
    if isinstance(top, ast.ImportFrom):
        for item in top.names:
            imports[item.asname or item.name] = item.name
    elif isinstance(top, ast.Import):
        for item in top.names:
            imports[item.asname or item.name] = item.name
    elif isinstance(top, (ast.Assign, ast.AnnAssign)):
        targets = top.targets if isinstance(top, ast.Assign) else [top.target]
        value = top.value
        for target in targets:
            if isinstance(target, ast.Name) and value is not None:
                type_aliases[target.id] = value

def annotation(node):
    if node is None:
        return ""
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return annotation(node.value) + "." + node.attr
    if isinstance(node, ast.Subscript):
        return annotation(node.value) + "[" + annotation(node.slice) + "]"
    if isinstance(node, ast.Tuple):
        return ", ".join(annotation(item) for item in node.elts)
    if isinstance(node, ast.List):
        return "[" + ", ".join(annotation(item) for item in node.elts) + "]"
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        return annotation(node.left) + " | " + annotation(node.right)
    if isinstance(node, ast.Constant):
        if node.value is None:
            return "None"
        if node.value is Ellipsis:
            return "..."
        return json.dumps(node.value, ensure_ascii=True, separators=(",", ":"))
    return ast.dump(node, annotate_fields=True, include_attributes=False)

def type_escapes(node):
    found = set()
    if node is None:
        return []
    pending = [node]
    seen_aliases = set()
    while pending:
        current = pending.pop()
        if isinstance(current, ast.Name):
            imported = imports.get(current.id, current.id).split(".")[-1]
            if imported in escapes:
                found.add(imported)
            if current.id in type_aliases and current.id not in seen_aliases:
                seen_aliases.add(current.id)
                pending.append(type_aliases[current.id])
        elif isinstance(current, ast.Attribute):
            imported = imports.get(annotation(current.value), "")
            leaf = current.attr if not imported else current.attr
            if leaf in escapes:
                found.add(leaf)
        elif isinstance(current, ast.Constant) and isinstance(current.value, str):
            try:
                pending.append(ast.parse(current.value, mode="eval").body)
            except SyntaxError:
                pass
        pending.extend(ast.iter_child_nodes(current))
    return sorted(found)

def parameters(args):
    out = []
    positional = list(args.posonlyargs) + list(args.args)
    defaults = [None] * (len(positional) - len(args.defaults)) + list(args.defaults)
    for item, default in zip(positional, defaults):
        if item.arg in ("self", "cls"):
            continue
        out.append({"name": item.arg, "required": default is None, "keywordOnly": False, "annotation": annotation(item.annotation), "typeEscapes": type_escapes(item.annotation)})
    if args.vararg is not None:
        out.append({"name": "*" + args.vararg.arg, "required": False, "keywordOnly": False, "annotation": annotation(args.vararg.annotation), "typeEscapes": type_escapes(args.vararg.annotation)})
    for item, default in zip(args.kwonlyargs, args.kw_defaults):
        out.append({"name": item.arg, "required": default is None, "keywordOnly": True, "annotation": annotation(item.annotation), "typeEscapes": type_escapes(item.annotation)})
    if args.kwarg is not None:
        out.append({"name": "**" + args.kwarg.arg, "required": False, "keywordOnly": True, "annotation": annotation(args.kwarg.annotation), "typeEscapes": type_escapes(args.kwarg.annotation)})
    return out

def assigned_attributes(function):
    out = {}
    if function is None:
        return out
    for child in ast.walk(function):
        if not isinstance(child, (ast.Assign, ast.AnnAssign)):
            continue
        targets = child.targets if isinstance(child, ast.Assign) else [child.target]
        value = child.value
        constructor = ""
        if isinstance(value, ast.Call):
            constructor = annotation(value.func)
        for target in targets:
            if isinstance(target, ast.Attribute) and isinstance(target.value, ast.Name) and target.value.id == "self":
                out[target.attr] = constructor
    return out

def decorated_property(function):
    for decorator in function.decorator_list:
        name = annotation(decorator)
        if name.split(".")[-1] in ("property", "cached_property"):
            return True
    return False

classes = {}
for node in module.body:
    if not isinstance(node, ast.ClassDef):
        continue
    methods = {}
    accessors = {}
    for child in node.body:
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if decorated_property(child):
                # A resource accessor: client.orders, orders.items; the annotation names the class it returns.
                accessors[child.name] = annotation(child.returns)
                continue
            methods[child.name] = {
                "async": isinstance(child, ast.AsyncFunctionDef),
                "parameters": parameters(child.args),
                "returns": annotation(child.returns),
                "returnEscapes": type_escapes(child.returns),
                "doc": ast.get_docstring(child, clean=True) or "",
            }
        elif isinstance(child, ast.Assign) and isinstance(child.value, ast.Name) and child.value.id in methods:
            # A class-level alias of a method, such as paginate = list.
            for target in child.targets:
                if isinstance(target, ast.Name):
                    methods[target.id] = dict(methods[child.value.id], aliasOf=child.value.id)
    attributes = assigned_attributes(next((child for child in node.body if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) and child.name == "__init__"), None))
    attributes.update(accessors)
    classes[node.name] = {"methods": methods, "attributes": attributes, "own": sorted(methods), "doc": ast.get_docstring(node, clean=True) or "", "bases": [base.id for base in node.bases if isinstance(base, ast.Name)]}
aliases = {}
for top in module.body:
    if isinstance(top, ast.AnnAssign) and isinstance(top.target, ast.Name) and top.value is not None and annotation(top.annotation).split(".")[-1] == "TypeAlias":
        aliases[top.target.id] = annotation(top.value)
print(json.dumps({"classes": classes, "aliases": aliases}, sort_keys=True, separators=(",", ":")))
`;

function brandedPythonArtifact(files: Readonly<Record<string, string>>): { path: string; sources: string[] } {
  // The package root is the shallowest src/<import>/__init__.py; resources/ and types/
  // inside it are subpackages of the same artifact.
  const roots = Object.keys(files)
    .filter((path) => /^src\/.+\/__init__\.py$/.test(path) && Boolean(files[path]?.trim()))
    .filter((path, _index, all) => !all.some((other) => other !== path && path.startsWith(other.replace(/__init__\.py$/, ""))))
    .sort(compareText);
  if (roots.length !== 1) {
    throw new Error(`expected one branded Python package artifact, found ${roots.length}`);
  }
  const path = roots[0]!;
  const dir = path.replace(/__init__\.py$/, "");
  const modules = Object.keys(files).filter((file) => file.startsWith(dir) && file.endsWith(".py") && Boolean(files[file]?.trim())).sort(compareText);
  return { path, sources: modules.map((file) => files[file]!) };
}

/**
 * Classes across every module of the package, inspected one module at a time.
 * A class lists the methods and attributes it inherits from package classes, as
 * Python's attribute lookup sees them: `RawAPI` is composed of per-resource mixins.
 */
function pythonPackageAst(sources: readonly string[]): PythonAstManifest {
  const declared: PythonAstManifest["classes"] = {};
  const aliases: Record<string, string> = {};
  for (const source of sources) {
    const parsed = pythonAst(source);
    Object.assign(declared, parsed.classes);
    Object.assign(aliases, parsed.aliases ?? {});
  }
  const resolved: PythonAstManifest["classes"] = {};
  const resolve = (name: string, seen: Set<string>): PythonAstClass | undefined => {
    if (resolved[name]) return resolved[name];
    const own = declared[name];
    if (!own || seen.has(name)) return own;
    const next = new Set(seen).add(name);
    const bases = (own.bases ?? []).map((base) => resolve(base, next)).filter((base): base is PythonAstClass => Boolean(base));
    // Earlier bases win over later ones, the class itself over all of them.
    const methods = Object.assign({}, ...[...bases].reverse().map((base) => base.methods), own.methods) as PythonAstClass["methods"];
    const attributes = Object.assign({}, ...[...bases].reverse().map((base) => base.attributes), own.attributes) as PythonAstClass["attributes"];
    const raises = [own, ...bases].some((item) => (item.doc ?? "").split("\n").some((line) => line.trim().startsWith("Raises:")) || item.raises === true);
    resolved[name] = { ...own, methods, attributes, raises };
    return resolved[name];
  };
  for (const name of Object.keys(declared)) resolve(name, new Set());
  return { classes: resolved, aliases };
}

function pythonAst(source: string): PythonAstManifest {
  const directory = mkdtempSync(join(tmpdir(), "lockstep-python-ast-"));
  const artifact = join(directory, "__init__.py");
  writeFileSync(artifact, source, { encoding: "utf8", mode: 0o600 });
  const result = (() => {
    try {
      return spawnSync("python3", ["-I", "-S", "-c", PYTHON_AST_SCRIPT, artifact], {
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: {},
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  })();
  if (result.status !== 0) {
    throw new Error(`Python AST inspection failed: ${(result.stderr || result.stdout || "python3 exited without evidence").trim()}`);
  }
  const parsed = JSON.parse(result.stdout) as Partial<PythonAstManifest>;
  if (!parsed.classes || typeof parsed.classes !== "object") throw new Error("Python AST inspection returned no class manifest");
  return { classes: parsed.classes, aliases: parsed.aliases ?? {} };
}

/** An annotation with the package's type aliases spelled out (StatusParamType -> Literal[...]), a few levels deep. */
function expandPythonAliases(annotation: string, aliases: Readonly<Record<string, string>>): string {
  let current = annotation;
  for (let depth = 0; depth < 4; depth += 1) {
    const next = current.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (name) => Object.hasOwn(aliases, name) ? aliases[name]! : name);
    if (next === current) break;
    current = next;
  }
  return current;
}

function inspectPythonMethod(ast: PythonAstManifest, className: string, methodName: string): InspectedSignature {
  const method = ast.classes[className]?.methods[methodName];
  if (!method) return { present: false, async: false, parameters: [], returnType: "", returnTypeEscapes: [], documentation: EMPTY_DOCUMENTATION, typeEscapes: [] };
  const parameters = method.parameters.map((parameter) => ({
    name: parameter.name,
    required: parameter.required,
    keywordOnly: parameter.keywordOnly,
    type: expandPythonAliases(parameter.annotation, ast.aliases ?? {}),
    typeEscapes: sortedEscapes(parameter.typeEscapes),
  }));
  const summary = method.doc.split("\n", 1)[0]?.trim() ?? "";
  const documentedParameters: string[] = [];
  let parameterSection = false;
  for (const line of method.doc.split("\n").slice(1)) {
    const trimmed = line.trim();
    if (/^(Args|Arguments|Parameters):$/.test(trimmed)) {
      parameterSection = true;
      continue;
    }
    if (/^[A-Z][A-Za-z ]*:/.test(trimmed)) {
      parameterSection = false;
      continue;
    }
    if (!parameterSection) continue;
    const name = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\s*\([^)]*\))?\s*:/)?.[1];
    if (name) documentedParameters.push(name);
  }
  return {
    present: true,
    async: method.async,
    parameters,
    returnType: expandPythonAliases(method.returns, ast.aliases ?? {}),
    returnTypeEscapes: sortedEscapes(method.returnEscapes),
    documentation: {
      present: Boolean(method.doc),
      summary,
      parameters: sortedUnique(documentedParameters),
      // A typed return annotation documents the result (the docstring stays inside the G6-08 line budget); a
      // Returns section does too. Raises comes from the method or, for every method at once, its class.
      returns: method.doc.split("\n").some((line) => line.trim().startsWith("Returns:"))
        || Boolean(method.returns),
      throws: method.doc.split("\n").some((line) => line.trim().startsWith("Raises:")) || ast.classes[className]?.raises === true,
    },
    typeEscapes: sortedEscapes([...parameters.flatMap((parameter) => parameter.typeEscapes), ...method.returnEscapes]),
  };
}

/** The class an accessor chain reaches from a client class: client.orders.items -> OrdersItemsResource. */
function pythonChainClass(ast: PythonAstManifest, root: string, chain: readonly string[]): string | undefined {
  let current: string | undefined = root;
  for (const member of chain) {
    if (!current) return undefined;
    const next: string | undefined = ast.classes[current]?.attributes[member];
    current = next && ast.classes[next] ? next : undefined;
  }
  return current;
}

function pythonCompletion(
  ast: PythonAstManifest,
  root: string,
  chain: readonly string[],
  present: boolean,
): PublicSurfaceCompletionEvidence {
  return {
    client: Boolean(ast.classes[root]?.attributes[chain[0] ?? ""]),
    resource: Boolean(pythonChainClass(ast, root, chain)),
    operation: present,
  };
}

/** Constructor keywords that carry a credential (runtime/python credentials): the client can be configured to authenticate. */
const PYTHON_CREDENTIAL_PARAMETERS = new Set(["auth", "token", "api_key", "access_token", "bearer_token", "username", "password", "client_id", "client_secret", "credentials"]);

/** A deprecated alias of a renamed method (TargetSymbol.aliases) says so first in its docstring. */
function pythonDeprecated(method: PythonAstMethod | undefined): boolean {
  return Boolean(method?.doc.trimStart().startsWith("Deprecated"));
}

export function inspectPythonPublicSurface(
  api: ApiIR,
  files: Readonly<Record<string, string>>,
  plan: SurfacePlan = legacyNames(api).surface,
): PublicSurfaceManifest {
  const artifact = brandedPythonArtifact(files);
  const ast = pythonPackageAst(artifact.sources);
  const rows = operationRows(api, plan, files);
  const { sync: syncClient, async: asyncClient } = pythonClientNames(api, files);
  const operations = rows.map((row): PublicSurfaceOperation => {
    const chain = row.native.python.slice(0, -1);
    const method = row.native.python.at(-1)!;
    const syncClass = pythonChainClass(ast, syncClient, chain);
    const asyncClass = pythonChainClass(ast, asyncClient, chain);
    const expected = pythonExpectedParameters(row);
    const primaryInspected = syncClass ? inspectPythonMethod(ast, syncClass, method) : inspectPythonMethod(ast, "", method);
    const asyncPrimaryInspected = asyncClass ? inspectPythonMethod(ast, asyncClass, method) : inspectPythonMethod(ast, "", method);
    const primary = callable(primaryCoordinate(row, "python"), primaryInspected, pythonCompletion(ast, syncClient, chain, primaryInspected.present), expected);
    const asyncPrimary = callable(primaryCoordinate(row, "python", true), asyncPrimaryInspected, pythonCompletion(ast, asyncClient, chain, asyncPrimaryInspected.present), expected);
    // with_raw_response is the one generic runtime wrapper (design-pr6 6.7): it repeats every method of its resource.
    const rawOf = (className: string | undefined, inspected: InspectedSignature): InspectedSignature => {
      const wrapper = className ? ast.classes[className]?.attributes.with_raw_response : undefined;
      return inspected.present && wrapper
        ? { ...inspected, returnType: wrapper, returnTypeEscapes: [], documentation: EMPTY_DOCUMENTATION, typeEscapes: sortedEscapes(inspected.parameters.flatMap((parameter) => parameter.typeEscapes)) }
        : { ...inspected, present: false };
    };
    const raw = callable(pythonRawCoordinate(row), rawOf(syncClass, primaryInspected), pythonCompletion(ast, syncClient, chain, primaryInspected.present), expected);
    const asyncRaw = callable(pythonRawCoordinate(row, true), rawOf(asyncClass, asyncPrimaryInspected), pythonCompletion(ast, asyncClient, chain, asyncPrimaryInspected.present), expected);
    const pageable = isExpectedPageable(api, row.op);
    const aliasesOf = (className: string | undefined, prefix: string): string[] => Object.entries(ast.classes[className ?? ""]?.methods ?? {})
      .filter(([name, candidate]) => candidate.aliasOf === method && isPagerAlias(name))
      .map(([name]) => `${prefix}.${[...chain, name].join(".")}`);
    const paginationCoordinates = pageable
      ? [primary.coordinate, ...aliasesOf(syncClass, "client"), asyncPrimary.coordinate, ...aliasesOf(asyncClass, "asyncClient")]
      : [];
    const paginationPresent = pageable && primaryInspected.present && asyncPrimaryInspected.present
      && pagerMatches(api, row.op, primaryInspected.returnType, "python")
      && pagerMatches(api, row.op, asyncPrimaryInspected.returnType, "python");
    const streamCoordinates = row.op.stream ? [primary.coordinate, asyncPrimary.coordinate] : [];
    const streamPresent = Boolean(row.op.stream) && primaryInspected.present && asyncPrimaryInspected.present
      && streamMatches(api, row.op, primaryInspected.returnType, "python")
      && streamMatches(api, row.op, asyncPrimaryInspected.returnType, "python");
    const clientAuth = [syncClient, asyncClient].every((name) =>
      Boolean(ast.classes[name]?.methods.__init__?.parameters.some((parameter) => PYTHON_CREDENTIAL_PARAMETERS.has(parameter.name))));
    const base = {
      operationRef: row.ref,
      operationId: row.op.id,
      primary,
      raw,
      asyncPrimary,
      asyncRaw,
      syncAsyncParity: {
        applicable: true,
        primary: signaturesEqual(primary, asyncPrimary),
        raw: signaturesEqual(raw, asyncRaw),
      },
      capabilities: {
        pagination: { present: paginationPresent, coordinates: paginationCoordinates },
        auth: { clientConfiguration: clientAuth, required: effectiveAuthRequired(api, row.op) },
        stream: { present: streamPresent, coordinates: streamCoordinates },
        error: { apiError: Boolean(ast.classes.ApiError), documented: primary.documentation.throws },
      },
    };
    return { ...base, typeEscapes: operationEscapes(base) };
  });
  const planned = new Set(operations.flatMap((operation) => [
    operation.primary.coordinate,
    ...(operation.asyncPrimary ? [operation.asyncPrimary.coordinate] : []),
    ...operation.capabilities.pagination.coordinates,
  ]));
  const chains = resourceChains(rows, "python");
  const accessorNames = new Set(chains.map((chain) => chain.join(".")));
  const actualCoordinates = chains.flatMap((chain) => [[syncClient, "client"], [asyncClient, "asyncClient"]].flatMap(([root, prefix]) => {
    const className = pythonChainClass(ast, root!, chain);
    const owned = ast.classes[className ?? ""];
    return (owned?.own ?? Object.keys(owned?.methods ?? {}))
      .filter((name) => !name.startsWith("_") && !pythonDeprecated(owned?.methods[name]) && !accessorNames.has([...chain, name].join(".")))
      .map((name) => `${prefix}.${[...chain, name].join(".")}`);
  }));
  return {
    format: 1,
    language: "python",
    artifact: artifact.path,
    client: syncClient,
    diagnostics: [],
    operations,
    unplannedCoordinates: sortedUnique(actualCoordinates.filter((coordinate) => !planned.has(coordinate))),
    typeEscapes: sortedEscapes(operations.flatMap((operation) => operation.typeEscapes)),
    surfaceContract: contractOperations(files),
  };
}

function mismatch(
  mismatches: PublicSurfaceMismatch[],
  language: PublicSurfaceLanguage,
  code: string,
  expected: unknown,
  actual: unknown,
  ref?: string,
): void {
  mismatches.push({ language, ...(ref ? { operationRef: ref } : {}), code, expected, actual });
}

function expectedParameterShape(expected: readonly ExpectedParameter[]): Array<Pick<ExpectedParameter, "name" | "wireNames" | "location" | "required">> {
  return expected.map(({ name, wireNames, location, required }) => ({ name, wireNames, location, required }));
}

function actualParameterShape(actual: readonly PublicSurfaceParameter[]): Array<Pick<PublicSurfaceParameter, "name" | "wireNames" | "location" | "required">> {
  return actual.map(({ name, wireNames, location, required }) => ({ name, wireNames, location, required }));
}

function resolvedSchema(api: ApiIR, schema: Schema | undefined, seen = new Set<string>()): Schema | undefined {
  if (!schema || schema.kind !== "ref") return schema;
  if (seen.has(schema.name)) return schema;
  const target = api.schemas[schema.name];
  if (!target) return schema;
  const next = new Set(seen);
  next.add(schema.name);
  return resolvedSchema(api, target, next);
}

function schemaContainsFreeForm(api: ApiIR, schema: Schema | undefined, seen = new Set<Schema>()): boolean {
  const current = resolvedSchema(api, schema);
  if (!current || seen.has(current)) return false;
  seen.add(current);
  if (current.kind === "any") return true;
  if (current.kind === "object") {
    return current.additional
      || Object.values(current.properties).some((property) => schemaContainsFreeForm(api, property, new Set(seen)));
  }
  if (current.kind === "array") return schemaContainsFreeForm(api, current.items, new Set(seen));
  if (current.kind === "union") return current.variants.some((variant) => schemaContainsFreeForm(api, variant, new Set(seen)));
  return false;
}

function schemaForParameter(api: ApiIR, op: Operation, parameter: PublicSurfaceParameter): Schema | undefined {
  const wire = parameter.wireNames[0];
  if (parameter.location === "path") return op.pathParams.find((item) => item.name === wire)?.schema;
  if (parameter.location === "query") {
    if (parameter.name === "query") return op.queryParams.length === 1 ? op.queryParams[0]?.schema : undefined;
    return op.queryParams.find((item) => item.name === wire)?.schema;
  }
  if (parameter.location === "header") {
    if (parameter.name === "headers") return op.headerParams.length === 1 ? op.headerParams[0]?.schema : undefined;
    return op.headerParams.find((item) => item.name === wire)?.schema;
  }
  if (parameter.location === "cookie") {
    if (parameter.name === "cookies") return op.cookieParams.length === 1 ? op.cookieParams[0]?.schema : undefined;
    return op.cookieParams.find((item) => item.name === wire)?.schema;
  }
  if (parameter.location !== "body" || !op.body) return undefined;
  if (parameter.name === "body" || parameter.name === "extra_body") return op.body;
  const body = resolvedSchema(api, op.body);
  return body?.kind === "object" && wire ? body.properties[wire] : undefined;
}

function parameterAllowsUnknown(api: ApiIR, op: Operation, parameter: PublicSurfaceParameter): boolean {
  // The TypeScript params object holds every non-path field: it may carry a free-form value where one of them does.
  if (parameter.name === "params" && parameter.location === "body") {
    return [...op.queryParams, ...op.headerParams, ...op.cookieParams].some((item) => schemaContainsFreeForm(api, item.schema))
      || schemaContainsFreeForm(api, op.body);
  }
  if (parameter.name === "extra_body") {
    const body = resolvedSchema(api, op.body);
    return body?.kind === "object" && body.additional;
  }
  if (parameter.name === "query") return op.queryParams.some((item) => schemaContainsFreeForm(api, item.schema));
  if (parameter.name === "headers") return op.headerParams.some((item) => schemaContainsFreeForm(api, item.schema));
  if (parameter.name === "cookies") return op.cookieParams.some((item) => schemaContainsFreeForm(api, item.schema));
  return schemaContainsFreeForm(api, schemaForParameter(api, op, parameter));
}

function disallowedEscapes(
  escapes: readonly PublicSurfaceTypeEscape[],
  allowFreeForm: boolean,
): PublicSurfaceTypeEscape[] {
  return escapes.filter((escape) => escape === "SimpleNamespace" || !allowFreeForm);
}

function operationAllowsLooseReturn(api: ApiIR, op: Operation): boolean {
  return !op.stream && (op.successStatus === 204 || schemaContainsFreeForm(api, op.success));
}

/**
 * The contract for a response the spec promises has no body: a 204 or 205, or a write whose success entry declares
 * no content. The call resolves to nothing in both languages (TypeScript void, Python None), so its return type
 * carries no kind. Kept here, not imported from the emitters, so the gate stays independent.
 */
function returnsNothing(op: Operation): boolean {
  return op.successStatus === 204 || op.successStatus === 205 || (op.successEmpty === true && op.method !== "get");
}

function expectedReturnTypeKinds(api: ApiIR, op: Operation, _language: PublicSurfaceLanguage): Set<SurfaceTypeKind> {
  if (!op.stream && returnsNothing(op)) return new Set();
  return schemaTypeKinds(api, op.success);
}

type SurfaceTypeKind = "string" | "number" | "integer" | "boolean" | "array" | "structured" | "free-form";

function schemaTypeKinds(api: ApiIR, schema: Schema | undefined, seen = new Set<Schema>()): Set<SurfaceTypeKind> {
  const current = resolvedSchema(api, schema);
  if (!current || seen.has(current)) return new Set(["structured"]);
  seen.add(current);
  switch (current.kind) {
    case "string": return new Set(["string"]);
    case "number": return new Set(["number"]);
    case "integer": return new Set(["integer"]);
    case "boolean": return new Set(["boolean"]);
    case "array": return new Set(["array"]);
    case "object": return new Set(current.additional && Object.keys(current.properties).length === 0 ? ["free-form"] : ["structured"]);
    case "union": return new Set(current.variants.flatMap((variant) => [...schemaTypeKinds(api, variant, seen)]));
    case "any": return new Set(["free-form"]);
    case "ref": return new Set(["structured"]);
  }
}

function inspectedTypeKinds(type: string, language: PublicSurfaceLanguage): Set<SurfaceTypeKind> {
  const inspect = (raw: string): Set<SurfaceTypeKind> => {
    let current = raw.trim();
    while (current.startsWith("(") && current.endsWith(")")) current = current.slice(1, -1).trim();
    const union = splitTopLevel(current, "|");
    if (union.length > 1) return new Set(union.flatMap((branch) => [...inspect(branch)]));
    if (language === "typescript") {
      const intersection = splitTopLevel(current, "&");
      if (intersection.length > 1) return new Set(intersection.flatMap((branch) => [...inspect(branch)]));
      const transparent = genericTypeArguments(current, ["Promise", "APIPromise"]);
      if (transparent) return inspect(transparent.arguments[0] ?? "");
      if (genericTypeArguments(current, ["Array", "ReadonlyArray", "AsyncIterable", "AsyncGenerator", "AsyncIterator", "SSEStream"]) || current.endsWith("[]")) {
        return new Set(["array"]);
      }
      if (/^(?:string|['"][^'"]*['"])$/.test(current)) return new Set(["string"]);
      if (current === "number") return new Set(["number"]);
      if (current === "boolean") return new Set(["boolean"]);
      if (/^(?:any|unknown)$/.test(current)) return new Set(["free-form"]);
      if (/^(?:null|undefined|void|never)$/.test(current)) return new Set();
      if (/^(?:Record|Map|RequestOptions)\b/.test(current) || current.startsWith("{")) return new Set(["structured"]);
    } else {
      const optional = genericTypeArguments(current, ["Optional"]);
      if (optional) return inspect(optional.arguments[0] ?? "");
      const unionType = genericTypeArguments(current, ["Union"]);
      if (unionType) return new Set(unionType.arguments.flatMap((branch) => [...inspect(branch)]));
      if (genericTypeArguments(current, ["list", "List", "Sequence", "Iterable", "Iterator", "AsyncIterable", "AsyncIterator"])) {
        return new Set(["array"]);
      }
      if (current === "str" || current.startsWith("Literal[")) return new Set(["string"]);
      if (current === "float") return new Set(["number"]);
      if (current === "int") return new Set(["integer"]);
      if (current === "bool") return new Set(["boolean"]);
      if (/^(?:Any|object)$/.test(current)) return new Set(["free-form"]);
      if (/^(?:None|JsonNull|_NotGiven|NotGiven)$/.test(current)) return new Set();
      if (/^(?:dict|Dict|Mapping|TypedDict|RequestOptions)\b/.test(current)) return new Set(["structured"]);
    }
    return current ? new Set(["structured"]) : new Set();
  };
  return inspect(type);
}

function expectedParameterTypeKinds(api: ApiIR, op: Operation, parameter: PublicSurfaceParameter): Set<SurfaceTypeKind> {
  if (parameter.location === "control") {
    if (parameter.name === "max_retries") return new Set(["integer"]);
    if (parameter.name === "timeout") return new Set(["number", "integer"]);
    if (parameter.name === "idempotency_key" || parameter.name === "last_event_id") return new Set(["string"]);
    return new Set(["structured"]);
  }
  if (TYPESCRIPT_REQUEST_OBJECT_NAMES.has(parameter.name)) return new Set(["structured"]);
  if (
    (parameter.location === "query" && parameter.name === "query")
    || (parameter.location === "header" && parameter.name === "headers")
    || (parameter.location === "cookie" && parameter.name === "cookies")
    || parameter.name === "extra_body"
  ) return new Set(["structured"]);
  return schemaTypeKinds(api, schemaForParameter(api, op, parameter));
}

function kindsCompatible(expected: ReadonlySet<SurfaceTypeKind>, actual: ReadonlySet<SurfaceTypeKind>): boolean {
  if (expected.has("free-form")) return true;
  // TypeScript has one public `number` type for both OpenAPI integer and number,
  // while Python uses `int` and `float`. Collapse only that representational
  // difference. Every other branch must be present on both sides: overlap is not
  // compatibility because `string | number` is wider than a declared string.
  const normalize = (kinds: ReadonlySet<SurfaceTypeKind>): SurfaceTypeKind[] =>
    sortedUnique([...kinds].map((kind) => kind === "integer" ? "number" : kind));
  return JSON.stringify(normalize(expected)) === JSON.stringify(normalize(actual));
}

function compareCallable(
  mismatches: PublicSurfaceMismatch[],
  language: PublicSurfaceLanguage,
  ref: string,
  label: "primary" | "raw" | "asyncPrimary" | "asyncRaw",
  actual: PublicSurfaceCallable | undefined,
  coordinate: string,
  parameters: readonly ExpectedParameter[],
  api: ApiIR,
  op: Operation,
  members?: readonly string[],
): void {
  if (!actual) {
    mismatch(mismatches, language, `${label}.missing`, coordinate, undefined, ref);
    return;
  }
  if (actual.coordinate !== coordinate) mismatch(mismatches, language, `${label}.coordinate`, coordinate, actual.coordinate, ref);
  if (!actual.present) mismatch(mismatches, language, `${label}.present`, true, false, ref);
  if (language === "python") {
    // An async list is a plain def that returns the lazy AsyncPaginator: awaiting it reads one page, iterating it every item.
    const lazyPager = Boolean(pagerItemType(actual.returnType, language)) || label === "asyncRaw" && actual.async === false;
    const expectedAsync = (label === "asyncPrimary" || label === "asyncRaw") && !lazyPager;
    if (actual.async !== expectedAsync) mismatch(mismatches, language, `${label}.async`, expectedAsync, actual.async, ref);
  }
  if (!actual.completion.client || !actual.completion.resource || !actual.completion.operation) {
    mismatch(mismatches, language, `${label}.completion`, { client: true, resource: true, operation: true }, actual.completion, ref);
  }
  const expectedShape = expectedParameterShape(parameters);
  const actualShape = actualParameterShape(actual.parameters);
  if (JSON.stringify(expectedShape) !== JSON.stringify(actualShape)) {
    mismatch(mismatches, language, `${label}.parameters`, expectedShape, actualShape, ref);
  }
  const untyped = actual.parameters.filter((parameter) => !parameter.type).map((parameter) => parameter.name);
  if (untyped.length) mismatch(mismatches, language, `${label}.parameter-types`, [], untyped, ref);
  const wrongTypes = actual.parameters.flatMap((parameter) => {
    if (!parameter.type) return [];
    const expectedKinds = expectedParameterTypeKinds(api, op, parameter);
    const actualKinds = inspectedTypeKinds(parameter.type, language);
    return kindsCompatible(expectedKinds, actualKinds)
      ? []
      : [{ name: parameter.name, expected: [...expectedKinds].sort(compareText), actual: parameter.type }];
  });
  if (wrongTypes.length) mismatch(mismatches, language, `${label}.parameter-types`, [], wrongTypes, ref);
  if (language === "python" && (label === "primary" || label === "asyncPrimary")) {
    const positional = actual.parameters
      .filter((parameter) => parameter.location !== "path" && !parameter.keywordOnly)
      .map((parameter) => parameter.name);
    if (positional.length) mismatch(mismatches, language, `${label}.keyword-only`, true, positional, ref);
  }
  if (!actual.returnType) mismatch(mismatches, language, `${label}.return-type`, "non-empty annotation", actual.returnType, ref);
  // A raw view returns the HTTP response, not the decoded value: its parameters are what it must keep.
  const rawView = label === "raw" || label === "asyncRaw";
  if (actual.returnType && !rawView) {
    const item = pagerItemType(actual.returnType, language);
    const event = op.stream ? streamEventType(actual.returnType, language) : undefined;
    const expectedKinds = item !== undefined
      ? schemaTypeKinds(api, paginationItemSchema(api, op))
      : expectedReturnTypeKinds(api, op, language);
    const actualKinds = inspectedTypeKinds(item ?? event ?? actual.returnType, language);
    if (!kindsCompatible(expectedKinds, actualKinds)) {
      mismatch(mismatches, language, `${label}.return-type`, [...expectedKinds].sort(compareText), actual.returnType, ref);
    }
  }
  if (members) {
    const request = actual.parameters.find((parameter) => parameter.name === "params");
    if (request && JSON.stringify(request.members ?? []) !== JSON.stringify(members)) {
      mismatch(mismatches, language, `${label}.request-members`, members, request.members ?? [], ref);
    }
  }
  const parameterEscapes = actual.parameters.filter((parameter) => parameter.location !== "control").flatMap((parameter) =>
    disallowedEscapes(parameter.typeEscapes, !op.stream && parameterAllowsUnknown(api, op, parameter))
      .map((escape) => `${parameter.name}:${escape}`),
  );
  const returnEscapes = disallowedEscapes(actual.returnTypeEscapes, operationAllowsLooseReturn(api, op))
    .map((escape) => `return:${escape}`);
  const typeEscapes = sortedUnique([...parameterEscapes, ...returnEscapes]);
  if (typeEscapes.length) mismatch(mismatches, language, `${label}.type-escapes`, [], typeEscapes, ref);
}

function identifierWords(value: string): string[] {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

function wordsStartWith(words: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= words.length && prefix.every((word, index) => words[index] === word);
}

function renderedResource(words: readonly string[], language: PublicSurfaceLanguage): string {
  if (language === "python") return words.join("_");
  return words.map((word, index) => index === 0 ? word : `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`).join("");
}

/** The accessor the method sits on: `items` for client.orders.items.list. A nested accessor already has its parent. */
function semanticResource(row: { native: NativeOperation }, language: PublicSurfaceLanguage): string {
  const path = language === "typescript" ? row.native.ts : row.native.python;
  return path.at(-2) ?? "";
}

function stableParentResource(
  rows: readonly SurfaceRow[],
  row: SurfaceRow,
  language: PublicSurfaceLanguage,
): string | undefined {
  const resource = semanticResource(row, language);
  const words = identifierWords(resource);
  if (words.length < 2) return undefined;
  const pathWords = row.op.path
    .split("/")
    .filter((segment) => segment && !(segment.startsWith("{") && segment.endsWith("}")))
    .flatMap(identifierWords);
  const pathStart = pathWords.indexOf(words[0]!);
  if (pathStart < 0 || !wordsStartWith(pathWords.slice(pathStart), words)) return undefined;
  const otherResources = sortedUnique(rows
    .map((candidate) => semanticResource(candidate, language))
    .filter((candidate) => {
      const candidateWords = identifierWords(candidate);
      // Repeated operations on this resource and deeper children cannot prove
      // that the first word is itself a stable parent resource.
      return !wordsStartWith(candidateWords, words);
    }));
  for (let length = words.length - 1; length > 0; length -= 1) {
    const prefix = words.slice(0, length);
    const exact = otherResources.find((candidate) => {
      const candidateWords = identifierWords(candidate);
      return candidateWords.length === prefix.length && wordsStartWith(candidateWords, prefix);
    });
    if (exact) return exact;
    const sibling = otherResources.some((candidate) => {
      const candidateWords = identifierWords(candidate);
      return candidateWords.length > prefix.length && wordsStartWith(candidateWords, prefix);
    });
    if (sibling) return renderedResource(prefix, language);
  }
  return undefined;
}

function comparePrimaryErgonomics(
  mismatches: PublicSurfaceMismatch[],
  language: PublicSurfaceLanguage,
  rows: readonly SurfaceRow[],
  row: SurfaceRow,
  actual: PublicSurfaceOperation,
): void {
  if (!actual.primary.present) return;
  const resource = semanticResource(row, language);
  const method = (language === "typescript" ? row.native.ts : row.native.python).at(-1) ?? "";
  if (JSON.stringify(identifierWords(resource)) === JSON.stringify(identifierWords(method))) {
    mismatch(
      mismatches,
      language,
      "primary.resource-method-redundancy",
      "distinct resource and operation names",
      actual.primary.coordinate,
      row.ref,
    );
  }
  const parent = stableParentResource(rows, row, language);
  if (parent) {
    mismatch(
      mismatches,
      language,
      "primary.path-fragment-pseudo-resource",
      parent,
      resource,
      row.ref,
    );
  }
}

function isOperationSpecificTypescriptRequest(
  api: ApiIR,
  op: Operation,
  parameters: readonly PublicSurfaceParameter[],
): boolean {
  if (parameters.length !== 1) return false;
  const parameter = parameters[0]!;
  const namedContainer = TYPESCRIPT_REQUEST_OBJECT_NAMES.has(parameter.name);
  const soleWireObject = parameter.location === "body" || parameter.location === "query";
  if (!namedContainer && !soleWireObject) return false;
  const expectedKinds = expectedParameterTypeKinds(api, op, parameter);
  const actualKinds = inspectedTypeKinds(parameter.type, "typescript");
  const objectShaped = actualKinds.has("structured") || expectedKinds.has("free-form");
  const looseEscapes = disallowedEscapes(
    parameter.typeEscapes,
    parameterAllowsUnknown(api, op, parameter),
  );
  return objectShaped && looseEscapes.length === 0;
}

function documentedParameterNames(api: ApiIR, op: Operation, actual: PublicSurfaceCallable): string[] {
  const describedWireNames = new Set([
    ...op.pathParams,
    ...op.queryParams,
    ...op.headerParams,
    ...op.cookieParams,
  ].filter((parameter) => Boolean(parameter.description?.trim())).map((parameter) => parameter.name));
  const body = op.body ? resolvedSchema(api, op.body) : undefined;
  if (body?.kind === "object") {
    for (const [name, description] of Object.entries(body.descriptions ?? {})) {
      if (description.trim()) describedWireNames.add(name);
    }
  }
  return sortedUnique(actual.parameters
    .filter((parameter) => parameter.wireNames.some((wireName) => describedWireNames.has(wireName)))
    .map((parameter) => parameter.name));
}

export function comparePublicSurfaceManifest(
  api: ApiIR,
  manifest: PublicSurfaceManifest,
  plan: SurfacePlan = legacyNames(api).surface,
): PublicSurfaceComparison {
  const rows = operationRows(api, plan, {
    "surface-contract.json": JSON.stringify({ schema: "lockstep.surface-contract/v2", operations: manifest.surfaceContract ?? [] }),
  });
  const mismatches: PublicSurfaceMismatch[] = [];
  if (manifest.format !== 1) mismatch(mismatches, manifest.language, "manifest.format", 1, manifest.format);
  if (manifest.client !== clientClassName(api)) mismatch(mismatches, manifest.language, "manifest.client", clientClassName(api), manifest.client);
  const validArtifact = manifest.language === "typescript"
    ? manifest.artifact === "dist/sdk.d.mts"
    : /^src\/[A-Za-z_][A-Za-z0-9_]*\/__init__\.py$/.test(manifest.artifact);
  if (!validArtifact) mismatch(mismatches, manifest.language, "manifest.artifact", manifest.language === "typescript" ? "dist/sdk.d.mts" : "src/<import>/__init__.py", manifest.artifact);
  if (manifest.diagnostics.length) mismatch(mismatches, manifest.language, "artifact.diagnostics", [], manifest.diagnostics);
  const byRef = new Map(manifest.operations.map((operation) => [operation.operationRef, operation]));
  if (manifest.operations.length !== rows.length) mismatch(mismatches, manifest.language, "manifest.operation-count", rows.length, manifest.operations.length);
  if (manifest.unplannedCoordinates.length) {
    mismatch(mismatches, manifest.language, "unplanned-coordinates", [], manifest.unplannedCoordinates);
  }
  const aggregateEscapes = sortedEscapes(manifest.operations.flatMap((operation) => operation.typeEscapes));
  if (JSON.stringify(aggregateEscapes) !== JSON.stringify(manifest.typeEscapes)) {
    mismatch(mismatches, manifest.language, "manifest.type-escapes", aggregateEscapes, manifest.typeEscapes);
  }
  for (const row of rows) {
    const actual = byRef.get(row.ref);
    if (!actual) continue;
    if (actual.operationId !== row.op.id) mismatch(mismatches, manifest.language, "operation-id", row.op.id, actual.operationId, row.ref);
    const callableEscapes = sortedEscapes([
      ...actual.primary.typeEscapes,
      ...actual.raw.typeEscapes,
      ...(actual.asyncPrimary?.typeEscapes ?? []),
      ...(actual.asyncRaw?.typeEscapes ?? []),
    ]);
    if (JSON.stringify(callableEscapes) !== JSON.stringify(actual.typeEscapes)) {
      mismatch(mismatches, manifest.language, "operation.type-escapes", callableEscapes, actual.typeEscapes, row.ref);
    }
    comparePrimaryErgonomics(mismatches, manifest.language, rows, row, actual);
    if (manifest.language === "typescript") {
      const expected = typescriptExpectedParameters(row);
      const members = typescriptRequestMembers(row);
      compareCallable(mismatches, manifest.language, row.ref, "primary", actual.primary, primaryCoordinate(row, "typescript"), expected, api, row.op, members);
      compareCallable(mismatches, manifest.language, row.ref, "raw", actual.raw, typescriptRawCoordinate(row), expected, api, row.op);
      const wireParameters = actual.primary.parameters
        .filter((parameter) => parameter.location !== "path" && parameter.location !== "control");
      if (wireParameters.length && !isOperationSpecificTypescriptRequest(api, row.op, wireParameters)) {
        mismatch(
          mismatches,
          manifest.language,
          "primary.positional-request-parameters",
          "one typed operation-specific request object",
          wireParameters.map((parameter) => ({ name: parameter.name, location: parameter.location, type: parameter.type })),
          row.ref,
        );
      }
    } else {
      const expected = pythonExpectedParameters(row);
      compareCallable(mismatches, manifest.language, row.ref, "primary", actual.primary, primaryCoordinate(row, "python"), expected, api, row.op);
      compareCallable(mismatches, manifest.language, row.ref, "raw", actual.raw, pythonRawCoordinate(row), expected, api, row.op);
      compareCallable(mismatches, manifest.language, row.ref, "asyncPrimary", actual.asyncPrimary, primaryCoordinate(row, "python", true), expected, api, row.op);
      compareCallable(mismatches, manifest.language, row.ref, "asyncRaw", actual.asyncRaw, pythonRawCoordinate(row, true), expected, api, row.op);
      if (!actual.syncAsyncParity.primary || !actual.syncAsyncParity.raw) {
        mismatch(mismatches, manifest.language, "sync-async-parity", { primary: true, raw: true }, actual.syncAsyncParity, row.ref);
      }
    }
    if (!actual.primary.documentation.present) {
      mismatch(mismatches, manifest.language, "primary.documentation", true, actual.primary.documentation, row.ref);
    }
    if (!actual.primary.documentation.returns) {
      mismatch(mismatches, manifest.language, "primary.documentation.returns", true, actual.primary.documentation, row.ref);
    }
    const expectedDocumentedParameters = documentedParameterNames(api, row.op, actual.primary);
    const missingDocumentedParameters = expectedDocumentedParameters.filter((name) => !actual.primary.documentation.parameters.includes(name));
    const actualParameterNames = new Set(actual.primary.parameters.map((parameter) => parameter.name));
    // A documented name the signature does not have is drift in either language.
    const invalidDocumentedParameters = actual.primary.documentation.parameters.filter((name) => !actualParameterNames.has(name));
    if (missingDocumentedParameters.length || invalidDocumentedParameters.length) {
      mismatch(mismatches, manifest.language, "primary.documentation.parameters", expectedDocumentedParameters, actual.primary.documentation.parameters, row.ref);
    }
    if (isExpectedPageable(api, row.op) && !actual.capabilities.pagination.present) {
      mismatch(mismatches, manifest.language, "pagination", true, actual.capabilities.pagination, row.ref);
    }
    if (row.op.stream && !actual.capabilities.stream.present) {
      mismatch(mismatches, manifest.language, "stream", true, actual.capabilities.stream, row.ref);
    }
    if (effectiveAuthRequired(api, row.op) && !actual.capabilities.auth.clientConfiguration) {
      mismatch(mismatches, manifest.language, "auth", true, actual.capabilities.auth, row.ref);
    }
    if (!actual.capabilities.error.apiError) {
      mismatch(mismatches, manifest.language, "error", true, actual.capabilities.error, row.ref);
    }
    if (Object.keys(row.op.errorBodies ?? {}).length > 0 && !actual.capabilities.error.documented) {
      mismatch(mismatches, manifest.language, "error.documentation", true, actual.capabilities.error, row.ref);
    }
  }
  mismatches.sort((left, right) =>
    compareText(left.operationRef ?? "", right.operationRef ?? "")
    || compareText(left.language, right.language)
    || compareText(left.code, right.code),
  );
  return { ok: mismatches.length === 0, mismatches };
}

export function buildPublicSurfaceManifests(
  api: ApiIR,
  files: Readonly<Record<string, string>>,
  plan: SurfacePlan = legacyNames(api).surface,
): PublicSurfaceManifest[] {
  return [
    inspectTypeScriptPublicSurface(api, files, plan),
    inspectPythonPublicSurface(api, files, plan),
  ];
}

export function gatePublicSdkSurface(
  api: ApiIR,
  files: Readonly<Record<string, string>>,
  plan: SurfacePlan = legacyNames(api).surface,
): PublicSurfaceGateResult {
  const manifests = buildPublicSurfaceManifests(api, files, plan);
  const mismatches = manifests.flatMap((manifest) => comparePublicSurfaceManifest(api, manifest, plan).mismatches);
  return { ok: mismatches.length === 0, manifests, mismatches };
}

export function assertPublicSdkSurface(
  api: ApiIR,
  files: Readonly<Record<string, string>>,
  plan: SurfacePlan = legacyNames(api).surface,
): PublicSurfaceManifest[] {
  const result = gatePublicSdkSurface(api, files, plan);
  if (!result.ok) {
    const evidence = result.mismatches
      .map((item) => `${item.language}:${item.operationRef ?? "manifest"}:${item.code}`)
      .join(", ");
    throw new Error(`public SDK surface differs from SurfacePlan: ${evidence}`);
  }
  return result.manifests;
}

/** A stable JSON artifact suitable for review and CI evidence. */
export function renderPublicSurfaceManifest(manifest: PublicSurfaceManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** The installed Python import path carried by a branded package artifact. */
export function pythonImportFromPublicSurfaceManifest(manifest: PublicSurfaceManifest): string | undefined {
  if (manifest.language !== "python") return undefined;
  const match = /^src\/(.+)\/__init__\.py$/.exec(manifest.artifact);
  return match?.[1]?.split(posix.sep).join(".");
}
