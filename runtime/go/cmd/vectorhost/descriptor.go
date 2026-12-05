package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"

	"lockstep.local/runtime/internal/runtime"
)

// descriptorData is OperationDescriptorData as Lockstep writes it to JSON.
type descriptorData struct {
	ID     string `json:"id"`
	Key    string `json:"key"`
	Method string `json:"method"`
	Path   string `json:"path"`
	Fields []struct {
		Wire    string `json:"wire"`
		In      string `json:"in"`
		Style   string `json:"style"`
		Explode *bool  `json:"explode"`
	} `json:"fields"`
	Body *struct {
		Encoding    string   `json:"encoding"`
		ContentType string   `json:"contentType"`
		Files       []string `json:"files"`
	} `json:"body"`
	Response struct {
		Kind string        `json:"kind"`
		Flag *runtime.Slot `json:"flag"`
	} `json:"response"`
	Accept string `json:"accept"`
	Page   *struct {
		Step struct {
			Kind       string        `json:"kind"`
			Param      *runtime.Slot `json:"param"`
			Next       []any         `json:"next"`
			Done       []any         `json:"done"`
			ID         []any         `json:"id"`
			HasMore    []any         `json:"hasMore"`
			Start      int           `json:"start"`
			Current    []any         `json:"current"`
			TotalPages []any         `json:"totalPages"`
			Total      []any         `json:"total"`
		} `json:"step"`
		Items []any         `json:"items"`
		Limit *runtime.Slot `json:"limit"`
	} `json:"page"`
	Retry       string               `json:"retry"`
	Idempotency *runtime.Idempotency `json:"idempotency"`
	Auth        json.RawMessage      `json:"auth"`
	Dispatch    *struct {
		Query   map[string]string `json:"query"`
		Headers map[string]string `json:"headers"`
	} `json:"dispatch"`
	ErrorStatuses []any           `json:"errorStatuses"`
	Deprecated    json.RawMessage `json:"deprecated"`
	RenamedFrom   []string        `json:"renamedFrom"`
	GraphQL       *struct {
		Document string `json:"document"`
		Field    string `json:"field"`
	} `json:"graphql"`
	LogicalError string `json:"logicalError"`
}

// operationOf maps descriptor data to the runtime's Operation, field for
// field, the same mapping src/codegen/writers/go.ts renders.
func operationOf(raw json.RawMessage) (*runtime.Operation, error) {
	var d descriptorData
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&d); err != nil {
		return nil, err
	}
	op := &runtime.Operation{
		ID: d.ID, Key: d.Key, Method: d.Method, Path: d.Path, Response: d.Response.Kind, StreamFlag: d.Response.Flag,
		Accept: d.Accept, Retry: d.Retry, Idempotency: d.Idempotency, ErrorStatuses: d.ErrorStatuses, RenamedFrom: d.RenamedFrom,
		Fields: []runtime.Param{}, LogicalError: d.LogicalError,
	}
	if d.GraphQL != nil {
		op.GraphQL = &runtime.GraphQL{Document: d.GraphQL.Document, Field: d.GraphQL.Field}
	}
	for _, field := range d.Fields {
		op.Fields = append(op.Fields, runtime.Param{Wire: field.Wire, In: field.In, Style: field.Style, Explode: field.Explode})
	}
	if d.Body != nil {
		op.Body = &runtime.Body{Encoding: d.Body.Encoding, ContentType: d.Body.ContentType, Files: d.Body.Files}
	}
	if d.Page != nil {
		s := d.Page.Step
		op.Page = &runtime.PageSpec{
			Step: runtime.PageStep{Kind: s.Kind, Param: s.Param, Next: s.Next, Done: s.Done, ID: s.ID, HasMore: s.HasMore,
				Start: s.Start, Current: s.Current, TotalPages: s.TotalPages, Total: s.Total},
			Items: d.Page.Items,
			Limit: d.Page.Limit,
		}
		if op.Page.Items == nil {
			op.Page.Items = []any{}
		}
	}
	if len(d.Auth) > 0 {
		var none string
		if json.Unmarshal(d.Auth, &none) == nil {
			if none != "none" {
				return nil, fmt.Errorf("auth %q is not none", none)
			}
			op.NoAuth = true
		} else if err := json.Unmarshal(d.Auth, &op.Auth); err != nil {
			return nil, fmt.Errorf("auth: %w", err)
		}
	}
	if d.Dispatch != nil {
		op.DispatchQuery, op.DispatchHeaders = d.Dispatch.Query, d.Dispatch.Headers
	}
	if len(d.Deprecated) > 0 {
		var flag bool
		var text string
		switch {
		case json.Unmarshal(d.Deprecated, &flag) == nil:
			op.Deprecated = flag
		case json.Unmarshal(d.Deprecated, &text) == nil:
			op.Deprecated, op.DeprecationMessage = true, text
		default:
			return nil, errors.New("deprecated is neither true nor a message")
		}
	}
	return op, nil
}
