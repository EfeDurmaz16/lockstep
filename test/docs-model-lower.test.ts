import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findHoles, holeTable } from "../src/docs/holes.js";
import { lowerCli } from "../src/docs/lower/cli-call.js";
import { lowerCurl, parseCurlCalls, parseShell } from "../src/docs/lower/curl.js";
import { lowerHttp, parseHttpBlock } from "../src/docs/lower/http.js";
import { responseReadsOf } from "../src/docs/lower/reads.js";
import { lowerResponse } from "../src/docs/lower/response.js";
import { goLocalName, lowerSdkCalls } from "../src/docs/lower/sdk-call.js";
import { docValueToJson, type SdkCall, type WireCall } from "../src/docs/types.js";
import { readSdk } from "../src/read/index.js";

// Lowering a docs block to the request it shows. The curl, HTTP and CLI rows re-assert what
// test/docs-check-http.test.ts and test/docs-check-sdk.test.ts hold for the moved readers; the SDK rows
// read snippets through PR 4's frontends against two tiny local SDKs.

const fill = () => undefined;

describe("curl (moved from v1 docs-check shell.ts)", () => {
  it("keeps ANSI-C $'...' bodies, line continuations and the URL span", () => {
    const code = "curl -X POST 'https://api.shop.test/v2/orders' \\\n  -H 'Content-Type: application/json' \\\n  -d $'{\\n  \"id\": \"o_1\",\n  \"status\": \"open\"\n}'";
    const [call] = parseCurlCalls(code);
    expect(call!.method).toBe("POST");
    expect(call!.body).toMatchObject({ kind: "json", value: { id: "o_1", status: "open" } });
    expect(code.slice(call!.spans.url!.start, call!.spans.url!.end)).toBe("'https://api.shop.test/v2/orders'");
    const [wire] = lowerCurl(code);
    expect(wire).toMatchObject({ kind: "wire", method: "POST", host: "api.shop.test", path: "/v2/orders", via: "curl", body: { encoding: "json", fields: ["id", "status"] } });
    expect(docValueToJson(wire!.body!.value, fill)).toEqual({ id: "o_1", status: "open" });
    expect(code.slice(wire!.span.start, wire!.span.end).startsWith("curl -X POST")).toBe(true);
  });

  it("reads -XPOST, --json, -G with -d as query, and a $ prompt", () => {
    expect(lowerCurl("$ curl -XPOST https://api.shop.test/v2/orders --json '{\"id\":\"1\",\"status\":\"open\"}'")[0]).toMatchObject({ method: "POST", body: { encoding: "json" } });
    const [get] = lowerCurl("curl -G https://api.shop.test/v2/orders -d status=paid -d store_id=s1");
    expect(get).toMatchObject({ method: "GET", query: [["status", { t: "lit", v: "paid" }], ["store_id", { t: "lit", v: "s1" }]] });
    expect(get!.body).toBeUndefined();
    expect(parseShell("# comment\ncurl a | jq .id").map((command) => command.words[0]!.value)).toEqual(["curl", "jq"]);
  });

  it("turns placeholders into holes of the block's table, and keeps a placeholder host", () => {
    const code = "curl -X DELETE {{baseUrl}}/emails/$EMAIL_ID -H \"Authorization: Bearer $RESEND_API_KEY\" -d '{\"to\": \"<email>\"}'";
    const table = holeTable(code, findHoles(code, "curl"));
    const [wire] = lowerCurl(code, table);
    expect(wire).toMatchObject({ method: "DELETE", host: "{{baseUrl}}", path: "/emails/$EMAIL_ID" });
    const to = table.holes.findIndex((hole) => hole.raw === "<email>");
    expect(wire!.body!.value).toEqual({ t: "obj", fields: [["to", { t: "hole", hole: to }]] });
    expect(docValueToJson(wire!.body!.value, (hole) => (hole === to ? "a@b.co" : undefined))).toEqual({ to: "a@b.co" });
  });

  it("reads form bodies, -F multipart and -u as Basic auth", () => {
    const [form] = lowerCurl("curl https://api.x.com/oauth/token -d 'grant_type=authorization_code&code=CODE'");
    expect(form).toMatchObject({ method: "POST", body: { encoding: "form", fields: ["grant_type", "code"] } });
    const [multi] = lowerCurl("curl https://api.x.com/files -H 'Content-Type: multipart/form-data' -F purpose=docs -u key:");
    expect(multi).toMatchObject({ body: { encoding: "multipart", fields: ["purpose"] }, headers: [["Content-Type", { t: "lit" }], ["Authorization", { t: "lit", v: "Basic key:" }]] });
  });
  it("-F is multipart with no Content-Type header (Resend contact imports gave request-content-type)", () => {
    const [multi] = lowerCurl("curl -X POST https://api.x.com/contacts/imports -F 'file=@contacts.csv;type=text/csv' -F on_conflict=upsert");
    expect(multi).toMatchObject({ body: { encoding: "multipart", fields: ["file", "on_conflict"] } });
  });
});

