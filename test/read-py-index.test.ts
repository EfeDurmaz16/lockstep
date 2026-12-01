import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readPythonScript } from "../src/docs/judge/py-legacy/py-parse.js";
import { checkPythonSdkCalls, type PyClass, type PySdkIndex } from "../src/docs/judge/py-legacy/py-sdk.js";
import { listSourceFiles } from "../src/read/files.js";
import { lowerTree } from "../src/read/frontends/treesitter.js";
import { pySdkIndexFrom } from "../src/read/legacy/py-index.js";

// The docs-check Python index built from the Python frontend's facts (src/read/legacy/py-index.ts).
// Fixtures are excerpts of public SDKs; each file names its repository, sha and license.
const fixtures = join(import.meta.dirname, "fixtures", "read", "py-index");

async function indexOf(dir: string): Promise<PySdkIndex> {
  const root = join(dir);
  const lowered = await lowerTree("python", listSourceFiles(root, { languages: ["python"] }).files);
  expect(lowered.grammarMissing).toBeUndefined();
  return pySdkIndexFrom(lowered.facts, { root });
}

function cls(index: PySdkIndex, module: string, ...path: string[]): PyClass {
  let found = index.modules.get(module)?.classes.get(path[0]!);
  for (const name of path.slice(1)) found = found?.classes.get(name);
  if (!found) throw new Error(`no class ${path.join(".")} in ${module}`);
  return found;
}

describe("pySdkIndexFrom: modules, imports and aliases", () => {
  it("names a module per file from the package name and resolves relative and absolute imports", async () => {
    const index = await indexOf(join(fixtures, "resend", "resend"));
    expect(index.packageName).toBe("resend");
    expect([...index.modules.keys()].sort()).toEqual(["resend", "resend._base_response", "resend.emails", "resend.emails._email", "resend.emails._emails"]);
    const init = index.modules.get("resend")!;
    expect(init.file).toBe(join(fixtures, "resend", "resend", "__init__.py"));
    expect(Object.fromEntries(init.imports)).toEqual({
      os: { module: "os" },
      Emails: { module: "resend.emails._emails", name: "Emails" },
      Email: { module: "resend.emails._email", name: "Email" },
    });
    // A dotted name is an alias; a call (os.environ.get) is not.
    expect(Object.fromEntries(init.aliases)).toEqual({ Client: "Emails" });
    const emails = index.modules.get("resend.emails._emails")!;
    expect(emails.imports.get("request")).toEqual({ module: "resend", name: "request" });
    expect(emails.imports.get("NotRequired")).toEqual({ module: "typing_extensions", name: "NotRequired" });
  });

  it("reads `import a.b as c`, `from pkg import module`, an `as` re-export and module functions", async () => {
    const replicate = await indexOf(join(fixtures, "replicate", "replicate"));
    const client = replicate.modules.get("replicate.client")!;
    expect(client.imports.get("deployments_module")).toEqual({ module: "replicate.deployment" });
    expect(client.imports.get("httpx")).toEqual({ module: "httpx" });
    expect([...client.functions.keys()]).toEqual(["_build_httpx_client"]);
    expect(client.functions.get("_build_httpx_client")).toMatchObject({
      params: [
        { name: "client_type", kind: "positional", hasDefault: false },
        { name: "api_token", kind: "positional", hasDefault: true, annotation: "Optional[str]" },
      ],
      returns: "httpx.Client",
      decorators: [],
    });
    expect(replicate.modules.get("replicate")!.aliases.get("run")).toBe("default_client.run");
    const stripe = await indexOf(join(fixtures, "stripe", "stripe"));
    const init = stripe.modules.get("stripe")!;
    expect(init.imports.get("AppsService")).toEqual({ module: "stripe._apps_service", name: "AppsService" });
    expect(init.imports.get("_api_requestor")).toEqual({ module: "stripe._api_requestor" });
  });
});

