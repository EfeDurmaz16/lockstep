// Command vectorhost is the "runtime" subject host of Lockstep's shared
// behavior vectors (design-pr6 5.13). It speaks the wirekit NDJSON protocol
// on stdin and stdout (hello, load, call, close) and calls the Go runtime
// directly with each operation's descriptor, with no generated code between
// them, so the runtime is proven before an emitter exists.
//
// load.entry is a descriptors file in the descriptors.lock.json shape;
// load.client.options.spec and .target pick specs[spec][target]. Every
// binding is of kind adapter: the host resolves the operation from the
// descriptors itself.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	goruntime "runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"lockstep.local/runtime/internal/runtime"
)

const maxItems = 10000

// maxSafeInteger is the largest integer a float64 (the runner's JSON
// reader) holds exactly.
const maxSafeInteger = 1<<53 - 1

var (
	proto    = bufio.NewWriter(os.Stdout)
	startEnv = os.Environ()
)

type message struct {
	V       int                        `json:"v"`
	ID      *int64                     `json:"id"`
	Type    string                     `json:"type"`
	Entry   string                     `json:"entry"`
	BaseURL string                     `json:"baseUrl"`
	Creds   map[string]string          `json:"credentials"`
	Env     map[string]*string         `json:"env"`
	Client  *struct{ Options jsonMap } `json:"client"`
	OpKey   string                     `json:"opKey"`
	CallID  string                     `json:"callId"`
	Args    *struct {
		Path    jsonMap         `json:"path"`
		Query   jsonMap         `json:"query"`
		Headers map[string]any  `json:"headers"`
		Cookies jsonMap         `json:"cookies"`
		Body    json.RawMessage `json:"body"`
	} `json:"args"`
	Mode    string       `json:"mode"`
	Limit   *int         `json:"limit"`
	Options *callOptions `json:"options"`
}

type jsonMap = map[string]any

type callOptions struct {
	IdempotencyKey *string           `json:"idempotencyKey"`
	MaxRetries     *int              `json:"maxRetries"`
	TimeoutMs      *float64          `json:"timeoutMs"`
	Headers        map[string]string `json:"headers"`
}

// state is what the last successful load built.
type state struct {
	constants  runtime.Constants
	client     *runtime.Client
	constructE error
	operations map[string]*runtime.Operation
}

var current *state

func send(reply map[string]any) {
	data, err := json.Marshal(reply)
	if err != nil {
		data, _ = json.Marshal(map[string]any{"v": 1, "id": reply["id"], "type": "error", "code": "host-crash", "message": "unencodable reply: " + err.Error()})
	}
	_, _ = proto.Write(data)
	_ = proto.WriteByte('\n')
	_ = proto.Flush()
}

func reply(id int64, kind string, fields map[string]any) {
	out := map[string]any{"v": 1, "id": id, "type": kind}
	for key, value := range fields {
		out[key] = value
	}
	send(out)
}

func decodeStrict(data []byte, out any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	return dec.Decode(out)
}

func applyEnv(env map[string]*string) {
	os.Clearenv()
	for _, pair := range startEnv {
		if name, value, ok := strings.Cut(pair, "="); ok && name != "" {
			_ = os.Setenv(name, value)
		}
	}
	for name, value := range env {
		if value == nil {
			_ = os.Unsetenv(name)
		} else {
			_ = os.Setenv(name, *value)
		}
	}
}

type lockFile struct {
	Specs map[string]map[string]struct {
		Constants  json.RawMessage            `json:"constants"`
		Operations map[string]json.RawMessage `json:"operations"`
	} `json:"specs"`
}

func load(m *message) (*state, int, error) {
	data, err := os.ReadFile(m.Entry)
	if err != nil {
		return nil, 0, err
	}
	var lock lockFile
	if err := json.Unmarshal(data, &lock); err != nil {
		return nil, 0, fmt.Errorf("the descriptors file does not parse: %w", err)
	}
	options := jsonMap{}
	if m.Client != nil && m.Client.Options != nil {
		options = m.Client.Options
	}
	spec, _ := options["spec"].(string)
	target, _ := options["target"].(string)
	if target == "" {
		target = "go"
	}
	entry, ok := lock.Specs[spec][target]
	if !ok {
		return nil, 0, fmt.Errorf("the descriptors file has no %s descriptors for spec %q", target, spec)
	}
	st := &state{operations: map[string]*runtime.Operation{}}
	dec := json.NewDecoder(bytes.NewReader(entry.Constants))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&st.constants); err != nil {
		return nil, 0, fmt.Errorf("the kit constants do not fit runtime.Constants: %w", err)
	}
	for key, raw := range entry.Operations {
		op, err := operationOf(raw)
		if err != nil {
			return nil, 0, fmt.Errorf("descriptor %s: %w", key, err)
		}
		st.operations[key] = op
	}
	applyEnv(m.Env)
	opts := []runtime.Option{runtime.WithBaseURL(m.BaseURL)}
	clientOpts, err := clientOptions(options)
	if err != nil {
		return nil, 0, err
	}
	opts = append(opts, credentialOptions(m.Creds)...)
	opts = append(opts, clientOpts...)
	st.client, st.constructE = runtime.New(st.constants, opts...)
	return st, len(st.operations), nil
}

