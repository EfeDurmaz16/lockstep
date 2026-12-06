// Synthetic fixture written for Lockstep after the README pattern of urfave/cli v3 (MIT). No vendor text.
package main

import (
	"context"
	"net/http"
	"os"

	"github.com/urfave/cli/v3"
)

func main() {
	cmd := &cli.Command{
		Name: "ledger",
		Commands: []*cli.Command{
			{Name: "balance", Usage: "Show the balance", Action: func(ctx context.Context, c *cli.Command) error {
				_, err := http.Get("https://api.ledger.example.test/v1/balance")
				return err
			}},
			{Name: "about", Usage: "About this tool", Action: func(ctx context.Context, c *cli.Command) error { return nil }},
		},
	}
	cmd.Run(context.Background(), os.Args)
}
