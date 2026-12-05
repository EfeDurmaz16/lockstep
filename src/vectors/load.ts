/**
 * Loading the vectors (design-pr6 4.8). A vector file is JSON under runtime/vectors/<dir>/, any depth: one
 * Vector, an array of them, or `{ "vectors": [...] }`. specs/ holds the fixture specs and pure/ the pure cases;
 * neither holds vectors. Every vector is checked here against the rules of runtime/vectors/schema.json and the
 * cross-file rules the schema cannot say (a unique id, the id's area, the spec file exists). A broken vector
 * throws: a run never starts on a catalog it cannot read.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ERROR_KINDS } from "../emit/contract.js";
import { parseOperationKey } from "../match/key.js";
import { isRecord } from "../source/json.js";
import { validateScript } from "../wirekit/index.js";
import { VECTOR_AREAS, VECTOR_TARGETS, type Vector, type VectorArea } from "./types.js";

export const VECTORS_DIR = "runtime/vectors";
export const VECTOR_SPECS_DIR = "runtime/vectors/specs";
export const VECTOR_PURE_DIR = "runtime/vectors/pure";
const NOT_VECTORS = new Set(["specs", "pure"]);
const SPEC_EXTENSIONS = [".yaml", ".yml", ".json"] as const;
const CALL_MODES = ["call", "iterate", "stream", "raw"] as const;
const VECTOR_KEYS = new Set(["id", "area", "title", "spec", "opKey", "call", "client", "config", "script", "secondScript", "expect", "expectWhenMinting", "targets", "covers"]);
const EXPECT_KEYS = new Set(["attempts", "requests", "result", "error", "timing", "sameHeaderAcrossAttempts", "secondOriginRequests"]);

export class VectorLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VectorLoadError";
  }
}

/** The fixture spec file of `spec` (runtime/vectors/specs/<spec>.yaml, .yml or .json). Throws when there is none. */
export function vectorSpecPath(packageRootDir: string, spec: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(spec)) throw new VectorLoadError(`vector spec name ${JSON.stringify(spec)} must be lower-case letters, digits and dashes`);
  for (const extension of SPEC_EXTENSIONS) {
    const path = join(packageRootDir, VECTOR_SPECS_DIR, `${spec}${extension}`);
    if (existsSync(path)) return path;
  }
  throw new VectorLoadError(`no fixture spec ${spec} under ${VECTOR_SPECS_DIR} (tried ${SPEC_EXTENSIONS.join(", ")})`);
}

/** The fixture spec names on disk, sorted. */
export function vectorSpecNames(packageRootDir: string): string[] {
  const dir = join(packageRootDir, VECTOR_SPECS_DIR);
  if (!existsSync(dir)) return [];
  const names = new Set<string>();
  for (const file of readdirSync(dir)) {
    const extension = SPEC_EXTENSIONS.find((ext) => file.endsWith(ext));
    if (extension) names.add(file.slice(0, -extension.length));
  }
  return [...names].sort();
}

function vectorFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string, top: boolean): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (top && NOT_VECTORS.has(name)) continue;
        walk(path, false);
      } else if (name.endsWith(".json") && !(top && name === "schema.json")) out.push(path);
    }
  };
  walk(root, true);
  return out;
}


function stringRecord(value: unknown, allowNull: boolean): boolean {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string" || (allowNull && item === null));
}

