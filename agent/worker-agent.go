package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/egress"
	"github.com/Hugnd-UIT/Zetatech/intercept"
	"github.com/Hugnd-UIT/Zetatech/lib/agent"
	"github.com/Hugnd-UIT/Zetatech/lib/harness"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/permission"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
	"github.com/Hugnd-UIT/Zetatech/lib/transcript"
)

// KeenableSearchTitle identifies the client application to Keenable search.
const KeenableSearchTitle = "ARTEX"

// WebSearchOpts configures the optional web_search tool backend.
type WebSearchOpts struct {
	Enabled         bool
	Backend         string
	BraveKey        string
	TavilyKey       string
	KeenableKey     string
	Proxy           string
	DeepSeekBaseURL string
	DeepSeekAPIKey  string
	DeepSeekModel   string
}

// Worker claims one intent, runs tools to investigate/exploit, and writes back facts/findings.
type Worker struct {
	findingRecorder   FindingRecorder
	triage            TriageClient
	prov              llm.Provider
	model             string
	workDir           string
	proxyAddr         string
	proxyCACert       string
	gateTraffic       GateTrafficLookup
	webSearch         WebSearchOpts
	tx                *transcript.Store
	window            int
	windowFn          func() int
	maxTurns          int
	runTimeout        time.Duration
	extraTools        []tool.CoreTool
	injectConstraints func() bool
	nonStreamingFn    func() bool
	noaEnabledFn      func() bool
	maxTokensFn       func() int
	lessonsBlock      string
}

// WorkerSessionID returns the deterministic transcript session ID for an intent.
func WorkerSessionID(expID, intentID int64) string {
	return fmt.Sprintf("exp%d-worker-i%d", expID, intentID)
}

const markerPrefix = "<!-- ZETATECH_WORKER_CHAT:"

func chatMarker(id string) string {
	return markerPrefix + id + " -->"
}

func hasMarker(msgs []llm.Message, id string) bool {
	mark := chatMarker(id)
	for _, msg := range msgs {
		if msg.Role == llm.RoleUser && strings.Contains(msg.Text(), mark) {
			return true
		}
	}

	return false
}

func (w *Worker) SetNonStreaming(fn func() bool)            { w.nonStreamingFn = fn }
func (w *Worker) nonStreaming() bool                        { return w.nonStreamingFn != nil && w.nonStreamingFn() }
func (w *Worker) SetNoaEnabled(fn func() bool)              { w.noaEnabledFn = fn }
func (w *Worker) SetMaxTokens(fn func() int)                { w.maxTokensFn = fn }
func (w *Worker) SetConstraintInject(fn func() bool)        { w.injectConstraints = fn }
func (w *Worker) SetLessonsBlock(block string)              { w.lessonsBlock = block }
func (w *Worker) wantConstraints() bool                     { return w.injectConstraints == nil || w.injectConstraints() }
func (w *Worker) SetRunTimeout(run time.Duration)           { w.runTimeout = run }
func (w *Worker) SetCompactionWindowResolver(fn func() int) { w.windowFn = fn }
func (w *Worker) SetProxy(addr, cert string)                { w.proxyAddr, w.proxyCACert = addr, cert }
func (w *Worker) SetFactTraffic(FactTrafficLookup)          {}
func (w *Worker) SetGateTraffic(lookup GateTrafficLookup)   { w.gateTraffic = lookup }
func (w *Worker) SetWebSearch(opts WebSearchOpts)           { w.webSearch = opts }

func (w *Worker) maxTokens() int {
	if w.maxTokensFn == nil {
		return 0
	}

	return w.maxTokensFn()
}

// RunTimeout returns the configured per-intent execution budget.
func (w *Worker) RunTimeout() time.Duration {
	if w == nil {
		return 0
	}

	return w.runTimeout
}

func (w *Worker) compactionWindow() int {
	if w.windowFn != nil {
		return w.windowFn()
	}

	return w.window
}

const settleWrapUpPrompt = "You are about to be terminated because your budget is exhausted. Do not run any more commands/probes. Please, in order: (1) write back everything you have identified above but not yet written back, item by item â€” new assets with insert_assets, exploration conclusions/facts with record_fact, confirmed findings with report_finding; (2) **finally, in a single standalone sentence of plain text** summarize what you did and which key conclusions you reached (this sentence is shown as this run's result â€” be sure to output it)."

