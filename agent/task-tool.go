package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/intercept"
	"github.com/Hugnd-UIT/Zetatech/lib/permission"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

// compactIntents distills intents to {id, summary, state, asset_ids, parents,
func normalizeDirection(summary string) string {
	var b strings.Builder
	digit := false
	for _, r := range strings.ToLower(strings.Join(strings.Fields(summary), " ")) {
		if r >= '0' && r <= '9' {
			if !digit {
				b.WriteByte('#')
			}
			digit = true
			continue
		}
		digit = false
		b.WriteRune(r)
	}
	return b.String()
}

// detectStagnation (ouroboros take, #99) flags directions whose normalized
const stagnationMin = 3

func detectStagnation(done, findings []*db.Node) []map[string]any {
	type dir struct {
		firstID int64
		repeats int
		summary string
	}
	dirs := map[string]*dir{}
	order := []string{}
	for _, n := range done {
		var payload map[string]any
		_ = json.Unmarshal(n.Payload, &payload)
		summ, _ := payload["summary"].(string)
		if strings.TrimSpace(summ) == "" {
			continue
		}
		fp := normalizeDirection(summ)
		if fp == "" {
			continue
		}
		d, ok := dirs[fp]
		if !ok {
			d = &dir{firstID: n.ID, summary: summ}
			dirs[fp] = d
			order = append(order, fp)
		}
		if n.ID < d.firstID {
			d.firstID = n.ID
			d.summary = summ
		}
		d.repeats++
	}
	var out []map[string]any
	for _, fp := range order {
		d := dirs[fp]
		if d.repeats < stagnationMin {
			continue
		}
		produced := false
		for _, f := range findings {
			if f.ID > d.firstID {
				produced = true
				break
			}
		}
		if produced {
			continue
		}
		out = append(out, map[string]any{
			"direction": d.summary,
			"repeats":   d.repeats,
			"since":     d.firstID,
		})
		if len(out) >= 3 {
			break
		}
	}
	return out
}

func compactIntents(ns []*db.Node, parentsOf, yieldsOf map[int64][]int64) []map[string]any {
	out := make([]map[string]any, 0, len(ns))
	for _, n := range ns {
		var p map[string]any
		_ = json.Unmarshal(n.Payload, &p)
		m := map[string]any{"id": n.ID, "summary": p["summary"], "state": n.State}
		if n.Inherited {
			m["source_task_id"] = n.SourceTaskID
			m["inherited"] = true
		}
		// asset_ids is the structured "which assets this direction covers" signal for
		if tg, ok := p["asset_ids"]; ok && tg != nil {
			m["asset_ids"] = tg
		} else if tg, ok := p["target_ids"]; ok && tg != nil {
			m["asset_ids"] = tg
		} else if tg, ok := p["target_id"]; ok && tg != nil && tg != "" {
			m["asset_ids"] = []any{tg}
		}
		if ps := parentsOf[n.ID]; len(ps) > 0 {
			m["parents"] = ps // upstream: which nodes this intent derived from (multiple facts can jointly produce one intent)
		}
		if ys := yieldsOf[n.ID]; len(ys) > 0 {
			m["yields"] = ys // downstream: which facts/findings this intent produced
		}
		out = append(out, m)
	}
	return out
}

// ToolSet exposes the PG-backed dual graph (asset + exploration) to an LLM agent.
type ToolSet struct {
	findingRecorder FindingRecorder
	// triage, if set, is an advisory decision-model client used for closed-list
	triage TriageClient
	// trafficProofChecker verifies that a bound snapshot's source_traffic_id
	trafficProofChecker func(ctx context.Context, trafficID string) (bool, error)
	as                  *db.AssetStore   // asset store (optional; nil = asset tools not available)
	cs                  *db.CompanyStore // company store (optional)
	ts                  *db.ExplorationStore
	statefulGuard       *intercept.StatefulTargetGuard
	strictGateConstant  *bool
	worker              string
	taskID              int64 // PG tasks.id; 0 when unknown (tests / orchestrator cross-task reads)
	// coverageDisabled mirrors tasks.coverage_enabled=false. Stored inverted so the
	coverageDisabled bool
	// workBase is the data directory the run directories live in, the base of the
	workBase string
	// ownerNode is the exploration node that writes attach to: assets this run
	ownerNode int64
	GoalMet   bool
	Reason    string
	writes    WriteCounts
	// killWork, if set, terminates a running work by intent id (engine callback,
	killWork func(intentID int64) error
	// steerWork, if set, queues a mid-run course-correction for the work running an
	steerWork func(intentID int64, msg string) error
	// enrich, if set, receives async auto-completion triggers (DNS resolve for a
	enrich EnrichTrigger
	// notify, if set, wakes the task's planner after a graph change that should be
	notify func()
	// notifyFinding, if set, wakes the task's planner when this run reports a finding,
	notifyFinding func(intentID int64, summary string)
	// resumeTask, if set, revives the task after a graph change that should make a
	resumeTask func()
	// notifyGoal, if set, wakes the planner AND records ONE "human added N goals: â€¦"
	notifyGoal func(texts []string)
	// notifyHint, if set, wakes the planner AND records ONE "<origin> added N strategic
	notifyHint func(origin string, texts []string)
}

// SetNotifyGoal wires the goal-add trigger callback (see ToolSet.notifyGoal). Set only
func (t *ToolSet) SetNotifyGoal(fn func([]string)) { t.notifyGoal = fn }

// SetNotifyHint wires the hint-add trigger callback (see ToolSet.notifyHint). Set by
func (t *ToolSet) SetNotifyHint(fn func(string, []string)) { t.notifyHint = fn }

// SetResumeTask wires the task-revive callback (see ToolSet.resumeTask). Set only by
func (t *ToolSet) SetResumeTask(fn func()) { t.resumeTask = fn }

// SetNotify wires the planner-wake callback (see ToolSet.notify). Set by callers
func (t *ToolSet) SetNotify(fn func()) { t.notify = fn }

// SetNotifyFinding wires the finding-wake callback (see ToolSet.notifyFinding).
func (t *ToolSet) SetNotifyFinding(fn func(int64, string)) { t.notifyFinding = fn }

// EnrichTrigger is the enrichment engine seen from the tool layer (see package
type EnrichTrigger interface {
	ResolveDomain(id int64, host string)
	ProbeSite(ctx context.Context, id int64, url string)
}

// WriteCounts breaks down what a worker persisted this run, by node kind, so the
type WriteCounts struct {
	Facts    int
	Assets   int
	Findings int
}

// Total is every node persisted this run, regardless of kind â€” the
func (w WriteCounts) Total() int { return w.Facts + w.Assets + w.Findings }

// String renders the per-kind breakdown for logs, e.g. "facts=1 assets=25 findings=0".
func (w WriteCounts) String() string {
	return fmt.Sprintf("facts=%d assets=%d findings=%d", w.Facts, w.Assets, w.Findings)
}

// Writes reports what this run wrote back, split by node kind (so the engine can
func (t *ToolSet) Writes() WriteCounts { return t.writes }

func NewToolSet(ts *db.ExplorationStore, worker string) *ToolSet {
	return &ToolSet{ts: ts, worker: worker}
}

// Deprecated: shared proxy captures cannot establish the source of a task fact.
func (t *ToolSet) SetFactTraffic(FactTrafficLookup) {}

// SetTaskID sets the PG task id on this ToolSet so that report_finding can
func (t *ToolSet) SetTaskID(id int64) { t.taskID = id }

// SetStatefulGuard wires the per-engine stateful target guard so graph_overview
func (t *ToolSet) SetStatefulGuard(g *intercept.StatefulTargetGuard) { t.statefulGuard = g }

// SetGateConstantStrict overrides per-task strict vs shadow mode for gate_constant.
func (t *ToolSet) SetGateConstantStrict(strict bool) { t.strictGateConstant = &strict }

func (t *ToolSet) statefulLeaseOverview() []intercept.LeaseStatus {
	if !intercept.StatefulGuardEnabled() || t.statefulGuard == nil || t.taskID <= 0 {
		return nil
	}
	return t.statefulGuard.LeaseStatuses(strconv.FormatInt(t.taskID, 10), "")
}

// SetCoverageEnabled records whether this task has the asset-coverage feature on
func (t *ToolSet) SetCoverageEnabled(enabled bool) { t.coverageDisabled = !enabled }

// CoverageDisabled reports whether the coverage feature is off for this task.
func (t *ToolSet) CoverageDisabled() bool { return t.coverageDisabled }

// coverageOnlyTools are the LLM tools that only make sense when asset coverage is
var covTools = map[string]bool{"list_untested_assets": true, "record_coverage": true}

// DropCoverageTools returns tools with the coverage-only ones removed when this
func (t *ToolSet) DropCoverageTools(tools []tool.CoreTool) []tool.CoreTool {
	if !t.coverageDisabled {
		return tools
	}
	out := tools[:0:0]
	for _, tool := range tools {
		if covTools[tool.Name()] {
			continue
		}
		out = append(out, tool)
	}
	return out
}

// Cross-task reuse: exported accessors returning the per-task tool logic bound to
func (t *ToolSet) GraphOverviewTool() tool.CoreTool      { return t.graphOverview() }
func (t *ToolSet) ListFindingsTool() tool.CoreTool       { return t.listFindings() }
func (t *ToolSet) GetWorkerTraceTool() tool.CoreTool     { return t.getWorkerTrace() }
func (t *ToolSet) ListWorkerTracesTool() tool.CoreTool   { return t.listWorkerTraces() }
func (t *ToolSet) SearchWorkerTracesTool() tool.CoreTool { return t.searchAllWorkerTraces() }
func (t *ToolSet) NodeDetailTool() tool.CoreTool         { return t.nodeDetail() }
func (t *ToolSet) AddHintTool() tool.CoreTool            { return t.addHint() }
func (t *ToolSet) SetGoalsTool() tool.CoreTool           { return t.setGoals() }
func (t *ToolSet) SetConstraintsTool() tool.CoreTool     { return t.setConstraints() }

// SetEnrich wires the async enrichment engine (DNS/HTTP auto-completion).
func (t *ToolSet) SetEnrich(e EnrichTrigger) { t.enrich = e }

// SetOwnerNode sets the exploration node that writes anchor to (worker: its
func (t *ToolSet) SetOwnerNode(id int64) { t.ownerNode = id }

// SetWorkBase sets the data directory the run directories live in (see
func (t *ToolSet) SetWorkBase(base string) { t.workBase = base }

// anchorOwner records a lineage edge from this run's owner node to an asset
func (t *ToolSet) anchorOwner(assetID int64) {
	if t.ts != nil && t.ownerNode > 0 && assetID > 0 {
		_ = t.ts.Anchor(t.ownerNode, assetID)
	}
}

// pid parses an id that may arrive as a JSON number or string ("" / 0 â†’ 0).
func pid(raw json.RawMessage) int64 {
	if len(raw) == 0 {
		return 0
	}
	var n int64
	if json.Unmarshal(raw, &n) == nil {
		return n
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		v, _ := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
		return v
	}
	return 0
}

// pidList parses a list of ids (number|string), dropping zeros/invalids.
func pidList(raw []json.RawMessage) []int64 {
	var out []int64
	for _, r := range raw {
		if v := pid(r); v > 0 {
			out = append(out, v)
		}
	}
	return out
}

func obj(props map[string]any, required ...string) map[string]any {
	m := map[string]any{"type": "object", "properties": props}
	// Blank names are dropped, and "required" is omitted when nothing is left:
	req := make([]string, 0, len(required))
	for _, r := range required {
		if strings.TrimSpace(r) != "" {
			req = append(req, r)
		}
	}
	if len(req) > 0 {
		m["required"] = req
	}
	return m
}
func str(desc string) map[string]any { return map[string]any{"type": "string", "description": desc} }
func intp(desc string) map[string]any {
	return map[string]any{"type": "integer", "description": desc}
}
func idp(desc string) map[string]any {
	return map[string]any{"type": "integer", "description": desc}
}

func readTool(name, desc string, schema map[string]any, run func(context.Context, json.RawMessage) (tool.Result, error)) tool.CoreTool {
	return tool.Build(tool.Spec{
		Name: name, Description: desc, Schema: schema,
		ReadOnly:    func(json.RawMessage) bool { return true },
		Concurrent:  func(json.RawMessage) bool { return true },
		Permissions: func(context.Context, json.RawMessage, permission.Context) permission.Decision { return permission.Allowed() },
		Run: func(ctx context.Context, in json.RawMessage, _ *tool.ToolContext) (tool.Result, error) {
			return run(ctx, in)
		},
	})
}

func writeTool(name, desc string, schema map[string]any, run func(context.Context, json.RawMessage) (tool.Result, error)) tool.CoreTool {
	return buildWriteTool(name, desc, schema, false, run)
}

// writeRawTool is writeTool for a handler that validates its own input: the
func writeRawTool(name, desc string, schema map[string]any, run func(context.Context, json.RawMessage) (tool.Result, error)) tool.CoreTool {
	return buildWriteTool(name, desc, schema, true, run)
}

func buildWriteTool(name, desc string, schema map[string]any, raw bool, run func(context.Context, json.RawMessage) (tool.Result, error)) tool.CoreTool {
	return tool.Build(tool.Spec{
		Name: name, Description: desc, Schema: schema, RawInput: raw,
		Permissions: func(context.Context, json.RawMessage, permission.Context) permission.Decision { return permission.Allowed() },
		Run: func(ctx context.Context, in json.RawMessage, _ *tool.ToolContext) (tool.Result, error) {
			return run(ctx, in)
		},
	})
}

// readExpTool / writeExpTool build a domain tool whose handler dereferences the
func (t *ToolSet) readExpTool(name, desc string, schema map[string]any, run func(context.Context, json.RawMessage) (tool.Result, error)) tool.CoreTool {
	return readTool(name, desc, schema, t.needExploration(name, run))
}

func (t *ToolSet) writeExpTool(name, desc string, schema map[string]any, run func(context.Context, json.RawMessage) (tool.Result, error)) tool.CoreTool {
	return writeTool(name, desc, schema, t.needExploration(name, run))
}

// writeExpToolRaw is writeExpTool with the harness schema check skipped (see
func (t *ToolSet) writeExpToolRaw(name, desc string, schema map[string]any, run func(context.Context, json.RawMessage) (tool.Result, error)) tool.CoreTool {
	return writeRawTool(name, desc, schema, t.needExploration(name, run))
}

// needExploration wraps a handler so it only runs with an exploration store.
func (t *ToolSet) needExploration(name string, run func(context.Context, json.RawMessage) (tool.Result, error)) func(context.Context, json.RawMessage) (tool.Result, error) {
	return func(ctx context.Context, in json.RawMessage) (tool.Result, error) {
		if t.ts == nil {
			return tool.Errorf(name + " requires a task context (exploration graph): the current agent is not running inside a task, so the task's exploration graph is unavailable and this tool cannot be used. Use it inside a task, or switch to a cross-task read tool that takes a task_id (get_task_node_detail / list_task_findings / get_task_graph etc.)."), nil
		}
		return run(ctx, in)
	}
}

func jsonResult(v any) (tool.Result, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return tool.Errorf(err.Error()), nil
	}
	return tool.Text(string(b)), nil
}

// --- read tools (planner + worker) ---

func (t *ToolSet) graphOverview() tool.CoreTool {
	return t.readExpTool("graph_overview",
		"(Exploration graph) distilled situational summary: asset counts, sites without endpoints, frontier, findings, hints (strategic hints from the human/main agent â€” must be incorporated when generating intents). Call it first when planning.",
		obj(map[string]any{}),
		func(context.Context, json.RawMessage) (tool.Result, error) {
			return jsonResult(t.graphOverviewData())
		})
}

