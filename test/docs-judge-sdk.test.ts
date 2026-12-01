// SDK judges (design PR 9 section 4.5, stage E1): the static judge over PR 4's method graph (sdk.ts) and the
// TypeScript compile tier (sdk-ts.ts, moved from v1 docs-check ts-check.ts). The assertions of
// test/docs-check-sdk.test.ts are ported with the same kinds, found and expected values where the behavior is
// the same; the TypeScript ones run the moved compiler check on the same fixture SDK.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compilerFirst } from "../src/docs/index.js";
import { argumentClaims, literalValues, sdkJudge, wireNames } from "../src/docs/judge/sdk.js";
import { checkScriptExamples, resolveTsSdk, sdkTsJudge, subpathExported, type TextEdit } from "../src/docs/judge/sdk-ts.js";
import type { JudgeInput, Observation } from "../src/docs/judge/types.js";
import type { DocsModel } from "../src/docs/types.js";
import { readSdk, type ReadResult } from "../src/read/index.js";
import type { SdkModel } from "../src/read/model.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { checkPythonSdkCalls, type PySdkIndex } from "../src/docs/judge/py-legacy/py-sdk.js";
import { readPythonScript } from "../src/docs/judge/py-legacy/py-parse.js";
import { pySdkIndexOf } from "../src/read/legacy/py-index.js";
import { E1_DIR, expandModel, loadModel } from "./fixtures/docs/models/e1/model.js";

const ctx = createRuntimeContext();
const docsCheckFixtures = join(import.meta.dirname, "fixtures", "docs-check");

function applyEdits(code: string, edits: readonly TextEdit[]): string {
  return [...edits].sort((a, b) => b.start - a.start).reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), code);
}

function readOf(file: string): ReadResult {
  return { model: JSON.parse(readFileSync(join(E1_DIR, file), "utf8")) as SdkModel } as ReadResult;
}

function of(observation: Observation, block: string) {
  return observation.issues.filter((issue) => issue.blocks.includes(block)).map((issue) => [issue.kind, issue.expected]);
}

describe("Python SDK calls against PR 4's method graph of the package", async () => {
  const pyRead = await readSdk(join(docsCheckFixtures, "sdk-py"));
  const input: JudgeInput = {
    model: loadModel("sdk-py.json"),
    sdks: [{ artifact: "sdk:parcel", language: "python", read: pyRead }, { artifact: "sdk:parcel-java", language: "java", read: readOf("sdk-empty-model.json") }],
    ctx,
    set: {},
  };
  const observation = await sdkJudge.run(input);

  it("reads the fixture SDK's methods (the condition below depends on it)", () => {
    expect(pyRead.model.methods.map((method) => method.callPath)).toEqual(["messages.send", "messages.list", "messages.get", "messages.cancel"]);
  });

  it("follows the client to the resource method: a clean call and its constructor are judged with no issue", () => {
    expect(of(observation, "clean")).toEqual([]);
    expect(observation.judged).toContain("clean");
  });

  it("unknown-sdk-method with a suggestion, and an unknown imported name", () => {
    expect(of(observation, "typo-method")).toEqual([["unknown-sdk-method", "send"]]);
    expect(of(observation, "typo-import")).toEqual([["unknown-sdk-method", "Parcel"]]);
  });

  it("unknown-sdk-argument and missing-sdk-argument on keyword-only params", () => {
    expect(of(observation, "typo-argument")).toEqual([["unknown-sdk-argument", "subject"]]);
    expect(of(observation, "missing-argument")).toEqual([["missing-sdk-argument", "subject"]]);
  });

  it("invalid-sdk-value against a Literal annotation", () => {
    expect(of(observation, "bad-value").map(([kind]) => kind)).toEqual(["invalid-sdk-value"]);
  });

  it("a positional argument fills a required parameter", () => {
    expect(of(observation, "positional")).toEqual([]);
  });

  it("a call under a namespace the method graph does not model is not judged (fix-review: resend-python Automations.Runs)", () => {
    expect(of(observation, "unmodeled-namespace")).toEqual([]);
    expect(of(observation, "unmodeled-root")).toEqual([]);
    expect(observation.notJudged).toEqual(expect.arrayContaining([
      expect.objectContaining({ block: "unmodeled-namespace", reason: "no-method-graph" }),
      expect.objectContaining({ block: "unmodeled-root", reason: "no-method-graph" }),
    ]));
  });

  it("an SDK call on a model with empty methods is no-method-graph, never a finding", () => {
    expect(of(observation, "java-call")).toEqual([]);
    expect(observation.notJudged).toEqual(expect.arrayContaining([expect.objectContaining({ block: "java-call", reason: "no-method-graph" })]));
  });

  it("a package no SDK was given for is no-reference", () => {
    expect(observation.notJudged).toEqual(expect.arrayContaining([expect.objectContaining({ block: "other-package", reason: "no-reference" })]));
  });

  it("evidence is static-resolved and no blame is fixed", () => {
    for (const issue of observation.issues) {
      expect(issue.evidence.every((evidence) => evidence.class === "static-resolved")).toBe(true);
      expect(issue.blame).toBeUndefined();
    }
  });
});

