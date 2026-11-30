package agent

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/guard"
	"github.com/Hugnd-UIT/Zetatech/intercept"
	"github.com/Hugnd-UIT/Zetatech/lib/agentcore"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/permission"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
	"github.com/Hugnd-UIT/Zetatech/lib/transcript"
)

// ChatAgent runs task-independent multi-turn conversations for built-in or custom agents.
type ChatAgent struct {
	prov           llm.Provider
	model          string
	workDir        string
	tx             *transcript.Store
	window         int
	proxyAddr      string
	proxyCACert    string
	webSearch      WebSearchOpts
	guard          *guard.Guard
	nonStreamingFn func() bool
	noaEnabledFn   func() bool
	maxTokensFn    func() int
}

func NewChatAgent(prov llm.Provider, model, workDir string, tx *transcript.Store, window int) *ChatAgent {
	return &ChatAgent{prov: prov, model: model, workDir: workDir, tx: tx, window: window}
}

// SetNonStreaming sets the resolver for non-streaming chat completion mode.
func (c *ChatAgent) SetNonStreaming(fn func() bool) { c.nonStreamingFn = fn }

func (c *ChatAgent) nonStreaming() bool { return c.nonStreamingFn != nil && c.nonStreamingFn() }

// SetNoaEnabled sets the resolver for experimental noa context compression.
func (c *ChatAgent) SetNoaEnabled(fn func() bool) { c.noaEnabledFn = fn }

// SetMaxTokens sets the resolver for the per-reply output token cap.
func (c *ChatAgent) SetMaxTokens(fn func() int) { c.maxTokensFn = fn }

func (c *ChatAgent) maxTokens() int {
	if c.maxTokensFn == nil {
		return 0
	}
	return c.maxTokensFn()
}

// SetProxy sets the recording proxy address and trusted CA cert for chat runs.
func (c *ChatAgent) SetProxy(addr, caCert string) { c.proxyAddr, c.proxyCACert = addr, caCert }

// SetWebSearch sets the web_search backend options for chat runs.
func (c *ChatAgent) SetWebSearch(o WebSearchOpts) { c.webSearch = o }

// SetGuard attaches an intercept guard to this chat agent.
func (c *ChatAgent) SetGuard(g *guard.Guard) { c.guard = g }

func workSpec(dir string) string {
	return "\n\n**File output rules**: whenever you need to write a file, write it to the working directory " + dir + " (this is the default CWD — relative paths land here, and you may also use this absolute path) — do not write to /tmp or other absolute paths."
}

func orchestrator(key string) bool { return key == "coordinator" }

func chatSystem(agentKey, dataDir, workDir string) string {
	body := renderSystem(agentKey, DefaultAssistantPrompt, chatVars{DataDir: dataDir, Now: nowStr()})
	body += untrustedContentTail(body)
	if orchestrator(agentKey) {
		return body
	}
	return body + workSpec(workDir) + noiseProfileBlock()
}

func chatBaseTools(agentKey, workDir string) []tool.CoreTool {
	if orchestrator(agentKey) {
		return nil
	}
	return defaultTools(workDir)
}

func assembleChatTools(ctx context.Context, agentKey, workDir, proxyAddr, proxyCACert string) ([]tool.CoreTool, DeferredInfo, func()) {
	base := chatBaseTools(agentKey, workDir)
	tools, def, cleanup := AugmentTools(ctx, agentKey, base)
	if !orchestrator(agentKey) {
		tools = withWebFetch(ctx, tools, proxyAddr, proxyCACert)
	}
	return tools, def, cleanup
}

type chatVars struct{ DataDir, Now string }

const maxSessionID = 64

func validChatSessionID(id string) bool {
	if id == "" || len(id) > maxSessionID {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		switch {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9', c == '_', c == '-':
		default:
			return false
		}
	}
	return true
}

func sessionDirInside(workDir, dir string) bool {
	base := filepath.Clean(filepath.Join(workDir, "sessions"))
	clean := filepath.Clean(dir)
	sep := string(os.PathSeparator)
	return clean == base || strings.HasPrefix(clean, base+sep)
}

