// ts-sdk/N1 (buyer-first): the resource tree mirrors the API. Every operation is reachable as
// client.<resource>[.<sub>].<verb>() (checked by loading every binding into the real client), one
// collection of the API is never split across two sibling namespaces, and sub-resources sit under
// their parent's namespace.
import { parseOperationKey } from "../../../src/match/key.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion } from "../../core/criterion.js";
import { editJson } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";

/** "/v1/orders/{id}/items" gives "orders/items": holes and version segments dropped. */
export function collectionOf(path: string): string {
  return path
    .split("/")
    .filter((segment) => segment && !segment.startsWith("{") && !/^v\d+(beta\d*|alpha\d*)?$/i.test(segment) && !/^\d{4}-\d{2}(-\d{2})?$/.test(segment))
    .join("/");
}

type Manifest = { operations: Array<{ key: string; ts?: { path: string[] } }> };
const editTsPath = (key: string, path: string[]) => (value: unknown): unknown => {
  const row = (value as Manifest).operations.find((candidate) => candidate.key === key);
  if (row?.ts) row.ts.path = path;
  return value;
};

export const n1 = defineCriterion({
  id: "ts-sdk/N1",
  area: "ts-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("api.md", undefined, "client.chat.completions.create(...), client.beta.threads.runs.steps.list(...)"),
    ref.stripe("README.md", 107, "stripe.customers.create(params)"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!ctx.subject.manifest?.operations.some((row) => row.ts)) return { na: "the manifest has no TypeScript bindings" };
    return true;
  },
  async run(ctx) {
    const rows = ctx.subject.manifest!.operations.filter((row) => row.ts);
    const worker = await ctx.worker("ts");
    const loaded = await worker.load((ctx as OwnedRunContext).loadSpec("ts"));
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${rows.length - loaded.missing.length} of ${rows.length} bindings resolve on the constructed client` }];
    if (loaded.missing.length) {
      const names = loaded.missing.slice(0, 5).map((key) => `${key} as client.${rows.find((row) => row.key === key)?.ts?.path.join(".")}`);
      return ctx.fail(`${loaded.missing.length} operations are not reachable: ${names.join(", ")}`, evidence);
    }
    const byCollection = new Map<string, Set<string>>();
    for (const row of rows) {
      const parsed = parseOperationKey(row.key.split("#")[0]!);
      if (!parsed) continue;
      const collection = collectionOf(parsed.path);
      const namespace = row.ts!.path.slice(0, -1).join(".");
      if (!byCollection.has(collection)) byCollection.set(collection, new Set());
      byCollection.get(collection)!.add(namespace);
    }
    const splits = [...byCollection].filter(([, namespaces]) => namespaces.size > 1).map(([collection, namespaces]) => `${collection || "/"} in ${[...namespaces].map((name) => name || "client").join(" and ")}`);
    evidence.push({ kind: "text", summary: `${byCollection.size} collections; namespaces: ${[...byCollection].map(([collection, namespaces]) => `${collection || "/"}=${[...namespaces].join("|")}`).join(", ").slice(0, 400)}` });
    if (splits.length) return ctx.fail(`a collection is split across sibling namespaces: ${splits.slice(0, 4).join("; ")}`, evidence);
    const loose: string[] = [];
    // v2: one sub-collection may sit flat on its parent as a compound verb (Stripe's
    // customers.listPaymentMethods, Harbor's orders.listItems), but a collection two or more levels
    // below its root must nest at least one level (client.inboxes.threads.emails, not
    // client.inboxes.replyThreadEmail). v1 accepted any flattening; calibration against the TypeScript
    // regrade (Resend N1 PARTIAL, MEASURED with tsc; Harbor PASS) caught it.
    // A literal prefix every collection shares (/api/...) is not a level of the resource tree.
    const keys = [...byCollection.keys()].filter(Boolean).map((key) => key.split("/"));
    let shared = 0;
    while (keys.length > 1 && keys.every((key) => key.length > shared + 1 && key[shared] === keys[0]![shared])) shared += 1;
    for (const [collection, namespaces] of byCollection) {
      const segments = collection.split("/");
      const depth = segments.length - shared;
      let parentNs: Set<string> | undefined;
      for (let cut = segments.length - 1; cut > 0 && !parentNs; cut -= 1) parentNs = byCollection.get(segments.slice(0, cut).join("/"));
      const child = [...namespaces][0]!;
      const home = parentNs ? [...parentNs][0]! : undefined;
      if (home && !(child === home || child.startsWith(`${home}.`))) loose.push(`${collection} at client.${child || "(root)"}, not under client.${home}`);
      else if (depth >= 3 && child.split(".").filter(Boolean).length < depth - 1) loose.push(`${collection} is ${depth - 1} levels below its root but sits flat at client.${child || "(root)"}`);
    }
    if (loose.length) return ctx.partial(`every operation is reachable and no collection is split, but sub-resources do not nest: ${loose.slice(0, 4).join("; ")}`, evidence);
    return ctx.pass(`all ${rows.length} operations are reachable, each collection has one namespace and sub-resources nest`, evidence);
  },
  redFixtures: [
    {
      id: "collection-split",
      describe: "one operation of the orders collection is served from the customers namespace",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, editJson("surface-manifest.v2.json", editTsPath("GET /v1/orders/{id}", ["customers", "get"]), "serve GET /v1/orders/{id} from client.customers"));
      },
    },
    {
      id: "method-missing",
      describe: "an operation's method does not exist on the client",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, editJson("surface-manifest.v2.json", editTsPath("GET /v1/orders/{id}", ["orders", "fetchOneOrder"]), "point GET /v1/orders/{id} at a method the client lacks"));
      },
    },
  ],
});
