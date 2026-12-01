// Source: https://github.com/grafana/grafana-openapi-client-go at fcf0a80b71e91692524fa887f8e1197ad63cb41e, client/datasources/datasources_client.go
// Lines 110-148 copied verbatim. License: Apache-2.0.
func (a *Client) AddDataSourceWithParams(params *AddDataSourceParams, opts ...ClientOption) (*AddDataSourceOK, error) {
	if params == nil {
		params = NewAddDataSourceParams()
	}
	op := &runtime.ClientOperation{
		ID:                 "addDataSource",
		Method:             "POST",
		PathPattern:        "/datasources",
		ProducesMediaTypes: []string{"application/json"},
		ConsumesMediaTypes: []string{"application/json"},
		Schemes:            []string{"http", "https"},
		Params:             params,
		Reader:             &AddDataSourceReader{formats: a.formats},
		Context:            params.Context,
		Client:             params.HTTPClient,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(op)
		}
	}

	result, err := a.transport.Submit(op)
	if err != nil {
		return nil, err
	}
	success, ok := result.(*AddDataSourceOK)
	if ok {
		return success, nil
	}
	// unexpected success response
	// safeguard: normally, absent a default response, unknown success responses return an error above: so this is a codegen issue
	msg := fmt.Sprintf("unexpected success response for addDataSource: API contract not enforced by server. Client expected to get an error, but got: %T", result)
	panic(msg)
}

/*
CallDatasourceResourceWithUID fetches data source resources
*/
