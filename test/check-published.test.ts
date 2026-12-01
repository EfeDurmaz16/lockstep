// `check --published`: published SDKs as subjects, each judged against the spec over real HTTP on the
// stand-in, and the cross-SDK table of where they differ on the same calls. The two fixture packages
// are hand-written (test/fixtures/published): the TypeScript one sends "note": null when the caller
// gives no note, the Python one leaves the field out. The spec has no null for it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandOnPath, isolatedPythonEnv } from "../src/python-floor.js";
import { parsePublishedRef, publishedId, pythonRequirements } from "../src/subjects/published.js";
import type { Verdict } from "../src/verdict/types.js";
import { REPO, lockstep, sandbox, type Sandbox } from "./fixtures/engine/cli.js";

const FIXTURES = join(REPO, "test", "fixtures", "published");
const SPEC = join(FIXTURES, "widgets.yaml");
const TS = join(FIXTURES, "widgets-ts");
const PY = join(FIXTURES, "widgets-py");
const UV = commandOnPath("uv", isolatedPythonEnv().PATH);

describe("--published refs", () => {
  it("reads npm and pypi refs with a version, and names a folder by its manifest", () => {
    expect(parsePublishedRef("npm:@whop/sdk@2.8.1", REPO)).toEqual({ system: "npm", name: "@whop/sdk", version: "2.8.1" });
    expect(parsePublishedRef("pypi:whop_sdk@2.8.1", REPO)).toEqual({ system: "pypi", name: "whop_sdk", version: "2.8.1" });
    expect(parsePublishedRef("pypi:whop_sdk==2.8.1", REPO)).toEqual({ system: "pypi", name: "whop_sdk", version: "2.8.1" });
    expect(publishedId(parsePublishedRef(TS, REPO) as never)).toBe("npm:@fixture/widgets");
    expect(publishedId(parsePublishedRef(PY, REPO) as never)).toBe("pypi:widgets_sdk");
    expect(parsePublishedRef(FIXTURES, REPO)).toEqual({ bad: expect.stringMatching(/holds no package\.json, pyproject\.toml/) });
  });

  it("reads a Poetry dependency table as pip requirements, leaving python and optional packages out", () => {
    const box = sandbox("published-reqs");
    try {
      const dir = join(box.dir, "pkg");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "pyproject.toml"), '[tool.poetry.dependencies]\npython = "^3.10"\nhttpx = ">=0.21.2"\npydantic = "^2.1"\nlegacy = "~1.4"\naiohttp = { version = ">=3.14.1,<4", optional = true}\n');
      expect(pythonRequirements(dir)).toEqual(["httpx>=0.21.2", "pydantic>=2.1,<3", "legacy>=1.4,<1.5"]);
    } finally {
      box.remove();
    }
  });
});

describe.skipIf(!UV)("check --published: two SDKs, one planted difference, real HTTP on the stand-in", () => {
  let box: Sandbox;
  let verdict: Verdict;
  let status: number | null;
  beforeAll(async () => {
    box = sandbox("published");
    const result = await lockstep(box, ["check", SPEC, "--published", TS, "--published", PY, "--json", "--report", join(box.dir, "report.html")]);
    status = result.status;
    verdict = JSON.parse(result.stdout) as Verdict;
  }, 180_000);
  afterAll(() => box.remove());

  it("judges each package against the spec and blames only the one that sends null", () => {
    expect(status).toBe(1);
    const failing = verdict.findings.filter((finding) => verdict.gating.includes(finding.fingerprint));
    expect(failing.map((finding) => [finding.code, finding.subject, finding.operationKey])).toEqual([["LS-REQ-BODY-SCHEMA", "sdk:npm:@fixture/widgets", "POST /widgets"]]);
    expect(verdict.findings.filter((finding) => finding.subject === "sdk:pypi:widgets_sdk")).toEqual([]);
    const cells = Object.fromEntries(verdict.operations.map((row) => [row.operation, Object.fromEntries(row.subjects.map((cell) => [cell.subject, cell.status]))]));
    expect(cells["GET /widgets/{widget_id}"]).toEqual({ "npm:@fixture/widgets": "proven", "pypi:widgets_sdk": "proven" });
    expect(cells["POST /widgets"]).toEqual({ "npm:@fixture/widgets": "failed", "pypi:widgets_sdk": "proven" });
  });

  it("shows the planted difference in the cross table, null against absent, with the spec's side", () => {
    const cross = verdict.cross!;
    expect(cross.subjects).toEqual(["npm:@fixture/widgets", "pypi:widgets_sdk"]);
    const note = cross.rows.find((row) => row.call === "case:POST /widgets#required-only" && row.field === "body/note")!;
    expect(note.values).toEqual({ "npm:@fixture/widgets": "null", "pypi:widgets_sdk": "absent" });
    // The control sends what the spec describes for the same input: no note.
    expect(note.reference).toBe("absent");
    expect(note.spec).toEqual({ "npm:@fixture/widgets": "differs", "pypi:widgets_sdk": "matches" });
    expect(note.findings["npm:@fixture/widgets"]).toEqual(["LS-REQ-BODY-SCHEMA"]);
    const summary = cross.summary.find((row) => row.kind === "request" && row.field === "body/note")!;
    expect(summary.blamed).toEqual({ "npm:@fixture/widgets": summary.calls });
    // Nothing else differs on the wire: key order, header case and the SDKs' own headers are not differences.
    expect(cross.summary.filter((row) => row.kind === "request").map((row) => row.field)).toEqual(["body/note"]);
    expect(cross.same).toBeGreaterThan(0);
  });

  it("writes the table into the report", () => {
    const html = readFileSync(join(box.dir, "report.html"), "utf8");
    expect(html).toContain("Where the SDKs differ");
    expect(html).toContain("request body/note");
    expect(html).not.toMatch(/<script/);
  });
});

describe.skipIf(!UV)("check --published on a local package that ships only its build", () => {
  it("keeps dist/ when it copies the folder, and judges the package", async () => {
    const box = sandbox("published-dist");
    try {
      const pkg = join(box.dir, "built");
      mkdirSync(join(pkg, "dist"), { recursive: true });
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@fixture/widgets-built", version: "1.0.0", main: "dist/index.js" }));
      writeFileSync(join(pkg, "dist", "index.js"), readFileSync(join(TS, "index.js"), "utf8"));
      const result = await lockstep(box, ["check", SPEC, "--published", pkg, "--published", PY, "--json"]);
      const verdict = JSON.parse(result.stdout) as Verdict;
      const cells = Object.fromEntries(verdict.operations.map((row) => [row.operation, Object.fromEntries(row.subjects.map((cell) => [cell.subject, cell.status]))]));
      expect(cells["GET /widgets/{widget_id}"]).toEqual({ "npm:@fixture/widgets-built": "proven", "pypi:widgets_sdk": "proven" });
    } finally {
      box.remove();
    }
  }, 180_000);
});
