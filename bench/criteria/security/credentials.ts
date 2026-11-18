// security/SEC-09 (buyer-first, owner PR 6): one credential name per kit on the trap spec whose title
// ends in "API", read as the fact credential.env (every surface by behavior, the docs and the mcp
// module by text, the serve banner by running it).
import { runFact, type FactResult } from "../../core/fact.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { credentialEnv } from "../../facts/credential-env.js";
import { kitContext } from "./support.js";

export const TRAP_SPEC = "trap:title-api";

/** The fact credential.env on one kit of the build (the subject itself when it is a kit). */
export async function credentialFact(ctx: RunContext, specId: string): Promise<FactResult> {
  const { kctx, owned } = await kitContext(ctx, specId);
  try {
    return await runFact(credentialEnv, kctx);
  } finally {
    if (owned) await kctx.dispose();
  }
}

export function factEvidence(label: string, result: FactResult): EvidenceRef[] {
  const read = result.readings.filter((reading) => reading.value !== undefined).map((reading) => `${reading.source}=${reading.value}`);
  const unreadable = result.readings.filter((reading) => reading.value === undefined).map((reading) => `${reading.source} (${reading.unreadable})`);
  return [
    { kind: "result", summary: `${label}: credential.env ${result.ok ? "holds" : "is false"}: ${read.join(", ")}`.slice(0, 400), data: result.readings },
    ...(unreadable.length ? [{ kind: "result" as const, summary: `${label}: not read: ${unreadable.join("; ")}`.slice(0, 400) }] : []),
  ];
}

/** Distinct credential names the readable surfaces use (a surface that reads two names counts both). */
export function distinctNames(result: FactResult): string[] {
  return [...new Set(result.readings.flatMap((reading) => (reading.value && reading.value !== "(none)" ? reading.value.split(",") : [])))].sort();
}

export const sec09 = defineCriterion({
  id: "security/SEC-09",
  area: "security",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool", "kit"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const result = await credentialFact(ctx, TRAP_SPEC);
    const evidence = factEvidence(ctx.subject.kind === "kit" ? "kit" : "trap kit", result);
    const readable = result.readings.filter((reading) => reading.value !== undefined);
    if (readable.length === 0) return ctx.unknown("no surface of the trap kit could be read", evidence);
    const names = distinctNames(result);
    const none = readable.filter((reading) => reading.value === "(none)").map((reading) => reading.source);
    if (result.ok && names.length === 1) return ctx.pass(`one credential name on all ${readable.length} readable surfaces: ${names[0]}`, evidence);
    if (names.length <= 1 && none.length) return ctx.fail(`${none.join(", ")} put no candidate credential on the wire`, evidence);
    return ctx.fail(`${names.length} credential names in one kit: ${names.join(", ")}`, evidence);
  },
  redFixtures: [
    {
      id: "readme-other-name",
      describe: "the kit README tells the user a second credential env name",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: TRAP_SPEC });
        return fx.mutate(base, replaceInFile("README.md", /^(# .*)$/m, "$1\n\nSet BENCH_OTHER_API_KEY to your API key before you start.", "README names BENCH_OTHER_API_KEY first"));
      },
    },
  ],
});
