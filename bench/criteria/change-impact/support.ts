// Inputs and readers for the change-impact criteria. Own single-change pairs are Harbor plus one
// edit (each edit must match the spec exactly once, or the pair is reported stale). Labeled sets
// (singles, compile breaks, names, real pairs) come from bench/data/labels once B3 commits them.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SurfaceManifestV2 } from "../../../src/surface/manifest.js";
import type { RunContext } from "../../core/criterion.js";
import { dataPath, listFiles } from "../../core/paths.js";
import type { Subject } from "../../core/types.js";
import { harborSpec, jsonOf, labelsOf, runOnce } from "../check-engine/support.js";

export interface Pair {
  id: string;
  /** One line: what the head changes. */
  change: string;
  base: string;
  head: string;
  /** Own pairs only: request or response side, for the direction rows. */
  direction?: "request" | "response";
  /** Labeled singles only: the bucket (break, warn, safe, sdk-break). */
  bucket?: string;
  /** Labeled singles only: the oasdiff rules the pinned engine reports for this change, with the labeled severity. */
  oasdiff?: Array<{ rule: string; severity: string }>;
}

interface OwnEdit {
  id: string;
  change: string;
  find: string;
  replace: string;
  direction?: "request" | "response";
}

/** Harbor single-change edits, each a copy of a labeled change kind in the regrade (T05, T06, T10, T29, ...). */
export const OWN_EDITS: OwnEdit[] = [
  {
    id: "H05-required-query",
    change: "listOrders gets a new required query parameter region",
    find: "      parameters:\n        - name: cursor\n          in: query\n",
    replace: "      parameters:\n        - name: region\n          in: query\n          required: true\n          schema: { type: string }\n        - name: cursor\n          in: query\n",
    direction: "request",
  },
  {
    id: "H06-optional-query-removed",
    change: "listOrders loses its optional query parameter sort",
    find: "        - name: sort\n          in: query\n          schema: { type: string }\n",
    replace: "",
    direction: "request",
  },
  {
    id: "H10-required-body-field",
    change: "NewOrder gets a new required field currency",
    find: "    NewOrder:\n      type: object\n      required: [customer_id]\n      properties:\n        customer_id: { type: string }\n",
    replace: "    NewOrder:\n      type: object\n      required: [customer_id, currency]\n      properties:\n        customer_id: { type: string }\n        currency: { type: string }\n",
    direction: "request",
  },
  {
    id: "H29-operation-id-renamed",
    change: "listOrderItems is renamed listItemsOfOrder on the same method and path",
    find: "operationId: listOrderItems",
    replace: "operationId: listItemsOfOrder",
  },
  {
    id: "H08-response-field-now-required",
    change: "Customer.phone becomes required in responses",
    find: "      required: [id, email, name, created_at]\n",
    replace: "      required: [id, email, name, phone, created_at]\n",
    direction: "response",
  },
  {
    id: "H07-response-field-no-longer-required",
    change: "Order.created_at is no longer required in responses",
    find: "      required: [id, customer_id, status, total, created_at]\n",
    replace: "      required: [id, customer_id, status, total]\n",
    direction: "response",
  },
  {
    id: "H21-request-field-removed",
    change: "NewCustomer loses its optional field phone",
    find: "    NewCustomer:\n      type: object\n      required: [email, name]\n      properties:\n        email: { type: string, format: email }\n        name: { type: string }\n        phone: { type: string, nullable: true }\n",
    replace: "    NewCustomer:\n      type: object\n      required: [email, name]\n      properties:\n        email: { type: string, format: email }\n        name: { type: string }\n",
    direction: "request",
  },
];

/** Write the own pairs under dir. A stale edit (it no longer matches once) is returned in `stale`. */
export function ownPairs(ctx: RunContext, dir: string, ids?: readonly string[]): { pairs: Pair[]; stale: string[] } {
  const base = harborSpec(ctx);
  const text = readFileSync(base, "utf8");
  const pairs: Pair[] = [];
  const stale: string[] = [];
  mkdirSync(dir, { recursive: true });
  for (const edit of OWN_EDITS) {
    if (ids && !ids.includes(edit.id)) continue;
    if (text.split(edit.find).length !== 2) {
      stale.push(edit.id);
      continue;
    }
    const head = join(dir, `${edit.id}.yaml`);
    writeFileSync(head, text.replace(edit.find, edit.replace));
    pairs.push({ id: edit.id, change: edit.change, base, head, ...(edit.direction ? { direction: edit.direction } : {}) });
  }
  return { pairs, stale };
}

interface SinglesFile {
  schema?: string;
  /** Relative to bench/data/labels/wire/change-impact/. */
  base: string;
  cases: Array<{ id: string; change: string; bucket: string; spec: string; judged?: Array<{ kind?: string; note?: string; match?: { severity?: string } }> }>;
}

/** The labeled oasdiff rules of one single: the judged rows whose note names oasdiff, one per rule. */
function oasdiffRules(judged: SinglesFile["cases"][number]["judged"]): Array<{ rule: string; severity: string }> {
  const out = new Map<string, string>();
  for (const row of judged ?? []) if (row.kind && /^oasdiff\b/.test(row.note ?? "")) out.set(row.kind, row.match?.severity ?? "");
  return [...out].map(([rule, severity]) => ({ rule, severity }));
}