function checkExpect(value: unknown, where: string, errors: string[]): void {
  if (!isRecord(value)) {
    errors.push(`${where} must be an object`);
    return;
  }
  for (const key of Object.keys(value)) if (!EXPECT_KEYS.has(key)) errors.push(`${where}.${key} is not an expectation`);
  if (value.attempts !== undefined && !(Number.isInteger(value.attempts) && (value.attempts as number) >= 0)) errors.push(`${where}.attempts must be a non-negative integer`);
  if (value.requests !== undefined) {
    if (!Array.isArray(value.requests)) errors.push(`${where}.requests must be an array`);
    else value.requests.forEach((request, index) => {
      const at = `${where}.requests[${index}]`;
      if (!isRecord(request)) return void errors.push(`${at} must be an object`);
      if (request.query !== undefined && !(isRecord(request.query) && Object.values(request.query).every((item) => item === null || typeof item === "string" || (Array.isArray(item) && item.every((part) => typeof part === "string"))))) {
        errors.push(`${at}.query must map names to a string, a string array or null`);
      }
      if (request.headers !== undefined) {
        if (!stringRecord(request.headers, true)) errors.push(`${at}.headers must map names to a string or null`);
        else if (Object.keys(request.headers as Record<string, unknown>).some((name) => name !== name.toLowerCase())) errors.push(`${at}.headers names must be lower case`);
      }
      if (request.body !== undefined) {
        const body = request.body;
        const kinds = isRecord(body) ? Object.keys(body) : [];
        if (kinds.length !== 1 || !["json", "text", "form", "multipart", "empty"].includes(kinds[0]!)) errors.push(`${at}.body must have exactly one of json, text, form, multipart, empty`);
      }
    });
  }
  if (value.error !== undefined) {
    const error = value.error;
    if (!isRecord(error) || !(ERROR_KINDS as readonly unknown[]).includes(error.kind)) errors.push(`${where}.error.kind must be one of ${ERROR_KINDS.join(", ")}`);
  }
  if (value.result !== undefined && !isRecord(value.result)) errors.push(`${where}.result must be an object`);
  if (value.timing !== undefined && !isRecord(value.timing)) errors.push(`${where}.timing must be an object`);
  if (value.sameHeaderAcrossAttempts !== undefined && !(isRecord(value.sameHeaderAcrossAttempts) && typeof value.sameHeaderAcrossAttempts.name === "string")) {
    errors.push(`${where}.sameHeaderAcrossAttempts needs a name`);
  }
  if (value.secondOriginRequests !== undefined && !(Number.isInteger(value.secondOriginRequests) && (value.secondOriginRequests as number) >= 0)) {
    errors.push(`${where}.secondOriginRequests must be a non-negative integer`);
  }
}

/** The errors of one vector value, [] when it is valid. Exported for tests and for the authors' own checks. */
export function vectorErrors(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) return ["a vector must be a JSON object"];
  const id = typeof value.id === "string" ? value.id : "<no id>";
  const at = (field: string): string => `${id}: ${field}`;
  for (const key of Object.keys(value)) if (!VECTOR_KEYS.has(key)) errors.push(at(`${key} is not a vector field`));
  if (typeof value.id !== "string" || !/^[a-z]+\/[a-z0-9][a-z0-9.-]*$/.test(value.id)) errors.push(at("id must be <area>/<slug> in lower case"));
  if (!(VECTOR_AREAS as readonly unknown[]).includes(value.area)) errors.push(at(`area must be one of ${VECTOR_AREAS.join(", ")}`));
  else if (typeof value.id === "string" && !value.id.startsWith(`${value.area as string}/`)) errors.push(at(`id must start with its area ${value.area as string}/`));
  if (typeof value.title !== "string" || !value.title.trim()) errors.push(at("title must be a sentence"));
  if (typeof value.spec !== "string" || !value.spec) errors.push(at("spec must name a file under runtime/vectors/specs"));
  if (typeof value.opKey !== "string" || !parseOperationKey(value.opKey)) errors.push(at("opKey must be an operation key such as \"GET /v1/items\""));
  if (!isRecord(value.call)) errors.push(at("call must be an object"));
  else {
    const call = value.call;
    if (call.mode !== undefined && !(CALL_MODES as readonly unknown[]).includes(call.mode)) errors.push(at(`call.mode must be one of ${CALL_MODES.join(", ")}`));
    if (call.limit !== undefined && !(Number.isInteger(call.limit) && (call.limit as number) >= 0)) errors.push(at("call.limit must be a non-negative integer"));
    if (call.args !== undefined) {
      if (!isRecord(call.args)) errors.push(at("call.args must be an object"));
      else for (const slot of ["path", "query", "cookies"] as const) {
        if (call.args[slot] !== undefined && !isRecord(call.args[slot])) errors.push(at(`call.args.${slot} must be an object`));
      }
      if (isRecord(call.args) && call.args.headers !== undefined && !stringRecord(call.args.headers, false)) errors.push(at("call.args.headers must map names to strings"));
    }
    if (call.options !== undefined && !isRecord(call.options)) errors.push(at("call.options must be an object"));
  }
  if (value.client !== undefined) {
    const client = value.client;
    if (!isRecord(client)) errors.push(at("client must be an object"));
    else {
      if (client.credentials !== undefined && !stringRecord(client.credentials, false)) errors.push(at("client.credentials must map names to strings"));
      if (client.env !== undefined && !stringRecord(client.env, true)) errors.push(at("client.env must map names to a string or null"));
      if (client.options !== undefined && !isRecord(client.options)) errors.push(at("client.options must be an object"));
    }
  }
  if (value.config !== undefined) {
    const config = value.config;
    if (!isRecord(config)) errors.push(at("config must be an object"));
    else {
      if (config.authFallback !== undefined && config.authFallback !== "bearer" && config.authFallback !== "none") errors.push(at("config.authFallback must be bearer or none"));
      if (config.sdk !== undefined && !isRecord(config.sdk)) errors.push(at("config.sdk must be an object"));
    }
  }
  for (const field of ["script", "secondScript"] as const) {
    if (field === "secondScript" && value[field] === undefined) continue;
    const checked = validateScript(value[field]);
    if (!checked.ok) errors.push(...checked.errors.map((error) => at(`${field}: ${error}`)));
  }
  checkExpect(value.expect, at("expect"), errors);
  if (value.expectWhenMinting !== undefined) checkExpect(value.expectWhenMinting, at("expectWhenMinting"), errors);
  if (value.targets !== undefined && !(Array.isArray(value.targets) && value.targets.length > 0 && value.targets.every((target) => (VECTOR_TARGETS as readonly unknown[]).includes(target)))) {
    errors.push(at(`targets must list some of ${VECTOR_TARGETS.join(", ")}`));
  }
  if (value.covers !== undefined && !(Array.isArray(value.covers) && value.covers.every((row) => typeof row === "string" && row.includes("/")))) {
    errors.push(at("covers must list rubric rows (ts-sdk/S1) or divergence rows (div/3)"));
  }
  return errors;
}

