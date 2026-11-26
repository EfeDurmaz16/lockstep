// Synthetic fixture for the Go frontend: the shapes the evaluator reads.
package shapes

import (
	"context"
	"fmt"
	nethttp "net/http"
	"strings"

	resty "github.com/go-resty/resty/v2"
	"github.com/example/widgets-go/v2/internal/paths"
	"gopkg.in/yaml.v3"
)

type Kind string

const (
	KindA Kind = "a"
	KindB Kind = "b"
)

const (
	LevelLow = iota
	LevelMid
	LevelHigh
)

const basePath = "/v1"

type Service struct {
	client *Client
	*Base
	Name, Label string
}

type Alias service

func (s *Service) Get(ctx context.Context, id string, kind Kind) (*nethttp.Request, error) {
	path := fmt.Sprintf("/widgets/%s/%v", id, kind)
	method := nethttp.MethodGet
	if kind == KindA {
		path = basePath + "/a"
	} else if kind == KindB {
		path = basePath + "/b"
	} else {
		path = basePath + "/c"
	}
	switch kind {
	case KindA:
		method = strings.ToUpper("post")
	default:
		method = nethttp.MethodDelete
	}
	parts := []string{"x"}
	parts = append(parts, id, "y")
	query := map[string]string{"limit": "10"}
	return nethttp.NewRequestWithContext(ctx, method, path, nil)
}

func (s *Service) Resty(id string) error {
	_, err := resty.New().R().SetBody(id).Post(paths.Widget(id))
	_ = yaml.Marshal
	return err
}

func (s *Service) joined(segments ...string) string {
	path := basePath
	for _, segment := range segments {
		path = path + "/" + segment
	}
	return path
}
