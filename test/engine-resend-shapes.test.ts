// Two shapes of the Resend spec that failed `lockstep check` on a fresh kit (bench cold-start CS-01),
// through the built CLI against the engine's own HTTP stand-in on every subject:
// - an after-id list (`after` + `has_more`, items whose id has one example value): the scripted pages
//   must continue at each page's last item id, so a correct pager is not stopped by "repeated page";
// - a form array with explode false (`folders=inbox,sent`): the items are joined by a literal comma,
//   the delimiter the document declares; an encoded comma (%2C) is a comma inside one item.
// Needs a built dist, uv and go for the six-subject run.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Verdict } from "../src/verdict/types.js";
import { lockstep, sandbox, type CliResult, type Sandbox } from "./fixtures/engine/cli.js";

const gatingOf = (verdict: Verdict) => verdict.findings.filter((finding) => verdict.gating.includes(finding.fingerprint));

const SPEC = `openapi: 3.1.0
info: { title: Mailer, version: 1.0.0 }
servers: [{ url: https://api.mailer.example }]
security: [{ bearer: [] }]
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer }
  schemas:
    Email:
      type: object
      properties:
        object: { type: string, example: email }
        id: { type: string, format: uuid, example: 4ef9a417-02e9-4d39-ad75-9611e0fcc33c }
        subject: { type: string, example: Hello }
paths:
  /emails:
    get:
      operationId: listEmails
      parameters:
        - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100 } }
        - { in: query, name: after, schema: { type: string } }
        - { in: query, name: before, schema: { type: string } }
      responses:
        "200":
          description: emails
          content:
            application/json:
              schema:
                type: object
                properties:
                  object: { type: string, example: list }
                  has_more: { type: boolean, example: false }
                  data: { type: array, items: { $ref: "#/components/schemas/Email" } }
  /threads:
    get:
      operationId: listThreads
      parameters:
        - in: query
          name: folders
          required: false
          style: form
          explode: false
          schema:
            type: array
            items: { type: string, enum: [inbox, archive, spam, sent, trash] }
          example: [inbox, sent]
      responses:
        "200":
          description: threads
          content:
            application/json:
              schema:
                type: object
                properties:
                  object: { type: string, example: list }
                  data:
                    type: array
                    items:
                      type: object
                      properties:
                        id: { type: string, example: t_1 }
`;

describe("lockstep check on a fresh kit of Resend's list shapes", () => {
  let box: Sandbox;
  let run: CliResult;

  beforeAll(async () => {
    box = sandbox("resend-shapes");
    writeFileSync(join(box.dir, "mailer.yaml"), SPEC);
    run = await lockstep(box, ["check", "mailer.yaml", "--json"]);
  }, 300_000);
  afterAll(() => box.remove());

  it("an after-id list is walked to its end on every subject: no repeated page, no dropped rows", () => {
    const verdict = run.json<Verdict>();
    const list = verdict.findings.filter((finding) => finding.operationKey === "GET /emails").map((finding) => `${finding.code} ${finding.subject}: ${finding.claim}`);
    expect(list.filter((line) => /repeated page|LS-DEC-ITEMS-DROPPED|LS-DEC-THREW-ON-SUCCESS/.test(line))).toEqual([]);
    // The page walk was run, not refused: the list is proven on every subject that implements it.
    const row = verdict.operations.find((one) => one.operation === "GET /emails")!;
    expect(row.subjects.filter((cell) => cell.status !== "not-implemented" && cell.status !== "proven").map((cell) => `${cell.subject} ${cell.status} ${cell.reason ?? ""}`)).toEqual([]);
  });

  it("a form array with explode false is sent comma-joined and read as its items on every subject", () => {
    const verdict = run.json<Verdict>();
    expect(verdict.findings.filter((finding) => finding.operationKey === "GET /threads").map((finding) => `${finding.code} ${finding.subject}: ${finding.claim}`)).toEqual([]);
  });

  it("nothing fails the run", () => {
    const verdict = run.json<Verdict>();
    expect(gatingOf(verdict).map((finding) => `${finding.code} ${finding.subject} ${finding.operationKey}`)).toEqual([]);
    expect(run.status, run.stderr).toBe(0);
  });
});
