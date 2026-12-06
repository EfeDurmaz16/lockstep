// docs-check precision on recorded real docs sites. Each folder under test/fixtures/docs/precision/ is served
// from a loopback recording server and crawled by docs-check in process; every finding must carry a hand
// label (true, true-not-defect or false), and at most 10 percent of a site's findings may be false. A folder
// whose manifest pins expectExit (the correct page set) must exit with that code.
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PRECISION_ROOT, formatScore, missingSdks, precisionSites, readLabels, readManifest, runSite, scoreSite } from "./helpers/docs-precision.js";

const MAX_FALSE_SHARE = 0.1;
// Optional SDK clones live outside the repo; LOCKSTEP_PRECISION_CLONES points at their root.
const CLONES = process.env.LOCKSTEP_PRECISION_CLONES ?? join(homedir(), "oss", "lockstep-logs", "bench-cache", "reader-clones");

const sites = precisionSites();

describe("docs-check precision on recorded docs sites", () => {
  if (!sites.length) it.skip("no site folders under test/fixtures/docs/precision", () => {});

  for (const site of sites) {
    const dir = join(PRECISION_ROOT, site);
    const manifest = readManifest(dir);
    const missing = missingSdks(manifest, CLONES);
    it.skipIf(missing.length > 0)(missing.length ? `${site} (skipped: optional SDK clone absent: ${missing.join(", ")})` : site, async () => {
      const ran = await runSite(dir, { clonesRoot: CLONES });
      expect(ran.refused).toEqual([]);
      const score = scoreSite(site, ran.report.findings, readLabels(dir));
      console.log(formatScore(score));
      // Causes group the findings and drop none.
      const causes = ran.report.causes ?? [];
      console.log(`${site}: ${ran.report.findings.length} findings from ${causes.length} distinct causes`);
      expect(causes.reduce((sum, cause) => sum + cause.count, 0)).toBe(ran.report.findings.length);
      if (manifest.expectExit !== undefined) expect([site, ran.status]).toEqual([site, manifest.expectExit]);
      expect(score.unlabeled).toEqual([]);
      expect(score.falseShare).toBeLessThanOrEqual(MAX_FALSE_SHARE);
    }, 180_000);
  }
});