function entriesOf(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (isRecord(parsed) && Array.isArray(parsed.vectors) && Object.keys(parsed).every((key) => key === "vectors" || key === "$schema")) return parsed.vectors;
  return [parsed];
}

/** Every vector under runtime/vectors, sorted by id. Throws on a schema error, a duplicate id or a missing spec. */
export function loadVectors(packageRootDir: string, filter?: { areas?: readonly VectorArea[]; ids?: readonly string[] }): Vector[] {
  const root = join(packageRootDir, VECTORS_DIR);
  const errors: string[] = [];
  const seen = new Map<string, string>();
  const vectors: Vector[] = [];
  for (const file of vectorFiles(root)) {
    const rel = relative(packageRootDir, file);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      errors.push(`${rel}: not JSON (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    for (const entry of entriesOf(parsed)) {
      const found = vectorErrors(entry);
      if (found.length) {
        errors.push(...found.map((error) => `${rel}: ${error}`));
        continue;
      }
      const vector = entry as Vector;
      const earlier = seen.get(vector.id);
      if (earlier) {
        errors.push(`${rel}: ${vector.id} is also defined in ${earlier}`);
        continue;
      }
      seen.set(vector.id, rel);
      try {
        vectorSpecPath(packageRootDir, vector.spec);
      } catch (error) {
        errors.push(`${rel}: ${vector.id}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      vectors.push(vector);
    }
  }
  if (errors.length) throw new VectorLoadError(`${errors.length} vector ${errors.length === 1 ? "error" : "errors"}:\n${errors.map((line) => `  ${line}`).join("\n")}`);
  const ids = filter?.ids?.length ? new Set(filter.ids) : undefined;
  if (ids) {
    const unknown = [...ids].filter((id) => !seen.has(id));
    if (unknown.length) throw new VectorLoadError(`no vector with id ${unknown.join(", ")}`);
  }
  const areas = filter?.areas?.length ? new Set(filter.areas) : undefined;
  return vectors
    .filter((vector) => (!ids || ids.has(vector.id)) && (!areas || areas.has(vector.area)))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
