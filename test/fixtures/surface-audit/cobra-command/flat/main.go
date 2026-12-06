// Synthetic fixture written for Lockstep after the README pattern of spf13/cobra (Apache-2.0). No vendor text.
package main

import (
	"net/http"

	"github.com/spf13/cobra"
)

func main() {
	root := &cobra.Command{Use: "pinger"}
	ping := &cobra.Command{Use: "ping", Short: "Ping the API", Run: func(cmd *cobra.Command, args []string) {
		http.Get("https://api.ping.example.test/v1/ping")
	}}
	root.AddCommand(ping)
	root.Execute()
}
