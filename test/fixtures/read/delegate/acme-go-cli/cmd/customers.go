// Synthetic. A Go CLI that calls the company's Go SDK through a client built from the package.
package cmd

import (
	"fmt"

	acme "github.com/acme/acme-go/v3"
)

func runCreate(token string, email string) error {
	client := acme.NewClient(token)
	customer, err := client.Customers.New(&acme.CustomerParams{Email: email})
	if err != nil {
		return err
	}
	fmt.Println(customer.ID)
	return nil
}
