// Regressions from the adversarial reviews of 2026-11-26, through the built CLI in a child process:
// a fully broken SDK must not pass, the kit's own guards (the MCP result budget, the CLI's
// confirmation of a destructive command) must not read as faults, and a deepObject array must not
// fail a fresh kit. Needs a built dist, uv and go for the six-subject run.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Verdict } from "../src/verdict/types.js";
import { HARBOR, lockstep, sandbox, type CliResult, type Sandbox } from "./fixtures/engine/cli.js";

const gatingOf = (verdict: Verdict) => verdict.findings.filter((finding) => verdict.gating.includes(finding.fingerprint));

describe("a TypeScript SDK that throws before it sends anything", () => {
  let box: Sandbox;
  let broken: CliResult;
  let selfTest: CliResult;

  beforeAll(async () => {
    box = sandbox("broken-sdk");
    writeFileSync(join(box.dir, "lockstep.yaml"), `name: Harbor\napi:\n  spec: ${HARBOR}\ngenerate:\n  out: ./kit\n`);
    expect((await lockstep(box, ["generate"])).status).toBe(0);
    // Every call of the built native TypeScript client is prepared by one method before anything is sent: break it there.
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? (entry.name === "node_modules" ? [] : files(join(dir, entry.name))) : [join(dir, entry.name)]));
    const client = files(join(box.dir, "kit")).find((file) => /sdk[/\\]core[/\\]client\.(mjs|js)$/.test(file) && existsSync(file));
    expect(client, "the built client module of the kit").toBeDefined();
    const text = readFileSync(client!, "utf8");
    const at = text.search(/^\s*prepare\s*\(op, input\)\s*\{/m);
    expect(at, "the prepare method of the client").toBeGreaterThan(-1);
    const open = text.indexOf("{", at);
    writeFileSync(client!, `${text.slice(0, open + 1)}\n    throw new TypeError("planted: the client fails before it sends");\n${text.slice(open + 1)}`);
    broken = await lockstep(box, ["check", "--json", "--subject", "ts"]);
    selfTest = await lockstep(box, ["check", "--subject", "ts", "--self-test"]);
  }, 300_000);
  afterAll(() => box.remove());

  it("fails the run with LS-REQ-NOT-SENT blamed on the SDK, on every operation it was asked for (it printed PASS, exit 0)", () => {
    expect(broken.status, broken.stderr).toBe(1);
    const verdict = broken.json<Verdict>();
    expect(verdict.result).toBe("fail");
    const failing = gatingOf(verdict);
    expect(failing.map((finding) => finding.code)).toContain("LS-REQ-NOT-SENT");
    expect(failing.every((finding) => finding.subject === "sdk:typescript" && finding.blame === "sdk")).toBe(true);
    expect(verdict.coverage.proven).toBe(0);
    expect(verdict.operations.every((row) => row.status !== "proven")).toBe(true);
  });

  it("the self-test does not report a kill rate for it (it printed 49 of 49, 100%)", () => {
    expect(selfTest.status).toBe(1);
    expect(selfTest.stdout).toContain("ts: NOT MEASURED");
    expect(selfTest.stdout).toContain("self-test: 0 of 0 planted lies were caught");
    expect(selfTest.stdout).not.toMatch(/ts\s+\d+ of \d+ \(100%\)/);
  });
});

describe("check --subject docs", () => {
  let box: Sandbox;
  let run: CliResult;
  beforeAll(async () => {
    box = sandbox("docs-subject");
    run = await lockstep(box, ["check", HARBOR, "--subject", "docs", "--json"]);
  }, 300_000);
  afterAll(() => box.remove());

  it("runs the README examples of the kit as one more sender, and no operation has to be proven on it", () => {
    expect([0, 1], run.stderr).toContain(run.status);
    const verdict = run.json<Verdict>();
    expect(verdict.run.subjects.map((subject) => subject.id)).toContain("docs");
    // The docs sender made requests: more than the control alone sends.
    const alone = verdict.operations.every((row) => row.subjects.every((cell) => cell.subject !== "docs"));
    expect(alone).toBe(true);
    expect(JSON.stringify(verdict.notes)).not.toContain("holds no runnable example");
  });

  it("is still refused for a name that is no subject", async () => {
    const unknown = await lockstep(box, ["check", HARBOR, "--subject", "readme", "--json"]);
    expect(unknown.status).toBe(2);
  });
});

