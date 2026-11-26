// Snippet of MercuryTechnologies/mercury-cli pkg/cmd/account.go at 52f547e9011246d5d8263978eaa2ea2027744020 (Apache-2.0):
// lines 3-15, 17-19 and 47-49, 53-55 and 64-66, 107-108, 134-135, 162-163 and 183-186, with flags and output trimmed.
// cardsGet and handleCardsGet are written for this fixture after the same pattern.

package cmd

import (
	"context"

	"github.com/MercuryTechnologies/mercury-go"
	"github.com/urfave/cli/v3"
)

var accountsList = cli.Command{
	Name:            "list",
	Usage:           "Retrieve a paginated list of accounts.",
	Action:          handleAccountsList,
	HideHelpCommand: true,
}

var accountsGet = cli.Command{
	Name:            "get",
	Usage:           "Get account by ID",
	Action:          handleAccountsGet,
	HideHelpCommand: true,
}

var cardsGet = cli.Command{
	Name:   "get",
	Usage:  "Get card by ID",
	Action: handleCardsGet,
}

func handleAccountsList(ctx context.Context, cmd *cli.Command) error {
	client := mercury.NewClient(getDefaultRequestOptions(cmd)...)
	params := mercury.AccountListParams{}
	_, err := client.Accounts.List(ctx, params, options...)
	return err
}

func handleAccountsGet(ctx context.Context, cmd *cli.Command) error {
	client := mercury.NewClient(getDefaultRequestOptions(cmd)...)
	_, err := client.Accounts.Get(ctx, cmd.Value("account-id").(string), options...)
	return err
}

func handleCardsGet(ctx context.Context, cmd *cli.Command) error {
	client := mercury.NewClient(getDefaultRequestOptions(cmd)...)
	_, err := client.Cards.Get(ctx, cmd.Value("card-id").(string), options...)
	return err
}
