// Package harbor is a hand-written client for the Harbor reference API (examples/harbor/openapi.yaml), made up for tests.
package harbor

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

// Option configures a Client.
type Option func(*Client)

// WithBaseURL points the client at another origin.
func WithBaseURL(url string) Option {
	return func(c *Client) { c.baseURL = strings.TrimRight(url, "/") }
}

// Client is the Harbor API client.
type Client struct {
	token     string
	baseURL   string
	http      *http.Client
	Shipments *ShipmentsService
}

// NewClient builds a client with the API key.
func NewClient(token string, opts ...Option) *Client {
	c := &Client{token: token, baseURL: "https://api.harbor.example", http: http.DefaultClient}
	for _, opt := range opts {
		opt(c)
	}
	c.Shipments = &ShipmentsService{client: c}
	return c
}

func (c *Client) send(ctx context.Context, method, path string, body any) (map[string]any, error) {
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	request, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+c.token)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode >= 300 {
		return nil, fmt.Errorf("harbor: HTTP %d", response.StatusCode)
	}
	out := map[string]any{}
	_ = json.NewDecoder(response.Body).Decode(&out)
	return out, nil
}

// ShipmentCreateParams is the body of a new shipment.
type ShipmentCreateParams struct {
	OrderID string `json:"order_id"`
}

// ShipmentsService sends the shipment requests.
type ShipmentsService struct {
	client *Client
}

// Create starts a shipment.
func (s *ShipmentsService) Create(ctx context.Context, params *ShipmentCreateParams) (map[string]any, error) {
	return s.client.send(ctx, "PUT", "/v1/shipments", params) // PLANT: the spec declares POST
}

// Retrieve reads one shipment.
func (s *ShipmentsService) Retrieve(ctx context.Context, id string) (map[string]any, error) {
	return s.client.send(ctx, "GET", "/v1/shipments/"+id, nil)
}