func credentialOptions(creds map[string]string) []runtime.Option {
	names := make([]string, 0, len(creds))
	for name := range creds {
		names = append(names, name)
	}
	sort.Strings(names)
	var opts []runtime.Option
	if creds["clientId"] != "" || creds["clientSecret"] != "" {
		opts = append(opts, runtime.WithClientCredentials(creds["clientId"], creds["clientSecret"]))
	}
	for _, name := range names {
		switch name {
		case "apiKey", "token":
			opts = append(opts, runtime.WithAPIKey(creds[name]))
		case "clientId", "clientSecret":
		default:
			opts = append(opts, runtime.WithCredential(name, creds[name]))
		}
	}
	return opts
}

// clientOptions maps the neutral constructor options of a vector.
func clientOptions(options jsonMap) ([]runtime.Option, error) {
	var opts []runtime.Option
	keys := make([]string, 0, len(options))
	for key := range options {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		value := options[key]
		switch key {
		case "spec", "target":
		case "maxRetries":
			n, err := integer(value)
			if err != nil {
				return nil, fmt.Errorf("client option maxRetries: %w", err)
			}
			opts = append(opts, runtime.WithMaxRetries(n))
		case "timeoutMs":
			n, err := integer(value)
			if err != nil {
				return nil, fmt.Errorf("client option timeoutMs: %w", err)
			}
			opts = append(opts, runtime.WithTimeout(time.Duration(n)*time.Millisecond))
		case "defaultHeaders":
			headers, _ := value.(jsonMap)
			for _, name := range sortedNames(headers) {
				if text, ok := headers[name].(string); ok {
					opts = append(opts, runtime.WithHeader(name, text))
				} else if headers[name] == nil {
					opts = append(opts, runtime.WithoutHeader(name))
				}
			}
		case "defaultQuery":
			query, _ := value.(jsonMap)
			for _, name := range sortedNames(query) {
				opts = append(opts, runtime.WithQuery(name, fmt.Sprint(query[name])))
			}
		case "apiVersion":
			text, _ := value.(string)
			opts = append(opts, runtime.WithAPIVersion(text))
		case "logLevel":
		default:
			return nil, fmt.Errorf("the Go vector host does not map the client option %s", key)
		}
	}
	return opts, nil
}

func sortedNames(values jsonMap) []string {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func integer(value any) (int, error) {
	switch v := value.(type) {
	case json.Number:
		f, err := v.Float64()
		return int(f), err
	case float64:
		return int(v), nil
	}
	return 0, fmt.Errorf("%v is not a number", value)
}

// file turns the vectors' { "$file": { base64, filename?, contentType?, as } }
// convention into the runtime's input: a runtime.File, []byte or a stream.
func file(value any) (any, bool, error) {
	object, ok := value.(jsonMap)
	if !ok {
		return value, false, nil
	}
	spec, ok := object["$file"].(jsonMap)
	if !ok || len(object) != 1 {
		return value, false, nil
	}
	encoded, _ := spec["base64"].(string)
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, true, fmt.Errorf("$file.base64: %w", err)
	}
	name, _ := spec["filename"].(string)
	contentType, _ := spec["contentType"].(string)
	switch spec["as"] {
	case "bytes":
		if name == "" && contentType == "" {
			return data, true, nil
		}
		return runtime.File{Reader: bytes.NewReader(data), Name: name, ContentType: contentType}, true, nil
	case "stream":
		// A reader that is not in memory: the runtime must stream it.
		return runtime.File{Reader: io.MultiReader(bytes.NewReader(data)), Name: name, ContentType: contentType}, true, nil
	default:
		return runtime.File{Reader: bytes.NewReader(data), Name: name, ContentType: contentType}, true, nil
	}
}