describe("raw HTTP (moved from v1 docs-check shell.ts)", () => {
  it("reads a raw HTTP block with a Host header", () => {
    const [call] = parseHttpBlock("GET /v2/orders/o_1 HTTP/1.1\nHost: api.shop.test\nAccept: application/json\n");
    expect(call).toMatchObject({ method: "GET", host: "api.shop.test", path: "/v2/orders/o_1" });
    expect(lowerHttp("GET /v2/orders/o_1 HTTP/1.1\nHost: api.shop.test\nAccept: application/json\n")[0]).toMatchObject({ kind: "wire", via: "http", method: "GET", host: "api.shop.test", path: "/v2/orders/o_1" });
  });

  it("reads a JSON body after the blank line", () => {
    const [wire] = lowerHttp('POST /v1/emails HTTP/1.1\nContent-Type: application/json\n\n{"to": "a@b.co"}');
    expect(wire).toMatchObject({ method: "POST", path: "/v1/emails", body: { encoding: "json", fields: ["to"] } });
    expect(wire!.host).toBeUndefined();
  });
});

describe("CLI (moved parseCliInvocations, plus the CliCall shape)", () => {
  it("splits command words, flags and positionals; a flag with no value is boolean", () => {
    const [call] = lowerCli("parcel messages send --to a --subject hi --dry-run", ["parcel"]);
    expect(call).toMatchObject({ kind: "cli", bin: "parcel", command: ["messages", "send"], flags: [["--to", { t: "lit", v: "a" }], ["--subject", { t: "lit", v: "hi" }], ["--dry-run", true]], positionals: [] });
  });

  it("reads npx, env assignments, --flag=value and an id positional", () => {
    const [call] = lowerCli("FOO=1 npx --yes mail emails update em_123 --scheduled-at=2026-01-01", ["mail"]);
    expect(call).toMatchObject({ command: ["emails", "update"], flags: [["--scheduled-at", { t: "lit", v: "2026-01-01" }]], positionals: [{ t: "hole" }] });
    const [get] = lowerCli("resend emails get 4ef9a417-02e9-4d39-ad75-9611e0fcc33c", ["resend"]);
    expect(get).toMatchObject({ command: ["emails", "get"], positionals: [{ t: "lit", v: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c" }] });
    expect(lowerCli("npm install resend", ["resend"])).toEqual([]);
  });
});

describe("response samples", () => {
  it("removes comments and ellipses outside strings and marks the sample partial", () => {
    const sample = lowerResponse('{\n  "url": "https://x.dev//a",\n  "records": [\n    // ... other records ...\n    { "type": "CNAME" },\n  ],\n  "note": "wait..."\n}', "API Response Example");
    expect(sample).toMatchObject({ kind: "response", partial: true });
    expect(sample.kind === "response" && docValueToJson(sample.value, fill)).toEqual({ url: "https://x.dev//a", records: [{ type: "CNAME" }], note: "wait..." });
  });

  it("reads the status from the title, keeps a plain sample whole, and refuses text that is not JSON", () => {
    expect(lowerResponse('{"id": "re_123"}', "201 Created")).toMatchObject({ kind: "response", status: 201, partial: false, value: { t: "obj", fields: [["id", { t: "lit", v: "re_123" }]] } });
    expect(lowerResponse("[{\"a\": 1}, ...]", undefined)).toMatchObject({ kind: "response", partial: true });
    expect(lowerResponse("HTTP/1.1 200 OK", "Response")).toMatchObject({ kind: "none", reason: "parse-failed" });
  });
});

describe("SDK snippets through PR 4's frontends", () => {
  const scratch = mkdtempSync(join(tmpdir(), "lockstep-docs-model-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const fixtures = join(import.meta.dirname, "fixtures");

  it("TypeScript: client construction, a call chain, its object argument, and a resolved method", async () => {
    const { model } = await readSdk(join(fixtures, "docs", "model", "sdk-ts"), { legacy: "off" });
    const code = [
      "import { Resend } from 'resend';",
      "const resend = new Resend('re_xxxxxxxxx');",
      "const { data } = await resend.emails.send({ from: 'Acme <a@acme.dev>', to: ['b@x.dev'], subject: 'hi' });",
      "await resend.segments.metrics({ dimensions: ['segment'] });",
    ].join("\n");
    const table = holeTable(code, findHoles(code, "code"));
    const calls = await lowerSdkCalls(code, "ts", { packages: [{ name: "resend", language: "ts", model }], scratch }, table);
    expect(calls.map((call) => call.kind)).toEqual(["sdk", "sdk"]);
    const [send, metrics] = calls as SdkCall[];
    expect(send).toMatchObject({ package: "resend", chain: ["emails", "send"], resolved: { callPath: "emails.send", operation: "POST /emails" } });
    expect(Object.keys(send!.named)).toEqual(["from", "to", "subject"]);
    expect(code.slice(send!.span.start, send!.span.end)).toContain("resend.emails.send");
    expect(metrics).toMatchObject({ chain: ["segments", "metrics"] });
    expect(metrics!.resolved).toBeUndefined();
    expect(readdirSync(scratch)).toEqual([]);
  });

  it("TypeScript: fetch in a script is a wire call, with the URL's variable as a hole", async () => {
    const code = "const id = process.env.EMAIL_ID;\nconst res = await fetch(`https://api.resend.com/emails/${id}`, { method: 'PATCH', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, body: JSON.stringify({ subject: 'x' }) });";
    const [wire] = (await lowerSdkCalls(code, "ts", { packages: [], scratch })) as WireCall[];
    expect(wire).toMatchObject({ kind: "wire", via: "script", method: "PATCH", host: "api.resend.com", path: "/emails/{id}", body: { encoding: "json", fields: ["subject"] } });
    expect(wire!.headers[0]![0]).toBe("Authorization");
  });

  it("Python: a module client, keyword arguments, a dict variable, and a resolved method", async () => {
    const { model } = await readSdk(join(fixtures, "read", "python", "resend"), { legacy: "off" });
    const code = [
      "import resend",
      "",
      'resend.api_key = "re_xxxxxxxxx"',
      "",
      "first_page = resend.Contacts.list(limit=50)",
      'params: resend.Emails.SendParams = {"from": "a@acme.dev", "to": ["b@x.dev"]}',
      "email = resend.Emails.send(params)",
    ].join("\n");
    const calls = (await lowerSdkCalls(code, "python", { packages: [{ name: "resend", language: "python", model }], scratch })) as SdkCall[];
    expect(calls.map((call) => call.chain)).toEqual([["Contacts", "list"], ["Emails", "send"]]);
    expect(calls[0]).toMatchObject({ package: "resend", named: { limit: { t: "lit", v: 50 } }, resolved: { callPath: "Contacts.list" } });
    expect(Object.keys(calls[1]!.named)).toEqual(["from", "to"]);
  });

  it("Python: requests is a wire call; a client built from an import is a client", async () => {
    const code = [
      "import requests",
      "from acme import Acme",
      "client = Acme(api_key=API_KEY)",
      "client.orders.create(sku='a')",
      'r = requests.post("https://api.acme.dev/orders", json={"sku": "a"}, headers={"Authorization": f"Bearer {api_key}"})',
    ].join("\n");
    const calls = await lowerSdkCalls(code, "python", { packages: [], scratch });
    expect(calls).toMatchObject([
      { kind: "sdk", package: "acme", chain: ["orders", "create"], named: { sku: { t: "lit", v: "a" } } },
      { kind: "wire", via: "script", method: "POST", host: "api.acme.dev", path: "/orders", body: { encoding: "json", fields: ["sku"] } },
    ]);
  });

  it("Go: a composite literal argument and net/http with headers", async () => {
    const code = [
      'client := resend.NewClient("re_123")',
      'sent, err := client.Emails.Send(&resend.SendEmailRequest{From: "a", To: []string{"b"}})',
      'req, _ := http.NewRequest("POST", "https://api.resend.com/emails", strings.NewReader(`{"to":"b"}`))',
      'req.Header.Set("Authorization", "Bearer re_x")',
    ].join("\n");
    const prelude = 'package main\nimport (\n"net/http"\n"strings"\n"github.com/resend/resend-go/v2"\n)\nfunc main() {\n';
    const calls = await lowerSdkCalls(`${prelude}${code}\n}`, "go", { packages: [], scratch });
    expect(calls).toMatchObject([
      { kind: "sdk", package: "github.com/resend/resend-go/v2", chain: ["Emails", "Send"], named: { From: { t: "lit", v: "a" } } },
      { kind: "wire", method: "POST", host: "api.resend.com", path: "/emails", headers: [["Authorization", { t: "lit", v: "Bearer re_x" }]], body: { encoding: "json", fields: ["to"] } },
    ]);
  });

  it("Go: a fragment with no imports still lowers net/http (standard-library imports are added)", async () => {
    const code = ['body := strings.NewReader(`{"name": "Ada"}`)', 'req, _ := http.NewRequest("PATCH", "https://api.harbor.test/v1/customers/cus_1", body)', 'req.Header.Set("Content-Type", "application/json")'].join("\n");
    const calls = await lowerSdkCalls(code, "go", { packages: [], scratch });
    expect(calls).toMatchObject([{ kind: "wire", method: "PATCH", path: "/v1/customers/cus_1", body: { encoding: "json", fields: ["name"] }, span: { start: code.indexOf("req, _") } }]);
  });

  it("Go: a fragment names the --sdk module without importing it; a composite literal and a package function are not clients", async () => {
    const code = ['sc := stripe.NewClient("sk_test")', "params := &stripe.CustomerListParams{}", 'params.SetStripeAccount("acct_1")', "c, err := sc.V1Customers.Create(context.TODO(), params)"].join("\n");
    const calls = await lowerSdkCalls(code, "go", { packages: [{ name: "github.com/stripe/stripe-go/v87", language: "go" }], scratch });
    expect(calls.map((call) => (call.kind === "sdk" ? call.chain.join(".") : call.kind))).toEqual(["V1Customers.Create"]);
    expect([goLocalName("github.com/stripe/stripe-go/v87"), goLocalName("github.com/resend/resend-go/v2"), goLocalName("github.com/acme/go-acme")]).toEqual(["stripe", "resend", "acme"]);
  });

  it("a snippet with no call lowers to nothing, and a language with no frontend says so", async () => {
    expect(await lowerSdkCalls("const x = 1 + 2;", "ts", { packages: [], scratch })).toEqual([]);
    expect(await lowerSdkCalls("Resend.api_key = 'x'", "ruby", { packages: [], scratch })).toMatchObject([{ kind: "none", reason: "no-call-found" }]);
  });
});

describe("response fields a code example reads (lower/reads.ts)", () => {
  const at = (code: string, line: string) => ({ start: code.indexOf(line), end: code.indexOf(line) + line.length });
  it("reads attribute, subscript and get() reads from an SDK result, and leaves method calls out", () => {
    const ts = 'const order = await harbor.orders.retrieve("ord_1");\nconsole.log(order.createdAt, order.customer?.name);\norder.toString();';
    expect(responseReadsOf(ts, "ts", at(ts, "const order"), "sdk")).toEqual([["createdAt"], ["customer", "name"]]);
    const py = 'order = client.orders.get("ord_1")\nprint(order["created_at"], order.get("status"))';
    expect(responseReadsOf(py, "python", at(py, "order ="), "sdk")).toEqual([["created_at"], ["status"]]);
  });
  it("reads the JSON body of a wire call: .json() on the same line or a later one, and Go struct tags", () => {
    const py = 'page = requests.get(url).json()\nfor o in page["data"]: pass';
    expect(responseReadsOf(py, "python", at(py, "page ="), "wire")).toEqual([["data"]]);
    const ts = 'const res = await fetch(url);\nconst body = await res.json();\nconsole.log(body.id, res.status);';
    expect(responseReadsOf(ts, "ts", at(ts, "const res"), "wire")).toEqual([["id"]]);
    const go = 'resp, _ := http.DefaultClient.Do(req)\nvar order struct {\n\tID string `json:"id"`\n\tAt string `json:"created_at,omitempty"`\n}\njson.NewDecoder(resp.Body).Decode(&order)';
    expect(responseReadsOf(go, "go", at(go, "resp"), "wire")).toEqual([["id"], ["created_at"]]);
    expect(responseReadsOf("req, _ := http.NewRequest(\"GET\", u, nil)", "go", { start: 0, end: 5 }, "wire")).toEqual([]);
  });
});
