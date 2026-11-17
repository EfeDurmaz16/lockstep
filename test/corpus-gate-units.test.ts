import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  checkFailureClass,
  checkFailureDetail,
  omissionClass,
  parseFailureClass,
  readInspect,
  readTsc,
} from "../src/corpus-gate/classify.js";
import { compareSpec, compareTables, latestGreen, uncomparedAllowance } from "../src/corpus-gate/compare.js";
import { loadManifest, parseManifest, select, shardOf } from "../src/corpus-gate/manifest.js";
import { describeDocument, parseCdx, pickCommit, pinCandidates } from "../src/corpus-gate/pin.js";
import { summarize } from "../src/corpus-gate/report.js";
import { STAGES, type GateTable, type SpecResult, type StageName, type StageResult } from "../src/corpus-gate/types.js";

const pass: StageResult = { status: "pass" };

function spec(id: string, overrides: Partial<Record<StageName, StageResult>> = {}, metrics: SpecResult["metrics"] = {}, sha256 = "a".repeat(64)): SpecResult {
  const stages = Object.fromEntries(STAGES.map((stage) => [stage, overrides[stage] ?? pass])) as Record<StageName, StageResult>;
  const failed = STAGES.find((stage) => stages[stage].status !== "pass");
  return {
    id,
    sha256,
    band: "small",
    stages,
    metrics,
    ...(failed ? { failure: { stage: failed, class: stages[failed].class ?? "x" } } : {}),
    seconds: 1,
  };
}

function table(results: SpecResult[], extra: Partial<GateTable> = {}): GateTable {
  return {
    format: 1,
    kind: "lockstep.corpus-gate.table",
    date: "2026-11-17",
    corpus: { version: "test", manifestSha256: "b".repeat(64), size: results.length },
    selection: { mode: "full", ids: results.map((r) => r.id) },
    subject: { cli: "dist/src/cli.js", gitCommit: "c".repeat(40) },
    runner: { node: "v22", platform: "linux", arch: "x64", jobs: 1, budgetSeconds: 60, checkLimit: 5, timeoutScale: 1, ci: false, startedAt: "2026-11-17T00:00:00.000Z", wallSeconds: 1 },
    results,
    summary: summarize(results),
    ...extra,
  };
}

describe("corpus gate: reading CLI output", () => {
  it("reads kept and omitted operations from real inspect text (Polar)", () => {
    const reading = readInspect(readFileSync("test/fixtures/corpus-gate/polar-inspect.txt", "utf8"));
    expect(reading).toMatchObject({ operations: 185, resources: 27, omitted: 1, omittedByClass: { "form-body": 1 } });
  });

  it("classifies each omission reason the regression commits introduced", () => {
    // Real lines from inspect on the pinned corpus at ba0d56e (Stripe), 8f6d590 (OpenAI), 7cfa7d9 (Ably), main (petstore).
    expect(omissionClass("GET /v1/account - GET request body is not supported by generated transports")).toBe("get-body");
    expect(omissionClass("POST /responses - operation is not addressable: it sends the same request as beta_createResponse, and no parameter distinguishes them")).toBe("twin");
    expect(omissionClass("GET /channels - success response range 2XX is not supported; exact success status required")).toBe("response");
    expect(omissionClass("POST /pet/{petId}/uploadImage - request body content-type application/octet-stream is not supported")).toBe("media-type");
  });

  it("classifies the parse refusals that d6b0082 introduced as auth, and runtime crashes as crashes", () => {
    expect(parseFailureClass("POST /accounts/{account_id}/workers/assets/upload: security requirement references unknown scheme assets_jwt")).toBe("parse-auth");
    expect(parseFailureClass("POST /oauth2/revoke: security requirement oauth2 must list scopes as an array")).toBe("parse-auth");
    expect(parseFailureClass("POST /projects/{organization_id_or_slug}/{project_id_or_slug}/user-feedback/: security scheme dsn is not supported (dsn)")).toBe("parse-auth");
    expect(parseFailureClass("RangeError: Invalid string length")).toBe("parse-crash-string-length");
  });

  it("separates a check that refused to run from a check whose claim failed", () => {
    const refused = "✗ Check 1 generated SDKs match HTTP on proposed runnable scenarios\n  not run; 1 declared operation was omitted: POST /v1/oauth2/token - form body is not a named-field object\nResult: FAIL";
    expect(checkFailureClass(refused)).toBe("check-refused-omissions");
    expect(checkFailureClass("✓ Check 1 ok\n✗ Check 2 selected CLI JSON calls match the SDK\n  cli printed a different body\nResult: FAIL")).toBe("check-claim-2");
  });

  it("reads a failed claim in the older wording and keeps the finding that names the cause", () => {
    // Real check output on the pinned JSONPlaceholder spec at d6b0082.
    const output = "✗ Claim 1 SDK equals HTTP\n  21 findings\n  post-lifecycle / generated TypeScript / create post: authorization: expected absent, observed <observed:string>\n✓ Claim 2 CLI equals SDK\n";
    expect(checkFailureClass(output)).toBe("check-claim-1");
    expect(checkFailureDetail(output)).toBe("21 findings; post-lifecycle / generated TypeScript / create post: authorization: expected absent, observed <observed:string>");
  });

  it("counts strict type errors by code", () => {
    const output = [
      "sdk.ts(120,7): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.",
      "sdk.ts(140,7): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.",
      "cli.ts(9,1): error TS2304: Cannot find name 'x'.",
    ].join("\n");
    expect(readTsc(output)).toMatchObject({ errors: 3, codes: { TS2345: 2, TS2304: 1 } });
  });
});

