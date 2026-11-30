package agent

import (
	"context"
	"errors"
	"fmt"
	"iter"
	"log/slog"
	"path/filepath"

	"github.com/Hugnd-UIT/Zetatech/lib/agentcore"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/noaadapter"
	"github.com/Hugnd-UIT/Zetatech/sidequestion"
)

const noaRequestOverhead = 512

// ErrNoaBudget indicates a request cannot fit the configured NOA context window.
var ErrNoaBudget = errors.New("noa request budget exceeded")

type noaBudgetProvider struct {
	llm.Provider
	window int
}

func (p *noaBudgetProvider) check(req llm.CompletionRequest) error {
	est := sidequestion.EstimateInputTokens(req) + max(req.MaxTokens, 0) + noaRequestOverhead
	if est > p.window {
		return fmt.Errorf("%w: estimate %d exceeds configured budget %d; protected context cannot fit, increase the configured window or start a new session", ErrNoaBudget, est, p.window)
	}

	return nil
}

func (p *noaBudgetProvider) Complete(ctx context.Context, req llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	if err := p.check(req); err != nil {
		return llm.Message{}, "", llm.Usage{}, err
	}

	return p.Provider.Complete(ctx, req)
}

func (p *noaBudgetProvider) Stream(ctx context.Context, req llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	if err := p.check(req); err != nil {
		return func(yield func(llm.StreamEvent, error) bool) { yield(llm.StreamEvent{}, err) }
	}

	return p.Provider.Stream(ctx, req)
}

func noaWarn(session string) func(string) {
	return func(msg string) { slog.Warn("[noa] diagnostics", "session", session, "msg", msg) }
}

var noaEnable = noaadapter.Enable

// enableNoa activates NOA context compression when enabled, falling back on error.
func enableNoa(opts *agentcore.Options, enabled func() bool, root, id string, warn func(string)) {
	if enabled == nil || !enabled() {
		return
	}

	if opts.OnWarn == nil {
		opts.OnWarn = warn
	}

	window := defaultWindowK * 1000
	if opts.Compaction != nil && opts.Compaction.ContextWindow > 0 {
		window = opts.Compaction.ContextWindow
	}

	if err := noaEnable(opts, noaadapter.Options{
		ArchiveBaseDir:    filepath.Join(root, "noa"),
		SessionID:         id,
		OnWarn:            warn,
		ModelContextLimit: window,
	}); err != nil {
		if warn != nil {
			warn("failed to enable noa compression, falling back to built-in compaction: " + err.Error())
		}
		return
	}

	opts.Compaction = nil
	opts.Provider = &noaBudgetProvider{Provider: opts.Provider, window: window}
}
