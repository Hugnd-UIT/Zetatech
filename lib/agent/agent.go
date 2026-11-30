// Package agentcore is the public entry point of the SDK.
package agent

import (
	"context"
	"errors"
	"iter"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/Hugnd-UIT/Zetatech/lib/compact"
	"github.com/Hugnd-UIT/Zetatech/lib/harness"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/memory"
	"github.com/Hugnd-UIT/Zetatech/lib/permission"
	"github.com/Hugnd-UIT/Zetatech/lib/plan"
	"github.com/Hugnd-UIT/Zetatech/lib/skill"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
	"github.com/Hugnd-UIT/Zetatech/lib/transcript"
)

// Options configures a Session (FR-07).
type Options struct {
	// Provider is the LLM backend (any Anthropic- or OpenAI-format endpoint, or a custom implementation).
	Provider llm.Provider

	// SystemPrompt is the host-controlled system prompt, in segments.
	SystemPrompt       []string
	AppendSystemPrompt []string
	DynamicBoundary    int

	// Tools the agent may call. Defaults to tool.DefaultTools().
	Tools []tool.CoreTool

	// DeferredTools names tools whose schemas are withheld from the model (only their names surface, e.g.
	DeferredTools []string
	// UnlockSet gates which deferred tools are currently callable via ExecuteExtraTool.
	UnlockSet *tool.UnlockSet

	// Permission policy.
	CanUseTool      permission.CanUseTool
	AllowedTools    []string
	DisallowedTools []string
	PermissionMode  permission.Mode

	// Hooks is optional lifecycle instrumentation (Phase 3).
	Hooks harness.HookRunner

	// Compaction, when non-nil, enables automatic context-window management, summarizing with the same Provider.
	Compaction *compact.Config

	// Compactor lets the host take over context management entirely.
	Compactor harness.Compactor

	// OnWarn, when set, receives configuration warnings raised while building the session ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â misconfigurati....
	OnWarn func(string)

	// Plan, when non-nil, enables plan mode (read-only exploration ÃƒÂ¢Ã¢â‚¬Â Ã¢â‚¬â„¢ approval ÃƒÂ¢Ã¢â‚¬Â Ã¢â‚¬â„¢ impleme....
	Plan *PlanOptions

	// Memory, when non-nil, enables persistent long-term memory with RecallMemory/RecordMemory tools and optional auto-inje....
	Memory *MemoryOptions

	// Skills, when non-nil, exposes a Skill tool for invoking named procedures.
	Skills *skill.Registry

	// EnableWebFetch adds the network-facing WebFetch tool (permission-gated).
	EnableWebFetch bool
	// WebFetchProxy, when set, routes WebFetch requests through this http(s) proxy URL (e.g.
	WebFetchProxy string
	// WebFetchCACert is a path to a PEM CA cert WebFetch adds to the system trust pool ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â verifies HTTPS th....
	WebFetchCACert string
	// WebFetchInsecureTLS skips TLS verification for WebFetch (curl -k).
	WebFetchInsecureTLS bool
	// WebFetchCheckRedirect, when set, sees every redirect hop of WebFetch (on the proxied path and on the direct retry); r....
	WebFetchCheckRedirect func(req *http.Request, via []*http.Request) error
	// WebFetchDialContext, when set, opens every WebFetch connection (proxied path and direct retry); a dial error fails th....
	WebFetchDialContext func(ctx context.Context, network, addr string) (net.Conn, error)
	// WebFetchDisableDirectRetry turns off WebFetch's direct (no-proxy) retry after a proxy-caused failure.
	WebFetchDisableDirectRetry bool
	// EnableWebSearch adds the network-facing web_search tool (permission-gated).
	EnableWebSearch bool
	// WebSearchBackend selects the search backend: "ddgs" (DuckDuckGo, no key), "brave-free" (Brave Search API), "tavily" (....
	WebSearchBackend string
	// BraveSearchAPIKey authenticates the "brave-free" backend.
	BraveSearchAPIKey string
	// TavilySearchAPIKey authenticates the "tavily" backend.
	TavilySearchAPIKey string
	// KeenableSearchAPIKey optionally authenticates the "keenable" backend.
	KeenableSearchAPIKey string
	// KeenableSearchTitle is sent as X-Keenable-Title (required on the keyless path).
	KeenableSearchTitle string
	// DeepSeekSearch* configure the "deepseek" backend, which has no search API of its own: it spends one call on DeepSeek'....
	DeepSeekSearchBaseURL string
	DeepSeekSearchAPIKey  string
	DeepSeekSearchModel   string
	// WebSearchProxy, when set, routes web_search requests through this http(s) proxy URL ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â useful when th....
	WebSearchProxy string
	// WebSearchCACert / WebSearchInsecureTLS mirror the WebFetch TLS options for web_search when it runs through a MITM/rec....
	WebSearchCACert      string
	WebSearchInsecureTLS bool
	// Todos, when non-nil, adds the TodoWrite tool backed by this store, letting the host observe the agent's plan/progress....
	Todos *tool.TodoStore
	// AskUser, when non-nil, adds the AskUserQuestion tool so the agent can pause a long task to ask the user a structured....
	AskUser tool.AskUserFunc

	// SystemReminderFunc, when set, is called before each Prompt and its return value is included in the <system-reminder>....
	SystemReminderFunc func() string

	MaxTurns int
	// MaxDuration bounds wall-clock run time, checked at the turn boundary (never mid-stream), so a run ends cleanly rather....
	MaxDuration time.Duration
	// Settlement, when set with a Prompt, runs a bounded wrap-up phase when a budget (MaxTurns/MaxDuration) is hit ÃƒÂ¢Ã¢â€....
	Settlement     *harness.Settlement
	MaxTokens      int
	Temperature    *float64
	MaxConcurrency int
	WorkingDir     string

	// ToolOutputDir, when set, makes oversized tool output spill to a file there (full content preserved) and the tool retu....
	ToolOutputDir      string
	MaxToolOutputChars int

	// UntrustedOutputBoundary, when true, frames every text tool result as untrusted data between nonce-tagged markers befo....
	UntrustedOutputBoundary bool

	// BashEnv holds extra "KEY=VALUE" entries injected into the environment of Bash subprocesses (foreground + background),....
	BashEnv []string

	// Transcript, when non-nil, persists the conversation to an append-only JSONL log so the session can be resumed (see Se....
	Transcript *transcript.Store
	// SessionID names the transcript file.
	SessionID string

	// TokenBudget, when > 0, lets the agent keep working (with budget nudges) after it would otherwise stop, until ~90% of....
	TokenBudget int
	// EscalateMaxTokens retries a max_tokens truncation with a raised output cap before falling back to resume-recovery.
	EscalateMaxTokens bool

	// DisableBackgroundTasks, when true, prevents the SDK from injecting the background-task management tools (TaskOutput,....
	DisableBackgroundTasks bool

	// NonStreaming runs every model call as a single non-streaming request (Provider.Complete) instead of a token stream.
	NonStreaming bool

	// Deps optionally overrides side-effect boundaries (testing/advanced use).
	Deps harness.QueryDeps
}