describe("pySdkIndexFrom: classes", () => {
  it("TypedDict fields with NotRequired, functional TypedDicts (module and class level), and bases", async () => {
    const index = await indexOf(join(fixtures, "resend", "resend"));
    const from = cls(index, "resend.emails._email", "_FromParam");
    expect(from).toMatchObject({ bases: ["TypedDict"], total: true, module: "resend.emails._email" });
    expect(Object.fromEntries(from.fields)).toEqual({ from: { annotation: "str", required: true } });
    const sendFrom = cls(index, "resend.emails._emails", "_SendParamsFrom");
    expect(Object.fromEntries(sendFrom.fields)).toEqual({ from: { annotation: "NotRequired[str]", required: false } });
    const defaults = cls(index, "resend.emails._emails", "_SendParamsDefault");
    expect(defaults.bases).toEqual(["_SendParamsFrom"]);
    expect(Object.fromEntries(defaults.fields)).toEqual({
      to: { annotation: "Union[str, List[str]]", required: true },
      subject: { annotation: "NotRequired[str]", required: false },
    });
    expect(defaults).toMatchObject({ file: join(fixtures, "resend", "resend", "emails", "_emails.py"), line: 19 });
  });

  it("nested classes with their parent, class-level aliases, and classmethods with their return annotation", async () => {
    const index = await indexOf(join(fixtures, "resend", "resend"));
    const emails = cls(index, "resend.emails._emails", "Emails");
    expect([...emails.classes.keys()]).toEqual(["SendParams", "SendOptions", "SendResponse"]);
    const params = emails.classes.get("SendParams")!;
    expect(params.parent).toBe(emails);
    expect(params.bases).toEqual(["_SendParamsDefault"]);
    expect(params.fields.size).toBe(0);
    expect(Object.fromEntries(emails.aliases)).toEqual({ Mail: "Email" });
    expect(emails.methods.get("send")).toMatchObject({
      name: "send",
      decorators: ["classmethod"],
      returns: "SendResponse",
      line: 37,
      params: [
        { name: "cls", kind: "positional", hasDefault: false },
        { name: "params", kind: "positional", hasDefault: false, annotation: "SendParams" },
        { name: "options", kind: "positional", hasDefault: true, annotation: "Optional[SendOptions]" },
      ],
    });
    expect(emails.methods.get("get")!.returns).toBe("Email");
    expect(emails.dynamic).toBe(false);
  });

  it("total=False, Unpack kwargs, keyword-only params, *args, properties and attributes set through self", async () => {
    const index = await indexOf(join(fixtures, "replicate", "replicate"));
    const deployments = cls(index, "replicate.deployment", "Deployments");
    expect(deployments.bases).toEqual(["Namespace"]);
    const update = deployments.classes.get("UpdateDeploymentParams")!;
    expect(update.total).toBe(false);
    expect(Object.fromEntries(update.fields)).toEqual({ version: { annotation: "str", required: false }, hardware: { annotation: "str", required: false } });
    expect(deployments.classes.get("CreateDeploymentParams")!.total).toBe(true);
    expect(deployments.methods.get("update")!.params).toEqual([
      { name: "self", kind: "positional", hasDefault: false },
      { name: "deployment_owner", kind: "positional", hasDefault: false, annotation: "str" },
      { name: "deployment_name", kind: "positional", hasDefault: false, annotation: "str" },
      { name: "params", kind: "kwargs", hasDefault: false, annotation: "Unpack[UpdateDeploymentParams]" },
    ]);
    const client = cls(index, "replicate.client", "Client");
    expect(client.methods.get("__init__")!.params).toEqual([
      { name: "self", kind: "positional", hasDefault: false },
      { name: "api_token", kind: "positional", hasDefault: true, annotation: "Optional[str]" },
      { name: "base_url", kind: "keyword", hasDefault: true, annotation: "Optional[str]" },
      { name: "timeout", kind: "keyword", hasDefault: true, annotation: "Optional[httpx.Timeout]" },
      { name: "kwargs", kind: "kwargs", hasDefault: false },
    ]);
    expect(client.methods.get("run")!.params.map((param) => [param.name, param.kind])).toEqual([
      ["self", "positional"],
      ["ref", "positional"],
      ["input", "positional"],
      ["args", "varargs"],
      ["use_file_output", "keyword"],
    ]);
    expect(client.methods.get("deployments")).toMatchObject({ decorators: ["property"], returns: "Deployments" });
    // Attributes: a package class constructor, a library constructor, a parameter's type, and an untyped value.
    expect(Object.fromEntries(client.attrs)).toEqual({
      _api_token: "Optional[str]",
      poll_interval: "float",
      deployments_direct: "Deployments",
      http: "httpx.Client",
    });
    // A class-level annotation with a default is a field, not an attribute.
    expect(Object.fromEntries(client.fields)).toEqual({ __client: { annotation: "Optional[httpx.Client]", required: false } });
  });

  it("__getattr__ makes a class dynamic, and a staticmethod has no receiver", async () => {
    const index = await indexOf(join(fixtures, "stripe", "stripe"));
    const apps = cls(index, "stripe._apps_service", "AppsService");
    expect(apps.dynamic).toBe(true);
    expect(Object.fromEntries(apps.fields)).toEqual({ installs: { annotation: "InstallService", required: true } });
    const requestor = cls(index, "stripe._api_requestor", "_APIRequestor");
    expect(requestor.bases).toEqual(["object"]);
    expect(requestor.methods.get("_global_with_options")).toMatchObject({
      decorators: ["staticmethod"],
      returns: "_APIRequestor",
      params: [{ name: "params", kind: "kwargs", hasDefault: false, annotation: "Unpack[\"RequestOptions\"]" }],
    });
    expect(requestor.methods.get("_detect_ai_agent")!.params).toEqual([{ name: "environ", kind: "positional", hasDefault: false, annotation: "Mapping[str, str]" }]);
  });
});

