// Package harbor is a hand-written stand-in for a Harbor Go SDK, for the compile tier tests.
package harbor

type Customer struct {
	ID   string
	Name string
}

type Client struct{ key string }

func New(key string) *Client { return &Client{key: key} }

func (c *Client) Customers() []Customer { return nil }
