// Hand-written targets of the release train (design-pr8 2.10, 3.12): the SDK read by PR 4's reader, joined to
// the ChangeSet per operation. Ported from the deleted test/github-handwritten.test.ts ("hand-written Harbor
// SDKs against v2"), whose regex scanner the reader replaced. The native differ gives the causes.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildChangeSet, loadedSpec, type ChangeInput } from "../src/change/changeset.js";
import { DEFAULT_POLICY } from "../src/change/model.js";
import { GitHubClient } from "../src/github/client.js";
import { inputsOf } from "../src/kit/inputs.js";
import { readSdkIsolated } from "../src/read/isolate.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { handwrittenImpact, handwrittenPlan, referenceOf } from "../src/train/handwritten.js";
import type { TrainTarget } from "../src/train/manifest.js";

const V1 = resolve("examples/harbor/openapi.yaml");
const V2 = resolve("examples/harbor/openapi-v2.yaml");
const PYTHON = resolve("examples/harbor/clients/python");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-train-handwritten-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }, cacheDir: join(scratch, "cache"), now: () => new Date("2026-12-01T00:00:00Z") });

function side(path: string): ChangeInput["base"] {
  return inputsOf({}, { cwd: dirname(path), project: null, specOverride: path, specText: readFileSync(path, "utf8") });
}

async function changeOf(before: string, after: string) {
  const input: ChangeInput = { base: side(before), head: side(after), policy: DEFAULT_POLICY };
  const set = await buildChangeSet(input, runtime, { engine: "native" });
  return { set, head: loadedSpec(input.head).graph };
}

const target = (checkout?: string): TrainTarget => ({ id: "python", kind: "sdk", language: "python", repo: "acme/harbor-python", path: "", ownership: "handwritten", versionPolicy: "independent", ...(checkout ? { checkout } : {}) });

describe("a hand-written SDK against a spec change", () => {
  it("points at the file and line of each call a change reaches, and finds no call for the Python client's misspelled route", async () => {
    const { set, head } = await changeOf(V1, V2);
    const sdk = (await readSdkIsolated(PYTHON, { languages: ["python"] })).model;
    const rows = handwrittenImpact(set, sdk, referenceOf(head));
    const lines = readFileSync(join(PYTHON, "sdk.py"), "utf8").split("\n");
    // examples/harbor/clients/python/sdk.py posts to /v1/shipment: the known published-client bug.
    expect(rows.find((row) => row.operation === "POST /v1/shipments")).toMatchObject({ sites: [] });
    const called = rows.filter((row) => row.sites.length);
    expect(called.length).toBeGreaterThan(0);
    for (const row of called) {
      for (const site of row.sites) {
        expect(site.file).toBe("sdk.py");
        expect(lines[site.line - 1], `${row.operation} at ${site.line}`).toContain(row.operation.split(" ")[1]!.split("{")[0]!);
      }
    }
  }, 120_000);

  it("reports a call to an operation the spec removed, at its file and line", async () => {
    // Reverse the change: v2 is the old spec, v1 the new one, so listShipments is removed.
    const { set, head } = await changeOf(V2, V1);
    const dir = mkdtempSync(join(scratch, "removed-"));
    writeFileSync(join(dir, "client.py"), "class Client:\n    def list_shipments(self):\n        return self._request(\"GET\", \"/v1/shipments\")\n");
    const sdk = (await readSdkIsolated(dir, { languages: ["python"] })).model;
    const rows = handwrittenImpact(set, sdk, referenceOf(head));
    expect(rows.find((row) => row.operation === "GET /v1/shipments")).toMatchObject({ sites: [{ file: "client.py", line: 3 }] });
  }, 120_000);

  it("says so when there was no checkout to read, instead of calling every operation uncalled", async () => {
    const { set, head } = await changeOf(V1, V2);
    const plan = await handwrittenPlan(target(), {
      runtime, client: new GitHubClient({ write: false }), set, policy: DEFAULT_POLICY, spec: { input: V2, text: readFileSync(V2, "utf8") }, cwd: scratch,
      manifest: { schema: "lockstep.train/v1", path: join(scratch, "train.yml"), targets: [target()] }, write: false, today: "2026-12-01", headGraph: head,
    });
    expect(plan.body).toContain("Not read: no checkout to read");
    expect(plan.body).not.toContain("no call found in the SDK");
    expect(plan.body).toMatch(/- \[ \] `POST \/v1\/shipments`: .* <!-- lockstep:item [0-9a-f]{12} -->/);
    expect(plan.notes.some((note) => note.startsWith("not read: no checkout"))).toBe(true);
    expect(plan.action).toEqual({ kind: "open-issue" });
    // The same findings give the same body.
    const again = await handwrittenPlan(target(), {
      runtime, client: new GitHubClient({ write: false }), set, policy: DEFAULT_POLICY, spec: { input: V2, text: readFileSync(V2, "utf8") }, cwd: scratch,
      manifest: { schema: "lockstep.train/v1", path: join(scratch, "train.yml"), targets: [target()] }, write: false, today: "2026-12-01", headGraph: head,
    });
    expect(again.body).toBe(plan.body);
  }, 120_000);
});