// Chat executes one conversational turn for agentKey and resumes prior history by sessionID.
func (c *ChatAgent) Chat(ctx context.Context, agentKey, sessionID, message string, maxTurns int, maxDuration time.Duration, webSearch bool, emit func(db.Activity)) (string, error) {
	ws := c.webSearch
	if !webSearch {
		ws.Enabled = false
	}

	if !validChatSessionID(sessionID) {
		return "", fmt.Errorf("invalid session id %q", sessionID)
	}
	sessionDir := filepath.Join(c.workDir, "sessions", sessionID)
	if !sessionDirInside(c.workDir, sessionDir) {
		return "", fmt.Errorf("invalid session id %q", sessionID)
	}
	makeRunDir(c.workDir, sessionDir)
	ctx = intercept.WithReviewWorkingDirectory(ctx, sessionDir)

	ctx = WithRunInfo(ctx, RunInfo{SessionID: sessionID})
	tools, def, cleanup := assembleChatTools(ctx, agentKey, c.workDir, c.proxyAddr, c.proxyCACert)
	defer cleanup()

	var env []string
	if !orchestrator(agentKey) {
		env = proxyEnv(c.proxyAddr, c.proxyCACert)
	}

	system, boundary := deferredSystem(chatSystem(agentKey, c.workDir, sessionDir), def)
	opts := agentcore.Options{
		Provider:              c.prov,
		SystemPrompt:          system,
		DynamicBoundary:       boundary,
		Tools:                 tools,
		DeferredTools:         def.Deferred,
		UnlockSet:             def.Unlock,
		PermissionMode:        permission.ModeBypass,
		EnableWebSearch:       ws.Enabled,
		WebSearchBackend:      ws.Backend,
		BraveSearchAPIKey:     ws.BraveKey,
		TavilySearchAPIKey:    ws.TavilyKey,
		KeenableSearchAPIKey:  ws.KeenableKey,
		KeenableSearchTitle:   KeenableSearchTitle,
		DeepSeekSearchBaseURL: ws.DeepSeekBaseURL,
		DeepSeekSearchAPIKey:  ws.DeepSeekAPIKey,
		DeepSeekSearchModel:   ws.DeepSeekModel,
		WebSearchProxy:        ws.Proxy,
		BashEnv:               env,
		WorkingDir:            sessionDir,
		MaxTurns:              maxTurns,
		MaxDuration:           maxDuration,
		Compaction:            compactionConfig(c.window),
		Todos:                 tool.NewTodoStore(),
		ToolOutputDir:         SessionToolOutputDir(c.workDir, sessionID, sessionDir),
		Settlement:            wrapupSettlement(agentKey, nil),
		NonStreaming:          c.nonStreaming(),
		MaxTokens:             c.maxTokens(),

		UntrustedOutputBoundary: untrustedBoundaryEnabled(),
	}
	if c.guard != nil {
		opts.Hooks = c.guard.Hooks()
	}
	opts.Hooks = SpillHooks(opts.Hooks, opts.ToolOutputDir)
	opts.SessionID = sessionID
	ctx = transcript.WithSessionID(ctx, opts.SessionID)
	if c.tx != nil {
		opts.Transcript = c.tx
	}

	enableNoa(&opts, c.noaEnabledFn, c.workDir, "chat-"+sessionID, noaWarn("chat-"+sessionID))
	ctx = attachSideCapture(ctx, &opts)
	session := agentcore.NewSession(opts)
	defer session.Close()

	if c.tx != nil {
		if err := resumeSession(session, opts.SessionID); err != nil {
			return "", err
		}
	}
	seedUnlockFromHistory(session.Messages(), def.UnlockSkill)
	text, _, err := captureRunSession(ctx, session, message, func(r db.Activity) {
		if emit != nil {
			r.Worker = agentKey
			emit(r)
		}
	})
	return text, err
}
