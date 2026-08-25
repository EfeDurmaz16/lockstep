// A canonical rendered-type layer between the input Schema and the emitted
// language string. Building a type as a data structure and rendering it once
// makes whole bug classes unrepresentable: an object node keys its fields by
// wire name, so two parameters can no longer collapse to one identifier and
// emit a duplicate-property interface. Nodes render to the same strings the
// ad-hoc emitters produced, so a call site can move onto TypeNode one at a
// time without changing output for the cases it does not touch.

export type TypeNode =
  // Passthrough for anything not migrated onto a structured node yet. The ts
  // field is a fully rendered TypeScript type; renderTs returns it verbatim.
  | { kind: "raw"; ts: string }
  | { kind: "object"; fields: ObjectField[] };

export interface ObjectField {
  /** The name on the wire, kept exactly. Rendered as a quoted key when it is
   *  not a plain identifier, so a range filter like `DateCreated<` survives as
   *  its own property instead of being sanitized into a collision. */
  wire: string;
  type: TypeNode;
  required: boolean;
}

/** A property key that is safe unquoted, else a JSON-quoted string literal. */
export function tsPropertyKey(wire: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(wire) ? wire : JSON.stringify(wire);
}

export function renderTs(node: TypeNode): string {
  if (node.kind === "raw") return node.ts;
  // Dedupe by wire name: a genuine duplicate collapses to one field, distinct
  // wire names each keep their own property. The last declaration of a repeated
  // wire name wins, matching object-literal semantics.
  const byWire = new Map<string, ObjectField>();
  for (const field of node.fields) byWire.set(field.wire, field);
  const rendered = [...byWire.values()].map(
    (field) => `${tsPropertyKey(field.wire)}${field.required ? "" : "?"}: ${renderTs(field.type)}`,
  );
  return `{ ${rendered.join("; ")} }`;
}
