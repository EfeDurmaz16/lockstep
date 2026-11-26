/**
 * Claim 1 for Go: the same resolved scenario steps the oracle ran are replayed
 * through the typed Go SDK, against the same reference server, and compared
 * with the same `compare` as TypeScript and Python.
 *
 * Lockstep writes a small Go program next to the generated module. It decodes
 * each step's JSON into the SDK's own request types, calls the method a
 * customer would call, records the wire through an HTTPDoer, and re-encodes
 * the typed response. So a wrong JSON tag, a dropped query parameter, a
 * response field the types cannot hold, or a pager that walks wrong all show
 * up as a mismatch against HTTP, never as a pass.
 *
 * Two things the wire alone cannot see are checked against the IR, never
 * against the Go plan, because the plan is the emitter's own claim:
 *   - a query, header or cookie parameter the spec declares but the params
 *     struct has no field for (WithQuery would carry it to a match);
 *   - a member a schema declares that a decoded body or response kept in
 *     ExtraFields (the round trip would write it back to a match).
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ApiIR, Operation, Schema } from "../ir.js";
import { operationForRef, operationsOf } from "../ir.js";
import { foreignWireTrace, type Observation, type RunOptions, type Step } from "../harness.js";
import { itemFingerprints, itemId } from "../paginate.js";
import { dispatchParams } from "../schema.js";
import type { GoKitPlan, GoOperationPlan } from "../emit/go/harness-plan.js";
import { goString } from "../codegen/writers/go.js";

/**
 * Environment for the Go commands the check harness runs: offline, local toolchain, no workspace. (Moved from
 * src/go/gate.ts, deleted by design-pr6 6.7; generate's Go gate commands live in src/emit/gates.ts.)
 */
export function goEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    // A soft heap limit for the toolchain, unless the caller's environment sets one: compiling Stripe's Go
    // module peaks at 2.8 GB with the default collector and at 2.1 GB with this, about 5 s slower.
    GOMEMLIMIT: "2GiB",
    ...process.env,
    GOTOOLCHAIN: "local",
    GOPROXY: "off",
    GOWORK: "off",
    GOSUMDB: "off",
    GOFLAGS: "-mod=mod",
    CGO_ENABLED: "0",
    ...extra,
  };
}

let toolchain: { version: string } | null | undefined;

/** `go version` once per process; null when Go is not installed. */
export function goToolchain(): { version: string } | null {
  if (toolchain !== undefined) return toolchain;
  const probe = spawnSync("go", ["version"], { env: goEnv(), encoding: "utf8" });
  toolchain = probe.status === 0 ? { version: (/go\d+(?:\.\d+)*/.exec(probe.stdout)?.[0] ?? probe.stdout.trim()) } : null;
  return toolchain;
}

export { goPlanFor } from "../emit/go/harness-plan.js";
export type { GoKitPlan } from "../emit/go/harness-plan.js";

/** One HTTP exchange as the Go harness records it. Bodies are base64. */
export interface ForeignWireExchange {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: string;
  status?: number;
  responseHeaders: Record<string, string>;
  responseBody?: string;
  ms: number;
  error?: string;
}

interface GoResultRow {
  ok: boolean;
  /** `Type.member` for every member a decoded value kept in ExtraFields. */
  untyped?: string[];
  value?: unknown;
  status?: number;
  error?: string;
  wire: ForeignWireExchange[];
  walk?: { rows: unknown[]; pages: number };
  walkError?: string;
}

function qualify(expr: string): string {
  return expr.replace(/(^|[^.\w])([A-Z][A-Za-z0-9_]*)/g, "$1sdk.$2");
}

function tag(text: string): string {
  return `\`json:${goString(text)}\``;
}

function pathReader(arg: GoOperationPlan["pathArgs"][number]): string {
  if (arg.scalar === "int64") return `pathInt(s, ${goString(arg.wire)})`;
  if (arg.scalar === "float64") return `pathFloat(s, ${goString(arg.wire)})`;
  if (arg.scalar === "bool") return `pathBool(s, ${goString(arg.wire)})`;
  return `pathString(s, ${goString(arg.wire)})`;
}

