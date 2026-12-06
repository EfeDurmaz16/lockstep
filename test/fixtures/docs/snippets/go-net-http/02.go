package main

import (
	"fmt"
	"io"
	"net/http"
)

func main() {

	url := "https://api.example.com/v1/customers?limit=10&starting_after=cus_1"

	req, _ := http.NewRequest("GET", url, nil)

	req.Header.Add("Accept", "application/json")
	req.Header.Add("Authorization", "Bearer sk_test_123")

	res, _ := http.DefaultClient.Do(req)

	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)

	fmt.Println(res)
	fmt.Println(string(body))

}
