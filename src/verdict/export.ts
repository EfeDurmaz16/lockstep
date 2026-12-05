/**
 * A finding as a test the owner of the subject can keep (DESIGN 3.9, 4.11, cut C9).
 *
 * For a Lockstep kit, generated or committed, the test is in the subject's own language and drives
 * the SDK through the transport it lets a caller replace. Read in the generated Harbor kit:
 *
 *   TypeScript  ClientOptions.fetch            sdk/core/options.ts
 *   Python      http_client (an httpx.Client)  src/<module>/_client.py
 *   Go          WithHTTPClient(HTTPDoer)       go/client.go
 *
 * The test feeds the SDK the answer the case scripts, and asserts the request the spec describes
 * for the case's input and the value that comes back. It asserts what the case expects, not the
 * text of one finding, so it fails for as long as the SDK is wrong on that call and passes once it
 * is right. No server and no network: the transport is a function in the test.
 *
 * For every other subject (the CLI, the MCP server, a published package, docs) there is no
 * transport to replace that this file knows of. `curl` is what any of them can be compared with:
 * the request the spec describes, with the recorded expectation and what was observed as comments.
 *
 * Undefined: the subject has no injectable transport for the kind asked, the finding has no case,
 * or the call cannot be written from the kit's manifest (a paged or streamed call, a Go call that
 * takes query values).
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { CaseInput, ExpectedRequest, WireCase } from "../cases/types.js";
import type { Finding } from "../findings/types.js";
import { shellQuote } from "../judge/blame.js";
import { isRecord } from "../source/json.js";
import type { SubjectSpec } from "../subjects/types.js";
import type { Contract } from "../contract/types.js";
import { kitBindings } from "../subjects/bindings.js";
import { isArgShapeError, paramsObject } from "../wirekit/params.js";
import { bindingsFor, readSurfaceManifest, type SurfaceManifestV2 } from "../surface/manifest.js";
import type { EvidenceRecord } from "../targets/types.js";
import { bodyText } from "../wirekit/exchange.js";
import type { OpBinding } from "../wirekit/protocol.js";
import type { Respond } from "../wirekit/script.js";
import type { ExportedTest, ExportKind, Verdict } from "./types.js";

/** The host the SDK under test is pointed at. Nothing is sent: the transport is replaced. */
const ORIGIN = "http://lockstep.invalid";
const TOKEN = "lockstep-check";
/** Where exported tests go under a run directory: outside anything `generate` writes. */
export const EXPORTS_DIR = "exports";
/** Python packages a kit needs when its pyproject.toml cannot be read. */
const PYTHON_FALLBACK = ["httpx", "pydantic", "typing-extensions"];

export interface ExportOptions {
  /** Added to DESIGN 3.9. The directory the file will be written to; imports of the kit are written relative to it. Default: `lockstep-exports` beside the subject's root. */
  dir?: string;
  /** Added to DESIGN 3.9. The contract of the run, so the method of an operation is found the way the kit subject found it. */
  contract?: Contract;
}

/* --------------------------------------------------------------- what a case says */

interface Answer {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** The answers the case scripts for its one request, in order. Undefined when the script serves more than one kind of request. */
function answersOf(wireCase: WireCase): Answer[] | undefined {
  if (wireCase.respond.steps.length !== 1) return undefined;
  const out: Answer[] = [];
  for (const respond of wireCase.respond.steps[0]!.respond) {
    const body = respond.body;
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(respond.headers ?? {})) headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
    let text = "";
    if (body && "json" in body) {
      text = JSON.stringify(body.json);
      headers["content-type"] ??= "application/json";
    } else if (body && "text" in body) text = body.text;
    else if (body && !("empty" in body)) return undefined;
    out.push({ status: respond.status, headers, body: text });
  }
  return out.length > 0 ? out : undefined;
}

function successJson(wireCase: WireCase): unknown {
  const respond: Respond | undefined = wireCase.respond.steps[0]?.respond.find((one) => one.status >= 200 && one.status < 300);
  return respond?.body && "json" in respond.body ? respond.body.json : undefined;
}

/** The server base path in front of the operation's own path: what the SDK's base URL must end in. */
function basePathOf(wireCase: WireCase): string {
  const template = wireCase.operationKey.slice(wireCase.operationKey.indexOf(" ") + 1).split("/").filter(Boolean).length;
  const parts = wireCase.expect.request.path.split("/").filter(Boolean);
  const extra = parts.slice(0, Math.max(0, parts.length - template));
  return extra.length > 0 ? `/${extra.join("/")}` : "";
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
}

function nameOf(finding: Finding, subject: SubjectSpec, wireCase: WireCase | undefined): string {
  return slug(`${finding.code.replace(/^LS-/, "")} ${wireCase?.id ?? finding.operationKey ?? "call"} ${subject.id}`);
}

