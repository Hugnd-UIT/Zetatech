package agent

import (
	"bytes"
	"sync"
	"text/template"
	"time"
)

var (
	overrideMu   sync.RWMutex
	overrideHook func(agentKey string) (string, bool)
)

// SetPromptOverride installs or clears the DB system-prompt override hook.
func SetPromptOverride(f func(agentKey string) (string, bool)) {
	overrideMu.Lock()
	overrideHook = f
	overrideMu.Unlock()
}

// PromptOverride returns the current system-prompt override hook.
func PromptOverride() func(agentKey string) (string, bool) {
	overrideMu.RLock()
	defer overrideMu.RUnlock()
	return overrideHook
}

type PlannerVars struct{ Goal, Scope, AssetSummary, DataDir, Now string }
type WorkerVars struct{ ProxyAddr, WorkerName, DataDir, Now string }
type ManagerVars struct{ Goal, AssetSummary, FindingsSummary, DataDir, Now string }
type GoalsVars struct{ EngagementDescription, DataDir, Now string }

func nowStr() string { return time.Now().Format("2006-01-02 15:04:05 MST") }

// renderSystem renders the editable prompt body, falling back to def on template errors.
func renderSystem(agentKey, def string, vars any) string {
	tmpl := def
	if override := PromptOverride(); override != nil {
		if t, ok := override(agentKey); ok && t != "" {
			tmpl = t
		}
	}
	if out, err := renderTmpl(tmpl, vars); err == nil {
		return out
	}
	if out, err := renderTmpl(def, vars); err == nil {
		return out
	}
	return def
}

func renderTmpl(tmpl string, vars any) (string, error) {
	t, err := template.New("p").Option("missingkey=error").Parse(tmpl)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := t.Execute(&buf, vars); err != nil {
		return "", err
	}
	return buf.String(), nil
}

// DefaultAssistantPrompt is the fallback prompt for custom conversational agents.
const DefaultAssistantPrompt = `You are a helpful AI assistant. Answer the user's questions concisely and accurately in English; use the available tools when needed to get the task done. Do only what the user asks; never fabricate information.`

// BuiltinPromptSeeds returns each built-in agent's default prompt template.
func BuiltinPromptSeeds() map[string]string {
	return map[string]string{
		"goals":       goalsDefaultTmpl,
		"planner":     plannerDefaultTmpl,
		"manager":     managerDefaultTmpl,
		"worker":      workerDefaultTmpl,
		"coordinator": coordinatorDefaultTmpl,
		"pentester":   pentesterDefaultTmpl,
	}
}
