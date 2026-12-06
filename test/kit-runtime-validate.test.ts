// The kit validator (src/kit-runtime/core/shapes.ts) and the JSON Schema it emits (core/json-schema.ts) say the same
// thing: on 10,000 seeded values per gate table, validateValue and ajv on the full JSON Schema 2020-12 agree on every
// value (design-pr7 stage R1). ajv is used here only. The advertised form is a relaxation of the full one, recursion is
// a $ref to its own def, and the input checks of validateInput and the text coercion of coerceText (core/coerce.ts) hold.
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { coerceText } from "../src/kit-runtime/core/coerce.js";
import { canonicalJson, validateValue, type TypeLookup } from "../src/kit-runtime/core/shapes.js";
import { toJsonSchema } from "../src/kit-runtime/core/json-schema.js";
import { stripUndocumented, validateInput, validateOutput } from "../src/kit-runtime/core/validate.js";
import type { KitTable, TypeRow, UseRow } from "../src/kit-runtime/core/row.js";
import { seededRandom, seededShuffle } from "../src/stats/sample.js";
import { planTable, rowOf, specFor, typesOfTable, valueGenerator } from "./fixtures/kit-runtime/harness.js";

const VALUES = 10_000;
const USES_PER_TABLE = 60;

interface Probe { use: UseRow; direction: "request" | "response"; where: string }

