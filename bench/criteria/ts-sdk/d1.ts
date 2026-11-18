// ts-sdk/D1 (buyer-first): the README is written for the SDK's users. Install, auth through the env
// var, a first call; then a section each for errors, retries, timeouts, pagination (when the API pages),
// streaming (when it streams), request ids, logging, raw responses, undocumented requests, runtimes and
// semver. Maintainer content (regenerate, publish, maintenance, limits) is not in the shipped README.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { tsPackage } from "./support.js";

interface Topic {
  id: string;
  /** Matched against headings, lower case. */
  heading: RegExp;
  when?: "pages" | "streams";
}
export const README_TOPICS: Topic[] = [
  { id: "install", heading: /install/ },
  { id: "auth", heading: /auth|credential|api key|token/ },
  { id: "first call", heading: /usage|quick ?start|getting started|first (call|request)|example/ },
  { id: "errors", heading: /error/ },
  { id: "retries", heading: /retr/ },
  { id: "timeouts", heading: /timeout/ },
  { id: "pagination", heading: /paginat|pages/, when: "pages" },
  { id: "streaming", heading: /stream/, when: "streams" },
  { id: "request ids", heading: /request id/ },
  { id: "logging", heading: /logg|debug/ },
  { id: "raw responses", heading: /raw/ },
  { id: "undocumented requests", heading: /undocumented|custom request|making custom|escape hatch|arbitrary request/ },
  { id: "runtimes", heading: /runtime|requirement|support|compatib/ },
  { id: "semver", heading: /semver|semantic version|versioning/ },
];
const MAINTAINER = /^(regenerat|publish|maintenance|maintain|limits|release process|how this (package|sdk) is (built|generated))/;

function readmeOf(entry: string): string | undefined {
  let dir = dirname(entry);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, "package.json"))) return existsSync(join(dir, "README.md")) ? join(dir, "README.md") : undefined;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

export const d1 = defineCriterion({
  id: "ts-sdk/D1",
  area: "ts-sdk",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 11, "Usage, Streaming, File uploads, Handling errors, Retries, Timeouts, Request IDs, Auto-pagination, Logging, custom requests, Semantic versioning, Requirements"), ref.stripe("README.md", 15)],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return tsPackage(ctx.subject) ? true : { na: "the manifest names no TypeScript entry" };
  },
  async run(ctx) {
    const path = readmeOf(tsPackage(ctx.subject)!.entry);
    if (!path) return ctx.fail("the package ships no README.md");
    const text = readFileSync(path, "utf8");
    const headings = [...text.matchAll(/^#{1,4}\s+(.+?)\s*#*\s*$/gm)].map((match) => match[1]!.replace(/[`*_]/g, "").toLowerCase());
    const pages = Boolean(ctx.role("list")?.pagesScript);
    const streams = Boolean(ctx.role("stream"));
    const required = README_TOPICS.filter((topic) => !topic.when || (topic.when === "pages" ? pages : streams));
    const missing = required.filter((topic) => !headings.some((heading) => topic.heading.test(heading))).map((topic) => topic.id);
    const maintainer = headings.filter((heading) => MAINTAINER.test(heading));
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${headings.length} headings; missing ${missing.length} of ${required.length} topics${missing.length ? ` (${missing.join(", ")})` : ""}; maintainer sections: ${maintainer.join(", ") || "none"}`, data: headings }];
    if (missing.length === 0 && maintainer.length === 0) return ctx.pass(`the README covers all ${required.length} user topics and carries no maintainer content`, evidence);
    if (missing.length <= 3) return ctx.partial(`the README misses ${missing.length ? missing.join(", ") : "no topic"}${maintainer.length ? ` and carries maintainer sections (${maintainer.join(", ")})` : ""}`, evidence);
    return ctx.fail(`the README misses ${missing.length} of ${required.length} user topics: ${missing.join(", ")}${maintainer.length ? `; maintainer sections: ${maintainer.join(", ")}` : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "generator-readme",
      describe: "the README is a generator's maintenance page with no user sections",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("README.md", "# Harbor\n\nGenerated kit.\n\n## Regenerate\n\nRun the generator again.\n\n## Publish\n\nPush the tarball.\n\n## Limits\n\nNo claims.\n", "replace the README with maintainer content"));
      },
    },
  ],
});