describe("corpus gate: comparison", () => {
  it("turns red when Stripe keeps fewer operations and omits more, as at ba0d56e", () => {
    const { worse } = compareSpec(spec("stripe", {}, { operations: 703, omitted: 0 }), spec("stripe", {}, { operations: 430, omitted: 273 }));
    expect(worse.map((row) => `${row.kind} ${row.before}->${row.after}`)).toEqual(["operations 703->430", "omitted 0->273"]);
  });

  it("reports a broken parse once, not once per skipped downstream stage", () => {
    const blocked: StageResult = { status: "skipped", class: "blocked" };
    const now = spec("square", { parse: { status: "fail", class: "parse-auth" }, generate: blocked, typecheck: blocked, python: blocked, check: blocked });
    const { worse } = compareSpec(spec("square"), now);
    expect(worse).toHaveLength(1);
    expect(worse[0]).toMatchObject({ kind: "stage", stage: "parse", after: "fail (parse-auth)" });
  });

  it("reports independent stage failures separately", () => {
    const now = spec("x", { typecheck: { status: "fail", class: "typecheck-errors" }, python: { status: "fail", class: "python-NameError" } });
    expect(compareSpec(spec("x"), now).worse.map((row) => row.stage)).toEqual(["typecheck", "python"]);
  });

  it("counts more strict type errors as worse only when both kits already failed", () => {
    const failing: StageResult = { status: "fail", class: "typecheck-errors" };
    const { worse } = compareSpec(spec("vercel", { typecheck: failing }, { typeErrors: 2 }), spec("vercel", { typecheck: failing }, { typeErrors: 9 }));
    expect(worse).toEqual([expect.objectContaining({ kind: "type-errors", before: 2, after: 9 })]);
  });

  it("never compares a spec whose pinned bytes changed, and never compares a spec the baseline did not measure", () => {
    const budget: StageResult = { status: "skipped", class: "budget" };
    const unmeasuredThen = spec("b", { input: budget, parse: budget, generate: budget, typecheck: budget, python: budget, check: budget });
    const verdict = compareTables(
      table([spec("a", { parse: { status: "fail", class: "parse-auth" } }, {}, "d".repeat(64)), spec("b"), spec("new")]),
      table([spec("a"), unmeasuredThen]),
    );
    expect(verdict.verdict).toBe("green");
    expect(verdict.notCompared.map((row) => row.id)).toEqual(["a", "b", "new"]);
  });

  it("lists a republished content-pinned spec as not compared, and turns red when too many inputs vanish", () => {
    const drifted: StageResult = { status: "fail", class: "input-hash", detail: "upstream bytes changed" };
    const blocked: StageResult = { status: "skipped", class: "blocked" };
    const vanished = (id: string) => spec(id, { input: drifted, parse: blocked, generate: blocked, typecheck: blocked, python: blocked, check: blocked });
    const one = compareTables(table([vanished("vercel"), spec("a")]), table([spec("vercel"), spec("a")]));
    expect(one.verdict).toBe("green");
    expect(one.notCompared).toEqual([{ id: "vercel", kind: "input-unavailable", reason: "input unavailable (input-hash): upstream bytes changed" }]);
    const many = compareTables(table([vanished("a"), vanished("b")]), table([spec("a"), spec("b")]), { maxUncompared: 1 });
    expect(many).toMatchObject({ verdict: "red", inputUnavailable: ["a", "b"], uncompared: { ids: ["a", "b"], allowed: 1 }, regressions: [] });
  });

  it("counts a spec the run never reached as worse, so a short budget cannot hide a regression", () => {
    const missing: StageResult = { status: "skipped", class: "missing", detail: "no shard reported this spec" };
    const now = spec("a", { input: missing, parse: missing, generate: missing, typecheck: missing, python: missing, check: missing });
    const verdict = compareTables(table([now]), table([spec("a")]));
    expect(verdict.verdict).toBe("red");
    expect(verdict.regressions[0]).toMatchObject({ kind: "unmeasured" });
  });

  it("is a baseline with no earlier table, and green when nothing got worse", () => {
    expect(compareTables(table([spec("a")]), undefined).verdict).toBe("baseline");
    const better = compareTables(table([spec("a")]), table([spec("a", { check: { status: "fail", class: "check-refused-omissions" } })]));
    expect(better.verdict).toBe("green");
    expect(better.improvements).toHaveLength(1);
  });

  it("uses the newest committed full table whose own verdict was green, never a red or smoke table", () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-tables-"));
    const write = (name: string, startedAt: string, verdict: "green" | "red" | "baseline", mode: "full" | "smoke") => {
      const against = verdict === "green" ? { against: "1.json" } : {};
      const t = table([spec("a")], { gate: { verdict, ...against, regressions: [], improvements: [], notCompared: [] } });
      t.runner.startedAt = startedAt;
      t.selection.mode = mode;
      writeFileSync(join(dir, name), JSON.stringify(t));
    };
    write("1.json", "2026-11-01T00:00:00Z", "baseline", "full");
    write("2.json", "2026-11-02T00:00:00Z", "green", "full");
    write("3.json", "2026-11-03T00:00:00Z", "red", "full");
    write("4.json", "2026-11-04T00:00:00Z", "green", "smoke");
    expect(latestGreen(dir, dir)?.path).toBe("2.json");
  });
});