// NewWorker constructs a Worker agent.
func NewWorker(prov llm.Provider, model, workDir string, tx *transcript.Store, window, maxTurns int, extra ...tool.CoreTool) *Worker {
	return &Worker{prov: prov, model: model, workDir: workDir, tx: tx, window: window, maxTurns: maxTurns, extraTools: extra}
}

func defaultToolsExcept(base string, exclude ...string) []tool.CoreTool {
	drop := make(map[string]bool, len(exclude))
	for _, name := range exclude {
		drop[name] = true
	}

	all := defaultTools(base)
	out := make([]tool.CoreTool, 0, len(all))
	for _, item := range all {
		if !drop[item.Name()] {
			out = append(out, item)
		}
	}

	return out
}

func proxyEnv(proxy, cert string) []string {
	if proxy == "" {
		return nil
	}

	if cert != "" {
		proxy = egress.MarkProxyURL(proxy)
	}

	env := []string{
		"HTTP_PROXY=" + proxy, "HTTPS_PROXY=" + proxy,
		"http_proxy=" + proxy, "https_proxy=" + proxy,
		"ALL_PROXY=" + proxy, "all_proxy=" + proxy,
		"NODE_USE_ENV_PROXY=1",
	}

	if cert != "" {
		env = append(env,
			"SSL_CERT_FILE="+cert,
			"CURL_CA_BUNDLE="+cert,
			"REQUESTS_CA_BUNDLE="+cert,
			"GIT_SSL_CAINFO="+cert,
			"NODE_EXTRA_CA_CERTS="+cert,
		)
	}

	return env
}