// PlanOptions configures plan mode.
type PlanOptions struct {
	// Approver decides whether a presented plan is accepted. Nil auto-approves.
	Approver plan.Approver
	// StartInPlanMode begins the session read-only (the agent must ExitPlanMode to implement).
	StartInPlanMode bool
	// TargetMode is the permission mode after approval (default acceptEdits).
	TargetMode permission.Mode
}

// MemoryOptions configures long-term memory.
type MemoryOptions struct {
	Store *memory.Store
	// AutoInject prepends memories relevant to each prompt into the conversation.
	AutoInject bool
	// MaxInject caps auto-injected memories (default 3).
	MaxInject int
	// IncludeIndexInPrompt adds the memory index to the system prompt.
	IncludeIndexInPrompt bool
}

// Session is a long-lived conversation.
type Session struct {
	opts      Options
	registry  *tool.Registry
	compactor harness.Compactor
	planCtrl  *plan.Controller
	messages  []llm.Message
	usage     llm.Usage

	sessionID string
	store     *transcript.Store
	writer    *transcript.Writer
	tasks     *tool.Manager
	unlock    *tool.UnlockSet // deferred-tool call gate (nil when no deferred tools)
}

// NewSession builds a Session, applying defaults.
func NewSession(opts Options) *Session {
	tools := opts.Tools
	if tools == nil {
		tools = tool.DefaultTools()
	}
	if opts.PermissionMode == "" {
		opts.PermissionMode = permission.ModeDefault
	}
	s := &Session{opts: opts}
	// Exactly one context manager.
	if opts.Compactor != nil {
		if opts.Compaction != nil {
			s.warn("both Compactor and Compaction are set ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Compaction is IGNORED. " +
				"They are mutually exclusive context managers; set only one.")
		}
		s.compactor = opts.Compactor
	} else if opts.Compaction != nil {
		s.compactor = compact.New(*opts.Compaction, compact.ProviderSummarizer(opts.Provider, opts.MaxTokens, opts.NonStreaming))
	}
	if opts.Plan != nil {
		start := opts.PermissionMode
		if opts.Plan.StartInPlanMode {
			start = permission.ModePlan
		}
		s.planCtrl = plan.NewController(start, opts.Plan.TargetMode)
		tools = append(tools, plan.Tools(s.planCtrl, opts.Plan.Approver)...)
	}
	if opts.Memory != nil && opts.Memory.Store != nil {
		tools = append(tools, memory.Tools(opts.Memory.Store)...)
	}
	if opts.Skills != nil {
		tools = append(tools, opts.Skills.Tool())
	}
	if opts.EnableWebFetch {
		tools = append(tools, tool.NewWebFetch(tool.WebFetchConfig{Proxy: opts.WebFetchProxy, CACert: opts.WebFetchCACert, InsecureTLS: opts.WebFetchInsecureTLS, CheckRedirect: opts.WebFetchCheckRedirect, DialContext: opts.WebFetchDialContext, DisableDirectRetry: opts.WebFetchDisableDirectRetry}))
	}
	if opts.EnableWebSearch {
		// A misconfigured backend (unknown name, or brave-free without a key) drops the tool rather than failing the whole sess....
		if ws, err := tool.NewWebSearch(tool.WebSearchConfig{Backend: opts.WebSearchBackend, BraveAPIKey: opts.BraveSearchAPIKey, TavilyAPIKey: opts.TavilySearchAPIKey, KeenableAPIKey: opts.KeenableSearchAPIKey, KeenableTitle: opts.KeenableSearchTitle, DeepSeekBaseURL: opts.DeepSeekSearchBaseURL, DeepSeekAPIKey: opts.DeepSeekSearchAPIKey, DeepSeekModel: opts.DeepSeekSearchModel, Proxy: opts.WebSearchProxy, CACert: opts.WebSearchCACert, InsecureTLS: opts.WebSearchInsecureTLS}); err == nil {
			tools = append(tools, ws)
		}
	}
	if opts.Todos != nil {
		tools = append(tools, opts.Todos.Tool())
	}
	if opts.AskUser != nil {
		tools = append(tools, tool.NewAskUserQuestion(opts.AskUser))
	}
	// A session id is always needed (it names the background-task temp dir, and the transcript file when persistence is on).
	s.sessionID = opts.SessionID
	if s.sessionID == "" {
		s.sessionID = transcript.NewSessionID()
	}
	// Background task execution: a per-session manager plus the tools that read and control it.
	if !tool.BackgroundTasksDisabled() && !opts.DisableBackgroundTasks {
		if mgr, err := tool.NewManager(s.sessionID); err == nil {
			s.tasks = mgr
			tools = append(tools, tool.NewTaskOutput(), tool.NewTaskStop(), tool.NewTaskList(), tool.NewMonitor())
		}
	}
	s.registry = tool.NewRegistry(tools...)
	// Deferred tools: withhold their schemas (harness filters by opts.DeferredTools) but keep them callable via the two alw....
	if len(opts.DeferredTools) > 0 {
		s.unlock = opts.UnlockSet
		if s.unlock == nil {
			s.unlock = tool.NewUnlockSet(opts.DeferredTools...)
		}
		s.registry.Add(tool.NewSearchExtraTools(s.registry, opts.DeferredTools))
		s.registry.Add(tool.NewExecuteExtraTool(s.registry, s.unlock))
	}
	if opts.Transcript != nil {
		s.store = opts.Transcript
		s.writer = s.store.NewWriter(s.sessionID, "")
	}
	return s
}

