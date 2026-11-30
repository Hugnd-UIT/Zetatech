package agent

import (
	"context"

	"github.com/Hugnd-UIT/Zetatech/db"
)

// RunInfo identifies which task, exploration, intent, or chat session owns a run.
type RunInfo struct {
	TaskID        int64
	ExplorationID int64
	IntentID      int64
	SessionID     string
}

func explorationID(ts *db.ExplorationStore) int64 {
	if ts == nil {
		return 0
	}
	return ts.ID()
}

type infoKey struct{}

// WithRunInfo attaches run attribution to ctx.
func WithRunInfo(ctx context.Context, info RunInfo) context.Context {
	return context.WithValue(ctx, infoKey{}, info)
}

// RunInfoFrom returns the RunInfo attached to ctx.
func RunInfoFrom(ctx context.Context) RunInfo {
	if info, ok := ctx.Value(infoKey{}).(RunInfo); ok {
		return info
	}
	return RunInfo{}
}
