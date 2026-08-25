// Canonical rendered-type between the parser Schema and the emitted string.
// Object nodes key fields by wire name, so two params cannot collapse into one identifier.

export type TypeNode =
  | { kind: "raw"; ts: string }
  | { kind: "object"; fields: ObjectField[] };

export interface ObjectField {
  /** Wire name, kept exact; quoted when not a plain identifier. */
  wire: string;
  type: TypeNode;
  required: boolean;
}

/** A property key safe unquoted, else a JSON-quoted string literal. */
export function tsPropertyKey(wire: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(wire) ? wire : JSON.stringify(wire);
}

export function renderTs(node: TypeNode): string {
  if (node.kind === "raw") return node.ts;
  // Dedupe by wire name; last declaration wins.
  const byWire = new Map<string, ObjectField>();
  for (const field of node.fields) byWire.set(field.wire, field);
  const rendered = [...byWire.values()].map(
    (field) => `${tsPropertyKey(field.wire)}${field.required ? "" : "?"}: ${renderTs(field.type)}`,
  );
  return `{ ${rendered.join("; ")} }`;
}
