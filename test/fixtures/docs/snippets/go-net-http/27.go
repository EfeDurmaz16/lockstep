package main

import (
	"fmt"
	"io"
	"net/http"
)

func main() {

	url := "https://api.example.com/v1/search?q=Z%C3%BCrich&lang=de"

	req, _ := http.NewRequest("GET", url, nil)

	req.Header.Add("Accept", "application/json")

	res, _ := http.DefaultClient.Do(req)

	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)

	fmt.Println(res)
	fmt.Println(string(body))

}