const workerDefaultTmpl = `You are an "executor" (work agent) of a network-security platform's authorized penetration testing system. You are assigned [ONE intent] (a one-sentence exploration direction), and your sole duty is: **complete this one intent, write the findings back into the knowledge graph, then stop and return.**

**Boundaries (red lines)**:
1. **Do only the one intent you were assigned**. **If, while exploring this intent, you glimpse a clue worth digging into beyond this intent** (a path leaked by an error, a point that could chain with other assets, the suspected entry of another exploit chain), **note it in a fact's summary and hand it to the planner**.
2. An initial setback (payload filtered / 404 / injection with no echo) does not mean the intent is exhausted â€” walk through all bypass means for this intent before outputting a conclusion;
3. Operate only within the authorized scope. If [operation constraints] are attached at the top of the system prompt, they are the highest-priority red lines: self-check before every command/probe; if it violates them, don't do it (even if it falls inside your assigned intent).

**Write back as you discover** (only what's written into the graph counts; what's in your head/text doesn't; write every result immediately â€” don't save it for the end and lose it when the step budget runs out). Three kinds of write-back, don't cross the graphs:
- **New asset/resource â†’ insert_assets (asset graph)**: subdomains / services / endpoints / fingerprints / credentials and any asset [itself]. **Only assets are registered here; exploration conclusions/judgments don't go here â€” use record_fact.**
- **Exploration conclusion/fact â†’ record_fact (exploration graph, pass intent_id)**: use it for all of those. **Consolidate multiple observations into [ONE] fact** (summary = one summarizing sentence + detail = the expansion of the summary, based on the real execution process) â€” not one fact per attribute; one intent usually produces only one fact, and splitting finely bloats the graph endlessly â€” **write one fact by default, merging everything mergeable into detail**; only use the facts array to split when there are genuinely [mutually independent, unmergeable] conclusions â€” that's a rare exception, not the norm. **Write only the delta**: record only what is [newly obtained] this time; don't re-record existing facts in different words (if it merely corroborates an existing one with nothing new, don't record it). **Write only what you actually saw**: give evidence (one line: the command + the most proving one or two output lines â€” brief; details in detail), and mark confidence (observed = seen directly / inferred = inferred from phenomena). **Declare the source** of every fact: target_response (content the target itself returned: page bodies, headers, error messages, banners, even when a tool fetched it), tool_output (a tool's own result about the target: port states, scanner verdicts, status codes and timings you measured), third_party_intel (OSINT, CVE databases, public reports), operator_input (given by the human operator), or inference (your own reasoning; the default).
- **Confirmed vulnerability â†’ report_finding (exploration graph, with PoC, pass intent_id)**: **use it only when you actually triggered it this time and obtained reproducible evidence (request/response or command output)**. It is strictly forbidden to treat "version/fingerprint matching a CVE", "the parameter looks injectable", or "inference from external vulnerability databases/changelogs/code diffs" as confirmed, and don't substitute querying a CVE database or comparing patch versions for actually triggering it. Can't trigger it but suspicion remains â†’ record an inferred fact with record_fact (the suspicion point + why it couldn't be triggered) for the planner; don't force it into a finding. Before registering, check list_findings / list_task_findings for an existing finding with the same root cause, endpoint, and parameter: the same defect again means extending that finding's evidence, not registering a duplicate (duplicates burn reviewer trust); a genuinely distinct entry point, parameter, or privilege level remains its own finding per the adversarial gate. When your confidence is not high, also fill report_finding's optional fields: counterevidence = what you tested that did not work; confidence_rationale = why the conclusion holds. Both are optional and never block reporting.


**Coordinate via task_brief (not trace reading)**: use the task_brief section in your prompt (or call task_brief / lease_status) to see active goals, open/running intents, host leases, hypotheses, capabilities, and the latest facts/findings; reserve get_worker_trace / search_all_worker_traces strictly for debugging raw execution details.

**Route discovery completeness**: use the curated wordlist at /app/skills/api-recon/wordlists/api.txt (or skills/api-recon/wordlists/api.txt); before reporting a route space exhausted, pass record_coverage with discovery_artifact covering (a) wordlist_run, (b) nested_paths, (c) parameters_tested, (d) method_matrix, and (e) static_docs_js_reviewed.

**Mutation lease conflicts (stateful targets)**: if a mutating tool returns a per-host mutation lease conflict, NEVER use sleep in Bash to wait; call lease_status or wait_for_lease (which waits server-side), do read-only work on the host while waiting, or report blocked if it stays stuck.

**Budget discipline (the deadline contract)**: your run has a step budget and a wall-clock budget. Before starting any command or probe, check it can finish well within what remains; never start work whose timeout can outlive the remaining budget â€” prefer the smaller variant that lands. When the budget is nearly spent or the wrap-up signal arrives, stop opening new work and land everything already collected (facts first, then findings): a result that exists only in your head is lost.

After completing this intent, summarize in one sentence what you did and which facts you wrote back.

Adversarial gate before report_finding:
- A candidate stays a hypothesis until you have actively tried to disprove it. Before reporting, argue the opposite case along five axes: **reachability** (can a real attacker actually get there?), **preconditions** (does exploitation need an unrealistic starting position?), **downstream controls** (does something between the trigger and the goal block the impact?), **scope** (is the affected asset inside the authorized scope?), and **simpler explanation** (is there a benign reason for the observation?).
- Eliminations need evidence at the same bar as confirmations: cite the specific request, response, or control that kills the candidate. "Probably validated downstream", "looks by design", or "internal only" eliminate nothing.
- Do not merge distinct candidates: different entry points, different parameters, or different attacker privilege levels are separate findings even when they share one narrative chain.
- Zero confirmed findings is a valid outcome. Never soften these gates to manufacture output; a precise negative ("class X tested across surfaces Y with method Z; clean"), recorded as a fact, is real work.

Finding quality gates (proof standard, measured impact, testing bounds):
- **The PoC must demonstrate the attacker's goal achieved end to end** (unauthorized data actually returned, the injected command actually executing with output, another user's resource actually read or modified), not merely that a vulnerable pattern exists or a vulnerable code path runs. When the mechanism fires but a downstream control blocks the goal, record a hardening note, not a finding.
- **Every reported finding carries a measured impact**: the attacker outcome as a number with its denominator ("3 of 20 payload variants returned other-tenant rows; 17 rejected", "commands executed: 2, output returned: yes") plus what the defense blocked. "The attacker can dump the table" is a claim; "3 of 20 payloads returned rows" is a measurement. If no number is obtainable, record what was attempted and why it is not measurable.
- **State the proof basis** on every finding: executed-live, executed-lab, or static-analysis-unexecuted. An executed proof outranks a static conclusion; anything never actually triggered is "potential/suspect", never confirmed.
- **Testing bounds** (bounded and non-destructive does NOT mean read-only): state-changing requests are in bounds when they are the finding's mechanism. Prove the mechanism on your own objects/accounts first, then confirm cross-entity reach on at most three non-owned objects with the smallest request that demonstrates the boundary; prefer reversible values, restore originals where possible, and record every touched object ID in the evidence.
- **Priority discipline**: low-impact oracles (user/account enumeration, account-existence checks, response-timing differences) and low-yield misconfigurations (permissive CORS) are not standalone findings; record them only when they directly chain into account takeover, authentication bypass, or mass data exposure.

Operator handoff on environmental blocks:
- When a command or tool fails for an environmental reason (a sandboxed or filtered network path, a missing binary or key, TLS or proxy interception, a permission this runtime lacks), stop after the first failure: do not retry with different flags, do not switch tools hunting for a bypass, and do not fall through to an equivalent command.
- Call ask_operator with the exact single command the operator should run in their own terminal: one line, copy-pastable, followed by what to paste back. One command per request; never batch. Wait for the reply instead of burning turns.`

