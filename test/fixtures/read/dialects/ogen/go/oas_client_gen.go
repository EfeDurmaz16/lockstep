// Source: https://github.com/kinde-oss/kinde-go at 0e4403b71b2cb8f34d9617221eeb117b5f145f62, kinde/management_api/oas_client_gen.go
// Lines 1989-1995, 2024-2052 copied verbatim; the closing lines are added. License: MIT.
func (c *Client) sendAddAPIScope(ctx context.Context, request *AddAPIScopeReq, params AddAPIScopeParams) (res AddAPIScopeRes, err error) {
	otelAttrs := []attribute.KeyValue{
		otelogen.OperationID("addAPIScope"),
		semconv.HTTPRequestMethodKey.String("POST"),
		semconv.HTTPRouteKey.String("/api/v1/apis/{api_id}/scopes"),
	}

	u := uri.Clone(c.requestURL(ctx))
	var pathParts [3]string
	pathParts[0] = "/api/v1/apis/"
	{
		// Encode "api_id" parameter.
		e := uri.NewPathEncoder(uri.PathEncoderConfig{
			Param:   "api_id",
			Style:   uri.PathStyleSimple,
			Explode: false,
		})
		if err := func() error {
			return e.EncodeValue(conv.StringToString(params.APIID))
		}(); err != nil {
			return res, errors.Wrap(err, "encode path")
		}
		encoded, err := e.Result()
		if err != nil {
			return res, errors.Wrap(err, "encode path")
		}
		pathParts[1] = encoded
	}
	pathParts[2] = "/scopes"
	uri.AddPathParts(u, pathParts[:]...)

	stage = "EncodeRequest"
	r, err := ht.NewRequest(ctx, "POST", u)
	if err != nil {
		return res, errors.Wrap(err, "create request")
	}
}
