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

type PolarSliceClient struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

func (c *PolarSliceClient) request(method, path string, body any) (any, error) {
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

func (c *PolarSliceClient) CheckoutsList() (any, error) {
	return c.request("GET", "/v1/checkouts/", nil)
}

func (c *PolarSliceClient) CheckoutsCreate(body any) (any, error) {
	return c.request("POST", "/v1/checkouts/", body)
}

func (c *PolarSliceClient) CustomersList() (any, error) {
	return c.request("GET", "/v1/customers/", nil)
}

func (c *PolarSliceClient) CustomersCreate(body any) (any, error) {
	return c.request("POST", "/v1/customers/", body)
}

func (c *PolarSliceClient) CustomersGet(Id string) (any, error) {
	return c.request("GET", "/v1/customers/" + strings.ReplaceAll(url.PathEscape(Id), "%2F", "/") + "", nil)
}

func (c *PolarSliceClient) CustomersUpdate(Id string, body any) (any, error) {
	return c.request("PATCH", "/v1/customers/" + strings.ReplaceAll(url.PathEscape(Id), "%2F", "/") + "", body)
}

func (c *PolarSliceClient) CustomersDelete(Id string) (any, error) {
	return c.request("DELETE", "/v1/customers/" + strings.ReplaceAll(url.PathEscape(Id), "%2F", "/") + "", nil)
}

func (c *PolarSliceClient) Health() (any, error) {
	return c.request("GET", "/v1/health", nil)
}

func (c *PolarSliceClient) OrdersList() (any, error) {
	return c.request("GET", "/v1/orders/", nil)
}

func (c *PolarSliceClient) OrdersGet(Id string) (any, error) {
	return c.request("GET", "/v1/orders/" + strings.ReplaceAll(url.PathEscape(Id), "%2F", "/") + "", nil)
}

func (c *PolarSliceClient) ProductsList() (any, error) {
	return c.request("GET", "/v1/products/", nil)
}

func (c *PolarSliceClient) ProductsCreate(body any) (any, error) {
	return c.request("POST", "/v1/products/", body)
}

func (c *PolarSliceClient) ProductsGet(Id string) (any, error) {
	return c.request("GET", "/v1/products/" + strings.ReplaceAll(url.PathEscape(Id), "%2F", "/") + "", nil)
}
