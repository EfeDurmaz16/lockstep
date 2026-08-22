package lockstep

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

type PokeAPIClient struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

func (c *PokeAPIClient) request(method, path string, body any) (any, error) {
	client := c.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, strings.TrimRight(c.BaseURL, "/")+path, reader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "lockstep-generated/0.1")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return nil, fmt.Errorf("%s %s failed: %d", method, path, res.StatusCode)
	}
	if res.StatusCode == 204 {
		return map[string]any{}, nil
	}
	var out any
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *PokeAPIClient) ListPokemon() (any, error) {
	return c.request("GET", "/pokemon", nil)
}

func (c *PokeAPIClient) GetPokemon(Id string) (any, error) {
	return c.request("GET", "/pokemon/" + strings.ReplaceAll(url.PathEscape(Id), "%2F", "/") + "", nil)
}
