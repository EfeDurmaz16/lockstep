// Calibration fixtures for the raw-HTTP readers (design PR 9 section 3.6, decision D10).
//
// HAND-IDIOM RENDERS, NOT SNIPPETZ RENDERS. D10 asks for the 40 canonical requests rendered once by the
// snippetz library. Stage D2 could not install it (no installs outside the worktree's lock), so this script
// writes each request in each client's documented idiom by hand, modeled on the shapes httpsnippet and
// snippetz print. The round trip therefore proves the readers read these idioms; it does not prove they
// read snippetz output byte for byte. A label-lane run of snippetz should replace these files.
//
// Run with Node 26 (type stripping): node test/fixtures/docs/snippets/generate.ts
// It writes canonical.json and <template>/NN.<ext>. Committed output; rerun only when this file changes.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type Body = { encoding: "json"; json: Json } | { encoding: "form"; fields: Array<[string, string]> } | { encoding: "text"; text: string };
export interface CanonicalRequest {
  id: string;
  method: string;
  url: string;
  headers: Array<[string, string]>;
  body?: Body;
}

const B = "https://api.example.com";
const AUTH: [string, string] = ["Authorization", "Bearer sk_test_123"];
const ACCEPT: [string, string] = ["Accept", "application/json"];

function url(base: string, query: Array<[string, string]> = []): string {
  const out = new URL(base);
  for (const [name, value] of query) out.searchParams.append(name, value);
  return out.href;
}

function req(id: number, method: string, target: string, headers: Array<[string, string]>, body?: Body): CanonicalRequest {
  const all = [...headers];
  if (body) {
    const type = body.encoding === "json" ? "application/json" : body.encoding === "form" ? "application/x-www-form-urlencoded" : "text/plain";
    all.push(["Content-Type", type]);
  }
  return { id: String(id).padStart(2, "0"), method, url: target, headers: all, ...(body ? { body } : {}) };
}
const json = (value: Json): Body => ({ encoding: "json", json: value });
const form = (fields: Array<[string, string]>): Body => ({ encoding: "form", fields });
const text = (value: string): Body => ({ encoding: "text", text: value });

