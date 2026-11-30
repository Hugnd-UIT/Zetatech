package agent

import (
	"context"
	"strconv"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/lib/agent"
	"github.com/Hugnd-UIT/Zetatech/question"
)

func attachSideCapture(ctx context.Context, opts *agent.Options) context.Context {
	info := RunInfoFrom(ctx)
	parent := question.Parent{TaskID: info.TaskID, ExplorationID: info.ExplorationID, IntentID: info.IntentID}
	if strings.HasPrefix(info.SessionID, "conv-") {
		parent.ConversationID, _ = strconv.ParseInt(strings.TrimPrefix(info.SessionID, "conv-"), 10, 64)
	}
	if parent.ConversationID == 0 && (parent.TaskID == 0 || parent.ExplorationID == 0) {
		return ctx
	}
	ctx, opts.Deps = question.Attach(ctx, parent, opts.Deps, opts.Provider)
	return ctx
}
