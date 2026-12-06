/**
 * CLI and MCP snapshots from the ClientModel (design-pr8 2.4, 3.5; cut X1 in section 9). These two surfaces are
 * data the model already holds, so they are built from it and never read back from emitted code (basis "model").
 *
 * CLI. One command per operation the CLI exposes ("widgets list": cli.group, cli.command; sentences print the bin). One flag per
 * field in cli.flags ("--region", the field's cli spelling) and one positional per field in cli.subject, keyed by
 * position ("<1>") because a positional is passed by place, not by name. Type from the graph; enum choices are a
 * literal TypeRef; required from the field. Env names and exit codes only when surface-contract.json carries
 * PR 7's CLI section (design-pr8 8); until then the snapshot says so in its notes.
 *
 * MCP. One tool per operation the MCP server exposes (its `names.mcp` spelling, the name a client calls). One
 * tool-property per field: params by their mcp spelling, request body fields under "body." (the classic tool
 * takes the body as one `body` property). Type and required from the graph.
 */
import type { SurfaceContractV2 } from "../../client/manifest.js";
import type { ClientModel, OperationContract, WireField } from "../../client/model.js";
import type { GraphIndex, Scalar, TypeDecl, Use } from "../../graph/types.js";
import type { PackageRef, SurfaceSnapshot, SurfaceSymbol, TypeRef } from "../model.js";
import { snapshotOf, symbolId } from "./snapshot.js";

export function cliSnapshot(model: ClientModel, index: GraphIndex, contract?: SurfaceContractV2): SurfaceSnapshot {
  const bin = model.identity.bins.cli;
  const pkg: PackageRef = { key: `cli:${bin}`, target: "cli", name: bin, version: model.identity.version };
  const symbols: SurfaceSymbol[] = [];
  const notes: string[] = [];
  let omitted = 0;
  for (const op of model.operations.values()) {
    if (!op.names.cli) {
      omitted += 1;
      continue;
    }
    const words = [...op.cli.group, op.cli.command];
    const owner = words.join(" ");
    const command = symbolId("cli", { owner });
    symbols.push({
      id: command,
      // The command as the kit's surface manifest names it (cli.argv). Sentences print it after the bin.
      name: owner,
      kind: "command",
      variance: "in",
      origin: [{ operation: op.key }],
      ...(op.deprecation ? { deprecated: true } : {}),
    });
    const fields = new Map(op.fields.map((field) => [field.id, field]));
    op.cli.subject.forEach((fieldId, position) => {
      const field = fields.get(fieldId);
      const spelled = field?.symbols.cli?.name;
      if (!field || !spelled) return;
      symbols.push({
        id: symbolId("cli", { owner, param: `<${position + 1}>` }),
        name: `<${spelled}>`,
        kind: "positional",
        parent: command,
        type: typeOf(field.type, index),
        param: { kind: "argument", required: field.required, position, ...(field.default !== undefined ? { hasDefault: true } : {}) },
        variance: "in",
        origin: [{ operation: op.key, field: field.id }],
        ...(field.deprecated !== undefined ? { deprecated: true } : {}),
      });
    });
    for (const fieldId of op.cli.flags) {
      const field = fields.get(fieldId);
      const spelled = field?.symbols.cli?.name;
      if (!field || !spelled) continue;
      const flag = `--${spelled}`;
      symbols.push({
        id: symbolId("cli", { owner, param: flag }),
        name: flag,
        kind: "flag",
        parent: command,
        type: typeOf(field.type, index),
        param: { kind: "flag", required: field.required && bodyRequired(op, field), ...(field.default !== undefined ? { hasDefault: true } : {}) },
        variance: "in",
        origin: [{ operation: op.key, field: field.id }],
        ...(field.deprecated !== undefined ? { deprecated: true } : {}),
      });
    }
  }
  if (omitted > 0) notes.push(`${omitted} operation(s) have no CLI command (the ledger omits them)`);
  symbols.push(...contractSymbols(contract, notes));
  return snapshotOf(pkg, "model", unique(symbols, notes), notes);
}

export function mcpSnapshot(model: ClientModel, index: GraphIndex, _contract?: SurfaceContractV2): SurfaceSnapshot {
  const bin = model.identity.bins.mcp;
  const pkg: PackageRef = { key: `mcp:${bin}`, target: "mcp", name: bin, version: model.identity.version };
  const symbols: SurfaceSymbol[] = [];
  const notes: string[] = [`MCP mode ${model.style.mcpMode}: one tool per operation, as the classic tool list names them`];
  let omitted = 0;
  for (const op of model.operations.values()) {
    const tool = op.names.mcp?.name;
    if (!tool) {
      omitted += 1;
      continue;
    }
    const toolId = symbolId("mcp", { owner: tool });
    symbols.push({
      id: toolId,
      name: tool,
      kind: "tool",
      variance: "in",
      origin: [{ operation: op.key }],
      ...(op.deprecation ? { deprecated: true } : {}),
    });
    for (const field of op.fields) {
      const property = propertyName(field);
      symbols.push({
        id: symbolId("mcp", { owner: tool, param: property }),
        name: property,
        kind: "tool-property",
        parent: toolId,
        type: typeOf(field.type, index),
        param: { kind: "tool-property", required: field.required && bodyRequired(op, field), ...(field.default !== undefined ? { hasDefault: true } : {}) },
        variance: "in",
        origin: [{ operation: op.key, field: field.id }],
        ...(field.deprecated !== undefined ? { deprecated: true } : {}),
      });
    }
  }
  if (omitted > 0) notes.push(`${omitted} operation(s) have no MCP tool (the ledger omits them)`);
  return snapshotOf(pkg, "model", unique(symbols, notes), notes);
}

