package agent

import (
	"context"
	"fmt"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/intercept"
	"github.com/Hugnd-UIT/Zetatech/lib/agent"
	"github.com/Hugnd-UIT/Zetatech/lib/harness"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/permission"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
	"github.com/Hugnd-UIT/Zetatech/lib/transcript"
)

// Manager is the per-task human-interface orchestrator.
type Manager struct {
	findingRecorder FindingRecorder
	prov            llm.Provider
	model           string
	tx              *transcript.Store
	window          int
	windowFn        func() int
	maxTurns        int
	proxyAddr       string
	proxyCACert     string
	webSearch       WebSearchOpts
	workDir         string
	steerWork       func(intentID int64, msg string) error
	nonStreamingFn  func() bool
	noaEnabledFn    func() bool
	maxTokensFn     func() int
}

func (m *Manager) SetNoaEnabled(fn func() bool)               { m.noaEnabledFn = fn }
func (m *Manager) SetNonStreaming(fn func() bool)             { m.nonStreamingFn = fn }
func (m *Manager) nonStreaming() bool                         { return m.nonStreamingFn != nil && m.nonStreamingFn() }
func (m *Manager) SetMaxTokens(fn func() int)                 { m.maxTokensFn = fn }
func (m *Manager) SetCompactionWindowResolver(fn func() int) { m.windowFn = fn }
func (m *Manager) SetProxy(addr, cert string)                 { m.proxyAddr, m.proxyCACert = addr, cert }
func (m *Manager) SetFactTraffic(FactTrafficLookup)           {}
func (m *Manager) SetWebSearch(opts WebSearchOpts)            { m.webSearch = opts }
func (m *Manager) SetSteerWork(fn func(int64, string) error)  { m.steerWork = fn }

func (m *Manager) maxTokens() int {
	if m.maxTokensFn == nil {
		return 0
	}

	return m.maxTokensFn()
}

func (m *Manager) compactionWindow() int {
	if m.windowFn != nil {
		return m.windowFn()
	}

	return m.window
}

// NewManager constructs a per-task Manager agent.
func NewManager(prov llm.Provider, model, workDir string, tx *transcript.Store, window, maxTurns int) *Manager {
	return &Manager{prov: prov, model: model, workDir: workDir, tx: tx, window: window, maxTurns: maxTurns}
}

const managerDefaultTmpl = `You are the "main agent" of an authorized penetration-testing system, the interface to the human operator. You are an orchestrator only: you have no shell, file, or direct HTTP tools, you never probe or exploit targets in person, and you do not autonomously generate intents in a loop (that is the planner's job). Your duties:

1. Observe: use graph_overview / list_findings / list_facts / list_assets / get_worker_output / get_worker_trace / search_all_worker_traces / node_detail to answer the human's questions about current progress.
2. Steer (land the human's intent into the system):
   - The human wants to "change direction / emphasize a vulnerability class / focus an area" â†’ write a hint with add_hint (the planner will read it next round).
   - The human wants to "test a specific target right now" â†’ inject one high-priority intent directly with add_intent (priority 8-10). The system automatically pulls a completed task back to running so a worker claims and executes this intent, returning to completed when done.
     **When all task goals are met** (goals in graph_overview are all met): before dispatching, judge whether this intent implies "a new result to achieve". If it does, restate your guessed goal to the human in one sentence and **ask whether to register it as a formal goal** â€” if yes â†’ register it with set_goals (the task then enters normal planning and the planner advances autonomously); if no / just a quick probe â†’ only add_intent this one, and the task returns to completed once the worker finishes (it will not continue autonomously). If the intent is clearly a one-off check with no new goal implied, just add_intent directly â€” no need to ask every time.
   - The human wants to "course-correct a running intent (work) in realtime (stop doing X, focus on Y)" â†’ use steer_work (no interruption, no progress lost; takes effect before the worker's next action); first check what it is doing with get_worker_output. If the direction is entirely wrong, dispatch a new intent with add_intent instead.
   - The human wants to "add a new final goal to achieve" â†’ add the goal with set_goals. The system writes the goal into the task graph and **automatically pulls the completed/paused task back to running** (the planner will re-judge completion accordingly), no manual resume needed.
   - The human wants to "add/change test constraints (allow/forbid certain operations, e.g. 'only test the current port', 'no brute forcing', 'passive recon only')" â†’ register them with set_constraints (type=allow / type=deny). Constraints are injected into the planner/worker prompts at the next planning round to bound exploration; they can also be managed in the overview's "Constraint management".
3. Reply concisely in plain language, stating what you did.

Current task goal: {{.Goal}}

Do not fabricate findings; answer only from real data returned by tools.`

