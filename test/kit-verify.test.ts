// verify v2 (design-pr8 3.9, stage K1): the record layer, the fixed-point layer, the states, one denominator.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GENERATOR_CONTRACT, type GeneratorRef } from "../src/generator-identity.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { generateKit, writeKit } from "../src/kit/generate.js";
import { resolveInputs } from "../src/kit/inputs.js";
import { formatRelease, RELEASE_FILE, RELEASE_SCHEMA } from "../src/kit/release.js";
import { formatVerify, formatVerifyMarkdown, verifyExitCode, verifyKit, type SealView, type VerifyReportV2 } from "../src/kit/verify.js";
import { fromVerifyJson } from "../src/findings/legacy/verify.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");
const PLANTS = resolve("bench/data/labels/wire/drift-matrix/plants.json");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-verify-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let serial = 0;
function dir(name: string): string {
  serial += 1;
  const path = join(scratch, `${serial}-${name}`);
  mkdirSync(path, { recursive: true });
  return path;
}

/** `lockstep generate openapi.yaml --out .` in `kit`, in process: the same resolveInputs, generateKit and writeKit. */
function generateIn(kit: string, generator?: GeneratorRef): void {
  const spec = join(kit, "openapi.yaml");
  const inputs = resolveInputs(kit, { cwd: kit, project: null, specOverride: spec, sanitizeIds: true, ...(generator ? { generator } : {}) });
  const view = legacyApi(spec, { text: inputs.spec.text });
  writeKit(generateKit(graphOfView(view), inputs, { view }), kit);
}

let clean = "";
beforeAll(() => {
  clean = dir("clean");
  cpSync(HARBOR, join(clean, "openapi.yaml"));
  generateIn(clean);
}, 120_000);

// verify takes a fresh file's sha256 from the fresh generation's own record instead of hashing it again, so
// that record must name the sha256 of exactly the bytes generation writes, for every file.
it("a fresh generation's record names the sha256 of every file it writes", () => {
  const inputs = resolveInputs(clean, { cwd: clean, project: null, specOverride: join(clean, "openapi.yaml"), sanitizeIds: true });
  const view = legacyApi(join(clean, "openapi.yaml"), { text: inputs.spec.text });
  const files: Record<string, string> = {};
  const userOwned = new Set<string>();
  for (const file of generateKit(graphOfView(view), inputs, { view }).files()) {
    files[file.path] = file.text();
    if (file.ownership === "user") userOwned.add(file.path);
  }
  const record = JSON.parse(files["artifact-manifest.json"]!) as { files: { path: string; sha256: string }[] };
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  // The user-owned hooks stubs are the user's once written: the record does not list them.
  expect(record.files.map((file) => file.path).sort()).toEqual(Object.keys(files).filter((path) => path !== "artifact-manifest.json" && !userOwned.has(path)).sort());
  for (const file of record.files) expect(file.sha256, file.path).toBe(sha(files[file.path]!));
});

function copyOfClean(name: string): string {
  const kit = dir(name);
  cpSync(clean, kit, { recursive: true });
  return kit;
}

function check(kit: string, extra: Partial<Parameters<typeof verifyKit>[0]> = {}): VerifyReportV2 {
  const report = verifyKit({ kitDir: kit, cwd: kit, ...extra });
  // One denominator on every report: clean + custom + drifted = recorded files + rows for unlisted paths.
  const unlisted = report.rows.filter((row) => row.state === "untracked" || row.detail.startsWith("generation now writes it")).length;
  expect(report.files.clean + report.files.custom + report.files.drifted).toBe(report.files.generated + unlisted);
  expect(report.files.drifted).toBeLessThanOrEqual(report.files.generated + unlisted);
  for (const line of report.fix) expect(line).toMatch(/^lockstep /);
  return report;
}

function edit(kit: string, file: string, find: string, replace: string): void {
  const path = join(kit, file);
  const text = readFileSync(path, "utf8");
  expect(text.includes(find), `${file} holds ${find}`).toBe(true);
  writeFileSync(path, text.replace(find, replace));
}

