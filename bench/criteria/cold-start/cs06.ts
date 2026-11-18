// cold-start/CS-06 (buyer-first, owner PR 6): a kit holds 0 `LOCKSTEP_` strings outside lockstep.yaml
// and lockstep.lock, and the fact credential.env holds across the TypeScript SDK, Python, Go, the CLI,
// the MCP server, the mcp module, the README and the serve banner. Judged on the Harbor kit of the
// build (the subject itself when it is a kit).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { credentialFact, distinctNames, factEvidence } from "../security/credentials.js";
import { filesUnder, kitContext } from "../security/support.js";

const ALLOWED = new Set(["lockstep.yaml", "lockstep.lock"]);
/** Files bench itself writes next to a kit; they are not part of what generate shipped. */
const BENCH_FILES = new Set([".bench-kit.json", ".bench-ir.json", "surface-manifest.v2.json"]);
const KIT_SPEC = "harbor";

export function lockstepStrings(root: string): Array<{ file: string; count: number }> {
  const out: Array<{ file: string; count: number }> = [];
  for (const file of filesUnder(root)) {
    if (ALLOWED.has(file) || BENCH_FILES.has(file)) continue;
    let text: string;
    try {
      text = readFileSync(join(root, file), "latin1");
    } catch {
      continue;
    }
    const count = text.split("LOCKSTEP_").length - 1;
    if (count) out.push({ file, count });
  }
  return out;
}

export const cs06 = defineCriterion({
  id: "cold-start/CS-06",
  area: "cold-start",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["tool", "kit"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const { kit, kctx, owned } = await kitContext(ctx, KIT_SPEC);
    if (owned) await kctx.dispose();
    const hits = lockstepStrings(kit.root);
    const total = hits.reduce((sum, hit) => sum + hit.count, 0);
    const evidence: EvidenceRef[] = [
      { kind: "file", summary: `LOCKSTEP_ outside lockstep.yaml and lockstep.lock: ${total} in ${hits.length} files${hits.length ? ` (${hits.slice(0, 6).map((hit) => `${hit.file} ${hit.count}`).join(", ")})` : ""}`, data: hits },
    ];
    const fact = await credentialFact(ctx, KIT_SPEC);
    evidence.push(...factEvidence("kit", fact));
    const readable = fact.readings.filter((reading) => reading.value !== undefined);
    const failures: string[] = [];
    if (total) failures.push(`${total} LOCKSTEP_ strings in ${hits.length} kit files`);
    if (readable.length && !fact.ok) failures.push(`credential.env is false: ${distinctNames(fact).join(", ")}`);
    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    if (readable.length === 0) return ctx.unknown("0 LOCKSTEP_ strings, but no surface could be read for credential.env", evidence);
    const unread = fact.readings.filter((reading) => reading.value === undefined);
    if (unread.length) return ctx.unknown(`0 LOCKSTEP_ strings and ${readable.length} readings agree, but ${unread.map((reading) => reading.source).join(", ")} could not be read`, evidence);
    return ctx.pass(`0 LOCKSTEP_ strings, and all ${readable.length} readings name ${distinctNames(fact)[0]}`, evidence);
  },
  redFixtures: [
    {
      id: "agents-lockstep-token",
      describe: "the kit AGENTS.md tells agents to export LOCKSTEP_TOKEN",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: KIT_SPEC });
        return fx.mutate(base, replaceInFile("AGENTS.md", /^(# .*)$/m, "$1\n\nExport LOCKSTEP_TOKEN with your API key first.", "AGENTS.md names LOCKSTEP_TOKEN"));
      },
    },
  ],
});
