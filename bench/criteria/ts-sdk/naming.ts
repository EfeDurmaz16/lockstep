// ts-sdk naming rows read from the shipped declarations through the TypeScript compiler (decl.ts):
// N3 the signature shape (path params positional and first, at most one params object for body and
// query, request options last) of every bound method; N4 the exported type names (no numeric suffix,
// no synthesized Body or ResponseResponse names), and for a subject that carries its generator, the
// same names after regenerating from the same spec.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import type { EvidenceRef } from "../../core/types.js";
import { kitSpec, regenerate } from "../mcp/regen.js";
import { fullest, isOptionsParam, readDeclarations, type SignatureShape } from "./decl.js";
import { ref } from "./refs.js";
import { tsPackage } from "./support.js";

const pathParamCount = (opKey: string): number => (opKey.split("#")[0]!.match(/\{[^}]+\}/g) ?? []).length;

/** What is wrong with one method's fullest signature, or undefined. */
function shapeProblem(opKey: string, signature: SignatureShape): { kind: "path" | "options" | "split"; text: string } | undefined {
  const params = signature.params.filter((param) => !param.rest);
  const paths = pathParamCount(opKey);
  for (let index = 0; index < paths; index += 1) {
    const param = params[index];
    if (!param || param.kind !== "primitive") return { kind: "path", text: `path parameter ${index + 1} of ${paths} is not a positional value (${param ? `${param.name}: ${param.type}` : "missing"})` };
  }
  const rest = params.slice(paths);
  const last = rest[rest.length - 1];
  if (!last || !isOptionsParam(last)) return { kind: "options", text: `the last argument is not the request options (${last ? `${last.name}: ${last.type.slice(0, 60)}` : "no argument after the path parameters"})` };
  const objects = rest.slice(0, -1);
  if (objects.some((param) => param.kind === "primitive")) return { kind: "path", text: `a scalar argument after the path parameters (${objects.find((param) => param.kind === "primitive")!.name})` };
  if (objects.length > 1) return { kind: "split", text: `${objects.length} parameter objects (${objects.map((param) => param.name).join(", ")}) instead of one` };
  return undefined;
}

export const n3 = defineCriterion({
  id: "ts-sdk/N3",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.anthropic("src/resources/models.ts", 24, "client.models.retrieve(modelID, params, options)"),
    ref.aip("aip/client-libraries/4232.md", undefined, "method signatures"),
    ref.stripe("README.md", 107, "stripe.customers.create(params, options)"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!tsPackage(ctx.subject)) return { na: "the manifest names no TypeScript entry" };
    return (ctx.subject.manifest?.operations ?? []).some((row) => row.ts?.kind === "ts") ? true : { na: "no operation has a TypeScript method" };
  },
  async run(ctx) {
    const rows = (ctx.subject.manifest?.operations ?? []).filter((row) => row.ts?.kind === "ts");
    const answer = await readDeclarations(ctx, { signatures: rows.map((row) => ({ key: row.key, path: (row.ts as { path: string[] }).path })) });
    if ("failed" in answer) return ctx.unknown(answer.failed);
    const problems: Array<{ key: string; kind: string; text: string }> = [];
    const unread: string[] = [];
    for (const row of rows) {
      const read = answer.signatures[row.key];
      if (!read || "error" in read) {
        unread.push(row.key);
        continue;
      }
      const problem = shapeProblem(row.key, fullest(read));
      if (problem) problems.push({ key: row.key, ...problem });
    }
    const evidence: EvidenceRef[] = [{ kind: "typecheck", summary: `${rows.length - unread.length} method signatures read from the declarations; ${problems.length} off the shape`, data: problems.slice(0, 12) }];
    if (unread.length * 2 > rows.length) return ctx.unknown(`${unread.length} of ${rows.length} bound methods could not be read from the declarations (${unread.slice(0, 3).join(", ")})`, evidence);
    if (unread.length) evidence.push({ kind: "typecheck", summary: `${unread.length} bound methods are not on the declared client type: ${unread.slice(0, 4).join(", ")}` });
    const hard = problems.filter((problem) => problem.kind !== "split");
    if (hard.length) return ctx.fail(`${hard.length} of ${rows.length} methods break the shape: ${hard.slice(0, 3).map((problem) => `${problem.key}: ${problem.text}`).join("; ")}`, evidence);
    if (problems.length || unread.length) {
      const parts = [problems.length ? `${problems.length} methods take body and query as separate objects (${problems.slice(0, 3).map((problem) => problem.key).join(", ")})` : "", unread.length ? `${unread.length} bound methods are not on the declared client type` : ""].filter(Boolean);
      return ctx.partial(`path parameters come first and options last; ${parts.join("; ")}`, evidence);
    }
    return ctx.pass(`all ${rows.length} methods take path parameters first, at most one params object, and the request options last`, evidence);
  },
  redFixtures: [
    {
      id: "options-first",
      describe: "a get method takes its request options before the path parameter",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/resources/customers.d.mts", "get(id: string, options?: RequestOptions): APIPromise<Customer>;", "get(options: RequestOptions | undefined, id: string): APIPromise<Customer>;", "options before the path parameter"));
      },
    },
  ],
});

