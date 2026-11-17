// Every way a credential reached the HAR or the draft in the review of #94.
// Each case sends one secret through `lockstep record` to an upstream that
// echoes everything it got back, then checks the HAR and the recovered draft
// for the secret in any of the forms it can take in a file: raw, JSON-escaped
// and percent-encoded.
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recoverFrom } from "../src/recover/command.js";
import { startRecorder } from "../src/recover/proxy.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-recover-leaks-"));
let upstream: ReturnType<typeof createServer>;
let target = "";

beforeAll(async () => {
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/v1/orders")) {
        res.end(JSON.stringify({ data: [{ id: "ord_1", created_at: "2026-11-01T10:00:00Z", status: "shipped", lang: "english", author: "tolkien" }, { id: "ord_2", created_at: "2026-11-02T10:00:00Z", status: "shipped", lang: "english", author: "tolkien" }] }));
        return;
      }
      const basic = /^Basic (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
      res.end(JSON.stringify({ path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8"), ...(basic ? { decoded: Buffer.from(basic, "base64").toString("utf8") } : {}) }));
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

/** Occurrences of a secret in a file, in every encoding a writer could have used. */
function hits(text: string, secret: string): number {
  const forms = new Set([secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), JSON.stringify(JSON.stringify(secret).slice(1, -1)).slice(1, -1)]);
  let count = 0;
  for (const form of forms) count += text.split(form).length - 1;
  return count;
}

let counter = 0;
async function record(send: (base: string) => Promise<unknown>): Promise<{ har: string; draft: string; review: string }> {
  counter += 1;
  const file = join(scratch, `t${counter}.har`);
  const recorder = await startRecorder({ target, out: file });
  await send(recorder.url);
  await recorder.close();
  const report = await recoverFrom({ sdks: [], har: [file], postman: [], docs: [] });
  return { har: readFileSync(file, "utf8"), draft: JSON.stringify(report.document), review: JSON.stringify(report.review) };
}

const post = (base: string, path: string, contentType: string, body: string | FormData, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { method: "POST", headers: { ...(typeof body === "string" ? { "content-type": contentType } : {}), ...headers }, body });

describe("record: a secret never reaches the HAR, whatever the body claims to be", () => {
  it("JSON sent as a form, which is what curl -d does by default", async () => {
    const secret = "PW-curl-default-9911";
    const out = await record((base) => post(base, "/v1/login", "application/x-www-form-urlencoded", JSON.stringify({ username: "ada", password: secret })));
    expect(hits(out.har, secret)).toBe(0);
    expect(hits(out.draft, secret)).toBe(0);
    // The body is read as the JSON it is, not as one form field named after the whole text.
    expect(out.draft).not.toContain("{\\\"username");
    expect(out.draft).toContain("\"username\"");
  });

  it("JSON sent as text/plain", async () => {
    const secret = "PW-text-plain-5521";
    const out = await record((base) => post(base, "/v1/login", "text/plain", JSON.stringify({ username: "ada", password: secret })));
    expect(hits(out.har, secret)).toBe(0);
  });

  it("an XML body", async () => {
    const secret = "PW-xml-body-7731";
    const out = await record((base) => post(base, "/v1/login", "application/xml", `<login><user>ada</user><password>${secret}</password></login>`));
    expect(hits(out.har, secret)).toBe(0);
    expect(out.har).toContain("<user>ada</user>");
  });

  it.each(["pwd", "passwd", "pass", "pin", "otp", "passphrase", "cvc"])("a JSON field named %s", async (name) => {
    const secret = `S-${name}-80417`;
    const out = await record((base) => post(base, "/v1/verify", "application/json", JSON.stringify({ user: "ada", [name]: secret })));
    expect(hits(out.har, secret)).toBe(0);
  });

  it("a card number nested under card", async () => {
    const secret = "4242424242424242";
    const out = await record((base) => post(base, "/v1/charges", "application/json", JSON.stringify({ amount: 100, card: { number: secret, exp_month: 12 } })));
    expect(hits(out.har, secret)).toBe(0);
    expect(out.har).toContain("exp_month");
  });

  it("a whole object under a secret name", async () => {
    const secret = "nested-cred-value-6612";
    const out = await record((base) => post(base, "/v1/connect", "application/json", JSON.stringify({ name: "x", credentials: { kind: "basic", value: secret } })));
    expect(hits(out.har, secret)).toBe(0);
  });

  it.each(["x-auth", "x-session-id", "x-csrf", "x-csrf-token", "x-xsrf-token"])("a header named %s", async (name) => {
    const secret = `H-${name}-66190`;
    const out = await record((base) => fetch(`${base}/v1/me`, { headers: { [name]: secret } }));
    expect(hits(out.har, secret)).toBe(0);
  });

  it("a bot token in the URL path, in the HAR, the draft and the review", async () => {
    const secret = "123456:AAF_secret_path_token";
    const out = await record((base) => fetch(`${base}/bot${secret}/getMe`));
    expect(hits(out.har, secret)).toBe(0);
    expect(hits(out.draft, secret)).toBe(0);
    expect(hits(out.review, secret)).toBe(0);
    expect(out.draft).toContain("\"/{token}/getMe\"");
    expect(out.review).toContain("credential");
  });

  it("an echoed password with a quote and a backslash, JSON-escaped in the file", async () => {
    const secret = 'pw"quo\\te-4471';
    const out = await record((base) => post(base, "/v1/login", "application/x-www-form-urlencoded", new URLSearchParams({ username: "ada", password: secret }).toString()));
    expect(hits(out.har, secret)).toBe(0);
  });

  it("an echoed password shorter than six characters", async () => {
    const secret = "zq7k9";
    const out = await record((base) => post(base, "/v1/login", "application/x-www-form-urlencoded", `username=ada&password=${secret}`));
    expect(hits(out.har, secret)).toBe(0);
  });

  it("the password inside Basic auth, echoed decoded", async () => {
    const secret = "basicpw-5521";
    const out = await record((base) => fetch(`${base}/v1/me`, { headers: { authorization: `Basic ${Buffer.from(`ada:${secret}`).toString("base64")}` } }));
    expect(hits(out.har, secret)).toBe(0);
  });

  it("a multipart field value, echoed in the raw body", async () => {
    const secret = "mp-secret-4471";
    const form = new FormData();
    form.set("username", "ada");
    form.set("password", secret);
    const out = await record((base) => post(base, "/v1/login", "", form));
    expect(hits(out.har, secret)).toBe(0);
  });
});

describe("record: the scrub removes credentials, not data", () => {
  it("keeps values of query parameters that only look like key names, and cookie preferences", async () => {
    const out = await record((base) => fetch(`${base}/v1/orders?sort_key=created_at&keyword=shipped&author=tolkien&page_token=abc`, { headers: { authorization: "Bearer tok_abcdefgh12345", cookie: "lang=english; sid=s3ss10n-value-x" } }));
    expect(out.har).not.toContain("tok_abcdefgh12345");
    expect(out.har).not.toContain("s3ss10n-value-x");
    const har = JSON.parse(out.har) as { log: { entries: Array<{ request: { url: string }; response: { content: { text: string } } }> } };
    const entry = har.log.entries[0]!;
    expect(new URL(entry.request.url).searchParams.get("sort_key")).toBe("created_at");
    expect(new URL(entry.request.url).searchParams.get("keyword")).toBe("shipped");
    expect(JSON.parse(entry.response.content.text).data[0]).toEqual({ id: "ord_1", created_at: "2026-11-01T10:00:00Z", status: "shipped", lang: "english", author: "tolkien" });
    expect(out.draft).not.toContain("\"[REDACTED]\"");
    expect(out.draft).toContain("\"created_at\"");
  });
});

describe("recover: a draft never names a path after a secret", () => {
  it("keeps a Postman token variable used inside a segment as a hole", async () => {
    const secret = "987654:AAH_postman_variable_tok";
    const collection = {
      info: { name: "Bot", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
      variable: [{ key: "botToken", value: secret }, { key: "baseUrl", value: "https://api.bot.test" }],
      item: [{ name: "Get me", request: { method: "GET", url: { raw: "{{baseUrl}}/bot{{botToken}}/getMe", host: ["{{baseUrl}}"], path: ["bot{{botToken}}", "getMe"] } } }],
    };
    const file = join(scratch, "bot.postman.json");
    writeFileSync(file, JSON.stringify(collection));
    const report = await recoverFrom({ sdks: [], har: [], postman: [file], docs: [] });
    const text = JSON.stringify(report);
    expect(hits(text, secret)).toBe(0);
    expect(Object.keys((report.document as { paths: Record<string, unknown> }).paths)).toEqual(["/{botToken}/getMe"]);
  });

  it("flags a property name that is [REDACTED] instead of shipping it silently", async () => {
    const { recover } = await import("../src/recover/build.js");
    const report = recover({
      sources: [{ id: "har:t", kind: "traffic", label: "t.har", location: "t.har", items: 1, notes: [] }],
      sdks: [],
      docs: [],
      exchanges: [{ source: "har:t", method: "GET", url: "https://api.t.test/v1/things", requestHeaders: {}, status: 200, responseHeaders: {}, responseBody: { mediaType: "application/json", text: JSON.stringify({ "[REDACTED]": "x", name: "a" }) }, where: "t.har#1" }],
    });
    expect(report.review.find((item) => item.severity === "high" && item.title.includes("[REDACTED]"))).toBeDefined();
  });
});