describe("object-style SDK calls against route bindings", async () => {
  const observation = await sdkJudge.run({ model: loadModel("sdk-ts.json"), sdks: [{ artifact: "sdk:mail-node", language: "ts", read: readOf("sdk-ts-model.json") }], ctx, set: {} });

  it("keys the method reads off its argument are accepted, a misspelt one is unknown-sdk-argument", () => {
    expect(of(observation, "send-ok")).toEqual([]);
    expect(of(observation, "send-typo")).toEqual([["unknown-sdk-argument", "subject"]]);
  });

  it("a required parameter left out is missing-sdk-argument", () => {
    expect(of(observation, "send-none")).toEqual([["missing-sdk-argument", "params"]]);
  });

  it("named arguments are lifted to wire claims through the binding", () => {
    expect(observation.claims).toEqual(expect.arrayContaining([
      expect.objectContaining({ artifact: "docs", operation: "POST /emails", aspect: "body-field", name: "scheduled_at", value: true }),
      expect.objectContaining({ artifact: "docs", operation: "GET /emails", aspect: "query-param", name: "limit", value: true }),
    ]));
  });
});

describe("argument claims (fix-review: path ids and GET arguments were claimed as body fields)", () => {
  const method = readOf("sdk-ts-model.json").model.methods[0]!;
  const bare = { ...method, routes: [] };
  it("an argument that fills a path template makes no claim, in any spelling", () => {
    expect(argumentClaims("DELETE /api-keys/{api_key_id}", bare, ["api_key_id"], undefined)).toEqual([]);
    expect(argumentClaims("POST /automations/{automation_id}/runs/{run_id}/cancel", bare, ["automationId", "runId"], undefined)).toEqual([]);
  });
  it("a GET argument is never a body field", () => {
    expect(argumentClaims("GET /automations/{automation_id}/runs", bare, ["automationId", "status"], undefined)).toEqual([]);
    expect(argumentClaims("GET /emails", readOf("sdk-ts-model.json").model.methods[1]!, ["limit"], undefined)).toEqual([{ aspect: "query-param", wire: "limit" }]);
  });
  it("an argument the SDK's route reads into a path hole makes no claim, whatever the spec names the hole", () => {
    const hole = (name: string, keyPath?: string[]): SdkModel["methods"][number] => ({ ...bare, routes: [{ request: "r", site: { file: "f", line: 1 }, shape: "PATCH /automations/{}", path: "/automations/{automation_id}", holes: [{ index: 0, name, ...(keyPath ? { keyPath } : {}) }], via: [] }] });
    expect(argumentClaims("PATCH /automations/{id}", hole("params", ["automation_id"]), ["automation_id", "name"], undefined)).toEqual([{ aspect: "body-field", wire: "name" }]);
    expect(argumentClaims("POST /domains/{id}/verify", hole("domain_id"), ["domain_id"], undefined)).toEqual([]);
  });
  it("an opaque body says no wire name in an object-style SDK, and keeps the key in a dict-style one", () => {
    const opaque = { ...bare, routes: [{ request: "r", site: { file: "f", line: 1 }, shape: "POST /contacts/imports", path: "/contacts/imports", holes: [], body: { kind: "opaque", ref: { index: 0, name: "payload" } }, via: [] }] } as SdkModel["methods"][number];
    expect(argumentClaims("POST /contacts/imports", opaque, ["columnMap"], undefined)).toEqual([]);
    expect(argumentClaims("POST /contacts/imports", opaque, ["column_map"], undefined, { keysAsGiven: true })).toEqual([{ aspect: "body-field", wire: "column_map" }]);
  });
  it("a keyword argument that fills a dict parameter is a container: its keys when the docs write the dict, else nothing (resend-python Webhooks.create(params=params))", () => {
    const dict = { ...bare, params: [{ name: "params", optional: false, variadic: false, type: "CreateParams" }], routes: [] } as SdkModel["methods"][number];
    expect(wireNames(dict, { language: "python", named: { params: { t: "hole", hole: 0 } } })).toEqual([]);
    expect(wireNames(dict, { language: "python", named: { params: { t: "obj", fields: [["endpoint", { t: "lit", v: "x" }]] } } })).toEqual(["endpoint"]);
    expect(wireNames(dict, { language: "ts", named: { params: { t: "hole", hole: 0 } } })).toEqual(["params"]);
  });
  it("a POST argument with no binding is still a body-field claim", () => {
    expect(argumentClaims("POST /emails", bare, ["subject"], undefined)).toEqual([{ aspect: "body-field", wire: "subject" }]);
  });
});