func bodyOf(raw json.RawMessage) (any, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, nil
	}
	var body any
	if err := decodeStrict(raw, &body); err != nil {
		return nil, err
	}
	if converted, isFile, err := file(body); isFile || err != nil {
		return converted, err
	}
	object, ok := body.(jsonMap)
	if !ok {
		return body, nil
	}
	out := jsonMap{}
	for key, value := range object {
		converted, _, err := file(value)
		if err != nil {
			return nil, err
		}
		out[key] = converted
	}
	return out, nil
}

func hostFailure(text, className string) map[string]any {
	return map[string]any{"kind": "error", "error": map[string]any{"className": className, "isSdkError": false, "message": text}}
}

// typedError reports err the way the vectors read it: className is the
// contract's name for the error kind, the predicate that reports it.
func typedError(st *state, err error) map[string]any {
	className := fmt.Sprintf("%T", err)
	if kind := runtime.KindOf(err); kind != "" {
		if name := st.constants.Contract.ErrorName(kind); name != "" {
			className = name
		}
	}
	out := map[string]any{"className": className, "isSdkError": true, "message": err.Error()}
	var apiErr *runtime.APIError
	if errors.As(err, &apiErr) {
		if apiErr.StatusCode > 0 {
			out["status"] = apiErr.StatusCode
			out["retryable"] = apiErr.Retryable
		}
		if apiErr.Code != "" {
			out["code"] = apiErr.Code
		}
		if apiErr.RequestID != "" {
			out["requestId"] = apiErr.RequestID
		}
		if len(apiErr.Body) > 0 {
			out["bodyBase64"] = base64.StdEncoding.EncodeToString(apiErr.Body)
		}
	}
	return map[string]any{"kind": "error", "error": out}
}

// hostValue makes a decoded value safe for the runner's JSON reader: bytes
// become { base64 }, and an integer outside the range a float64 holds
// exactly becomes its decimal string, so no digit is lost.
func hostValue(value any) any {
	switch v := value.(type) {
	case []byte:
		return map[string]any{"base64": base64.StdEncoding.EncodeToString(v)}
	case json.Number:
		text := v.String()
		if !strings.ContainsAny(text, ".eE") {
			n, err := strconv.ParseInt(text, 10, 64)
			if err != nil || n > maxSafeInteger || n < -maxSafeInteger {
				return text
			}
		}
		return v
	case jsonMap:
		out := make(jsonMap, len(v))
		for key, item := range v {
			out[key] = hostValue(item)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = hostValue(item)
		}
		return out
	}
	return value
}

func callOpts(options *callOptions) []runtime.Option {
	var opts []runtime.Option
	if options == nil {
		return opts
	}
	if options.IdempotencyKey != nil {
		opts = append(opts, runtime.WithIdempotencyKey(*options.IdempotencyKey))
	}
	if options.MaxRetries != nil {
		opts = append(opts, runtime.WithMaxRetries(*options.MaxRetries))
	}
	if options.TimeoutMs != nil {
		opts = append(opts, runtime.WithTimeout(time.Duration(*options.TimeoutMs*float64(time.Millisecond))))
	}
	for _, name := range sortedStrings(options.Headers) {
		opts = append(opts, runtime.WithHeader(name, options.Headers[name]))
	}
	return opts
}

