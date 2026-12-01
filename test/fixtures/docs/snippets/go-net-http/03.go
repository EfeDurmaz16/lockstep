package main

import (
	"fmt"
	"io"
	"net/http"
)

func main() {

	url := "https://api.example.com/v1/search?q=hello+world&filter=a%26b%3Dc"

	req, _ := http.NewRequest("GET", url, nil)

	req.Header.Add("Authorization", "Bearer sk_test_123")

	res, _ := http.DefaultClient.Do(req)

	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)

	fmt.Println(res)
	fmt.Println(string(body))

}
