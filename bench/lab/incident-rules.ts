import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApiIR } from "../../src/ir.js";
import { viewKit } from "../../test/helpers/kit-gen.js";
import { pySdkSource, tsSdkSource } from "./sdk-source.js";

export const INCIDENT_RULES_VERSION = "incident-rules-0.1";

export type IncidentClass = "codegen" | "not_codegen";

export interface IncidentClassRow {
  id: string;
  klass: IncidentClass;
  reason: string;
  rule?: string;
}

export interface IncidentRule {
  id: string;
  statement: string;
  incidents: string[];
}

export interface RuleVerdict {
  id: string;
  ok: boolean;
  detail: string;
}

export interface GeneratedKit {
  ir: ApiIR;
  ts: string;
  py: string;
  cli: string;
  mcp: string;
  /** The Python files one by one, when the SDK is a package tree (a rule that reads a file's head needs them). */
  pyFiles?: string[];
}

/** Every wd-001..100 row. Codegen rows are the MI denominator. */
export const INCIDENT_CLASSES: IncidentClassRow[] = [
  { id: "wd-001", klass: "not_codegen", reason: "Undocumented paths never enter the IR." },
  { id: "wd-002", klass: "not_codegen", reason: "Go v2 lag. Go is generated only and outside the guarantee." },
  { id: "wd-003", klass: "not_codegen", reason: "Stripe CLI and protobuf generators. We do not execute those." },
  { id: "wd-004", klass: "not_codegen", reason: "Webhook envelopes and CLI vs .NET API-version pins." },
  { id: "wd-005", klass: "codegen", reason: "Generator passed an unknown kwarg and the client could not start.", rule: "IR-10" },
  { id: "wd-006", klass: "codegen", reason: "Circular import and ignored auth on generated Python.", rule: "IR-10" },
  { id: "wd-007", klass: "codegen", reason: "Duplicate methods and reserved-word _delete broke compile.", rule: "IR-10" },
  { id: "wd-008", klass: "codegen", reason: "typescript-fetch dropped Promise generics from the spec.", rule: "IR-08" },
  { id: "wd-009", klass: "codegen", reason: "Generated clients often do not compile.", rule: "IR-10" },
  { id: "wd-010", klass: "codegen", reason: "Generator wrapped a string enum in a country class.", rule: "IR-03" },
  { id: "wd-011", klass: "not_codegen", reason: "Required stream field vs live omit. Spec-vs-wire, not a generator given that spec." },
  { id: "wd-012", klass: "not_codegen", reason: "Published Literal vs live type. Spec-vs-wire." },
  { id: "wd-013", klass: "codegen", reason: "Two packages regenerated on different clocks.", rule: "IR-09" },
  { id: "wd-014", klass: "not_codegen", reason: "Published SDK still called a retired Azure path." },
  { id: "wd-015", klass: "codegen", reason: "Published SDK lagged the spec it claimed.", rule: "IR-09" },
  { id: "wd-016", klass: "not_codegen", reason: "Industry spec-vs-HTTP study, not a generator defect." },
  { id: "wd-017", klass: "not_codegen", reason: "Required field vs compatible-provider omit. Spec-vs-wire." },
  { id: "wd-018", klass: "not_codegen", reason: "Hyphen Literal vs live underscore. Spec-vs-wire." },
  { id: "wd-019", klass: "not_codegen", reason: "Claimed format vs magic bytes inside base64." },
  { id: "wd-020", klass: "codegen", reason: "Async client form-encoded a JSON body.", rule: "IR-07" },
  { id: "wd-021", klass: "codegen", reason: "Kiota Python enums became one-tuples.", rule: "IR-03" },
  { id: "wd-022", klass: "codegen", reason: "serialize() dropped nested resource fields.", rule: "IR-07" },
  { id: "wd-023", klass: "not_codegen", reason: "Spec required a field live GET omits." },
  { id: "wd-024", klass: "codegen", reason: "Nested discriminated union ignored the discriminator.", rule: "IR-04" },
  { id: "wd-025", klass: "not_codegen", reason: "Round-trip of an output-only field. Not one-shot codegen." },
  { id: "wd-026", klass: "not_codegen", reason: "Docs allowed a list; spec/types said string." },
  { id: "wd-027", klass: "codegen", reason: "Generated model threw on a live extra field.", rule: "IR-06" },
  { id: "wd-028", klass: "not_codegen", reason: "Round-trip of encrypted_content. Live 400, not a generate step." },
  { id: "wd-029", klass: "codegen", reason: "SDK injected a default the spec did not send.", rule: "IR-10" },
  { id: "wd-030", klass: "codegen", reason: "Docs showed a method the generated package lacked.", rule: "IR-09" },
  { id: "wd-031", klass: "codegen", reason: "Generated date parser threw on empty string.", rule: "IR-10" },
  { id: "wd-032", klass: "codegen", reason: "Missing int64 format became a 32-bit field.", rule: "IR-08" },
  { id: "wd-033", klass: "codegen", reason: "Int enum serialized as the name, not the value.", rule: "IR-03" },
  { id: "wd-034", klass: "codegen", reason: "exclude_unset dropped explicit nulls.", rule: "IR-05" },
  { id: "wd-035", klass: "codegen", reason: "Set request bodies became {}.", rule: "IR-07" },
  { id: "wd-036", klass: "codegen", reason: "Matrix path params became [object Object].", rule: "IR-07" },
  { id: "wd-037", klass: "codegen", reason: "oneOf counted matches and ignored the discriminator.", rule: "IR-04" },
  { id: "wd-038", klass: "codegen", reason: "Nested operationIds collapsed to one method.", rule: "IR-09" },
  { id: "wd-039", klass: "not_codegen", reason: "Required stream name vs live omit. Spec-vs-wire." },
  { id: "wd-040", klass: "not_codegen", reason: "Java Realtime models. Outside the execution languages." },
  { id: "wd-041", klass: "not_codegen", reason: "Non-null type vs live null. Spec-vs-wire." },
  { id: "wd-042", klass: "not_codegen", reason: "Published type omitted live keys. Spec-vs-wire." },
  { id: "wd-043", klass: "not_codegen", reason: "Published Discount omitted coupon. Spec-vs-wire." },
  { id: "wd-044", klass: "not_codegen", reason: "Go list pagination properties." },
  { id: "wd-045", klass: "not_codegen", reason: "Go webhook object shape." },
  { id: "wd-046", klass: "codegen", reason: "to_dict emitted snake_case against the attribute map.", rule: "IR-07" },
  { id: "wd-047", klass: "not_codegen", reason: "Spec required keys live objects omit." },
  { id: "wd-048", klass: "not_codegen", reason: "Spec field kind vs live GET. Spec-vs-wire." },
  { id: "wd-049", klass: "codegen", reason: "Generated body parameter typed as never.", rule: "IR-08" },
  { id: "wd-050", klass: "codegen", reason: "Pager used last id as after on a descending list.", rule: "IR-02" },
  { id: "wd-051", klass: "not_codegen", reason: "Literal lagged a live model name. Spec-vs-wire." },
  { id: "wd-052", klass: "codegen", reason: "Helper threw on type: [string, null].", rule: "IR-10" },
  { id: "wd-053", klass: "codegen", reason: "Generated TS omitted an import.", rule: "IR-10" },
  { id: "wd-054", klass: "codegen", reason: "Array query explode was dropped.", rule: "IR-07" },
  { id: "wd-055", klass: "codegen", reason: "Required properties emitted as optional.", rule: "IR-08" },
  { id: "wd-056", klass: "codegen", reason: "Changelog added missing endpoints after an OpenAPI sync.", rule: "IR-09" },
  { id: "wd-057", klass: "codegen", reason: "Regen added missing buyer endpoints.", rule: "IR-09" },
  { id: "wd-058", klass: "not_codegen", reason: "Callers read a field the spec had already removed." },
  { id: "wd-059", klass: "codegen", reason: "A generated model class vanished between versions.", rule: "IR-09" },
  { id: "wd-060", klass: "codegen", reason: "Discriminator lookup used the class name, not the tag.", rule: "IR-04" },
  { id: "wd-061", klass: "codegen", reason: "Date helpers drifted and shifted a day west of UTC.", rule: "IR-07" },
  { id: "wd-062", klass: "not_codegen", reason: "Same hyphen vs underscore Literal as wd-018." },
  { id: "wd-063", klass: "not_codegen", reason: "Realtime websocket models, not reference SSE." },
  { id: "wd-064", klass: "not_codegen", reason: "Spec string vs live null. Spec-vs-wire." },
  { id: "wd-065", klass: "codegen", reason: "Client ignored Retry-After and rate-limit headers.", rule: "IR-01" },
  { id: "wd-066", klass: "not_codegen", reason: "Spec listed no required keys. Tightness, not codegen." },
  { id: "wd-067", klass: "not_codegen", reason: "Live event type string vs published model. Spec-vs-wire." },
  { id: "wd-068", klass: "codegen", reason: "Pagination next/has_more $ref became fake models.", rule: "IR-02" },
  { id: "wd-069", klass: "codegen", reason: "First-match union dropped variant fields.", rule: "IR-04" },
  { id: "wd-070", klass: "codegen", reason: "Generic ServiceResponse<T> was erased.", rule: "IR-08" },
  { id: "wd-071", klass: "codegen", reason: "Extra live fields raised ApiAttributeError.", rule: "IR-06" },
  { id: "wd-072", klass: "codegen", reason: "oneOf number|string ToJSON emitted {}.", rule: "IR-07" },
  { id: "wd-073", klass: "codegen", reason: "ToJSON dropped the discriminator.", rule: "IR-04" },
  { id: "wd-074", klass: "codegen", reason: "Primitive string deserialize skipped json.loads.", rule: "IR-06" },
  { id: "wd-075", klass: "codegen", reason: "format:uuid threw on deserialize.", rule: "IR-06" },
  { id: "wd-076", klass: "codegen", reason: "List.from_dict was called on a nested array.", rule: "IR-10" },
  { id: "wd-077", klass: "codegen", reason: "Omitted optional became null.", rule: "IR-05" },
  { id: "wd-078", klass: "codegen", reason: "anyOf sanitize called .items() on an int.", rule: "IR-07" },
  { id: "wd-079", klass: "codegen", reason: "Enum oneOf serialized as bitwise or.", rule: "IR-03" },
  { id: "wd-080", klass: "codegen", reason: "ToJSON ran toISOString on every variant.", rule: "IR-07" },
  { id: "wd-081", klass: "codegen", reason: "Discriminator unused when subtypes shared names.", rule: "IR-04" },
  { id: "wd-082", klass: "codegen", reason: "2D object arrays invoked from_dict on a list.", rule: "IR-10" },
  { id: "wd-083", klass: "codegen", reason: "Generated type AnyOf did not exist.", rule: "IR-10" },
  { id: "wd-084", klass: "codegen", reason: "from_dict copied named fields only.", rule: "IR-06" },
  { id: "wd-085", klass: "codegen", reason: "Derived-type fields landed in additionalProperties.", rule: "IR-04" },
  { id: "wd-086", klass: "codegen", reason: "Primitive-collection union members became objects.", rule: "IR-07" },
  { id: "wd-087", klass: "codegen", reason: "from __future__ after other imports.", rule: "IR-10" },
  { id: "wd-088", klass: "codegen", reason: "stripEmptySlots dropped JSON [].", rule: "IR-05" },
  { id: "wd-089", klass: "codegen", reason: "Omitted nullable became __SPEAKEASY_UNSET__.", rule: "IR-05" },
  { id: "wd-090", klass: "not_codegen", reason: "Published model lagged a live extra field. Spec-vs-wire." },
  { id: "wd-091", klass: "not_codegen", reason: "Live 200 omitted a spec field. Spec-vs-wire." },
  { id: "wd-092", klass: "not_codegen", reason: "Spec required has_discussions, live omitted it." },
  { id: "wd-093", klass: "not_codegen", reason: "Live search repos omitted has_downloads." },
  { id: "wd-094", klass: "not_codegen", reason: "Zod response validation vs live 201. Spec-vs-wire." },
  { id: "wd-095", klass: "not_codegen", reason: "Zod required object vs empty live field." },
  { id: "wd-096", klass: "codegen", reason: "pathToFunc never substituted a path param.", rule: "IR-07" },
  { id: "wd-097", klass: "not_codegen", reason: "Spec required event_time, live null." },
  { id: "wd-098", klass: "not_codegen", reason: "Client expected 204, live 200. Status-code, not emit." },
  { id: "wd-099", klass: "codegen", reason: "Concatenated JSON pages blew json.loads.", rule: "IR-06" },
  { id: "wd-100", klass: "not_codegen", reason: "Output-only caller included on round-trip." },
];

