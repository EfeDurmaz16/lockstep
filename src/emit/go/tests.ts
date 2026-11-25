/**
 * The emitted Go tests (design-pr6 5.11 tests; step E.2). Each operation gets
 * three top-level tests in lockstep_<service>_test.go, run by `go test`
 * against the vendored runtime's ScriptServer on a real loopback socket:
 *
 *   Test<Service><Method>RequiredOnly  the call with the required values: method, path, query, headers and body checked
 *   Test<Service><Method>AllParams     every parameter set: each reaches its declared place
 *   Test<Service><Method>RawResponse   WithResponseInto returns the status and headers the server sent
 *
 * The server answers with the spec's example response when it fits the Go type, else a value synthesized
 * from the type. Request values are the model's example values pruned to what the Go types hold, decoded
 * from JSON inside the test, so a value that does not fit can never break the build.
 *
 * lockstep_test.go holds the helpers and the mechanics tests (a subset of the vectors against the kit's own
 * client): a retry on 503, no retry of an unkeyed POST, Retry-After honored, the attempt timeout, an error
 * mapped to its kind, and a list walked over two pages when the API has a cursor list.
 *
 * Pure.
 */
import { code, join, SourceFile, type Code, type Part } from "../../codegen/file.js";
import { goString } from "../../codegen/writers/go.js";
import { external } from "../../codegen/sym.js";
import { words } from "../../client/names/words.js";
import type { JsonValue } from "../../source/json.js";
import type { ValuePath } from "../../graph/types.js";
import { GO_ROOT, goFileStem, rootModule, rt, STD, type GoKit } from "./kit.js";
import type { GoModels, GoType } from "./models.js";
import type { GoRoot } from "./client.js";
import type { GoMethod, GoParamField } from "./resources.js";

const HELPERS = rootModule("lockstep_test");
const TEST_KEY = "test-key";
const REQUEST_ID = "req_test";
/** Headers the client owns: a test never asserts a parameter of these names. */
const CLIENT_HEADERS = new Set(["accept", "content-type", "authorization", "user-agent", "content-length", "cookie", "host"]);

const unmarshal = external("encoding/json", "Unmarshal", "value");
const stringsContains = external("strings", "Contains", "value");
const stringsHasPrefix = external("strings", "HasPrefix", "value");
const deepEqual = external("reflect", "DeepEqual", "value");
const timeNow = external("time", "Now", "value");
const timeSince = external("time", "Since", "value");
const millisecond = external("time", "Millisecond", "value");
const second = external("time", "Second", "value");
const errorsAs = external("errors", "As", "value");
const slogNew = external("log/slog", "New", "value");
const slogDiscard = external("log/slog", "DiscardHandler", "value");

/** The value pruned to what decodes into the Go type, or undefined when nothing of it fits. */
export function fitted(type: GoType, value: JsonValue | undefined): JsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  switch (type.kind) {
    case "scalar": case "enum":
      if (type.scalar === "string") return typeof value === "string" ? value : undefined;
      if (type.scalar === "bool") return typeof value === "boolean" ? value : undefined;
      if (type.scalar === "int64") return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
      return typeof value === "number" ? value : undefined;
    case "slice": {
      if (!Array.isArray(value) || !type.elem) return undefined;
      const items = value.map((item) => fitted(type.elem!, item));
      return items.every((item) => item !== undefined) ? (items as JsonValue[]) : undefined;
    }
    case "map": {
      if (typeof value !== "object" || Array.isArray(value) || !type.elem) return undefined;
      const out: Record<string, JsonValue> = {};
      for (const [key, item] of Object.entries(value)) {
        const kept = fitted(type.elem, item);
        if (kept !== undefined) out[key] = kept;
      }
      return out;
    }
    case "struct": {
      if (typeof value !== "object" || Array.isArray(value) || !type.struct) return undefined;
      const out: Record<string, JsonValue> = {};
      for (const member of type.struct.members) {
        const kept = fitted(member.type, value[member.wire]);
        if (kept !== undefined) out[member.wire] = kept;
      }
      return out;
    }
    case "union": case "any":
      return value;
    case "file":
      return undefined;
  }
}

/** The smallest value a type decodes. */
export function minimal(type: GoType): JsonValue {
  switch (type.kind) {
    case "scalar": case "enum":
      if (type.values?.length) return type.values[0]!;
      return type.scalar === "string" ? "value" : type.scalar === "bool" ? true : type.scalar === "int64" ? 1 : 1.5;
    case "slice": return [];
    case "map": case "struct": case "union": case "any": return {};
    case "file": return null;
  }
}