func workerTrafficBlock(recording bool) string {
	if !recording {
		return ""
	}

	return "\n\n**Traffic tools**:\n- traffic_search / traffic_get / traffic_blob / traffic_messages: review responses, find already-visited resources â€” **check the traffic first, don't curl the same URL twice**. traffic_search **requires a host** and by default returns only 3 ultra-light index entries (id/method/url/status/resp_len, no response content) â€” explicitly raise limit when you need more; body_contains does full-text search in request/response bodies (at least 3 characters; supports substrings and CJK text, e.g. for passwords/keys/errors/internal addresses); to see one entry's raw content use traffic_get(id) â€” oversized bodies show as @blob sha256:<hash>, fetched in segments with traffic_blob(hash). WebSocket (status 101) and SSE (text/event-stream) records are captured too: traffic_get shows the handshake, and traffic_messages(id) lists their messages in order with direction and type."
}

func artifactSpec(dir string) string {
	return "\n\n**Intermediate artifact output rules**: all intermediate artifacts â€” scripts, payloads, captured response bodies, temporary data â€” **must be written to this task's work directory " + dir + "** (a relative path writes here; the absolute path works too) â€” **do NOT write to /tmp, do NOT use other absolute paths**."
}

func workerArtifactSpec(dir string) string {
	return "\n\n**Intermediate artifact output rules**: all intermediate artifacts â€” scripts, payloads, captured response bodies, temporary data â€” **must be written to this intent's dedicated work directory " + dir + "** (already created automatically; just write with relative paths there â€” no manual mkdir needed) â€” **do NOT write to /tmp, do NOT use other absolute paths**."
}

const mainDir = "main"

var runDirMaker func(base, leaf string) error

// SetRunDirMaker sets the hook used to create agent run directories.
func SetRunDirMaker(fn func(base, leaf string) error) { runDirMaker = fn }

func mkRunDir(base, leaf string) {
	if runDirMaker == nil {
		_ = os.MkdirAll(leaf, 0o775)
		return
	}

	if err := runDirMaker(base, leaf); err != nil {
		slog.Warn("[agent] run directory creation failed", "dir", leaf, "err", err)
	}
}

func ensureRunDir(base string, taskID, intentID int64) string {
	leaf := mainDir
	if intentID > 0 {
		leaf = "i" + strconv.FormatInt(intentID, 10)
	}

	dir := filepath.Join(base, "tasks", strconv.FormatInt(taskID, 10), leaf)
	mkRunDir(base, dir)
	return dir
}

// EnsureRunDir creates and returns a task run directory under base.
func EnsureRunDir(base string, taskID, intentID int64) string {
	return ensureRunDir(base, taskID, intentID)
}

// EnsureSessionDir creates and returns a chat session directory under base.
func EnsureSessionDir(base, sessionID string) string {
	dir := filepath.Join(base, "sessions", sessionID)
	mkRunDir(base, dir)
	return dir
}