function header(finding: Finding, wireCase: WireCase | undefined, subject: SubjectSpec, mark: string, test = true): string[] {
  return [
    `${mark} Exported by lockstep check. Finding ${finding.code} (${finding.fingerprint}) on ${finding.operationKey ?? "the call"}, subject ${subject.id}.`,
    `${mark} ${finding.claim.replace(/\s+/g, " ")}`,
    ...(wireCase ? [`${mark} Case ${wireCase.id}. Replay: ${finding.repro?.command ?? `lockstep replay ${wireCase.id}`}`] : []),
    ...(test ? [`${mark} The SDK is called through its own injectable transport; no server runs and nothing is sent.`, `${mark} It fails while the SDK is wrong on this call and passes once it is right.`] : []),
  ];
}

/* ------------------------------------------------------------ literals */

const js = (value: unknown): string => JSON.stringify(value, null, 2);

function py(value: unknown, indent = 0): string {
  const pad = "    ".repeat(indent + 1);
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
  if (typeof value === "string") return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  if (Array.isArray(value)) return value.length === 0 ? "[]" : `[\n${value.map((item) => `${pad}${py(item, indent + 1)},`).join("\n")}\n${"    ".repeat(indent)}]`;
  if (isRecord(value)) {
    const entries = Object.entries(value);
    return entries.length === 0 ? "{}" : `{\n${entries.map(([key, item]) => `${pad}${py(key)}: ${py(item, indent + 1)},`).join("\n")}\n${"    ".repeat(indent)}}`;
  }
  return "None";
}

/** A Go raw string literal, or an interpreted one when the text holds a backquote. */
function goString(text: string): string {
  return text.includes("`") ? JSON.stringify(text) : `\`${text}\``;
}

const shell = shellQuote;

function has(group: Record<string, unknown> | undefined): boolean {
  return group !== undefined && Object.values(group).some((value) => value !== undefined);
}

/* ------------------------------------------------------------ the kit */

interface Kit {
  manifest: SurfaceManifestV2;
  root: string;
  /** The contract the run judged against, when the caller has it: a kit built for another revision of the spec is then read as the run read it. */
  contract?: Contract;
}

function kitOf(subject: SubjectSpec, contract?: Contract): Kit | undefined {
  if (subject.source !== "generated" && subject.source !== "committed") return undefined;
  try {
    return { manifest: readSurfaceManifest(subject.root).manifest, root: subject.root, ...(contract ? { contract } : {}) };
  } catch {
    return undefined;
  }
}

function bindingOf<K extends OpBinding["kind"]>(kit: Kit, target: "ts" | "python" | "go", kind: K, operationKey: string): Extract<OpBinding, { kind: K }> | undefined {
  const binding = (kit.contract ? kitBindings(kit.manifest, target, kit.contract) : bindingsFor(kit.manifest, target))[operationKey];
  return binding && binding.kind === kind ? (binding as Extract<OpBinding, { kind: K }>) : undefined;
}

/** The path with symlinks followed as far as it exists (a temp dir on macOS is reached through one). */
function real(path: string): string {
  let at = resolve(path);
  const rest: string[] = [];
  while (!existsSync(at) && dirname(at) !== at) {
    rest.unshift(basename(at));
    at = dirname(at);
  }
  try {
    return join(realpathSync(at), ...rest);
  } catch {
    return resolve(path);
  }
}

function importPath(from: string, to: string): string {
  const path = relative(real(from), real(to)).split("\\").join("/");
  return path.startsWith(".") ? path : `./${path}`;
}

/* ------------------------------------------------------------ vitest */