function probesOf(table: KitTable): Probe[] {
  const seen = new Set<string>();
  const out: Probe[] = [];
  const add = (use: UseRow | undefined, direction: Probe["direction"], where: string): void => {
    if (!use) return;
    const key = `${direction}\u0000${canonicalJson(use)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ use, direction, where });
  };
  for (const row of table.operations) {
    add(row.body?.type, "request", `${row.key} body`);
    for (const input of row.inputs) if (input.in !== "body") add(input.type, "request", `${row.key} ${input.id}`);
    add(row.response.type, "response", `${row.key} response`);
    add(row.response.item, "response", `${row.key} item`);
  }
  return out;
}

function agreement(id: string, table: KitTable): { valid: number; invalid: number; mismatches: string[]; probes: number } {
  const types = typesOfTable(table);
  const probes = seededShuffle(probesOf(table), `kit-runtime-validate-probes-${id}`).slice(0, USES_PER_TABLE);
  const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: false });
  const compiled = new Map<Probe, ReturnType<typeof ajv.compile>>();
  const random = seededRandom(`kit-runtime-validate-${id}`);
  const generator = valueGenerator(types, random);
  let valid = 0;
  let invalid = 0;
  const mismatches: string[] = [];
  for (let i = 0; i < VALUES; i += 1) {
    const probe = probes[Math.floor(random() * probes.length)]!;
    let check = compiled.get(probe);
    if (!check) {
      check = ajv.compile(toJsonSchema(probe.use, types, { direction: probe.direction, form: "full" }).schema);
      compiled.set(probe, check);
    }
    const value = generator.value(probe.use, probe.direction);
    const ours = validateValue(value, probe.use, types, { direction: probe.direction, maxViolations: 1 }).length === 0;
    const theirs = check(value) === true;
    if (ours) valid += 1;
    else invalid += 1;
    if (ours !== theirs && mismatches.length < 5) mismatches.push(`${probe.where} (${probe.direction}): kit ${ours}, ajv ${theirs}, value ${JSON.stringify(value).slice(0, 300)}`);
  }
  return { valid, invalid, mismatches, probes: probes.length };
}

const GATE_TABLES = (["harbor", "resend", "hetzner-cloud", "adyen-checkout", "github"] as const).flatMap((id) => {
  const spec = specFor(id);
  return spec ? [[id, spec] as const] : [];
});

describe.each(GATE_TABLES)("the kit validator and ajv on %s", (id, spec) => {
  it(`agree on ${VALUES} seeded values`, () => {
    const result = agreement(id, planTable(spec));
    expect(result.mismatches).toEqual([]);
    // The seeded values exercise both answers, not only one.
    expect(result.valid).toBeGreaterThan(VALUES / 10);
    expect(result.invalid).toBeGreaterThan(VALUES / 20);
    console.log(`kit-runtime validate ${id}: ${result.probes} schemas, ${result.valid} valid, ${result.invalid} invalid, 0 disagreements`);
  }, 600_000);
});

/** A small hand-made type table for the rules that the specs above may not reach. */
function lookup(rows: TypeRow[]): TypeLookup {
  const byId = new Map(rows.map((row) => [row.id, row] as const));
  return (id) => byId.get(id) ?? (() => {
    throw new Error(`no type ${id}`);
  })();
}

const NODE: TypeRow = {
  id: "c:Node", name: "Node", recursive: true,
  shape: { k: "object", extra: "closed", fields: [{ wire: "name", type: { scalar: { k: "string" } }, required: true }, { wire: "children", type: { ref: "c:Nodes" } }, { wire: "parent", type: { ref: "c:Node", nullable: true } }] },
};
const NODES: TypeRow = { id: "c:Nodes", name: "Nodes", shape: { k: "array", items: { ref: "c:Node" } } };
const PET: TypeRow = {
  id: "c:Pet", name: "Pet",
  shape: { k: "union", mode: "oneOf", variants: [{ ref: "c:Cat" }, { ref: "c:Dog" }], discriminator: { property: "kind", mapping: { cat: "c:Cat", dog: "c:Dog" } } },
};
const CAT: TypeRow = { id: "c:Cat", name: "Cat", shape: { k: "object", extra: "open", fields: [{ wire: "kind", type: { scalar: { k: "string" } }, required: true }, { wire: "lives", type: { scalar: { k: "integer", min: 0, max: 9 } }, required: true }] } };
const DOG: TypeRow = { id: "c:Dog", name: "Dog", shape: { k: "object", extra: "open", fields: [{ wire: "kind", type: { scalar: { k: "string" } }, required: true }, { wire: "good", type: { scalar: { k: "boolean" } }, required: true }] } };
const ACCOUNT: TypeRow = {
  id: "c:Account", name: "Account",
  shape: {
    k: "object", extra: "closed",
    fields: [
      { wire: "id", type: { scalar: { k: "integer", format: "int64" } }, required: true, access: "readOnly" },
      { wire: "secret", type: { scalar: { k: "string" } }, required: true, access: "writeOnly" },
      { wire: "status", type: { ref: "c:Status" }, required: true },
      { wire: "tags", type: { ref: "c:Tags" } },
    ],
  },
};
const STATUS: TypeRow = { id: "c:Status", name: "Status", shape: { k: "enum", base: "string", values: ["open", "closed"] } };
const TAGS: TypeRow = { id: "c:Tags", name: "Tags", shape: { k: "array", items: { scalar: { k: "string", pattern: "^[a-z]+$" } }, uniqueItems: true, maxItems: 3 } };
const TITLE: TypeRow = { id: "c:Title", name: "Title", shape: { k: "union", mode: "oneOf", variants: [{ scalar: { k: "string" } }, { scalar: { k: "integer" } }] } };
// GitHub's repos/get-content: a oneOf whose discriminator maps "array" to a member that is an array of entries.
const CONTENT: TypeRow = {
  id: "c:Content", name: "Content",
  shape: { k: "union", mode: "oneOf", variants: [{ ref: "c:Directory" }, { ref: "c:File" }], discriminator: { property: "type", mapping: { array: "c:Directory", file: "c:File" } } },
};
const DIRECTORY: TypeRow = { id: "c:Directory", name: "Directory", shape: { k: "array", items: { ref: "c:Entry" } } };
const ENTRY: TypeRow = { id: "c:Entry", name: "Entry", shape: { k: "object", extra: "open", fields: [{ wire: "type", type: { scalar: { k: "string" } }, required: true }] } };
const FILE: TypeRow = { id: "c:File", name: "File", shape: { k: "object", extra: "open", fields: [{ wire: "type", type: { scalar: { k: "string" } }, required: true }, { wire: "size", type: { scalar: { k: "integer" } }, required: true }] } };
const SMALL = lookup([NODE, NODES, PET, CAT, DOG, ACCOUNT, STATUS, TAGS, TITLE, CONTENT, DIRECTORY, ENTRY, FILE]);

describe("rules of the kit validator", () => {
  const ok = (value: unknown, use: UseRow, direction: "request" | "response" = "response"): boolean => validateValue(value, use, SMALL, { direction }).length === 0;

  it("skips readOnly fields in a request and writeOnly fields in a response", () => {
    expect(ok({ secret: "s", status: "open" }, { ref: "c:Account" }, "request")).toBe(true);
    expect(ok({ id: 1, status: "open" }, { ref: "c:Account" }, "request")).toBe(false);
    expect(ok({ id: 1, status: "open" }, { ref: "c:Account" }, "response")).toBe(true);
    expect(ok({ secret: "s", status: "open" }, { ref: "c:Account" }, "response")).toBe(false);
  });

  it("refuses a field a closed object does not declare, an unknown enum value, a repeated item and a pattern miss", () => {
    expect(ok({ id: 1, status: "open", extra: 1 }, { ref: "c:Account" })).toBe(false);
    expect(ok({ id: 1, status: "pending" }, { ref: "c:Account" })).toBe(false);
    expect(ok({ id: 1, status: "open", tags: ["a", "a"] }, { ref: "c:Account" })).toBe(false);
    expect(ok({ id: 1, status: "open", tags: ["A"] }, { ref: "c:Account" })).toBe(false);
    expect(ok({ id: 1, status: "open", tags: ["a", "b"] }, { ref: "c:Account" })).toBe(true);
  });

  it("keeps an integer past 2^53 that arrives as its digits in a response, never in a request", () => {
    expect(ok({ id: "12345678901234567890", status: "open" }, { ref: "c:Account" }, "response")).toBe(true);
    expect(ok("12345678901234567890", { scalar: { k: "integer" } }, "request")).toBe(false);
  });

  it("reads a discriminated union by its tag and fails an unknown tag", () => {
    expect(ok({ kind: "cat", lives: 3 }, { ref: "c:Pet" })).toBe(true);
    expect(ok({ kind: "cat", good: true }, { ref: "c:Pet" })).toBe(false);
    expect(ok({ kind: "cow" }, { ref: "c:Pet" })).toBe(false);
  });

  it("takes a member of a discriminated union that is not an object, and the JSON Schema says the same", () => {
    const content: UseRow = { ref: "c:Content" };
    // The array member: it was refused with "the value should be object, got array".
    expect(validateValue([{ type: "dir" }], content, SMALL, { direction: "response" })).toEqual([]);
    expect(ok([], content)).toBe(true);
    expect(ok({ type: "file", size: 1 }, content)).toBe(true);
    // Still refused: an array whose entries break the member, a value no member takes, an object by its tag.
    expect(validateValue([{ type: 5 }], content, SMALL, { direction: "response" }).map((violation) => violation.instancePath)).toEqual(["/0/type"]);
    expect(ok("dir", content)).toBe(false);
    expect(ok(null, content)).toBe(false);
    expect(ok({ type: "array" }, content)).toBe(false);
    expect(ok({ type: "file" }, content)).toBe(false);
    expect(ok({ size: 1 }, content)).toBe(false);
    const ajv = new Ajv2020({ strict: false });
    for (const form of ["full", "advertised"] as const) {
      const check = ajv.compile(toJsonSchema(content, SMALL, { direction: "response", form }).schema);
      for (const value of [[{ type: "dir" }], [], { type: "file", size: 1 }, [{ type: 5 }], "dir", null, 3, { type: "array" }, { type: "file" }, { size: 1 }]) {
        expect(check(value), `${form} ${JSON.stringify(value)}`).toBe(ok(value, content));
      }
    }
    // A union whose members are all objects keeps the schema it had.
    expect(toJsonSchema({ ref: "c:Pet" }, SMALL, { direction: "response", form: "full" }).schema.$defs).toMatchObject({ Pet: { type: "object", required: ["kind"] } });
  });

  it("writes a recursive decl as a $ref to its own def, once", () => {
    const { schema } = toJsonSchema({ ref: "c:Node" }, SMALL, { direction: "response", form: "full" });
    const defs = schema.$defs as Record<string, Record<string, unknown>>;
    expect(Object.keys(defs).sort()).toEqual(["Node", "Nodes"]);
    expect(JSON.stringify(defs.Node)).toContain('"$ref":"#/$defs/Nodes"');
    expect(JSON.stringify(defs.Node)).toContain('"$ref":"#/$defs/Node"');
    expect(schema.$ref).toBe("#/$defs/Node");
    const ajv = new Ajv2020({ strict: false });
    const check = ajv.compile(schema);
    const tree = { name: "root", parent: null, children: [{ name: "leaf", children: [] }] };
    expect(check(tree)).toBe(true);
    expect(ok(tree, { ref: "c:Node" })).toBe(true);
  });

  it("advertises a relaxation of the full schema, within its budget, with every cut named", () => {
    const table = planTable(specFor("adyen-checkout")!);
    const types = typesOfTable(table);
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    const generator = valueGenerator(types, seededRandom("kit-runtime-advertised"), { mutate: 0 });
    const reasons = new Set<string>();
    let accepted = 0;
    for (const probe of probesOf(table).slice(0, 40)) {
      const full = toJsonSchema(probe.use, types, { direction: probe.direction, form: "full" });
      const advertised = toJsonSchema(probe.use, types, { direction: probe.direction, form: "advertised", maxChars: 3000, maxDepth: 2 });
      for (const cut of advertised.cuts) reasons.add(cut.reason);
      const strict = ajv.compile(full.schema);
      const loose = ajv.compile(advertised.schema);
      for (let i = 0; i < 100; i += 1) {
        const value = generator.value(probe.use, probe.direction);
        if (strict(value)) {
          accepted += 1;
          expect(loose(value), `${probe.where}: the advertised form refused a value the full form accepts`).toBe(true);
        }
      }
    }
    expect(accepted).toBeGreaterThan(100);
    expect([...reasons].sort()).toEqual(["budget", "depth", "optional-collapsed"]);
    const row = rowOf(table, "POST /payments");
    const payments = toJsonSchema(row.body!.type, types, { direction: "request", form: "advertised", maxChars: 6000, maxDepth: 3 });
    expect(JSON.stringify(payments.schema).length).toBeLessThanOrEqual(6000);
  });
});

describe("coerceText", () => {
  it("types a union of scalars by the first member the text parses as, string last", () => {
    expect(coerceText("42", { ref: "c:Title" }, SMALL)).toEqual({ ok: true, value: 42 });
    expect(coerceText("Bug", { ref: "c:Title" }, SMALL)).toEqual({ ok: true, value: "Bug" });
    expect(coerceText("12", { scalar: { k: "integer" } }, SMALL)).toEqual({ ok: true, value: 12 });
    expect(coerceText("1.5", { scalar: { k: "integer" } }, SMALL).ok).toBe(false);
    expect(coerceText("99999999999999999999", { scalar: { k: "integer" } }, SMALL).ok).toBe(false);
    expect(coerceText("true", { scalar: { k: "boolean" } }, SMALL)).toEqual({ ok: true, value: true });
    expect(coerceText("yes", { scalar: { k: "boolean" } }, SMALL).ok).toBe(false);
    expect(coerceText("null", { scalar: { k: "integer" }, nullable: true }, SMALL)).toEqual({ ok: true, value: null });
    expect(coerceText("null", { scalar: { k: "string" }, nullable: true }, SMALL)).toEqual({ ok: true, value: "null" });
    expect(coerceText('{"name":"a"}', { ref: "c:Node" }, SMALL)).toEqual({ ok: true, value: { name: "a" } });
    expect(coerceText("[1]", { ref: "c:Node" }, SMALL).ok).toBe(false);
  });
});

describe("validateInput, validateOutput and stripUndocumented on Harbor", () => {
  const table = planTable(specFor("harbor")!);
  const types = typesOfTable(table);

  it("names every problem by its flag on the CLI and its argument in MCP, and refuses an input the row does not have", () => {
    const row = rowOf(table, "POST /v1/customers");
    const cli = validateInput(row, { values: { "body:name": 7, "query:nope": 1 } }, types, "cli");
    expect(cli.ok).toBe(false);
    const paths = cli.ok ? [] : cli.fields.map((field) => field.path).sort();
    expect(paths).toContain("query:nope");
    expect(paths.some((path) => path.startsWith("--email"))).toBe(true);
    expect(paths.some((path) => path.startsWith("--name"))).toBe(true);
    const mcp = validateInput(row, { values: { "body:email": "a@b.c" } }, types, "mcp");
    expect(mcp.ok).toBe(false);
    expect(mcp.ok ? [] : mcp.fields.map((field) => field.path)).toEqual(["body/name"]);
  });

  it("builds the body from --data and lets a field input override it, and refuses a path value that changes the route", () => {
    const row = rowOf(table, "PATCH /v1/customers/{id}");
    const built = validateInput(row, { values: { "path:id": "cus_1", "body:name": "Ada" }, body: { email: "a@b.c", name: "Old" } }, types, "cli");
    expect(built).toEqual({ ok: true, input: { path: { id: "cus_1" }, query: {}, headers: {}, cookies: {}, body: { email: "a@b.c", name: "Ada" } } });
    const dots = validateInput(row, { values: { "path:id": "..", "body:name": "Ada", "body:email": "a@b.c" } }, types, "cli");
    expect(dots.ok).toBe(false);
  });

  // Hetzner's load balancer targets: an untagged union of target kinds that each allow more fields. The first
  // kind that held kept only its own fields, so the MCP result lost targets[0].ip and the nested targets.
  it("keeps the fields of every union member a value holds as, when the union names no tag", () => {
    const rows: TypeRow[] = [
      { id: "c:Target", name: "Target", shape: { k: "union", mode: "anyOf", variants: [{ ref: "c:ServerTarget" }, { ref: "c:IpTarget" }] } },
      { id: "c:ServerTarget", name: "ServerTarget", shape: { k: "object", fields: [{ wire: "type", type: { scalar: { k: "string" } }, required: true }, { wire: "server", type: { scalar: { k: "integer" } } }], extra: "open" } },
      { id: "c:IpTarget", name: "IpTarget", shape: { k: "object", fields: [{ wire: "type", type: { scalar: { k: "string" } }, required: true }, { wire: "ip", type: { scalar: { k: "string" } } }], extra: "open" } },
    ];
    expect(stripUndocumented({ type: "ip", ip: "203.0.113.1", secret: 1 }, { ref: "c:Target" }, lookup(rows))).toEqual({ type: "ip", ip: "203.0.113.1" });
  });

  it("reports drift as notes without values and strips undocumented fields only from a value that holds", () => {
    const row = rowOf(table, "GET /v1/customers/{id}");
    const good = { id: "cus_1", email: "a@b.c", name: "Ada", phone: null, created_at: "2026-11-18T00:00:00Z", internal_score: 9 };
    expect(validateOutput(row, good, types)).toEqual([]);
    expect(stripUndocumented(good, row.response.type!, types)).not.toHaveProperty("internal_score");
    const drift = validateOutput(row, { ...good, email: 42 }, types);
    expect(drift.length).toBeGreaterThan(0);
    expect(JSON.stringify(drift)).not.toContain("42");
  });
});