function callBody(row: GoOperationPlan, target: string): string[] {
  const lines: string[] = [];
  const args = ["ctx"];
  row.pathArgs.forEach((arg, index) => {
    const name = `p${index}`;
    lines.push(`\t\t${name}, err := ${pathReader(arg)}`, "\t\tif err != nil {", "\t\t\treturn nil, err", "\t\t}");
    args.push(arg.type === "string" || arg.type === "int64" || arg.type === "float64" || arg.type === "bool" ? name : `${qualify(arg.type)}(${name})`);
  });
  if (row.body) {
    const pointer = row.body.type.startsWith("*");
    const base = qualify(pointer ? row.body.type.slice(1) : row.body.type);
    lines.push(`\t\tvar body ${base}`, "\t\tif err := decode(s.Body, &body); err != nil {", "\t\t\treturn nil, err", "\t\t}", "\t\ttrack(&body)");
    if (pointer) {
      lines.push(`\t\tvar bodyArg *${base}`, "\t\tif s.HasBody {", "\t\t\tbodyArg = &body", "\t\t}");
      args.push("bodyArg");
    } else if (row.body.optional) {
      lines.push(`\t\tvar bodyArg ${base}`, "\t\tif s.HasBody {", "\t\t\tbodyArg = body", "\t\t}");
      args.push("bodyArg");
    } else {
      args.push("body");
    }
  }
  if (row.params) {
    lines.push(`\t\tvar params ${qualify(row.params.type)}`, "\t\tif err := decodeStrict(s.Params, &params); err != nil {", "\t\t\treturn nil, err", "\t\t}");
    args.push(row.params.byValue ? "params" : "&params");
  }
  args.push("opts...");
  const call = `${target}(${args.join(", ")})`;
  return [...lines, `\t\t__CALL__${call}`];
}

function renderCall(row: GoOperationPlan): string {
  const lines = callBody(row, `c.${row.service}.${row.method}`);
  const last = lines.pop()!.replace("\t\t__CALL__", "");
  if (row.result.kind === "none") lines.push(`\t\treturn nil, ${last}`);
  else if (row.result.kind === "stream") {
    lines.push(
      `\t\tstream, err := ${last}`,
      "\t\tif err != nil {",
      "\t\t\treturn nil, err",
      "\t\t}",
      "\t\tdefer stream.Close()",
      "\t\tevents := []any{}",
      "\t\tfor len(events) < maxEvents && stream.Next() {",
      // An event whose data is not JSON comes as a per-event decode error that holds the text.
      "\t\t\tvar eventErr *sdk.APIError",
      "\t\t\tif errors.As(stream.CurrentErr(), &eventErr) {",
      "\t\t\t\tevents = append(events, string(eventErr.Body))",
      "\t\t\t\tcontinue",
      "\t\t\t}",
      "\t\t\tevents = append(events, stream.Current())",
      "\t\t}",
      "\t\treturn events, stream.Err()",
    );
  } else if (row.result.kind === "download") {
    lines.push(
      `\t\tbody, err := ${last}`,
      "\t\tif err != nil {",
      "\t\t\treturn nil, err",
      "\t\t}",
      "\t\tdefer body.Close()",
      "\t\tdata, err := io.ReadAll(body)",
      "\t\treturn string(data), err",
    );
  } else {
    lines.push(`\t\treturn ${last}`);
  }
  return `\t${row.index}: func(ctx context.Context, c *sdk.Client, s *step, opts []sdk.Option) (any, error) {\n${lines.join("\n")}\n\t},`;
}

function renderWalk(row: GoOperationPlan): string {
  const lines = callBody(row, `c.${row.service}.${row.pager}`);
  const last = lines.pop()!.replace("\t\t__CALL__", "");
  lines.push(
    "\t\trows := []any{}",
    `\t\tfor item, err := range ${last} {`,
    "\t\t\tif err != nil {",
    "\t\t\t\treturn rows, err",
    "\t\t\t}",
    "\t\t\trows = append(rows, item)",
    "\t\t}",
    "\t\treturn rows, nil",
  );
  return `\t${row.index}: func(ctx context.Context, c *sdk.Client, s *step, opts []sdk.Option) ([]any, error) {\n${lines.join("\n")}\n\t},`;
}

