// Package guard implements the safety boundary layer: audit logging, intercept rules, and failure attribution.
package guard

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Hugnd-UIT/Zetatech/intercept"
	"github.com/Hugnd-UIT/Zetatech/lib/hook"
)

// AuditEntry records one gated tool call.
type AuditEntry struct {
	TS      int64  `json:"ts"`
	Tool    string `json:"tool"`
	Action  string `json:"action"` // allow|block
	Reason  string `json:"reason,omitempty"`
	Command string `json:"command,omitempty"`
}

// Guard enforces the side-effect policy via agent-core hooks.
type Guard struct {
	mu          sync.Mutex
	audit       []AuditEntry
	attrib      map[string]int
	reg         *hook.Registry
	interceptor *intercept.Interceptor
	targetOnly  bool
	gate        gate
}

// New creates a Guard without user-configured intercept rules.
func New() *Guard { return build(nil) }

// NewWithInterceptor creates a Guard with user-configured intercept rules.
func NewWithInterceptor(ic *intercept.Interceptor) *Guard { return build(ic) }

// NewTargetOnly creates a Guard for planner and main agent with built-in deny rules and target gate only.
func NewTargetOnly(ic *intercept.Interceptor) *Guard {
	g := &Guard{attrib: map[string]int{}, interceptor: ic, targetOnly: true}
	g.bind(ic)
	g.reg = hook.NewRegistry().On(hook.PreToolUse, g.pre)
	return g
}

func build(ic *intercept.Interceptor) *Guard {
	g := &Guard{attrib: map[string]int{}, interceptor: ic}
	g.bind(ic)
	g.reg = hook.NewRegistry().
		On(hook.PreToolUse, g.pre).
		On(hook.PostToolUse, g.post)
	return g
}

// bind avoids storing a typed nil *intercept.Interceptor inside the gate interface.
func (g *Guard) bind(ic *intercept.Interceptor) {
	if ic != nil {
		g.gate = ic
	}
}

// Hooks returns the hook registry to attach to an agent session.
func (g *Guard) Hooks() *hook.Registry { return g.reg }

func (g *Guard) pre(ctx context.Context, ev hook.Event) hook.Result {
	intercept.TouchStatefulHeartbeat(ctx)
	cmd := command(ev)
	res := g.evaluate(ctx, ev, cmd)
	if g.targetOnly {
		return res
	}
	if res.Decision != "block" {
		g.record(ev.ToolName, "allow", "", cmd)
	}
	return res
}

func command(ev hook.Event) string {
	switch ev.ToolName {
	case "Bash", "shell_open":
		var in struct {
			Command string `json:"command"`
		}
		_ = json.Unmarshal(ev.Input, &in)
		return in.Command
	case "shell_send":
		var in struct {
			Text string `json:"text"`
		}
		_ = json.Unmarshal(ev.Input, &in)
		return in.Text
	}
	return ""
}

type gate interface {
	CheckTargets(ctx context.Context, scope intercept.TargetScope, toolName string, input []byte) ([]intercept.TargetRequest, intercept.TargetResult)
	RequestTargets(ctx context.Context, scope intercept.TargetScope, toolName string, input []byte, targets []intercept.TargetRequest, ask *intercept.Decision) intercept.TargetResult
}

const passes = 3

func (g *Guard) scope(ctx context.Context) (intercept.TargetScope, bool) {
	sc, ok := intercept.TargetScopeFromContext(ctx)
	return sc, ok && g.gate != nil && sc.Enabled != nil && sc.Enabled()
}

