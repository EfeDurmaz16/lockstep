import ts from "typescript";

export interface PublishedField {
  name: string;
  optional: boolean;
  nullable: boolean;
  literals?: string[];
  kind: "string" | "number" | "boolean" | "object" | "array" | "any" | "never";
}

export interface PublishedType {
  name: string;
  fields: PublishedField[];
}

export type TypeWireKind = "extra_field" | "null_forbidden" | "literal_miss" | "missing_required" | "kind_miss";

export interface TypeWireFinding {
  kind: TypeWireKind;
  field: string;
  detail: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeFromNode(node: ts.TypeNode | undefined): Pick<PublishedField, "nullable" | "literals" | "kind"> {
  const empty = { nullable: false, kind: "any" as const };
  if (!node) return empty;
  if (ts.isUnionTypeNode(node)) {
    const parts = node.types.map((item) => typeFromNode(item));
    const literals = parts.flatMap((part) => part.literals ?? []);
    const nullable = parts.some((part) => part.nullable) || node.types.some((item) => item.kind === ts.SyntaxKind.NullKeyword);
    const nonNull = parts.find((part) => part.kind !== "any" || part.literals);
    return {
      nullable,
      literals: literals.length ? literals : undefined,
      kind: nonNull?.kind ?? "any",
    };
  }
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    return { nullable: false, literals: [node.literal.text], kind: "string" };
  }
  // `null` inside a union is a LiteralTypeNode whose literal is the NullKeyword,
  // never a bare NullKeyword type node. Reading only the bare form made every
  // `T | null` field parse as non-nullable, so the null_forbidden check fired on
  // fields the SDK had declared nullable all along.
  if (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword) {
    return { nullable: true, kind: "any" };
  }
  if (node.kind === ts.SyntaxKind.NullKeyword) return { nullable: true, kind: "any" };
  if (node.kind === ts.SyntaxKind.UndefinedKeyword) return { nullable: false, kind: "any" };
  if (node.kind === ts.SyntaxKind.NeverKeyword) return { nullable: false, kind: "never" };
  if (node.kind === ts.SyntaxKind.StringKeyword) return { nullable: false, kind: "string" };
  if (node.kind === ts.SyntaxKind.NumberKeyword) return { nullable: false, kind: "number" };
  if (node.kind === ts.SyntaxKind.BooleanKeyword) return { nullable: false, kind: "boolean" };
  if (ts.isArrayTypeNode(node) || ts.isTypeOperatorNode(node)) return { nullable: false, kind: "array" };
  if (ts.isTypeLiteralNode(node) || ts.isTypeReferenceNode(node)) return { nullable: false, kind: "object" };
  return empty;
}

function fieldsFromMembers(members: ts.NodeArray<ts.TypeElement>): PublishedField[] {
  const fields: PublishedField[] = [];
  for (const member of members) {
    if (!ts.isPropertySignature(member) || !member.name || !ts.isIdentifier(member.name)) continue;
    const parsed = typeFromNode(member.type);
    fields.push({
      name: member.name.text,
      optional: Boolean(member.questionToken),
      nullable: parsed.nullable,
      literals: parsed.literals,
      kind: parsed.kind,
    });
  }
  return fields;
}

export function parsePublishedTypes(text: string, fileName = "types.d.ts"): PublishedType[] {
  if (fileName.endsWith(".pyi") || fileName.endsWith(".py")) return parsePyiTypedDicts(text);
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: PublishedType[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node)) {
      out.push({ name: node.name.text, fields: fieldsFromMembers(node.members) });
    } else if (ts.isTypeAliasDeclaration(node) && node.type && ts.isTypeLiteralNode(node.type)) {
      out.push({ name: node.name.text, fields: fieldsFromMembers(node.type.members) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function parsePyiTypedDicts(text: string): PublishedType[] {
  const out: PublishedType[] = [];
  let current: PublishedType | undefined;
  for (const raw of text.split("\n")) {
    const header = raw.match(/^class\s+(\w+)\s*\(.*TypedDict.*\)\s*:/);
    if (header) {
      current = { name: header[1] ?? "Anon", fields: [] };
      out.push(current);
      continue;
    }
    if (!current) continue;
    if (raw.trim() === "" || raw.startsWith("class ")) {
      if (raw.startsWith("class ")) current = undefined;
      continue;
    }
    const line = raw.match(/^\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/);
    if (!line) continue;
    const name = line[1] ?? "";
    const ann = (line[2] ?? "").trim();
    const literals = [...ann.matchAll(/["']([^"']+)["']/g)].map((match) => match[1] ?? "").filter(Boolean);
    const nullable = /\bNone\b/.test(ann) || /Optional\[/.test(ann);
    const optional = /NotRequired\[/.test(ann) || /\| None/.test(ann);
    const kind = /list\[|List\[/.test(ann) ? "array" : /dict\[|Dict\[|TypedDict|\{/.test(ann) ? "object" : /bool/.test(ann) ? "boolean" : /int|float/.test(ann) ? "number" : "string";
    current.fields.push({
      name,
      optional,
      nullable,
      literals: /Literal\[/.test(ann) && literals.length ? literals : undefined,
      kind,
    });
  }
  return out;
}

export function compareTypeToWire(type: PublishedType, wire: unknown): TypeWireFinding[] {
  const rows = Array.isArray(wire) ? wire : [wire];
  const findings: TypeWireFinding[] = [];
  const seen = new Set<string>();
  const add = (finding: TypeWireFinding) => {
    const key = `${finding.kind}:${finding.field}:${finding.detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const declared = new Map(type.fields.map((field) => [field.name, field]));
    for (const key of Object.keys(row)) {
      if (!declared.has(key)) add({ kind: "extra_field", field: key, detail: `wire has ${key}; ${type.name} does not` });
    }
    for (const field of type.fields) {
      const value = row[field.name];
      if (value === undefined) {
        if (!field.optional) add({ kind: "missing_required", field: field.name, detail: `wire omits required ${type.name}.${field.name}` });
        continue;
      }
      if (value === null && !field.nullable && !field.optional) {
        add({ kind: "null_forbidden", field: field.name, detail: `wire ${field.name} is null; ${type.name} forbids null` });
      }
      if (field.kind === "never") {
        add({ kind: "kind_miss", field: field.name, detail: `wire has ${field.name}; ${type.name} types it as never` });
      } else if (value !== null && field.kind !== "any" && !kindMatches(field.kind, value)) {
        add({ kind: "kind_miss", field: field.name, detail: `wire ${field.name} is ${observedKind(value)}; ${type.name} declares ${field.kind}` });
      }
      if (field.literals?.length && typeof value === "string" && !field.literals.includes(value)) {
        add({ kind: "literal_miss", field: field.name, detail: `wire ${field.name}=${value}; ${type.name} allows ${field.literals.join("|")}` });
      }
    }
  }
  return findings;
}

function observedKind(value: unknown): string {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  return typeof value;
}

function kindMatches(kind: PublishedField["kind"], value: unknown): boolean {
  if (kind === "string") return typeof value === "string";
  if (kind === "number") return typeof value === "number";
  if (kind === "boolean") return typeof value === "boolean";
  if (kind === "array") return Array.isArray(value);
  if (kind === "object") return isRecord(value);
  return true;
}

export function formatTypeWire(type: PublishedType, findings: TypeWireFinding[]): string {
  if (!findings.length) return `${type.name}: types match observed wire\n`;
  return [`${type.name}: ${findings.length} types-only finding(s)`, ...findings.map((item) => `  ${item.kind} ${item.field} ${item.detail}`), ""].join("\n");
}
