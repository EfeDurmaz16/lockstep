// Shared by test/org-fix-*.test.ts: read a Harbor fixture with the real reader, turn its claims into kernel findings
// against examples/harbor/openapi.yaml, and wrap them as the judged findings and the fix context plan.ts takes; and a
// loopback package registry serving packages built from these fixtures, for the proof tests.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "../../../../src/findings/index.js";
import { claimsFor } from "../../../../src/read/claims/claim.js";
import { claimToFinding } from "../../../../src/read/claims/findings.js";
import { readSdk, type ReadResult } from "../../../../src/read/index.js";
import { referenceFromSpec, referenceOperations } from "../../../../src/read/reference.js";
import { loadSpecView } from "../../../../src/read/spec-view.js";
import { planFix, type FixContext, type FixPlan } from "../../../../src/org/fix/plan.js";
import type { FamilyReference } from "../../../../src/org/judged/reference.js";
import type { JudgedFinding } from "../../../../src/org/judged/types.js";
import type { JudgedKind } from "../../../../src/org/judged/kinds.js";
import type { OrgInventory, OrgSurface, PackageSystem } from "../../../../src/org/types.js";
import { createRuntimeContext, DEFAULT_ENDPOINTS, type Endpoints, type RuntimeContext } from "../../../../src/runtime/index.js";
import { startRecordingServer, type RecordingServer } from "../../../../src/wirekit/server.js";

export const FIX_FIXTURES = import.meta.dirname;
export const HARBOR_SPEC = join(import.meta.dirname, "..", "..", "..", "..", "examples", "harbor", "openapi.yaml");

const model = referenceFromSpec(loadSpecView([HARBOR_SPEC]));
export const HARBOR_REFERENCE: FamilyReference = {
  family: "",
  model,
  from: { kind: "user-spec", link: HARBOR_SPEC },
  operations: referenceOperations(model).length,
  coverage: 1,
  deprecated: new Set(),
};

/** The producer kinds these fixtures give, as the judged layer names them (src/org/judged/kinds.ts KINDS). */
const JUDGED: Record<string, JudgedKind> = {
  "verb-drift": "verb-or-path-differs",
  "path-drift": "verb-or-path-differs",
  "missing-in-sdk": "endpoint-missing-in-sdk",
  "sdk-only": "sdk-calls-undocumented",
};

export function surfaceOf(id: string, language: string, pkg?: { system: PackageSystem; name: string; version: string }): OrgSurface {
  const [owner = "harbor", name = "sdk"] = id.split("#")[0]!.split("/");
  return {
    id,
    kind: "sdk",
    language,
    repo: { host: "github.com", owner, name, sha: "0".repeat(40), defaultBranch: "main" },
    dir: id.includes("#") ? id.slice(id.indexOf("#") + 1) : "",
    ...(pkg ? { package: { ...pkg, manifest: "package.json" } } : {}),
    otherPackages: [],
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    provenance: "first-party",
    because: [],
    archived: false,
    pushedAt: "2026-11-01T00:00:00Z",
    description: "",
    manifests: [],
  };
}

export function inventoryOf(surfaces: OrgSurface[]): OrgInventory {
  return {
    schema: "lockstep.inventory/v1",
    org: "harbor",
    logins: ["harbor"],
    input: { kind: "org", login: "harbor" },
    scannedAt: "2026-11-01T00:00:00Z",
    apis: [{ id: "", name: "Harbor", specs: [{ path: HARBOR_SPEC, baseUrl: "http://127.0.0.1:8788" }], surfaces }],
    skipped: [],
    limits: { restCalls: 0, rawFetches: 0, registryCalls: 0, gitFetches: 0, clones: 0, wallMs: 0, offline: true, complete: true },
  };
}

export async function readFixture(dir: string): Promise<ReadResult> {
  return readSdk(dir, {});
}

/** The kernel findings of one read against Harbor, with the judged kind and the shown disposition. */
export function judgedOf(read: ReadResult, surface: string): JudgedFinding[] {
  const set = claimsFor(read, model);
  const out: JudgedFinding[] = [];
  for (const claim of set.claims) {
    if (claim.kind === "sends") continue;
    const finding: Finding = claimToFinding(claim, { tool: "fleet", subject: `sdk:${read.model.label}`, reference: model, model: read.model });
    const kind = JUDGED[finding.kind];
    if (kind) out.push({ finding, kind, family: "", surface, basis: "finding", disposition: "shown" });
  }
  return out;
}

export function contextOf(surfaces: OrgSurface[], reads: Record<string, ReadResult>): FixContext {
  return { inventory: inventoryOf(surfaces), reads: new Map(Object.entries(reads)), reference: HARBOR_REFERENCE, generatedTarget: () => undefined };
}

export function findingOn(findings: readonly JudgedFinding[], operationKey: string, kind: JudgedKind): JudgedFinding {
  const hit = findings.find((row) => row.finding.operationKey === operationKey && row.kind === kind);
  if (!hit) throw new Error(`no ${kind} finding on ${operationKey}: ${findings.map((row) => `${row.kind} ${row.finding.operationKey}`).join(", ")}`);
  return hit;
}

/* ------------------------------------------------------------- fixture registry */

export interface FixtureRegistry {
  /** Serves the npm packument and tarballs, and the PyPI JSON and wheel, built from the fixtures. */
  registry: RecordingServer;
  /** Behind every other endpoint: it must see no request. */
  sentinel: RecordingServer;
  /** Served path -> bytes. */
  files: Map<string, Buffer>;
  runtime: RuntimeContext;
  close(): Promise<void>;
}

