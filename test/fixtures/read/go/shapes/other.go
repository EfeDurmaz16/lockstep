// Synthetic fixture for the Go frontend: a method of Service in another file, and constructors.
package shapes

func (s *Service) Delete(id string) error { return nil }

type Base struct{}

type Client struct {
	Widgets *Service
}

func NewClient() *Client {
	c := &Client{}
	c.Widgets = &Service{client: c}
	return c
}

func (Client) unnamed() {}

func (s *Service) withClosure() func() string {
	return func() string { return s.Name }
}
