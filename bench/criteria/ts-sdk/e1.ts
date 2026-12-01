// ts-sdk/E1 (buyer-first): typed error classes by status. One base class; a subclass each for 400, 401,
// 403, 404, 409, 422, 429 and 5xx; connection, timeout and user-abort classes; an unknown status falls
// back to the base. Each status is scripted on the recording server; a probe adapter reports the
// thrown error's prototype chain, so "instanceof the base" is read from the real object.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { OpBinding } from "../../../src/wirekit/index.js";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { writeProbeAdapter, type ProbeOutcome, type ProbeSpec } from "./support.js";

const STATUSES = [400, 401, 403, 404, 409, 422, 429, 500] as const;
const UNKNOWN_STATUS = 418;
const GENERIC = new Set(["Error", "TypeError", "DOMException", "Object", "?"]);

export const e1 = defineCriterion({
  id: "ts-sdk/E1",
  area: "ts-sdk",
  // v2: the probe adapter constructs the client as the subject is built (its own construct adapter when
  // it has one) instead of new Client({ baseUrl }); the gold control caught v1 building stripe-node with
  // an object for its key, so every scripted status came back as an authentication error.
  // v4: red fixtures mutate the native runtime of PR 6, or a legacy kit's modules where no native runtime is vendored; run() unchanged.
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/core/error.ts", 70, "status to class: if (status === 429) return new RateLimitError(...)"),
    ref.openai("README.md", 402, "status code to error class table"),
    ref.stripe("src/Error.ts", 13, "generateV1Error"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!ctx.role("get") && !ctx.role("list")) return { na: "the API has no get or list operation to call" };
    return true;
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const binding = ctx.subject.manifest?.operations.find((row) => row.key === role.opKey)?.ts;
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const probes: Record<string, ProbeSpec> = { "probe:call": { binding }, "probe:abort": { binding, abort: true } };
    const adapter = writeProbeAdapter(ctx.scratch, probes, ctx.subject);
    const bindings: Record<string, OpBinding> = { "probe:call": { kind: "adapter" }, "probe:abort": { kind: "adapter" } };
    const worker = await ctx.worker("ts", { adapter, bindings });
    const evidence: EvidenceRef[] = [];
    const probe = async (respond: Parameters<typeof role.error>[0] | "reset" | "hang" | "abort"): Promise<ProbeOutcome> => {
      const options = { maxRetries: 0, ...(respond === "hang" ? { timeoutMs: 400 } : {}) };
      const step =
        respond === "reset"
          ? { match: role.match, fault: { kind: "reset" as const }, faultOn: [0, 1, 2, 3], respond: [role.ok()] }
          : respond === "hang"
            ? { match: role.match, fault: { kind: "hang" as const, ms: 5_000 }, faultOn: [0, 1, 2, 3], respond: [role.ok()] }
            : respond === "abort"
              ? { match: role.match, respond: [role.ok()] }
              : { match: role.match, respond: [role.error(respond, { requestId: `req_${respond}`, retryAfterS: 0 })] };
      const result = await worker.call(respond === "abort" ? "probe:abort" : "probe:call", role.args, "call", { script: { steps: [step] }, options });
      if (result.outcome.kind !== "value") return { ok: false, name: result.outcome.error.className, message: result.outcome.error.message, chain: [] };
      return result.outcome.value as ProbeOutcome;
    };

    const fallback = await probe(UNKNOWN_STATUS);
    const fallbackName = fallback.ok ? undefined : fallback.name;
    evidence.push({ kind: "result", summary: `${UNKNOWN_STATUS} -> ${fallback.ok ? "no error" : `${fallback.name} (chain ${(fallback.chain ?? []).join(" < ")})`}` });
    if (!fallbackName || GENERIC.has(fallbackName)) return ctx.fail(`an unknown status (${UNKNOWN_STATUS}) throws ${fallbackName ?? "nothing"}, not an SDK error class`, evidence);

    // v2: the base is the SDK's root error class, the nearest class in the unknown status's chain that
    // every status error extends. An SDK whose unknown-status class is a catch-all beside the status
    // classes (stripe-node: StripeAPIError beside StripeInvalidRequestError, both StripeError) still has
    // one base to catch; v1 took the unknown-status class itself as the base.
    const outcomes = new Map<number, ProbeOutcome>();
    for (const status of STATUSES) outcomes.set(status, await probe(status));
    const sdkChain = (fallback.chain ?? []).filter((name) => !GENERIC.has(name));
    const thrown = [...outcomes.values()].filter((outcome) => !outcome.ok && outcome.name);
    const base = sdkChain.find((name) => thrown.every((outcome) => (outcome.chain ?? []).includes(name))) ?? fallbackName;
    const wrong: string[] = [];
    const classes = new Map<number, string>();
    for (const status of STATUSES) {
      const outcome = outcomes.get(status)!;
      const chain = outcome.chain ?? [];
      evidence.push({ kind: "result", summary: `${status} -> ${outcome.ok ? "no error" : `${outcome.name} (chain ${chain.join(" < ")})`}` });
      if (outcome.ok || !outcome.name) wrong.push(`${status}: no error`);
      else if (outcome.name === fallbackName) wrong.push(`${status}: only the unknown-status class ${fallbackName}`);
      else if (!chain.includes(base)) wrong.push(`${status}: ${outcome.name} is not a ${base}`);
      else classes.set(status, outcome.name);
    }
    const byClass = new Map<string, number[]>();
    for (const [status, name] of classes) byClass.set(name, [...(byClass.get(name) ?? []), status]);
    for (const [name, statuses] of byClass) if (statuses.length > 1) wrong.push(`${statuses.join(" and ")} share ${name}`);
    if (wrong.length) return ctx.fail(`status classes: ${wrong.join("; ")}`, evidence);

    const transport: string[] = [];
    for (const kind of ["reset", "hang", "abort"] as const) {
      const outcome = await probe(kind);
      const name = outcome.ok ? undefined : outcome.name;
      evidence.push({ kind: "result", summary: `${kind} -> ${name ?? "no error"} (chain ${(outcome.chain ?? []).join(" < ")})` });
      if (!name || GENERIC.has(name) || name === base) transport.push(`${kind === "reset" ? "connection" : kind === "hang" ? "timeout" : "abort"}: ${name ?? "no error"}`);
    }
    if (transport.length) return ctx.partial(`statuses map to typed ${base} subclasses; no typed class for ${transport.join(", ")}`, evidence);
    return ctx.pass(`8 statuses map to distinct ${base} subclasses, ${UNKNOWN_STATUS} falls back to ${fallbackName === base ? base : `${fallbackName}, a ${base}`}, connection, timeout and abort are typed`, evidence);
  },
  redFixtures: [
    {
      id: "404-is-the-base",
      describe: "a 404 no longer maps to its own class",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        if (!existsSync(join(base.root, "dist/sdk/core/auth.mjs"))) return fx.mutate(base, replaceInFile("dist/sdk/core/errors.mjs", "if (status === 404) {", "if (status === -404) {", "404 falls through to the base error"));
        return fx.mutate(base, replaceInFile("dist/sdk/core/errors.mjs", "export function kindOfStatus(constants, status) {\n", 'export function kindOfStatus(constants, status) {\n    if (status === 404)\n        return "api";\n', "404 falls through to the base error"));
      },
    },
  ],
});
