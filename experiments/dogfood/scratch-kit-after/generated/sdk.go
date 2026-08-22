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

type GrainGeneratedAPISeedClient struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

func (c *GrainGeneratedAPISeedClient) request(method, path string, body any) (any, error) {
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

func (c *GrainGeneratedAPISeedClient) ProductCatalogAddToCart(body any) (any, error) {
	return c.request("POST", "/__grain/resources/productcatalog/addtocart", body)
}

func (c *GrainGeneratedAPISeedClient) ProductCatalogList() (any, error) {
	return c.request("GET", "/__grain/resources/productcatalog/list", nil)
}

func (c *GrainGeneratedAPISeedClient) ProductCatalogRead() (any, error) {
	return c.request("GET", "/__grain/resources/productcatalog/read", nil)
}

func (c *GrainGeneratedAPISeedClient) ProductCatalogSearch() (any, error) {
	return c.request("GET", "/__grain/resources/productcatalog/search", nil)
}

func (c *GrainGeneratedAPISeedClient) CheckoutStart(body any) (any, error) {
	return c.request("POST", "/__grain/resources/checkout/start", body)
}
