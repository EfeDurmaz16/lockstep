import type { ApiIR, Operation, Schema } from "./ir.js";

/** The compact structural form a kit ships: no prose, refs by name. */
type KitSchemaJson = Record<string, unknown>;

export function qualifiesForValidation(op: Operation): boolean {
  return !op.stream && !op.graphql && !op.successMediaType && op.success.kind !== "any";
}

/** Strip a schema to what the runtime walker needs. A named object becomes a
 *  ref and its definition lands in the shared table once, which is also what
 *  keeps a self-referential schema finite. */
function strip(schema: Schema, ir: ApiIR, named: Map<string, KitSchemaJson>, depth: number): KitSchemaJson {
  if (depth > 30) return { kind: "any" };
  switch (schema.kind) {
    case "object": {
      if (schema.name && ir.schemas[schema.name]) {
        if (!named.has(schema.name)) {
          named.set(schema.name, { kind: "any" });
          // The table holds the canonical component, never a site view: a
          // nullable use one op earlier must not poison every other site, and
          // a strict first use must not erase a later site's nullability.
          const canonical = ir.schemas[schema.name] as Schema;
          named.set(
            schema.name,
            canonical.kind === "object" ? stripBody(canonical, ir, named, depth) : strip(canonical, ir, named, depth + 1),
          );
        }
        return schema.nullable ? { kind: "ref", name: schema.name, nullable: true } : { kind: "ref", name: schema.name };
      }
      return stripBody(schema, ir, named, depth);
    }
    case "array":
      return { kind: "array", nullable: schema.nullable, items: strip(schema.items, ir, named, depth + 1) };
    case "union":
      return { kind: "union", nullable: schema.nullable, variants: schema.variants.map((variant) => strip(variant, ir, named, depth + 1)) };
    case "string":
      return { kind: "string", nullable: schema.nullable, ...(schema.enum ? { enum: schema.enum } : {}) };
    case "number":
    case "integer":
    case "boolean":
      return { kind: schema.kind, nullable: schema.nullable };
    case "ref": {
      const resolved = ir.schemas[schema.name] ? strip({ ...(ir.schemas[schema.name] as Schema) }, ir, named, depth + 1) : { kind: "any" };
      return schema.nullable ? { ...resolved, nullable: true } : resolved;
    }
    default:
      return { kind: "any" };
  }
}

function stripBody(schema: Extract<Schema, { kind: "object" }>, ir: ApiIR, named: Map<string, KitSchemaJson>, depth: number): KitSchemaJson {
  const properties: Record<string, KitSchemaJson> = {};
  for (const [key, field] of Object.entries(schema.properties)) properties[key] = strip(field, ir, named, depth + 1);
  return { kind: "object", nullable: schema.nullable, properties, required: schema.required };
}

export interface KitValidationTables {
  responses: Record<string, KitSchemaJson>;
  named: Record<string, KitSchemaJson>;
}

export function kitValidationTables(api: ApiIR): KitValidationTables | undefined {
  const named = new Map<string, KitSchemaJson>();
  const responses: Record<string, KitSchemaJson> = {};
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      if (!qualifiesForValidation(op)) continue;
      responses[op.id] = strip(op.success, api, named, 0);
    }
  }
  if (!Object.keys(responses).length) return undefined;
  return { responses, named: Object.fromEntries(named) };
}

