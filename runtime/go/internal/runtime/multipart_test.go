package runtime

import (
	"bytes"
	"io"
	"mime"
	"mime/multipart"
	"reflect"
	"testing"
)

type formBody struct {
	Amount   int               `json:"amount"`
	Currency string            `json:"currency"`
	Capture  bool              `json:"capture"`
	Tags     []string          `json:"tags"`
	Metadata map[string]string `json:"metadata"`
	Note     *string           `json:"note"`
}

var sampleForm = formBody{Amount: 2000, Currency: "usd", Capture: false, Tags: []string{"a", "b"}, Metadata: map[string]string{"order": "7"}}

func TestFormPairs(t *testing.T) {
	pairs, err := formPairs(sampleForm)
	if err != nil {
		t.Fatal(err)
	}
	want := [][2]string{{"amount", "2000"}, {"currency", "usd"}, {"capture", "false"}, {"tags", "a"}, {"tags", "b"}, {"metadata[order]", "7"}}
	if !reflect.DeepEqual(pairs, want) {
		t.Fatalf("pairs = %v, want %v", pairs, want)
	}
}

func TestEncodeForm(t *testing.T) {
	body, contentType, err := encodeForm(map[string]any{"q": "a b&c"})
	if err != nil || contentType != "application/x-www-form-urlencoded" || string(body) != "q=a+b%26c" {
		t.Fatalf("encodeForm = %q %q %v", body, contentType, err)
	}
}

func TestEncodeMultipartMatchesTheForm(t *testing.T) {
	body, contentType, err := encodeMultipart(sampleForm)
	if err != nil {
		t.Fatal(err)
	}
	mediaType, params, err := mime.ParseMediaType(contentType)
	if err != nil || mediaType != "multipart/form-data" {
		t.Fatalf("content type %q: %v", contentType, err)
	}
	reader := multipart.NewReader(bytes.NewReader(body), params["boundary"])
	var got [][2]string
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		value, _ := io.ReadAll(part)
		got = append(got, [2]string{part.FormName(), string(value)})
	}
	want, _ := formPairs(sampleForm)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("parts = %v, want %v", got, want)
	}
}