/** The rubric's synthesized-name patterns: a numeric suffix, a Body name, a doubled Response, Request<digit>. */
const BAD_NAME: Array<[string, RegExp]> = [
  ["numeric suffix", /_\d+$/],
  ["Body name", /Body$/],
  ["doubled Response", /ResponseResponse/],
  ["numbered Request", /Request\d/],
];

/** Exported type names of every declaration file under a kit dir (export interface/type/class/enum and export { } lists). */
function declaredNames(dir: string): Set<string> {
  const out = new Set<string>();
  if (!existsSync(dir)) return out;
  for (const file of listFiles(dir).filter((name) => /\.d\.(m|c)?ts$/.test(name))) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const match of text.matchAll(/\bexport\s+(?:declare\s+)?(?:interface|type|class|enum|abstract\s+class)\s+([A-Za-z_$][\w$]*)/g)) out.add(match[1]!);
    for (const match of text.matchAll(/\bexport\s*(?:type\s*)?\{([^}]*)\}/g)) for (const part of match[1]!.split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop()!.trim();
      if (name) out.add(name);
    }
  }
  return out;
}

export const n4 = defineCriterion({
  id: "ts-sdk/N4",
  area: "ts-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.stripe("README.md", 112, "Stripe.CustomerCreateParams"),
    ref.openai("api.md", undefined, "ChatCompletionCreateParams"),
    ref.vercelSdk("README.md", 1420, "counterexample: CreateApiKeysResponseResponseBody"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return tsPackage(ctx.subject) ? true : { na: "the manifest names no TypeScript entry" };
  },
  async run(ctx) {
    const answer = await readDeclarations(ctx, { exports: { depth: 3, limit: 20_000 } });
    if ("failed" in answer) return ctx.unknown(answer.failed);
    const names = [...new Set((answer.exports?.names ?? []).map((entry) => entry.name))];
    if (names.length === 0) return ctx.unknown("the entry exports no type the reader could see");
    const bad = names.flatMap((name) => BAD_NAME.filter(([, pattern]) => pattern.test(name)).map(([why]) => ({ name, why })));
    const evidence: EvidenceRef[] = [{ kind: "typecheck", summary: `${names.length} exported type names${answer.exports?.truncated ? " (cut at 20000)" : ""}; ${bad.length} synthesized: ${bad.slice(0, 8).map((entry) => `${entry.name} (${entry.why})`).join(", ") || "none"}` }];

    // Stability: a subject that carries its generator is regenerated from the same spec; its exported
    // names must not move. A published package has no generator here to rerun, so that half does not apply.
    let churn: string[] | undefined;
    if (ctx.subject.lockstepCli && kitSpec(ctx.subject.root)) {
      const again = await regenerate(ctx, "n4-same-spec", () => undefined);
      if ("unknown" in again) return ctx.unknown(`regenerating from the same spec failed: ${again.unknown}`, evidence);
      const before = declaredNames(join(ctx.subject.root, "dist"));
      const after = declaredNames(join(again.dir, "dist"));
      churn = [...[...before].filter((name) => !after.has(name)).map((name) => `-${name}`), ...[...after].filter((name) => !before.has(name)).map((name) => `+${name}`)];
      evidence.push({ kind: "file", summary: `regenerated from the same spec: ${before.size} declared names before, ${after.size} after, ${churn.length} moved${churn.length ? `: ${churn.slice(0, 6).join(", ")}` : ""}` });
    } else evidence.push({ kind: "text", summary: "no generator ships with the subject, so name churn across regenerations does not apply" });

    if (bad.length * 20 > names.length) return ctx.fail(`${bad.length} of ${names.length} exported type names are synthesized: ${bad.slice(0, 4).map((entry) => entry.name).join(", ")}`, evidence);
    if (churn?.length) return ctx.fail(`${churn.length} exported names change when the same spec is regenerated: ${churn.slice(0, 4).join(", ")}`, evidence);
    if (bad.length) return ctx.partial(`${bad.length} of ${names.length} exported type names are synthesized: ${bad.slice(0, 4).map((entry) => entry.name).join(", ")}`, evidence);
    return ctx.pass(`none of ${names.length} exported type names is synthesized${churn ? ", and none moves when the same spec is regenerated" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "synthesized-names",
      describe: "the entry exports numbered, Body and doubled-Response type names",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const file = "dist/sdk/index.d.mts";
        const text = readFileSync(join(base.root, file), "utf8");
        return fx.mutate(
          base,
          replaceInFile(
            file,
            text,
            `${text}\nexport type Order_2 = import("./types.mjs").Order;\nexport type NewCustomerBody = import("./types.mjs").NewCustomer;\nexport type OrderResponseResponse = import("./types.mjs").Order;\nexport type Customer_2 = import("./types.mjs").Customer;\n`,
            "synthesized type names in the public surface",
          ),
        );
      },
    },
  ],
});
