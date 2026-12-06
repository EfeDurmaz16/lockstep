// Behaviors of the v1 docs-check tests (test/docs-check-extract, -http and -sdk .test.ts, deleted in stage F2)
// that run through the whole pipeline rather than one judge: each case is the v1 input, run by checkDocs.
// Where the v2 engine answers in other words (status names, reasons), the assertion keeps the v1 intent.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkDocs, type CheckDocsOptions } from "../src/docs/index.js";
import { docsExitCode, formatDocs, type DocsReport } from "../src/docs/report.js";
import { createRuntimeContext } from "../src/runtime/context.js";

const scratch = mkdtempSync(join(tmpdir(), "docs-ported-v1-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let serial = 0;

/** Writes the pages and the spec into a fresh folder and runs checkDocs in static mode. */
async function run(pages: Record<string, string>, spec: string, extra: Partial<CheckDocsOptions> = {}): Promise<DocsReport> {
  const dir = join(scratch, String((serial += 1)));
  mkdirSync(join(dir, "docs"), { recursive: true });
  for (const [file, text] of Object.entries(pages)) writeFileSync(join(dir, "docs", file), text);
  writeFileSync(join(dir, "openapi.yaml"), spec);
  const options: CheckDocsOptions = { source: join(dir, "docs"), spec: [join(dir, "openapi.yaml")], sdks: [], hosts: [], mode: "static", run: false, set: {}, agentDocs: false, ...extra };
  return checkDocs(options, createRuntimeContext({ cwd: dir, processEnv: {} }));
}

const kinds = (report: DocsReport) => report.findings.map((finding) => finding.kind);

const USERS = `
openapi: 3.1.0
info: { title: U, version: 1.0.0 }
servers: [{ url: https://api.test/v1 }]
paths:
  /users:
    post:
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [email]
              properties:
                email: { type: string }
                nickname: { type: string }
                metadata: { type: object, additionalProperties: { type: string } }
      responses:
        '201':
          description: OK
          content:
            application/json:
              schema: { type: object, properties: { id: { type: string } } }
  /users/{user_id}:
    get:
      parameters: [{ name: user_id, in: path, required: true, schema: { type: string } }]
      responses: { '200': { description: OK } }
`;

const WIDGETS = (servers: string) => `
openapi: 3.1.0
info: { title: Acme, version: 1.0.0 }
${servers}
paths:
  /widgets:
    get:
      operationId: listWidgets
      parameters:
        - { name: sort, in: query, required: true, schema: { type: string } }
      responses: { '200': { description: OK } }
    post:
      operationId: createWidget
      requestBody:
        required: true
        content: { application/json: { schema: { type: object, properties: { name: { type: string } } } } }
      responses: { '201': { description: Created } }
`;

const WIDGET_PAGE = [
  "```bash",
  "curl https://us.api.acme.com/v2/widgets?order=asc",
  "```",
  "",
  "```bash",
  "curl https://us.api.acme.com/v2/widgets?sort=name",
  "```",
  "",
  "```bash",
  `curl -X POST /widgets -d '{"name":"n"}'`,
  "```",
].join("\n");


const MESSAGES = `openapi: 3.1.0
info: { title: Parcel, version: 1.0.0 }
servers: [{ url: https://api.parcel.test/v1 }]
paths:
  /messages:
    post:
      requestBody: { required: true, content: { application/json: { schema: { type: object, required: [to, subject], properties: { to: { type: string }, subject: { type: string } } } } } }
      responses: { '200': { description: OK } }
`;

const curlPage = (code: string) => "```bash\n" + code + "\n```\n";
const usersCurl = ["```bash", "curl -X POST https://api.test/v1/users -d '{\"email\": \"a@b.c\"}'", "```", ""];

describe("prose and parameter checks on a page (v1 docs-check-extract)", () => {
  it("flags an unknown endpoint in prose and a required mismatch, but not SDK-only, nested, or renamed path params", async () => {
    const text = ["---", "api: 'POST /v1/users'", "---", "## Body", "**email** `string`", "**nickname** `string` *required*", "**react** `ReactNode`", "Only available in the Node.js SDK.", "**metadata** `object`", "**properties**", "**key** `string` *required*", "**colour** `string`", "", "See `GET /v1/users/{id}` and `POST /v1/users/{id}/disable`."].join("\n");
    const report = await run({ "users.mdx": text }, USERS);
    const docsKinds = report.findings.filter((finding) => finding.tool === "docs-check" && finding.kind !== "operation-disagreement");
    expect(docsKinds.map((finding) => [finding.kind, finding.evidence[0]!.line, finding.anchors?.find((anchor) => anchor.startsWith("found:"))])).toEqual([
      ["required-mismatch", 6, "found:required"],
      ["unknown-endpoint", 14, "found:POST /v1/users/{id}/disable"],
    ]);
    // react is SDK-only, key and colour sit under a nested list: none of them is a finding.
    expect(report.findings.some((finding) => /react|colour|"key"/.test(JSON.stringify(finding.anchors)))).toBe(false);
  });

  it("does not judge an error-shaped response sample against the success schema", async () => {
    const text = [...usersCurl, "```json Response", "{\"statusCode\": 422, \"name\": \"validation_error\", \"message\": \"bad\"}", "```"].join("\n");
    const report = await run({ "e.md": text }, USERS);
    expect(report.findings).toEqual([]);
    expect(report.examples.find((example) => example.language === "json")!.status).toBe("skipped");
  });

  it("reports an unknown response field in a success sample tied to the request above it", async () => {
    const text = [...usersCurl, "```json Response", "{", "  \"id\": \"u_1\",", "  \"emial\": \"a@b.c\"", "}", "```"].join("\n");
    const report = await run({ "r.md": text }, USERS);
    expect(report.findings.map((finding) => [finding.kind, finding.anchors?.find((anchor) => anchor.startsWith("found:"))])).toEqual([["unknown-response-field", "found:emial"]]);
  });
});

describe("spec servers that are templated or missing (v1 docs-check-http)", () => {
  it("matches a templated server host by its variables instead of skipping every absolute curl", async () => {
    const report = await run({ "w.md": WIDGET_PAGE }, WIDGETS("servers: [{ url: 'https://{region}.api.acme.com/v2', variables: { region: { default: us, enum: [us, eu] } } }]"));
    expect(report.examples.map((example) => example.status)).toEqual(["drift", "ok", "ok"]);
    expect(kinds(report).sort()).toEqual(["missing-required", "unknown-param"]);
    expect(docsExitCode(report)).toBe(1);
  });

  it("a host outside a variable's enum is another host: not judged, and the note names --host", async () => {
    const report = await run({ "w.md": WIDGET_PAGE }, WIDGETS("servers: [{ url: 'https://{region}.api.acme.com/v2', variables: { region: { default: eu, enum: [eu] } } }]"));
    expect(report.examples.map((example) => example.status)).toEqual(["skipped", "skipped", "ok"]);
    expect(report.notes.join("\n")).toContain("us.api.acme.com, which is not a known API host, so they were not judged. If it is this API, rerun with --host us.api.acme.com");
    expect(report.unmatchedHost).toMatchObject({ host: "us.api.acme.com" });
    expect(formatDocs(report, "text")).toContain("us.api.acme.com");
    expect([docsExitCode(report), docsExitCode(report, true)]).toEqual([0, 2]);
  });

  it("with no spec server, the API host is inferred from the pages and the calls are judged (v1 skipped them)", async () => {
    const report = await run({ "w.md": WIDGET_PAGE }, WIDGETS(""));
    expect(report.unmatchedHost).toBeUndefined();
    expect(report.findings.filter((finding) => finding.kind === "unknown-endpoint").map((finding) => finding.anchors?.find((anchor) => anchor.startsWith("found:")))).toEqual(["found:GET /v2/widgets", "found:GET /v2/widgets"]);
  });
});

describe("calls a check could not follow are not passed (v1 docs-check-sdk)", () => {
  it("a curl body read from a file or a heredoc: only the route is judged, never the body", async () => {
    for (const code of ["curl -X POST https://api.parcel.test/v1/messages -d @message.json", "curl -X POST https://api.parcel.test/v1/messages -d @- <<EOF\n{\"to\": \"a\", \"sbject\": \"b\"}\nEOF"]) {
      const report = await run({ "a.md": curlPage(code) }, MESSAGES);
      expect(report.findings).toEqual([]);
    }
  });

  it("still reports drift found before the unfollowed part", async () => {
    const report = await run({ "a.md": curlPage("curl -X POST https://api.parcel.test/v1/mesages -d @message.json") }, MESSAGES);
    expect(report.examples[0]!.status).toBe("drift");
    expect(kinds(report)).toContain("unknown-endpoint");
  });
});

describe("Python calls the v1 checker could not follow (v1 docs-check-sdk)", () => {
  const fixture = join(import.meta.dirname, "fixtures", "docs-check");
  const pyRun = async (code: string) => {
    const dir = join(scratch, String((serial += 1)));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "```python\n" + code + "\n```\n");
    const options: CheckDocsOptions = { source: join(dir, "a.md"), spec: [join(fixture, "openapi.yaml")], sdks: [`py:${join(fixture, "sdk-py")}`], hosts: [], mode: "static", run: false, set: {}, agentDocs: false };
    return checkDocs(options, createRuntimeContext({ cwd: dir, processEnv: {} }));
  };

  it("a call chained on a constructor is skipped, not passed", async () => {
    const report = await pyRun(`from parcel import Parcel\nParcel(api_key="k").messages.send(to="a", sbject="b")`);
    expect(report.examples.map((example) => example.status)).toEqual(["skipped"]);
    expect(report.findings).toEqual([]);
  }, 120_000);

  it("a call that passes **kwargs is skipped, not passed, and no argument is called missing", async () => {
    const report = await pyRun(`from parcel import Parcel\nclient = Parcel()\nparams = {"to": "a", "sbject": "b"}\nclient.messages.send(**params)`);
    expect(report.examples.map((example) => [example.status, example.reason])).toEqual([["skipped", "not-lowered: messages.send passes a spread argument whose keys were not read"]]);
    expect(report.findings).toEqual([]);
  }, 120_000);
});

describe("exit policy and annotations (v1 docs-check-extract)", () => {
  it("exits 2 when nothing could be checked, 1 on errors, 0 when clean", async () => {
    expect(docsExitCode(await run({ "g.md": "```go\nfmt.Println(1)\n```\n" }, USERS))).toBe(2);
    expect(docsExitCode(await run({}, USERS))).toBe(2);
    const bad = await run({ "b.md": "```bash\ncurl https://api.test/v1/userz\n```\n" }, USERS);
    expect(docsExitCode(bad)).toBe(1);
    expect(docsExitCode(await run({ "g.md": "```bash\ncurl https://api.test/v1/users/u_1\n```\n" }, USERS))).toBe(0);
    expect(formatDocs(bad, "github").split("\n")[0]).toMatch(/^::error file=.*b\.md,line=2,title=docs-check unknown-endpoint::/);
  });
});
