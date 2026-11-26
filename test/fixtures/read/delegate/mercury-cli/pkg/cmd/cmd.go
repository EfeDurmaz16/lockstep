// Snippet of MercuryTechnologies/mercury-cli pkg/cmd/cmd.go at 52f547e9011246d5d8263978eaa2ea2027744020 (Apache-2.0):
// lines 3-4, 18-19, 26-31 and the "accounts" entry of Commands (lines 308-317). The "cards" entry is written for
// this fixture: its command calls a service the sibling snippet does not hold.

package cmd

import (
	"github.com/urfave/cli/v3"
)

var (
	Command *cli.Command
)

func init() {
	Command = &cli.Command{
		Name:    "mercury",
		Usage:   "CLI for the mercury API",
		Suggest: true,
		Commands: []*cli.Command{
			{
				Name:     "accounts",
				Category: "API RESOURCE",
				Suggest:  true,
				Commands: []*cli.Command{
					&accountsList,
					&accountsGet,
				},
			},
			{
				Name:     "cards",
				Category: "API RESOURCE",
				Commands: []*cli.Command{
					&cardsGet,
				},
			},
		},
	}
}