describe("corpus gate: manifest", () => {
  const good = {
    id: "x",
    name: "X",
    url: `https://raw.githubusercontent.com/o/r/${"1".repeat(40)}/openapi.json`,
    pin: "commit",
    commit: "1".repeat(40),
    sha256: "e".repeat(64),
    bytes: 2000,
    band: "small",
    format: "json",
    openapi: "3.0.0",
    category: "demo",
    license: "MIT",
  };

  it("rejects a commit pin whose URL can still move, a band that lies about size, and duplicate ids", () => {
    const at = (specs: unknown[]) => () => parseManifest({ format: 1, version: "v", pinnedAt: "t", specs });
    expect(at([good])).not.toThrow();
    expect(at([{ ...good, url: "https://raw.githubusercontent.com/o/r/main/openapi.json" }])).toThrow(/embed the commit/);
    expect(at([{ ...good, bytes: 5_000_000 }])).toThrow(/disagrees/);
    expect(at([good, good])).toThrow(/duplicate id/);
  });

  it("keeps the committed corpus at 100 frozen specs with a 15-spec smoke subset pinned by commit", () => {
    const { manifest } = loadManifest("corpus/gate/manifest.json");
    expect(manifest.specs).toHaveLength(100);
    expect(manifest.specs.filter((entry) => entry.smoke)).toHaveLength(15);
    // A vendor republishing a content-pinned spec must never block an unrelated pull request.
    expect(manifest.specs.filter((entry) => entry.smoke && entry.pin !== "commit").map((entry) => entry.id)).toEqual([]);
    // The smoke subset must hold a spec that each replayed regression commit breaks.
    const smoke = new Set(select(manifest, { smoke: true }).specs.map((entry) => entry.id));
    for (const id of ["pagerduty", "square", "box", "ably"]) expect(smoke.has(id)).toBe(true);
    // Only live content pins can drift. Keep them within the full run's allowance, so vendor drift alone never turns the nightly red.
    const live = manifest.specs.filter((entry) => entry.pin === "content").map((entry) => entry.id);
    expect(live.length).toBeLessThanOrEqual(uncomparedAllowance(manifest.specs.length));
  });

  it("splits the corpus into shards that cover every spec exactly once and agree across runners", () => {
    const { manifest } = loadManifest("corpus/gate/manifest.json");
    const shards = [0, 1, 2, 3].map((index) => shardOf(manifest.specs, index, 4).map((entry) => entry.id));
    const all = shards.flat();
    expect(new Set(all).size).toBe(manifest.specs.length);
    expect(all).toHaveLength(manifest.specs.length);
    expect(shardOf([...manifest.specs].reverse(), 2, 4).map((entry) => entry.id).sort()).toEqual([...(shards[2] ?? [])].sort());
  });

  it("refuses an unknown id and a combined selection", () => {
    const { manifest } = loadManifest("corpus/gate/manifest.json");
    expect(() => select(manifest, { only: ["no-such-spec"] })).toThrow(/unknown corpus ids/);
    expect(() => select(manifest, { smoke: true, only: ["stripe"] })).toThrow(/at most one/);
  });
});