describe("pySdkIndexFrom: stubs", () => {
  it("reads x.pyi in place of x.py when both are lowered", async () => {
    const root = join(fixtures, "stub", "stubbed");
    const files = ["__init__.py", "client.py", "client.pyi"].map((rel) => ({ path: join(root, rel), rel, language: "python" as const, bytes: 0, built: false, generatedHeader: false }));
    const lowered = await lowerTree("python", files);
    const index = pySdkIndexFrom(lowered.facts, { root });
    expect(index.modules.get("stubbed.client")!.file).toBe(join(root, "client.pyi"));
    expect(cls(index, "stubbed.client", "Client").methods.get("send")).toMatchObject({
      returns: "dict",
      params: [
        { name: "self", kind: "positional" },
        { name: "to", kind: "keyword", hasDefault: false, annotation: "str" },
        { name: "priority", kind: "keyword", hasDefault: true, annotation: 'Literal["low", "high"]' },
      ],
    });
  });
});

describe("pySdkIndexFrom: docs-check reads the same results through it", () => {
  // The scripts and expectations of test/docs-check-sdk.test.ts, on an index built from facts.
  const sdk = join(import.meta.dirname, "fixtures", "docs-check", "sdk-py", "parcel");

  it("follows the client, finds unknown and missing arguments, Literal values and result fields", async () => {
    const index = await indexOf(sdk);
    const py = (code: string) => checkPythonSdkCalls(readPythonScript(code), [index]);
    expect(py(`from parcel import Parcel\nclient = Parcel(api_key="k")\nclient.messages.send(to="a", subject="b")`)).toMatchObject({ sdkCalls: 2, issues: [] });
    expect(py(`from parcel import Parcel\nclient = Parcel()\nclient.messages.sendd(to="a", subject="b")`).issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-sdk-method", "send"]]);
    expect(py(`from parcel import Parcle`).issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-sdk-method", "Parcel"]]);
    expect(py(`from parcel import Parcel\nclient = Parcel()\nclient.messages.send(to="a", subjet="b")`).issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-sdk-argument", "subject"]]);
    expect(py(`from parcel import Parcel\nclient = Parcel()\nclient.messages.send(to="a")`).issues.map((issue) => [issue.kind, issue.expected])).toEqual([["missing-sdk-argument", "subject"]]);
    expect(py(`from parcel import Parcel\nclient = Parcel()\nclient.messages.send(to="a", subject="b", priority="urgent")`).issues.map((issue) => issue.kind)).toEqual(["invalid-sdk-value"]);
    const read = py(`from parcel import Parcel\nclient = Parcel()\nmessage = client.messages.get("m_1")\nprint(message["state"])`);
    expect(read.issues.map((issue) => [issue.kind, issue.found, issue.expected])).toEqual([["unknown-response-field", "state", "status"]]);
  });

  it("checks TypedDict keys through a functional TypedDict base and a classmethod", async () => {
    const index = await indexOf(join(fixtures, "resend", "resend"));
    const py = (code: string) => checkPythonSdkCalls(readPythonScript(code), [index]);
    const typo = py(`import resend\nparams = {"from": "a@b.c", "to": "x@y.z", "subjct": "hi"}\nresend.Emails.send(params)`);
    expect(typo.issues.map((issue) => [issue.kind, issue.found, issue.expected])).toEqual([["unknown-sdk-argument", "subjct", "subject"]]);
    expect(py(`import resend\nresend.Emails.send({"subject": "hi"})`).issues.map((issue) => [issue.kind, issue.expected])).toEqual([["missing-sdk-argument", "to"]]);
    const sent = py(`import resend\nr = resend.Emails.send({"to": "x@y.z"})\nprint(r["idd"])`);
    expect(sent.issues.map((issue) => [issue.kind, issue.found, issue.expected])).toEqual([["unknown-response-field", "idd", "id"]]);
  });
});