// Close releases session resources, killing any background tasks and removing their temporary output directory.
func (s *Session) Close() error {
	if s.tasks != nil {
		s.tasks.Cleanup()
		s.tasks = nil
	}
	return nil
}

// Messages returns the conversation history.
func (s *Session) Messages() []llm.Message { return s.messages }

// Usage returns cumulative token usage.
func (s *Session) Usage() llm.Usage { return s.usage }

// Reset clears the conversation.
func (s *Session) Reset() { s.messages = nil; s.usage = llm.Usage{} }

// SessionID returns the transcript session id (empty if persistence is off).
func (s *Session) SessionID() string { return s.sessionID }

// UnlockSet returns the session's deferred-tool call gate (nil when no deferred tools).
func (s *Session) UnlockSet() *tool.UnlockSet { return s.unlock }

// Resume reloads a prior conversation from the transcript store, rebuilding the message history and cumulative usage so....
func (s *Session) Resume(sessionID string) error {
	if s.store == nil {
		return errors.New("agentcore: Resume requires Options.Transcript")
	}
	recs, err := s.store.Load(s.store.MainPath(sessionID))
	if err != nil {
		return err
	}
	msgs, usage := transcript.Messages(recs)
	s.messages = cleanResumed(msgs)
	s.usage = usage
	s.sessionID = sessionID
	s.writer = s.store.ResumeWriter(sessionID, transcript.LastUUID(recs))
	return nil
}