/** A query, header or cookie value as the runtime spells a scalar. */
function wireText(value: JsonValue): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function goStringMap(entries: readonly (readonly [string, string])[]): string {
  return `map[string]string{${entries.map(([key, value]) => `${goString(key)}: ${goString(value)}`).join(", ")}}`;
}

function setAt(target: Record<string, JsonValue>, path: ValuePath, value: JsonValue): boolean {
  if (!path.length || path.some((step) => typeof step !== "string")) return false;
  let node = target;
  for (const step of path.slice(0, -1) as string[]) {
    const next = node[step];
    if (typeof next !== "object" || next === null || Array.isArray(next)) node[step] = {};
    node = node[step] as Record<string, JsonValue>;
  }
  node[path.at(-1) as string] = value;
  return true;
}

function statusOf(method: GoMethod): number {
  return method.contract.successStatus ?? (method.result.kind === "none" ? 204 : 200);
}

interface Arranged {
  /** Go statements before the call, each ending in a newline. */
  readonly setup: Part[];
  /** The call's arguments after ctx. */
  readonly args: Part[];
  /** The lockstepWant literal. */
  readonly want: string;
}

interface Wanted { query: [string, string][]; present: string[]; headers: [string, string][]; cookies: [string, string][] }

/** The setup, arguments and expected request of one call: required values only, or every parameter set. */
function arrange(models: GoModels, method: GoMethod, all: boolean): Arranged {
  const examples = method.contract.examples;
  const setup: Part[] = [];
  const args: Part[] = [];
  let path = method.contract.route.path;
  for (const arg of method.pathArgs) {
    const value = fitted(arg.type, examples.path[arg.wire]) ?? minimal(arg.type);
    args.push(typeof value === "string" ? goString(value) : String(value));
    path = path.split(`{${arg.wire}}`).join(encodeURIComponent(String(value)));
  }

  let contentType = "";
  let bodyJson = "";
  if (method.body) {
    const encoding = method.body.encoding;
    if (encoding === "bytes") {
      args.push(code`${STD.stringsReader}("data")`);
    } else if (encoding === "text") {
      args.push(goString("text"));
    } else {
      const type = method.body.type;
      const value = withoutStreamFlag(method, "body", fitted(type, examples.body) ?? minimal(type));
      const text = JSON.stringify(value);
      setup.push(code`\tvar body ${type.expr}\n\tlockstepDecode(t, ${goString(text)}, &body)\n`);
      if (encoding === "multipart" && type.struct) {
        const files = new Set(method.descriptor.body?.files ?? []);
        for (const member of type.struct.members) {
          if (!files.has(member.wire) || member.type.kind !== "file") continue;
          const spelled = models.fieldType(member.type, member.required, member.nullable);
          setup.push(code`\tbody.${member.name} = ${spelled.wrap === "pointer" ? "&" : ""}${models.file}{Reader: ${STD.stringsReader}("file contents"), Name: "upload.txt", ContentType: "text/plain"}\n`);
        }
      }
      args.push(method.body.text.startsWith("*") ? "&body" : "body");
      contentType = encoding === "json" ? "application/json" : encoding === "form" ? "application/x-www-form-urlencoded" : "multipart/form-data";
      if (encoding === "json") bodyJson = text;
    }
  }

  const wanted: Wanted = { query: [], present: [], headers: [], cookies: [] };
  if (method.params) {
    const values: Record<string, JsonValue> = {};
    for (const field of method.params.fields) {
      if (!field.required && !all) continue;
      if (isStreamFlag(method, field.location, field.wire)) continue;
      const example = field.location === "query" ? examples.query[field.wire] : field.location === "header" ? examples.headers[field.wire] : undefined;
      const value = fitted(field.type, example) ?? paramValue(field);
      if (value === undefined) continue;
      values[field.tag] = value;
      expectParam(field, value, wanted);
    }
    setup.push(code`\tvar params ${method.params.sym}\n\tlockstepDecode(t, ${goString(JSON.stringify(values))}, &params)\n`);
    args.push(method.params.byValue ? "params" : "&params");
  }
  const want = [
    `Method: ${goString(method.contract.route.method.toUpperCase())}`,
    `Path: ${goString(path)}`,
    ...(wanted.query.length ? [`Query: ${goStringMap(wanted.query)}`] : []),
    ...(wanted.present.length ? [`Present: []string{${wanted.present.map(goString).join(", ")}}`] : []),
    ...(wanted.headers.length ? [`Header: ${goStringMap(wanted.headers)}`] : []),
    ...(wanted.cookies.length ? [`Cookie: ${goStringMap(wanted.cookies)}`] : []),
    ...(contentType ? [`ContentType: ${goString(contentType)}`] : []),
    ...(bodyJson ? [`Body: ${goString(bodyJson)}`] : []),
  ];
  return { setup, args, want: `lockstepWant{${want.join(", ")}}` };
}