/** The harness program. Exported for tests that read it. */
export function goHarnessSource(plan: GoKitPlan): string {
  const calls = plan.operations.map(renderCall);
  const walks = plan.operations.filter((row) => row.pager).map(renderWalk);
  const source = `// Code generated by Lockstep for lockstep check. DO NOT EDIT.

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"

	sdk ${goString(plan.module)}
)

const maxEvents = 32

type input struct {
	BaseURL     string            ${tag("baseUrl")}
	Token       string            ${tag("token")}
	Credentials map[string]string ${tag("credentials")}
	Headers     map[string]string ${tag("headers")}
	Steps       []step            ${tag("steps")}
}

type step struct {
	Op      int                        ${tag("op")}
	Path    map[string]json.RawMessage ${tag("path")}
	Body    json.RawMessage            ${tag("body")}
	HasBody bool                       ${tag("hasBody")}
	Params  json.RawMessage            ${tag("params")}
	Query   [][2]string                ${tag("query")}
	Headers map[string]string          ${tag("headers")}
	Walk    *walkSpec                  ${tag("walk")}
}

type walkSpec struct {
	Pages int             ${tag("pages")}
	Empty json.RawMessage ${tag("empty")}
}

type exchange struct {
	Method          string            ${tag("method")}
	URL             string            ${tag("url")}
	RequestHeaders  map[string]string ${tag("requestHeaders")}
	RequestBody     string            ${tag("requestBody,omitempty")}
	Status          int               ${tag("status,omitempty")}
	ResponseHeaders map[string]string ${tag("responseHeaders")}
	ResponseBody    string            ${tag("responseBody,omitempty")}
	MS              int64             ${tag("ms")}
	Error           string            ${tag("error,omitempty")}
}

type walkResult struct {
	Rows  []json.RawMessage ${tag("rows")}
	Pages int               ${tag("pages")}
}

type result struct {
	OK        bool            ${tag("ok")}
	Value     json.RawMessage ${tag("value,omitempty")}
	Status    int             ${tag("status,omitempty")}
	Error     string          ${tag("error,omitempty")}
	Wire      []exchange      ${tag("wire")}
	Walk      *walkResult     ${tag("walk,omitempty")}
	WalkError string          ${tag("walkError,omitempty")}
	Untyped   []string        ${tag("untyped,omitempty")}
}

// recorder is the HTTPDoer the SDK sends through. It keeps every exchange and,
// for a page walk, answers past the page budget with an empty page, the way
// the TypeScript and Python drivers bound their walks.
type recorder struct {
	wire   []exchange
	budget int
	sent   int
	empty  []byte
}

func flat(header http.Header) map[string]string {
	out := map[string]string{}
	for name, values := range header {
		out[strings.ToLower(name)] = strings.Join(values, ", ")
	}
	return out
}

func (r *recorder) Do(req *http.Request) (*http.Response, error) {
	var body []byte
	if req.Body != nil {
		body, _ = io.ReadAll(req.Body)
		_ = req.Body.Close()
		req.Body = io.NopCloser(bytes.NewReader(body))
	}
	if r.budget > 0 && r.sent >= r.budget {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": {"application/json"}},
			Body:       io.NopCloser(bytes.NewReader(r.empty)),
			Request:    req,
		}, nil
	}
	r.sent++
	started := time.Now()
	ex := exchange{Method: req.Method, URL: req.URL.String(), RequestHeaders: flat(req.Header), RequestBody: base64.StdEncoding.EncodeToString(body)}
	res, err := http.DefaultClient.Do(req)
	ex.MS = time.Since(started).Milliseconds()
	if err != nil {
		ex.Error = err.Error()
		r.wire = append(r.wire, ex)
		return nil, err
	}
	data, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	res.Body = io.NopCloser(bytes.NewReader(data))
	ex.Status = res.StatusCode
	ex.ResponseHeaders = flat(res.Header)
	ex.ResponseBody = base64.StdEncoding.EncodeToString(data)
	r.wire = append(r.wire, ex)
	return res, nil
}

func decode(raw json.RawMessage, out any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// decodeStrict decodes a params struct and refuses a key it has no field
// for: a parameter the struct lost must fail, not vanish.
func decodeStrict(raw json.RawMessage, out any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		return fmt.Errorf("the Go params struct cannot hold the scenario parameters: %w", err)
	}
	return nil
}

// tracked holds every typed value of the current step: the decoded body and
// the decoded response. untypedMembers reads their ExtraFields.
var tracked []any

func track(value any) {
	tracked = append(tracked, value)
}

var extraFieldsType = reflect.TypeOf(map[string]json.RawMessage(nil))

// untypedMembers lists "Type.member" for every member a tracked value kept
// in ExtraFields, nested structs, slices, maps and pointers included.
func untypedMembers(values []any) []string {
	seen := map[string]bool{}
	for _, value := range values {
		walkUntyped(reflect.ValueOf(value), seen, 0)
	}
	out := make([]string, 0, len(seen))
	for key := range seen {
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}

func walkUntyped(v reflect.Value, seen map[string]bool, depth int) {
	if !v.IsValid() || depth > 64 {
		return
	}
	switch v.Kind() {
	case reflect.Pointer, reflect.Interface:
		if !v.IsNil() {
			walkUntyped(v.Elem(), seen, depth+1)
		}
	case reflect.Struct:
		t := v.Type()
		for i := 0; i < t.NumField(); i++ {
			field := t.Field(i)
			if field.Name == "ExtraFields" && field.Type == extraFieldsType {
				for _, key := range v.Field(i).MapKeys() {
					seen[t.Name()+"."+key.String()] = true
				}
				continue
			}
			walkUntyped(v.Field(i), seen, depth+1)
		}
	case reflect.Slice, reflect.Array:
		if v.Type().Elem().Kind() == reflect.Uint8 {
			return
		}
		for i := 0; i < v.Len(); i++ {
			walkUntyped(v.Index(i), seen, depth+1)
		}
	case reflect.Map:
		iter := v.MapRange()
		for iter.Next() {
			walkUntyped(iter.Value(), seen, depth+1)
		}
	}
}

func pathString(s *step, name string) (string, error) {
	raw, ok := s.Path[name]
	if !ok {
		return "", fmt.Errorf("missing path param %s", name)
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return text, nil
	}
	return strings.TrimSpace(string(raw)), nil
}

func pathInt(s *step, name string) (int64, error) {
	text, err := pathString(s, name)
	if err != nil {
		return 0, err
	}
	return strconv.ParseInt(text, 10, 64)
}

func pathFloat(s *step, name string) (float64, error) {
	text, err := pathString(s, name)
	if err != nil {
		return 0, err
	}
	return strconv.ParseFloat(text, 64)
}

func pathBool(s *step, name string) (bool, error) {
	text, err := pathString(s, name)
	if err != nil {
		return false, err
	}
	return strconv.ParseBool(text)
}

var calls = map[int]func(ctx context.Context, c *sdk.Client, s *step, opts []sdk.Option) (any, error){
${calls.join("\n")}
}

var walks = map[int]func(ctx context.Context, c *sdk.Client, s *step, opts []sdk.Option) ([]any, error){
${walks.join("\n")}
}

func client(in *input, rec *recorder) *sdk.Client {
	opts := []sdk.Option{sdk.WithBaseURL(in.BaseURL), sdk.WithAPIKey(in.Token), sdk.WithHTTPClient(rec), sdk.WithMaxRetries(0)}
	for name, value := range in.Credentials {
		opts = append(opts, sdk.WithCredential(name, value))
	}
	for name, value := range in.Headers {
		opts = append(opts, sdk.WithHeader(name, value))
	}
	return sdk.NewClient(opts...)
}

func stepOptions(s *step) []sdk.Option {
	var opts []sdk.Option
	for _, pair := range s.Query {
		opts = append(opts, sdk.WithQuery(pair[0], pair[1]))
	}
	for name, value := range s.Headers {
		opts = append(opts, sdk.WithHeader(name, value))
	}
	return opts
}

func encode(value any) json.RawMessage {
	if value == nil {
		return json.RawMessage("{}")
	}
	if raw, ok := value.(json.RawMessage); ok && len(bytes.TrimSpace(raw)) == 0 {
		return json.RawMessage("{}")
	}
	raw, err := json.Marshal(value)
	if err != nil {
		quoted, _ := json.Marshal("unencodable response: " + err.Error())
		return quoted
	}
	return raw
}

func run(in *input, s *step) (res result) {
	defer func() {
		if p := recover(); p != nil {
			res = result{Error: fmt.Sprint("generated Go panicked: ", p)}
		}
	}()
	call, ok := calls[s.Op]
	if !ok {
		return result{Error: "the Go SDK has no method for this operation"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	tracked = nil
	defer func() { res.Untyped = untypedMembers(tracked) }()
	rec := &recorder{}
	value, err := call(ctx, client(in, rec), s, stepOptions(s))
	track(value)
	res.Wire = rec.wire
	if err != nil {
		res.Error = err.Error()
		var apiErr *sdk.APIError
		if errors.As(err, &apiErr) {
			res.Status = apiErr.StatusCode
		}
		return res
	}
	res.OK = true
	res.Value = encode(value)
	if s.Walk != nil {
		walk, ok := walks[s.Op]
		if !ok {
			res.WalkError = "the Go SDK has no pager for this operation"
			return res
		}
		pager := &recorder{budget: s.Walk.Pages, empty: s.Walk.Empty}
		rows, err := walk(ctx, client(in, pager), s, stepOptions(s))
		if err != nil {
			res.WalkError = err.Error()
			return res
		}
		out := &walkResult{Pages: pager.sent}
		for _, row := range rows {
			track(row)
			out.Rows = append(out.Rows, encode(row))
		}
		res.Walk = out
	}
	return res
}

func main() {
	var in input
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
		fmt.Fprintln(os.Stderr, "bad harness input:", err)
		os.Exit(2)
	}
	out := make([]result, 0, len(in.Steps))
	for i := range in.Steps {
		out = append(out, run(&in, &in.Steps[i]))
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		os.Exit(1)
	}
}
`;
  return source;
}