export const INCIDENT_RULES: IncidentRule[] = [
  { id: "IR-01", statement: "Retries are bounded and do not ignore Retry-After or rate-limit headers.", incidents: ["wd-065"] },
  { id: "IR-02", statement: "List helpers page from the server cursor, not last-id-as-after, and do not invent Next models.", incidents: ["wd-050", "wd-068"] },
  { id: "IR-03", statement: "Enums serialize as their values, not names, tuples, or bitwise unions.", incidents: ["wd-010", "wd-021", "wd-033", "wd-079"] },
  { id: "IR-04", statement: "Discriminated unions keep the tag and do not first-match or drop variant fields.", incidents: ["wd-024", "wd-037", "wd-060", "wd-069", "wd-073", "wd-081", "wd-085"] },
  { id: "IR-05", statement: "Explicit null stays on the wire. Omit stays omit. Empty arrays stay arrays.", incidents: ["wd-034", "wd-077", "wd-088", "wd-089"] },
  { id: "IR-06", statement: "JSON parse keeps extra fields and primitives. No uuid/from_dict throws on the response.", incidents: ["wd-027", "wd-071", "wd-074", "wd-075", "wd-084", "wd-099"] },
  { id: "IR-07", statement: "JSON bodies are JSON. Path and query values are strings, not [object Object] or form-encoded JSON.", incidents: ["wd-020", "wd-022", "wd-035", "wd-036", "wd-046", "wd-054", "wd-061", "wd-072", "wd-078", "wd-080", "wd-086", "wd-096"] },
  { id: "IR-08", statement: "Generated types follow the IR: fields, nullable, enums, object bodies. No never, no erased generics on IR objects.", incidents: ["wd-008", "wd-032", "wd-049", "wd-055", "wd-070"] },
  { id: "IR-09", statement: "One generation. TypeScript, Python, CLI, and MCP catalog expose the same IR operations.", incidents: ["wd-013", "wd-015", "wd-030", "wd-038", "wd-056", "wd-057", "wd-059"] },
  { id: "IR-10", statement: "Generated files load: no extra kwargs, no circular imports, reserved words sanitized, no late __future__, no from_dict on lists.", incidents: ["wd-005", "wd-006", "wd-007", "wd-009", "wd-029", "wd-031", "wd-052", "wd-053", "wd-076", "wd-082", "wd-083", "wd-087"] },
];