export const CANONICAL: CanonicalRequest[] = [
  req(1, "GET", url(`${B}/v1/customers`), [AUTH]),
  req(2, "GET", url(`${B}/v1/customers`, [["limit", "10"], ["starting_after", "cus_1"]]), [ACCEPT, AUTH]),
  req(3, "GET", url(`${B}/v1/search`, [["q", "hello world"], ["filter", "a&b=c"]]), [AUTH]),
  req(4, "GET", url(`${B}/v1/customers/cus_123`), [["X-Request-Id", "req-42"]]),
  req(5, "POST", url(`${B}/v1/customers`), [AUTH], json({ name: "Ada Lovelace", email: "ada@example.com" })),
  req(6, "POST", url(`${B}/v1/orders`), [AUTH], json({ customer: "cus_123", items: [{ sku: "A-1", quantity: 2 }, { sku: "B-2", quantity: 1 }], paid: false, note: null, total: 1999 })),
  req(7, "POST", url(`${B}/v1/notes`), [], json({ text: 'She said "hi"\nthen left\ttab', path: "C:\\Users\\ada" })),
  req(8, "POST", url(`${B}/v1/notes`), [], json({ text: "café 日本 🚀", lang: "fr" })),
  req(9, "POST", url(`${B}/v1/templates`), [], json({ body: "Hello {{name}}, it's ${amount} #{x}", price: "$5" })),
  req(10, "PUT", url(`${B}/v1/customers/cus_123`), [AUTH], json({ name: "Ada", metadata: { tier: "gold", score: 9.5 } })),
  req(11, "PATCH", url(`${B}/v1/customers/cus_123`), [AUTH], json({ email: "new@example.com" })),
  req(12, "DELETE", url(`${B}/v1/customers/cus_123`), [AUTH]),
  req(13, "DELETE", url(`${B}/v1/batch`), [AUTH], json({ ids: ["a", "b", "c"] })),
  req(14, "HEAD", url(`${B}/v1/files/file_1`), [AUTH]),
  req(15, "POST", url(`${B}/v1/tokens`), [], form([["grant_type", "client_credentials"], ["scope", "read write"]])),
  req(16, "POST", url(`${B}/v1/forms`), [AUTH], form([["expr", "a&b=c+d"], ["name", "x"]])),
  req(17, "POST", url(`${B}/v1/messages`), [AUTH], text("hello world")),
  req(18, "GET", url(`${B}/v1/me`), [AUTH, ACCEPT, ["Accept-Language", "en-US"], ["X-Api-Version", "2024-01-01"], ["Cache-Control", "no-cache"]]),
  req(19, "POST", url(`${B}/v1/events`), [AUTH], json([{ type: "a" }, { type: "b", n: 2 }])),
  req(20, "POST", url(`${B}/v1/pings`), [], json({})),
  req(21, "GET", url("https://api.acme.dev:8443/v2/status"), [ACCEPT]),
  req(22, "GET", url(`${B}/v1/files/a%20b.txt`), [AUTH]),
  req(23, "POST", url(`${B}/v1/measurements`), [], json({ value: 3.14, delta: -2, zero: 0, big: 15000000000 })),
  req(24, "PUT", url(`${B}/v1/settings`), [AUTH], form([["theme", "dark"], ["notify", "true"]])),
  req(25, "PATCH", url(`${B}/v1/documents/doc_1`), [AUTH, ["If-Match", '"etag-1"']], json({ title: "New" })),
  req(26, "POST", url(`${B}/v1/deep`), [], json({ a: { b: { c: { d: "deep" } } }, list: [[1, 2], [3]] })),
  req(27, "GET", url(`${B}/v1/search`, [["q", "Zürich"], ["lang", "de"]]), [ACCEPT]),
  req(28, "POST", url(`${B}/v1/contacts`), [], json({ "first-name": "Ada", "has space": true, class: "x", default: 1 })),
  req(29, "POST", url(`${B}/v1/flags`), [AUTH], json({ enabled: true, archived: false, deleted_at: null })),
  req(30, "DELETE", url(`${B}/v1/sessions`, [["all", "true"]]), [AUTH]),
  req(31, "HEAD", url(`${B}/v1/health`, [["verbose", "1"]]), []),
  req(32, "POST", url(`${B}/v1/webhooks`), [AUTH], json({ url: "https://hooks.example.com/x?a=1&b=2", html: "</script><b>hi</b>" })),
  req(33, "GET", url(`${B}/v1/invoices`, [["status", "open"], ["limit", "5"]]), [ACCEPT, ["User-Agent", "docs-example/1.0"]]),
  req(34, "POST", url(`${B}/v1/carts`), [], json({ lines: [{ id: "l1", qty: 1, tags: ["red", "xl"] }, { id: "l2", qty: 3, tags: [] }] })),
  req(35, "POST", url(`${B}/v1/notes`), [], text("line one\nline two")),
  req(36, "PUT", url(`${B}/v1/customers/cus_9`), [["Idempotency-Key", "idem-123"], AUTH], json({ name: "Grace" })),
  req(37, "POST", url(`${B}/v1/locale`), [], form([["city", "Zürich"], ["greeting", "grüß dich"]])),
  req(38, "GET", url(`${B}/v1/me`), [["Authorization", "Basic dXNlcjpwYXNz"]]),
  req(39, "POST", url(`${B}/v2/orders/ord_9/items`), [AUTH], json({ sku: "X", quantity: 1, options: { gift: true } })),
  req(40, "POST", url(`${B}/v1/profiles`), [AUTH], json({ handle: "ada", age: 36, admin: false, score: 0.5, tags: ["math", "poetry"], address: { city: "London", zip: "W1" }, bio: "", spouse: null, langs: [{ code: "en" }], rank: -1 })),
];

