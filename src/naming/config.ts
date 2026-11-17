import type { NameOverride, NamesConfig } from "./engine.js";
import { tsMemberIdent } from "./words.js";

const CRUD_ROLES = ["list", "get", "create", "update", "delete"] as const;
const IDENT = /^[A-Za-z][A-Za-z0-9]*$/;
const DOTTED = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/;

/**
 * Why `value` cannot be an explicit name, or nothing when it can. An explicit
 * name is emitted verbatim, so a value the TypeScript surface would have to
 * rewrite (`constructor`, `__proto__`, punctuation) is refused rather than
 * shipped under a spelling nobody asked for.
 */
export function explicitNameProblem(value: string, shape: "dotted" | "ident" = "dotted"): string | undefined {
  const pattern = shape === "dotted" ? DOTTED : IDENT;
  const expected = shape === "dotted" ? "a method or a dotted resource.method" : "one identifier";
  if (!pattern.test(value)) return `must be ${expected} of letters and digits, got ${JSON.stringify(value)}`;
  const bad = value.split(".").find((part) => tsMemberIdent(part) !== part);
  if (bad !== undefined) return `"${bad}" cannot be a TypeScript member as written (it would become "${tsMemberIdent(bad)}"), got ${JSON.stringify(value)}`;
  return undefined;
}

function fail(message: string): never {
  throw new Error(`lockstep.yaml names: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse the `names:` section of lockstep.yaml. A typo here would silently
 * leave a name unchanged, so every unknown key and every malformed name is
 * refused with the key that carries it.
 */
export function parseNamesConfig(raw: unknown): NamesConfig | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) fail("must be a mapping");
  const out: NamesConfig = {};
  for (const key of Object.keys(raw)) {
    if (!["nesting", "maxDepth", "verbs", "operations"].includes(key)) {
      fail(`unknown key "${key}"; expected nesting, maxDepth, verbs or operations`);
    }
  }
  if (raw.nesting !== undefined) {
    if (raw.nesting !== "flat" && raw.nesting !== "nested") fail(`nesting must be flat or nested, got ${JSON.stringify(raw.nesting)}`);
    out.nesting = raw.nesting;
  }
  if (raw.maxDepth !== undefined) {
    if (typeof raw.maxDepth !== "number" || !Number.isInteger(raw.maxDepth) || raw.maxDepth < 1) {
      fail(`maxDepth must be a whole number of at least 1, got ${JSON.stringify(raw.maxDepth)}`);
    }
    out.maxDepth = raw.maxDepth;
  }
  if (raw.verbs !== undefined) {
    if (!isRecord(raw.verbs)) fail("verbs must be a mapping of list, get, create, update, delete to a verb");
    const verbs: NonNullable<NamesConfig["verbs"]> = {};
    for (const [role, verb] of Object.entries(raw.verbs)) {
      if (!(CRUD_ROLES as readonly string[]).includes(role)) fail(`verbs.${role} is not one of ${CRUD_ROLES.join(", ")}`);
      if (typeof verb !== "string" || !IDENT.test(verb)) fail(`verbs.${role} must be one word, got ${JSON.stringify(verb)}`);
      verbs[role as (typeof CRUD_ROLES)[number]] = verb;
    }
    out.verbs = verbs;
  }
  if (raw.operations !== undefined) {
    if (!isRecord(raw.operations)) fail("operations must be a mapping of operationId or \"METHOD /path\" to a name");
    const operations: Record<string, string | NameOverride> = {};
    for (const [key, value] of Object.entries(raw.operations)) {
      if (typeof value === "string") {
        const problem = explicitNameProblem(value);
        if (problem) fail(`operations.${key} ${problem}`);
        operations[key] = value;
        continue;
      }
      if (!isRecord(value)) fail(`operations.${key} must be a name or a mapping with resource and method`);
      const override: NameOverride = {};
      for (const field of Object.keys(value)) {
        if (field !== "resource" && field !== "method") fail(`operations.${key}.${field} is not resource or method`);
      }
      if (value.resource !== undefined) {
        if (typeof value.resource !== "string") fail(`operations.${key}.resource must be a dotted name, got ${JSON.stringify(value.resource)}`);
        const problem = explicitNameProblem(value.resource);
        if (problem) fail(`operations.${key}.resource ${problem}`);
        override.resource = value.resource;
      }
      if (value.method !== undefined) {
        if (typeof value.method !== "string") fail(`operations.${key}.method must be one identifier, got ${JSON.stringify(value.method)}`);
        const problem = explicitNameProblem(value.method, "ident");
        if (problem) fail(`operations.${key}.method ${problem}`);
        override.method = value.method;
      }
      if (!override.resource && !override.method) fail(`operations.${key} sets neither resource nor method`);
      operations[key] = override;
    }
    out.operations = operations;
  }
  return out;
}
