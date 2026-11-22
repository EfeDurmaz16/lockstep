import { spawnSync } from "node:child_process";
import type { LanguageWord } from "./client/targets/registry.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import ts from "typescript";
import { clientClassName, type SurfaceOperationPlan, type SurfacePlan } from "./legacy-emit/plan.js";
import { nsPagerName } from "./legacy-emit/shared.js";
import {
  operationRef,
  operationsOf,
  type ApiIR,
  type Operation,
  type Param,
  type Schema,
} from "./ir.js";
import { jsIdent } from "./ident.js";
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
  parameters: Array<{ name: string; required: boolean; keywordOnly: boolean; type: string; typeEscapes: PublicSurfaceTypeEscape[] }>;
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

function operationRows(api: ApiIR, plan: SurfacePlan): Array<{ op: Operation; plan: SurfaceOperationPlan; ref: string }> {
  if (plan.version !== 1) throw new Error(`unsupported SurfacePlan version ${String(plan.version)}`);
  const operations = operationsOf(api);
  if (plan.operations.length !== operations.length) {
    throw new Error(`SurfacePlan operation count ${plan.operations.length} differs from IR count ${operations.length}`);
  }
  const identities = plan.operations.map((candidate) =>
    `${candidate.sourceResource}\0${candidate.operationId}\0${candidate.method}\0${candidate.path}`,
  );
  if (new Set(identities).size !== identities.length) throw new Error("SurfacePlan contains duplicate operation identities");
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
    return { op, plan: planned, ref: operationRef(api, op) };
  });
  if (used.size !== plan.operations.length) throw new Error("SurfacePlan contains an operation outside the IR");
  return rows.sort((left, right) => compareText(left.ref, right.ref));
}

function effectiveAuthRequired(api: ApiIR, op: Operation): boolean {
  const requirements = op.authRequirements ?? api.authRequirements;
  if (requirements) return requirements.length > 0 && !requirements.some((alternative) => alternative.schemes.length === 0);
  return (api.authScheme?.kind ?? api.auth) !== "none";
}

function groupedExpectedParameter(
  name: string,
  params: readonly Param[],
  location: PublicSurfaceParameterLocation,
  required = false,
): ExpectedParameter {
  return { name, wireNames: params.map((param) => param.name), location, required };
}

function rawExpectedParameters(op: Operation, plan: SurfaceOperationPlan, language: PublicSurfaceLanguage): ExpectedParameter[] {
  const tsPathNames = (() => {
    const used = new Set(["body", "query", "headers", "cookies", "opts"]);
    return op.pathParams.map((param) => {
      const base = jsIdent(param.name);
      let name = base;
      let suffix = 2;
      while (used.has(name)) {
        name = `${base}_${suffix}`;
        suffix += 1;
      }
      used.add(name);
      return name;
    });
  })();
  const pathNames = language === "python"
    ? plan.semantic.py.inputs.path.map((field) => field.name)
    : tsPathNames;
  return [
    ...op.pathParams.map((param, index): ExpectedParameter => ({
      name: pathNames[index] ?? param.name,
      wireNames: [param.name],
      location: "path",
      required: true,
    })),
    ...(op.body ? [{ name: "body", wireNames: ["body"], location: "body" as const, required: op.bodyRequired }] : []),
    ...(op.queryParams.length ? [groupedExpectedParameter("query", op.queryParams, "query")] : []),
    ...(op.headerParams.length ? [groupedExpectedParameter("headers", op.headerParams, "header")] : []),
    ...(op.cookieParams.length ? [groupedExpectedParameter("cookies", op.cookieParams, "cookie")] : []),
    { name: language === "typescript" ? "opts" : "max_retries", wireNames: [], location: "control", required: false },
    ...(language === "python" ? [
      { name: "timeout", wireNames: [], location: "control" as const, required: false },
      { name: "idempotency_key", wireNames: [], location: "control" as const, required: false },
      ...(op.stream ? [{ name: "last_event_id", wireNames: [], location: "control" as const, required: false }] : []),
    ] : []),
  ];
}

const TYPESCRIPT_REQUEST_OBJECT_NAMES = new Set(["input", "params", "request"]);

function typescriptPrimaryExpectedParameters(
  raw: readonly ExpectedParameter[],
  parameters: readonly { name: string }[],
): ExpectedParameter[] {
  const paths = raw.filter((parameter) => parameter.location === "path");
  const requestParts = raw.filter((parameter) => parameter.location !== "path" && parameter.location !== "control");
  const controls = raw.filter((parameter) => parameter.location === "control");
  if (requestParts.length === 0) return [...raw];
  const requestNames = parameters
    .map((parameter) => parameter.name)
    .filter((name) => !paths.some((path) => path.name === name) && !controls.some((control) => control.name === name));
  if (requestNames.length !== 1 || !TYPESCRIPT_REQUEST_OBJECT_NAMES.has(requestNames[0]!)) return [...raw];
  return [
    ...paths,
    {
      name: requestNames[0]!,
      wireNames: sortedUnique(requestParts.flatMap((parameter) => parameter.wireNames)),
      location: "body",
      required: requestParts.some((parameter) => parameter.required),
    },
    ...controls,
  ];
}

