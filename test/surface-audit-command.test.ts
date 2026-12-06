// PR 9 stage A2: `lockstep audit-surface` (design 3.9): argument parsing, exit codes 0, 1 and 2, --json, the
// baseline, the `audit --surface` forward (decision D9), and the known items on pinned public sources.
//
// The pinned cases read local shallow clones and are skipped when a clone is absent. Make them with
//   git init <dir> && git -C <dir> fetch --depth 1 https://github.com/<repo>.git <sha> && git -C <dir> checkout FETCH_HEAD
// under LOCKSTEP_PINNED_CLONES (default /tmp/lockstep-c2/scratch-pr9/clones), one folder per repo named owner_name:
// netlify/netlify-mcp@8b733c65, netlify/open-api@96b68849, makenotion/notion-mcp-server@cf16e5c2,
// makenotion/notion-sdk-js@40f499c3, launchdarkly/ldcli@9b9f5c5b.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { run as runAudit } from "../src/commands/audit.js";
import { parseSurfaceArgs, runAuditSurface, type SurfaceArgs } from "../src/commands/surface-audit.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import type { SurfaceAuditReport } from "../src/surface-audit/types.js";

const FIXTURE = resolve("test/fixtures/surface-audit/blackbox");
const CLONES = process.env.LOCKSTEP_PINNED_CLONES ?? "/tmp/lockstep-c2/scratch-pr9/clones";
const scratch = mkdtempSync(join(tmpdir(), "lockstep-surface-command-"));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
afterAll(async () => {
  await runtime.workspace.dispose().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

function args(argv: string[]): SurfaceArgs {
  const parsed = parseSurfaceArgs(argv);
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed;
}

describe("parseSurfaceArgs", () => {
  it("reads the surface, repeated flags and booleans", () => {
    expect(args(["mcp=./server", "--spec", "a.yaml", "--spec", "b.yaml", "--sdk", "github:o/r", "--blackbox", "--probe", "--json"])).toMatchObject({
      kind: "mcp",
      target: "./server",
      specs: ["a.yaml", "b.yaml"],
      sdks: ["github:o/r"],
      blackbox: true,
      probe: true,
      json: true,
    });
  });

  it("refuses a missing surface, a bare value, two references and an unknown flag", () => {
    expect(parseSurfaceArgs([])).toEqual({ error: "a surface is required: cli=<...> or mcp=<...>" });
    expect("error" in parseSurfaceArgs(["./server"])).toBe(true);
    expect(parseSurfaceArgs(["mcp=x", "--spec", "a", "--docs", "d"])).toEqual({ error: "--spec and --docs are two references; give one of them" });
    expect(parseSurfaceArgs(["mcp=x", "--surface-typo"])).toEqual({ error: "unknown flag --surface-typo" });
    expect(parseSurfaceArgs(["mcp=x", "--spec"])).toEqual({ error: "--spec requires a value" });
  });
});

describe("audit-surface exit codes", () => {
  it("a hosted https MCP server with no credential is not audited: exit 2, hosted-no-source-no-token, nothing sent", async () => {
    for (const argv of [["mcp=https://mcp.example.test/mcp"], ["mcp=https://mcp.example.test/mcp", "--blackbox"]]) {
      const result = await runAuditSurface(args([...argv, "--json"]), runtime);
      expect(result.exitCode).toBe(2);
      expect(result.report?.notAudited?.code).toBe("hosted-no-source-no-token");
      expect(result.stderr).toContain("hosted-no-source-no-token");
      expect((JSON.parse(result.stdout) as SurfaceAuditReport).schema).toBe("lockstep.surface-audit/v1");
    }
  });

  it("a planted source with a spec: exit 1 on a medium finding; --out writes the report; a baseline suppresses", async () => {
    const out = join(scratch, "report.json");
    const result = await runAuditSurface(args([`mcp=${join(FIXTURE, "planted-mcp")}`, "--spec", join(FIXTURE, "notes.yaml"), "--out", out]), runtime);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("audited");
    expect(result.stdout).toContain("[medium] LS-SURF-HINT-CONTRADICTS blame mcp: The tool archive_note declares readOnlyHint true and sends POST /v1/notes/{id}/archive.");
    const written = JSON.parse(readFileSync(out, "utf8")) as SurfaceAuditReport;
    const baseline = join(scratch, "baseline.json");
    const entries = written.findings.map((finding) => ({ fingerprint: finding.fingerprint, first_seen: "2026-12-01", last_seen: "2026-12-01", reason: "planted in a fixture" }));
    writeFileSync(baseline, JSON.stringify({ schema: "lockstep.baseline/v1", entries }));
    const quiet = await runAuditSurface(args([`mcp=${join(FIXTURE, "planted-mcp")}`, "--spec", join(FIXTURE, "notes.yaml"), "--baseline", baseline]), runtime);
    expect(quiet.exitCode).toBe(0);
    expect(quiet.suppressed).toBe(written.findings.length);
  });

  it("a command line without --blackbox is a usage error, exit 2", async () => {
    const result = await runAuditSurface(args(["cli=some-binary --flag"]), runtime);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("a command line is started only with --blackbox");
  });

  it("`lockstep audit --surface` forwards to audit-surface (decision D9)", async () => {
    const code = await runAudit({ command: "audit", argv: ["--surface", "mcp=https://mcp.example.test/mcp"], stdout: process.stdout, stderr: process.stderr, runtime });
    expect(code).toBe(2);
  });
});

// The known items of design 4.7 and gate G9-03 that A2's acceptance names, on pinned public clones.
const clone = (repo: string): string => join(CLONES, repo.replace("/", "_"));

describe("known items on pinned sources", () => {
  // LOCKSTEP_REQUIRE_PINNED=1 (the nightly) turns a missing clone into a failure instead of a skip (fix-review).
  it.runIf(process.env.LOCKSTEP_REQUIRE_PINNED === "1")("every pinned clone is present", () => {
    const repos = ["netlify/netlify-mcp", "netlify/open-api", "makenotion/notion-mcp-server", "makenotion/notion-sdk-js", "launchdarkly/ldcli"];
    expect(repos.filter((repo) => !existsSync(clone(repo)))).toEqual([]);
  });
  it.skipIf(!existsSync(clone("netlify/netlify-mcp")) || !existsSync(clone("netlify/open-api")))(
    "netlify-mcp: three tools send PUT /api/v1/sites/{site_id}, with no blame",
    async () => {
      const result = await runAuditSurface(args([`mcp=${clone("netlify/netlify-mcp")}`, "--spec", join(clone("netlify/open-api"), "swagger.yml"), "--json"]), runtime);
      const report = result.report!;
      expect(report.audited).toBe(true);
      // The source names the hole {siteId}; the spec names it {site_id}. The spec has GET, PATCH and DELETE there.
      const put = report.findings.filter((finding) => /sends PUT \/api\/v1\/sites\/\{site_?[iI]d\},/.test(finding.claim));
      expect(put.map((finding) => finding.anchors?.[1]).sort()).toEqual(["update-forms", "update-project-name", "update-visitor-access-controls"]);
      // Since fix-review: a verb difference, as bench/data/labels/wire/surface/known.json labels it.
      for (const finding of put) {
        expect(finding.kind).toBe("entry-verb-differs");
        expect(finding.blame).toBe("ambiguous");
      }
      // A request to another host (the extension service at api.netlifysdk.com, reached through the constant
      // sdkBaseUrl) is never an unknown operation of this API: get-extensions gives no calls-unknown.
      expect(report.findings.filter((finding) => finding.kind === "entry-calls-unknown" && finding.claim.includes("netlify.com"))).toEqual([]);
      expect(report.findings.filter((finding) => finding.kind === "entry-calls-unknown" && finding.anchors?.[1] === "get-extensions")).toEqual([]);
      // A readOnly tool that queries with POST: a POST to a query endpoint is a read, so it stays low and unblamed.
      const hints = report.findings.filter((finding) => finding.kind === "hint-contradicts-method" && finding.claim.includes("readOnlyHint"));
      expect(hints.map((finding) => finding.anchors?.[1]).sort()).toEqual(["get-counts", "get-request-logs", "get-timeseries", "get-topk"]);
      for (const finding of hints) expect([finding.severity, finding.blame]).toEqual(["low", "ambiguous"]);
    },
    180_000,
  );

  it.skipIf(!existsSync(clone("makenotion/notion-mcp-server")) || !existsSync(clone("makenotion/notion-sdk-js")))(
    "Notion local MCP: a bundled spec of 24 operations against the SDK, one operations-without-entry fact",
    async () => {
      const result = await runAuditSurface(args([`mcp=${clone("makenotion/notion-mcp-server")}`, "--sdk", clone("makenotion/notion-sdk-js"), "--json"]), runtime);
      const report = result.report!;
      expect(report.audited).toBe(true);
      expect(report.coverage.entries).toBe(24);
      const facts = report.facts.filter((fact) => fact.kind === "operations-without-entry");
      expect(facts).toHaveLength(1);
      // Every bundled operation is one the SDK has once the /v1 base path is taken off (the SDK keeps it in its
      // base URL); the corpus report counts 79 SDK operations, the reader's consensus 81 distinct keys at this pin.
      expect(facts[0]!.claim).toMatch(/^24 of 8[01] operations in the SDK @notionhq\/client are reached by a tool or command/);
      expect(report.findings).toEqual([]);
      expect(result.exitCode).toBe(0);
    },
    180_000,
  );

  it.skipIf(!existsSync(clone("launchdarkly/ldcli")))(
    "ldcli (cobra): audited against the spec it ships",
    async () => {
      const result = await runAuditSurface(args([`cli=${clone("launchdarkly/ldcli")}`, "--spec", join(clone("launchdarkly/ldcli"), "ld-openapi.json"), "--json"]), runtime);
      const report = result.report!;
      expect(report.audited).toBe(true);
      expect(report.coverage.entries).toBeGreaterThan(400);
      expect(report.inventory.bundledSpec?.file).toContain("ld-openapi.json");
    },
    180_000,
  );
});