// cleanResumed repairs resumed transcript history: 1.
func cleanResumed(msgs []llm.Message) []llm.Message {
	filtered := make([]llm.Message, 0, len(msgs))
	for _, m := range msgs {
		if m.Role == llm.RoleAssistant {
			kept := make([]llm.ContentBlock, 0, len(m.Content))
			for _, b := range m.Content {
				if b.Type == llm.BlockThinking && strings.TrimSpace(b.Signature) == "" {
					continue
				}
				kept = append(kept, b)
			}
			if len(kept) == 0 {
				continue
			}
			m = llm.Message{Role: m.Role, Content: kept}
		}
		filtered = append(filtered, m)
	}
	msgs = llm.PairToolBlocks(filtered)
	for len(msgs) > 0 {
		last := msgs[len(msgs)-1]
		if last.Role == llm.RoleAssistant && len(last.ToolUses()) > 0 {
			msgs = msgs[:len(msgs)-1]
			continue
		}
		break
	}
	return msgs
}

// buildSystemReminder assembles the <system-reminder> content.
func buildSystemReminder(extra string) string {
	date := time.Now().Format("2006-01-02")
	var b strings.Builder
	b.WriteString("<system-reminder>\n# currentDate\nToday's date is ")
	b.WriteString(date)
	b.WriteString(".")
	if extra != "" {
		b.WriteString("\n")
		b.WriteString(extra)
	}
	b.WriteString("\n</system-reminder>")
	return b.String()
}

// warn reports a configuration warning to the host, if it asked for them.
func (s *Session) warn(msg string) {
	if s.opts.OnWarn != nil {
		s.opts.OnWarn("agentcore: " + msg)
	}
}

func (s *Session) system() []string {
	out := append([]string(nil), s.opts.SystemPrompt...)
	out = append(out, s.opts.AppendSystemPrompt...)
	if s.opts.Memory != nil && s.opts.Memory.Store != nil && s.opts.Memory.IncludeIndexInPrompt {
		out = append(out, s.opts.Memory.Store.SystemSegment())
	}
	return out
}

// hookFirer is the optional host-fired subset of the hook system.
type hookFirer interface {
	FireSessionStart(context.Context)
	FireUserPromptSubmit(context.Context, string) string
}

