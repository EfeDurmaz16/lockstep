package formo

import (
	"fmt"
	"net/http"
	"strconv"
)

type Client struct {
	baseURL string
	http    *http.Client
}

// executeHttpRequest is the transport; requestPath is a parameter, so this is a wrapper.
func (client Client) executeHttpRequest(requestPath string, params interface{}, method string) ([]byte, error) {
	req, err := http.NewRequest(method, client.baseURL+"/"+requestPath, nil)
	if err != nil {
		return nil, err
	}
	_, err = client.http.Do(req)
	return nil, err
}

func (client Client) GetUser() ([]byte, error) {
	return client.executeHttpRequest("user", "", "GET")
}

func (client Client) GetForms(offset string, limit string) ([]byte, error) {
	params := map[string]string{"offset": offset, "limit": limit}
	return client.executeHttpRequest("user/forms", params, "GET")
}

func (client Client) GetHistory() ([]byte, error) {
	return client.executeHttpRequest("user/history", "", "GET")
}

func (client Client) Logout() ([]byte, error) {
	return client.executeHttpRequest("user/logout", "", "GET")
}

func (client Client) GetForm(formID int64) ([]byte, error) {
	return client.executeHttpRequest("form/"+strconv.FormatInt(formID, 10), "", "GET")
}

func (client Client) GetFormQuestions(formID int64) ([]byte, error) {
	path := fmt.Sprintf("form/%d/questions", formID)
	return client.executeHttpRequest(path, "", "GET")
}

func (client Client) CreateFormWebhook(formID int64, webhookURL string) ([]byte, error) {
	params := map[string]string{
		"webhookURL": webhookURL,
	}
	return client.executeHttpRequest("form/"+strconv.FormatInt(formID, 10)+"/webhooks", params, "POST")
}

func (client Client) DeleteForm(formID string) (*http.Response, error) {
	req, err := http.NewRequest(http.MethodDelete, client.baseURL+"/form/"+formID, nil)
	if err != nil {
		return nil, err
	}
	return client.http.Do(req)
}

// GetReport calls a route no other client has.
func (client Client) GetReport(reportID int64) ([]byte, error) {
	return client.executeHttpRequest("user/report/"+strconv.FormatInt(reportID, 10), "", "GET")
}

func (client Client) headerValue(h http.Header) string {
	// Not HTTP: a header lookup.
	return h.Get("Content-Type")
}