// graphOverviewData computes the distilled situational snapshot shared by the
func (t *ToolSet) graphOverviewData() map[string]any {
	out := map[string]any{}
	// goals summary folded in so the planner needn't call list_goals each round.
	goals, _ := t.ts.ListByKind(db.KindGoal, 100)
	gsum := make([]map[string]any, 0, len(goals))
	for _, g := range goals {
		var p map[string]any
		_ = json.Unmarshal(g.Payload, &p)
		text, _ := p["text"].(string)
		text = strings.TrimSpace(text)
		if text == "" {
			continue
		}
		gsum = append(gsum, map[string]any{"id": g.ID, "state": g.State, "text": text})
	}
	out["goals"] = gsum
	// hints: strategic hints attached to the graph by the human/main agent via
	hints, _ := t.ts.ListByKind(db.KindHint, 50)
	hsum := make([]map[string]any, 0, len(hints))
	for _, h := range hints {
		var p map[string]any
		_ = json.Unmarshal(h.Payload, &p)
		// origin lets the user-message renderers keep the operator's own hints
		hint := map[string]any{"id": h.ID, "state": h.State, "text": p["text"], "origin": h.Origin}
		if findingTrafficBindingEnabled() && p["traffic_refs"] != nil {
			hint["traffic_refs"] = p["traffic_refs"]
		}
		hsum = append(hsum, hint)
	}
	out["hints"] = hsum
	// lineage from the exploration edges: an intent's parents (what it
	edges, _ := t.ts.Edges(5000)
	parentsOf := map[int64][]int64{}
	yieldsOf := map[int64][]int64{}
	factFrom := map[int64]int64{}
	for _, e := range edges {
		switch e.Rel {
		case db.RelDerivedFrom, db.RelSpawns: // upstream: derived_from (fact/finding/intentâ†’intent) or spawns (origin factâ†’goal, legacy beginâ†’intent)
			parentsOf[e.To] = append(parentsOf[e.To], e.From)
		case db.RelYields: // intent --yields--> fact/finding
			yieldsOf[e.From] = append(yieldsOf[e.From], e.To)
			factFrom[e.To] = e.From
		}
	}
	// cold-digest Â§6: members folded into an active digest are shown via cold_digests
	covered, _ := t.ts.CoveredMembers()
	// Render-time hot set (ancestor of a live intent / fact under a live intent).
	var hotAtRender map[int64]bool
	if cg, _, err := load(t.ts); err == nil {
		hotAtRender = cg.hotSet()
	}
	hidden := func(id int64) bool { _, c := covered[id]; return c && !hotAtRender[id] }
	const openIntentsCap = 30
	fr, _ := t.ts.Frontier(openIntentsCap) // priority DESC, id ASC â€” the top N by priority; the real total is in frontier_open
	out["open_intents"] = compactIntents(fr, parentsOf, yieldsOf)
	all, _ := t.ts.ListByKind(db.KindIntent, 300)
	var running, recentDone []*db.Node
	for _, n := range all {
		switch n.State {
		case "running":
			running = append(running, n)
		case "done", "blocked", "exhausted":
			if hidden(n.ID) {
				continue // in a cold_digest and still cold â€” shown via cold_digests (Â§6.2)
			}
			recentDone = append(recentDone, n) // newest first (all is id-DESC); folded ones are dropped, output truncated to the latest N
		}
	}
	out["running_intents"] = compactIntents(running, parentsOf, yieldsOf)
	// done_intents_total: the total number of finished intents (done/blocked/exhausted),
	if dt, err := t.ts.CountFinishedIntents(); err == nil {
		out["done_intents_total"] = dt
	}
	// frontier_open: the real total of open intents (open_intents is just the top-N-by-priority truncated view).
	if fo, err := t.ts.CountOpenIntents(); err == nil {
		out["frontier_open"] = fo
	} else {
		out["frontier_open"] = len(fr)
	}
	// findings (confirmed vulns) and facts (worker exploration results) are
	vulnNodes, _ := t.ts.ListByKind(db.KindFinding, 1000)
	factNodes, _ := t.ts.ListByKind(db.KindFact, 1000) // newest first
	// findings_total is what goal judgment reads. A false_positive, duplicate,
	out["findings_total"] = countActionableFindings(vulnNodes)
	out["facts"] = len(factNodes) // number of exploration facts/conclusions (including negative conclusions)
	// Stagnation surfacing (#99): repeated finished directions with no findings
	if stale := detectStagnation(recentDone, vulnNodes); len(stale) > 0 {
		out["stagnation_warning"] = map[string]any{
			"directions":  stale,
			"instruction": "these directions were dispatched repeatedly with zero findings produced since their first attempt â€” do NOT re-dispatch the same approach again; open a materially different direction, or judge the goal on the existing evidence instead of grinding",
		}
	}
	// findings are the task's highest-value output â†’ the overview carries the latest
	const findingListCap = 10
	findingList := make([]map[string]any, 0, findingListCap)
	for _, n := range vulnNodes {
		if len(findingList) >= findingListCap {
			break
		}
		var fp map[string]any
		_ = json.Unmarshal(n.Payload, &fp)
		m := map[string]any{"id": n.ID, "summary": fp["summary"]}
		if st, ok := fp["status"].(string); ok && strings.TrimSpace(st) != "" {
			m["status"] = st
		}
		if from := factFrom[n.ID]; from > 0 {
			m["from_intent"] = from // which intent produced this finding
		}
		findingList = append(findingList, m)
	}
	out["finding_list"] = findingList
	// recent_facts: the latest window (â‰¤N) of non-folded facts (factNodes is id-DESC,
	const recentFactsCap = 20
	recentFacts := make([]map[string]any, 0, recentFactsCap)
	for _, n := range factNodes {
		if len(recentFacts) >= recentFactsCap {
			break
		}
		if _, isHyp := isHypothesisNode(n); isHyp {
			continue
		}
		if _, isCap := isCapabilityNode(n); isCap {
			continue
		}
		if hidden(n.ID) {
			continue // folded into a digest and still cold â€” see cold_digests
		}
		m := compactFact(n) // summary capped at summaryMax (#124, F3)
		if from := factFrom[n.ID]; from > 0 {
			m["from_intent"] = from // which intent produced this fact
		}
		// confidence rides in the overview: lets the planner see at a glance which
		var fp map[string]any
		if json.Unmarshal(n.Payload, &fp) == nil {
			if c, ok := fp["confidence"].(string); ok && c != "" {
				m["confidence"] = c
			}
		}
		recentFacts = append(recentFacts, m)
	}
	out["recent_facts"] = recentFacts
	// recent_done_intents: the latest window (â‰¤N) of non-folded finished intents
	const recentDoneCap = 12
	if len(recentDone) > recentDoneCap {
		recentDone = recentDone[:recentDoneCap]
	}
	out["recent_done_intents"] = compactIntents(recentDone, parentsOf, yieldsOf)
	// cold-digest Â§6.1: the folded cold region's digest bodies, newest-member first,
	const coldDigestsCap = 15
	if cds, more := coldDigestsRecent(t.ts, coldDigestsCap); len(cds) > 0 {
		out["cold_digests"] = cds // [{id, body, member_count}] â€” read body directly (Â§6.1)
		if len(more) > 0 {
			out["cold_digests_more"] = more // ids of truncated older digests; expand with expand_digest(id)
		}
	}
	// the original task (root) so the planner always has it, not just the
	if description, goal, err := t.ts.Root(); err == nil {
		task := map[string]any{}
		if d := strings.TrimSpace(description); d != "" {
			task["description"] = d
		}
		if g := strings.TrimSpace(goal); g != "" {
			task["goal"] = g
		}
		if len(task) > 0 {
			out["task"] = task
		}
	}
	// Direct source tasks are a live, read-only blackboard view. Keep their
	if heldCap, reqCap, closedCap := t.capabilityOverview(); len(heldCap) > 0 || len(reqCap) > 0 || len(closedCap) > 0 {
		if len(heldCap) > 0 {
			out["capabilities_held"] = heldCap
		}
		if len(reqCap) > 0 {
			out["capabilities_required"] = reqCap
		}
		if len(closedCap) > 0 {
			out["capabilities_closed"] = closedCap
		}
	}
	if gcs := t.gateConstantOverview(); len(gcs) > 0 {
		out["gate_constants"] = gcs
	}
	if openHyp, closedHyp := t.hypothesisOverview(); len(openHyp) > 0 || len(closedHyp) > 0 {
		if len(openHyp) > 0 {
			out["open_hypotheses"] = openHyp
		}
		if len(closedHyp) > 0 {
			out["closed_hypotheses"] = closedHyp
		}
	}
	out["related_tasks"] = t.relatedTaskOverviews()
	// coverage: a rough reference for asset test coverage â€” among the assets inside
	if t.as != nil && t.ts != nil && t.taskID > 0 {
		{
			m := map[string]any{}
			if !t.coverageDisabled {
				if cov, err := t.as.TaskCoverageWithSources(t.taskID); err == nil {
					m["denominator"] = cov.Denominator
					m["tested"] = cov.Tested
					m["by_type"] = cov.ByType
					m["note"] = "coverage = asset test coverage (including endpoints and all kinds of related assets), a rough estimate for reference only: includes the current task's and directly related tasks' scopes and fact anchors; related scopes are read-only. Container-type assets/mass enumeration skew it low â€” don't take it as fully tested; use add_task_scope to extend this task's scope, list_untested_assets to see untested assets [usually no need to call list_untested_assets; just proceed with the task];"
					if cov.Denominator == 0 {
						m["pct"] = nil
						m["status"] = "scope not anchored"
					} else {
						m["pct"] = cov.Pct
					}
				}
			}
			if hosts, err := t.as.HostsByTaskWithSources(t.taskID); err == nil {
				// Only the host count is given; the host list is no longer flattened into
				m["host_count"] = len(hosts)
			}
			if len(m) > 0 {
				out["coverage"] = m
			}
		}
	}
	// Task credentials (#3): test accounts for this target â€” user-declared (e.g. a
	if leases := t.statefulLeaseOverview(); len(leases) > 0 {
		out["mutation_leases"] = leases
	}
	if creds := t.taskCredentialOverview(); creds != nil {
		out["task_credentials"] = creds
		out["task_credentials_note"] = "test accounts for this task; use the matching entry for authenticated testing instead of registering a new account; entries with an empty password mean you must register that account first (strong unique password) and record it via save_task_credential; ALWAYS record accounts you register via save_task_credential"
	}
	return out
}

func inheritedMap(m map[string]any, sourceTaskID int64) map[string]any {
	m["source_task_id"] = sourceTaskID
	m["inherited"] = true
	return m
}

const (
	relTotalRunes      = 48_000
	relSourceMax    = 8_000
	relGoalsMax   = 8
	relHintsMax   = 6
	relFactsMax   = 12
	relFindingsMax  = 6
	relIntentsMax   = 8
	relScopeMax   = 12
	relDigestsMax = 6
)

// overviewTextBudget bounds inherited prompt text while preserving a fair slice
type textBudget struct {
	remaining int
	truncated bool
}

func relatedOverviewBudgetForSources(sourceCount int) int {
	if sourceCount <= 0 {
		return 0
	}
	if sourceCount > db.MaxTaskSourceCount {
		sourceCount = db.MaxTaskSourceCount
	}
	perSource := relTotalRunes / sourceCount
	if perSource > relSourceMax {
		perSource = relSourceMax
	}
	return perSource
}

func (b *textBudget) take(value any, fieldLimit int) string {
	var text string
	switch value := value.(type) {
	case string:
		text = strings.TrimSpace(value)
	case nil:
		return ""
	default:
		text = strings.TrimSpace(fmt.Sprint(value))
	}
	if text == "" {
		return ""
	}
	if b.remaining <= 0 || fieldLimit <= 0 {
		b.truncated = true
		return ""
	}
	runes := []rune(text)
	limit := fieldLimit
	if limit > b.remaining {
		limit = b.remaining
	}
	if len(runes) > limit {
		b.truncated = true
		if limit == 1 {
			text = "â€¦"
		} else {
			text = string(runes[:limit-1]) + "â€¦"
		}
		runes = []rune(text)
	}
	b.remaining -= len(runes)
	return text
}

func recentTerminalIntents(store *db.ExplorationStore, limit int) []*db.Node {
	if limit <= 0 {
		return []*db.Node{}
	}
	const batch = 300
	cursor := int64(0)
	out := make([]*db.Node, 0, limit)
	for len(out) < limit {
		page, more, err := store.ListByKindPage(db.KindIntent, cursor, batch)
		if err != nil || len(page) == 0 {
			break
		}
		for _, intent := range page {
			switch intent.State {
			case "done", "blocked", "exhausted", "stopped":
				out = append(out, intent)
			}
			if len(out) >= limit {
				break
			}
		}
		if !more {
			break
		}
		cursor = page[len(page)-1].ID
	}
	return out
}

// relatedTaskOverviews distills persistent blackboard state from direct source
func (t *ToolSet) relatedTaskOverviews() []map[string]any {
	sources, err := t.ts.DirectSourceStores()
	if err != nil {
		return []map[string]any{}
	}
	if len(sources) > db.MaxTaskSourceCount {
		sources = sources[:db.MaxTaskSourceCount]
	}
	perSourceTextBudget := relatedOverviewBudgetForSources(len(sources))
	out := make([]map[string]any, 0, len(sources))
	for _, source := range sources {
		ts := source.Store
		// Â§2 cross-task: render the source task's OWN folded view â€” fold out the
		hidden := hiddenMembersFor(ts)
		budget := textBudget{remaining: perSourceTextBudget}
		item := map[string]any{
			"source_task_id": source.Task.TaskID,
			"inherited":      true,
			"task": map[string]any{
				"description": budget.take(source.Task.Description, 800),
				"goal":        budget.take(source.Task.Goal, 800),
				"status":      source.Task.Status,
			},
		}
		stats, statsErr := ts.Stats()

		edges, _ := ts.Edges(5000)
		parentsOf := map[int64][]int64{}
		yieldsOf := map[int64][]int64{}
		factFrom := map[int64]int64{}
		for _, edge := range edges {
			switch edge.Rel {
			case db.RelDerivedFrom, db.RelSpawns:
				parentsOf[edge.To] = append(parentsOf[edge.To], edge.From)
			case db.RelYields:
				yieldsOf[edge.From] = append(yieldsOf[edge.From], edge.To)
				factFrom[edge.To] = edge.From
			}
		}

		goals, _ := ts.ListByKind(db.KindGoal, relGoalsMax)
		goalSummary := make([]map[string]any, 0, len(goals))
		for _, goal := range goals {
			var payload map[string]any
			_ = json.Unmarshal(goal.Payload, &payload)
			goalSummary = append(goalSummary, inheritedMap(map[string]any{
				"id": goal.ID, "state": goal.State, "text": budget.take(payload["text"], 400),
			}, source.Task.TaskID))
		}
		item["goals"] = goalSummary

		hints, _ := ts.ListByKind(db.KindHint, relHintsMax)
		hintSummary := make([]map[string]any, 0, len(hints))
		for _, hint := range hints {
			var payload map[string]any
			_ = json.Unmarshal(hint.Payload, &payload)
			hintSummary = append(hintSummary, inheritedMap(map[string]any{
				"id": hint.ID, "state": hint.State, "text": budget.take(payload["text"], 400),
			}, source.Task.TaskID))
		}
		item["hints"] = hintSummary

		facts, _ := ts.ListByKind(db.KindFact, relFactsMax)
		findings, _ := ts.ListByKind(db.KindFinding, relFindingsMax)
		intentNodes, _ := ts.ListByKind(db.KindIntent, 300)
		terminalIntent := make(map[int64]bool, len(intentNodes))
		for _, intent := range intentNodes {
			terminalIntent[intent.ID] = terminalState(intent.State)
		}
		item["facts"] = len(facts)
		item["findings"] = len(findings)
		if statsErr == nil {
			item["facts"] = stats[db.KindFact]
			item["findings"] = stats[db.KindFinding]
			if stats[db.KindGoal] > len(goals) || stats[db.KindHint] > len(hints) ||
				stats[db.KindFact] > len(facts) || stats[db.KindFinding] > len(findings) {
				budget.truncated = true
			}
		}
		recentFindings := make([]map[string]any, 0, len(findings))
		for _, finding := range findings {
			entry := inheritedMap(compactFinding(finding), source.Task.TaskID)
			entry["summary"] = budget.take(entry["summary"], 400)
			recentFindings = append(recentFindings, entry)
		}
		item["recent_findings"] = recentFindings
		recentFacts := make([]map[string]any, 0, len(facts))
		for _, fact := range facts {
			if hidden(fact.ID) {
				continue // folded into this source's cold_digests â€” shown there (Â§2/Â§6.2)
			}
			m := inheritedMap(compactNode(fact), source.Task.TaskID)
			m["summary"] = budget.take(m["summary"], 400)
			if from := factFrom[fact.ID]; from > 0 && terminalIntent[from] {
				m["from_intent"] = from
			}
			var payload map[string]any
			if json.Unmarshal(fact.Payload, &payload) == nil {
				if confidence, ok := payload["confidence"].(string); ok && confidence != "" {
					m["confidence"] = confidence
				}
			}
			recentFacts = append(recentFacts, m)
		}
		item["recent_facts"] = recentFacts

		recentDoneRaw := recentTerminalIntents(ts, relIntentsMax)
		recentDone := recentDoneRaw[:0] // in-place filter: drop this source's folded intents (Â§2)
		for _, intent := range recentDoneRaw {
			if hidden(intent.ID) {
				continue
			}
			recentDone = append(recentDone, intent)
		}
		for _, intent := range recentDone {
			intent.Inherited = true
			intent.SourceTaskID = source.Task.TaskID
		}
		intentResults := compactIntents(recentDone, parentsOf, yieldsOf)
		for i, intent := range recentDone {
			intentResults[i]["summary"] = budget.take(intentResults[i]["summary"], 400)
			acts, _, err := ts.ActivityPageForTerminalIntent(intent.ID, 0, 20)
			if err != nil {
				continue
			}
			var resultSummary, textFallback string
			for _, activity := range acts {
				switch activity.Kind {
				case "result":
					resultSummary = activity.Summary
				case "text":
					textFallback = activity.Summary
				}
			}
			if resultSummary == "" {
				resultSummary = textFallback
			}
			if resultSummary != "" {
				intentResults[i]["result_summary"] = budget.take(resultSummary, 800)
			}
		}
		item["recent_intent_results"] = intentResults
		// Â§2 cross-task: the source task's folded cold region, read-only, newest-member
		if cds, more := coldDigestsRecent(ts, relDigestsMax); len(cds) > 0 {
			for _, cd := range cds {
				cd["inherited"] = true
				cd["source_task_id"] = source.Task.TaskID
			}
			item["cold_digests"] = cds
			if len(more) > 0 {
				item["cold_digests_more"] = more // ids of truncated older digests; expand with expand_digest(id)
			}
		}
		if statsErr == nil {
			item["node_stats"] = stats
		}

		if t.as != nil {
			if scopeRows, err := t.as.ListTaskScope(source.Task.TaskID); err == nil && len(scopeRows) > 0 {
				scopeCount := len(scopeRows)
				if len(scopeRows) > relScopeMax {
					scopeRows = scopeRows[:relScopeMax]
					budget.truncated = true
				}
				scope := make([]map[string]any, 0, len(scopeRows))
				for _, row := range scopeRows {
					entry := map[string]any{"kind": row.Kind, "source": budget.take(row.Source, 300)}
					switch {
					case row.Domain != "":
						entry["value"] = budget.take(row.Domain, 400)
					case row.Net != "":
						entry["value"] = budget.take(row.Net, 400)
					case row.Value != "":
						entry["value"] = budget.take(row.Value, 400)
					case row.CompanyID != nil:
						entry["company_id"] = *row.CompanyID
					}
					scope = append(scope, entry)
				}
				item["asset_scope"] = scope
				item["asset_scope_count"] = scopeCount
			}
			if coverage, err := t.as.TaskCoverage(source.Task.TaskID, source.Task.ExplorationID); err == nil {
				item["asset_coverage"] = map[string]any{
					"denominator": coverage.Denominator,
					"tested":      coverage.Tested,
					"pct":         coverage.Pct,
					"by_type":     coverage.ByType,
				}
			}
		}
		if budget.truncated {
			item["summary_truncated"] = true
		}
		out = append(out, item)
	}
	return out
}

