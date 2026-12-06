import { describe, expect, it } from "vitest";
import { parseFenceContract } from "../src/docs/fence.js";
import { findHoles, holeTable, templateOf } from "../src/docs/holes.js";
import { classifyHost, inferApiHosts } from "../src/docs/hosts.js";
import type { DocBlock, Hole } from "../src/docs/types.js";

// The three lexicons of the docs model (design PR 9 section 3.6): placeholders, hosts and fence contracts.
// Each row is one placeholder form, one host form or one fence form seen on a real docs site.

const holes = (code: string, syntax: DocBlock["syntax"] = "curl") => findHoles(code, syntax).map((hole) => [hole.raw, hole.kind, hole.name]);

describe("hole lexicon", () => {
  it.each<[string, DocBlock["syntax"], Array<[string, Hole["kind"], string]>]>([
    ["curl https://api.x.com/v1/<<CUSTOMER_ID>>", "curl", [["<<CUSTOMER_ID>>", "id", "CUSTOMER_ID"]]],
    ["curl https://api.x.com/v1/users/<user_id>", "curl", [["<user_id>", "id", "user_id"]]],
    ["curl {{baseUrl}}/emails", "curl", [["{{baseUrl}}", "host", "baseUrl"]]],
    ["curl https://api.x.com/emails/{email_id}", "curl", [["{email_id}", "id", "email_id"]]],
    ["curl https://api.x.com/emails/:id", "curl", [[":id", "id", "id"]]],
    ["curl -H \"Authorization: Bearer $RESEND_API_KEY\" https://api.resend.com/emails", "curl", [["$RESEND_API_KEY", "credential", "RESEND_API_KEY"]]],
    ["curl -H \"X-Token: ${TOKEN}\" https://api.x.com/a", "curl", [["${TOKEN}", "credential", "TOKEN"]]],
    ["curl -H 'Authorization: Bearer YOUR_API_KEY' https://api.x.com", "curl", [["YOUR_API_KEY", "credential", "YOUR_API_KEY"]]],
    ["curl -u sk_test_4eC39HqLyjWDarjtT1zdp7dc: https://api.stripe.com/v1/charges", "curl", [["sk_test_4eC39HqLyjWDarjtT1zdp7dc", "credential", "sk_test_4eC39HqLyjWDarjtT1zdp7dc"]]],
    ["const resend = new Resend('re_xxxxxxxxx');", "code", [["re_xxxxxxxxx", "credential", "re_xxxxxxxxx"]]],
    ["curl -H 'Authorization: Bearer re_123456789' https://api.resend.com/audiences/aud_123", "curl", [["re_123456789", "credential", "re_123456789"], ["aud_123", "id", "aud_123"]]],
    ['{"name": "string", "age": 3}', "json", [["string", "value", "string"]]],
    ["curl https://api.x.com/cards/xxxx-xxxx", "curl", [["xxxx-xxxx", "value", "xxxx-xxxx"]]],
    ["curl -d '{\"email\": \"<email>\"}' https://api.x.com/u", "curl", [["<email>", "value", "email"]]],
    ["curl https://api.x.com/t -d 'code=AUTHORIZATION_CODE' -u 'id:CLIENT_SECRET'", "curl", [["AUTHORIZATION_CODE", "value", "AUTHORIZATION_CODE"], ["CLIENT_SECRET", "credential", "CLIENT_SECRET"]]],
  ])("%s", (code, syntax, want) => {
    expect(holes(code, syntax)).toEqual(want);
  });

  it("does not read markup, generics, snake_case words or JS template variables in code as placeholders", () => {
    expect(holes('html: "<p>Congrats on <strong>it</strong></p>"', "code")).toEqual([]);
    expect(holes("const x: Promise<string> = f(first_page, has_more);", "code")).toEqual([]);
    expect(holes("const f = `${name}` + client.$id;", "code")).toEqual([["${name}", "value", "name"]]);
    expect(holes("print(f\"{email_id}\")", "code")).toEqual([]);
    expect(holes("fetch(`https://api.x.com/emails/{email_id}`)", "code")).toEqual([["{email_id}", "id", "email_id"]]);
  });

  it("a hole table turns an exact placeholder into a hole and keeps text around one literal", () => {
    const code = "curl -H 'Authorization: Bearer $KEY' https://api.x.com/emails/$EMAIL_ID";
    const table = holeTable(code, findHoles(code, "curl"));
    expect(table.value("$EMAIL_ID")).toEqual({ t: "hole", hole: 1 });
    expect(table.value("Bearer $KEY")).toEqual({ t: "lit", v: "Bearer $KEY" });
    expect(table.add("apiKey", "apiKey")).toBe(2);
    expect(table.holes[2]).toMatchObject({ kind: "credential", name: "apiKey" });
    expect(templateOf("/emails/$EMAIL_ID", table.holes)).toBe("/emails/{EMAIL_ID}");
  });
});