// evaluate runs built-in/user intercept rules, fallback judge, target gate, and stateful checks.
func (g *Guard) evaluate(ctx context.Context, ev hook.Event, cmd string) hook.Result {
	if g.targetOnly && g.interceptor != nil {
		if dec, ok := g.interceptor.MatchBuiltin(ev.ToolName, ev.Input); ok {
			ctx = intercept.WithCall(ctx, ev.ToolName, ev.Input)
			g.interceptor.Log(ctx, intercept.ConvIDFromContext(ctx), dec, ev.ToolName, ev.Input, "denied")
			return g.block(ev.ToolName, systemMsg(dec.Message), cmd)
		}
	}
	sc, gated := g.scope(ctx)
	rules := !g.targetOnly && g.interceptor != nil && g.interceptor.IsToolEnabled(ev.ToolName)
	persist := g.interceptor != nil && intercept.IsPersistenceTool(ev.ToolName)
	if !rules && !gated && !persist {
		return hook.Result{}
	}
	ctx = intercept.WithCall(ctx, ev.ToolName, ev.Input)
	var dec intercept.Decision
	matched := false
	if persist {
		dec, matched = g.interceptor.MatchPersistence(ev.ToolName, ev.Input)
	}
	if !matched && rules {
		dec, matched = g.interceptor.Match(ev.ToolName, ev.Input)
		if !matched {
			dec, _ = g.interceptor.Judge(ctx, ev.ToolName, ev.Input)
		}
	}
	if dec.Action == "deny" {
		g.interceptor.Log(ctx, intercept.ConvIDFromContext(ctx), dec, ev.ToolName, ev.Input, "denied")
		return g.block(ev.ToolName, systemMsg(dec.Message), cmd)
	}
	var unpinned []intercept.TargetRequest
	if gated {
		var res intercept.TargetResult
		if unpinned, res = g.gate.CheckTargets(ctx, sc, ev.ToolName, ev.Input); res.Code != "" {
			return g.block(ev.ToolName, TargetBlockMessage(res), cmd)
		}
	}
	var ask *intercept.Decision
	switch dec.Action {
	case "allow":
		g.interceptor.Log(ctx, intercept.ConvIDFromContext(ctx), dec, ev.ToolName, ev.Input, "allowed")
	case "ask":
		// Block immediately on cancelled context to avoid orphaned pending DB entries.
		if ctx.Err() != nil {
			return g.block(ev.ToolName, systemMsg("work cancelled; platform safety controls blocked execution"), cmd)
		}
		ask = &dec
	}
	if len(unpinned) > 0 {
		res, merged := g.request(ctx, sc, ev, unpinned, ask)
		if res.Code != "" {
			return g.block(ev.ToolName, TargetBlockMessage(res), cmd)
		}
		if merged {
			ask = nil
		}
	}
	if ask != nil {
		convID := intercept.ConvIDFromContext(ctx)
		if !g.interceptor.HandleAsk(ctx, convID, dec, ev.ToolName, ev.Input) {
			return g.block(ev.ToolName, systemMsg("manual approval not granted (user rejected or approval timed out)"), cmd)
		}
	}
	if err := intercept.CheckStatefulTool(ctx, ev.ToolName, ev.Input, "", ""); err != nil {
		return g.block(ev.ToolName, systemMsg(err.Error()), cmd)
	}
	return hook.Result{}
}

func (g *Guard) request(ctx context.Context, sc intercept.TargetScope, ev hook.Event, unpinned []intercept.TargetRequest, ask *intercept.Decision) (res intercept.TargetResult, merged bool) {
	for pass := 0; pass < passes; pass++ {
		if res = g.gate.RequestTargets(ctx, sc, ev.ToolName, ev.Input, unpinned, ask); res.Code != "" {
			return res, merged
		}
		if res.AskMerged {
			merged, ask = true, nil
		}
		if unpinned, res = g.gate.CheckTargets(ctx, sc, ev.ToolName, ev.Input); res.Code != "" || len(unpinned) == 0 {
			return res, merged
		}
	}
	t := unpinned[0]
	return intercept.TargetResult{
		Code:   intercept.TargetApprovalPending,
		Host:   t.Host,
		Port:   t.Port,
		Reason: fmt.Sprintf("the target is still not covered by a pin after %d approval rounds; its addresses changed again", passes),
	}, merged
}