describe("literal types", () => {
  it("reads Python Literal and TypeScript string unions, nothing else", () => {
    expect(literalValues('Optional[Literal["low", "normal", "high"]]')).toEqual(["low", "normal", "high"]);
    expect(literalValues('"a" | "b" | undefined')).toEqual(["a", "b"]);
    expect(literalValues("string")).toBeUndefined();
    expect(literalValues("Optional[str]")).toBeUndefined();
  });
});

const tsSdk = resolveTsSdk(join(docsCheckFixtures, "sdk-ts"));

function ts(code: string, language: "typescript" | "javascript" = "typescript") {
  return checkScriptExamples([{ id: "x", code, language }], [tsSdk]).get("x")!;
}

const TS_HEAD = `import { Parcel } from "parcel-sdk";\nconst parcel = new Parcel({ apiKey: "k" });\n`;

describe("TypeScript and JavaScript SDK examples, typechecked against the SDK source (moved ts-check)", () => {
  it("resolves the package entry from package.json types", () => {
    expect(tsSdk).toMatchObject({ name: "parcel-sdk", entry: join(docsCheckFixtures, "sdk-ts", "index.d.ts") });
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

  it("skips an example whose SDK module does not resolve instead of calling it clean", () => {
    const outcome = checkScriptExamples([{ id: "x", code: `import { Parcel } from "parcel-sdk";\nnew Parcel().messages.nope();`, language: "typescript" }], [{ ...tsSdk, entry: join(docsCheckFixtures, "missing.d.ts") }]).get("x")!;
    expect(outcome.skipped).toBe("SDK module parcel-sdk did not resolve from the --sdk folder");
  });
});

describe("unknown-sdk-import: a subpath the package's export map does not declare", () => {
  const flare = resolveTsSdk(join(E1_DIR, "sdk-exports"));

  it("reads the export map", () => {
    expect(flare.exports).toEqual([".", "./server"]);
    expect([subpathExported(flare, "flare-sdk/server"), subpathExported(flare, "flare-sdk/client"), subpathExported(tsSdk, "parcel-sdk/x")]).toEqual([true, false, undefined]);
  });

  it("a pattern key counts only when its target file exists (the Vercel README's models/vercelerror.js.js)", () => {
    const pattern = resolveTsSdk(join(E1_DIR, "sdk-pattern"));
    expect([subpathExported(pattern, "pattern-sdk/models/patternerror.js"), subpathExported(pattern, "pattern-sdk/models/patternerror.js.js")]).toEqual([true, false]);
    const code = `import { PatternError } from "pattern-sdk/models/patternerror.js.js";\nthrow new PatternError();`;
    const outcome = checkScriptExamples([{ id: "x", code, language: "typescript" }], [pattern]).get("x")!;
    expect(outcome.issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-sdk-import", "pattern-sdk/models/patternerror.js"]]);
  });

  it("an import of an undeclared subpath is a finding with the nearest export, not a skip", () => {
    const code = `import { handler } from "flare-sdk/servr";\nhandler();`;
    const outcome = checkScriptExamples([{ id: "x", code, language: "typescript" }], [flare]).get("x")!;
    expect([outcome.skipped, outcome.issues.map((issue) => [issue.kind, issue.found, issue.expected])]).toEqual([undefined, [["unknown-sdk-import", "flare-sdk/servr", "flare-sdk/server"]]]);
    expect(applyEdits(code, outcome.issues[0]!.edits!)).toContain(`from "flare-sdk/server"`);
  });
});

describe("the compile tier as a judge", () => {
  it("judges TypeScript blocks against a TypeScript SDK given by local root, evidence compiled", async () => {
    const model: DocsModel = expandModel({
      blocks: [
        { id: "ts-typo", lang: "ts", language: "ts", syntax: "code", code: `${TS_HEAD}await parcel.messages.sned({ to: "a", subject: "b" });`, lowered: [] },
        { id: "ts-clean", lang: "ts", language: "ts", syntax: "code", code: `${TS_HEAD}await parcel.messages.send({ to: "a", subject: "b" });`, lowered: [] },
        { id: "ts-app", lang: "ts", language: "ts", syntax: "code", kind: "app-code", hostClass: "localhost", code: `${TS_HEAD}parcel.messages.nope();`, lowered: [] },
        { id: "go-block", lang: "go", language: "go", syntax: "code", code: `client.Messages.Send()`, lowered: [] },
      ],
    });
    const observation = await sdkTsJudge.run({ model, sdks: [{ artifact: "sdk:parcel-sdk", language: "ts", root: join(docsCheckFixtures, "sdk-ts") }], ctx, set: {} });
    expect(observation.issues.map((issue) => [issue.blocks[0], issue.kind, issue.expected, issue.evidence.map((evidence) => evidence.class)])).toEqual([["ts-typo", "unknown-sdk-method", "send", ["compiled", "compiled"]]]);
    expect(observation.issues[0]!.edit).toMatchObject({ block: "ts-typo", text: "send" });
    expect(observation.judged).toEqual(["ts-typo", "ts-clean"]);
    expect(observation.notJudged).toEqual([{ block: "ts-app", reason: "not-api" }]);
  });
});

const pySdk = await pySdkIndexOf(join(import.meta.dirname, "fixtures", "docs-check", "sdk-py"));

// The v1 Python checker, moved to src/docs/judge/py-legacy (design PR 9 section 5: PR 4's method graph does not
// carry TypedDict keys or return types, so the two TypedDict assertions below cannot run on judge/sdk.ts). Its index
// is built from the Python frontend's facts (pySdkIndexOf); the v1 line parser is gone.
// Since fix-review it is wired into docs-check as judge/sdk-py.ts (tested at the end of this file).
// Assertions unchanged from test/docs-check-sdk.test.ts.
describe("Python SDK examples, checked against a static index of the package (py-legacy)", () => {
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

  it("checks dict keys against a TypedDict param, including functional TypedDict bases", async () => {
    const dir = mkdtempSync(join(tmpdir(), "py-mail-"));
    mkdirSync(join(dir, "mail"));
    writeFileSync(join(dir, "mail", "__init__.py"), `${[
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
    ].join("\n")}\n`);
    const index: PySdkIndex = await pySdkIndexOf(dir);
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
});


describe("the py-legacy checker as a docs-check judge (fix-review: it was tested but not wired)", () => {
  it("reports TypedDict response keys and dict keys, and leaves keyword arguments to the graph judge", async () => {
    const { sdkPyJudge } = await import("../src/docs/judge/sdk-py.js");
    const model: DocsModel = expandModel({
      blocks: [
        { id: "py-result", lang: "python", language: "python", syntax: "code", code: `from parcel import Parcel\nclient = Parcel()\nmessage = client.messages.get("m_1")\nprint(message["state"])`, lowered: [] },
        { id: "py-kwarg", lang: "python", language: "python", syntax: "code", code: `from parcel import Parcel\nclient = Parcel()\nclient.messages.send(to="a", subjet="b")`, lowered: [{ kind: "sdk", language: "python", package: "parcel", chain: ["messages", "send"], args: [], named: { to: { t: "lit", v: "a" }, subjet: { t: "lit", v: "b" } }, span: { start: 0, end: 1 } }] },
      ],
    });
    const observation = await sdkPyJudge.run({ model, sdks: [{ artifact: "sdk:parcel", language: "python", root: join(docsCheckFixtures, "sdk-py") }], ctx, set: {} });
    expect(observation.issues.map((issue) => [issue.blocks[0], issue.kind, issue.found, issue.expected])).toEqual([["py-result", "unknown-response-field", "state", "status"]]);
    expect(observation.judged).toEqual(["py-result", "py-kwarg"]);
  });
});

describe("one SDK mistake is one issue (Resend: automations.runs.cancel was reported by the graph and the compiler)", () => {
  const issue = (kind: string, found: string): Observation["issues"][number] => ({ kind, blocks: ["b1"], found, evidence: [], severity: "high" }) as Observation["issues"][number];
  const observation = (judge: "sdk" | "sdk-ts", issues: Observation["issues"]): Observation => ({ judge, judged: ["b1"], notJudged: [], issues, claims: [] });
  it("drops the graph's issue when the compiler names the same mistake on the block, and keeps a different one", () => {
    const out = compilerFirst([
      observation("sdk", [issue("unknown-sdk-method", "automations.runs.cancel"), issue("unknown-sdk-argument", "limit")]),
      observation("sdk-ts", [issue("unknown-sdk-method", "cancel")]),
    ]);
    expect(out[0]!.issues.map((item) => item.found)).toEqual(["limit"]);
    expect(out[1]!.issues.map((item) => item.found)).toEqual(["cancel"]);
  });
});

describe("response fields on the SDK's declared result type (Resend scheduled_at: the docs and the Node SDK agree, the spec lacks it)", () => {
  const head = `import { Parcel } from "parcel-sdk";\nconst parcel = new Parcel({ apiKey: "k" });\n`;
  const probe = (call: string, fields: string[]) => checkScriptExamples([{ id: "p", code: `${head}const result = await ${call};\n`, language: "typescript", probeFields: fields }], [tsSdk]).get("p")!.responseFields;
  it("says which fields the result type declares, and which it declares absent", () => {
    expect(probe(`parcel.messages.get("m_1")`, ["id", "created_at", "state"])).toEqual({ id: true, created_at: true, state: false });
  });
  it("reads a list sample's own data field on the result, not as a wrapper", () => {
    expect(probe(`parcel.messages.list()`, ["data", "data.id", "data.state", "has_more"])).toEqual({ data: true, "data.id": true, "data.state": false, has_more: true });
  });
  it("reads a chained call as the SDK method it chains on", () => {
    expect(probe(`parcel.messages.get("a").then((message) => message.to)`, ["id", "state"])).toEqual({ id: true, state: false });
  });
  it("probes nothing when the example makes two SDK calls", () => {
    expect(probe(`parcel.messages.get("a").then(() => parcel.messages.get("b"))`, ["id"])).toBeUndefined();
  });
});

describe("response fields through a { data, error } result wrapper", () => {
  const sdk = resolveTsSdk(join(docsCheckFixtures, "sdk-ts-wrapped"));
  const probe = (call: string, fields: string[]) => checkScriptExamples([{ id: "w", code: `import { Wrapped } from "wrapped-sdk";\nconst client = new Wrapped("k");\nconst { data, error } = await ${call};\n`, language: "typescript", probeFields: fields }], [sdk]).get("w")!.responseFields;
  it("reads a sample of the wrapped value on data", () => {
    expect(probe(`client.emails.get("e_1")`, ["id", "object", "scheduled_at", "tags"])).toEqual({ id: true, object: true, scheduled_at: true, tags: false });
  });
  it("reads a list sample with its own data field on the wrapped value, once for the whole sample", () => {
    expect(probe(`client.emails.list()`, ["data", "data.scheduled_at", "has_more", "object"])).toEqual({ data: true, "data.scheduled_at": true, has_more: true, object: true });
  });
});