func terminalState(state string) bool {
	switch state {
	case "done", "blocked", "exhausted", "stopped":
		return true
	default:
		return false
	}
}

// compactNode distills any exploration node to id + summary + state, dropping the
func compactNode(n *db.Node) map[string]any {
	var p map[string]any
	_ = json.Unmarshal(n.Payload, &p)
	m := map[string]any{"id": n.ID, "state": n.State, "summary": p["summary"]}
	if n.Origin != "" {
		m["origin"] = n.Origin
	}
	if s, ok := p["source"].(string); ok && s != "" {
		m["source"] = s
	}
	if prov, ok := p["provenance"].(string); ok && prov != "" {
		m["provenance"] = prov
		if id, ok := p["provenance_activity_id"]; ok && id != nil {
			m["provenance_activity_id"] = id
		}
	}
	if n.Inherited {
		inheritedMap(m, n.SourceTaskID)
	}
	return m
}

// compactFinding is compactNode plus the vuln-specific vulnclass/severity and
func compactFinding(n *db.Node) map[string]any {
	var p map[string]any
	_ = json.Unmarshal(n.Payload, &p)
	m := map[string]any{"id": n.ID, "state": n.State, "summary": p["summary"]}
	if n.Inherited {
		inheritedMap(m, n.SourceTaskID)
	}
	if vc, ok := p["vulnclass"]; ok && vc != nil && vc != "" {
		m["vulnclass"] = vc
	}
	if sv, ok := p["severity"]; ok && sv != nil && sv != "" {
		m["severity"] = sv
	}
	if st, ok := p["status"]; ok && st != nil && st != "" {
		m["status"] = st
	}
	return m
}

func findingStatus(n *db.Node) string {
	var p map[string]any
	_ = json.Unmarshal(n.Payload, &p)
	st, _ := p["status"].(string)
	return strings.ToLower(strings.TrimSpace(st))
}

// findingTriageBlocksGoal is true when the finding's triage label says it is
func blocksGoal(status string) bool {
	return db.FindingStatusInvalidatesGoal(status)
}

func countActionableFindings(nodes []*db.Node) int {
	n := 0
	for _, node := range nodes {
		if !blocksGoal(findingStatus(node)) {
			n++
		}
	}
	return n
}

func (t *ToolSet) listFindings() tool.CoreTool {
	return t.readExpTool("list_findings", "List the [confirmed findings] of this task and directly related tasks (compact: id+task_id+intent_id+vulnclass+severity+summary+state+status). Related-task entries carry source_task_id/inherited=true and are read-only. Only findings here; for ordinary exploration facts use list_facts, for details node_detail(id).",
		obj(map[string]any{}),
		func(context.Context, json.RawMessage) (tool.Result, error) {
			f, _ := t.ts.ListByKindWithSources(db.KindFinding, 500)
			if err := t.ts.PopulateFindingTrafficIDs(f); err != nil {
				return tool.Errorf(err.Error()), nil
			}
			intentOf, _ := t.ts.FindingIntentsWithSources() // finding id -> the intent id that produced it
			taskID := t.taskID
			if taskID <= 0 {
				taskID, _ = t.ts.TaskID()
			}
			out := make([]map[string]any, 0, len(f))
			for _, n := range f {
				m := compactFinding(n)
				if n.FindingID > 0 {
					m["finding_id"], m["finding_node_id"], m["traffic_count"] = n.FindingID, n.ID, n.TrafficCount
				}
				if n.Inherited {
					m["task_id"] = n.SourceTaskID
				} else {
					m["task_id"] = taskID
				}
				if iid, ok := intentOf[n.ID]; ok {
					m["intent_id"] = iid
				}
				out = append(out, m)
			}
			return jsonResult(out)
		})
}

// factsPageSize is the default page size for list_facts. Facts pile up on long
const factsPage = 20

// toolPageMax is the largest page an agent list tool will return or allocate.
const pageMax = 100

// toolOffsetMax bounds a model-supplied SQL offset. The page size is already
const offsetMax = 1_000_000

// toolPageIndexMax bounds the page number used with a capped page size so the
const pageIndexMax = 10_000

func clampToolLimit(n, def int) int {
	if n <= 0 {
		return def
	}
	if n > pageMax {
		return pageMax
	}
	return n
}

func clampToolOffset(n int) int {
	if n < 0 {
		return 0
	}
	if n > offsetMax {
		return offsetMax
	}
	return n
}

func clampToolPage(n int) int {
	if n <= 0 {
		return 1
	}
	if n > pageIndexMax {
		return pageIndexMax
	}
	return n
}

func (t *ToolSet) listFacts() tool.CoreTool {
	return t.readExpTool("list_facts", "Page through the [exploration facts/conclusions] of this task and directly related tasks, newest first (compact: id+summary+state+origin+source; origin is the writer, source the declared source of the content; overlong summaries are truncated â€” full text via node_detail(id)). All parameters optional: limit (default 20, max 100), before (cursor; pass the previous page's next_before for an older page; omit/0 = the newest page), q (filter by summary keyword). Returns {facts, total, has_more, next_before}: total is the filtered count; when has_more=true, keep paging with next_before. Related-task entries carry source_task_id/inherited=true and are read-only. For findings see list_findings.",
		obj(map[string]any{
			"limit":  intp("number of entries to return, default 20, max 100"),
			"before": intp("pagination cursor: return only older facts with id below this value; omit or 0 = the newest page"),
			"q":      str("filter facts by summary keyword (case-insensitive); omit = no filter"),
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				Limit  int    `json:"limit"`
				Before int64  `json:"before"`
				Q      string `json:"q"`
			}
			_ = json.Unmarshal(in, &a)
			limit := a.Limit
			if limit <= 0 {
				limit = factsPage
			}
			if limit > 100 {
				limit = 100
			}
			f, hasMore, total, err := t.ts.ListByKindPageWithSources(db.KindFact, a.Before, limit, strings.TrimSpace(a.Q))
			if err != nil {
				return tool.Result{}, err
			}
			out := make([]map[string]any, 0, len(f))
			for _, n := range f {
				out = append(out, compactFact(n))
			}
			res := map[string]any{"facts": out, "total": total, "has_more": hasMore}
			if hasMore && len(f) > 0 {
				res["next_before"] = f[len(f)-1].ID // pass it back to get the next (older) page
			}
			return jsonResult(res)
		})
}

// factSummaryMax caps a fact summary in list_facts output and in the overview's
const summaryMax = 160

// compactFact is compactNode with the summary rune-capped for list_facts and
func compactFact(n *db.Node) map[string]any {
	m := compactNode(n)
	if s, ok := m["summary"].(string); ok && len([]rune(s)) > summaryMax {
		m["summary"] = string([]rune(s)[:summaryMax]) + "â€¦"
		m["summary_truncated"] = true
	}
	return m
}

func (t *ToolSet) nodeDetail() tool.CoreTool {
	return t.readExpTool("node_detail", "Fetch the full content of an [exploration graph node] by id from this task or a directly related task. Inherited nodes carry source_task_id/inherited=true and are read-only. Only for exploration node ids returned by list_facts/list_findings/graph_overview; for assets use list_assets/asset_neighbors.",
		obj(map[string]any{"id": idp("exploration graph node id (not an asset id)")}, "id"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				ID json.RawMessage `json:"id"`
			}
			_ = json.Unmarshal(in, &a)
			id := pid(a.ID)
			if id <= 0 {
				return tool.Errorf("id is required"), nil
			}
			n, err := t.ts.GetNodeWithSources(id)
			if err != nil {
				return tool.Errorf(err.Error()), nil
			}
			if n == nil {
				return tool.Errorf(fmt.Sprintf("exploration node %d not found. If you meant an asset, use list_assets / asset_neighbors (assets and exploration nodes are different id spaces; an asset id cannot be passed to node_detail).", id)), nil
			}
			if err := t.ts.PopulateFindingTrafficIDs([]*db.Node{n}); err != nil {
				return tool.Errorf(err.Error()), nil
			}
			return jsonResult(n) // full payload incl. detail / evidence, plus explicit finding IDs
		})
}

// --- planner write tools ---

// intentItem is one exploration direction of an add_intent batch/single call.
type intentItem struct {
	Summary      string            `json:"summary"`
	AssetIDs     []json.RawMessage `json:"asset_ids"`
	ParentIDs    []json.RawMessage `json:"parent_ids"`
	Priority     int               `json:"priority"`
	HypothesisID json.RawMessage   `json:"hypothesis_id"`
	NewEvidence  string            `json:"new_evidence"`
	ReopenReason string            `json:"reopen_reason"`
	Gains        []json.RawMessage `json:"gains"`
	Consumes     []json.RawMessage `json:"consumes"`
	WaitForLease bool              `json:"wait_for_lease,omitempty"`
}

// addOneIntent creates one intent node, links its upstream lineage, and returns the id.
func (t *ToolSet) addOneIntent(it intentItem) (int64, error) {
	if strings.TrimSpace(it.Summary) == "" {
		return 0, fmt.Errorf("summary must not be empty")
	}
	if err := t.checkClosedHypothesis(it); err != nil {
		return 0, err
	}
	if err := t.checkLease(it); err != nil {
		return 0, err
	}
	gateWarn, err := t.checkGateConstantIntent(it)
	if err != nil {
		return 0, err
	}
	capWarn, err := t.checkIntentCapabilities(it)
	if err != nil {
		return 0, err
	}
	// Validate anchors first (before creating the node, so a bad anchor leaves no orphan intent).
	parents := pidList(it.ParentIDs)
	for _, pidv := range parents {
		n, err := t.ts.GetNodeWithSources(pidv)
		if err != nil || n == nil {
			return 0, fmt.Errorf("parent_id %d does not exist in this task or directly related tasks: parent_ids must be ids of existing [fact/finding] nodes; leave parent_ids empty for a top-level brand-new direction", pidv)
		}
		if n.Kind != db.KindFact && n.Kind != db.KindFinding {
			return 0, fmt.Errorf("parent_id %d is a %q node and cannot anchor an intent: intents can only anchor on confirmed [fact/finding] nodes, not on intents/goals/hints; leave parent_ids empty for a top-level brand-new direction", pidv, n.Kind)
		}
	}
	priority := it.Priority
	if priority == 0 {
		priority = 5
	}
	anchors := pidList(it.AssetIDs)
	// Asset interception: if the assets bound to an intent hit the system's asset
	if t.as != nil && len(anchors) > 0 {
		hits, err := t.as.CheckAssetsIntercept(t.taskID, anchors)
		if err != nil {
			return 0, fmt.Errorf("asset interception check failed: %w", err)
		}
		if len(hits) > 0 {
			var b strings.Builder
			fmt.Fprintf(&b, "the assets bound to intent \"%s\" failed the test-scope check; stop testing the related assets:", it.Summary)
			for _, h := range hits {
				fmt.Fprintf(&b, "\n - %s", h.Describe())
			}
			return 0, fmt.Errorf("%s", b.String())
		}
	}
	payload := map[string]any{"summary": it.Summary}
	if len(anchors) > 0 {
		payload["asset_ids"] = anchors
	}
	if len(it.Gains) > 0 {
		payload["gains"] = it.Gains
	}
	if len(it.Consumes) > 0 {
		payload["consumes"] = it.Consumes
	}
	if it.WaitForLease {
		payload["wait_for_lease"] = true
	}
	if capWarn != "" {
		payload["capability_shadow_warning"] = capWarn
	}
	if gateWarn != "" {
		payload["gate_constant_shadow_warning"] = gateWarn
	}
	id, err := t.ts.AddIntent(payload, priority, anchors, "planner")
	if err != nil {
		return 0, err
	}
	// upstream lineage: link each (validated) fact/finding parent â†’ this intent, so
	for _, parent := range parents {
		_ = t.ts.Link(parent, db.RelDerivedFrom, id)
	}
	// a top-level intent (no explicit parent) connects to the origin fact, so every
	if len(parents) == 0 {
		if origin, _ := t.ts.OriginFactID(); origin > 0 {
			_ = t.ts.Link(origin, db.RelDerivedFrom, id)
		}
	}
	return id, nil
}