const member = (name: string): string => (/^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

function vitestOf(finding: Finding, wireCase: WireCase, subject: SubjectSpec, kit: Kit, dir: string): ExportedTest | undefined {
  const pkg = kit.manifest.packages.ts;
  const binding = bindingOf(kit, "ts", "ts", wireCase.operationKey);
  const answers = answersOf(wireCase);
  if (!pkg || !binding || !answers) return undefined;
  const input = wireCase.input;
  // A native method's params slot is one object of query, header, cookie and body fields under their SDK names,
  // built by the one params rule the kernel host runs (src/wirekit/params.ts). A body the fields cannot say ({} or
  // null) and a call the rule refuses are not exported.
  const fieldsBody = binding.args.some((slot) => slot.slot === "params" && slot.body?.mode === "fields");
  if (fieldsBody && (input.body === null || (isRecord(input.body) && Object.keys(input.body).length === 0))) return undefined;
  let refused = false;
  const args = binding.args.map((slot) => {
    if (slot.slot === "params") {
      let params: Record<string, unknown> = {};
      try {
        params = paramsObject(slot, { query: input.query, headers: input.headers, cookies: input.cookies, body: input.body });
      } catch (error) {
        if (!isArgShapeError(error)) throw error;
        refused = true;
      }
      return { text: js(params), optional: !has(params) };
    }
    const value = slot.slot === "path" ? input.path[slot.name] : slot.slot === "body" ? input.body : slot.slot === "query" ? input.query : slot.slot === "headers" ? input.headers : input.cookies;
    return { text: value === undefined ? "undefined" : js(value), optional: value === undefined || (slot.slot !== "path" && slot.slot !== "body" && !has(value as Record<string, unknown>)) };
  });
  if (refused) return undefined;
  // Trailing arguments the case gives no value for are left out, as a caller would.
  while (args.length > 0 && args.at(-1)!.optional) args.pop();
  const expect = wireCase.expect.request;
  const value = successJson(wireCase);
  const file = join(dir, `${nameOf(finding, subject, wireCase)}.test.ts`);
  const lines = [
    ...header(finding, wireCase, subject, "//"),
    `import { expect, test } from "vitest";`,
    `import { ${pkg.clientExport} } from ${JSON.stringify(importPath(dir, join(kit.root, pkg.entry)))};`,
    "",
    `const answers: Array<{ status: number; headers: Record<string, string>; body: string }> = ${js(answers)};`,
    `const expected = ${js({ method: expect.method.toUpperCase(), path: expect.path, query: sortedPairs(expect.query), headers: expect.headers, ...(expect.body?.json !== undefined ? { json: expect.body.json } : {}), ...(expect.body?.form ? { form: sortedPairs(expect.body.form) } : {}), maxAttempts: expect.maxAttempts })};`,
    "",
    `test(${JSON.stringify(`${wireCase.operationKey}: the request the spec describes, and the value the answer holds`)}, async () => {`,
    `  const seen: Array<{ method: string; path: string; query: Array<[string, string]>; headers: Headers; body: string }> = [];`,
    `  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {`,
    `    const request = input instanceof Request ? input : new Request(input, init);`,
    `    const url = new URL(request.url);`,
    `    seen.push({ method: request.method, path: url.pathname, query: [...url.searchParams.entries()].sort(), headers: request.headers, body: await request.text() });`,
    `    const answer = answers[Math.min(seen.length - 1, answers.length - 1)]!;`,
    `    return new Response(answer.status === 204 || answer.body === "" ? null : answer.body, { status: answer.status, headers: answer.headers });`,
    `  };`,
    `  const client = new ${pkg.clientExport}({ baseUrl: ${JSON.stringify(`${ORIGIN}${basePathOf(wireCase)}`)}, apiKey: ${JSON.stringify(TOKEN)}, maxRetries: 0, fetch } as ConstructorParameters<typeof ${pkg.clientExport}>[0]);`,
    `  let value: unknown;`,
    `  let thrown: unknown;`,
    `  try {`,
    `    value = await client${binding.path.map(member).join("")}(${args.map((arg) => arg.text).join(", ")});`,
    `  } catch (error) {`,
    `    thrown = error;`,
    `  }`,
    "",
    `  // The request, as the spec describes it for this input.`,
    `  expect(seen.length, "requests sent").toBeGreaterThan(0);`,
    `  expect(seen.length, "requests sent").toBeLessThanOrEqual(expected.maxAttempts);`,
    `  const sent = seen[0]!;`,
    `  expect(sent.method).toBe(expected.method);`,
    `  expect(sent.path).toBe(expected.path);`,
    `  expect(sent.query).toEqual(expected.query);`,
    `  for (const [name, pattern] of Object.entries(expected.headers)) expect(sent.headers.get(name) ?? "", \`header \${name}\`).toMatch(new RegExp(pattern));`,
    ...(expect.body?.json !== undefined ? [`  expect(JSON.parse(sent.body)).toEqual((expected as { json: unknown }).json);`] : []),
    ...(expect.body?.form ? [`  expect([...new URLSearchParams(sent.body).entries()].sort()).toEqual((expected as { form: unknown }).form);`] : []),
    ...(!expect.body ? [`  expect(sent.body).toBe("");`] : []),
    "",
    `  // The value: what the answer held.`,
    `  expect(thrown, "the call threw on a success answer").toBeUndefined();`,
    ...(value !== undefined && wireCase.expect.decoded.kind === "wire-projection" ? [`  expect(value).toEqual(JSON.parse(answers[0]!.body));`] : []),
    ...(wireCase.expect.decoded.kind === "exact" ? [`  expect(value).toEqual(${js(wireCase.expect.decoded.value)});`] : []),
    ...(wireCase.expect.decoded.kind === "subset" ? [`  expect(value).toMatchObject(${js(wireCase.expect.decoded.value)});`] : []),
    `});`,
    "",
  ];
  // Run from the folder, by name: vitest matches the file against its root with symlinks followed, so an
  // absolute path through a symlink (a temp dir on macOS) would find no test.
  return { kind: "vitest", path: file, text: lines.join("\n"), runWith: `cd ${shell(dir)} && npx vitest run ${shell(basename(file))} --root .` };
}

function sortedPairs(pairs: ReadonlyArray<readonly [string, string]>): Array<[string, string]> {
  return pairs.map(([name, value]): [string, string] => [decodeForm(name), decodeForm(value)]).sort(([a, x], [b, y]) => (a === b ? x.localeCompare(y) : a.localeCompare(b)));
}

function decodeForm(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

/* ------------------------------------------------------------ pytest */

function pythonDeps(root: string): string[] {
  try {
    const text = readFileSync(join(root, "pyproject.toml"), "utf8");
    const block = /\ndependencies\s*=\s*\[([^\]]*)\]/.exec(text)?.[1];
    const found = block ? [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]!) : [];
    return found.length > 0 ? found : PYTHON_FALLBACK;
  } catch {
    return PYTHON_FALLBACK;
  }
}