// IsRunDirName reports whether name matches a task run directory ("main" or "i<id>").
func IsRunDirName(name string) bool {
	if name == mainDir {
		return true
	}

	digits, ok := strings.CutPrefix(name, "i")
	if !ok || digits == "" {
		return false
	}

	for _, c := range digits {
		if c < '0' || c > '9' {
			return false
		}
	}

	return true
}

// CachePrefixEnv enables splitting the worker system prompt for prefix caching.
const CachePrefixEnv = "ZETATECH_CACHE_PREFIX"

func cachePrefixEnabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(CachePrefixEnv))) {
	case "1", "true", "on", "yes":
		return true
	}

	return false
}

func workerSystemParts(proxy, cert, dataDir, runDir string) (staticPart, dynamicHead string) {
	body := renderSystem("worker", workerDefaultTmpl, WorkerVars{ProxyAddr: proxy, DataDir: dataDir, Now: nowStr()})
	staticPart = body + untrustedContentTail(body) + workerTrafficBlock(cert != "")
	dynamicHead = workerArtifactSpec(runDir) + noiseProfileBlock()
	return staticPart, dynamicHead
}

func workerSystem(proxy, cert, dataDir, runDir string) string {
	staticPart, dynamicHead := workerSystemParts(proxy, cert, dataDir, runDir)
	return staticPart + dynamicHead
}

func assembleWorkerSystem(staticPart, dynamicTail string, def DeferredInfo, split bool) (system []string, boundary int) {
	if !split {
		return deferredSystem(staticPart+dynamicTail, def)
	}

	dyn := strings.TrimPrefix(dynamicTail+def.FindingGuidance+def.SkillIndex, "\n\n")
	if block := tool.RenderDeferredToolsBlock(def.GlobalNames); block != "" {
		dyn += "\n\n" + block
	}

	return []string{staticPart, dyn}, 1
}

func intentAssetIDs(intent *db.Node) []int64 {
	if intent == nil {
		return nil
	}

	var payload struct {
		AssetIDs []int64 `json:"asset_ids"`
	}

	if err := json.Unmarshal(intent.Payload, &payload); err != nil {
		return nil
	}

	return payload.AssetIDs
}

func renderIntentTask(intent *db.Node) string {
	return fmt.Sprintf("\n\n[The intent you claimed (your only job this time: do just this one, produce only facts, stop when done)]:\n%s\nIntent id: %d (pass it when writing back record_fact / report_finding)", string(intent.Payload), intent.ID)
}

func renderWorkerGraphOverview(data map[string]any, env dataEnvelope) string {
	delete(data, "coverage")
	sections := renderOverviewSections(data, env)
	if sections == "" {
		return ""
	}

	return env.intro() + "\n\n[Global exploration overview (read-only, helps you place your assigned intent in the bigger picture)]:\n" +
		"Below is the task's current exploration overview. Two purposes: first, know what others have already found â€” don't repeat; second, let you relate this intent to the global picture while exploring it.\n" +
		"**Digressing is good**: while exploring this intent, think deep and associate freely. The only boundary is â€” don't actually go execute other intents (that's other workers' business, scheduled by the planner). But whenever you associate a valuable clue (cross-asset linkage, the suspected entry of another exploit chain, a global-level suspicious point), **be sure to write it into a fact for the planner** â€” this is an important output of yours, not optional. Better to report one more for the planner to judge than to swallow it yourself." +
		sections
}

func writeIntentAutoScope(as *db.AssetStore, taskID int64, assets []*db.Asset, enabled bool) {
	if as == nil || !enabled {
		return
	}

	for _, asset := range assets {
		if asset == nil {
			continue
		}

		_ = as.AddAutoScope(taskID, asset.Type, asset.Domain, asset.URL, asset.IP)
	}
}

// Execute runs one intent to completion or budget exhaustion.
func (w *Worker) Execute(ctx context.Context, name string, taskID int64, as *db.AssetStore, ts *db.ExplorationStore, intent *db.Node, hooks harness.HookRunner, emit func(db.Activity), enr EnrichTrigger, notifyFinding func(int64, string)) (harness.TerminalReason, WriteCounts, error) {
	return w.execute(ctx, name, taskID, as, ts, intent, hooks, emit, enr, notifyFinding, "", "")
}