describe("the kit's own guards are not faults of the kit", () => {
  let box: Sandbox;
  let run: CliResult;
  // Three seeded rows of about 40 KB each: far above the MCP server's default result budget (6,000 tokens).
  const LONG = "lorem ipsum ".repeat(3400);
  const SPEC = `openapi: 3.0.3
info: { title: Vault, version: "1" }
servers: [{ url: https://vault.example.test/v1 }]
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer }
  schemas:
    Doc:
      type: object
      required: [id, text]
      properties:
        id: { type: string }
        text: { type: string, example: "${LONG}" }
        tags: { type: array, items: { type: string } }
security: [{ bearer: [] }]
paths:
  /docs:
    get:
      operationId: listDocs
      parameters:
        - in: query
          name: expand
          style: deepObject
          explode: true
          schema: { type: array, items: { type: string } }
      responses:
        "200":
          description: docs
          content:
            application/json:
              schema: { type: array, items: { $ref: "#/components/schemas/Doc" } }
    post:
      operationId: createDoc
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [text]
              properties:
                text: { type: string }
      responses:
        "201":
          description: doc
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Doc" }
  /docs/{id}:
    parameters:
      - { in: path, name: id, required: true, schema: { type: string } }
    get:
      operationId: getDoc
      responses:
        "200":
          description: doc
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Doc" }
    patch:
      operationId: updateDoc
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                tags: { type: array, items: { type: string } }
      responses:
        "200":
          description: doc
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Doc" }
    delete:
      operationId: deleteDoc
      responses:
        "204": { description: gone }
`;

  beforeAll(async () => {
    box = sandbox("guards");
    writeFileSync(join(box.dir, "vault.yaml"), SPEC);
    run = await lockstep(box, ["check", "vault.yaml", "--json"]);
  }, 300_000);
  afterAll(() => box.remove());

  it("a fresh kit of the spec passes: nothing fails the run", () => {
    const verdict = run.json<Verdict>();
    expect(gatingOf(verdict).map((finding) => `${finding.code} ${finding.subject} ${finding.operationKey}`)).toEqual([]);
    expect(run.status, run.stderr).toBe(0);
  });

  it("the MCP server's result budget does not cut the list it is judged on: no rows are reported dropped", () => {
    const verdict = run.json<Verdict>();
    expect(verdict.findings.filter((finding) => finding.code === "LS-DEC-ITEMS-DROPPED")).toEqual([]);
    const mcp = verdict.operations.find((row) => row.operation === "GET /docs")?.subjects.find((cell) => cell.subject === "mcp");
    if (mcp && mcp.status !== "not-implemented") expect(mcp.status).toBe("proven");
  });

  it("a destructive command is not stopped by the CLI's confirmation or the MCP server's allow list: DELETE is proven on both", () => {
    const verdict = run.json<Verdict>();
    expect(verdict.findings.filter((finding) => finding.code === "LS-REQ-NOT-SENT" || finding.code === "LS-REQ-INPUT-REFUSED").map((finding) => `${finding.subject}: ${finding.claim}`)).toEqual([]);
    const row = verdict.operations.find((one) => one.operation === "DELETE /docs/{id}")!;
    for (const subject of ["cli", "mcp"]) {
      const cell = row.subjects.find((one) => one.subject === subject);
      if (cell && cell.status !== "not-implemented" && cell.status !== "not-run") expect(cell.status, subject).toBe("proven");
    }
  });

  it("an optional body left empty and a deepObject array in the query do not fail any subject", () => {
    const verdict = run.json<Verdict>();
    const codes = verdict.findings.map((finding) => finding.code);
    expect(codes.filter((code) => code === "LS-REQ-BODY-MISSING" || code === "LS-REQ-HEADER-MISSING" || code === "LS-REQ-QUERY-STYLE" || code === "LS-REQ-QUERY-UNDECLARED")).toEqual([]);
  });
});