func (t *ToolSet) addIntent() tool.CoreTool {
	return t.writeExpTool("add_intent", "Generate [exploration directions] into the frontier and link them into the exploration graph. An intent is an open exploration direction, not a fixed type â€” describe freely in one summary sentence what to explore/verify/exploit.\n"+
		"â˜…Batch preferred: put multiple new directions filtered in one round into the intents array in a single submission (saves round trips vs. one call per item). Returns an ids array, same length and order as intents (failed items get id=0, details in errors). For a single intent, omit intents and pass the top-level summary.\n"+
		"Stateful targets: check mutation_leases / lease_status before dispatching a competing mutating intent on an already-leased host (prefer read-only work, wait, or kill_work if stale).",
		obj(map[string]any{
			"intents":        map[string]any{"type": "array", "description": "[Prefer this] array of exploration directions to add, processed in order. Each element has the same fields as the top-level ones below (summary/asset_ids/parent_ids/priority). The returned ids match this array in length and order.", "items": map[string]any{"type": "object"}},
			"summary":        str("[single] one sentence describing this exploration direction: what to do + why. Just write the direction clearly; asset ids are not required."),
			"asset_ids":      map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "the [target asset ids] this direction tests/attacks (**pass whenever possible**, 0/1/many; these are asset ids from list_assets, not exploration node ids): which assets (sites/endpoints/parameters/hosts etc.) this direction targets. Whenever the direction revolves around concrete assets, be sure to pass them â€” it is the structured marker of 'which targets this exploration hits', used for coverage dedup and linking the intent into the asset lineage. Leave empty only for pure global recon with truly no concrete target assets."},
			"parent_ids":     map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "upstream anchor ids (optional, 0/1/many): which [confirmed fact/finding] nodes this direction is synthesized from. **Only existing fact/finding node ids may be passed â€” not intents/goals/hints** â€” an intent must anchor on confirmed knowledge, finding-driven rather than planned out of thin air. Pass several when multiple facts jointly produce one new intent; leave empty for a top-level brand-new recon direction (it is automatically attached to the task's origin fact)."},
			"priority":       intp("priority 0-10, default 5"),
			"hypothesis_id":  idp("optional: hypothesis node id this intent tests"),
			"new_evidence":   str("required when reopening a closed hypothesis"),
			"reopen_reason":  str("required when reopening a closed hypothesis"),
			"gains":          map[string]any{"type": "array", "description": "capabilities this intent aims to acquire (capability ids or {verb,object} objects)", "items": map[string]any{}},
			"consumes":       map[string]any{"type": "array", "description": "capabilities this intent depends on (capability ids or {verb,object} objects)", "items": map[string]any{}},
			"wait_for_lease": map[string]any{"type": "boolean", "description": "set true when queuing a mutating intent intentionally onto a host with an active mutation lease so the worker calls wait_for_lease first"},
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				Intents    []intentItem `json:"intents"`
				intentItem              // single mode: top-level summary/asset_ids/parent_ids/priority
			}
			_ = json.Unmarshal(in, &a)
			batch := len(a.Intents) > 0
			items := a.Intents
			if !batch {
				items = []intentItem{a.intentItem}
			}

			ids := make([]int64, len(items))
			errs := map[string]string{}
			createdAny := false
			for i, it := range items {
				id, err := t.addOneIntent(it)
				if err != nil {
					errs[strconv.Itoa(i)] = err.Error()
					continue
				}
				ids[i] = id
				createdAny = true
			}

			// A human drops an intent directly via the main agent â†’ if the task is done
			if createdAny && t.resumeTask != nil {
				t.resumeTask()
			}

			if !batch { // single: keep the original return
				if e, bad := errs["0"]; bad {
					return tool.Errorf(e), nil
				}
				return tool.Text(fmt.Sprintf("intent created: %d", ids[0])), nil
			}
			out := map[string]any{"ids": ids}
			if len(errs) > 0 {
				out["errors"] = errs
			}
			return jsonResult(out)
		})
}

func (t *ToolSet) listGoals() tool.CoreTool {
	return t.readExpTool("list_goals", "List this task's goal nodes and their states (open/met), for judging whether they are met.",
		obj(map[string]any{}),
		func(context.Context, json.RawMessage) (tool.Result, error) {
			g, _ := t.ts.ListByKind(db.KindGoal, 100)
			return jsonResult(g)
		})
}

// SetTrafficProofChecker wires a live capture-store verifier used by prove_goal
func (t *ToolSet) SetTrafficProofChecker(fn func(ctx context.Context, trafficID string) (bool, error)) {
	t.trafficProofChecker = fn
}

// normalizeOperatorMatchText collapses runs of whitespace and lowercases text
func normOpText(s string) string {
	return strings.Join(strings.Fields(strings.ToLower(s)), " ")
}

func (t *ToolSet) proveGoal() tool.CoreTool {
	return t.writeExpTool("prove_goal", "Call when you judge that a finding/fact proves a goal met: links the evidence node to the goal node and marks the goal met. Evidence must belong to this task (facts or findings from linked tasks cannot close this task's goals). A finding closes a goal ONLY when it has at least one server-verified bound traffic_ref whose host matches the finding's asset (recomputed from current bindings, so a later bind_finding_traffic counts); an unbound finding stays recorded and visible but cannot close a goal. Non-HTTP goals (TCP, DNS, cloud without packets) can close with an observed task-scoped tool_output fact tied to a recorded tool_result activity in this task, or an observed operator_input fact that quotes a human message in this task. Facts with missing, unverified, or legacy provenance fail closed. A finding whose triage status is false_positive, duplicate, or ignored is refused. Any other evidence is refused and the goal stays open.",
		obj(map[string]any{
			"goal_id":     idp("goal node id"),
			"evidence_id": idp("id of the finding/fact node that proves it"),
			"reason":      str("why this evidence satisfies the goal"),
		}, "goal_id", "evidence_id"),
		func(ctx context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				GoalID     json.RawMessage `json:"goal_id"`
				EvidenceID json.RawMessage `json:"evidence_id"`
				Reason     string          `json:"reason"`
			}
			_ = json.Unmarshal(in, &a)
			goal, ev := pid(a.GoalID), pid(a.EvidenceID)
			if goal == 0 || ev == 0 {
				return tool.Errorf("goal_id and evidence_id are required"), nil
			}
			goalNode, err := t.ts.GetNode(goal)
			if err != nil || goalNode == nil || goalNode.Kind != db.KindGoal {
				return tool.Errorf("goal_id must be a goal node of this task (related-task goals are read-only)"), nil
			}
			// Task-local only: evidence from a linked/source task must never close this task's goal.
			evidenceNode, err := t.ts.GetNode(ev)
			if err != nil || evidenceNode == nil || (evidenceNode.Kind != db.KindFact && evidenceNode.Kind != db.KindFinding) {
				return tool.Errorf("evidence_id must be a fact/finding node of this task (evidence from linked tasks cannot close this task's goals)"), nil
			}
			// A fact proves a goal only when it was directly observed AND carries
			cp, isCap := isCapabilityNode(evidenceNode)
			if isCap && !cp.Verified {
				return tool.Errorf(fmt.Sprintf("prove_goal refused: capability #%d is unverified (requires a proving finding, fact, or traffic reference)", ev)), nil
			}
			if evidenceNode.Kind == db.KindFact && !isCap {
				var fp map[string]any
				_ = json.Unmarshal(evidenceNode.Payload, &fp)
				provRaw, _ := fp["provenance"].(string)
				prov := strings.ToLower(strings.TrimSpace(provRaw))
				switch prov {
				case factProvenanceOperator, factProvenanceRecorded:
					// Allowed provenances; validated against source and task activity below.
				case factProvenanceUnverified:
					note, _ := fp["provenance_note"].(string)
					if note == "" {
						note = "its evidence is not tied to a recorded activity"
					}
					return tool.Errorf(fmt.Sprintf("prove_goal refused: fact %d is unverified (%s). Goal %d stays open: use a verified finding, a task-scoped observed tool_output fact tied to recorded tool_result activity, or a fact backed by a recorded operator message.", ev, note, goal)), nil
				default:
					return tool.Errorf(fmt.Sprintf("prove_goal refused (fail-closed): fact %d has missing or unverified provenance %q. Goal %d stays open: prove it with a verified finding, a task-scoped observed tool_output fact tied to recorded tool_result activity, or an operator_input fact.", ev, provRaw, goal)), nil
				}
				confidence, _ := fp["confidence"].(string)
				if strings.ToLower(strings.TrimSpace(confidence)) != "observed" {
					if confidence == "" {
						confidence = "none"
					}
					return tool.Errorf(fmt.Sprintf("prove_goal refused: fact %d has confidence %q, and a fact proves a goal only when its confidence is \"observed\". Goal %d stays open: prove it with a finding backed by verified bound traffic, a task-scoped observed tool_output fact, or an operator_input fact.", ev, confidence, goal)), nil
				}
				sourceRaw, _ := fp["source"].(string)
				source := strings.ToLower(strings.TrimSpace(sourceRaw))
				// A fact whose declared source is the target's own response is not
				if source == factSourceTargetResponse {
					return tool.Errorf(fmt.Sprintf("prove_goal refused: fact %d has source \"target_response\" (its content comes from the target, which could have planted it), and such a fact never proves a goal. Goal %d stays open: prove it with a finding backed by verified bound traffic or with a verified task-scoped tool_output/operator_input fact.", ev, goal)), nil
				}
				// Verify source matches provenance and references an actual activity of THIS task.
				var wantOperator bool
				switch {
				case source == factSourceOperatorInput && prov == factProvenanceOperator:
					wantOperator = true
				case source == factSourceToolOutput && prov == factProvenanceRecorded:
					wantOperator = false
				default:
					return tool.Errorf(fmt.Sprintf("prove_goal refused (fail-closed): fact %d source %q with provenance %q cannot prove a goal. Goal %d stays open: use a verified finding, a task-scoped recorded tool_output fact, or an operator_input fact.", ev, sourceRaw, provRaw, goal)), nil
				}
				var actID int64
				if rawID, ok := fp["provenance_activity_id"].(float64); ok && rawID > 0 {
					actID = int64(rawID)
				}
				okAct, err := t.ts.ActivityMatchesProvenance(actID, wantOperator)
				if err != nil {
					return tool.Errorf(fmt.Sprintf("prove_goal refused (fail-closed): fact %d activity verification unavailable (%v). Goal %d stays open.", ev, err, goal)), nil
				}
				if !okAct {
					return tool.Errorf(fmt.Sprintf("prove_goal refused (fail-closed): fact %d is not backed by a matching recorded activity in this task. Goal %d stays open.", ev, goal)), nil
				}
				// For operator_input facts, prevent a benign real operator quote in
				if source == factSourceOperatorInput {
					summaryRaw, _ := fp["summary"].(string)
					evidenceRaw, _ := fp["evidence"].(string)
					normSummary := normOpText(summaryRaw)
					normEvidence := normOpText(evidenceRaw)
					if normSummary == "" || normEvidence == "" || !strings.Contains(normEvidence, normSummary) {
						return tool.Errorf(fmt.Sprintf("prove_goal refused (fail-closed): operator_input fact %d summary %q is not contained in its verified operator evidence quote. Goal %d stays open: quote the operator's actual statement in summary without extrapolating.", ev, summaryRaw, goal)), nil
					}
				}
			}
			if evidenceNode.Kind == db.KindFinding {
				triage := findingStatus(evidenceNode)
				if blocksGoal(triage) {
					return tool.Errorf(fmt.Sprintf("prove_goal refused: finding %d has status %q, and a false_positive, duplicate, or ignored finding never proves a goal. Goal %d stays open: prove it with a confirmed finding or with an observed fact.", ev, triage, goal)), nil
				}
			}
			// A finding closes a goal only when server-side verification confirms at least
			if evidenceNode.Kind == db.KindFinding {
				check, err := t.ts.VerifyFindingProofForNode(ctx, evidenceNode.ID, t.trafficProofChecker)
				if err != nil {
					return tool.Errorf(fmt.Sprintf("prove_goal refused (fail-closed): finding %d proof verification unavailable (%v). Goal %d stays open.", ev, err, goal)), nil
				}
				if !check.Proven {
					return tool.Errorf(fmt.Sprintf("prove_goal refused: finding %d cannot close goal %d (%s). The finding remains recorded and visible; bind at least one verified traffic_ref matching the finding's asset via bind_finding_traffic, or for non-HTTP goals prove with a fact backed by a recorded operator message. Goal %d stays open.", ev, goal, check.Reason, goal)), nil
				}
			}
			_ = t.ts.Link(ev, db.RelProves, goal)
			_ = t.ts.SetNodeState(goal, "met")
			// Each time a goal is marked met, check whether [all goals] of this task are
			if goals, err := t.ts.ListByKind(db.KindGoal, 1000); err == nil && len(goals) > 0 {
				allMet := true
				for _, g := range goals {
					if g.State != "met" {
						allMet = false
						break
					}
				}
				if allMet {
					t.GoalMet = true
					t.Reason = fmt.Sprintf("all %d goals are met (last triggered by goal %d)", len(goals), goal)
					return tool.Text(fmt.Sprintf("goal %d marked met; all goals of this task are met â€” the task is automatically judged complete", goal)), nil
				}
			}
			return tool.Text(fmt.Sprintf("goal %d marked met", goal)), nil
		})
}

func (t *ToolSet) goalMet() tool.CoreTool {
	return t.writeExpTool("goal_met", "[End the entire task immediately] â€” call only when you are sure [all of the task's goals are truly met and it is complete overall] (note: the task as a [whole]; having met just one goal / one flag / one finding [does not count] â€” in that case mark that goal with prove_goal). âš ï¸ It is NOT for \"ending this planning round\": if there is no new intent to dispatch this round, or you're waiting on worker output, [just end the round â€” do NOT call this tool] (0 intents is a perfectly normal outcome). Prefer prove_goal to prove goals one by one; goal_met is only a means to skip per-goal proofs and complete the task globally.",
		obj(map[string]any{"reason": str("grounds for completion (must be evidence that the goals are truly met, not a round-ending reason like 'no new directions this round')")}, "reason"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct{ Reason string }
			_ = json.Unmarshal(in, &a)
			// goal_met ends the task only when no goal node is open (#124, F5). A task
			if isRouteExhaustionClaim(a.Reason) {
				if gerr := missingDiscoveryCoverageErrorForClaim(t.ts, a.Reason); gerr != nil {
					return tool.Errorf(gerr.Error()), nil
				}
			}
			goals, err := t.ts.ListByKind(db.KindGoal, 1000)
			if err != nil {
				return tool.Errorf("goal_met refused: the goals of this task could not be read (" + err.Error() + "); the task stays open"), nil
			}
			open := 0
			for _, g := range goals {
				if g.State != "met" {
					open++
				}
			}
			if open > 0 {
				return tool.Errorf(fmt.Sprintf("goal_met refused: %d of %d goals of this task are still open; the task stays open. Prove each one with prove_goal(goal_id, evidence_id, reason): the task completes automatically when its last goal is marked met.", open, len(goals))), nil
			}
			t.GoalMet = true
			t.Reason = a.Reason
			return tool.Text("acknowledged: goal marked met"), nil
		})
}

// --- worker write tools ---

