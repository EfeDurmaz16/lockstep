package main

import (
	"fmt"
	"io"
	"net/http"
)

func main() {

	url := "https://api.example.com/v1/customers/cus_123"

	req, _ := http.NewRequest("GET", url, nil)

	req.Header.Add("X-Request-Id", "req-42")

	res, _ := http.DefaultClient.Do(req)

	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)

	fmt.Println(res)
	fmt.Println(string(body))

}
