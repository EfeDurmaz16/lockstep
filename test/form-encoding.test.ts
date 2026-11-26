import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { operationsOf } from "../src/ir.js";
import { startReferenceServer } from "../src/serve.js";
import { withFetchTrace } from "../src/wire.js";
import { decodeFormText } from "../src/contract/params.js";
import type { OperationKey } from "../src/match/key.js";
import type { Subject, SubjectCall } from "../src/subjects/types.js";
import { bodyText, header } from "../src/wirekit/exchange.js";
import type { Script } from "../src/wirekit/script.js";
import { judgedInvoke } from "./helpers/judged-call.js";
import { kitRig } from "./helpers/kit-rig.js";

const FORM_SPEC = `openapi: 3.0.0
info: { title: Formy, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /widgets:
    post:
      operationId: createWidget
      requestBody:
        required: true
        content:
          application/x-www-form-urlencoded:
            schema:
              type: object
              required: [name]
              properties:
                name: { type: string }
                color: { type: string }
      responses:
        "200":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [name, color]
                properties:
                  name: { type: string }
                  color: { type: string }
`;

const UNSUPPORTED_SPEC = `openapi: 3.0.0
info: { title: Uploady, version: "1" }
paths:
  /uploads:
    post:
      operationId: createUpload
      requestBody:
        content:
          multipart/form-data:
            schema: { type: object, properties: { file: { type: string, format: binary } } }
      responses: { "200": { description: ok } }
  /nested:
    post:
      operationId: createNested
      requestBody:
        content:
          application/x-www-form-urlencoded:
            schema:
              type: object
              properties:
                card:
                  type: object
                  properties: { number: { type: string } }
      responses: { "200": { description: ok } }
`;

const MULTIPART_SPEC = `openapi: 3.0.0
info: { title: Uppy, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /files:
    post:
      operationId: createFile
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema:
              type: object
              required: [name]
              properties:
                name: { type: string }
                note: { type: string }
      responses:
        "200":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [name, note]
                properties:
                  name: { type: string }
                  note: { type: string }
`;

const RAW_SPEC = `openapi: 3.0.0
info: { title: Raw, version: "1" }
paths:
  /raw:
    post:
      operationId: putRaw
      requestBody:
        content:
          application/octet-stream:
            schema: { type: string, format: binary }
      responses: { "200": { description: ok } }
`;

const NO_ARGS = { path: {}, query: {}, headers: {}, cookies: {} };
const answer = (path: string, json: Record<string, string>): Script => ({ steps: [{ match: { method: "POST", path }, respond: [{ status: 200, body: { json } }] }] });

describe("form-urlencoded request bodies", () => {
  it("records the body encoding on the operation", () => {
    const op = operationsOf(parseOpenApi("form", FORM_SPEC)).find((item) => item.id === "createWidget");
    expect(op?.bodyEncoding).toBe("form");
  });

  it("emits form and multipart bodies and still omits a truly unsupported content-type", () => {
    const ir = parseOpenApi("unsupported", UNSUPPORTED_SPEC);
    const ops = operationsOf(ir);
    expect(ops.map((op) => op.id).sort()).toEqual(["createNested", "createUpload"]);
    expect(ops.find((op) => op.id === "createNested")?.bodyEncoding).toBe("form");
    expect(ops.find((op) => op.id === "createUpload")?.bodyEncoding).toBe("multipart");
    expect(ir.omitted ?? []).toEqual([]);
    // A content-type the emitters cannot marshal is still dropped, never sent as JSON.
    const raw = parseOpenApi("raw", RAW_SPEC);
    expect(operationsOf(raw)).toHaveLength(0);
    expect(raw.omitted).toMatchObject([
      { method: "post", path: "/raw", reason: "request body content-type application/octet-stream is not supported" },
    ]);
  });

  it("agrees across the control, TypeScript, both Python clients and the CLI on the form wire", async () => {
    const rig = await kitRig(FORM_SPEC, { name: "form" });
    try {
      const body = { name: "gizmo", color: "blue" };
      const call: SubjectCall = { callId: "create-widget", operationKey: "POST /widgets", mode: "call", input: { ...NO_ARGS, body }, script: answer("/widgets", body) };
      const subjects: Subject[] = [await rig.control(), ...(await rig.load(["ts", "python", "python-async", "cli"]))];
      const media = rig.contract.operation("POST /widgets" as OperationKey)!.body!.media[0]!;
      for (const subject of subjects) {
        const { result, judged, findings } = await judgedInvoke(rig.contract, subject, call);
        // The engine judges the call as a check run does: the wire against the input, the value against the answer.
        expect(findings, subject.spec.id).toEqual([]);
        expect(judged.proven, subject.spec.id).toBe(true);
        expect(result.records, subject.spec.id).toHaveLength(1);
        const request = result.records[0]!.exchange.request;
        // Every sender writes the form wire, not JSON, and the fields read back as the input.
        expect(header(request, "content-type"), subject.spec.id).toBe("application/x-www-form-urlencoded");
        expect(decodeFormText(media, bodyText(request)), subject.spec.id).toEqual(body);
        // The CLI drives the same SDK method, so it returns the same value; the control returns none.
        if (subject.spec.id !== "control") expect(result.outcome, subject.spec.id).toEqual({ kind: "value", value: body });
      }
    } finally {
      await rig.close();
    }
  }, 240_000);

  it("records an encoded form body back as pairs", async () => {
    const ir = parseOpenApi("form", FORM_SPEC);
    const server = await startReferenceServer(ir);
    const post = (body: string) =>
      withFetchTrace(async () =>
        fetch(`${server.url}/widgets`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        }),
      );
    try {
      const filled = await post(new URLSearchParams({ name: "gizmo", color: "blue" }).toString());
      expect(filled.traces[0]?.requestBody).toEqual({ name: "gizmo", color: "blue" });
      // An empty form body is an empty object, not the empty string a JSON parse falls back to.
      const empty = await post("");
      expect(empty.traces[0]?.requestBody).toEqual({});
    } finally {
      await server.close();
    }
  });
});

describe("multipart request bodies", () => {
  it("agrees across the control, TypeScript, and Python though every sender picks its own boundary", async () => {
    const rig = await kitRig(MULTIPART_SPEC, { name: "multipart" });
    try {
      const body = { name: "clip", note: "hi" };
      const call: SubjectCall = { callId: "create-file", operationKey: "POST /files", mode: "call", input: { ...NO_ARGS, body }, script: answer("/files", body) };
      const subjects: Subject[] = [await rig.control(), ...(await rig.load(["ts", "python"]))];
      const boundaries = new Set<string>();
      for (const subject of subjects) {
        const { result, judged, findings } = await judgedInvoke(rig.contract, subject, call);
        expect(findings, subject.spec.id).toEqual([]);
        expect(judged.proven, subject.spec.id).toBe(true);
        const request = result.records[0]!.exchange.request;
        const type = header(request, "content-type") ?? "";
        expect(type, subject.spec.id).toMatch(/^multipart\/form-data; boundary=/);
        boundaries.add(type);
        for (const [name, value] of Object.entries(body)) expect(bodyText(request), subject.spec.id).toMatch(new RegExp(`name="${name}"\r\n\r\n${value}\r\n`));
      }
      // Each sender chose its own boundary; the judge reads the parts, not the bytes.
      expect(boundaries.size).toBeGreaterThan(1);
    } finally {
      await rig.close();
    }
  }, 240_000);
});
