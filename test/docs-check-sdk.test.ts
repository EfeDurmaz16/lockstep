import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkCliInvocation, indexCommanderCli, parseOptionFlags } from "../src/docs-check/cli-source.js";
import { applyEdits, runDocsCheck } from "../src/docs-check/index.js";
import { parseOpenApi } from "./helpers/compat.js";
import { pythonHttpCalls, readPythonScript } from "../src/docs-check/py-parse.js";
import { checkPythonSdkCalls, indexPythonSdk, parsePythonModule, type PySdkIndex } from "../src/docs-check/py-sdk.js";
import { parseCliInvocations } from "../src/docs-check/shell.js";
import { checkScriptExamples, resolveTsSdk } from "../src/docs-check/ts-check.js";

const root = join(import.meta.dirname, "fixtures", "docs-check");
const tsSdk = resolveTsSdk(join(root, "sdk-ts"));
const pySdk = indexPythonSdk(join(root, "sdk-py"));
const cli = indexCommanderCli(join(root, "cli"), "parcel");

function ts(code: string, language: "typescript" | "javascript" = "typescript") {
  return checkScriptExamples([{ id: "x", code, language }], [tsSdk]).get("x")!;
}

const TS_HEAD = `import { Parcel } from "parcel-sdk";\nconst parcel = new Parcel({ apiKey: "k" });\n`;