/* String escapes, one per literal kind. */
const escC = (s: string): string => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r");
const escPhpD = (s: string): string => escC(s).replace(/\$/g, "\\$");
const escRubyD = (s: string): string => escC(s).replace(/#/g, "\\#");
const escSingle = (s: string): string => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const escJs = (s: string): string => escSingle(s).replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r");
const escShell = (s: string): string => s.replace(/'/g, "'\\''");
const escVerbatim = (s: string): string => s.replace(/"/g, '""');
const shellWord = (s: string): string => (/^[A-Za-z0-9_/.:,+=@%-]+$/.test(s) ? s : `'${escShell(s)}'`);

function bodyText(body: Body): string {
  if (body.encoding === "json") return JSON.stringify(body.json);
  if (body.encoding === "form") return new URLSearchParams(body.fields).toString();
  return body.text;
}
function contentType(r: CanonicalRequest): string | undefined {
  return r.headers.find(([name]) => name.toLowerCase() === "content-type")?.[1];
}
function split(r: CanonicalRequest): { base: string; query: Array<[string, string]> } {
  const parsed = new URL(r.url);
  const query = [...parsed.searchParams];
  parsed.search = "";
  return { base: parsed.href, query };
}
const title = (method: string): string => method[0]! + method.slice(1).toLowerCase();

function py(value: Json, indent: string): string {
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return `"${escC(value)}"`;
  if (Array.isArray(value)) return `[${value.map((item) => py(item, indent)).join(", ")}]`;
  const entries = Object.entries(value);
  if (!entries.length) return "{}";
  const inner = `${indent}    `;
  return `{\n${entries.map(([key, item]) => `${inner}"${escC(key)}": ${py(item, inner)}`).join(",\n")}\n${indent}}`;
}
function js(value: Json, indent: string): string {
  if (value === null || typeof value !== "object") return typeof value === "string" ? `'${escJs(value)}'` : String(value);
  if (Array.isArray(value)) return `[${value.map((item) => js(item, indent)).join(", ")}]`;
  const entries = Object.entries(value);
  if (!entries.length) return "{}";
  const inner = `${indent}  `;
  const key = (k: string): string => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : `'${escJs(k)}'`);
  return `{\n${entries.map(([k, item]) => `${inner}${key(k)}: ${js(item, inner)}`).join(",\n")}\n${indent}}`;
}
function formObject(fields: Array<[string, string]>): Json {
  return Object.fromEntries(fields);
}

type Render = (r: CanonicalRequest) => string;

const RENDER: Record<string, { ext: string; render: Render }> = {
  "go-net-http": {
    ext: "go",
    render: (r) => {
      const lines = ["package main", "", "import (", '\t"fmt"', '\t"io"', '\t"net/http"'];
      if (r.body) lines.push('\t"strings"');
      lines.push(")", "", "func main() {", "", `\turl := "${escC(r.url)}"`, "");
      if (r.body) lines.push(`\tpayload := strings.NewReader("${escC(bodyText(r.body))}")`, "");
      lines.push(`\treq, _ := http.NewRequest("${r.method}", url, ${r.body ? "payload" : "nil"})`, "");
      for (const [name, value] of r.headers) lines.push(`\treq.Header.Add("${escC(name)}", "${escC(value)}")`);
      if (r.headers.length) lines.push("");
      lines.push("\tres, _ := http.DefaultClient.Do(req)", "", "\tdefer res.Body.Close()", "\tbody, _ := io.ReadAll(res.Body)", "", "\tfmt.Println(res)", "\tfmt.Println(string(body))", "", "}");
      return lines.join("\n");
    },
  },
  "ruby-net-http": {
    ext: "rb",
    render: (r) => {
      const lines = ["require 'uri'", "require 'net/http'", "", `url = URI("${escRubyD(r.url)}")`, "", "http = Net::HTTP.new(url.host, url.port)", "http.use_ssl = true", ""];
      lines.push(`request = Net::HTTP::${title(r.method)}.new(url)`);
      for (const [name, value] of r.headers) lines.push(`request["${escRubyD(name)}"] = '${escSingle(value)}'`);
      if (r.body) lines.push(`request.body = "${escRubyD(bodyText(r.body))}"`);
      lines.push("", "response = http.request(request)", "puts response.read_body");
      return lines.join("\n");
    },
  },
  "java-unirest": {
    ext: "java",
    render: (r) => {
      const lines = [`HttpResponse<String> response = Unirest.${r.method.toLowerCase()}("${escC(r.url)}")`];
      for (const [name, value] of r.headers) lines.push(`  .header("${escC(name)}", "${escC(value)}")`);
      if (r.body) lines.push(`  .body("${escC(bodyText(r.body))}")`);
      lines.push("  .asString();");
      return lines.join("\n");
    },
  },
  "java-okhttp": {
    ext: "java",
    render: (r) => {
      const lines = ["OkHttpClient client = new OkHttpClient();", ""];
      if (r.body) {
        lines.push(`MediaType mediaType = MediaType.parse("${escC(contentType(r) ?? "text/plain")}");`);
        lines.push(`RequestBody body = RequestBody.create(mediaType, "${escC(bodyText(r.body))}");`);
      }
      lines.push("Request request = new Request.Builder()", `  .url("${escC(r.url)}")`);
      lines.push(`  .${r.method.toLowerCase()}(${r.body ? "body" : ""})`);
      for (const [name, value] of r.headers) lines.push(`  .addHeader("${escC(name)}", "${escC(value)}")`);
      lines.push("  .build();", "", "Response response = client.newCall(request).execute();");
      return lines.join("\n");
    },
  },
  "java-net-http": {
    ext: "java",
    render: (r) => {
      const lines = ["HttpRequest request = HttpRequest.newBuilder()", `    .uri(URI.create("${escC(r.url)}"))`];
      for (const [name, value] of r.headers) lines.push(`    .header("${escC(name)}", "${escC(value)}")`);
      const publisher = r.body ? `HttpRequest.BodyPublishers.ofString("${escC(bodyText(r.body))}")` : "HttpRequest.BodyPublishers.noBody()";
      lines.push(`    .method("${r.method}", ${publisher})`, "    .build();");
      lines.push("HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());", "System.out.println(response.body());");
      return lines.join("\n");
    },
  },
  "php-curl": {
    ext: "php",
    render: (r) => {
      const lines = ["<?php", "", "$curl = curl_init();", "", "curl_setopt_array($curl, [", `  CURLOPT_URL => "${escPhpD(r.url)}",`];
      lines.push("  CURLOPT_RETURNTRANSFER => true,", '  CURLOPT_ENCODING => "",', "  CURLOPT_MAXREDIRS => 10,", "  CURLOPT_TIMEOUT => 30,", "  CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_1,");
      lines.push(`  CURLOPT_CUSTOMREQUEST => "${r.method}",`);
      if (r.method === "HEAD") lines.push("  CURLOPT_NOBODY => true,");
      if (r.body) lines.push(`  CURLOPT_POSTFIELDS => "${escPhpD(bodyText(r.body))}",`);
      if (r.headers.length) {
        lines.push("  CURLOPT_HTTPHEADER => [");
        for (const [name, value] of r.headers) lines.push(`    "${escPhpD(name)}: ${escPhpD(value)}",`);
        lines.push("  ],");
      }
      lines.push("]);", "", "$response = curl_exec($curl);", "$err = curl_error($curl);", "", "curl_close($curl);", "", "if ($err) {", '  echo "cURL Error #:" . $err;', "} else {", "  echo $response;", "}");
      return lines.join("\n");
    },
  },
  "php-guzzle": {
    ext: "php",
    render: (r) => {
      const lines = ["<?php", "", "$client = new \\GuzzleHttp\\Client();", ""];
      const head = `$response = $client->request('${r.method}', '${escSingle(r.url)}'`;
      if (!r.body && !r.headers.length) lines.push(`${head});`);
      else {
        lines.push(`${head}, [`);
        if (r.body) lines.push(`  'body' => '${escSingle(bodyText(r.body))}',`);
        if (r.headers.length) {
          lines.push("  'headers' => [");
          for (const [name, value] of r.headers) lines.push(`    '${escSingle(name)}' => '${escSingle(value)}',`);
          lines.push("  ],");
        }
        lines.push("]);");
      }
      lines.push("", "echo $response->getBody();");
      return lines.join("\n");
    },
  },
  "csharp-httpclient": {
    ext: "cs",
    render: (r) => {
      const plain = r.headers.filter(([name]) => name.toLowerCase() !== "content-type");
      const lines = ["using System.Net.Http.Headers;", "var client = new HttpClient();", "var request = new HttpRequestMessage", "{"];
      lines.push(`    Method = HttpMethod.${title(r.method)},`, `    RequestUri = new Uri("${escC(r.url)}"),`);
      if (plain.length) {
        lines.push("    Headers =", "    {");
        for (const [name, value] of plain) lines.push(`        { "${escC(name)}", "${escC(value)}" },`);
        lines.push("    },");
      }
      if (r.body) {
        lines.push(`    Content = new StringContent("${escC(bodyText(r.body))}")`, "    {", "        Headers =", "        {");
        lines.push(`            ContentType = new MediaTypeHeaderValue("${escC(contentType(r) ?? "text/plain")}")`, "        }", "    }");
      }
      lines.push("};", "using (var response = await client.SendAsync(request))", "{", "    response.EnsureSuccessStatusCode();", "    var body = await response.Content.ReadAsStringAsync();", "    Console.WriteLine(body);", "}");
      return lines.join("\n");
    },
  },
  "csharp-restsharp": {
    ext: "cs",
    render: (r) => {
      const lines = [`var client = new RestClient("${escC(r.url)}");`, `var request = new RestRequest("", Method.${title(r.method)});`];
      for (const [name, value] of r.headers) lines.push(`request.AddHeader("${escC(name)}", "${escC(value)}");`);
      if (r.body) lines.push(`request.AddParameter("${escC(contentType(r) ?? "text/plain")}", @"${escVerbatim(bodyText(r.body))}", ParameterType.RequestBody);`);
      lines.push("var response = client.Execute(request);");
      return lines.join("\n");
    },
  },
  "node-fetch": {
    ext: "js",
    render: (r) => {
      const props: string[] = [];
      if (r.method !== "GET") props.push(`  method: '${r.method}'`);
      if (r.headers.length) {
        const key = (k: string): string => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : `'${escJs(k)}'`);
        props.push(`  headers: {\n${r.headers.map(([name, value]) => `    ${key(name)}: '${escJs(value)}'`).join(",\n")}\n  }`);
      }
      if (r.body) {
        const b = r.body;
        props.push(
          b.encoding === "json"
            ? `  body: JSON.stringify(${js(b.json, "  ")})`
            : b.encoding === "form"
              ? `  body: new URLSearchParams(${js(formObject(b.fields), "  ")})`
              : `  body: '${escJs(b.text)}'`,
        );
      }
      const call = props.length ? `fetch('${escJs(r.url)}', {\n${props.join(",\n")}\n})` : `fetch('${escJs(r.url)}')`;
      return `${call}\n  .then(res => res.text())\n  .then(text => console.log(text))\n  .catch(err => console.error(err));`;
    },
  },
  "node-axios": {
    ext: "js",
    render: (r) => {
      const { base, query } = split(r);
      const pair = ([name, value]: [string, string]): string => `${/^[A-Za-z_$][\w$]*$/.test(name) ? name : `'${escJs(name)}'`}: '${escJs(value)}'`;
      const props = [`  method: '${r.method}'`, `  url: '${escJs(base)}'`];
      if (query.length) props.push(`  params: {${query.map(pair).join(", ")}}`);
      if (r.headers.length) props.push(`  headers: {${r.headers.map(pair).join(", ")}}`);
      if (r.body) {
        const b = r.body;
        props.push(
          b.encoding === "json"
            ? `  data: ${js(b.json, "  ")}`
            : b.encoding === "form"
              ? `  data: new URLSearchParams(${js(formObject(b.fields), "  ")})`
              : `  data: '${escJs(b.text)}'`,
        );
      }
      return ["import axios from 'axios';", "", "const options = {", props.join(",\n"), "};", "", "try {", "  const { data } = await axios.request(options);", "  console.log(data);", "} catch (error) {", "  console.error(error);", "}"].join("\n");
    },
  },
  "python-requests": {
    ext: "py",
    render: (r) => {
      const { base, query } = split(r);
      const lines = ["import requests", "", `url = "${escC(base)}"`, ""];
      const args = ["url"];
      if (query.length) {
        lines.push(`querystring = {${query.map(([k, v]) => `"${escC(k)}": "${escC(v)}"`).join(", ")}}`, "");
      }
      if (r.body) {
        const b = r.body;
        const value = b.encoding === "json" ? py(b.json, "") : b.encoding === "form" ? py(formObject(b.fields), "") : `"${escC(b.text)}"`;
        lines.push(`payload = ${value}`);
        args.push(b.encoding === "json" ? "json=payload" : "data=payload");
      }
      if (r.headers.length) {
        lines.push("headers = {", r.headers.map(([k, v]) => `    "${escC(k)}": "${escC(v)}"`).join(",\n"), "}");
        args.push("headers=headers");
      }
      if (query.length) args.push("params=querystring");
      if (r.body || r.headers.length) lines.push("");
      lines.push(`response = requests.${r.method.toLowerCase()}(${args.join(", ")})`, "", "print(response.text)");
      return lines.join("\n");
    },
  },
  "python-httpx": {
    ext: "py",
    render: (r) => {
      const { base, query } = split(r);
      const lines = ["import httpx", "", "response = httpx.request(", `    "${r.method}",`, `    "${escC(base)}",`];
      if (query.length) lines.push(`    params={${query.map(([k, v]) => `"${escC(k)}": "${escC(v)}"`).join(", ")}},`);
      if (r.headers.length) lines.push(`    headers={${r.headers.map(([k, v]) => `"${escC(k)}": "${escC(v)}"`).join(", ")}},`);
      if (r.body) {
        const b = r.body;
        if (b.encoding === "json") lines.push(`    json=${py(b.json, "    ")},`);
        else if (b.encoding === "form") lines.push(`    data=${py(formObject(b.fields), "    ")},`);
        else lines.push(`    content="${escC(b.text)}",`);
      }
      lines.push(")", "", "print(response.text)");
      return lines.join("\n");
    },
  },
  "python-http-client": {
    ext: "py",
    render: (r) => {
      const parsed = new URL(r.url);
      const lines = ["import http.client", "", `conn = http.client.HTTPSConnection("${escC(parsed.host)}")`, ""];
      if (r.body) lines.push(`payload = "${escC(bodyText(r.body))}"`, "");
      if (r.headers.length) lines.push("headers = {", r.headers.map(([k, v]) => `    "${escC(k)}": "${escC(v)}"`).join(",\n"), "}", "");
      const args = [`"${r.method}"`, `"${escC(parsed.pathname + parsed.search)}"`];
      if (r.body) args.push("payload");
      if (r.headers.length) args.push(r.body ? "headers" : "headers=headers");
      lines.push(`conn.request(${args.join(", ")})`, "", "res = conn.getresponse()", "data = res.read()", "", 'print(data.decode("utf-8"))');
      return lines.join("\n");
    },
  },
  "shell-httpie": {
    ext: "sh",
    render: (r) => {
      const isForm = r.body?.encoding === "form";
      const parts: string[] = [];
      for (const [name, value] of r.headers) parts.push(`${name}:${shellWord(value)}`);
      if (r.body?.encoding === "form") for (const [name, value] of r.body.fields) parts.push(`${name}=${shellWord(value)}`);
      const command = `http ${isForm ? "--form " : ""}${r.method} '${escShell(r.url)}'`;
      const lines = [parts.length ? `${command} \\` : command];
      parts.forEach((part, i) => lines.push(`  ${part}${i < parts.length - 1 ? " \\" : ""}`));
      if (r.body && !isForm) {
        return [`echo '${escShell(bodyText(r.body))}' |  \\`, ...lines.map((line) => `  ${line}`)].join("\n");
      }
      return lines.join("\n");
    },
  },
};

export const TEMPLATE_EXTENSIONS: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(RENDER).map(([id, { ext }]) => [id, ext]));

function main(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  writeFileSync(join(here, "canonical.json"), `${JSON.stringify({ note: "hand-idiom renders, not snippetz renders; see generate.ts", extensions: TEMPLATE_EXTENSIONS, requests: CANONICAL }, null, 2)}\n`);
  for (const [id, { ext, render }] of Object.entries(RENDER)) {
    const dir = join(here, id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const request of CANONICAL) writeFileSync(join(dir, `${request.id}.${ext}`), `${render(request)}\n`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