function pythonKwargs(binding: Extract<OpBinding, { kind: "python" }>, input: CaseInput): string[] | undefined {
  const out: string[] = [];
  const group = (fields: ReadonlyArray<{ wire: string; name: string }>, values: Record<string, unknown> | undefined, lower = false): boolean => {
    for (const [key, value] of Object.entries(values ?? {})) {
      if (value === undefined) continue;
      const field = fields.find((one) => (lower ? one.wire.toLowerCase() === key.toLowerCase() : one.wire === key));
      if (!field) return false;
      out.push(`${field.name}=${py(value, 2)}`);
    }
    return true;
  };
  if (!group(binding.kwargs.path, input.path) || !group(binding.kwargs.query, input.query) || !group(binding.kwargs.headers, input.headers, true) || !group(binding.kwargs.cookies, input.cookies)) return undefined;
  if (input.body !== undefined) {
    const plan = binding.kwargs.body;
    if (!plan) return undefined;
    if (plan.mode === "value") out.push(`${plan.name}=${py(input.body, 2)}`);
    else if (!isRecord(input.body) || !group(plan.fields, input.body)) return undefined;
  }
  return out;
}

function pytestOf(finding: Finding, wireCase: WireCase, subject: SubjectSpec, kit: Kit, dir: string): ExportedTest | undefined {
  const pkg = kit.manifest.packages.python;
  const binding = bindingOf(kit, "python", "python", wireCase.operationKey);
  const answers = answersOf(wireCase);
  const isAsync = subject.id === "python-async";
  if (!pkg || !binding || !answers || (isAsync && !pkg.asyncClientClass)) return undefined;
  const kwargs = pythonKwargs(binding, wireCase.input);
  if (!kwargs) return undefined;
  const expect = wireCase.expect.request;
  const value = successJson(wireCase);
  const client = isAsync ? pkg.asyncClientClass! : pkg.clientClass;
  const path = (isAsync ? (binding.asyncPath ?? binding.path) : binding.path).join(".");
  const file = join(dir, `test_${nameOf(finding, subject, wireCase)}.py`);
  const call = `client.${path}(${kwargs.length ? `\n            ${kwargs.join(",\n            ")},\n        ` : ""})`;
  const lines = [
    ...header(finding, wireCase, subject, "#"),
    "import asyncio",
    "import json",
    "import pathlib",
    "import re",
    "import sys",
    "from urllib.parse import parse_qsl",
    "",
    "import httpx",
    "",
    `sys.path.insert(0, str((pathlib.Path(__file__).resolve().parent / ${py(importPath(dir, join(kit.root, pkg.importRoot)))}).resolve()))`,
    `from ${pkg.module} import ${client}  # noqa: E402`,
    "",
    `ANSWERS = ${py(answers)}`,
    `EXPECTED = ${py({ method: expect.method.toUpperCase(), path: expect.path, query: sortedPairs(expect.query), headers: expect.headers, ...(expect.body?.json !== undefined ? { json: expect.body.json } : {}), ...(expect.body?.form ? { form: sortedPairs(expect.body.form) } : {}), max_attempts: expect.maxAttempts })}`,
    ...(value !== undefined ? [`ANSWERED = json.loads(ANSWERS[0]["body"])`] : []),
    "",
    "",
    "def _field(value, key):",
    `    """The field of a returned value that carries the wire key: a dict key, or a model attribute."""`,
    "    if isinstance(value, dict):",
    "        return value.get(key, _MISSING)",
    `    snake = re.sub(r"(?<=[a-z0-9])([A-Z])", r"_\\1", key).replace("-", "_").lower()`,
    `    for name in (key, snake, snake + "_"):`,
    "        if hasattr(value, name):",
    "            return getattr(value, name)",
    "    return _MISSING",
    "",
    "",
    "_MISSING = object()",
    "",
    "",
    `def test_${slug(wireCase.operationKey)}():`,
    "    seen = []",
    "",
    "    def handler(request: httpx.Request) -> httpx.Response:",
    "        seen.append(request)",
    "        answer = ANSWERS[min(len(seen) - 1, len(ANSWERS) - 1)]",
    `        return httpx.Response(answer["status"], headers=answer["headers"], content=answer["body"].encode("utf-8"))`,
    "",
    "    thrown = None",
    "    value = None",
    ...(isAsync
      ? [
          "",
          "    async def run():",
          `        client = ${client}(base_url=${py(`${ORIGIN}${basePathOf(wireCase)}`)}, api_key=${py(TOKEN)}, max_retries=0, http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))`,
          `        return await ${call}`,
          "",
          "    try:",
          "        value = asyncio.run(run())",
        ]
      : [
          `    client = ${client}(base_url=${py(`${ORIGIN}${basePathOf(wireCase)}`)}, api_key=${py(TOKEN)}, max_retries=0, http_client=httpx.Client(transport=httpx.MockTransport(handler)))`,
          "    try:",
          `        value = ${call}`,
        ]),
    "    except Exception as error:  # noqa: BLE001",
    "        thrown = error",
    "",
    "    # The request, as the spec describes it for this input.",
    `    assert 0 < len(seen) <= EXPECTED["max_attempts"], f"{len(seen)} requests sent"`,
    "    sent = seen[0]",
    `    assert sent.method == EXPECTED["method"]`,
    `    assert sent.url.raw_path.decode("ascii").split("?")[0] == EXPECTED["path"]`,
    `    assert sorted(parse_qsl(sent.url.query.decode("ascii"), keep_blank_values=True)) == [tuple(pair) for pair in EXPECTED["query"]]`,
    `    for name, pattern in EXPECTED["headers"].items():`,
    `        assert re.search(pattern, sent.headers.get(name, "")), f"header {name}: {sent.headers.get(name)!r}"`,
    ...(expect.body?.json !== undefined ? [`    assert json.loads(sent.content) == EXPECTED["json"]`] : []),
    ...(expect.body?.form ? [`    assert sorted(parse_qsl(sent.content.decode("utf-8"), keep_blank_values=True)) == [tuple(pair) for pair in EXPECTED["form"]]`] : []),
    ...(!expect.body ? [`    assert sent.content == b""`] : []),
    "",
    "    # The value: what the answer held.",
    `    assert thrown is None, f"the call threw on a success answer: {thrown!r}"`,
    ...(value !== undefined
      ? [
          "    if isinstance(ANSWERED, list):",
          "        assert len(value) == len(ANSWERED)",
          "    elif isinstance(ANSWERED, dict):",
          "        for key, wanted in ANSWERED.items():",
          "            if isinstance(wanted, (str, int, bool)) and not isinstance(wanted, float):",
          "                got = _field(value, key)",
          `                assert got is not _MISSING, f"the returned value has no field for {key}"`,
          `                assert got == wanted or str(got) == str(wanted), f"{key}: answered {wanted!r}, returned {got!r}"`,
        ]
      : []),
    "",
  ];
  const deps = pythonDeps(kit.root).map((dep) => `--with ${shell(dep)}`).join(" ");
  return { kind: "pytest", path: file, text: lines.join("\n"), runWith: `uv run --no-project --with pytest ${deps} pytest -q ${shell(file)}` };
}

