// A consumer program for the Go SDK criteria that the wirekit Go host cannot answer: a call under a
// context deadline or a cancel, the base URL read from the environment, a rotating credential func,
// what the returned error looks like to a caller (errors.As, errors.Is, Error(), %+v, %#v, slog, the
// package's own Is* predicates), a binary upload from an io.Reader and a binary download, and one
// client called from many goroutines at once (built with -race). It imports the client package like a
// customer would, builds the client the way construct.ts read off the package's shape, and reaches the
// operation by reflection from a manifest binding, so it never names an operation or a subject itself.
import type { ConstructPlan } from "./construct.js";

export interface GoProbeShape {
  /** Import path of the client package. */
  module: string;
  /** Client constructor, default NewClient. */
  constructorName: string;
  /** How construct() builds the client (construct.ts). */
  construct: ConstructPlan;
  /** Exported funcs `func IsX(err error) bool`. */
  predicates: readonly string[];
  /** Exported struct types with an Error() string method (pointer or value receiver). */
  errorTypes: readonly string[];
  /** Body of `func perCallOpts(elem string, p *perCallSpec, resp **http.Response) ([]reflect.Value, map[string]string)` (gocall.ts). */
  perCall?: string;
}

/** Per-call settings, applied through the method's own option funcs or fields of its params struct. */
export interface GoPerCall {
  maxRetries?: number;
  headers?: Record<string, string>;
  idempotencyKey?: string;
}

export interface GoProbeCall {
  id: string;
  service: string;
  method: string;
  /** Positional args after ctx, in order (path params). Strings, or numbers for integer params. */
  args?: Array<string | number>;
  baseUrl?: string;
  /** Do not point the SDK at a base URL (it must find one itself, for example from its env var). */
  noBaseUrl?: boolean;
  apiKey?: string;
  /** Values the credential func returns, one per call to it (the last repeats). */
  keyFunc?: string[];
  maxRetries?: number;
  ctxTimeoutMs?: number;
  cancelAfterMs?: number;
  /** Set (string) or unset (null) before construction. */
  env?: Record<string, string | null>;
  /** Construct with a debug-level logger; its text output comes back in log. */
  logger?: boolean;
  /** Client-level default headers. */
  headers?: Record<string, string>;
  /**
   * upload: the body struct's io.Reader field (or []byte or string field) gets `size` deterministic bytes
   * from a reader that also answers Name(), Filename() and ContentType(); name and content-type fields get
   * filename and contentType. download: the result is read in full and hashed. Both report the bytes
   * the process allocated during the call (before the download is read).
   */
  binary?: { mode: "upload" | "download"; size: number; filename: string; contentType: string };
  /** Call the method this many times at once on one client (the race probe). */
  concurrency?: number;
  /**
   * call (default): one call, its first result encoded. iterate: walk the result as items (an iter.Seq2,
   * a value whose All(ctx) or All() returns one, or a Next/Current/Err iterator) up to limit. stream:
   * walk a Next/Current/Err/Close stream up to limit. construct: call and never read the result.
   */
  mode?: "call" | "iterate" | "stream" | "construct";
  /** Call this method of the service instead of method in iterate and construct modes (the binding's pager). */
  pager?: string;
  limit?: number;
  /** The struct type names the binding gives for the body and the params argument. */
  bodyType?: string;
  paramsType?: string;
  /** Values for the params struct, keyed by wire name (json, url or form tag, or the field name). */
  query?: Record<string, unknown>;
  callHeaders?: Record<string, unknown>;
  cookies?: Record<string, unknown>;
  /** JSON for the body struct. */
  body?: unknown;
  perCall?: GoPerCall;
  /** Read the response headers of a success: a per-call response option, or a response the result carries. */
  capture?: boolean;
  /** Stamp each attempt in the probe's process (an HTTP client the SDK takes); result.attempts. */
  timing?: boolean;
  /** Also render the result's exported fields three levels deep ([]byte as text) and its getters. */
  deep?: boolean;
}

export interface GoProbeError {
  type: string;
  error: string;
  plusV: string;
  hashV: string;
  slog: string;
  isDeadline: boolean;
  isCanceled: boolean;
  chain: string[];
  /** Exported error types errors.As matched. */
  asTypes: string[];
  /** Exported fields of the first matched error type (one level into struct pointers: "Response.StatusCode"), as text. */
  fields: Record<string, string>;
  predicates: Record<string, boolean>;
  methods: Record<string, unknown>;
}

export interface GoProbeResult {
  id: string;
  elapsedMs: number;
  ok: boolean;
  /** Construction or argument problem; the call did not run. */
  setup?: string;
  panic?: string;
  err?: GoProbeError;
  log?: string;
  /** How the client was built, when it differs from what the call asked (no retries setting). */
  notes?: string[];
  /** The first result, JSON-encoded by encoding/json (int64 stays exact), at most 4000 chars. */
  value?: string;
  /** The Go type of the first result. */
  valueType?: string;
  upload?: { field: string; fieldType: string; filenameField?: string; contentTypeField?: string; allocBytes: number };
  download?: { type: string; bytes: number; sha256: string; allocBytes: number };
  concurrent?: { calls: number; errors: number; firstError?: string };
  /** The first result as JSON, at most 2 MB (value is the same text cut at 4000 chars). */
  valueJson?: unknown;
  /** Zero-argument accessors of a result whose fields are not exported (Data(), Meta(), LastResponse()), as JSON. */
  accessors?: Record<string, unknown>;
  /** iterate and stream modes: each item as JSON. */
  items?: unknown[];
  /** The mode cannot be served: the result is not an iterator or a stream. */
  unsupported?: string;
  /** A params or body value had no place in the method's arguments (the call did not run). */
  argError?: string;
  /** How each per-call setting reached the call, and the ones the SDK has no way to take. */
  perCallVia?: Record<string, string>;
  perCallMissing?: string[];
  /** capture: the success response's headers and status, and where they were read. */
  response?: { status?: number; headers: Array<[string, string]>; via: string };
  /** deep: the result's exported fields, as for an error's fields. */
  valueFields?: Record<string, string>;
  /** timing: each attempt's start and end in ms since the call began, read in the probe's process. */
  attempts?: Array<{ startMs: number; endMs: number }>;
}

/** The deterministic payload byte at index i, shared with the criteria. */
export function payloadByte(index: number): number {
  return (index * 31 + 7) % 251;
}

function q(value: string): string {
  return JSON.stringify(value);
}

