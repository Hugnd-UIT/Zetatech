package agent

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/intercept"
	"github.com/Hugnd-UIT/Zetatech/lib/agentcore"
	"github.com/Hugnd-UIT/Zetatech/lib/harness"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/sidequestion"
)

// captureRun drives one agent turn and emits coalesced Activity records.
func captureRun(ctx context.Context, opts agentcore.Options, input string, emit func(db.Activity)) (string, harness.TerminalReason, error) {
	session := agentcore.NewSession(opts)
	defer session.Close()
	return captureRunSession(ctx, session, input, emit)
}

// captureRunSession runs input on an existing session and emits coalesced Activity records.
func captureRunSession(ctx context.Context, session *agentcore.Session, input string, emit func(db.Activity)) (string, harness.TerminalReason, error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)

	poll := newPollLoopDetector()
	hooks, _ := gateConstantHooksFromContext(ctx)
	gate := newGateConstantDetector(hooks)

	ctx, trace := intercept.WithTrace(ctx, input, history(session.Messages()))
	defer trace.Finish()

	// Observe each model call stop reason so refusals are reported cleanly.
	ctx = WithStopTracker(ctx)

	var reason harness.TerminalReason
	record := func(item db.Activity) {
		if item.Kind == "text" || item.Kind == "tool_result" {
			trace.Append(db.InterceptContextEntry{Kind: item.Kind, Tool: item.Tool, ToolUseID: item.ToolUseID, Text: item.Detail, IsError: item.IsError})
		}
		if emit != nil {
			emit(item)
		}
	}

	names := map[string]string{}
	var buf strings.Builder
	var kind string
	flush := func() {
		if buf.Len() == 0 {
			return
		}
		text := strings.TrimSpace(buf.String())
		current := kind
		buf.Reset()
		kind = ""
		if text != "" {
			record(db.Activity{Kind: current, Summary: firstLine(text, 200), Detail: text})
		}
	}
	appendDelta := func(next, text string) {
		if text == "" {
			return
		}
		if kind != "" && kind != next {
			flush()
		}
		kind = next
		buf.WriteString(text)
	}

	last := &runTrace{startedAt: time.Now()}
	var usage *llm.Usage
	var reply string
	var rerr error

	for ev, err := range session.Prompt(ctx, input) {
		if err != nil {
			flush()
			if ctx.Err() != nil {
				sum, detail := terminalText(ctx, &harness.Terminal{Reason: reason, Err: ctx.Err()}, last)
				record(withUsage(db.Activity{Kind: "result", IsError: false, Summary: firstLine(sum, 400), Detail: detail}, usage))
				return reply, reason, ctx.Err()
			}
			record(withUsage(db.Activity{Kind: "result", IsError: true, Summary: "execution error: " + err.Error(), Detail: err.Error()}, usage))
			return reply, reason, err
		}

		switch ev.Kind {
		case harness.KindToolUse:
			if ev.ToolUse == nil {
				continue
			}
			intercept.TouchStatefulHeartbeat(ctx)
			flush()
			names[ev.ToolUse.ID] = ev.ToolUse.Name
			in := string(ev.ToolUse.Input)
			last.start(ev.ToolUse.ID, ev.ToolUse.Name, in)
			trace.Start(ev.ToolUse.ID, ev.ToolUse.Name, ev.ToolUse.Input)
			poll.onToolUse(ev.ToolUse.ID, ev.ToolUse.Name, in)
			gate.onToolUse(ev.ToolUse.ID, ev.ToolUse.Name, in)
			record(db.Activity{
				Kind:      "tool_use",
				Tool:      ev.ToolUse.Name,
				ToolUseID: ev.ToolUse.ID,
				Summary:   ev.ToolUse.Name + " " + firstLine(in, 200),
				Detail:    in,
			})

		case harness.KindToolResult:
			if ev.ToolResult == nil {
				continue
			}
			intercept.TouchStatefulHeartbeat(ctx)
			flush()
			out := joinText(ev.ToolResult.Content)
			last.done(ev.ToolResult.ToolUseID)
			trace.Complete(ev.ToolResult.ToolUseID, out, ev.ToolResult.IsError)
			record(db.Activity{
				Kind:      "tool_result",
				Tool:      names[ev.ToolResult.ToolUseID],
				ToolUseID: ev.ToolResult.ToolUseID,
				IsError:   ev.ToolResult.IsError,
				Summary:   firstLine(out, 200),
				Detail:    out,
			})
			if recs, swept := gate.onToolResultMulti(ev.ToolResult.ToolUseID, out, ev.ToolResult.IsError); len(recs) > 0 || swept {
				if hooks.RecordGateConstant != nil {
					for _, item := range recs {
						if fid, err := hooks.RecordGateConstant(item); err == nil && fid > 0 {
							record(db.Activity{
								Kind:    "text",
								Summary: fmt.Sprintf("Recorded gate_constant fact #%d on %s%s (HTTP %d across %d probes)", fid, item.Host, item.Path, item.Status, item.SampleCount),
							})
						}
					}
				}
				if swept {
					cancel(ErrSweepLoopDetected)
					return reply, reason, ErrSweepLoopDetected
				}
			}
			if poll.onToolResult(ev.ToolResult.ToolUseID, out, ev.ToolResult.IsError) {
				cancel(ErrPollLoopDetected)
				return reply, reason, ErrPollLoopDetected
			}

		case harness.KindText:
			appendDelta("text", ev.Text)

		case harness.KindThinking:
			appendDelta("thinking", ev.Text)

		case harness.KindUsage:
			// Keep buffered final text so KindResult can deduplicate it.
			if ev.Usage != nil {
				u := *ev.Usage
				usage = &u
				record(db.Activity{
					Kind:             "usage",
					InputTokens:      &u.InputTokens,
					OutputTokens:     &u.OutputTokens,
					CacheReadTokens:  &u.CacheReadTokens,
					CacheWriteTokens: &u.CacheWriteTokens,
				})
			}

		case harness.KindResult:
			if ev.Terminal != nil {
				if ev.Terminal.Reason != harness.ReasonAbortedStreaming {
					sidequestion.Finish(ctx, ev.Terminal.Messages)
				}
				reply = ev.Terminal.Text
				reason = ev.Terminal.Reason
				if kind == "text" && strings.TrimSpace(buf.String()) == strings.TrimSpace(ev.Terminal.Text) {
					buf.Reset()
					kind = ""
				}
				flush()
				sum, detail := ev.Terminal.Text, ev.Terminal.Text
				if sum == "" || ev.Terminal.Reason == harness.ReasonAbortedTools || ev.Terminal.Reason == harness.ReasonAbortedStreaming {
					sum, detail = terminalText(ctx, ev.Terminal, last)
				}
				u := ev.Terminal.Usage
				code, _, _, aborted := AbortReason(ctx)
				isErr := ev.Terminal.Err != nil && !(aborted && code == "operator_handoff")
				record(db.Activity{
					Kind:             "result",
					IsError:          isErr,
					Summary:          firstLine(sum, 400),
					Detail:           detail,
					InputTokens:      &u.InputTokens,
					OutputTokens:     &u.OutputTokens,
					CacheReadTokens:  &u.CacheReadTokens,
					CacheWriteTokens: &u.CacheWriteTokens,
				})
				if ev.Terminal.Err != nil {
					rerr = ev.Terminal.Err
				}
			}
		}
	}

	flush()
	return reply, reason, rerr
}