type Build = { binary: string; dir: string } | { error: string; dir?: string };

const BUILDS = new Map<string, Promise<Build>>();

function spawnText(command: string, args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv; input?: string; timeoutMs: number }): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      stderr += `\n${command} timed out after ${options.timeoutMs} ms`;
    }, options.timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ status: -1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
    if (options.input !== undefined) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

/**
 * The version a consumer go.mod requires for a module replaced by a local
 * directory. Go checks it against the path: a path ending in /vN needs a vN
 * version, so `example.com/harbor/v2 v0.0.0` does not parse.
 */
export function goRequireVersion(module: string): string {
  const major = /\/v(\d+)$/.exec(module)?.[1];
  return major && Number(major) >= 2 ? `v${major}.0.0` : "v0.0.0";
}

/** Build the harness for one written module, once per module directory. */
export function buildGoHarness(moduleDir: string, plan: GoKitPlan): Promise<Build> {
  const key = resolve(moduleDir);
  const known = BUILDS.get(key);
  if (known) return known;
  const build = (async (): Promise<Build> => {
    if (!goToolchain()) return { error: "no go toolchain on PATH" };
    const dir = mkdtempSync(join(tmpdir(), "lockstep-go-harness-"));
    writeFileSync(join(dir, "go.mod"), `module lockstepgoharness\n\ngo ${plan.floor}\n\nrequire ${plan.module} ${goRequireVersion(plan.module)}\n\nreplace ${plan.module} => ${key}\n`);
    writeFileSync(join(dir, "main.go"), goHarnessSource(plan));
    const binary = join(dir, process.platform === "win32" ? "harness.exe" : "harness");
    const result = await spawnText("go", ["build", "-o", binary, "."], { cwd: dir, env: goEnv(), timeoutMs: 240_000 });
    if (result.status !== 0) {
      const detail = `${result.stdout}\n${result.stderr}`.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 4).join("; ");
      return { error: `generated Go did not build: ${detail}`, dir };
    }
    return { binary, dir };
  })();
  BUILDS.set(key, build);
  return build;
}