export function goProbeSource(shape: GoProbeShape): string {
  const asBlocks = shape.errorTypes
    .map(
      (name) => `	{
		var target *sdk.${name}
		if errors.As(err, &target) && target != nil {
			matched(${q(name)}, reflect.ValueOf(target))
		}
		if reflect.TypeOf((*sdk.${name})(nil)).Elem().Implements(errorType) {
			holder := reflect.New(reflect.TypeOf((*sdk.${name})(nil)).Elem())
			if errors.As(err, holder.Interface()) {
				matched(${q(name)}, holder)
			}
		}
	}`,
    )
    .join("\n");
  const predicateLines = shape.predicates.map((name) => `	out.Predicates[${q(name)}] = sdk.${name}(err)`).join("\n");
  return `// Code generated by bench (bench/criteria/go-sdk/goprobe.ts). DO NOT EDIT.

package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"reflect"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	sdk ${q(shape.module)}
)

var _ = strconv.Itoa
var _ = time.Second
var _ = url.Parse
var _ = strings.TrimSuffix
var _ = fmt.Sprint
var _ = http.MethodGet

var errorType = reflect.TypeOf((*error)(nil)).Elem()

type call struct {
	ID            string             \`json:"id"\`
	Service       string             \`json:"service"\`
	Method        string             \`json:"method"\`
	Args          []json.RawMessage  \`json:"args"\`
	BaseURL       string             \`json:"baseUrl"\`
	NoBaseURL     bool               \`json:"noBaseUrl"\`
	APIKey        *string            \`json:"apiKey"\`
	KeyFunc       []string           \`json:"keyFunc"\`
	MaxRetries    *int               \`json:"maxRetries"\`
	CtxTimeoutMs  int                \`json:"ctxTimeoutMs"\`
	CancelAfterMs int                \`json:"cancelAfterMs"\`
	Env           map[string]*string \`json:"env"\`
	Logger        bool               \`json:"logger"\`
	Headers       map[string]string  \`json:"headers"\`
	Binary        *binarySpec        \`json:"binary"\`
	Concurrency   int                \`json:"concurrency"\`
	Mode          string                     \`json:"mode"\`
	Pager         string                     \`json:"pager"\`
	Limit         int                        \`json:"limit"\`
	BodyType      string                     \`json:"bodyType"\`
	ParamsType    string                     \`json:"paramsType"\`
	Query         map[string]json.RawMessage \`json:"query"\`
	CallHeaders   map[string]json.RawMessage \`json:"callHeaders"\`
	Cookies       map[string]json.RawMessage \`json:"cookies"\`
	Body          json.RawMessage            \`json:"body"\`
	PerCall       *perCallSpec               \`json:"perCall"\`
	Timing        bool                       \`json:"timing"\`
	Capture       bool                       \`json:"capture"\`
	Deep          bool                       \`json:"deep"\`
}

type perCallSpec struct {
	MaxRetries     *int              \`json:"maxRetries"\`
	Headers        map[string]string \`json:"headers"\`
	IdempotencyKey *string           \`json:"idempotencyKey"\`
}

type responseOut struct {
	Status  int         \`json:"status,omitempty"\`
	Headers [][2]string \`json:"headers"\`
	Via     string      \`json:"via"\`
}

type binarySpec struct {
	Mode        string \`json:"mode"\`
	Size        int    \`json:"size"\`
	Filename    string \`json:"filename"\`
	ContentType string \`json:"contentType"\`
}

type errorOut struct {
	Type       string            \`json:"type"\`
	Error      string            \`json:"error"\`
	PlusV      string            \`json:"plusV"\`
	HashV      string            \`json:"hashV"\`
	Slog       string            \`json:"slog"\`
	IsDeadline bool              \`json:"isDeadline"\`
	IsCanceled bool              \`json:"isCanceled"\`
	Chain      []string          \`json:"chain"\`
	AsTypes    []string          \`json:"asTypes"\`
	Fields     map[string]string \`json:"fields"\`
	Predicates map[string]bool   \`json:"predicates"\`
	Methods    map[string]any    \`json:"methods"\`
}

type uploadOut struct {
	Field            string \`json:"field"\`
	FieldType        string \`json:"fieldType"\`
	FilenameField    string \`json:"filenameField,omitempty"\`
	ContentTypeField string \`json:"contentTypeField,omitempty"\`
	AllocBytes       uint64 \`json:"allocBytes"\`
}

type downloadOut struct {
	Type       string \`json:"type"\`
	Bytes      int    \`json:"bytes"\`
	Sha256     string \`json:"sha256"\`
	AllocBytes uint64 \`json:"allocBytes"\`
}

type concurrentOut struct {
	Calls      int    \`json:"calls"\`
	Errors     int    \`json:"errors"\`
	FirstError string \`json:"firstError,omitempty"\`
}

type result struct {
	ID         string         \`json:"id"\`
	ElapsedMs  float64        \`json:"elapsedMs"\`
	OK         bool           \`json:"ok"\`
	Setup      string         \`json:"setup,omitempty"\`
	Panic      string         \`json:"panic,omitempty"\`
	Err        *errorOut      \`json:"err,omitempty"\`
	Log        string         \`json:"log,omitempty"\`
	Notes      []string       \`json:"notes,omitempty"\`
	Value      string         \`json:"value,omitempty"\`
	ValueType  string         \`json:"valueType,omitempty"\`
	Upload     *uploadOut     \`json:"upload,omitempty"\`
	Download   *downloadOut   \`json:"download,omitempty"\`
	Concurrent *concurrentOut \`json:"concurrent,omitempty"\`
	ValueJSON      json.RawMessage            \`json:"valueJson,omitempty"\`
	Accessors      map[string]json.RawMessage \`json:"accessors,omitempty"\`
	Items          []json.RawMessage          \`json:"items,omitempty"\`
	Unsupported    string                     \`json:"unsupported,omitempty"\`
	ArgError       string                     \`json:"argError,omitempty"\`
	PerCallVia     map[string]string          \`json:"perCallVia,omitempty"\`
	PerCallMissing []string                   \`json:"perCallMissing,omitempty"\`
	Response       *responseOut               \`json:"response,omitempty"\`
	ValueFields    map[string]string          \`json:"valueFields,omitempty"\`
	Attempts       []attemptOut               \`json:"attempts,omitempty"\`
}

type attemptOut struct {
	StartMs float64 \`json:"startMs"\`
	EndMs   float64 \`json:"endMs"\`
}

// timing stamps each attempt the SDK sends, in this process, so the SDK's own waits between attempts
// are read without the recording server's clock.
type timing struct{ next http.RoundTripper }

var (
	clockMu    sync.Mutex
	clockStart = time.Now()
	clockLog   []attemptOut
)

func sinceStart() float64 { return float64(time.Since(clockStart).Microseconds()) / 1000 }

func (t *timing) RoundTrip(req *http.Request) (*http.Response, error) {
	next := t.next
	if next == nil {
		next = http.DefaultTransport
	}
	started := sinceStart()
	res, err := next.RoundTrip(req)
	clockMu.Lock()
	clockLog = append(clockLog, attemptOut{StartMs: started, EndMs: sinceStart()})
	clockMu.Unlock()
	return res, err
}

// rewrite sends every request to the base URL's scheme and host, keeping the path the SDK built.
type rewrite struct{ base *url.URL }

func (r *rewrite) RoundTrip(req *http.Request) (*http.Response, error) {
	out := req.Clone(req.Context())
	out.URL.Scheme = r.base.Scheme
	out.URL.Host = r.base.Host
	out.Host = r.base.Host
	if prefix := strings.TrimSuffix(r.base.Path, "/"); prefix != "" {
		out.URL.Path = prefix + out.URL.Path
		out.URL.RawPath = ""
	}
	return http.DefaultTransport.RoundTrip(out)
}

func pick(values []string, n *int) string {
	i := *n
	if i >= len(values) {
		i = len(values) - 1
	}
	*n = *n + 1
	return values[i]
}

${shape.construct.decls}
func construct(c call, logBuf *bytes.Buffer, keyCalls *int) (reflect.Value, string, []string) {
${shape.construct.body}}

func render(fv reflect.Value) string {
	if !fv.IsValid() {
		return ""
	}
	switch {
	case fv.Kind() == reflect.Slice && fv.Type().Elem().Kind() == reflect.Uint8:
		return string(fv.Bytes())
	case fv.Type().String() == "time.Duration":
		return strconv.FormatInt(int64(fv.Interface().(time.Duration)/time.Millisecond), 10) + "ms"
	case fv.Kind() == reflect.Pointer && fv.Type().Elem().Kind() == reflect.Slice && fv.Type().Elem().Elem().Kind() == reflect.Uint8:
		if fv.IsNil() {
			return ""
		}
		return string(fv.Elem().Bytes())
	}
	if !fv.CanInterface() {
		return ""
	}
	text := fmt.Sprintf("%v", fv.Interface())
	if fv.Kind() == reflect.Pointer && !fv.IsNil() && fv.Elem().Kind() != reflect.Struct {
		text = fmt.Sprintf("%v", fv.Elem().Interface())
	}
	if len(text) > 4000 {
		text = text[:4000]
	}
	return text
}

// fieldsOf renders the exported fields of an error struct, and of the structs it holds (an embedded
// resource, the *http.Response it carries), three levels deep, as "Outer.Inner.Field" names.
func fieldsOf(v reflect.Value) map[string]string {
	out := map[string]string{}
	collect(out, "", v, 1)
	return out
}

func collect(out map[string]string, prefix string, v reflect.Value, depth int) {
	if v.Kind() != reflect.Struct {
		return
	}
	for i := 0; i < v.NumField(); i++ {
		f := v.Type().Field(i)
		if !f.IsExported() || len(out) > 400 {
			continue
		}
		fv := v.Field(i)
		name := prefix + f.Name
		out[name] = render(fv)
		if depth >= 3 {
			continue
		}
		inner := fv
		for (inner.Kind() == reflect.Pointer || inner.Kind() == reflect.Interface) && !inner.IsNil() {
			inner = inner.Elem()
		}
		// A list of detail records (go-github's Errors []Error) is read through its first element.
		if inner.Kind() == reflect.Slice && inner.Len() > 0 && inner.Type().Elem().Kind() != reflect.Uint8 {
			first := inner.Index(0)
			for (first.Kind() == reflect.Pointer || first.Kind() == reflect.Interface) && !first.IsNil() {
				first = first.Elem()
			}
			if first.Kind() == reflect.Struct {
				collect(out, name+"[0].", first, depth+1)
			}
			continue
		}
		if inner.Kind() != reflect.Struct {
			continue
		}
		switch t := inner.Type().String(); {
		case t == "time.Time", t == "http.Request", strings.HasPrefix(t, "tls."), strings.HasPrefix(t, "url."):
			continue
		}
		collect(out, name+".", inner, depth+1)
	}
}

func methodsOf(v reflect.Value) map[string]any {
	out := map[string]any{}
	for _, name := range []string{"Retryable", "Temporary", "Timeout"} {
		m := v.MethodByName(name)
		if m.IsValid() && m.Type().NumIn() == 0 && m.Type().NumOut() == 1 && m.Type().Out(0).Kind() == reflect.Bool {
			out[name] = m.Call(nil)[0].Bool()
		}
	}
	return out
}

func describe(err error) *errorOut {
	out := &errorOut{Type: fmt.Sprintf("%T", err), Error: err.Error(), PlusV: fmt.Sprintf("%+v", err), HashV: fmt.Sprintf("%#v", err), Chain: []string{}, AsTypes: []string{}, Predicates: map[string]bool{}}
	var buf bytes.Buffer
	slog.New(slog.NewTextHandler(&buf, nil)).Error("probe", "err", err)
	out.Slog = buf.String()
	out.IsDeadline = errors.Is(err, context.DeadlineExceeded)
	out.IsCanceled = errors.Is(err, context.Canceled)
	for current := err; current != nil; current = errors.Unwrap(current) {
		out.Chain = append(out.Chain, fmt.Sprintf("%T", current))
		if len(out.Chain) > 12 {
			break
		}
	}
	matched := func(name string, target reflect.Value) {
		for _, seen := range out.AsTypes {
			if seen == name {
				return
			}
		}
		out.AsTypes = append(out.AsTypes, name)
		if out.Fields == nil {
			value := target
			for value.Kind() == reflect.Pointer && !value.IsNil() {
				value = value.Elem()
			}
			out.Fields = fieldsOf(value)
			out.Methods = methodsOf(target)
		}
	}
	_ = matched
${asBlocks}
${predicateLines}
	return out
}

func argValue(raw json.RawMessage, target reflect.Type) (reflect.Value, error) {
	holder := reflect.New(target)
	if err := json.Unmarshal(raw, holder.Interface()); err == nil {
		return holder.Elem(), nil
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		if err := json.Unmarshal([]byte(text), holder.Interface()); err == nil {
			return holder.Elem(), nil
		}
	}
	return reflect.Value{}, fmt.Errorf("cannot use %s as %s", string(raw), target)
}

// payload is a reader of size deterministic bytes that never holds them all; it also answers the
// interfaces SDKs read a file name and a content type from.
type payload struct {
	size, off   int
	name, ctype string
}

func (p *payload) Read(b []byte) (int, error) {
	if p.off >= p.size {
		return 0, io.EOF
	}
	n := 0
	for n < len(b) && p.off < p.size {
		b[n] = byte((p.off*31 + 7) % 251)
		n++
		p.off++
	}
	return n, nil
}
func (p *payload) Name() string        { return p.name }
func (p *payload) Filename() string    { return p.name }
func (p *payload) ContentType() string { return p.ctype }
func (p *payload) Close() error        { return nil }

var readerType = reflect.TypeOf((*io.Reader)(nil)).Elem()

func allocated() uint64 {
	var m runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&m)
	return m.TotalAlloc
}

// fillUpload sets the body struct's file field, name and content type for an upload.
func fillUpload(target reflect.Type, spec *binarySpec) (reflect.Value, *uploadOut, string) {
	elem := target
	if target.Kind() == reflect.Pointer {
		elem = target.Elem()
	}
	if elem.Kind() != reflect.Struct {
		return reflect.Value{}, nil, "the upload body is " + target.String() + ", not a struct"
	}
	holder := reflect.New(elem)
	out := &uploadOut{}
	for i := 0; i < elem.NumField(); i++ {
		f := elem.Field(i)
		if !f.IsExported() {
			continue
		}
		fv := holder.Elem().Field(i)
		lower := strings.ToLower(f.Name)
		switch {
		case out.Field == "" && f.Type.Kind() == reflect.Interface && f.Type.Implements(readerType) && reflect.TypeOf(&payload{}).Implements(f.Type):
			fv.Set(reflect.ValueOf(&payload{size: spec.Size, name: spec.Filename, ctype: spec.ContentType}))
			out.Field, out.FieldType = f.Name, f.Type.String()
		case out.Field == "" && f.Type.Kind() == reflect.Interface && reflect.TypeOf(&payload{}).Implements(f.Type) && strings.Contains(lower, "file"):
			fv.Set(reflect.ValueOf(&payload{size: spec.Size, name: spec.Filename, ctype: spec.ContentType}))
			out.Field, out.FieldType = f.Name, f.Type.String()
		case out.Field == "" && f.Type.Kind() == reflect.Slice && f.Type.Elem().Kind() == reflect.Uint8 && (strings.Contains(lower, "file") || strings.Contains(lower, "data") || strings.Contains(lower, "content")):
			data, _ := io.ReadAll(&payload{size: spec.Size})
			fv.SetBytes(data)
			out.Field, out.FieldType = f.Name, f.Type.String()
		case out.Field == "" && f.Type.Kind() == reflect.String && (lower == "file" || lower == "data" || lower == "content" || lower == "image" || lower == "video" || lower == "audio"):
			data, _ := io.ReadAll(&payload{size: spec.Size})
			fv.SetString(string(data))
			out.Field, out.FieldType = f.Name, f.Type.String()
		case (strings.Contains(lower, "filename") || lower == "name") && (f.Type.Kind() == reflect.String || f.Type.Kind() == reflect.Pointer && f.Type.Elem().Kind() == reflect.String):
			if f.Type.Kind() == reflect.String {
				fv.SetString(spec.Filename)
			} else {
				name := spec.Filename
				fv.Set(reflect.ValueOf(&name))
			}
			out.FilenameField = f.Name
		case (strings.Contains(lower, "contenttype") || strings.Contains(lower, "mime")) && (f.Type.Kind() == reflect.String || f.Type.Kind() == reflect.Pointer && f.Type.Elem().Kind() == reflect.String):
			if f.Type.Kind() == reflect.String {
				fv.SetString(spec.ContentType)
			} else {
				ctype := spec.ContentType
				fv.Set(reflect.ValueOf(&ctype))
			}
			out.ContentTypeField = f.Name
		}
	}
	if out.Field == "" {
		return reflect.Value{}, nil, "the upload body " + elem.String() + " has no io.Reader, []byte or file string field"
	}
	if target.Kind() == reflect.Pointer {
		return holder, out, ""
	}
	return holder.Elem(), out, ""
}

func readDownload(value reflect.Value) *downloadOut {
	out := &downloadOut{Type: value.Type().String()}
	var data []byte
	switch {
	case value.Type().Implements(readerType):
		if value.Kind() == reflect.Pointer && value.IsNil() || value.Kind() == reflect.Interface && value.IsNil() {
			return out
		}
		reader := value.Interface().(io.Reader)
		data, _ = io.ReadAll(reader)
		if closer, ok := reader.(io.Closer); ok {
			closer.Close()
		}
	case value.Kind() == reflect.Slice && value.Type().Elem().Kind() == reflect.Uint8:
		data = value.Bytes()
	case value.Kind() == reflect.String:
		data = []byte(value.String())
	case value.Kind() == reflect.Pointer && !value.IsNil() && value.Elem().Kind() == reflect.Slice && value.Elem().Type().Elem().Kind() == reflect.Uint8:
		data = value.Elem().Bytes()
	default:
		return out
	}
	sum := sha256.Sum256(data)
	out.Bytes, out.Sha256 = len(data), hex.EncodeToString(sum[:])
	return out
}

var (
	ctxType         = reflect.TypeOf((*context.Context)(nil)).Elem()
	headerType      = reflect.TypeOf(http.Header{})
	responsePtrType = reflect.TypeOf((*http.Response)(nil))
	skipAccessor    = regexp.MustCompile("^(Next|All|Close|Iter|Reset|Stop|Wait|Err|Clone|String|GoString|Error|Unwrap|Copy|Marshal|Read|Done|Set|Add|Get[A-Z]|Write|Do|With)")
)

// decodeLenient decodes raw into target, accepting "5" for a number or a bool and 5 for a string.
func decodeLenient(raw json.RawMessage, target any) error {
	err := json.Unmarshal(raw, target)
	if err == nil {
		return nil
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		if json.Unmarshal([]byte(text), target) == nil {
			return nil
		}
		return err
	}
	quoted, _ := json.Marshal(strings.TrimSpace(string(raw)))
	if json.Unmarshal(quoted, target) == nil {
		return nil
	}
	return err
}

// tagNames are the wire names a struct field declares: json, url, form, query, header or path tags.
func tagNames(f reflect.StructField) []string {
	out := []string{}
	for _, key := range []string{"json", "url", "form", "query", "header", "path"} {
		tag := f.Tag.Get(key)
		if i := strings.IndexByte(tag, ','); i >= 0 {
			tag = tag[:i]
		}
		if tag != "" && tag != "-" && tag != "*" {
			out = append(out, tag)
		}
	}
	return out
}

func squash(s string) string {
	return strings.NewReplacer("_", "", "-", "", ".", "").Replace(strings.ToLower(s))
}

// fieldFor finds the field a wire name lands in: a tag equal to "location.name" or to the name (headers
// without case), else with loose a field whose name equals it once case and separators are dropped.
// Embedded structs are searched too; a nil embedded pointer is allocated on the way.
func fieldFor(v reflect.Value, location, name string, loose bool) (reflect.Value, string) {
	t := v.Type()
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		for _, tag := range tagNames(f) {
			if tag == location+"."+name || tag == name || (location == "header" && strings.EqualFold(tag, name)) {
				return v.Field(i), f.Name
			}
		}
		if loose && !f.Anonymous && squash(f.Name) == squash(name) {
			return v.Field(i), f.Name
		}
	}
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if !f.Anonymous || !f.IsExported() {
			continue
		}
		inner := v.Field(i)
		if inner.Kind() == reflect.Pointer && inner.Type().Elem().Kind() == reflect.Struct {
			if inner.IsNil() {
				if !inner.CanSet() {
					continue
				}
				inner.Set(reflect.New(inner.Type().Elem()))
			}
			inner = inner.Elem()
		}
		if inner.Kind() != reflect.Struct {
			continue
		}
		if fv, path := fieldFor(inner, location, name, loose); fv.IsValid() {
			return fv, f.Name + "." + path
		}
	}
	return reflect.Value{}, ""
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// fillParams sets the params struct from the call's query, header and cookie values by wire name.
func fillParams(target reflect.Value, c call) string {
	groups := []struct {
		location string
		values   map[string]json.RawMessage
	}{{"query", c.Query}, {"header", c.CallHeaders}, {"cookie", c.Cookies}}
	for _, group := range groups {
		for _, key := range sortedKeys(group.values) {
			fv, _ := fieldFor(target, group.location, key, false)
			if !fv.IsValid() {
				fv, _ = fieldFor(target, group.location, key, true)
			}
			if !fv.IsValid() || !fv.CanSet() {
				return "the params struct " + target.Type().Name() + " has no field for " + group.location + " parameter " + key
			}
			if err := decodeLenient(group.values[key], fv.Addr().Interface()); err != nil {
				return group.location + " parameter " + key + ": " + err.Error()
			}
		}
	}
	return ""
}

// fillBody decodes the call's body into the body struct: by its json tags, else key by key through the
// same wire-name rule as params (a struct tagged only for form encoding).
func fillBody(holder reflect.Value, raw json.RawMessage) string {
	if err := json.Unmarshal(raw, holder.Interface()); err == nil {
		return ""
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return "body: " + err.Error()
	}
	for _, key := range sortedKeys(fields) {
		fv, _ := fieldFor(holder.Elem(), "body", key, false)
		if !fv.IsValid() {
			fv, _ = fieldFor(holder.Elem(), "body", key, true)
		}
		if !fv.IsValid() || !fv.CanSet() {
			return "the body struct " + holder.Elem().Type().Name() + " has no field for " + key
		}
		if err := decodeLenient(fields[key], fv.Addr().Interface()); err != nil {
			return "body field " + key + ": " + err.Error()
		}
	}
	return ""
}

func isIntKind(t reflect.Type) bool {
	if t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch t.Kind() {
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64, reflect.Uint, reflect.Uint32, reflect.Uint64:
		return true
	}
	return false
}

func isStringKind(t reflect.Type) bool {
	return t.Kind() == reflect.String || t.Kind() == reflect.Pointer && t.Elem().Kind() == reflect.String
}

// structField finds a settable field that passes test, searching embedded structs (allocating a nil one).
func structField(v reflect.Value, test func(reflect.StructField) bool) (reflect.Value, string) {
	t := v.Type()
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if f.IsExported() && !f.Anonymous && test(f) && v.Field(i).CanSet() {
			return v.Field(i), f.Name
		}
	}
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if !f.Anonymous || !f.IsExported() {
			continue
		}
		inner := v.Field(i)
		if inner.Kind() == reflect.Pointer && inner.Type().Elem().Kind() == reflect.Struct {
			if inner.IsNil() {
				if !inner.CanSet() {
					continue
				}
				inner.Set(reflect.New(inner.Type().Elem()))
			}
			inner = inner.Elem()
		}
		if inner.Kind() != reflect.Struct {
			continue
		}
		if fv, path := structField(inner, test); fv.IsValid() {
			return fv, f.Name + "." + path
		}
	}
	return reflect.Value{}, ""
}

func setScalar(fv reflect.Value, value any) {
	target := fv.Type()
	if target.Kind() == reflect.Pointer {
		holder := reflect.New(target.Elem())
		holder.Elem().Set(reflect.ValueOf(value).Convert(target.Elem()))
		fv.Set(holder)
		return
	}
	fv.Set(reflect.ValueOf(value).Convert(target))
}

// applyPerCallFields puts per-call settings the option funcs did not take into the call's params or
// body struct: an idempotency key field, an http.Header field, a retries field.
func applyPerCallFields(holders []reflect.Value, p *perCallSpec, via map[string]string) {
	for _, holder := range holders {
		v := holder.Elem()
		if p.MaxRetries != nil && via["maxRetries"] == "" {
			if fv, name := structField(v, func(f reflect.StructField) bool { return strings.Contains(strings.ToLower(f.Name), "retr") && isIntKind(f.Type) }); fv.IsValid() {
				setScalar(fv, *p.MaxRetries)
				via["maxRetries"] = "field " + v.Type().Name() + "." + name
			}
		}
		if len(p.Headers) > 0 && via["headers"] == "" {
			if fv, name := structField(v, func(f reflect.StructField) bool { return f.Type == headerType }); fv.IsValid() {
				header := http.Header{}
				for _, key := range sortedKeys(p.Headers) {
					header.Set(key, p.Headers[key])
				}
				fv.Set(reflect.ValueOf(header))
				via["headers"] = "field " + v.Type().Name() + "." + name
			}
		}
		if p.IdempotencyKey != nil && via["idempotencyKey"] == "" {
			if fv, name := structField(v, func(f reflect.StructField) bool { return strings.Contains(strings.ToLower(f.Name), "idempot") && isStringKind(f.Type) }); fv.IsValid() {
				setScalar(fv, *p.IdempotencyKey)
				via["idempotencyKey"] = "field " + v.Type().Name() + "." + name
			}
		}
	}
}

func headerPairs(h http.Header) [][2]string {
	out := [][2]string{}
	for _, name := range sortedKeys(h) {
		for _, value := range h[name] {
			out = append(out, [2]string{strings.ToLower(name), value})
		}
	}
	return out
}

// findResponse looks for the HTTP response a result carries: an *http.Response, a struct holding an
// http.Header, or an accessor (LastResponse(), Response()) that returns one, three levels deep.
func findResponse(v reflect.Value, path string, depth int) *responseOut {
	if !v.IsValid() || depth > 4 {
		return nil
	}
	if (v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface) && v.IsNil() {
		return nil
	}
	if v.Type() == responsePtrType {
		r := v.Interface().(*http.Response)
		return &responseOut{Status: r.StatusCode, Headers: headerPairs(r.Header), Via: path}
	}
	for _, name := range []string{"LastResponse", "Response", "RawResponse", "HTTPResponse"} {
		m := v.MethodByName(name)
		if m.IsValid() && m.Type().NumIn() == 0 && m.Type().NumOut() == 1 {
			var got reflect.Value
			func() {
				defer func() { _ = recover() }()
				got = m.Call(nil)[0]
			}()
			if found := findResponse(got, path+"."+name+"()", depth+1); found != nil {
				return found
			}
		}
	}
	for v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface {
		v = v.Elem()
	}
	if v.Kind() != reflect.Struct {
		return nil
	}
	t := v.Type()
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if f.IsExported() && f.Type == headerType {
			out := &responseOut{Headers: headerPairs(v.Field(i).Interface().(http.Header)), Via: path + "." + f.Name}
			if status := v.FieldByName("StatusCode"); status.IsValid() && status.Kind() == reflect.Int {
				out.Status = int(status.Int())
			}
			return out
		}
	}
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		switch f.Type.Kind() {
		case reflect.Pointer, reflect.Interface, reflect.Struct:
			if found := findResponse(v.Field(i), path+"."+f.Name, depth+1); found != nil {
				return found
			}
		}
	}
	return nil
}

func encodeItem(v reflect.Value) json.RawMessage {
	if !v.IsValid() || !v.CanInterface() {
		return json.RawMessage("null")
	}
	data, err := json.Marshal(v.Interface())
	if err != nil {
		quoted, _ := json.Marshal("unencodable: " + err.Error())
		return quoted
	}
	if len(data) > 64<<10 {
		quoted, _ := json.Marshal(string(data[:64<<10]))
		return quoted
	}
	return data
}

// accessorsOf calls the zero-argument getters of a value whose JSON shows nothing (a pager object with
// unexported fields): Data(), Meta(), HasMore(), LastResponse().
func accessorsOf(v reflect.Value) map[string]json.RawMessage {
	out := map[string]json.RawMessage{}
	if !v.IsValid() || (v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface) && v.IsNil() {
		return out
	}
	t := v.Type()
	for i := 0; i < t.NumMethod(); i++ {
		m := t.Method(i)
		if m.Type.NumIn() != 1 || m.Type.NumOut() != 1 || skipAccessor.MatchString(m.Name) {
			continue
		}
		result := m.Type.Out(0)
		if result.Kind() == reflect.Func || result.Kind() == reflect.Chan || result == errorType {
			continue
		}
		var got reflect.Value
		func() {
			defer func() { _ = recover() }()
			got = v.Method(i).Call(nil)[0]
		}()
		if got.IsValid() && got.CanInterface() {
			if data, err := json.Marshal(got.Interface()); err == nil && len(data) < 1<<20 {
				out[m.Name+"()"] = data
			}
		}
	}
	return out
}

func isSeq(t reflect.Type) bool {
	if t.Kind() != reflect.Func || t.NumIn() != 1 || t.NumOut() != 0 {
		return false
	}
	yield := t.In(0)
	return yield.Kind() == reflect.Func && (yield.NumIn() == 1 || yield.NumIn() == 2) && yield.NumOut() == 1 && yield.Out(0).Kind() == reflect.Bool
}

// seqOf is the item sequence a result gives: itself, or what its All(ctx), All(), Iter() or Seq() returns.
func seqOf(v reflect.Value, ctx context.Context) reflect.Value {
	if !v.IsValid() || (v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface || v.Kind() == reflect.Func) && v.IsNil() {
		return reflect.Value{}
	}
	if isSeq(v.Type()) {
		return v
	}
	for _, name := range []string{"All", "Iter", "Seq", "Items"} {
		m := v.MethodByName(name)
		if !m.IsValid() || m.Type().NumOut() != 1 || !isSeq(m.Type().Out(0)) {
			continue
		}
		if m.Type().NumIn() == 0 {
			return m.Call(nil)[0]
		}
		if m.Type().NumIn() == 1 && m.Type().In(0) == ctxType {
			return m.Call([]reflect.Value{reflect.ValueOf(ctx)})[0]
		}
	}
	return reflect.Value{}
}

func walkSeq(seq reflect.Value, limit int) ([]json.RawMessage, error) {
	items := []json.RawMessage{}
	if limit <= 0 {
		return items, nil
	}
	var iterErr error
	yield := reflect.MakeFunc(seq.Type().In(0), func(args []reflect.Value) []reflect.Value {
		if len(args) == 2 && args[1].IsValid() && !args[1].IsNil() {
			iterErr = args[1].Interface().(error)
			return []reflect.Value{reflect.ValueOf(false)}
		}
		items = append(items, encodeItem(args[0]))
		return []reflect.Value{reflect.ValueOf(len(items) < limit)}
	})
	seq.Call([]reflect.Value{yield})
	return items, iterErr
}

// isNextIterator: Next() bool and Current() T, the shape of a pull iterator or an SSE stream.
func isNextIterator(v reflect.Value) bool {
	if !v.IsValid() || (v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface) && v.IsNil() {
		return false
	}
	next := v.MethodByName("Next")
	current := v.MethodByName("Current")
	return next.IsValid() && current.IsValid() && next.Type().NumIn() == 0 && next.Type().NumOut() == 1 && next.Type().Out(0).Kind() == reflect.Bool && current.Type().NumIn() == 0 && current.Type().NumOut() == 1
}

func walkNext(it reflect.Value, limit int) ([]json.RawMessage, error) {
	items := []json.RawMessage{}
	defer func() {
		if closer := it.MethodByName("Close"); closer.IsValid() && closer.Type().NumIn() == 0 {
			closer.Call(nil)
		}
	}()
	next := it.MethodByName("Next")
	current := it.MethodByName("Current")
	for len(items) < limit && next.Call(nil)[0].Bool() {
		items = append(items, encodeItem(current.Call(nil)[0]))
	}
	if errMethod := it.MethodByName("Err"); errMethod.IsValid() && errMethod.Type().NumIn() == 0 && errMethod.Type().NumOut() == 1 {
		if out := errMethod.Call(nil); out[0].IsValid() && !out[0].IsNil() {
			if err, ok := out[0].Interface().(error); ok {
				return items, err
			}
		}
	}
	return items, nil
}

// pendingErr is the error a pager object holds after its constructor fetched a page (a V1List.Err()).
func pendingErr(v reflect.Value) error {
	if !v.IsValid() || (v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface) && v.IsNil() {
		return nil
	}
	m := v.MethodByName("Err")
	if !m.IsValid() || m.Type().NumIn() != 0 || m.Type().NumOut() != 1 || m.Type().Out(0) != errorType {
		return nil
	}
	out := m.Call(nil)[0]
	if out.IsNil() {
		return nil
	}
	return out.Interface().(error)
}

${shape.perCall ?? "func perCallOpts(elem string, p *perCallSpec, resp **http.Response) ([]reflect.Value, map[string]string) {\n\treturn nil, map[string]string{}\n}\n"}

func run(c call) (res result) {
	res.ID = c.ID
	clockMu.Lock()
	clockStart, clockLog = time.Now(), nil
	clockMu.Unlock()
	defer func() {
		if c.Timing {
			clockMu.Lock()
			res.Attempts = append([]attemptOut(nil), clockLog...)
			clockMu.Unlock()
		}
	}()
	for name, value := range c.Env {
		if value == nil {
			_ = os.Unsetenv(name)
		} else {
			_ = os.Setenv(name, *value)
		}
	}
	var logBuf bytes.Buffer
	calls := 0
	defer func() { res.Log = logBuf.String() }()
	var client reflect.Value
	func() {
		defer func() {
			if p := recover(); p != nil {
				res.Setup = fmt.Sprint("the constructor panicked: ", p)
			}
		}()
		var setup string
		client, setup, res.Notes = construct(c, &logBuf, &calls)
		if setup != "" {
			res.Setup = setup
		}
	}()
	if res.Setup != "" {
		return res
	}
	holder := client
	if holder.Kind() == reflect.Pointer {
		holder = holder.Elem()
	}
	svc := holder.FieldByName(c.Service)
	if !svc.IsValid() {
		res.Setup = "the client has no field " + c.Service
		return res
	}
	name := c.Method
	if c.Pager != "" && (c.Mode == "iterate" || c.Mode == "construct") {
		name = c.Pager
	}
	method := svc.MethodByName(name)
	if !method.IsValid() && svc.CanAddr() {
		method = svc.Addr().MethodByName(name)
	}
	if !method.IsValid() {
		res.Setup = c.Service + " has no method " + name
		return res
	}
	t := method.Type()
	if t.NumIn() == 0 || t.In(0).String() != "context.Context" {
		res.Setup = c.Service + "." + name + " does not take a context.Context first"
		return res
	}
	// A pager takes the list's params but never its body.
	withBody := name == c.Method
	// build returns the arguments and the structs it filled, or a setup problem (bench cannot call it),
	// or an argument problem (a value of the call has no place in the method's parameters). It shares
	// nothing between calls, so the race probe can build in many goroutines at once.
	build := func(ctx context.Context) ([]reflect.Value, []reflect.Value, string, string) {
		var structs []reflect.Value
		in := []reflect.Value{reflect.ValueOf(ctx)}
		next := 0
		fixed := t.NumIn()
		if t.IsVariadic() {
			fixed--
		}
		uploaded := false
		hasBody := withBody && len(c.Body) > 0 && string(c.Body) != "null"
		hasParams := len(c.Query)+len(c.CallHeaders)+len(c.Cookies) > 0
		bodyUsed, paramsUsed := false, false
		for i := 1; i < fixed; i++ {
			target := t.In(i)
			if (target.Kind() == reflect.String || target.Kind() == reflect.Int || target.Kind() == reflect.Int64 || target.Kind() == reflect.Int32) && next < len(c.Args) {
				value, err := argValue(c.Args[next], target)
				if err != nil {
					return nil, nil, err.Error(), ""
				}
				in = append(in, value)
				next++
				continue
			}
			if c.Binary != nil && c.Binary.Mode == "upload" && !uploaded {
				if target == readerType || target.Kind() == reflect.Interface && reflect.TypeOf(&payload{}).Implements(target) {
					in = append(in, reflect.ValueOf(&payload{size: c.Binary.Size, name: c.Binary.Filename, ctype: c.Binary.ContentType}))
					res.Upload = &uploadOut{Field: "(argument)", FieldType: target.String()}
					uploaded = true
					continue
				}
				elem := target
				if elem.Kind() == reflect.Pointer {
					elem = elem.Elem()
				}
				if elem.Kind() == reflect.Struct {
					value, out, problem := fillUpload(target, c.Binary)
					if problem == "" {
						in = append(in, value)
						res.Upload = out
						uploaded = true
						continue
					}
				}
			}
			elem := target
			if elem.Kind() == reflect.Pointer {
				elem = elem.Elem()
			}
			if elem.Kind() == reflect.Struct {
				role := ""
				switch {
				case c.BodyType != "" && elem.Name() == c.BodyType && !bodyUsed:
					role = "body"
				case c.ParamsType != "" && elem.Name() == c.ParamsType && !paramsUsed:
					role = "params"
				case c.BodyType == "" && hasBody && !bodyUsed:
					role = "body"
				case c.ParamsType == "" && hasParams && !paramsUsed && elem.Name() != c.BodyType:
					role = "params"
				}
				if !(role == "body" && hasBody) && !(role == "params" && hasParams) && c.PerCall == nil {
					in = append(in, reflect.Zero(target))
					continue
				}
				h := reflect.New(elem)
				if role == "body" && hasBody {
					if problem := fillBody(h, c.Body); problem != "" {
						return nil, nil, "", problem
					}
					bodyUsed = true
				}
				if role == "params" && hasParams {
					if problem := fillParams(h.Elem(), c); problem != "" {
						return nil, nil, "", problem
					}
					paramsUsed = true
				}
				structs = append(structs, h)
				if target.Kind() == reflect.Pointer {
					in = append(in, h)
				} else {
					in = append(in, h.Elem())
				}
				continue
			}
			in = append(in, reflect.Zero(target))
		}
		if c.Binary != nil && c.Binary.Mode == "upload" && !uploaded {
			return nil, nil, c.Service + "." + name + " takes no io.Reader, []byte or file field to upload from", ""
		}
		if hasBody && !bodyUsed {
			return nil, nil, "", c.Service + "." + name + " takes no body argument for the call's body"
		}
		if hasParams && !paramsUsed {
			return nil, nil, "", c.Service + "." + name + " takes no params struct for the call's query, header or cookie values"
		}
		return in, structs, "", ""
	}
	// Per-call settings: the method's own option funcs first, then fields of its params or body struct.
	var respHolder *http.Response
	var opts []reflect.Value
	perCall := func(structs []reflect.Value) {
		via := map[string]string{}
		if t.IsVariadic() {
			var respPtr **http.Response
			if c.Capture {
				respPtr = &respHolder
			}
			opts, via = perCallOpts(t.In(t.NumIn()-1).Elem().String(), c.PerCall, respPtr)
		}
		if c.PerCall != nil {
			applyPerCallFields(structs, c.PerCall, via)
			if c.PerCall.MaxRetries != nil && via["maxRetries"] == "" {
				res.PerCallMissing = append(res.PerCallMissing, "maxRetries")
			}
			if len(c.PerCall.Headers) > 0 && via["headers"] == "" {
				res.PerCallMissing = append(res.PerCallMissing, "headers")
			}
			if c.PerCall.IdempotencyKey != nil && via["idempotencyKey"] == "" {
				res.PerCallMissing = append(res.PerCallMissing, "idempotencyKey")
			}
		}
		if len(via) > 0 {
			res.PerCallVia = via
		}
	}
	invoke := func(in []reflect.Value) (outs []reflect.Value, panicked string) {
		defer func() {
			if p := recover(); p != nil {
				panicked = fmt.Sprint(p)
			}
		}()
		if t.IsVariadic() {
			slice := reflect.MakeSlice(t.In(t.NumIn()-1), 0, len(opts))
			for _, opt := range opts {
				slice = reflect.Append(slice, opt)
			}
			return method.CallSlice(append(in, slice)), ""
		}
		return method.Call(in), ""
	}
	errorOf := func(outs []reflect.Value) error {
		if len(outs) == 0 {
			return nil
		}
		last := outs[len(outs)-1]
		if last.Type().Implements(errorType) && !last.IsNil() {
			return last.Interface().(error)
		}
		return nil
	}
	if c.Concurrency > 0 {
		var wg sync.WaitGroup
		var mu sync.Mutex
		out := &concurrentOut{Calls: c.Concurrency}
		start := time.Now()
		for i := 0; i < c.Concurrency; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				in, _, problem, argProblem := build(context.Background())
				var err error
				if problem != "" || argProblem != "" {
					err = errors.New(problem + argProblem)
				} else {
					outs, panicked := invoke(in)
					if panicked != "" {
						err = errors.New("panic: " + panicked)
					} else {
						err = errorOf(outs)
					}
				}
				if err != nil {
					mu.Lock()
					out.Errors++
					if out.FirstError == "" {
						out.FirstError = err.Error()
					}
					mu.Unlock()
				}
			}()
		}
		wg.Wait()
		res.ElapsedMs = float64(time.Since(start).Microseconds()) / 1000
		res.Concurrent = out
		res.OK = out.Errors == 0
		return res
	}
	ctx := context.Background()
	var cancel context.CancelFunc = func() {}
	if c.CtxTimeoutMs > 0 {
		ctx, cancel = context.WithTimeout(ctx, time.Duration(c.CtxTimeoutMs)*time.Millisecond)
	} else if c.CancelAfterMs > 0 {
		ctx, cancel = context.WithCancel(ctx)
		timer := time.AfterFunc(time.Duration(c.CancelAfterMs)*time.Millisecond, cancel)
		defer timer.Stop()
	}
	defer cancel()
	in, structs, problem, argProblem := build(ctx)
	if problem != "" {
		res.Setup = problem
		return res
	}
	if argProblem != "" {
		res.ArgError = argProblem
		return res
	}
	perCall(structs)
	limit := c.Limit
	if limit <= 0 {
		limit = 10000
	}
	before := uint64(0)
	if c.Binary != nil {
		before = allocated()
	}
	start := time.Now()
	outs, panicked := invoke(in)
	if c.Binary != nil {
		spent := allocated() - before
		if res.Upload != nil {
			res.Upload.AllocBytes = spent
		}
		if c.Binary.Mode == "download" && panicked == "" && len(outs) > 1 {
			res.Download = readDownload(outs[0])
			res.Download.AllocBytes = spent
		}
	}
	if panicked != "" {
		res.ElapsedMs = float64(time.Since(start).Microseconds()) / 1000
		res.Panic = panicked
		return res
	}
	if len(outs) == 0 {
		res.ElapsedMs = float64(time.Since(start).Microseconds()) / 1000
		return res
	}
	callErr := errorOf(outs)
	values := outs
	if last := outs[len(outs)-1]; last.Type().Implements(errorType) {
		values = outs[:len(outs)-1]
	}
	var first reflect.Value
	if len(values) > 0 {
		first = values[0]
	}
	switch c.Mode {
	case "construct":
		res.ElapsedMs = float64(time.Since(start).Microseconds()) / 1000
		if callErr != nil {
			res.Err = describe(callErr)
			return res
		}
		res.OK = true
		return res
	case "iterate", "stream":
		if callErr != nil {
			res.ElapsedMs = float64(time.Since(start).Microseconds()) / 1000
			res.Err = describe(callErr)
			return res
		}
		var items []json.RawMessage
		var iterErr error
		var seq reflect.Value
		if c.Mode == "iterate" {
			seq = seqOf(first, ctx)
		}
		if seq.IsValid() {
			items, iterErr = walkSeq(seq, limit)
		} else if isNextIterator(first) {
			items, iterErr = walkNext(first, limit)
		} else {
			shape := "nothing"
			if first.IsValid() {
				shape = first.Type().String()
			}
			if c.Mode == "iterate" {
				res.Unsupported = c.Service + "." + name + " returns " + shape + ", which is no iterator (no iter.Seq2, no All(ctx) and no Next/Current)"
			} else {
				res.Unsupported = c.Service + "." + name + " returns " + shape + ", which is no stream (no Next/Current)"
			}
			res.ElapsedMs = float64(time.Since(start).Microseconds()) / 1000
			return res
		}
		res.ElapsedMs = float64(time.Since(start).Microseconds()) / 1000
		res.Items = items
		if iterErr != nil {
			res.Err = describe(iterErr)
			return res
		}
		res.OK = true
		return res
	}
	res.ElapsedMs = float64(time.Since(start).Microseconds()) / 1000
	if first.IsValid() && c.Binary == nil {
		res.ValueType = first.Type().String()
		if first.CanInterface() {
			if data, err := json.Marshal(first.Interface()); err == nil {
				text := string(data)
				if len(data) < 2<<20 {
					res.ValueJSON = data
				}
				if len(text) > 4000 {
					text = text[:4000]
				}
				res.Value = text
				if text == "{}" || text == "null" {
					if accessors := accessorsOf(first); len(accessors) > 0 {
						res.Accessors = accessors
					}
				}
			} else if accessors := accessorsOf(first); len(accessors) > 0 {
				res.Accessors = accessors
			}
		}
	}
	if c.Deep && first.IsValid() {
		inner := first
		for (inner.Kind() == reflect.Pointer || inner.Kind() == reflect.Interface) && !inner.IsNil() {
			inner = inner.Elem()
		}
		if inner.Kind() == reflect.Struct {
			res.ValueFields = fieldsOf(inner)
		}
		if accessors := accessorsOf(first); len(accessors) > 0 {
			res.Accessors = accessors
		}
	}
	// A pager object that fetched its first page while being built holds that page's error.
	if callErr == nil {
		callErr = pendingErr(first)
	}
	if c.Capture {
		if respHolder != nil {
			res.Response = &responseOut{Status: respHolder.StatusCode, Headers: headerPairs(respHolder.Header), Via: "per-call option " + res.PerCallVia["response"]}
		} else {
			for index, value := range values {
				if found := findResponse(value, "result "+strconv.Itoa(index+1), 0); found != nil {
					res.Response = found
					break
				}
			}
		}
	}
	if callErr != nil {
		res.Err = describe(callErr)
		return res
	}
	res.OK = true
	return res
}

func main() {
	var input struct {
		Probes []call \`json:"probes"\`
	}
	if err := json.NewDecoder(bufio.NewReader(os.Stdin)).Decode(&input); err != nil {
		fmt.Fprintln(os.Stderr, "probe input:", err)
		os.Exit(2)
	}
	enc := json.NewEncoder(os.Stdout)
	for _, c := range input.Probes {
		_ = enc.Encode(run(c))
	}
}
`;
}
