// The raw-HTTP readers' calibration (design PR 9 section 3.6, acceptance 6.2 D2): every template reads back
// the 40 canonical requests rendered in its client's idiom. The fixtures are hand-idiom renders written by
// test/fixtures/docs/snippets/generate.ts, not snippetz renders (see that file's header).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HTTP_READERS, readHttpSnippet, runHttpReader } from "../src/docs/readers/http/index.js";
import { literalToJson, shellWords, unescapeText } from "../src/docs/readers/http/engine.js";
import { docValueToJson, type DocValue, type WireCall } from "../src/docs/types.js";

interface Canonical {
  id: string;
  method: string;
  url: string;
  headers: Array<[string, string]>;
  body?: { encoding: "json"; json: unknown } | { encoding: "form"; fields: Array<[string, string]> } | { encoding: "text"; text: string };
}

const DIR = join(import.meta.dirname, "fixtures/docs/snippets");
const FIXTURES = JSON.parse(readFileSync(join(DIR, "canonical.json"), "utf8")) as { extensions: Record<string, string>; requests: Canonical[] };

const lit = (value: DocValue): string => {
  const json = docValueToJson(value, () => undefined);
  return typeof json === "string" ? json : JSON.stringify(json);
};
function wireUrl(call: WireCall): string {
  const query = new URLSearchParams(call.query.map(([name, value]): [string, string] => [name, lit(value)])).toString();
  return `${call.host}${call.path}${query ? `?${query}` : ""}`;
}
function canonicalUrl(raw: string): string {
  const url = new URL(raw);
  const query = new URLSearchParams([...url.searchParams]).toString();
  return `${url.host}${url.pathname}${query ? `?${query}` : ""}`;
}
const headerMap = (pairs: Array<[string, string]>): Record<string, string> =>
  Object.fromEntries(pairs.map(([name, value]) => [name.toLowerCase(), value]).sort(([a], [b]) => (a! < b! ? -1 : 1)));