/** An npm tarball (package/ inside) of a copy of the TypeScript fixture, its index.js edited by `edit`. */
function tarball(scratch: string, name: string, edit: (index: string) => string): Buffer {
  const stage = join(scratch, "stage", name);
  mkdirSync(join(stage, "package"), { recursive: true });
  cpSync(join(FIX_FIXTURES, "harbor-ts"), join(stage, "package"), { recursive: true });
  const index = join(stage, "package", "index.js");
  writeFileSync(index, edit(readFileSync(index, "utf8")));
  const out = join(scratch, "stage", `${name}.tgz`);
  const made = spawnSync("tar", ["-czf", out, "-C", stage, "package"]);
  if (made.status !== 0) throw new Error(`tar failed: ${made.stderr}`);
  return readFileSync(out);
}

/** A pure-Python wheel of a copy of the Python fixture, its _client.py edited by `edit`. */
function wheel(scratch: string, name: string, edit: (client: string) => string): Buffer {
  const stage = join(scratch, "stage", name);
  cpSync(join(FIX_FIXTURES, "harbor-py", "harbor_sdk"), join(stage, "harbor_sdk"), { recursive: true });
  const client = join(stage, "harbor_sdk", "_client.py");
  writeFileSync(client, edit(readFileSync(client, "utf8")));
  const out = join(scratch, "stage", `${name}.whl`);
  const script = "import sys, zipfile, os\nwith zipfile.ZipFile(sys.argv[1], 'w') as z:\n  for root, _, names in os.walk(sys.argv[2]):\n    for n in sorted(names):\n      p = os.path.join(root, n); z.write(p, os.path.relpath(p, sys.argv[2]))";
  const made = spawnSync("python3", ["-c", script, out, stage]);
  if (made.status !== 0) throw new Error(`zip failed: ${made.stderr}`);
  return readFileSync(out);
}

/** The planted verb drift reverted: shipments.create sends POST, as the spec declares. */
export function revertedVerb(text: string): string {
  return text.replace(`"PUT", "/v1/shipments"`, `"POST", "/v1/shipments"`);
}

/**
 * A loopback registry with @harbor-fixture/sdk 1.0.0 (the planted fixture) and 0.9.0 (exports nothing), and, when
 * `withWheel`, harbor-fixture-sdk 1.0.1 (the verb reverted). A runtime whose npm and PyPI endpoints are the registry
 * and whose every other endpoint is the sentinel.
 */
export async function startFixtureRegistry(scratch: string, withWheel: boolean): Promise<FixtureRegistry> {
  const files = new Map<string, Buffer>();
  const registry = await startRecordingServer({
    responder: (request) => {
      const body = files.get(request.path);
      if (!body) return undefined;
      if (request.path.endsWith(".tgz") || request.path.endsWith(".whl")) return { status: 200, headers: { "content-type": "application/octet-stream" }, body: { base64: body.toString("base64") } };
      return { status: 200, headers: { "content-type": "application/json" }, body: { json: JSON.parse(body.toString("utf8")) } };
    },
  });
  const sentinel = await startRecordingServer();
  const tgz = (version: string): string => `/@harbor-fixture/sdk/-/sdk-${version}.tgz`;
  const integrity = (bytes: Buffer): string => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  const versions: Array<[string, Buffer]> = [
    ["1.0.0", tarball(scratch, "planted", (text) => text)],
    ["0.9.0", tarball(scratch, "empty", () => `"use strict";\nmodule.exports = {};\n`)],
  ];
  for (const [version, bytes] of versions) files.set(tgz(version), bytes);
  const packument = { name: "@harbor-fixture/sdk", versions: Object.fromEntries(versions.map(([version, bytes]) => [version, { dist: { tarball: `${registry.url}${tgz(version)}`, integrity: integrity(bytes) } }])) };
  files.set("/@harbor-fixture%2fsdk", Buffer.from(JSON.stringify(packument)));
  if (withWheel) {
    const whl = wheel(scratch, "fixed", revertedVerb);
    const path = "/packages/harbor_fixture_sdk-1.0.1-py3-none-any.whl";
    files.set(path, whl);
    const urls = [
      { packagetype: "sdist", filename: "harbor-fixture-sdk-1.0.1.tar.gz", url: `${registry.url}/packages/harbor-fixture-sdk-1.0.1.tar.gz` },
      { packagetype: "bdist_wheel", filename: "harbor_fixture_sdk-1.0.1-py3-none-any.whl", url: `${registry.url}${path}`, digests: { sha256: createHash("sha256").update(whl).digest("hex") } },
    ];
    files.set("/pypi/harbor-fixture-sdk/1.0.1/json", Buffer.from(JSON.stringify({ urls })));
  }
  const others = Object.fromEntries(Object.keys(DEFAULT_ENDPOINTS).map((key) => [key, sentinel.url])) as unknown as Endpoints;
  const runtime = createRuntimeContext({
    cwd: scratch,
    processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
    cacheDir: join(scratch, "cache"),
    endpoints: { ...others, npm: registry.url, pypi: registry.url },
  });
  return {
    registry,
    sentinel,
    files,
    runtime,
    async close() {
      await registry.close();
      await sentinel.close();
      await runtime.workspace.dispose();
    },
  };
}

export type FailingTestPlan = Extract<FixPlan, { kind: "failingTest" }>;

/** The failing-test plan of one finding, pinned to a package version, keyed by its fingerprint. */
export function failingTestOf(ctx: FixContext, findings: readonly JudgedFinding[], operationKey: string, kind: JudgedKind, version: string): [string, FailingTestPlan] {
  const finding = findingOn(findings, operationKey, kind);
  const made = planFix(finding, ctx);
  if (made.kind !== "failingTest" || !made.proof.package) throw new Error(`expected a failing test for ${operationKey}, got ${made.kind}`);
  return [finding.finding.fingerprint, { ...made, proof: { state: "not-run", package: { ...made.proof.package, version } } }];
}
