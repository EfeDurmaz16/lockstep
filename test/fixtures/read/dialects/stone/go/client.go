// Source: https://github.com/dropbox/dropbox-sdk-go-unofficial at ab7ecfd267ff46f7d1c011f2494d42cd8d444b60, v6/dropbox/files/client.go
// Lines 927-970 copied verbatim. License: MIT.
func (dbx *apiImpl) AlphaGetMetadataContext(ctx context.Context, arg *AlphaGetMetadataArg) (res IsMetadata, err error) {
	log.Printf("WARNING: API `AlphaGetMetadata` is deprecated")

	req := dropbox.Request{
		Host:         "api",
		Namespace:    "files",
		Route:        "alpha/get_metadata",
		Auth:         "user",
		Style:        "rpc",
		Arg:          arg,
		ExtraHeaders: nil,
	}

	var resp []byte
	var respBody io.ReadCloser
	resp, respBody, err = (*dropbox.Context)(dbx).ExecuteContext(ctx, req, nil)
	if err != nil {
		var appErr AlphaGetMetadataAPIError
		err = auth.ParseError(err, &appErr)
		if errors.Is(err, &appErr) {
			err = appErr
		}
		return
	}

	var tmp metadataUnion
	err = json.Unmarshal(resp, &tmp)
	if err != nil {
		return
	}
	switch tmp.Tag {
	case "file":
		res = tmp.File

	case "folder":
		res = tmp.Folder

	case "deleted":
		res = tmp.Deleted

	}
	_ = respBody
	return
}