function pythonPrimaryExpectedParameters(op: Operation, plan: SurfaceOperationPlan): ExpectedParameter[] {
  const inputs = plan.semantic.py.inputs;
  const expected: ExpectedParameter[] = inputs.path.map((field) => ({
    name: field.name,
    wireNames: [field.wire],
    location: "path",
    required: true,
  }));
  if (op.body && inputs.body) {
    if (inputs.body.kind === "value") {
      expected.push({ name: inputs.body.name, wireNames: ["body"], location: "body", required: inputs.body.required });
    } else {
      const selector = inputs.body.bodySelector;
      if (selector && op.stream) expected.push({ name: selector.name, wireNames: ["body"], location: "body", required: false });
      for (const field of inputs.body.fields) {
        expected.push({
          name: field.name,
          wireNames: [field.wire],
          location: "body",
          required: inputs.body.required && !inputs.body.nullableBody && field.required,
        });
      }
      if (inputs.body.extraBody) {
        expected.push({ name: inputs.body.extraBody, wireNames: [], location: "body", required: false });
      }
      if (selector && !op.stream) expected.push({ name: selector.name, wireNames: ["body"], location: "body", required: false });
    }
  }
  for (const [location, fields] of [
    ["query", inputs.query],
    ["header", inputs.headers],
    ["cookie", inputs.cookies],
  ] as const) {
    for (const field of fields) {
      expected.push({ name: field.name, wireNames: [field.wire], location, required: field.required });
    }
  }
  expected.push(
    { name: "max_retries", wireNames: [], location: "control", required: false },
    { name: "timeout", wireNames: [], location: "control", required: false },
    { name: "idempotency_key", wireNames: [], location: "control", required: false },
    ...(op.stream ? [{ name: "last_event_id", wireNames: [], location: "control" as const, required: false }] : []),
  );
  return expected;
}