// Prompt appends a user message and streams the agent loop to completion.
func (s *Session) Prompt(ctx context.Context, input string) iter.Seq2[harness.Event, error] {
	// Auto-inject memories relevant to this prompt (Phase 4).
	if s.opts.Memory != nil && s.opts.Memory.AutoInject && s.opts.Memory.Store != nil {
		max := s.opts.Memory.MaxInject
		if max <= 0 {
			max = 3
		}
		if mems := s.opts.Memory.Store.Relevant(input, max); len(mems) > 0 {
			input = input + "\n\n" + memory.RenderForInjection(mems, time.Now())
		}
	}

	// UserPromptSubmit hooks may inject additional context (FR-08.2).
	if hf, ok := s.opts.Hooks.(hookFirer); ok {
		if len(s.messages) == 0 {
			hf.FireSessionStart(ctx)
		}
		if extra := hf.FireUserPromptSubmit(ctx, input); extra != "" {
			input = input + "\n\n" + extra
		}
	}
	// Surface any background-task completions that landed since the previous turn returned, before the new user message.
	if s.tasks != nil {
		if notes := s.tasks.DrainNotifications(); len(notes) > 0 {
			var b strings.Builder
			for i, n := range notes {
				if i > 0 {
					b.WriteString("\n")
				}
				b.WriteString(n.String())
			}
			nm := llm.UserText(b.String())
			s.messages = append(s.messages, nm)
			if s.writer != nil {
				s.writer.RecordMessage(nm, llm.Usage{})
			}
		}
	}
	userMsg := llm.UserText(input)
	s.messages = append(s.messages, userMsg)
	if s.writer != nil {
		s.writer.RecordMessage(userMsg, llm.Usage{})
		ctx = transcript.WithSessionID(ctx, s.sessionID)
	}
	var reminderExtra string
	if s.opts.SystemReminderFunc != nil {
		reminderExtra = s.opts.SystemReminderFunc()
	}
	in := harness.QueryInput{
		Provider:                s.opts.Provider,
		System:                  s.system(),
		DynamicBoundary:         s.opts.DynamicBoundary,
		Messages:                s.messages,
		SystemReminder:          buildSystemReminder(reminderExtra),
		Tools:                   s.registry,
		DeferredTools:           s.opts.DeferredTools,
		MaxTokens:               s.opts.MaxTokens,
		Temperature:             s.opts.Temperature,
		MaxTurns:                s.opts.MaxTurns,
		MaxDuration:             s.opts.MaxDuration,
		Settlement:              s.opts.Settlement,
		MaxConcurrency:          s.opts.MaxConcurrency,
		WorkingDir:              s.opts.WorkingDir,
		Todos:                   s.opts.Todos,
		ToolOutputDir:           s.opts.ToolOutputDir,
		MaxToolOutputChars:      s.opts.MaxToolOutputChars,
		UntrustedOutputBoundary: s.opts.UntrustedOutputBoundary,
		Tasks:                   s.tasks,
		BashEnv:                 s.opts.BashEnv,
		PermissionMode:          s.opts.PermissionMode,
		Allowed:                 s.opts.AllowedTools,
		Disallowed:              s.opts.DisallowedTools,
		CanUseTool:              s.opts.CanUseTool,
		Hooks:                   s.opts.Hooks,
		Compactor:               s.compactor,
		TokenBudget:             s.opts.TokenBudget,
		EscalateMaxTokens:       s.opts.EscalateMaxTokens,
		NonStreaming:            s.opts.NonStreaming,
	}
	if s.writer != nil {
		in.Recorder = s.writer
	}
	if s.planCtrl != nil {
		in.PermissionModeFunc = s.planCtrl.Mode
	}
	inner := harness.Query(ctx, in, s.opts.Deps)
	return func(yield func(harness.Event, error) bool) {
		for ev, err := range inner {
			if ev.Kind == harness.KindResult && ev.Terminal != nil {
				s.messages = ev.Terminal.Messages
				s.usage = ev.Terminal.Usage
			}
			if !yield(ev, err) {
				return
			}
		}
	}
}

// Run is a one-shot convenience: it creates a Session, runs a single prompt to completion, and returns the assistant's....
func Run(ctx context.Context, opts Options, input string) (string, error) {
	s := NewSession(opts)
	defer s.Close()
	var text string
	var rerr error
	for ev, err := range s.Prompt(ctx, input) {
		if err != nil {
			return "", err
		}
		if ev.Kind == harness.KindResult && ev.Terminal != nil {
			text = ev.Terminal.Text
			if ev.Terminal.Err != nil {
				rerr = ev.Terminal.Err
			}
		}
	}
	return text, rerr
}