/** The 40 labeled single-change pairs (wire/change-impact/singles.json), with absolute paths. */
export function labeledSingles(ctx: RunContext): Pair[] | undefined {
  const file = labelsOf<SinglesFile>(ctx, "wire/change-impact/singles");
  if (!file) return undefined;
  const root = ctx.subject.kind === "fixture" ? join(ctx.subject.root, "labels", "wire", "change-impact") : dataPath(join("labels", "wire", "change-impact"));
  return file.cases.map((row) => ({ id: row.id, change: row.change, base: join(root, file.base), head: join(root, row.spec), bucket: row.bucket, oasdiff: oasdiffRules(row.judged) }));
}

/** pr-check --json on a pair (shared for the tool subject). */
export function prCheck(ctx: RunContext, pair: Pair) {
  return runOnce(ctx, "pr-check", [pair.head, "--base-spec", pair.base, "--json"], { timeoutMs: 300_000 });
}
export function bump(ctx: RunContext, pair: Pair) {
  return runOnce(ctx, "bump", [pair.head, "--base-spec", pair.base, "--json"], { timeoutMs: 300_000 });
}

export interface PrCheckDoc {
  verdict?: { conclusion?: string; title?: string };
  report?: { changes?: Array<{ id?: string; kind?: string; category?: string; operationId?: string; path?: string }> };
  impact?: { surfaces?: Array<{ surface: string; methods?: Array<{ name?: string; status?: string; breaking?: boolean; flags?: string[]; changeIds?: string[] }>; files?: unknown[] }> };
  comment?: string;
  annotations?: Array<{ title?: string; message?: string }>;
}
export function prCheckDoc(result: { stdout: string }): PrCheckDoc | undefined {
  const doc = jsonOf(result as never);
  return doc && typeof doc === "object" ? (doc as PrCheckDoc) : undefined;
}

/** "No API change", or a success that reports zero changes. */
export function saysNoChange(doc: PrCheckDoc | undefined, text: string): boolean {
  if (/no api change/i.test(text) || /no api change/i.test(doc?.verdict?.title ?? "") || /no api change/i.test(doc?.comment ?? "")) return true;
  return doc?.verdict?.conclusion === "success" && (doc.report?.changes?.length ?? 0) === 0;
}

/** Files of the two kits that hold code (not docs, records or manifests) and differ. */
export function codeDiff(a: Subject, b: Subject): string[] {
  const CODE = /\.(ts|mts|cts|mjs|cjs|js|py|go|json)$/;
  const SKIP = /(^|\/)(README|CHANGELOG|MAINTAINING|AGENTS|CLI|MCP|api)\.md$|lockstep\.lock|artifact-manifest|release-manifest|surface-manifest|ir\.json|\.bench-|llms|reference\//;
  const files = new Set([...listFiles(a.root), ...listFiles(b.root)].filter((file) => CODE.test(file) && !SKIP.test(file)));
  const out: string[] = [];
  for (const file of files) {
    const left = join(a.root, file);
    const right = join(b.root, file);
    if (!existsSync(left) || !existsSync(right)) out.push(file);
    else if (readFileSync(left, "utf8") !== readFileSync(right, "utf8")) out.push(file);
  }
  return out.sort();
}

/** Every name a kit's manifest gives a method, tool or flag, per surface. */
export function manifestNames(manifest: SurfaceManifestV2 | undefined): Record<"typescript" | "python" | "go" | "cli" | "mcp" | "flags", Set<string>> {
  const out = { typescript: new Set<string>(), python: new Set<string>(), go: new Set<string>(), cli: new Set<string>(), mcp: new Set<string>(), flags: new Set<string>() };
  for (const operation of manifest?.operations ?? []) {
    const row = operation as unknown as Record<string, Record<string, unknown> | undefined>;
    const ts = row.ts?.path as string[] | undefined;
    if (ts) {
      out.typescript.add(ts.join("."));
      out.mcp.add(ts.join("."));
    }
    const py = row.python?.path as string[] | undefined;
    if (py) out.python.add(py.join("."));
    if (row.go?.service && row.go?.method) out.go.add(`${String(row.go.service)}.${String(row.go.method)}`);
    const argv = row.cli?.argv as string[] | undefined;
    if (argv) out.cli.add(argv.join(" "));
    for (const flag of Object.values((row.cli?.flags as Record<string, string> | undefined) ?? {})) out.flags.add(flag);
    if (row.mcp?.tool) out.mcp.add(String(row.mcp.tool));
  }
  return out;
}

/** "client.customers.get" to "customers.get". */
export function bareName(name: string): string {
  return name.replace(/^(client|harbor|sdk)\./, "").trim();
}

/** Both kits of a pair from the build under test (tool subjects only). */
export async function pairKits(ctx: RunContext, pair: Pair): Promise<{ base: Subject; head: Subject }> {
  const [base, head] = await Promise.all([ctx.kit(`file:${pair.base}`), ctx.kit(`file:${pair.head}`)]);
  return { base, head };
}

/** For a fixture: canned kit file lists under <root>/kits/<pair>/{base,head}. */
export function fixtureKit(ctx: RunContext, pair: string, side: "base" | "head"): Subject | undefined {
  const dir = join(ctx.subject.root, "kits", pair, side);
  return existsSync(dir) ? ({ id: `s-${pair}-${side}`, kind: "kit", root: dir, real: false } as Subject) : undefined;
}

export function ensureDir(path: string): string {
  mkdirSync(dirname(path), { recursive: true });
  return path;
}