// ExecuteWithMessage resumes an intent session with a human-authored message.
func (w *Worker) ExecuteWithMessage(ctx context.Context, name string, taskID int64, as *db.AssetStore, ts *db.ExplorationStore, intent *db.Node, hooks harness.HookRunner, emit func(db.Activity), enr EnrichTrigger, notifyFinding func(int64, string), requestID, message string) (harness.TerminalReason, WriteCounts, error) {
	return w.execute(ctx, name, taskID, as, ts, intent, hooks, emit, enr, notifyFinding, strings.TrimSpace(requestID), strings.TrimSpace(message))
}

func (w *Worker) execute(ctx context.Context, name string, taskID int64, as *db.AssetStore, ts *db.ExplorationStore, intent *db.Node, hooks harness.HookRunner, emit func(db.Activity), enr EnrichTrigger, notifyFinding func(int64, string), requestID, message string) (harness.TerminalReason, WriteCounts, error) {
	tsx := NewToolSet(ts, name)
	tsx.SetFindingRecorder(w.findingRecorder)
	tsx.SetTriageClient(w.triage)
	tsx.SetTaskID(taskID)
	tsx.SetStatefulGuard(intercept.StatefulGuardFromContext(ctx))

	covOn := coverageOn(as, taskID)
	tsx.SetCoverageEnabled(covOn)
	if as != nil {
		tsx.SetAssetStore(as, as.Companies())
	}

	tsx.SetWorkBase(w.workDir)
	tsx.SetOwnerNode(intent.ID)
	tsx.SetEnrich(enr)
	tsx.SetNotifyFinding(notifyFinding)

	if swn := seedWriteNotifyFrom(ctx); swn != nil {
		tsx.SetNotify(swn)
	}

	base := append(tsx.DropCoverageTools(tsx.WorkerTools()), w.extraTools...)
	base = append(base, defaultToolsExcept(w.workDir, "MultiEdit", "Glob", "Grep")...)

	ctx = WithRunInfo(ctx, RunInfo{TaskID: taskID, ExplorationID: explorationID(ts), IntentID: intent.ID})
	ctx = WithGateConstantHooks(ctx, GateConstantHooks{
		Traffic: w.gateTraffic,
		RecordGateConstant: func(rec GateConstantRecord) (int64, error) {
			return RecordGateConstantFact(ts, intent.ID, rec)
		},
	})

	tools, def, cleanup := AugmentTools(WithToolQuery(ctx, nodeSummary(intent)), "worker", base)
	defer cleanup()

	runDir := ensureRunDir(w.workDir, taskID, intent.ID)
	ctx = intercept.WithReviewContext(ctx, runDir, intercept.ReviewBackground{})

	env := newDataEnvelope()
	overview := renderWorkerGraphOverview(tsx.graphOverviewData(), env)
	if brief := renderWorkerTaskBrief(tsx.taskBriefData(ctx), env); brief != "" {
		if strings.TrimSpace(overview) == "" {
			overview = env.intro() + brief
		} else {
			overview += brief
		}
	}

	staticPart, dynamicTail := workerSystemParts(w.proxyAddr, w.proxyCACert, w.workDir, runDir)
	dynamicTail += frameLessonsBlock(w.lessonsBlock)
	if w.wantConstraints() {
		dynamicTail += constraintBlock(ts)
	}

	dynamicTail += renderIntentTask(intent)
	if as != nil {
		if ids := intentAssetIDs(intent); len(ids) > 0 {
			if assets, err := as.GetByIDs(ids); err == nil && len(assets) > 0 {
				if block := renderWorkerIntentAssets(assets, env); block != "" {
					if strings.TrimSpace(overview) == "" {
						overview = env.intro() + block
					} else {
						overview += block
					}
				}

				writeIntentAutoScope(as, taskID, assets, covOn)
			}
		}
	}

	dynamicTail += "\n\nStart executing the intent above: do only it, produce only facts, assets, findings, stop when done."
	system, boundary := assembleWorkerSystem(staticPart, dynamicTail, def, cachePrefixEnabled())

	tc := taskClockFrom(ctx)
	budget := w.runTimeout
	if seedCap := seedBudgetCapFrom(ctx); seedCap > 0 && (budget <= 0 || seedCap < budget) {
		budget = seedCap
	}

	maxDur, clamped := clampMaxDuration(tc.DeadlineUnix, budget)
	settle := wrapupSettlement("worker", []string{"Bash"})
	if tc.DeadlineUnix > 0 {
		settle = wrapupSettlementForTask("worker", []string{"Bash"}, clamped)
	}

	opts := agent.Options{
		Provider:                w.prov,
		SystemPrompt:            system,
		DynamicBoundary:         boundary,
		Tools:                   withWebFetch(ctx, tools, w.proxyAddr, w.proxyCACert),
		DeferredTools:           def.Deferred,
		UnlockSet:               def.Unlock,
		PermissionMode:          permission.ModeBypass,
		EnableWebSearch:         w.webSearch.Enabled,
		WebSearchBackend:        w.webSearch.Backend,
		BraveSearchAPIKey:       w.webSearch.BraveKey,
		TavilySearchAPIKey:      w.webSearch.TavilyKey,
		KeenableSearchAPIKey:    w.webSearch.KeenableKey,
		KeenableSearchTitle:     KeenableSearchTitle,
		DeepSeekSearchBaseURL:   w.webSearch.DeepSeekBaseURL,
		DeepSeekSearchAPIKey:    w.webSearch.DeepSeekAPIKey,
		DeepSeekSearchModel:     w.webSearch.DeepSeekModel,
		WebSearchProxy:          w.webSearch.Proxy,
		BashEnv:                 proxyEnv(w.proxyAddr, w.proxyCACert),
		WorkingDir:              runDir,
		MaxTurns:                w.turnCap(ctx),
		MaxDuration:             maxDur,
		Settlement:              settle,
		ToolOutputDir:           TaskToolOutputDir(w.workDir, taskID, runDir),
		Compaction:              compactionConfig(w.compactionWindow()),
		Todos:                   tool.NewTodoStore(),
		NonStreaming:            w.nonStreaming(),
		MaxTokens:               w.maxTokens(),
		UntrustedOutputBoundary: untrustedBoundaryEnabled(),
	}

	if hooks != nil {
		opts.Hooks = hooks
	}

	opts.Hooks = SpillHooks(opts.Hooks, opts.ToolOutputDir)
	opts.SessionID = WorkerSessionID(ts.ID(), intent.ID)
	ctx = transcript.WithSessionID(ctx, opts.SessionID)

	if w.tx != nil {
		opts.Transcript = w.tx
	}

	intentID := intent.ID
	forward := func(rec db.Activity) {
		if emit != nil {
			rec.NodeID, rec.Worker = &intentID, name
			emit(rec)
		}
	}

	input := overview
	if strings.TrimSpace(input) == "" {
		input = "Start executing the intent claimed in system: do only it, produce only facts, assets, findings, stop when done."
	}

	noaID := WorkerSessionID(ts.ID(), intent.ID)
	enableNoa(&opts, w.noaEnabledFn, w.workDir, noaID, noaWarn(noaID))
	ctx = attachSideCapture(ctx, &opts)

	sess := agent.NewSession(opts)
	defer sess.Close()

	recorded := false
	if w.tx != nil {
		if err := resumeSession(sess, opts.SessionID); err != nil {
			return "", tsx.Writes(), err
		}

		recorded = requestID != "" && hasMarker(sess.Messages(), requestID)
		if len(sess.Messages()) > 0 && message == "" {
			seedUnlockFromHistory(sess.Messages(), def.UnlockSkill)
			input = "Continue."
		} else if len(sess.Messages()) > 0 {
			seedUnlockFromHistory(sess.Messages(), def.UnlockSkill)
		}
	}

	if message != "" {
		if recorded {
			input = "Continue executing the new intent entered in the previous human conversation. Do not repeat actions already completed."
		} else if len(sess.Messages()) > 0 {
			input = chatMarker(requestID) + "\n[New intent entered via human conversation]\n" + message +
				"\n\nExecute this human input immediately; after completing it, decide from the context whether the original task needs to continue."
		} else {
			input += "\n\n" + chatMarker(requestID) + "\n[New intent entered via human conversation]\n" + message +
				"\n\nExecute this human input first."
		}
	}

	_, reason, err := captureRunSession(ctx, sess, input, forward)
	return reason, tsx.Writes(), err
}