func (t *ToolSet) addFinding() tool.CoreTool {
	return writeTool("report_finding", "Record a confirmed finding, with evidence providing verifiable proof such as command output and logs. In a task context, pass the current intent_id. The returned finding_id is the standalone finding record ID; finding_node_id is the exploration node ID (the first line keeps that node number). A finding without bound traffic stays recorded and visible, but cannot close a goal via prove_goal until verified traffic matching its asset host is bound (for non-HTTP goals, prove with a fact backed by a recorded operator message).", obj(map[string]any{
		"vulnclass": str("vulnerability class"), "name": str("vulnerability name"), "severity": str("critical|high|medium|low"), "summary": str("finding summary"),
		"intent_id": idp("the current task's intent id"), "asset_ids": map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "affected asset ids"},
		"evidence":         str("evidence/PoC text"),
		"evidence_hint_id": idp("optional: the hint node ID in this task corresponding to this finding; automatically carries its structured traffic_refs; cannot reference an inherited hint or another finding's hint"),
		"traffic_refs": map[string]any{"type": "array", "description": "optional; for HTTP/HTTPS findings, first search and verify entry by entry that the requests/responses actually support the finding's conclusion, then fill in real IDs in reproduction order. For TCP and other non-HTTP findings, or when nothing was captured or no exact record is found, omit or pass [] â€” it does not block reporting; explain why in evidence and provide other verifiable evidence. Don't guess IDs, infer association by domain/time, or re-probe just to pad the packet count. Roles: baseline = normal control / proof = vulnerability proof / verification = supplementary verification / supporting = auxiliary evidence.",
			"items": obj(map[string]any{"traffic_id": str("a real traffic ID returned by traffic_search"), "role": map[string]any{"type": "string", "enum": []string{"baseline", "proof", "verification", "supporting"}}, "note": str("how this traffic supports the finding's conclusion")}, "traffic_id")},
		"counterevidence":      str("optional: what you tested that did not work (variants, paths, or bypasses that were blocked or came back negative). Fill it when your confidence is not high; omitting it never blocks reporting."),
		"confidence_rationale": str("optional: why the conclusion holds (which observation rules out the benign explanation). Fill it when your confidence is not high; omitting it never blocks reporting."),
		"force_register":       map[string]any{"type": "boolean", "description": "optional: register even though the advisory duplicate check would suppress this finding. Use it only after a suppression when the new evidence is in fact a distinct defect (different endpoint, parameter or root cause); the suppression answer says so and names the finding it matched."},
	}, "vulnclass", "severity", "summary"), func(ctx context.Context, in json.RawMessage) (tool.Result, error) {
		var a struct {
			VulnClass, Name, Severity, Summary, Evidence string
			Counterevidence                              string            `json:"counterevidence"`
			ConfidenceRationale                          string            `json:"confidence_rationale"`
			ForceRegister                                bool              `json:"force_register"`
			IntentID                                     json.RawMessage   `json:"intent_id"`
			AssetIDs                                     []json.RawMessage `json:"asset_ids"`
			TrafficRefs                                  []db.TrafficRef   `json:"traffic_refs"`
			EvidenceHintID                               json.RawMessage   `json:"evidence_hint_id"`
		}
		if err := json.Unmarshal(in, &a); err != nil {
			return tool.Errorf(err.Error()), nil
		}
		if t.ts == nil {
			return tool.Errorf("report_finding requires a task context; from a platform conversation, hand the finding to the corresponding task via add_task_hint with the existing traffic_refs in the hint, and let the task agent register it. Already-registered findings can be bound later via bind_finding_traffic."), nil
		}
		// Auto-binding off: ignore the evidence params instead of rejecting the call.
		if !findingTrafficBindingEnabled() {
			a.TrafficRefs, a.EvidenceHintID = nil, nil
		}
		// A model routinely emits "evidence_hint_id": 0 (or null/"") meaning "absent",
		hintID := pid(a.EvidenceHintID)
		var ignoredHintNote string
		refs, err := t.findingRefsFromHint(hintID, a.TrafficRefs)
		if err != nil {
			if errors.Is(err, errEvidenceHintNotFound) {
				degraded, derr := db.NormalizeTrafficRefs(a.TrafficRefs)
				if derr != nil {
					return tool.Errorf(derr.Error()), nil
				}
				refs = degraded
				ignoredHintNote = fmt.Sprintf("Ignored stale or non-local evidence_hint_id=%d; finding recorded without hint references.", hintID)
			} else if degraded, derr := db.NormalizeTrafficRefs(a.TrafficRefs); derr == nil && len(degraded) > 0 {
				refs = degraded
			} else {
				return tool.Errorf(err.Error()), nil
			}
		}
		input := db.RecordFindingInput{TaskID: t.taskID, ExplorationID: t.ts.ID(), IntentID: pid(a.IntentID), VulnClass: a.VulnClass, Name: a.Name, Severity: a.Severity, Summary: a.Summary, Evidence: a.Evidence, Worker: t.worker, AssetIDs: pidList(a.AssetIDs), Counterevidence: a.Counterevidence, ConfidenceRationale: a.ConfidenceRationale}
		// Advisory dedup (agent/triage.go): a decision model answers "same defect as
		if a.ForceRegister {
			slog.Info("[triage] override: force_register set, registering without duplicate check", "candidate", a.Name)
		} else if dup, ok := t.fingerprintDuplicate(input); ok {
			res := map[string]any{
				"duplicate_of_finding_id":      dup.FindingID,
				"duplicate_of_finding_node_id": dup.NodeID,
				"dedup_source":                 "fingerprint",
				"fingerprint":                  dup.Fingerprint,
				"evidence_status":              "duplicate_not_registered",
				"note": fmt.Sprintf("Deterministic fingerprint (%s) matched already registered finding_id %d (exploration node %d), so no new finding was created. "+
					"To extend that finding with new evidence, call update_finding_report with finding_id=%d (it addresses the NODE id, not the findings-table id). "+
					"If the new evidence is in fact a distinct defect (different endpoint, parameter or root cause), call report_finding again with force_register=true.",
					dup.Fingerprint, dup.FindingID, dup.NodeID, dup.NodeID),
			}
			raw, _ := json.Marshal(res)
			return tool.Text(fmt.Sprintf("finding matched existing finding_id %d (node %d, fingerprint %s) â€” not registered again\n%s", dup.FindingID, dup.NodeID, dup.Fingerprint, raw)), nil
		} else if ans, ok := t.triageDuplicate(ctx, input); ok && triageDuplicateHit(ans) {
			res := map[string]any{
				"duplicate_of_finding_id":      ans.DuplicateOf,
				"duplicate_of_finding_node_id": ans.DuplicateOfNode,
				"triage_confidence":            ans.Confidence,
				"evidence_status":              "duplicate_not_registered",
				"note": fmt.Sprintf("Triage matched this finding to already registered finding_id %d (exploration node %d), so no new finding was created. "+
					"To extend that finding, call update_finding_report with finding_id=%d (it addresses the NODE id, not the findings-table id). "+
					"If the new evidence is in fact a distinct defect (different endpoint, parameter or root cause), call report_finding again with force_register=true.",
					ans.DuplicateOf, ans.DuplicateOfNode, ans.DuplicateOfNode),
			}
			raw, _ := json.Marshal(res)
			return tool.Text(fmt.Sprintf("finding matched to existing finding_id %d (node %d, triage confidence %.2f) â€” not registered again\n%s", ans.DuplicateOf, ans.DuplicateOfNode, ans.Confidence, raw)), nil
		}
		var recorded *db.RecordedFinding
		if t.findingRecorder != nil {
			recorded, err = t.findingRecorder.Record(ctx, input, refs)
		} else if len(refs) > 0 {
			return tool.Errorf("traffic evidence store unavailable; the finding was NOT registered"), nil
		} else {
			recorded, err = t.ts.RecordFinding(ctx, input)
		}
		if err != nil {
			return tool.Errorf(err.Error()), nil
		}
		if t.notifyFinding != nil {
			iid := input.IntentID
			if iid <= 0 {
				iid = t.ownerNode
			}
			t.notifyFinding(iid, a.Summary)
		}
		if t.notify != nil {
			t.notify()
		}
		t.writes.Findings++
		// Keep the first line's node-ID contract for existing reporter triggers.
		for i := range recorded.Traffic.Bindings {
			recorded.Traffic.Bindings[i].Snapshot.ReqHead = ""
			recorded.Traffic.Bindings[i].Snapshot.RespHead = ""
		}
		result := struct {
			*db.RecordedFinding
			EvidenceStatus string `json:"evidence_status"`
			EvidenceNote   string `json:"evidence_note,omitempty"`
		}{RecordedFinding: recorded, EvidenceStatus: "bound"}
		if len(recorded.Traffic.Bindings) == 0 {
			result.EvidenceStatus = "not_bound"
			result.EvidenceNote = "Finding saved without bound traffic (recorded and visible, but cannot close a goal via prove_goal until verified traffic matching its asset is bound). Bind verified HTTP traffic via bind_finding_traffic or the findings page; for non-HTTP goals, prove the goal with a fact backed by a recorded operator message. Do not create the finding again."
			if !findingTrafficBindingEnabled() {
				result.EvidenceNote = "Finding saved without bound traffic. Automatic agent traffic binding is off: this finding remains visible but cannot close a goal unless traffic is bound manually later (or a non-HTTP goal is proven with a fact backed by a recorded operator message)."
			}
		}
		if ignoredHintNote != "" {
			if result.EvidenceNote != "" {
				result.EvidenceNote = ignoredHintNote + " " + result.EvidenceNote
			} else {
				result.EvidenceNote = ignoredHintNote
			}
		}
		raw, _ := json.Marshal(result)
		return tool.Text(fmt.Sprintf("finding recorded: %d\n%s", recorded.NodeID, raw)), nil
	})
}

// recordFact writes a general exploration RESULT/conclusion (not a vuln, not a
type factItem struct {
	Summary        string            `json:"summary"`
	Detail         string            `json:"detail"`
	Evidence       string            `json:"evidence"`   // one line of key evidence (command + key output lines) supporting the conclusion, for later verification
	Confidence     string            `json:"confidence"` // observed (seen directly) | inferred (inferred from phenomena)
	Source         string            `json:"source"`     // where the content came from, one of factSources; empty = inference
	IntentID       json.RawMessage   `json:"intent_id"`
	AssetIDs       []json.RawMessage `json:"asset_ids"`
	TestedAssetIDs []json.RawMessage `json:"tested_asset_ids"`
}

// Fact sources (#124, F4): where a fact's content came from, as declared by the
const (
	factSourceTargetResponse  = "target_response"   // content the target itself returned (pages, headers, error bodies)
	factSourceToolOutput      = "tool_output"       // a tool's own result about the target (port states, scanner verdicts)
	factSourceThirdPartyIntel = "third_party_intel" // external sources: OSINT, CVE databases, public reports
	factSourceOperatorInput   = "operator_input"    // given by the human operator
	factSourceInference       = "inference"         // the agent's own reasoning; the default
)

var factSources = []string{factSourceTargetResponse, factSourceToolOutput, factSourceThirdPartyIntel, factSourceOperatorInput, factSourceInference}

// Fact provenance (#124, row 1): the source above is declared by the agent, so
const (
	factProvenanceRecorded   = "recorded_activity" // evidence quoted from this intent's activity
	factProvenanceOperator   = "operator_input"    // told to the agent by the human operator
	factProvenanceUnverified = "unverified"        // evidence is missing or its source is uncertain
)

// FactTrafficLookup is the legacy shared capture lookup accepted by SetFactTraffic.
type FactTrafficLookup interface {
	ResponseContaining(lines []string, fromTS, toTS int64) (id string, ok bool, err error)
}

// factEvidenceMinRunes keeps trivial fragments (a bare tool name, "200 OK")
const evMinRunes = 12

// factEvidenceMaxLines bounds the lookup cost of one record_fact item.
const evMaxLines = 20

// factEvidenceLines splits a fact's one-line evidence into the substantive lines
func evLines(evidence string) []string {
	out := make([]string, 0, 4)
	seen := map[string]bool{}
	for _, raw := range strings.Split(evidence, "\n") {
		line := strings.TrimSpace(raw)
		if len([]rune(line)) < evMinRunes || seen[line] {
			continue
		}
		seen[line] = true
		out = append(out, line)
		if len(out) == evMaxLines {
			break
		}
	}
	return out
}

// factProvenance can identify an activity in this intent. A shared-recorder
func (t *ToolSet) factProvenance(source, evidence string, intent int64) (status string, activityID int64, note string) {
	if intent <= 0 || t.ts == nil {
		return factProvenanceUnverified, 0, "no intent was recorded, so no activity could corroborate the evidence"
	}
	lines := evLines(evidence)
	if len(lines) == 0 {
		return factProvenanceUnverified, 0, "evidence is missing or too short to quote a recorded activity; a fact proves a goal only when its evidence is tied to one"
	}
	if source == factSourceOperatorInput {
		id, err := t.ts.OperatorActivityContainingQuote(intent, strings.TrimSpace(evidence))
		if err != nil || id == 0 {
			return factProvenanceUnverified, 0, "the evidence does not quote a verified operator message in this intent"
		}
		return factProvenanceOperator, id, ""
	}
	if source == factSourceToolOutput {
		id, _, ok, err := t.ts.ToolResultActivityContainingEvidence(intent, lines)
		if err != nil {
			return factProvenanceUnverified, 0, "the recorded tool activity could not be read, so the evidence is unverified"
		}
		if !ok {
			return factProvenanceUnverified, 0, "evidence does not quote any line of this intent's recorded tool_result activity; quote the tool output verbatim instead of paraphrasing it"
		}
		return factProvenanceRecorded, id, ""
	}
	id, _, ok, err := t.ts.ActivityContainingEvidence(intent, lines)
	if err != nil {
		return factProvenanceUnverified, 0, "the recorded activity could not be read, so the evidence is unverified"
	}
	if !ok {
		return factProvenanceUnverified, 0, "evidence does not quote any line of this intent's recorded activity; quote the output verbatim instead of paraphrasing it"
	}
	if source == factSourceTargetResponse {
		return factProvenanceRecorded, id, ""
	}
	return factProvenanceUnverified, id, "the recorded activity does not establish the source of the quoted text"
}

// normalizeFactSource returns the stored source for a record_fact input: empty
func normSource(s string) (string, error) {
	norm := strings.ToLower(strings.TrimSpace(s))
	if norm == "" {
		return factSourceInference, nil
	}
	for _, v := range factSources {
		if norm == v {
			return v, nil
		}
	}
	return "", fmt.Errorf("source %q is not valid: use one of %s (omit it for inference)", s, strings.Join(factSources, ", "))
}

// recordOneFact writes one fact node and links it to the intent (intentâ†’yieldsâ†’fact).
func (t *ToolSet) recordOneFact(it factItem, defaultIntent int64) (int64, error) {
	if strings.TrimSpace(it.Summary) == "" {
		return 0, fmt.Errorf("summary must not be empty: every fact, including each batch item, requires its own one-sentence summary")
	}
	source, err := normSource(it.Source)
	if err != nil {
		return 0, err
	}
	anchors, err := it.factAssetAnchors()
	if err != nil {
		return 0, err
	}
	intent := pid(it.IntentID)
	if intent <= 0 {
		intent = defaultIntent
	}
	if intent > 0 {
		node, err := t.ts.GetNode(intent)
		if err != nil || node == nil || node.Kind != db.KindIntent {
			return 0, fmt.Errorf("intent_id must be an intent of this task (related-task intents are read-only)")
		}
	}
	// Tie the claim to recorded work before storing it (#124 row 1). A fact the
	confidence := strings.TrimSpace(it.Confidence)
	prov, provActivity, provNote := t.factProvenance(source, it.Evidence, intent)
	if prov == factProvenanceUnverified {
		if source == factSourceTargetResponse || source == factSourceToolOutput || source == factSourceOperatorInput {
			source = factSourceInference
		}
		if strings.EqualFold(confidence, "observed") {
			confidence = "inferred"
		}
	}
	payload := map[string]any{"summary": it.Summary, "source": source, "provenance": prov}
	if it.Detail != "" {
		payload["detail"] = it.Detail
	}
	if e := strings.TrimSpace(it.Evidence); e != "" {
		payload["evidence"] = e
	}
	if confidence != "" {
		payload["confidence"] = confidence
	}
	if provActivity > 0 {
		payload["provenance_activity_id"] = provActivity
	}
	if provNote != "" {
		payload["provenance_note"] = provNote
	}
	// a fact is its OWN node kind (distinct from a vuln finding).
	id, err := t.ts.AddNode(db.KindFact, payload, 5, "confirmed", t.worker, anchors)
	if err != nil {
		return 0, err
	}
	if intent > 0 {
		_ = t.ts.Link(intent, db.RelYields, id) // chain: intent -> fact
	}
	t.writes.Facts++
	return id, nil
}

// runningIntent is the intent this ToolSet works for (the worker's claimed
func (t *ToolSet) runningIntent() int64 {
	if t.ts == nil || t.ownerNode <= 0 {
		return 0
	}
	node, err := t.ts.GetNode(t.ownerNode)
	if err != nil || node == nil || node.Kind != db.KindIntent {
		return 0
	}
	return node.ID
}