function attachExpectedParameters(
  inspected: InspectedSignature,
  expected: readonly ExpectedParameter[],
): PublicSurfaceParameter[] {
  return inspected.parameters.map((parameter, index) => {
    const contract = expected.find((candidate) => candidate.name === parameter.name) ?? expected[index];
    return {
      name: parameter.name,
      wireNames: contract?.wireNames ?? [],
      location: contract?.location ?? "control",
      required: parameter.required,
      keywordOnly: parameter.keywordOnly,
      type: parameter.type,
      typeEscapes: parameter.typeEscapes,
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
  if (left.async === right.async) return false;
  return JSON.stringify({ parameters: left.parameters, returnType: left.returnType })
    === JSON.stringify({ parameters: right.parameters, returnType: right.returnType });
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
  completions: (coordinate: string) => Set<string>;
  inspect: (coordinate: string) => InspectedSignature;
  exported: Set<string>;
  clientAuth: boolean;
  diagnostics: string[];
}

function typeScriptInspection(declarationText: string, client: string, coordinates: readonly string[]): TypeScriptInspection {
  const root = "/__lockstep_public_surface__";
  const declarationPath = `${root}/sdk.d.ts`;
  const probePath = `${root}/probe.mts`;
  const completionCoordinates = sortedUnique([
    "client",
    "client.raw",
    ...coordinates.flatMap((coordinate) => {
      const pieces = coordinate.split(".");
      return pieces.length > 2 ? [pieces.slice(0, -1).join(".")] : [];
    }),
  ]);
  const completionLines = completionCoordinates.map((coordinate, index) => `${coordinate}.__lockstep_completion_${index};`);
  const signatureLines = sortedUnique(coordinates).map((coordinate) => `${coordinate};`);
  const probeText = [
    `import type { ${client} } from "./sdk";`,
    `declare const client: ${client};`,
    ...completionLines,
    ...signatureLines,
    "",
  ].join("\n");
  const virtual = new Map([[declarationPath, declarationText], [probePath, probeText]]);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  };
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => [...virtual.keys()],
    getScriptVersion: () => "1",
    getScriptSnapshot: (fileName) => {
      const text = virtual.get(fileName) ?? ts.sys.readFile(fileName);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (compilerOptions) => ts.getDefaultLibFilePath(compilerOptions),
    fileExists: (fileName) => virtual.has(fileName) || ts.sys.fileExists(fileName),
    readFile: (fileName) => virtual.get(fileName) ?? ts.sys.readFile(fileName),
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    resolveModuleNames: (moduleNames) => moduleNames.map((moduleName) =>
      moduleName === "./sdk"
        ? { resolvedFileName: declarationPath, extension: ts.Extension.Dts }
        : undefined,
    ),
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  const program = service.getProgram();
  const checker = program?.getTypeChecker();
  const declaration = program?.getSourceFile(declarationPath);
  const probe = program?.getSourceFile(probePath);
  if (!program || !checker || !declaration || !probe) throw new Error("TypeScript LanguageService did not load the sold declaration");
  const diagnostics = service.getSyntacticDiagnostics(declarationPath);
  if (diagnostics.length) throw new Error(`sold TypeScript declaration is not syntactically valid: ${diagnostics[0]?.messageText}`);
  const semanticDiagnostics = service.getSemanticDiagnostics(declarationPath);
  const declarationDiagnostics = semanticDiagnostics.map((diagnostic) =>
    ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));

  const completionPositions = new Map<string, number>();
  completionCoordinates.forEach((coordinate, index) => {
    const marker = `__lockstep_completion_${index}`;
    const markerAt = probeText.indexOf(marker);
    if (markerAt < 0) throw new Error(`completion marker missing for ${coordinate}`);
    completionPositions.set(coordinate, markerAt);
  });
  const completions = (coordinate: string): Set<string> => {
    const position = completionPositions.get(coordinate);
    if (position === undefined) return new Set();
    return new Set((service.getCompletionsAtPosition(probePath, position, {})?.entries ?? []).map((entry) => entry.name));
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
    const declarations = symbol?.declarations?.filter((item) => item.getSourceFile() === declaration) ?? [];
    for (const item of declarations) {
      if (ts.isTypeAliasDeclaration(item)) out.push(...collectTypeEscapes(checker.getTypeFromTypeNode(item.type), seen));
      if (ts.isInterfaceDeclaration(item)) {
        for (const member of item.members) {
          if (ts.isPropertySignature(member) && member.type) out.push(...collectTypeEscapes(checker.getTypeFromTypeNode(member.type), seen));
        }
      }
    }
    return sortedEscapes(out);
  };

  const inspect = (coordinate: string): InspectedSignature => {
    const access = accessByCoordinate.get(coordinate);
    if (!access) return { present: false, async: true, parameters: [], returnType: "", returnTypeEscapes: [], documentation: EMPTY_DOCUMENTATION, typeEscapes: [] };
    const symbol = checker.getSymbolAtLocation(access.name);
    const type = checker.getTypeAtLocation(access);
    const signature = checker.getSignaturesOfType(type, ts.SignatureKind.Call)[0];
    if (!symbol || !signature) return { present: false, async: true, parameters: [], returnType: "", returnTypeEscapes: [], documentation: EMPTY_DOCUMENTATION, typeEscapes: [] };
    const parameters = signature.parameters.map((parameter) => {
      const declarationNode = parameter.valueDeclaration ?? parameter.declarations?.[0] ?? access;
      const parameterType = checker.getTypeOfSymbolAtLocation(parameter, declarationNode);
      const declarationWithQuestion = declarationNode as ts.ParameterDeclaration;
      return {
        name: parameter.getName(),
        required: !(parameter.flags & ts.SymbolFlags.Optional) && !declarationWithQuestion.questionToken && !declarationWithQuestion.initializer,
        keywordOnly: false,
        type: checker.typeToString(parameterType, declarationNode, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope),
        typeEscapes: collectTypeEscapes(parameterType),
      };
    });
    const returnType = signature.getReturnType();
    const tags = symbol.getJsDocTags(checker);
    const summary = ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim();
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
      returnType: checker.typeToString(returnType, access, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope),
      returnTypeEscapes: collectTypeEscapes(returnType),
      documentation: docs,
      typeEscapes: sortedEscapes([...parameters.flatMap((parameter) => parameter.typeEscapes), ...collectTypeEscapes(returnType)]),
    };
  };

  const moduleSymbol = checker.getSymbolAtLocation(declaration);
  const exported = new Set(moduleSymbol ? checker.getExportsOfModule(moduleSymbol).map((symbol) => symbol.getName()) : []);
  const clientSymbol = moduleSymbol
    ? checker.getExportsOfModule(moduleSymbol).find((symbol) => symbol.getName() === client)
    : undefined;
  const typeCarriesAuth = (type: ts.Type): boolean => Boolean(type.getProperty("auth") || type.getProperty("token"));
  const clientAuth = Boolean(clientSymbol?.declarations?.some((clientDeclaration) =>
    ts.isClassDeclaration(clientDeclaration) && clientDeclaration.members.some((member) =>
      ts.isConstructorDeclaration(member) && member.parameters.some((parameter) => {
        if (ts.isIdentifier(parameter.name) && (parameter.name.text === "auth" || parameter.name.text === "token")) return true;
        return Boolean(parameter.type && typeCarriesAuth(checker.getTypeFromTypeNode(parameter.type)));
      })),
  ));
  return { completions, inspect, exported, clientAuth, diagnostics: sortedUnique(declarationDiagnostics) };
}

function completionEvidence(
  inspection: TypeScriptInspection,
  coordinate: string,
): PublicSurfaceCompletionEvidence {
  const parts = coordinate.split(".");
  const resource = parts.length > 2 ? parts.slice(0, -1).join(".") : "client";
  const operation = parts.at(-1) ?? "";
  const clientMember = parts[1] ?? "";
  return {
    client: inspection.completions("client").has(clientMember),
    resource: parts.length === 2 || inspection.completions(resource).has(operation),
    operation: inspection.inspect(coordinate).present,
  };
}

function expectedPaginationCoordinates(
  api: ApiIR,
  rows: readonly { op: Operation; plan: SurfaceOperationPlan; ref: string }[],
  row: { op: Operation; plan: SurfaceOperationPlan; ref: string },
  language: PublicSurfaceLanguage,
  async = false,
): string[] {
  if (!isExpectedPageable(api, row.op)) return [];
  const resource = language === "typescript" ? row.plan.semantic.ts.resource : row.plan.semantic.py.resource;
  const method = language === "typescript" ? row.plan.semantic.ts.method : row.plan.semantic.py.method;
  const siblings = rows.filter((candidate) => {
    const candidateResource = language === "typescript" ? candidate.plan.semantic.ts.resource : candidate.plan.semantic.py.resource;
    return candidateResource === resource && isExpectedPageable(api, candidate.op);
  });
  const primary = nsPagerName(language === "typescript" ? "js" : "py", method, siblings.length === 1);
  const prefix = async && language === "python" ? "asyncClient" : "client";
  return [
    `${prefix}.${resource}.${primary}`,
    ...(siblings.length === 1 ? [`${prefix}.${resource}.${language === "typescript" ? "listAll" : "list_all"}`] : []),
  ];
}

/** The TypeScript page walker next to each row pager: `pages`, or `<pager>Pages` when a resource has several lists. */
function expectedPageWalkerCoordinates(
  api: ApiIR,
  rows: readonly { op: Operation; plan: SurfaceOperationPlan; ref: string }[],
  row: { op: Operation; plan: SurfaceOperationPlan; ref: string },
): string[] {
  const [primary, collector] = expectedPaginationCoordinates(api, rows, row, "typescript");
  if (!primary) return [];
  return [collector ? `${primary.slice(0, primary.lastIndexOf("."))}.pages` : `${primary}Pages`];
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

function expectedStreamCoordinates(
  rows: readonly { op: Operation; plan: SurfaceOperationPlan; ref: string }[],
  row: { op: Operation; plan: SurfaceOperationPlan; ref: string },
  language: PublicSurfaceLanguage,
  async = false,
): string[] {
  if (!row.op.stream) return [];
  const resource = language === "typescript" ? row.plan.semantic.ts.resource : row.plan.semantic.py.resource;
  const method = language === "typescript" ? row.plan.semantic.ts.method : row.plan.semantic.py.method;
  const siblings = rows.filter((candidate) => {
    const candidateResource = language === "typescript" ? candidate.plan.semantic.ts.resource : candidate.plan.semantic.py.resource;
    return candidateResource === resource && Boolean(candidate.op.stream);
  });
  const stream = siblings.length === 1 ? "stream" : language === "typescript" ? `${method}Stream` : `${method}_stream`;
  const iterate = siblings.length === 1 ? "iterate" : language === "typescript" ? `${method}Iterate` : `${method}_iterate`;
  const prefix = async && language === "python" ? "asyncClient" : "client";
  return [`${prefix}.${resource}.${stream}`, `${prefix}.${resource}.${iterate}`];
}

function helperPresence(inspection: TypeScriptInspection, coordinates: readonly string[]): boolean {
  return coordinates.length > 0 && coordinates.every((coordinate) => {
    const parent = coordinate.split(".").slice(0, -1).join(".");
    return inspection.completions(parent).has(coordinate.split(".").at(-1) ?? "")
      && inspection.inspect(coordinate).present;
  });
}

interface ExpectedHelperParameter extends ExpectedParameter {
  keywordOnly: boolean;
}

type HelperReturnContainer = "async-iterator" | "iterator" | "list" | "stream" | "async-stream";

interface ExpectedHelperSignature {
  async: boolean;
  parameters: ExpectedHelperParameter[];
  returnContainer: HelperReturnContainer;
  promise: boolean;
  item?: Schema;
}

interface InspectedHelperReturn {
  container?: HelperReturnContainer;
  promise: boolean;
  itemType?: string;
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

function inspectedHelperReturn(type: string, language: PublicSurfaceLanguage): InspectedHelperReturn {
  let current = type.trim();
  let promise = false;
  if (language === "typescript") {
    const promised = genericTypeArgument(current, ["Promise"]);
    if (promised) {
      promise = true;
      current = promised.argument;
    }
    const iterator = genericTypeArgument(current, ["AsyncGenerator", "AsyncIterable", "AsyncIterator"]);
    if (iterator) return { container: "async-iterator", promise, itemType: iterator.argument };
    const stream = genericTypeArgument(current, ["SSEStream"]);
    if (stream) return { container: "stream", promise, itemType: stream.argument };
    const array = genericTypeArgument(current, ["Array", "ReadonlyArray"]);
    if (array) return { container: "list", promise, itemType: array.argument };
    if (current.endsWith("[]")) return { container: "list", promise, itemType: current.slice(0, -2).trim() };
    return { promise };
  }
  const asyncIterator = genericTypeArgument(current, ["AsyncIterator", "AsyncIterable"]);
  if (asyncIterator) return { container: "async-iterator", promise, itemType: asyncIterator.argument };
  const iterator = genericTypeArgument(current, ["Iterator", "Iterable"]);
  if (iterator) return { container: "iterator", promise, itemType: iterator.argument };
  const list = genericTypeArgument(current, ["list", "List", "Sequence"]);
  if (list) return { container: "list", promise, itemType: list.argument };
  if (current === "_SseStream") return { container: "stream", promise };
  if (current === "_AsyncSseStream") return { container: "async-stream", promise };
  return { promise };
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

function paginationHelperParameters(api: ApiIR, op: Operation, language: PublicSurfaceLanguage): ExpectedHelperParameter[] {
  const queryRequired = op.queryParams.some((parameter) => parameter.required);
  const out: ExpectedHelperParameter[] = [];
  if (op.pagination?.location === "body") {
    const body = asObject(op.body ?? { kind: "any" }, api.schemas);
    out.push({
      name: "body",
      wireNames: ["body"],
      location: "body",
      required: Boolean(body?.required.length) || queryRequired,
      keywordOnly: false,
    });
  }
  if (op.queryParams.length || (language === "python" && op.pagination?.location !== "body")) {
    out.push({
      name: "query",
      wireNames: op.queryParams.map((parameter) => parameter.name),
      location: "query",
      required: queryRequired,
      // Python pagers historically accepted the query object positionally. Request
      // controls remain keyword-only, but the quality contract must preserve that call shape.
      keywordOnly: false,
    });
  }
  if (language === "typescript") {
    out.push({ name: "opts", wireNames: [], location: "control", required: false, keywordOnly: false });
  } else {
    out.push(
      { name: "max_retries", wireNames: [], location: "control", required: false, keywordOnly: true },
      { name: "timeout", wireNames: [], location: "control", required: false, keywordOnly: true },
    );
  }
  return out;
}

function helperSignatureCompatible(
  api: ApiIR,
  op: Operation,
  language: PublicSurfaceLanguage,
  actual: InspectedSignature,
  expected: ExpectedHelperSignature,
): boolean {
  if (!actual.present || actual.async !== expected.async || !actual.returnType) return false;
  const parameters = attachExpectedParameters(actual, expected.parameters);
  const expectedShape = expected.parameters.map(({ name, wireNames, location, required, keywordOnly }) =>
    ({ name, wireNames, location, required, keywordOnly }));
  const actualShape = parameters.map(({ name, wireNames, location, required, keywordOnly }) =>
    ({ name, wireNames, location, required, keywordOnly }));
  if (JSON.stringify(expectedShape) !== JSON.stringify(actualShape)) return false;
  if (parameters.some((parameter) => {
    if (!parameter.type) return true;
    return !kindsCompatible(
      expectedParameterTypeKinds(api, op, parameter),
      inspectedTypeKinds(parameter.type, language),
    );
  })) return false;
  const returned = inspectedHelperReturn(actual.returnType, language);
  if (returned.container !== expected.returnContainer || returned.promise !== expected.promise) return false;
  if (expected.item) {
    if (!returned.itemType) return false;
    if (!kindsCompatible(schemaTypeKinds(api, expected.item), inspectedTypeKinds(returned.itemType, language))) return false;
  }
  return true;
}

function typescriptHelpersMatch(
  inspection: TypeScriptInspection,
  coordinates: readonly string[],
  expected: (coordinate: string) => ExpectedHelperSignature,
  api: ApiIR,
  op: Operation,
): boolean {
  return helperPresence(inspection, coordinates) && coordinates.every((coordinate) =>
    helperSignatureCompatible(api, op, "typescript", inspection.inspect(coordinate), expected(coordinate)));
}

export function inspectTypeScriptPublicSurface(
  api: ApiIR,
  files: Readonly<Record<string, string>>,
  plan: SurfacePlan = legacyNames(api).surface,
): PublicSurfaceManifest {
  const artifact = "dist/sdk.d.mts";
  const declaration = files[artifact];
  if (declaration === undefined) throw new Error(`${artifact} is required for TypeScript public-surface inspection`);
  const rows = operationRows(api, plan);
  const coordinates = sortedUnique(rows.flatMap((row) => [
    `client.${row.plan.semantic.ts.resource}.${row.plan.semantic.ts.method}`,
    `client.raw.${row.plan.raw.ts}`,
    ...expectedPaginationCoordinates(api, rows, row, "typescript"),
    ...expectedPageWalkerCoordinates(api, rows, row),
    ...expectedStreamCoordinates(rows, row, "typescript"),
  ]));
  const inspection = typeScriptInspection(declaration, clientClassName(api), coordinates);
  const operations = rows.map((row): PublicSurfaceOperation => {
    const primaryCoordinate = `client.${row.plan.semantic.ts.resource}.${row.plan.semantic.ts.method}`;
    const rawCoordinate = `client.raw.${row.plan.raw.ts}`;
    const expected = rawExpectedParameters(row.op, row.plan, "typescript");
    const primaryInspected = inspection.inspect(primaryCoordinate);
    const primaryExpected = typescriptPrimaryExpectedParameters(expected, primaryInspected.parameters);
    const primary = callable(primaryCoordinate, primaryInspected, completionEvidence(inspection, primaryCoordinate), primaryExpected);
    const raw = callable(rawCoordinate, inspection.inspect(rawCoordinate), completionEvidence(inspection, rawCoordinate), expected);
    const paginationCoordinates = expectedPaginationCoordinates(api, rows, row, "typescript");
    const streamCoordinates = expectedStreamCoordinates(rows, row, "typescript");
    const paginationParameters = paginationHelperParameters(api, row.op, "typescript");
    const paginationPresent = typescriptHelpersMatch(
      inspection,
      paginationCoordinates,
      (coordinate) => ({
        async: true,
        parameters: paginationParameters,
        returnContainer: coordinate.endsWith(".listAll") ? "list" : "async-iterator",
        promise: coordinate.endsWith(".listAll"),
        item: paginationItemSchema(api, row.op),
      }),
      api,
      row.op,
    );
    const streamPresent = typescriptHelpersMatch(
      inspection,
      streamCoordinates,
      (coordinate) => {
        const name = coordinate.split(".").at(-1) ?? "";
        const manager = name === "stream" || name.endsWith("Stream");
        const parameters = typescriptPrimaryExpectedParameters(expected, inspection.inspect(coordinate).parameters)
          .map((parameter) => ({ ...parameter, keywordOnly: false }));
        return {
          async: true,
          parameters,
          returnContainer: manager ? "stream" : "async-iterator",
          promise: manager,
          item: row.op.success,
        };
      },
      api,
      row.op,
    );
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
  const expectedCoordinates = new Set(operations.flatMap((operation) => [
    operation.primary.coordinate,
    operation.raw.coordinate,
    ...operation.capabilities.pagination.coordinates,
    ...operation.capabilities.stream.coordinates,
  ]).concat(rows.flatMap((row) => expectedPageWalkerCoordinates(api, rows, row))));
  const actualCoordinates = [
    ...[...inspection.completions("client.raw")].map((name) => `client.raw.${name}`),
    ...sortedUnique(rows.map((row) => row.plan.semantic.ts.resource)).flatMap((resource) =>
      [...inspection.completions(`client.${resource}`)].map((name) => `client.${resource}.${name}`),
    ),
  ];
  return {
    format: 1,
    language: "typescript",
    artifact,
    client: clientClassName(api),
    diagnostics: inspection.diagnostics,
    operations,
    unplannedCoordinates: sortedUnique(actualCoordinates.filter((coordinate) => !expectedCoordinates.has(coordinate))),
    typeEscapes: sortedEscapes(operations.flatMap((operation) => operation.typeEscapes)),
  };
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
}

interface PythonAstManifest {
  classes: Record<string, PythonAstClass>;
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

classes = {}
for node in module.body:
    if not isinstance(node, ast.ClassDef):
        continue
    methods = {}
    for child in node.body:
        if not isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        methods[child.name] = {
            "async": isinstance(child, ast.AsyncFunctionDef),
            "parameters": parameters(child.args),
            "returns": annotation(child.returns),
            "returnEscapes": type_escapes(child.returns),
            "doc": ast.get_docstring(child, clean=True) or "",
        }
    classes[node.name] = {"methods": methods, "attributes": assigned_attributes(next((child for child in node.body if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) and child.name == "__init__"), None)), "bases": [base.id for base in node.bases if isinstance(base, ast.Name)]}
print(json.dumps({"classes": classes}, sort_keys=True, separators=(",", ":")))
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
  for (const source of sources) Object.assign(declared, pythonAst(source).classes);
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
    resolved[name] = { ...own, methods, attributes };
    return resolved[name];
  };
  for (const name of Object.keys(declared)) resolve(name, new Set());
  return { classes: resolved };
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
  return { classes: parsed.classes };
}

function inspectPythonMethod(ast: PythonAstManifest, className: string, methodName: string): InspectedSignature {
  const method = ast.classes[className]?.methods[methodName];
  if (!method) return { present: false, async: false, parameters: [], returnType: "", returnTypeEscapes: [], documentation: EMPTY_DOCUMENTATION, typeEscapes: [] };
  const parameters = method.parameters.map((parameter) => ({
    name: parameter.name,
    required: parameter.required,
    keywordOnly: parameter.keywordOnly,
    type: parameter.annotation,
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
    returnType: method.returns,
    returnTypeEscapes: sortedEscapes(method.returnEscapes),
    documentation: {
      present: Boolean(method.doc),
      summary,
      parameters: sortedUnique(documentedParameters),
      returns: method.doc.split("\n").some((line) => line.trim().startsWith("Returns:")),
      throws: method.doc.split("\n").some((line) => line.trim().startsWith("Raises:")),
    },
    typeEscapes: sortedEscapes([...parameters.flatMap((parameter) => parameter.typeEscapes), ...method.returnEscapes]),
  };
}

function pythonCompletion(
  ast: PythonAstManifest,
  clientClass: string,
  member: string,
  resourceClass: string,
  present: boolean,
): PublicSurfaceCompletionEvidence {
  const wiredClass = ast.classes[clientClass]?.attributes[member];
  return {
    client: wiredClass === resourceClass,
    resource: Boolean(ast.classes[resourceClass]),
    operation: present,
  };
}

function pythonClassHas(ast: PythonAstManifest, className: string, methodName: string): boolean {
  return Boolean(ast.classes[className]?.methods[methodName]);
}

function pythonHelpersPresent(
  ast: PythonAstManifest,
  className: string,
  coordinates: readonly string[],
): boolean {
  return coordinates.length > 0 && coordinates.every((coordinate) => pythonClassHas(ast, className, coordinate.split(".").at(-1) ?? ""));
}

function pythonHelpersMatch(
  ast: PythonAstManifest,
  className: string,
  coordinates: readonly string[],
  expected: (coordinate: string) => ExpectedHelperSignature,
  api: ApiIR,
  op: Operation,
): boolean {
  return pythonHelpersPresent(ast, className, coordinates) && coordinates.every((coordinate) =>
    helperSignatureCompatible(
      api,
      op,
      "python",
      inspectPythonMethod(ast, className, coordinate.split(".").at(-1) ?? ""),
      expected(coordinate),
    ));
}

export function inspectPythonPublicSurface(
  api: ApiIR,
  files: Readonly<Record<string, string>>,
  plan: SurfacePlan = legacyNames(api).surface,
): PublicSurfaceManifest {
  const artifact = brandedPythonArtifact(files);
  const ast = pythonPackageAst(artifact.sources);
  const rows = operationRows(api, plan);
  const operations = rows.map((row): PublicSurfaceOperation => {
    const primaryCoordinate = `client.${row.plan.semantic.py.resource}.${row.plan.semantic.py.method}`;
    const rawCoordinate = `client.raw.${row.plan.raw.py}`;
    const asyncPrimaryCoordinate = `asyncClient.${row.plan.semantic.py.resource}.${row.plan.semantic.py.method}`;
    const asyncRawCoordinate = `asyncClient.raw.${row.plan.raw.py}`;
    const primaryInspected = inspectPythonMethod(ast, row.plan.semantic.py.resourceClass, row.plan.semantic.py.method);
    const rawInspected = inspectPythonMethod(ast, "RawAPI", row.plan.raw.py);
    const asyncPrimaryInspected = inspectPythonMethod(ast, row.plan.semantic.py.asyncResourceClass, row.plan.semantic.py.method);
    const asyncRawInspected = inspectPythonMethod(ast, "AsyncRawAPI", row.plan.raw.py);
    const primaryExpected = pythonPrimaryExpectedParameters(row.op, row.plan);
    const rawExpected = rawExpectedParameters(row.op, row.plan, "python");
    const syncClient = clientClassName(api);
    const asyncClient = `Async${clientClassName(api)}`;
    const primary = callable(primaryCoordinate, primaryInspected, pythonCompletion(ast, syncClient, row.plan.semantic.py.resource, row.plan.semantic.py.resourceClass, primaryInspected.present), primaryExpected);
    const raw = callable(rawCoordinate, rawInspected, pythonCompletion(ast, syncClient, "raw", "RawAPI", rawInspected.present), rawExpected);
    const asyncPrimary = callable(asyncPrimaryCoordinate, asyncPrimaryInspected, pythonCompletion(ast, asyncClient, row.plan.semantic.py.resource, row.plan.semantic.py.asyncResourceClass, asyncPrimaryInspected.present), primaryExpected);
    const asyncRaw = callable(asyncRawCoordinate, asyncRawInspected, pythonCompletion(ast, asyncClient, "raw", "AsyncRawAPI", asyncRawInspected.present), rawExpected);
    const paginationCoordinates = [
      ...expectedPaginationCoordinates(api, rows, row, "python"),
      ...expectedPaginationCoordinates(api, rows, row, "python", true),
    ];
    const streamCoordinates = [
      ...expectedStreamCoordinates(rows, row, "python"),
      ...expectedStreamCoordinates(rows, row, "python", true),
    ];
    const syncPagination = paginationCoordinates.filter((coordinate) => coordinate.startsWith("client."));
    const asyncPagination = paginationCoordinates.filter((coordinate) => coordinate.startsWith("asyncClient."));
    const syncStream = streamCoordinates.filter((coordinate) => coordinate.startsWith("client."));
    const asyncStream = streamCoordinates.filter((coordinate) => coordinate.startsWith("asyncClient."));
    const paginationParameters = paginationHelperParameters(api, row.op, "python");
    const expectedPagination = (coordinate: string): ExpectedHelperSignature => {
      const asyncClientHelper = coordinate.startsWith("asyncClient.");
      const collect = coordinate.endsWith(".list_all");
      return {
        async: asyncClientHelper && collect,
        parameters: paginationParameters,
        returnContainer: collect ? "list" : asyncClientHelper ? "async-iterator" : "iterator",
        promise: false,
        item: paginationItemSchema(api, row.op),
      };
    };
    const paginationPresent = isExpectedPageable(api, row.op)
      ? pythonHelpersMatch(ast, row.plan.semantic.py.resourceClass, syncPagination, expectedPagination, api, row.op)
        && pythonHelpersMatch(ast, row.plan.semantic.py.asyncResourceClass, asyncPagination, expectedPagination, api, row.op)
      : false;
    const streamParameters = pythonPrimaryExpectedParameters(row.op, row.plan)
      .map((parameter): ExpectedHelperParameter => ({
        ...parameter,
        keywordOnly: parameter.location !== "path",
      }));
    const expectedStream = (coordinate: string): ExpectedHelperSignature => {
      const asyncClientHelper = coordinate.startsWith("asyncClient.");
      const name = coordinate.split(".").at(-1) ?? "";
      const manager = name === "stream" || name.endsWith("_stream");
      return {
        async: false,
        parameters: streamParameters,
        returnContainer: manager
          ? asyncClientHelper ? "async-stream" : "stream"
          : asyncClientHelper ? "async-iterator" : "iterator",
        promise: false,
        ...(manager ? {} : { item: row.op.success }),
      };
    };
    const streamPresent = row.op.stream
      ? streamCoordinates.length > 0
        && pythonHelpersMatch(ast, row.plan.semantic.py.resourceClass, syncStream, expectedStream, api, row.op)
        && pythonHelpersMatch(ast, row.plan.semantic.py.asyncResourceClass, asyncStream, expectedStream, api, row.op)
      : false;
    const clientInit = ast.classes[clientClassName(api)]?.methods.__init__;
    const asyncClientInit = ast.classes[`Async${clientClassName(api)}`]?.methods.__init__;
    const clientAuth = [clientInit, asyncClientInit].every((method) =>
      Boolean(method?.parameters.some((parameter) => parameter.name === "auth" || parameter.name === "token")),
    );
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
  const expectedCoordinates = new Set(operations.flatMap((operation) => [
    operation.primary.coordinate,
    operation.raw.coordinate,
    ...(operation.asyncPrimary ? [operation.asyncPrimary.coordinate] : []),
    ...(operation.asyncRaw ? [operation.asyncRaw.coordinate] : []),
    ...operation.capabilities.pagination.coordinates,
    ...operation.capabilities.stream.coordinates,
  ]));
  const publicMethods = (className: string): string[] => Object.keys(ast.classes[className]?.methods ?? {})
    .filter((name) => !name.startsWith("_"));
  const actualCoordinates = [
    ...publicMethods("RawAPI").map((name) => `client.raw.${name}`),
    ...publicMethods("AsyncRawAPI").map((name) => `asyncClient.raw.${name}`),
    ...rows.flatMap((row) => [
      ...publicMethods(row.plan.semantic.py.resourceClass).map((name) => `client.${row.plan.semantic.py.resource}.${name}`),
      ...publicMethods(row.plan.semantic.py.asyncResourceClass).map((name) => `asyncClient.${row.plan.semantic.py.resource}.${name}`),
    ]),
  ];
  return {
    format: 1,
    language: "python",
    artifact: artifact.path,
    client: clientClassName(api),
    diagnostics: [],
    operations,
    unplannedCoordinates: sortedUnique(actualCoordinates.filter((coordinate) => !expectedCoordinates.has(coordinate))),
    typeEscapes: sortedEscapes(operations.flatMap((operation) => operation.typeEscapes)),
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
 * The TypeScript contract for a response the spec promises has no body: a 204 or
 * 205, or a write whose success entry declares no content. The call resolves to
 * nothing, so its return type carries no kind. Python still returns the empty
 * object. Kept here, not imported from the emitter, so the gate stays independent.
 */
function typeScriptReturnsNothing(op: Operation): boolean {
  return op.successStatus === 204 || op.successStatus === 205 || (op.successEmpty === true && op.method !== "get");
}

function expectedReturnTypeKinds(api: ApiIR, op: Operation, language: PublicSurfaceLanguage): Set<SurfaceTypeKind> {
  if (language === "typescript" && !op.stream && typeScriptReturnsNothing(op)) return new Set();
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
      if (/^(?:None|JsonNull|_NotGiven)$/.test(current)) return new Set();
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
): void {
  if (!actual) {
    mismatch(mismatches, language, `${label}.missing`, coordinate, undefined, ref);
    return;
  }
  if (actual.coordinate !== coordinate) mismatch(mismatches, language, `${label}.coordinate`, coordinate, actual.coordinate, ref);
  if (!actual.present) mismatch(mismatches, language, `${label}.present`, true, false, ref);
  if (language === "python") {
    const expectedAsync = label === "asyncPrimary" || label === "asyncRaw";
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
  if (actual.returnType) {
    const expectedKinds = expectedReturnTypeKinds(api, op, language);
    const actualKinds = inspectedTypeKinds(actual.returnType, language);
    if (!kindsCompatible(expectedKinds, actualKinds)) {
      mismatch(mismatches, language, `${label}.return-type`, [...expectedKinds].sort(compareText), actual.returnType, ref);
    }
  }
  const parameterEscapes = actual.parameters.flatMap((parameter) =>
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

function semanticResource(row: { plan: SurfaceOperationPlan }, language: PublicSurfaceLanguage): string {
  return language === "typescript" ? row.plan.semantic.ts.resource : row.plan.semantic.py.resource;
}

function stableParentResource(
  rows: ReadonlyArray<{ op: Operation; plan: SurfaceOperationPlan }>,
  row: { op: Operation; plan: SurfaceOperationPlan },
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
  rows: ReadonlyArray<{ op: Operation; plan: SurfaceOperationPlan; ref: string }>,
  row: { op: Operation; plan: SurfaceOperationPlan; ref: string },
  actual: PublicSurfaceOperation,
): void {
  if (!actual.primary.present) return;
  const resource = semanticResource(row, language);
  const method = language === "typescript" ? row.plan.semantic.ts.method : row.plan.semantic.py.method;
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
  const rows = operationRows(api, plan);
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
      const rawParameters = rawExpectedParameters(row.op, row.plan, "typescript");
      const primaryParameters = typescriptPrimaryExpectedParameters(rawParameters, actual.primary.parameters);
      compareCallable(mismatches, manifest.language, row.ref, "primary", actual.primary, `client.${row.plan.semantic.ts.resource}.${row.plan.semantic.ts.method}`, primaryParameters, api, row.op);
      compareCallable(mismatches, manifest.language, row.ref, "raw", actual.raw, `client.raw.${row.plan.raw.ts}`, rawParameters, api, row.op);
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
      const primaryParameters = pythonPrimaryExpectedParameters(row.op, row.plan);
      const rawParameters = rawExpectedParameters(row.op, row.plan, "python");
      compareCallable(mismatches, manifest.language, row.ref, "primary", actual.primary, `client.${row.plan.semantic.py.resource}.${row.plan.semantic.py.method}`, primaryParameters, api, row.op);
      compareCallable(mismatches, manifest.language, row.ref, "raw", actual.raw, `client.raw.${row.plan.raw.py}`, rawParameters, api, row.op);
      compareCallable(mismatches, manifest.language, row.ref, "asyncPrimary", actual.asyncPrimary, `asyncClient.${row.plan.semantic.py.resource}.${row.plan.semantic.py.method}`, primaryParameters, api, row.op);
      compareCallable(mismatches, manifest.language, row.ref, "asyncRaw", actual.asyncRaw, `asyncClient.raw.${row.plan.raw.py}`, rawParameters, api, row.op);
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
    const invalidDocumentedParameters = manifest.language === "python"
      ? actual.primary.documentation.parameters.filter((name) => !actualParameterNames.has(name))
      : [];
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