/**
 * Remove the harness built for `moduleDir`: its directory and the 8 MB
 * binary in it. The check calls it when it ends; a later run builds again.
 */
export async function disposeGoHarness(moduleDir: string): Promise<void> {
  const key = resolve(moduleDir);
  const build = BUILDS.get(key);
  if (!build) return;
  BUILDS.delete(key);
  const { dir } = await build;
  if (dir) rmSync(dir, { recursive: true, force: true });
}

function lookup<T>(record: Record<string, T> | undefined, name: string): T | undefined {
  if (!record) return undefined;
  if (Object.hasOwn(record, name)) return record[name];
  const lower = name.toLowerCase();
  const key = Object.keys(record).find((item) => item.toLowerCase() === lower);
  return key === undefined ? undefined : record[key];
}

/** Scenario values arrive as JSON; the Go params struct is typed. Coerce by schema. */
function coerce(value: unknown, schema: Schema, api: ApiIR): unknown {
  let resolved = schema;
  for (let i = 0; i < 8 && resolved.kind === "ref"; i += 1) resolved = api.schemas[resolved.name] ?? { kind: "any" };
  if (resolved.kind === "array") return (Array.isArray(value) ? value : [value]).map((item) => coerce(item, resolved.kind === "array" ? resolved.items : resolved, api));
  if ((resolved.kind === "integer" || resolved.kind === "number") && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  if (resolved.kind === "boolean" && (value === "true" || value === "false")) return value === "true";
  if (resolved.kind === "string" && (typeof value === "number" || typeof value === "boolean")) return String(value);
  return value;
}

function emptyPage(op: Operation): unknown {
  const path = (op.pagination?.itemsPath ?? "$").replace(/^\$\.?/, "").split(".").filter(Boolean);
  if (!path.length) return [];
  const root: Record<string, unknown> = {};
  let holder = root;
  path.forEach((part, index) => {
    if (index === path.length - 1) holder[part] = [];
    else holder = holder[part] = {} as Record<string, unknown>;
  });
  return root;
}

interface PreparedStep {
  input: Record<string, unknown>;
  /** Spec-declared parameters the step carries that the Go plan has no field for. */
  missing: string[];
}

const PARAM_LOCATIONS = [
  ["query", "queryParams", "query"],
  ["header", "headerParams", "headers"],
  ["cookie", "cookieParams", "cookies"],
] as const;

function stepInput(api: ApiIR, op: Operation, row: GoOperationPlan, step: Step): PreparedStep {
  const params: Record<string, unknown> = {};
  const missing: string[] = [];
  const fields = row.params?.fields ?? [];
  // What the spec declares, read from the IR. The plan says what the emitter
  // wrote; trusting it would let a dropped parameter ride WithQuery.
  const declaredQuery = new Set<string>(op.queryParams.map((param) => param.name));
  const declaredHeaders = new Set<string>(op.headerParams.map((param) => param.name.toLowerCase()));
  for (const [location, list, carried] of PARAM_LOCATIONS) {
    for (const param of op[list]) {
      const value = lookup(step[carried], param.name);
      if (value === undefined) continue;
      const field = fields.find((item) => item.location === location && (location === "header" ? item.wire.toLowerCase() === param.name.toLowerCase() : item.wire === param.name));
      if (!field) {
        missing.push(`${location} parameter ${param.name}`);
        continue;
      }
      params[field.tag] = coerce(value, field.schema, api);
    }
  }
  const dispatch = dispatchParams(op);
  for (const name of Object.keys(dispatch.query)) declaredQuery.add(name);
  for (const name of Object.keys(dispatch.headers)) declaredHeaders.add(name.toLowerCase());
  const query = Object.entries(step.query ?? {})
    .filter(([key, value]) => value !== undefined && !declaredQuery.has(key))
    .map(([key, value]) => [key, String(value)]);
  const headers = Object.fromEntries(Object.entries(step.headers ?? {}).filter(([key]) => !declaredHeaders.has(key.toLowerCase())));
  // The emitter wrote an AutoPaging iterator exactly where the model pages the operation and Go can walk it.
  const walk = step.walkPages && step.walkPages > 0 && op.method === "get" && row.pager !== undefined
    ? { pages: Math.min(step.walkPages, 5), empty: emptyPage(op) }
    : undefined;
  return {
    input: {
      op: row.index,
      path: Object.fromEntries(row.pathArgs.map((arg) => [arg.wire, step.args[arg.wire]])),
      ...(step.body !== undefined ? { body: step.body, hasBody: true } : { hasBody: false }),
      ...(Object.keys(params).length ? { params } : {}),
      query,
      headers,
      ...(walk ? { walk } : {}),
    },
    missing,
  };
}

/** Findings the wire cannot show: lost parameters and members kept untyped. */
function goTypeFindings(plan: GoKitPlan, prepared: PreparedStep | undefined, row: GoResultRow): string[] {
  const findings: string[] = [];
  if (prepared?.missing.length) findings.push(`the Go params struct has no field for ${prepared.missing.join(", ")}`);
  for (const entry of row.untyped ?? []) {
    const dot = entry.indexOf(".");
    const type = entry.slice(0, dot);
    const member = entry.slice(dot + 1);
    if (plan.declared?.[type]?.includes(member)) findings.push(`Go type ${type} has no field for declared property ${member}`);
  }
  return findings;
}

function failAll(steps: Step[], error: string): Observation[] {
  return steps.map((step) => ({
    surface: "go" as const,
    step: step.name,
    stepId: step.id,
    operationId: step.operationId,
    ok: false,
    error,
    expectStatus: step.expectStatus,
  }));
}

/** Replay resolved steps through the generated Go SDK in `moduleDir`. */
export async function runGo(moduleDir: string, plan: GoKitPlan, api: ApiIR, steps: Step[], options: RunOptions): Promise<Observation[]> {
  const build = await buildGoHarness(moduleDir, plan);
  if ("error" in build) return failAll(steps, build.error);
  const ops = operationsOf(api);
  const prepared = steps.map((step) => {
    const op = operationForRef(api, step.operationId);
    const index = ops.indexOf(op);
    const row = plan.operations.find((item) => item.index === index);
    return { step, op, input: row ? stepInput(api, op, row, step) : undefined };
  });
  const payload = {
    baseUrl: options.baseUrl,
    // The native kit sends the token as a fallback bearer for a spec that declares no scheme (design-pr6 D9), as the
    // HTTP baseline does (authSchemesForOperation in src/harness.ts).
    token: options.token ?? "",
    // A basic scheme takes the reference token as its user name, as the HTTP side builds its Basic header.
    credentials: { ...(Object.values(api.authSchemes ?? {}).some((scheme) => scheme.kind === "basic") && options.token ? { username: options.token, password: "" } : {}), ...(options.credentials ?? {}) },
    headers: options.headers ?? {},
    steps: prepared.map(({ input }) => input?.input ?? { op: -1, path: {}, hasBody: false, query: [], headers: {} }),
  };
  const env = goEnv();
  delete env[plan.tokenEnv];
  delete env[plan.baseUrlEnv];
  const result = await spawnText(build.binary, [], { env, input: JSON.stringify(payload), timeoutMs: 120_000 });
  if (result.status !== 0) return failAll(steps, `Go harness failed: ${(result.stderr || result.stdout).trim().split("\n")[0] ?? `exit ${result.status}`}`);
  let rows: GoResultRow[];
  try {
    rows = JSON.parse(result.stdout) as GoResultRow[];
  } catch {
    return failAll(steps, "Go harness printed output that is not JSON");
  }
  const out: Observation[] = [];
  for (const [index, { step, op, input }] of prepared.entries()) {
    const row = rows[index];
    if (!row) {
      out.push(...failAll([step], "Go harness skipped this step"));
      continue;
    }
    const findings = goTypeFindings(plan, input, row);
    if (findings.length) {
      row.ok = false;
      row.error = row.error ? `${findings.join("; ")}; ${row.error}` : findings.join("; ");
    }
    const wire = await Promise.all((row.wire ?? []).map((exchange) => foreignWireTrace(exchange, options, op.path)));
    const first = wire[0];
    const rowsWalked = row.walk?.rows ?? [];
    out.push({
      surface: "go",
      step: step.name,
      stepId: step.id,
      operationId: step.operationId,
      ok: row.ok,
      status: row.ok ? first?.status : row.status ?? first?.status,
      ...(row.ok ? { value: row.value } : { error: row.error ?? "error" }),
      ...(first ? {
        request: { method: first.method, url: first.url, headers: first.requestHeaders, body: first.requestBody },
        response: { status: first.status ?? 0, headers: first.responseHeaders, body: first.responseBody },
      } : {}),
      wire,
      expectStatus: step.expectStatus,
      ...(row.walk ? { walk: { ids: rowsWalked.map(itemId).filter((id): id is string => id !== undefined), pages: row.walk.pages, items: itemFingerprints(rowsWalked) } } : {}),
      ...(row.walkError ? { walkError: row.walkError } : {}),
    });
  }
  return out;
}