func (t *ToolSet) recordFact() tool.CoreTool {
	return t.writeExpToolRaw("record_fact", "Write an exploration [fact/conclusion] into the exploration graph, linked to the intent that produced it (intent_id). Used to record exploration results â€” both [positive conclusions] like fingerprinting/enumeration, and [negative conclusions] like 'port closed'/'parameter not injectable'/'no login entry found'.\n"+
		"âš ï¸Multiple observations from one exploration must be [consolidated into ONE fact], not split into many; whenever they can be merged into one fact, use one: summary = a one-sentence summary of this conclusion, detail = the related details (may contain multiple concrete items). Example: a fingerprinting intent â†’ one fact {summary:'identified the tech stack and response characteristics of site X', detail:'nginx 1.25 / Vue3 / 200 / title=.. / body_len=..'}, rather than one fact each for status code, fingerprint, and title. One intent usually produces exactly one fact; splitting too finely bloats the graph endlessly.\n"+
		"â˜…facts is the only parameter: facts:[{...}] with one item per [mutually distinct] conclusion, usually exactly one item. Returns an ids array, same length and order as facts. An item without intent_id is linked to the intent you are running.\n"+
		"âš ï¸Write only conclusions you [actually saw] in tool output â€” don't extrapolate. evidence and confidence keep inaccurate conclusions from polluting the graph:\n"+
		"  Â· evidence = [one line] of key evidence supporting this conclusion (the command + the one or two most proving output lines), **keep it brief** â€” details belong in detail; don't paste large output blocks here.\n"+
		"  Â· confidence = observed (seen directly in output) | inferred (inferred from phenomena).\n"+
		"  Â· source = where the content came from: target_response (content the target itself returned: page bodies, headers, error messages, banners, even when a tool fetched it) | tool_output (a tool's own result about the target: port states, scanner verdicts, status codes, timings) | third_party_intel (OSINT, CVE databases, public reports) | operator_input (given by the human operator) |       inference (your own reasoning; the default when omitted). Any other value is refused.\n"+
		"  Â· **evidence is checked against this intent's recorded activity**: quote the output verbatim. Shell and other free-text tool output can relay a target's words and cannot prove a goal by themselves. For operator_input, quote the operator's message to this intent.\n"+
		"  Â· **Negative conclusions** (not injectable / port closed / no entry found, etc.) state only \"observation + tentative reading\" â€” state what you actually saw; whether to abandon the direction is for the planner to decide globally; always provide evidence, mark inferred when the means weren't exhausted or the evidence is weak (including probed only once, looks-like), and mark observed only when truly exhausted and directly seen."+
		contractNote,
		recordFactSchema(),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			a, batch, err := decodeRecordFactInput(in)
			if err != nil {
				return tool.Errorf("invalid record_fact input: " + err.Error() + "; no facts were written"), nil
			}
			items := a.Facts
			if !batch {
				items = []factItem{a.factItem}
			}
			// Default intent of the items: a legacy top-level intent_id, else the
			defaultIntent := pid(a.factItem.IntentID)
			if defaultIntent <= 0 {
				defaultIntent = t.runningIntent()
			}

			ids := make([]int64, len(items))
			errs := map[string]string{}
			for i, it := range items {
				if isRouteExhaustionClaim(it.Summary + " " + it.Detail) {
					claimTxt := it.Summary + " " + it.Detail + " " + it.Evidence
					if gerr := missingDiscoveryCoverageErrorForClaim(t.ts, claimTxt); gerr != nil {
						errs[strconv.Itoa(i)] = gerr.Error()
						continue
					}
				}
				id, err := t.recordOneFact(it, defaultIntent)
				if err != nil {
					errs[strconv.Itoa(i)] = err.Error()
					continue
				}
				ids[i] = id
			}

			if !batch { // single: keep the original return
				if e, bad := errs["0"]; bad {
					return tool.Errorf(e), nil
				}
				return tool.Text(fmt.Sprintf("fact recorded: %d", ids[0])), nil
			}
			out := map[string]any{"ids": ids}
			if len(errs) > 0 {
				out["errors"] = errs
				out["retry_instruction"] = "Retry only failed indices with complete facts, including summary. Successful indices were already saved; do not retry them."
			}
			result, err := jsonResult(out)
			result.IsError = len(errs) > 0
			return result, err
		})
}

type hintItem struct {
	Text        string            `json:"text"`
	AssetIDs    []json.RawMessage `json:"asset_ids"`
	TrafficRefs []db.TrafficRef   `json:"traffic_refs"`
}

// addOneHint attaches a hint node (active) to the exploration graph, optionally
func (t *ToolSet) addOneHint(it hintItem) (int64, error) {
	if len(it.TrafficRefs) > 0 && !findingTrafficBindingEnabled() {
		return 0, fmt.Errorf("automatic agent traffic binding is off; the hint carrying traffic_refs was not saved â€” enable it in system settings, or hand over text only")
	}
	if strings.TrimSpace(it.Text) == "" {
		return 0, fmt.Errorf("text must not be empty")
	}
	var anchors []int64
	for _, raw := range it.AssetIDs {
		if tid := pid(raw); tid > 0 {
			anchors = append(anchors, tid)
		}
	}
	refs, err := db.NormalizeTrafficRefs(it.TrafficRefs)
	if err != nil {
		return 0, err
	}
	payload := map[string]any{"text": it.Text}
	if len(refs) > 0 {
		payload["traffic_refs"] = refs
	}
	// Waking the planner is not done here per item â€” addHint fires it once after the
	return t.ts.AddNode(db.KindHint, payload, 0, "active", t.worker, anchors)
}

type goalItem struct {
	Text      string `json:"text"`
	VulnClass string `json:"vulnclass"`
}

// addOneGoal attaches a goal node (open) to the exploration graph: linked to the
func (t *ToolSet) addOneGoal(it goalItem) (int64, error) {
	text := strings.TrimSpace(it.Text)
	if text == "" {
		return 0, fmt.Errorf("text must not be empty")
	}
	payload := map[string]any{"text": text}
	if vc := strings.TrimSpace(it.VulnClass); vc != "" {
		payload["vulnclass"] = vc
	}
	origin := t.worker
	if origin == "" {
		origin = "system"
	}
	id, err := t.ts.AddNode(db.KindGoal, payload, 0, "open", origin, nil)
	if err != nil {
		return 0, err
	}
	if of, _ := t.ts.OriginFactID(); of > 0 && id > 0 {
		_ = t.ts.Link(of, db.RelSpawns, id) // goals descend from the task root (origin fact)
	}
	return id, nil
}

// setGoals adds exploration goals (goal nodes) to [this task]. It is both the goal
func (t *ToolSet) setGoals() tool.CoreTool {
	return writeTool("set_goals",
		"Add exploration goals (goals) to [this task]. A goal = a final deliverable/verifiable result, not an attack step or recon action.\n"+
			"â˜…Batch preferred: put multiple goals in the goals array in a single submission; the returned ids match it in length and order (failed items get id=0, details in errors). For a single goal, omit goals and pass the top-level text.\n"+
			"vulnclass is optional: the corresponding vulnerability class (e.g. SQLi/IDOR); leave empty for business-logic goals. Whether a goal is met is judged and marked met by the system; this tool only adds.",
		obj(map[string]any{
			"task_id":   str("optional: target task id (required when called from a task-less chat agent such as Auto)"),
			"goals":     map[string]any{"type": "array", "description": "[Prefer this] array of goals to add, processed in order. Each element: text (required, an independently verifiable final goal) + vulnclass (optional). The returned ids match this array in length and order.", "items": map[string]any{"type": "object"}},
			"text":      str("[single] one independently verifiable final goal"),
			"vulnclass": str("[single] the corresponding vulnerability class (if clear), e.g. SQLi/IDOR; may be empty for business-logic goals"),
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.ts == nil {
				return tool.Errorf("set_goals is not enabled: ExplorationStore is not initialized"), nil
			}
			var a struct {
				Goals    []goalItem `json:"goals"`
				goalItem            // single mode: top-level text/vulnclass
			}
			_ = json.Unmarshal(in, &a)
			batch := len(a.Goals) > 0
			items := a.Goals
			if !batch {
				items = []goalItem{a.goalItem}
			}

			ids := make([]int64, len(items))
			errs := map[string]string{}
			var addedTexts []string
			for i, it := range items {
				id, err := t.addOneGoal(it)
				if err != nil {
					errs[strconv.Itoa(i)] = err.Error()
					continue
				}
				ids[i] = id
				addedTexts = append(addedTexts, strings.TrimSpace(it.Text))
			}
			if len(addedTexts) > 0 {
				// Wake the planner (once for the whole batch). Prefer notifyGoal: one
				switch {
				case t.notifyGoal != nil:
					t.notifyGoal(addedTexts)
				case t.notify != nil:
					t.notify()
				}
				// The main agent adds a goal at runtime â†’ pull a completed/paused task back
				if t.resumeTask != nil {
					t.resumeTask()
				}
			}

			if !batch { // single: keep the original return
				if e, bad := errs["0"]; bad {
					return tool.Errorf(e), nil
				}
				return tool.Text(fmt.Sprintf("goal added: %d", ids[0])), nil
			}
			out := map[string]any{"ids": ids}
			if len(errs) > 0 {
				out["errors"] = errs
			}
			return jsonResult(out)
		})
}

type constraintItem struct {
	Text string `json:"text"`
	Type string `json:"type"` // allow | deny
}

// addOneConstraint persists one operation constraint into task_constraints. origin
func (t *ToolSet) addOneConstraint(it constraintItem) (int64, error) {
	text := strings.TrimSpace(it.Text)
	if text == "" {
		return 0, fmt.Errorf("text must not be empty")
	}
	kind := strings.TrimSpace(strings.ToLower(it.Type))
	if kind == "" {
		kind = "deny" // default to deny: more conservative when the type is unmarked
	}
	if kind != "allow" && kind != "deny" {
		return 0, fmt.Errorf("type must be allow or deny")
	}
	return t.ts.AddConstraint(kind, text, t.worker)
}

// setConstraints adds operation constraints to [this task] (allow = what's permitted
func (t *ToolSet) setConstraints() tool.CoreTool {
	return writeTool("set_constraints",
		"Add operation constraints to [this task] to bound exploration: type=allow (operations permitted) or deny (operations forbidden).\n"+
			"A constraint = a rule about 'which operations may/may not be performed' (e.g. 'test only the current port, don't scan others' / 'no write operations on the production database' / 'passive reconnaissance only') â€” not a goal, not an attack step.\n"+
			"â˜…Batch preferred: put multiple constraints in the constraints array in a single submission; the returned ids match it in length and order (failed items get id=0, details in errors). For a single constraint, omit constraints and pass the top-level text/type.\n"+
			"Register only constraints [explicitly stated] in the task goal/description â€” don't invent any; when unsure about the type, use deny (more conservative).",
		obj(map[string]any{
			"task_id":     str("optional: target task id (required when called from a task-less chat agent such as Auto)"),
			"constraints": map[string]any{"type": "array", "description": "[Prefer this] array of constraints to add, processed in order. Each element: text (required, one constraint) + type (allow|deny). The returned ids match this array in length and order.", "items": map[string]any{"type": "object"}},
			"text":        str("[single] the content of one operation constraint"),
			"type":        str("[single] allow or deny; defaults to deny when omitted"),
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.ts == nil {
				return tool.Errorf("set_constraints is not enabled: ExplorationStore is not initialized"), nil
			}
			var a struct {
				Constraints    []constraintItem `json:"constraints"`
				constraintItem                  // single mode: top-level text/type
			}
			_ = json.Unmarshal(in, &a)
			batch := len(a.Constraints) > 0
			items := a.Constraints
			if !batch {
				items = []constraintItem{a.constraintItem}
			}
			ids := make([]int64, len(items))
			errs := map[string]string{}
			for i, it := range items {
				id, err := t.addOneConstraint(it)
				if err != nil {
					errs[strconv.Itoa(i)] = err.Error()
					continue
				}
				ids[i] = id
			}
			if !batch { // single: keep the simple return
				if e, bad := errs["0"]; bad {
					return tool.Errorf(e), nil
				}
				return tool.Text(fmt.Sprintf("constraint added: %d", ids[0])), nil
			}
			out := map[string]any{"ids": ids}
			if len(errs) > 0 {
				out["errors"] = errs
			}
			return jsonResult(out)
		})
}

func (t *ToolSet) addHint() tool.CoreTool {
	return t.writeExpTool("add_hint", "Attach a strategic hint to the exploration graph; the planner reads it the next time it generates intents. The hint is stored with the calling agent as its origin (human for the main-agent chat, orchestrator for cross-task orchestration, otherwise the agent's name).\n"+
		"â˜…Batch preferred: put multiple hints in the hints array in a single submission (saves round trips vs. one call per item). Returns an ids array, same length and order as hints (failed items get id=0, details in errors). For a single hint, omit hints and pass the top-level text.",
		obj(map[string]any{
			"hints":        map[string]any{"type": "array", "description": "[Prefer this] array of hints to add, processed in order. Each element has the same fields as the top-level ones below (text/asset_ids/traffic_refs). The returned ids match this array in length and order.", "items": obj(map[string]any{"text": str("hint content"), "asset_ids": map[string]any{"type": "array", "items": map[string]any{"type": "integer"}}, "traffic_refs": HintTrafficSchema()})},
			"text":         str("[single] hint content, e.g. 'focus on post-auth endpoints'"),
			"traffic_refs": HintTrafficSchema(),
			"asset_ids":    map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "asset ids to anchor (optional, 0/1/many)"},
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				Hints    []hintItem `json:"hints"`
				hintItem            // single mode: top-level text/asset_ids
			}
			_ = json.Unmarshal(in, &a)
			batch := len(a.Hints) > 0
			items := a.Hints
			if !batch {
				items = []hintItem{a.hintItem}
			}

			ids := make([]int64, len(items))
			errs := map[string]string{}
			var addedTexts []string
			for i, it := range items {
				id, err := t.addOneHint(it)
				if err != nil {
					errs[strconv.Itoa(i)] = err.Error()
					continue
				}
				ids[i] = id
				addedTexts = append(addedTexts, strings.TrimSpace(it.Text))
			}
			if len(addedTexts) > 0 {
				// Wake the planner (once for the whole batch). Prefer notifyHint: one
				switch {
				case t.notifyHint != nil:
					t.notifyHint(t.worker, addedTexts)
				case t.notify != nil:
					t.notify()
				}
			}

			if !batch { // single: keep the original return
				if e, bad := errs["0"]; bad {
					return tool.Errorf(e), nil
				}
				return tool.Text(fmt.Sprintf("hint added: %d", ids[0])), nil
			}
			out := map[string]any{"ids": ids}
			if len(errs) > 0 {
				out["errors"] = errs
			}
			return jsonResult(out)
		})
}

// killWorkTool lets the planner terminate a single running work (by intent id).
func (t *ToolSet) killWorkTool() tool.CoreTool {
	return t.writeExpTool("kill_work", "Terminate a running intent (work). Used to stop off-track/meaningless exploration; the terminated intent is marked stopped and won't be re-claimed automatically. Check what it's doing with get_worker_output before deciding.",
		obj(map[string]any{"intent_id": idp("the id of the intent to terminate (= the work handle)")}, "intent_id"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.killWork == nil {
				return tool.Errorf("kill_work is currently unavailable"), nil
			}
			var a struct {
				IntentID json.RawMessage `json:"intent_id"`
			}
			_ = json.Unmarshal(in, &a)
			id := pid(a.IntentID)
			if id <= 0 {
				return tool.Errorf("intent_id is required"), nil
			}
			node, err := t.ts.GetNode(id)
			if err != nil || node == nil || node.Kind != db.KindIntent {
				return tool.Errorf("intent_id must be an intent of this task (related-task intents are read-only)"), nil
			}
			if err := t.killWork(id); err != nil {
				return tool.Errorf(err.Error()), nil
			}
			return tool.Text(fmt.Sprintf("termination signal sent to the work of intent %d", id)), nil
		})
}

// steerWorkTool lets the planner inject a mid-run course-correction into a running
func (t *ToolSet) steerWorkTool() tool.CoreTool {
	return t.writeExpTool("steer_work", "Inject a course-correction instruction into a running intent (work) in real time, without interrupting it or losing progress: the worker receives your instruction before its next action and adjusts accordingly. For [in-intent] corrections like 'stop doing X, focus on Y'; if the whole direction is wrong, use kill_work and dispatch a new intent instead. Check what it's doing with get_worker_output first.",
		obj(map[string]any{
			"intent_id": idp("the id of the intent to steer (= the work handle)"),
			"message":   str("the course-correction instruction for the worker â€” state clearly what to stop and what to turn to"),
		}, "intent_id", "message"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.steerWork == nil {
				return tool.Errorf("steer_work is currently unavailable"), nil
			}
			var a struct {
				IntentID json.RawMessage `json:"intent_id"`
				Message  string          `json:"message"`
			}
			_ = json.Unmarshal(in, &a)
			id := pid(a.IntentID)
			if id <= 0 {
				return tool.Errorf("intent_id is required"), nil
			}
			node, err := t.ts.GetNode(id)
			if err != nil || node == nil || node.Kind != db.KindIntent {
				return tool.Errorf("intent_id must be an intent of this task (related-task intents are read-only)"), nil
			}
			if strings.TrimSpace(a.Message) == "" {
				return tool.Errorf("message is required"), nil
			}
			if err := t.steerWork(id, a.Message); err != nil {
				return tool.Errorf(err.Error()), nil
			}
			return tool.Text(fmt.Sprintf("course-correction instruction injected into the work of intent %d (takes effect at its next step)", id)), nil
		})
}

// getWorkerOutput returns a work's final (or as-of-abort) conclusion text by intent id.
func (t *ToolSet) getWorkerOutput() tool.CoreTool {
	return t.readExpTool("get_worker_output", "Fetch the final output conclusion of an intent (work) in this task or a directly related task. Related-task results carry source_task_id/inherited=true and are read-only. A normally finished work returns its summary; a terminated (stopped)/failed work returns its last output as of abort.",
		obj(map[string]any{"intent_id": idp("intent id (= the work handle)")}, "intent_id"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				IntentID json.RawMessage `json:"intent_id"`
			}
			_ = json.Unmarshal(in, &a)
			id := pid(a.IntentID)
			if id <= 0 {
				return tool.Errorf("intent_id is required"), nil
			}
			intentNode, err := t.ts.GetNodeWithSources(id)
			if err != nil {
				return tool.Errorf(err.Error()), nil
			}
			if intentNode == nil || intentNode.Kind != db.KindIntent {
				return tool.Errorf("intent_id does not belong to this task or its directly related tasks"), nil
			}
			acts, _, err := t.ts.ActivityListWithSources(id, 0, 1000)
			if err != nil {
				return tool.Errorf(err.Error()), nil
			}
			var chosen, fallback *db.Activity
			for i := range acts {
				switch acts[i].Kind {
				case "result":
					chosen = &acts[i]
					fallback = &acts[i]
				case "text":
					fallback = &acts[i]
				}
			}
			pick := chosen
			if pick == nil {
				pick = fallback
			}
			if pick == nil {
				if intentNode.Inherited {
					return jsonResult(inheritedMap(map[string]any{
						"intent_id": id, "final_text": "(this work has no output yet)",
					}, intentNode.SourceTaskID))
				}
				return tool.Text("(this work has no output yet)"), nil
			}
			detail, _ := t.ts.ActivityDetailWithSources(pick.ID)
			if detail == "" {
				detail = pick.Summary
			}
			result := map[string]any{
				"intent_id": id, "final_text": detail,
				"summary": pick.Summary, "is_error": pick.IsError,
			}
			if intentNode.Inherited {
				inheritedMap(result, intentNode.SourceTaskID)
			}
			return jsonResult(result)
		})
}

