import type { LanguageId } from "../lang.js";
import ts from "typescript";
import { asVerb } from "../match/route.js";
import { holeFromChain } from "./normalize.js";
import type { Candidate, FileExtraction, MethodDecl, ParamEvidence } from "./types.js";

/** Property names of interfaces and object type aliases, collected across every file of one SDK. */
export type TypeIndex = Map<string, string[]>;

const QUERY_KEYS = new Set(["params", "query", "searchParams", "qs", "queryParams", "queryParameters", "search"]);
const BODY_KEYS = new Set(["body", "data", "json", "form", "payload", "formData"]);
const CONFIG_KEYS = new Set([
  "headers", "method", "timeout", "signal", "responseType", "auth", "baseURL", "baseUrl", "url", "path",
  "credentials", "mode", "cache", "redirect", "agent", "retries", "retry", "idempotencyKey", "validateStatus",
]);

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(ts|mts|cts)$/.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function parse(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
}

function memberNames(members: ts.NodeArray<ts.TypeElement>): string[] {
  const names: string[] = [];
  for (const member of members) {
    if ((ts.isPropertySignature(member) || ts.isMethodSignature(member)) && member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) {
      names.push(member.name.text);
    }
  }
  return names;
}

/** First pass over every TypeScript file: interface and type-literal property names by type name. */
export function collectTypeIndex(files: { file: string; text: string }[]): TypeIndex {
  const index: TypeIndex = new Map();
  const parents = new Map<string, string[]>();
  for (const { file, text } of files) {
    if (!/\.(ts|mts|cts|tsx)$/.test(file)) continue;
    const source = parse(file, text);
    const visit = (node: ts.Node): void => {
      if (ts.isInterfaceDeclaration(node)) {
        index.set(node.name.text, [...(index.get(node.name.text) ?? []), ...memberNames(node.members)]);
        const bases = (node.heritageClauses ?? []).flatMap((clause) => clause.types.map((type) => type.expression.getText(source)));
        if (bases.length) parents.set(node.name.text, bases);
      } else if (ts.isTypeAliasDeclaration(node)) {
        const names: string[] = [];
        const bases: string[] = [];
        const read = (type: ts.TypeNode): void => {
          if (ts.isTypeLiteralNode(type)) names.push(...memberNames(type.members));
          else if (ts.isIntersectionTypeNode(type)) type.types.forEach(read);
          else if (ts.isTypeReferenceNode(type)) {
            const name = type.typeName.getText(source);
            if ((name === "Partial" || name === "Required" || name === "Readonly") && type.typeArguments?.[0]) read(type.typeArguments[0]);
            else bases.push(name);
          } else if (ts.isParenthesizedTypeNode(type)) read(type.type);
        };
        read(node.type);
        if (names.length || bases.length) index.set(node.name.text, names);
        if (bases.length) parents.set(node.name.text, bases);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  // Fold inherited properties in, two levels deep is enough for hand-written SDKs.
  for (let round = 0; round < 2; round += 1) {
    for (const [name, bases] of parents) {
      const own = index.get(name) ?? [];
      for (const base of bases) own.push(...(index.get(base) ?? []));
      index.set(name, [...new Set(own)]);
    }
  }
  return index;
}

interface Params {
  query: string[];
  body: string[];
  payload: string[];
  evidence: ParamEvidence;
  open: boolean;
  encoding?: "form" | "json" | "multipart";
}

function weaker(a: ParamEvidence, b: ParamEvidence): ParamEvidence {
  const order: ParamEvidence[] = ["literal", "type", "helper", "scope", "none"];
  return order[Math.max(order.indexOf(a), order.indexOf(b))]!;
}

export function extractJsFile(file: string, text: string, language: LanguageId, types: TypeIndex = new Map()): FileExtraction {
  let source: ts.SourceFile;
  try {
    source = parse(file, text);
  } catch (error) {
    return { candidates: [], errors: [{ file, line: 1, callee: "", method: "", reason: "parse-error", snippet: String(error).slice(0, 160), language }] };
  }
  const candidates: Candidate[] = [];
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  const enclosingFunction = (node: ts.Node): ts.FunctionLikeDeclaration | undefined => {
    for (let current = node.parent; current; current = current.parent) {
      if (ts.isFunctionLike(current) && "body" in current) return current as ts.FunctionLikeDeclaration;
    }
    return undefined;
  };

  // Resolve an identifier to its initializer inside the nearest enclosing function, so two
  // functions that each declare `url` do not overwrite one another.
  // Two blocks of one function may each declare `url`; the declaration whose block holds the
  // use, and that comes before it, is the one in scope (resend Contacts.list declares it twice).
  const initializerOf = (id: ts.Identifier): ts.Expression | undefined => {
    const scope: ts.Node = enclosingFunction(id) ?? source;
    const use = id.getStart(source);
    let found: ts.Expression | undefined;
    let foundDepth = -1;
    let fallback: ts.Expression | undefined;
    const blockOf = (node: ts.Node): ts.Node => {
      for (let current = node.parent; current; current = current.parent) {
        if (ts.isBlock(current) || ts.isSourceFile(current) || ts.isCaseClause(current) || ts.isDefaultClause(current) || ts.isFunctionLike(current)) return current;
      }
      return source;
    };
    const depthOf = (node: ts.Node): number => {
      let depth = 0;
      for (let current = node.parent; current; current = current.parent) depth += 1;
      return depth;
    };
    const search = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === id.text && node.initializer && node.initializer !== id) {
        fallback ??= node.initializer;
        const block = blockOf(node.parent);
        const inScope = block.getStart(source) <= use && use <= block.getEnd() && node.getStart(source) <= use;
        const depth = depthOf(block);
        if (inScope && depth >= foundDepth) {
          found = node.initializer;
          foundDepth = depth;
        }
      }
      ts.forEachChild(node, search);
    };
    search(scope);
    found ??= fallback;
    // A module-level constant (const BASE = "/v1") is visible from every function.
    if (!found && scope !== source) {
      for (const statement of source.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === id.text && declaration.initializer) found = declaration.initializer;
        }
      }
    }
    return found;
  };

  // Path helpers: function formPath(id) { return `/form/${id}` }, const p = (id) => "/x/" + id, and
  // helpers that take the base path as an argument and may return early, such as
  // buildPaginationUrl(base, options) { ...; return qs ? `${base}?${qs}` : base }.
  interface PathHelper {
    fn: ts.FunctionLikeDeclaration;
    expression: ts.Expression;
  }
  const helpers = new Map<string, PathHelper>();
  const pathLike = (expression: ts.Expression): boolean =>
    ts.isStringLiteralLike(expression) || ts.isTemplateExpression(expression) || ts.isBinaryExpression(expression) || ts.isConditionalExpression(expression);
  const collectHelpers = (node: ts.Node): void => {
    const returned = (fn: ts.FunctionLikeDeclaration): ts.Expression | undefined => {
      if (!fn.body) return undefined;
      if (!ts.isBlock(fn.body)) return fn.body;
      // Every return of this function (not of nested ones); the first that reads as a path wins.
      const returns: ts.Expression[] = [];
      const walk = (inner: ts.Node): void => {
        if (inner !== fn.body && ts.isFunctionLike(inner)) return;
        if (ts.isReturnStatement(inner) && inner.expression) returns.push(inner.expression);
        ts.forEachChild(inner, walk);
      };
      walk(fn.body);
      return returns.find(pathLike);
    };
    let name: string | undefined;
    let fn: ts.FunctionLikeDeclaration | undefined;
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) {
      name = node.name.getText(source);
      fn = node;
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      name = node.name.text;
      fn = node.initializer;
    } else if (ts.isPropertyAssignment(node) && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      name = node.name.getText(source);
      fn = node.initializer;
    }
    if (name && fn) {
      const expression = returned(fn);
      if (expression && pathLike(expression)) helpers.set(name, { fn, expression });
    }
    ts.forEachChild(node, collectHelpers);
  };
  collectHelpers(source);

  const helperOf = (node: ts.Expression): PathHelper | undefined => {
    if (!ts.isCallExpression(node)) return undefined;
    const callee = ts.isIdentifier(node.expression) ? node.expression.text : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : undefined;
    return callee ? helpers.get(callee) : undefined;
  };

  /**
   * Inside a helper body, the helper's own parameters stand for the arguments of the call
   * being read: buildPaginationUrl("/api-keys", options) reads `base` as "/api-keys".
   */
  type HelperEnv = Map<string, { argument: ts.Expression; outer: HelperEnv | undefined }>;
  const envFor = (helper: PathHelper, call: ts.CallExpression, outer: HelperEnv | undefined): HelperEnv => {
    const env: HelperEnv = new Map();
    helper.fn.parameters.forEach((parameter, index) => {
      const argument = call.arguments[index];
      if (argument && ts.isIdentifier(parameter.name)) env.set(parameter.name.text, { argument, outer });
    });
    return env;
  };

  const parameterOf = (id: ts.Identifier): ts.ParameterDeclaration | undefined => {
    const fn = enclosingFunction(id);
    return fn?.parameters.find((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === id.text);
  };

  const holeName = (expression: ts.Expression): string => {
    let current: ts.Expression = expression;
    while (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current) || ts.isAsExpression(current)) current = current.expression;
    if (ts.isCallExpression(current)) {
      const first = current.arguments[0];
      if (first) return holeName(first);
      if (ts.isPropertyAccessExpression(current.expression)) return holeName(current.expression.expression);
      return current.expression.getText(source).replace(/[^A-Za-z0-9_]/g, "") || "param";
    }
    if (ts.isElementAccessExpression(current) && ts.isStringLiteralLike(current.argumentExpression)) return current.argumentExpression.text;
    const chain = current.getText(source).split(/\?\.|\.|\[|\]/).map((part) => part.replace(/[^A-Za-z0-9_]/g, "")).filter(Boolean);
    return holeFromChain(chain);
  };

  const isNothing = (node: ts.Expression): boolean =>
    ts.isVoidExpression(node) || node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === "undefined");

  const pathOf = (node: ts.Expression, depth = 0, env?: HelperEnv): string | undefined => {
    if (depth > 10) return undefined;
    if (ts.isIdentifier(node)) {
      const bound = env?.get(node.text);
      if (bound) return pathOf(bound.argument, depth + 1, bound.outer);
      const init = initializerOf(node);
      return init ? pathOf(init, depth + 1) : undefined;
    }
    // Inside a larger template a conditional is a value, not a route choice: read it only when both
    // branches agree. A branch that only appends a query string agrees with the bare one:
    // `qs ? `${base}?${qs}` : base` in resend's buildPaginationUrl is one route.
    // A branch that yields nothing (`id ? `/inboxes/${id}` : void 0` in buildInboxPath) is the
    // helper's failure signal, not a second route.
    if (ts.isConditionalExpression(node)) {
      if (isNothing(node.whenFalse)) return pathOf(node.whenTrue, depth + 1, env);
      if (isNothing(node.whenTrue)) return pathOf(node.whenFalse, depth + 1, env);
      const yes = pathOf(node.whenTrue, depth + 1, env)?.split("?")[0];
      const no = pathOf(node.whenFalse, depth + 1, env)?.split("?")[0];
      return yes !== undefined && yes === no ? yes : undefined;
    }
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return pathOf(node.expression, depth + 1, env);
    if (ts.isAwaitExpression(node)) return pathOf(node.expression, depth + 1, env);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    // Stainless SDKs (openai, anthropic) build every path with a tag: path`/files/${fileID}`, or
    // (0, path_1.path)`...` in CommonJS builds. The tag only encodes the holes; the template is the path.
    if (ts.isTaggedTemplateExpression(node)) return pathOf(node.template, depth + 1, env);
    if (ts.isTemplateExpression(node)) {
      let out = node.head.text;
      for (const span of node.templateSpans) {
        // A helper call or a string constant inside the template is part of the path, not a parameter.
        const inner = helperOf(span.expression) || ts.isIdentifier(span.expression) ? pathOf(span.expression, depth + 1, env) : undefined;
        out += (inner !== undefined && /^\/|^https?:/.test(inner) ? inner : `{${holeName(span.expression)}}`) + span.literal.text;
      }
      return out;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = pathOf(node.left, depth + 1, env) ?? `{${holeName(node.left)}}`;
      const right = pathOf(node.right, depth + 1, env) ?? `{${holeName(node.right)}}`;
      // Two unknown halves are not a path.
      if (!/[A-Za-z0-9/]/.test((left + right).replace(/\{[^}]*\}/g, ""))) return undefined;
      return left + right;
    }
    const helper = helperOf(node);
    if (helper && ts.isCallExpression(node)) return pathOf(helper.expression, depth + 1, envFor(helper, node, env));
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text;
      // "/a/b".concat(id) and ["/a", id].join("/") show up in older bundles.
      if (name === "concat") {
        const head = pathOf(node.expression.expression, depth + 1, env);
        if (head === undefined) return undefined;
        return head + node.arguments.map((argument) => pathOf(argument, depth + 1, env) ?? `{${holeName(argument)}}`).join("");
      }
      if (name === "join" && ts.isArrayLiteralExpression(node.expression.expression) && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === "/") {
        return node.expression.expression.elements.map((element) => pathOf(element, depth + 1, env) ?? `{${holeName(element)}}`).join("/");
      }
    }
    return undefined;
  };

  /**
   * Every path a conditional can produce, one per branch: `kind === "a" ? "/alpha" : "/beta"` is
   * two routes, not the last one. undefined when any branch cannot be read, so the call is reported
   * as unparsed instead of half-read.
   */
  const pathsOf = (node: ts.Expression, depth = 0): string[] | undefined => {
    let current = node;
    while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isAwaitExpression(current)) current = current.expression;
    if (depth < 4 && ts.isIdentifier(current)) {
      const init = initializerOf(current);
      if (init) return pathsOf(init, depth + 1);
    }
    if (depth < 4 && ts.isConditionalExpression(current)) {
      const yes = pathsOf(current.whenTrue, depth + 1);
      const no = pathsOf(current.whenFalse, depth + 1);
      return yes && no ? [...new Set([...yes, ...no])] : undefined;
    }
    const single = pathOf(current, depth);
    return single === undefined ? undefined : [single];
  };

  const enclosingName = (node: ts.Node): string => {
    for (let current = node.parent; current; current = current.parent) {
      if ((ts.isMethodDeclaration(current) || ts.isFunctionDeclaration(current) || ts.isGetAccessorDeclaration(current)) && current.name) {
        const owner = current.parent;
        let cls: string | undefined;
        if (ts.isClassDeclaration(owner) || ts.isClassExpression(owner)) {
          cls = owner.name?.text ?? (owner.parent && ts.isVariableDeclaration(owner.parent) ? owner.parent.name.getText(source) : undefined);
        }
        const name = current.name.getText(source);
        return cls ? `${cls}.${name}` : name;
      }
      if (ts.isConstructorDeclaration(current)) {
        const owner = current.parent;
        return `${ts.isClassLike(owner) && owner.name ? owner.name.text : "class"}.constructor`;
      }
      if (ts.isFunctionExpression(current) || ts.isArrowFunction(current)) {
        const holder = current.parent;
        if (ts.isPropertyAssignment(holder) || ts.isPropertyDeclaration(holder)) {
          const owner = holder.parent?.parent;
          const cls = owner && ts.isClassLike(holder.parent) && holder.parent.name ? holder.parent.name.text : undefined;
          return cls ? `${cls}.${holder.name.getText(source)}` : holder.name.getText(source);
        }
        if (ts.isVariableDeclaration(holder)) return holder.name.getText(source);
        if (ts.isBinaryExpression(holder) && holder.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          return holder.left.getText(source).replace(/^(module\.)?exports\./, "").replace(/\.prototype\./, ".");
        }
      }
    }
    return "<module>";
  };

  const readObject = (object: ts.ObjectLiteralExpression, params: Params, bucket: "query" | "body" | "payload"): void => {
    for (const property of object.properties) {
      if (ts.isSpreadAssignment(property)) {
        const inner = ts.isIdentifier(property.expression) ? readNamed(property.expression, params, bucket) : false;
        if (!inner) params.open = true;
        continue;
      }
      if (!property.name) continue;
      const name = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : undefined;
      if (name) params[bucket].push(name);
      else params.open = true;
    }
  };

  /** Read names from an identifier: a local object literal, or the declared type of a parameter. */
  const readNamed = (id: ts.Identifier, params: Params, bucket: "query" | "body" | "payload"): boolean => {
    const init = initializerOf(id);
    if (init && ts.isObjectLiteralExpression(init)) {
      readObject(init, params, bucket);
      return true;
    }
    const parameter = parameterOf(id);
    const type = parameter?.type;
    if (type) {
      const names: string[] = [];
      const read = (node: ts.TypeNode): void => {
        if (ts.isTypeLiteralNode(node)) names.push(...memberNames(node.members));
        else if (ts.isTypeReferenceNode(node)) {
          const name = node.typeName.getText(source);
          if ((name === "Partial" || name === "Required" || name === "Readonly") && node.typeArguments?.[0]) read(node.typeArguments[0]);
          else names.push(...(types.get(name) ?? []));
        } else if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node)) node.types.forEach(read);
      };
      read(type);
      if (names.length) {
        params[bucket].push(...names);
        params.evidence = weaker(params.evidence, "type");
        return true;
      }
    }
    return false;
  };

  const readArgument = (argument: ts.Expression, params: Params): void => {
    let node = argument;
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) node = node.expression;
    if (ts.isIdentifier(node)) {
      if (node.text === "undefined") return;
      const init = initializerOf(node);
      if (init && ts.isObjectLiteralExpression(init)) {
        readArgument(init, params);
        return;
      }
      if (!readNamed(node, params, "payload")) params.open = true;
      return;
    }
    if (!ts.isObjectLiteralExpression(node)) {
      if (node.kind !== ts.SyntaxKind.NullKeyword && !ts.isStringLiteralLike(node)) params.open = true;
      return;
    }
    const keys = node.properties.map((property) => (property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : ""));
    const isConfig = keys.some((key) => QUERY_KEYS.has(key) || BODY_KEYS.has(key) || CONFIG_KEYS.has(key));
    if (!isConfig) {
      readObject(node, params, "payload");
      return;
    }
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
      const key = property.name.getText(source).replace(/['"]/g, "");
      const bucket = QUERY_KEYS.has(key) ? "query" : BODY_KEYS.has(key) ? "body" : undefined;
      if (key === "headers" && /x-www-form-urlencoded/i.test(property.getText(source))) params.encoding = "form";
      if (key === "headers" && /multipart\/form-data/i.test(property.getText(source))) params.encoding = "multipart";
      if (!bucket) continue;
      if (key === "form" || key === "formData") params.encoding = params.encoding ?? "form";
      let value: ts.Expression | undefined = ts.isPropertyAssignment(property) ? property.initializer : property.name;
      // body: JSON.stringify({...}) is the common fetch form.
      if (value && ts.isCallExpression(value) && /JSON\.stringify$/.test(value.expression.getText(source)) && value.arguments[0]) value = value.arguments[0];
      if (value && ts.isObjectLiteralExpression(value)) readObject(value, params, bucket);
      else if (value && ts.isIdentifier(value)) {
        const init = initializerOf(value);
        if (init && ts.isObjectLiteralExpression(init)) readObject(init, params, bucket);
        else if (!readNamed(value, params, bucket)) params.open = true;
      } else params.open = true;
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const args = node.arguments ?? ts.factory.createNodeArray<ts.Expression>();
      const expression = node.expression;
      let callee = "";
      let receiver: string | undefined;
      if (ts.isPropertyAccessExpression(expression)) {
        callee = expression.name.text;
        const chain = expression.expression.getText(source).split(/\?\.|\./).map((part) => part.replace(/\(.*$/s, "").replace(/[^A-Za-z0-9_$]/g, "")).filter(Boolean);
        receiver = chain[chain.length - 1];
      } else if (ts.isIdentifier(expression)) callee = expression.text;
      // buildPaginationUrl("/api-keys", options) builds a path for the transport call that uses it;
      // it is not a request of its own. A transport whose return merely looks path-like
      // (`r.status === 204 ? undefined : r.json()`) still reads as a call.
      const buildsPath = ts.isCallExpression(node) && helperOf(node) !== undefined && pathOf(node) !== undefined;
      if (callee && args.length > 0 && !buildsPath) {
        let verbLiteral: string | undefined;
        let verbLoose = false;
        for (const argument of args) {
          if (ts.isStringLiteralLike(argument) && asVerb(argument.text)) {
            verbLiteral = argument.text;
            verbLoose = argument.text !== argument.text.toUpperCase();
          }
          if (ts.isObjectLiteralExpression(argument)) {
            for (const property of argument.properties) {
              if (ts.isPropertyAssignment(property) && property.name.getText(source).replace(/['"]/g, "") === "method" && ts.isStringLiteralLike(property.initializer) && asVerb(property.initializer.text)) {
                verbLiteral = property.initializer.text;
                verbLoose = false;
              }
            }
          }
        }
        // fetch(url) and fetch(url, { headers }) send GET: the Fetch standard's default method, not a
        // guess. Only when the init is absent or a literal with no method and no spread.
        if (!verbLiteral && callee === "fetch" && ts.isCallExpression(node) && (receiver === undefined || /^(globalThis|window|self|this)$/.test(receiver))) {
          const initArg = args[1];
          if (initArg === undefined || (ts.isObjectLiteralExpression(initArg) && initArg.properties.every((property) => !ts.isSpreadAssignment(property) && property.name?.getText(source).replace(/['"]/g, "") !== "method"))) {
            verbLiteral = "GET";
          }
        }
        // The path is the first argument that reduces to a template. An object argument with a
        // url: or path: property (axios({ url, method })) is read the same way.
        let pathArgument: ts.Expression | undefined;
        let rawPath: string | undefined;
        let altPaths: string[] = [];
        for (const argument of args) {
          if (ts.isStringLiteralLike(argument) && asVerb(argument.text) && argument.text === verbLiteral) continue;
          let target: ts.Expression = argument;
          if (ts.isObjectLiteralExpression(argument)) {
            const urlProperty = argument.properties.find((property): property is ts.PropertyAssignment => ts.isPropertyAssignment(property) && /^(url|path|endpoint)$/.test(property.name.getText(source)));
            if (!urlProperty) continue;
            target = urlProperty.initializer;
          }
          const resolved = pathsOf(target);
          if (resolved !== undefined) {
            [rawPath, ...altPaths] = resolved;
            pathArgument = argument;
            break;
          }
        }
        const first = args[0]!;
        const firstIsParam = rawPath === undefined && ts.isIdentifier(first) && parameterOf(first) !== undefined && initializerOf(first) === undefined;
        const params: Params = { query: [], body: [], payload: [], evidence: "literal", open: false };
        if (/form/i.test(callee)) params.encoding = "form";
        if (rawPath !== undefined) {
          for (const argument of args) {
            if (argument === pathArgument && !ts.isObjectLiteralExpression(argument)) continue;
            if (ts.isStringLiteralLike(argument)) continue;
            readArgument(argument, params);
          }
        }
        const first0 = verbLiteral && ts.isStringLiteralLike(first) && first.text === verbLiteral ? args[1] ?? first : first;
        const handlerArg = args.slice(1).some((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
        candidates.push({
          file,
          line: lineOf(node),
          language,
          callee,
          ...(receiver ? { receiver } : {}),
          method: enclosingName(node),
          ...(verbLiteral ? { verbLiteral } : {}),
          ...(verbLoose ? { verbLoose: true } : {}),
          ...(verbLiteral && args.every((argument) => ts.isStringLiteralLike(argument) && asVerb(argument.text)) ? { verbOnly: true } : {}),
          ...(rawPath !== undefined ? { rawPath } : {}),
          ...(altPaths.length ? { altPaths } : {}),
          ...(firstIsParam ? { pathFromParam: true } : {}),
          pathArgText: first0.getText(source),
          query: params.query,
          body: params.body,
          payload: params.payload,
          paramsEvidence: params.evidence,
          paramsOpen: params.open,
          ...(params.encoding ? { encoding: params.encoding } : {}),
          ...(handlerArg ? { handlerArg: true } : {}),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { candidates, errors: [], methods: publicMethods(source, file, language, enclosingName, lineOf) };
}

/** Methods a user of the SDK can call: public class methods, exported functions, prototype methods. */
function publicMethods(
  source: ts.SourceFile,
  file: string,
  language: LanguageId,
  nameOf: (node: ts.Node) => string,
  lineOf: (node: ts.Node) => number,
): MethodDecl[] {
  const out: MethodDecl[] = [];
  const describe = (body: ts.Node, at: ts.Node): void => {
    const selfCalls = new Set<string>();
    let hasCall = false;
    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node)) {
        hasCall = true;
        const callee = ts.isTaggedTemplateExpression(node) ? node.tag : node.expression;
        if (ts.isIdentifier(callee)) selfCalls.add(callee.text);
        else if (ts.isPropertyAccessExpression(callee) && (callee.expression.kind === ts.SyntaxKind.ThisKeyword || ts.isIdentifier(callee.expression))) selfCalls.add(callee.name.text);
      }
      ts.forEachChild(node, walk);
    };
    walk(body);
    out.push({ file, line: lineOf(at), method: nameOf(body), selfCalls: [...selfCalls], hasCall, language });
  };
  const hidden = (node: ts.Node): boolean =>
    (ts.canHaveModifiers(node) ? ts.getModifiers(node) ?? [] : []).some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword);
  const visit = (node: ts.Node): void => {
    if (ts.isMethodDeclaration(node) && node.body && ts.isClassLike(node.parent)) {
      const name = node.name.getText(source);
      if (!ts.isPrivateIdentifier(node.name) && !name.startsWith("_") && !hidden(node)) describe(node.body, node);
    } else if (ts.isPropertyDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) && ts.isClassLike(node.parent)) {
      const name = node.name.getText(source);
      if (!ts.isPrivateIdentifier(node.name) && !name.startsWith("_") && !hidden(node)) describe(node.initializer.body, node);
    } else if (ts.isFunctionDeclaration(node) && node.body && node.name && node.parent === source) {
      const exported = (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
      if (exported && !node.name.text.startsWith("_")) describe(node.body, node);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isFunctionExpression(node.right) || ts.isArrowFunction(node.right)) &&
      /^(?:[A-Za-z_$][\w$]*\.prototype\.|(?:module\.)?exports\.)[A-Za-z$][\w$]*$/.test(node.left.getText(source))
    ) {
      describe(node.right.body, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}