/** The JSON method of a json-or-stream operation answers JSON only: its tests leave the stream flag unset. */
function isStreamFlag(method: GoMethod, location: string, wire: string): boolean {
  const response = method.descriptor.response;
  return response.kind === "jsonOrSse" && response.flag.in === location && response.flag.name === wire;
}

function withoutStreamFlag(method: GoMethod, location: "body", value: JsonValue): JsonValue {
  const response = method.descriptor.response;
  if (response.kind !== "jsonOrSse" || response.flag.in !== location || typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const { [response.flag.name]: _flag, ...rest } = value;
  return rest;
}

function paramValue(field: GoParamField): JsonValue | undefined {
  const type = field.type;
  if (type.kind === "scalar" || type.kind === "enum") return minimal(type);
  if (type.kind === "slice" && type.elem && (type.elem.kind === "scalar" || type.elem.kind === "enum")) return [minimal(type.elem)];
  return undefined;
}

function expectParam(field: GoParamField, value: JsonValue, into: Wanted): void {
  const text = wireText(value);
  if (field.location === "query") {
    if (text !== undefined) into.query.push([field.wire, text]);
    else into.present.push(field.wire);
  } else if (field.location === "header") {
    if (text !== undefined && !CLIENT_HEADERS.has(field.wire.toLowerCase())) into.headers.push([field.wire, text]);
  } else if (text !== undefined) {
    into.cookies.push([field.wire, text]);
  }
}

/** The scripted answer of a successful call of `method`. */
function answer(method: GoMethod): string {
  const status = statusOf(method);
  switch (method.result.kind) {
    case "none": return `lockstepReply(${status}, "", "")`;
    case "bytes": return `lockstepReply(${status}, "application/octet-stream", "data")`;
    case "text": return `lockstepReply(${status}, "text/plain", "text")`;
    case "stream": return `lockstepReply(${status}, "text/event-stream", ${goString(`data: ${JSON.stringify(minimal(method.result.type!))}\n\n`)})`;
    case "pointer": case "value": {
      const type = method.result.type!;
      const value = fitted(type, method.contract.examples.response) ?? minimal(type);
      return `lockstepReply(${status}, "application/json", ${goString(JSON.stringify(value))})`;
    }
  }
}

/** The call statement and what follows it, by result kind. */
function callStatement(method: GoMethod, args: readonly Part[], extra?: string): Code {
  const call = code`client.${method.service}.${method.name}(${join([code`${STD.background}()`, ...args, ...(extra ? [extra] : [])], ", ")})`;
  switch (method.result.kind) {
    case "none": return code`\tif err := ${call}; err != nil {\n\t\tt.Fatal(err)\n\t}`;
    case "stream": return code`\tstream, err := ${call}\n\tif err != nil {\n\t\tt.Fatal(err)\n\t}\n\t_ = stream.Close()`;
    case "bytes": return code`\tdownload, err := ${call}\n\tif err != nil {\n\t\tt.Fatal(err)\n\t}\n\t_ = download.Close()`;
    default: return code`\tif _, err := ${call}; err != nil {\n\t\tt.Fatal(err)\n\t}`;
  }
}

function operationTests(kit: GoKit, models: GoModels, method: GoMethod, module: string): Part[] {
  const name = (suffix: string): string => kit.scope.declare(`Test${method.service}${method.name}${suffix}`, module, "value", `test of ${method.key}`).name;
  const out: Part[] = [];
  for (const [suffix, all] of [["RequiredOnly", false], ["AllParams", true]] as const) {
    const arranged = arrange(models, method, all);
    const test = name(suffix);
    out.push(code`// ${test} checks that ${method.service}.${method.name} sends the documented request (${all ? "every parameter set" : "required values only"}).\nfunc ${test}(t *${STD.testingT}) {\n\tserver, client := lockstepServer(t, ${answer(method)})\n${arranged.setup}${callStatement(method, arranged.args)}\n\tlockstepExpect(t, server, ${arranged.want})\n}`);
  }
  const arranged = arrange(models, method, false);
  const test = name("RawResponse");
  out.push(code`// ${test} checks that WithResponseInto returns the status and headers the server sent.\nfunc ${test}(t *${STD.testingT}) {\n\t_, client := lockstepServer(t, ${answer(method)})\n${arranged.setup}\tvar response *${STD.response}\n${callStatement(method, arranged.args, "WithResponseInto(&response)")}\n\tlockstepRaw(t, response, ${statusOf(method)})\n}`);
  return out;
}

/** `OrdersItems` gives `lockstep_orders_items`. */
function testFileStem(service: string): string {
  return goFileStem(`lockstep_${words(service).join("_") || "service"}`);
}

export function emitTests(kit: GoKit, models: GoModels, root: GoRoot, methods: readonly GoMethod[]): SourceFile[] {
  const files: SourceFile[] = [];
  const byService = new Map<string, GoMethod[]>();
  for (const method of methods) {
    const list = byService.get(method.service) ?? [];
    list.push(method);
    byService.set(method.service, list);
  }
  const stems = new Set<string>();
  for (const [service, list] of byService) {
    let stem = testFileStem(service);
    for (let n = 2; stems.has(stem); n += 1) stem = `${testFileStem(service)}_${n}`;
    stems.add(stem);
    const module = rootModule(`${stem}_test`);
    const file = new SourceFile({ path: `${GO_ROOT}/${stem}_test.go`, module, writer: kit.writer, pkg: kit.pkg });
    file.add(join(list.flatMap((method) => operationTests(kit, models, method, module)), "\n\n"));
    files.push(file);
  }
  files.push(helpersFile(kit, models, root, methods));
  return files;
}

function credentialOptions(kit: GoKit): string[] {
  const out: string[] = [];
  for (const scheme of kit.ctx.constants.authSchemes) {
    if (scheme.placement === "basic") out.push(`WithCredential("username", "test-user")`, `WithCredential("password", "test-password")`);
    else out.push(`WithCredential(${goString(scheme.id)}, ${goString(`test-${scheme.id}`)})`);
  }
  return [...new Set(out)];
}

function helpersFile(kit: GoKit, models: GoModels, root: GoRoot, methods: readonly GoMethod[]): SourceFile {
  const file = new SourceFile({ path: `${GO_ROOT}/lockstep_test.go`, module: HELPERS, writer: kit.writer, pkg: kit.pkg });
  for (const name of ["lockstepServer", "lockstepReply", "lockstepDecode", "lockstepWant", "lockstepExpect", "lockstepRaw", "lockstepSubset"]) kit.scope.declare(name, HELPERS, "value", "test helper");
  const server = rt("ScriptServer", "type");
  const scripted = rt("ScriptedResponse", "type");
  const t = STD.testingT;
  const options: Part[] = ["WithBaseURL(server.URL)", `WithAPIKey(${goString(TEST_KEY)})`, ...credentialOptions(kit), code`WithLogger(${slogNew}(${slogDiscard}))`];
  const helpers: Part[] = [
    code`// lockstepServer starts a loopback server that answers with responses, and a
// client of this SDK pointed at it with test credentials.
func lockstepServer(t *${t}, responses ...${scripted}) (*${server}, *${root.client}) {
	t.Helper()
	server, err := ${rt("NewScriptServer", "value")}(responses...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = server.Close() })
	client := NewClient(${join(options, ", ")})
	if err := client.Err(); err != nil {
		t.Fatal(err)
	}
	return server, client
}`,
    code`// lockstepReply is one scripted answer with a request ID.
func lockstepReply(status int, contentType, body string) ${scripted} {
	header := ${STD.header}{"X-Request-Id": {${goString(REQUEST_ID)}}}
	if contentType != "" {
		header.Set("Content-Type", contentType)
	}
	return ${scripted}{Status: status, Header: header, Body: body}
}`,
    code`// lockstepDecode fills out from an example value.
func lockstepDecode(t *${t}, data string, out any) {
	t.Helper()
	if err := ${unmarshal}([]byte(data), out); err != nil {
		t.Fatalf("example value %s: %v", data, err)
	}
}`,
    code`// lockstepWant is the request a test expects: Query, Header and Cookie values
// must match, Present names must be in the query, Body is a JSON subset.
type lockstepWant struct {
	Method, Path, ContentType, Body string
	Query, Header, Cookie           map[string]string
	Present                         []string
}`,
    code`// lockstepExpect checks the one request the server received.
func lockstepExpect(t *${t}, server *${server}, want lockstepWant) {
	t.Helper()
	requests := server.Requests()
	if len(requests) != 1 {
		t.Fatalf("the server received %d requests, want 1", len(requests))
	}
	got := requests[0]
	if got.Method != want.Method || got.Path != want.Path {
		t.Errorf("request %s %s, want %s %s", got.Method, got.Path, want.Method, want.Path)
	}
	query, err := ${STD.parseQuery}(got.RawQuery)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range want.Query {
		if query.Get(name) != value {
			t.Errorf("query %s = %q, want %q", name, query.Get(name), value)
		}
	}
	for _, name := range want.Present {
		if !query.Has(name) {
			t.Errorf("query %s is missing", name)
		}
	}
	for name, value := range want.Header {
		if got.Header.Get(name) != value {
			t.Errorf("header %s = %q, want %q", name, got.Header.Get(name), value)
		}
	}
	for name, value := range want.Cookie {
		if !${stringsContains}(got.Header.Get("Cookie"), name+"="+value) {
			t.Errorf("cookie %s=%s is missing from %q", name, value, got.Header.Get("Cookie"))
		}
	}
	if want.ContentType != "" && !${stringsHasPrefix}(got.Header.Get("Content-Type"), want.ContentType) {
		t.Errorf("Content-Type %q, want %s", got.Header.Get("Content-Type"), want.ContentType)
	}
	if want.Body != "" {
		var expected, sent any
		if err := ${unmarshal}([]byte(want.Body), &expected); err != nil {
			t.Fatal(err)
		}
		if err := ${unmarshal}(got.Body, &sent); err != nil {
			t.Fatalf("the request body is not JSON: %v", err)
		}
		if !lockstepSubset(expected, sent) {
			t.Errorf("request body %s does not hold %s", got.Body, want.Body)
		}
	}
}`,
    code`// lockstepSubset reports whether got holds every member and item of want.
func lockstepSubset(want, got any) bool {
	switch w := want.(type) {
	case map[string]any:
		g, ok := got.(map[string]any)
		if !ok {
			return false
		}
		for key, value := range w {
			if !lockstepSubset(value, g[key]) {
				return false
			}
		}
		return true
	case []any:
		g, ok := got.([]any)
		if !ok || len(g) != len(w) {
			return false
		}
		for i := range w {
			if !lockstepSubset(w[i], g[i]) {
				return false
			}
		}
		return true
	}
	return ${deepEqual}(want, got)
}`,
    code`// lockstepRaw checks the response WithResponseInto stored.
func lockstepRaw(t *${t}, response *${STD.response}, status int) {
	t.Helper()
	if response == nil {
		t.Fatal("WithResponseInto stored no response")
	}
	if response.StatusCode != status {
		t.Errorf("status %d, want %d", response.StatusCode, status)
	}
	if got := response.Header.Get("X-Request-Id"); got != ${goString(REQUEST_ID)} {
		t.Errorf("X-Request-Id %q, want %s", got, ${goString(REQUEST_ID)})
	}
}`,
    ...mechanics(kit, models, methods),
  ];
  file.add(join(helpers, "\n\n"));
  return file;
}

/** The mechanics tests: a subset of the vectors re-expressed against the kit's own client. */
function mechanics(kit: GoKit, models: GoModels, methods: readonly GoMethod[]): Part[] {
  const background = STD.background;
  const t = STD.testingT;
  const declare = (name: string): string => kit.scope.declare(name, HELPERS, "value", "mechanics test").name;
  const names = kit.ctx.contract.errors.names;
  const out: Part[] = [
    code`// ${declare("TestLockstepRetriesA503")} checks that a read answered 503 is sent again.
func TestLockstepRetriesA503(t *${t}) {
	server, client := lockstepServer(t, lockstepReply(503, "application/json", "{}"), lockstepReply(200, "application/json", "{}"))
	var out any
	if err := client.Do(${background}(), "GET", "/lockstep/retry", nil, &out); err != nil {
		t.Fatal(err)
	}
	if n := len(server.Requests()); n != 2 {
		t.Fatalf("%d requests, want 2", n)
	}
}`,
    code`// ${declare("TestLockstepUnkeyedPostIsSentOnce")} checks that a write without an idempotency key is not retried.
func TestLockstepUnkeyedPostIsSentOnce(t *${t}) {
	server, client := lockstepServer(t, lockstepReply(503, "application/json", "{}"), lockstepReply(200, "application/json", "{}"))
	err := client.Do(${background}(), "POST", "/lockstep/write", map[string]any{"a": 1}, nil)
	if !${rt(names.server.go, "value")}(err) {
		t.Fatalf("err = %v, want a server error", err)
	}
	if n := len(server.Requests()); n != 1 {
		t.Fatalf("%d requests, want 1", n)
	}
}`,
    code`// ${declare("TestLockstepRetryAfterIsHonored")} checks that the client waits the Retry-After-Ms the server asks for.
func TestLockstepRetryAfterIsHonored(t *${t}) {
	limited := lockstepReply(429, "application/json", "{}")
	limited.Header.Set("Retry-After-Ms", "40")
	server, client := lockstepServer(t, limited, lockstepReply(200, "application/json", "{}"))
	started := ${timeNow}()
	if err := client.Do(${background}(), "GET", "/lockstep/limited", nil, nil); err != nil {
		t.Fatal(err)
	}
	if waited := ${timeSince}(started); waited < 40*${millisecond} {
		t.Fatalf("retried after %s, want at least 40ms", waited)
	}
	if n := len(server.Requests()); n != 2 {
		t.Fatalf("%d requests, want 2", n)
	}
}`,
    code`// ${declare("TestLockstepAttemptTimeout")} checks that a slow answer ends the attempt with a timeout.
func TestLockstepAttemptTimeout(t *${t}) {
	slow := lockstepReply(200, "application/json", "{}")
	slow.Delay = 2 * ${second}
	_, client := lockstepServer(t, slow)
	err := client.Do(${background}(), "GET", "/lockstep/slow", nil, nil, WithTimeout(50*${millisecond}), WithMaxRetries(0))
	if !${rt(names.timeout.go, "value")}(err) {
		t.Fatalf("err = %v, want a timeout", err)
	}
}`,
    code`// ${declare("TestLockstepErrorKind")} checks that a 404 is an APIError of kind not-found with its request ID.
func TestLockstepErrorKind(t *${t}) {
	_, client := lockstepServer(t, lockstepReply(404, "application/json", ${goString(JSON.stringify({ error: { code: "missing", message: "no such thing" } }))}))
	err := client.Do(${background}(), "GET", "/lockstep/missing", nil, nil)
	if !${rt(names["not-found"].go, "value")}(err) {
		t.Fatalf("err = %v, want not found", err)
	}
	var apiErr *${rt("APIError", "type")}
	if !${errorsAs}(err, &apiErr) || apiErr.StatusCode != 404 || apiErr.RequestID != ${goString(REQUEST_ID)} {
		t.Fatalf("err = %v, want an APIError with status 404 and request ID ${REQUEST_ID}", err)
	}
}`,
  ];
  const lister = methods.find((method) => method.pager && method.descriptor.page?.step.kind === "cursor" && method.descriptor.page.items.length > 0
    && method.descriptor.page.step.param.in === "query" && method.descriptor.page.step.next.length > 0);
  if (lister) {
    const page = lister.descriptor.page!;
    const step = page.step as Extract<typeof page.step, { kind: "cursor" }>;
    const item = minimal(lister.pager!.item);
    const first: Record<string, JsonValue> = {};
    const last: Record<string, JsonValue> = {};
    const placed = setAt(first, page.items, [item]) && setAt(last, page.items, []) && setAt(first, step.next, "lockstep-page-2") && setAt(last, step.next, null);
    if (placed) {
      const arranged = arrange(models, lister, false);
      const call = code`client.${lister.service}.${lister.pager!.name}(${join([code`${background}()`, ...arranged.args], ", ")})`;
      const test = declare("TestLockstepListWalksTwoPages");
      out.push(code`// ${test} checks that ${lister.service}.${lister.pager!.name} fetches the next page only when the loop reaches it.
func ${test}(t *${t}) {
	server, client := lockstepServer(t, lockstepReply(200, "application/json", ${goString(JSON.stringify(first))}), lockstepReply(200, "application/json", ${goString(JSON.stringify(last))}))
${arranged.setup}	items := 0
	for _, err := range ${call} {
		if err != nil {
			t.Fatal(err)
		}
		items++
	}
	requests := server.Requests()
	if items != 1 || len(requests) != 2 {
		t.Fatalf("%d items over %d requests, want 1 over 2", items, len(requests))
	}
	query, _ := ${STD.parseQuery}(requests[1].RawQuery)
	if got := query.Get(${goString(step.param.name)}); got != "lockstep-page-2" {
		t.Fatalf("the second page asked for %s=%q", ${goString(step.param.name)}, got)
	}
}`);
    }
  }
  return out;
}
