import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ApiIR, Operation, Resource, Schema } from "./ir.js";
import { resolveSchema } from "./schema.js";
import {
  buildLockfile,
  hashSource,
  operationUnitKey,
  type LockDocs,
  type Lockfile,
} from "./lockfile.js";
import { generateSurfaces } from "./generate.js";
import type { NamingOverlay } from "./client/names/overlay.js";

export const POLISH_VERSION = "1";
export const POLISH_MODEL_ID = "lockstep-operator";
export const POLISH_PROMPT = [
  "Improve only doc comments and descriptions.",
  "Use the IR. Do not change signatures, types, names, bodies, or file layout.",
  "Do not use competitor source, comments, or documentation prose.",
].join(" ");
export const POLISH_PROMPT_HASH = hashSource(POLISH_PROMPT);

export const HOUSE_ERROR_NAMES = [
  "ApiError",
  "AuthenticationError",
  "RateLimitError",
  "BadRequestError",
  "TimeoutError",
  "NotFoundError",
  "ConflictError",
] as const;

export interface PolishProposal {
  key: string;
  docs: LockDocs;
}

export interface PolishRejection {
  key: string;
  rule: "extra-keys" | "unknown-term" | "vendor-string" | "signature" | "empty";
  detail: string;
}

export interface PolishResult {
  lock: Lockfile;
  rejections: PolishRejection[];
  accepted: number;
  noop: boolean;
}

const SHORT_PHRASE_WORDS = 4;

export function schemaFieldNames(schema: Schema, schemas: Record<string, Schema>): string[] {
  const resolved = resolveSchema(schema, schemas);
  if (resolved.kind === "array") return schemaFieldNames(resolved.items, schemas);
  if (resolved.kind !== "object") return [];
  const names = Object.keys(resolved.properties);
  for (const value of Object.values(resolved.properties)) {
    const inner = resolveSchema(value, schemas);
    if (inner.kind === "array") {
      const item = resolveSchema(inner.items, schemas);
      if (item.kind === "object") names.push(...Object.keys(item.properties));
    } else if (inner.kind === "object") {
      names.push(...Object.keys(inner.properties));
    }
  }
  return [...new Set(names)];
}

export function collectIrTerms(api: ApiIR, op: Operation, resource: Resource): Set<string> {
  const terms = new Set<string>([
    ...HOUSE_ERROR_NAMES,
    op.id,
    op.name,
    op.kind,
    op.method,
    resource.name,
    resource.singular,
    "body",
    "query",
    "headers",
    "cookies",
    "opts",
    "id",
  ]);
  for (const param of [...op.pathParams, ...op.queryParams, ...op.headerParams, ...op.cookieParams]) {
    terms.add(param.name);
  }
  if (op.body) for (const name of schemaFieldNames(op.body, api.schemas)) terms.add(name);
  for (const name of schemaFieldNames(op.success, api.schemas)) terms.add(name);
  for (const name of Object.keys(api.schemas)) terms.add(name);
  return terms;
}

