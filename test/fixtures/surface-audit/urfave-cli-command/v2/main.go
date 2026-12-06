// Synthetic fixture written for Lockstep after the README pattern of urfave/cli v2 (MIT). No vendor text.
package main

import (
	"net/http"
	"os"

	"github.com/urfave/cli/v2"
)

func main() {
	app := &cli.App{
		Name: "tasks",
		Commands: []*cli.Command{
			{
				Name:  "task",
				Usage: "Work with tasks",
				Subcommands: []*cli.Command{
					{Name: "list", Usage: "List tasks", Action: listTasks, Flags: []cli.Flag{&cli.IntFlag{Name: "limit"}}},
					{Name: "done", Usage: "Close a task", Action: func(c *cli.Context) error {
						_, err := http.Post("https://api.tasks.example.test/v2/tasks/"+c.Args().First()+"/done", "application/json", nil)
						return err
					}, Flags: []cli.Flag{&cli.StringFlag{Name: "note", Required: true}}},
				},
			},
		},
	}
	app.Run(os.Args)
}

func listTasks(c *cli.Context) error {
	_, err := http.Get("https://api.tasks.example.test/v2/tasks")
	return err
}