function has(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

/**
 * The has_more fallback the pagers call only when the server cursor is empty: it continues
 * after the last row's id only when the page says has_more and the cursor parameter is
 * after-style (Resend, Stripe, OpenAI lists). wd-050 is a pager that continues after the last
 * id on a list the server pages with a cursor, so IR-02 scores last-id use outside this
 * fallback. A fallback that lost its has_more gate is kept, and fails.
 */
const HAS_MORE_FALLBACKS: { pattern: RegExp; gate: RegExp }[] = [
  {
    pattern: /(?:\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*)?(?:export\s+)?function hasMoreNext\([\s\S]*?\n}\n/g,
    gate: /if \(rec\.has_more !== true && rec\.hasMore !== true\) return undefined;/,
  },
  {
    pattern: /def _has_more_next\([\s\S]*?\n\n\n/g,
    gate: /page\.get\("has_more"\) is not True and page\.get\("hasMore"\) is not True\):\s*return None/,
  },
  // The native runtimes (PR 6): the afterId stepper continues after the last row only when has_more is true.
  {
    pattern: /case "afterId": \{[\s\S]*?\n    \}\n/g,
    gate: /if \(pathValue\(body, step\.hasMore\) !== true \|\| !items\.length\) return done;/,
  },
  {
    pattern: /if step\["kind"\] == "afterId":[\s\S]*?(?=\n    if step\["kind"\])/g,
    gate: /if value_at\(body, step\["hasMore"\]\) is not True or not items:\s*return None/,
  },
];

function withoutHasMoreFallback(text: string): string {
  return HAS_MORE_FALLBACKS.reduce(
    (current, { pattern, gate }) => current.replace(pattern, (block) => gate.test(block) ? "" : block),
    text,
  );
}

/** The kit runtime modules under one folder of agent/runtime, in path order. */
function runtimeText(files: Record<string, string>, folder: string): string {
  return Object.keys(files).filter((path) => path.startsWith(`agent/runtime/${folder}/`) && path.endsWith(".mjs")).sort().map((path) => files[path]!).join("\n");
}

/**
 * The CLI and the MCP server of a contract kit (campaign 2 PR 7): each is a surface description plus the kit
 * runtime. The CLI text is cli-surface.json (its command tree) with the CLI and core runtime. The MCP text is the
 * tool catalog of surface-contract.json, one `"path"` per tool (the route its key names), with the MCP runtime.
 */
function agentSurfaces(files: Record<string, string>): { cli: string; mcp: string } {
  const contract = JSON.parse(files["surface-contract.json"] ?? "{}") as { mcp?: { tools?: Array<{ key: string; tool: string }> } };
  const catalog = (contract.mcp?.tools ?? []).map((row) => ({ tool: row.tool, method: row.key.split(" ")[0], path: row.key.slice(row.key.indexOf(" ") + 1) }));
  return {
    cli: [files["cli-surface.json"] ?? "", runtimeText(files, "cli"), runtimeText(files, "core")].join("\n"),
    mcp: [JSON.stringify(catalog, null, 1), runtimeText(files, "mcp")].join("\n"),
  };
}

function kitFrom(ir: ApiIR): GeneratedKit {
  const files = viewKit(ir).files;
  const pyFiles = Object.keys(files).filter((path) => /^src\/[^/]+\/.+\.py$/.test(path)).map((path) => files[path]!);
  return { ir, ts: tsSdkSource(files), py: pySdkSource(files), ...agentSurfaces(files), ...(pyFiles.length ? { pyFiles } : {}) };
}

export function checkIncidentRule(rule: IncidentRule, kit: GeneratedKit): RuleVerdict {
  const src = `${kit.ts}\n${kit.py}\n${kit.cli}\n${kit.mcp}`;
  switch (rule.id) {
    case "IR-01":
      if (has(src, /for\s*\(\s*;\s*;\s*\)/) && !has(src, /attempt/)) return { id: rule.id, ok: false, detail: "unbounded retry" };
      if (has(kit.ts, /retry/) && !has(kit.ts, /headers\.get\(["']retry-after/i) && !has(kit.ts, /["']Retry-After["']/) && !has(kit.ts, /retryAfter:\s*["']retry-after["']/i)) {
        return { id: rule.id, ok: false, detail: "retries do not read Retry-After" };
      }
      return { id: rule.id, ok: true, detail: "bounded retry with header" };
    case "IR-02":
      if (has(withoutHasMoreFallback(src), /after\s*=\s*last|last_id|rows\.at\(-1\)|rows\[-1\]\.id|items\[-1\]|pathValue\(body, step\.id\)/)) return { id: rule.id, ok: false, detail: "last-id-as-after" };
      if (has(src, /class Next\b|HasMore\.from_dict|Next\.from_dict/)) return { id: rule.id, ok: false, detail: "pagination $ref became a model" };
      const lists = kit.ir.resources.flatMap((resource) => resource.operations.filter((op) => op.kind === "list" || op.pagination));
      if (lists.length && !has(kit.ts, /async \*paginate|async \*listAll|AsyncGenerator/) && !has(kit.py, /def paginate|def list_all|yield from/)) {
        return { id: rule.id, ok: false, detail: "list ops have no pager" };
      }
      return { id: rule.id, ok: true, detail: "cursor pager" };
    case "IR-03":
      if (has(kit.py, /=\s*"[^"]+",\s*$/m) && has(kit.py, /class \w+\(Enum\)/)) return { id: rule.id, ok: false, detail: "enum trailing-comma tuples" };
      if (has(src, /NUMBER_\d+|enumOneOf|1\s*\|\s*2\s*\|\s*4/)) return { id: rule.id, ok: false, detail: "enum name or bitwise serialize" };
      return { id: rule.id, ok: true, detail: "enums as values" };
    case "IR-04":
      if (has(src, /Multiple matches|firstMatch|first-match|useOneOfDiscriminatorLookup/)) return { id: rule.id, ok: false, detail: "first-match or empty lookup" };
      const discs = Object.values(kit.ir.schemas).filter((schema) => schema.kind === "union" && schema.discriminator);
      if (discs.length && !has(kit.ts, /discriminator|Literal\[/) && !JSON.stringify(kit.ts).includes("type")) {
        return { id: rule.id, ok: false, detail: "IR discriminator missing from types" };
      }
      return { id: rule.id, ok: true, detail: "thin JSON keeps variants" };
    case "IR-05":
      // A response model's to_dict dumps what the server set (exclude_unset keeps an explicit null there); a
      // request body that goes through exclude_unset or an unset sentinel is the wd-034 rewriter.
      if (has(src.replace(/def to_dict\(self\)[^\n]*\n(?:[ \t]+[^\n]*\n)*?[ \t]+return self\.model_dump\([^)\n]*\)/g, ""), /exclude_unset|stripEmptySlots|__SPEAKEASY_UNSET__/)) return { id: rule.id, ok: false, detail: "omit/null rewriter" };
      if (!has(kit.ts, /JSON\.stringify\((?:body|payload)\)/) || !has(kit.py, /json\.dumps\((?:body|without_not_given\(value\))/)) {
        return { id: rule.id, ok: false, detail: "body not dumped as JSON" };
      }
      return { id: rule.id, ok: true, detail: "dumps keep null and []" };
    case "IR-06":
      if (has(src, /ApiAttributeError|from_dict\(|uuid\.UUID|(?<!random)UUID\(/)) return { id: rule.id, ok: false, detail: "strict deser throw" };
      // The TypeScript client reads the body as text and parses it, so an empty 2xx resolves to nothing.
      if (!has(kit.ts, /response\.json\(\)|JSON\.parse\(/) || !has(kit.py, /json\.loads/)) return { id: rule.id, ok: false, detail: "no JSON parse" };
      return { id: rule.id, ok: true, detail: "raw JSON parse" };
    case "IR-07":
      // toISOString on a value already known to be a Date (an instanceof guard, or a Date built in place) is the date's
      // wire form; called on anything else it is wd-080.
      const unguardedIso = src.split("\n").some((line) => line.includes("toISOString()") && !/instanceof Date/.test(line) && !/new Date\([^;]*\)\.toISOString\(\)/.test(line));
      if (unguardedIso || has(src, /\[object Object\]|aiohttp.*data=|JSON\.stringify\(\s*new Set/)) {
        return { id: rule.id, ok: false, detail: "bad request encoding" };
      }
      if (has(kit.ts, /\$\{/) === false && kit.ir.resources.some((resource) => resource.operations.some((op) => op.pathParams.length))) {
        return { id: rule.id, ok: false, detail: "path params not substituted" };
      }
      return { id: rule.id, ok: true, detail: "JSON body and string path" };
    case "IR-08": {
      for (const [name, schema] of Object.entries(kit.ir.schemas)) {
        if (schema.kind !== "object") continue;
        if (!kit.ts.includes(name) && !kit.py.toLowerCase().includes(name.toLowerCase())) continue;
        for (const [field, fieldSchema] of Object.entries(schema.properties)) {
          if (fieldSchema.kind !== "any" && fieldSchema.kind !== "ref" && fieldSchema.nullable) {
            const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const match = kit.ts.match(new RegExp(`${escaped}(\\?)?:\\s*([^;\\n]+)`));
            if (!match || !/\| null\b/.test(match[2] ?? "")) {
              return { id: rule.id, ok: false, detail: `${name}.${field} missing null` };
            }
          }
          if (fieldSchema.kind === "string" && fieldSchema.enum) {
            for (const value of fieldSchema.enum) {
              if (!kit.ts.includes(JSON.stringify(value)) && !kit.py.includes(JSON.stringify(value))) {
                return { id: rule.id, ok: false, detail: `${name} missing enum ${value}` };
              }
            }
          }
        }
      }
      if (has(kit.ts, /:\s*never\b(?!\[)/) && kit.ir.resources.some((resource) => resource.operations.some((op) => op.body))) {
        return { id: rule.id, ok: false, detail: "body typed never" };
      }
      return { id: rule.id, ok: true, detail: "IR types present" };
    }
    case "IR-09": {
      const ops = kit.ir.resources.flatMap((resource) => resource.operations);
      const missing: string[] = [];
      for (const resource of kit.ir.resources) {
        if (!kit.ts.includes(resource.name) && !kit.ts.includes(`this.${resource.name}`)) missing.push(`ts:${resource.name}`);
        if (!kit.py.includes(resource.name) && !kit.py.includes(resource.name.replace(/-/g, "_"))) missing.push(`py:${resource.name}`);
        if (!kit.cli.includes(resource.name)) missing.push(`cli:${resource.name}`);
      }
      for (const op of ops) {
        if (!kit.mcp.includes(op.path)) missing.push(`mcp:${op.path}`);
      }
      const catalog = (kit.mcp.match(/"path":/g) ?? []).length;
      if (catalog !== ops.length) missing.push(`catalog ${catalog}!=${ops.length}`);
      return missing.length
        ? { id: rule.id, ok: false, detail: missing.slice(0, 6).join(" ") }
        : { id: rule.id, ok: true, detail: "surfaces match IR" };
    }
    case "IR-10":
      if (has(src, /ca_cert_data|PoolManager\(|from_dict\(|AnyOf\b/)) return { id: rule.id, ok: false, detail: "unsafe generated helper" };
      if ((kit.pyFiles ?? [kit.py]).some(lateFuture)) {
        return { id: rule.id, ok: false, detail: "late __future__" };
      }
      if (has(kit.ts, /\._delete\b|\bdelete\s*\(/) && has(kit.ts, /function _delete/)) return { id: rule.id, ok: false, detail: "reserved _delete" };
      if (has(kit.ts, /encoding_format:\s*["']base64["']/)) return { id: rule.id, ok: false, detail: "injected default" };
      return { id: rule.id, ok: true, detail: "loads without generator helpers" };
    default:
      return { id: rule.id, ok: false, detail: "no checker" };
  }
}

/** A Python file whose `from __future__` import comes after other code (only comments, blank lines and a docstring may precede it). */
function lateFuture(text: string): boolean {
  if (!text.includes("from __future__")) return false;
  const head = text.replace(/^(?:[ \t]*(?:#[^\n]*)?\n)*/, "").replace(/^(?:"""[\s\S]*?"""|'''[\s\S]*?''')[ \t]*\n(?:[ \t]*(?:#[^\n]*)?\n)*/, "");
  return !head.startsWith("from __future__");
}

export function scoreIncidentKit(ir: ApiIR): { kit: GeneratedKit; verdicts: RuleVerdict[] } {
  const kit = kitFrom(ir);
  return { kit, verdicts: INCIDENT_RULES.map((rule) => checkIncidentRule(rule, kit)) };
}

export function measureMi(verdicts: RuleVerdict[]): {
  expressible: number;
  blocked: number;
  mi: number;
  rules: number;
  rulesPass: number;
  rulePct: number;
} {
  const expressible = INCIDENT_CLASSES.filter((row) => row.klass === "codegen");
  const blocked = expressible.filter((row) => {
    const rule = INCIDENT_RULES.find((item) => item.id === row.rule);
    const verdict = verdicts.find((item) => item.id === row.rule);
    return Boolean(rule && verdict?.ok);
  }).length;
  const rulesPass = verdicts.filter((row) => row.ok).length;
  return {
    expressible: expressible.length,
    blocked,
    mi: expressible.length ? Math.round((1000 * blocked) / expressible.length) / 10 : 0,
    rules: verdicts.length,
    rulesPass,
    rulePct: verdicts.length ? Math.round((1000 * rulesPass) / verdicts.length) / 10 : 0,
  };
}

export function formatIncidentRules(
  verdicts: RuleVerdict[],
  mi: { expressible: number; blocked: number; mi: number; rules: number; rulesPass: number; rulePct: number },
): string {
  const lines = [
    `incident-rules ${INCIDENT_RULES_VERSION}`,
    `MI incidents ${mi.blocked}/${mi.expressible}  ${mi.mi}   rules ${mi.rulesPass}/${mi.rules}  ${mi.rulePct}`,
    "",
  ];
  for (const row of verdicts) {
    lines.push(`${row.ok ? "pass" : "fail"} ${row.id}  ${row.detail}`);
  }
  const excluded = INCIDENT_CLASSES.filter((row) => row.klass === "not_codegen");
  lines.push("", `excluded ${excluded.length}`);
  return `${lines.join("\n")}\n`;
}

export function formatIncidentReport(
  verdicts: RuleVerdict[],
  mi: { expressible: number; blocked: number; mi: number; rules: number; rulesPass: number; rulePct: number },
): string {
  const lines = [
    "# Incident rules",
    "",
    `Generated by ${INCIDENT_RULES_VERSION}. MI incidents is the share of codegen-expressible incidents blocked by a passing rule. MI rules is pass count over the ten rules.`,
    "",
    `MI incidents **${mi.mi}** (${mi.blocked} / ${mi.expressible}). MI rules **${mi.rulePct}** (${mi.rulesPass} / ${mi.rules}). ${INCIDENT_CLASSES.filter((row) => row.klass === "not_codegen").length} rows are out of the denominator.`,
    "",
    "## Rules",
    "",
    "| Rule | Statement | Incidents | Kit |",
    "| --- | --- | --- | --- |",
  ];
  for (const rule of INCIDENT_RULES) {
    const verdict = verdicts.find((row) => row.id === rule.id);
    lines.push(`| ${rule.id} | ${rule.statement} | ${rule.incidents.join(" ")} | ${verdict?.ok ? "pass" : "fail"} |`);
  }
  lines.push("", "## Excluded", "");
  for (const row of INCIDENT_CLASSES.filter((item) => item.klass === "not_codegen")) {
    lines.push(`- ${row.id}: ${row.reason}`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function writeIncidentReport(repo: string, ir: ApiIR): { mi: number; path: string } {
  const { verdicts } = scoreIncidentKit(ir);
  const mi = measureMi(verdicts);
  const dir = join(repo, "experiments/incidents");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "MI.md");
  writeFileSync(path, formatIncidentReport(verdicts, mi));
  if (!existsSync(path)) throw new Error("MI.md missing");
  return { mi: mi.mi, path };
}