describe("host classes", () => {
  const context = { apiHosts: ["api.resend.com"], specServers: [], userHosts: [] };
  it.each<[string | undefined, string]>([
    ["api.resend.com", "api"],
    ["API.Resend.com:443", "api"],
    ["{{baseUrl}}", "api"],
    ["localhost:4000", "localhost"],
    ["127.0.0.1", "localhost"],
    ["[::1]:8080", "localhost"],
    ["my-app.local", "localhost"],
    ["shop.test", "localhost"],
    ["host.docker.internal", "localhost"],
    ["10.0.0.4", "localhost"],
    ["192.168.1.20", "localhost"],
    ["172.20.0.2", "localhost"],
    ["hooks.slack.com", "third-party"],
    [undefined, "api"],
  ])("%s is %s", (host, want) => {
    expect(classifyHost(host, context)).toBe(want);
  });

  it("is unknown for any public host when no API host is known", () => {
    expect(classifyHost("hooks.slack.com", { apiHosts: [], specServers: [], userHosts: [] })).toBe("unknown");
    expect(classifyHost("localhost:3000", { apiHosts: [], specServers: [], userHosts: [] })).toBe("localhost");
  });

  it("a spec server on localhost does not make localhost blocks API calls; --host and a *.test spec server do (fix-review)", () => {
    expect(classifyHost("localhost:4010", { apiHosts: [], specServers: ["http://localhost:4010"], userHosts: [] })).toBe("localhost");
    expect(classifyHost("localhost:4010", { apiHosts: [], specServers: [], userHosts: ["localhost:4010"] })).toBe("api");
    expect(classifyHost("api.harbor.test", { apiHosts: [], specServers: ["https://api.harbor.test/v1"], userHosts: [] })).toBe("api");
  });

  it("infers the API host only when at least 60 percent of wire calls name it", () => {
    const block = (...hosts: string[]) => ({ lowered: hosts.map((host) => ({ kind: "wire", method: "GET", host, path: "/", query: [], headers: [], via: "curl", span: { start: 0, end: 0 } })) }) as unknown as DocBlock;
    expect(inferApiHosts([block("api.resend.com", "api.resend.com"), block("api.resend.com", "localhost:3000", "hooks.slack.com")])).toEqual(["api.resend.com"]);
    expect(inferApiHosts([block("api.a.com", "api.b.com")])).toEqual([]);
    expect(inferApiHosts([block("localhost:4000")])).toEqual([]);
  });
});

describe("fence contract", () => {
  it.each<[string, string | undefined, string | undefined, string, object]>([
    ["ts", undefined, undefined, "x()", { check: "auto", source: "default", unknownKeys: [] }],
    ["ts lockstep:skip", undefined, undefined, "x()", { check: "skip", source: "info-string" }],
    ["bash lockstep:expect-fails status=404", undefined, undefined, "curl x", { check: "auto", expect: { fails: true, status: 404 }, source: "info-string" }],
    ["ts lockstep:run session=quickstart output=shape", undefined, undefined, "x()", { check: "run", session: "quickstart", output: "shape" }],
    ['bash lockstep:operation="GET /emails/{id}"', undefined, undefined, "curl x", { operation: "GET /emails/{id}" }],
    ["bash", "<!-- lockstep: expect-fails status=404 -->", undefined, "curl x", { expect: { fails: true, status: 404 }, source: "comment" }],
    ["bash", "{/* lockstep: static */}", undefined, "curl x", { check: "static", source: "comment" }],
    ["ts lockstep:compile", "<!-- lockstep: run -->", undefined, "x()", { check: "compile", source: "info-string" }],
    ["rust,ignore", undefined, undefined, "fn main() {}", { check: "skip", source: "foreign" }],
    ["rust no_run", undefined, undefined, "fn main() {}", { check: "compile", source: "foreign" }],
    ["rust compile_fail", undefined, undefined, "fn main() {}", { check: "compile", expect: { fails: true }, source: "foreign" }],
    ["rust should_panic", undefined, undefined, "fn main() {}", { check: "run", expect: { fails: true }, source: "foreign" }],
    ["ts twoslash", undefined, undefined, "// @errors: 2322\nconst a: number = 'x';", { check: "compile", expect: { fails: true, error: "2322" }, source: "foreign" }],
    ["ts", undefined, "Bad: missing the key", "x()", { check: "static", expect: { fails: true }, source: "title-marker" }],
    ["ts", undefined, "Don't do this", "x()", { check: "static", expect: { fails: true }, source: "title-marker" }],
    ["ts", undefined, "Deprecated", "x()", { check: "skip", source: "title-marker" }],
    ["ts", undefined, "Before", "x()", { check: "skip", source: "title-marker" }],
    ["ts Node.js theme={\"theme\":{\"light\":\"github-light\"}}", undefined, "Node.js", "x()", { check: "auto", source: "default" }],
  ])("%s / %s / %s", (info, comment, title, code, want) => {
    expect(parseFenceContract(info, comment, title, code)).toMatchObject(want);
  });

  it("keeps keys it does not understand, in order, and still applies the ones it does", () => {
    expect(parseFenceContract("bash lockstep:skip retries=3 expect-fails flaky", undefined, undefined, "curl x")).toEqual({
      check: "skip",
      expect: { fails: true },
      unknownKeys: ["retries=3", "flaky"],
      source: "info-string",
    });
    expect(parseFenceContract("ts", "<!-- lockstep: output=fuzzy chec=run -->", undefined, "x()").unknownKeys).toEqual(["output=fuzzy", "chec=run"]);
  });
});