func withUsage(item db.Activity, usage *llm.Usage) db.Activity {
	if usage == nil {
		return item
	}
	u := *usage
	item.InputTokens = &u.InputTokens
	item.OutputTokens = &u.OutputTokens
	item.CacheReadTokens = &u.CacheReadTokens
	item.CacheWriteTokens = &u.CacheWriteTokens
	return item
}

// joinText joins all non-empty text blocks from a tool result.
func joinText(blocks []llm.ContentBlock) string {
	var buf strings.Builder
	for _, block := range blocks {
		if block.Type == llm.BlockText && block.Text != "" {
			if buf.Len() > 0 {
				buf.WriteByte('\n')
			}
			buf.WriteString(block.Text)
		}
	}
	return buf.String()
}

// firstLine returns a single-line rune-capped preview.
func firstLine(s string, max int) string {
	s = strings.TrimSpace(s)
	if head, _, found := strings.Cut(s, "\n"); found {
		s = head
	}
	if utf8.RuneCountInString(s) > max {
		s = string([]rune(s)[:max]) + "…"
	}
	return s
}

// history extracts visible session messages for audit context, excluding thinking blocks.
func history(messages []llm.Message) []db.InterceptContextEntry {
	var entries []db.InterceptContextEntry
	for _, message := range messages {
		for _, block := range message.Content {
			entry := db.InterceptContextEntry{Kind: string(message.Role)}
			switch block.Type {
			case llm.BlockText:
				entry.Text = block.Text
			case llm.BlockToolUse:
				entry.Kind, entry.Tool, entry.ToolUseID, entry.Text = "tool_use", block.Name, block.ID, string(block.Input)
			case llm.BlockToolResult:
				entry.Kind, entry.ToolUseID, entry.Text, entry.IsError = "tool_result", block.ToolUseID, joinText(block.Content), block.IsError
			default:
				continue
			}
			entries = append(entries, entry)
		}
	}
	return entries
}