describe("corpus gate: pinning", () => {
  it("pins exactly the named branch, never a branch that only ends with the same name", () => {
    // Real `git ls-remote https://github.com/openai/openai-openapi.git master main` output on 2026-11-17.
    const rows = "ee9458dddf17d9e45446b6e2524e32125a7959cc\trefs/heads/gfortaine/master\ndad66a4c35133e775c4d01d2ffe9151a737ff8fc\trefs/heads/main\n";
    expect(pickCommit(rows, "main")).toBe("dad66a4c35133e775c4d01d2ffe9151a737ff8fc");
    expect(() => pickCommit(rows, "master")).toThrow(/exactly master/);
    const tags = `${"1".repeat(40)}\trefs/tags/v1\n${"2".repeat(40)}\trefs/tags/v1^{}\n`;
    expect(pickCommit(tags, "v1")).toBe("2".repeat(40));
  });

  it("accepts only bodies that declare an OpenAPI or Swagger version", () => {
    expect(describeDocument(Buffer.from("<!doctype html><html></html>"))).toBeUndefined();
    expect(describeDocument(Buffer.from("openapi: 3.1.0\ninfo:\n  title: x\n"))).toEqual({ format: "yaml", openapi: "3.1.0" });
    expect(describeDocument(Buffer.from(JSON.stringify({ swagger: "2.0", info: { license: { name: "MIT" } } })))).toEqual({ format: "json", openapi: "2.0", license: "MIT" });
  });
});

describe("corpus gate: summary", () => {
  it("counts first-failure classes and unmeasured specs", () => {
    const summary = summarize([spec("a"), spec("b", { check: { status: "fail", class: "check-refused-omissions" } }), spec("c", { input: { status: "skipped", class: "budget" } })]);
    expect(summary).toMatchObject({ specs: 3, green: 1, unmeasured: 1, failureClasses: { "check: check-refused-omissions": 1, "input: budget": 1 } });
  });
});

