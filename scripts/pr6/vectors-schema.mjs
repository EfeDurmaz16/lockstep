#!/usr/bin/env node
// Writes runtime/vectors/schema.json from the types in src/vectors/types.ts (design-pr6 1.2, S0.5), so the
// vector authors and the loader read one definition. Uses the TypeScript checker: every property, optional
// flag, literal union and doc comment comes from the types as written. Not shipped.
//
// node scripts/pr6/vectors-schema.mjs           write the file
// node scripts/pr6/vectors-schema.mjs --check   exit 1 when the checked-in file differs
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), "../.."));
const SOURCE = join(root, "src/vectors/types.ts");
const OUT = join(root, "runtime/vectors/schema.json");
const ROOTS = ["Vector", "PureCase"];

const program = ts.createProgram([SOURCE], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  exactOptionalPropertyTypes: false,
  types: [],
  noEmit: true,
});
const checker = program.getTypeChecker();
const source = program.getSourceFile(SOURCE);
if (!source) throw new Error(`cannot read ${SOURCE}`);

const defs = {};
const building = new Set();

function docOf(symbol) {
  if (!symbol) return undefined;
  const text = ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim();
  return text ? text.replace(/\s+/g, " ") : undefined;
}

/** A named interface or alias declared in this repo (not in a lib file): it gets a $defs entry. */
function ownName(type) {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (!symbol) return undefined;
  const name = symbol.getName();
  if (!name || name.startsWith("__")) return undefined;
  const declaration = symbol.getDeclarations()?.[0];
  if (!declaration) return undefined;
  const file = declaration.getSourceFile().fileName;
  if (!realpathSync(file).startsWith(join(root, "src"))) return undefined;
  if (!ts.isInterfaceDeclaration(declaration) && !ts.isTypeAliasDeclaration(declaration)) return undefined;
  if (type.aliasSymbol && type.aliasTypeArguments?.length) return undefined;
  return name;
}

function withDoc(schema, symbol) {
  const description = docOf(symbol);
  return description ? { description, ...schema } : schema;
}

function literalUnion(types) {
  if (types.every((type) => type.isStringLiteral())) return { type: "string", enum: types.map((type) => type.value) };
  if (types.every((type) => type.isNumberLiteral())) return { type: "number", enum: types.map((type) => type.value) };
  return undefined;
}

function convert(type, seen = 0) {
  if (seen > 40) throw new Error("type nesting too deep");
  const flags = type.flags;
  if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return {};
  if (flags & ts.TypeFlags.Boolean) return { type: "boolean" };
  if (flags & ts.TypeFlags.BooleanLiteral) return { const: checker.typeToString(type) === "true" };
  if (flags & ts.TypeFlags.String) return { type: "string" };
  if (flags & ts.TypeFlags.Number) return { type: "number" };
  if (flags & ts.TypeFlags.Null) return { type: "null" };
  if (flags & ts.TypeFlags.StringLiteral) return { const: type.value };
  if (flags & ts.TypeFlags.NumberLiteral) return { const: type.value };
  if (flags & ts.TypeFlags.TemplateLiteral) {
    // OperationKey is `${string} ${string}`: two words around one space.
    return { type: "string", pattern: "^\\S+ \\S.*$" };
  }
  const name = ownName(type);
  if (name) {
    if (!defs[name] && !building.has(name)) {
      building.add(name);
      defs[name] = withDoc(convertBody(type, seen + 1), type.aliasSymbol ?? type.getSymbol());
      building.delete(name);
    }
    return { $ref: `#/$defs/${name}` };
  }
  return convertBody(type, seen + 1);
}

function convertBody(type, seen) {
  if (type.isUnion()) {
    const parts = type.types.filter((part) => !(part.flags & ts.TypeFlags.Undefined));
    // boolean shows up as true | false inside a wider union.
    const booleans = parts.filter((part) => part.flags & ts.TypeFlags.BooleanLiteral);
    const rest = parts.filter((part) => !(part.flags & ts.TypeFlags.BooleanLiteral));
    const items = booleans.length === 2 ? [...rest.map((part) => convert(part, seen)), { type: "boolean" }] : parts.map((part) => convert(part, seen));
    if (booleans.length !== 2) {
      const literal = literalUnion(parts);
      if (literal) return literal;
    }
    return items.length === 1 ? items[0] : { anyOf: items };
  }
  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    const [item] = checker.getTypeArguments(type);
    return { type: "array", items: item ? convert(item, seen) : {} };
  }
  if (type.flags & ts.TypeFlags.Object || type.isIntersection()) {
    const properties = {};
    const required = [];
    for (const property of checker.getPropertiesOfType(type)) {
      const declaration = property.valueDeclaration ?? property.getDeclarations()?.[0];
      const propertyType = checker.getTypeOfSymbol(property);
      if (propertyType.getCallSignatures().length) continue;
      properties[property.getName()] = withDoc(convert(propertyType, seen), property);
      const optional = (property.flags & ts.SymbolFlags.Optional) !== 0 || (declaration && ts.isPropertySignature(declaration) && declaration.questionToken);
      if (!optional) required.push(property.getName());
    }
    const index = checker.getIndexInfosOfType(type).find((info) => info.keyType.flags & ts.TypeFlags.String);
    const schema = { type: "object" };
    if (Object.keys(properties).length) schema.properties = properties;
    if (required.length) schema.required = required;
    schema.additionalProperties = index ? convert(index.type, seen) : !Object.keys(properties).length;
    return schema;
  }
  throw new Error(`no JSON schema for ${checker.typeToString(type)}`);
}

for (const name of ROOTS) {
  const declaration = source.statements.find((statement) => (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && statement.name.text === name);
  if (!declaration) throw new Error(`src/vectors/types.ts has no type ${name}`);
  convert(checker.getTypeAtLocation(declaration.name));
}

const sorted = Object.fromEntries(Object.keys(defs).sort().map((key) => [key, defs[key]]));
const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://lockstep.dev/schemas/vectors/v1.json",
  title: "Lockstep behavior vector file",
  description: "Generated from src/vectors/types.ts by scripts/pr6/vectors-schema.mjs. Do not edit. A file under runtime/vectors/<dir>/ holds one Vector, an array of them, or { vectors: [...] }; runtime/vectors/pure/*.json holds an array of PureCase. src/vectors/load.ts checks the cross-file rules (unique id, id starts with its area, the spec file exists).",
  anyOf: [
    { $ref: "#/$defs/Vector" },
    { type: "array", items: { $ref: "#/$defs/Vector" } },
    { type: "object", required: ["vectors"], properties: { $schema: { type: "string" }, vectors: { type: "array", items: { $ref: "#/$defs/Vector" } } }, additionalProperties: false },
    { type: "array", items: { $ref: "#/$defs/PureCase" } },
  ],
  $defs: sorted,
};
const text = `${JSON.stringify(schema, null, 2)}\n`;

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(OUT, "utf8");
  } catch {
    // missing counts as stale
  }
  if (current !== text) {
    console.error("runtime/vectors/schema.json is stale: run node scripts/pr6/vectors-schema.mjs");
    process.exit(1);
  }
  console.log("runtime/vectors/schema.json is current");
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${OUT} (${Object.keys(sorted).length} definitions)`);
}
