package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"runtime/debug"
	"sync"

	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

// DeferredInfo carries withheld MCP tool names and the shared session unlock set.
type DeferredInfo struct {
	FindingGuidance string
	SkillIndex      string
	Deferred        []string
	GlobalNames     []string
	Unlock          *tool.UnlockSet
	UnlockSkill     func(skillName string)
}

// ToolAugmentFunc injects extra visible skill and MCP tools for an agent.
type ToolAugmentFunc func(ctx context.Context, agentKey string) (extra []tool.CoreTool, def DeferredInfo, cleanup func())

var (
	augmentMu sync.RWMutex
	augmentFn ToolAugmentFunc
)

// SetToolAugment installs or clears the ToolAugment hook.
func SetToolAugment(fn ToolAugmentFunc) {
	augmentMu.Lock()
	augmentFn = fn
	augmentMu.Unlock()
}

// ToolAugment returns the active ToolAugment hook, or nil.
func ToolAugment() ToolAugmentFunc {
	augmentMu.RLock()
	defer augmentMu.RUnlock()
	return augmentFn
}

// AugmentTools appends extra skill/MCP tools, applies DB overrides/RAG, and wraps panics.
func AugmentTools(ctx context.Context, agentKey string, base []tool.CoreTool) ([]tool.CoreTool, DeferredInfo, func()) {
	var (
		def     DeferredInfo
		cleanup = func() {}
		out     = base
	)

	if augment := ToolAugment(); augment != nil {
		var extra []tool.CoreTool
		var closeFn func()
		extra, def, closeFn = augment(ctx, agentKey)

		if closeFn != nil {
			cleanup = closeFn
		}

		if len(extra) > 0 {
			out = append(append([]tool.CoreTool{}, base...), extra...)
		}
	}

	if resolve := ToolResolve(); resolve != nil {
		out = resolve(ctx, agentKey, out)
	}

	out = applyToolRAG(ctx, agentKey, out, def.Deferred, bm25Score)
	out, def.FindingGuidance = findingWorkflowTools(agentKey, out)

	for i, tool := range out {
		out[i] = guardPanic(tool)
	}

	return out, def, cleanup
}

func guardPanic(item tool.CoreTool) tool.CoreTool { return &guarded{CoreTool: item} }

type guarded struct{ tool.CoreTool }

func (g *guarded) AcceptsRawInput() bool {
	raw, ok := g.CoreTool.(interface{ AcceptsRawInput() bool })
	return ok && raw.AcceptsRawInput()
}

func (g *guarded) Call(ctx context.Context, in json.RawMessage, tc *tool.ToolContext) (res tool.Result, err error) {
	defer func() {
		if rec := recover(); rec != nil {
			slog.Error(fmt.Sprintf("[tools] %s panic: %v\n%s", g.Name(), rec, debug.Stack()))
			res, err = tool.Errorf(fmt.Sprintf("internal error in tool %s: %v (this call has failed; try different arguments or another tool)", g.Name(), rec)), nil
		}
	}()

	return g.CoreTool.Call(ctx, in, tc)
}
