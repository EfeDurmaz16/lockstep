// Synthetic fixture written for Lockstep after the README pattern of mark3labs/mcp-go (MIT). No vendor text.
package tools

import (
	"context"
	"net/http"

	"github.com/mark3labs/mcp-go/mcp"
	"github.com/mark3labs/mcp-go/server"
)

func Register(s *server.MCPServer) {
	s.AddTool(listUsersTool(), listUsers)
	s.AddTool(mcp.NewTool("echo", mcp.WithString("text", mcp.Required())), echo)
}

func listUsersTool() mcp.Tool {
	return mcp.NewTool("list_users", mcp.WithDescription("List users"), mcp.WithNumber("limit"))
}

func listUsers(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	http.Get("https://api.users.example.test/v1/users")
	return nil, nil
}

func echo(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return mcp.NewToolResultText(req.GetString("text", "")), nil
}