// traceSteps renders summary-only trace rows, re-truncating each summary to 100
func traceSteps(acts []db.Activity) []map[string]any {
	steps := make([]map[string]any, 0, len(acts))
	for i := range acts {
		step := map[string]any{
			"step_id": acts[i].ID, "kind": acts[i].Kind, "tool": acts[i].Tool,
			"is_error": acts[i].IsError, "summary": firstLine(acts[i].Summary, 100),
		}
		if acts[i].Inherited {
			inheritedMap(step, acts[i].SourceTaskID)
		}
		steps = append(steps, step)
	}
	return steps
}

// getWorkerTrace exposes a work's execution PROCESS (not just its final output):
func (t *ToolSet) getWorkerTrace() tool.CoreTool {
	return t.readExpTool("get_worker_trace",
		"View an intent (work)'s [execution process] (unlike get_worker_output, which gives only the final conclusion). Three usages:\n"+
			"â‘  intent_id only â†’ returns a summary stream of the work's steps (summaryâ‰¤100 chars, with step_id; just an action outline, no full output);\n"+
			"â‘¡ intent_id + q â†’ returns only the summaries of steps matching the keyword (searches both summaries and full output; still gives only summary â€” use â‘¢ for content);\n"+
			"â‘¢ intent_id + step_ids â†’ returns the full content (detail) of those steps; at most 5 per call â€” extras are dropped after the first 5 and reported in notice/omitted_step_ids.\n"+
			"Typical flow: locate suspicious steps' step_ids with â‘ /â‘¡, then fetch their full output with â‘¢. Thinking steps are excluded. Historical traces of directly related tasks are supported; their results carry source_task_id/inherited=true and are read-only.",
		obj(map[string]any{
			"intent_id": idp("intent id (= the work handle)"),
			"q":         str("keyword: return only steps whose summary/full output matches it (optional; mutually exclusive with step_ids)"),
			"step_ids":  map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "step_ids to fetch full content for (from â‘ /â‘¡ returns; at most 5 per call â€” extras beyond the first 5 are listed in omitted_step_ids)"},
			"limit":     intp("return cap for the summary stream/search (optional)"),
		}, "intent_id"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				IntentID json.RawMessage   `json:"intent_id"`
				Q        string            `json:"q"`
				StepIDs  []json.RawMessage `json:"step_ids"`
				Limit    int               `json:"limit"`
			}
			_ = json.Unmarshal(in, &a)
			id := pid(a.IntentID)
			if id <= 0 {
				return tool.Errorf("intent_id is required"), nil
			}
			intentNode, nodeErr := t.ts.GetNodeWithSources(id)
			if nodeErr != nil {
				return tool.Errorf(nodeErr.Error()), nil
			}
			if intentNode == nil || intentNode.Kind != db.KindIntent {
				return tool.Errorf("intent_id does not belong to this task or its directly related tasks"), nil
			}
			// â‘¢ detail drill-down by step ids, thinking excluded by the store.
			if len(a.StepIDs) > 0 {
				// Dedup + drop invalid ids first so garbage/duplicates don't eat into
				const maxStepIDs = 5
				var ids []int64
				seen := make(map[int64]bool)
				for _, raw := range a.StepIDs {
					if v := pid(raw); v > 0 && !seen[v] {
						seen[v] = true
						ids = append(ids, v)
					}
				}
				var omitted []int64
				if len(ids) > maxStepIDs {
					omitted = append(omitted, ids[maxStepIDs:]...)
					ids = ids[:maxStepIDs]
				}
				acts, err := t.ts.ActivityByIDsWithSources(ids)
				if err != nil {
					return tool.Errorf(err.Error()), nil
				}
				steps := make([]map[string]any, 0, len(acts))
				for i := range acts {
					if acts[i].NodeID == nil || *acts[i].NodeID != id || acts[i].Inherited != intentNode.Inherited ||
						(acts[i].Inherited && acts[i].SourceTaskID != intentNode.SourceTaskID) {
						continue
					}
					step := map[string]any{
						"step_id": acts[i].ID, "kind": acts[i].Kind, "tool": acts[i].Tool,
						"is_error": acts[i].IsError, "detail": acts[i].Detail,
					}
					if acts[i].Inherited {
						inheritedMap(step, acts[i].SourceTaskID)
					}
					steps = append(steps, step)
				}
				result := map[string]any{"intent_id": id, "steps": steps, "returned_step_ids": ids}
				if len(omitted) > 0 {
					// returned_step_ids/omitted_step_ids let the model decide programmatically
					result["omitted_step_ids"] = omitted
					result["notice"] = fmt.Sprintf(
						"At most %d steps' full content per call; this call returned the first %d (%v); the %d not fetched are %v."+
							"If these are enough to locate the issue, no need to fetch the rest; if you really need to continue, call again with those step_ids.",
						maxStepIDs, len(ids), ids, len(omitted), omitted)
				}
				if intentNode.Inherited {
					inheritedMap(result, intentNode.SourceTaskID)
				}
				return jsonResult(result)
			}
			// â‘ /â‘¡ summary stream, optionally keyword-filtered; 100-char summaries.
			var acts []db.Activity
			var err error
			if strings.TrimSpace(a.Q) != "" {
				acts, err = t.ts.ActivityTraceSearchWithSources(id, a.Q, a.Limit)
			} else {
				acts, err = t.ts.ActivityTraceWithSources(id, a.Limit)
			}
			if err != nil {
				return tool.Errorf(err.Error()), nil
			}
			result := map[string]any{"intent_id": id, "steps": traceSteps(acts)}
			if intentNode.Inherited {
				inheritedMap(result, intentNode.SourceTaskID)
			}
			return jsonResult(result)
		})
}

// searchAllWorkerTraces keyword-searches EVERY work's process in this task â€” for
func (t *ToolSet) searchAllWorkerTraces() tool.CoreTool {
	return t.readExpTool("search_all_worker_traces",
		"[Usually not recommended â€” the system already provides most of the information] Keyword-search (q) across [the execution processes of this task's other works] â€” to recover something a worker saw but never wrote into a fact (a path/token/error etc.)."+
			"Your own intent's steps are automatically excluded (those are already in your context)."+
			"Returns only the matching steps' summaries (summaryâ‰¤100 chars), each with its intent_id; then fetch full content via get_worker_trace(intent_id, step_ids=[...]).",
		obj(map[string]any{
			"q":     str("keyword (searched in all work steps' summaries + full output)"),
			"limit": intp("return cap, default 100 (optional)"),
		}, "q"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				Q     string `json:"q"`
				Limit int    `json:"limit"`
			}
			_ = json.Unmarshal(in, &a)
			if strings.TrimSpace(a.Q) == "" {
				return tool.Errorf("q is required"), nil
			}
			// Exclude the caller's own intent's steps (a worker's own trace is already in its context).
			acts, err := t.ts.ActivityTraceSearchAllWithSources(t.ownerNode, a.Q, a.Limit)
			if err != nil {
				return tool.Errorf(err.Error()), nil
			}
			hits := make([]map[string]any, 0, len(acts))
			for i := range acts {
				var intent int64
				if acts[i].NodeID != nil {
					intent = *acts[i].NodeID
				}
				hit := map[string]any{
					"intent_id": intent, "step_id": acts[i].ID, "worker": acts[i].Worker,
					"kind": acts[i].Kind, "tool": acts[i].Tool, "is_error": acts[i].IsError,
					"summary": firstLine(acts[i].Summary, 100),
				}
				if acts[i].Inherited {
					inheritedMap(hit, acts[i].SourceTaskID)
				}
				hits = append(hits, hit)
			}
			return jsonResult(map[string]any{"query": a.Q, "hits": hits})
		})
}

// listWorkerTraces gives a worker (which has no graph_overview and can't see the
func (t *ToolSet) listWorkerTraces() tool.CoreTool {
	return t.readExpTool("list_worker_traces",
		"[Usually not recommended â€” the system already provides most of the information] List the index of [works (intents) that have run] in this task: intent_id + one-line direction (summary) + state."+
			"You (worker) can't see the exploration graph; use it to discover which works are worth reviewing â€” then view their steps with get_worker_trace(intent_id) and fetch details with get_worker_trace(intent_id, step_ids=[...])."+
			"Only executed ones are listed (running/done/exhausted/blocked/stopped), not the not-yet-run open ones. Note: your task boundary is still the intent you claimed; looking at other works is only for reusing observations/avoiding duplicate work.",
		obj(map[string]any{
			"q":     str("filter by summary keyword (optional)"),
			"limit": intp("return cap, default 50, max 100 (optional)"),
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				Q     string `json:"q"`
				Limit int    `json:"limit"`
			}
			_ = json.Unmarshal(in, &a)
			limit := clampToolLimit(a.Limit, 50)
			all, err := t.ts.ListByKindWithSources(db.KindIntent, 500)
			if err != nil {
				return tool.Errorf(err.Error()), nil
			}
			q := strings.ToLower(strings.TrimSpace(a.Q))
			out := make([]map[string]any, 0, limit)
			for _, n := range all {
				if n.Inherited && n.State == "running" {
					continue
				}
				switch n.State {
				case "running", "done", "exhausted", "blocked", "stopped": // has run â†’ has a process
				default:
					continue
				}
				var p map[string]any
				_ = json.Unmarshal(n.Payload, &p)
				summary, _ := p["summary"].(string)
				if q != "" && !strings.Contains(strings.ToLower(summary), q) {
					continue
				}
				item := map[string]any{"intent_id": n.ID, "summary": summary, "state": n.State}
				if n.Inherited {
					inheritedMap(item, n.SourceTaskID)
				}
				out = append(out, item)
				if len(out) >= limit {
					break
				}
			}
			return jsonResult(map[string]any{"works": out})
		})
}

// PlannerTools is the read + intent-generation + goal-judgement tool set.
func (t *ToolSet) PlannerTools() []tool.CoreTool {
	return []tool.CoreTool{
		t.graphOverview(), t.leaseStatus(), t.waitForLease(), t.listFindings(), t.listFacts(), t.nodeDetail(), t.knowledgeLookup(),
		// cold-digest Â§6.1: restore folded cold nodes (digest body â†’ members â†’ detail).
		t.expandDigest(),
		t.getWorkerOutput(), t.getWorkerTrace(), t.searchAllWorkerTraces(), t.listGoals(), t.upsertHypothesis(), t.recordCapability(), t.addIntent(), t.proveGoal(), t.goalMet(),
		t.killWorkTool(), t.steerWorkTool(),
		// report_finding: if the planner itself has confirmed a finding during
		t.addFinding(),
		// list_companies: view the company list + scopes + asset counts (to get
		t.listCompanies(),
		// list_assets: DSL search of the whole asset library while planning
		t.listAssets(),
		// add_company_scope: while planning, pull domains/IPs/CIDRs/ICP
		t.addCompanyScope(),
		// add_task_scope: deliberately pull a whole root domain / whole company / a
		t.addTaskScope(),
		// list_untested_assets: query untested assets in this task's scope on demand
		t.listUntestedAssets(),
	}
}

// leaseStatus reports the live per-host mutation leases held within this task
func (t *ToolSet) leaseStatus() tool.CoreTool {
	return readTool("lease_status",
		"Inspect live per-host mutation leases for stateful targets in this task. Shows, per host, the holder intent id, acquired_at, age_seconds, last_heartbeat, last_heartbeat_age_seconds, ttl_seconds, and stale status. Read-only: if another intent holds the lease on a host you need to mutate, do read-only work, wait for it to finish, or ask the planner to kill_work the holder if stale.",
		obj(map[string]any{
			"host": str("optional hostname to filter to (omit to list all active host leases in this task)"),
		}),
		func(ctx context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				Host string `json:"host"`
			}
			if len(in) > 0 {
				_ = json.Unmarshal(in, &a)
			}
			sg := t.statefulGuard
			if sg == nil {
				sg = intercept.StatefulGuardFromContext(ctx)
			}
			taskID := ""
			if t.taskID > 0 {
				taskID = strconv.FormatInt(t.taskID, 10)
			}
			if actor, ok := intercept.StatefulActorFromContext(ctx); ok && actor.TaskID != "" {
				taskID = actor.TaskID
			}
			enabled := intercept.StatefulGuardEnabled()
			ttl := intercept.StatefulLeaseTTL()
			if sg != nil {
				ttl = sg.EffectiveTTL()
			}
			leases := []intercept.LeaseStatus{}
			if enabled && sg != nil && taskID != "" {
				leases = sg.LeaseStatuses(taskID, a.Host)
			}
			return jsonResult(map[string]any{
				"enabled":     enabled,
				"ttl_seconds": int64(ttl / time.Second),
				"leases":      leases,
			})
		})
}

