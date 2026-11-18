// Source: https://github.com/pinecone-io/go-pinecone at dd230f279996971cc7b9cd107ed4b0be0051ab66, internal/gen/db_control/db_control_2026-07.oas.go
// Lines 3322-3367 copied verbatim. License: Apache-2.0.
func NewDeleteBackupScheduleRequest(server string, scheduleId string, params *DeleteBackupScheduleParams) (*http.Request, error) {
	var err error

	var pathParam0 string

	pathParam0, err = runtime.StyleParamWithLocation("simple", false, "schedule_id", runtime.ParamLocationPath, scheduleId)
	if err != nil {
		return nil, err
	}

	serverURL, err := url.Parse(server)
	if err != nil {
		return nil, err
	}

	operationPath := fmt.Sprintf("/backup-schedules/%s", pathParam0)
	if operationPath[0] == '/' {
		operationPath = "." + operationPath
	}

	queryURL, err := serverURL.Parse(operationPath)
	if err != nil {
		return nil, err
	}

	req, err := http.NewRequest("DELETE", queryURL.String(), nil)
	if err != nil {
		return nil, err
	}

	if params != nil {

		var headerParam0 string

		headerParam0, err = runtime.StyleParamWithLocation("simple", false, "X-Pinecone-Api-Version", runtime.ParamLocationHeader, params.XPineconeApiVersion)
		if err != nil {
			return nil, err
		}

		req.Header.Set("X-Pinecone-Api-Version", headerParam0)

	}

	return req, nil
}

