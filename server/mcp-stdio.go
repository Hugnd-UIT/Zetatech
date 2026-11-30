package server

import (
	"context"
	"fmt"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/lib/mcp"
)

func connectStdioMCP(ctx context.Context, m *db.MCPServer, priv ExecPrivilege) (mcpClient, error) {
	if m.Command == "" {
		return nil, fmt.Errorf("stdio transport is missing a command")
	}
	command, args, err := execDropCommand(priv, m.Command, jsonStrSlice(m.Args))
	if err != nil {
		return nil, err
	}
	return mcp.NewStdioClient(ctx, m.Name, command, withExecKeep(priv, jsonStrMap(m.Env)), args...)
}
