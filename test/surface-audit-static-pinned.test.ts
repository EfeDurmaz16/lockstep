// Stage A1 of PR 9 (design 6.2) on three pinned public sources read from local clones: netlify-mcp, Notion's local
// MCP server and one cobra CLI (ldcli) from bench/data/labels/wire/reader/cli-mcp.json. The clones are not part of
// the repository; each test is skipped when its clone is absent. Make them with (shallow, at the pinned sha):
//   git init <dir> && git -C <dir> fetch --depth 1 https://github.com/<repo>.git <sha> && git -C <dir> checkout FETCH_HEAD
// under LOCKSTEP_PINNED_CLONES (default /tmp/lockstep-c2/scratch-pr9/clones), one folder per repo named owner_name.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asVerb, cleanPath, routeShape } from "../src/match/route.js";
import { buildInventory } from "../src/surface-audit/static.js";
import type { SurfaceInventory } from "../src/surface-audit/types.js";

const CLONES = process.env.LOCKSTEP_PINNED_CLONES ?? "/tmp/lockstep-c2/scratch-pr9/clones";

interface LabelSource {
  repo: string;
  sha: string;
  kind: "cli" | "mcp";
  commands: Array<{ name: string; operationKey: string | null }>;
}

const LABELS = (JSON.parse(readFileSync("bench/data/labels/wire/reader/cli-mcp.json", "utf8")) as { sources: LabelSource[] }).sources;

function cloneOf(repo: string): { dir: string; source: LabelSource } {
  const source = LABELS.find((entry) => entry.repo === repo)!;
  return { dir: join(CLONES, repo.replace("/", "_")), source };
}

function shareLinkedOrLocal(inventory: SurfaceInventory): number {
  const ok = inventory.entries.filter((entry) => entry.requests.length > 0 || entry.unlinked === "local-only").length;
  return ok / inventory.entries.length;
}

/** Labeled names the inventory lists (a command label "flags list" against the entry of the same name). */
function labeledFound(inventory: SurfaceInventory, source: LabelSource): number {
  const names = new Set(inventory.entries.map((entry) => entry.name));
  return source.commands.filter((command) => names.has(command.name)).length;
}

/** Labeled operations (operationKey "GET /v1/users/{user_id}") some entry's requests reach, compared by route shape. */
function labeledOperationsReached(inventory: SurfaceInventory, source: LabelSource): number {
  const shapes = new Set(inventory.model.requests.filter((fact) => inventory.entries.some((entry) => entry.requests.includes(fact.id))).map((fact) => fact.shape));
  return source.commands.filter((command) => {
    const [verb, path] = (command.operationKey ?? "").split(" ");
    const cleaned = path ? cleanPath(path) : undefined;
    const method = asVerb(verb);
    return method && cleaned ? shapes.has(routeShape(method, cleaned.path)) : false;
  }).length;
}

const PINNED = [
  { repo: "netlify/netlify-mcp", label: "nf-mcp" },
  { repo: "makenotion/notion-mcp-server", label: "notion-mcp" },
  { repo: "launchdarkly/ldcli", label: "ldcli" },
] as const;

describe("buildInventory on pinned hand-built sources", () => {
  // In a tier that must run the pinned evidence (LOCKSTEP_REQUIRE_PINNED=1, the nightly), a missing clone fails
  // instead of skipping (fix-review: the evidence for G9-01 and G9-03 skipped silently everywhere).
  it.runIf(process.env.LOCKSTEP_REQUIRE_PINNED === "1")("every pinned clone is present", () => {
    expect(PINNED.filter(({ repo }) => !existsSync(cloneOf(repo).dir)).map(({ repo }) => repo)).toEqual([]);
  });
  for (const { repo, label } of PINNED) {
    const { dir, source } = cloneOf(repo);
    it.skipIf(!existsSync(dir))(`${repo}@${source.sha.slice(0, 8)}: entries listed, at least 80 percent linked or local-only`, async () => {
      const { inventory } = await buildInventory({ kind: source.kind, label, root: dir });
      const share = shareLinkedOrLocal(inventory);
      const found = labeledFound(inventory, source);
      const reached = labeledOperationsReached(inventory, source);
      // Printed for the stage report.
      console.log(JSON.stringify({ repo, entries: inventory.entries.length, share: Number(share.toFixed(3)), labeled: source.commands.length, labeledFound: found, labeledOperationsReached: reached, bundledSpec: inventory.bundledSpec, defaultHosts: inventory.defaultHosts.map((host) => host.url) }));
      expect(inventory.entries.length).toBeGreaterThan(0);
      expect(share).toBeGreaterThanOrEqual(0.8);
      if (repo === "makenotion/notion-mcp-server") {
        expect(inventory.bundledSpec).toMatchObject({ file: "scripts/notion-openapi.json", operations: 24 });
        expect(inventory.entries.filter((entry) => entry.source === "bundled-spec")).toHaveLength(24);
        // The server names each tool API-<operationId> at run time (proxy.ts); the static entries carry the
        // operationId, so the labels are matched on the operation they send.
        expect(reached).toBe(source.commands.length);
      }
      if (repo === "netlify/netlify-mcp") expect(found).toBe(source.commands.length);
    }, 300_000);
  }
});