/* ------------------------------------------------------------ go test */

/** The go.mod a Go test outside the kit's module needs: the module is taken from the kit on disk. */
export function goModFor(subject: SubjectSpec, dir: string): string | undefined {
  const kit = kitOf(subject);
  const pkg = kit?.manifest.packages.go;
  if (!kit || !pkg) return undefined;
  let version = "1.24";
  try {
    version = /^go\s+(\S+)/m.exec(readFileSync(join(kit.root, pkg.dir, "go.mod"), "utf8"))?.[1] ?? version;
  } catch {
    // the kit's go.mod could not be read: the default stands
  }
  return [`module lockstep.export`, "", `go ${version}`, "", `require ${pkg.module} v0.0.0`, "", `replace ${pkg.module} => ${importPath(dir, join(kit.root, pkg.dir))}`, ""].join("\n");
}

function goLiteral(value: unknown, scalar: "string" | "int64" | "float64" | "bool"): string | undefined {
  if (scalar === "string") return typeof value === "string" ? JSON.stringify(value) : typeof value === "number" ? JSON.stringify(String(value)) : undefined;
  if (scalar === "bool") return typeof value === "boolean" ? String(value) : undefined;
  return typeof value === "number" ? String(value) : undefined;
}

function goTestOf(finding: Finding, wireCase: WireCase, subject: SubjectSpec, kit: Kit, dir: string): ExportedTest | undefined {
  const pkg = kit.manifest.packages.go;
  const binding = bindingOf(kit, "go", "go", wireCase.operationKey);
  const answers = answersOf(wireCase);
  if (!pkg || !binding || !answers) return undefined;
  const input = wireCase.input;
  // The params struct of a Go method is filled by field, which this file cannot write from the manifest.
  if (has(input.query) || has(input.headers) || has(input.cookies)) return undefined;
  if (input.body !== undefined && (!binding.body || binding.body.encoding !== "json")) return undefined;
  const args: string[] = ["context.Background()"];
  for (const arg of binding.pathArgs) {
    const literal = goLiteral(input.path[arg.wire], arg.scalar);
    if (literal === undefined) return undefined;
    args.push(arg.scalar === "int64" ? `int64(${literal})` : literal);
  }
  const setup: string[] = [];
  if (binding.body) {
    setup.push(`\tvar body ${pkg.pkg}.${binding.body.type}`);
    if (input.body !== undefined) setup.push(`\tif err := json.Unmarshal([]byte(${goString(JSON.stringify(input.body))}), &body); err != nil {`, `\t\tt.Fatalf("the case body does not fit ${binding.body.type}: %v", err)`, `\t}`);
    args.push(binding.body.optional ? "&body" : "body");
  }
  if (binding.params) args.push(binding.params.byValue ? `${pkg.pkg}.${binding.params.type}{}` : "nil");
  const expect = wireCase.expect.request;
  const value = successJson(wireCase);
  const folder = join(dir, `go_${nameOf(finding, subject, wireCase)}`);
  const file = join(folder, "export_test.go");
  const lines = [
    ...header(finding, wireCase, subject, "//"),
    "package export",
    "",
    "import (",
    `\t"bytes"`,
    `\t"context"`,
    `\t"encoding/json"`,
    `\t"io"`,
    `\t"net/http"`,
    `\t"reflect"`,
    `\t"testing"`,
    "",
    `\t${pkg.pkg} ${JSON.stringify(pkg.module)}`,
    ")",
    "",
    "type answer struct {",
    "\tStatus  int               `json:\"status\"`",
    "\tHeaders map[string]string `json:\"headers\"`",
    "\tBody    string            `json:\"body\"`",
    "}",
    "",
    "type seen struct {",
    "\tmethod, path, query, body string",
    "}",
    "",
    "type transport struct {",
    "\tanswers []answer",
    "\tseen    []seen",
    "}",
    "",
    "func (t *transport) Do(req *http.Request) (*http.Response, error) {",
    "\tvar body []byte",
    "\tif req.Body != nil {",
    "\t\tbody, _ = io.ReadAll(req.Body)",
    "\t}",
    "\tt.seen = append(t.seen, seen{req.Method, req.URL.EscapedPath(), req.URL.RawQuery, string(body)})",
    "\tat := len(t.seen) - 1",
    "\tif at >= len(t.answers) {",
    "\t\tat = len(t.answers) - 1",
    "\t}",
    "\tone := t.answers[at]",
    "\theader := http.Header{}",
    "\tfor name, value := range one.Headers {",
    "\t\theader.Set(name, value)",
    "\t}",
    "\treturn &http.Response{StatusCode: one.Status, Header: header, Body: io.NopCloser(bytes.NewReader([]byte(one.Body))), Request: req}, nil",
    "}",
    "",
    "func TestExportedFinding(t *testing.T) {",
    "\tvar answers []answer",
    `\tif err := json.Unmarshal([]byte(${goString(JSON.stringify(answers))}), &answers); err != nil {`,
    "\t\tt.Fatal(err)",
    "\t}",
    "\tdoer := &transport{answers: answers}",
    `\tclient := ${pkg.pkg}.${pkg.constructor}(${pkg.pkg}.WithBaseURL(${JSON.stringify(`${ORIGIN}${basePathOf(wireCase)}`)}), ${pkg.pkg}.WithAPIKey(${JSON.stringify(TOKEN)}), ${pkg.pkg}.WithMaxRetries(0), ${pkg.pkg}.WithHTTPClient(doer))`,
    ...setup,
    `\tvalue, err := client.${binding.service}.${binding.method}(${args.join(", ")})`,
    "",
    "\t// The request, as the spec describes it for this input.",
    `\tif len(doer.seen) == 0 || len(doer.seen) > ${expect.maxAttempts} {`,
    `\t\tt.Fatalf("%d requests sent, at most ${expect.maxAttempts} expected", len(doer.seen))`,
    "\t}",
    "\tsent := doer.seen[0]",
    `\tif sent.method != ${JSON.stringify(expect.method.toUpperCase())} {`,
    `\t\tt.Errorf("method %s, expected ${expect.method.toUpperCase()}", sent.method)`,
    "\t}",
    `\tif sent.path != ${JSON.stringify(expect.path)} {`,
    `\t\tt.Errorf("path %s, expected %s", sent.path, ${JSON.stringify(expect.path)})`,
    "\t}",
    `\tif sent.query != "" {`,
    `\t\tt.Errorf("query %q, expected none", sent.query)`,
    "\t}",
    ...(expect.body?.json !== undefined
      ? [
          "\tvar sentBody, wantBody any",
          "\tif err := json.Unmarshal([]byte(sent.body), &sentBody); err != nil {",
          `\t\tt.Fatalf("the request body is not JSON: %v", err)`,
          "\t}",
          `\t_ = json.Unmarshal([]byte(${goString(JSON.stringify(expect.body.json))}), &wantBody)`,
          "\tif !reflect.DeepEqual(sentBody, wantBody) {",
          `\t\tt.Errorf("body %s, expected %s", sent.body, ${goString(JSON.stringify(expect.body.json))})`,
          "\t}",
        ]
      : [`\tif sent.body != "" {`, `\t\tt.Errorf("body %q, expected none", sent.body)`, "\t}", "\t_ = reflect.DeepEqual"]),
    "",
    "\t// The value: what the answer held.",
    "\tif err != nil {",
    `\t\tt.Fatalf("the call failed on a success answer: %v", err)`,
    "\t}",
    ...(isRecord(value)
      ? [
          "\traw, _ := json.Marshal(value)",
          "\tvar got, want map[string]any",
          "\t_ = json.Unmarshal(raw, &got)",
          "\t_ = json.Unmarshal([]byte(answers[0].Body), &want)",
          "\tfor key, wanted := range want {",
          "\t\tswitch wanted.(type) {",
          "\t\tcase string, float64, bool:",
          "\t\t\thave, ok := got[key]",
          "\t\t\tzero := wanted == \"\" || wanted == float64(0) || wanted == false",
          "\t\t\tif (!ok && !zero) || (ok && !reflect.DeepEqual(have, wanted)) {",
          `\t\t\t\tt.Errorf("%s: answered %v, returned %v", key, wanted, have)`,
          "\t\t\t}",
          "\t\t}",
          "\t}",
        ]
      : ["\t_ = value"]),
    "}",
    "",
  ];
  return { kind: "go-test", path: file, text: lines.join("\n"), runWith: `cd ${shell(folder)} && go test ./...` };
}

