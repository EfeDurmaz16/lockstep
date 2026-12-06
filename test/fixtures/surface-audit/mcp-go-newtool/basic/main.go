// Synthetic fixture written for Lockstep after the README pattern of mark3labs/mcp-go (MIT). No vendor text.
package main

import (
	"context"
	"net/http"

	"github.com/mark3labs/mcp-go/mcp"
	"github.com/mark3labs/mcp-go/server"
)

func main() {
	s := server.NewMCPServer("notes", "1.0.0")
	getTool := mcp.NewTool("get_note",
		mcp.WithDescription("Get a note"),
		mcp.WithString("id", mcp.Required(), mcp.Description("Note id")),
		mcp.WithReadOnlyHintAnnotation(true),
	)
	s.AddTool(getTool, getNote)
	s.AddTool(mcp.NewTool("purge_notes", mcp.WithDescription("Delete every note"), mcp.WithBoolean("confirm")), func(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		r, _ := http.NewRequest("DELETE", "https://api.notes.example.test/v1/notes", nil)
		http.DefaultClient.Do(r)
		return nil, nil
	})
	server.ServeStdio(s)
}

func getNote(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	http.Get("https://api.notes.example.test/v1/notes/" + req.GetString("id", ""))
	return nil, nil
}