describe("corpus gate: command line", () => {
  async function runMain(argv: string[]): Promise<{ code: number; stderr: string }> {
    const { main } = await import("../src/corpus-gate/commands.js");
    const writes: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      return { code: await main(argv), stderr: writes.join("") };
    } finally {
      spy.mockRestore();
    }
  }

  it("refuses a mistyped flag before doing any work, so a typo never runs the whole corpus", async () => {
    const result = await runMain(["run", "--smok", "--cli", "/nonexistent/cli.js"]);
    expect(result).toEqual({ code: 2, stderr: expect.stringContaining("unknown option --smok") });
  });

  it("refuses several flags glued into one argument, as an unsplit shell variable passes them", async () => {
    const result = await runMain(["run", "--smoke --jobs 2", "--cli", "/nonexistent/cli.js"]);
    expect(result).toEqual({ code: 2, stderr: expect.stringContaining("unknown option --smoke --jobs 2") });
  });

  it("runs when started through a symlinked path, so a bad flag is exit 2 and never a silent exit 0", () => {
    // macOS /tmp is a symlink to /private/tmp; Node realpaths the module but not argv[1].
    const built = resolve("dist/src/corpus-gate/main.js");
    expect(existsSync(built), "run pnpm build first").toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-link-"));
    const link = join(dir, "main.js");
    symlinkSync(built, link);
    const result = spawnSync(process.execPath, [link, "run", "--bogus-flag"], { cwd: dir, encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown option --bogus-flag");
  });

  it("does not read a merge flag value as a shard path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-argv-"));
    const manifestPath = join(dir, "manifest.json");
    const entry = { id: "a", name: "a", url: "https://example.invalid/a.json", pin: "content", sha256: "a".repeat(64), bytes: 10, band: "small", format: "json", openapi: "3.0.0", category: "test", license: "test" };
    writeFileSync(manifestPath, JSON.stringify({ format: 1, version: "t", pinnedAt: "t", specs: [entry] }));
    const shard = table([spec("a")]);
    shard.corpus.manifestSha256 = loadManifest(manifestPath).sha256;
    writeFileSync(join(dir, "shard-1.json"), JSON.stringify(shard));
    const result = await runMain(["merge", join(dir, "shard-1.json"), "--max-uncompared", "3", "--manifest", manifestPath, "--baseline", "none", "--out", join(dir, "merged")]);
    expect(result).toEqual({ code: 0, stderr: expect.stringContaining("merged.json") });
  });
});

describe("corpus gate: merging shards", () => {
  it("records a spec no shard reported as unmeasured, so a lost shard turns the merged table red", async () => {
    const { main } = await import("../src/corpus-gate/commands.js");
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-merge-"));
    const entry = (id: string) => ({
      id,
      name: id,
      url: `https://example.invalid/${id}.json`,
      pin: "content",
      sha256: "a".repeat(64),
      bytes: 10,
      band: "small",
      format: "json",
      openapi: "3.0.0",
      category: "test",
      license: "test",
    });
    const manifestPath = join(dir, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ format: 1, version: "t", pinnedAt: "t", specs: [entry("a"), entry("b")] }));
    const { sha256 } = loadManifest(manifestPath);
    const shard = table([spec("a")]);
    shard.corpus.manifestSha256 = sha256;
    shard.selection = { mode: "shard", ids: ["a"], shard: { index: 0, total: 2 } };
    writeFileSync(join(dir, "shard-1.json"), JSON.stringify(shard));
    writeFileSync(join(dir, "baseline.json"), JSON.stringify(table([spec("a"), spec("b")])));
    const code = await main(["merge", join(dir, "shard-1.json"), "--manifest", manifestPath, "--baseline", join(dir, "baseline.json"), "--out", join(dir, "merged")]);
    const merged = JSON.parse(readFileSync(join(dir, "merged.json"), "utf8")) as GateTable;
    expect(code).toBe(1);
    expect(merged.selection.mode).toBe("full");
    expect(merged.results.map((result) => result.failure?.class ?? "pass")).toEqual(["pass", "missing"]);
    expect(merged.gate?.regressions).toEqual([expect.objectContaining({ id: "b", kind: "unmeasured" })]);
  });
});