/* ------------------------------------------------------------ curl */

function curlOf(finding: Finding, record: EvidenceRecord, wireCase: WireCase | undefined, subject: SubjectSpec, dir: string): ExportedTest {
  const expect: ExpectedRequest | undefined = wireCase?.expect.request;
  const observed = record.exchange.request;
  const lines = ["#!/bin/sh", ...header(finding, wireCase, subject, "#", false), "# Set LOCKSTEP_BASE_ORIGIN to the API's origin (https://api.example.com) and LOCKSTEP_TOKEN to a credential.", "#"];
  if (expect) {
    lines.push("# Expected, from the spec and the case's input:");
    lines.push(`#   ${expect.method.toUpperCase()} ${expect.path}${expect.query.length ? `?${expect.query.map(([name, value]) => `${name}=${value}`).join("&")}` : ""}`);
    for (const [name, pattern] of Object.entries(expect.headers)) lines.push(`#   header ${name} matches ${pattern}`);
    for (const name of expect.require) lines.push(`#   present: ${name}`);
    for (const name of expect.forbid) lines.push(`#   absent: ${name}`);
    if (expect.body?.json !== undefined) lines.push(`#   body ${JSON.stringify(expect.body.json)}`);
    else if (expect.body?.form) lines.push(`#   body ${expect.body.form.map(([name, value]) => `${name}=${value}`).join("&")}`);
    else if (!expect.body) lines.push("#   no body");
    lines.push(`#   at most ${expect.maxAttempts} request${expect.maxAttempts === 1 ? "" : "s"}`);
  }
  lines.push(`# Observed from ${subject.id}:`);
  lines.push(`#   ${observed.method.toUpperCase()} ${observed.path}${observed.query ? `?${observed.query}` : ""}`);
  const content = observed.headers.find(([name]) => name.toLowerCase() === "content-type")?.[1];
  if (content) lines.push(`#   header content-type: ${content}`);
  lines.push(observed.bodyBytes > 0 ? `#   body ${bodyText(observed).replace(/\s+/g, " ").slice(0, 400)}` : "#   no body");
  if (record.exchange.response) lines.push(`#   answered HTTP ${record.exchange.response.status}`);
  lines.push("#");
  lines.push(finding.repro?.curl ? "# The request the spec describes:" : "# The request as it was observed:");
  if (finding.repro?.curl) lines.push(finding.repro.curl);
  else {
    const parts = ["curl", "-X", observed.method.toUpperCase(), `"$LOCKSTEP_BASE_ORIGIN"${shell(`${observed.path}${observed.query ? `?${observed.query}` : ""}`)}`];
    if (content) parts.push("-H", shell(`content-type: ${content}`));
    if (observed.bodyBytes > 0) parts.push("--data-raw", shell(bodyText(observed)));
    lines.push(parts.join(" "));
  }
  lines.push("");
  const file = join(dir, `${nameOf(finding, subject, wireCase)}.curl.sh`);
  // A comment line holds text from the spec and the wire: a line break in it would start a command.
  const safe = lines.map((line) => (line.startsWith("#") ? line.replace(/[\r\n\u2028\u2029]+/g, " ") : line));
  return { kind: "curl", path: file, text: safe.join("\n"), runWith: `sh ${shell(file)}` };
}