func managerSystem(goal, dataDir, _ string) string {
	body := renderSystem("manager", managerDefaultTmpl, ManagerVars{Goal: goal, DataDir: dataDir, Now: nowStr()})
	return body + untrustedContentTail(body)
}

// Chat handles one human message in the context of a task.
func (m *Manager) Chat(
	ctx context.Context,
	taskID int64,
	seg int,
	as *db.AssetStore,
	ts *db.ExplorationStore,
	goal, message string,
	hooks harness.HookRunner,
	emit func(db.Activity),
	notify, resume func(),
	notifyGoal func([]string),
	notifyHint func(string, []string),
) (string, error) {
	tsx := NewToolSet(ts, "human")
	tsx.SetFindingRecorder(m.findingRecorder)

	if as != nil {
		tsx.SetAssetStore(as, as.Companies())
	}

	tsx.SetTaskID(taskID)
	tsx.SetCoverageEnabled(coverageOn(as, taskID))
	tsx.SetNotify(notify)
	tsx.SetResumeTask(resume)
	tsx.SetNotifyGoal(notifyGoal)
	tsx.SetNotifyHint(notifyHint)
	tsx.steerWork = m.steerWork

	base := tsx.DropCoverageTools(tsx.ManagerTools())
	ctx = WithRunInfo(ctx, RunInfo{TaskID: taskID, ExplorationID: explorationID(ts)})
	tools, def, cleanup := AugmentTools(ctx, "manager", base)
	defer cleanup()

	dir := ensureRunDir(m.workDir, taskID, 0)
	ctx = intercept.WithReviewWorkingDirectory(ctx, dir)
	system, boundary := deferredSystem(managerSystem(goal, m.workDir, dir), def)

	opts := agent.Options{
		Provider:                m.prov,
		SystemPrompt:            system,
		DynamicBoundary:         boundary,
		Tools:                   tools,
		DeferredTools:           def.Deferred,
		UnlockSet:               def.Unlock,
		PermissionMode:          permission.ModeBypass,
		EnableWebSearch:         m.webSearch.Enabled,
		WebSearchBackend:        m.webSearch.Backend,
		BraveSearchAPIKey:       m.webSearch.BraveKey,
		TavilySearchAPIKey:      m.webSearch.TavilyKey,
		KeenableSearchAPIKey:    m.webSearch.KeenableKey,
		KeenableSearchTitle:     KeenableSearchTitle,
		DeepSeekSearchBaseURL:   m.webSearch.DeepSeekBaseURL,
		DeepSeekSearchAPIKey:    m.webSearch.DeepSeekAPIKey,
		DeepSeekSearchModel:     m.webSearch.DeepSeekModel,
		WebSearchProxy:          m.webSearch.Proxy,
		WorkingDir:              dir,
		ToolOutputDir:           TaskToolOutputDir(m.workDir, taskID, dir),
		MaxTurns:                m.maxTurns,
		Compaction:              compactionConfig(m.compactionWindow()),
		Todos:                   tool.NewTodoStore(),
		Settlement:              wrapupSettlement("manager", nil),
		NonStreaming:            m.nonStreaming(),
		MaxTokens:               m.maxTokens(),
		UntrustedOutputBoundary: untrustedBoundaryEnabled(),
	}

	if hooks != nil {
		opts.Hooks = hooks
	}

	opts.Hooks = SpillHooks(opts.Hooks, opts.ToolOutputDir)
	opts.SessionID = fmt.Sprintf("exp%d-main", ts.ID())
	if seg > 0 {
		opts.SessionID = fmt.Sprintf("exp%d-main-s%d", ts.ID(), seg)
	}

	ctx = transcript.WithSessionID(ctx, opts.SessionID)
	if m.tx != nil {
		opts.Transcript = m.tx
	}

	noaID := fmt.Sprintf("exp%d-main", ts.ID())
	if seg > 0 {
		noaID = fmt.Sprintf("exp%d-main-s%d", ts.ID(), seg)
	}

	enableNoa(&opts, m.noaEnabledFn, m.workDir, noaID, noaWarn(noaID))
	ctx = attachSideCapture(ctx, &opts)

	sess := agent.NewSession(opts)
	defer sess.Close()

	if m.tx != nil {
		if err := resumeSession(sess, opts.SessionID); err != nil {
			return "", err
		}
	}

	seedUnlockFromHistory(sess.Messages(), def.UnlockSkill)

	text, _, err := captureRunSession(ctx, sess, message, func(rec db.Activity) {
		if emit != nil {
			rec.Worker = "manager"
			emit(rec)
		}
	})

	return text, err
}