describe("corpus gate: archive pins", () => {
  const capture = "https://web.archive.org/web/20261019165703id_/https://openapi.vercel.sh/";
  const archived = {
    id: "vercel",
    name: "Vercel",
    url: capture,
    pin: "archive",
    source: "https://openapi.vercel.sh/",
    sha256: "e".repeat(64),
    bytes: 2000,
    band: "small",
    format: "json",
    openapi: "3.0.3",
    category: "infra",
    license: "provider terms",
  };
  const at = (specs: unknown[]) => () => parseManifest({ format: 1, version: "v", pinnedAt: "t", specs });

  it("accepts a fixed raw Wayback capture and refuses one that can move", () => {
    expect(at([archived])).not.toThrow();
    // Without a 14-digit timestamp Wayback redirects to whatever capture is nearest, so the bytes can change.
    expect(at([{ ...archived, url: "https://web.archive.org/web/2026id_/https://openapi.vercel.sh/" }])).toThrow(/14-digit/);
    // Without id_ Wayback rewrites the body, so the bytes are not the vendor's.
    expect(at([{ ...archived, url: "https://web.archive.org/web/20261019165703/https://openapi.vercel.sh/" }])).toThrow(/14-digit/);
    expect(at([{ ...archived, source: undefined }])).toThrow(/needs the https source/);
    expect(at([{ ...archived, pin: "content", url: "https://openapi.vercel.sh/" }])).toThrow(/content pin must not carry a source/);
  });

  it("reads real CDX output into captures", () => {
    // Real `web.archive.org/cdx/search/cdx?url=openapi.vercel.sh/&output=json&fl=timestamp,original` rows on 2026-11-17.
    const cdx = '[["timestamp","original"],\n["20260808043427","https://openapi.vercel.sh/"],\n["20261019165703","https://openapi.vercel.sh/"]]\n';
    expect(parseCdx(cdx)).toEqual([
      { timestamp: "20260808043427", original: "https://openapi.vercel.sh/" },
      { timestamp: "20261019165703", original: "https://openapi.vercel.sh/" },
    ]);
    expect(parseCdx("[]")).toEqual([]);
  });

  it("moves a content pin to its newest capture that is an OpenAPI document, and leaves one with no capture alone", async () => {
    const spec31 = Buffer.from(JSON.stringify({ openapi: "3.1.0", info: { title: "v", version: "1" }, paths: {} }));
    const html = Buffer.from("<!doctype html><title>Wayback</title>");
    const responses = new Map<string, Buffer>([
      ["https://web.archive.org/web/20261019165703id_/https://vendor.example/openapi.json", html],
      ["https://web.archive.org/web/20260808043427id_/https://vendor.example/openapi.json", spec31],
    ]);
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://web.archive.org/cdx/search/cdx")) {
        const body = url.includes(encodeURIComponent("https://vendor.example/openapi.json"))
          ? '[["timestamp","original"],["20260808043427","https://vendor.example/openapi.json"],["20261019165703","https://vendor.example/openapi.json"]]'
          : "[]";
        return new Response(body, { status: 200 });
      }
      const bytes = responses.get(url);
      return bytes ? new Response(bytes, { status: 200 }) : new Response("gone", { status: 404 });
    }) as typeof fetch;
    const kept = (id: string, url: string) => ({ id, name: id, url, pin: "content" as const, sha256: "f".repeat(64), bytes: 10, band: "small" as const, format: "json" as const, openapi: "3.0.0", category: "c", license: "provider terms" });
    const previous = { format: 1 as const, version: "v1", pinnedAt: "t", specs: [kept("vendor", "https://vendor.example/openapi.json"), kept("lonely", "https://lonely.example/openapi.json")] };
    const candidates = [
      { id: "vendor", name: "vendor", url: "https://vendor.example/openapi.json", category: "c" },
      { id: "lonely", name: "lonely", url: "https://lonely.example/openapi.json", category: "c" },
    ];
    const cacheDir = mkdtempSync(join(tmpdir(), "corpus-gate-archive-"));
    const { manifest, failures } = await pinCandidates(candidates, { cacheDir, version: "v2", previous, archive: true, fetch: { fetcher, attempts: 1 } });
    expect(failures).toEqual([]);
    expect(manifest.specs[0]).toMatchObject({
      id: "vendor",
      pin: "archive",
      url: "https://web.archive.org/web/20260808043427id_/https://vendor.example/openapi.json",
      source: "https://vendor.example/openapi.json",
      openapi: "3.1.0",
    });
    expect(manifest.specs[1]).toEqual(previous.specs[1]);
  });
});