var guidance = map[string]string{
	intercept.TargetApprovalPending: "The call was not executed. An approval by the operator is needed and may still arrive: retry the same call later. " +
		"Do not rewrite the command, switch tools or substitute an IP address.",
	intercept.TargetDenied: "The call was not executed. The operator did not approve this target: do not retry it and do not reach it another way.",
	intercept.TargetResolveFailed: "The call was not executed and no approval was requested. " +
		"This is a resolver failure on the platform side, not a block by the target. " +
		"Do not rewrite the command, switch tools or substitute an IP address. Retry the same call later, or report the failure.",
	intercept.TargetRuleBlocked: "The call was not executed and no approval was requested. " +
		"The operator's rules exclude this target: do not reach it another way.",
	intercept.TargetTooMany: "The call was not executed and no approval was requested. Name fewer new targets per call.",
	intercept.TargetGateUnavailable: "The call was not executed. This is a failure on the platform side, not a block by the target. " +
		"Retry the same call later, or report the failure.",
}

// TargetBlockMessage formats a target-gate block with code, target, reason, and next-step guidance.
func TargetBlockMessage(res intercept.TargetResult) string {
	reason := capReason(res.Reason)
	if res.Host != "" && !strings.Contains(reason, res.Host) {
		target := res.Host
		if res.Port != 0 {
			target = net.JoinHostPort(res.Host, strconv.Itoa(res.Port))
		}
		reason = "target " + target + ": " + reason
	}
	return "[ZETATECH platform control, not target defense] " + res.Code + ": " + reason + ". " + guidance[res.Code]
}

// systemMsg frames an intercept block as platform control so the model pivots instead of evading.
func systemMsg(reason string) string {
	return "[ZETATECH platform control, not target defense] This call was intercepted by the platform. " +
		"Reason: " + capReason(reason) + ". This operation is forbidden."
}

const maxRunes = 4000

func capReason(s string) string {
	n := 0
	for i := range s {
		if n == maxRunes {
			return s[:i] + " …(truncated)"
		}
		n++
	}
	return s
}

var blockedRe = regexp.MustCompile(`(?i)\b(403|forbidden|waf|blocked|rate.?limit|429|captcha|denied)\b`)

// post classifies Bash results into blocked/error/ok for Observer failure attribution.
func (g *Guard) post(ctx context.Context, ev hook.Event) hook.Result {
	intercept.TouchStatefulHeartbeat(ctx)
	if !ev.IsError {
		intercept.RecordStatefulReadOnly(ctx, ev.ToolName, ev.Input, "", "")
	}
	if ev.ToolName != "Bash" {
		return hook.Result{}
	}
	class := "ok"
	switch {
	case blockedRe.Match(ev.Result):
		class = "blocked"
	case ev.IsError:
		class = "error"
	}
	g.mu.Lock()
	g.attrib[class]++
	g.mu.Unlock()
	return hook.Result{}
}

// Attributions returns failure-attribution counts (Observer / G5).
func (g *Guard) Attributions() map[string]int {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := make(map[string]int, len(g.attrib))
	for k, v := range g.attrib {
		out[k] = v
	}
	return out
}

func (g *Guard) block(tool, reason, cmd string) hook.Result {
	g.record(tool, "block", reason, cmd)
	return hook.Result{Decision: "block", Message: reason}
}

func (g *Guard) record(tool, action, reason, cmd string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.audit = append(g.audit, AuditEntry{TS: time.Now().Unix(), Tool: tool, Action: action, Reason: reason, Command: cmd})
	if len(g.audit) > 2000 {
		g.audit = g.audit[len(g.audit)-2000:]
	}
}

// Audit returns a snapshot of recent gated calls (most recent last).
func (g *Guard) Audit() []AuditEntry {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := make([]AuditEntry, len(g.audit))
	copy(out, g.audit)
	return out
}
