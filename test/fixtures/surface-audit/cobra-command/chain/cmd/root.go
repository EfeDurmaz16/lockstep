// Synthetic fixture written for Lockstep after the README pattern of spf13/cobra (Apache-2.0). No vendor text.
package cmd

import (
	"net/http"
	"os"

	"github.com/spf13/cobra"
)

var apiURL = "https://api.notes.example.test"

var rootCmd = &cobra.Command{Use: "notes", Short: "Notes from the shell"}

var noteCmd = &cobra.Command{Use: "note", Short: "Work with notes"}

var noteCreateCmd = &cobra.Command{
	Use:   "create [title]",
	Short: "Create a note",
	RunE: func(cmd *cobra.Command, args []string) error {
		_, err := http.Post(apiURL+"/v1/notes", "application/json", nil)
		return err
	},
}

func init() {
	noteCreateCmd.Flags().String("folder", "", "folder id")
	noteCreateCmd.MarkFlagRequired("folder")
	noteCmd.AddCommand(noteCreateCmd, newNoteListCmd())
	rootCmd.AddCommand(noteCmd)
	rootCmd.AddCommand(versionCmd)
}

func Execute() { rootCmd.Execute(); os.Exit(0) }
