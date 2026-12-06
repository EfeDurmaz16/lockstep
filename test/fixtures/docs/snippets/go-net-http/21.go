package main

import (
	"fmt"
	"io"
	"net/http"
)

func main() {

	url := "https://api.acme.dev:8443/v2/status"

	req, _ := http.NewRequest("GET", url, nil)

	req.Header.Add("Accept", "application/json")

	res, _ := http.DefaultClient.Do(req)

	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)

	fmt.Println(res)
	fmt.Println(string(body))

}
