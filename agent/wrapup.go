package agent

import (
	"strings"
	"sync"

	"github.com/Hugnd-UIT/Zetatech/lib/harness"
)

var (
	hooksMu        sync.RWMutex
	overrideFn     func(agentKey string) (string, bool)
	turnsFn        func(agentKey string) (int, bool)
	timeoutFn      func(agentKey string) (string, bool)
	timeoutTurnsFn func(agentKey string) (int, bool)
)

// SetWrapupOverride installs or clears the wrap-up prompt override hook.
func SetWrapupOverride(f func(agentKey string) (string, bool)) {
	hooksMu.Lock()
	overrideFn = f
	hooksMu.Unlock()
}

// WrapupOverride returns the current wrap-up prompt override hook.
func WrapupOverride() func(agentKey string) (string, bool) {
	hooksMu.RLock()
	defer hooksMu.RUnlock()
	return overrideFn
}

// SetWrapupMaxTurnsOverride installs or clears the wrap-up turn-budget override hook.
func SetWrapupMaxTurnsOverride(f func(agentKey string) (int, bool)) {
	hooksMu.Lock()
	turnsFn = f
	hooksMu.Unlock()
}

// WrapupMaxTurnsOverride returns the current wrap-up turn-budget override hook.
func WrapupMaxTurnsOverride() func(agentKey string) (int, bool) {
	hooksMu.RLock()
	defer hooksMu.RUnlock()
	return turnsFn
}

var defaults = map[string]string{
	"worker":  settleWrapUpPrompt,
	"planner": plannerDefault,
	"manager": managerDefault,
}

var turnDefaults = map[string]int{
	"worker":  10,
	"planner": 10,
	"manager": 10,
}

const genericTurns = 10

const plannerDefault = "Your turn budget for THIS planning round is about to run out — note that only [this round] ends; the system will wake you again as the situation changes to keep planning, the task is not terminated, and you don't need to converge the whole plan here. Land the conclusions this round has already figured out — don't let this round go to waste — but [don't force intents just for the wrap-up] (0 intents this round is still a perfectly normal outcome): (1) if you've identified exploration directions [due for dispatch now], submit them with one add_intent batch call (don't sit on ones you've figured out); (2) for goals proven met by some finding/fact, call prove_goal to mark met (don't miss any); (3) if you've identified a serial exploit chain needing steps, record it with TodoWrite so you can continue dispatching at the next wake. Finish the round directly when done; no summary text needed."

const managerDefault = "Your turn budget is about to run out and this interaction is about to end. Do not start any new exploration/operation. Please summarize for the user **in a single standalone sentence of plain text**: current progress, key conclusions, and the suggested next step."

const genericDefault = "You are about to be terminated because your budget is exhausted. First write back completed-but-unpersisted results, then summarize **in a single standalone sentence of plain text** what you did and which key conclusions you reached (this sentence is shown as this run's result)."

// WrapupDefault returns the built-in default wrap-up prompt for agentKey.
func WrapupDefault(agentKey string) string {
	if d, ok := defaults[agentKey]; ok {
		return d
	}
	return genericDefault
}

// WrapupTurnsDefault returns the built-in wrap-up turn budget for agentKey.
func WrapupTurnsDefault(agentKey string) int {
	if n, ok := turnDefaults[agentKey]; ok {
		return n
	}
	return genericTurns
}

func wrapupPrompt(agentKey string) string {
	if override := WrapupOverride(); override != nil {
		if t, ok := override(agentKey); ok && strings.TrimSpace(t) != "" {
			return t
		}
	}
	return WrapupDefault(agentKey)
}

func wrapupTurns(agentKey string) int {
	if override := WrapupMaxTurnsOverride(); override != nil {
		if v, ok := override(agentKey); ok && v > 0 {
			return v
		}
	}
	return WrapupTurnsDefault(agentKey)
}

func wrapupSettlement(agentKey string, disabled []string) *harness.Settlement {
	return &harness.Settlement{
		Prompt:        wrapupPrompt(agentKey),
		DisabledTools: disabled,
		MaxTurns:      wrapupTurns(agentKey),
	}
}

// SetWrapupTaskTimeoutOverride installs or clears the task-timeout wrap-up prompt hook.
func SetWrapupTaskTimeoutOverride(f func(agentKey string) (string, bool)) {
	hooksMu.Lock()
	timeoutFn = f
	hooksMu.Unlock()
}

// WrapupTaskTimeoutOverride returns the current task-timeout wrap-up prompt hook.
func WrapupTaskTimeoutOverride() func(agentKey string) (string, bool) {
	hooksMu.RLock()
	defer hooksMu.RUnlock()
	return timeoutFn
}

// SetWrapupTaskTimeoutTurnsOverride installs or clears the task-timeout wrap-up turn hook.
func SetWrapupTaskTimeoutTurnsOverride(f func(agentKey string) (int, bool)) {
	hooksMu.Lock()
	timeoutTurnsFn = f
	hooksMu.Unlock()
}

// WrapupTaskTimeoutTurnsOverride returns the current task-timeout wrap-up turn hook.
func WrapupTaskTimeoutTurnsOverride() func(agentKey string) (int, bool) {
	hooksMu.RLock()
	defer hooksMu.RUnlock()
	return timeoutTurnsFn
}

var timeoutDefaults = map[string]string{
	"worker":  workerTimeout,
	"planner": plannerTimeout,
}

const workerTimeout = "**The entire task has reached its timeout limit and is about to end** (not your run's budget — the whole engagement is out of time). This is the last chance: (1) write back [ALL] content you've identified but not yet persisted — new assets with insert_assets, exploration conclusions/facts with record_fact, confirmed findings with report_finding; (2) do not start any new commands/probes; (3) **finally, in a single standalone sentence of plain text** summarize your key conclusions on this intent."

const plannerTimeout = "**The entire task has reached its timeout limit and is about to end** (not this round — the whole task terminates). Based on the current [full] set of facts and findings, make the final goal judgment: for goals proven met by evidence, call prove_goal to mark met (don't miss any). **Do not generate any new intents** (any intent dispatched now won't be executed). Conclude once judged; no summary text needed."

// TaskTimeoutWrapupDefault returns the built-in task-timeout wrap-up prompt for agentKey.
func TaskTimeoutWrapupDefault(agentKey string) string {
	return timeoutDefaults[agentKey]
}

func timeoutPrompt(agentKey string) string {
	if override := WrapupTaskTimeoutOverride(); override != nil {
		if t, ok := override(agentKey); ok && strings.TrimSpace(t) != "" {
			return t
		}
	}
	return TaskTimeoutWrapupDefault(agentKey)
}

func timeoutTurns(agentKey string) int {
	if override := WrapupTaskTimeoutTurnsOverride(); override != nil {
		if v, ok := override(agentKey); ok && v > 0 {
			return v
		}
	}
	return wrapupTurns(agentKey)
}

func wrapupSettlementForTask(agentKey string, disabled []string, clamped bool) *harness.Settlement {
	perRun := wrapupPrompt(agentKey)
	st := &harness.Settlement{
		Prompt:        perRun,
		DisabledTools: disabled,
		MaxTurns:      wrapupTurns(agentKey),
	}
	if clamped {
		if tt := timeoutPrompt(agentKey); tt != "" {
			st.PromptByReason = map[harness.TerminalReason]string{
				harness.ReasonTimeout:  tt,
				harness.ReasonMaxTurns: perRun,
			}
			st.MaxTurns = timeoutTurns(agentKey)
		}
	}
	return st
}
