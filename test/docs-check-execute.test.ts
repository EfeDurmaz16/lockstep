import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { executeCall, type ExecuteTarget } from "../src/docs-check/execute.js";
import { runDocsCheck } from "../src/docs-check/index.js";
import { reportJson } from "../src/docs-check/report.js";
import { parseCurlCalls } from "../src/docs-check/shell.js";
import { buildSpecIndex, routeDocPath as matchRoute } from "../src/docs-check/spec.js";

const specPath = join(import.meta.dirname, "fixtures", "docs-check", "openapi.yaml");
const specText = readFileSync(specPath, "utf8");
const ir = parseOpenApi(specPath, specText);
const index = buildSpecIndex(ir);

function prepared(code: string) {
  const [call] = parseCurlCalls(code);
  if (!call) throw new Error("no curl call");
  const route = matchRoute(index, call.method, call.path);
  if (route.kind !== "match") throw new Error(`no route for ${call.method} ${call.path}`);
  return { call, op: route.op, path: route.path };
}

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
}

function recorder(status: number, body = "{}", headers: Record<string, string> = {}) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    sent.push({ url: String(input), method: String(init?.method), headers: { ...(init?.headers as Record<string, string>) } });
    return new Response(status === 304 ? null : body, { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof fetch;
  return { sent, fetchImpl };
}

function live(fetchImpl: typeof fetch, token = "tok_live_SECRET"): ExecuteTarget {
  return { kind: "live", baseUrl: "https://api.parcel.test/v1", token, fetchImpl };
}

describe("executing examples against a live API", () => {
  it("never sends a method that writes, whatever the docs show", async () => {
    const { sent, fetchImpl } = recorder(200);
    for (const code of [
      `curl -X POST https://api.parcel.test/v1/messages -d '{"to":"a","subject":"b"}'`,
      `curl -X DELETE https://api.parcel.test/v1/messages/msg_1`,
    ]) {
      const { call, op, path } = prepared(code);
      const { result, issue } = await executeCall(live(fetchImpl), ir, call, op, path);
      expect([result.status, result.note, issue]).toEqual([undefined, `not sent: ${call.method} is not a safe method and the target is live`, undefined]);
    }
    for (const method of ["PUT", "PATCH"]) {
      const { call, op, path } = prepared(`curl https://api.parcel.test/v1/messages/msg_1`);
      const { result } = await executeCall(live(fetchImpl), ir, call, { ...op, method: method.toLowerCase() as typeof op.method }, path);
      expect(result.note).toBe(`not sent: ${method} is not a safe method and the target is live`);
    }
    expect(sent).toEqual([]);
  });

  it("drops every credential the example carries and sends only the target token", async () => {
    const { sent, fetchImpl } = recorder(200);
    const { call, op, path } = prepared(`curl "https://api.parcel.test/v1/messages?limit=1&api_key=sk_live_DOCQ" -H "Authorization: Bearer DOC_A" -H "Cookie: s=DOC_C" -H "X-Api-Key: sk_live_DOC2" -H "X-Session-Token: DOC_S" -H "Accept: application/json"`);
    const { result } = await executeCall(live(fetchImpl), ir, call, op, path);
    expect(result.note).toBe("accepted");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers).toEqual({ accept: "application/json", authorization: "Bearer tok_live_SECRET" });
    expect(sent[0]!.url).toBe("https://api.parcel.test/v1/messages?limit=1");
    expect(JSON.stringify(sent)).not.toMatch(/DOC_|sk_live/);
  });

  it("does not count auth failures, missing ids, rate limits, server errors or redirects as drift", async () => {
    const { call, op, path } = prepared(`curl https://api.parcel.test/v1/messages/msg_9`);
    for (const [status, note] of [
      [401, "auth rejected (set LOCKSTEP_TOKEN); not counted as drift"],
      [404, "the example's id does not exist on the target; route accepted"],
      [429, "target answered 429; not counted as drift"],
      [503, "target answered 503; not counted as drift"],
      [302, "redirected to elsewhere.test; not counted as drift"],
      [304, "redirected; not counted as drift"],
    ] as const) {
      const { fetchImpl } = recorder(status, "{}", status === 302 ? { location: "https://elsewhere.test/login" } : {});
      const { result, issue } = await executeCall(live(fetchImpl), ir, call, op, path);
      expect([status, result.note, issue]).toEqual([status, note, undefined]);
    }
  });

  it("execution-rejected when the server refuses the documented request", async () => {
    const { fetchImpl } = recorder(422, '{"error":"subject is required"}');
    const { call, op, path } = prepared(`curl -X POST https://api.parcel.test/v1/messages -d '{"to":"a","subject":"b"}'`);
    const { result, issue } = await executeCall({ kind: "reference", baseUrl: "http://127.0.0.1:1", token: "ref", fetchImpl }, ir, call, op, path);
    expect(result.status).toBe(422);
    expect(issue).toMatchObject({ kind: "execution-rejected", severity: "error", found: "422" });
    expect(issue!.message).toContain('the reference server rejected POST /messages with 422: {"error":"subject is required"}');
  });

  it("keeps the live token out of every report format", async () => {
    const seen: IncomingHttpHeaders[] = [];
    const server = createServer((req, res) => {
      seen.push(req.headers);
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"data":[],"has_more":false}');
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const port = (server.address() as AddressInfo).port;
      const report = await runDocsCheck({
        source: "docs",
        pages: [{ file: "list.md", format: "markdown", text: '```bash\ncurl https://api.parcel.test/v1/messages?limit=1 -H "Authorization: Bearer DOC_A"\n```' }],
        spec: { path: specPath, ir, text: specText },
        baseUrl: `http://127.0.0.1:${port}/v1`,
        token: "tok_live_SECRET",
      });
      expect(report.examples[0]!.executions).toEqual([{ target: "live", method: "GET", url: `http://127.0.0.1:${port}/v1/messages`, status: 200, note: "accepted" }]);
      expect(seen.map((headers) => headers.authorization)).toEqual(["Bearer tok_live_SECRET"]);
      expect(JSON.stringify(reportJson(report))).not.toContain("tok_live_SECRET");
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
});