func sortedStrings(values map[string]string) []string {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func call(m *message) (map[string]any, string, string) {
	st := current
	op, ok := st.operations[m.OpKey]
	if !ok {
		return nil, "unknown-op", "no descriptor for " + m.OpKey
	}
	if st.constructE != nil {
		return typedError(st, st.constructE), "", ""
	}
	in := runtime.Input{}
	if m.Args != nil {
		for _, field := range op.Fields {
			if field.In != "path" {
				continue
			}
			value, present := m.Args.Path[field.Wire]
			if !present {
				return hostFailure("missing path parameter "+field.Wire, "HostArgError"), "", ""
			}
			in.Path = append(in.Path, value)
		}
		if len(m.Args.Query) > 0 {
			in.Query = m.Args.Query
		}
		if len(m.Args.Headers) > 0 {
			in.Header = m.Args.Headers
		}
		if len(m.Args.Cookies) > 0 {
			in.Cookie = m.Args.Cookies
		}
		body, err := bodyOf(m.Args.Body)
		if err != nil {
			return hostFailure("body: "+err.Error(), "HostArgError"), "", ""
		}
		in.Body = body
	}
	limit := maxItems
	if m.Limit != nil && *m.Limit < limit {
		limit = *m.Limit
	}
	opts := callOpts(m.Options)
	ctx := context.Background()
	switch m.Mode {
	case "iterate":
		items := []any{}
		if limit > 0 {
			pager := runtime.Paginate[any](ctx, st.client, op, in, opts...)
			for len(items) < limit && pager.Next() {
				items = append(items, hostValue(pager.Current()))
			}
			if err := pager.Err(); err != nil {
				return typedError(st, err), "", ""
			}
		}
		return map[string]any{"kind": "value", "value": nil, "items": items}, "", ""
	case "stream":
		stream, err := runtime.OpenStream[any](ctx, st.client, op, in, opts...)
		if err != nil {
			return typedError(st, err), "", ""
		}
		chunks := []any{}
		for len(chunks) < limit && stream.Next() {
			chunks = append(chunks, hostValue(stream.Current()))
		}
		streamErr := stream.Err()
		_ = stream.Close()
		if streamErr != nil {
			return typedError(st, streamErr), "", ""
		}
		return map[string]any{"kind": "value", "value": nil, "chunks": chunks}, "", ""
	case "raw":
		var res *http.Response
		var out any
		err := st.client.Call(ctx, op, in, &out, append(opts, runtime.WithResponseInto(&res))...)
		if err != nil {
			return typedError(st, err), "", ""
		}
		headers := [][2]string{}
		for name, values := range res.Header {
			for _, value := range values {
				headers = append(headers, [2]string{strings.ToLower(name), value})
			}
		}
		sort.Slice(headers, func(i, j int) bool { return headers[i][0] < headers[j][0] })
		return map[string]any{"kind": "value", "value": map[string]any{"status": res.StatusCode, "headers": headers, "data": hostValue(out)}}, "", ""
	case "call", "":
		var out any
		if err := st.client.Call(ctx, op, in, &out, opts...); err != nil {
			return typedError(st, err), "", ""
		}
		return map[string]any{"kind": "value", "value": hostValue(out)}, "", ""
	}
	return nil, "unsupported-mode", "mode " + m.Mode
}

func main() {
	os.Stdout = os.Stderr
	in := bufio.NewReaderSize(os.Stdin, 1<<20)
	for {
		line, readErr := in.ReadString('\n')
		if strings.TrimSpace(line) != "" {
			handle(line)
		}
		if readErr != nil {
			return
		}
	}
}

func handle(line string) {
	var m message
	if err := decodeStrict([]byte(line), &m); err != nil || m.V != 1 || m.ID == nil {
		var id int64 = -1
		if m.ID != nil {
			id = *m.ID
		}
		reply(id, "error", map[string]any{"code": "bad-message", "message": "not a v1 message with an integer id"})
		return
	}
	id := *m.ID
	switch m.Type {
	case "hello":
		reply(id, "ready", map[string]any{"language": "go", "runtime": goruntime.Version(), "host": "lockstep-runtime-go/1", "modes": []string{"call", "iterate", "stream", "raw"}})
	case "load":
		st, operations, err := load(&m)
		if err != nil {
			current = nil
			reply(id, "error", map[string]any{"code": "load-failed", "message": err.Error()})
			return
		}
		current = st
		reply(id, "loaded", map[string]any{"operations": operations, "missing": []string{}})
	case "call":
		if current == nil {
			reply(id, "error", map[string]any{"code": "not-loaded", "message": "call before a successful load"})
			return
		}
		started := time.Now()
		outcome, code, text := safeCall(&m)
		if code != "" {
			reply(id, "error", map[string]any{"code": code, "message": text})
			return
		}
		reply(id, "result", map[string]any{"callId": m.CallID, "outcome": outcome, "ms": time.Since(started).Milliseconds()})
	case "close":
		reply(id, "closed", nil)
		os.Exit(0)
	default:
		reply(id, "error", map[string]any{"code": "bad-message", "message": "unknown request type " + m.Type})
	}
}

func safeCall(m *message) (outcome map[string]any, code, text string) {
	defer func() {
		if p := recover(); p != nil {
			outcome = map[string]any{"kind": "error", "error": map[string]any{"className": "panic", "isSdkError": true, "message": fmt.Sprint(p)}}
			code, text = "", ""
		}
	}()
	return call(m)
}