describe("raw-HTTP readers: round trip on the 40 canonical requests", () => {
  it("has 15 templates and a fixture folder for each", () => {
    expect(HTTP_READERS.map((t) => t.id).sort()).toEqual(Object.keys(FIXTURES.extensions).sort());
    expect(HTTP_READERS).toHaveLength(15);
    expect(FIXTURES.requests).toHaveLength(40);
  });

  for (const template of HTTP_READERS) {
    it(`${template.id} reads method, URL, headers and body of all 40`, () => {
      const ext = FIXTURES.extensions[template.id]!;
      const failures: string[] = [];
      for (const request of FIXTURES.requests) {
        const code = readFileSync(join(DIR, template.id, `${request.id}.${ext}`), "utf8");
        const call = runHttpReader(template, code);
        if (!call) {
          failures.push(`${request.id}: not read`);
          continue;
        }
        const got = {
          method: call.method,
          url: wireUrl(call),
          headers: headerMap(call.headers.map(([name, value]): [string, string] => [name, lit(value)])),
          body: call.body ? { encoding: call.body.encoding, value: docValueToJson(call.body.value, () => undefined) } : undefined,
        };
        const body = request.body;
        const want = {
          method: request.method,
          url: canonicalUrl(request.url),
          headers: headerMap(request.headers),
          body: !body
            ? undefined
            : body.encoding === "json"
              ? { encoding: "json", value: body.json }
              : body.encoding === "form"
                ? { encoding: "form", value: Object.fromEntries(body.fields) }
                : { encoding: "text", value: body.text },
        };
        try {
          expect(got).toEqual(want);
        } catch {
          failures.push(`${request.id}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
        }
        // Through the public entry point, the same template wins: no other idiom claims the snippet.
        const language = template.language === "other" ? undefined : template.language;
        const viaEntry = readHttpSnippet(code, language);
        if (viaEntry.kind !== "wire" || viaEntry.via !== `reader:${template.id}`) failures.push(`${request.id}: readHttpSnippet gave ${JSON.stringify(viaEntry.kind === "wire" ? viaEntry.via : viaEntry)}`);
      }
      expect(failures).toEqual([]);
    });
  }
});

describe("raw-HTTP readers: what they do not read", () => {
  it("returns no-reader-matched for a snippet in no known idiom", () => {
    const sdk = `import { Resend } from "resend";\nconst resend = new Resend("re_123");\nawait resend.emails.send({ from: "a@b.c" });\n`;
    expect(readHttpSnippet(sdk, "ts")).toMatchObject({ kind: "none", reason: "no-reader-matched" });
    expect(readHttpSnippet("curl https://api.example.com/v1/x", undefined)).toMatchObject({ kind: "none", reason: "no-reader-matched" });
  });

  it("returns parse-failed when the idiom is there but the body is a variable", () => {
    const code = "fetch('https://api.example.com/v1/x', {\n  method: 'POST',\n  body: JSON.stringify(payload)\n})\n";
    expect(readHttpSnippet(code, "js")).toMatchObject({ kind: "none", reason: "parse-failed" });
  });

  it("does not let a template for another language read the snippet", () => {
    const code = readFileSync(join(DIR, "go-net-http", "05.go"), "utf8");
    expect(readHttpSnippet(code, "python")).toMatchObject({ kind: "none", reason: "no-reader-matched" });
  });
});

describe("raw-HTTP readers: the unescape helpers", () => {
  it("reads Python and JavaScript literals as JSON, and refuses code", () => {
    expect(JSON.parse(literalToJson(`{"a": True, "b": None, 'c': [1, 2,],}`, "python")!)).toEqual({ a: true, b: null, c: [1, 2] });
    expect(JSON.parse(literalToJson(`{a: 'it\\'s', 'b-c': false, null: 1}`, "js")!)).toEqual({ a: "it's", "b-c": false, null: 1 });
    expect(literalToJson("{a: payload}", "js")).toBeUndefined();
    expect(literalToJson("`${x}`", "js")).toBeUndefined();
  });

  it("undoes each string kind's escapes", () => {
    expect(unescapeText(String.raw`a\"b\\c\n`, "c")).toBe('a"b\\c\n');
    expect(unescapeText(String.raw`\$5 \"x\"`, "php")).toBe('$5 "x"');
    expect(unescapeText(String.raw`it\'s \\ \n`, "php-single")).toBe("it's \\ \\n");
    expect(unescapeText(String.raw`\#{x}`, "ruby")).toBe("#{x}");
    expect(unescapeText(`say ""hi""`, "csharp-verbatim")).toBe('say "hi"');
    expect(unescapeText(`it'\\''s`, "shell-single")).toBe("it's");
    expect(shellWords(`a 'b c' "d\\"e" \\\n f`)).toEqual(["a", "b c", 'd"e', "f"]);
  });
});

describe("C# RestSharp blocks as real Fern pages ship them (fix-review: regular strings were read as text)", () => {
  const dir = join(import.meta.dirname, "fixtures/docs/snippets-real/csharp-restsharp");
  const read = (file: string) => readHttpSnippet(readFileSync(join(dir, file), "utf8"), "csharp");
  it("a regular \"...\" body with \\\" and \\n escapes is JSON with its fields", () => {
    const chat = read("cohere-chat.cs");
    expect(chat.kind).toBe("wire");
    if (chat.kind !== "wire") return;
    expect([chat.method, chat.host, chat.path, chat.body?.encoding, chat.body?.fields]).toEqual(["POST", "api.cohere.com", "/v2/chat", "json", ["stream", "model", "messages"]]);
    const rerank = read("cohere-rerank.cs");
    expect(rerank.kind === "wire" ? rerank.body?.fields : undefined).toEqual(["model", "query", "documents"]);
  });
  it("no body, and the AddJsonBody form", () => {
    const brevo = read("brevo-send.cs");
    expect(brevo.kind === "wire" ? [brevo.method, brevo.path, brevo.body] : brevo).toEqual(["POST", "/v3/smtp/email", undefined]);
    const v107 = read("restsharp-v107-json-body.cs");
    expect(v107.kind === "wire" ? [v107.method, v107.body?.fields] : v107).toEqual(["POST", ["to", "tags"]]);
  });
});