describe("TypeScript and JavaScript SDK examples, typechecked against the SDK source", () => {
  it("resolves the package entry from package.json types", () => {
    expect(tsSdk).toMatchObject({ name: "parcel-sdk", entry: join(root, "sdk-ts", "index.d.ts") });
  });

  it("unknown-sdk-method: a method the SDK does not have, with the fix", () => {
    const code = `${TS_HEAD}await parcel.messages.sned({ to: "a", subject: "b" });`;
    const outcome = ts(code);
    expect(outcome.issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-sdk-method", "send"]]);
    expect(applyEdits(code, outcome.issues[0]!.edits!)).toContain("parcel.messages.send(");
  });

  it("missing-sdk-argument: a required field left out", () => {
    const code = `${TS_HEAD}await parcel.messages.send({ to: "a" });`;
    const outcome = ts(code);
    expect(outcome.issues.map((issue) => [issue.kind, issue.expected])).toEqual([["missing-sdk-argument", "subject"]]);
    expect(applyEdits(code, outcome.issues[0]!.edits!)).toContain(`send({ subject: '<subject>', to: "a" })`);
  });

  it("invalid-sdk-value: a literal the SDK type does not allow", () => {
    expect(ts(`${TS_HEAD}await parcel.messages.send({ to: "a", subject: "b", priority: "urgent" });`).issues.map((issue) => issue.kind)).toEqual(["invalid-sdk-value"]);
  });

  it("unknown-response-field: a field read from the SDK result that the result type lacks", () => {
    const outcome = ts(`${TS_HEAD}const message = await parcel.messages.get("m_1");\nconsole.log(message.state);`);
    expect(outcome.issues.map((issue) => [issue.kind, issue.line])).toEqual([["unknown-response-field", 3]]);
  });

  it("unknown-response-field: a field destructured from the SDK result, awaited or from a held result", () => {
    const code = `${TS_HEAD}const { data, items } = await parcel.messages.list();\nconst { id, state: current } = await parcel.messages.get("m_1");\nconst page = await parcel.messages.list();\nconst { has_more, hasMore } = page;`;
    const outcome = ts(code);
    expect(outcome.issues.map((issue) => [issue.kind, issue.found, issue.line])).toEqual([
      ["unknown-response-field", "items", 2],
      ["unknown-response-field", "state", 3],
      ["unknown-response-field", "hasMore", 5],
    ]);
    expect(applyEdits(code, outcome.issues.flatMap((issue) => issue.edits ?? []))).toContain("{ id, status: current }");
  });

  it("does not flag a destructure that matches the result type or that reads a non-SDK value", () => {
    const outcome = ts(`${TS_HEAD}const { data, has_more } = await parcel.messages.list();\nconst { nope } = { yes: 1 };`);
    expect(outcome.issues).toEqual([]);
  });

  it("unknown-sdk-method: an import name the SDK does not export, instead of skipping the any-typed client", () => {
    const named = ts(`import { ParcelClient } from "parcel-sdk";\nconst p = new ParcelClient({ apiKey: "k" });\nawait p.messages.list();`);
    expect([named.skipped, named.issues.map((issue) => [issue.kind, issue.found, issue.expected])]).toEqual([undefined, [["unknown-sdk-method", "ParcelClient", "Parcel"]]]);
    const typo = `import { Parcle } from "parcel-sdk";\nconst p = new Parcle();\nawait p.messages.list();`;
    const typoOutcome = ts(typo);
    expect(typoOutcome.issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-sdk-method", "Parcel"]]);
    expect(applyEdits(typo, typoOutcome.issues[0]!.edits!)).toContain(`import { Parcel } from "parcel-sdk"`);
    const fallback = `import Parcel from "parcel-sdk";\nconst p = new Parcel();\nawait p.messages.list();`;
    const defaultOutcome = ts(fallback);
    expect(defaultOutcome.issues.map((issue) => [issue.kind, issue.found, issue.expected])).toEqual([["unknown-sdk-method", "default", "{ Parcel }"]]);
    expect(applyEdits(fallback, defaultOutcome.issues[0]!.edits!)).toContain(`import { Parcel } from "parcel-sdk"`);
    const cjs = ts(`const { ParcelClient } = require("parcel-sdk");\nconst p = new ParcelClient({ apiKey: "k" });\np.messages.list();`, "javascript");
    expect([cjs.skipped, cjs.issues.map((issue) => [issue.kind, issue.found, issue.expected])]).toEqual([undefined, [["unknown-sdk-method", "ParcelClient", "Parcel"]]]);
  });

  it("checks CommonJS JavaScript through require()", () => {
    const outcome = ts(`const { Parcel } = require("parcel-sdk");\nconst parcel = new Parcel();\nparcel.messages.lst();`, "javascript");
    expect(outcome.issues.map((issue) => issue.kind)).toEqual(["unknown-sdk-method"]);
  });

  it("ignores loose ends outside SDK calls: undeclared names, JSX, other packages", () => {
    const outcome = ts(`import express from "express";\n${TS_HEAD}const app = express();\napp.post("/", async (req, res) => {\n  const message = await parcel.messages.send({ to: req.body.to, body: <Welcome name="Ada" />, subject: "hi" });\n  res.json(message);\n});`);
    expect(outcome.issues).toEqual([]);
    expect(outcome.sdkCalls).toBeGreaterThan(0);
  });

  it("reads fetch() calls as HTTP requests", () => {
    const outcome = ts(`const r = await fetch(\`\${BASE}/messages?limit=5\`, { method: "POST", body: JSON.stringify({ to: "a", subject: "b" }) });`, "javascript");
    expect(outcome.httpCalls.map((call) => [call.via, call.method, call.path, call.query, call.body?.kind])).toEqual([["fetch", "POST", "/messages", [["limit", "5"]], "json"]]);
  });

  it("skips an example whose SDK module does not resolve instead of calling it clean", () => {
    const outcome = checkScriptExamples([{ id: "x", code: `import { Parcel } from "parcel-sdk";\nnew Parcel().messages.nope();`, language: "typescript" }], [{ ...tsSdk, entry: join(root, "missing.d.ts") }]).get("x")!;
    expect(outcome.skipped).toBe("SDK module parcel-sdk did not resolve from the --sdk folder");
  });
});

describe("Python SDK examples, checked against a static index of the package", () => {
  function py(code: string, sdks: PySdkIndex[] = [pySdk]) {
    return checkPythonSdkCalls(readPythonScript(code), sdks);
  }

  it("follows client attributes set in __init__ to the resource class", () => {
    expect(py(`from parcel import Parcel\nclient = Parcel(api_key="k")\nclient.messages.send(to="a", subject="b")`)).toMatchObject({ sdkCalls: 2, issues: [] });
  });

  it("unknown-sdk-method with a suggestion, and an unknown import", () => {
    expect(py(`from parcel import Parcel\nclient = Parcel()\nclient.messages.sendd(to="a", subject="b")`).issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-sdk-method", "send"]]);
    expect(py(`from parcel import Parcle`).issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-sdk-method", "Parcel"]]);
  });

  it("unknown-sdk-argument and missing-sdk-argument on keyword-only params", () => {
    const outcome = py(`from parcel import Parcel\nclient = Parcel()\nclient.messages.send(to="a", subjet="b")`);
    expect(outcome.issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-sdk-argument", "subject"]]);
    expect(py(`from parcel import Parcel\nclient = Parcel()\nclient.messages.send(to="a")`).issues.map((issue) => [issue.kind, issue.expected])).toEqual([["missing-sdk-argument", "subject"]]);
  });

  it("invalid-sdk-value against a Literal annotation", () => {
    expect(py(`from parcel import Parcel\nclient = Parcel()\nclient.messages.send(to="a", subject="b", priority="urgent")`).issues.map((issue) => issue.kind)).toEqual(["invalid-sdk-value"]);
  });

  it("checks dict keys against a TypedDict param, including functional TypedDict bases", () => {
    const module = parsePythonModule([
      "from typing_extensions import NotRequired, TypedDict",
      "_From = TypedDict(",
      '    "_From",',
      "    {",
      '        "from": NotRequired[str],',
      "    },",
      ")",
      "class _Send(_From):",
      "    to: str",
      "    subject: NotRequired[str]",
      "class Emails:",
      "    class SendParams(_Send):",
      '        """Docs."""',
      "    @classmethod",
      "    def send(cls, params: SendParams) -> dict:",
      "        ...",
    ].join("\n"), "mail", "mail/__init__.py");
    const index: PySdkIndex = { packageName: "mail", root: "mail", modules: new Map([["mail", module]]) };
    const code = `import mail\nparams = {"from": "a@b.c", "to": "x@y.z", "subjct": "hi"}\nmail.Emails.send(params)`;
    const outcome = py(code, [index]);
    expect(outcome.issues.map((issue) => [issue.kind, issue.found, issue.expected])).toEqual([["unknown-sdk-argument", "subjct", "subject"]]);
    expect(applyEdits(code, outcome.issues[0]!.edits!)).toContain(`"subject": "hi"`);
    expect(py(`import mail\nmail.Emails.send({"subject": "hi"})`, [index]).issues.map((issue) => [issue.kind, issue.expected])).toEqual([["missing-sdk-argument", "to"]]);
  });

  it("unknown-response-field on a key read from a TypedDict result", () => {
    const outcome = py(`from parcel import Parcel\nclient = Parcel()\nmessage = client.messages.get("m_1")\nprint(message["state"])`);
    expect(outcome.issues.map((issue) => [issue.kind, issue.found, issue.expected])).toEqual([["unknown-response-field", "state", "status"]]);
  });

  it("reads requests and httpx calls as HTTP requests", () => {
    const code = `import requests\nr = requests.post("https://api.parcel.test/v1/messages", json={"to": "a", "subject": "b"}, params={"dry": "1"})`;
    const calls = pythonHttpCalls(readPythonScript(code), code);
    expect(calls.map((call) => [call.via, call.method, call.host, call.path, call.query])).toEqual([["requests", "POST", "api.parcel.test", "/v1/messages", [["dry", "1"]]]]);
    expect(calls[0]!.body).toMatchObject({ kind: "json", value: { to: "a", subject: "b" } });
  });
});

describe("CLI examples, checked against a commander source", () => {
  function run(code: string) {
    return parseCliInvocations(code, "parcel").flatMap((invocation) => checkCliInvocation(cli, invocation));
  }

  it("reads the command tree, default subcommands and option flags", () => {
    expect(cli.root.children.map((child) => child.name)).toEqual(["messages"]);
    expect(cli.root.children[0]!.defaultChild?.name).toBe("list");
    expect(parseOptionFlags("-t, --to <addresses...>")).toEqual({ flags: ["-t", "--to"], takesValue: true, optionalValue: false, variadic: true });
  });

  it("unknown-cli-command and unknown-cli-flag, with fixes", () => {
    expect(run("parcel messages sned --to a").map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-cli-command", "send"]]);
    const code = "parcel messages send --to a --subjet hi";
    const issues = run(code);
    expect(issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-cli-flag", "--subject"]]);
    expect(applyEdits(code, issues[0]!.edits!)).toBe("parcel messages send --to a --subject hi");
  });

  it("follows addCommand through imports when two files export the same name, and reads Option().choices()", () => {
    const collide = indexCommanderCli(join(root, "cli-collide"), "mail");
    const check = (code: string) => parseCliInvocations(code, "mail").flatMap((invocation) => checkCliInvocation(collide, invocation));
    expect(check("mail emails update e_1 --scheduled-at 2026-01-01")).toEqual([]);
    expect(check("mail domains update d_1 --tls enforced")).toEqual([]);
    expect(check("mail domains update d_1 --scheduled-at x").map((issue) => issue.kind)).toEqual(["unknown-cli-flag"]);
  });

  it("missing-required for a requiredOption the call leaves out, with the fix", () => {
    const code = "parcel messages send --to ada@example.com";
    const issues = run(code);
    expect(issues.map((issue) => [issue.kind, issue.expected])).toEqual([["missing-required", "--subject"]]);
    expect(applyEdits(code, issues[0]!.edits!)).toBe("parcel messages send --to ada@example.com --subject '<subject>'");
    expect(run("parcel messages send --subject hi")).toEqual([expect.objectContaining({ kind: "missing-required", expected: "--to" })]);
    expect(run("parcel messages send --to=a --subject=b")).toEqual([]);
  });

  it("accepts global flags, positional args, flags of the default subcommand, and npx", () => {
    expect(run("npx parcel --json messages get msg_1")).toEqual([]);
    expect(run("parcel messages --limit 5")).toEqual([]);
  });
});

describe("calls a check could not follow are skipped, not passed", () => {
  const specPath = join(root, "openapi.yaml");
  async function single(lang: string, code: string) {
    const ir = parseOpenApi(specPath, readFileSync(specPath, "utf8"));
    const report = await runDocsCheck({ source: "docs", pages: [{ file: "a.md", format: "markdown", text: `\`\`\`${lang}\n${code}\n\`\`\`` }], spec: { path: specPath, ir }, pySdks: [pySdk] });
    const [example] = report.examples;
    return [example!.status, example!.reason];
  }

  it("a Python call chained on a constructor", async () => {
    expect(await single("python", `from parcel import Parcel\nParcel(api_key="k").messages.send(to="a", sbject="b")`)).toEqual(["skipped", "Parcel(...).messages.send is chained on a constructor call and was not followed"]);
  });

  it("a Python call that passes **kwargs", async () => {
    expect(await single("python", `from parcel import Parcel\nclient = Parcel()\nparams = {"to": "a", "sbject": "b"}\nclient.messages.send(**params)`)).toEqual(["skipped", "client.messages.send takes **params, whose keys were not checked"]);
  });

  it("a curl body read from a file or a heredoc", async () => {
    expect(await single("bash", `curl -X POST https://api.parcel.test/v1/messages -d @message.json`)).toEqual(["skipped", "body read from a file; only the route was checked"]);
    expect(await single("bash", `curl -X POST https://api.parcel.test/v1/messages -d @- <<EOF\n{"to": "a", "sbject": "b"}\nEOF`)).toEqual(["skipped", "body read from a file; only the route was checked"]);
  });

  it("still reports drift found before the unfollowed part", async () => {
    expect(await single("bash", `curl -X POST https://api.parcel.test/v1/mesages -d @message.json`)).toEqual(["drift", undefined]);
  });
});