/* ------------------------------------------------------------ the entry */

const KIND_OF: Partial<Record<SubjectSpec["target"], ExportKind>> = { ts: "vitest", python: "pytest", "python-async": "pytest", go: "go-test" };

/** The test kind a subject's own language has, when this file can write one for it. */
export function nativeKindOf(subject: SubjectSpec): ExportKind | undefined {
  return subject.source === "generated" || subject.source === "committed" ? KIND_OF[subject.target] : undefined;
}

/**
 * A failing test in the subject's own language that drives it through its injectable transport
 * and asserts what the case expects; `curl` for any subject. Undefined when the subject has no
 * injectable transport for `kind`. The text is returned; nothing is written.
 */
export function exportFinding(finding: Finding, record: EvidenceRecord, wireCase: WireCase | undefined, subject: SubjectSpec, kind: ExportKind, options: ExportOptions = {}): ExportedTest | undefined {
  const dir = options.dir ?? join(dirname(subject.root === "" ? "." : subject.root), "lockstep-exports");
  if (kind === "curl") return curlOf(finding, record, wireCase, subject, dir);
  if (nativeKindOf(subject) !== kind || !wireCase || wireCase.mode !== "call") return undefined;
  const kit = kitOf(subject, options.contract);
  if (!kit) return undefined;
  if (kind === "vitest") return vitestOf(finding, wireCase, subject, kit, dir);
  if (kind === "pytest") return pytestOf(finding, wireCase, subject, kit, dir);
  return goTestOf(finding, wireCase, subject, kit, dir);
}

