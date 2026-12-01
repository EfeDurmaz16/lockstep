package main

import (
	"fmt"
	"io"
	"net/http"
)

func main() {

	url := "https://api.example.com/v1/me"

	req, _ := http.NewRequest("GET", url, nil)

	req.Header.Add("Authorization", "Basic dXNlcjpwYXNz")

	res, _ := http.DefaultClient.Do(req)

	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)

	fmt.Println(res)
	fmt.Println(string(body))

}
