// lockstep record must never write a credential to disk. The upstream here is a
// real HTTP server that echoes what it received and sets a session cookie, so a
// secret can come back in a response body, a header or a cookie.
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRecord } from "../src/recover/command.js";
import { readHar } from "../src/recover/har.js";
import { startRecorder } from "../src/recover/proxy.js";
import { authFromRequest, redactHeaders, redactUrl } from "../src/recover/redact.js";

const BEARER = "rec_bearer_7f3a9c2e1b";
const API_KEY = "rec_apikey_44e1d0c9";
const SESSION = "rec_session_0a9b8c7d";
const PASSWORD = "rec-password-hunter22";
const CLIENT_SECRET = "rec_client_secret_5e6f";
const QUERY_KEY = "rec_query_key_31c2";
const SECRETS = [BEARER, API_KEY, SESSION, PASSWORD, CLIENT_SECRET, QUERY_KEY];

const scratch = mkdtempSync(join(tmpdir(), "lockstep-recover-record-"));
let upstream: ReturnType<typeof createServer>;
let target = "";

beforeAll(async () => {
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.setHeader("set-cookie", [`sid=${SESSION}; Path=/; HttpOnly`, "theme=dark"]);
      res.setHeader("x-echo-auth", String(req.headers.authorization ?? ""));
      res.end(JSON.stringify({ path: req.url, saw: req.headers.authorization, body: Buffer.concat(chunks).toString("utf8"), access_token: BEARER, count: 3 }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
  const address = upstream.address();
  target = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  rmSync(scratch, { recursive: true, force: true });
});

async function session(base: string): Promise<void> {
  await fetch(`${base}/v1/login`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `username=ada&password=${PASSWORD}&client_secret=${CLIENT_SECRET}` });
  await fetch(`${base}/v1/notes?limit=2&api_key=${QUERY_KEY}`, { headers: { authorization: `Bearer ${BEARER}`, cookie: `sid=${SESSION}; theme=dark`, "x-api-key": API_KEY } });
  await fetch(`${base}/v1/notes`, { method: "POST", headers: { authorization: `Bearer ${BEARER}`, "content-type": "application/json" }, body: JSON.stringify({ title: "a", password: PASSWORD, nested: { token: BEARER, count: 2 } }) });
}

describe("lockstep record: redaction by default", () => {
  it("forwards every request and writes a HAR with no credential in it", async () => {
    const out = join(scratch, "traffic.har");
    const recorder = await startRecorder({ target, out });
    await session(recorder.url);
    await recorder.close();
    const text = readFileSync(out, "utf8");
    for (const secret of SECRETS) expect(text, `leaked ${secret}`).not.toContain(secret);
    expect(text).toContain("Bearer [REDACTED]");
    expect(recorder.exchanges).toHaveLength(3);
  });

  it("keeps what inference needs: scheme word, header, cookie and query names, JSON types", async () => {
    const out = join(scratch, "kept.har");
    const recorder = await startRecorder({ target, out });
    await session(recorder.url);
    await recorder.close();
    const [, list, create] = readHar(JSON.parse(readFileSync(out, "utf8")), "har:kept").exchanges;
    expect(list!.requestHeaders.authorization).toBe("Bearer [REDACTED]");
    expect(list!.requestHeaders.cookie).toBe("sid=[REDACTED]; theme=[REDACTED]");
    expect(list!.requestHeaders["x-api-key"]).toBe("[REDACTED]");
    expect(new URL(list!.url).searchParams.get("api_key")).toBe("[REDACTED]");
    expect(new URL(list!.url).searchParams.get("limit")).toBe("2");
    expect(authFromRequest(list!.requestHeaders, list!.url)).toEqual({ kind: "http", scheme: "bearer" });
    expect(list!.responseHeaders["set-cookie"]).toBe("sid=[REDACTED]\ntheme=[REDACTED]");
    const body = JSON.parse(create!.requestBody!.text!);
    expect(body).toEqual({ title: "a", password: "[REDACTED]", nested: { token: "[REDACTED]", count: 2 } });
    const response = JSON.parse(create!.responseBody!.text!);
    expect(response.access_token).toBe("[REDACTED]");
    expect(response.count).toBe(3);
  });

  it("redacts a browser HAR on read, before inference sees it", () => {
    const url = redactUrl(`https://user:pw@api.test/x?apiKey=${QUERY_KEY}&page=2`);
    expect(url).toBe("https://api.test/x?apiKey=[REDACTED]&page=2");
    expect(redactHeaders({ Authorization: `Basic ${BEARER}`, "X-Custom-Token": API_KEY, accept: "application/json" })).toEqual({ authorization: "Basic [REDACTED]", "x-custom-token": "[REDACTED]", accept: "application/json" });
  });

  it("runs a test command with the proxy URL in its environment and exits with its result", async () => {
    const out = join(scratch, "command.har");
    const script = `fetch(process.env.API_URL + "/v1/health", { headers: { authorization: "Bearer ${BEARER}" } }).then((r) => process.exit(r.ok ? 0 : 3))`;
    const passed = await runRecord({ target, out, env: "API_URL", command: [process.execPath, "-e", script] });
    expect(passed.exitCode).toBe(0);
    expect(passed.stderr).toContain("1 exchange(s)");
    expect(readFileSync(out, "utf8")).not.toContain(BEARER);
    const failed = await runRecord({ target, out: join(scratch, "fail.har"), command: [process.execPath, "-e", "process.exit(4)"] });
    expect(failed.exitCode).toBe(1);
  });

  it("keeps a request path that starts with // on the target host, credentials and all", async () => {
    const recorder = await startRecorder({ target });
    const { request } = await import("node:http");
    const body = await new Promise<string>((resolve, reject) => {
      const url = new URL(recorder.url);
      const req = request({ host: url.hostname, port: url.port, path: "//other.invalid/steal", headers: { authorization: `Bearer ${BEARER}` } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      });
      req.on("error", reject);
      req.end();
    });
    await recorder.close();
    expect(recorder.failures).toBe(0);
    expect(JSON.parse(body)).toMatchObject({ path: "//other.invalid/steal" });
    expect(new URL(recorder.exchanges[0]!.url).host).toBe(new URL(target).host);
  });

  it("sends a redirect into the API back through the recorder and counts links that bypass it", async () => {
    const api = createServer((req, res) => {
      const self = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
      if (req.url === "/redir") {
        res.statusCode = 302;
        res.setHeader("location", `${self}/v1/elsewhere?x=1`);
        res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [], next: `${self}/v1/notes?page=2` }));
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", () => resolve()));
    const apiUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
    const recorder = await startRecorder({ target: apiUrl });
    const redirect = await fetch(`${recorder.url}/redir`, { redirect: "manual" });
    expect(redirect.headers.get("location")).toBe(`${recorder.url}/v1/elsewhere?x=1`);
    await fetch(`${recorder.url}/v1/notes`);
    const har = await recorder.close();
    await new Promise<void>((resolve) => api.close(() => resolve()));
    // The HAR keeps what the API said.
    expect(har.log.entries[0]!.response.redirectURL).toBe(`${apiUrl}/v1/elsewhere?x=1`);
    expect(recorder.directLinks).toBe(1);
  });

  it("answers 502 and records nothing when the target is down", async () => {
    const recorder = await startRecorder({ target: "http://127.0.0.1:9" });
    const response = await fetch(`${recorder.url}/v1/notes`);
    expect(response.status).toBe(502);
    const har = await recorder.close();
    expect(har.log.entries).toHaveLength(0);
    expect(recorder.failures).toBe(1);
  });
});
