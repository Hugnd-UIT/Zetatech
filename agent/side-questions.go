package agent

import (
	"context"
	"strconv"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/lib/agentcore"
	"github.com/Hugnd-UIT/Zetatech/sidequestion"
)

func attachSideCapture(ctx context.Context, opts *agentcore.Options) context.Context {
	info := RunInfoFrom(ctx)
	parent := sidequestion.Parent{TaskID: info.TaskID, ExplorationID: info.ExplorationID, IntentID: info.IntentID}
	if strings.HasPrefix(info.SessionID, "conv-") {
		parent.ConversationID, _ = strconv.ParseInt(strings.TrimPrefix(info.SessionID, "conv-"), 10, 64)
	}
	if parent.ConversationID == 0 && (parent.TaskID == 0 || parent.ExplorationID == 0) {
		return ctx
	}
	ctx, opts.Deps = sidequestion.Attach(ctx, parent, opts.Deps, opts.Provider)
	return ctx
}
