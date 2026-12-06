// Synthetic fixture written for Lockstep after the README pattern of spf13/cobra (Apache-2.0). No vendor text.
package cmd

import (
	"fmt"
	"net/http"

	"github.com/spf13/cobra"
)

var versionCmd = &cobra.Command{Use: "version", Short: "Print the version", Run: func(cmd *cobra.Command, args []string) { fmt.Println("1.0.0") }}

func newNoteListCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List notes",
		RunE:  runNoteList,
	}
	cmd.Flags().Int("limit", 20, "page size")
	return cmd
}

func runNoteList(cmd *cobra.Command, args []string) error {
	_, err := http.Get(apiURL + "/v1/notes")
	return err
}
