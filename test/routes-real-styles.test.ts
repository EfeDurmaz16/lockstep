// Call styles from real public SDKs that the first version of the readers got wrong.
// Each case is a few lines written in the style quoted by the adversarial review
// (file and line in the comment); no third-party source is vendored.
import { describe, expect, it } from "vitest";
import { extractJsFile } from "../src/routes/extract-js.js";
import { extractLexicalFile, type LexLanguage } from "../src/routes/extract-lexical.js";
import { extractPythonFiles } from "../src/routes/extract-python.js";
import { finalizeCandidates } from "../src/routes/finalize.js";
import { cleanPath } from "../src/routes/normalize.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function shapes(result: ReturnType<typeof finalizeCandidates>): string[] {
  return result.callSites.map((site) => `${site.verb} ${site.path} ${site.confidence}`);
}

function js(source: string, file = "x.js"): ReturnType<typeof finalizeCandidates> {
  return finalizeCandidates(extractJsFile(file, source, file.endsWith(".ts") ? "ts" : "js").candidates);
}

function lex(language: LexLanguage, source: string): ReturnType<typeof finalizeCandidates> {
  return finalizeCandidates(extractLexicalFile(`x.${language}`, source, language).candidates);
}

function py(source: string): ReturnType<typeof finalizeCandidates> {
  const dir = mkdtempSync(join(tmpdir(), "routes-py-"));
  try {
    writeFileSync(join(dir, "x.py"), source);
    const result = extractPythonFiles([{ path: join(dir, "x.py"), rel: "x.py" }]);
    if (!result) throw new Error("python3 is required for this test");
    return finalizeCandidates(result.candidates);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("routes: lookups that look like verb calls are not routes", () => {
  it("does not read Python option-dict lookups on a receiver named request as routes (pypi:stripe _request_options.py)", () => {
    const result = py(
      [
        "def merge_options(requestor, request):",
        "    return {",
        '        "api_key": request.get("api_key") or requestor.api_key,',
        '        "stripe_version": request.get("stripe_version") or requestor.stripe_version,',
        '        "idempotency_key": request.get("idempotency_key"),',
        '        "headers": request.get("headers"),',
        "    }",
        "",
        "def _args(self, options):",
        '    return options.get("max_network_retries"), self.request_options.get("stripe_version")',
        "",
      ].join("\n"),
    );
    expect(shapes(result)).toEqual([]);
  });

  it("does not read a body dict lookup as a route (sendgrid-python validators.py)", () => {
    expect(shapes(py('def validate(self, request_body):\n    contents = request_body.get("content", list())\n    return contents\n'))).toEqual([]);
  });

  it("matches receiver words whole: apiCache, request_options and req.session are not transports", () => {
    const result = js(
      'class A { a() { return this.apiCache.get("users/all"); } b() { return request_options.get("stripe_version"); } c(req) { return req.session.get("user"); } d() { return this.requestBody.get("items/0"); } }',
    );
    expect(shapes(result)).toEqual([]);
  });

  it("does not read a server route registration as a client call", () => {
    const result = js('app.get("/health", (req, res) => res.send("ok")); router.post("/hooks", handler); fastify.delete("/x/:id", async () => null);');
    expect(shapes(result)).toEqual([]);
    expect(shapes(lex("ruby", 'app.routes.append do\n  post "/rails/action_mailbox/resend/inbound_emails",\n       to: "action_mailbox/ingresses/resend/inbound_emails#create",\n       as: :rails_resend_inbound_emails\nend\nget "/status" do\n  "ok"\nend\n'))).toEqual([]);
    expect(shapes(lex("go", 'func routes(r *chi.Mux) {\n\tr.Get("/health", func(w http.ResponseWriter, req *http.Request) {})\n}\n'))).toEqual([]);
  });

  it("still reads a callback-style client call on a transport receiver", () => {
    expect(shapes(js('class A { list(cb) { return this.client.get("/users", function (err, body) { cb(err, body); }); } }'))).toEqual(["GET /users high"]);
  });

  it("takes a one-segment relative path on a bare verb only when the same transport reached a full path", () => {
    expect(shapes(js('class A { a() { return this.http.get("notes"); } }'))).toEqual([]);
    expect(shapes(js('class A { a() { return this.http.get("notes"); } b(id) { return this.http.get(`/notes/${id}`); } }'))).toEqual([
      "GET /notes high",
      "GET /notes/{id} high",
    ]);
    expect(shapes(js('class A { a() { return this.http.get("notes/all"); } }'))).toEqual(["GET /notes/all high"]);
  });
});

describe("routes: a path prefix the reader cannot see is not dropped", () => {
  it("does not shorten a path whose leading hole is a computed prefix (resend-php Draft.php, lob-node cardOrders.js)", () => {
    expect(cleanPath("{inboxId}/drafts")).toBeUndefined();
    expect(cleanPath("{cardId}/orders")).toBeUndefined();
    expect(cleanPath("{baseUrl}/notes/{id}")).toMatchObject({ path: "/notes/{id}" });
    expect(cleanPath("{self.api_base}/v1/charges")).toMatchObject({ path: "/v1/charges" });
    const result = lex("php", "<?php\nclass Draft {\n  public function get(string $inboxId, string $draftId) {\n    $payload = Payload::get(Inbox::path($inboxId) . '/drafts', $draftId);\n    return $this->transporter->request($payload);\n  }\n}\n");
    expect(shapes(result)).toEqual([]);
  });
});