/* ------------------------------------------------------------ a whole run */

export interface RunExportInput {
  verdict: Pick<Verdict, "findings" | "gating">;
  /** The subjects of the run, with their roots (RunManifest.judge.subjects). */
  subjects: readonly SubjectSpec[];
  cases: readonly WireCase[];
  /** Every record of the run, in recorded order. */
  records: readonly EvidenceRecord[];
  /** Which call of a subject ran which case (the call rows of outcomes.ndjson). */
  calls: ReadonlyArray<{ subject: string; caseId?: string; callId: string }>;
  contract?: Contract;
}

/**
 * Added to DESIGN 3.9 (which names no caller). For each finding that fails the run and names a
 * case: the test in the language of the subject the finding's replay command names, and the curl
 * file. Written under `<run dir>/exports`, which no `generate` touches. Returns what was written,
 * by finding fingerprint.
 */
export function exportRun(runDir: string, input: RunExportInput): Record<string, ExportedTest[]> {
  const dir = join(runDir, EXPORTS_DIR);
  const gating = new Set(input.verdict.gating);
  const out: Record<string, ExportedTest[]> = {};
  const written = new Set<string>();
  for (const finding of input.verdict.findings) {
    if (!gating.has(finding.fingerprint)) continue;
    const named = /^lockstep replay (?:'((?:[^']|'\\'')*)'|(\S+)) --subject (?:'([^']*)'|(\S+))/.exec(finding.repro?.command ?? "");
    if (!named) continue;
    const caseId = (named[1] ?? named[2] ?? "").replace(/'\\''/g, "'");
    const subject = input.subjects.find((one) => one.id === (named[3] ?? named[4]));
    const wireCase = input.cases.find((one) => one.id === caseId);
    if (!subject || !wireCase) continue;
    const call = input.calls.find((one) => one.subject === subject.id && one.caseId === wireCase.id);
    const record = call ? input.records.find((one) => one.subject === subject.id && one.callId === call.callId) : undefined;
    if (!record) continue;
    const kinds: ExportKind[] = [...(nativeKindOf(subject) ? [nativeKindOf(subject)!] : []), "curl"];
    for (const kind of kinds) {
      const made = exportFinding(finding, record, wireCase, subject, kind, { dir, ...(input.contract ? { contract: input.contract } : {}) });
      if (!made) continue;
      if (!written.has(made.path)) {
        mkdirSync(dirname(made.path), { recursive: true });
        writeFileSync(made.path, made.text);
        if (kind === "go-test") {
          const mod = goModFor(subject, dirname(made.path));
          if (mod !== undefined && !existsSync(join(dirname(made.path), "go.mod"))) writeFileSync(join(dirname(made.path), "go.mod"), mod);
        }
        written.add(made.path);
      }
      (out[finding.fingerprint] ??= []).push(made);
    }
  }
  return out;
}