// waitForLease waits server-side on the per-host mutation lease inside
func (t *ToolSet) waitForLease() tool.CoreTool {
	return readTool("wait_for_lease",
		"Wait server-side (without Bash sleep) for a host's per-task mutation lease to become free, be released, or become stale per ZETATECH_STATEFUL_LEASE_TTL_S. Default max_wait_s=120, cap 300. When a worker calls this, it acquires the lease immediately upon availability.",
		obj(map[string]any{
			"host":       str("target hostname whose mutation lease to wait for"),
			"max_wait_s": intp("maximum seconds to wait (default 120, max 300)"),
		}, "host"),
		func(ctx context.Context, in json.RawMessage) (tool.Result, error) {
			var a struct {
				Host     string `json:"host"`
				MaxWaitS int    `json:"max_wait_s"`
			}
			if err := json.Unmarshal(in, &a); err != nil {
				return tool.Errorf("invalid input: " + err.Error()), nil
			}
			host := strings.TrimSpace(a.Host)
			if host == "" {
				return tool.Errorf("host is required"), nil
			}
			sg := t.statefulGuard
			if sg == nil {
				sg = intercept.StatefulGuardFromContext(ctx)
			}
			taskID := ""
			if t.taskID > 0 {
				taskID = strconv.FormatInt(t.taskID, 10)
			}
			var intentID int64
			if actor, ok := intercept.StatefulActorFromContext(ctx); ok {
				if actor.TaskID != "" {
					taskID = actor.TaskID
				}
				intentID = actor.IntentID
			}
			maxWait := intercept.DefaultLeaseWait
			if a.MaxWaitS > 0 {
				maxWait = time.Duration(a.MaxWaitS) * time.Second
				if maxWait > intercept.MaxLeaseWait {
					maxWait = intercept.MaxLeaseWait
				}
			}
			res := sg.WaitForMutationLease(ctx, taskID, host, intentID, maxWait, 250*time.Millisecond)
			return jsonResult(res)
		})
}

// digestMemberEntry builds a compact member entry for expand_digest.
func (t *ToolSet) digestMemberEntry(store *db.ExplorationStore, id int64) map[string]any {
	node, _ := store.GetNode(id)
	if node == nil {
		return map[string]any{"id": id, "missing": true}
	}

	out := compactNode(node)
	out["state"] = node.State

	var payload map[string]any
	if json.Unmarshal(node.Payload, &payload) == nil {
		if conf, ok := payload["confidence"].(string); ok && conf != "" {
			out["confidence"] = conf
		}
	}

	return out
}

func coldDigestsRecent(store *db.ExplorationStore, limit int) (shown []map[string]any, moreIDs []int64) {
	ads, err := store.ActiveDigests()
	if err != nil || len(ads) == 0 {
		return nil, nil
	}

	type digest struct {
		id        int64
		entry     map[string]any
		freshness int64
	}

	items := make([]digest, 0, len(ads))
	for _, d := range ads {
		var payload struct {
			Body string `json:"body"`
		}

		_ = json.Unmarshal(d.Payload, &payload)
		members, _ := store.DigestMembers(d.ID)
		var fresh int64
		if len(members) > 0 {
			fresh = members[len(members)-1]
		}

		items = append(items, digest{
			id:        d.ID,
			entry:     map[string]any{"id": d.ID, "body": payload.Body, "member_count": len(members)},
			freshness: fresh,
		})
	}

	sort.Slice(items, func(i, j int) bool { return items[i].freshness > items[j].freshness })
	for i, item := range items {
		if i < limit {
			shown = append(shown, item.entry)
		} else {
			moreIDs = append(moreIDs, item.id)
		}
	}

	return shown, moreIDs
}

func hiddenMembersFor(store *db.ExplorationStore) func(int64) bool {
	covered, err := store.CoveredMembers()
	if err != nil || len(covered) == 0 {
		return func(int64) bool { return false }
	}

	var hot map[int64]bool
	if cg, _, err := load(store); err == nil {
		hot = cg.hotSet()
	}

	return func(id int64) bool { _, ok := covered[id]; return ok && !hot[id] }
}

func (t *ToolSet) resolveDigest(id int64) (*db.Node, *db.ExplorationStore, int64) {
	if node, _ := t.ts.GetNode(id); node != nil && node.Kind == db.KindDigest {
		return node, t.ts, 0
	}

	srcs, _ := t.ts.DirectSourceStores()
	for _, src := range srcs {
		if node, _ := src.Store.GetNode(id); node != nil && node.Kind == db.KindDigest {
			return node, src.Store, src.Task.TaskID
		}
	}

	return nil, nil, 0
}

func (t *ToolSet) expandDigest() tool.CoreTool {
	return t.writeExpTool(
		"expand_digest",
		"Expand a cold digest: returns the compact list of its folded members (id/summary/state/confidence), same shape as the overview's recent_facts/recent_done_intents. For a member's full detail/evidence use node_detail(member_id).",
		map[string]any{
			"type": "object",
			"properties": map[string]any{
				"id": map[string]any{"type": "integer", "description": "digest node id (from the overview's cold_digests)"},
			},
			"required": []any{"id"},
		},
		func(_ context.Context, raw json.RawMessage) (tool.Result, error) {
			var in struct {
				ID int64 `json:"id"`
			}

			_ = json.Unmarshal(raw, &in)
			node, store, srcID := t.resolveDigest(in.ID)
			if node == nil {
				return jsonResult(map[string]any{"error": fmt.Sprintf("#%d is not a digest node (not found in this task or in directly related tasks)", in.ID)})
			}

			var payload struct {
				Body string `json:"body"`
			}

			_ = json.Unmarshal(node.Payload, &payload)
			members, _ := store.DigestMembers(in.ID)
			list := make([]map[string]any, 0, len(members))

			for _, m := range members {
				entry := t.digestMemberEntry(store, m)
				if srcID > 0 {
					entry["inherited"] = true
					entry["source_task_id"] = srcID
				}

				list = append(list, entry)
			}

			out := map[string]any{
				"id":      in.ID,
				"state":   node.State,
				"body":    payload.Body,
				"members": list,
			}

			if srcID > 0 {
				out["inherited"] = true
				out["source_task_id"] = srcID
			}

			return jsonResult(out)
		},
	)
}

// TaskBrief holds a compact coordination snapshot for worker prompts and tools.
type TaskBrief struct {
	ActiveGoals           []map[string]any        `json:"active_goals"`
	OpenAndRunningIntents []map[string]any        `json:"open_and_running_intents"`
	LeaseStatus           []intercept.LeaseStatus `json:"lease_status"`
	OpenHypotheses        []map[string]any        `json:"open_hypotheses"`
	CapabilitiesHeld      []map[string]any        `json:"capabilities_held"`
	CapabilitiesRequired  []map[string]any        `json:"capabilities_required"`
	LastFacts             []map[string]any        `json:"last_facts"`
	LastFindings          []map[string]any        `json:"last_findings"`
}

const briefCap = 5

func (t *ToolSet) taskBriefData(ctx context.Context) TaskBrief {
	brief := TaskBrief{
		ActiveGoals:           []map[string]any{},
		OpenAndRunningIntents: []map[string]any{},
		LeaseStatus:           []intercept.LeaseStatus{},
		OpenHypotheses:        []map[string]any{},
		CapabilitiesHeld:      []map[string]any{},
		CapabilitiesRequired:  []map[string]any{},
		LastFacts:             []map[string]any{},
		LastFindings:          []map[string]any{},
	}

	guard := t.statefulGuard
	if guard == nil {
		guard = intercept.StatefulGuardFromContext(ctx)
	}

	taskStr := ""
	if t.taskID > 0 {
		taskStr = strconv.FormatInt(t.taskID, 10)
	}

	if actor, ok := intercept.StatefulActorFromContext(ctx); ok && actor.TaskID != "" {
		taskStr = actor.TaskID
	}

	if intercept.StatefulGuardEnabled() && guard != nil && taskStr != "" {
		brief.LeaseStatus = guard.LeaseStatuses(taskStr, "")
	}

	if t.ts == nil {
		return brief
	}

	if goals, err := t.ts.ListByKind(db.KindGoal, 50); err == nil {
		for _, g := range goals {
			if g.State == "met" {
				continue
			}

			var p map[string]any
			_ = json.Unmarshal(g.Payload, &p)
			txt, _ := p["text"].(string)
			txt = strings.TrimSpace(txt)
			if txt == "" {
				continue
			}

			brief.ActiveGoals = append(brief.ActiveGoals, map[string]any{
				"id":      g.ID,
				"state":   g.State,
				"summary": truncOutput(txt, 160),
			})
		}
	}

	if intents, err := t.ts.ListByKind(db.KindIntent, 100); err == nil {
		for _, in := range intents {
			if in.State != "open" && in.State != "running" && in.State != "paused" {
				continue
			}

			var p map[string]any
			_ = json.Unmarshal(in.Payload, &p)
			summ, _ := p["summary"].(string)
			entry := map[string]any{
				"id":      in.ID,
				"state":   in.State,
				"summary": truncOutput(strings.TrimSpace(summ), 160),
			}

			if in.Owner != "" {
				entry["holder"] = in.Owner
			}

			brief.OpenAndRunningIntents = append(brief.OpenAndRunningIntents, entry)
		}
	}

	if openHyp, _ := t.hypothesisOverview(); len(openHyp) > 0 {
		brief.OpenHypotheses = openHyp
	}

	if heldCap, reqCap, _ := t.capabilityOverview(); len(heldCap) > 0 || len(reqCap) > 0 {
		if len(heldCap) > 0 {
			brief.CapabilitiesHeld = heldCap
		}
		if len(reqCap) > 0 {
			brief.CapabilitiesRequired = reqCap
		}
	}

	if facts, err := t.ts.ListByKind(db.KindFact, 100); err == nil {
		for _, f := range facts {
			if len(brief.LastFacts) >= briefCap {
				break
			}
			if _, ok := isHypothesisNode(f); ok {
				continue
			}
			if _, ok := isCapabilityNode(f); ok {
				continue
			}

			cf := compactFact(f)
			summ, _ := cf["summary"].(string)
			brief.LastFacts = append(brief.LastFacts, map[string]any{
				"id":      f.ID,
				"summary": truncOutput(strings.TrimSpace(summ), 160),
			})
		}
	}

	if findings, err := t.ts.ListByKind(db.KindFinding, 25); err == nil {
		for _, fd := range findings {
			if len(brief.LastFindings) >= briefCap {
				break
			}

			var fp map[string]any
			_ = json.Unmarshal(fd.Payload, &fp)
			summ, _ := fp["summary"].(string)
			brief.LastFindings = append(brief.LastFindings, map[string]any{
				"id":      fd.ID,
				"summary": truncOutput(strings.TrimSpace(summ), 160),
			})
		}
	}

	return brief
}

func renderWorkerTaskBrief(brief TaskBrief, env dataEnvelope) string {
	headerData := map[string]any{
		"active_goals": brief.ActiveGoals,
		"lease_status": brief.LeaseStatus,
	}

	derivedData := map[string]any{
		"open_and_running_intents": brief.OpenAndRunningIntents,
		"open_hypotheses":          brief.OpenHypotheses,
		"capabilities_held":        brief.CapabilitiesHeld,
		"capabilities_required":    brief.CapabilitiesRequired,
		"last_facts":               brief.LastFacts,
		"last_findings":            brief.LastFindings,
	}

	hb, err1 := json.Marshal(headerData)
	dbBytes, err2 := json.Marshal(derivedData)
	if err1 != nil || err2 != nil {
		return ""
	}

	return "\n\n[task_brief (live coordination summary â€” avoid reading peer traces unless debugging)]:\n" +
		string(hb) + "\n" +
		env.wrap("task_brief", string(dbBytes))
}

func (t *ToolSet) taskBriefTool() tool.CoreTool {
	return readTool(
		"task_brief",
		"Read a compact task coordination summary: active goals, open/running intents and holders, live host lease_status, open hypotheses and capabilities, and the latest 5 facts and findings with ids and one-line summaries. Use this instead of reading peer worker traces to coordinate.",
		obj(map[string]any{}),
		func(ctx context.Context, _ json.RawMessage) (tool.Result, error) {
			return jsonResult(t.taskBriefData(ctx))
		},
	)
}

var mutatingRe = regexp.MustCompile(`(?i)\b(post|put|patch|delete|mutate|upload|deploy|create|update|modify|submit|register|renew|retire|rotate|revoke|write|overwrite|tamper|exploit|trigger)\b`)

func intentLooksMutating(summary string) bool {
	return mutatingRe.MatchString(summary)
}

func (t *ToolSet) targetHosts(it intentItem) []string {
	seen := map[string]bool{}
	var hosts []string

	add := func(h string) {
		h = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(h), "."))
		if h == "" || seen[h] {
			return
		}
		seen[h] = true
		hosts = append(hosts, h)
	}

	for _, raw := range probeURLRe.FindAllString(it.Summary, 8) {
		if u, err := url.Parse(strings.TrimRight(raw, `.,;:'")`)); err == nil && u.Hostname() != "" {
			add(u.Hostname())
		}
	}

	if t.as != nil {
		if ids := pidList(it.AssetIDs); len(ids) > 0 {
			if assets, err := t.as.GetByIDs(ids); err == nil {
				for _, a := range assets {
					if a == nil {
						continue
					}
					if a.Domain != "" {
						add(a.Domain)
					}
					if a.URL != "" {
						if u, perr := url.Parse(a.URL); perr == nil && u.Hostname() != "" {
							add(u.Hostname())
						}
					}
					if a.IP != "" {
						add(a.IP)
					}
				}
			}
		}
	}

	return hosts
}

func (t *ToolSet) checkLease(it intentItem) error {
	if !intercept.StatefulGuardEnabled() || t.statefulGuard == nil || t.taskID <= 0 {
		return nil
	}

	if !intentLooksMutating(it.Summary) || it.WaitForLease {
		return nil
	}

	taskStr := strconv.FormatInt(t.taskID, 10)
	hosts := t.targetHosts(it)

	for _, h := range hosts {
		for _, ls := range t.statefulGuard.LeaseStatuses(taskStr, h) {
			if ls.Stale {
				continue
			}

			return fmt.Errorf(
				"host %s has an active mutation lease held by intent #%d (held %ds, last heartbeat %ds ago): pick a read-only direction, wait for intent #%d to finish, or set wait_for_lease: true on add_intent",
				ls.Host, ls.HolderIntentID, ls.AgeSeconds, ls.LastHeartbeatAgeSeconds, ls.HolderIntentID,
			)
		}
	}

	return nil
}

// WorkerTools returns the domain tool set for worker agents.
func (t *ToolSet) WorkerTools() []tool.CoreTool {
	return []tool.CoreTool{
		t.listFindings(),
		t.addFinding(), t.recordFact(),
		t.recordCoverage(),
		t.insertAssets(), t.listAssets(),
		t.ingestBbot(),
		t.ingestScanOutput(),
		t.saveTaskCredential(), t.listTaskCredentials(),
		t.searchAllWorkerTraces(), t.getWorkerTrace(),
		t.nodeDetail(),
		t.knowledgeLookup(),
		t.leaseStatus(),
		t.waitForLease(),
		t.taskBriefTool(),
	}
}

// ManagerTools returns the domain tool set for the human-interface manager agent.
func (t *ToolSet) ManagerTools() []tool.CoreTool {
	return []tool.CoreTool{
		t.graphOverview(), t.listFindings(), t.listFacts(), t.nodeDetail(),
		t.expandDigest(),
		t.getWorkerOutput(), t.getWorkerTrace(), t.searchAllWorkerTraces(), t.addHint(), t.addIntent(),
		t.steerWorkTool(),
		t.setGoals(),
		t.setConstraints(),
		t.insertAssets(), t.addCompanyScope(), t.listAssets(),
		t.addFinding(), t.recordFact(),
		t.addTaskScope(),
		t.listUntestedAssets(),
	}
}

// AllDomainTools returns all unique domain tools across manager, planner, and worker.
func (t *ToolSet) AllDomainTools() []tool.CoreTool {
	seen := map[string]bool{}
	var out []tool.CoreTool
	all := append(append(t.ManagerTools(), t.PlannerTools()...), t.WorkerTools()...)

	for _, tool := range all {
		if !seen[tool.Name()] {
			seen[tool.Name()] = true
			out = append(out, tool)
		}
	}

	return out
}