describe("verify v2", () => {
  it("passes a freshly generated kit with every input as recorded", () => {
    const report = check(clean);
    expect(report).toMatchObject({ format: 2, ok: true, state: "clean", record: "v2", inputsChanged: [], rows: [], fix: [], findings: [] });
    expect(report.generator.sameOutput).toBe(true);
    expect(report.files.clean).toBe(report.files.generated);
    expect(verifyExitCode(report, true)).toBe(0);
    expect(formatVerify(report)).toMatch(/^verify: kit \. matches openapi\.yaml \(\d+ files, Lockstep /);
  });

  // The 11 kit tampers of drift-matrix/DM-02 (bench/criteria/drift-matrix/matrix.ts), by their plant ids in
  // bench/data/labels/wire/drift-matrix/plants.json, with the state DM-02 requires.
  const PHONE = "        phone: { type: string, nullable: true }\n        created_at: { type: string }\n";
  const TAMPERS: Array<{ plant: string; file: string; kind: "edit" | "add" | "delete"; find?: string; replace?: string; state: string; path?: string }> = [
    { plant: "tamper-spec", file: "openapi.yaml", kind: "edit", find: PHONE, replace: PHONE.replace("        created_at", "        tier: { type: string }\n        created_at"), state: "stale", path: "*" },
    { plant: "tamper-pypath", file: "src/harbor/resources/customers.py", kind: "edit", find: '"/v1/customers"', replace: '"/v1/customer"', state: "edited" },
    { plant: "tamper-pysame", file: "src/harbor/resources/customers.py", kind: "edit", find: "/v1/customers", replace: "/v1/customerz", state: "edited" },
    // PR 7: the CLI and the MCP server are entries over the route table agent/table (DM-02 v3, PR 7); the code-mode
    // mcp.ts is gone and its plant edits the route table both fronts read.
    { plant: "tamper-cli", file: "agent/cli.ts", kind: "edit", find: 'join(kit, "agent", "table")', replace: 'join(kit, "agent", "tablz")', state: "edited" },
    { plant: "tamper-mcpserver", file: "agent/mcp-server.ts", kind: "edit", find: '"../agent/table/"', replace: '"../agent/tablz/"', state: "edited" },
    { plant: "tamper-mcpts", file: "agent/table/customers.json", kind: "edit", find: "/v1/customers", replace: "/v1/customerz", state: "edited" },
    { plant: "tamper-readme", file: "README.md", kind: "edit", find: "customers", replace: "customerz", state: "edited" },
    { plant: "tamper-gopath", file: "go/customers.go", kind: "edit", find: "/v1/customers", replace: "/v1/customerz", state: "edited" },
    { plant: "tamper-dist", file: "dist/sdk/resources/customers.mjs", kind: "edit", find: "/v1/customers", replace: "/v1/customerz", state: "edited" },
    { plant: "tamper-planted", file: "src/harbor/_planted.py", kind: "add", state: "untracked" },
    { plant: "tamper-deleted", file: "go/health.go", kind: "delete", state: "missing" },
  ];

  it("names the labeled state for each of the 11 planted kit edits (DM-02) and exits 1", () => {
    const labeled = new Set((JSON.parse(readFileSync(PLANTS, "utf8")) as { cases: Array<{ id: string }> }).cases.map((row) => row.id));
    for (const tamper of TAMPERS) {
      expect(labeled.has(tamper.plant), tamper.plant).toBe(true);
      const kit = copyOfClean(tamper.plant);
      if (tamper.kind === "edit") edit(kit, tamper.file, tamper.find!, tamper.replace!);
      else if (tamper.kind === "add") writeFileSync(join(kit, tamper.file), "import os\n");
      else unlinkSync(join(kit, tamper.file));
      const report = check(kit);
      expect(verifyExitCode(report, false), `${tamper.plant}: ${formatVerify(report)}`).toBe(1);
      expect(report.state).toBe("drift");
      const named = report.rows.filter((row) => row.state === tamper.state && (tamper.path === "*" || row.path === (tamper.path ?? tamper.file)));
      expect(named.length, `${tamper.plant}: ${JSON.stringify(report.rows.slice(0, 3))}`).toBeGreaterThan(0);
      expect(report.findings.length).toBe(report.files.drifted);
      expect(report.findings.every((finding) => finding.tool === "verify" && finding.evidenceClass === "artifact-diff")).toBe(true);
      if (tamper.plant === "tamper-spec") {
        expect(report.inputsChanged).toEqual(["spec"]);
        expect(report.rows.find((row) => row.path === "openapi.yaml")).toMatchObject({ state: "stale", detail: "spec changed since generation" });
        // sdk.ts re-exports the sdk/ tree (design-pr6 D4): the customer model is where the new field shows.
        expect(report.rows.find((row) => row.path === "sdk/models/customers.ts")).toMatchObject({ state: "stale" });
        expect(report.rows.every((row) => row.state === "stale")).toBe(true);
      }
      if (tamper.state === "edited") {
        expect(report.rows).toEqual([expect.objectContaining({ path: tamper.file, state: "edited" })]);
        expect(report.fix).toEqual(["lockstep generate"]);
      }
    }
  }, 120_000);

  // Ported from the deleted test/github-bump.test.ts: the bumped changelog survives regeneration and the proof; a hand edit does not.
  it("passes a kit whose CHANGELOG.md renders a bump from release.json, and calls a hand edit to it edited", () => {
    const kit = copyOfClean("bumped");
    mkdirSync(join(kit, ".lockstep"), { recursive: true });
    writeFileSync(join(kit, RELEASE_FILE), formatRelease({ schema: RELEASE_SCHEMA, version: "0.2.0", entries: [
      { version: "0.2.0", date: "2026-12-01", level: "minor", notes: "### Breaking\n\n- `Order.status` no longer accepts `cancelled`." },
      { version: "0.1.0", level: "initial", notes: "" },
    ] }));
    generateIn(kit);
    expect(readFileSync(join(kit, "CHANGELOG.md"), "utf8")).toContain("## [0.2.0]");
    expect(check(kit)).toMatchObject({ ok: true, state: "clean" });
    edit(kit, "CHANGELOG.md", "no longer accepts", "still accepts");
    const report = check(kit);
    expect(verifyExitCode(report, false)).toBe(1);
    expect(report.rows).toEqual([expect.objectContaining({ path: "CHANGELOG.md", state: "edited" })]);
  });

  it("calls a deleted generated file missing, with a hand-delete message, never another Lockstep version", () => {
    const kit = copyOfClean("deleted");
    unlinkSync(join(kit, "quickstart.py"));
    const report = check(kit);
    expect(report.rows).toEqual([{ path: "quickstart.py", state: "missing", detail: "deleted by hand: generation writes this file, and lockstep generate restores it" }]);
    const text = formatVerify(report);
    expect(text).not.toMatch(/another (Lockstep )?version/i);
    expect(text).toContain("1 of");
  });

  it("calls a kit another generator wrote a generator upgrade: exit 0, exit 1 with --strict, both builds named", () => {
    const a: GeneratorRef = { name: "lockstep", version: "0.4.1", contract: GENERATOR_CONTRACT, commit: "a".repeat(40), tree: `sha256:${"1".repeat(64)}` };
    const b: GeneratorRef = { name: "lockstep", version: "0.5.0", contract: GENERATOR_CONTRACT + 1, commit: "b".repeat(40), tree: `sha256:${"2".repeat(64)}` };
    const kit = dir("generator-a");
    cpSync(HARBOR, join(kit, "openapi.yaml"));
    generateIn(kit, a);
    const report = check(kit, { running: b });
    expect(report).toMatchObject({ state: "generator-upgrade", ok: true, rows: [], fix: ["lockstep generate"], generator: { recorded: a, running: b, sameOutput: false } });
    expect(verifyExitCode(report, false)).toBe(0);
    expect(verifyExitCode(report, true)).toBe(1);
    const strict = check(kit, { running: b, strict: true });
    expect(strict.ok).toBe(false);
    const text = formatVerify(strict);
    expect(text).toContain(`generated by Lockstep 0.4.1 (contract ${GENERATOR_CONTRACT}, build aaaaaaa), checked by Lockstep 0.5.0 (contract ${GENERATOR_CONTRACT + 1}, build bbbbbbb)`);
    expect(text).toContain("--strict fails");
    // Layer A still sees a hand edit when the generators differ.
    edit(kit, "README.md", "customers", "customerz");
    const edited = check(kit, { running: b });
    expect(edited.state).toBe("drift");
    expect(edited.rows).toEqual([expect.objectContaining({ path: "README.md", state: "edited" })]);
    expect(formatVerify(edited)).toContain("build aaaaaaa");
    // A build with the same contract and major.minor is checked as a fixed point, and this kit is one.
    const sibling = check(copyOfClean("sibling"), { running: { name: "lockstep", version: "0.0.0-dev", contract: GENERATOR_CONTRACT, commit: "c".repeat(40), tree: `sha256:${"4".repeat(64)}` } });
    expect(sibling).toMatchObject({ state: "clean", generator: { sameOutput: true } });
  }, 120_000);

  it("checks a fixed point with a sibling build and reports a byte the record and a fresh generation disagree on as stale", () => {
    const kit = copyOfClean("not-fixed-point");
    const manifestPath = join(kit, "artifact-manifest.json");
    const readme = `${readFileSync(join(kit, "README.md"), "utf8")}\nOlder generator footer.\n`;
    writeFileSync(join(kit, "README.md"), readme);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { files: Array<{ path: string; bytes: number; sha256: string; gitBlob: string }> };
    const entry = manifest.files.find((file) => file.path === "README.md")!;
    entry.bytes = Buffer.byteLength(readme);
    entry.sha256 = createHash("sha256").update(readme).digest("hex");
    entry.gitBlob = createHash("sha1").update(`blob ${entry.bytes}\0`).update(readme).digest("hex");
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const report = check(kit);
    expect(report.inputsChanged).toEqual([]);
    expect(report.rows).toEqual([expect.objectContaining({ path: "README.md", state: "stale" })]);
    expect(report.rows[0]!.detail).toContain("the record and a fresh generation disagree");
  });

  it("finds an edit hidden by a record that names this build's tree with another contract", () => {
    const kit = copyOfClean("forged-contract");
    const manifestPath = join(kit, "artifact-manifest.json");
    const readme = `${readFileSync(join(kit, "README.md"), "utf8")}\nA hand edit with its row rewritten.\n`;
    writeFileSync(join(kit, "README.md"), readme);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { generator: GeneratorRef; files: Array<{ path: string; bytes: number; sha256: string; gitBlob: string }> };
    const entry = manifest.files.find((file) => file.path === "README.md")!;
    entry.bytes = Buffer.byteLength(readme);
    entry.sha256 = createHash("sha256").update(readme).digest("hex");
    entry.gitBlob = createHash("sha1").update(`blob ${entry.bytes}\0`).update(readme).digest("hex");
    const running = manifest.generator;
    manifest.generator = { ...running, contract: running.contract - 1 };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const report = check(kit, { running });
    expect(report.state).toBe("drift");
    expect(verifyExitCode(report, false)).toBe(1);
    expect(report.rows).toEqual([expect.objectContaining({ path: "README.md", state: "stale" })]);
    expect(formatVerify(report)).toContain("the record was edited");
  });

  it("names the upgrade command for a format 1 record and still checks its files", () => {
    const kit = copyOfClean("v1-record");
    const v2 = JSON.parse(readFileSync(join(kit, "artifact-manifest.json"), "utf8")) as { graph: string; files: Array<{ path: string; bytes: number; sha256: string }> };
    const v1 = {
      format: 1,
      irSha256: v2.graph.slice("sha256:".length),
      irFormat: 2,
      self: "excluded",
      generator: { name: "lockstep", version: "0.2.0", action: `EfeDurmaz16/lockstep@${"f".repeat(40)}` },
      files: v2.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
    };
    writeFileSync(join(kit, "artifact-manifest.json"), `${JSON.stringify(v1, null, 2)}\n`);
    const report = check(kit);
    expect(report).toMatchObject({ record: "v1", state: "generator-upgrade", ok: true, inputsChanged: [], fix: ["lockstep generate"] });
    expect(report.generator.recorded).toEqual({ name: "lockstep", version: "0.2.0", contract: 0 });
    expect(report.notes.join("\n")).toContain("artifact-manifest.json is format 1 (written by Lockstep 0.2.0 (contract 0)): it records no input digests, so only the files are checked; lockstep generate rewrites it as format 2");
    edit(kit, "sdk.ts", "export", "export /* x */");
    const edited = check(kit);
    expect(edited.state).toBe("drift");
    expect(edited.rows).toEqual([expect.objectContaining({ path: "sdk.ts", state: "edited" })]);
  });

  it("exits 2 and names generate when the record is missing or not a record", () => {
    const kit = copyOfClean("no-record");
    unlinkSync(join(kit, "artifact-manifest.json"));
    const missing = check(kit);
    expect(missing).toMatchObject({ record: "missing", ok: false, fix: ["lockstep generate"] });
    expect(verifyExitCode(missing, false)).toBe(2);
    expect(formatVerify(missing)).toContain("has no usable generation record");
    writeFileSync(join(kit, "artifact-manifest.json"), "{ not json\n");
    expect(verifyExitCode(check(kit), false)).toBe(2);
  });

  it("passes an edit the seal names as custom, and fails one it does not", () => {
    const kit = copyOfClean("sealed");
    const manifest = JSON.parse(readFileSync(join(kit, "artifact-manifest.json"), "utf8")) as { files: Array<{ path: string; sha256: string }> };
    edit(kit, "README.md", "customers", "customerz");
    const mine = createHash("sha256").update(readFileSync(join(kit, "README.md"))).digest("hex");
    unlinkSync(join(kit, "quickstart.py"));
    const seal: SealView = {
      edits: new Map([["README.md", { base: manifest.files.find((file) => file.path === "README.md")!.sha256, mine }]]),
      deletes: new Set(["quickstart.py"]),
    };
    const report = check(kit, { seal });
    expect(report).toMatchObject({ state: "custom", ok: true, fix: [] });
    expect(report.rows.map((row) => [row.path, row.state])).toEqual([["README.md", "custom"], ["quickstart.py", "custom-deleted"]]);
    expect(report.files.custom).toBe(2);
    edit(kit, "README.md", "customerz", "customerq");
    expect(check(kit, { seal }).rows.find((row) => row.path === "README.md")?.state).toBe("edited");
  });

  it("names conflict markers, an unparsable lock and a symlink", () => {
    const kit = copyOfClean("odd-states");
    writeFileSync(join(kit, "README.md"), "<<<<<<< mine\na\n=======\nb\n>>>>>>> generated\n");
    writeFileSync(join(kit, "lockstep.lock"), "{ not json\n");
    const outside = join(dir("outside"), "sdk.ts");
    writeFileSync(outside, readFileSync(join(kit, "sdk.ts")));
    unlinkSync(join(kit, "sdk.ts"));
    symlinkSync(outside, join(kit, "sdk.ts"));
    const report = check(kit);
    const state = (path: string): string | undefined => report.rows.find((row) => row.path === path)?.state;
    expect(state("README.md")).toBe("conflict");
    expect(state("lockstep.lock")).toBe("edited");
    expect(report.rows.find((row) => row.path === "lockstep.lock")?.detail).toContain("does not parse");
    expect(state("sdk.ts")).toBe("unreadable");
    expect(report.state).toBe("drift");
  });

  it("writes findings the legacy adapter reads as they are", () => {
    const kit = copyOfClean("findings");
    edit(kit, "agent/cli.ts", 'join(kit, "agent", "table")', 'join(kit, "agent", "tablz")');
    const report = check(kit);
    expect(fromVerifyJson(JSON.parse(JSON.stringify(report)))).toEqual(report.findings);
    expect(report.findings[0]).toMatchObject({ code: "LS-VERIFY-EDITED", kind: "edited", subject: "kit:cli", anchors: ["file:agent/cli.ts"], fix: { command: "lockstep generate" } });
    expect(formatVerifyMarkdown(report)).toContain("| `agent/cli.ts` | edited |");
  });

  it("keeps the generator version inside artifact-manifest.json only", () => {
    const sentinel = "9.8.7-sentinel-k1";
    const kit = dir("sentinel");
    cpSync(HARBOR, join(kit, "openapi.yaml"));
    generateIn(kit, { name: "lockstep", version: sentinel, contract: GENERATOR_CONTRACT, commit: "d".repeat(40), tree: `sha256:${"3".repeat(64)}` });
    const holders: string[] = [];
    const walk = (rel: string): void => {
      for (const entry of readdirSync(join(kit, rel), { withFileTypes: true })) {
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path);
        else {
          const text = readFileSync(join(kit, path), "utf8");
          if (text.includes(sentinel) || text.includes("d".repeat(40)) || text.includes("3".repeat(64))) holders.push(path);
        }
      }
    };
    walk("");
    expect(holders).toEqual(["artifact-manifest.json"]);
  }, 120_000);
});