/** Keeps the first symbol of an id the model spells twice (a query and a path param of one name) and notes the rest. */
function unique(symbols: readonly SurfaceSymbol[], notes: string[]): SurfaceSymbol[] {
  const seen = new Set<string>();
  const out: SurfaceSymbol[] = [];
  for (const symbol of symbols) {
    if (seen.has(symbol.id)) {
      notes.push(`${symbol.id} is spelled by two fields; the second is left out`);
      continue;
    }
    seen.add(symbol.id);
    out.push(symbol);
  }
  return out;
}

/** A body field is required of the caller only when the body itself is. */
function bodyRequired(op: OperationContract, field: WireField): boolean {
  return field.in !== "body" || op.body === undefined || op.body.required;
}

function propertyName(field: WireField): string {
  const spelled = field.symbols.mcp?.name;
  if (spelled) return spelled;
  if (field.in === "body") return field.id === "body" ? "body" : `body.${field.wire}`;
  return field.wire;
}

/**
 * Env and exit-code symbols from PR 7's CLI section. The section's row shape is PR 7's (unknown here): a row is read
 * when it is a string or carries a string `name` (env) or a number `code` (exit codes); any other row is noted.
 */
function contractSymbols(contract: SurfaceContractV2 | undefined, notes: string[]): SurfaceSymbol[] {
  const section = contract?.cli;
  if (!section || (section.env.length === 0 && section.exitCodes.length === 0)) {
    notes.push("env names and exit codes are not in this snapshot: the surface contract carries no PR 7 CLI section");
    return [];
  }
  const out: SurfaceSymbol[] = [];
  let unread = 0;
  for (const row of section.env as unknown[]) {
    const name = typeof row === "string" ? row : nameOf(row);
    if (name === undefined) unread += 1;
    else out.push({ id: symbolId("cli", { owner: "env", member: name }), name, kind: "env", variance: "in", origin: [] });
  }
  for (const row of section.exitCodes as unknown[]) {
    const code = typeof row === "number" ? row : codeOf(row);
    if (code === undefined) unread += 1;
    else out.push({ id: symbolId("cli", { owner: "exit", literal: code }), name: `exit code ${code}`, kind: "exit-code", variance: "out", origin: [] });
  }
  if (unread > 0) notes.push(`${unread} row(s) of the PR 7 CLI section have a shape this reader does not know`);
  return out;
}

function nameOf(row: unknown): string | undefined {
  const name = row && typeof row === "object" ? (row as { name?: unknown }).name : undefined;
  return typeof name === "string" && name.length > 0 ? name : undefined;
}

function codeOf(row: unknown): number | undefined {
  const code = row && typeof row === "object" ? (row as { code?: unknown }).code : undefined;
  return typeof code === "number" && Number.isInteger(code) ? code : undefined;
}

/* ------------------------------------------------------------------------
 * Graph use to surface TypeRef. Objects stay named by their TypeId (a field change inside them is its own
 * wire change; the model surfaces take an object as one JSON value). Aliases are followed by the index.
 * --------------------------------------------------------------------- */

export function typeOf(use: Use, index: GraphIndex): TypeRef {
  const resolved = index.resolve(use);
  let type: TypeRef;
  if (resolved.decl) type = declType(resolved.decl, index);
  else if (resolved.scalar) type = scalarType(resolved.scalar);
  else type = { t: "prim", name: "unknown" };
  return resolved.nullable && type.t !== "nullable" ? { t: "nullable", of: type } : type;
}

function declType(decl: TypeDecl, index: GraphIndex): TypeRef {
  const shape = decl.shape;
  switch (shape.kind) {
    case "enum":
      return { t: "literal", values: [...shape.values], open: shape.open };
    case "array":
      return { t: "array", of: typeOf(shape.items, index) };
    case "map":
      return { t: "map", of: typeOf(shape.values, index) };
    case "tuple":
      return { t: "tuple", of: shape.prefix.map((item) => typeOf(item, index)) };
    case "union":
      return { t: "union", of: shape.variants.map((variant) => typeOf(variant, index)), open: false };
    case "scalar":
      return scalarType(shape.scalar);
    case "alias":
      return typeOf(shape.target, index);
    case "object":
      return { t: "named", ref: decl.id };
  }
}

function scalarType(scalar: Scalar): TypeRef {
  switch (scalar.kind) {
    case "string":
      return { t: "prim", name: "string" };
    case "integer":
      return { t: "prim", name: "integer" };
    case "number":
      return { t: "prim", name: "number" };
    case "boolean":
      return { t: "prim", name: "boolean" };
    case "literal":
      return { t: "literal", values: [scalar.value], open: false };
    case "binary":
      return { t: "prim", name: "bytes" };
    case "null":
      return { t: "prim", name: "null" };
    case "unknown":
      return { t: "prim", name: "unknown" };
  }
}