export function tsValidationSource(tables: KitValidationTables): string {
  return `export class ValidationError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(message);
    this.name = "ValidationError";
    this.path = path;
  }
}

type KitSchema = { kind: string; name?: string; enum?: string[]; items?: KitSchema; properties?: Record<string, KitSchema>; required?: string[]; variants?: KitSchema[]; nullable?: boolean };

const KIT_SCHEMAS: Record<string, KitSchema> = ${JSON.stringify(tables.named)};

const RESPONSE_SCHEMAS: Record<string, KitSchema> = ${JSON.stringify(tables.responses)};

/** Opt-in response validation: the server's claim is checked against the spec's
 *  success schema. Unknown keys pass (the spec names what must hold, not all
 *  that may appear); a missing required field or a retyped value throws. */
function checkValue(schema: KitSchema, value: unknown, path: string): void {
  if (schema.nullable && value === null) return;
  switch (schema.kind) {
    case "ref": {
      const target = schema.name ? KIT_SCHEMAS[schema.name] : undefined;
      if (target) checkValue(target, value, path);
      return;
    }
    case "string":
      if (typeof value !== "string") throw new ValidationError(path, \`\${path}: expected string\`);
      if (schema.enum && !schema.enum.includes(value)) throw new ValidationError(path, \`\${path}: expected one of \${schema.enum.join(", ")}\`);
      return;
    case "number":
      if (typeof value !== "number") throw new ValidationError(path, \`\${path}: expected number\`);
      return;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) throw new ValidationError(path, \`\${path}: expected integer\`);
      return;
    case "boolean":
      if (typeof value !== "boolean") throw new ValidationError(path, \`\${path}: expected boolean\`);
      return;
    case "array": {
      if (!Array.isArray(value)) throw new ValidationError(path, \`\${path}: expected array\`);
      const items = schema.items;
      if (items) value.forEach((item, index) => checkValue(items, item, \`\${path}[\${index}]\`));
      return;
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ValidationError(path, \`\${path}: expected object\`);
      const record = value as Record<string, unknown>;
      for (const key of schema.required ?? []) {
        if (!(key in record)) throw new ValidationError(\`\${path}.\${key}\`, \`\${path}.\${key}: missing required field\`);
      }
      for (const [key, field] of Object.entries(schema.properties ?? {})) {
        if (key in record) checkValue(field, record[key], \`\${path}.\${key}\`);
      }
      return;
    }
    case "union": {
      for (const variant of schema.variants ?? []) {
        try {
          checkValue(variant, value, path);
          return;
        } catch (error) {
          if (!(error instanceof ValidationError)) throw error;
          continue;
        }
      }
      throw new ValidationError(path, \`\${path}: no union variant matched\`);
    }
    default:
      return;
  }
}

/** The documented failure mode is ValidationError; a value too deep for the
 *  walker must not escape as a bare stack overflow. */
function validateResponse(schema: KitSchema, value: unknown): void {
  try {
    checkValue(schema, value, "$");
  } catch (error) {
    if (error instanceof RangeError) throw new ValidationError("$", "$: value too deep to validate");
    throw error;
  }
}

`;
}

export function pyValidationSource(tables: KitValidationTables): string {
  const payload = JSON.stringify({ named: tables.named, responses: tables.responses });
  return `class ValidationError(Exception):
    \"\"\"A generated response failed validation against the input schema.\"\"\"

    def __init__(self, path: str, message: str) -> None:
        super().__init__(message)
        self.path: str = path


_KIT_VALIDATION: dict[str, Any] = json.loads(r"""${payload.replace(/"""/g, '\\"\\"\\"')}""")


def _check_value(schema: Mapping[str, Any], value: object, path: str) -> None:
    if schema.get("nullable") and value is None:
        return
    kind = schema.get("kind")
    if kind == "ref":
        target = _KIT_VALIDATION["named"].get(schema.get("name") or "")
        if target is not None:
            _check_value(target, value, path)
        return
    if kind == "string":
        if not isinstance(value, str):
            raise ValidationError(path, f"{path}: expected string")
        allowed = schema.get("enum")
        if allowed and value not in allowed:
            raise ValidationError(path, f"{path}: expected one of {', '.join(allowed)}")
        return
    if kind == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValidationError(path, f"{path}: expected number")
        return
    if kind == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValidationError(path, f"{path}: expected integer")
        return
    if kind == "boolean":
        if not isinstance(value, bool):
            raise ValidationError(path, f"{path}: expected boolean")
        return
    if kind == "array":
        if not _is_list(value):
            raise ValidationError(path, f"{path}: expected array")
        items: object = schema.get("items")
        if _is_dict(items):
            for index, item in enumerate(value):
                _check_value(items, item, f"{path}[{index}]")
        return
    if kind == "object":
        if not _is_dict(value):
            raise ValidationError(path, f"{path}: expected object")
        required: object = schema.get("required")
        if _is_list(required):
            for key in required:
                if key not in value:
                    raise ValidationError(f"{path}.{key}", f"{path}.{key}: missing required field")
        properties: object = schema.get("properties")
        if _is_dict(properties):
            for key, field in properties.items():
                if key in value and _is_dict(field):
                    _check_value(field, value[key], f"{path}.{key}")
        return
    if kind == "union":
        variants: object = schema.get("variants")
        for variant in variants if _is_list(variants) else []:
            if not _is_dict(variant):
                continue
            try:
                _check_value(variant, value, path)
                return
            except ValidationError:
                continue
        raise ValidationError(path, f"{path}: no union variant matched")


def _validate_response(schema: dict[str, Any], value: object) -> None:
    try:
        _check_value(schema, value, "$")
    except RecursionError:
        raise ValidationError("$", "$: value too deep to validate")


`;
}