export function mentionedTerms(docs: LockDocs): string[] {
  const text = [
    docs.summary,
    docs.description,
    docs.returns,
    docs.example,
    ...Object.entries(docs.params ?? {}).flatMap(([name, value]) => [name, value]),
  ]
    .filter((value): value is string => Boolean(value))
    .join("\n");
  const found = new Set<string>(Object.keys(docs.params ?? {}));
  for (const match of text.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)`/g)) {
    if (match[1]) found.add(match[1]);
  }
  for (const match of text.matchAll(/\b([A-Z][A-Za-z0-9]+Error)\b/g)) {
    if (match[1]) found.add(match[1]);
  }
  for (const match of text.matchAll(/@param\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (match[1]) found.add(match[1]);
  }
  return [...found];
}

export function unknownIrTerms(docs: LockDocs, allowed: Set<string>): string[] {
  return mentionedTerms(docs).filter((term) => !allowed.has(term));
}

export function docsText(docs: LockDocs): string {
  return [docs.summary, docs.description, docs.returns, docs.example, ...Object.values(docs.params ?? {})]
    .filter((value): value is string => Boolean(value))
    .join("\n");
}

export function vendorHit(docs: LockDocs, phrases: string[]): string | undefined {
  const blob = docsText(docs);
  for (const phrase of phrases) {
    const words = phrase.trim().split(/\s+/).filter(Boolean);
    if (words.length <= SHORT_PHRASE_WORDS) continue;
    if (blob.includes(phrase)) return phrase;
  }
  return undefined;
}

export function extractCommentPhrases(source: string): string[] {
  const blocks = [...source.matchAll(/\/\*\*([\s\S]*?)\*\//g)].map((match) =>
    (match[1] ?? "")
      .split("\n")
      .map((line) => line.replace(/^\s*\*\s?/, "").trim())
      .filter((line) => line && !line.startsWith("@") && line !== "/")
      .join(" "),
  );
  return blocks.filter((block) => block.split(/\s+/).length > SHORT_PHRASE_WORDS);
}

export function collectVendorPhrases(roots: string[]): string[] {
  const phrases = new Set<string>();
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || !existsSync(dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!/\.(ts|tsx|js|d\.ts|md)$/.test(entry.name)) continue;
      try {
        for (const phrase of extractCommentPhrases(readFileSync(full, "utf8"))) phrases.add(phrase);
      } catch {
        // skip unreadable files
      }
    }
  };
  for (const root of roots) walk(root, 0);
  return [...phrases];
}

export function stripTsProse(source: string): string {
  return source.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\n{3,}/g, "\n\n");
}

export function stripPyProse(source: string): string {
  return source.replace(/"""[\s\S]*?"""/g, '""').replace(/\n{3,}/g, "\n\n");
}

export function proseOnlyDiff(before: string, after: string, kind: "ts" | "py" = "ts"): string | undefined {
  const left = kind === "ts" ? stripTsProse(before) : stripPyProse(before);
  const right = kind === "ts" ? stripTsProse(after) : stripPyProse(after);
  return left === right ? undefined : "non-prose bytes changed";
}

export function parseProposal(raw: unknown, keyHint?: string): { proposal?: PolishProposal; rejection?: PolishRejection } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { rejection: { key: keyHint ?? "unknown", rule: "empty", detail: "proposal must be an object" } };
  }
  const rec = raw as Record<string, unknown>;
  const extra = Object.keys(rec).filter((key) => key !== "key" && key !== "docs");
  const key = typeof rec.key === "string" ? rec.key : keyHint ?? "unknown";
  if (extra.length) {
    return { rejection: { key, rule: "extra-keys", detail: `forbidden keys ${extra.join(", ")}` } };
  }
  if (typeof rec.key !== "string" || !rec.docs || typeof rec.docs !== "object" || Array.isArray(rec.docs)) {
    return { rejection: { key, rule: "empty", detail: "proposal needs key and docs" } };
  }
  const docs = rec.docs as Record<string, unknown>;
  const params =
    docs.params && typeof docs.params === "object" && !Array.isArray(docs.params)
      ? Object.fromEntries(
          Object.entries(docs.params as Record<string, unknown>).filter(([, value]) => typeof value === "string") as Array<
            [string, string]
          >,
        )
      : undefined;
  return {
    proposal: {
      key: rec.key,
      docs: {
        summary: typeof docs.summary === "string" ? docs.summary : undefined,
        description: typeof docs.description === "string" ? docs.description : undefined,
        params,
        returns: typeof docs.returns === "string" ? docs.returns : undefined,
        example: typeof docs.example === "string" ? docs.example : undefined,
      },
    },
  };
}

export function draftPolishDocs(api: ApiIR, op: Operation, resource: Resource): LockDocs {
  const fields = schemaFieldNames(op.success, api.schemas);
  const bodyFields = op.body ? schemaFieldNames(op.body, api.schemas) : [];
  const params: Record<string, string> = {};
  for (const param of op.pathParams) {
    params[param.name] = param.description?.trim() || `${resource.singular} ${param.name} in the path.`;
  }
  if (op.body && op.method !== "get") {
    const required = op.body.kind === "object" ? op.body.required : [];
    params.body = bodyFields.length
      ? `Body fields ${bodyFields.join(", ")}${required.length ? `; required ${required.join(", ")}` : ""}.`
      : "JSON request body.";
  }
  if (op.queryParams.length) {
    params.query = `Query fields ${op.queryParams.map((param) => param.name).join(", ")}.`;
  }
  const write =
    op.kind === "create"
      ? `Create writes a new ${resource.singular} and returns it.`
      : op.kind === "update"
        ? `Update changes the ${resource.singular} and returns it.`
        : op.kind === "delete"
          ? `Delete removes the ${resource.singular}.`
          : undefined;
  const errors = "Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.";
  return {
    summary: op.summary ?? op.name,
    description: [op.description, write, errors].filter((value): value is string => Boolean(value?.trim())).join(" "),
    params,
    returns: fields.length ? `Returns ${fields.join(", ")}.` : (op.successDescription ?? "The operation response."),
  };
}

export function draftProposals(api: ApiIR): PolishProposal[] {
  const out: PolishProposal[] = [];
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      out.push({
        key: operationUnitKey(op.method, op.path, op.id),
        docs: draftPolishDocs(api, op, resource),
      });
    }
  }
  return out;
}

function findOp(api: ApiIR, key: string): { op: Operation; resource: Resource } | undefined {
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      if (operationUnitKey(op.method, op.path, op.id) === key) return { op, resource };
    }
  }
  return undefined;
}

function sameDocs(left?: LockDocs, right?: LockDocs): boolean {
  return JSON.stringify(left ?? {}) === JSON.stringify(right ?? {});
}

export function applyPolish(
  api: ApiIR,
  proposals: unknown[],
  options?: { lockfile?: Lockfile; vendorPhrases?: string[]; naming?: NamingOverlay },
): PolishResult {
  const rejections: PolishRejection[] = [];
  const accepted: PolishProposal[] = [];
  for (const raw of proposals) {
    const parsed = parseProposal(raw);
    if (parsed.rejection) {
      rejections.push(parsed.rejection);
      continue;
    }
    const proposal = parsed.proposal!;
    const found = findOp(api, proposal.key);
    if (!found) {
      rejections.push({ key: proposal.key, rule: "unknown-term", detail: "operation is not in the IR" });
      continue;
    }
    const unknown = unknownIrTerms(proposal.docs, collectIrTerms(api, found.op, found.resource));
    if (unknown.length) {
      rejections.push({ key: proposal.key, rule: "unknown-term", detail: unknown.join(", ") });
      continue;
    }
    const hit = vendorHit(proposal.docs, options?.vendorPhrases ?? []);
    if (hit) {
      rejections.push({ key: proposal.key, rule: "vendor-string", detail: "reproduced a vendor phrase" });
      continue;
    }
    if (!docsText(proposal.docs).trim()) {
      rejections.push({ key: proposal.key, rule: "empty", detail: "docs are empty" });
      continue;
    }
    accepted.push(proposal);
  }

  const base = buildLockfile(api, { naming: options?.naming, lockfile: options?.lockfile });
  const next: Lockfile = {
    format: base.format,
    polishVersion: POLISH_VERSION,
    modelId: POLISH_MODEL_ID,
    promptHash: POLISH_PROMPT_HASH,
    units: { ...base.units },
  };
  let changed = false;
  for (const proposal of accepted) {
    const unit = next.units[proposal.key];
    if (!unit || unit.kind !== "operation") continue;
    if (!sameDocs(unit.docs, proposal.docs) || unit.polishVersion !== POLISH_VERSION) changed = true;
    next.units[proposal.key] = {
      ...unit,
      docs: proposal.docs,
      polishVersion: POLISH_VERSION,
      modelId: POLISH_MODEL_ID,
      promptHash: POLISH_PROMPT_HASH,
    };
  }

  const before = generateSurfaces(api, { lockfile: options?.lockfile ?? base, naming: options?.naming });
  const after = generateSurfaces(api, { lockfile: next, naming: options?.naming });
  const tsBreak = proseOnlyDiff(before.files["sdk.ts"] ?? "", after.files["sdk.ts"] ?? "", "ts");
  const pyBreak = proseOnlyDiff(before.files["sdk.py"] ?? "", after.files["sdk.py"] ?? "", "py");
  if (tsBreak || pyBreak) {
    rejections.push({
      key: "*",
      rule: "signature",
      detail: tsBreak ?? pyBreak ?? "non-prose bytes changed",
    });
    return { lock: base, rejections, accepted: 0, noop: true };
  }

  const noop = !changed && next.promptHash === (options?.lockfile?.promptHash ?? "") && !accepted.length
    ? true
    : !changed && options?.lockfile?.promptHash === POLISH_PROMPT_HASH && options.lockfile.polishVersion === POLISH_VERSION;
  return {
    lock: next,
    rejections,
    accepted: accepted.length,
    noop: Boolean(noop && options?.lockfile && JSON.stringify(options.lockfile.units) === JSON.stringify(next.units)),
  };
}

export function polishApi(
  api: ApiIR,
  options?: { lockfile?: Lockfile; proposals?: unknown[]; vendorPhrases?: string[] },
): PolishResult {
  const proposals = options?.proposals ?? draftProposals(api);
  return applyPolish(api, proposals, { lockfile: options?.lockfile, vendorPhrases: options?.vendorPhrases });
}

export function formatPolishReview(result: PolishResult, before?: Lockfile): string {
  const lines = [
    `polish accepted ${result.accepted}${result.noop ? " (no-op)" : ""}`,
    `rejections ${result.rejections.length}`,
  ];
  for (const item of result.rejections) {
    lines.push(`  ${item.rule} ${item.key}: ${item.detail}`);
  }
  if (before) {
    for (const [key, unit] of Object.entries(result.lock.units)) {
      if (unit.kind !== "operation") continue;
      const prev = before.units[key];
      if (JSON.stringify(prev?.docs) === JSON.stringify(unit.docs)) continue;
      lines.push(key);
      if (unit.docs?.returns) lines.push(`  returns: ${unit.docs.returns}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

